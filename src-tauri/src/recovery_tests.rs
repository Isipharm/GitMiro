//! GM-110: Continue, Skip and Abort on throwaway repositories. States are produced by Git itself; the probe ids in
//! the comments are those of `docs/gm110/probe-actions.sh` (g..) and `docs/gm108/probe-ops.sh`.
use super::*;
use crate::regression_tests::TempRepo;
use crate::stash::tests::nested;
use crate::test_dirs::TempDir;
use std::process::Output;

const AT: &str = "l1\nl2\ntopic3\nl4\nl5\n";
const AR: &str = "l1\nl2\nresolved3\nl4\nl5\n";

/// Runs Git in `dir` with a neutral editor and `env`, without requiring success (a conflict stops with an error).
fn run_in(dir: &Path, env: &[(&str, &str)], args: &[&str]) -> Output {
    let mut command = crate::git_command();
    command.arg("-C").arg(dir).args(args).env("GIT_EDITOR", ":");
    for (key, value) in env {
        command.env(key, value);
    }
    command.output().unwrap()
}

fn stop(repo: &TempRepo, env: &[(&str, &str)], args: &[&str]) {
    run_in(&repo.path, env, args);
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

/// Stops on T2 (a.txt), 2/3; T3 adds y.txt.
fn start_rebase_m() -> TempRepo {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--merge", "main"]);
    repo
}

/// Stops after T1 (edit), onto side; HEAD is the rewritten T1.
fn start_edit_stop(sequence_editor: &str) -> TempRepo {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    stop(
        &repo,
        &[("GIT_SEQUENCE_EDITOR", sequence_editor)],
        &["rebase", "-i", "side"],
    );
    repo
}

const EDIT_FIRST: &str = "sed -i -e 1s/^pick/edit/";

/// T1 applies, T2 stops on a.txt, T3 is left.
fn start_pick_seq() -> TempRepo {
    let repo = fx();
    stop(&repo, &[], &["cherry-pick", "main..topic"]);
    repo
}

fn resolve(repo: &TempRepo) {
    repo.write("a.txt", AR);
    repo.git(&["add", "a.txt"]);
}

fn head(repo: &TempRepo) -> String {
    repo.text(&["rev-parse", "HEAD"])
}

fn subject(repo: &TempRepo, revision: &str) -> String {
    repo.text(&["log", "-1", "--format=%s", revision])
}

/// Every file of the repository folder, `.git` included.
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

fn prep(repo: &TempRepo, action: Action) -> (Preparation, Option<Pending>) {
    let mut pending = None;
    let preparation = prepare(&repo.path, action, &mut pending).unwrap();
    assert_eq!(preparation.token.is_some(), pending.is_some());
    (preparation, pending)
}

fn codes(preparation: &Preparation) -> Vec<RefusalCode> {
    preparation
        .refusals
        .iter()
        .map(|refusal| refusal.code)
        .collect()
}

fn effects(preparation: &Preparation) -> Vec<(&str, EffectKind)> {
    preparation
        .effects
        .iter()
        .map(|effect| (effect.path.as_str(), effect.effect))
        .collect()
}

/// Prepares and checks that `code` refuses the action, without a token and without writing anything.
pub(crate) fn refused_with(repo: &TempRepo, action: Action, code: RefusalCode) -> Preparation {
    let before = files(repo);
    let (preparation, pending) = prep(repo, action);
    assert!(
        pending.is_none(),
        "{action:?} should be refused: {preparation:?}"
    );
    assert!(
        codes(&preparation).contains(&code),
        "{:?}",
        preparation.refusals
    );
    assert!(preparation.level.is_none());
    assert_eq!(files(repo), before, "a preparation writes nothing");
    preparation
}

fn ready(repo: &TempRepo, action: Action) -> (Preparation, Option<Pending>) {
    let before = files(repo);
    let (preparation, pending) = prep(repo, action);
    assert!(
        preparation.refusals.is_empty(),
        "{action:?}: {:?}",
        preparation.refusals
    );
    assert_eq!(files(repo), before, "a preparation writes nothing");
    (preparation, pending)
}

fn run_action(
    repo: &TempRepo,
    action: Action,
    message: Option<&str>,
    timeout: Duration,
) -> Outcome {
    let (preparation, mut pending) = ready(repo, action);
    let token = preparation.token.unwrap();
    confirm(&repo.path, action, &token, message, &mut pending, timeout)
}

pub(crate) fn act(repo: &TempRepo, action: Action) -> Outcome {
    run_action(repo, action, None, action.timeout())
}

/// Confirms an already prepared action and checks it was refused without writing anything.
fn confirm_refused(
    repo: &TempRepo,
    action: Action,
    token: &str,
    pending: &mut Option<Pending>,
) -> RefusalCode {
    let before = files(repo);
    let outcome = confirm(&repo.path, action, token, None, pending, action.timeout());
    assert_eq!(outcome.kind, OutcomeKind::Refused, "{outcome:?}");
    assert!(outcome.command.is_none() && outcome.exit_code.is_none());
    assert_eq!(files(repo), before, "a refused confirmation writes nothing");
    outcome.refusal.unwrap().code
}

fn operation(repo: &TempRepo) -> OperationState {
    crate::repository_status(&repo.path).unwrap().operation
}

pub(crate) fn hook(repo: &TempRepo, name: &str, script: &str) {
    let path = repo.path.join(".git/hooks").join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Matrix
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn the_status_lists_the_actions_the_matrix_offers() {
    let actions = |repo: &TempRepo| {
        crate::repository_status(&repo.path)
            .unwrap()
            .operation_actions
    };
    assert!(actions(&fx()).is_empty());
    assert_eq!(actions(&start_merge()), [Action::Continue, Action::Abort]);
    assert_eq!(
        actions(&start_rebase_m()),
        [Action::Continue, Action::Skip, Action::Abort]
    );
    assert_eq!(
        actions(&start_pick_seq()),
        [Action::Continue, Action::Skip, Action::Abort]
    );

    // B2 (g10, g13): a --no-commit sequence is a notice only.
    let no_commit = fx();
    stop(&no_commit, &[], &["cherry-pick", "-n", "main..topic"]);
    assert!(actions(&no_commit).is_empty());
    for action in [Action::Continue, Action::Skip, Action::Abort] {
        refused_with(&no_commit, action, RefusalCode::NoCommitSequence);
    }

    // g15, g16, A12: a commit made by hand inside a sequence.
    let manual = start_pick_seq();
    resolve(&manual);
    manual.git(&["commit", "--quiet", "-m", "by hand"]);
    assert_eq!(actions(&manual), [Action::Continue]);
    refused_with(&manual, Action::Skip, RefusalCode::NotOffered);
    refused_with(&manual, Action::Abort, RefusalCode::ManualCommitInSequence);

    refused_with(&fx(), Action::Abort, RefusalCode::NoOperation);
    refused_with(&start_merge(), Action::Skip, RefusalCode::NotOffered);
}

#[test]
fn rebase_r_merge_steps_and_ambiguous_states_stay_notices() {
    // A13 (g20 to g22 work on every version, but the collisions of a merge step are not computed). GM-109 o11.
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
    assert_eq!(operation(&repo).notice_only, Some(Notice::RebaseMergeStep));
    for action in [Action::Continue, Action::Skip, Action::Abort] {
        refused_with(&repo, action, RefusalCode::RebaseMergeStep);
    }
    let ambiguous = start_merge();
    fs::create_dir(ambiguous.path.join(".git/rebase-merge")).unwrap();
    refused_with(&ambiguous, Action::Abort, RefusalCode::Unknown);
}

// ---------------------------------------------------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn merge_continue_commits_the_resolution() {
    let repo = start_merge();
    refused_with(&repo, Action::Continue, RefusalCode::UnresolvedConflicts);
    resolve(&repo);
    let before = head(&repo);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(preparation.level, Some(Level::Standard));
    assert!(preparation.message_editable);
    assert!(
        preparation
            .message
            .as_deref()
            .unwrap()
            .starts_with("Merge branch 'topic'")
    );
    assert_eq!(preparation.command.as_deref(), Some("git merge --continue"));
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(outcome.exit_code, Some(0));
    assert_eq!(repo.text(&["rev-parse", "HEAD^1"]), before);
    assert_eq!(
        repo.text(&["rev-parse", "HEAD^2"]),
        repo.text(&["rev-parse", "topic"])
    );
    assert_eq!(operation(&repo).operation, Operation::None);
    let differences = outcome.differences.unwrap();
    assert!(differences.head && differences.refs == ["refs/heads/main"]);
}

#[test]
fn merge_continue_uses_a_checked_message() {
    let repo = start_merge();
    resolve(&repo);
    for bad in ["", " \n\n", "a\0b"] {
        let (preparation, mut pending) = ready(&repo, Action::Continue);
        let outcome = confirm(
            &repo.path,
            Action::Continue,
            preparation.token.as_deref().unwrap(),
            Some(bad),
            &mut pending,
            GIT_COMMIT_TIMEOUT,
        );
        assert_eq!(outcome.refusal.unwrap().code, RefusalCode::InvalidMessage);
    }
    let outcome = run_action(
        &repo,
        Action::Continue,
        Some("Merge topic by GitMiro\n"),
        GIT_COMMIT_TIMEOUT,
    );
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert!(outcome.details.contains(&Detail::MessageWritten));
    assert_eq!(subject(&repo, "HEAD"), "Merge topic by GitMiro");

    // Abort takes no message.
    let repo = start_merge();
    let (preparation, mut pending) = ready(&repo, Action::Abort);
    let outcome = confirm(
        &repo.path,
        Action::Abort,
        &preparation.token.unwrap(),
        Some("x"),
        &mut pending,
        GIT_TIMEOUT,
    );
    assert_eq!(outcome.refusal.unwrap().code, RefusalCode::InvalidMessage);
    assert!(matches!(
        operation(&repo).operation,
        Operation::Merge { .. }
    ));
}

#[test]
fn merge_abort_lists_what_it_discards() {
    let repo = start_merge();
    let before = head(&repo);
    repo.write("b.txt", "staged\n");
    repo.git(&["add", "b.txt"]);
    repo.write("z.txt", "unstaged\n");
    let (preparation, _) = ready(&repo, Action::Abort);
    assert_eq!(preparation.level, Some(Level::Reinforced));
    let mut listed = effects(&preparation);
    listed.sort_by_key(|(path, _)| *path);
    assert_eq!(
        listed,
        [
            ("a.txt", EffectKind::Discarded),
            ("b.txt", EffectKind::Discarded)
        ]
    );
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(head(&repo), before);
    assert_eq!(
        fs::read_to_string(repo.path.join("b.txt")).unwrap(),
        "b1\n",
        "listed as discarded"
    );
    assert_eq!(
        fs::read_to_string(repo.path.join("z.txt")).unwrap(),
        "unstaged\n",
        "reset --merge keeps it"
    );

    // am24: a path staged then changed again makes Git refuse; GitMiro refuses first.
    let repo = start_merge();
    repo.write("b.txt", "staged\n");
    repo.git(&["add", "b.txt"]);
    repo.write("b.txt", "changed again\n");
    refused_with(&repo, Action::Abort, RefusalCode::StagedAndModified);
}

// ---------------------------------------------------------------------------------------------------------------------
// Confirmation: token, repository, snapshot
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn tokens_are_single_use_and_bound_to_their_repository_and_action() {
    let repo = start_merge();
    resolve(&repo);
    let (preparation, mut pending) = ready(&repo, Action::Continue);
    let token = preparation.token.unwrap();

    assert_eq!(
        confirm_refused(&repo, Action::Continue, "forged", &mut pending),
        RefusalCode::TokenUnknown
    );
    assert!(
        pending.is_some(),
        "an unknown token does not consume the preparation"
    );
    let other = start_merge();
    resolve(&other);
    assert_eq!(
        confirm_refused(&other, Action::Continue, &token, &mut pending),
        RefusalCode::TokenUnknown
    );
    assert!(
        pending.is_some(),
        "another repository does not consume it either"
    );
    assert_eq!(
        confirm_refused(&repo, Action::Abort, &token, &mut pending),
        RefusalCode::ActionMismatch
    );
    assert!(
        pending.is_none(),
        "a matching token is consumed whatever happens next"
    );
    assert_eq!(
        confirm_refused(&repo, Action::Continue, &token, &mut pending),
        RefusalCode::TokenUnknown
    );

    // A new preparation replaces the previous one; concurrent confirmations are serialized by the mutation lock,
    // so the second one finds the token used.
    let (first, mut pending) = ready(&repo, Action::Continue);
    let mut slot = pending.take();
    let second = prepare(&repo.path, Action::Continue, &mut slot).unwrap();
    assert_ne!(first.token, second.token);
    assert_eq!(
        confirm_refused(
            &repo,
            Action::Continue,
            first.token.as_deref().unwrap(),
            &mut slot
        ),
        RefusalCode::TokenUnknown
    );
    let token = second.token.unwrap();
    let outcome = confirm(
        &repo.path,
        Action::Continue,
        &token,
        None,
        &mut slot,
        GIT_COMMIT_TIMEOUT,
    );
    assert_eq!(outcome.kind, OutcomeKind::Completed);
    let again = confirm(
        &repo.path,
        Action::Continue,
        &token,
        None,
        &mut slot,
        GIT_COMMIT_TIMEOUT,
    );
    assert_eq!(again.refusal.unwrap().code, RefusalCode::TokenUnknown);
}

#[test]
fn any_relevant_change_after_the_preparation_refuses_the_confirmation() {
    type Change = fn(&TempRepo);
    let changes: [(&str, Change); 8] = [
        ("worktree content, same status line", |repo| {
            repo.write("b.txt", "b3\n")
        }),
        ("index", |repo| {
            repo.git(&["add", "b.txt"]);
        }),
        ("resolution content", |repo| {
            repo.write("a.txt", "other resolution\n");
            repo.git(&["add", "a.txt"]);
        }),
        ("a ref", |repo| {
            repo.git(&["branch", "extra"]);
        }),
        ("MERGE_MSG", |repo| {
            fs::write(repo.path.join(".git/MERGE_MSG"), "edited\n").unwrap()
        }),
        ("configuration", |repo| {
            repo.git(&["config", "core.hooksPath", "elsewhere"]);
        }),
        ("untracked file", |repo| repo.write("n.txt", "n\n")),
        ("operation replaced", |repo| {
            repo.git(&["merge", "--abort"]);
            repo.git(&["merge", "--quiet", "--no-commit", "--no-ff", "side"]);
        }),
    ];
    for (what, change) in changes {
        let repo = start_merge();
        resolve(&repo);
        repo.write("b.txt", "b2\n");
        let (preparation, mut pending) = ready(&repo, Action::Continue);
        change(&repo);
        let code = confirm_refused(
            &repo,
            Action::Continue,
            preparation.token.as_deref().unwrap(),
            &mut pending,
        );
        assert_eq!(code, RefusalCode::Stale, "{what}");
    }

    // The operation is gone: the matrix refuses before the comparison.
    let repo = start_merge();
    let (preparation, mut pending) = ready(&repo, Action::Abort);
    repo.git(&["merge", "--abort"]);
    let code = confirm_refused(
        &repo,
        Action::Abort,
        &preparation.token.unwrap(),
        &mut pending,
    );
    assert_eq!(code, RefusalCode::NoOperation);

    // HEAD moved at an edit stop.
    let repo = start_edit_stop(EDIT_FIRST);
    let (preparation, mut pending) = ready(&repo, Action::Continue);
    repo.git(&["commit", "--quiet", "--allow-empty", "-m", "extra"]);
    let code = confirm_refused(
        &repo,
        Action::Continue,
        &preparation.token.unwrap(),
        &mut pending,
    );
    assert_eq!(code, RefusalCode::Stale);
}

#[test]
fn an_index_lock_is_refused_and_left_alone() {
    // g70 to g72
    let repo = start_merge();
    resolve(&repo);
    let (preparation, mut pending) = ready(&repo, Action::Continue);
    let lock = repo.path.join(".git/index.lock");
    fs::write(&lock, "").unwrap();
    let code = confirm_refused(
        &repo,
        Action::Continue,
        &preparation.token.unwrap(),
        &mut pending,
    );
    assert_eq!(code, RefusalCode::IndexLocked);
    refused_with(&repo, Action::Abort, RefusalCode::IndexLocked);
    assert!(lock.exists());
}

// ---------------------------------------------------------------------------------------------------------------------
// Rebase
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn rebase_continue_completes_and_rewrites_the_branch() {
    let repo = start_rebase_m();
    resolve(&repo);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert!(!preparation.message_editable);
    assert!(preparation.risks.contains(&Risk::LaterStepsMayBeDropped));
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(repo.text(&["symbolic-ref", "HEAD"]), "refs/heads/topic");
    assert_eq!(repo.text(&["rev-list", "--count", "main..topic"]), "3");
    assert!(
        outcome
            .differences
            .unwrap()
            .refs
            .contains(&"refs/heads/topic".to_owned())
    );
}

#[test]
fn rebase_continue_reaching_a_new_conflict_is_a_stop() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "a\n", "base a");
    repo.commit_file("b.txt", "b\n", "base b");
    repo.git(&["switch", "--quiet", "-c", "topic"]);
    repo.commit_file("a.txt", "topic a\n", "topic a");
    repo.commit_file("b.txt", "topic b\n", "topic b");
    repo.git(&["switch", "--quiet", "main"]);
    repo.write("a.txt", "main a\n");
    repo.write("b.txt", "main b\n");
    repo.git(&["commit", "--quiet", "-am", "main a and b"]);
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--merge", "main"]);
    repo.write("a.txt", "resolved a\n");
    repo.git(&["add", "a.txt"]);
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Stopped, "{outcome:?}");
    assert!(outcome.details.contains(&Detail::NewConflict));
    assert!(outcome.details.contains(&Detail::AdvancedPartially));
    assert_eq!(outcome.exit_code, Some(1));
    let state = outcome.after.unwrap().operation;
    assert_eq!(state.conflicts.len(), 1);
    assert_eq!(state.conflicts[0].path, "b.txt");
}

#[test]
fn rebase_continue_with_the_head_version_may_drop_the_commit() {
    // A5, ar03: the index equals HEAD after the resolution; Git drops the commit without a word.
    let repo = start_rebase_m();
    repo.git(&["checkout", "--ours", "a.txt"]);
    repo.git(&["add", "a.txt"]);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(preparation.level, Some(Level::Reinforced));
    assert!(
        preparation
            .risks
            .iter()
            .any(|risk| matches!(risk, Risk::CommitMayBeDropped { .. }))
    );
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(
        repo.text(&["rev-list", "--count", "main..topic"]),
        "2",
        "T2 dropped, as announced"
    );
}

#[test]
fn rebase_continue_protects_unstaged_and_staged_changes() {
    // g60: Git refuses with unstaged changes; GitMiro refuses first.
    let repo = start_rebase_m();
    resolve(&repo);
    repo.write("b.txt", "unstaged\n");
    refused_with(&repo, Action::Continue, RefusalCode::UnstagedChanges);

    // g61: a staged change outside the step's commit goes into that commit.
    let repo = start_rebase_m();
    resolve(&repo);
    repo.write("b.txt", "staged elsewhere\n");
    repo.git(&["add", "b.txt"]);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(
        effects(&preparation),
        [("b.txt", EffectKind::CommittedIntoStep)]
    );
    assert_eq!(preparation.level, Some(Level::Reinforced));
}

#[test]
fn rebase_skip_and_abort() {
    let repo = start_rebase_m();
    repo.write("b.txt", "staged\n");
    repo.git(&["add", "b.txt"]);
    repo.write("x.txt", "unstaged\n");
    let (preparation, _) = ready(&repo, Action::Skip);
    let mut listed = effects(&preparation);
    listed.sort_by_key(|(path, _)| *path);
    assert_eq!(
        listed,
        [
            ("a.txt", EffectKind::Discarded),
            ("b.txt", EffectKind::Discarded),
            ("x.txt", EffectKind::Discarded)
        ]
    );
    assert!(
        preparation
            .risks
            .iter()
            .any(|risk| matches!(risk, Risk::CommitSkipped { .. }))
    );
    let outcome = act(&repo, Action::Skip);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(repo.text(&["rev-list", "--count", "main..topic"]), "2");

    let repo = start_rebase_m();
    let topic = repo.text(&["rev-parse", "topic"]);
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(head(&repo), topic);
    assert_eq!(repo.text(&["symbolic-ref", "HEAD"]), "refs/heads/topic");
}

/// Issue #84: Git alone puts the version of the last commit over them.
#[test]
fn files_marked_assume_unchanged_stay_as_they_are() {
    for (start, action) in [
        (start_rebase_m as fn() -> TempRepo, Action::Skip),
        (start_rebase_m, Action::Abort),
        (start_pick_seq, Action::Abort),
    ] {
        let repo = start();
        repo.git(&["update-index", "--assume-unchanged", "b.txt"]);
        repo.write("b.txt", "mine\n");
        let outcome = act(&repo, action);
        assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
        assert_eq!(fs::read(repo.path.join("b.txt")).unwrap(), b"mine\n");
        let marks = repo.text(&["ls-files", "-v"]);
        assert!(marks.contains("h b.txt"), "{marks}");
    }
}

#[test]
fn apply_backend_continue_and_abort() {
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    stop(&repo, &[], &["rebase", "--apply", "main"]);
    let rebase = match operation(&repo).operation {
        Operation::Rebase(rebase) => rebase,
        other => panic!("{other:?}"),
    };
    assert_eq!(rebase.backend, Backend::Apply);
    repo.git(&["checkout", "--ours", "a.txt"]);
    repo.git(&["add", "a.txt"]);
    refused_with(&repo, Action::Continue, RefusalCode::NothingToContinue); // aa02
    resolve(&repo);
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");

    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    let topic = head(&repo);
    stop(&repo, &[], &["rebase", "--apply", "main"]);
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(head(&repo), topic);
}

#[test]
fn exec_instructions_refuse_continue_and_skip_but_not_abort() {
    // B7, g40 to g44: Continue and Skip would run the exec line.
    let repo =
        start_edit_stop("sed -i -e 1s/^pick/edit/ -e '$a exec echo witness >> exec-witness.txt'");
    let todo_path = repo.path.join(".git/rebase-merge/git-rebase-todo");
    let todo = fs::read(&todo_path).unwrap();
    assert!(String::from_utf8_lossy(&todo).contains("exec echo witness"));
    refused_with(&repo, Action::Continue, RefusalCode::ExecPending);
    refused_with(&repo, Action::Skip, RefusalCode::ExecPending);
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert!(
        !repo.path.join("exec-witness.txt").exists(),
        "g41: abort runs no exec line"
    );
}

#[test]
fn edit_stops_amend_only_the_commit_git_stopped_at() {
    // g32: a staged change at an edit stop is amended into the stopped commit.
    let repo = start_edit_stop(EDIT_FIRST);
    assert_eq!(
        crate::recovery::commit_refusal(&operation(&repo), true),
        None
    );
    repo.write("b.txt", "amended\n");
    repo.git(&["add", "b.txt"]);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(
        effects(&preparation),
        [("b.txt", EffectKind::AmendedIntoCommit)]
    );
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(
        repo.text(&["show", "side..topic~2", "--format=", "--name-only"]),
        "b.txt\nx.txt"
    );

    // B3, g33: once HEAD moved, an amend and a Continue with staged changes are refused.
    let repo = start_edit_stop(EDIT_FIRST);
    repo.git(&["commit", "--quiet", "--amend", "-m", "amended by hand"]);
    for amend in [true, false] {
        assert!(crate::recovery::commit_refusal(&operation(&repo), amend).is_some());
    }
    repo.write("b.txt", "staged\n");
    repo.git(&["add", "b.txt"]);
    refused_with(
        &repo,
        Action::Continue,
        RefusalCode::EditHeadMovedWithStagedChanges,
    );
    assert!(
        crate::regression_tests::commit_changes(&repo.path, "again", true, None, false).is_err()
    );

    // A8: no commit at a conflict stop of a rebase.
    let repo = start_rebase_m();
    resolve(&repo);
    let error = crate::regression_tests::commit_changes(&repo.path, "by hand", false, None, false)
        .err()
        .unwrap();
    assert!(error.contains("rebase"), "{error}");
}

#[test]
fn collisions_with_untracked_and_ignored_files() {
    // A11: T3 adds y.txt.
    let prepared = |setup: fn(&TempRepo)| {
        let repo = start_rebase_m();
        resolve(&repo);
        setup(&repo);
        repo
    };
    // g50, g51: an ignored file is overwritten.
    let repo = prepared(|repo| {
        fs::write(repo.path.join(".git/info/exclude"), "y.txt\n").unwrap();
        repo.write("y.txt", "precious\n");
    });
    let (preparation, mut pending) = ready(&repo, Action::Continue);
    assert_eq!(
        effects(&preparation),
        [("y.txt", EffectKind::OverwrittenIgnored)]
    );
    assert_eq!(preparation.level, Some(Level::Reinforced));
    repo.write("y.txt", "changed after the preview\n");
    let code = confirm_refused(
        &repo,
        Action::Continue,
        &preparation.token.unwrap(),
        &mut pending,
    );
    assert_eq!(
        code,
        RefusalCode::Stale,
        "the ignored file's content is part of the snapshot"
    );

    // ar32, g52: an untracked file stops Git.
    let repo = prepared(|repo| repo.write("y.txt", "mine\n"));
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(
        effects(&preparation),
        [("y.txt", EffectKind::BlocksUntracked)]
    );
    let outcome = act(&repo, Action::Continue);
    assert_ne!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(
        fs::read_to_string(repo.path.join("y.txt")).unwrap(),
        "mine\n"
    );

    // g53: a folder holding ignored files where a file comes is refused.
    let repo = prepared(|repo| {
        fs::create_dir(repo.path.join("y.txt")).unwrap();
        repo.write("y.txt/debug.log", "ignored\n");
    });
    refused_with(&repo, Action::Continue, RefusalCode::DirectoryCollision);
}

#[test]
fn autostash_that_cannot_be_applied_is_reported_kept() {
    // g65, A14
    let repo = fx();
    repo.git(&["switch", "--quiet", "topic"]);
    repo.write("n.txt", "stashed\n");
    repo.git(&["add", "n.txt"]);
    stop(&repo, &[], &["rebase", "--merge", "--autostash", "main"]);
    repo.write("n.txt", "untracked in the way\n");
    let (preparation, _) = ready(&repo, Action::Abort);
    assert!(preparation.risks.contains(&Risk::AutostashReapplied));
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert!(
        outcome
            .details
            .iter()
            .any(|detail| matches!(detail, Detail::AutostashKept { stash: Some(_), .. })),
        "{:?}",
        outcome.details
    );
    assert_eq!(
        fs::read_to_string(repo.path.join("n.txt")).unwrap(),
        "untracked in the way\n"
    );
    assert_eq!(repo.text(&["stash", "list"]).lines().count(), 1);
}

// ---------------------------------------------------------------------------------------------------------------------
// Cherry-pick and revert
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn cherry_pick_sequence_continue_skip_and_abort() {
    let repo = start_pick_seq();
    resolve(&repo);
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(subject(&repo, "HEAD"), "topic: add y");

    let repo = start_pick_seq();
    let outcome = act(&repo, Action::Skip);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(subject(&repo, "HEAD"), "topic: add y");
    assert_eq!(subject(&repo, "HEAD~1"), "topic: add x");

    let repo = start_pick_seq();
    let main = repo.text(&["rev-parse", "main@{1}"]);
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(head(&repo), main, "back to where the sequence started");
}

/// GM-112: with the step already committed by hand, Continue creates no commit of its own, so it asks for no message.
#[test]
fn a_sequence_continues_after_a_manual_commit() {
    let repo = start_pick_seq();
    resolve(&repo);
    repo.git(&["commit", "--quiet", "-m", "by hand"]);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert!(!preparation.message_editable && preparation.message.is_none());
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(subject(&repo, "HEAD"), "topic: add y");
    assert_eq!(subject(&repo, "HEAD~1"), "by hand");
}

/// Git leaves the folder of a submodule on disk when it goes to a commit without it, and takes it back as it is.
#[test]
fn the_folder_of_a_submodule_does_not_stop_an_operation() {
    for action in [Action::Continue, Action::Skip, Action::Abort] {
        let repo = fx();
        repo.git(&["switch", "--quiet", "topic"]);
        repo.git(&["reset", "--quiet", "--hard", "HEAD~"]);
        nested(&repo, "stopped");
        repo.git(&["add", "stopped"]);
        repo.git(&["commit", "--quiet", "--amend", "--no-edit"]);
        nested(&repo, "later");
        repo.git(&["add", "later"]);
        repo.git(&["commit", "--quiet", "-m", "topic: with later"]);
        stop(&repo, &[], &["rebase", "main"]);
        resolve(&repo);
        assert_eq!(repo.text(&["ls-files", "stopped", "later"]), "stopped");
        // What the stopped commit does itself is not the user's.
        let (preparation, _) = ready(&repo, action);
        let mut effects = effects(&preparation).into_iter();
        assert!(effects.all(|(path, _)| path == "a.txt"), "{preparation:?}");
        let outcome = act(&repo, action);
        assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
        let expected = match action {
            Action::Skip => "later",
            _ => "later\nstopped",
        };
        assert_eq!(repo.text(&["ls-files", "stopped", "later"]), expected);
    }
}

#[test]
fn an_empty_pick_is_skipped_not_continued() {
    // ac03, g37
    let repo = fx();
    stop(&repo, &[], &["cherry-pick", "topic~1"]);
    repo.git(&["checkout", "--ours", "a.txt"]);
    repo.git(&["add", "a.txt"]);
    refused_with(&repo, Action::Continue, RefusalCode::NothingToContinue);
    let outcome = act(&repo, Action::Skip);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
}

/// Issue #60. A `revert --no-commit` leaves the same files as a revert (g01, g02): Continue says what else it commits (g05).
#[test]
fn a_single_revert_is_continued_or_aborted() {
    let repo = fx();
    let before = head(&repo);
    stop(&repo, &[], &["revert", "--no-edit", "main~3"]);
    let outcome = act(&repo, Action::Abort);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(head(&repo), before);

    repo.write("staged.txt", "staged\n");
    repo.git(&["add", "staged.txt"]);
    stop(&repo, &[], &["revert", "--no-commit", "main~3"]);
    resolve(&repo);
    let (preparation, _) = ready(&repo, Action::Continue);
    let staged = [("staged.txt", EffectKind::CommittedIntoStep)];
    assert_eq!(effects(&preparation), staged);
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(subject(&repo, "HEAD"), "Revert \"main: a3\"");
    assert_eq!(repo.text(&["rev-parse", "HEAD~"]), before);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hooks, signing, timeouts
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn a_rejecting_hook_is_a_stop_without_change() {
    // g75, g76
    let repo = start_merge();
    resolve(&repo);
    hook(&repo, "pre-commit", "#!/bin/sh\nexit 1\n");
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Stopped, "{outcome:?}");
    assert!(outcome.details.contains(&Detail::GitRefused));
    assert!(outcome.details.contains(&Detail::HookRejected {
        hook: "pre-commit".to_owned()
    }));
    // Git refreshes the index file; its entries, the refs, the state files and the worktree are unchanged.
    assert_eq!(outcome.differences.unwrap(), Differences::default());
}

#[test]
fn a_failing_signature_is_reported() {
    // g27, g77, g78
    let repo = start_merge();
    resolve(&repo);
    let gpg = repo.path.join(".git/fake-gpg");
    fs::write(&gpg, "#!/bin/sh\nexit 2\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&gpg, fs::Permissions::from_mode(0o755)).unwrap();
    }
    repo.git(&[
        "config",
        "gpg.program",
        &gpg.to_string_lossy().replace('\\', "/"),
    ]);
    repo.git(&["config", "commit.gpgsign", "true"]);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert!(preparation.risks.contains(&Risk::Signing));
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Stopped, "{outcome:?}");
    assert!(
        outcome.details.contains(&Detail::SignatureFailed),
        "{:?}",
        outcome.details
    );
    assert!(matches!(
        operation(&repo).operation,
        Operation::Merge { .. }
    ));
}

#[test]
fn a_timeout_is_unknown_and_read_back() {
    // A15, g85: Git started through the production path (`git_command`, `collect_output`, `kill_process_tree`).
    let repo = start_merge();
    resolve(&repo);
    hook(&repo, "pre-commit", "#!/bin/sh\nsleep 8\n");
    let outcome = run_action(&repo, Action::Continue, None, Duration::from_secs(1));
    assert_eq!(outcome.kind, OutcomeKind::Unknown, "{outcome:?}");
    assert!(outcome.details.contains(&Detail::Timeout));
    assert!(
        outcome.after.is_some(),
        "the repository is read back after a timeout"
    );
    assert!(outcome.exit_code.is_none());
}

// ---------------------------------------------------------------------------------------------------------------------
// Worktrees and links
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn a_linked_worktree_acts_on_its_own_operation() {
    let repo = start_merge();
    let folder = TempDir::new("gm110-wt");
    let linked = folder.0.join("arbre é 1");
    repo.git(&[
        "worktree",
        "add",
        "--quiet",
        &linked.to_string_lossy(),
        "topic",
    ]);
    run_in(&linked, &[], &["rebase", "main"]);
    let mut pending = None;
    let preparation = prepare(&linked, Action::Abort, &mut pending).unwrap();
    assert!(
        preparation.worktree_git_dir.contains("worktrees"),
        "{}",
        preparation.worktree_git_dir
    );
    let outcome = confirm(
        &linked,
        Action::Abort,
        &preparation.token.unwrap(),
        None,
        &mut pending,
        GIT_TIMEOUT,
    );
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert!(
        matches!(operation(&repo).operation, Operation::Merge { .. }),
        "the main worktree is untouched"
    );
}

#[cfg(unix)]
#[test]
fn a_linked_merge_msg_is_never_followed() {
    let repo = start_merge();
    resolve(&repo);
    let target = repo.path.join("outside.txt");
    fs::write(&target, "outside\n").unwrap();
    let message = repo.path.join(".git/MERGE_MSG");
    fs::remove_file(&message).unwrap();
    std::os::unix::fs::symlink(&target, &message).unwrap();
    let preparation = refused_with(&repo, Action::Continue, RefusalCode::Unknown);
    assert!(preparation.token.is_none());
    assert_eq!(fs::read_to_string(&target).unwrap(), "outside\n");
}

// Issue #94: Git takes the lines of a message that start with `#` for its comments.

const HASHES: &str = "#4 Four\n\n# Why\nBecause";

/// `side` then has a commit with this message, and a commit « Five »: both conflict with `main`.
fn hash_side() -> TempRepo {
    let repo = fx();
    // No comment of Git reaches a hook, which may know those that start with `#` only.
    let checked = "#!/bin/sh\n! grep -q \"$(printf '\\001')\" \"$1\"\n";
    hook(&repo, "commit-msg", checked);
    repo.git(&["switch", "--quiet", "side"]);
    repo.commit_file("a.txt", "four\n", HASHES);
    repo.commit_file("a.txt", "five\n", "Five");
    repo.git(&["switch", "--quiet", "main"]);
    repo
}

/// Continues with `text` in the conflicting file: the message shown before, then the one of the commit.
fn continue_with(repo: &TempRepo, text: &str, message: Option<&str>) -> (String, String) {
    repo.write("a.txt", text);
    repo.git(&["add", "a.txt"]);
    let action = Action::Continue;
    let (shown, mut pending) = ready(repo, action);
    let (token, timeout) = (shown.token.unwrap(), action.timeout());
    let outcome = confirm(&repo.path, action, &token, message, &mut pending, timeout);
    let written = outcome.details.contains(&Detail::MessageWritten);
    assert_eq!(written, message.is_some(), "{outcome:?}");
    let shown = shown.message.unwrap_or_default().trim().to_owned();
    let commit = read(&repo.path, &["cat-file", "commit", "HEAD"]).unwrap();
    assert!(!commit.ends_with(b"\n\n"));
    let committed = repo.text(&["log", "-1", "--format=%B"]).trim().to_owned();
    (shown, committed)
}

fn hash_lines_of_a_commit_stay(start: &[&str]) {
    let repo = hash_side();
    stop(&repo, &[], start);
    for expected in [HASHES, "Five"] {
        let (shown, committed) = continue_with(&repo, expected, None);
        assert_eq!((shown.as_str(), committed.as_str()), (expected, expected));
    }
    assert_eq!(operation(&repo).operation, Operation::None);
    // The next commit does not start with this message.
    let draft = crate::commit_message_metadata(&repo.path).unwrap().draft;
    assert_eq!(draft, "");
}

#[test]
fn a_cherry_pick_keeps_the_hash_lines_of_a_commit() {
    hash_lines_of_a_commit_stay(&["cherry-pick", "side~1", "side"]);
}

#[test]
fn a_rebase_keeps_the_hash_lines_of_a_commit() {
    hash_lines_of_a_commit_stay(&["rebase", "--merge", "main", "side"]);
}

#[test]
fn typed_hash_lines_stay() {
    for start in [&["merge", "topic"][..], &["revert", "--no-edit", "main~3"]] {
        let repo = fx();
        stop(&repo, &[], start);
        // A hook refuses the commit once: nothing has to be typed again.
        let once = "#!/bin/sh\ntest -e .git/asked || { touch .git/asked; exit 1; }\n";
        hook(&repo, "pre-commit", once);
        repo.write("a.txt", "typed\n");
        repo.git(&["add", "a.txt"]);
        let refused = run_action(&repo, Action::Continue, Some(HASHES), GIT_COMMIT_TIMEOUT);
        assert_eq!(refused.kind, OutcomeKind::Stopped, "{refused:?}");
        let (shown, committed) = continue_with(&repo, "typed\n", None);
        assert_eq!((shown.as_str(), committed.as_str()), (HASHES, HASHES));
    }
    // The comments of Git start with something else from the second stop on.
    let repo = hash_side();
    stop(&repo, &[], &["cherry-pick", "side~1", "side"]);
    for text in ["#1", "#2"] {
        assert_eq!(continue_with(&repo, text, Some(text)).1, text);
    }
}

const SIGN_OFF: [&str; 5] = [
    "config",
    "--file",
    ".git/gitnuro",
    "signoff.enabled",
    "true",
];

/// Issue #73: once, whether or not another message is typed, and the typed one may end with it.
#[test]
fn the_commit_that_ends_an_operation_is_signed() {
    let line = "Signed-off-by: GitMiro Test <gitmiro-test@example.invalid>";
    let typed = format!("Typed\n\n{line}");
    for (start, message) in [
        (&["merge", "topic"][..], None),
        (&["cherry-pick", "topic~1"], Some("Typed")),
        (&["revert", "--no-edit", "main~3"], Some(typed.as_str())),
    ] {
        let repo = fx();
        repo.git(&SIGN_OFF);
        stop(&repo, &[], start);
        resolve(&repo);
        let (shown, _) = prep(&repo, Action::Continue);
        let shown = shown.message.unwrap();
        run_action(&repo, Action::Continue, message, GIT_COMMIT_TIMEOUT);
        let message = message.map_or(shown.trim(), |_| "Typed");
        let committed = repo.text(&["log", "-1", "--format=%B"]);
        assert_eq!(committed, format!("{message}\n\n{line}"));
    }
}

/// Issue #73: the letters that could not be read are never written back.
#[test]
fn a_message_that_is_not_utf8_is_typed_again_to_be_signed() {
    let repo = hash_side();
    repo.git(&SIGN_OFF);
    pick_made_with(&repo, b"caf\xe9\n");
    resolve(&repo);
    let (shown, mut pending) = ready(&repo, Action::Continue);
    let refused = confirm_refused(&repo, Action::Continue, &shown.token.unwrap(), &mut pending);
    assert_eq!(refused, RefusalCode::InvalidMessage);
    assert_eq!(
        continue_with(&repo, "typed\n", Some("café")).1,
        "café\n\nSigned-off-by: GitMiro Test <gitmiro-test@example.invalid>"
    );
}

#[test]
fn hash_lines_are_left_to_git() {
    // The comments of Git start with something else already.
    let repo = hash_side();
    repo.git(&["config", "core.commentChar", ";"]);
    stop(&repo, &[], &["cherry-pick", "side~1"]);
    assert_eq!(continue_with(&repo, "kept\n", None).1, HASHES);

    // A message that is not UTF-8: Git takes it for Latin-1.
    let repo = hash_side();
    pick_made_with(&repo, b"#4\n\ncaf\xe9\n");
    let (shown, committed) = continue_with(&repo, "latin1\n", None);
    assert_eq!(
        (shown.as_str(), committed.as_str()),
        ("caf\u{FFFD}", "café")
    );
}

/// Stops on the cherry-pick of a commit that another tool made with this message.
fn pick_made_with(repo: &TempRepo, message: &[u8]) {
    let mut commit = read(&repo.path, &["cat-file", "commit", "side~1"]).unwrap();
    commit.truncate(commit.len() - HASHES.len() - 1);
    commit.extend(message);
    let args = ["hash-object", "-t", "commit", "-w", "--stdin"];
    let id = read_input(&repo.path, &args, Some(&commit)).unwrap();
    let id = String::from_utf8(id).unwrap();
    stop(repo, &[], &["cherry-pick", id.trim()]);
}

#[test]
fn hash_lines_after_a_blank_one_stay() {
    let repo = hash_side();
    pick_made_with(&repo, format!(" \n{HASHES}\n").as_bytes());
    let (shown, committed) = continue_with(&repo, "blank\n", None);
    assert_eq!((shown.as_str(), committed.as_str()), (HASHES, HASHES));
}

/// With a `commit.cleanup` that removes no comment.
fn the_message_shown_is_the_one_kept(cleanup: &str) {
    let repo = hash_side();
    repo.git(&["branch", "start"]);
    repo.git(&["config", "commit.cleanup", cleanup]);
    stop(&repo, &[], &["merge", "side~1"]);
    let (shown, committed) = continue_with(&repo, "kept\n", None);
    assert!(shown.contains("# Conflicts:"), "{shown}");
    assert_eq!(shown, committed);
    stop(&repo, &[], &["merge", "side"]);
    assert_eq!(continue_with(&repo, "typed\n", Some(HASHES)).1, HASHES);

    // A rebase that GitMiro started so that the comments of Git start with something else.
    let args = [
        "-c",
        operation::OWN_COMMENTS,
        "rebase",
        "--merge",
        "start",
        "side",
    ];
    stop(&repo, &[], &args);
    repo.write(&format!(".git/rebase-merge/{}", operation::HASHES), "");
    for expected in [HASHES, "Five"] {
        let (shown, committed) = continue_with(&repo, expected, None);
        assert_eq!((shown.as_str(), committed.as_str()), (expected, expected));
    }
}

#[test]
fn a_message_kept_without_its_spaces_is_the_one_shown() {
    the_message_shown_is_the_one_kept("whitespace");
}

#[test]
fn a_message_kept_as_it_is_is_the_one_shown() {
    the_message_shown_is_the_one_kept("verbatim");
}

// ---------------------------------------------------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn trace_events_name_failed_hooks_and_signing_programs() {
    let lines = [
        r#"{"event":"child_start","sid":"s","child_id":0,"child_class":"hook","hook_name":"pre-commit","argv":[".git/hooks/pre-commit"]}"#,
        r#"{"event":"child_exit","sid":"s","child_id":0,"code":1}"#,
        r#"{"event":"child_start","sid":"s","child_id":1,"child_class":"?","argv":["gpg","--status-fd=2","-bsau","key"]}"#,
        r#"{"event":"child_exit","sid":"s","child_id":1,"code":2}"#,
        r#"{"event":"child_start","sid":"s","child_id":2,"child_class":"hook","hook_name":"post-commit","argv":["x"]}"#,
        r#"{"event":"child_exit","sid":"s","child_id":2,"code":0}"#,
        "not json",
    ];
    let trace = parse_trace(lines.join("\n").as_bytes());
    assert_eq!(trace.failed_hooks, ["pre-commit"]);
    assert!(trace.signing_failed);
    assert_eq!(parse_trace(&b""[..]), Trace::default());

    // Review finding 10: a non-UTF-8 argv and a last line cut at the size limit do not hide the other events.
    let mut bytes =
        br#"{"event":"child_start","sid":"s","child_id":0,"child_class":"?","argv":["x"#.to_vec();
    bytes.push(0xff);
    bytes.extend_from_slice(br#""]}"#);
    bytes.extend_from_slice(b"\n");
    bytes.extend_from_slice(lines[0].as_bytes());
    bytes.extend_from_slice(b"\n");
    bytes.extend_from_slice(lines[1].as_bytes());
    bytes.extend_from_slice(b"\n{\"event\":\"child_st\xc3");
    assert_eq!(parse_trace(&bytes[..]).failed_hooks, ["pre-commit"]);
}

#[test]
fn config_booleans_follow_git() {
    // Review finding 6: last value wins, a bare key is true.
    let key = "commit.gpgsign";
    assert!(config_bool(b"commit.gpgsign\ntrue\x00", key));
    assert!(!config_bool(b"commit.gpgsign\nfalse\x00", key));
    assert!(config_bool(b"commit.gpgSign\x00", key));
    assert!(!config_bool(
        b"commit.gpgsign\ntrue\x00commit.gpgsign\nfalse\x00",
        key
    ));
    assert!(config_bool(
        b"commit.gpgsign\nno\x00commit.gpgsign\x00",
        key
    ));
    assert!(config_bool(b"commit.gpgsign\n2\x00", key));
    assert!(!config_bool(b"commit.gpgsign\n\x00", key));
    assert!(!config_bool(b"user.name\nx\x00", key));
}

#[test]
fn a_message_git_cannot_use_is_put_back() {
    // Review finding 9: Git did not start after the edited message was written.
    let repo = start_merge();
    let observed = observe(&repo.path).unwrap();
    let path = observed.snapshot.paths.get("MERGE_MSG").to_owned();
    let original = fs::read(&path).unwrap();
    fs::write(&path, "edited\n").unwrap();
    let reason = refusal(RefusalCode::GitNotStarted, "Could not start Git");
    let outcome = message_not_used(
        Action::Continue,
        Some((path.clone(), Some(original.clone()))),
        reason,
        &observed,
    );
    assert_eq!(outcome.kind, OutcomeKind::Refused);
    assert_eq!(outcome.refusal.unwrap().code, RefusalCode::GitNotStarted);
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[test]
fn status_records_are_split_by_kind_of_change() {
    let status =
        b"1 M. N... 100644 100644 100644 a a s.txt\x001 .M N... 100644 100644 100644 a a u.txt\x00\
2 R. N... 100644 100644 100644 a a R100 new.txt\x00old.txt\x00? n.txt\x00! i.log\x00";
    let changes = parse_changes(status).unwrap();
    let names = |set: &BTreeSet<Vec<u8>>| {
        set.iter()
            .map(|path| String::from_utf8_lossy(path).into_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(names(&changes.staged), ["new.txt", "old.txt", "s.txt"]);
    assert_eq!(names(&changes.unstaged), ["u.txt"]);
    assert_eq!(names(&changes.untracked), ["n.txt"]);
    assert!(parse_changes(b"x bad\x00").is_err());
    assert!(checked_message("Subject\n").is_ok());
}

// ---------------------------------------------------------------------------------------------------------------------
// Review findings
// ---------------------------------------------------------------------------------------------------------------------

#[test]
fn an_edited_message_refused_by_a_hook_is_a_stop_without_change() {
    // Finding 1: the written MERGE_MSG is part of the baseline.
    let repo = start_merge();
    resolve(&repo);
    hook(&repo, "pre-commit", "#!/bin/sh\nexit 1\n");
    let outcome = run_action(
        &repo,
        Action::Continue,
        Some("Edited merge\n"),
        GIT_COMMIT_TIMEOUT,
    );
    assert_eq!(outcome.kind, OutcomeKind::Stopped, "{outcome:?}");
    assert!(outcome.details.contains(&Detail::MessageWritten));
    assert!(outcome.details.contains(&Detail::GitRefused));
    assert_eq!(
        fs::read_to_string(repo.path.join(".git/MERGE_MSG")).unwrap(),
        "Edited merge\n"
    );
}

#[test]
fn skip_at_an_edit_stop_keeps_the_commit() {
    // Finding 2, ar29, ar30.
    let repo = start_edit_stop(EDIT_FIRST);
    let (preparation, _) = ready(&repo, Action::Skip);
    assert!(
        !preparation
            .risks
            .iter()
            .any(|risk| matches!(risk, Risk::CommitSkipped { .. })),
        "{:?}",
        preparation.risks
    );
    let outcome = act(&repo, Action::Skip);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(repo.text(&["rev-list", "--count", "side..topic"]), "3");
}

#[test]
fn update_refs_branches_count_as_rewritten() {
    // Finding 4: `rebase --update-refs` moves the stacked branches too.
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    repo.git(&["switch", "--quiet", "-c", "feature"]);
    repo.commit_file("a.txt", "part1\n", "part 1");
    repo.git(&["branch", "part1"]);
    repo.commit_file("b.txt", "part2\n", "part 2");
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit_file("a.txt", "main\n", "main");
    repo.git(&["switch", "--quiet", "feature"]);
    stop(&repo, &[], &["rebase", "--merge", "--update-refs", "main"]);
    let mut rewritten = operation::rewritten_branches(&repo.path.join(".git")).unwrap();
    rewritten.sort();
    assert_eq!(rewritten, ["refs/heads/feature", "refs/heads/part1"]);
}

#[test]
fn a_status_refresh_never_writes_the_index() {
    // Finding 5: no index.lock from a status read outside the mutation lock.
    let repo = fx();
    let index = repo.path.join(".git/index");
    let before = fs::read(&index).unwrap();
    std::thread::sleep(Duration::from_millis(1100));
    repo.write("b.txt", "b1\n"); // same content, new timestamp: Git would refresh the stat data
    crate::repository_status(&repo.path).unwrap();
    assert_eq!(fs::read(&index).unwrap(), before);
}

#[test]
fn a_noop_line_is_a_known_todo_command() {
    // Finding 7.
    assert_eq!(operation::command_name("noop"), Some("noop"));
    let repo = start_edit_stop("sed -i -e 1s/^pick/edit/ -e '$a noop'");
    let todo = fs::read_to_string(repo.path.join(".git/rebase-merge/git-rebase-todo")).unwrap();
    assert!(todo.lines().any(|line| line.trim() == "noop"), "{todo}");
    ready(&repo, Action::Continue);
}

#[test]
fn pick_skip_and_abort_refuse_a_path_staged_then_changed_again() {
    // Finding 8, am24: `reset --merge` refuses it for picks and reverts too.
    let repo = fx();
    stop(&repo, &[], &["cherry-pick", "topic~1"]);
    resolve(&repo);
    repo.write("a.txt", "changed again\n");
    refused_with(&repo, Action::Abort, RefusalCode::StagedAndModified);
    refused_with(&repo, Action::Skip, RefusalCode::StagedAndModified);
}

// --- GM-112: the ordinary commit never stands in for Continue ----------------------------------------------------------

/// What `commit_repository` runs under the mutation lock, on what the page says it showed.
fn commit_on(
    repo: &TempRepo,
    amend: bool,
    shown: &crate::RepositoryStatus,
    operation: &serde_json::Value,
) -> Result<(), String> {
    crate::commit_changes(
        &repo.path,
        "by an ordinary commit",
        amend,
        None,
        false,
        shown.head.as_ref().unwrap(),
        operation,
    )
    .map(drop)
}

fn json(state: &OperationState) -> serde_json::Value {
    serde_json::to_value(state).unwrap()
}

/// No commit and no amend, whatever the page claims to have seen: the state before (`seen`), the true one, no operation,
/// nothing usable. Not one byte of the repository folder changes: HEAD, refs, reflogs, index, files, markers, messages,
/// configuration.
fn takes_no_commit(name: &str, repo: &TempRepo, seen: &crate::RepositoryStatus, because: &str) {
    let now = crate::repository_status(&repo.path).unwrap();
    let none = json(&OperationState::default());
    let before = files(repo);
    for (amend, claim) in [
        (false, &json(&seen.operation)),
        (false, &json(&now.operation)),
        (false, &serde_json::Value::Null),
        (true, &json(&now.operation)),
        (true, &none),
    ] {
        let error = commit_on(repo, amend, &now, claim).expect_err(name);
        assert!(error.contains(because), "{name}, amend {amend}: {error}");
    }
    if seen.head == now.head {
        assert!(
            commit_on(repo, false, seen, &json(&seen.operation)).is_err(),
            "{name}: HEAD where the page saw it proves nothing"
        );
    }
    assert!(before == files(repo), "{name}: a refusal wrote something");
}

const PICK: &str = "cherry-pick or a revert is in progress";

/// Name, what the terminal runs, whether the conflict is then resolved and staged, the reason.
fn unseen_operations_take_no_commit(cases: &[(&str, &[&str], bool, &str)]) {
    for (name, command, resolved, because) in cases {
        let repo = fx();
        let seen = crate::repository_status(&repo.path).unwrap();
        assert_eq!(seen.operation, OperationState::default());
        stop(&repo, &[], command);
        if *resolved {
            resolve(&repo);
        }
        let now = operation(&repo);
        assert_ne!(now.operation, Operation::None, "{name}");
        assert!(!resolved || now.conflicts.is_empty(), "{name}: {now:?}");
        takes_no_commit(name, &repo, &seen, because);
    }
}

#[test]
fn an_unseen_merge_or_rebase_takes_no_ordinary_commit() {
    unseen_operations_take_no_commit(&[
        (
            "merge ready to commit",
            &["merge", "--no-ff", "--no-commit", "side"],
            false,
            "merge",
        ),
        ("merge in conflict", &["merge", "topic"], false, "merge"),
        ("merge resolved", &["merge", "topic"], true, "merge"),
        (
            "rebase resolved",
            &["rebase", "--merge", "main", "topic"],
            true,
            "rebase",
        ),
    ]);
}

#[test]
fn an_unseen_pick_or_revert_takes_no_ordinary_commit() {
    unseen_operations_take_no_commit(&[
        ("pick in conflict", &["cherry-pick", "topic~1"], false, PICK),
        ("pick resolved", &["cherry-pick", "topic~1"], true, PICK),
        ("revert resolved", &["revert", "main~3"], true, PICK),
        (
            "revert --no-commit",
            &["revert", "--no-commit", "main"],
            false,
            PICK,
        ),
    ]);
}

#[test]
fn an_unseen_sequence_takes_no_ordinary_commit() {
    unseen_operations_take_no_commit(&[
        ("pick sequence", &["cherry-pick", "main..topic"], true, PICK),
        (
            "revert sequence",
            &["revert", "main~3", "main~2"],
            true,
            PICK,
        ),
        (
            "pick --no-commit sequence",
            &["cherry-pick", "-n", "main..topic"],
            true,
            PICK,
        ),
        (
            "revert --no-commit sequence",
            &["revert", "-n", "main~3", "main~2"],
            true,
            PICK,
        ),
    ]);
}

#[test]
fn a_sequence_after_a_manual_commit_takes_no_other_ordinary_commit() {
    // A sequence whose step was committed by hand waits for its next one.
    let repo = start_pick_seq();
    let seen = crate::repository_status(&repo.path).unwrap();
    resolve(&repo);
    repo.git(&["commit", "--quiet", "--no-edit"]);
    repo.write("b.txt", "more\n");
    repo.git(&["add", "b.txt"]);
    takes_no_commit("sequence after a manual commit", &repo, &seen, PICK);
}

/// The GM-67 case (a merge whose result equals HEAD still has to be concluded), through its only way now: Continue.
#[test]
fn continue_concludes_a_merge_whose_resolved_index_equals_head() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "base\n", "base");
    repo.git(&["checkout", "--quiet", "-b", "side"]);
    repo.commit_file("file.txt", "changed\n", "side change");
    repo.git(&["checkout", "--quiet", "main"]);
    repo.commit_file("file.txt", "changed\n", "same change on main");
    let seen = crate::repository_status(&repo.path).unwrap();
    repo.git(&["merge", "--no-commit", "--no-ff", "side"]);
    let status = crate::repository_status(&repo.path).unwrap();
    assert!(status.staged.is_empty() && status.unstaged.is_empty());
    takes_no_commit("merge equal to HEAD", &repo, &seen, "merge");

    let outcome = act(&repo, Action::Continue);

    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    let parents = repo.text(&["rev-list", "--parents", "-n", "1", "HEAD"]);
    assert_eq!(parents.split(' ').count(), 3, "HEAD must be a merge commit");
    assert_eq!(operation(&repo).operation, Operation::None);
}

#[test]
fn an_edit_stop_takes_only_the_amend_the_page_prepared_on_it() {
    let stage = |repo: &TempRepo| {
        repo.write("b.txt", "amended\n");
        repo.git(&["add", "b.txt"]);
    };
    let refused = |repo: &TempRepo, amend, shown: &crate::RepositoryStatus, because: &str| {
        let before = files(repo);
        let error = commit_on(repo, amend, shown, &json(&shown.operation)).unwrap_err();
        assert!(error.contains(because), "{error}");
        assert!(
            before == files(repo),
            "{because}: a refusal wrote something"
        );
    };
    let repo = start_edit_stop(EDIT_FIRST);
    stage(&repo);
    let shown = crate::repository_status(&repo.path).unwrap();
    refused(&repo, false, &shown, "only be amended");
    let stopped = head(&repo);
    commit_on(&repo, true, &shown, &json(&shown.operation)).unwrap();
    assert_ne!(head(&repo), stopped);
    assert_eq!(
        repo.text(&["rev-parse", "HEAD^"]),
        repo.text(&["rev-parse", "side"])
    );
    // HEAD moved: not the commit Git stopped at any more, whatever the page shows now.
    refused(&repo, true, &shown, "HEAD moved");
    let shown = crate::repository_status(&repo.path).unwrap();
    refused(&repo, true, &shown, "HEAD moved");
    refused(&repo, false, &shown, "only be amended");

    // HEAD on the very same commit, but no longer the rebase that was shown: the amend would stay on a detached HEAD.
    let repo = start_edit_stop(EDIT_FIRST);
    stage(&repo);
    let shown = crate::repository_status(&repo.path).unwrap();
    repo.git(&["rebase", "--quit"]);
    let now = crate::repository_status(&repo.path).unwrap();
    assert_eq!(now.head, shown.head);
    refused(&repo, true, &shown, "operation in progress changed");
    // The other way round: an ordinary amend prepared on a detached HEAD where a rebase then stops.
    let repo = fx();
    repo.git(&["switch", "--quiet", "--detach", "topic~2"]);
    let shown = crate::repository_status(&repo.path).unwrap();
    stop(
        &repo,
        &[("GIT_SEQUENCE_EDITOR", EDIT_FIRST)],
        &["rebase", "-i", "topic~3"],
    );
    let now = crate::repository_status(&repo.path).unwrap();
    assert!(
        matches!(&now.operation.operation, Operation::Rebase(rebase) if rebase.stop == RebaseStop::Edit)
    );
    assert_eq!(now.head, shown.head);
    refused(&repo, true, &shown, "operation in progress changed");
}

#[test]
fn commits_without_an_operation_keep_working() {
    // Conflicts without an operation: refused until resolved, then an ordinary commit.
    let repo = fx();
    let seen = crate::repository_status(&repo.path).unwrap();
    stop(&repo, &[], &["cherry-pick", "--no-commit", "topic~1"]);
    assert_eq!(operation(&repo).operation, Operation::ConflictsOnly);
    takes_no_commit(
        "conflicts without an operation",
        &repo,
        &seen,
        "every conflict",
    );
    resolve(&repo);
    let commit = |amend| {
        let shown = crate::repository_status(&repo.path).unwrap();
        commit_on(&repo, amend, &shown, &json(&shown.operation))
    };
    commit(false).unwrap();
    assert_eq!(subject(&repo, "HEAD"), "by an ordinary commit");
    commit(true).unwrap();
    assert_eq!(repo.text(&["rev-list", "--count", "main~1..HEAD"]), "1");

    // A held index lock is refused before anything runs, and left there.
    let seen = crate::repository_status(&repo.path).unwrap();
    fs::write(repo.path.join(".git/index.lock"), "").unwrap();
    takes_no_commit("index.lock", &repo, &seen, "index.lock");
    fs::remove_file(repo.path.join(".git/index.lock")).unwrap();

    // A bisect takes commits, but not one prepared before it began.
    repo.write("b.txt", "during a bisect\n");
    repo.git(&["add", "b.txt"]);
    let seen = crate::repository_status(&repo.path).unwrap();
    repo.git(&["bisect", "start"]);
    let error = commit_on(&repo, false, &seen, &json(&seen.operation)).unwrap_err();
    assert!(error.contains("operation in progress changed"), "{error}");
    assert_eq!(operation(&repo).operation, Operation::Bisect);
    commit(false).unwrap();
}

/// `(detached)` is a valid branch name, and what Git's status prints for a detached HEAD.
#[test]
fn a_branch_named_detached_is_a_branch() {
    use crate::branches::Head;
    let repo = fx();
    let shown = || crate::repository_status(&repo.path).unwrap().head.unwrap();
    repo.git(&["switch", "--quiet", "-c", "(detached)"]);
    let attached = || Head::Attached {
        refname: "refs/heads/(detached)".to_owned(),
        name: "(detached)".to_owned(),
        id: head(&repo),
    };
    assert_eq!(shown(), attached());
    let summary = crate::repository_summary(&repo.path).unwrap();
    assert_eq!(summary.branch, "(detached)");
    stop(&repo, &[], &["merge", "topic"]);
    resolve(&repo);
    let (preparation, _) = ready(&repo, Action::Continue);
    assert_eq!(
        preparation.head_ref.as_deref(),
        Some("refs/heads/(detached)")
    );
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(shown(), attached());
    // Really detached, next to a branch of that name on the same commit.
    repo.git(&["switch", "--quiet", "--detach"]);
    assert_eq!(shown(), Head::Detached { id: head(&repo) });
    // In a linked worktree, whose HEAD is another file; then without any commit.
    let linked = TempDir::new("gm112-detached");
    let path = linked.0.join("w");
    repo.git(&[
        "worktree",
        "add",
        "--quiet",
        path.to_str().unwrap(),
        "(detached)",
    ]);
    let status = crate::repository_status(&path).unwrap();
    assert_eq!(status.head, Some(attached()));
    repo.git(&["worktree", "remove", path.to_str().unwrap()]);
    repo.git(&["branch", "--quiet", "-D", "(detached)"]);
    repo.git(&["switch", "--quiet", "--orphan", "(detached)"]);
    assert!(matches!(shown(), Head::Unborn { refname, .. } if refname == "refs/heads/(detached)"));
}

/// The message typed to amend a commit is offered for that commit only, and never as the draft of a new one.
#[test]
fn an_amend_draft_belongs_to_its_commit() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "one\n", "one");
    let first = head(&repo);
    let editmsg = repo.path.join(".git/COMMIT_EDITMSG");
    fs::write(&editmsg, "written by another tool\n").unwrap();
    crate::write_amend_draft(&repo.path, &first, "by an ordinary commit").unwrap();
    let drafts = || {
        let metadata = crate::commit_message_metadata(&repo.path).unwrap();
        (metadata.draft, metadata.amend_draft)
    };
    let other = "written by another tool\n".to_owned();
    let amend = Some("by an ordinary commit".to_owned());
    assert_eq!(drafts(), (other.clone(), amend.clone()));

    // HEAD moves without COMMIT_EDITMSG (commit-tree), then the amend is refused: neither draft is touched or offered.
    let shown = crate::repository_status(&repo.path).unwrap();
    let second = repo.text(&["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "two"]);
    repo.git(&["update-ref", "refs/heads/main", &second]);
    let before = files(&repo);
    let error = commit_on(&repo, true, &shown, &json(&shown.operation)).unwrap_err();
    assert!(error.contains("HEAD moved"), "{error}");
    assert!(before == files(&repo));
    assert_eq!(drafts(), (other.clone(), None));
    repo.git(&["update-ref", "refs/heads/main", &first]);
    assert_eq!(
        drafts(),
        (other.clone(), amend.clone()),
        "back on its commit"
    );

    // A hook that refuses after Git wrote COMMIT_EDITMSG.
    hook(&repo, "commit-msg", "#!/bin/sh\nexit 1\n");
    let shown = crate::repository_status(&repo.path).unwrap();
    assert!(commit_on(&repo, true, &shown, &json(&shown.operation)).is_err());
    assert_eq!(drafts(), (other, amend));
    fs::remove_file(&editmsg).unwrap();
    assert!(commit_on(&repo, true, &shown, &json(&shown.operation)).is_err());
    assert!(!editmsg.exists(), "there was no draft before the amend");

    fs::remove_file(repo.path.join(".git/hooks/commit-msg")).unwrap();
    commit_on(&repo, true, &shown, &json(&shown.operation)).unwrap();
    assert_eq!(drafts(), (String::new(), None));
    repo.git(&["update-ref", "refs/heads/main", &first]);
    assert_eq!(drafts().1, None, "used once");
    for forged in ["HEAD", "../../config", "", &first[..39]] {
        assert!(crate::write_amend_draft(&repo.path, forged, "x").is_err());
    }
}
