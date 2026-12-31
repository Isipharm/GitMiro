//! Issue #60: what is done from a commit of the history does what was asked, and never costs the user what the page did not
//! announce, on throwaway repositories.
use super::{Action, Lost, act, lost, lost_with};
use crate::branches::tests::refused;
use crate::branches::{Head, head};
use crate::discard::tests::{files, lists};
use crate::merge::tests::{commit, last, repository};
use crate::operation::{Operation, detect, unmerged};
use crate::regression_tests::TempRepo;
use std::fs;

fn id(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["rev-parse", revision])
}

fn on(repo: &TempRepo, revision: &str, action: Action) -> Result<(), String> {
    let id = id(repo, revision);
    let resets = matches!(action, Action::Soft | Action::Mixed | Action::Hard);
    let shown = resets.then(|| lost(&repo.path, &id).unwrap());
    act(&repo.path, &id, action, shown.as_ref())
}

/// The action is refused, with nothing changed but for the tree that `git merge-tree` writes at the first try, which
/// nothing refers to.
fn refusal(repo: &TempRepo, revision: &str, action: Action) -> String {
    on(repo, revision, action).unwrap_err();
    refused(repo, || on(repo, revision, action))
}

fn write_all(repo: &TempRepo, files: &[(&str, &str)]) {
    for (name, text) in files {
        repo.write(name, text);
    }
}

#[test]
fn goes_to_a_commit_with_the_local_changes_that_do_not_collide() {
    let repo = repository(&[], &[("f.txt", "topic\n"), ("new.log", "topic\n")]);
    repo.write("mine.txt", "mine\n");
    repo.write("new.log", "precious\n");
    let error = refusal(&repo, "topic", Action::Detach);
    assert!(error.contains("new.log"), "{error}");
    repo.git(&["clean", "--quiet", "-fX"]);
    on(&repo, "topic", Action::Detach).unwrap();
    let topic = id(&repo, "topic");
    assert_eq!(head(&repo.path), Ok(Head::Detached { id: topic }));
    assert_eq!(files(&repo)["f.txt"], "topic\n");
    assert_eq!(lists(&repo), [vec![], vec!["Modified mine.txt"]]);
    on(&repo, "topic", Action::Detach).unwrap();

    // Commits that nothing else holds are not left behind.
    commit(&repo, &[("mine.txt", "mine\n")], "alone");
    let error = refusal(&repo, "main", Action::Detach);
    assert!(error.contains("commits that no branch holds"), "{error}");
}

#[test]
fn makes_the_changes_again_or_undoes_them() {
    let repo = repository(&[("mine.txt", "ours\n")], &[]);
    let author = "--author=Someone <someone@example.invalid>";
    repo.git(&["switch", "--quiet", "topic"]);
    repo.write("f.txt", "topic\n");
    repo.git(&["commit", "--quiet", "-am", "subject\n\nbody", author]);
    repo.git(&["switch", "--quiet", "main"]);
    repo.write("untracked.txt", "untracked\n");
    repo.write("kept.log", "changed\n");

    on(&repo, "topic", Action::CherryPick).unwrap();
    let message = |format: &str| repo.text(&["log", "-1", &format!("--format={format}")]);
    assert_eq!(
        message("%B%an, %cn"),
        "subject\n\nbody\nSomeone, GitMiro Test"
    );
    assert_eq!(last(&repo), ["subject", "ours"]);
    assert_eq!(files(&repo)["f.txt"], "topic\n");
    on(&repo, "main", Action::Revert).unwrap();
    let undone = id(&repo, "main~");
    let expected = format!("Revert \"subject\"\n\nThis reverts commit {undone}.");
    assert_eq!(message("%B"), expected);
    assert_eq!(files(&repo)["f.txt"], "base\n");

    // It is already so: Git would stop on an empty commit.
    let before = id(&repo, "main");
    on(&repo, "main~", Action::Revert).unwrap();
    assert_eq!(id(&repo, "main"), before);
    let unstaged = ["Modified kept.log", "Added untracked.txt"];
    assert_eq!(lists(&repo), [vec![], unstaged.to_vec()]);
    let state = detect(&repo.path, vec![]).unwrap();
    assert_eq!(state.operation, Operation::None);
}

#[test]
fn conflicts_leave_the_operation_in_progress() {
    for (revision, action) in [("topic", Action::CherryPick), ("main~", Action::Revert)] {
        let repo = repository(&[("f.txt", "ours\n")], &[("f.txt", "topic\n")]);
        commit(&repo, &[("f.txt", "again\n")], "again");
        on(&repo, revision, action).unwrap();
        let conflicts = unmerged(&repo.path).unwrap();
        assert_eq!(conflicts.len(), 1);
        let state = detect(&repo.path, conflicts).unwrap();
        assert!(
            match &state.operation {
                Operation::CherryPick(_) => action == Action::CherryPick,
                Operation::Revert(_) => action == Action::Revert,
                _ => false,
            },
            "{state:?}"
        );
        let error = refusal(&repo, revision, action);
        assert!(error.contains("is in progress"), "{error}");
    }

    // The other side deletes a file that was changed here: the merge has nothing to write, but it is a conflict.
    let repo = repository(&[("f.txt", "ours\n")], &[]);
    repo.git(&["switch", "--quiet", "topic"]);
    repo.git(&["rm", "--quiet", "f.txt"]);
    repo.git(&["commit", "--quiet", "-m", "removed"]);
    repo.git(&["switch", "--quiet", "main"]);
    on(&repo, "topic", Action::CherryPick).unwrap();
    assert_eq!(unmerged(&repo.path).unwrap().len(), 1);
}

#[test]
fn a_cherry_pick_never_costs_a_file() {
    let theirs = [("new.log", "topic\n"), ("f.txt", "topic\n")];
    let repo = repository(&[], &theirs);
    repo.write("new.log", "precious\n");
    let error = refusal(&repo, "topic", Action::CherryPick);
    let expected = "The cherry-pick would overwrite new.log. ";
    assert!(error.starts_with(expected), "{error}");
    repo.git(&["clean", "--quiet", "-fX"]);

    // Staged, Git refuses it, whatever the file; marked, it would lose it.
    repo.write("mine.txt", "mine\n");
    repo.git(&["add", "mine.txt"]);
    let error = refusal(&repo, "topic", Action::CherryPick);
    assert!(error.contains("would be overwritten"), "{error}");
    repo.git(&["reset", "--quiet"]);
    repo.git(&["update-index", "--assume-unchanged", "mine.txt", "f.txt"]);
    on(&repo, "topic", Action::CherryPick).unwrap();
    assert_eq!(files(&repo)["mine.txt"], "mine\n");
    assert_eq!(last(&repo), ["topic", "base"]);

    for (revision, action) in [("main~", Action::CherryPick), ("main~", Action::Revert)] {
        let error = refusal(&repo, revision, action);
        assert!(
            error.starts_with("Only a commit with one parent"),
            "{error}"
        );
    }
}

/// `f.txt` is staged, `mine.txt` changed; the branch goes back to the first commit.
#[test]
fn moves_the_branch_and_what_was_asked() {
    let theirs = [("f.txt", "topic\n"), ("new.txt", "topic\n")];
    let [topic, mine] = ["Modified f.txt", "Modified mine.txt"];
    for (action, staged, unstaged) in [
        (Action::Soft, &[topic, "Added new.txt"][..], &[mine][..]),
        (Action::Mixed, &[], &[topic, mine, "Added new.txt"]),
        (Action::Hard, &[], &["Added untracked.txt"]),
    ] {
        let repo = repository(&[], &theirs);
        repo.git(&["switch", "--quiet", "topic"]);
        write_all(&repo, &[("f.txt", "staged\n"), ("mine.txt", "mine\n")]);
        repo.git(&["add", "f.txt"]);
        if action == Action::Hard {
            repo.write("untracked.txt", "untracked\n");
            repo.git(&["add", "--intent-to-add", "."]);
        }
        let base = id(&repo, "main");
        on(&repo, "main", action).unwrap();
        assert_eq!(id(&repo, "topic"), base);
        assert_eq!(repo.text(&["symbolic-ref", "--short", "HEAD"]), "topic");
        assert_eq!(lists(&repo), [staged, unstaged]);
        let [f, mine] = ["f.txt", "mine.txt"].map(|name| files(&repo)[name].clone());
        let kept = ["staged\n", "mine\n"];
        let expected = if action == Action::Hard {
            ["base\n"; 2]
        } else {
            kept
        };
        assert_eq!([f, mine], expected);
    }
}

/// `git reset --hard` overwrites them without a word.
#[test]
fn a_hard_reset_only_loses_what_was_announced() {
    let theirs = [
        ("new.log", "topic\n"),
        ("new.txt", "topic\n"),
        ("folder/a", "topic\n"),
    ];
    for (name, wanted) in [
        ("new.log", "new.log"),
        ("new.txt", "new.txt"),
        ("folder", "folder/a"),
    ] {
        let repo = repository(&[], &theirs);
        repo.write(name, "precious\n");
        let error = refusal(&repo, "topic", Action::Hard);
        let expected = format!("The reset would overwrite {wanted}. ");
        assert!(error.starts_with(&expected), "{error}");
        if name == "new.txt" {
            repo.git(&["add", "--intent-to-add", name]);
            let error = refusal(&repo, "topic", Action::Hard);
            assert!(error.starts_with(&expected), "{error}");
            // Staged, it is one of the local changes.
            repo.git(&["add", name]);
            on(&repo, "topic", Action::Hard).unwrap();
            assert_eq!(files(&repo)[name], "topic\n");
        }
    }

    let repo = repository(&[], &theirs);
    repo.git(&["rm", "--quiet", "--cached", "f.txt"]);
    let error = refusal(&repo, "topic", Action::Hard);
    assert!(error.contains("in the place of f.txt"), "{error}");
    repo.git(&["reset", "--quiet"]);
    repo.git(&["update-index", "--assume-unchanged", "mine.txt"]);
    repo.write("mine.txt", "my own\n");
    on(&repo, "topic", Action::Hard).unwrap();
    assert_eq!(files(&repo)["mine.txt"], "my own\n");
}

#[test]
fn a_submodule_stays_as_it_is() {
    let (sub, repo) = (repository(&[], &[]), repository(&[], &[]));
    let url = sub.path.to_str().unwrap();
    let allow = "protocol.file.allow=always";
    repo.git(&["-c", allow, "submodule", "--quiet", "add", url, "sub"]);
    commit(&repo, &[], "with sub");
    let bump = format!("160000,{},sub", id(&sub, "topic"));
    repo.git(&["update-index", "--cacheinfo", &bump]);
    repo.git(&["commit", "--quiet", "-m", "bump"]);
    on(&repo, "HEAD", Action::Revert).unwrap();
    assert_eq!(last(&repo), ["Revert \"bump\"", "bump"]);
    // Its folder stays on disk, and is then in the way of nothing.
    on(&repo, "topic", Action::Hard).unwrap();
    on(&repo, "main@{1}", Action::Hard).unwrap();

    repo.git(&["config", "submodule.recurse", "true"]);
    repo.write("sub/f.txt", "mine\n");
    let head = id(&repo, "HEAD");
    assert!(lost(&repo.path, &head).unwrap().files.is_empty());
    on(&repo, "HEAD", Action::Hard).unwrap();
    assert_eq!(
        fs::read_to_string(repo.path.join("sub/f.txt")).unwrap(),
        "mine\n"
    );
}

#[test]
fn says_which_commits_and_files_would_be_lost() {
    let repo = repository(&[], &[]);
    let base = id(&repo, "main");
    for count in 1..=12 {
        commit(&repo, &[], &format!("commit {count}"));
    }
    write_all(&repo, &[("f.txt", "mine\n"), ("new.txt", "new\n")]);
    repo.git(&["add", "."]);
    for name in ["f.txt", "mine.txt", "untracked.txt"] {
        repo.write(name, "on disk\n");
    }
    let subjects = || {
        let lost = lost(&repo.path, &base).unwrap();
        let [staged, files] = [lost.staged, lost.files].map(Vec::from_iter);
        assert_eq!(staged, ["f.txt"]);
        assert_eq!(files, ["f.txt", "mine.txt", "new.txt"]);
        let subjects = lost
            .commits
            .into_iter()
            .map(|commit| commit.subject.unwrap());
        (lost.commit_count, subjects.collect::<Vec<_>>())
    };
    let (count, last) = subjects();
    assert_eq!((count, last.len()), (12, 10));
    assert_eq!([&last[0], &last[9]], ["commit 12", "commit 3"]);
    // Whatever holds a commit keeps it.
    for (place, count) in [
        ("refs/remotes/origin/main", 11),
        ("refs/tags/v1", 10),
        ("refs/heads/feature/main", 9),
    ] {
        let revision = format!("main~{count}");
        repo.git(&["update-ref", place, &revision]);
        assert_eq!(subjects().0, count, "{place}");
    }
    repo.git(&["switch", "--quiet", "--detach"]);
    assert_eq!(subjects(), (0, vec![]));
    commit(&repo, &[], "alone");
    assert_eq!(lost(&repo.path, &base).unwrap().commit_count, 1);
}

#[test]
fn says_which_commits_only_a_remote_branch_holds() {
    let repo = repository(&[], &[]);
    repo.git(&["switch", "--quiet", "--detach"]);
    commit(&repo, &[], "theirs");
    commit(&repo, &[], "theirs too");
    let id = id(&repo, "HEAD");
    repo.git(&["update-ref", "refs/remotes/origin/x", &id]);
    // The page may be on the branch itself: once it is gone, HEAD alone holds the commits.
    let held = || {
        let lost = lost_with(&repo.path, "refs/remotes/origin/x", &id).unwrap();
        let subjects = lost.commits.into_iter().map(|commit| commit.subject);
        (lost.commit_count, subjects.flatten().collect::<Vec<_>>())
    };
    let both = vec!["theirs too".to_owned(), "theirs".to_owned()];
    repo.git(&["remote", "add", "origin", "nowhere"]);
    repo.git(&["remote", "set-head", "origin", "x"]);
    assert_eq!(held(), (2, both));
    repo.git(&["tag", "v1", "HEAD~"]);
    assert_eq!(held(), (1, vec!["theirs too".to_owned()]));
    repo.git(&["update-ref", "refs/remotes/origin/xy", &id]);
    assert_eq!(held(), (0, vec![]));
}

#[test]
fn only_a_commit_of_the_repository_is_accepted() {
    let repo = repository(&[], &[("f.txt", "topic\n")]);
    let tree = id(&repo, "topic^{tree}");
    let actions = [Action::Detach, Action::CherryPick, Action::Revert];
    for unknown in ["topic", "--quiet", &"0".repeat(40), &tree] {
        for action in actions {
            refused(&repo, || act(&repo.path, unknown, action, None));
        }
        let nothing = Lost::default();
        refused(&repo, || {
            act(&repo.path, unknown, Action::Hard, Some(&nothing))
        });
    }

    let empty = TempRepo::new();
    empty.git(&["fetch", "--quiet", repo.path.to_str().unwrap(), "topic"]);
    empty.git(&["read-tree", "--empty"]);
    let topic = id(&repo, "topic");
    let error = act(&empty.path, &topic, Action::Hard, Some(&Lost::default())).unwrap_err();
    assert!(error.contains("There is no commit yet"), "{error}");
}

/// The page may have read it before a commit, or before a file was changed.
#[test]
fn a_reset_never_loses_more_than_was_shown() {
    let repo = repository(&[], &[("f.txt", "topic\n")]);
    let topic = id(&repo, "topic");
    let read = || lost(&repo.path, &topic).unwrap();
    let reset = |shown: Option<&Lost>| act(&repo.path, &topic, Action::Hard, shown);
    let nothing = read();
    commit(&repo, &[], "alone");
    let one_commit = read();
    repo.write("mine.txt", "mine\n");
    for shown in [None, Some(&nothing), Some(&one_commit)] {
        let error = refused(&repo, || reset(shown));
        assert!(error.starts_with("More would be lost"), "{error}");
    }
    // Less is no surprise.
    let all = read();
    repo.write("mine.txt", "base\n");
    reset(Some(&all)).unwrap();
    assert_eq!(id(&repo, "main"), topic);
}
