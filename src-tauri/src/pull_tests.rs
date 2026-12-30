//! Issue #59: a pull fetches a branch, then merges it or rebases onto it, and touches nothing else, on throwaway
//! repositories: a bare one, the remote; `ours`, which pulls; `other`, where someone else commits and pushes. Folders and
//! servers of this machine only, and no credential helper.
use super::{fetched, pull};
use crate::branches::tests::refused;
use crate::clone_tests::{git_without_credential_helpers, local_server};
use crate::conflict_blocks::tests::state;
use crate::fetch::Context;
use crate::merge::tests::last;
use crate::operation::{Operation, detect, unmerged};
use crate::regression_tests::{TempRepo, git_in};
use crate::test_dirs::TempDir;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// With a merge, with a rebase.
const WAYS: [bool; 2] = [false, true];

struct Fx {
    bare: PathBuf,
    ours: TempRepo,
    other: TempRepo,
    dir: TempDir,
}

impl Fx {
    /// `ours` and `other` on `main` at one commit, `ours` tracking `origin/main`.
    fn new() -> Self {
        let dir = TempDir::new("pull");
        let bare = dir.0.join("remote été.git");
        let url = bare.to_str().unwrap();
        git_in(&dir.0, &["init", "--quiet", "--bare", "-b", "main", url]);
        let (ours, other) = (TempRepo::new(), TempRepo::new());
        ours.commit_file("f.txt", "1\n", "base");
        ours.git(&["remote", "add", "origin", url]);
        ours.git(&["push", "--quiet", "-u", "origin", "main"]);
        other.git(&["remote", "add", "origin", url]);
        other.git(&["fetch", "--quiet", "origin"]);
        other.git(&["reset", "--quiet", "--hard", "origin/main"]);
        Self {
            bare,
            ours,
            other,
            dir,
        }
    }

    /// A commit of `other` that writes `name`, pushed to the branch `to`; returns its id.
    fn push(&self, name: &str, contents: &str, to: &str) -> String {
        self.other
            .commit_file(name, contents, &format!("write {name}"));
        let refspec = format!("HEAD:{to}");
        self.other.git(&["push", "--quiet", "origin", &refspec]);
        id(&self.other, "HEAD")
    }

    /// Pulls into `ours` a branch as the page shows it.
    fn pull(&self, name: &str, rebase: bool, autostash: bool) -> Result<bool, String> {
        pulled(&self.ours.path, name, rebase, autostash)
    }
}

fn id(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["rev-parse", revision])
}

fn context<'a>(mutation: &'a Mutex<()>, cancel: &'a AtomicBool) -> Context<'a> {
    Context {
        git: git_without_credential_helpers,
        mutation,
        cancel,
        stall: Duration::from_secs(60),
    }
}

fn pulled(root: &Path, name: &str, rebase: bool, autostash: bool) -> Result<bool, String> {
    let (mutation, cancel) = (Mutex::new(()), AtomicBool::new(false));
    let context = context(&mutation, &cancel);
    let refname = format!("refs/remotes/{name}");
    let result = pull(root, &refname, rebase, autostash, &context);
    assert!(mutation.try_lock().is_ok(), "the lock is released");
    result
}

/// What a fetch leaves alone: the branches, tags and stash, where HEAD went, the settings, the index, the files and the
/// status.
type Local = ([String; 3], Vec<u8>, BTreeMap<String, Vec<u8>>, String);

fn local(repo: &TempRepo) -> Local {
    let read = [
        &["for-each-ref", "refs/heads", "refs/tags", "refs/stash"][..],
        &["reflog"],
        &["config", "--list", "--local"],
    ];
    let state = state(repo);
    let read = read.map(|args| repo.text(args));
    (read, state.index, state.files, state.status)
}

/// To what the remote has now, not to what the last fetch saw, and whatever the settings ask for.
#[test]
fn moves_the_current_branch_and_nothing_else() {
    for rebase in WAYS {
        let fx = Fx::new();
        let old = id(&fx.ours, "HEAD");
        fx.ours.git(&["branch", "side"]);
        fx.ours.git(&["tag", "v1"]);
        fx.other.git(&["push", "--quiet", "origin", "main:gone"]);
        fx.ours.git(&["fetch", "--quiet", "origin"]);
        git_in(&fx.bare, &["branch", "-D", "gone"]);
        git_in(&fx.bare, &["tag", "remote-tag", "main"]);
        fx.ours.write("f.txt", "stashed\n");
        fx.ours.git(&["stash", "--quiet"]);
        fx.ours.write("mine.txt", "untracked\n");
        for (key, value) in [
            ("pull.rebase", "true"),
            ("pull.ff", "false"),
            ("merge.ff", "false"),
            ("branch.main.rebase", "merges"),
            ("branch.main.mergeOptions", "--squash --no-commit"),
        ] {
            fx.ours.git(&["config", key, value]);
        }
        let ([refs, _, config], _, mut files, status) = local(&fx.ours);
        fx.push("a.txt", "a\n", "main");
        let new = fx.push("b.txt", "b\n", "main");

        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));

        // The tags of what comes do come, as with any fetch.
        fx.ours.git(&["tag", "-d", "remote-tag"]);
        let after = local(&fx.ours);
        assert_eq!(id(&fx.ours, "main"), new);
        assert_eq!(after.0[0].replace(&new, &old), refs, "only main moved");
        assert_eq!((&after.0[2], &after.3), (&config, &status));
        files.insert("a.txt".to_owned(), b"a\n".to_vec());
        files.insert("b.txt".to_owned(), b"b\n".to_vec());
        assert_eq!(after.2, files);
        // Unlike a fetch, it deletes what is gone only when the settings of Git say so.
        assert_eq!(id(&fx.ours, "origin/gone"), old);
        fx.ours.git(&["config", "fetch.prune", "true"]);
        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));
        let gone = ["rev-parse", "--verify", "--quiet", "origin/gone"];
        assert!(!fx.ours.run(&gone).status.success());
    }
}

#[test]
fn merges_or_rebases_what_diverged() {
    let merge = "Merge branch 'origin/main' into main";
    for (rebase, expected) in [
        (false, &[merge, "mine", "write theirs.txt"][..]),
        (true, &["mine", "write theirs.txt"]),
    ] {
        let fx = Fx::new();
        fx.ours.commit_file("mine.txt", "mine\n", "mine");
        let theirs = fx.push("theirs.txt", "theirs\n", "main");
        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));
        assert_eq!(last(&fx.ours), expected);
        assert_eq!(id(&fx.ours, "origin/main"), theirs);
        // Nothing left to pull.
        let before = local(&fx.ours);
        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));
        assert_eq!(local(&fx.ours), before);
    }
}

/// Not only the upstream of the current branch, and whatever the refspec that brings it here.
#[test]
fn pulls_any_branch_that_a_remote_fetches() {
    let fx = Fx::new();
    let refspec = "+refs/pull/*/head:refs/remotes/origin/pr/*";
    fx.ours
        .git(&["config", "--add", "remote.origin.fetch", refspec]);
    let sources = ["refs/heads/feature/x", "refs/pull/7/head"];
    for source in sources {
        let refspec = format!("main:{source}");
        fx.other.git(&["push", "--quiet", "origin", &refspec]);
    }
    fx.ours.git(&["fetch", "--quiet", "origin"]);
    for (name, source) in ["origin/feature/x", "origin/pr/7"].iter().zip(sources) {
        let new = fx.push("a.txt", source, source);
        assert_eq!(fx.pull(name, false, false), Ok(false));
        assert_eq!(id(&fx.ours, "main"), new, "{name}");
    }
    assert_eq!(
        fx.ours
            .text(&["rev-parse", "--abbrev-ref", "main@{upstream}"]),
        "origin/main"
    );
}

#[test]
fn pulls_into_a_linked_worktree() {
    let fx = Fx::new();
    let path = fx.dir.0.join("linked");
    let name = path.to_str().unwrap();
    fx.ours
        .git(&["worktree", "add", "--quiet", "-b", "linked", name]);
    let old = id(&fx.ours, "main");
    let new = fx.push("a.txt", "a\n", "main");
    assert_eq!(pulled(&path, "origin/main", false, false), Ok(false));
    assert_eq!(id(&fx.ours, "linked"), new);
    assert_eq!(id(&fx.ours, "main"), old);
}

#[test]
fn a_conflict_leaves_the_merge_or_the_rebase_in_progress() {
    for rebase in WAYS {
        let fx = Fx::new();
        fx.ours.commit_file("f.txt", "mine\n", "mine");
        fx.push("f.txt", "theirs\n", "main");
        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));
        let conflicts = unmerged(&fx.ours.path).unwrap();
        assert_eq!(conflicts.len(), 1);
        let state = detect(&fx.ours.path, conflicts).unwrap();
        assert!(
            match &state.operation {
                Operation::Merge { .. } => !rebase,
                Operation::Rebase(_) => rebase,
                _ => false,
            },
            "{state:?}"
        );
        // Another one waits for its end, and does not even go to the server.
        fx.push("more.txt", "more\n", "main");
        let error = refused(&fx.ours, || fx.pull("origin/main", rebase, false).map(drop));
        let expected = "Not pulled: A Git operation is in progress: ";
        assert!(error.starts_with(expected), "{error}");
    }
}

#[test]
fn the_local_changes_are_put_aside_when_asked() {
    for rebase in WAYS {
        let fx = Fx::new();
        fx.push("f.txt", "theirs\n", "main");
        fx.ours.write("f.txt", "my own\n");
        let before = local(&fx.ours);
        let error = fx.pull("origin/main", rebase, false).unwrap_err();
        assert!(error.starts_with("Fetched, but not pulled: "), "{error}");
        assert_eq!(local(&fx.ours), before);
        // They conflict with what was pulled.
        assert_eq!(fx.pull("origin/main", rebase, true), Ok(true));
        assert_eq!(id(&fx.ours, "main"), id(&fx.other, "main"));
        assert_eq!(fx.ours.text(&["show", "stash@{0}:f.txt"]), "my own");
    }
}

#[test]
fn nothing_is_fetched_for_a_branch_that_cannot_be_pulled() {
    let fx = Fx::new();
    fx.ours.git(&["remote", "set-head", "origin", "main"]);
    fx.ours
        .git(&["update-ref", "refs/remotes/removed/main", "main"]);
    fx.push("a.txt", "a\n", "main");
    let (mutation, cancel) = (Mutex::new(()), AtomicBool::new(false));
    let context = context(&mutation, &cancel);
    let refusal = |refname: &str, expected: &str| {
        let error = refused(&fx.ours, || {
            pull(&fx.ours.path, refname, false, false, &context).map(drop)
        });
        assert!(error.contains(expected), "{refname}: {error}");
    };
    for (refname, expected) in [
        ("refs/heads/main", "no remote fetches"),
        ("--upload-pack=x", "Choose a remote-tracking branch"),
        (
            "refs/remotes/origin/HEAD",
            "Choose a remote-tracking branch",
        ),
        ("refs/remotes/removed/main", "no remote fetches"),
    ] {
        refusal(refname, expected);
    }

    let url = fx.ours.text(&["remote", "get-url", "origin"]);
    for (key, value, expected) in [
        (
            "remote.origin.fetch",
            "^refs/heads/main",
            "no remote fetches",
        ),
        (
            "remote.origin.fetch",
            "+refs/heads/*:refs/heads/*",
            "may write outside",
        ),
        ("url.ext::sh -c x.insteadOf", &url, "remote helper"),
    ] {
        fx.ours.git(&["config", "--add", key, value]);
        refusal("refs/remotes/origin/main", expected);
        let unset = ["config", "--fixed-value", "--unset", key, value];
        fx.ours.git(&unset);
    }
}

/// Its last known commit is not taken for what the remote has, and the other branches are not fetched either.
#[test]
fn a_branch_deleted_on_the_remote_is_an_error() {
    let fx = Fx::new();
    fx.other.git(&["push", "--quiet", "origin", "main:old"]);
    fx.ours.git(&["fetch", "--quiet", "origin"]);
    git_in(&fx.bare, &["branch", "-D", "old"]);
    fx.push("a.txt", "a\n", "main");
    assert_eq!(
        refused(&fx.ours, || fx.pull("origin/old", false, false).map(drop)),
        "Not pulled: 'origin/old' no longer exists on 'origin'"
    );
}

/// Whatever this computer already had of the branch, and with the others of its remote.
#[test]
fn the_fetch_says_what_the_remote_has() {
    let fx = Fx::new();
    let old = id(&fx.ours, "main");
    fx.other.git(&["push", "--quiet", "origin", "main:other"]);
    let new = fx.push("a.txt", "a\n", "main");
    let (mutation, cancel) = (Mutex::new(()), AtomicBool::new(false));
    let context = context(&mutation, &cancel);
    for _ in 0..2 {
        let id = fetched(&fx.ours.path, "refs/remotes/origin/main", &context);
        assert_eq!(id, Ok(new.clone()));
    }
    assert_eq!(id(&fx.ours, "origin/main"), new);
    assert_eq!(id(&fx.ours, "origin/other"), old);
}

/// By a rebase too, which Git allows.
#[test]
fn an_unsigned_commit_is_refused_when_the_settings_ask_for_signatures() {
    let fx = Fx::new();
    fx.ours.git(&["config", "merge.verifySignatures", "true"]);
    // Nothing new to check.
    assert_eq!(fx.pull("origin/main", true, false), Ok(false));
    fx.push("a.txt", "a\n", "main");
    let before = local(&fx.ours);
    for rebase in WAYS {
        let error = fx.pull("origin/main", rebase, false).unwrap_err();
        assert!(error.contains("GPG signature"), "{error}");
        assert_eq!(local(&fx.ours), before);
    }

    let [key, signers] = ["key", "signers"].map(|name| fx.dir.0.join(name));
    let made = Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-C", "", "-f"])
        .arg(&key)
        .status();
    assert!(made.unwrap().success());
    let public = fs::read_to_string(key.with_extension("pub")).unwrap();
    fs::write(&signers, format!("* {public}")).unwrap();
    let signers = signers.to_str().unwrap();
    fx.ours
        .git(&["config", "gpg.ssh.allowedSignersFile", signers]);
    for (name, value) in [
        ("gpg.format", "ssh"),
        ("user.signingKey", key.to_str().unwrap()),
        ("commit.gpgSign", "true"),
    ] {
        fx.other.git(&["config", name, value]);
    }
    let signed = fx.push("b.txt", "b\n", "main");
    assert_eq!(fx.pull("origin/main", true, false), Ok(false));
    assert_eq!(id(&fx.ours, "main"), signed);
}

/// `submodule.recurse` does not apply to a merge or a rebase, but Git may switch branches for a rebase.
#[test]
fn the_submodules_stay_where_they_are() {
    let sub = TempRepo::new();
    sub.commit_file("s.txt", "1\n", "first");
    let first = id(&sub, "HEAD");
    sub.commit_file("s.txt", "2\n", "second");
    let bump = format!("160000,{},sm", id(&sub, "HEAD"));
    for rebase in WAYS {
        let fx = Fx::new();
        let url = sub.path.to_str().unwrap();
        let allow = "protocol.file.allow=always";
        fx.ours
            .git(&["-c", allow, "submodule", "--quiet", "add", url, "sm"]);
        let sm = fx.ours.path.join("sm");
        git_in(&sm, &["checkout", "--quiet", &first]);
        fx.ours.git(&["commit", "--quiet", "-am", "add sm"]);
        fx.ours.git(&["push", "--quiet", "origin", "main"]);
        fx.ours.commit_file("mine.txt", "mine\n", "mine");
        fx.ours.git(&["config", "submodule.recurse", "true"]);
        fx.other.git(&["pull", "--quiet", "origin", "main"]);
        fx.other.git(&["update-index", "--cacheinfo", &bump]);
        fx.other.git(&["commit", "--quiet", "-m", "bump sm"]);
        fx.other.git(&["push", "--quiet", "origin", "main"]);
        assert_eq!(fx.pull("origin/main", rebase, false), Ok(false));
        assert_eq!(id(&fx.ours, "main:sm"), id(&sub, "HEAD"));
        let head = git_in(&sm, &["rev-parse", "HEAD"]).stdout;
        assert_eq!(head, format!("{first}\n").into_bytes(), "rebase={rebase}");
    }
}

#[test]
fn a_cancel_stops_the_fetch() {
    let fx = Fx::new();
    let url = format!("http://127.0.0.1:{}/r.git", local_server(None));
    fx.ours.git(&["remote", "set-url", "origin", &url]);
    let (mutation, cancel) = (Mutex::new(()), AtomicBool::new(false));
    let context = context(&mutation, &cancel);
    let started = Instant::now();
    let error = refused(&fx.ours, || {
        thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(500));
                cancel.store(true, Ordering::Relaxed);
            });
            let main = "refs/remotes/origin/main";
            pull(&fx.ours.path, main, false, false, &context).map(drop)
        })
    });
    assert_eq!(error, "Not pulled: Cancelled");
    assert!(started.elapsed() < Duration::from_secs(20));
}

#[test]
fn a_failed_sign_in_shows_no_secret() {
    let port = local_server(Some(
        "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"GitMiro\"\r\n\
         Content-Length: 0\r\nConnection: close\r\n\r\n",
    ));
    let fx = Fx::new();
    let url = format!("http://user:s3cr3t-u@127.0.0.1:{port}/r.git?token=s3cr3t-q");
    fx.ours.git(&["remote", "set-url", "origin", &url]);
    let error = refused(&fx.ours, || fx.pull("origin/main", false, false).map(drop));
    assert!(error.contains("Authentication failed"), "{error}");
    assert!(!error.contains("s3cr3t"), "{error}");
}

#[test]
fn blocks_index_and_branch_writers_only_while_a_pull_runs() {
    let repository = crate::Repository::default();
    let start = |id: &str, blocks| repository.fetches.start(id, blocks);
    assert!(crate::not_blocked(&repository).is_ok());
    let fetch = start("fetch-1", None).unwrap();
    assert!(
        crate::not_blocked(&repository).is_ok(),
        "a fetch does not block them"
    );
    assert!(
        start("pull-1", Some("A pull")).is_err(),
        "one network operation at a time"
    );
    drop(fetch);
    let pull = start("pull-1", Some("A pull")).unwrap();
    let error = crate::not_blocked(&repository).unwrap_err();
    assert!(error.contains("A pull is running"), "{error}");
    assert!(repository.fetches.cancel("pull-1"), "cancel_fetch names it");
    drop(pull);
    assert!(
        crate::not_blocked(&repository).is_ok(),
        "released whatever the way it ended"
    );
}
