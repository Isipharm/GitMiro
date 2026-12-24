//! Issue #56: a stash gives back what it took, and never costs the user a file, on throwaway repositories.
use super::{Action, Stash, change, list};
use crate::branches::tests::refused;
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

/// Issue #84: Git alone puts the version of the last commit over it, and its changes are not in the stash.
#[test]
fn a_file_marked_assume_unchanged_stays_as_it_is() {
    let repo = TempRepo::new();
    repo.commit_file("settings é.json", "base\n", "base");
    repo.git(&["update-index", "--assume-unchanged", "settings é.json"]);
    // Of another size: Git may take a file of the same size, written in the same second, for unchanged.
    repo.write("settings é.json", "my own\n");
    repo.write("new.txt", "new\n");
    let before = (files(&repo), lists(&repo));
    push(&repo, "").unwrap();
    assert_eq!(files(&repo)["settings é.json"], "my own\n");
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
    restore(&repo, true).unwrap();
    assert_eq!((files(&repo), lists(&repo)), before);
    let marks = repo.text(&["-c", "core.quotePath=false", "ls-files", "-v"]);
    assert!(marks.contains("h settings é.json"), "{marks}");

    // Git makes the stash, deletes the new files, then stops.
    repo.git(&["update-index", "--no-assume-unchanged", "settings é.json"]);
    repo.git(&["add", "."]);
    repo.git(&["update-index", "--assume-unchanged", "settings é.json"]);
    repo.write("settings é.json", "again\n");
    let error = refused(&repo, || push(&repo, ""));
    assert!(error.contains("settings é.json is marked"), "{error}");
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
        if staged {
            repo.git(&["bisect", "start"]); // it hides the conflicts, and does not keep the stash from coming back
        }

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

/// A repository with a file `f`, a folder `d`, and logs that Git ignores but for `kept.log`.
fn replaceable() -> TempRepo {
    let repo = TempRepo::new();
    repo.write(".gitignore", "*.log\n");
    repo.write("f", "base\n");
    repo.write("kept.log", "base\n");
    fs::create_dir(repo.path.join("d")).unwrap();
    repo.write("d/x", "base\n");
    repo.git(&["add", "--force", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    repo
}

/// Puts a folder with that file in the place of `f`.
fn folder_for_file(repo: &TempRepo, name: &str) {
    fs::remove_file(repo.path.join("f")).unwrap();
    fs::create_dir(repo.path.join("f")).unwrap();
    repo.write(name, "precious\n");
}

/// Puts a file in the place of `d`.
fn file_for_folder(repo: &TempRepo) {
    fs::remove_dir_all(repo.path.join("d")).unwrap();
    repo.write("d", "precious\n");
}

/// Leaves `kept.log` on the disk, ignored like the others.
fn no_longer_tracked(repo: &TempRepo) {
    repo.write("kept.log", "stashed\n");
    repo.git(&["rm", "--quiet", "--cached", "kept.log"]);
}

fn exclude(repo: &TempRepo, name: &str) {
    repo.write(".git/info/exclude", &format!("{name}\n"));
}

/// A repository of its own in a new folder.
pub(crate) fn nested(repo: &TempRepo, name: &str) {
    let path = repo.path.join(name);
    fs::create_dir(&path).unwrap();
    git_in(&path, &["init", "--quiet"]);
    let identity = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
    let commit = ["commit", "--quiet", "--allow-empty", "-m", "x"];
    git_in(&path, &[&identity[..], &commit].concat());
}

type Prepare<'a> = &'a dyn Fn(&TempRepo);

#[test]
fn what_replaces_a_file_comes_back_once_staged() {
    let cases: [Prepare; 4] = [
        &|repo| drop(repo.git(&["mv", "f", "F"])),
        &|repo| {
            folder_for_file(repo, "f/n");
            repo.git(&["add", "--all"]);
        },
        &|repo| {
            file_for_folder(repo);
            repo.git(&["add", "--all"]);
        },
        &|repo| no_longer_tracked(repo),
    ];
    for prepare in cases {
        let repo = replaceable();
        let base = files(&repo);
        prepare(&repo);
        let before = (files(&repo), lists(&repo));
        push(&repo, "").unwrap();
        assert_eq!(files(&repo), base);
        restore(&repo, true).unwrap();
        assert_eq!((files(&repo), lists(&repo)), before);
        assert!(stashes(&repo).is_empty());
    }
}

/// Git would stash it, and then not be able to apply it, or delete it without a word.
#[test]
fn what_replaces_a_file_is_never_lost() {
    let cases: [(&str, Prepare); 7] = [
        ("f", &|repo| {
            drop(repo.git(&["rm", "--quiet", "--cached", "f"]))
        }),
        ("f", &|repo| {
            repo.git(&["mv", "f", "g"]);
            repo.write("f", "precious\n");
        }),
        ("f", &|repo| folder_for_file(repo, "f/n")),
        ("f", &|repo| folder_for_file(repo, "f/ignored.log")),
        ("d/x", &|repo| {
            file_for_folder(repo);
            exclude(repo, "d");
        }),
        // Staged, then replaced: Git stashes both.
        ("e", &|repo| {
            repo.write("e", "staged\n");
            repo.git(&["add", "e"]);
            fs::remove_file(repo.path.join("e")).unwrap();
            fs::create_dir(repo.path.join("e")).unwrap();
            repo.write("e/n", "precious\n");
        }),
        ("f", &|repo| {
            fs::remove_file(repo.path.join("f")).unwrap();
            nested(repo, "f");
            repo.write("d/x", "changed\n");
        }),
    ];
    for (name, prepare) in cases {
        let repo = replaceable();
        prepare(&repo);
        let before = state(&repo);
        let error = push(&repo, "").unwrap_err();
        let expected = format!("Git could not bring back what stands in the place of {name}: ");
        assert!(error.starts_with(&expected), "{error}");
        assert_eq!(state(&repo), before);
        assert!(stashes(&repo).is_empty());
    }
}

/// Only the stash holds the version that was staged: without `--index`, it does not come back.
#[test]
fn a_staged_version_that_does_not_come_back_keeps_the_stash() {
    let repo = replaceable();
    repo.write("f", "staged\n");
    repo.git(&["add", "."]);
    repo.write("f", "unstaged\n");
    push(&repo, "").unwrap();
    repo.write("d/x", "mine\n");
    repo.git(&["add", "."]);

    let error = restore(&repo, true).unwrap_err();
    let expected = "The changes are back, except what was staged of f, ";
    assert!(error.starts_with(expected), "{error}");
    let changes = [vec!["Modified d/x".to_owned()], vec!["Modified f".into()]];
    assert_eq!(lists(&repo), changes);
    assert_eq!(files(&repo)["f"], "unstaged\n");
    assert_eq!(repo.text(&["show", "stash@{0}^2:f"]), "staged");
}

/// Git writes the new files of a stash even when it refuses its other changes.
#[test]
fn a_refused_stash_leaves_nothing_behind() {
    let repo = replaceable();
    repo.write("f", "base\nstashed\n");
    repo.write("d/new", "new\n");
    fs::create_dir(repo.path.join("n")).unwrap();
    repo.write("n/new", "new\n");
    push(&repo, "").unwrap();
    repo.git(&["mv", "f", "renamed"]);
    repo.git(&["commit", "--quiet", "-m", "renamed"]);
    repo.write("renamed", "mine\n");
    let before = state(&repo).files;

    let error = restore(&repo, true).unwrap_err();
    assert!(error.contains("renamed"), "{error}");
    assert_eq!(state(&repo).files, before);
    assert_eq!(stashes(&repo).len(), 1);

    repo.git(&["restore", "renamed"]);
    restore(&repo, true).unwrap();
    assert_eq!(files(&repo)["renamed"], "base\nstashed\n");
    assert_eq!(files(&repo)["n/new"], "new\n");
}

#[test]
fn what_stands_in_the_way_is_never_overwritten() {
    let stashed = || {
        let repo = replaceable();
        file_for_folder(&repo);
        repo.write("staged.txt", "stashed\n");
        repo.git(&["add", "--all"]);
        no_longer_tracked(&repo);
        repo.write("f", "stashed\n");
        fs::create_dir(repo.path.join("folder")).unwrap();
        repo.write("folder/new.txt", "stashed\n");
        push(&repo, "").unwrap();
        repo
    };
    let ignored = |repo: &TempRepo, name: &str| {
        exclude(repo, name);
        repo.write(name, "precious\n");
    };
    // A local change, a new file, one that Git ignores and overwrites without a word, one in a folder that the stash
    // replaces, then for a new file of the stash: a file of that name, ignored too, and a file in the place of its folder.
    let cases: [(&str, Prepare); 8] = [
        ("f", &|repo| repo.write("f", "mine\n")),
        ("staged.txt", &|repo| repo.write("staged.txt", "precious\n")),
        ("staged.txt", &|repo| ignored(repo, "staged.txt")),
        ("d", &|repo| repo.write("d/ignored.log", "precious\n")),
        ("kept.log", &|repo| {
            repo.git(&["rm", "--quiet", "kept.log"]);
            repo.git(&["commit", "--quiet", "-m", "no longer tracked"]);
            repo.write("kept.log", "precious\n");
        }),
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
    let repo = replaceable();
    repo.write("staged.txt", "stashed\n");
    repo.git(&["add", "."]);
    push(&repo, "").unwrap();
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
    nested(&repo, "nested");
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
    // A new one, once stashed, leaves its folder: it is not in the way of the stash.
    nested(&repo, "other");
    repo.git(&["-c", "advice.addEmbeddedRepo=false", "add", "other"]);
    push(&repo, "").unwrap();
    restore(&repo, true).unwrap();
    assert_eq!(lists(&repo)[0], ["Added other"]);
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
