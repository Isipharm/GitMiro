use super::{Blame, FileVersions, blame, versions};
use crate::{
    StatusKind,
    commit_details::{self, ChangedFile},
    history_search::tests::{commit, import},
    regression_tests::TempRepo,
};
use std::{fs, sync::atomic::AtomicBool};

const ADA: [&str; 2] = ["Ada", "Ada"];

/// A file of a `git fast-import` stream.
fn file(path: &str, content: &str) -> String {
    format!(
        "M 100644 inline {path}\ndata {}\n{content}\n",
        content.len()
    )
}

fn read(repo: &TempRepo, path: &str, commit: Option<&str>) -> Result<Option<Blame>, String> {
    blame(
        &repo.path,
        path.as_bytes(),
        commit,
        None,
        &AtomicBool::new(false),
    )
}

/// Each line, after the subject of its commit.
fn lines(repo: &TempRepo, path: &str, commit: Option<&str>) -> Vec<String> {
    let blame = read(repo, path, commit).unwrap().unwrap();
    assert!(!blame.binary);
    let runs = blame.runs.iter().flat_map(|run| {
        let subject = run
            .commit
            .map_or("-", |commit| &blame.commits[commit].subject);
        run.lines
            .iter()
            .map(move |line| format!("{subject}: {line}"))
    });
    runs.collect()
}

fn listed(
    repo: &TempRepo,
    path: &str,
    tips: &[&str],
    count: usize,
) -> Result<FileVersions, String> {
    let tips: Vec<_> = tips
        .iter()
        .map(|tip| repo.text(&["rev-parse", tip]))
        .collect();
    versions(
        &repo.path,
        path.as_bytes(),
        &tips,
        count,
        &AtomicBool::new(false),
    )
}

/// Each version as `subject: kind path`, with the former path of a rename, after reading its diff as the page does.
fn history(repo: &TempRepo, path: &str, tips: &[&str]) -> Vec<String> {
    let found = listed(repo, path, tips, 100).unwrap();
    assert!(!found.has_more);
    let versions = found.versions.iter().map(|version| {
        let sent = serde_json::to_string(&version.file).unwrap();
        let file: ChangedFile = serde_json::from_str(&sent).unwrap();
        commit_details::file_diff(&repo.path, &version.id, &file).unwrap();
        let from = file
            .original
            .map_or(String::new(), |entry| format!(" from {}", entry.path));
        let subject = version.subject.split_whitespace().next().unwrap();
        format!("{subject}: {:?} {}{from}", file.entry.kind, file.entry.path)
    });
    versions.collect()
}

#[test]
fn blames_each_line_on_the_commit_that_changed_it_last() {
    let repo = TempRepo::new();
    let mut stream = commit(
        "main",
        1000,
        ADA,
        "First",
        &file("old.txt", "one\ntwo\nthree\nfour\n"),
    );
    stream += &commit(
        "main",
        2000,
        ["Émile", "Ada"],
        "Second\n\nBody",
        &format!("D old.txt\n{}", file("[1].txt", "one\n2\nthree\nfour\n")),
    );
    stream += &commit(
        "main",
        3000,
        ADA,
        "Third",
        &file("[1].txt", "one\n2\nthree\nfour\nfive\n"),
    );
    import(&repo, &stream);

    // The file on disk, with the lines that are not committed, and those it had under its former name.
    repo.write("[1].txt", "one\n2\nthree\nFOUR\nfive\n");
    assert_eq!(
        lines(&repo, "[1].txt", None),
        [
            "First: one",
            "Second: 2",
            "First: three",
            "-: FOUR",
            "Third: five"
        ]
    );
    let second = repo.text(&["rev-parse", "main~1"]);
    let shown = read(&repo, "[1].txt", Some(&second)).unwrap().unwrap();
    assert_eq!(shown.runs.len(), 3, "{shown:?}");
    assert_eq!(shown.runs[2].lines, ["three", "four"]);
    let author = shown
        .commits
        .iter()
        .find(|commit| commit.id == second)
        .unwrap();
    assert_eq!(
        (author.author.as_str(), author.date, author.subject.as_str()),
        ("Émile", 2000, "Second")
    );

    // Read again only once the file on disk changed.
    let stamp = read(&repo, "[1].txt", None).unwrap().unwrap().stamp;
    let again = || {
        blame(
            &repo.path,
            b"[1].txt",
            None,
            stamp.as_deref(),
            &AtomicBool::new(false),
        )
        .unwrap()
    };
    assert!(stamp.is_some() && again().is_none());
    repo.write("[1].txt", "one\n");
    assert!(again().is_some());

    assert!(
        read(&repo, "old.txt", None)
            .unwrap_err()
            .contains("no longer in the working folder")
    );
    assert!(read(&repo, "old.txt", Some(&second)).is_err());
    assert!(read(&repo, "[1].txt", Some("HEAD")).is_err());
    assert!(read(&repo, "../[1].txt", None).is_err());
    let stopped = blame(&repo.path, b"[1].txt", None, None, &AtomicBool::new(true));
    assert_eq!(stopped.unwrap_err(), "This reading was stopped");
}

#[test]
fn blames_any_text() {
    let repo = TempRepo::new();
    let long = "x".repeat(300_000);
    let many: String = (0..20_000).map(|n| format!("line {n}\n")).collect();
    let files = [
        ("crlf.txt", "a\r\nb\r\n"),
        ("empty.txt", ""),
        ("image.bin", "a\0b\n"),
        ("long.txt", &long),
        ("many.txt", &many),
        ("tabs.txt", "\tauthor x\n\nsummary y"),
    ];
    let files: String = files
        .iter()
        .map(|(path, content)| file(path, content))
        .collect();
    let edited: String = (0..20_000)
        .map(|n| format!("{} {n}\n", if n % 10 == 0 { "LINE" } else { "line" }))
        .collect();
    import(
        &repo,
        &(commit("main", 1000, ADA, "First", &files)
            + &commit("main", 2000, ADA, "Second", &file("many.txt", &edited))),
    );
    fs::write(
        repo.path.join("tabs.txt"),
        b"\tauthor x\n\nsummary y\ncaf\xe9",
    )
    .unwrap();

    assert_eq!(lines(&repo, "crlf.txt", None), ["First: a", "First: b"]);
    assert_eq!(lines(&repo, "empty.txt", None), [""; 0]);
    assert_eq!(lines(&repo, "long.txt", None), [format!("First: {long}")]);
    assert_eq!(
        lines(&repo, "tabs.txt", None),
        [
            "First: \tauthor x",
            "First: ",
            "-: summary y",
            "-: caf\u{fffd}"
        ]
    );
    let image = read(&repo, "image.bin", None).unwrap().unwrap();
    assert!(image.binary && image.runs.is_empty());
    let many = read(&repo, "many.txt", None).unwrap().unwrap();
    assert_eq!((many.runs.len(), many.commits.len()), (4_000, 2));
    assert_eq!(
        many.runs.iter().map(|run| run.lines.len()).sum::<usize>(),
        20_000
    );
}

#[test]
fn the_configuration_neither_breaks_a_blame_nor_runs_a_program() {
    let repo = TempRepo::new();
    let mut stream = commit(
        "main",
        1000,
        ADA,
        "First",
        &(file(".gitattributes", "* diff=evil\n") + &file("a.txt", "a\nb\n")),
    );
    stream += &commit("main", 2000, ADA, "Reformat", &file("a.txt", "a\n b\n"));
    import(&repo, &stream);
    repo.git(&["config", "diff.evil.textconv", "echo converted; :"]);
    assert_eq!(lines(&repo, "a.txt", None), ["First: a", "Reformat:  b"]);

    // Git leaves out the commits of this file by itself, and refuses to blame without it.
    repo.git(&["config", "blame.ignoreRevsFile", ".ignored"]);
    assert!(
        !repo.run(&["blame", "a.txt"]).status.success(),
        "precondition"
    );
    assert_eq!(lines(&repo, "a.txt", None), ["First: a", "Reformat:  b"]);
    repo.write(".ignored", &repo.text(&["rev-parse", "HEAD"]));
    assert_eq!(lines(&repo, "a.txt", None), ["First: a", "First:  b"]);
}

#[test]
fn a_conflict_shows_the_commits_of_both_sides() {
    let repo = TempRepo::new();
    let mut stream = commit("main", 1000, ADA, "Base", &file("a.txt", "a\nb\n"));
    stream += &commit(
        "side",
        2000,
        ADA,
        "Theirs",
        &format!("from refs/heads/main\n{}", file("a.txt", "a\ntheirs\n")),
    );
    stream += &commit("main", 3000, ADA, "Ours", &file("a.txt", "a\nours\n"));
    import(&repo, &stream);
    assert!(
        !repo.run(&["merge", "side"]).status.success(),
        "precondition"
    );
    assert_eq!(
        lines(&repo, "a.txt", None),
        [
            "Base: a",
            "-: <<<<<<< HEAD",
            "Ours: ours",
            "-: =======",
            "Theirs: theirs",
            "-: >>>>>>> side"
        ]
    );
}

#[test]
fn lists_the_versions_of_a_file_under_the_names_it_had() {
    let repo = TempRepo::new();
    let text = |first: &str, last: &str| format!("{first}\n2\n3\n4\n5\n6\n7\n8\n{last}\n");
    let mut stream = commit(
        "main",
        1000,
        ADA,
        "Base",
        &(file("old [1].txt", &text("1", "9")) + &file("old 1.txt", "decoy\n")),
    );
    stream += &commit(
        "side",
        2000,
        ADA,
        "Side",
        &format!(
            "from refs/heads/main\n{}",
            file("old [1].txt", &text("1", "nine"))
        ),
    );
    stream += &commit(
        "main",
        3000,
        ADA,
        "Decoy",
        &file("old 1.txt", "another file\n"),
    );
    stream += &commit(
        "main",
        4000,
        ["Émile", "Ada"],
        "Rename",
        "R \"old [1].txt\" \"né.txt\"",
    );
    stream += &commit(
        "main",
        5000,
        ADA,
        "Edit",
        &file("né.txt", &text("one", "9")),
    );
    stream += &commit(
        "main",
        6000,
        ADA,
        "Merge",
        &format!(
            "merge refs/heads/side\nD \"old [1].txt\"\n{}",
            file("né.txt", &text("one", "nine"))
        ),
    );
    stream += &commit(
        "other",
        7000,
        ADA,
        "Other",
        &format!(
            "from refs/heads/main\n{}",
            file("né.txt", &text("ONE", "nine"))
        ),
    );
    import(&repo, &stream);

    let all = [
        "Merge: Modified né.txt",
        "Edit: Modified né.txt",
        "Rename: Renamed né.txt from old [1].txt",
        "Side: Modified old [1].txt",
        "Base: Added old [1].txt",
    ];
    assert_eq!(history(&repo, "né.txt", &["main"]), all);
    // The commit it was opened from is on another branch.
    assert_eq!(
        history(&repo, "né.txt", &["main", "other"]),
        [&["Other: Modified né.txt"], &all[..]].concat()
    );
    // Its former name has the same history but for what came after.
    assert_eq!(
        history(&repo, "old [1].txt", &["main"])[..2],
        ["Rename: Removed old [1].txt", "Side: Modified old [1].txt"]
    );

    let some = listed(&repo, "né.txt", &["main"], 3).unwrap();
    let last = &some.versions[2];
    assert!(some.has_more && some.versions.len() == 3);
    assert_eq!(
        (
            last.author.as_str(),
            last.email.as_str(),
            last.date.as_str(),
            last.subject.as_str()
        ),
        (
            "Émile",
            "a@example.invalid",
            "1970-01-01T01:06:40Z",
            "Rename"
        )
    );

    assert!(listed(&repo, "né.txt", &[], 3).is_err());
    let forged = versions(
        &repo.path,
        "né.txt".as_bytes(),
        &["--all".to_owned()],
        3,
        &AtomicBool::new(false),
    );
    assert_eq!(forged.unwrap_err(), "Invalid commit ID");
}

#[test]
fn a_copy_goes_on_with_the_versions_of_the_file_it_comes_from() {
    let repo = TempRepo::new();
    let text = "1\n2\n3\n4\n5\n";
    let mut stream = commit("main", 1000, ADA, "Base", &file("a.txt", text));
    stream += &commit("main", 2000, ADA, "Copy", &file("b.txt", text));
    let edited = file("b.txt", "1\n2\n3\n4\nfive\n");
    stream += &commit("main", 3000, ADA, "Edit", &edited);
    import(&repo, &stream);
    assert_eq!(
        history(&repo, "b.txt", &["main"]),
        [
            "Edit: Modified b.txt",
            "Copy: Added b.txt from a.txt",
            "Base: Added a.txt"
        ]
    );
}

#[test]
fn a_deleted_file_a_folder_in_its_place_and_a_submodule_have_a_history() {
    let repo = TempRepo::new();
    for (key, value) in commit_details::tests::HOSTILE_CONFIG {
        repo.git(&["config", key, value]);
    }
    let module = |id: &str| format!("M 160000 {} module\n", id.repeat(40));
    let mut stream = commit(
        "main",
        1000,
        ADA,
        "Base",
        &(file("a", "a\n") + &module("1")),
    );
    stream += &commit(
        "main",
        2000,
        ADA,
        "Edit",
        &(file("a", "b\n") + &module("2")),
    );
    stream += &commit("main", 3000, ADA, "Delete", "D a");
    stream += &commit("main", 4000, ADA, "Folder", &file("a/b", "unlike\n"));
    stream += &commit("main", 5000, ADA, "Inside", &file("a/b", "unlike it\n"));
    import(&repo, &stream);

    assert_eq!(
        history(&repo, "a", &["main"]),
        ["Delete: Removed a", "Edit: Modified a", "Base: Added a"]
    );
    // The last commits are those of the folder: the file comes further.
    let first = listed(&repo, "a", &["main"], 1).unwrap();
    assert!(first.versions.is_empty() && first.has_more);
    assert_eq!(
        history(&repo, "a/b", &["main"]),
        ["Inside: Modified a/b", "Folder: Added a/b"]
    );
    assert_eq!(
        history(&repo, "module", &["main"]),
        ["Edit: Modified module", "Base: Added module"]
    );
    let versions = listed(&repo, "module", &["main"], 9).unwrap().versions;
    assert!(versions.iter().all(|version| version.file.entry.submodule));
    assert!(
        versions
            .iter()
            .all(|version| version.file.entry.kind != StatusKind::Removed)
    );
    assert_eq!(history(&repo, "never.txt", &["main"]), [""; 0]);
}
