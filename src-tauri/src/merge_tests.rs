//! Issues #57 and #58: a merge or a rebase does what was asked, stops on conflicts, and never costs the user a file, on
//! throwaway repositories.
use super::{merge, put_back, rebase};
use crate::branches::list;
use crate::branches::tests::refused;
use crate::discard::tests::{files, lists};
use crate::operation::{Operation, detect, unmerged};
use crate::recovery::tests::hook;
use crate::regression_tests::TempRepo;
use crate::stash::tests::nested;
use std::{fs, path::Path};

type Files<'a> = &'a [(&'a str, &'a str)];

pub(crate) fn commit(repo: &TempRepo, files: Files, message: &str) {
    for (name, text) in files {
        repo.write(name, text);
    }
    repo.git(&["add", "--force", "."]);
    repo.git(&["commit", "--quiet", "--allow-empty", "-m", message]);
}

/// `topic` has one commit with `theirs`; `main` too with `ours`, unless there are none. `kept.log` is ignored, but tracked.
pub(crate) fn repository(ours: Files, theirs: Files) -> TempRepo {
    let repo = TempRepo::new();
    let base = [
        (".gitignore", "*.log\n"),
        ("f.txt", "base\n"),
        ("mine.txt", "base\n"),
        ("kept.log", "base\n"),
    ];
    commit(&repo, &base, "base");
    repo.git(&["switch", "--quiet", "-c", "topic"]);
    commit(&repo, theirs, "topic");
    repo.git(&["switch", "--quiet", "main"]);
    if !ours.is_empty() {
        commit(&repo, ours, "ours");
    }
    repo
}

/// The refname and the commit of a branch, and the token, as the page just read them.
pub(crate) fn shown(root: &Path, name: &str) -> [String; 3] {
    let branches = list(root).unwrap();
    let mut all = branches.local.into_iter().chain(branches.remote);
    let branch = all.find(|branch| branch.name == name).unwrap();
    [branch.refname, branch.id, branches.token]
}

fn run(repo: &TempRepo, name: &str, fast_forward: bool, autostash: bool) -> Result<bool, String> {
    let [refname, id, token] = shown(&repo.path, name);
    merge(&repo.path, &refname, &id, &token, fast_forward, autostash)
}

fn merge_topic(repo: &TempRepo, autostash: bool) -> Result<bool, String> {
    run(repo, "topic", true, autostash)
}

fn onto_topic(repo: &TempRepo, autostash: bool) -> Result<bool, String> {
    let [refname, id, token] = shown(&repo.path, "topic");
    rebase(&repo.path, &refname, &id, &token, autostash)
}

/// Merges `topic` or rebases onto it, which must be refused with nothing changed, but for the tree that `git merge-tree`
/// writes at the first try, which nothing refers to.
fn refusal(
    repo: &TempRepo,
    action: fn(&TempRepo, bool) -> Result<bool, String>,
    autostash: bool,
) -> String {
    action(repo, autostash).unwrap_err();
    refused(repo, || action(repo, autostash).map(drop))
}

/// Local changes of each kind; `topic` changed `f.txt`.
fn changed(ours: Files) -> TempRepo {
    let repo = repository(ours, &[("f.txt", "topic\n")]);
    repo.write("mine.txt", "mine\n");
    repo.write("new.txt", "new\n");
    repo.git(&["add", "."]);
    repo.write("marked.txt", "marked\n");
    repo.git(&["add", "--intent-to-add", "."]);
    repo.write("untracked.txt", "untracked\n");
    repo
}

/// The last commit: its message, then those of its parents.
pub(crate) fn last(repo: &TempRepo) -> Vec<String> {
    let parents = repo.text(&["log", "-1", "--format=%s%n%P"]);
    let (subject, parents) = parents.split_once('\n').unwrap_or((&parents, ""));
    let parents = parents.split_whitespace();
    let subjects = parents.map(|id| repo.text(&["log", "-1", "--format=%s", id]));
    std::iter::once(subject.to_owned())
        .chain(subjects)
        .collect()
}

#[test]
fn moves_the_branch_or_makes_a_merge_commit() {
    let (ours, theirs) = ([("mine.txt", "ours\n")], [("f.txt", "topic\n")]);
    for (ours, fast_forward, expected) in [
        (&[][..], true, &["topic", "base"][..]),
        (
            &[],
            false,
            &["Merge branch 'topic' into main", "base", "topic"],
        ),
        (
            &ours,
            true,
            &["Merge branch 'topic' into main", "ours", "topic"],
        ),
    ] {
        let repo = repository(ours, &theirs);
        // The settings of the user say otherwise.
        for (key, value) in [
            ("branch.main.mergeOptions", "--squash --no-commit"),
            ("merge.ff", "only"),
            ("merge.autostash", "true"),
        ] {
            repo.git(&["config", key, value]);
        }
        run(&repo, "topic", fast_forward, false).unwrap();
        assert_eq!(last(&repo), expected);
        assert_eq!(files(&repo)["f.txt"], "topic\n");
        assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
        // Nothing left to merge.
        run(&repo, "topic", fast_forward, false).unwrap();
        assert_eq!(last(&repo), expected);
    }

    let repo = repository(&ours, &theirs);
    repo.git(&["update-ref", "refs/remotes/origin/feature/x", "topic"]);
    repo.git(&["switch", "--quiet", "--detach"]);
    run(&repo, "origin/feature/x", true, false).unwrap();
    assert_eq!(last(&repo)[0], "Merge branch 'origin/feature/x' into HEAD");
}

#[test]
fn conflicts_leave_the_merge_in_progress() {
    let repo = repository(&[("f.txt", "ours\n")], &[("f.txt", "topic\n")]);
    for setting in ["rerere.enabled", "rerere.autoUpdate"] {
        repo.git(&["config", setting, "true"]);
    }
    assert_eq!(merge_topic(&repo, false), Ok(false));
    let conflicts = unmerged(&repo.path).unwrap();
    assert_eq!(conflicts.len(), 1);
    let state = detect(&repo.path, conflicts).unwrap();
    assert!(
        matches!(
            &state.operation,
            Operation::Merge { heads, autostash: false, .. } if heads.len() == 1
        ),
        "{state:?}"
    );
    let message = fs::read_to_string(repo.path.join(".git/MERGE_MSG")).unwrap();
    assert!(message.starts_with("Merge branch 'topic' into main\n"));
    let error = refusal(&repo, merge_topic, false);
    assert!(error.contains("A merge is in progress"), "{error}");

    // `git rerere` resolves it as the last time, and leaves it to the user to stage.
    commit(&repo, &[("f.txt", "both\n")], "merged");
    repo.git(&["reset", "--quiet", "--hard", "HEAD~"]);
    assert_eq!(merge_topic(&repo, false), Ok(false));
    assert_eq!(files(&repo)["f.txt"], "both\n");
    assert_eq!(unmerged(&repo.path).unwrap().len(), 1);
}

/// `git merge` overwrites an ignored file without a word, unless it is a fast-forward.
#[test]
fn what_stands_in_the_way_is_never_overwritten() {
    let theirs = [("new.log", "topic\n"), ("kept.log", "topic\n")];
    for ours in [&[][..], &[("mine.txt", "ours\n")]] {
        for autostash in [false, true] {
            let repo = repository(ours, &theirs);
            repo.write("new.log", "precious\n");
            let error = refusal(&repo, merge_topic, autostash);
            let expected = "The merge would overwrite new.log. ";
            assert!(error.starts_with(expected), "{error}");
            assert_eq!(files(&repo)["new.log"], "precious\n");
        }
    }

    // No longer tracked here, but still on the disk: `topic` changed it, then did not.
    for (theirs, overwritten) in [(&theirs[1..], true), (&[("f.txt", "topic\n")], false)] {
        let repo = repository(&[], theirs);
        repo.git(&["rm", "--quiet", "--cached", "kept.log"]);
        repo.git(&["commit", "--quiet", "-m", "no longer tracked"]);
        repo.write("kept.log", "precious\n");
        if overwritten {
            let error = refusal(&repo, merge_topic, false);
            let expected = "The merge would overwrite kept.log. ";
            assert!(error.starts_with(expected), "{error}");
        } else {
            merge_topic(&repo, false).unwrap();
        }
        assert_eq!(files(&repo)["kept.log"], "precious\n");
    }

    // A local change to a file that the merge changes: Git refuses by itself, after writing objects of its own.
    let repo = repository(&[("mine.txt", "ours\n")], &[("f.txt", "topic\n")]);
    repo.write("f.txt", "mine\n");
    let error = merge_topic(&repo, false).unwrap_err();
    assert!(error.contains("f.txt"), "{error}");
    assert_eq!(files(&repo)["f.txt"], "mine\n");
    assert_eq!(lists(&repo), [vec![], vec!["Modified f.txt"]]);
    assert_eq!(last(&repo), ["ours", "base"]);
}

#[test]
fn the_autostash_gives_the_local_changes_back() {
    for ours in [&[][..], &[("kept.log", "ours\n")]] {
        let repo = changed(ours);
        // Git alone refuses a true merge when something is staged.
        run(&repo, "topic", false, false).unwrap_err();
        assert_eq!(merge_topic(&repo, true), Ok(false));
        let files = files(&repo);
        assert_eq!(files["f.txt"], "topic\n");
        assert_eq!(files["mine.txt"], "mine\n");
        assert_eq!(files["untracked.txt"], "untracked\n");
        let unstaged = [
            "Added marked.txt",
            "Modified mine.txt",
            "Added untracked.txt",
        ];
        assert_eq!(lists(&repo)[0], ["Added new.txt"]);
        assert_eq!(lists(&repo)[1], unstaged);
        assert_eq!(repo.text(&["stash", "list"]), "");
    }

    // A conflict of the merge: the changes come back when it is aborted.
    let repo = changed(&[("f.txt", "ours\n")]);
    assert_eq!(merge_topic(&repo, true), Ok(false));
    assert_eq!(files(&repo)["mine.txt"], "base\n");
    repo.git(&["merge", "--abort"]);
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
    assert_eq!(files(&repo)["f.txt"], "ours\n");

    // A conflict between the changes and the merge: it is done, and the changes stay in the stash.
    let repo = changed(&[]);
    repo.write("f.txt", "mine\n");
    assert_eq!(merge_topic(&repo, true), Ok(true));
    assert_eq!(last(&repo)[0], "topic");
    assert_eq!(unmerged(&repo.path).unwrap().len(), 1);
    assert_eq!(repo.text(&["show", "stash@{0}:f.txt"]), "mine");
}

#[test]
fn a_merge_that_git_stops_keeps_the_changes_put_aside_in_sight() {
    // The signature fails: the merge waits for its commit, and the changes for the end of the merge.
    let repo = changed(&[("kept.log", "ours\n")]);
    repo.git(&["config", "commit.gpgsign", "true"]);
    repo.git(&["config", "gpg.program", "no-such-program"]);
    let error = merge_topic(&repo, true).unwrap_err();
    assert!(
        error.contains("\nThe merge is still in progress"),
        "{error}"
    );
    let state = detect(&repo.path, vec![]).unwrap();
    assert!(
        matches!(
            state.operation,
            Operation::Merge {
                autostash: true,
                ..
            }
        ),
        "{state:?}"
    );
    repo.git(&["merge", "--abort"]);
    assert_eq!(files(&repo)["mine.txt"], "mine\n");

    // Without an identity, Git stops before the merge, and leaves the changes only there; so did a rebase before 2.47.
    let before = (files(&repo), lists(&repo));
    for (action, aside) in [
        ("merge", ".git/MERGE_AUTOSTASH"),
        ("rebase", ".git/rebase-merge/autostash"),
    ] {
        let id = repo.text(&["stash", "create", "autostash"]);
        repo.git(&["reset", "--quiet", "--hard"]);
        repo.write(aside, &format!("{id}\n"));
        put_back(&repo.path, action).unwrap();
        assert_eq!((files(&repo), lists(&repo)), before);
        assert_eq!(repo.text(&["stash", "list"]), "");
        assert!(!repo.path.join(aside).exists());
    }
}

/// Git would only bring back the version on disk, or stop halfway and leave the merge in a strange state.
#[test]
fn what_the_autostash_would_lose_is_refused() {
    let repo = repository(&[], &[("new.txt", "topic\n")]);
    repo.write("f.txt", "staged\n");
    repo.git(&["add", "."]);
    repo.write("f.txt", "unstaged\n");
    let error = refusal(&repo, merge_topic, true);
    assert!(
        error.starts_with("f.txt is staged in another version"),
        "{error}"
    );
    merge_topic(&repo, false).unwrap();
    assert_eq!(lists(&repo), [["Modified f.txt"], ["Modified f.txt"]]);

    let repo = repository(&[], &[("new.txt", "topic\n")]);
    repo.git(&["rm", "--quiet", "--cached", "f.txt"]);
    let error = refusal(&repo, merge_topic, true);
    assert!(error.contains("in the place of f.txt"), "{error}");
}

/// Issue #84: Git refuses a merge that changes it, but puts the version of the last commit over it all the same.
#[test]
fn the_changes_of_a_file_marked_assume_unchanged_are_kept() {
    let theirs = [("f.txt", "topic\n"), ("mine.txt", "topic\n")];
    let repo = repository(&[("kept.log", "ours\n")], &theirs);
    repo.git(&["update-index", "--assume-unchanged", "f.txt", "mine.txt"]);
    // Of another size: Git may take a file of the same size, written in the same second, for unchanged.
    repo.write("mine.txt", "my own\n");
    for action in [merge_topic, onto_topic] {
        let error = refusal(&repo, action, true);
        assert!(error.contains("would overwrite mine.txt"), "{error}");
    }
    // Refused because of another file, Git resets them all.
    let other = repository(&[("mine.txt", "ours\n")], &theirs[..1]);
    other.git(&["update-index", "--assume-unchanged", "mine.txt"]);
    other.write("mine.txt", "my own\n");
    other.write("f.txt", "my own\n");
    merge_topic(&other, false).unwrap_err();
    assert_eq!(files(&other)["mine.txt"], "my own\n");
    // Staged in another version, it would stop the autostash halfway.
    repo.git(&["update-index", "--no-assume-unchanged", "mine.txt"]);
    repo.git(&["add", "mine.txt"]);
    repo.git(&["update-index", "--assume-unchanged", "mine.txt"]);
    repo.write("mine.txt", "again\n");
    let error = refusal(&repo, merge_topic, true);
    assert!(error.contains("mine.txt is staged in another"), "{error}");
    // Marked but not changed, they are updated as any file.
    repo.git(&["reset", "--quiet"]);
    repo.git(&["update-index", "--assume-unchanged", "mine.txt"]);
    repo.write("mine.txt", "base\n");
    repo.git(&["update-index", "--really-refresh"]);
    merge_topic(&repo, false).unwrap();
    assert_eq!(files(&repo)["f.txt"], "topic\n");
}

#[test]
fn only_what_the_page_showed_is_merged() {
    let repo = repository(&[], &[("f.txt", "topic\n")]);
    let branches = list(&repo.path).unwrap();
    let base = repo.text(&["rev-parse", "main"]);
    let topic = repo.text(&["rev-parse", "topic"]);
    let run = |refname: &str, id: &str, token: &str| {
        refused(&repo, || {
            merge(&repo.path, refname, id, token, true, false).map(drop)
        })
    };
    let token = &branches.token;
    assert!(run("refs/heads/topic", &base, token).contains("moved since it was shown"));
    assert!(run("refs/heads/gone", &topic, token).contains("no longer exists"));
    assert!(run("refs/tags/topic", &topic, token).contains("no longer exists"));
    assert!(run("refs/heads/topic", &topic, "old").contains("The repository changed"));

    repo.git(&["switch", "--quiet", "--orphan", "empty"]);
    let token = list(&repo.path).unwrap().token;
    let error = merge(&repo.path, "refs/heads/topic", &topic, &token, true, false);
    assert!(error.unwrap_err().contains("There is no commit yet"));
}

#[test]
fn a_rebase_replays_the_commits_of_the_branch() {
    let repo = repository(&[("mine.txt", "ours\n")], &[("f.txt", "topic\n")]);
    repo.git(&["branch", "other"]);
    repo.git(&["switch", "--quiet", "-c", "side", "HEAD~"]);
    commit(&repo, &[("side.txt", "side\n")], "side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&["merge", "--quiet", "--no-edit", "side"]);
    // The settings of the user say otherwise.
    for (key, value) in [
        ("rebase.updateRefs", "true"),
        ("rebase.rebaseMerges", "true"),
        ("rebase.backend", "apply"),
        ("rebase.autoStash", "true"),
        ("rebase.stat", "true"),
    ] {
        repo.git(&["config", key, value]);
    }
    let other = repo.text(&["rev-parse", "other"]);
    assert_eq!(onto_topic(&repo, false), Ok(false));
    let log = repo.text(&["log", "--format=%s"]);
    let mut subjects: Vec<_> = log.lines().collect();
    subjects.sort_unstable();
    assert_eq!(subjects, ["base", "ours", "side", "topic"]);
    assert_eq!(repo.text(&["symbolic-ref", "HEAD"]), "refs/heads/main");
    assert_eq!(repo.text(&["rev-parse", "other"]), other);
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
    // Nothing left to rebase.
    let head = repo.text(&["rev-parse", "HEAD"]);
    assert_eq!(onto_topic(&repo, false), Ok(false));
    assert_eq!(repo.text(&["rev-parse", "HEAD"]), head);

    // Only behind: the branch moves.
    repo.git(&["switch", "--quiet", "-c", "behind", "topic~"]);
    assert_eq!(onto_topic(&repo, false), Ok(false));
    assert_eq!(
        repo.text(&["rev-parse", "behind"]),
        repo.text(&["rev-parse", "topic"])
    );
}

/// `git rebase` overwrites an ignored file without a word when it goes to the branch, and at each commit it makes again.
#[test]
fn a_rebase_never_overwrites_what_stands_in_the_way() {
    let there = repository(&[("mine.txt", "ours\n")], &[("new.log", "topic\n")]);
    let between = repository(&[("new.log", "ours\n")], &[("f.txt", "topic\n")]);
    between.git(&["rm", "--quiet", "new.log"]);
    between.git(&["commit", "--quiet", "-m", "removed"]);
    // Git moves a new file with the folder that the other side renamed.
    let renamed = repository(&[("old/f.txt", "base\n")], &[]);
    renamed.git(&["branch", "--force", "topic"]);
    commit(&renamed, &[("old/new.log", "ours\n")], "new");
    renamed.git(&["switch", "--quiet", "topic"]);
    renamed.git(&["mv", "old", "new"]);
    renamed.git(&["commit", "--quiet", "-m", "renamed"]);
    renamed.git(&["switch", "--quiet", "main"]);
    for (repo, path) in [
        (&there, "new.log"),
        (&between, "new.log"),
        (&renamed, "new/new.log"),
    ] {
        repo.write(path, "precious\n");
        for autostash in [false, true] {
            let error = refusal(repo, onto_topic, autostash);
            let expected = format!("The rebase would overwrite {path}. ");
            assert!(error.starts_with(&expected), "{error}");
        }
    }

    // Already on top of the branch: nothing would be written.
    between.git(&["branch", "--force", "topic", "main~2"]);
    assert_eq!(onto_topic(&between, false), Ok(false));
    assert_eq!(files(&between)["new.log"], "precious\n");
}

/// Git leaves the folder of a submodule on disk when it goes to a commit without it, and takes it back as it is.
#[test]
fn only_a_file_is_in_the_way_of_a_submodule() {
    for action in [merge_topic, onto_topic] {
        let repo = repository(&[], &[]);
        let hidden = "[submodule \"s\"]\n\tpath = sub.log\n\tignore = all\n";
        nested(&repo, "gone");
        commit(&repo, &[(".gitmodules", hidden)], "added");
        repo.git(&["rm", "--quiet", "--cached", "gone"]);
        repo.git(&["commit", "--quiet", "-m", "removed"]);
        repo.git(&["switch", "--quiet", "topic"]);
        nested(&repo, "sub.log");
        repo.git(&["add", "--force", "sub.log"]);
        repo.git(&["commit", "--quiet", "-m", "with a submodule"]);
        repo.git(&["switch", "--quiet", "main"]);

        let (folder, aside) = (repo.path.join("sub.log"), repo.path.join(".git/aside"));
        fs::rename(&folder, &aside).unwrap();
        repo.write("sub.log", "precious\n");
        let error = refusal(&repo, action, false);
        assert!(error.contains(" would overwrite sub.log. "), "{error}");

        fs::remove_file(&folder).unwrap();
        fs::rename(&aside, &folder).unwrap();
        repo.write("sub.log/in.txt", "mine\n");
        action(&repo, false).unwrap();
        assert_eq!(repo.text(&["ls-files", "sub.log"]), "sub.log");
        let kept = fs::read_to_string(folder.join("in.txt")).unwrap();
        assert_eq!(kept, "mine\n");
    }
}

#[test]
fn a_rebase_gives_the_local_changes_back() {
    let repo = changed(&[("kept.log", "ours\n")]);
    let error = refusal(&repo, onto_topic, false);
    assert!(error.contains("cannot rebase"), "{error}");
    hook(&repo, "pre-rebase", "#!/bin/sh\nexit 1\n");
    let error = onto_topic(&repo, true).unwrap_err();
    assert!(error.contains("pre-rebase hook refused"), "{error}");
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
    assert_eq!(repo.text(&["stash", "list"]), "");
    fs::remove_file(repo.path.join(".git/hooks/pre-rebase")).unwrap();
    assert_eq!(onto_topic(&repo, true), Ok(false));
    assert_eq!(last(&repo), ["ours", "topic"]);
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
    assert_eq!(lists(&repo)[0], ["Added new.txt"]);
    assert_eq!(repo.text(&["stash", "list"]), "");

    // A commit that conflicts: the changes come back when the rebase is aborted.
    let repo = changed(&[("f.txt", "ours\n")]);
    assert_eq!(onto_topic(&repo, true), Ok(false));
    let state = detect(&repo.path, unmerged(&repo.path).unwrap()).unwrap();
    assert_eq!(state.conflicts.len(), 1);
    assert!(
        matches!(&state.operation, Operation::Rebase(rebase) if rebase.autostash),
        "{state:?}"
    );
    assert_eq!(files(&repo)["mine.txt"], "base\n");
    repo.git(&["rebase", "--abort"]);
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
    assert_eq!(last(&repo), ["ours", "base"]);

    // Changes that conflict with the branch: the rebase is done, and they stay in the stash.
    let repo = changed(&[("kept.log", "ours\n")]);
    repo.write("f.txt", "mine\n");
    assert_eq!(onto_topic(&repo, true), Ok(true));
    assert_eq!(last(&repo), ["ours", "topic"]);
    assert_eq!(unmerged(&repo.path).unwrap().len(), 1);

    // The signature fails: the rebase waits.
    let repo = changed(&[("kept.log", "ours\n")]);
    repo.git(&["config", "commit.gpgsign", "true"]);
    repo.git(&["config", "gpg.program", "no-such-program"]);
    let error = onto_topic(&repo, true).unwrap_err();
    assert!(
        error.contains("\nThe rebase is still in progress"),
        "{error}"
    );
    repo.git(&["rebase", "--abort"]);
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
}
