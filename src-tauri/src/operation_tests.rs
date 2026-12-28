//! GM-109: operation detection on throwaway repositories. Fixtures follow `docs/gm108/probe-ops.sh` (probe ids in the
//! comments); states are produced by Git itself, except the malformed ones, written by hand into the fixture.
use super::*;
use crate::regression_tests::TempRepo;
use crate::test_dirs::TempDir;
use std::process::Output;

const AT: &str = "l1\nl2\ntopic3\nl4\nl5\n";
const AR: &str = "l1\nl2\nresolved3\nl4\nl5\n";

/// Runs Git in `dir` with a neutral editor and `env`, without requiring success.
fn run_in(dir: &Path, env: &[(&str, &str)], args: &[&str]) -> Output {
    let mut command = crate::git_command();
    command.arg("-C").arg(dir).args(args).env("GIT_EDITOR", ":");
    for (key, value) in env {
        command.env(key, value);
    }
    command.output().unwrap()
}

/// Git stops (a conflict, an edit stop): a non-zero exit is expected and not checked.
fn stop(repo: &TempRepo, env: &[(&str, &str)], args: &[&str]) {
    run_in(&repo.path, env, args);
}

fn id(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["rev-parse", revision])
}

/// main:  base -- main: a3 -- main: add z -- main: a3b -- main: add w
/// topic: base -- topic: add x -- topic: a3 -- topic: add y          side: base -- side: add s
fn fx() -> TempRepo {
    let repo = TempRepo::new();
    repo.write("a.txt", "l1\nl2\nl3\nl4\nl5\n");
    repo.write("b.txt", "b1\n");
    repo.write(".gitignore", "*.log\n");
    repo.git(&["add", "-A"]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    repo.git(&["switch", "--quiet", "-c", "topic"]);
    repo.commit_file("x.txt", "x\n", "topic: add x");
    repo.commit_file("a.txt", AT, "topic: a3");
    repo.commit_file("y.txt", "y\n", "topic: add y");
    repo.git(&["switch", "--quiet", "-c", "side", "main"]);
    repo.commit_file("s.txt", "s\n", "side: add s");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit_file("a.txt", "l1\nl2\nmain3\nl4\nl5\n", "main: a3");
    repo.commit_file("z.txt", "z\n", "main: add z");
    repo.commit_file("a.txt", "l1\nl2\nmain3b\nl4\nl5\n", "main: a3b");
    repo.commit_file("w.txt", "w\n", "main: add w");
    repo
}

fn start_merge() -> TempRepo {
    let repo = fx();
    stop(&repo, &[], &["merge", "topic"]);
    repo
}

fn start_rebase_m() -> TempRepo {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--merge", "main"]);
    repo
}

fn start_edit_stop() -> TempRepo {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    stop(
        &repo,
        &[("GIT_SEQUENCE_EDITOR", "sed -i -e 1s/^pick/edit/")],
        &["rebase", "-i", "side"],
    );
    repo
}

fn start_pick_seq() -> TempRepo {
    let repo = fx();
    stop(&repo, &[], &["cherry-pick", "main..topic"]); // T1 applies, T2 stops, T3 left
    repo
}

fn status(repo: &TempRepo) -> crate::RepositoryStatus {
    crate::repository_status(&repo.path).unwrap()
}

fn state(repo: &TempRepo) -> OperationState {
    status(repo).operation
}

fn git_path(repo: &TempRepo, name: &str) -> PathBuf {
    Paths::read(&repo.path).unwrap().get(name).to_owned()
}

fn commit(repo: &TempRepo, revision: &str, subject: &str) -> CommitRef {
    CommitRef {
        id: id(repo, revision),
        subject: Some(subject.to_owned()),
    }
}

fn rebase(state: &OperationState) -> &Rebase {
    match &state.operation {
        Operation::Rebase(rebase) => rebase,
        other => panic!("not a rebase: {other:?}"),
    }
}

fn pick(state: &OperationState) -> &Pick {
    match &state.operation {
        Operation::CherryPick(pick) | Operation::Revert(pick) => pick,
        other => panic!("not a cherry-pick or revert: {other:?}"),
    }
}

fn codes(state: &OperationState) -> Vec<(&str, ConflictCode)> {
    state
        .conflicts
        .iter()
        .map(|conflict| (conflict.path.as_str(), conflict.code))
        .collect()
}

fn is_unknown(state: &OperationState) -> bool {
    matches!(state.operation, Operation::Unknown { .. })
        && state.notice_only == Some(Notice::Unknown)
}

fn is_ambiguous(state: &OperationState) -> bool {
    matches!(state.operation, Operation::Ambiguous { .. })
        && state.notice_only == Some(Notice::Ambiguous)
}

fn refusal(repo: &TempRepo) -> String {
    let state = crate::branches::read(&repo.path).unwrap();
    crate::branches::refusal(&repo.path, &state).unwrap_err()
}

#[test]
fn ordinary_states_have_no_operation() {
    let repo = fx();
    let none = |repo: &TempRepo, what: &str| {
        let status = status(repo);
        assert_eq!(status.operation, OperationState::default(), "{what}");
        assert!(!crate::regression_tests::merging(&status), "{what}");
    };
    none(&repo, "clean (d01)");
    repo.write("b.txt", "b2\n");
    none(&repo, "worktree modified (d03)");
    repo.git(&["add", "b.txt"]);
    none(&repo, "index modified (d02)");
    repo.write("n.txt", "n\n");
    repo.write("debug.log", "ignored\n");
    none(&repo, "untracked and ignored files (d04, d05)");
    repo.git(&["stash", "--include-untracked", "--quiet"]);
    repo.git(&["switch", "--quiet", "--detach", "main~1"]);
    none(&repo, "detached HEAD (d06)");

    let unborn = TempRepo::new();
    unborn.write("a.txt", "a\n");
    unborn.git(&["add", "a.txt"]);
    none(&unborn, "unborn branch (d07)");
}

#[test]
fn conflicts_without_an_operation() {
    // d08: stash pop
    let repo = fx();
    repo.write("a.txt", "l1\nl2\nstash3\nl4\nl5\n");
    repo.git(&["stash", "--quiet"]);
    repo.commit_file("a.txt", "l1\nl2\nother3\nl4\nl5\n", "other");
    stop(&repo, &[], &["stash", "pop"]);
    // d09: merge --squash
    let squash = fx();
    stop(&squash, &[], &["merge", "--squash", "topic"]);
    // c06: cherry-pick -n
    let no_commit = fx();
    stop(&no_commit, &[], &["cherry-pick", "-n", "topic~1"]);

    for repo in [&repo, &squash, &no_commit] {
        let status = status(repo);
        assert_eq!(status.operation.operation, Operation::ConflictsOnly);
        assert_eq!(status.operation.notice_only, Some(Notice::ConflictsOnly));
        assert_eq!(codes(&status.operation), [("a.txt", ConflictCode::UU)]);
        assert!(!crate::regression_tests::merging(&status));
    }
    assert!(state(&squash).markers.contains(&"MERGE_MSG"));
}

#[test]
fn merge_in_conflict_then_resolved() {
    let repo = start_merge(); // m01
    let status = status(&repo);
    assert!(
        crate::regression_tests::merging(&status),
        "MERGE_HEAD still counts for the commit (A17)"
    );
    let Operation::Merge {
        heads,
        message,
        autostash,
    } = &status.operation.operation
    else {
        panic!("{:?}", status.operation);
    };
    assert_eq!(heads, &[commit(&repo, "topic", "topic: add y")]);
    assert!(
        message
            .as_deref()
            .unwrap()
            .starts_with("Merge branch 'topic'"),
        "{message:?}"
    );
    assert!(!autostash);
    assert_eq!(codes(&status.operation), [("a.txt", ConflictCode::UU)]);
    assert_eq!(status.operation.notice_only, None);
    assert_eq!(
        status.operation.markers,
        ["MERGE_HEAD", "MERGE_MSG"],
        "AUTO_MERGE, MERGE_MODE and ORIG_HEAD are not markers"
    );

    repo.write("a.txt", AR); // m03: resolved, not staged
    assert_eq!(codes(&state(&repo)), [("a.txt", ConflictCode::UU)]);
    repo.git(&["add", "a.txt"]); // m04
    let resolved = state(&repo);
    assert!(matches!(resolved.operation, Operation::Merge { .. }) && resolved.conflicts.is_empty());
}

#[test]
fn merge_without_commit_and_with_autostash() {
    let repo = fx(); // m02
    repo.git(&["merge", "--no-commit", "--no-ff", "side"]);
    let state = state(&repo);
    assert!(
        matches!(&state.operation, Operation::Merge { heads, autostash: false, .. } if heads.len() == 1)
    );
    assert!(state.conflicts.is_empty() && state.notice_only.is_none());

    let repo = fx(); // m06
    repo.write("b.txt", "b-pre\n");
    stop(&repo, &[], &["merge", "--autostash", "topic"]);
    let state = super::detect(&repo.path, Vec::new()).unwrap();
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
    assert!(state.markers.contains(&"MERGE_AUTOSTASH"));
}

#[test]
fn rebase_merge_backend_in_conflict() {
    let repo = start_rebase_m(); // r01
    let state = state(&repo);
    let rebase = rebase(&state);
    assert_eq!(rebase.backend, Backend::Merge);
    assert_eq!(rebase.branch.as_deref(), Some("refs/heads/topic"));
    assert_eq!(rebase.onto, commit(&repo, "main", "main: add w"));
    assert_eq!(rebase.orig_head, id(&repo, "topic"));
    assert_eq!(
        rebase.step,
        Some(Step {
            number: 2,
            total: 3
        })
    );
    assert_eq!(rebase.command.as_deref(), Some("pick"));
    assert_eq!(rebase.current, Some(commit(&repo, "topic~1", "topic: a3")));
    assert_eq!(rebase.stop, RebaseStop::Conflict);
    assert_eq!(rebase.head_moved, None);
    let commits = [
        ("pick", "topic~2", "topic: add x"),
        ("pick", "topic~1", "topic: a3"),
        ("pick", "topic", "topic: add y"),
    ];
    assert_eq!(progress(&state), (3, 1, true, told(&repo, &commits)));
    assert!(rebase.message.as_deref().unwrap().starts_with("topic: a3"));
    assert!(!rebase.autostash && !rebase.update_refs && !rebase.merge_step);
    assert!(state.notice_only.is_none() && !crate::regression_tests::merging(&status(&repo)));
    // During a rebase, stage 2 is the branch rebased onto and stage 3 the commit being replayed.
    let conflict = &state.conflicts[0];
    assert_eq!(
        conflict.stage2.as_ref().unwrap().id,
        id(&repo, "main:a.txt")
    );
    assert_eq!(
        conflict.stage3.as_ref().unwrap().id,
        id(&repo, "topic~1:a.txt")
    );
    assert!(state.markers.contains(&"REBASE_HEAD"));

    // r07: `rebase -i` with the todo kept is the same state (A1: one rebase).
    let interactive = fx();
    interactive.git(&["switch", "--quiet", "topic"]);
    stop(
        &interactive,
        &[("GIT_SEQUENCE_EDITOR", ":")],
        &["rebase", "-i", "main"],
    );
    let state = self::state(&interactive);
    assert_eq!(
        self::rebase(&state).step,
        Some(Step {
            number: 2,
            total: 3
        })
    );
    assert_eq!(self::rebase(&state).stop, RebaseStop::Conflict);
}

#[test]
fn rebase_apply_backend_in_conflict() {
    let repo = fx(); // r02
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--apply", "main"]);
    let state = state(&repo);
    let rebase = self::rebase(&state);
    assert_eq!(rebase.backend, Backend::Apply);
    assert_eq!(rebase.branch.as_deref(), Some("refs/heads/topic"));
    assert_eq!(rebase.onto.id, id(&repo, "main"));
    assert_eq!(
        rebase.step,
        Some(Step {
            number: 2,
            total: 3
        })
    );
    assert_eq!(rebase.current, Some(commit(&repo, "topic~1", "topic: a3")));
    assert_eq!(
        (rebase.stop, rebase.command.as_deref()),
        (RebaseStop::Conflict, None)
    );
    assert_eq!(rebase.progress, None);
    assert_eq!(codes(&state), [("a.txt", ConflictCode::UU)]);
}

#[test]
fn rebase_edit_stop() {
    let repo = start_edit_stop(); // r03
    let state = state(&repo);
    let rebase = rebase(&state);
    assert_eq!(rebase.stop, RebaseStop::Edit);
    assert_eq!(rebase.head_moved, Some(false));
    assert_eq!(rebase.command.as_deref(), Some("edit"));
    assert_eq!(
        rebase.current,
        Some(commit(&repo, "topic~2", "topic: add x"))
    );
    assert_eq!(
        rebase.step,
        Some(Step {
            number: 1,
            total: 3
        })
    );
    assert_eq!(rebase.onto.id, id(&repo, "side"));
    assert!(state.conflicts.is_empty());

    repo.git(&["commit", "--amend", "--quiet", "-m", "amended at the stop"]);
    let state = self::state(&repo);
    assert_eq!(self::rebase(&state).stop, RebaseStop::Edit);
    assert_eq!(self::rebase(&state).head_moved, Some(true));
}

/// `(total, done, stopped, commits)`, all of them told.
fn progress(state: &OperationState) -> (usize, usize, bool, Vec<Replayed>) {
    let progress = rebase(state).progress.clone().unwrap();
    assert_eq!(progress.first, 0);
    let Progress {
        total,
        done,
        stopped,
        commits,
        ..
    } = progress;
    (total, done, stopped, commits)
}

fn told(repo: &TempRepo, commits: &[(&'static str, &str, &str)]) -> Vec<Replayed> {
    let told = |(command, revision, subject): &(&'static str, &str, &str)| Replayed {
        command,
        id: Some(id(repo, revision)),
        subject: Some((*subject).to_owned()),
    };
    commits.iter().map(told).collect()
}

/// Issue #111: only the commits count, wherever the rebase is stopped.
#[test]
fn rebase_progress_counts_the_commits() {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    let list = "sed -i -e 's/^pick/fixup -C/;1s/^fixup -C/pick/;2s/^fixup -C/drop/;1a break'";
    stop(
        &repo,
        &[("GIT_SEQUENCE_EDITOR", list)],
        &["rebase", "-i", "side"],
    );
    let commits = [
        ("pick", "topic~2", "topic: add x"),
        ("fixup", "topic", "topic: add y"),
    ];
    assert_eq!(
        progress(&state(&repo)),
        (2, 1, false, told(&repo, &commits))
    );

    let read = |made: &str, left: &str| {
        let file = |name: &str, text: &str| {
            let bytes = text.replace("<id>", &id(&repo, "topic")).into_bytes();
            (format!("rebase-merge/{name}"), Ok(Entry::File(bytes)))
        };
        super::progress(
            &repo.path,
            &Raw::from([file("done", made), file("git-rebase-todo", left)]),
        )
    };
    let counts = |made: &str, left: &str| {
        let progress = read(made, left).unwrap();
        (progress.total, progress.done, progress.stopped)
    };
    // The step that could not start is in both files.
    assert_eq!(
        counts("pick <id>\nexec x\nfixup <id>\n", "fixup <id>\npick <id>\n"),
        (3, 1, true)
    );
    assert_eq!(
        counts("", "label onto\nmerge side # Merge\n"),
        (1, 0, false)
    );
    assert_eq!(read("", "noop\n"), None);
    // A long one is told around its stop, and what is not a commit here has no subject.
    let long = read(
        &"pick <id>\n".repeat(500),
        &format!("edit {}\n", "1".repeat(40)).repeat(500),
    )
    .unwrap();
    assert_eq!((long.total, long.done, long.first), (1000, 499, 399));
    assert_eq!(long.commits.len(), TOLD);
    let subject = |at: usize| long.commits[at].subject.as_deref();
    assert_eq!((subject(100), subject(101)), (Some("topic: add y"), None));
}

#[test]
fn rebase_stop_without_conflict_on_an_empty_commit() {
    // r06: side gets x.txt in another commit, so "topic: add x" becomes empty.
    let repo = fx();
    repo.git(&["switch", "--quiet", "side"]);
    repo.write("x.txt", "x\n");
    repo.write("v.txt", "v\n");
    repo.git(&["add", "x.txt", "v.txt"]);
    repo.git(&["commit", "--quiet", "-m", "side: add x and v"]);
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--empty=ask", "side"]);
    let state = state(&repo);
    assert_eq!(rebase(&state).stop, RebaseStop::Uncommitted, "{state:?}");
    assert!(state.markers.contains(&"CHERRY_PICK_HEAD") && state.conflicts.is_empty());
}

#[test]
fn rebase_autostash_and_update_refs() {
    let repo = fx(); // r08
    repo.git(&["switch", "--quiet", "topic"]);
    repo.write("b.txt", "b-pre\n");
    stop(&repo, &[], &["rebase", "--autostash", "main"]);
    let state = state(&repo);
    assert!(rebase(&state).autostash && !rebase(&state).update_refs);

    let repo = fx(); // r09
    repo.git(&["branch", "part1", "topic~2"]);
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--update-refs", "main"]);
    let state = self::state(&repo);
    assert!(rebase(&state).update_refs && !rebase(&state).autostash);
}

#[test]
fn rebase_r_stopped_on_a_merge() {
    // o11: MERGE_HEAD belongs to the rebase; notice only until GM-110 probes it (A13).
    let repo = fx();
    repo.git(&["switch", "--quiet", "-c", "r", "main~4"]);
    repo.commit_file("a.txt", "r1\nl2\nl3\nl4\nl5\n", "r: a1");
    repo.git(&["switch", "--quiet", "-c", "f", "main~4"]);
    repo.commit_file("a.txt", "f1\nl2\nl3\nl4\nl5\n", "f: a1");
    repo.git(&["switch", "--quiet", "r"]);
    stop(&repo, &[], &["merge", "--no-ff", "f"]);
    repo.write("a.txt", "rf1\nl2\nl3\nl4\nl5\n");
    repo.git(&["add", "a.txt"]);
    repo.git(&["commit", "--quiet", "--no-edit"]);
    stop(&repo, &[], &["rebase", "-r", "main"]);

    let status = status(&repo);
    let rebase = rebase(&status.operation);
    assert!(
        rebase.merge_step && rebase.command.as_deref() == Some("merge"),
        "{rebase:?}"
    );
    assert_eq!(rebase.stop, RebaseStop::Conflict);
    assert_eq!(status.operation.notice_only, Some(Notice::RebaseMergeStep));
    assert!(
        crate::regression_tests::merging(&status),
        "MERGE_HEAD belongs to the merge step"
    );
}

#[test]
fn cherry_pick_single_and_sequence() {
    let repo = fx(); // c01
    stop(&repo, &[], &["cherry-pick", "topic~1"]);
    let state = state(&repo);
    assert!(matches!(state.operation, Operation::CherryPick(_)));
    let single = pick(&state);
    assert_eq!(single.current, Some(commit(&repo, "topic~1", "topic: a3")));
    assert!(single.message.as_deref().unwrap().starts_with("topic: a3"));
    assert!(!single.sequence && single.remaining.is_none() && single.no_commit.is_none());
    assert!(!single.stopped_after_commit && state.notice_only.is_none());

    let repo = start_pick_seq(); // c03
    let state = self::state(&repo);
    let sequence = pick(&state);
    assert_eq!(
        sequence.current,
        Some(commit(&repo, "topic~1", "topic: a3"))
    );
    assert!(sequence.sequence);
    assert_eq!(
        (sequence.remaining, sequence.no_commit),
        (Some(2), Some(false))
    );

    repo.write("a.txt", AR); // c05: the stopped step committed by hand
    repo.git(&["add", "a.txt"]);
    repo.git(&["commit", "--quiet", "--no-edit"]);
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::CherryPick(_)));
    let after = pick(&state);
    assert!(after.current.is_none() && after.stopped_after_commit && after.sequence);
    assert_eq!(after.remaining, Some(2));
    assert_eq!(state.markers, ["sequencer"]);

    let repo = fx(); // c04: already applied, nothing to commit
    stop(&repo, &[], &["cherry-pick", "main~2"]);
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::CherryPick(_)) && state.conflicts.is_empty());
}

#[test]
fn cherry_pick_no_commit_sequence() {
    // Not in GM-108: `-n` over a range keeps sequencer/ without CHERRY_PICK_HEAD, like c05, but it is not a
    // sequence waiting after a commit (sequencer/opts says no-commit).
    let repo = fx();
    stop(&repo, &[], &["cherry-pick", "-n", "main..topic"]);
    let state = state(&repo);
    let sequence = pick(&state);
    assert!(sequence.current.is_none() && !sequence.stopped_after_commit);
    assert_eq!(sequence.no_commit, Some(true));
    assert_eq!(state.notice_only, Some(Notice::NoCommit));
}

#[test]
fn revert_single_sequence_and_no_commit() {
    let repo = fx(); // v01
    stop(&repo, &[], &["revert", "--no-edit", "main~3"]);
    let state = state(&repo);
    assert!(matches!(state.operation, Operation::Revert(_)));
    let single = pick(&state);
    assert_eq!(single.current, Some(commit(&repo, "main~3", "main: a3")));
    assert!(!single.sequence && single.no_commit.is_none());

    let repo = fx(); // v03: M4 is reverted, M1 stops
    let m1 = id(&repo, "main~3");
    stop(
        &repo,
        &[],
        &["revert", "--no-edit", "main", "main~3", "main~2"],
    );
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::Revert(_)));
    assert_eq!(pick(&state).current.as_ref().unwrap().id, m1);
    assert_eq!(pick(&state).remaining, Some(2));
    repo.write("a.txt", AR); // v05
    repo.git(&["add", "a.txt"]);
    repo.git(&["commit", "--quiet", "--no-edit"]);
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::Revert(_)) && pick(&state).stopped_after_commit);

    // v06: `revert -n` writes REVERT_HEAD like a plain revert; Git records no no-commit flag for a single revert.
    let repo = fx();
    stop(&repo, &[], &["revert", "-n", "main~3"]);
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::Revert(_)));
    assert_eq!(pick(&state).no_commit, None);
}

#[test]
fn leftover_markers_are_not_operations() {
    let repo = fx(); // v04: the second revert has nothing to commit and leaves MERGE_MSG
    repo.git(&["revert", "--no-edit", "main"]);
    stop(&repo, &[], &["revert", "--no-edit", "main~1"]);
    let state = state(&repo);
    assert_eq!(state.operation, Operation::None);
    assert_eq!(state.markers, ["MERGE_MSG"]);

    let repo = fx(); // o07
    fs::write(
        git_path(&repo, "REBASE_HEAD"),
        format!("{}\n", id(&repo, "main")),
    )
    .unwrap();
    let state = self::state(&repo);
    assert_eq!(state.operation, Operation::None);
    assert_eq!(state.markers, ["REBASE_HEAD"]);
}

#[test]
fn am_and_bisect_are_notices() {
    let repo = fx(); // o01
    let mailbox = TempDir::new("gm109-am");
    let patch = repo
        .git(&["format-patch", "-1", "topic~1", "--stdout"])
        .stdout;
    fs::write(mailbox.0.join("o01.mbox"), patch).unwrap();
    stop(
        &repo,
        &[],
        &["am", "-3", &mailbox.0.join("o01.mbox").to_string_lossy()],
    );
    let state = state(&repo);
    assert_eq!(
        state.operation,
        Operation::Am {
            step: Some(Step {
                number: 1,
                total: 1
            })
        }
    );
    assert_eq!(state.notice_only, Some(Notice::Am));
    assert_eq!(codes(&state), [("a.txt", ConflictCode::UU)]);

    let repo = fx(); // o02
    repo.git(&["bisect", "start", "main", "main~4"]);
    let state = self::state(&repo);
    assert_eq!(state.operation, Operation::Bisect);
    assert!(state.bisect && state.notice_only == Some(Notice::Bisect));

    // Bisect is also a flag next to another operation.
    let repo = start_merge();
    fs::write(git_path(&repo, "BISECT_LOG"), "git bisect start\n").unwrap();
    let state = self::state(&repo);
    assert!(matches!(state.operation, Operation::Merge { .. }) && state.bisect);
}

#[test]
fn linked_worktrees_each_report_their_own_operation() {
    // o03, o04, in a folder whose name has spaces and non-ASCII characters.
    let repo = start_merge();
    let folder = TempDir::new("gm109-wt");
    let rebasing = folder.0.join("arbre é 空 1");
    let clean = folder.0.join("arbre é 空 2");
    repo.git(&[
        "worktree",
        "add",
        "--quiet",
        &rebasing.to_string_lossy(),
        "topic",
    ]);
    repo.git(&[
        "worktree",
        "add",
        "--quiet",
        "--detach",
        &clean.to_string_lossy(),
        "main~1",
    ]);
    run_in(&rebasing, &[], &["rebase", "main"]);

    assert!(
        rebasing.join(".git").is_file(),
        ".git of a linked worktree is a file"
    );
    assert!(matches!(state(&repo).operation, Operation::Merge { .. }));
    let linked = crate::repository_status(&rebasing).unwrap();
    assert_eq!(
        rebase(&linked.operation).branch.as_deref(),
        Some("refs/heads/topic")
    );
    assert!(
        !crate::regression_tests::merging(&linked),
        "the main worktree's MERGE_HEAD is not this worktree's"
    );
    assert_eq!(codes(&linked.operation), [("a.txt", ConflictCode::UU)]);
    let other = crate::repository_status(&clean).unwrap();
    assert_eq!(other.operation, OperationState::default());

    let paths = Paths::read(&rebasing).unwrap();
    let git_dir = paths.get("rebase-merge").parent().unwrap();
    assert!(
        git_dir.parent().unwrap().ends_with("worktrees"),
        "{}",
        git_dir.display()
    );
    assert_ne!(paths.get("MERGE_HEAD"), git_path(&repo, "MERGE_HEAD"));
}

#[test]
fn index_lock_is_reported_and_left_alone() {
    let repo = start_merge(); // o05
    let lock = Paths::read(&repo.path).unwrap().index_lock();
    fs::write(&lock, "").unwrap();
    let state = super::detect(&repo.path, Vec::new()).unwrap();
    assert!(state.index_locked && state.markers.contains(&"index.lock"));
    assert!(matches!(state.operation, Operation::Merge { .. }));
    assert!(lock.exists(), "never removed");
    fs::remove_file(lock).unwrap();
}

#[test]
fn contradictory_markers_are_ambiguous() {
    let repo = start_merge(); // o06
    fs::write(
        git_path(&repo, "CHERRY_PICK_HEAD"),
        format!("{}\n", id(&repo, "topic~1")),
    )
    .unwrap();
    assert!(is_ambiguous(&state(&repo)));

    let repo = start_edit_stop(); // o12: a cherry-pick started by hand at an edit stop
    stop(&repo, &[], &["cherry-pick", "main~1"]);
    assert!(is_ambiguous(&state(&repo)));

    let repo = start_edit_stop(); // o13: a merge started by hand at an edit stop
    repo.commit_file("a.txt", "l1\nl2\nedit3\nl4\nl5\n", "edit stop: a3");
    stop(&repo, &[], &["merge", "main"]);
    let status = status(&repo);
    assert!(is_ambiguous(&status.operation) && crate::regression_tests::merging(&status));

    let repo = start_rebase_m(); // both rebase backends
    fs::create_dir(git_path(&repo, "rebase-apply")).unwrap();
    assert!(is_ambiguous(&state(&repo)));

    let repo = start_rebase_m(); // a sequence next to a rebase
    fs::create_dir(git_path(&repo, "sequencer")).unwrap();
    fs::write(
        git_path(&repo, "sequencer").join("todo"),
        "pick 1234567 x\n",
    )
    .unwrap();
    assert!(is_ambiguous(&state(&repo)));
}

#[test]
fn malformed_state_files_are_unknown_never_none() {
    let repo = start_merge();
    let merge_head = git_path(&repo, "MERGE_HEAD");
    let blob = repo.text(&["hash-object", "-w", "b.txt"]);
    let zeros = "0".repeat(id(&repo, "HEAD").len());
    let too_large = "a".repeat(LIST as usize + 1);
    for content in ["not-an-oid\n", "", &zeros, &blob, &too_large] {
        fs::write(&merge_head, content).unwrap();
        let status = status(&repo);
        assert!(
            is_unknown(&status.operation),
            "{:?}: {:?}",
            &content[..content.len().min(12)],
            status.operation
        );
        assert!(crate::regression_tests::merging(&status));
        assert!(refusal(&repo).contains("A merge is in progress"));
    }
    fs::remove_file(&merge_head).unwrap();
    fs::create_dir(&merge_head).unwrap();
    assert!(is_unknown(&state(&repo)));
    assert!(refusal(&repo).contains("A merge is in progress"));

    let repo = start_rebase_m(); // o08
    fs::remove_file(git_path(&repo, "rebase-merge").join("head-name")).unwrap();
    assert!(is_unknown(&state(&repo)));
    assert!(refusal(&repo).contains("A rebase is in progress"));

    let repo = start_rebase_m(); // a progress Git did not write sensibly is left out, the rebase stays
    fs::write(git_path(&repo, "rebase-merge").join("msgnum"), "two\n").unwrap();
    assert_eq!(rebase(&state(&repo)).step, None);

    let repo = start_pick_seq(); // o10
    repo.write("a.txt", AR);
    repo.git(&["add", "a.txt"]);
    repo.git(&["commit", "--quiet", "--no-edit"]);
    fs::write(git_path(&repo, "sequencer").join("todo"), "garbage\n").unwrap();
    assert!(is_unknown(&state(&repo)));
    assert!(refusal(&repo).contains("A cherry-pick or revert sequence is in progress"));
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_marker_is_not_followed() {
    let repo = start_merge();
    let merge_head = git_path(&repo, "MERGE_HEAD");
    let target = repo.path.join("elsewhere");
    fs::rename(&merge_head, &target).unwrap();
    std::os::unix::fs::symlink(&target, &merge_head).unwrap();
    assert!(is_unknown(&state(&repo)));
    // Dangling: `Path::exists` (used before GM-109) said no merge; the marker is still there, so it still refuses.
    fs::remove_file(&target).unwrap();
    let status = status(&repo);
    assert!(is_unknown(&status.operation) && crate::regression_tests::merging(&status));
    assert!(refusal(&repo).contains("A merge is in progress"));
}

#[test]
fn sha256_repositories_use_64_character_ids() {
    let repo = TempRepo::new();
    fs::remove_dir_all(repo.path.join(".git")).unwrap();
    repo.git(&["init", "--quiet", "-b", "main", "--object-format=sha256"]);
    for (key, value) in [
        ("user.name", "GitMiro Test"),
        ("user.email", "gitmiro-test@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.autocrlf", "false"),
    ] {
        repo.git(&["config", key, value]);
    }
    repo.commit_file("a.txt", "base\n", "base");
    repo.git(&["switch", "--quiet", "-c", "side"]);
    repo.commit_file("a.txt", "side\n", "side");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit_file("a.txt", "main\n", "main");
    stop(&repo, &[], &["merge", "side"]);
    let state = state(&repo);
    let Operation::Merge { heads, .. } = &state.operation else {
        panic!("{state:?}");
    };
    assert_eq!(heads, &[commit(&repo, "side", "side")]);
    assert_eq!(heads[0].id.len(), 64);
    assert_eq!(
        state.conflicts[0].stage3.as_ref().unwrap().id,
        id(&repo, ":3:a.txt")
    );

    repo.git(&["merge", "--abort"]);
    repo.git(&["switch", "--quiet", "side"]);
    stop(&repo, &[], &["rebase", "main"]);
    let state = self::state(&repo);
    assert_eq!(rebase(&state).onto, commit(&repo, "main", "main"));
    assert_eq!(
        rebase(&state).current,
        Some(commit(&repo, "REBASE_HEAD", "side"))
    );
}

#[test]
fn files_changing_while_read_are_unknown() {
    let mut reads = 0;
    let changing = stable_read(|| {
        reads += 1;
        Raw::from([("MERGE_HEAD".to_owned(), Ok(Entry::File(vec![reads])))])
    });
    assert_eq!(changing, None);
    let mut reads = 0;
    let settles = stable_read(|| {
        reads += 1;
        Raw::from([("MERGE_HEAD".to_owned(), Ok(Entry::File(vec![reads.min(2)])))])
    });
    assert_eq!(
        settles,
        Some(Raw::from([(
            "MERGE_HEAD".to_owned(),
            Ok(Entry::File(vec![2]))
        )]))
    );
    // A rebase directory whose files vanished between two reads is incomplete, not "none".
    let vanished = Raw::from([("rebase-merge".to_owned(), Ok(Entry::Dir))]);
    let repo = fx();
    assert!(classify(&repo.path, &vanished, false).is_err());
}

/// A merge that leaves every conflict code, a binary file, an executable bit, a gitlink and a path with spaces and
/// non-ASCII characters (rename/rename gives DD, AU and UA).
fn every_conflict_code() -> TempRepo {
    let repo = TempRepo::new();
    let body = (1..=20).map(|n| format!("line {n}\n")).collect::<String>();
    fs::create_dir(repo.path.join("dir é")).unwrap();
    for (name, content) in [
        ("ren.txt", body.as_str()),
        ("uu.txt", "base\n"),
        ("ud.txt", "base\n"),
        ("du.txt", "base\n"),
        ("x.sh", "base\n"),
        ("dir é/file 空 x.txt", "base\n"),
    ] {
        repo.write(name, content);
    }
    fs::write(repo.path.join("bin.dat"), b"bin\0base").unwrap();
    fs::create_dir(repo.path.join("sub")).unwrap(); // an uninitialized submodule
    repo.git(&["add", "-A"]);
    let gitlink = |id: char| format!("160000,{},sub", id.to_string().repeat(40));
    repo.git(&["update-index", "--add", "--cacheinfo", &gitlink('1')]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    let side = |branch: &str, rename: &str, deleted: &str, modified: &str, gitlink_id: char| {
        repo.git(&["mv", "ren.txt", rename]);
        repo.git(&["rm", "--quiet", deleted]);
        for name in ["uu.txt", modified, "aa.txt", "x.sh", "dir é/file 空 x.txt"] {
            repo.write(name, &format!("{branch}\n"));
        }
        fs::write(repo.path.join("bin.dat"), format!("bin\0{branch}")).unwrap();
        repo.git(&[
            "add",
            "--",
            "uu.txt",
            modified,
            "aa.txt",
            "x.sh",
            "dir é/file 空 x.txt",
            "bin.dat",
        ]);
        repo.git(&["update-index", "--add", "--cacheinfo", &gitlink(gitlink_id)]);
        if branch == "side" {
            // The file too, not only the index: with core.fileMode (Unix) the switch back would see a mode change.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let executable = fs::Permissions::from_mode(0o755);
                fs::set_permissions(repo.path.join("x.sh"), executable).unwrap();
            }
            repo.git(&["update-index", "--chmod=+x", "x.sh"]);
        }
        repo.git(&["commit", "--quiet", "-m", branch]);
    };
    repo.git(&["switch", "--quiet", "-c", "side"]);
    side("side", "them.txt", "ud.txt", "du.txt", '2');
    repo.git(&["switch", "--quiet", "main"]);
    side("main", "us.txt", "du.txt", "ud.txt", '3');
    stop(&repo, &[], &["merge", "side"]);
    repo
}

#[test]
fn every_conflict_code_with_its_stages() {
    let repo = every_conflict_code();
    let state = state(&repo);
    assert!(matches!(state.operation, Operation::Merge { .. }));
    let expected = [
        ("aa.txt", ConflictCode::AA),
        ("bin.dat", ConflictCode::UU),
        ("dir é/file 空 x.txt", ConflictCode::UU),
        ("du.txt", ConflictCode::DU),
        ("ren.txt", ConflictCode::DD),
        ("sub", ConflictCode::UU),
        ("them.txt", ConflictCode::UA),
        ("ud.txt", ConflictCode::UD),
        ("us.txt", ConflictCode::AU),
        ("uu.txt", ConflictCode::UU),
        ("x.sh", ConflictCode::UU),
    ];
    assert_eq!(codes(&state), expected);
    for conflict in &state.conflicts {
        let present = [&conflict.stage1, &conflict.stage2, &conflict.stage3].map(Option::is_some);
        let expected = match conflict.code {
            ConflictCode::DD => [true, false, false],
            ConflictCode::AU => [false, true, false],
            ConflictCode::UD => [true, true, false],
            ConflictCode::UA => [false, false, true],
            ConflictCode::DU => [true, false, true],
            ConflictCode::AA => [false, true, true],
            ConflictCode::UU => [true, true, true],
        };
        assert_eq!(present, expected, "{}", conflict.path);
        for (number, stage) in [
            (1, &conflict.stage1),
            (2, &conflict.stage2),
            (3, &conflict.stage3),
        ] {
            if let Some(stage) = stage {
                assert_eq!(
                    stage.id,
                    id(&repo, &format!(":{number}:{}", conflict.path)),
                    "{}",
                    conflict.path
                );
            }
        }
        assert_eq!(conflict.path_bytes, conflict.path.as_bytes());
    }
    let mode = |path: &str, stage: fn(&Conflict) -> &Option<IndexStage>| {
        let conflict = state.conflicts.iter().find(|c| c.path == path).unwrap();
        stage(conflict).as_ref().unwrap().mode.clone()
    };
    assert_eq!(mode("x.sh", |c| &c.stage2), "100644");
    assert_eq!(mode("x.sh", |c| &c.stage3), "100755");
    assert_eq!(mode("sub", |c| &c.stage1), "160000");
    assert_eq!(mode("sub", |c| &c.stage3), "160000");

    // The index read used when the status output was cut gives the same conflicts.
    assert_eq!(unmerged(&repo.path).unwrap(), state.conflicts);

    // Partial resolution: only the staged path leaves the list.
    repo.git(&["add", "uu.txt"]);
    let after = self::state(&repo);
    assert_eq!(after.conflicts.len(), expected.len() - 1);
    assert!(
        after
            .conflicts
            .iter()
            .all(|conflict| conflict.path != "uu.txt")
    );
}

#[cfg(unix)]
#[test]
fn a_non_utf8_conflicted_path_keeps_its_bytes() {
    let repo = TempRepo::new();
    let name = <std::ffi::OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(b"caf\xe9.txt");
    if !crate::test_dirs::write_non_utf8(&repo.path.join(name), "base\n") {
        return;
    }
    repo.git(&["add", "-A"]);
    repo.git(&["commit", "--quiet", "-m", "base"]);
    repo.git(&["switch", "--quiet", "-c", "side"]);
    crate::test_dirs::write_non_utf8(&repo.path.join(name), "side\n");
    repo.git(&["commit", "--quiet", "-am", "side"]);
    repo.git(&["switch", "--quiet", "main"]);
    crate::test_dirs::write_non_utf8(&repo.path.join(name), "main\n");
    repo.git(&["commit", "--quiet", "-am", "main"]);
    stop(&repo, &[], &["merge", "side"]);
    let state = state(&repo);
    assert_eq!(state.conflicts[0].path_bytes, b"caf\xe9.txt");
    assert_eq!(state.conflicts[0].path, "caf\\xE9.txt");
    assert_eq!(unmerged(&repo.path).unwrap(), state.conflicts);
}

/// Every file of the fixture, Git directory included, with its bytes (read without Git).
fn files(repo: &TempRepo) -> BTreeMap<PathBuf, Vec<u8>> {
    fn walk(dir: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, files);
            } else {
                files.insert(path.clone(), fs::read(&path).unwrap());
            }
        }
    }
    let mut files = BTreeMap::new();
    walk(&repo.path, &mut files);
    files
}

#[test]
fn detection_writes_nothing() {
    for repo in [
        start_merge(),
        start_rebase_m(),
        start_pick_seq(),
        every_conflict_code(),
    ] {
        // `git status` may refresh the index: read the conflicts before the snapshot.
        let conflicts = state(&repo).conflicts;
        let before = files(&repo);
        let detected = super::detect(&repo.path, conflicts).unwrap();
        super::markers(&repo.path).unwrap();
        assert!(!matches!(
            detected.operation,
            Operation::None | Operation::Unknown { .. }
        ));
        assert!(files(&repo) == before, "detection changed a file");
    }
}

#[test]
fn branch_refusal_covers_every_operation() {
    let reverting = fx();
    stop(
        &reverting,
        &[],
        &["revert", "--no-edit", "main", "main~3", "main~2"],
    );
    let bisecting = fx();
    bisecting.git(&["bisect", "start", "main", "main~4"]);
    for (repo, message) in [
        (start_merge(), "A merge is in progress"),
        (start_rebase_m(), "A rebase is in progress"),
        (start_edit_stop(), "A rebase is in progress"),
        (reverting, "A revert is in progress"),
        (bisecting, "A bisect is in progress"),
    ] {
        let error = refusal(&repo);
        assert!(error.contains(message), "{message}: {error}");
    }
    let repo = fx(); // am
    fs::create_dir(git_path(&repo, "rebase-apply")).unwrap();
    fs::write(git_path(&repo, "rebase-apply").join("applying"), "").unwrap();
    assert!(refusal(&repo).contains("A rebase or git am is in progress"));
    let repo = fx(); // conflicts only
    stop(&repo, &[], &["cherry-pick", "-n", "topic~1"]);
    assert!(refusal(&repo).contains("unresolved conflicts"));
}

/// Not a check: records the Git processes the detection starts (in the trace file) and its mean duration (stderr), for
/// docs/gm109-operation-detection.md. Run alone with
/// `GIT_TRACE=<absolute file> cargo test operation::tests::trace_git_calls -- --ignored --exact --nocapture`.
#[test]
#[ignore]
fn trace_git_calls() {
    let trace = std::env::var_os("GIT_TRACE").expect("GIT_TRACE=<absolute file>");
    let mark = |label: &str| {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().append(true).open(&trace).unwrap();
        writeln!(file, "=== {label}").unwrap();
    };
    let clean = fx();
    let merge = start_merge();
    let rebase = start_rebase_m();
    let picks = start_pick_seq();
    for (label, repo) in [
        ("clean", &clean),
        ("merge", &merge),
        ("rebase", &rebase),
        ("cherry-pick sequence", &picks),
    ] {
        mark(&format!("{label}: repository_status"));
        status(repo);
        let time = |run: &dyn Fn()| {
            let started = std::time::Instant::now();
            for _ in 0..20 {
                run();
            }
            started.elapsed().as_secs_f64() * 1000.0 / 20.0
        };
        let conflicts = state(repo).conflicts;
        eprintln!(
            "{label}: repository_status {:.1} ms, detect {:.1} ms, Paths::read {:.1} ms (mean of 20)",
            time(&|| drop(status(repo))),
            time(&|| drop(super::detect(&repo.path, conflicts.clone()).unwrap())),
            time(&|| drop(Paths::read(&repo.path).unwrap())),
        );
        mark(&format!("{label}: branches::read + refusal"));
        let _ = crate::branches::refusal(&repo.path, &crate::branches::read(&repo.path).unwrap());
        mark("end");
    }
}

#[test]
fn cached_state_paths_follow_a_recreated_worktree() {
    // GM-110 review finding 3: paths are resolved once per worktree, again when its `.git` changes.
    let first = fx();
    let second = fx();
    // A commit only the second repository has: the MERGE_HEAD read at the end tells the two apart.
    second.git(&["switch", "--quiet", "topic"]);
    second.commit_file("only.txt", "second\n", "second only");
    second.git(&["switch", "--quiet", "main"]);
    assert_ne!(id(&first, "topic"), id(&second, "topic"));
    let folder = TempDir::new("gm110-paths");
    let linked = folder.0.join("wt");
    let linked_text = linked.to_string_lossy().into_owned();
    first.git(&[
        "worktree",
        "add",
        "--quiet",
        "--detach",
        &linked_text,
        "main",
    ]);
    let before = Paths::read(&linked).unwrap();
    assert_eq!(
        Paths::read(&linked).unwrap(),
        before,
        "served from the cache"
    );
    first.git(&["worktree", "remove", "--force", &linked_text]);
    second.git(&[
        "worktree",
        "add",
        "--quiet",
        "--detach",
        &linked_text,
        "main",
    ]);
    let after = Paths::read(&linked).unwrap();
    assert_ne!(after, before);
    // Git writes the worktree's `gitdir:` as a real path, so an 8.3 TEMP (C:\Users\RUNNER~1 on the Windows runner)
    // comes back in its long form: compare the existing folders by identity, not by spelling.
    let admin = after.get("MERGE_HEAD").parent().unwrap();
    let real = |path: &Path| fs::canonicalize(path).unwrap();
    assert!(
        real(admin).starts_with(real(&second.path.join(".git")))
            && !real(admin).starts_with(real(&first.path.join(".git"))),
        "MERGE_HEAD {} (real {}), expected under {} (real {}), not under {} (real {})",
        after.get("MERGE_HEAD").display(),
        real(admin).display(),
        second.path.display(),
        real(&second.path).display(),
        first.path.display(),
        real(&first.path).display(),
    );
    // The detector reads the recreated worktree's own markers.
    run_in(&linked, &[], &["merge", "topic"]);
    let merging = Paths::read(&linked).unwrap();
    assert!(merging.merging());
    assert_eq!(
        fs::read_to_string(merging.get("MERGE_HEAD"))
            .unwrap()
            .trim(),
        id(&second, "topic")
    );
}
