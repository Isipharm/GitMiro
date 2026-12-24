//! Issue #55: what a discard gives up, and above all what it leaves, on throwaway repositories.
use super::{Discard, discard};
use crate::conflict_blocks::tests::conflicted;
use crate::regression_tests::{TempRepo, git_in, listed};
use crate::reveal::tests::link_outside;
use crate::test_dirs::TempDir;
use crate::{StatusFiles, StatusKind, repository_status};
use std::{collections::BTreeMap, fs, path::Path};

const ALL: StatusFiles = StatusFiles::All;

/// Every file under `root` but those of Git, with its content; a folder that holds none ends with a slash.
fn files(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, found: &mut BTreeMap<String, String>) {
        for entry in fs::read_dir(dir).unwrap().map(Result::unwrap) {
            let path = entry.path();
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .unwrap()
                .replace('\\', "/");
            if name == ".git" {
                continue;
            }
            if !entry.file_type().unwrap().is_dir() {
                found.insert(name, fs::read_to_string(&path).unwrap_or_default());
            } else if fs::read_dir(&path).unwrap().next().is_none() {
                found.insert(format!("{name}/"), String::new());
            } else {
                walk(root, &path, found);
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(root, root, &mut found);
    found
}

fn expect(repo: &TempRepo, expected: &[(&str, &str)]) {
    let expected = expected
        .iter()
        .map(|(name, text)| (name.to_string(), text.to_string()));
    assert_eq!(files(&repo.path), expected.collect());
}

/// The lists as `<kind> <path>`, staged then unstaged.
fn lists(repo: &TempRepo) -> [Vec<String>; 2] {
    let status = repository_status(&repo.path).unwrap();
    [&status.staged, &status.unstaged].map(|list| {
        list.iter()
            .map(|entry| format!("{:?} {}", entry.kind, entry.path))
            .collect()
    })
}

/// The same changes as `DiscardChangesGitActionTest` of the Kotlin application, and removed files.
fn changed() -> TempRepo {
    let repo = TempRepo::new();
    repo.write(".gitignore", "*.log\n");
    for name in [
        "staged.txt",
        "unstaged.txt",
        "both.txt",
        "gone.txt",
        "gone-staged.txt",
    ] {
        repo.write(name, "committed\n");
    }
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    for name in ["staged.txt", "both.txt", "new-staged.txt"] {
        repo.write(name, "staged\n");
    }
    repo.git(&["add", "."]);
    repo.git(&["rm", "--quiet", "gone-staged.txt"]);
    for name in ["unstaged.txt", "both.txt"] {
        repo.write(name, "unstaged\n");
    }
    fs::remove_file(repo.path.join("gone.txt")).unwrap();
    fs::create_dir_all(repo.path.join("new/folder")).unwrap();
    repo.write("new/folder/untracked.txt", "untracked\n");
    repo.write("ignored.log", "ignored\n");
    repo
}

#[test]
fn all_staged_changes_go_back_to_the_last_commit() {
    let repo = changed();
    let status = discard(&repo.path, Discard::Staged, &ALL).unwrap();
    assert!(status.staged.is_empty());
    expect(
        &repo,
        &[
            (".gitignore", "*.log\n"),
            ("staged.txt", "committed\n"),
            ("both.txt", "committed\n"), // its unstaged changes are lost too
            ("gone-staged.txt", "committed\n"),
            ("unstaged.txt", "unstaged\n"),
            ("new/folder/untracked.txt", "untracked\n"),
            ("ignored.log", "ignored\n"),
        ],
    );
    assert_eq!(
        lists(&repo)[1],
        [
            "Removed gone.txt",
            "Added new/folder/untracked.txt",
            "Modified unstaged.txt"
        ]
    );

    // Nothing is committed yet: the staged files are all new ones.
    let repo = TempRepo::new();
    repo.write("first.txt", "first\n");
    repo.git(&["add", "."]);
    discard(&repo.path, Discard::Staged, &ALL).unwrap();
    expect(&repo, &[]);
}

#[test]
fn all_unstaged_changes_go_back_to_what_is_staged() {
    let repo = changed();
    let status = discard(&repo.path, Discard::Unstaged, &ALL).unwrap();
    assert!(status.unstaged.is_empty());
    expect(
        &repo,
        &[
            (".gitignore", "*.log\n"),
            ("staged.txt", "staged\n"),
            ("both.txt", "staged\n"),
            ("new-staged.txt", "staged\n"),
            ("unstaged.txt", "committed\n"),
            ("gone.txt", "committed\n"),
            ("ignored.log", "ignored\n"),
        ],
    );
    assert_eq!(
        lists(&repo)[0],
        [
            "Modified both.txt",
            "Removed gone-staged.txt",
            "Added new-staged.txt",
            "Modified staged.txt"
        ]
    );
}

#[test]
fn only_the_files_listed_change() {
    let repo = TempRepo::new();
    fs::create_dir(repo.path.join("folder")).unwrap();
    let names = ["[a].txt", "a.txt", "é & co.txt", "folder/kept.txt"];
    for name in names {
        repo.write(name, "committed\n");
    }
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    for name in names
        .into_iter()
        .chain(["folder/new.txt", "folder/other.txt"])
    {
        repo.write(name, "changed\n");
    }
    // `[a].txt` is a name here, not a pattern that matches `a.txt`; what left the list since it was read is skipped.
    let files = listed(&["[a].txt", "é & co.txt", "folder/new.txt", "gone since.txt"]);
    discard(&repo.path, Discard::Unstaged, &files).unwrap();
    expect(
        &repo,
        &[
            ("[a].txt", "committed\n"),
            ("a.txt", "changed\n"),
            ("é & co.txt", "committed\n"),
            ("folder/kept.txt", "changed\n"),
            ("folder/other.txt", "changed\n"),
        ],
    );
    let error = discard(&repo.path, Discard::Unstaged, &files)
        .err()
        .unwrap();
    assert_eq!(error, "The selected changes are no longer unstaged");
}

#[test]
fn deleting_a_file_leaves_the_index() {
    let repo = changed();
    discard(
        &repo.path,
        Discard::Delete,
        &listed(&["both.txt", "new/folder/untracked.txt"]),
    )
    .unwrap();
    let after = files(&repo.path);
    assert!(!after.contains_key("both.txt"));
    assert!(
        !after.keys().any(|name| name.starts_with("new/")),
        "{after:?}"
    );
    let [staged, unstaged] = lists(&repo);
    assert!(staged.contains(&"Modified both.txt".to_owned()));
    assert_eq!(
        unstaged,
        [
            "Removed both.txt",
            "Removed gone.txt",
            "Modified unstaged.txt"
        ]
    );
}

/// `git restore` empties such a file instead of deleting it.
#[test]
fn an_intent_to_add_goes_with_its_file() {
    let repo = changed();
    repo.git(&["add", "--intent-to-add", "new/folder/untracked.txt"]);
    // Removed from the index only: this one is untracked too, and stays removed.
    repo.git(&["rm", "--quiet", "--cached", "unstaged.txt"]);
    let files = listed(&["new/folder/untracked.txt", "unstaged.txt"]);
    discard(&repo.path, Discard::Unstaged, &files).unwrap();
    let [staged, unstaged] = lists(&repo);
    assert!(staged.contains(&"Removed unstaged.txt".to_owned()));
    assert_eq!(unstaged, ["Modified both.txt", "Removed gone.txt"]);
}

/// `git restore` deletes both without a word.
#[test]
fn what_took_the_place_of_a_file_or_of_its_folder_is_kept() {
    let repo = TempRepo::new();
    fs::create_dir(repo.path.join("folder")).unwrap();
    for name in ["file", "folder/inside.txt", "other.txt"] {
        repo.write(name, "committed\n");
    }
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    fs::remove_file(repo.path.join("file")).unwrap();
    fs::create_dir(repo.path.join("file")).unwrap();
    repo.write("file/precious.txt", "precious\n");
    fs::remove_dir_all(repo.path.join("folder")).unwrap();
    repo.write("folder", "precious\n");
    repo.write("other.txt", "changed\n");

    // Both are named, and the other file is discarded all the same.
    let files = listed(&["file", "folder/inside.txt", "other.txt"]);
    let error = discard(&repo.path, Discard::Unstaged, &files)
        .err()
        .unwrap();
    assert!(
        error.contains("file: a folder has taken its place"),
        "{error}"
    );
    assert!(error.contains("(and 1 more)"), "{error}");
    let kept = [
        ("file/precious.txt", "precious\n"),
        ("folder", "precious\n"),
        ("other.txt", "committed\n"),
    ];
    expect(&repo, &kept);

    // Also when they are staged as removed.
    repo.git(&["rm", "--quiet", "--cached", "file", "folder/inside.txt"]);
    discard(&repo.path, Discard::Staged, &ALL).err().unwrap();
    expect(&repo, &kept);

    // With everything listed, what is in the way is deleted first.
    discard(&repo.path, Discard::Unstaged, &ALL).unwrap();
    expect(
        &repo,
        &[
            ("file", "committed\n"),
            ("folder/inside.txt", "committed\n"),
            ("other.txt", "committed\n"),
        ],
    );
}

/// `git rm --cached` and a rule that ignores the file: no list shows it, and nothing else holds what it has become.
#[test]
fn a_file_still_there_after_its_staged_removal_is_kept() {
    let repo = TempRepo::new();
    repo.commit_file(".env", "committed\n", "base");
    repo.git(&["rm", "--quiet", "--cached", ".env"]);
    repo.write(".env", "precious\n");
    repo.write(".git/info/exclude", ".env\n");
    assert_eq!(lists(&repo), [vec!["Removed .env".to_owned()], vec![]]);
    discard(&repo.path, Discard::Staged, &ALL).unwrap();
    expect(&repo, &[(".env", "precious\n")]);
    assert_eq!(lists(&repo), [vec![], vec!["Modified .env".to_owned()]]);
}

/// Git replaces such a link without entering it.
#[test]
fn a_link_to_a_folder_goes_back_to_its_target() {
    let repo = TempRepo::new();
    repo.git(&["config", "core.symlinks", "true"]);
    let link = repo.path.join("current");
    let point_to = |target: &str| {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, &link);
        #[cfg(windows)]
        return std::os::windows::fs::symlink_dir(target, &link);
    };
    if cfg!(windows) && point_to("v1").is_err() {
        eprintln!("skipped: this account may not create links (the CI may)");
        return;
    }
    if !cfg!(windows) {
        point_to("v1").unwrap();
    }
    for version in ["v1", "v2"] {
        fs::create_dir(repo.path.join(version)).unwrap();
        repo.write(&format!("{version}/f.txt"), version);
    }
    repo.git(&["add", "."]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    fs::remove_file(&link)
        .or_else(|_| fs::remove_dir(&link))
        .unwrap();
    point_to("v2").unwrap();
    assert_eq!(lists(&repo), [vec![], vec!["Modified current".to_owned()]]);
    discard(&repo.path, Discard::Unstaged, &ALL).unwrap();
    assert_eq!(fs::read_link(&link).unwrap(), Path::new("v1"));
    for version in ["v1", "v2"] {
        let file = repo.path.join(version).join("f.txt");
        assert_eq!(fs::read_to_string(file).unwrap(), version);
    }
}

/// Git enters a junction as if it were a folder: it lists the files behind it as untracked, and deletes them to restore a
/// file whose place it took. It never enters a symbolic link.
#[test]
fn nothing_outside_the_repository_is_deleted() {
    let outside = TempDir::new("discard-outside");
    let precious = outside.0.join("precious.txt");
    fs::write(&precious, "precious").unwrap();
    let repo = TempRepo::new();
    repo.commit_file("link", "a file\n", "base");
    fs::remove_file(repo.path.join("link")).unwrap();
    let link = link_outside(&repo, &outside.0);

    // On Windows: the file alone, what Git lists behind the junction, then both.
    for (files, refusal) in [
        (listed(&["link"]), "link: a folder has taken its place"),
        (
            listed(&["link/precious.txt"]),
            "link/precious.txt: a file or a link stands in the place",
        ),
        (ALL, "(and 1 more)"),
    ] {
        let result = discard(&repo.path, Discard::Unstaged, &files);
        assert_eq!(fs::read_to_string(&precious).unwrap(), "precious");
        if cfg!(windows) {
            let error = result.err().unwrap();
            assert!(error.contains(refusal), "{error}");
            assert!(link.symlink_metadata().is_ok());
        }
    }
    if !cfg!(windows) {
        assert_eq!(fs::read_to_string(&link).unwrap(), "a file\n");
    }
}

#[test]
fn conflicts_submodules_and_nested_repositories_are_left() {
    let source = TempRepo::new();
    source.commit_file("inside.txt", "inside\n", "base");
    let repo = TempRepo::new();
    repo.commit_file("base.txt", "base\n", "base");
    repo.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "add",
        source.path.to_str().unwrap(),
        "module",
    ]);
    // Staged: its index entry goes, its folder stays, a nested repository from then on.
    discard(&repo.path, Discard::Staged, &listed(&["module"])).unwrap();
    assert_eq!(
        lists(&repo),
        [
            vec!["Added .gitmodules".to_owned()],
            vec!["Added module/".to_owned()]
        ]
    );
    for files in [ALL, listed(&["module/"])] {
        let error = discard(&repo.path, Discard::Unstaged, &files)
            .err()
            .unwrap();
        assert!(error.contains("cannot be discarded"), "{error}");
    }

    // Unstaged: changes in its folder.
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", "module"]);
    repo.write("module/inside.txt", "precious\n");
    repo.write("base.txt", "changed\n");
    assert!(discard(&repo.path, Discard::Unstaged, &listed(&["module"])).is_err());
    discard(&repo.path, Discard::Unstaged, &ALL).unwrap();
    let after = files(&repo.path);
    assert_eq!(
        (
            after["base.txt"].as_str(),
            after["module/inside.txt"].as_str()
        ),
        ("base\n", "precious\n")
    );

    // A commit staged for it: only the index goes back.
    git_in(
        &repo.path.join("module"),
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "--quiet",
            "-am",
            "more",
        ],
    );
    repo.git(&["add", "module"]);
    discard(&repo.path, Discard::Staged, &ALL).unwrap();
    assert_eq!(lists(&repo), [vec![], vec!["Modified module".to_owned()]]);
    assert_eq!(files(&repo.path)["module/inside.txt"], "precious\n");
}

/// Conflicts alone (here a stash that did not apply) are no operation: they stay, the other files are discarded.
#[test]
fn an_operation_in_progress_refuses_and_a_conflict_alone_stays() {
    let repo = conflicted(&[(
        "conflict.txt",
        Some(b"base\n"),
        Some(b"ours\n"),
        Some(b"theirs\n"),
    )]);
    repo.write("keep.txt", "changed\n");
    repo.write("new.txt", "new\n");
    let before = files(&repo.path);
    for action in [Discard::Unstaged, Discard::Delete] {
        for files in [ALL, listed(&["keep.txt"])] {
            let error = discard(&repo.path, action, &files).err().unwrap();
            assert!(error.contains("finish or abort it before"), "{error}");
        }
    }
    assert_eq!(files(&repo.path), before);

    let repo = TempRepo::new();
    repo.commit_file("conflict.txt", "base\n", "base");
    repo.commit_file("keep.txt", "keep\n", "keep");
    repo.write("conflict.txt", "stashed\n");
    repo.git(&["stash", "--quiet"]);
    repo.commit_file("conflict.txt", "ours\n", "ours");
    assert!(!repo.run(&["stash", "pop"]).status.success());
    repo.write("keep.txt", "changed\n");
    let conflict = files(&repo.path)["conflict.txt"].clone();
    let status = discard(&repo.path, Discard::Unstaged, &ALL).unwrap();
    assert!(
        status
            .unstaged
            .iter()
            .all(|entry| entry.kind == StatusKind::Conflicting)
    );
    expect(
        &repo,
        &[("conflict.txt", &conflict), ("keep.txt", "keep\n")],
    );
    assert!(discard(&repo.path, Discard::Unstaged, &listed(&["conflict.txt"])).is_err());
}
