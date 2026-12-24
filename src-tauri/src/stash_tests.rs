//! Issue #56: a stash gives back what it took, and never costs the user a file, on throwaway repositories.
use super::{Action, Stash, change, list};
use crate::conflict_blocks::tests::{conflicted, state};
use crate::discard::tests::{changed, files, lists};
use crate::regression_tests::{TempRepo, git_in};
use crate::repository_summary;
use std::fs;

fn push(repo: &TempRepo, message: &str) -> Result<(), String> {
    let message = message.to_owned();
    change(&repo.path, &Action::Push { message })
}

/// The entries of the stash, the last one first.
fn stashes(repo: &TempRepo) -> Vec<Stash> {
    list(&repo.path).unwrap()
}

fn messages(repo: &TempRepo) -> Vec<String> {
    let stashes = stashes(repo).into_iter();
    stashes.map(|stash| stash.message).collect()
}

/// Pops or applies the last stash.
fn restore(repo: &TempRepo, pop: bool) -> Result<(), String> {
    let id = stashes(repo).remove(0).id;
    let action = if pop {
        Action::Pop { id }
    } else {
        Action::Apply { id }
    };
    change(&repo.path, &action)
}

#[test]
fn every_change_comes_back_as_it_was() {
    let repo = changed();
    repo.write("marked.txt", "marked\n");
    let before = (files(&repo), lists(&repo));
    repo.git(&["add", "--intent-to-add", "marked.txt"]); // Git alone refuses to stash it

    push(&repo, "  my é \"message\" ").unwrap();
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
    assert_eq!(files(&repo)["ignored.log"], "ignored\n");
    assert_eq!(messages(&repo), ["On main: my é \"message\""]);

    restore(&repo, false).unwrap();
    assert_eq!((files(&repo), lists(&repo)), before);
    assert_eq!(stashes(&repo).len(), 1);

    push(&repo, "").unwrap();
    let base = repo.text(&["log", "-1", "--format=WIP on main: %h %s"]);
    assert_eq!(messages(&repo), [&base, "On main: my é \"message\""]);
    restore(&repo, true).unwrap();
    assert_eq!((files(&repo), lists(&repo)), before);
    assert_eq!(messages(&repo), ["On main: my é \"message\""]);
}

/// As `ApplyStashGitActionTest` of the Kotlin application.
#[test]
fn a_conflict_keeps_the_stash_and_its_new_files() {
    for staged in [false, true] {
        let repo = TempRepo::new();
        repo.commit_file("conflict.txt", "base\n", "base");
        repo.write("conflict.txt", "stashed\n");
        if staged {
            repo.git(&["add", "."]); // `git stash apply --index` refuses it, and does nothing
        }
        repo.write("new-staged.txt", "new staged\n");
        repo.git(&["add", "new-staged.txt"]);
        repo.write("new.txt", "new\n");
        push(&repo, "").unwrap();
        repo.commit_file("conflict.txt", "ours\n", "ours");

        restore(&repo, true).unwrap();
        let files = files(&repo);
        assert!(files["conflict.txt"].contains("<<<<<<<"), "{files:?}");
        assert_eq!(files["new-staged.txt"], "new staged\n");
        assert_eq!(files["new.txt"], "new\n");
        assert_eq!(stashes(&repo).len(), 1);

        // Git cannot stash a conflict, nor apply over one.
        for result in [push(&repo, ""), restore(&repo, false)] {
            assert!(
                result
                    .unwrap_err()
                    .contains("Resolve and stage the conflicts")
            );
        }
    }
}

#[test]
fn what_stands_in_the_way_is_never_overwritten() {
    let stashed = || {
        let repo = TempRepo::new();
        repo.commit_file("tracked.txt", "base\n", "base");
        fs::create_dir(repo.path.join("folder")).unwrap();
        repo.write("tracked.txt", "stashed\n");
        repo.write("staged.txt", "stashed\n");
        repo.git(&["add", "staged.txt"]);
        repo.write("folder/new.txt", "stashed\n");
        push(&repo, "").unwrap();
        repo
    };
    let ignored = |repo: &TempRepo, name: &str| {
        repo.write(".git/info/exclude", &format!("{name}\n"));
        repo.write(name, "precious\n");
    };
    // A local change, a new file, one that Git ignores and overwrites without a word, then for a new file of the stash:
    // a file of that name, ignored too, and a file in the place of its folder.
    type Prepare<'a> = &'a dyn Fn(&TempRepo);
    let cases: [(&str, Prepare); 6] = [
        ("tracked.txt", &|repo| repo.write("tracked.txt", "mine\n")),
        ("staged.txt", &|repo| repo.write("staged.txt", "precious\n")),
        ("staged.txt", &|repo| ignored(repo, "staged.txt")),
        ("folder/new.txt", &|repo| {
            fs::create_dir(repo.path.join("folder")).unwrap();
            repo.write("folder/new.txt", "precious\n");
        }),
        ("folder/new.txt", &|repo| {
            fs::create_dir(repo.path.join("folder")).unwrap();
            ignored(repo, "folder/new.txt");
        }),
        ("folder/new.txt", &|repo| repo.write("folder", "precious\n")),
    ];
    for (name, prepare) in cases {
        let repo = stashed();
        prepare(&repo);
        let before = state(&repo);
        for pop in [false, true] {
            let error = restore(&repo, pop).unwrap_err();
            let expected = format!("The stash would overwrite {name}. ");
            assert!(error.starts_with(&expected), "{error}");
        }
        assert_eq!(state(&repo), before);
        assert_eq!(stashes(&repo).len(), 1);
    }

    // The same new file committed since: an ordinary merge, not an obstacle.
    let repo = stashed();
    repo.commit_file("staged.txt", "stashed\n", "same");
    restore(&repo, true).unwrap();
    assert!(stashes(&repo).is_empty());
}

/// With `--index`, Git unstages the other files, and loses what was staged of them.
#[test]
fn files_staged_since_stay_staged() {
    let repo = TempRepo::new();
    repo.commit_file("mine.txt", "base\n", "mine");
    repo.commit_file("tracked.txt", "base\n", "base");
    repo.write("tracked.txt", "stashed\n");
    repo.git(&["add", "."]);
    push(&repo, "").unwrap();
    repo.write("mine.txt", "staged\n");
    repo.git(&["add", "."]);
    repo.write("mine.txt", "unstaged\n");

    restore(&repo, true).unwrap();
    assert_eq!(repo.text(&["show", ":mine.txt"]), "staged");
    assert_eq!(files(&repo)["mine.txt"], "unstaged\n");
    assert_eq!(files(&repo)["tracked.txt"], "stashed\n");
}

#[test]
fn an_operation_in_progress_is_left_alone() {
    let repo = conflicted(&[("a.txt", Some(b"base\n"), Some(b"ours\n"), Some(b"theirs\n"))]);
    repo.write("a.txt", "resolved\n");
    repo.git(&["add", "a.txt"]);
    let before = state(&repo);
    // Git would stash, and forget the merge.
    let error = push(&repo, "").unwrap_err();
    assert!(error.contains("A Git operation is in progress"), "{error}");
    assert!(repo.path.join(".git/MERGE_HEAD").exists());
    assert_eq!(state(&repo), before);
}

#[test]
fn nothing_to_stash_is_an_error() {
    let repo = TempRepo::new();
    repo.write("new.txt", "new\n");
    let unborn = Err("There is no commit yet. Nothing was changed".to_owned());
    assert_eq!(push(&repo, ""), unborn);
    assert_eq!(fs::read(repo.path.join("new.txt")).unwrap(), b"new\n");

    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    let nested = repo.path.join("nested");
    fs::create_dir(&nested).unwrap();
    git_in(&nested, &["init", "--quiet"]);
    git_in(
        &nested,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "x",
        ],
    );
    let nothing = Err("There is nothing to stash".to_owned());
    assert_eq!(lists(&repo)[1], ["Added nested/"]);
    assert_eq!(push(&repo, ""), nothing);
    // The same repository as a submodule, staged then changed.
    repo.git(&["-c", "advice.addEmbeddedRepo=false", "add", "nested"]);
    repo.write("nested/in.txt", "in\n");
    assert_eq!(
        lists(&repo),
        [["Added nested".to_owned()], ["Modified nested".to_owned()]]
    );
    assert_eq!(push(&repo, ""), nothing);
    repo.git(&["commit", "--quiet", "-m", "module"]);
    assert_eq!(push(&repo, ""), nothing);
    // With another change, it is left as it is, and does not keep the stash from coming back.
    repo.write("new.txt", "changed\n");
    push(&repo, "").unwrap();
    assert_eq!(lists(&repo), [vec![], vec!["Modified nested".to_owned()]]);
    repo.git(&["checkout", "--quiet", "--orphan", "other"]);
    assert_eq!(restore(&repo, true), unborn);
    repo.git(&["checkout", "--quiet", "main"]);
    restore(&repo, true).unwrap();
    assert_eq!(files(&repo)["new.txt"], "changed\n");
    assert!(stashes(&repo).is_empty());
}

#[test]
fn a_stash_is_deleted_by_its_commit() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "base\n", "base");
    for name in ["one", "two", "three"] {
        repo.write("a.txt", name);
        push(&repo, name).unwrap();
    }
    let id = stashes(&repo).remove(1).id;
    change(&repo.path, &Action::Drop { id: id.clone() }).unwrap();
    assert_eq!(messages(&repo), ["On main: three", "On main: one"]);
    for action in [Action::Drop { id: id.clone() }, Action::Pop { id }] {
        let error = change(&repo.path, &action).unwrap_err();
        assert!(error.contains("no longer in the list"), "{error}");
    }
    assert_eq!(files(&repo)["a.txt"], "base\n");
}

/// Git lists the commits of its index and of its new files too.
#[test]
fn a_stash_is_one_node_of_the_history() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "base\n", "base");
    repo.write("a.txt", "changed\n");
    repo.write("new.txt", "new\n");
    push(&repo, "mine").unwrap();
    let summary = repository_summary(&repo.path).unwrap();
    let base = summary.history_head.unwrap();
    let nodes = summary.page.commits.iter();
    assert_eq!(
        nodes
            .map(|commit| (commit.subject.as_str(), commit.parents.as_slice()))
            .collect::<Vec<_>>(),
        [("On main: mine", &[base][..]), ("base", &[])]
    );
    assert_eq!(summary.page.next_skip, 4);
    assert_eq!(summary.history_refs.stashes[0].parents.len(), 3);
}
