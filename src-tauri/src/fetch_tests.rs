//! GM-93: fetches on throwaway repositories, local bare repositories and HTTP servers on 127.0.0.1; never the network, never a
//! credential helper. Every fetch checks that HEAD, local branches, the stash, the config, the index, the working tree and the
//! status are unchanged, and that no tag of this repository moved or went (`Kept`).
use super::{Context, Fetches, check_fetch_url, fetch};
use crate::clone_tests::{git_without_credential_helpers, local_server};
use crate::conflict_blocks::tests::state;
use crate::recovery::tests::hook;
use crate::regression_tests::TempRepo;
use crate::remotes::list;
use crate::test_dirs::TempDir;
use std::{
    collections::BTreeMap,
    fs,
    net::TcpListener,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

const SECRET: &str = "s3cr3t";
const STALL: Duration = Duration::from_secs(60);

/// A bare repository in a folder whose name has spaces and non-ASCII characters.
struct Upstream {
    bare: PathBuf,
    _dir: TempDir,
}

impl Upstream {
    /// `main`, `gone`, `keep`, `tmp/x` and the tag `up1`.
    fn new() -> Self {
        let work = TempRepo::new();
        work.commit_file("u.txt", "1\n", "u1");
        for branch in ["gone", "keep", "tmp/x"] {
            work.git(&["branch", branch]);
        }
        work.git(&["tag", "up1"]);
        let dir = TempDir::new("gm93");
        let bare = dir.0.join("up stream été.git");
        work.git(&[
            "clone",
            "--quiet",
            "--bare",
            "--",
            ".",
            bare.to_str().unwrap(),
        ]);
        Self { bare, _dir: dir }
    }

    fn url(&self) -> &str {
        self.bare.to_str().unwrap()
    }

    /// Runs Git in the bare repository.
    fn git(&self, args: &[&str]) {
        crate::regression_tests::git_in(&self.bare, args);
    }

    fn id(&self, revision: &str) -> String {
        let output = crate::regression_tests::git_in(&self.bare, &["rev-parse", revision]);
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    /// A new commit on `branch` in the bare repository, on top of it (`forced`: on its parent's tree, unrelated).
    fn advance(&self, branch: &str, forced: bool) -> String {
        let parent = self.id(branch);
        let tree = format!("{branch}^{{tree}}");
        // A bare repository has no identity of its own on a machine without a global one.
        let mut args = vec![
            "-c",
            "user.name=GitMiro Test",
            "-c",
            "user.email=gitmiro-test@example.invalid",
            "commit-tree",
            "-m",
            "next",
            &tree,
        ];
        if !forced {
            args.extend(["-p", &parent]);
        }
        let output = crate::regression_tests::git_in(&self.bare, &args);
        let id = String::from_utf8(output.stdout).unwrap().trim().to_owned();
        self.git(&["update-ref", &format!("refs/heads/{branch}"), &id]);
        id
    }
}

/// `main`, `side`, two tags, a stash and local changes: staged, unstaged and untracked.
fn repo_with_work() -> TempRepo {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", "one\n", "one");
    repo.git(&["branch", "side"]);
    repo.git(&["tag", "v1"]);
    repo.git(&["tag", "-a", "-m", "annotated", "v2"]);
    repo.write("f.txt", "stashed\n");
    repo.git(&["stash", "--quiet"]);
    repo.write("staged.txt", "staged\n");
    repo.git(&["add", "staged.txt"]);
    repo.write("f.txt", "edited\n");
    repo.write("untracked.txt", "untracked\n");
    repo
}

/// What a fetch must never change. Objects and FETCH_HEAD are not in it: a fetch adds to them.
#[derive(Debug, PartialEq)]
struct Kept {
    head: String,
    refs: String,
    config: Vec<u8>,
    index: Vec<u8>,
    files: BTreeMap<String, Vec<u8>>,
    status: String,
}

fn kept(repo: &TempRepo) -> Kept {
    let state = state(repo);
    Kept {
        head: fs::read_to_string(repo.path.join(".git/HEAD")).unwrap(),
        // The tags of `repo_with_work`: others may come.
        refs: refs(
            repo,
            &["refs/heads", "refs/stash", "refs/tags/v1", "refs/tags/v2"],
        ),
        config: fs::read(repo.path.join(".git/config")).unwrap(),
        index: state.index,
        files: state.files,
        status: state.status,
    }
}

fn refs(repo: &TempRepo, folders: &[&str]) -> String {
    let format = "--format=%(refname) %(objectname)";
    repo.text(&[&["for-each-ref", format], folders].concat())
}

/// The remote-tracking branches, without `refs/remotes/`.
fn followed(repo: &TempRepo) -> Vec<String> {
    let format = "--format=%(refname:lstrip=2)";
    let text = repo.text(&["for-each-ref", format, "refs/remotes"]);
    text.lines().map(str::to_owned).collect()
}

fn id(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["rev-parse", revision])
}

fn run(
    repo: &TempRepo,
    remote: Option<&str>,
    cancel: &AtomicBool,
    stall: Duration,
) -> Result<(), String> {
    let context = Context {
        git: git_without_credential_helpers,
        mutation: &Mutex::new(()),
        cancel,
        stall,
    };
    let before = kept(repo);
    let result = fetch(&repo.path, remote, &context);
    assert_eq!(kept(repo), before, "{result:?}");
    result
}

fn fetched(repo: &TempRepo, remote: Option<&str>) -> Result<(), String> {
    run(repo, remote, &AtomicBool::new(false), STALL)
}

/// A local port nothing listens on.
fn closed_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn a_fetch_brings_what_is_new_and_deletes_what_is_gone() {
    let (up, other) = (Upstream::new(), Upstream::new());
    let repo = repo_with_work();
    repo.git(&["remote", "add", "origin", up.url()]);
    repo.git(&["remote", "add", "other", other.url()]);
    fetched(&repo, Some("origin")).unwrap();
    let all = ["gone", "keep", "main", "tmp/x"];
    assert_eq!(followed(&repo), all.map(|name| format!("origin/{name}")));
    fetched(&repo, None).unwrap();
    assert_eq!(followed(&repo).len(), 8);
    assert_eq!(id(&repo, "up1"), up.id("up1"), "a tag of what came");

    // Whatever the settings of Git, except for the tags: those that are not on the server stay, and none moves.
    for (key, value) in [
        ("fetch.prune", "false"),
        ("remote.origin.prune", "false"),
        ("fetch.pruneTags", "true"),
        ("remote.origin.pruneTags", "true"),
    ] {
        repo.git(&["config", key, value]);
    }
    let tag = id(&repo, "up1");
    up.git(&["branch", "-D", "gone"]);
    let main = up.advance("main", false);
    up.git(&["tag", "--force", "up1", "main"]);
    up.git(&["tag", "v1", "main"]);
    up.git(&["tag", "new", "main"]);
    // A folder in place of a branch, then a branch in place of a folder.
    up.git(&["branch", "-m", "keep", "keep/2"]);
    up.git(&["branch", "-m", "tmp/x", "tmp"]);
    fetched(&repo, Some("origin")).unwrap();
    let left = followed(&repo);
    assert_eq!(left[..3], ["origin/keep/2", "origin/main", "origin/tmp"]);
    assert_eq!(left.len(), 7, "those of the other remote stay: {left:?}");
    assert_eq!(id(&repo, "origin/main"), main);
    assert_eq!(id(&repo, "new"), main);
    assert_eq!(id(&repo, "up1"), tag);
}

#[test]
fn a_remote_that_fails_does_not_stop_the_next_ones() {
    let (a, b) = (Upstream::new(), Upstream::new());
    let repo = repo_with_work();
    let down = format!("http://127.0.0.1:{}/r.git", closed_port());
    let missing = a._dir.0.join("missing.git");
    for (name, url) in [
        ("a", a.url()),
        ("down", &down),
        ("missing", missing.to_str().unwrap()),
        ("b", b.url()),
    ] {
        repo.git(&["remote", "add", name, url]);
    }
    let error = fetched(&repo, None).unwrap_err();
    assert!(
        error.starts_with("Could not fetch 'down': ") && error.contains("unable to access"),
        "{error}"
    );
    assert!(error.contains("\nCould not fetch 'missing': "), "{error}");
    assert_eq!(error.matches("Could not fetch").count(), 2, "{error}");
    assert_eq!(followed(&repo).len(), 8);
}

#[test]
fn a_repository_without_the_remote_has_nothing_to_fetch() {
    let repo = repo_with_work();
    let error = fetched(&repo, None).unwrap_err();
    assert!(error.contains("no remote: add one first"), "{error}");
    let error = fetched(&repo, Some("origin")).unwrap_err();
    assert!(error.contains("no remote named 'origin'"), "{error}");
}

#[test]
fn refuses_refspecs_and_remotes_that_write_outside_their_namespace() {
    let up = Upstream::new();
    let repo = repo_with_work();
    for (name, refspec) in [
        ("victim", "+refs/heads/main:refs/heads/side"),
        ("tags", "+refs/tags/*:refs/tags/*"),
        ("mirror", "+refs/*:refs/*"),
        ("sneaky", "+refs/heads/*:refs/remotes/origin/*"),
        ("origin", "+refs/heads/*:refs/remotes/origin/*"),
    ] {
        repo.git(&["config", &format!("remote.{name}.url"), up.url()]);
        repo.git(&["config", &format!("remote.{name}.fetch"), refspec]);
    }
    repo.git(&["config", "remote.mirror.mirror", "fetch"]);
    // Nested namespaces, and a name that is one folder with another on Windows and macOS.
    // Written with git config: recent Git refuses `git remote add` for them.
    for name in ["team", "team/a", "Origin"] {
        repo.git(&["config", &format!("remote.{name}.url"), up.url()]);
        repo.git(&[
            "config",
            &format!("remote.{name}.fetch"),
            &format!("+refs/heads/*:refs/remotes/{name}/*"),
        ]);
    }

    let error = fetched(&repo, None).unwrap_err();

    let refusals = [
        ("victim", "may write outside"),
        ("tags", "may write outside"),
        ("mirror", ""),
        ("sneaky", ""),
        ("origin", "'sneaky'"),
        ("team", "overlap"),
        ("team/a", ""),
        ("Origin", ""),
    ];
    assert_eq!(error.lines().count(), refusals.len(), "{error}");
    for (name, expected) in refusals {
        let start = format!("Could not fetch '{name}': GitMiro does not fetch it: ");
        let said = error.lines().find(|said| said.starts_with(&start));
        assert!(said.is_some_and(|said| said.contains(expected)), "{error}");
    }
    assert!(followed(&repo).is_empty());
}

#[test]
fn honours_custom_negative_and_forced_refspecs() {
    let up = Upstream::new();
    let repo = repo_with_work();
    repo.git(&["remote", "add", "origin", up.url()]);
    for refspec in [
        "^refs/heads/tmp/*",
        // Not forced: a rewritten `keep` is refused.
        "refs/heads/keep:refs/remotes/origin/pinned",
    ] {
        repo.git(&["config", "--add", "remote.origin.fetch", refspec]);
    }
    fetched(&repo, Some("origin")).unwrap();
    let names = ["gone", "keep", "main", "pinned"];
    assert_eq!(followed(&repo), names.map(|name| format!("origin/{name}")));
    let pinned = id(&repo, "origin/pinned");
    // Left by an earlier refspec, now excluded: it stays (docs/gm93 probe 5).
    repo.git(&["update-ref", "refs/remotes/origin/tmp/old", &pinned]);

    // What is refused does not keep the others from coming.
    let rewritten = ["keep", "main"].map(|branch| up.advance(branch, true));
    let error = fetched(&repo, Some("origin")).unwrap_err();
    assert!(error.contains("rejected"), "{error}");
    let now = ["keep", "main"].map(|branch| id(&repo, &format!("origin/{branch}")));
    assert_eq!(now, rewritten);
    assert_eq!(id(&repo, "origin/pinned"), pinned);
    assert_eq!(id(&repo, "origin/tmp/old"), pinned);
}

/// GM-105: with the refspecs on the command line, Git 2.48 and 2.49 create, and with followRemoteHEAD=always move,
/// refs/remotes/<name>/HEAD. GitMiro runs every fetch with remote.<name>.followRemoteHEAD=never, whatever the config
/// and the remote name. The hook records the setting Git ran with, so the fix is checked on every Git version, not only
/// on those that would write the ref.
#[test]
fn never_creates_or_moves_the_remote_head_whatever_follow_remote_head_says() {
    let up = Upstream::new();
    let repo = repo_with_work();
    repo.git(&["remote", "add", "origin", up.url()]);
    // '.' and '=' in a remote name: `-c` would split the key at the '='.
    repo.git(&["config", "remote.x.y=z.url", up.url()]);
    repo.git(&[
        "config",
        "remote.x.y=z.fetch",
        "+refs/heads/*:refs/remotes/x.y=z/*",
    ]);
    fetched(&repo, Some("origin")).unwrap();
    repo.git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/keep",
    ]);
    for name in ["origin", "x.y=z"] {
        repo.git(&[
            "config",
            &format!("remote.{name}.followRemoteHEAD"),
            "always",
        ]);
    }
    hook(
        &repo,
        "reference-transaction",
        "#!/bin/sh\ncat >/dev/null\nif [ \"$1\" = prepared ]; then git config --show-scope --get-regexp \
         'followremotehead$' >> \"$(git rev-parse --git-dir)/follow-remote-head\"; fi\n",
    );
    let next = up.advance("main", false);

    fetched(&repo, None).unwrap();

    assert_eq!(id(&repo, "origin/main"), next);
    assert_eq!(id(&repo, "x.y=z/main"), next);
    assert_eq!(
        repo.text(&["symbolic-ref", "refs/remotes/origin/HEAD"]),
        "refs/remotes/origin/keep"
    );
    assert!(!followed(&repo).contains(&"x.y=z/HEAD".to_owned()));
    let seen = fs::read_to_string(repo.path.join(".git/follow-remote-head")).unwrap();
    for name in ["origin", "x.y=z"] {
        assert!(
            seen.contains(&format!("command\tremote.{name}.followremotehead never")),
            "{seen}"
        );
    }
}

#[test]
fn refuses_urls_transports_and_names_it_cannot_bound() {
    let up = Upstream::new();
    let repo = repo_with_work();
    let marker = repo.path.join(".git").join("pwned");
    let touch = format!("touch '{}'", marker.to_str().unwrap().replace('\\', "/"));
    // Rewritten to a remote helper that runs a command, and to a refused transport.
    repo.git(&[
        "config",
        "url.ext::sh -c touch% pwned.insteadOf",
        "https://helper.invalid/",
    ]);
    repo.git(&["remote", "add", "helper", "https://helper.invalid/r.git"]);
    repo.git(&[
        "config",
        "url.git://example.invalid/.insteadOf",
        "https://plain.invalid/",
    ]);
    repo.git(&["remote", "add", "plain", "https://plain.invalid/r.git"]);
    for (name, key, value) in [
        ("vcs", "vcs", "foo"),
        ("dash", "url", "-oProxyCommand=touch pwned"),
        ("drive", "url", "C:relative"),
    ] {
        repo.git(&[
            "config",
            &format!("remote.{name}.fetch"),
            &format!("+refs/heads/*:refs/remotes/{name}/*"),
        ]);
        repo.git(&["config", &format!("remote.{name}.{key}"), value]);
    }
    repo.git(&["config", "remote.vcs.url", up.url()]);
    // No URL: Git would fetch from the folder `nourl` of the working tree (docs/gm93 probe 8).
    repo.git(&[
        "config",
        "remote.nourl.fetch",
        "+refs/heads/*:refs/remotes/nourl/*",
    ]);
    // A name Windows cannot store as a ref folder.
    repo.git(&["remote", "add", "nul", up.url()]);
    // An upload-pack command from the config is overridden.
    repo.git(&["remote", "add", "pack", up.url()]);
    repo.git(&[
        "config",
        "remote.pack.uploadpack",
        &format!("{touch}; git-upload-pack"),
    ]);

    let error = fetched(&repo, None).unwrap_err();

    let refusals = [
        ("helper", "remote helper"),
        ("plain", "'git://'"),
        ("vcs", "remote helper 'foo'"),
        ("dash", "starts with '-'"),
        ("drive", "drive-relative"),
        ("nul", "folder name on Windows"),
    ];
    assert_eq!(error.lines().count(), refusals.len(), "{error}");
    for (line, (name, expected)) in error.lines().zip(refusals) {
        let start = format!("Could not fetch '{name}': GitMiro does not fetch it: ");
        assert!(
            line.starts_with(&start) && line.contains(expected),
            "{line}"
        );
    }
    assert!(followed(&repo).iter().all(|name| name.starts_with("pack/")));
    assert_eq!(id(&repo, "pack/main"), up.id("main"));
    // Only when asked for by its name.
    let error = fetched(&repo, Some("nourl")).unwrap_err();
    assert!(error.contains("no URL"), "{error}");
    assert!(!marker.exists() && !repo.path.join("pwned").exists());
}

#[test]
fn checks_fetch_urls() {
    for url in [
        "https://h/r.git",
        "https://user:token@h/r.git?x=1",
        "ssh://git@h:2222/r.git",
        "git@host:team/r.git",
        "file:///srv/r.git",
        "../relative.git",
        "relative",
    ] {
        assert_eq!(check_fetch_url(url), Ok(()), "{url}");
    }
    for url in [
        "",
        "ext::sh -c x",
        "fd::3",
        "git://h/r.git",
        "ftp://h/r.git",
        "-u",
        "ssh://-oProxyCommand=x/r",
        "ssh://%2dx@h/r",
        "-x@host:r",
        "u@-x:r",
        "C:relative",
        "https://h/r\n",
    ] {
        assert!(check_fetch_url(url).is_err(), "{url:?}");
    }
}

#[test]
fn an_authentication_failure_shows_no_secret() {
    let port = local_server(Some(
        "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"GitMiro\"\r\n\
         Content-Length: 0\r\nConnection: close\r\n\r\n",
    ));
    let repo = repo_with_work();
    let direct = format!("http://user:{SECRET}-u@127.0.0.1:{port}/r.git?token={SECRET}-q");
    repo.git(&["remote", "add", "direct", &direct]);
    let rewritten =
        format!("url.http://tok:{SECRET}-w@127.0.0.1:{port}/w.git?k={SECRET}-k#{SECRET}-f");
    let from = "https://example.invalid/w";
    repo.git(&["config", &format!("{rewritten}.insteadOf"), from]);
    repo.git(&["remote", "add", "rewritten", from]);

    let error = fetched(&repo, None).unwrap_err();
    assert!(!error.contains(SECRET), "{error}");
    for name in ["direct", "rewritten"] {
        let start = format!("Could not fetch '{name}': Authentication failed");
        assert!(error.contains(&start), "{error}");
    }
    assert!(error.contains("127.0.0.1"), "still named: {error}");
}

#[test]
fn stops_a_stalled_transfer() {
    let up = Upstream::new();
    let repo = repo_with_work();
    let slow = format!("http://127.0.0.1:{}/r.git", local_server(None));
    repo.git(&["remote", "add", "slow", &slow]);
    repo.git(&["remote", "add", "origin", up.url()]);
    let started = Instant::now();
    let never = AtomicBool::new(false);
    let error = run(&repo, None, &never, Duration::from_secs(2)).unwrap_err();
    assert!(error.contains("Operation too slow"), "{error}");
    assert_eq!(error.matches("Could not fetch").count(), 1, "{error}");
    assert_eq!(followed(&repo).len(), 4);
    assert!(started.elapsed() < Duration::from_secs(30));
}

#[test]
fn a_cancel_stops_the_running_fetch_and_starts_no_other() {
    let up = Upstream::new();
    let repo = repo_with_work();
    let hangs = format!("http://127.0.0.1:{}/r.git", local_server(None));
    for (name, url) in [("first", up.url()), ("hangs", &hangs), ("last", up.url())] {
        repo.git(&["remote", "add", name, url]);
    }
    let cancel = AtomicBool::new(false);
    let started = Instant::now();
    let fetched_first = repo.path.join(".git/refs/remotes/first/main");
    let error = thread::scope(|scope| {
        scope.spawn(|| {
            while !fetched_first.exists() && started.elapsed() < STALL {
                thread::sleep(Duration::from_millis(20));
            }
            thread::sleep(Duration::from_millis(500));
            cancel.store(true, Ordering::Relaxed);
        });
        run(&repo, None, &cancel, STALL).unwrap_err()
    });
    assert_eq!(error, "Could not fetch 'hangs': Cancelled\nCancelled");
    assert!(started.elapsed() < Duration::from_secs(30));
    // What came stays.
    let names = followed(&repo);
    assert_eq!(names.len(), 4);
    assert!(names.iter().all(|name| name.starts_with("first/")));
}

#[test]
fn a_cancel_sent_before_the_fetch_starts_still_applies() {
    let up = Upstream::new();
    let repo = repo_with_work();
    repo.git(&["remote", "add", "a", up.url()]);
    repo.git(&["remote", "add", "b", up.url()]);
    let fetches = Fetches::default();
    assert!(!fetches.cancel("op-early"), "nothing running yet");
    let running = fetches.start("op-early", None).unwrap();
    assert_eq!(
        run(&repo, None, &running.cancel, STALL),
        Err("Cancelled".to_owned())
    );
    assert!(followed(&repo).is_empty());
}

#[test]
fn runs_one_operation_at_a_time_and_cancels_only_the_one_named() {
    let fetches = Fetches::default();
    let start = |id: &str| fetches.start(id, None);
    for bad in ["", "a b", "x;y", &"x".repeat(65)] {
        assert!(start(bad).is_err(), "{bad:?}");
    }
    let first = start("op-1").unwrap();
    assert!(fetches.running());
    assert!(start("op-2").is_err_and(|error| error.contains("already running")));
    assert!(!fetches.cancel("op-2"), "another id does nothing to op-1");
    assert!(!first.cancel.load(Ordering::Relaxed));
    assert!(
        fetches.cancel("op-1") && fetches.cancel("op-1"),
        "idempotent"
    );
    assert!(first.cancel.load(Ordering::Relaxed));
    drop(first);
    assert!(!fetches.running(), "freed whatever the way it ended");
    // A cancel for a finished operation never reaches the next one (ids are unique: the page draws them).
    assert!(!fetches.cancel("op-1"));
    let third = start("op-3").unwrap();
    assert!(!third.cancel.load(Ordering::Relaxed));
    drop(third);
    assert!(start("op-2").is_ok());
}

/// `fetch.bundleURI` makes Git download a bundle before fetching and write `refs/bundles/` (probed): refused from
/// every config file Git reads, before Git runs, without showing the address.
#[test]
fn refuses_to_fetch_while_fetch_bundle_uri_is_set() {
    let up = Upstream::new();
    up.advance("main", false);
    let up_main = up.id("main");
    let dir = TempDir::new("gm93-bundle");
    let bundle = dir.0.join("all-secret.bundle");
    up.git(&["bundle", "create", bundle.to_str().unwrap(), "--all"]);
    let bundle = bundle.to_str().unwrap().to_owned();

    for scope in [
        "repository",
        "a file the repository config includes",
        "worktree",
    ] {
        let repo = repo_with_work();
        repo.git(&["remote", "add", "origin", up.url()]);
        match scope {
            "repository" => {
                repo.git(&["config", "fetch.bundleURI", &bundle]);
            }
            "worktree" => {
                repo.git(&["config", "extensions.worktreeConfig", "true"]);
                repo.git(&["config", "--worktree", "fetch.bundleURI", &bundle]);
            }
            _ => {
                fs::write(
                    repo.path.join(".git/extra.cfg"),
                    format!("[fetch]\n\tbundleURI = {}\n", bundle.replace('\\', "/")),
                )
                .unwrap();
                repo.git(&["config", "include.path", "extra.cfg"]);
            }
        }
        let blocked = list(&repo.path).unwrap().remotes[0]
            .fetch_blocked
            .clone()
            .unwrap();
        assert!(
            blocked.starts_with(&format!("fetch.bundleURI is set ({scope} config)")),
            "{blocked}"
        );
        let error = fetched(&repo, None).unwrap_err();
        assert!(error.contains("fetch.bundleURI is set"), "{error}");
        assert!(!error.contains("all-secret"), "{error}");
        assert_eq!(refs(&repo, &["refs/remotes", "refs/bundles"]), "");
        assert!(
            !repo.path.join(".git/FETCH_HEAD").exists(),
            "nothing was transferred"
        );
        assert!(
            !repo.run(&["cat-file", "-e", &up_main]).status.success(),
            "no object was received"
        );
    }

    // An empty value turns it off, as in Git: fetched, and no bundle is read.
    let repo = repo_with_work();
    repo.git(&["remote", "add", "origin", up.url()]);
    repo.git(&["config", "fetch.bundleURI", ""]);
    fetched(&repo, None).unwrap();
    assert_eq!(id(&repo, "origin/main"), up_main);
    assert_eq!(refs(&repo, &["refs/bundles"]), "");
}
