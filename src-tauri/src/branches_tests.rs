//! GM-87, GM-88: the list of the branches, and what the page does with them, on throwaway repositories. Every refusal compares
//! HEAD, every ref, the config, the index (bytes and stages), the object count, every working tree file (ignored ones
//! included) and the status before and after.
use super::{
    Branch, Head, Shown, checkout, create, create_tracking, delete, delete_gone, detach,
    fingerprint, list, rename, set_upstream,
};
use crate::conflict_blocks::tests::{State, state};
use crate::recovery::tests::hook;
use crate::regression_tests::TempRepo;
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Debug, PartialEq)]
pub(crate) struct Everything {
    head: String,
    refs: String,
    config: Vec<u8>,
    state: State,
}

pub(crate) fn everything(repo: &TempRepo) -> Everything {
    Everything {
        head: fs::read_to_string(repo.path.join(".git/HEAD")).unwrap(),
        refs: repo.text(&[
            "for-each-ref",
            "--format=%(refname) %(objectname) %(symref)",
        ]),
        config: fs::read(repo.path.join(".git/config")).unwrap(),
        state: state(repo),
    }
}

/// Runs `action`, requires it to be refused and to change nothing; returns the error.
pub(crate) fn refused(repo: &TempRepo, action: impl FnOnce() -> Result<(), String>) -> String {
    let before = everything(repo);
    let error = action().expect_err("the action must be refused");
    assert_eq!(
        everything(repo),
        before,
        "a refusal must change nothing ({error})"
    );
    error
}

fn id(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["rev-parse", revision])
}

fn local<'a>(branches: &'a [Branch], name: &str) -> &'a Branch {
    branches
        .iter()
        .find(|branch| branch.name == name)
        .unwrap_or_else(|| panic!("no branch {name}"))
}

fn on(repo: &TempRepo) -> String {
    repo.text(&["symbolic-ref", "HEAD"])
}

/// `main` with two commits (`f.txt`: one, then two), `old` on the first.
fn two_commits() -> TempRepo {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", "one\n", "one");
    repo.git(&["branch", "old"]);
    repo.commit_file("f.txt", "two\n", "two");
    repo
}

/// `two_commits` with a remote `origin` (never fetched) whose remote-tracking refs are written by hand.
fn with_remote() -> TempRepo {
    let repo = two_commits();
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repo.git",
    ]);
    let (one, two) = (id(&repo, "old"), id(&repo, "main"));
    repo.git(&["update-ref", "refs/remotes/origin/main", &one]);
    repo.git(&["update-ref", "refs/remotes/origin/feature/x", &two]);
    repo.git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);
    repo
}

#[test]
fn lists_branches_with_head_upstreams_and_counts() {
    let repo = with_remote();
    let one = id(&repo, "old");
    // main is one commit ahead of origin/main; old is one behind origin/feature/x.
    repo.git(&["branch", "--set-upstream-to=origin/main", "main"]);
    repo.git(&["branch", "--set-upstream-to=origin/feature/x", "old"]);
    repo.git(&["branch", "feature/équipe", &one]);
    repo.git(&["update-ref", "refs/remotes/origin/gone", &one]);
    repo.git(&["branch", "--track", "orphaned", "origin/gone"]);
    repo.git(&["update-ref", "-d", "refs/remotes/origin/gone"]);

    let branches = list(&repo.path).unwrap();
    assert_eq!(
        super::head(&repo.path).unwrap(),
        Head::Attached {
            refname: "refs/heads/main".to_owned(),
            name: "main".to_owned(),
            id: id(&repo, "main"),
        }
    );
    let names: Vec<_> = branches.local.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, ["feature/équipe", "main", "old", "orphaned"]);
    let main = local(&branches.local, "main");
    assert!(main.current && main.worktree.is_none() && main.id.len() == 40);
    let upstream = main.upstream.as_ref().unwrap();
    assert_eq!(
        (upstream.refname.as_str(), upstream.name.as_str()),
        ("refs/remotes/origin/main", "origin/main")
    );
    assert_eq!(
        (upstream.gone, upstream.ahead, upstream.behind),
        (false, Some(1), Some(0))
    );
    let old = local(&branches.local, "old").upstream.as_ref().unwrap();
    assert_eq!((old.ahead, old.behind), (Some(0), Some(1)));
    let orphaned = local(&branches.local, "orphaned")
        .upstream
        .as_ref()
        .unwrap();
    assert_eq!(
        (orphaned.gone, orphaned.ahead, orphaned.behind),
        (true, None, None),
        "unknown, never 0/0"
    );
    let unicode = local(&branches.local, "feature/équipe");
    assert!(
        !unicode.current && unicode.upstream.is_none(),
        "no upstream is not 'in sync'"
    );
    assert_eq!(unicode.refname, "refs/heads/feature/équipe");

    let remote: Vec<_> = branches
        .remote
        .iter()
        .map(|b| (b.name.as_str(), b.symbolic_target.as_deref()))
        .collect();
    assert_eq!(
        remote,
        [
            ("origin/HEAD", Some("refs/remotes/origin/main")),
            ("origin/feature/x", None),
            ("origin/main", None)
        ]
    );
}

#[test]
fn lists_a_diverged_branch() {
    let repo = with_remote();
    repo.git(&["update-ref", "refs/remotes/origin/main", &id(&repo, "old")]);
    repo.git(&["switch", "--quiet", "old"]);
    repo.commit_file("g.txt", "g\n", "local only");
    repo.git(&["update-ref", "refs/remotes/origin/main", &id(&repo, "main")]);
    repo.git(&["branch", "--set-upstream-to=origin/main"]);
    let branches = list(&repo.path).unwrap();
    let upstream = local(&branches.local, "old").upstream.as_ref().unwrap();
    assert_eq!((upstream.ahead, upstream.behind), (Some(1), Some(1)));
}

#[test]
fn lists_a_detached_head() {
    let repo = two_commits();
    repo.git(&["switch", "--quiet", "--detach", "old"]);
    let branches = list(&repo.path).unwrap();
    assert_eq!(
        super::head(&repo.path).unwrap(),
        Head::Detached {
            id: id(&repo, "old")
        }
    );
    assert!(branches.local.iter().all(|branch| !branch.current));
}

#[test]
fn an_unborn_branch_is_not_an_existing_branch() {
    let repo = TempRepo::new();
    let branches = list(&repo.path).unwrap();
    assert_eq!(
        super::head(&repo.path).unwrap(),
        Head::Unborn {
            refname: "refs/heads/main".to_owned(),
            name: "main".to_owned(),
        }
    );
    assert!(branches.local.is_empty() && branches.remote.is_empty());
    // Staged work before the first commit (it also creates the index the comparison reads).
    repo.write("a.txt", "first\n");
    repo.git(&["add", "a.txt"]);
    refused(&repo, || create(&repo.path, "topic", &"0".repeat(40)));

    // An orphan branch in a repository with commits: its name is taken, though no ref exists yet.
    let repo = two_commits();
    repo.git(&["switch", "--quiet", "--orphan", "fresh"]);
    let start = id(&repo, "main");
    let error = refused(&repo, || create(&repo.path, "Fresh", &start));
    assert!(error.contains("already exists"), "{error}");
}

/// The file of HEAD says nothing there, nor is there one for each ref.
#[test]
fn reads_and_changes_a_repository_whose_refs_are_in_a_table() {
    let repo = TempRepo::new();
    fs::remove_dir_all(repo.path.join(".git")).unwrap();
    let init = ["init", "--quiet", "--ref-format=reftable", "-b", "main"];
    if !repo.run(&init).status.success() {
        eprintln!("skipped: this Git does not know them");
        return;
    }
    for (key, value) in [
        ("user.name", "GitMiro Test"),
        ("user.email", "gitmiro-test@example.invalid"),
    ] {
        repo.git(&["config", key, value]);
    }
    let unborn = super::head(&repo.path).unwrap();
    assert!(matches!(unborn, Head::Unborn { name, .. } if name == "main"));
    repo.commit_file("f.txt", "one\n", "one");
    let head = id(&repo, "HEAD");
    create(&repo.path, "topic", &head).unwrap();
    assert!(local(&list(&repo.path).unwrap().local, "topic").current);
    detach(&repo.path, &head).unwrap();
    let detached = Head::Detached { id: head.clone() };
    assert_eq!(super::head(&repo.path), Ok(detached));
    checkout(&repo.path, "refs/heads/main").unwrap();
    assert_eq!(on(&repo), "refs/heads/main");
    // Nor for the stash.
    repo.write("f.txt", "two\n");
    repo.git(&["stash", "push", "--quiet"]);
    let summary = crate::repository_summary(&repo.path).unwrap();
    assert_eq!(summary.history_head, Some(head));
    assert_eq!(summary.history_refs.stashes.len(), 1);
}

#[test]
fn reads_and_creates_in_a_sha256_repository() {
    let repo = TempRepo::new();
    fs::remove_dir_all(repo.path.join(".git")).unwrap();
    repo.git(&["init", "--quiet", "--object-format=sha256", "-b", "main"]);
    for (key, value) in [
        ("user.name", "GitMiro Test"),
        ("user.email", "gitmiro-test@example.invalid"),
    ] {
        repo.git(&["config", key, value]);
    }
    repo.commit_file("f.txt", "one\n", "one");
    let branches = list(&repo.path).unwrap();
    let head = id(&repo, "HEAD");
    assert_eq!(head.len(), 64);
    assert_eq!(local(&branches.local, "main").id, head);
    create(&repo.path, "topic", &head).unwrap();
    assert_eq!(on(&repo), "refs/heads/topic");
}

#[test]
fn creates_from_head_and_switches() {
    let repo = two_commits();
    repo.write("wip.txt", "unsaved work\n");
    let head = id(&repo, "HEAD");
    create(&repo.path, "feature/équipe", &head).unwrap();
    assert_eq!(on(&repo), "refs/heads/feature/équipe");
    assert_eq!(id(&repo, "HEAD"), head);
    assert_eq!(
        fs::read_to_string(repo.path.join("wip.txt")).unwrap(),
        "unsaved work\n"
    );
    let branches = list(&repo.path).unwrap();
    let created = local(&branches.local, "feature/équipe");
    assert!(created.current && created.upstream.is_none());
}

#[test]
fn creates_from_a_chosen_commit_and_switches() {
    let repo = two_commits();
    let one = id(&repo, "old");
    create(&repo.path, "from-one", &one).unwrap();
    assert_eq!(on(&repo), "refs/heads/from-one");
    assert_eq!(id(&repo, "HEAD"), one);
    assert_eq!(
        fs::read_to_string(repo.path.join("f.txt")).unwrap(),
        "one\n"
    );
    assert_eq!(repo.text(&["status", "--porcelain"]), "");
}

#[test]
fn refuses_invalid_names() {
    let repo = two_commits();
    repo.git(&["switch", "--quiet", "-c", "previous"]);
    repo.git(&["switch", "--quiet", "main"]);
    let head = id(&repo, "HEAD");
    for name in [
        "",
        "with space",
        "a..b",
        "-x",
        "--force",
        "x.lock",
        "@",
        "HEAD",
        "@{-1}",
        "a~1",
        "a:b",
        "a\tb",
        "a/",
        "/a",
        "refs/heads/../x",
        "a\nb",
    ] {
        refused(&repo, || create(&repo.path, name, &head));
    }
}

#[test]
fn refuses_name_collisions() {
    let repo = two_commits();
    repo.git(&["branch", "feature"]);
    repo.git(&["branch", "team/a"]);
    let head = id(&repo, "HEAD");
    for (name, expected) in [
        ("old", "already exists"),
        ("OLD", "already exists"),
        ("feature/x", "clashes"),
        ("Feature/x", "clashes"),
        ("team", "clashes"),
    ] {
        let error = refused(&repo, || create(&repo.path, name, &head));
        assert!(error.contains(expected), "{name}: {error}");
    }
}

#[test]
fn checks_out_a_local_branch() {
    let repo = two_commits();
    checkout(&repo.path, "refs/heads/old").unwrap();
    assert_eq!(on(&repo), "refs/heads/old");
    assert_eq!(
        fs::read_to_string(repo.path.join("f.txt")).unwrap(),
        "one\n"
    );
}

#[test]
fn checks_out_a_branch_whose_name_reads_as_an_option() {
    // Valid refs Git itself only refuses to create with `git branch`: a crafted repository can hold them.
    let repo = two_commits();
    let old = id(&repo, "old");
    for name in ["--orphan=x", "--detach", "-cfoo"] {
        repo.git(&["update-ref", &format!("refs/heads/{name}"), &old]);
    }
    for name in ["--orphan=x", "--detach", "-cfoo"] {
        let refname = format!("refs/heads/{name}");
        checkout(&repo.path, &refname).unwrap();
        assert_eq!(on(&repo), refname);
        assert_eq!(
            fs::read_to_string(repo.path.join("f.txt")).unwrap(),
            "one\n"
        );
    }
    assert_eq!(
        repo.text(&["for-each-ref", "--format=%(refname)", "refs/heads"]),
        "refs/heads/--detach\nrefs/heads/--orphan=x\nrefs/heads/-cfoo\nrefs/heads/main\nrefs/heads/old",
        "no branch created"
    );
}

#[test]
fn refuses_a_checkout_that_is_not_a_local_branch() {
    let repo = with_remote();
    for refname in [
        "refs/remotes/origin/feature/x",
        "refs/tags/v1",
        "old",
        "refs/heads/missing",
    ] {
        refused(&repo, || checkout(&repo.path, refname));
    }
}

#[test]
fn creates_a_tracking_branch_from_a_remote_branch() {
    let repo = with_remote();
    let two = id(&repo, "main");
    repo.git(&["switch", "--quiet", "old"]);
    create_tracking(&repo.path, "refs/remotes/origin/feature/x", "feature/x").unwrap();
    assert_eq!(on(&repo), "refs/heads/feature/x");
    assert_eq!(id(&repo, "HEAD"), two);
    let branches = list(&repo.path).unwrap();
    let upstream = local(&branches.local, "feature/x")
        .upstream
        .as_ref()
        .unwrap();
    assert_eq!(upstream.refname, "refs/remotes/origin/feature/x");
    assert_eq!((upstream.ahead, upstream.behind), (Some(0), Some(0)));
    assert_eq!(repo.text(&["config", "branch.feature/x.remote"]), "origin");
    assert_eq!(
        repo.text(&["config", "branch.feature/x.merge"]),
        "refs/heads/feature/x"
    );
}

#[test]
fn refuses_unsafe_tracking_branch_requests() {
    let repo = with_remote();
    repo.git(&["update-ref", "refs/remotes/origin/gone", "main"]);
    repo.git(&["update-ref", "-d", "refs/remotes/origin/gone"]);
    for (refname, name, expected) in [
        // The HEAD of a remote is not a branch.
        (
            "refs/remotes/origin/HEAD",
            "HEAD2",
            "remote-tracking branch",
        ),
        ("refs/heads/old", "copy", "remote-tracking branch"),
        // A local branch is never overwritten.
        ("refs/remotes/origin/main", "main", "already exists"),
        ("refs/remotes/origin/gone", "x", "refs/remotes/origin/gone"),
    ] {
        let error = refused(&repo, || create_tracking(&repo.path, refname, name));
        assert!(error.contains(expected), "{refname}: {error}");
    }
}

/// Rewrites `name`, keeping its modification time.
fn rewrite(repo: &TempRepo, name: &str, contents: &str) {
    let path = repo.path.join(name);
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, contents).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
}

/// Requires `change` to leave the status as it was, but not the fingerprint.
fn shown_after(repo: &TempRepo, what: &str, change: impl FnOnce()) {
    let status = || {
        let args = ["--no-optional-locks", "status", "--porcelain=v2", "-z"];
        let args = [&args[..], &["--untracked-files=all"]].concat();
        repo.git(&args).stdout
    };
    let before = status();
    let fingerprinted = fingerprint(&repo.path, &before).unwrap();
    change();
    assert_eq!(status(), before, "{what}: the status does not show it");
    let now = fingerprint(&repo.path, &before).unwrap();
    assert_ne!(now, fingerprinted, "{what}: the fingerprint shows it");
}

#[test]
fn the_fingerprint_shows_a_change_of_bytes_alone() {
    let repo = two_commits();
    repo.write("f.txt", "unsaved A\n");
    repo.write("untracked.txt", "private A\n");
    repo.write("intent.txt", "intent A\n");
    repo.git(&["add", "--intent-to-add", "intent.txt"]);
    // Same length, same modification time.
    for (name, contents) in [
        ("f.txt", "unsaved B\n"),
        ("untracked.txt", "private B\n"),
        ("intent.txt", "intent B\n"),
    ] {
        shown_after(&repo, name, || rewrite(&repo, name, contents));
    }
}

#[cfg(unix)]
#[test]
fn the_fingerprint_shows_a_change_of_a_link_a_mode_or_an_odd_name() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let repo = two_commits();
    let link = repo.path.join("link");
    symlink("aaaa", &link).unwrap(); // dangling, as hash-object could not read it
    repo.write("script.sh", "echo\n");
    // Would end a --stdin-paths line, or start Git's own quoting, unless quoted.
    let odd = "\"quoted\nname\r";
    repo.write(odd, "odd A\n");
    shown_after(&repo, "link target", || {
        fs::remove_file(&link).unwrap();
        symlink("bbbb", &link).unwrap();
    });
    shown_after(&repo, "executable bit", || {
        fs::set_permissions(
            repo.path.join("script.sh"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    });
    shown_after(&repo, "odd name", || rewrite(&repo, odd, "odd B\n"));
}

#[cfg(unix)]
#[test]
fn the_fingerprint_shows_a_change_of_a_non_utf8_link_target() {
    use std::{
        ffi::OsStr,
        os::unix::{ffi::OsStrExt, fs::symlink},
    };
    let repo = two_commits();
    symlink("committed", repo.path.join("tracked")).unwrap();
    repo.git(&["add", "tracked"]);
    repo.git(&["commit", "--quiet", "-m", "link"]);
    // Two targets that read the same once made UTF-8 (`x\u{fffd}`).
    let target = |byte: u8| OsStr::from_bytes(&[b'x', byte]).to_owned();
    assert_eq!(
        target(0xfd).to_string_lossy(),
        target(0xfe).to_string_lossy()
    );
    let retarget = |name: &str, byte: u8| {
        let link = repo.path.join(name);
        let _ = fs::remove_file(&link);
        symlink(target(byte), &link).unwrap();
    };
    retarget("tracked", 0xfd); // already modified: `.M`
    retarget("untracked", 0xfd);
    for name in ["tracked", "untracked"] {
        shown_after(&repo, name, || retarget(name, 0xfe));
        assert_eq!(fs::read_link(repo.path.join(name)).unwrap(), target(0xfe));
    }
}

#[test]
fn carries_local_changes_that_do_not_collide() {
    let repo = two_commits();
    repo.commit_file("g.txt", "g\n", "g");
    repo.git(&["branch", "side"]);
    repo.write("g.txt", "g edited\n");
    repo.write("staged.txt", "staged\n");
    repo.git(&["add", "staged.txt"]);
    repo.write("untracked.txt", "mine\n");
    checkout(&repo.path, "refs/heads/side").unwrap();
    assert_eq!(on(&repo), "refs/heads/side");
    assert_eq!(
        fs::read_to_string(repo.path.join("g.txt")).unwrap(),
        "g edited\n"
    );
    assert_eq!(
        repo.text(&["diff", "--cached", "--name-only"]),
        "staged.txt"
    );
    assert_eq!(
        fs::read_to_string(repo.path.join("untracked.txt")).unwrap(),
        "mine\n"
    );
}

#[test]
fn refuses_changes_that_the_switch_would_overwrite() {
    let repo = two_commits();
    let old = id(&repo, "old");
    repo.write("f.txt", "local\n"); // it differs on the target
    for staged in [false, true] {
        if staged {
            repo.git(&["add", "f.txt"]);
        }
        let error = refused(&repo, || checkout(&repo.path, "refs/heads/old"));
        assert!(error.contains("f.txt"), "{error}");
        // The branch that it made first goes away.
        refused(&repo, || create(&repo.path, "new", &old));
        refused(&repo, || detach(&repo.path, &old));
    }
}

#[test]
fn refuses_untracked_and_ignored_files_the_switch_would_overwrite() {
    let repo = two_commits();
    repo.git(&["switch", "--quiet", "-c", "with-secret"]);
    repo.commit_file("secret.env", "from the branch\n", "secret");
    repo.git(&["switch", "--quiet", "main"]);
    let target = id(&repo, "with-secret");
    repo.write("secret.env", "personal\n");
    for ignored in [false, true] {
        if ignored {
            // Plain `git switch` would replace it silently.
            fs::write(repo.path.join(".git/info/exclude"), "secret.env\n").unwrap();
        }
        let error = refused(&repo, || checkout(&repo.path, "refs/heads/with-secret"));
        assert!(error.contains("secret.env"), "{error}");
        refused(&repo, || create(&repo.path, "copy", &target));
        refused(&repo, || detach(&repo.path, &target));
    }
    assert_eq!(
        fs::read_to_string(repo.path.join("secret.env")).unwrap(),
        "personal\n"
    );
}

/// Git itself does, before it touches anything.
#[test]
fn refuses_to_leave_an_operation_in_progress() {
    let repo = two_commits();
    repo.git(&["switch", "--quiet", "-c", "side", "old"]);
    repo.commit_file("f.txt", "side\n", "side");
    repo.git(&["switch", "--quiet", "main"]);
    let old = id(&repo, "old");
    for operation in ["merge", "cherry-pick", "rebase"] {
        assert!(!repo.run(&[operation, "side"]).status.success());
        refused(&repo, || checkout(&repo.path, "refs/heads/old"));
        refused(&repo, || create(&repo.path, "new", &old));
        refused(&repo, || detach(&repo.path, &old));
        repo.git(&[operation, "--abort"]);
    }
}

#[test]
fn leaves_a_branch_to_the_worktree_that_has_it() {
    let repo = two_commits();
    let linked = crate::test_dirs::TempDir::new("gm87-linked");
    let linked_path = linked.0.join("wt");
    let path = linked_path.to_str().unwrap();
    repo.git(&["worktree", "add", "--quiet", path, "old"]);
    let branches = list(&repo.path).unwrap();
    let old = local(&branches.local, "old");
    let shown = fs::canonicalize(old.worktree.as_deref().expect("linked worktree shown")).unwrap();
    assert_eq!(shown, fs::canonicalize(&linked_path).unwrap());
    assert!(
        local(&branches.local, "main").worktree.is_none(),
        "this worktree's branch"
    );
    let error = refused(&repo, || checkout(&repo.path, "refs/heads/old"));
    assert!(error.contains("worktree"), "{error}");
    let error = refused(&repo, || delete(&repo.path, "refs/heads/old").map(drop));
    assert!(error.contains("worktree"), "{error}");

    // From the linked worktree, main is the one checked out elsewhere.
    let linked_branches = list(&linked_path).unwrap();
    assert!(local(&linked_branches.local, "main").worktree.is_some());
    assert!(local(&linked_branches.local, "old").current);
    repo.git(&["worktree", "remove", "--force", path]);
}

#[test]
fn never_leaves_commits_that_only_a_detached_head_holds() {
    let repo = two_commits();
    let old = id(&repo, "old");
    repo.git(&["switch", "--quiet", "--detach"]);
    repo.commit_file("f.txt", "detached work\n", "detached");
    let error = refused(&repo, || checkout(&repo.path, "refs/heads/old"));
    assert!(error.contains("no branch holds"), "{error}");
    refused(&repo, || create(&repo.path, "elsewhere", &old));
    refused(&repo, || detach(&repo.path, &old));
    // Branching on HEAD keeps them.
    create(&repo.path, "keep", &id(&repo, "HEAD")).unwrap();
    assert_eq!(on(&repo), "refs/heads/keep");

    // A commit that a branch, a tag or the target holds may be left.
    detach(&repo.path, &id(&repo, "main")).unwrap();
    checkout(&repo.path, "refs/heads/old").unwrap();
}

/// Git has switched by then: the new branch stays, with what it follows.
#[test]
fn says_that_a_hook_failed_after_the_switch() {
    let repo = with_remote();
    hook(
        &repo,
        "post-checkout",
        "#!/bin/sh\necho hook failed >&2\nexit 3\n",
    );
    let error = checkout(&repo.path, "refs/heads/old").unwrap_err();
    assert!(error.contains("hook failed"), "{error}");
    assert_eq!(on(&repo), "refs/heads/old");
    let feature = "refs/remotes/origin/feature/x";
    let error = create_tracking(&repo.path, feature, "feature/x").unwrap_err();
    assert!(error.contains("hook failed"), "{error}");
    assert_eq!(on(&repo), "refs/heads/feature/x");
    let merge = setting(&repo, "branch.feature/x.merge");
    assert_eq!(merge.as_deref(), Some("refs/heads/feature/x"));
}

#[test]
fn listing_writes_nothing() {
    let repo = with_remote();
    repo.write("f.txt", "edited\n");
    repo.write("new.txt", "new\n");
    let before = everything(&repo);
    list(&repo.path).unwrap();
    assert_eq!(everything(&repo), before);
}

// GM-88: rename, delete and upstream. Besides `everything`, successes compare the reflogs and the config outside the branch's
// own settings, so that only the targeted ref, reflog and settings change.

/// Every reflog, by its path under `.git/logs`.
fn logs(repo: &TempRepo) -> BTreeMap<String, Vec<u8>> {
    fn walk(dir: &Path, prefix: &str, logs: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().unwrap().is_dir() {
                walk(&entry.path(), &format!("{name}/"), logs);
            } else {
                logs.insert(name, fs::read(entry.path()).unwrap());
            }
        }
    }
    let mut logs = BTreeMap::new();
    walk(&repo.path.join(".git/logs"), "", &mut logs);
    logs
}

fn sorted_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<_> = text
        .lines()
        .map(|line| line.trim_end().to_owned())
        .collect();
    lines.sort();
    lines
}

/// The repository config, without the settings of the branches `names`.
fn config_except(repo: &TempRepo, names: &[&str]) -> Vec<String> {
    repo.text(&["config", "--local", "--list"])
        .lines()
        .filter(|line| {
            !names
                .iter()
                .any(|name| line.starts_with(&format!("branch.{name}.")))
        })
        .map(str::to_owned)
        .collect()
}

fn setting(repo: &TempRepo, key: &str) -> Option<String> {
    let output = repo.run(&["config", "--get-all", key]);
    output
        .status
        .success()
        .then(|| String::from_utf8(output.stdout).unwrap().trim().to_owned())
}

#[test]
fn renames_a_branch_keeping_its_commits_reflog_and_upstream() {
    let repo = with_remote();
    repo.git(&["branch", "--set-upstream-to=origin/main", "old"]);
    repo.write("f.txt", "unsaved\n");
    repo.write("new.txt", "untracked\n");
    let branches = list(&repo.path).unwrap();
    let old = local(&branches.local, "old");
    let (before, mut logs_before) = (everything(&repo), logs(&repo));
    let others = config_except(&repo, &["old"]);
    rename(&repo.path, "refs/heads/old", "feature/renamed").unwrap();

    let after = everything(&repo);
    assert_eq!((&after.head, &after.state), (&before.head, &before.state));
    assert_eq!(
        sorted_lines(&after.refs),
        sorted_lines(
            &before
                .refs
                .replace("refs/heads/old ", "refs/heads/feature/renamed ")
        )
    );
    assert_eq!(config_except(&repo, &["feature/renamed"]), others);
    assert_eq!(setting(&repo, "branch.old.remote"), None);
    assert_eq!(
        setting(&repo, "branch.feature/renamed.merge").as_deref(),
        Some("refs/heads/main")
    );
    // The reflog moved with the branch, its entries kept; no other reflog changed.
    let mut logs_after = logs(&repo);
    let moved = logs_after.remove("refs/heads/feature/renamed").unwrap();
    let old_log = logs_before.remove("refs/heads/old").unwrap();
    assert!(moved.starts_with(&old_log) && moved.len() > old_log.len());
    assert_eq!(logs_after, logs_before);
    let renamed = list(&repo.path).unwrap();
    let renamed = local(&renamed.local, "feature/renamed");
    assert_eq!(renamed.id, old.id);
    assert_eq!(
        renamed.upstream.as_ref().unwrap().refname,
        "refs/remotes/origin/main"
    );
}

#[test]
fn renames_the_current_branch_and_head_follows() {
    let repo = two_commits();
    repo.write("f.txt", "unsaved\n");
    repo.write("staged.txt", "staged\n");
    repo.git(&["add", "staged.txt"]);
    repo.write("untracked.txt", "mine\n");
    let main = id(&repo, "main");
    let before = everything(&repo);
    rename(&repo.path, "refs/heads/main", "trunk").unwrap();
    let after = everything(&repo);
    assert_eq!(after.head, "ref: refs/heads/trunk\n");
    assert_eq!(
        after.state, before.state,
        "index and working tree untouched"
    );
    let branches = list(&repo.path).unwrap();
    assert_eq!(
        super::head(&repo.path).unwrap(),
        Head::Attached {
            refname: "refs/heads/trunk".to_owned(),
            name: "trunk".to_owned(),
            id: main,
        }
    );
    assert!(local(&branches.local, "trunk").current);
}

#[test]
fn refuses_unsafe_renames() {
    let repo = with_remote();
    repo.git(&["branch", "feature"]);
    repo.git(&["branch", "team/a"]);
    for (name, expected) in [
        ("main", "already exists"),
        ("MAIN", "already exists"),
        ("Old", "already exists"),
        ("feature/x", "clashes"),
        ("team", "clashes"),
        ("old/sub", "clashes"),
        ("", "not a valid"),
        ("with space", "not a valid"),
        ("-x", "not a valid"),
        ("a..b", "not a valid"),
    ] {
        let error = refused(&repo, || rename(&repo.path, "refs/heads/old", name));
        assert!(error.contains(expected), "{name:?}: {error}");
    }
    for refname in ["refs/remotes/origin/main", "refs/heads/missing", "old"] {
        refused(&repo, || rename(&repo.path, refname, "x"));
    }
}

/// Even with commits that nothing else holds, as in the Kotlin application: Git says where it was.
#[test]
fn deletes_a_branch_and_nothing_else() {
    let repo = with_remote();
    repo.git(&["switch", "--quiet", "old"]);
    repo.commit_file("alone.txt", "alone\n", "on no other branch");
    repo.git(&["branch", "--set-upstream-to=origin/main", "old"]);
    repo.git(&["switch", "--quiet", "main"]);
    repo.write("f.txt", "unsaved\n");
    let old = id(&repo, "old");
    let (before, mut logs_before) = (everything(&repo), logs(&repo));
    let others = config_except(&repo, &["old"]);
    let said = delete(&repo.path, "refs/heads/old").unwrap();
    assert!(said.contains(&old[..7]), "{said}");
    let after = everything(&repo);
    assert_eq!((&after.head, &after.state), (&before.head, &before.state));
    let mut refs = sorted_lines(&before.refs);
    refs.retain(|line| !line.starts_with("refs/heads/old "));
    assert_eq!(sorted_lines(&after.refs), refs);
    assert_eq!(config_except(&repo, &[]), others, "its settings removed");
    // Git removes the branch's own reflog; HEAD's and the others stay.
    logs_before.remove("refs/heads/old").unwrap();
    assert_eq!(logs(&repo), logs_before);

    for refname in [
        "refs/heads/main",
        "refs/heads/missing",
        "refs/remotes/origin/main",
    ] {
        refused(&repo, || delete(&repo.path, refname).map(drop));
    }
}

#[test]
fn a_prune_deletes_the_gone_branches_with_their_commits() {
    let repo = with_remote();
    for name in ["dev", "gone/a", "gone/b", "kept"] {
        let remote = format!("refs/remotes/origin/{name}");
        repo.git(&["switch", "--quiet", "-c", name, "main"]);
        repo.commit_file("u.txt", name, "on no other branch");
        repo.git(&["update-ref", &remote, "HEAD"]);
        repo.git(&["branch", &format!("--set-upstream-to=origin/{name}")]);
        if name != "kept" {
            repo.git(&["update-ref", "-d", &remote]);
        }
    }
    let prune = |names: &[&str]| {
        let shown = |name: &&str| Shown {
            refname: format!("refs/heads/{name}"),
            id: id(&repo, name),
        };
        let shown: Vec<_> = names.iter().map(shown).collect();
        delete_gone(&repo.path, &shown)
    };
    let offered = || {
        let local = list(&repo.path).unwrap().local.into_iter();
        let offered = local.filter(|branch| branch.prunable);
        offered.map(|branch| branch.name).collect::<Vec<_>>()
    };
    // One that must stay refuses them all.
    repo.git(&["switch", "--quiet", "gone/b"]);
    assert_eq!(offered(), ["gone/a"]);
    for name in ["dev", "gone/b", "kept", "old"] {
        let error = refused(&repo, || prune(&["gone/a", name]));
        assert_eq!(
            error,
            format!("'{name}' is no longer a branch to prune. Nothing was changed")
        );
    }
    repo.git(&["switch", "--quiet", "main"]);
    assert_eq!(offered(), ["gone/a", "gone/b"]);
    let moved = Shown {
        refname: "refs/heads/gone/a".to_owned(),
        id: id(&repo, "main"),
    };
    let error = refused(&repo, || delete_gone(&repo.path, &[moved]));
    assert!(error.contains("no longer a branch to prune"), "{error}");

    let lock = repo.path.join(".git/refs/heads/gone/b.lock");
    fs::write(&lock, "").unwrap();
    let error = prune(&["gone/b"]).unwrap_err();
    assert!(error.contains("gone/b"), "{error}");
    fs::remove_file(lock).unwrap();
    prune(&["gone/a", "gone/b"]).unwrap();
    let names = ["for-each-ref", "--format=%(refname:short)", "refs/heads"];
    assert_eq!(repo.text(&names), "dev\nkept\nmain\nold");
    assert_eq!(setting(&repo, "branch.gone/a.remote"), None);
}

#[test]
fn sets_replaces_and_removes_an_upstream() {
    let repo = with_remote();
    repo.write("f.txt", "unsaved\n");
    let others = config_except(&repo, &["old"]);
    let before = everything(&repo);
    let change = |upstream: Option<&str>| {
        set_upstream(&repo.path, "refs/heads/old", upstream).unwrap();
        let after = everything(&repo);
        assert_eq!(
            (&after.head, &after.refs, &after.state),
            (&before.head, &before.refs, &before.state)
        );
        assert_eq!(config_except(&repo, &["old"]), others);
        ["remote", "merge"].map(|key| setting(&repo, &format!("branch.old.{key}")))
    };
    let set = |remote: &str, merge: &str| [Some(remote.to_owned()), Some(merge.to_owned())];
    let feature = change(Some("refs/remotes/origin/feature/x"));
    assert_eq!(feature, set("origin", "refs/heads/feature/x"));
    // Replaced by a local branch.
    assert_eq!(change(Some("refs/heads/main")), set(".", "refs/heads/main"));
    let branches = list(&repo.path).unwrap();
    let upstream = local(&branches.local, "old").upstream.as_ref().unwrap();
    assert_eq!(
        (upstream.refname.as_str(), upstream.behind),
        ("refs/heads/main", Some(1))
    );
    assert_eq!(change(None), [None, None]);

    for upstream in [
        "main",
        "refs/tags/v1",
        "refs/remotes/origin/HEAD",
        "refs/heads/missing",
    ] {
        refused(&repo, || {
            set_upstream(&repo.path, "refs/heads/old", Some(upstream))
        });
    }
}

#[test]
fn removes_an_upstream_that_is_gone() {
    let repo = with_remote();
    repo.git(&["update-ref", "refs/remotes/origin/tmp", "old"]);
    let others = config_except(&repo, &[]);
    repo.git(&["branch", "--track", "tracked", "origin/tmp"]);
    repo.git(&["update-ref", "-d", "refs/remotes/origin/tmp"]);
    let branches = list(&repo.path).unwrap();
    let tracked = local(&branches.local, "tracked");
    assert!(tracked.upstream.as_ref().unwrap().gone);
    set_upstream(&repo.path, &tracked.refname, None).unwrap();
    assert_eq!(config_except(&repo, &[]), others);
}
