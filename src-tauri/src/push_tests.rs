//! Pushes (GM-98, GM-103) to bare repositories of this machine: only what was asked for goes there, and a refusal changes
//! nothing on either side.
use super::{Force, branch, delete, tag};
use crate::{
    branches::tests::refused,
    clone_tests::git_without_credential_helpers,
    fetch::Context,
    log::tests::logged,
    network::tests::proxied,
    recovery::tests::hook,
    regression_tests::{TempRepo, git_in},
    settings::{self, ProxyType, Settings},
    test_dirs::TempDir,
};
use std::{
    fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// `ours` pushes to `server`, where `other` pushes too.
struct Fx {
    server: PathBuf,
    ours: TempRepo,
    other: TempRepo,
    dir: TempDir,
}

impl Fx {
    /// `ours` and `other` on `main` at one commit, which `ours` never pushed itself: its `main` follows nothing yet.
    fn new() -> Self {
        let dir = TempDir::new("push");
        let server = dir.0.join("serveur été.git");
        let (ours, other) = (TempRepo::new(), TempRepo::new());
        ours.commit_file("f.txt", "1\n", "base");
        let url = server.to_str().unwrap();
        ours.git(&["clone", "--quiet", "--bare", ".", url]);
        for repo in [&ours, &other] {
            repo.git(&["remote", "add", "origin", url]);
            repo.git(&["fetch", "--quiet", "origin"]);
        }
        other.git(&["reset", "--quiet", "--hard", "origin/main"]);
        Self {
            server,
            ours,
            other,
            dir,
        }
    }

    /// Every ref of the server.
    fn there(&self) -> String {
        refs(&self.server)
    }

    fn id(&self, revision: &str) -> String {
        self.ours.text(&["rev-parse", revision])
    }

    fn follows(&self) -> Option<String> {
        let args = [
            "for-each-ref",
            "--format=%(upstream:short)",
            "refs/heads/main",
        ];
        Some(self.ours.text(&args)).filter(|name| !name.is_empty())
    }

    fn push(&self) -> Result<String, String> {
        self.with(None, false, Force::No)
    }

    fn with(&self, to: Option<&str>, tags: bool, force: Force) -> Result<String, String> {
        run(|context| branch(&self.ours.path, to, tags, force, context))
    }

    /// Requires a push to be refused, and to change nothing on either side.
    fn refusal(&self, push: impl FnOnce() -> Result<String, String>) -> String {
        let there = self.there();
        let error = refused(&self.ours, || push().map(drop));
        assert_eq!(self.there(), there, "{error}");
        error
    }

    /// A commit of `other` on `main`, on the server.
    fn someone_pushes(&self) -> String {
        self.other.commit_file("theirs.txt", "theirs\n", "theirs");
        self.other.git(&["push", "--quiet", "origin", "main"]);
        self.other.text(&["rev-parse", "main"])
    }
}

fn refs(repository: &Path) -> String {
    let args = ["for-each-ref", "--format=%(refname) %(objectname)"];
    String::from_utf8(git_in(repository, &args).stdout).unwrap()
}

/// Whatever is pushed to it.
fn refuses(repository: &Path) {
    let hook = repository.join("hooks/pre-receive");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\necho branch is closed >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

fn run<T>(action: impl FnOnce(&Context) -> T) -> T {
    let context = Context {
        git: git_without_credential_helpers,
        mutation: &Mutex::new(()),
        cancel: &AtomicBool::new(false),
        stall: Duration::from_secs(20),
    };
    action(&context)
}

/// Whatever the settings of Git ask for: no other branch, no tag, no commit of a submodule.
#[test]
fn the_current_branch_goes_where_it_usually_goes_and_nothing_else() {
    let fx = Fx::new();
    let base = fx.id("main");
    fx.ours.git(&["branch", "mine"]);
    fx.ours
        .git(&["tag", "--annotate", "--message=kept here", "v1"]);
    for (key, value) in [
        ("push.followTags", "true"),
        ("push.default", "matching"),
        ("push.recurseSubmodules", "on-demand"),
        ("push.gpgSign", "true"),
        ("remote.origin.receivepack", "invalid-receive-pack"),
        ("remote.origin.push", "+refs/heads/*:refs/heads/*"),
    ] {
        fx.ours.git(&["config", key, value]);
    }
    fx.ours.commit_file("f.txt", "2\n", "next");
    let next = fx.id("main");
    // It follows nothing: under its own name, and now it follows it.
    assert_eq!(fx.push(), Ok("Pushed 'main' to 'origin/main'".to_owned()));
    assert_eq!(fx.there(), format!("refs/heads/main {next}\n"));
    assert_eq!(fx.id("origin/main"), next);
    assert_eq!(fx.follows().as_deref(), Some("origin/main"));
    assert_eq!(fx.push(), Ok("'origin/main' already has 'main'".to_owned()));

    // To the branch it follows, whatever its name.
    fx.ours.git(&["switch", "--quiet", "mine"]);
    fx.ours.git(&["config", "branch.mine.remote", "origin"]);
    fx.ours
        .git(&["config", "branch.mine.merge", "refs/heads/feature/x"]);
    assert_eq!(
        fx.push(),
        Ok("Pushed 'mine' to 'origin/feature/x'".to_owned())
    );
    let mine = format!("refs/heads/feature/x {base}\n");
    assert_eq!(fx.there(), format!("{mine}refs/heads/main {next}\n"));
}

/// A fork: the branch follows `origin`, and goes to another remote.
#[test]
fn the_settings_may_send_the_branch_to_another_remote() {
    let fx = Fx::new();
    let fork = fx.dir.0.join("fork.git");
    let url = fork.to_str().unwrap();
    fx.ours.git(&["init", "--quiet", "--bare", url]);
    fx.ours.git(&["remote", "add", "fork", url]);
    fx.ours
        .git(&["branch", "--quiet", "--set-upstream-to=origin/main"]);
    fx.ours.git(&["config", "remote.pushDefault", "fork"]);
    let there = fx.there();
    assert_eq!(fx.push(), Ok("Pushed 'main' to 'fork/main'".to_owned()));
    assert_eq!(refs(&fork), format!("refs/heads/main {}\n", fx.id("main")));
    assert_eq!(fx.there(), there);
    assert_eq!(fx.follows().as_deref(), Some("origin/main"));
}

#[test]
fn a_branch_is_pushed_to_another_one_than_its_own() {
    let fx = Fx::new();
    fx.other
        .git(&["push", "--quiet", "origin", "main:refs/heads/feature/x"]);
    fx.ours.git(&["fetch", "--quiet", "origin"]);
    fx.ours.commit_file("f.txt", "2\n", "next");
    let to = Some("refs/remotes/origin/feature/x");
    assert_eq!(
        fx.with(to, false, Force::No),
        Ok("Pushed 'main' to 'origin/feature/x'".to_owned())
    );
    assert_eq!(fx.id("origin/feature/x"), fx.id("main"));
    assert_eq!(fx.follows(), None);
    for (unknown, expected) in [
        ("refs/remotes/gone/x", "0 remotes fetch 'gone/x'"),
        (
            "refs/remotes/origin/main:refs/heads/x",
            "0 remotes fetch 'origin/main:",
        ),
        ("refs/remotes/origin/*", "0 remotes fetch 'origin/*'"),
        ("refs/remotes/origin/HEAD", "Choose a remote-tracking"),
        ("refs/heads/main", "Choose a remote-tracking"),
        ("--mirror", "Choose a remote-tracking"),
    ] {
        let error = fx.refusal(|| fx.with(Some(unknown), false, Force::No));
        assert!(error.starts_with(expected), "{error}");
    }
}

/// Git goes to each address of a remote in turn: the first may take what the next one refuses.
#[test]
fn a_remote_with_two_addresses_has_it_once_both_took_it() {
    let fx = Fx::new();
    let base = fx.id("main");
    let mirror = fx.dir.0.join("mirror.git");
    let urls = [&fx.server, &mirror].map(|path| path.to_str().unwrap());
    fx.ours.git(&["clone", "--quiet", "--bare", ".", urls[1]]);
    for url in urls {
        let add = ["remote", "set-url", "--add", "--push", "origin", url];
        fx.ours.git(&add);
    }
    fx.ours
        .git(&["push", "--quiet", "origin", "main:refs/heads/x"]);
    fx.ours.git(&["tag", "v1"]);
    fx.ours.commit_file("f.txt", "2\n", "next");
    fx.ours.git(&["push", "--quiet", urls[0], "main"]); // the second does not have it yet
    assert_eq!(
        fx.with(None, true, Force::No),
        Ok("Pushed 'main' to 'origin/main', with 1 tag".to_owned())
    );
    assert_eq!(refs(&mirror), fx.there());

    refuses(&mirror);
    fx.ours.git(&["tag", "v2"]);
    fx.ours.commit_file("f.txt", "3\n", "last");
    let push_tag = |to: &Context| tag(&fx.ours.path, "refs/tags/v2", "origin", to);
    let delete_x = |to: &Context| delete(&fx.ours.path, "refs/remotes/origin/x", &base, to);
    for result in [
        fx.push(),
        run(push_tag),
        run(delete_x).map(|()| String::new()),
    ] {
        let error = result.unwrap_err();
        assert!(
            error.starts_with("Not every address of 'origin' took it: ")
                && error.contains("mirror.git"),
            "{error}"
        );
    }
    let last = fx.id("main");
    assert_eq!(
        fx.there(),
        format!(
            "refs/heads/main {last}\nrefs/tags/v1 {base}\nrefs/tags/v2 {}\n",
            fx.id("v2")
        )
    );
}

#[test]
fn commits_of_someone_else_are_never_lost_without_a_word() {
    let fx = Fx::new();
    let theirs = fx.someone_pushes();
    fx.ours.commit_file("mine.txt", "mine\n", "mine");
    let lease = || fx.with(None, false, Force::WithLease);
    let pull_first = "'origin/main' has commits that 'main' does not have: pull them first";
    assert_eq!(fx.refusal(|| fx.push()), pull_first);
    // This computer never saw them.
    let error = fx.refusal(lease);
    assert!(
        error.starts_with("'origin/main' has commits that were never fetched"),
        "{error}"
    );
    fx.ours.git(&["fetch", "--quiet", "origin"]);
    assert_eq!(fx.id("origin/main"), theirs);
    assert_eq!(fx.refusal(|| fx.push()), pull_first);
    assert_eq!(lease(), Ok("Pushed 'main' to 'origin/main'".to_owned()));
    let mine = format!("refs/heads/main {}\n", fx.id("main"));
    assert_eq!(fx.there(), mine);

    // Without a lease, whatever is there.
    fx.other.git(&["fetch", "--quiet", "origin"]);
    fx.other.git(&["reset", "--quiet", "--hard", "origin/main"]);
    fx.other.commit_file("more.txt", "more\n", "more");
    fx.other.git(&["push", "--quiet", "origin", "main"]);
    assert!(fx.with(None, false, Force::Always).is_ok());
    assert_eq!(fx.there(), mine);
}

#[test]
fn the_tags_go_with_the_branch_when_asked_and_never_move() {
    let fx = Fx::new();
    fx.ours.git(&["tag", "one"]);
    fx.ours.git(&["tag", "--annotate", "--message=two", "two"]);
    assert_eq!(
        fx.with(None, true, Force::No),
        Ok("'origin/main' already has 'main', with 2 tags".to_owned())
    );
    fx.ours.git(&["tag", "three"]);
    fx.ours.commit_file("f.txt", "2\n", "next");
    assert_eq!(
        fx.with(None, true, Force::No),
        Ok("Pushed 'main' to 'origin/main', with 1 tag".to_owned())
    );
    let two = fx.id("two");
    fx.ours.git(&["tag", "--force", "two"]);
    fx.ours.git(&["tag", "four"]);
    fx.ours.commit_file("f.txt", "3\n", "last");
    let done = [
        "Pushed 'main' to 'origin/main'",
        "'origin/main' already has 'main'",
    ];
    for done in done {
        let error = format!("{done}, but not these tags: two [rejected] (already exists)");
        assert_eq!(fx.with(None, true, Force::WithLease), Err(error));
    }
    let there = fx.there();
    assert!(there.contains(&format!("refs/tags/two {two}\n")), "{there}");
    assert!(there.contains("refs/tags/four "), "{there}");
    assert!(there.contains(&fx.id("main")), "{there}");
}

#[test]
fn a_tag_goes_alone_and_never_moves() {
    let fx = Fx::new();
    fx.ours.git(&["tag", "--annotate", "--message=one", "v1"]);
    fx.ours.git(&["tag", "v2"]);
    let there = fx.there();
    let push = |refname: &str, remote: &str| run(|to| tag(&fx.ours.path, refname, remote, to));
    let v1 = || push("refs/tags/v1", "origin");
    assert_eq!(v1(), Ok("Pushed the tag 'v1' to 'origin'".to_owned()));
    assert_eq!(fx.there(), format!("{there}refs/tags/v1 {}\n", fx.id("v1")));
    assert_eq!(v1(), Ok("'origin' already has the tag 'v1'".to_owned()));
    fx.ours.git(&["tag", "--force", "v1", "main"]);
    assert_eq!(fx.refusal(v1), "'origin' has another tag named 'v1'");
    for (refname, remote, expected) in [
        ("refs/tags/gone", "origin", "src refspec refs/tags/gone"),
        ("refs/tags/*", "origin", "Choose a tag"),
        ("refs/tags/v2:refs/heads/main", "origin", "Choose a tag"),
        ("refs/heads/main", "origin", "Choose a tag"),
        ("refs/tags/v2", "gone", "no remote named 'gone'"),
        ("refs/tags/v2", "--mirror", "no remote named '--mirror'"),
    ] {
        let error = fx.refusal(|| push(refname, remote));
        assert!(error.contains(expected), "{refname} to {remote}: {error}");
    }
}

#[test]
fn a_remote_branch_is_deleted_as_it_was_shown() {
    let fx = Fx::new();
    let base = fx.id("main");
    fx.other
        .git(&["push", "--quiet", "origin", "main:refs/heads/feature/x"]);
    fx.ours.git(&["fetch", "--quiet", "origin"]);
    fx.ours.git(&["branch", "x", "origin/feature/x"]);
    let refname = "refs/remotes/origin/feature/x";
    let run = |refname: &str, id: &str| run(|to| delete(&fx.ours.path, refname, id, to));
    let refusal = |refname: &str, id: &str| fx.refusal(|| run(refname, id).map(|()| String::new()));
    let new = fx.someone_pushes();
    fx.other
        .git(&["push", "--quiet", "origin", "main:refs/heads/feature/x"]);
    let error = refusal(refname, &base);
    assert!(error.contains("no longer has it as shown"), "{error}");
    let error = refusal("refs/heads/x", &base);
    assert!(error.starts_with("Choose a remote-tracking"), "{error}");
    refusal(refname, "main");

    fx.ours.git(&["fetch", "--quiet", "origin"]);
    assert_eq!(run(refname, &new), Ok(()));
    assert_eq!(fx.there(), format!("refs/heads/main {new}\n"));
    let gone = ["rev-parse", "--verify", "--quiet", refname];
    assert!(!fx.ours.run(&gone).status.success());
    assert_eq!(fx.id("x"), base, "the local branch stays");
    // The server refuses to be left without its own branch.
    git_in(
        &fx.server,
        &["config", "receive.denyDeleteCurrent", "refuse"],
    );
    let error = refusal("refs/remotes/origin/main", &new);
    assert!(error.starts_with("'origin' did not delete it: "), "{error}");
}

#[test]
fn what_cannot_be_pushed_says_why() {
    let fx = Fx::new();
    fx.ours.git(&["switch", "--quiet", "--detach"]);
    let error = fx.refusal(|| fx.push());
    assert!(error.contains("HEAD is on no branch"), "{error}");
    fx.ours.git(&["switch", "--quiet", "--orphan", "empty"]);
    let error = fx.refusal(|| fx.push());
    assert!(error.contains("src refspec refs/heads/empty"), "{error}");
    fx.ours.git(&["switch", "--quiet", "main"]);
    fx.ours.git(&["config", "branch.main.remote", "gone"]);
    let error = fx.refusal(|| fx.push());
    assert!(error.contains("no remote named 'gone'"), "{error}");
    fx.ours.git(&["config", "--unset", "branch.main.remote"]);
    fx.ours.git(&["remote", "rename", "origin", "a"]);
    fx.ours.git(&["remote", "add", "b", "https://b.invalid/r"]);
    let error = fx.refusal(|| fx.push());
    assert!(error.contains("Nothing says to which remote"), "{error}");
    // The only one there is.
    fx.ours.git(&["remote", "remove", "b"]);
    assert!(fx.push().is_ok());
}

#[test]
fn a_hook_or_the_server_may_refuse_it() {
    let fx = Fx::new();
    fx.ours.commit_file("f.txt", "2\n", "next");
    hook(
        &fx.ours,
        "pre-push",
        "#!/bin/sh\necho no tests >&2\nexit 1\n",
    );
    let error = fx.refusal(|| fx.push());
    assert!(
        error.starts_with("The pre-push hook refused it\nno tests"),
        "{error}"
    );
    hook(&fx.ours, "pre-push", "#!/bin/sh\nexit 0\n");
    refuses(&fx.server);
    let error = fx.refusal(|| fx.push());
    assert!(
        error.starts_with("'origin/main' was refused: [remote rejected]")
            && error.contains("branch is closed"),
        "{error}"
    );
    assert_eq!(fx.follows(), None, "what was refused is not followed");
}

/// Issue #70: Git LFS sends its files from this hook, with the configuration of the user but the network of the settings.
#[test]
fn the_pre_push_hook_gets_the_network_of_the_settings() {
    let fx = Fx::new();
    let read =
        "git config --get-regexp '^(http.(proxy|sslverify)|gitmiro.test)$' > .git/network || :";
    hook(&fx.ours, "pre-push", &format!("#!/bin/sh\n{read}\n"));
    fx.ours.git(&["config", "gitmiro.test", "kept"]);
    let push = || {
        fx.push().unwrap();
        fs::read_to_string(fx.ours.path.join(".git/network")).unwrap()
    };
    assert_eq!(push(), "gitmiro.test kept\n");
    let settings = proxied(ProxyType::Socks, "proxy.example", 1080, Some("me"));
    settings::tests::CURRENT.set(Some(Settings {
        verify_ssl: false,
        ..settings
    }));
    assert_eq!(
        push(),
        "gitmiro.test kept\nhttp.proxy socks5h://me@proxy.example:1080\nhttp.sslverify false\n"
    );
}

/// Once the server has the commits, nothing says whether it took them.
#[test]
fn a_cancel_during_the_transfer_says_that_the_server_may_have_it() {
    let fx = Fx::new();
    let receive = smart_advertisement(&fx.ours, fx.server.to_str().unwrap(), "receive-pack");
    fx.ours.commit_file("f.txt", "2\n", "next");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://s3cr3t@{}/r.git", listener.local_addr().unwrap());
    fx.ours.git(&["remote", "set-url", "origin", &url]);
    let cancel = AtomicBool::new(false);
    let mutation = Mutex::new(());
    let context = Context {
        git: git_without_credential_helpers,
        mutation: &mutation,
        cancel: &cancel,
        stall: Duration::from_secs(20),
    };
    let (result, log) = thread::scope(|scope| {
        scope.spawn(|| {
            let mut connection = accept_http(&listener);
            let request = read_http_headers(&mut BufReader::new(&connection));
            assert!(request.contains("service=git-receive-pack"), "{request}");
            connection.write_all(receive.as_bytes()).unwrap();
            drop(connection);
            let connection = accept_http(&listener);
            let mut request = BufReader::new(&connection);
            assert!(read_http_headers(&mut request).starts_with("POST "));
            request.read_exact(&mut [0]).unwrap();
            cancel.store(true, Ordering::Relaxed);
            // Holds the answer until Git closes the transfer.
            let _ = request.read_to_end(&mut Vec::new());
        });
        logged(|| branch(&fx.ours.path, None, false, Force::No, &context))
    });
    assert_eq!(
        result,
        Err("'origin' may have done it already: fetch to know. Cancelled".to_owned())
    );
    assert!(log.is_empty(), "a cancel is no failure: {log:?}");
    assert_eq!(fx.follows(), None);
}

fn smart_advertisement(repo: &TempRepo, bare: &str, service: &str) -> String {
    let advertised = repo.git(&[service, "--stateless-rpc", "--advertise-refs", bare]);
    let advertised = std::str::from_utf8(&advertised.stdout).unwrap();
    let service_line = format!("# service=git-{service}\n");
    let prelude = format!("{:04x}{service_line}0000", service_line.len() + 4);
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/x-git-{service}-advertisement\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{prelude}{advertised}",
        prelude.len() + advertised.len()
    )
}

fn accept_http(listener: &TcpListener) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match listener.accept() {
            Ok((connection, _)) => {
                connection.set_nonblocking(false).unwrap();
                connection
                    .set_read_timeout(Some(Duration::from_secs(10)))
                    .unwrap();
                return connection;
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("HTTP fixture did not receive a connection: {error}"),
        }
    }
}

fn read_http_headers(reader: &mut impl BufRead) -> String {
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut header = String::new();
    loop {
        header.clear();
        if reader.read_line(&mut header).unwrap() == 0 || header == "\r\n" {
            return line;
        }
    }
}
