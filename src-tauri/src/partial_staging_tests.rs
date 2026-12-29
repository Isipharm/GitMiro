//! GM-73: staging and unstaging by hunk (`apply_diff_selection`, design `docs/gm60-partial-staging-design.md`), and
//! the GM-58 porcelain fixtures (clean repository, real rename, Unicode and spaces) taken over by GM-73.
//! GM-74: the same engine driven line by line (GM-60 section 8).
//! Issue #54: several files, or every change, at once.
//! Issue #55: discarding lines of the working tree.
//! Issue #65: a whole folder.
use crate::conflict_blocks::tests::conflicted;
use crate::regression_tests::{TempRepo, listed, merging};
use crate::{
    Collect, DiffLine, FileDiff, FileDiffKind, Hunk, HunkSelection, LineAction, LineKind,
    RepositoryStatus, StatusFiles, StatusGroup, StatusKind, apply_selection, execute_ok, file_diff,
    git_command, git_in, has_filter_attribute, parse_hunks, repository_status, selection_patch,
    stage_status_paths, unstage_status_paths,
};
use std::fs;

const STAGED: StatusGroup = StatusGroup::Staged;
const UNSTAGED: StatusGroup = StatusGroup::Unstaged;

fn diff(repo: &TempRepo, name: &str, group: StatusGroup) -> FileDiff {
    file_diff(&repo.path, name.as_bytes(), group).unwrap()
}

/// Every added and removed line of hunk `hunk`.
fn whole(diff: &FileDiff, hunk: usize) -> HunkSelection {
    let lines = diff.hunks[hunk]
        .lines
        .iter()
        .enumerate()
        .filter(|(_, line)| line.kind != LineKind::Context)
        .map(|(index, _)| index as u32)
        .collect();
    HunkSelection {
        hunk: hunk as u32,
        lines,
    }
}

fn lines(hunk: u32, lines: &[u32]) -> HunkSelection {
    HunkSelection {
        hunk,
        lines: lines.to_vec(),
    }
}

fn apply(
    repo: &TempRepo,
    name: &str,
    group: StatusGroup,
    shown: &FileDiff,
    selection: Vec<HunkSelection>,
) -> Result<RepositoryStatus, String> {
    apply_selection(
        &repo.path,
        name.as_bytes(),
        if group == STAGED {
            LineAction::Unstage
        } else {
            LineAction::Stage
        },
        shown.snapshot.as_deref().unwrap(),
        &selection,
    )
}

/// The exact bytes of the index entry (stage 0), as `git show :<name>` prints them.
fn index(repo: &TempRepo, name: &str) -> Vec<u8> {
    repo.git(&["show", &format!(":{name}")]).stdout
}

fn worktree(repo: &TempRepo, name: &str) -> Vec<u8> {
    fs::read(repo.path.join(name)).unwrap()
}

/// Index entries (mode, blob id, stage) and worktree bytes: what a refused action must leave unchanged. Not the
/// `.git/index` file itself, which a status refresh may rewrite.
fn content_state(repo: &TempRepo, name: &str) -> (Vec<u8>, Option<Vec<u8>>) {
    let entries = repo
        .git(&[
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "-z",
            "--",
            name,
        ])
        .stdout;
    (entries, fs::read(repo.path.join(name)).ok())
}

/// Requires `action` to fail with `message` and to leave the index entries and worktree bytes of `name` unchanged.
fn assert_refused(
    repo: &TempRepo,
    name: &str,
    message: &str,
    action: impl FnOnce() -> Result<RepositoryStatus, String>,
) {
    let before = content_state(repo, name);
    let error = action().err().expect("the action must be refused");
    assert!(
        error.contains(message),
        "{error:?} does not contain {message:?}"
    );
    assert_eq!(content_state(repo, name), before);
}

fn has(entries: &[crate::StatusEntry], name: &str, kind: StatusKind) -> bool {
    entries
        .iter()
        .any(|entry| entry.path_bytes == name.as_bytes() && entry.kind == kind)
}

fn numbered(count: usize) -> String {
    (1..=count).map(|line| format!("l{line}\n")).collect()
}

// --- Pure functions ---

fn line(kind: LineKind, text: &str) -> DiffLine {
    DiffLine {
        kind,
        text: text.to_owned(),
        no_newline: false,
    }
}

fn two_hunks() -> Vec<Hunk> {
    use LineKind::{Added, Context, Removed};
    vec![
        Hunk {
            old_start: 1,
            new_start: 1,
            lines: vec![
                line(Context, "a"),
                line(Added, "x"),
                line(Added, "y"),
                line(Context, "b"),
                line(Context, "c"),
            ],
        },
        Hunk {
            old_start: 10,
            new_start: 12,
            lines: vec![
                line(Context, "j"),
                line(Removed, "k"),
                line(Added, "K"),
                line(Context, "l"),
            ],
        },
    ]
}

const MODIFIED_HEADER: &str = "diff --git a/f b/f\nindex 1111..2222 100644\n--- a/f\n+++ b/f\n";

#[test]
fn parses_hunks_keeping_carriage_returns_markers_and_empty_context_lines() {
    let patch = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n\
                 @@ -1,3 +1,3 @@ fn section\n a\r\n \n-b\n+B\n\\ No newline at end of file\n\
                 @@ -9 +9 @@\n-z\n+Z\n";
    let hunks = parse_hunks(patch).unwrap();
    assert_eq!(hunks.len(), 2);
    assert_eq!((hunks[0].old_start, hunks[0].new_start), (1, 1));
    assert_eq!(hunks[0].lines[0], line(LineKind::Context, "a\r"));
    assert_eq!(hunks[0].lines[1], line(LineKind::Context, ""));
    assert!(!hunks[0].lines[2].no_newline);
    assert!(hunks[0].lines[3].no_newline);
    assert_eq!((hunks[1].old_start, hunks[1].new_start), (9, 9));
    assert_eq!(hunks[1].lines.len(), 2);

    // Counts that do not match, an empty line, or a second file (a type change) give no hunks.
    assert!(
        parse_hunks(
            "diff --git a/f b/f
@@ -1,2 +1 @@\n-a\n+b\n"
        )
        .is_none()
    );
    assert!(
        parse_hunks(
            "diff --git a/f b/f
@@ -1 +1 @@\n-a\n\n+b\n"
        )
        .is_none()
    );
    assert!(
        parse_hunks(
            "diff --git a/f b/f
@@ -1 +0,0 @@\n-a\ndiff --git a/f b/f\nnew file mode 120000\n"
        )
        .is_none()
    );
    assert_eq!(
        parse_hunks("diff --git a/f b/f\nold mode 100644\nnew mode 100755\n"),
        Some(vec![])
    );
}

#[test]
fn builds_stage_and_unstage_patches_with_shifted_starts() {
    let hunks = two_hunks();
    // Stage `+x` and all of the second hunk: `+y` is dropped, so the second hunk moves by one line, not two.
    let stage = selection_patch(
        MODIFIED_HEADER,
        &hunks,
        &[lines(0, &[1]), lines(1, &[1, 2])],
        false,
    );
    assert_eq!(
        stage.clone().unwrap(),
        "diff --git a/f b/f\n--- a/f\n+++ b/f\n\
         @@ -1,3 +1,4 @@\n a\n+x\n b\n c\n\
         @@ -10,3 +11,3 @@\n j\n-k\n+K\n l\n"
    );
    // Unstage the same lines: `+y` stays in the index as context; the old side moves instead.
    let unstage = selection_patch(
        MODIFIED_HEADER,
        &hunks,
        &[lines(0, &[1]), lines(1, &[1, 2])],
        true,
    );
    assert_eq!(
        unstage.unwrap(),
        "diff --git a/f b/f\n--- a/f\n+++ b/f\n\
         @@ -1,4 +1,5 @@\n a\n+x\n y\n b\n c\n\
         @@ -11,3 +12,3 @@\n j\n-k\n+K\n l\n"
    );
    // A hunk left without a selected line is dropped, and does not shift the next one.
    let second_only = selection_patch(MODIFIED_HEADER, &hunks, &[lines(1, &[2])], false).unwrap();
    assert!(
        second_only.ends_with("@@ -10,3 +10,4 @@\n j\n k\n+K\n l\n"),
        "{second_only}"
    );
    // Repeated indices, in one entry or in two, emit each line once.
    let repeated = selection_patch(
        MODIFIED_HEADER,
        &hunks,
        &[lines(1, &[2, 1, 2]), lines(0, &[1, 1]), lines(1, &[1])],
        false,
    );
    assert_eq!(repeated, stage);
}

#[test]
fn refuses_invalid_selections_and_unsafe_headers_without_building_a_patch() {
    let hunks = two_hunks();
    for selection in [
        vec![],
        vec![lines(0, &[])],
        vec![lines(2, &[1])],
        vec![lines(0, &[5])],
        vec![lines(0, &[0])], // a context line
        vec![lines(u32::MAX, &[u32::MAX])],
    ] {
        assert_eq!(
            selection_patch(MODIFIED_HEADER, &hunks, &selection, false),
            Err("Invalid selection".to_owned())
        );
    }
    for (header, message) in [
        ("diff --git a/f b/f\nindex 1..2 120000\n", "symbolic links"),
        ("diff --git a/f b/f\nnew file mode 160000\n", "Submodules"),
        (
            "diff --git a/f b/f\nold mode 100644\nnew mode 120000\n",
            "symbolic links",
        ),
        (
            "diff --git a/f b/f\ndeleted file mode 100644\n",
            "deleted file",
        ),
    ] {
        let error = selection_patch(header, &hunks, &[lines(0, &[1])], false).unwrap_err();
        assert!(error.contains(message), "{error}");
    }
}

#[test]
fn builds_creation_patches_and_refuses_unstaging_all_of_a_new_file() {
    let header =
        "diff --git a/n b/n\nnew file mode 100755\nindex 0000..abcd\n--- /dev/null\n+++ b/n\n";
    let hunks = vec![Hunk {
        old_start: 0,
        new_start: 1,
        lines: vec![
            line(LineKind::Added, "u1"),
            line(LineKind::Added, "u2"),
            line(LineKind::Added, "u3"),
        ],
    }];
    assert_eq!(
        selection_patch(header, &hunks, &[lines(0, &[0, 2])], false).unwrap(),
        "diff --git a/n b/n\nnew file mode 100755\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+u1\n+u3\n"
    );
    assert_eq!(
        selection_patch(header, &hunks, &[lines(0, &[1])], true).unwrap(),
        "diff --git a/n b/n\n--- a/n\n+++ b/n\n@@ -1,2 +1,3 @@\n u1\n+u2\n u3\n"
    );
    let error = selection_patch(header, &hunks, &[lines(0, &[0, 1, 2])], true).unwrap_err();
    assert!(error.contains("Unstage the whole file"), "{error}");
}

#[test]
fn refuses_a_line_after_an_unselected_end_of_file_change() {
    // Old side "c" without newline; new side "c\nd" without newline (E6b).
    let mut removed = line(LineKind::Removed, "c");
    removed.no_newline = true;
    let mut added = line(LineKind::Added, "d");
    added.no_newline = true;
    let hunks = vec![Hunk {
        old_start: 1,
        new_start: 1,
        lines: vec![removed, line(LineKind::Added, "c"), added],
    }];
    let error = selection_patch(MODIFIED_HEADER, &hunks, &[lines(0, &[2])], false).unwrap_err();
    assert!(error.contains("end-of-file"), "{error}");
    assert!(selection_patch(MODIFIED_HEADER, &hunks, &[lines(0, &[0, 1, 2])], false).is_ok());
    // Unstaging `+d` alone drops `-c` and keeps `+c` as context: the index keeps "c\n", nothing is glued.
    assert_eq!(
        selection_patch(MODIFIED_HEADER, &hunks, &[lines(0, &[2])], true).unwrap(),
        "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,1 +1,2 @@\n c\n+d\n\\ No newline at end of file\n"
    );
}

// --- Git repositories ---

#[test]
fn stages_and_unstages_one_hunk_of_two_in_either_order() {
    let repo = TempRepo::new();
    let base = numbered(20);
    repo.commit_file("file.txt", &base, "base");
    let changed = base.replace("l2\n", "L2\n").replace("l18\n", "L18\n");
    let first_only = base.replace("l2\n", "L2\n");
    let second_only = base.replace("l18\n", "L18\n");
    repo.write("file.txt", &changed);

    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert!(matches!(shown.kind, FileDiffKind::Text));
    assert_eq!(shown.hunks.len(), 2);
    let status = apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 1)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), second_only.as_bytes());
    assert_eq!(worktree(&repo, "file.txt"), changed.as_bytes());
    // Staged and unstaged versions now differ on the same file.
    assert!(has(&status.staged, "file.txt", StatusKind::Modified));
    assert!(has(&status.unstaged, "file.txt", StatusKind::Modified));

    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 1);
    let status = apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());
    assert!(status.unstaged.is_empty());

    let shown = diff(&repo, "file.txt", STAGED);
    assert_eq!(shown.hunks.len(), 2);
    apply(&repo, "file.txt", STAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), second_only.as_bytes());
    assert_eq!(worktree(&repo, "file.txt"), changed.as_bytes());

    // The other order: first hunk first.
    repo.git(&["reset", "--quiet"]);
    let shown = diff(&repo, "file.txt", UNSTAGED);
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), first_only.as_bytes());
    let shown = diff(&repo, "file.txt", UNSTAGED);
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());

    // Whole-file actions still work on a partially staged file.
    let shown = diff(&repo, "file.txt", STAGED);
    apply(&repo, "file.txt", STAGED, &shown, vec![whole(&shown, 1)]).unwrap();
    let status = stage_status_paths(&repo.path, &listed(&["file.txt"])).unwrap();
    assert!(status.unstaged.is_empty());
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());
    let status = unstage_status_paths(&repo.path, &listed(&["file.txt"])).unwrap();
    assert!(status.staged.is_empty());
    assert_eq!(index(&repo, "file.txt"), base.as_bytes());
    assert_eq!(worktree(&repo, "file.txt"), changed.as_bytes());
}

#[test]
fn applies_several_hunks_in_one_call_whatever_their_order_in_the_selection() {
    let repo = TempRepo::new();
    let base = numbered(20);
    repo.commit_file("file.txt", &base, "base");
    let changed = base.replace("l2\n", "l2\nx\ny\n").replace("l18\n", "L18\n");
    repo.write("file.txt", &changed);

    let shown = diff(&repo, "file.txt", UNSTAGED);
    apply(
        &repo,
        "file.txt",
        UNSTAGED,
        &shown,
        vec![whole(&shown, 1), whole(&shown, 0)],
    )
    .unwrap();
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());

    // Unstage `+x` and the second hunk: `+y` stays staged and the second hunk's old start moves by one (E14).
    let shown = diff(&repo, "file.txt", STAGED);
    let x = shown.hunks[0]
        .lines
        .iter()
        .position(|line| line.text == "x")
        .unwrap() as u32;
    apply(
        &repo,
        "file.txt",
        STAGED,
        &shown,
        vec![lines(0, &[x]), whole(&shown, 1)],
    )
    .unwrap();
    assert_eq!(
        index(&repo, "file.txt"),
        base.replace("l2\n", "l2\ny\n").as_bytes()
    );
    assert_eq!(worktree(&repo, "file.txt"), changed.as_bytes());
}

#[test]
fn unstages_part_of_a_new_file_without_a_head_and_refuses_all_of_it() {
    let repo = TempRepo::new(); // unborn HEAD
    repo.write("new.txt", "u1\nu2\nu3\n");
    repo.git(&["add", "new.txt"]);
    let shown = diff(&repo, "new.txt", STAGED);
    assert_refused(&repo, "new.txt", "Unstage the whole file", || {
        apply(&repo, "new.txt", STAGED, &shown, vec![whole(&shown, 0)])
    });

    apply(&repo, "new.txt", STAGED, &shown, vec![lines(0, &[1])]).unwrap();
    assert_eq!(index(&repo, "new.txt"), b"u1\nu3\n");
    assert_eq!(worktree(&repo, "new.txt"), b"u1\nu2\nu3\n");
}

#[test]
fn refuses_a_stale_snapshot_and_a_locked_index_without_change() {
    let repo = TempRepo::new();
    let base = numbered(10);
    repo.commit_file("file.txt", &base, "base");
    repo.write("file.txt", &base.replace("l5\n", "L5\n"));
    let shown = diff(&repo, "file.txt", UNSTAGED);

    assert_refused(&repo, "file.txt", "no longer in this change list", || {
        apply(&repo, "file.txt", STAGED, &shown, vec![whole(&shown, 0)])
    });

    // The index is locked by another Git: the apply fails and nothing is staged (E10).
    let lock = repo.path.join(".git/index.lock");
    fs::write(&lock, "").unwrap();
    assert_refused(&repo, "file.txt", "index.lock", || {
        let result = apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]);
        fs::remove_file(&lock).unwrap();
        result
    });

    // The worktree changed after the diff was shown.
    repo.write(
        "file.txt",
        &base.replace("l5\n", "L5\n").replace("l9\n", "L9\n"),
    );
    assert_refused(
        &repo,
        "file.txt",
        "changed since its diff was shown",
        || apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]),
    );

    // The index changed after the diff was shown (another tool wrote a blob).
    let shown = diff(&repo, "file.txt", UNSTAGED);
    fs::write(repo.path.join("other.txt"), base.replace("l1\n", "L1\n")).unwrap();
    let blob = String::from_utf8(repo.git(&["hash-object", "-w", "other.txt"]).stdout).unwrap();
    repo.git(&[
        "update-index",
        "--cacheinfo",
        &format!("100644,{},file.txt", blob.trim()),
    ]);
    assert_refused(
        &repo,
        "file.txt",
        "changed since its diff was shown",
        || apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]),
    );
}

#[test]
fn refuses_binary_submodule_symlink_conflict_filter_deleted_and_large_files_without_change() {
    let repo = TempRepo::new();
    repo.commit_file(".gitattributes", "lfs.txt filter=lfs\n", "attributes");
    fs::write(repo.path.join("binary.dat"), [0_u8, 1, 2]).unwrap();
    repo.commit_file("deleted.txt", "d1\nd2\n", "deleted");
    repo.commit_file("removed.txt", "r1\n", "removed");
    repo.git(&["add", "binary.dat"]);
    repo.git(&["commit", "--quiet", "-m", "binary"]);
    let head = String::from_utf8(repo.git(&["rev-parse", "HEAD"]).stdout).unwrap();
    let head = head.trim();

    fs::write(repo.path.join("binary.dat"), [0_u8, 1, 3]).unwrap();
    let shown = diff(&repo, "binary.dat", UNSTAGED);
    assert!(matches!(shown.kind, FileDiffKind::Binary));
    assert!(shown.patch.is_none() && shown.hunks.is_empty());
    assert_refused(&repo, "binary.dat", "whole file", || {
        apply_selection(
            &repo.path,
            b"binary.dat",
            LineAction::Stage,
            "",
            &[lines(0, &[0])],
        )
    });

    // Text that is not UTF-8 (Latin-1): Git prints a text diff, GitMiro classifies it as binary.
    fs::write(repo.path.join("latin1.txt"), b"caf\xe9\n").unwrap();
    repo.git(&["add", "latin1.txt"]);
    let shown = diff(&repo, "latin1.txt", STAGED);
    assert!(matches!(shown.kind, FileDiffKind::Binary));
    assert_refused(&repo, "latin1.txt", "whole file", || {
        apply_selection(
            &repo.path,
            b"latin1.txt",
            LineAction::Unstage,
            "",
            &[lines(0, &[0])],
        )
    });

    // Gitlink: classified as a submodule by its mode, not shown as text (pre-existing bug fixed by GM-73).
    repo.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("160000,{head},sub"),
    ]);
    let shown = diff(&repo, "sub", STAGED);
    assert!(matches!(shown.kind, FileDiffKind::Submodule));
    assert!(
        shown
            .patch
            .as_deref()
            .unwrap()
            .contains("Subproject commit")
    );
    assert_refused(&repo, "sub", "whole file", || {
        apply(&repo, "sub", STAGED, &shown, vec![lines(0, &[0])])
    });

    // Symlink (staged through the index so that the test needs no symlink privilege on Windows).
    fs::write(repo.path.join("target-blob"), "target").unwrap();
    let blob = String::from_utf8(repo.git(&["hash-object", "-w", "target-blob"]).stdout).unwrap();
    fs::remove_file(repo.path.join("target-blob")).unwrap();
    repo.git(&[
        "update-index",
        "--add",
        "--cacheinfo",
        &format!("120000,{},link", blob.trim()),
    ]);
    let shown = diff(&repo, "link", STAGED);
    // Its target stays readable as text, but nothing is offered for selection.
    assert!(matches!(shown.kind, FileDiffKind::Text));
    assert!(shown.hunks.is_empty(), "{:?}", shown.patch);
    assert_refused(&repo, "link", "symbolic links", || {
        apply(&repo, "link", STAGED, &shown, vec![lines(0, &[0])])
    });

    // Filter attribute: no hunks offered, and refused whatever the filter does to the diff.
    assert!(has_filter_attribute(&repo.path, b"lfs.txt").unwrap());
    assert!(!has_filter_attribute(&repo.path, b"deleted.txt").unwrap());
    repo.write("lfs.txt", "large\n");
    let shown = diff(&repo, "lfs.txt", UNSTAGED);
    assert!(matches!(shown.kind, FileDiffKind::Text) && shown.hunks.is_empty());
    assert_refused(&repo, "lfs.txt", "filter attribute", || {
        apply(&repo, "lfs.txt", UNSTAGED, &shown, vec![lines(0, &[0])])
    });

    // Deleted in the worktree, and deleted in the index.
    fs::remove_file(repo.path.join("deleted.txt")).unwrap();
    let shown = diff(&repo, "deleted.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 1);
    assert_refused(&repo, "deleted.txt", "deleted file", || {
        apply(&repo, "deleted.txt", UNSTAGED, &shown, vec![lines(0, &[0])])
    });
    repo.git(&["rm", "--cached", "--quiet", "removed.txt"]);
    let shown = diff(&repo, "removed.txt", STAGED);
    assert_refused(&repo, "removed.txt", "deleted file", || {
        apply(&repo, "removed.txt", STAGED, &shown, vec![whole(&shown, 0)])
    });

    // A diff over the output cap is refused like `get_file_diff`.
    fs::write(repo.path.join("large.txt"), "x\n".repeat(300 * 1024)).unwrap();
    assert_refused(&repo, "large.txt", "output exceeded", || {
        apply_selection(
            &repo.path,
            b"large.txt",
            LineAction::Stage,
            "",
            &[lines(0, &[0])],
        )
    });

    // Conflict, in a repository of its own.
    let repo = TempRepo::new();
    repo.commit_file("conflict.txt", "base\n", "base");
    repo.git(&["checkout", "--quiet", "-b", "side"]);
    repo.commit_file("conflict.txt", "side\n", "side");
    repo.git(&["checkout", "--quiet", "main"]);
    repo.commit_file("conflict.txt", "main\n", "main");
    let merge = git_command()
        .arg("-C")
        .arg(&repo.path)
        .args(["merge", "--quiet", "side"])
        .output()
        .unwrap();
    assert!(!merge.status.success());
    let shown = diff(&repo, "conflict.txt", UNSTAGED);
    assert!(matches!(shown.kind, FileDiffKind::Conflict));
    assert_refused(&repo, "conflict.txt", "Resolve the conflict", || {
        apply_selection(
            &repo.path,
            b"conflict.txt",
            LineAction::Stage,
            "",
            &[lines(0, &[0])],
        )
    });
}

#[test]
fn ignores_repository_diff_and_apply_settings() {
    let repo = TempRepo::new();
    for (key, value) in [
        ("apply.whitespace", "error"),
        ("diff.suppressBlankEmpty", "true"),
        ("diff.algorithm", "histogram"),
        ("diff.interHunkContext", "10"),
        ("diff.context", "8"),
        ("diff.noprefix", "true"),
    ] {
        repo.git(&["config", key, value]);
    }
    let base = "l1\n\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\nl11\nl12\n";
    repo.commit_file("file.txt", base, "base");
    // Two changes 7 lines apart: two hunks with the pinned options, one with the repository's.
    let changed = base.replace("l3\n", "L3  \n").replace("l11\n", "L11\n");
    repo.write("file.txt", &changed);

    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 2);
    assert!(shown.hunks[0].lines.contains(&line(LineKind::Context, "")));
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    // The trailing spaces reach the index as they are, despite `apply.whitespace=error`.
    assert_eq!(
        index(&repo, "file.txt"),
        base.replace("l3\n", "L3  \n").as_bytes()
    );
    let shown = diff(&repo, "file.txt", UNSTAGED);
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());
}

#[test]
fn keeps_three_context_lines_whatever_git_diff_opts() {
    // `GIT_DIFF_OPTS` is read from the environment: rerun this test in a child process that has it, rather than
    // changing the environment of the whole test process.
    if std::env::var_os("GIT_DIFF_OPTS").is_none() {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "partial_staging_tests::keeps_three_context_lines_whatever_git_diff_opts",
            ])
            .env("GIT_DIFF_OPTS", "-u0")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && stdout.contains("1 passed"),
            "{stdout}"
        );
        return;
    }
    let repo = TempRepo::new();
    let base = numbered(20);
    repo.commit_file("file.txt", &base, "base");
    let changed = base.replace("l10\n", "L10\n");
    repo.write("file.txt", &changed);
    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert_eq!(
        (shown.hunks[0].old_start, shown.hunks[0].lines.len()),
        (7, 8)
    );
    // Without context, `git apply` would anchor this middle-of-file hunk at the end of the file (E13).
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "file.txt"), changed.as_bytes());
}

#[cfg(unix)]
#[test]
fn stages_content_and_keeps_the_index_mode_on_a_mode_change() {
    use std::os::unix::fs::PermissionsExt;

    let repo = TempRepo::new();
    repo.git(&["config", "core.fileMode", "true"]);
    repo.commit_file("run.sh", "a\nb\n", "base");
    repo.write("run.sh", "a\nB\n");
    fs::set_permissions(repo.path.join("run.sh"), fs::Permissions::from_mode(0o755)).unwrap();
    let shown = diff(&repo, "run.sh", UNSTAGED);
    assert!(
        shown
            .snapshot
            .as_deref()
            .unwrap()
            .contains("new mode 100755")
    );
    apply(&repo, "run.sh", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, "run.sh"), b"a\nB\n");
    let entry = String::from_utf8(content_state(&repo, "run.sh").0).unwrap();
    assert!(entry.starts_with("100644 "), "{entry}");
}

// --- GM-74: line selections ---

const NO_NEWLINE: &str = "\\ No newline at end of file";

/// One selection per wanted line, written as the diff prints it (`-text` or `+text`); the engine merges the entries
/// that name the same hunk.
fn pick(diff: &FileDiff, wanted: &[&str]) -> Vec<HunkSelection> {
    wanted
        .iter()
        .map(|wanted| {
            diff.hunks
                .iter()
                .enumerate()
                .find_map(|(hunk, found)| {
                    found
                        .lines
                        .iter()
                        .position(|line| {
                            let prefix = match line.kind {
                                LineKind::Added => '+',
                                LineKind::Removed => '-',
                                LineKind::Context => return false,
                            };
                            format!("{prefix}{}", line.text) == *wanted
                        })
                        .map(|line| lines(hunk as u32, &[line as u32]))
                })
                .unwrap_or_else(|| panic!("{wanted:?} is not a changed line of {:?}", diff.patch))
        })
        .collect()
}

/// Shows the diff of `name` in `group`, then applies the `wanted` lines of it (see [`pick`]).
fn select(repo: &TempRepo, name: &str, group: StatusGroup, wanted: &[&str]) {
    let shown = diff(repo, name, group);
    apply(repo, name, group, &shown, pick(&shown, wanted)).unwrap();
}

/// The changed lines and `\` markers of `git diff -U0 [--cached]` for `name`, as Git prints them.
fn changes(repo: &TempRepo, name: &str, cached: bool) -> Vec<String> {
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "-U0"];
    if cached {
        args.push("--cached");
    }
    args.extend(["--", name]);
    String::from_utf8(repo.git(&args).stdout)
        .unwrap()
        .split('\n')
        .skip_while(|line| !line.starts_with("@@"))
        .filter(|line| line.starts_with(['+', '-', '\\']))
        .map(str::to_owned)
        .collect()
}

/// The index entry bytes (`git show :<name>`), `git diff --cached`, `git diff` and the worktree bytes of `name`.
fn assert_state(
    repo: &TempRepo,
    name: &str,
    index_bytes: &str,
    staged: &[&str],
    unstaged: &[&str],
    worktree_bytes: &str,
) {
    assert_eq!(
        String::from_utf8(index(repo, name)).unwrap(),
        index_bytes,
        "index"
    );
    assert_eq!(changes(repo, name, true), staged, "git diff --cached");
    assert_eq!(changes(repo, name, false), unstaged, "git diff");
    assert_eq!(
        String::from_utf8(worktree(repo, name)).unwrap(),
        worktree_bytes,
        "worktree"
    );
}

#[test]
fn stages_a_removed_line_without_its_addition_and_unstages_one_added_line() {
    let repo = TempRepo::new();
    let base = numbered(8);
    repo.commit_file("file.txt", &base, "base");
    let changed = base.replace("l2\n", "L2\n") + "l9\n";
    let without_l2 = base.replace("l2\n", "");
    repo.write("file.txt", &changed);

    // One valid line does not carry an invalid one through: the whole request is refused.
    let shown = diff(&repo, "file.txt", UNSTAGED);
    let mut selection = pick(&shown, &["+L2"]);
    selection.push(lines(0, &[99]));
    assert_refused(&repo, "file.txt", "Invalid selection", || {
        apply(&repo, "file.txt", UNSTAGED, &shown, selection)
    });

    // E2: `-l2` and `+l9`, not the adjacent `+L2`.
    apply(
        &repo,
        "file.txt",
        UNSTAGED,
        &shown,
        pick(&shown, &["-l2", "+l9"]),
    )
    .unwrap();
    let e2 = without_l2.clone() + "l9\n";
    assert_state(&repo, "file.txt", &e2, &["-l2", "+l9"], &["+L2"], &changed);
    // The diff shown before that action is stale now.
    assert_refused(
        &repo,
        "file.txt",
        "changed since its diff was shown",
        || apply(&repo, "file.txt", UNSTAGED, &shown, pick(&shown, &["+L2"])),
    );

    // E3: unstage `+l9` alone.
    select(&repo, "file.txt", STAGED, &["+l9"]);
    assert_state(
        &repo,
        "file.txt",
        &without_l2,
        &["-l2"],
        &["+L2", "+l9"],
        &changed,
    );

    // Stage it again, then unstage `-l2` without touching `+l9`.
    select(&repo, "file.txt", UNSTAGED, &["+l9"]);
    assert_state(&repo, "file.txt", &e2, &["-l2", "+l9"], &["+L2"], &changed);
    select(&repo, "file.txt", STAGED, &["-l2"]);
    assert_state(
        &repo,
        "file.txt",
        &(base.clone() + "l9\n"),
        &["+l9"],
        &["-l2", "+L2"],
        &changed,
    );
}

#[test]
fn stages_and_unstages_single_lines_of_adjacent_removals_and_additions() {
    let repo = TempRepo::new();
    let base = numbered(8);
    repo.commit_file("file.txt", &base, "base");
    let changed = base.replace("l4\nl5\n", "L4\nL5\n");
    repo.write("file.txt", &changed);

    // An addition without its removals; a repeated line is emitted once.
    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 1);
    apply(
        &repo,
        "file.txt",
        UNSTAGED,
        &shown,
        pick(&shown, &["+L5", "+L5"]),
    )
    .unwrap();
    let step1 = base.replace("l5\n", "l5\nL5\n");
    assert_state(
        &repo,
        "file.txt",
        &step1,
        &["+L5"],
        &["-l4", "-l5", "+L4"],
        &changed,
    );

    // A removal without the addition next to it.
    select(&repo, "file.txt", UNSTAGED, &["-l4"]);
    let step2 = step1.replace("l4\n", "");
    assert_state(
        &repo,
        "file.txt",
        &step2,
        &["-l4", "+L5"],
        &["-l5", "+L4"],
        &changed,
    );

    // Unstage the addition, keep the removal staged.
    select(&repo, "file.txt", STAGED, &["+L5"]);
    let step3 = base.replace("l4\n", "");
    assert_state(
        &repo,
        "file.txt",
        &step3,
        &["-l4"],
        &["-l5", "+L4", "+L5"],
        &changed,
    );

    // Every remaining line: the index catches up with the worktree.
    let shown = diff(&repo, "file.txt", UNSTAGED);
    apply(&repo, "file.txt", UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_state(
        &repo,
        "file.txt",
        &changed,
        &["-l4", "-l5", "+L4", "+L5"],
        &[],
        &changed,
    );
}

#[test]
fn stages_and_unstages_end_of_file_lines_one_by_one_and_refuses_gluing_two_lines() {
    let repo = TempRepo::new();
    repo.commit_file("replace.txt", "a\nb", "replace");
    repo.commit_file("append.txt", "a\nb", "append");
    repo.commit_file("final.txt", "a\nb\n", "final");

    // Last line replaced, no newline on either side.
    repo.write("replace.txt", "a\nc");
    let shown = diff(&repo, "replace.txt", UNSTAGED);
    assert_refused(&repo, "replace.txt", "end-of-file", || {
        apply(
            &repo,
            "replace.txt",
            UNSTAGED,
            &shown,
            pick(&shown, &["+c"]),
        )
    });
    apply(
        &repo,
        "replace.txt",
        UNSTAGED,
        &shown,
        pick(&shown, &["-b"]),
    )
    .unwrap();
    assert_state(
        &repo,
        "replace.txt",
        "a\n",
        &["-b", NO_NEWLINE],
        &["+c", NO_NEWLINE],
        "a\nc",
    );
    select(&repo, "replace.txt", UNSTAGED, &["+c"]);
    assert_state(
        &repo,
        "replace.txt",
        "a\nc",
        &["-b", NO_NEWLINE, "+c", NO_NEWLINE],
        &[],
        "a\nc",
    );
    select(&repo, "replace.txt", STAGED, &["+c"]);
    assert_state(
        &repo,
        "replace.txt",
        "a\n",
        &["-b", NO_NEWLINE],
        &["+c", NO_NEWLINE],
        "a\nc",
    );

    // A line appended after a last line without newline: `+c` alone would give "bc" (E6b).
    repo.write("append.txt", "a\nb\nc");
    let shown = diff(&repo, "append.txt", UNSTAGED);
    assert_refused(&repo, "append.txt", "end-of-file", || {
        apply(&repo, "append.txt", UNSTAGED, &shown, pick(&shown, &["+c"]))
    });
    apply(
        &repo,
        "append.txt",
        UNSTAGED,
        &shown,
        pick(&shown, &["-b", "+b"]),
    )
    .unwrap();
    assert_state(
        &repo,
        "append.txt",
        "a\nb\n",
        &["-b", NO_NEWLINE, "+b"],
        &["+c", NO_NEWLINE],
        "a\nb\nc",
    );
    select(&repo, "append.txt", UNSTAGED, &["+c"]);
    assert_state(
        &repo,
        "append.txt",
        "a\nb\nc",
        &["-b", NO_NEWLINE, "+b", "+c", NO_NEWLINE],
        &[],
        "a\nb\nc",
    );

    // The final newline removed, then restored by unstaging.
    repo.write("final.txt", "a\nb");
    select(&repo, "final.txt", UNSTAGED, &["-b", "+b"]);
    assert_state(
        &repo,
        "final.txt",
        "a\nb",
        &["-b", "+b", NO_NEWLINE],
        &[],
        "a\nb",
    );
    select(&repo, "final.txt", STAGED, &["-b", "+b"]);
    assert_state(
        &repo,
        "final.txt",
        "a\nb\n",
        &[],
        &["-b", "+b", NO_NEWLINE],
        "a\nb",
    );
}

#[test]
fn moves_later_hunks_by_the_lines_selected_before_them_in_both_directions() {
    let repo = TempRepo::new();
    let base = numbered(30);
    repo.commit_file("file.txt", &base, "base");
    let changed = base
        .replace("l2\n", "l2\nx1\nx2\nx3\n")
        .replace("l15\n", "L15\n")
        .replace("l28\n", "");
    repo.write("file.txt", &changed);

    let shown = diff(&repo, "file.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 3);
    apply(
        &repo,
        "file.txt",
        UNSTAGED,
        &shown,
        pick(&shown, &["+x2", "-l15", "-l28"]),
    )
    .unwrap();
    let step1 = base
        .replace("l2\n", "l2\nx2\n")
        .replace("l15\n", "")
        .replace("l28\n", "");
    assert_state(
        &repo,
        "file.txt",
        &step1,
        &["+x2", "-l15", "-l28"],
        &["+x1", "+x3", "+L15"],
        &changed,
    );

    select(&repo, "file.txt", STAGED, &["-l15"]);
    let step2 = base.replace("l2\n", "l2\nx2\n").replace("l28\n", "");
    assert_state(
        &repo,
        "file.txt",
        &step2,
        &["+x2", "-l28"],
        &["+x1", "+x3", "-l15", "+L15"],
        &changed,
    );

    select(&repo, "file.txt", UNSTAGED, &["+L15", "+x3"]);
    let step3 = step2
        .replace("x2\n", "x2\nx3\n")
        .replace("l15\n", "l15\nL15\n");
    assert_state(
        &repo,
        "file.txt",
        &step3,
        &["+x2", "+x3", "+L15", "-l28"],
        &["+x1", "-l15"],
        &changed,
    );
}

#[test]
fn stages_single_lines_of_crlf_content_with_autocrlf_false_and_true() {
    let repo = TempRepo::new();
    repo.commit_file("crlf.txt", "a\r\nb\r\nc\r\n", "base");
    repo.write("crlf.txt", "a\r\nB\r\nc\r\nd\r\n");
    select(&repo, "crlf.txt", UNSTAGED, &["-b\r", "+d\r"]);
    assert_state(
        &repo,
        "crlf.txt",
        "a\r\nc\r\nd\r\n",
        &["-b\r", "+d\r"],
        &["+B\r"],
        "a\r\nB\r\nc\r\nd\r\n",
    );

    let repo = TempRepo::new();
    repo.git(&["config", "core.autocrlf", "true"]);
    repo.commit_file("eol.txt", "a\nb\nc\n", "base");
    repo.write("eol.txt", "a\r\nB\r\nc\r\nd\r\n");
    select(&repo, "eol.txt", UNSTAGED, &["+d"]);
    assert_state(
        &repo,
        "eol.txt",
        "a\nb\nc\nd\n",
        &["+d"],
        &["-b", "+B"],
        "a\r\nB\r\nc\r\nd\r\n",
    );
}

#[test]
fn stages_untracked_and_intent_to_add_files_line_by_line() {
    let repo = TempRepo::new();
    repo.commit_file("base.txt", "base\n", "base");
    // A quoted name (space, non-ASCII) goes through `--no-index` and `git apply`.
    for (name, intent_to_add) in [("é new file.txt", false), ("ita.txt", true)] {
        repo.write(name, "u1\nu2\nu3\n");
        if intent_to_add {
            repo.git(&["add", "--intent-to-add", name]);
        }
        // The creation patch with one line, then a second line on the now tracked entry.
        select(&repo, name, UNSTAGED, &["+u2"]);
        assert_state(
            &repo,
            name,
            "u2\n",
            &["+u2"],
            &["+u1", "+u3"],
            "u1\nu2\nu3\n",
        );
        select(&repo, name, UNSTAGED, &["+u3"]);
        assert_state(
            &repo,
            name,
            "u2\nu3\n",
            &["+u2", "+u3"],
            &["+u1"],
            "u1\nu2\nu3\n",
        );

        // Unstage one line of the new file; its last staged line can only go with the whole file (E12b).
        select(&repo, name, STAGED, &["+u2"]);
        assert_state(
            &repo,
            name,
            "u3\n",
            &["+u3"],
            &["+u1", "+u2"],
            "u1\nu2\nu3\n",
        );
        let shown = diff(&repo, name, STAGED);
        assert_refused(&repo, name, "Unstage the whole file", || {
            apply(&repo, name, STAGED, &shown, pick(&shown, &["+u3"]))
        });
    }
}

// --- GM-58 fixtures in real repositories ---

#[test]
fn reports_a_clean_repository_as_empty() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "content\n", "base");
    let status = repository_status(&repo.path).unwrap();
    assert!(status.staged.is_empty() && status.unstaged.is_empty());
    assert!(!status.truncated && !crate::regression_tests::merging(&status));
}

#[test]
fn reports_a_real_rename_with_unicode_and_spaces_and_stages_its_new_side_by_hunk() {
    let repo = TempRepo::new();
    let old = "old name.txt";
    let new = "dossier é/nouveau nom ü.txt";
    repo.commit_file(old, "r1\nr2\nr3\n", "base");
    fs::create_dir(repo.path.join("dossier é")).unwrap();
    repo.git(&["mv", old, new]);

    let status = repository_status(&repo.path).unwrap();
    assert_eq!(status.staged.len(), 2);
    assert!(has(&status.staged, new, StatusKind::Added));
    assert!(has(&status.staged, old, StatusKind::Removed));
    assert!(status.staged.iter().any(|entry| entry.path == new));
    assert!(status.unstaged.is_empty());

    // Old side of the rename: whole-file only.
    let shown = diff(&repo, old, STAGED);
    assert_refused(&repo, old, "deleted file", || {
        apply(&repo, old, STAGED, &shown, vec![whole(&shown, 0)])
    });

    // New side: unstage one line, then stage a worktree hunk on that Unicode path.
    let shown = diff(&repo, new, STAGED);
    apply(&repo, new, STAGED, &shown, vec![lines(0, &[1])]).unwrap();
    assert_eq!(index(&repo, new), b"r1\nr3\n");
    repo.write(new, "r1\nr2\nr3\nr4\n");
    let shown = diff(&repo, new, UNSTAGED);
    let status = apply(&repo, new, UNSTAGED, &shown, vec![whole(&shown, 0)]).unwrap();
    assert_eq!(index(&repo, new), b"r1\nr2\nr3\nr4\n");
    assert!(status.unstaged.is_empty());
}

#[test]
fn offers_no_hunks_for_a_type_change_from_an_empty_file() {
    let repo = TempRepo::new();
    repo.commit_file("empty", "", "base");
    let head = String::from_utf8(repo.git(&["rev-parse", "HEAD"]).stdout).unwrap();
    fs::write(repo.path.join("target-blob"), "target").unwrap();
    let blob = String::from_utf8(repo.git(&["hash-object", "-w", "target-blob"]).stdout).unwrap();
    fs::remove_file(repo.path.join("target-blob")).unwrap();

    // Empty file -> symlink: a deletion without hunk, then a creation with one.
    repo.git(&[
        "update-index",
        "--cacheinfo",
        &format!("120000,{},empty", blob.trim()),
    ]);
    let shown = diff(&repo, "empty", STAGED);
    assert!(matches!(shown.kind, FileDiffKind::Text));
    assert!(shown.hunks.is_empty(), "{:?}", shown.patch);
    assert_refused(&repo, "empty", "symbolic links", || {
        apply_selection(
            &repo.path,
            b"empty",
            LineAction::Unstage,
            shown.snapshot.as_deref().unwrap(),
            &[lines(0, &[0])],
        )
    });

    // Empty file -> gitlink: classified as a submodule although the first header is a regular file's.
    repo.git(&[
        "update-index",
        "--cacheinfo",
        &format!("160000,{},empty", head.trim()),
    ]);
    assert!(matches!(
        diff(&repo, "empty", STAGED).kind,
        FileDiffKind::Submodule
    ));
}

#[cfg(unix)]
#[test]
fn stages_a_hunk_of_a_non_utf8_name_with_quote_path_off() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};

    let repo = TempRepo::new();
    repo.git(&["config", "core.quotePath", "false"]);
    let name = b"caf\xe9.txt";
    let file = repo.path.join(OsStr::from_bytes(name));
    if !crate::test_dirs::write_non_utf8(&file, "a\n") {
        return;
    }
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    fs::write(&file, "b\n").unwrap();
    let shown = file_diff(&repo.path, name, UNSTAGED).unwrap();
    assert!(matches!(shown.kind, FileDiffKind::Text));
    apply_selection(
        &repo.path,
        name,
        LineAction::Stage,
        shown.snapshot.as_deref().unwrap(),
        &[whole(&shown, 0)],
    )
    .unwrap();
    let entry = repo.git(&["ls-files", "--stage", "-z"]).stdout;
    let id = String::from_utf8(entry[7..47].to_vec()).unwrap();
    assert_eq!(repo.git(&["cat-file", "blob", &id]).stdout, b"b\n");
}

/// Issue #129: the status of its path lists the files of the folder too.
#[test]
fn a_file_replaced_by_a_folder_shows_as_deleted() {
    let repo = TempRepo::new();
    repo.commit_file("a", "one\n", "base");
    // Not deleted: on Windows its name could stay taken for a while.
    fs::rename(repo.path.join("a"), repo.path.join("b")).unwrap();
    repo.write("a/inside.txt", "two\n");
    let shown = diff(&repo, "a", UNSTAGED);
    assert!(shown.patch.unwrap().ends_with("\n-one\n"));
}

fn stage(repo: &TempRepo, files: StatusFiles) -> Result<RepositoryStatus, String> {
    stage_status_paths(&repo.path, &files)
}

fn unstage(repo: &TempRepo, files: StatusFiles) -> Result<RepositoryStatus, String> {
    unstage_status_paths(&repo.path, &files)
}

fn listing(entries: &[crate::StatusEntry]) -> Vec<(&str, StatusKind)> {
    let entries = entries.iter();
    entries
        .map(|entry| (entry.path.as_str(), entry.kind))
        .collect()
}

#[test]
fn stages_and_unstages_every_change_but_a_conflict() {
    let same = Some(&b"same\n"[..]);
    let repo = conflicted(&[
        ("c.txt", same, Some(b"ours\n"), Some(b"theirs\n")),
        ("gone.txt", same, same, same),
    ]);
    fs::remove_file(repo.path.join("gone.txt")).unwrap();
    repo.write("keep.txt", "changed\n");
    repo.write("!new [1] é.txt", "new\n");
    fs::create_dir(repo.path.join("nested")).unwrap();
    crate::regression_tests::git_in(&repo.path.join("nested"), &["init", "--quiet"]);
    let conflict = content_state(&repo, "c.txt");
    let nested = ("nested/", StatusKind::Added);

    let status = stage(&repo, StatusFiles::All).unwrap();
    assert_eq!(
        listing(&status.staged),
        [
            ("!new [1] é.txt", StatusKind::Added),
            ("gone.txt", StatusKind::Removed),
            ("keep.txt", StatusKind::Modified),
        ]
    );
    let left = [("c.txt", StatusKind::Conflicting), nested];
    assert_eq!(listing(&status.unstaged), left);
    assert_eq!(content_state(&repo, "c.txt"), conflict);
    assert!(merging(&status));
    // Nothing else to stage: not an error, and no Git command without a path.
    let status = stage(&repo, StatusFiles::All).unwrap();
    assert_eq!(listing(&status.unstaged), left);

    let status = unstage(&repo, StatusFiles::All).unwrap();
    assert!(status.staged.is_empty());
    assert_eq!(
        listing(&status.unstaged),
        [
            ("!new [1] é.txt", StatusKind::Added),
            ("c.txt", StatusKind::Conflicting),
            ("gone.txt", StatusKind::Removed),
            ("keep.txt", StatusKind::Modified),
            nested,
        ]
    );
    assert_eq!(content_state(&repo, "c.txt"), conflict);
    assert!(merging(&status));
}

#[test]
fn stages_and_unstages_everything_before_the_first_commit() {
    let repo = TempRepo::new();
    assert!(stage(&repo, StatusFiles::All).unwrap().staged.is_empty());
    assert!(unstage(&repo, StatusFiles::All).unwrap().staged.is_empty());

    fs::create_dir(repo.path.join("folder")).unwrap();
    repo.write("a.txt", "staged\n");
    repo.write("folder/b.txt", "b\n");
    let all = [
        ("a.txt", StatusKind::Added),
        ("folder/b.txt", StatusKind::Added),
    ];
    let status = stage(&repo, StatusFiles::All).unwrap();
    assert_eq!(listing(&status.staged), all);
    assert!(status.unstaged.is_empty());

    repo.write("a.txt", "edited since\n");
    let status = unstage(&repo, StatusFiles::All).unwrap();
    assert_eq!(listing(&status.unstaged), all);
    assert!(status.staged.is_empty());
    assert_eq!(worktree(&repo, "a.txt"), b"edited since\n");
}

#[test]
fn stages_the_new_commit_of_a_submodule_but_not_a_nested_repository() {
    let repo = TempRepo::new();
    let commit = |folder: &str| {
        let folder = repo.path.join(folder);
        for args in [
            &["init", "--quiet"][..],
            &["config", "user.name", "GitMiro Test"],
            &["config", "user.email", "gitmiro-test@example.invalid"],
            &["commit", "--quiet", "--allow-empty", "-m", "one more"],
        ] {
            crate::regression_tests::git_in(&folder, args);
        }
    };
    for folder in ["sub", "nested"] {
        fs::create_dir(repo.path.join(folder)).unwrap();
        commit(folder);
    }
    repo.git(&["add", "sub"]);
    repo.git(&["commit", "--quiet", "-m", "sub"]);
    commit("sub");

    let error = stage(&repo, listed(&["nested/", "sub"])).err().unwrap();
    assert_eq!(error, "nested/ is a directory, not a file");
    for files in [listed(&["sub"]), StatusFiles::All] {
        let status = stage(&repo, files).unwrap();
        assert_eq!(listing(&status.staged), [("sub", StatusKind::Modified)]);
        assert_eq!(listing(&status.unstaged), [("nested/", StatusKind::Added)]);
        repo.git(&["reset", "--quiet"]);
    }
}

#[test]
fn everything_includes_what_a_truncated_list_leaves_out() {
    let same = Some(&b"same\n"[..]);
    let repo = conflicted(&[("c.txt", same, Some(b"ours\n"), Some(b"theirs\n"))]);
    let conflict = content_state(&repo, "c.txt");
    repo.write("new.txt", "new\n");
    fs::create_dir(repo.path.join("nested")).unwrap();
    crate::regression_tests::git_in(&repo.path.join("nested"), &["init", "--quiet"]);
    fs::create_dir(repo.path.join("zone")).unwrap();
    repo.write("zone/new.txt", "new\n");
    // Files added to the index alone, thus removed on disk: more than 512 KiB, which Git lists before all the above.
    let empty = repo.text(&["hash-object", "-w", "--stdin"]);
    let files: String = (0..2_200)
        .map(|index| format!("100644 {empty}\t{index:0150}\n"))
        .collect();
    let fill_index = || {
        let input = Collect {
            input: Some(files.as_bytes()),
            ..Collect::default()
        };
        execute_ok(git_in(&repo.path, &["update-index", "--index-info"]), input).unwrap();
        let status = repository_status(&repo.path).unwrap();
        assert!(status.truncated && !has(&status.unstaged, "new.txt", StatusKind::Added));
    };
    let staged = || repo.text(&["diff", "--cached", "--name-status"]);

    fill_index();
    stage(&repo, listed(&["new.txt"])).unwrap();
    assert!(staged().ends_with("A\tnew.txt"));
    unstage(&repo, StatusFiles::All).unwrap();
    assert_eq!(staged(), "U\tc.txt");
    fill_index();
    stage(&repo, folder("zone")).unwrap();
    assert!(staged().ends_with("A\tzone/new.txt") && !staged().contains("A\tnew.txt"));
    stage(&repo, StatusFiles::All).unwrap();
    assert_eq!(staged(), "U\tc.txt\nA\tnew.txt\nA\tzone/new.txt");
    assert_eq!(content_state(&repo, "c.txt"), conflict);
}

/// Every change under this folder.
fn folder(path: &str) -> StatusFiles {
    StatusFiles::Folder(path.as_bytes().to_vec())
}

#[test]
fn stages_and_unstages_a_whole_folder_but_its_conflicts() {
    let repo = TempRepo::new();
    fs::create_dir_all(repo.path.join("src/deep")).unwrap();
    fs::create_dir(repo.path.join("src2")).unwrap();
    for name in ["src.txt", "src/c.txt", "src/gone.txt", "src2/other.txt"] {
        repo.commit_file(name, "base\n", name);
        repo.write(name, "changed\n");
    }
    fs::remove_file(repo.path.join("src/gone.txt")).unwrap();
    repo.write("src/deep/[1] é.txt", "new\n");
    fs::create_dir(repo.path.join("src/nested")).unwrap();
    crate::regression_tests::git_in(&repo.path.join("src/nested"), &["init", "--quiet"]);
    let id = repo.text(&["rev-parse", "HEAD:src/c.txt"]);
    let sides: String = (0..=3)
        .map(|stage| match stage {
            0 => format!("0 {}\tsrc/c.txt\n", "0".repeat(id.len())),
            _ => format!("100644 {id} {stage}\tsrc/c.txt\n"),
        })
        .collect();
    let input = Collect {
        input: Some(sides.as_bytes()),
        ..Collect::default()
    };
    execute_ok(git_in(&repo.path, &["update-index", "--index-info"]), input).unwrap();
    let conflict = content_state(&repo, "src/c.txt");

    let status = stage(&repo, folder("src")).unwrap();
    assert_eq!(
        listing(&status.staged),
        [
            ("src/deep/[1] é.txt", StatusKind::Added),
            ("src/gone.txt", StatusKind::Removed),
        ]
    );
    let left = [
        ("src.txt", StatusKind::Modified),
        ("src/c.txt", StatusKind::Conflicting),
        ("src/nested/", StatusKind::Added),
        ("src2/other.txt", StatusKind::Modified),
    ];
    assert_eq!(listing(&status.unstaged), left);
    // Nothing else to stage in it: not an error, as for everything.
    let status = stage(&repo, folder("src")).unwrap();
    assert_eq!(listing(&status.unstaged), left);

    stage(&repo, listed(&["src2/other.txt"])).unwrap();
    let status = unstage(&repo, folder("src")).unwrap();
    assert_eq!(
        listing(&status.staged),
        [("src2/other.txt", StatusKind::Modified)]
    );
    assert_eq!(content_state(&repo, "src/c.txt"), conflict);
    for path in ["src", "sr", "src2/other.txt", ""] {
        let error = unstage(&repo, folder(path)).err().unwrap();
        assert_eq!(error, "The selected changes are no longer staged");
    }
}

#[test]
fn stages_the_tracked_files_of_an_ignored_folder() {
    let repo = TempRepo::new();
    fs::create_dir(repo.path.join("ignored")).unwrap();
    for name in ["ignored/edited.txt", "ignored/gone.txt"] {
        repo.commit_file(name, "base\n", name);
    }
    repo.commit_file(".gitignore", "ignored/\n", "ignore");
    repo.write("ignored/edited.txt", "edited\n");
    fs::remove_file(repo.path.join("ignored/gone.txt")).unwrap();
    repo.write("ignored/new.txt", "never listed\n");

    let both = listed(&["ignored/edited.txt", "ignored/gone.txt"]);
    for files in [both, StatusFiles::All] {
        let status = stage(&repo, files).unwrap();
        assert_eq!(
            listing(&status.staged),
            [
                ("ignored/edited.txt", StatusKind::Modified),
                ("ignored/gone.txt", StatusKind::Removed),
            ]
        );
        assert!(status.unstaged.is_empty());
        repo.git(&["reset", "--quiet"]);
    }
}

#[test]
fn stages_and_unstages_the_files_listed_in_one_call() {
    let repo = TempRepo::new();
    for name in ["a.txt", "gone.txt", "keep.txt", "other.txt"] {
        repo.commit_file(name, "base\n", name);
        repo.write(name, "changed\n");
    }
    fs::remove_file(repo.path.join("gone.txt")).unwrap();
    repo.write("[k]eep.txt", "new\n"); // as a pattern, it would match keep.txt

    // A file that left the list since the page read it does not stop the others.
    let files = listed(&["[k]eep.txt", "a.txt", "gone.txt", "left.txt"]);
    let status = stage(&repo, files).unwrap();
    assert_eq!(
        listing(&status.staged),
        [
            ("[k]eep.txt", StatusKind::Added),
            ("a.txt", StatusKind::Modified),
            ("gone.txt", StatusKind::Removed),
        ]
    );
    let left = [
        ("keep.txt", StatusKind::Modified),
        ("other.txt", StatusKind::Modified),
    ];
    assert_eq!(listing(&status.unstaged), left);
    for files in [listed(&["a.txt", "gone.txt"]), listed(&[])] {
        let error = stage(&repo, files).err().unwrap();
        assert_eq!(error, "The selected changes are no longer unstaged");
    }

    let status = unstage(&repo, listed(&["[k]eep.txt", "gone.txt", "keep.txt"])).unwrap();
    assert_eq!(listing(&status.staged), [("a.txt", StatusKind::Modified)]);
    let error = unstage(&repo, listed(&["gone.txt"])).err().unwrap();
    assert_eq!(error, "The selected changes are no longer staged");

    // Its path now stands for everything below it, which the page did not list. "Stage all" does mean it.
    fs::remove_file(repo.path.join("other.txt")).unwrap();
    fs::create_dir(repo.path.join("other.txt")).unwrap();
    repo.write("other.txt/inside.txt", "inside\n");
    let error = stage(&repo, listed(&["gone.txt", "other.txt"]))
        .err()
        .unwrap();
    assert_eq!(error, "other.txt is a directory, not a file");
    let status = repository_status(&repo.path).unwrap();
    assert_eq!(listing(&status.staged), [("a.txt", StatusKind::Modified)]);
    let status = stage(&repo, StatusFiles::All).unwrap();
    assert!(status.unstaged.is_empty());
    assert!(has(&status.staged, "other.txt", StatusKind::Removed));
    assert!(has(
        &status.staged,
        "other.txt/inside.txt",
        StatusKind::Added
    ));
}

/// More end-of-line warnings than the error output kept: they must not hide why Git staged nothing.
#[cfg(windows)]
#[test]
fn a_file_git_cannot_read_is_named_and_nothing_is_staged() {
    use std::os::windows::fs::OpenOptionsExt;

    let repo = TempRepo::new();
    repo.git(&["config", "core.autocrlf", "true"]);
    for index in 0..200 {
        repo.write(&format!("{index}.txt"), "line\n");
    }
    repo.write("z.txt", "locked\n");
    let mut exclusive = fs::OpenOptions::new();
    exclusive.read(true).share_mode(0);
    let locked = exclusive.open(repo.path.join("z.txt")).unwrap();
    let error = stage(&repo, StatusFiles::All).err().unwrap();
    assert!(error.starts_with("error: open(\"z.txt\")"), "{error}");
    assert!(repository_status(&repo.path).unwrap().staged.is_empty());
    drop(locked);

    // The user's own refusal of a conversion that cannot be undone still applies.
    repo.git(&["config", "core.safecrlf", "true"]);
    let error = stage(&repo, listed(&["z.txt"])).err().unwrap();
    assert!(error.contains("LF would be replaced by CRLF"), "{error}");
    repo.git(&["config", "core.safecrlf", "warn"]);
    let status = stage(&repo, StatusFiles::All).unwrap();
    assert_eq!(status.staged.len(), 201);
}

#[test]
fn everything_has_to_be_asked_for_by_name() {
    let parse = |json| serde_json::from_str::<StatusFiles>(json);
    assert!(matches!(parse("\"all\""), Ok(StatusFiles::All)));
    let Ok(StatusFiles::Listed(files)) = parse("{\"listed\":[[97],[98]]}") else {
        panic!("a list of paths");
    };
    assert_eq!(files, [b"a".to_vec(), b"b".to_vec()].into());
    assert!(matches!(parse("{\"folder\":[97]}"), Ok(StatusFiles::Folder(path)) if path == b"a"));
    for json in ["null", "[]", "{}", "{\"listed\":null}", "{\"folder\":null}"] {
        assert!(parse(json).is_err(), "{json}");
    }
}

// --- Discarding lines (issue #55) ---

fn discard(
    repo: &TempRepo,
    name: &str,
    selection: Vec<HunkSelection>,
) -> Result<RepositoryStatus, String> {
    let shown = diff(repo, name, UNSTAGED);
    apply_selection(
        &repo.path,
        name.as_bytes(),
        LineAction::Discard,
        shown.snapshot.as_deref().unwrap(),
        &selection,
    )
}

/// The lines go from the working tree only: what is staged, and the changes that are not selected, stay.
#[test]
fn discards_a_hunk_then_lines_of_the_working_tree() {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", &numbered(30), "base");
    repo.write("f.txt", &numbered(30).replace("l15\n", "staged\n"));
    repo.git(&["add", "f.txt"]);
    let kept = numbered(30).replace("l15\n", "staged\n");
    // Two hunks: l2 replaced and a line added after it, l28 removed.
    repo.write(
        "f.txt",
        &kept.replace("l2\n", "L2\nnew\n").replace("l28\n", ""),
    );

    let shown = diff(&repo, "f.txt", UNSTAGED);
    assert_eq!(shown.hunks.len(), 2);
    let status = discard(&repo, "f.txt", vec![whole(&shown, 1)]).unwrap();
    assert!(has(&status.staged, "f.txt", StatusKind::Modified));
    assert_eq!(
        worktree(&repo, "f.txt"),
        kept.replace("l2\n", "L2\nnew\n").into_bytes()
    );

    // Lines: ` l1`, `-l2`, `+L2`, `+new`, ... The replaced line comes back, the added one stays.
    discard(&repo, "f.txt", vec![lines(0, &[1, 2])]).unwrap();
    assert_eq!(
        worktree(&repo, "f.txt"),
        kept.replace("l2\n", "l2\nnew\n").into_bytes()
    );
    assert_eq!(index(&repo, "f.txt"), kept.into_bytes());
}

/// The diff shows the form of the index: every line that stays keeps its ending, whatever Git would write, and a line put
/// back ends as the one next to it.
#[test]
fn a_discard_of_lines_keeps_the_line_endings_of_the_file() {
    let lf = ("a\nb\nc\n", "a\nB\nc\nd\n", "a\nb\nc\nd\n");
    let crlf = (
        "a\r\nb\r\nc\r\n",
        "a\r\nB\r\nc\r\nd\r\n",
        "a\r\nb\r\nc\r\nd\r\n",
    );
    let mixed = (lf.0, "a\nB\r\nc\nd\r\n", "a\nb\nc\nd\r\n");
    for (autocrlf, (base, changed, expected)) in [
        ("true", crlf),
        ("false", crlf),
        ("input", crlf),
        ("true", lf),
        ("false", lf),
        ("true", mixed),
    ] {
        let repo = TempRepo::new();
        repo.git(&["config", "core.autocrlf", autocrlf]);
        repo.commit_file("f.txt", base, "base");
        repo.write("f.txt", changed);
        // ` a`, `-b`, `+B`, ` c`, `+d`.
        discard(&repo, "f.txt", vec![lines(0, &[1, 2])]).unwrap();
        assert_eq!(
            String::from_utf8(worktree(&repo, "f.txt")).unwrap(),
            expected,
            "autocrlf={autocrlf}"
        );
    }

    // Without a conversion, the CR is the change: `-a`, `-b`, `+a\r`, `+b\r`.
    let repo = TempRepo::new();
    repo.git(&["config", "core.autocrlf", "false"]);
    repo.commit_file("f.txt", "a\nb\n", "base");
    repo.write("f.txt", "a\r\nb\r\n");
    discard(&repo, "f.txt", vec![lines(0, &[0, 2])]).unwrap();
    assert_eq!(worktree(&repo, "f.txt"), b"a\nb\r\n");
}

#[test]
fn a_discard_of_lines_keeps_the_end_of_the_file() {
    let repo = TempRepo::new();
    for (base, changed, selection, expected) in [
        ("a\nb\n", "a\nc", &[1, 2][..], "a\nb\n"),
        ("a\nb", "a\nb\nc\n", &[1, 2, 3], "a\nb"),
        ("x\ny", "y", &[0], "x\ny"),
        ("a\nb\n", "", &[1], "b\n"),
        ("a\n", "a\nb", &[1], "a\n"),
    ] {
        repo.commit_file("f.txt", base, "base");
        repo.write("f.txt", changed);
        discard(&repo, "f.txt", vec![lines(0, selection)]).unwrap();
        assert_eq!(
            String::from_utf8(worktree(&repo, "f.txt")).unwrap(),
            expected,
            "{base:?} -> {changed:?}"
        );
    }
}

/// Git reads, and `git apply` writes, through a junction that took the place of a folder.
#[test]
fn a_discard_of_lines_never_writes_outside_the_repository() {
    let outside = crate::test_dirs::TempDir::new("issue55-lines");
    // Of another size: Git could take a file of the same second and size for the one it knows.
    fs::write(outside.0.join("f.txt"), "a\nother\n").unwrap();
    let repo = TempRepo::new();
    fs::create_dir(repo.path.join("link")).unwrap();
    repo.commit_file("link/f.txt", "a\nb\n", "base");
    fs::remove_dir_all(repo.path.join("link")).unwrap();
    crate::reveal::tests::link_outside(&repo, &outside.0);
    let error = discard(&repo, "link/f.txt", vec![lines(0, &[1, 2])])
        .err()
        .unwrap();
    if cfg!(windows) {
        assert!(error.contains("a link stands in the place"), "{error}");
    }
    assert_eq!(fs::read(outside.0.join("f.txt")).unwrap(), b"a\nother\n");
}

#[test]
fn refuses_to_discard_what_the_page_did_not_show() {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", &numbered(3), "base");
    repo.write("f.txt", "L1\nl2\nl3\n");
    let shown = diff(&repo, "f.txt", UNSTAGED);
    let stale = shown.snapshot.unwrap();
    // Typed since: the indices would name other lines.
    repo.write("f.txt", "typed\nL1\nl2\nl3\n");
    assert_refused(&repo, "f.txt", "changed since its diff was shown", || {
        apply_selection(
            &repo.path,
            b"f.txt",
            LineAction::Discard,
            &stale,
            &[lines(0, &[0, 1])],
        )
    });

    // Git expands `$Id$` on disk: this line is not the one of the diff.
    repo.commit_file(".gitattributes", "id.txt ident\n", "attributes");
    repo.commit_file("id.txt", "$Id$\nb\n", "id");
    repo.write("id.txt", "$Id: 0123 $\nB\n");
    assert_refused(&repo, "id.txt", "Git converts it", || {
        discard(&repo, "id.txt", vec![lines(0, &[1, 2])])
    });

    // Without its lines, a new file would be an empty one: it is deleted instead.
    repo.write("new.txt", "new\n");
    assert_refused(&repo, "new.txt", "delete it instead", || {
        discard(&repo, "new.txt", vec![lines(0, &[0])])
    });

    let repo = conflicted(&[(
        "conflict.txt",
        Some(b"base\n"),
        Some(b"ours\n"),
        Some(b"theirs\n"),
    )]);
    repo.write("keep.txt", "changed\n");
    assert_refused(&repo, "keep.txt", "finish or abort it before", || {
        discard(&repo, "keep.txt", vec![lines(0, &[0, 1])])
    });
}
