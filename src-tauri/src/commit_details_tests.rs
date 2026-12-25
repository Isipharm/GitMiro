use super::{ChangedFile, CommitDetails, changed_file, commit_details, file_diff, parse_details};
use crate::{FileDiff, FileDiffKind, StatusKind, regression_tests::TempRepo, status_entry};
use std::fs;

/// Settings that would change what `git show` prints, or run a program.
pub(crate) const HOSTILE_CONFIG: [(&str, &str); 11] = [
    ("color.ui", "always"),
    ("diff.context", "0"),
    ("diff.external", "gitmiro-must-not-run-this"),
    ("diff.ignoreSubmodules", "all"),
    ("diff.noprefix", "true"),
    ("diff.renames", "false"),
    ("diff.submodule", "log"),
    ("format.pretty", "oneline"),
    ("i18n.logOutputEncoding", "ISO-8859-1"),
    ("log.diffMerges", "off"),
    ("log.showRoot", "false"),
];

fn head(repo: &TempRepo) -> String {
    repo.text(&["rev-parse", "HEAD"])
}

fn commit_all(repo: &TempRepo, message: &str) -> String {
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", message]);
    head(repo)
}

/// Each file as `(kind, path, former path)`.
fn files(details: &CommitDetails) -> Vec<(StatusKind, &str, Option<&str>)> {
    details
        .files
        .iter()
        .map(|file| {
            (
                file.entry.kind,
                file.entry.path.as_str(),
                file.original.as_ref().map(|entry| entry.path.as_str()),
            )
        })
        .collect()
}

/// The diff of a listed file, which the page sends back as it got it.
fn diff(repo: &TempRepo, commit: &str, path: &str) -> FileDiff {
    let mut files = commit_details(&repo.path, commit).unwrap().files;
    files.retain(|file| file.entry.path == path);
    let json = serde_json::to_string(&files[0]).unwrap();
    file_diff(&repo.path, commit, &serde_json::from_str(&json).unwrap()).unwrap()
}

/// The lines of the only hunk of that diff.
fn changed(repo: &TempRepo, commit: &str, path: &str) -> Vec<String> {
    let diff = diff(repo, commit, path);
    assert!(matches!(diff.kind, FileDiffKind::Text), "{path}");
    assert_eq!(diff.hunks.len(), 1, "{path}");
    let lines = diff.hunks[0].lines.iter();
    lines.map(|line| line.text.clone()).collect()
}

#[test]
fn describes_a_commit_and_the_files_it_changed() {
    let repo = TempRepo::new();
    for (key, value) in HOSTILE_CONFIG {
        repo.git(&["config", key, value]);
    }
    repo.write("old name.txt", "1\n2\n3\n4\n5\n6\n7\n8\n");
    repo.write("kept.txt", "kept\n");
    repo.write("gone.txt", "gone\n");
    fs::write(repo.path.join("image.bin"), b"a\0b").unwrap();
    let first = commit_all(&repo, "First");

    fs::rename(repo.path.join("old name.txt"), repo.path.join("né.txt")).unwrap();
    repo.write("né.txt", "1\n2\n3\n4\n5\n6\n7\neight\n");
    repo.write("kept.txt", "kept\nand more\n");
    repo.write("[1].txt", "new\n");
    fs::remove_file(repo.path.join("gone.txt")).unwrap();
    fs::write(repo.path.join("image.bin"), b"a\0c").unwrap();
    repo.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{first},module"),
    ]);
    fs::create_dir(repo.path.join("module")).unwrap(); // a submodule that is not checked out
    let second = commit_all(&repo, "Été\n\nLine 1\n\nLine 2\n");

    // The first commit against an empty tree.
    let details = commit_details(&repo.path, &first).unwrap();
    assert_eq!(details.parents, Vec::<String>::new());
    assert_eq!((details.added, details.removed), (10, 0));
    assert!(
        details
            .files
            .iter()
            .all(|file| file.entry.kind == StatusKind::Added)
    );
    assert_eq!(details.files.len(), 4);

    let details = commit_details(&repo.path, &second).unwrap();
    assert_eq!(
        (details.id.as_str(), details.parents.as_slice()),
        (second.as_str(), std::slice::from_ref(&first))
    );
    assert_eq!(
        (details.subject.as_str(), details.body.as_str()),
        ("Été", "Line 1\n\nLine 2")
    );
    assert_eq!(
        (details.author.as_str(), details.email.as_str()),
        ("GitMiro Test", "gitmiro-test@example.invalid")
    );
    assert_eq!(details.date, repo.text(&["log", "-1", "--format=%aI"]));
    assert_eq!(
        files(&details),
        [
            (StatusKind::Added, "[1].txt", None),
            (StatusKind::Removed, "gone.txt", None),
            (StatusKind::Modified, "image.bin", None),
            (StatusKind::Modified, "kept.txt", None),
            (StatusKind::Added, "module", None),
            (StatusKind::Renamed, "né.txt", Some("old name.txt")),
        ]
    );
    // [1].txt +1, gone.txt -1, kept.txt +1, module +1 (its commit), né.txt +1 -1; the binary file counts none.
    assert_eq!((details.added, details.removed), (4, 2));
    assert!(!details.truncated);

    // One hunk per edited file; a rename is one file, not a removal and an addition.
    assert_eq!(changed(&repo, &second, "kept.txt"), ["kept", "and more"]);
    assert_eq!(changed(&repo, &second, "[1].txt"), ["new"]);
    assert_eq!(changed(&repo, &second, "gone.txt"), ["gone"]);
    assert_eq!(
        changed(&repo, &second, "né.txt"),
        ["5", "6", "7", "8", "eight"]
    );
    let kind = |path| diff(&repo, &second, path).kind;
    assert!(matches!(kind("image.bin"), FileDiffKind::Binary));
    assert!(matches!(kind("module"), FileDiffKind::Submodule));

    // A merge shows what it brought to its first parent, nothing else.
    repo.git(&["switch", "--quiet", "-c", "side", &first]);
    repo.commit_file("side.txt", "side\n", "Side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.git(&["merge", "--quiet", "--no-ff", "-m", "Merge side", "side"]);
    let merge = head(&repo);
    let details = commit_details(&repo.path, &merge).unwrap();
    assert_eq!(details.parents.len(), 2);
    assert_eq!(details.parents[0], second);
    assert_eq!(files(&details), [(StatusKind::Added, "side.txt", None)]);
    assert_eq!(changed(&repo, &merge, "side.txt"), ["side"]);

    repo.git(&["commit", "--quiet", "--allow-empty", "-m", "Empty"]);
    let details = commit_details(&repo.path, &head(&repo)).unwrap();
    assert_eq!(
        (details.subject.as_str(), details.files.len()),
        ("Empty", 0)
    );
}

#[test]
fn a_file_is_told_apart_from_a_directory_of_its_name() {
    let repo = TempRepo::new();
    repo.write("moved", "1\n2\n3\n4\n");
    repo.write("replaced", "file\n");
    let first = commit_all(&repo, "Files");
    let module = format!("160000,{first},module");
    repo.git(&["update-index", "--add", "--cacheinfo", &module]);
    repo.git(&["commit", "--quiet", "-m", "Submodule"]);
    let files = head(&repo);

    // Each gives its name to a directory: one moves into it, the others are gone.
    repo.git(&["rm", "--quiet", "--cached", "moved", "replaced", "module"]);
    fs::remove_file(repo.path.join("moved")).unwrap();
    fs::remove_file(repo.path.join("replaced")).unwrap();
    for name in ["moved", "replaced", "module"] {
        fs::create_dir_all(repo.path.join(name)).unwrap();
        repo.write(&format!("{name}/new"), "new\n");
    }
    repo.write("moved/file", "1\n2\n3\n4\n5\n");
    let directories = commit_all(&repo, "Directories");
    // And the reverse.
    let tree = format!("{files}^{{tree}}");
    let back = repo.text(&["commit-tree", "-p", &directories, "-m", "Back", &tree]);

    for (commit, moved) in [(&directories, "moved/file"), (&back, "moved")] {
        assert_eq!(changed(&repo, commit, moved), ["2", "3", "4", "5"]);
        assert_eq!(changed(&repo, commit, "replaced"), ["file"]);
        let module = diff(&repo, commit, "module");
        assert!(matches!(module.kind, FileDiffKind::Submodule));
    }
}

#[test]
fn a_file_too_large_to_show_is_not_an_error() {
    let repo = TempRepo::new();
    repo.commit_file("large.txt", &"0123456789abcdef\n".repeat(40_000), "Large");
    let commit = head(&repo);
    let details = commit_details(&repo.path, &commit).unwrap();
    assert_eq!((details.added, details.truncated), (40_000, false));
    let diff = diff(&repo, &commit, "large.txt");
    assert!(matches!(diff.kind, FileDiffKind::TooLarge));
    assert!(diff.patch.is_none());
}

#[test]
fn refuses_what_is_not_a_commit_or_a_file_of_it() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "one\n", "One");
    repo.commit_file("other.txt", "two\n", "Two");
    let commit = head(&repo);
    let blob = repo.text(&["rev-parse", "HEAD:file.txt"]);
    let file = |path: &[u8], original: Option<&[u8]>| ChangedFile {
        entry: status_entry(path, StatusKind::Modified),
        original: original.map(|path| status_entry(path, StatusKind::Removed)),
    };
    for id in [
        "",
        "HEAD",
        "--output=stolen",
        &commit[..12],
        &blob,
        &"0".repeat(40),
    ] {
        assert!(commit_details(&repo.path, id).is_err(), "{id:?}");
        assert!(
            file_diff(&repo.path, id, &file(b"other.txt", None)).is_err(),
            "{id:?}"
        );
    }
    for path in [&b""[..], b"file.txt", b"*", b"a\0b"] {
        assert!(
            file_diff(&repo.path, &commit, &file(path, None)).is_err(),
            "{path:?}"
        );
    }
    assert!(file_diff(&repo.path, &commit, &file(b"other.txt", None)).is_ok());
    assert!(file_diff(&repo.path, &commit, &file(b"other.txt", Some(b""))).is_err());
    assert!(!repo.path.join("stolen").exists());
}

#[test]
fn a_cut_list_keeps_its_complete_files() {
    let output = b"id\0\0Name\0mail\0date\0Subject\0Body\n\0\0\n:100644 100644 1 2 M\0one\0:100644 100644 1 2 R090\0two\0thr";
    let details = parse_details(output, true).unwrap();
    assert_eq!(files(&details), [(StatusKind::Modified, "one", None)]);
    assert!(details.truncated);
    assert!(parse_details(output, false).is_none());
    assert!(parse_details(&output[..12], true).is_none());
}

#[test]
fn a_submodule_is_told_by_its_modes() {
    let id = &"160000".repeat(7)[..40]; // the id of a blob may hold the same digits
    let submodule = |modes: &str| {
        let record = format!("{modes} {id} {id} M");
        changed_file(record.as_bytes(), b"a", None)
            .unwrap()
            .entry
            .submodule
    };
    assert!(submodule(":100644 160000") && submodule(":160000 000000"));
    assert!(submodule("::100644 100644 160000"));
    assert!(!submodule(":100644 100644") && !submodule("::100644 100644 100644"));
}
