//! Issue #67, with the real Git and OpenSSH, a server on 127.0.0.1 and keys made for the test: never an account, an agent, a
//! credential helper or a key of the user.
use super::*;
use crate::{
    Collect, ConflictSide, Stop, branches,
    conflict_blocks::tests::conflicted,
    conflict_side, execute_asking, fetch, file_version, git_command, interactive_rebase,
    log::tests::logged,
    network::tests::proxied,
    network_error, push,
    regression_tests::TempRepo,
    remotes,
    settings::{ProxyType, Settings},
    stderr_text, stdout_text, tags,
    test_dirs::TempDir,
};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    fs,
    io::{BufRead, BufReader},
    net::Shutdown,
    path::Path,
    process::{Output, Stdio},
    sync::{Arc, atomic::AtomicBool},
    thread::{self, JoinHandle},
};

thread_local! {
    /// Whether the commands of this test may ask.
    pub(super) static ASKING: Cell<bool> = const { Cell::new(false) };
}

/// Git starts the executable that runs, here the one of the tests: it does what GitMiro's `main` does, before the test
/// harness reads its arguments.
#[used]
#[cfg_attr(windows, unsafe(link_section = ".CRT$XCU"))]
#[cfg_attr(target_os = "macos", unsafe(link_section = "__DATA,__mod_init_func"))]
#[cfg_attr(target_os = "linux", unsafe(link_section = ".init_array"))]
static MAIN: extern "C" fn() = {
    extern "C" fn main() {
        if let Some(code) = crate::askpass() {
            std::process::exit(code);
        }
    }
    main
};

/// What the page received.
static PAGE: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());

pub(super) fn see(event: &str, payload: &impl Serialize) {
    lock(&PAGE).push((event.to_owned(), serde_json::to_value(payload).unwrap()));
}

/// The questions shown about `about`, which no other test names.
fn shown(about: &str) -> Vec<Value> {
    lock(&PAGE)
        .iter()
        .filter(|(event, question)| {
            event == "credential-question" && question["target"].as_str().unwrap().contains(about)
        })
        .map(|(_, question)| question.clone())
        .collect()
}

fn until<T>(what: &str, mut ready: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        if let Some(value) = ready() {
            return value;
        }
        assert!(Instant::now() < end, "never came: {what}");
        thread::sleep(Duration::from_millis(5));
    }
}

/// The user: answers the next questions about `about` in turn, or cancels one with `None`. Returns them.
fn user(about: &str, answers: &[Option<&'static str>]) -> JoinHandle<Vec<Value>> {
    let (about, answers, before) = (about.to_owned(), answers.to_vec(), shown(about).len());
    thread::spawn(move || {
        let answered = answers.into_iter().enumerate().map(|(index, secret)| {
            let question = until(&about, || shown(&about).get(before + index).cloned());
            let signs_in = question["kind"] == "http" || question["kind"] == "proxy";
            let username = signs_in.then(|| "tester".to_owned());
            let given = secret.map(|secret| Answer {
                username,
                secret: secret.to_owned(),
            });
            answer(question["id"].as_u64().unwrap(), given).unwrap();
            question
        });
        answered.collect()
    })
}

/// Git with nothing of the user or of the machine, allowed to ask.
fn git(home: &Path) -> Command {
    ASKING.set(true);
    let config = home.join("gitconfig");
    if !config.exists() {
        fs::write(&config, "[user]\n\tname = T\n\temail = t@example.invalid\n").unwrap();
    }
    let mut command = git_command();
    command
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", config)
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("LC_ALL", "C")
        .env_remove("GIT_ASKPASS")
        .env_remove("SSH_ASKPASS")
        .env_remove("SSH_AUTH_SOCK")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// A command that reaches a server.
fn remote(mut command: Command, args: &[&str], cancel: &AtomicBool) -> Result<Output, String> {
    let options = Collect {
        stop: Stop::WhenSet(cancel),
        ..Collect::default()
    };
    command.args(args);
    Ok(execute_asking(command, options)?.0)
}

/// A command that works on the repository.
fn local(mut command: Command, args: &[&str]) -> Output {
    command.args(args);
    execute_asking(command, Collect::default()).unwrap().0
}

/// A Git server that only lets in what `allowed` holds, an `Authorization` header. Also a proxy, in front of itself.
fn server(allowed: &Arc<Mutex<&'static str>>) -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let allowed = Arc::clone(allowed);
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let lines = BufReader::new(&stream).lines().map_while(Result::ok);
            let request: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
            let proxied = request[0].contains(" http://") || request[0].starts_with("CONNECT ");
            let (status, body) = if !request.iter().any(|line| line == *lock(&allowed)) {
                let refusal = if proxied {
                    "407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"T\""
                } else {
                    "401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"T\""
                };
                (refusal, String::new())
            } else if request[0].contains("/r.git/info/refs") {
                ("200 OK", format!("{}\trefs/heads/main\n", "1".repeat(40)))
            } else {
                ("404 Not Found", String::new())
            };
            let length = body.len();
            let _ = write!(
                &stream,
                "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
            );
            // Closed before it is all read, the client could lose the answer.
            let _ = stream.shutdown(Shutdown::Write);
            let _ = std::io::copy(&mut &stream, &mut std::io::sink());
        }
    });
    port
}
const RIGHT: &str = "Authorization: Basic dGVzdGVyOnJpZ2h0";
const NEWER: &str = "Authorization: Basic dGVzdGVyOm5ld2Vy";

/// Issue #70: Git asks for the password of the proxy of the settings before it reaches any server.
#[test]
fn the_password_of_the_proxy_is_asked_for_kept_and_forgotten_once_refused() {
    let home = TempDir::new("gh70-proxy");
    let allowed = Arc::new(Mutex::new("Proxy-Authorization: Basic dGVzdGVyOnJpZ2h0"));
    let port = server(&allowed);
    let (proxy, cancel) = (format!("http://127.0.0.1:{port}"), AtomicBool::new(false));
    let settings = proxied(ProxyType::Http, "127.0.0.1", port, Some("tester"));
    let list = |url: &str| remote(git(&home.0), &["ls-remote", url], &cancel).unwrap();

    // Only the proxy knows this server.
    let typed = user(&proxy, &[Some("right")]);
    let listed = list("http://server.invalid/r.git");
    assert!(listed.status.success(), "{}", stderr_text(&listed));
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "proxy");
    assert_eq!(asked[0]["target"], proxy);
    assert_eq!(asked[0]["username"], "tester");
    let missing = list("http://server.invalid/missing.git");
    assert!(stderr_text(&missing).contains("' not found"));
    assert!(list("http://server.invalid/r.git").status.success());
    assert_eq!(shown(&proxy).len(), 1);

    // Refused, by both ways through a proxy: it says so, and asks the next time.
    *lock(&allowed) = "nothing";
    for (url, answers) in [
        ("http://server.invalid/r.git", &[][..]),
        ("https://server.invalid/r.git", &[Some("wrong")]),
        ("https://server.invalid/r.git", &[Some("wrong")]),
    ] {
        let typed = user(&proxy, answers);
        let refused = list(url);
        assert_eq!(typed.join().unwrap().len(), answers.len());
        let error = network_error(&refused, "fetch");
        assert!(
            error.starts_with("Authentication failed: the proxy refused"),
            "{error}"
        );
        assert!(
            !error.contains("wrong") && !error.contains("right"),
            "{error}"
        );
    }
    assert_eq!(shown(&proxy).len(), 3);

    // Without its password, Git goes nowhere.
    let typed = user(&proxy, &[None]);
    assert!(
        remote(
            git(&home.0),
            &["ls-remote", "http://server.invalid/r.git"],
            &cancel
        )
        .is_err()
    );
    typed.join().unwrap();

    // Another server of the same command is not the proxy.
    crate::settings::tests::CURRENT.set(Some(Settings {
        use_proxy: false,
        ..settings
    }));
    *lock(&allowed) = RIGHT;
    let typed = user(&proxy, &[Some("right")]);
    assert!(list(&format!("{proxy}/r.git")).status.success());
    assert_eq!(typed.join().unwrap()[0]["kind"], "http");
}

/// Issue #70.
#[test]
fn nothing_is_kept_when_the_settings_say_so() {
    let home = TempDir::new("gh70-keep");
    let url = format!("http://127.0.0.1:{}", server(&Arc::new(Mutex::new(RIGHT))));
    crate::settings::tests::CURRENT.set(Some(Settings {
        cache_credentials_in_memory: false,
        ..Settings::default()
    }));
    let cancel = AtomicBool::new(false);
    for _ in 0..2 {
        let typed = user(&url, &[Some("right")]);
        let listed = remote(
            git(&home.0),
            &["ls-remote", &format!("{url}/r.git")],
            &cancel,
        );
        assert!(listed.unwrap().status.success());
        assert_eq!(typed.join().unwrap()[0]["again"], false);
    }
    assert!(!lock(&KEPT).contains_key(&url));
}

#[test]
fn a_password_is_asked_for_kept_and_forgotten_once_refused() {
    let home = TempDir::new("gh67-http");
    let allowed = Arc::new(Mutex::new(RIGHT));
    let url = format!("http://127.0.0.1:{}", server(&allowed));
    let cancel = AtomicBool::new(false);
    let list = |name: &str| {
        let url = format!("{url}/{name}.git");
        remote(git(&home.0), &["ls-remote", &url], &cancel)
    };

    // A wrong one can be typed again within the same command.
    let typed = user(&url, &[Some("wrong"), Some("right")]);
    let listed = list("r").unwrap();
    assert!(listed.status.success(), "{}", stderr_text(&listed));
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "http");
    assert_eq!(asked[0]["target"], url);
    assert_eq!(asked[0]["username"], Value::Null);
    assert_eq!(asked[0]["again"], false);
    assert_eq!(asked[1]["username"], "tester");
    assert_eq!(asked[1]["again"], true);

    // The next commands use it, until the server wants another.
    assert!(list("r").unwrap().status.success());
    assert_eq!(shown(&url).len(), 2);
    *lock(&allowed) = NEWER;
    let typed = user(&url, &[Some("newer")]);
    assert!(list("r").unwrap().status.success());
    assert_eq!(typed.join().unwrap()[0]["again"], true);

    // Refused twice, Git ends as it does without GitMiro, and nothing is kept.
    *lock(&allowed) = RIGHT;
    let typed = user(&url, &[Some("wrong")]);
    let refused = list("r").unwrap();
    typed.join().unwrap();
    assert!(stderr_text(&refused).contains("Authentication failed for"));
    assert!(!stderr_text(&refused).contains("wrong"));

    // Cancelled, the command stops as from its own Cancel button.
    let typed = user(&url, &[None]);
    assert!(list("r").is_err());
    assert_eq!(typed.join().unwrap()[0]["again"], false);

    // A server hides a repository from an account that has no right on it: the user can give another one.
    let typed = user(&url, &[Some("right"), Some("right")]);
    assert!(stderr_text(&list("hidden").unwrap()).contains("not found"));
    assert!(list("r").unwrap().status.success());
    assert_eq!(typed.join().unwrap()[1]["again"], false);
    assert_eq!(shown(&url).len(), 7);
}

/// Git LFS signs in by itself, through Git: it says that a password was refused, then asks for another.
#[test]
fn a_password_refused_to_git_lfs_is_asked_for_again() {
    let home = TempDir::new("gh67-lfs");
    let host = home.0.file_name().unwrap().to_str().unwrap().to_owned() + ".example";
    let ask = format!("printf 'protocol=https\\nhost={host}\\n' | git credential fill");
    let lfs = format!(
        "alias.upload=!for attempt in 1 2 3; do {ask} | tee answer | sed -n 's/^password=//p'; \
         [ $attempt = 3 ] || git credential reject < answer; done"
    );
    let cancel = AtomicBool::new(false);
    let run = |alias: &str| {
        let mut command = git(&home.0);
        command.current_dir(&home.0);
        let done = remote(command, &["-c", alias, "upload"], &cancel).unwrap();
        stdout_text(&done)
    };
    let typed = user(&host, &[Some("wrong"), Some("worse"), Some("right")]);
    assert_eq!(run(&lfs), "wrong\nworse\nright");
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["again"], false);
    for again in &asked[1..] {
        assert_eq!(again["again"], true);
        assert_eq!(again["username"], "tester");
    }

    // The last one was not refused.
    let once = format!("alias.upload=!{ask} | sed -n 's/^password=//p'");
    assert_eq!(run(&once), "right");
    assert_eq!(shown(&host).len(), 3);
}

/// Letters of another alphabet, that look like those of a known name.
#[test]
fn a_host_is_shown_as_what_it_is() {
    let home = TempDir::new("gh67-host");
    let name = home.0.file_name().unwrap().to_str().unwrap().to_owned();
    let fill =
        format!("printf 'protocol=https\\nhost=\u{440}\u{430}y.{name}\\n' | git credential fill");
    let typed = user(&name, &[None]);
    shell(&home.0, &fill, 60).unwrap();
    let target = typed.join().unwrap()[0]["target"].clone();
    assert_eq!(target, format!("https://xn--y-7sb1c.{name}"));
}

#[test]
fn the_askpass_of_the_user_comes_first() {
    let home = TempDir::new("gh67-own");
    let url = format!("http://127.0.0.1:{}", server(&Arc::new(Mutex::new(RIGHT))));
    let own = home.0.join("own.sh");
    script(
        &own,
        "case \"$1\" in Username*) echo tester ;; *) echo right ;; esac",
    );
    let mut command = git(&home.0);
    command.args(["-c", &format!("core.askPass={}", slashed(&own))]);
    let listed = remote(
        command,
        &["ls-remote", &format!("{url}/r.git")],
        &AtomicBool::new(false),
    );
    let listed = listed.unwrap();
    assert!(listed.status.success(), "{}", stderr_text(&listed));

    // For OpenSSH, the environment stays as the user set it.
    let mut command = git(&home.0);
    command.env("SSH_ASKPASS", "own");
    let _session = Session::open(&mut command, true).unwrap();
    assert_eq!(variable(&command, "SSH_ASKPASS").unwrap(), "own");
    assert_eq!(variable(&command, "GIT_CONFIG_COUNT").unwrap(), "2");
    assert_eq!(shown(&url).len(), 0);
}

/// `GIT_CONFIG_*` settings that are there already stay, before those of GitMiro.
#[test]
fn the_settings_of_the_environment_stay() {
    let home = TempDir::new("gh67-settings");
    let mut command = git(&home.0);
    command
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "gitmiro.test")
        .env("GIT_CONFIG_VALUE_0", "kept");
    let _session = Session::open(&mut command, true).unwrap();
    let listed = command
        .args([
            "config",
            "--get-regexp",
            "^(gitmiro.test|credential.helper)$",
        ])
        .output()
        .unwrap();
    assert_eq!(
        stdout_text(&listed),
        format!("gitmiro.test kept\ncredential.helper {CREDENTIAL_HELPER}")
    );
}

fn slashed(path: &Path) -> String {
    path.to_str().unwrap().replace('\\', "/")
}

fn script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn the_passphrase_of_an_ssh_key_is_kept_until_openssh_refuses_it() {
    let repo = TempRepo::new();
    repo.commit_file("f", "f\n", "one");
    let home = TempDir::new("gh67-ssh");
    let key = slashed(&home.0.join("id_test"));
    let accepted = home.0.join("accepted");
    fs::write(&accepted, "right").unwrap();
    // Asks as OpenSSH does, three times at most, then connects.
    let ssh = home.0.join("ssh.sh");
    script(
        &ssh,
        &format!(
            "for attempt in 1 2 3; do\n\
             if [ \"$(\"$SSH_ASKPASS\" \"Enter passphrase for key '{key}': \")\" = \"$(cat '{}')\" ]; then\n\
             exec git-upload-pack '{}'\nfi\ndone\n\
             echo 'git@host: Permission denied (publickey).' >&2\nexit 255",
            slashed(&accepted),
            slashed(&repo.path)
        ),
    );
    let cancel = AtomicBool::new(false);
    let run = |args: &[&str]| {
        let mut command = git(&home.0);
        command
            .env("GIT_SSH_COMMAND", format!("sh '{}'", slashed(&ssh)))
            .env("GIT_SSH_VARIANT", "ssh");
        remote(command, args, &cancel)
    };
    let list = || run(&["ls-remote", "ssh://git@host/r.git"]);

    // Two connections, as with Git LFS: the second one is not a refusal.
    let twice = "alias.twice=!git ls-remote ssh://git@host/a && git ls-remote ssh://git@host/b";
    let typed = user(&key, &[Some("wrong"), Some("right")]);
    let listed = run(&["-c", twice, "twice"]).unwrap();
    assert!(listed.status.success(), "{}", stderr_text(&listed));
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "key");
    assert_eq!(asked[0]["target"], key);
    assert_eq!(
        [&asked[0]["again"], &asked[1]["again"]],
        [&json!(false), &json!(true)]
    );
    assert!(list().unwrap().status.success());
    assert_eq!(shown(&key).len(), 2);

    // The key has another passphrase now.
    fs::write(&accepted, "newer").unwrap();
    let typed = user(&key, &[Some("wrong"), Some("wrong")]);
    assert!(!list().unwrap().status.success());
    assert_eq!(typed.join().unwrap()[0]["again"], true);
    let typed = user(&key, &[None]);
    assert!(list().is_err());
    assert_eq!(typed.join().unwrap()[0]["again"], false);
}

/// Its words come from the key files, or from the server for the last ones.
#[test]
fn the_questions_of_openssh_are_told_apart() {
    let host = "The authenticity of host 'h (192.0.2.1)' can't be established.\n\
                ED25519 key fingerprint is: SHA256:abc\n\
                Are you sure you want to continue connecting (yes/no/[fingerprint])? ";
    assert_eq!(
        read_ssh(host),
        (Kind::Host, &host[..host.rfind('\n').unwrap()])
    );
    assert_eq!(
        read_ssh("Enter passphrase for key 'C:/a b/id_rsa': "),
        (Kind::Key, "C:/a b/id_rsa")
    );
    for other in [
        "git@h's password: ",
        "(git@h) Enter passphrase for key '/home/me/.ssh/id_rsa': ",
        "(git@h) The authenticity of host 'github.com' ",
        "Enter PIN for ED25519-SK key /home/me/.ssh/id_sk: ",
        // The user name comes from the address.
        "Enter passphrase for key 'x'@evil.example's password: ",
    ] {
        assert_eq!(read_ssh(other), (Kind::Other, other));
    }
    assert_eq!(plain("a\u{202e}b\u{200b}\u{1b}[31mc\r\nd"), "ab[31mc\nd");
}

/// The SSH of Windows does not quote a question that starts with `'`, as the user name of an address can make it.
#[test]
fn a_question_in_pieces_is_still_a_question() {
    let home = TempDir::new("gh67-pieces");
    let name = slashed(&home.0);
    let typed = user(&name, &[Some("right")]);
    let ask = format!("\"$SSH_ASKPASS\" \\'a b '{name}: '");
    let done = shell(&home.0, &ask, 60).unwrap();
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["target"], format!("'a b {name}:"));
    assert_eq!(stdout_text(&done), "right");
}

/// The log of `repo`: each subject, and whether the commit is signed.
fn signed(repo: &TempRepo) -> Vec<(String, bool)> {
    repo.text(&["log", "--format=%H %s"])
        .lines()
        .map(|line| {
            let (id, subject) = line.split_once(' ').unwrap();
            let commit = repo.text(&["cat-file", "commit", id]);
            (subject.to_owned(), commit.contains("\ngpgsig "))
        })
        .collect()
}

#[test]
fn a_commit_is_signed_with_an_ssh_key() {
    let repo = TempRepo::new();
    repo.commit_file("f", "f\n", "one");
    repo.commit_file("f", "g\n", "two");
    repo.commit_file("f", "h\n", "three");
    let home = TempDir::new("gh67-sign");
    let key = slashed(&home.0.join("id_sign"));
    let made = local(
        git(&home.0),
        &[
            "-c",
            &format!("alias.key=!ssh-keygen -q -t ed25519 -N right -f '{key}'"),
            "key",
        ],
    );
    assert!(made.status.success(), "{}", stderr_text(&made));
    for (name, value) in [
        ("gpg.format", "ssh"),
        ("user.signingKey", key.as_str()),
        ("commit.gpgsign", "true"),
    ] {
        repo.git(&["config", name, value]);
    }
    let run = |args: &[&str]| {
        let mut command = git(&home.0);
        command.current_dir(&repo.path);
        local(command, args)
    };

    // Several commits to sign, and one question.
    let typed = user(&key, &[Some("wrong"), Some("right")]);
    let rebased = run(&["rebase", "--quiet", "--force-rebase", "HEAD~2"]);
    assert!(rebased.status.success(), "{}", stderr_text(&rebased));
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "sign");
    assert_eq!(asked[0]["target"], key);
    assert_eq!(
        [&asked[0]["again"], &asked[1]["again"]],
        [&json!(false), &json!(true)]
    );
    let log = [("three", true), ("two", true), ("one", false)];
    assert_eq!(signed(&repo), log.map(|(name, is)| (name.to_owned(), is)));

    // Another command asks again, and makes nothing once cancelled.
    let typed = user(&key, &[None]);
    let refused = run(&["commit", "--quiet", "--allow-empty", "-m", "four"]);
    typed.join().unwrap();
    assert!(!refused.status.success());
    let errors = stderr_text(&refused);
    assert!(
        errors.contains("Cancelled: no passphrase was given"),
        "{errors}"
    );
    assert!(!errors.contains("incorrect passphrase"), "{errors}");
    assert!(logged(|| Err::<(), _>(errors)).1.is_empty());
    assert_eq!(signed(&repo).len(), 3);
    assert_eq!(shown(&key).len(), 3);

    // An interactive rebase: Git signs the commit that gets another message on its own, then those that it makes again.
    let start = repo.text(&["rev-parse", "HEAD~2"]);
    let steps = interactive_rebase::steps(&repo.path, &start).unwrap();
    let mut steps = serde_json::to_value(steps).unwrap();
    steps[0]["action"] = json!("reword");
    steps[0]["message"] = json!("new");
    let steps: Vec<_> = serde_json::from_value(steps).unwrap();
    let token = branches::list(&repo.path).unwrap().token;
    let typed = user(&key, &[Some("right"), Some("right")]);
    interactive_rebase::run(&repo.path, &start, &steps, &token, false).unwrap();
    typed.join().unwrap();
    let log = [("three", true), ("new", true), ("one", false)];
    assert_eq!(signed(&repo), log.map(|(name, is)| (name.to_owned(), is)));
}

/// The answers of gpg are those of GnuPG 2.4, `docs/issue-67/e2e-credentials.mjs` runs the real one.
#[test]
fn a_commit_is_signed_with_a_gpg_key() {
    let repo = TempRepo::new();
    let home = TempDir::new("gh67-gpg");
    let gpg = home.0.join("gpg.sh");
    script(
        &gpg,
        r#"case "$*" in
*"UNKNOWN") cat > /dev/null; echo "[GNUPG:] FAILURE sign 17" >&2; exit 2 ;;
*"--passphrase-fd 0"*)
    read -r passphrase
    cat > "$0.signed"
    if [ "$passphrase" = right ]; then
        echo "[GNUPG:] SIG_CREATED D" >&2
        echo "-----BEGIN PGP SIGNATURE-----"
        exit 0
    fi
    echo "[GNUPG:] FAILURE sign 67108875" >&2 ;;
*"--pinentry-mode error"*) cat > /dev/null; echo "[GNUPG:] FAILURE sign 67108949" >&2 ;;
*) cat > /dev/null; echo "[GNUPG:] FAILURE sign 83918950" >&2 ;;
esac
exit 2"#,
    );
    let key = format!("KEY-{}", home.0.display());
    for (name, value) in [
        ("gpg.program", slashed(&gpg).as_str()),
        ("user.signingKey", &key),
        ("commit.gpgsign", "true"),
    ] {
        repo.git(&["config", name, value]);
    }
    let commit = |message: &str| {
        let mut command = git(&home.0);
        command.current_dir(&repo.path);
        local(
            command,
            &["commit", "--quiet", "--allow-empty", "-m", message],
        )
    };

    let typed = user(&key, &[Some("wrong"), Some("right")]);
    let done = commit("one");
    assert!(done.status.success(), "{}", stderr_text(&done));
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "sign");
    assert_eq!(asked[0]["target"], key);
    assert_eq!(asked[1]["again"], true);
    assert_eq!(signed(&repo), [("one".to_owned(), true)]);
    // What it signs is the commit, without the passphrase.
    let payload = fs::read_to_string(home.0.join("gpg.sh.signed")).unwrap();
    assert!(payload.starts_with("tree ") && payload.ends_with("\n\none\n"));

    let typed = user(&key, &[None]);
    let refused = commit("two");
    typed.join().unwrap();
    let errors = stderr_text(&refused);
    assert!(errors.contains("Cancelled: no passphrase was given"));
    assert!(logged(|| Err::<(), _>(errors)).1.is_empty());

    // Another failure is told as gpg tells it, without a question.
    repo.git(&["config", "user.signingKey", "UNKNOWN"]);
    assert!(stderr_text(&commit("two")).contains("FAILURE sign 17"));
    assert_eq!(signed(&repo).len(), 1);
    assert_eq!(shown(&key).len(), 3);
}

/// Runs the shell command `body` as Git runs a hook, and stops it after `time`.
fn shell(home: &Path, body: &str, time: u64) -> Result<Output, String> {
    let mut command = git(home);
    command.args(["-c", &format!("alias.shell=!{body}"), "shell"]);
    let options = Collect {
        stop: Stop::After(Duration::from_secs(time)),
        ..Collect::default()
    };
    Ok(execute_asking(command, options)?.0)
}

#[test]
fn the_time_of_the_user_is_not_the_time_of_git() {
    let home = TempDir::new("gh67-time");
    let name = slashed(&home.0);
    let (about, start) = (name.clone(), Instant::now());
    let typed = thread::spawn(move || {
        let question = until(&about, || shown(&about).first().cloned());
        thread::sleep(Duration::from_secs(6));
        let secret = "right".to_owned();
        let username = None;
        answer(
            question["id"].as_u64().unwrap(),
            Some(Answer { username, secret }),
        )
        .unwrap();
    });
    let ask = format!("test \"$(\"$SSH_ASKPASS\" 'PIN of {name}: ')\" = right");
    let done = shell(&home.0, &ask, 5).unwrap();
    typed.join().unwrap();
    assert!(done.status.success(), "{}", stderr_text(&done));
    assert!(start.elapsed() > Duration::from_secs(6));
}

/// Whether the page was told to take `question` away.
fn closed(question: &Value) -> bool {
    let closed = ("credential-closed".to_owned(), question["id"].clone());
    lock(&PAGE).contains(&closed)
}

#[test]
fn a_question_goes_away_with_what_asked_it() {
    let home = TempDir::new("gh67-gone");
    let name = slashed(&home.0);

    // Git ends, and leaves behind it a process that still asks.
    let start = Instant::now();
    let left =
        format!("(\"$SSH_ASKPASS\" 'left in {name}: ' && touch '{name}/answered') & sleep 3");
    shell(&home.0, &left, 60).unwrap();
    assert!(start.elapsed() < Duration::from_secs(30));
    assert!(closed(&shown(&format!("left in {name}"))[0]));

    // The user stops the command.
    let cancel = Arc::new(AtomicBool::new(false));
    let (about, stop) = (format!("stopped in {name}"), Arc::clone(&cancel));
    let ask = format!("alias.ask=!\"$SSH_ASKPASS\" '{about}: ' && touch '{name}/answered'");
    let asked = thread::spawn(move || {
        let question = until(&about, || shown(&about).first().cloned());
        stop.store(true, Ordering::Relaxed);
        question
    });
    assert!(remote(git(&home.0), &["-c", &ask, "ask"], &cancel).is_err());
    assert!(closed(&asked.join().unwrap()));

    // Only what asked is stopped.
    let gone = format!(
        "\"$SSH_ASKPASS\" 'gone in {name}: ' & asked=$!; sleep 3; kill $asked; sleep 2; echo on"
    );
    let done = shell(&home.0, &gone, 60).unwrap();
    assert_eq!(stdout_text(&done), "on");
    assert!(closed(&shown(&format!("gone in {name}"))[0]));

    // The page was loaded again: the same as Cancel.
    let about = format!("reloaded in {name}");
    let ask = format!("\"$SSH_ASKPASS\" '{about}: ' || echo refused");
    let reloaded = thread::spawn(move || {
        let question = until(&about, || shown(&about).first().cloned());
        lock(&ASKED).remove(&question["id"].as_u64().unwrap()); // as `refuse_all`, for this test alone
    });
    assert_eq!(stdout_text(&shell(&home.0, &ask, 60).unwrap()), "refused");
    reloaded.join().unwrap();
    assert!(!home.0.join("answered").exists());
}

#[test]
fn two_commands_can_ask_at_the_same_time() {
    let home = TempDir::new("gh67-two");
    let name = slashed(&home.0);
    let ask = |who: &str| {
        let (path, body) = (
            home.0.clone(),
            format!("\"$SSH_ASKPASS\" '{who} in {name}: '"),
        );
        thread::spawn(move || stdout_text(&shell(&path, &body, 60).unwrap()))
    };
    let (first, second) = (ask("first"), ask("second"));
    let asked = ["second", "first"].map(|who| {
        let about = format!("{who} in {name}");
        let question = until(who, || shown(&about).first().cloned());
        (question["id"].as_u64().unwrap(), who.to_owned())
    });
    for (id, secret) in asked {
        let username = None;
        answer(id, Some(Answer { username, secret })).unwrap();
    }
    assert_eq!(first.join().unwrap(), "first");
    assert_eq!(second.join().unwrap(), "second");
}

/// What a process that found the port gets for `line`, while `session` serves.
fn send(session: &mut Session, command: &Command, line: &str) -> Vec<u8> {
    let address = variable(command, ADDRESS).unwrap().into_string().unwrap();
    let (port, token) = address.split_once(':').unwrap();
    let (port, line) = (port.parse().unwrap(), line.replace("TOKEN", token));
    let stranger = thread::spawn(move || {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.write_all(line.as_bytes()).unwrap();
        let mut answer = Vec::new();
        let _ = stream.read_to_end(&mut answer);
        answer
    });
    until("the end of the connection", || {
        session.serve();
        stranger.is_finished().then_some(())
    });
    stranger.join().unwrap()
}

#[test]
fn only_the_command_can_ask() {
    let home = TempDir::new("gh67-stranger");
    let name = slashed(&home.0);
    let mut command = git(&home.0);
    let mut session = Session::open(&mut command, true).unwrap();
    let question = |text: &str, asker: u32| {
        let text = format!("{text} {name}");
        format!("{}\n", json!({ "Ssh": { "text": text, "asker": asker } }))
    };
    for line in [
        question("no token", 1),
        format!("{}{}", "0".repeat(32), question("wrong token", 1)),
        format!("TOKEN {}", "not a question\n"),
        "TOKEN and no end of line".to_owned(),
    ] {
        assert_eq!(send(&mut session, &command, &line), b"");
    }
    // Too long to be shown whole, it could hide who asks.
    let long = format!("TOKEN{}", question(&"a".repeat(3000), 1));
    assert_eq!(send(&mut session, &command, &long), b"null");
    assert_eq!(shown(&name).len(), 0);

    // Two connections each get their own answer: a code may only be good once.
    for (asker, secret) in [(1, "first"), (2, "second")] {
        let typed = user(&name, &[Some(secret)]);
        let line = format!("TOKEN{}", question("Code", asker));
        let answer = send(&mut session, &command, &line);
        assert_eq!(typed.join().unwrap()[0]["again"], false);
        let answer: Value = serde_json::from_slice(&answer).unwrap();
        assert_eq!(answer, json!({ "username": null, "secret": secret }));
    }
}

/// As in the Kotlin app: the other remotes may not need what the user does not have.
#[test]
fn a_cancelled_question_stops_its_remote_only() {
    let repo = TempRepo::new();
    repo.commit_file("f", "f\n", "one");
    let url = format!("http://127.0.0.1:{}", server(&Arc::new(Mutex::new(RIGHT))));
    repo.git(&["remote", "add", "private", &format!("{url}/r.git")]);
    repo.git(&["remote", "add", "public", repo.path.to_str().unwrap()]);
    // Nothing of the machine answers.
    repo.git(&["config", "credential.helper", ""]);
    repo.git(&["config", "core.askPass", ""]);
    ASKING.set(true);
    let context = fetch::Context {
        git: || {
            let mut command = git_command();
            command.env_remove("GIT_ASKPASS");
            command
        },
        mutation: &Mutex::new(()),
        cancel: &AtomicBool::new(false),
        stall: Duration::from_secs(60),
    };
    let typed = user(&url, &[None]);
    let token = remotes::list(&repo.path).unwrap().token;
    let report = fetch::fetch(&repo.path, &token, None, false, "", &context, &mut |_| {});
    typed.join().unwrap();
    let report = serde_json::to_value(report.unwrap()).unwrap();
    assert_eq!(report["remotes"][0]["outcome"], "cancelled");
    assert_eq!(report["remotes"][1]["outcome"], "fetched");

    // The deletion of a remote branch asks before the server does anything.
    let (branch, id) = (
        "refs/remotes/private/old",
        repo.text(&["rev-parse", "HEAD"]),
    );
    repo.git(&["update-ref", branch, &id]);
    let typed = user(&url, &[None]);
    let deleted = push::delete(&repo.path, branch, &id, &context);
    typed.join().unwrap();
    assert_eq!(deleted.unwrap_err(), "Cancelled. Nothing was deleted");
}

/// Git LFS signs in to its own server, with a time limit here.
#[test]
fn the_download_of_an_image_can_ask() {
    let repo = TempRepo::new();
    let url = format!("http://127.0.0.1:{}", server(&Arc::new(Mutex::new(RIGHT))));
    for (name, value) in [
        ("lfs.url", format!("{url}/lfs").as_str()),
        ("lfs.locksverify", "false"),
        // Nothing of the machine answers.
        ("credential.helper", ""),
        ("core.askPass", ""),
    ] {
        repo.git(&["config", name, value]);
    }
    let object = "0c".repeat(32);
    let pointer =
        format!("version https://git-lfs.github.com/spec/v1\noid sha256:{object}\nsize 12\n");
    fs::write(repo.path.join("x.png"), pointer).unwrap();
    ASKING.set(true);
    let download = || file_version::image(&repo.path, b"x.png", None, true).unwrap_err();

    let typed = user(&url, &[None]);
    assert_eq!(download(), "The download was cancelled");
    typed.join().unwrap();
    // Not found, maybe for this account only: the user can give another one.
    let typed = user(&url, &[Some("right"), Some("right")]);
    for _ in 0..2 {
        assert!(download().contains("object not found"));
    }
    assert_eq!(typed.join().unwrap()[1]["again"], false);
}

/// Git LFS may have to download the files that Git writes. Here, their content is the answer. Returns what names the questions.
fn large_files(repo: &TempRepo) -> String {
    let name = slashed(&repo.path);
    let ask = format!("\"$GITMIRO_PROGRAM\" 'large file of {name}: '");
    repo.git(&["config", "filter.large.smudge", &ask]);
    repo.git(&["config", "filter.large.clean", "echo pointer"]);
    ASKING.set(true);
    name
}

fn large_file(repo: &TempRepo) -> String {
    let written = fs::read_to_string(repo.path.join("a.bin")).unwrap();
    written.trim_end().to_owned()
}

#[test]
fn a_change_of_branch_can_ask() {
    let repo = TempRepo::new();
    repo.commit_file(".gitattributes", "*.bin filter=large\n", "one");
    repo.git(&["switch", "--quiet", "-c", "other"]);
    repo.commit_file("a.bin", "pointer\n", "two");
    repo.git(&["tag", "v1"]);
    repo.git(&["switch", "--quiet", "-"]);
    let name = large_files(&repo);
    for args in [
        &["switch", "--quiet", "other"][..],
        &["reset", "--quiet", "--hard"],
    ] {
        let _ = fs::remove_file(repo.path.join("a.bin"));
        let typed = user(&name, &[Some("content")]);
        assert_eq!(branches::run(&repo.path, args, "test"), None);
        typed.join().unwrap();
        assert_eq!(large_file(&repo), "content");
    }

    repo.git(&["switch", "--quiet", "-"]);
    let prepared = tags::prepare_checkout(&repo.path, "refs/tags/v1").unwrap();
    let token = prepared.token.clone();
    let typed = user(&name, &[Some("content")]);
    tags::checkout(&repo.path, &prepared, &tags::Confirmation { token }).unwrap();
    typed.join().unwrap();
    assert_eq!(large_file(&repo), "content");
}

#[test]
fn a_side_of_a_conflict_can_ask() {
    let same = Some(&b"*.bin filter=large\n"[..]);
    let repo = conflicted(&[
        (".gitattributes", same, same, same),
        ("a.bin", Some(b"base\n"), Some(b"mine\n"), Some(b"theirs\n")),
    ]);
    let name = large_files(&repo);
    let token = conflict_side::token(&repo.path, b"a.bin").unwrap();
    // Git reads it, then writes it: Git LFS downloads it once.
    let typed = user(&name, &[Some("content"), Some("content")]);
    let side = ConflictSide::Incoming;
    conflict_side::keep_side(&repo.path, b"a.bin", side, &token).unwrap();
    typed.join().unwrap();
    assert_eq!(large_file(&repo), "content");
}

/// Git asks for the passphrase of a client certificate as for a password, without a server.
#[test]
fn a_certificate_is_not_shown_as_a_server() {
    let home = TempDir::new("gh67-certificate");
    let file = slashed(&home.0.join("client.pem"));
    let fill = format!(
        "printf 'protocol=cert\\nhost=\\nusername=\\npath={file}\\n' | git credential fill"
    );
    let typed = user(&file, &[Some("right")]);
    let done = shell(&home.0, &fill, 60).unwrap();
    let asked = typed.join().unwrap();
    assert_eq!(asked[0]["kind"], "certificate");
    assert_eq!(asked[0]["target"], file);
    assert!(stdout_text(&done).ends_with("password=right"));
}

/// A hook comes with the repository: it must not read what the user typed for a server.
#[test]
fn a_local_command_does_not_get_the_answers_that_are_kept() {
    let home = TempDir::new("gh67-hook");
    let url = format!(
        "https://{}.example",
        home.0.file_name().unwrap().to_str().unwrap()
    );
    let kept = Answer {
        username: Some("tester".to_owned()),
        secret: "kept".to_owned(),
    };
    lock(&KEPT).insert(url.clone(), kept);
    let fill = format!(
        "printf 'protocol=https\\nhost={}\\n' | git credential fill",
        &url["https://".len()..]
    );
    let cancel = AtomicBool::new(false);
    let ask = format!("alias.fill=!{fill}");
    let done = remote(git(&home.0), &["-c", &ask, "fill"], &cancel).unwrap();
    assert!(stdout_text(&done).ends_with("username=tester\npassword=kept"));
    assert_eq!(shown(&url).len(), 0);

    let typed = user(&url, &[None]);
    let done = shell(&home.0, &fill, 60).unwrap();
    assert_eq!(typed.join().unwrap().len(), 1);
    assert!(!stdout_text(&done).contains("kept"));
    assert!(stderr_text(&done).contains("told us to quit"));
}

#[test]
fn an_answer_is_one_line() {
    for secret in ["a\nhost=other", "a\r", "a\0"] {
        let answered = answer(
            u64::MAX,
            Some(Answer {
                username: None,
                secret: secret.to_owned(),
            }),
        );
        assert!(answered.is_err());
    }
    assert!(answer(u64::MAX, None).is_ok());
}
