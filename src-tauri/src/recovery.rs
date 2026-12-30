//! GM-110: Continue, Skip and Abort of the operation GM-109 detects (merge, rebase, cherry-pick, revert), at the click
//! (contract in `docs/gm110-operation-actions.md`, then issue #130).
//!
//! Steps, kept apart: `observe` reads the repository (detection, HEAD, refs, index, status and file contents, state
//! files, config); `static_refusal` is the action matrix that needs only the detected state; `assess` adds what the
//! repository content decides (conflicts, exec instructions, what would be lost); `run_action` runs the one native command,
//! observes again and `classify`s what happened. Git's own messages are only shown, never parsed: the outcome comes from
//! the two observations, the exit status and Git's trace2 events (hooks and signing programs).

use crate::{
    Collect, GIT_COMMIT_TIMEOUT, GIT_TIMEOUT, MAX_HISTORY_REFS_BYTES, Stop,
    branches::{fingerprint, os_path},
    collect_output,
    credentials::Session,
    display_git_path, execute_ok, git_in, hidden, history_head, is_object_id, log,
    operation::{self, Backend, Conflict, Files, Notice, Operation, OperationState, RebaseStop},
    optional_text, sign_off,
    stash::{RAW_DIFF, written},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    time::Duration,
};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Continue,
    Skip,
    Abort,
}

impl Action {
    /// A15: Continue runs hooks and signing programs.
    pub(crate) fn timeout(self) -> Duration {
        match self {
            Action::Continue => GIT_COMMIT_TIMEOUT,
            Action::Skip | Action::Abort => GIT_TIMEOUT,
        }
    }

    fn flag(self) -> &'static str {
        match self {
            Action::Continue => "--continue",
            Action::Skip => "--skip",
            Action::Abort => "--abort",
        }
    }

    pub(crate) fn failure(self) -> &'static str {
        match self {
            Action::Continue => "Could not continue the operation",
            Action::Skip => "Could not skip the commit",
            Action::Abort => "Could not abort the operation",
        }
    }
}

/// The largest commit message GitMiro writes for Continue.
const MAX_MESSAGE: usize = 1024 * 1024;
/// The largest trace2 event file read after an action (line by line; a cut last line is ignored).
const MAX_TRACE: u64 = 64 * 1024 * 1024;
/// Ref names listed in an outcome.
const MAX_LISTED_REFS: usize = 100;

// ---------------------------------------------------------------------------------------------------------------------
// Observation
// ---------------------------------------------------------------------------------------------------------------------

/// What tells whether an action changed anything, byte for byte (raw Git outputs and file contents).
struct Snapshot {
    paths: operation::Paths,
    head_ref: Option<String>,
    head: Option<String>,
    /// `for-each-ref` of every ref (stash and update-refs targets included).
    refs: Vec<u8>,
    files: Files,
    /// `ls-files -s`: modes, ids and stages of the whole index.
    index: Vec<u8>,
    /// `status --porcelain=v2 --untracked-files=all`.
    status: Vec<u8>,
    /// Content of changed, unmerged and untracked files (`branches::fingerprint`).
    fingerprint: Vec<u8>,
    /// `config --list`: what Git takes for a comment in a message.
    config: Vec<u8>,
}

/// The status records, by kind of change.
#[derive(Debug, Default)]
struct Changes {
    staged: BTreeSet<Vec<u8>>,
    unstaged: BTreeSet<Vec<u8>>,
    untracked: BTreeSet<Vec<u8>>,
    conflicts: Vec<Conflict>,
}

struct Observed {
    snapshot: Snapshot,
    state: OperationState,
    changes: Changes,
    /// Every path of the index, at any stage.
    tracked: BTreeSet<Vec<u8>>,
    /// Path to object id of the stage-0 index entries.
    merged: HashMap<Vec<u8>, Vec<u8>>,
}

/// The output of a read-only Git command, `input` on its stdin; replace objects and lazy fetches are off.
fn read_input(root: &Path, args: &[&str], input: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let mut command = git_in(root, args);
    command
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1");
    Ok(execute_ok(
        command,
        Collect {
            input,
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        },
    )?
    .stdout)
}

fn read(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    read_input(root, args, None)
}

fn observe(root: &Path) -> Result<Observed, String> {
    let status = read(
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
        ],
    )?;
    let changes = parse_changes(&status)?;
    let fingerprint = fingerprint(root, &status)?;
    let (state, paths, files) = operation::detect_with_files(root, changes.conflicts.clone())?;
    let head_ref = optional_text(crate::git_output(
        root,
        &["symbolic-ref", "--quiet", "HEAD"],
    )?)?;
    let head = history_head(root)?;
    let refs = read(
        root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(symref)",
        ],
    )?;
    let index = read(root, &["--no-optional-locks", "ls-files", "-s", "-z"])?;
    let config = read(root, &["config", "-z", "--list"])?;
    let (mut tracked, mut merged) = (BTreeSet::new(), HashMap::new());
    // ls-files -s: `<mode> <id> <stage>\t<path>`.
    for record in index.split(|byte| *byte == 0) {
        let Some(tab) = record.iter().position(|byte| *byte == b'\t') else {
            continue;
        };
        let path = record[tab + 1..].to_vec();
        if let [_, id, b"0"] = record[..tab]
            .split(|byte| *byte == b' ')
            .collect::<Vec<_>>()[..]
        {
            merged.insert(path.clone(), id.to_vec());
        }
        tracked.insert(path);
    }
    Ok(Observed {
        snapshot: Snapshot {
            paths,
            head_ref,
            head,
            refs,
            files,
            index,
            status,
            fingerprint,
            config,
        },
        state,
        changes,
        tracked,
        merged,
    })
}

/// Splits `status --porcelain=v2 -z` by kind of change (both paths of a rename count).
fn parse_changes(status: &[u8]) -> Result<Changes, String> {
    let malformed = || "Malformed Git status record".to_owned();
    let mut changes = Changes::default();
    let mut records = status.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        let fields = |count: usize| {
            record
                .splitn(count, |byte| *byte == b' ')
                .collect::<Vec<_>>()
        };
        let (xy, path, original) = match record.first() {
            None | Some(b'#' | b'!') => continue,
            Some(b'?') => {
                changes
                    .untracked
                    .insert(record.get(2..).ok_or_else(malformed)?.to_vec());
                continue;
            }
            Some(b'u') => {
                changes
                    .conflicts
                    .push(operation::conflict_record(&fields(11))?);
                continue;
            }
            Some(b'1') => {
                let fields = fields(9);
                (fields.get(1).copied(), fields.get(8).copied(), None)
            }
            Some(b'2') => {
                let fields = fields(10);
                (
                    fields.get(1).copied(),
                    fields.get(9).copied(),
                    records.next(),
                )
            }
            Some(_) => return Err(malformed()),
        };
        let (Some(&[x, y]), Some(path)) = (xy, path) else {
            return Err(malformed());
        };
        if x != b'.' {
            changes.staged.insert(path.to_vec());
            changes.staged.extend(original.map(<[u8]>::to_vec));
        }
        if y != b'.' {
            changes.unstaged.insert(path.to_vec());
        }
    }
    Ok(changes)
}

// ---------------------------------------------------------------------------------------------------------------------
// Matrix and losses
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RefusalCode {
    NoOperation,
    Ambiguous,
    Unknown,
    ConflictsOnly,
    Am,
    Bisect,
    RebaseMergeStep,
    NoCommitSequence,
    NotOffered,
    IndexLocked,
    UnresolvedConflicts,
    NothingToContinue,
    ManualCommitInSequence,
    HeadMovedSinceSequence,
    ExecPending,
    TodoNotAnalyzable,
    UnstagedChanges,
    StagedChangesAtStop,
    EditHeadMovedWithStagedChanges,
    StagedAndModified,
    DirectoryCollision,
    Unverifiable,
    Stale,
    WouldLose,
    InvalidMessage,
    GitNotStarted,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Refusal {
    pub(crate) code: RefusalCode,
    pub(crate) message: String,
    /// `WouldLose`: the paths of what the action would lose. The page asks, then sends them back as accepted.
    pub(crate) losses: Vec<String>,
}

fn refusal(code: RefusalCode, message: impl Into<String>) -> Refusal {
    Refusal {
        code,
        message: message.into(),
        losses: Vec::new(),
    }
}

/// What could not be read.
impl From<String> for Refusal {
    fn from(message: String) -> Self {
        refusal(RefusalCode::Unverifiable, message)
    }
}

/// A conflict stop, before or after its resolution: unmerged paths, or a `REBASE_HEAD` that names the step (Git
/// writes it when a step stops on conflicts; resolving them leaves the stop `Other` in the detection).
fn conflict_stop(state: &OperationState, rebase: &operation::Rebase) -> bool {
    rebase.stop == RebaseStop::Conflict
        || (rebase.stop == RebaseStop::Other
            && rebase.current.is_some()
            && state.markers.contains(&"REBASE_HEAD"))
}

/// The action matrix from the detected state alone (A2, A4, A12, A13, B1, B2, B4, D5).
pub(crate) fn static_refusal(state: &OperationState, action: Action) -> Option<Refusal> {
    use RefusalCode as C;
    if let Some(notice) = state.notice_only {
        let (code, text) = match notice {
            Notice::Ambiguous => (
                C::Ambiguous,
                "The repository holds markers of several operations",
            ),
            Notice::Unknown => (
                C::Unknown,
                "The operation files cannot be read or do not hold together",
            ),
            Notice::ConflictsOnly => (
                C::ConflictsOnly,
                "There are conflicts but no operation to resume",
            ),
            Notice::Am => (
                C::Am,
                "A git am session is in progress; GitMiro does not resume it",
            ),
            Notice::Bisect => (
                C::Bisect,
                "A bisect is in progress; GitMiro does not act on it",
            ),
            Notice::RebaseMergeStep => (
                C::RebaseMergeStep,
                "The rebase stopped on a merge (rebase -r); finish it in a terminal",
            ),
            Notice::NoCommit => (
                C::NoCommitSequence,
                "A --no-commit cherry-pick or revert sequence is in progress; finish it in a terminal",
            ),
        };
        return Some(refusal(code, text));
    }
    let not_offered = |text: &str| Some(refusal(C::NotOffered, text));
    match (&state.operation, action) {
        (Operation::Merge { .. }, Action::Skip) => not_offered("A merge has no Skip"),
        (Operation::Merge { .. }, _) => None,
        (Operation::Rebase(rebase), Action::Continue | Action::Skip)
            if rebase.backend == Backend::Apply =>
        {
            (!conflict_stop(state, rebase)).then(|| {
                refusal(
                    C::NotOffered,
                    "This apply-backend rebase stop has not been demonstrated",
                )
            })
        }
        (Operation::Rebase(rebase), Action::Skip)
            if rebase.stop == RebaseStop::Other && !conflict_stop(state, rebase) =>
        {
            not_offered("Skip at this rebase stop has not been demonstrated")
        }
        (Operation::Rebase(_), _) => None,
        (Operation::CherryPick(pick) | Operation::Revert(pick), _) if pick.stopped_after_commit => {
            match action {
                Action::Continue => None,
                Action::Skip => {
                    not_offered("Git has nothing to skip after a manual commit inside a sequence")
                }
                Action::Abort => Some(refusal(
                    C::ManualCommitInSequence,
                    "A commit was made by hand inside the sequence: Git would not move HEAD back. Use git cherry-pick \
                 --abort or git revert --abort in a terminal after checking HEAD",
                )),
            }
        }
        (Operation::CherryPick(_) | Operation::Revert(_), _) => None,
        (Operation::None, _) => Some(refusal(C::NoOperation, "No operation is in progress")),
        _ => Some(refusal(
            C::NotOffered,
            "No action is offered for this state",
        )),
    }
}

/// The actions a button may be shown for; `assess` can still refuse them.
pub(crate) fn offers(state: &OperationState) -> Vec<Action> {
    [Action::Continue, Action::Skip, Action::Abort]
        .into_iter()
        .filter(|action| static_refusal(state, *action).is_none())
        .collect()
}

/// A7, A8, B2, B3: an ordinary commit or amend never stands in for Continue, which checks what it commits. A
/// merge, a cherry-pick and a revert take none, sequences and `--no-commit` ones included; a rebase takes only the amend
/// of the commit Git stopped at, at an identified edit stop where HEAD has not moved since. A bisect does not prevent
/// commits. Unmerged paths and a held index lock are refused before anything is written. `Some` is the refusal.
pub(crate) fn commit_refusal(state: &OperationState, amend: bool) -> Option<&'static str> {
    match (&state.operation, state.notice_only) {
        (_, Some(Notice::Ambiguous | Notice::Unknown | Notice::Am)) => {
            return Some(
                "An operation GitMiro cannot identify is in progress: finish or abort it in a terminal before committing",
            );
        }
        (Operation::Rebase(rebase), None) if rebase.stop == RebaseStop::Edit => {
            if !amend {
                return Some(
                    "A rebase is in progress and stopped to edit a commit: that commit can only be amended",
                );
            }
            if rebase.head_moved != Some(false) {
                return Some(
                    "HEAD moved since the rebase stopped here: GitMiro cannot tell which commit an amend would replace",
                );
            }
        }
        (Operation::Rebase(_), _) => {
            return Some(
                "A rebase is in progress: use Continue, Skip or Abort instead of committing",
            );
        }
        (Operation::Merge { .. }, _) => {
            return Some("A merge is in progress: use Continue or Abort instead of committing");
        }
        (Operation::CherryPick(_) | Operation::Revert(_), _) => {
            return Some(
                "A cherry-pick or a revert is in progress: use the actions GitMiro offers for it, or a terminal, \
                 instead of committing",
            );
        }
        _ => {}
    }
    if !state.conflicts.is_empty() {
        return Some("Resolve and stage every conflict before committing");
    }
    state.index_locked.then_some(
        "index.lock exists: another Git process is running or one crashed. GitMiro never removes it",
    )
}

/// How Git puts tracked content back for an action (GM-108 7.1).
#[derive(Clone, Copy, PartialEq)]
enum Reset {
    None,
    /// `reset --merge`: staged and unmerged paths go back, unstaged changes stay.
    Merge,
    /// `reset --hard`: every tracked change goes back.
    Hard,
}

/// The paths of what the action would lose and that the operation did not bring: ignored files that it overwrites, and what the
/// user changed elsewhere meanwhile. Read only. `Err`: why GitMiro does not run it.
fn assess(root: &Path, observed: &Observed, action: Action) -> Result<BTreeSet<Vec<u8>>, Refusal> {
    use RefusalCode as C;
    let (state, changes) = (&observed.state, &observed.changes);
    let Snapshot { files, head, .. } = &observed.snapshot;
    if let Some(refusal) = static_refusal(state, action) {
        return Err(refusal);
    }
    if state.index_locked {
        return Err(refusal(
            C::IndexLocked,
            "index.lock exists: another Git process is running or one crashed. GitMiro never removes it",
        ));
    }
    if action == Action::Continue && !state.conflicts.is_empty() {
        return Err(refusal(
            C::UnresolvedConflicts,
            "Resolve and stage every conflict before continuing",
        ));
    }
    let nothing_staged = changes.staged.is_empty() && state.conflicts.is_empty();
    // Paths the remaining steps write, and how tracked content is put back.
    let mut writes = Vec::new();
    let mut reset = Reset::None;
    match (&state.operation, action) {
        (Operation::Merge { .. }, Action::Continue) => {}
        (Operation::Merge { .. }, _) => reset = Reset::Merge,
        (Operation::Rebase(rebase), Action::Abort) => {
            reset = Reset::Hard;
            if let Some(head) = head {
                writes = changed_between(root, head, &rebase.orig_head)?;
            }
        }
        (Operation::Rebase(rebase), _) => {
            let next = match rebase.backend {
                Backend::Merge => remaining_rebase(files)?,
                Backend::Apply => Vec::new(),
            };
            // At an edit stop the commit is already made and stays (ar29, ar30): only the hard reset of the changes applies.
            let mut left_out = action == Action::Skip && rebase.stop != RebaseStop::Edit;
            if action == Action::Skip {
                reset = Reset::Hard;
            } else {
                match (rebase.backend, rebase.stop) {
                    (Backend::Merge, _) if !changes.unstaged.is_empty() => {
                        // g36, g60: Git refuses, nothing changes.
                        return Err(refusal(
                            C::UnstagedChanges,
                            format!(
                                "Git refuses to continue a rebase with unstaged changes: {}",
                                list(&changes.unstaged)
                            ),
                        ));
                    }
                    (Backend::Merge, RebaseStop::Edit) => {
                        if rebase.head_moved == Some(true) && !changes.staged.is_empty() {
                            // g33.
                            return Err(refusal(
                                C::EditHeadMovedWithStagedChanges,
                                "HEAD moved at this edit stop and changes are staged: Git refuses to continue. \
                                 Commit or unstage them first",
                            ));
                        }
                    }
                    (Backend::Merge, RebaseStop::Other)
                        if !changes.staged.is_empty() && !conflict_stop(state, rebase) =>
                    {
                        return Err(refusal(
                            C::StagedChangesAtStop,
                            "Changes are staged at a rebase stop that is neither a conflict nor an edit: what \
                             Continue would do with them has not been demonstrated",
                        ));
                    }
                    // A5: the index equals HEAD, and Git may drop the commit without saying so (ar03).
                    (Backend::Merge, _) => {
                        left_out = nothing_staged
                            && (rebase.stop == RebaseStop::Uncommitted
                                || conflict_stop(state, rebase));
                    }
                    (Backend::Apply, _) if nothing_staged => {
                        // aa02: Git refuses ("No changes").
                        return Err(refusal(
                            C::NothingToContinue,
                            "Nothing is staged for this step: skip it instead",
                        ));
                    }
                    (Backend::Apply, _) => {}
                }
            }
            if left_out
                && head.as_ref() == Some(&rebase.onto.id)
                && let Some(todo) = files.bytes("rebase-merge/git-rebase-todo")?
                && let Some(next) = operation::commands(todo).next()
                && let Some("squash" | "fixup") = next
                    .split_whitespace()
                    .next()
                    .and_then(operation::command_name)
            {
                // Issue #62: Git would change the commit that the rebase starts from.
                return Err(refusal(
                    C::NotOffered,
                    "The next commit goes into this one, and there is none before it: keep some of its changes, or abort the \
                     rebase",
                ));
            }
            writes = match rebase.backend {
                Backend::Merge => written(root, &changes_of(root, &resolve(root, &next)?)?),
                // B4: the remaining patches are not read; every commit of the rebased range is an upper bound.
                Backend::Apply => range_paths(root, &rebase.onto.id, &rebase.orig_head)?
                    .into_iter()
                    .collect(),
            };
        }
        (Operation::CherryPick(pick) | Operation::Revert(pick), _) => {
            if action != Action::Continue {
                reset = Reset::Merge;
            } else if pick.current.is_some() && nothing_staged {
                // ac03, ac26, g37: Git refuses an empty pick.
                return Err(refusal(
                    C::NothingToContinue,
                    "The result is empty: skip this commit instead",
                ));
            }
            let missing = |name: &str| format!("{name} is missing");
            if pick.sequence && action == Action::Abort {
                // Git rewinds only when HEAD is still where the sequence left it (ac25).
                let safety = files.object_id("sequencer/abort-safety")?;
                if safety.is_some() && safety != *head {
                    return Err(refusal(
                        C::HeadMovedSinceSequence,
                        "HEAD moved since the sequence's last step: Git would not move it back",
                    ));
                }
                let target = files.object_id("sequencer/head")?;
                let target = target.ok_or_else(|| missing("sequencer/head"))?;
                if let Some(head) = head {
                    writes = changed_between(root, head, &target)?;
                }
            } else if pick.sequence {
                let todo = files.bytes("sequencer/todo")?;
                let todo = todo.ok_or_else(|| missing("sequencer/todo"))?;
                let mut ids = Vec::new();
                for (index, line) in operation::commands(todo).enumerate() {
                    let mut words = line.split_whitespace();
                    match (words.next().and_then(operation::command_name), words.next()) {
                        // The first line is the stopped commit itself (Continue commits the index).
                        (Some("pick" | "revert"), Some(_))
                            if index == 0 && pick.current.is_some() => {}
                        (Some("pick" | "revert"), Some(id)) if is_hex(id) => {
                            ids.push(id.to_owned());
                        }
                        _ => {
                            return Err(refusal(
                                C::TodoNotAnalyzable,
                                "sequencer/todo holds a line GitMiro cannot read",
                            ));
                        }
                    }
                }
                writes = written(root, &changes_of(root, &resolve(root, &ids)?)?);
            }
        }
        _ => return Err("No action is offered for this state".to_owned().into()),
    }

    if reset == Reset::Merge {
        // `reset --merge` refuses a path staged then changed again (am24): merge Abort, pick and revert Skip and Abort.
        let both: BTreeSet<_> = changes
            .staged
            .intersection(&changes.unstaged)
            .cloned()
            .collect();
        if !both.is_empty() {
            return Err(refusal(
                C::StagedAndModified,
                format!(
                    "Git would refuse this action: changed again after staging: {}",
                    list(&both)
                ),
            ));
        }
    }
    let mut lost = overwritten(root, observed, &writes)?;
    lost.extend(changed_elsewhere(root, observed, reset)?);
    Ok(lost)
}

/// What going back to a commit loses, but for the files that the operation brought or stopped at: whoever aborts or skips gives
/// them up.
fn changed_elsewhere(
    root: &Path,
    observed: &Observed,
    reset: Reset,
) -> Result<BTreeSet<Vec<u8>>, String> {
    let (state, changes) = (&observed.state, &observed.changes);
    let mut lost: BTreeSet<_> = match reset {
        Reset::None => return Ok(BTreeSet::new()),
        Reset::Merge => changes.staged.clone(),
        Reset::Hard => changes.staged.union(&changes.unstaged).cloned().collect(),
    };
    lost.retain(|path| {
        !state
            .conflicts
            .iter()
            .any(|conflict| conflict.path_bytes == *path)
    });
    if lost.is_empty() {
        return Ok(lost);
    }
    let mut brought = BTreeSet::new();
    match &state.operation {
        Operation::Merge { heads, .. } => {
            let head = observed.snapshot.head.as_deref().unwrap_or_default();
            for merged in heads {
                brought.extend(range_paths(root, head, &merged.id)?);
            }
        }
        Operation::Rebase(operation::Rebase { current, .. })
        | Operation::CherryPick(operation::Pick { current, .. })
        | Operation::Revert(operation::Pick { current, .. }) => {
            let current: Vec<_> = current.iter().map(|commit| commit.id.clone()).collect();
            brought.extend(written(root, &changes_of(root, &current)?));
        }
        _ => (),
    }
    lost.retain(|path| !brought.contains(path));
    if !lost.is_empty() {
        // What the operation staged itself (the incoming version, unchanged) is not the user's.
        let own = own_result(root, observed)?;
        lost.retain(|path| changes.unstaged.contains(path) || !own.contains(path));
    }
    Ok(lost)
}

/// The value of `key` in `config -z --list`, in lower case: the last one wins, and a bare key (no `\n`) has none.
fn config_value(config: &[u8], key: &str) -> Option<Option<String>> {
    config
        .split(|byte| *byte == 0)
        .map(String::from_utf8_lossy)
        .filter_map(|entry| match entry.split_once('\n') {
            Some((name, value)) => name
                .eq_ignore_ascii_case(key)
                .then(|| Some(value.to_ascii_lowercase())),
            None => entry.eq_ignore_ascii_case(key).then_some(None),
        })
        .next_back()
}

fn list(paths: &BTreeSet<Vec<u8>>) -> String {
    paths
        .iter()
        .map(|path| display_git_path(path))
        .collect::<Vec<_>>()
        .join(", ")
}

fn is_hex(word: &str) -> bool {
    (4..=64).contains(&word.len()) && word.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// The commits the remaining `git-rebase-todo` commands apply; refused for exec instructions (B7) and for commands whose
/// writes GitMiro does not compute (`merge`, `reset`).
fn remaining_rebase(files: &Files) -> Result<Vec<String>, Refusal> {
    let todo = files
        .bytes("rebase-merge/git-rebase-todo")?
        .ok_or_else(|| "rebase-merge/git-rebase-todo is missing".to_owned())?;
    let mut commits = Vec::new();
    for line in operation::commands(todo) {
        let line = line.split('#').next().unwrap_or_default();
        let mut words = line.split_whitespace();
        match words.next().and_then(operation::command_name) {
            Some("exec") => {
                return Err(refusal(
                    RefusalCode::ExecPending,
                    "The rebase todo holds exec instructions that Continue or Skip would run; GitMiro does not run \
                     them (finish in a terminal, or abort)",
                ));
            }
            Some("pick" | "reword" | "edit" | "squash" | "fixup") => {
                match words.find(|word| !word.starts_with('-')) {
                    Some(id) if is_hex(id) => commits.push(id.to_owned()),
                    _ => {
                        return Err(refusal(
                            RefusalCode::TodoNotAnalyzable,
                            "A rebase todo line does not name a commit id",
                        ));
                    }
                }
            }
            Some("drop" | "break" | "label" | "update-ref" | "noop") => {}
            _ => {
                return Err(refusal(
                    RefusalCode::TodoNotAnalyzable,
                    "The rebase todo holds merge, reset or unknown commands whose effect on the working tree GitMiro \
                     does not compute",
                ));
            }
        }
    }
    Ok(commits)
}

/// Full ids of abbreviated or full hexadecimal commit names (only hexadecimal text reaches Git). Those of a rebase are full.
fn resolve(root: &Path, names: &[String]) -> Result<Vec<String>, String> {
    if names.iter().all(|name| is_object_id(name)) {
        return Ok(names.to_vec());
    }
    let input: String = names.iter().map(|name| format!("{name}\n")).collect();
    let output = read_input(
        root,
        &["--no-optional-locks", "cat-file", "--batch-check"],
        Some(input.as_bytes()),
    )?;
    let text = String::from_utf8_lossy(&output);
    let ids: Vec<String> = text
        .lines()
        .filter_map(|line| match line.split(' ').collect::<Vec<_>>()[..] {
            [id, "commit", _] if is_object_id(id) => Some(id.to_owned()),
            _ => None,
        })
        .collect();
    if ids.len() != names.len() {
        return Err("A commit of the sequence cannot be found".to_owned());
    }
    Ok(ids)
}

/// A raw diff, as `written` reads it.
fn raw_diff(
    root: &Path,
    command: &str,
    args: &[&str],
    input: Option<&[u8]>,
) -> Result<Vec<Vec<u8>>, String> {
    let args = [&[command], &RAW_DIFF[..], args].concat();
    Ok(read_input(root, &args, input)?
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(<[u8]>::to_vec)
        .collect())
}

/// Everything the commits change against each of their parents (`-m`), renames as delete plus add.
fn changes_of(root: &Path, commits: &[String]) -> Result<Vec<Vec<u8>>, String> {
    if commits.is_empty() {
        return Ok(Vec::new());
    }
    let input: String = commits.iter().map(|id| format!("{id}\n")).collect();
    let args = ["--stdin", "-r", "-m", "--root", "--no-commit-id"];
    raw_diff(root, "diff-tree", &args, Some(input.as_bytes()))
}

fn changed_between(root: &Path, from: &str, to: &str) -> Result<Vec<Vec<u8>>, String> {
    let changes = raw_diff(root, "diff-tree", &["-r", from, to], None)?;
    Ok(written(root, &changes))
}

pub(crate) fn range_paths(
    root: &Path,
    onto: &str,
    orig_head: &str,
) -> Result<BTreeSet<Vec<u8>>, String> {
    let range = format!("{onto}..{orig_head}");
    let changes = raw_diff(root, "log", &["--format=", "--no-merges", &range], None)?;
    Ok(written(root, &changes).into_iter().collect())
}

/// The staged paths whose index version is exactly the incoming one (the merged heads, the picked commit, the
/// reverted commit's parent): content the operation staged itself. Anything else staged is listed.
fn own_result(root: &Path, observed: &Observed) -> Result<BTreeSet<Vec<u8>>, String> {
    let revisions: Vec<String> = match &observed.state.operation {
        Operation::Merge { heads, .. } => heads.iter().map(|head| head.id.clone()).collect(),
        Operation::Rebase(operation::Rebase { current, .. })
        | Operation::CherryPick(operation::Pick { current, .. }) => {
            current.iter().map(|commit| commit.id.clone()).collect()
        }
        Operation::Revert(pick) => pick
            .current
            .iter()
            .map(|commit| format!("{}^", commit.id))
            .collect(),
        _ => Vec::new(),
    };
    let entry = |record: &[u8]| -> Option<(Vec<u8>, Vec<u8>)> {
        // ls-tree: `<mode> <type> <id>\t<path>`.
        let tab = record.iter().position(|byte| *byte == b'\t')?;
        let words: Vec<&[u8]> = record[..tab].split(|byte| *byte == b' ').collect();
        Some((words.get(2)?.to_vec(), record[tab + 1..].to_vec()))
    };
    let mut own = BTreeSet::new();
    for revision in revisions {
        // A revision without a parent (a reverted root commit) leaves its paths listed.
        let Ok(tree) = read(root, &["ls-tree", "-r", "-z", "--full-tree", &revision]) else {
            continue;
        };
        for (id, path) in tree.split(|byte| *byte == 0).filter_map(entry) {
            if observed.changes.staged.contains(&path) && observed.merged.get(&path) == Some(&id) {
                own.insert(path);
            }
        }
    }
    Ok(own)
}

/// A11: what stands at the paths the action writes and that Git does not track: an ignored file is overwritten
/// (g25, g50, g51, g56), an untracked file stops Git (ar32, g52, g55), a folder holding ignored files is emptied (g53):
/// refused, its extent is not listed. A file where the action needs a folder counts like the file (g54, g57).
fn overwritten(
    root: &Path,
    observed: &Observed,
    writes: &[Vec<u8>],
) -> Result<BTreeSet<Vec<u8>>, Refusal> {
    let untracked = &observed.changes.untracked;
    let (mut seen, mut ignored) = (BTreeSet::new(), BTreeSet::new());
    for path in writes {
        let mut prefixes: Vec<&[u8]> = path
            .iter()
            .enumerate()
            .filter(|(_, byte)| **byte == b'/')
            .map(|(index, _)| &path[..index])
            .collect();
        prefixes.push(path);
        for (depth, candidate) in prefixes.iter().enumerate() {
            let is_leaf = depth == prefixes.len() - 1;
            if !seen.insert(candidate.to_vec()) || observed.tracked.contains(*candidate) {
                continue;
            }
            let shown = display_git_path(candidate);
            let os = os_path(candidate)
                .ok_or_else(|| format!("'{shown}' cannot be checked on this system"))?;
            let metadata = match fs::symlink_metadata(root.join(os)) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => {
                    return Err(format!("'{shown}' cannot be checked ({})", error.kind()).into());
                }
            };
            if !metadata.is_dir() {
                if !untracked.contains(*candidate) {
                    ignored.insert(candidate.to_vec());
                }
                continue;
            }
            if !is_leaf {
                continue; // a folder where a folder is expected
            }
            let mut inside = candidate.to_vec();
            inside.push(b'/');
            if !untracked.iter().any(|path| path.starts_with(&inside))
                || ignored_inside(root, candidate, untracked)?
            {
                return Err(refusal(
                    RefusalCode::DirectoryCollision,
                    format!(
                        "The folder '{shown}' stands where the operation writes a file and may hold ignored files Git \
                         would delete; move it first"
                    ),
                ));
            }
        }
    }
    Ok(ignored)
}

/// Whether a folder holds anything the status does not list as untracked (ignored files, empty folders).
fn ignored_inside(
    root: &Path,
    folder: &[u8],
    untracked: &BTreeSet<Vec<u8>>,
) -> Result<bool, String> {
    let shown = display_git_path(folder);
    let mut stack = vec![(
        folder.to_vec(),
        root.join(os_path(folder).ok_or_else(|| format!("'{shown}' cannot be checked"))?),
    )];
    let mut files = 0usize;
    while let Some((relative, dir)) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|error| format!("'{shown}' cannot be read ({})", error.kind()))?;
        let mut empty = true;
        for entry in entries {
            empty = false;
            files += 1;
            if files > 10_000 {
                return Ok(true); // ponytail: a huge folder is treated as holding ignored files; refused either way.
            }
            let entry =
                entry.map_err(|error| format!("'{shown}' cannot be read ({})", error.kind()))?;
            let name = entry.file_name();
            let mut child = relative.clone();
            child.push(b'/');
            child.extend_from_slice(name.as_encoded_bytes());
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                stack.push((child, entry.path()));
            } else if !untracked.contains(&child) {
                return Ok(true);
            }
        }
        if empty {
            return Ok(true);
        }
    }
    Ok(false)
}

// ---------------------------------------------------------------------------------------------------------------------
// Message
// ---------------------------------------------------------------------------------------------------------------------

fn kind_name(operation: &Operation) -> Option<&'static str> {
    Some(match operation {
        Operation::Merge { .. } => "merge",
        Operation::Rebase(_) => "rebase",
        Operation::CherryPick(_) => "cherry-pick",
        Operation::Revert(_) => "revert",
        _ => return None,
    })
}

/// Two blank lines, which Git removes from the end of a message: GitMiro wrote this one, so it has no comment of Git.
const OURS: &str = "\n\n\n";

/// The message that Git keeps for the commit, without the comments it adds.
fn proposed_message(root: &Path, observed: &Observed) -> Result<Option<String>, String> {
    let (message, commit) = match &observed.state.operation {
        Operation::Merge { message, .. } => (message, None),
        Operation::Rebase(rebase) => (&rebase.message, rebase.current.as_ref()),
        Operation::CherryPick(pick) => (&pick.message, pick.current.as_ref()),
        Operation::Revert(pick) => (&pick.message, None),
        _ => return Ok(None),
    };
    let Some(message) = message else {
        return Ok(None);
    };
    let Snapshot { files, config, .. } = &observed.snapshot;
    // The comments that start with the character of `OWN_COMMENTS` are left out already.
    let text = if files.hashes() || !hash_comments(config) || message.ends_with(OURS) {
        message.clone()
    } else {
        // The lines of the commit made again are no comments, even those that start with `#`.
        let own: String = match commit {
            Some(commit) if !message.contains('\u{FFFD}') => {
                let args = ["log", "-1", "--encoding=UTF-8", "--format=%B", &commit.id];
                let text = String::from_utf8_lossy(&read(root, &args)?).into_owned();
                let lines = text.split_inclusive('\n');
                // Git leaves out the blank ones at the start.
                lines.skip_while(|line| line.trim().is_empty()).collect()
            }
            _ => String::new(),
        };
        let own = own.trim_end_matches('\n');
        let own = if message.starts_with(own) {
            own.len()
        } else {
            0
        };
        let (own, added) = message.split_at(own);
        let added = added.split_inclusive('\n');
        let added: String = added.filter(|line| !line.starts_with('#')).collect();
        format!("{own}{added}")
    };
    let text = text.trim_matches('\n');
    Ok((!text.is_empty()).then(|| format!("{text}\n")))
}

/// Whether Git takes the lines that start with `#` for comments and removes them from a message, as it does by default.
/// Otherwise the message is shown as its file has it, which is what Git commits.
fn hash_comments(config: &[u8]) -> bool {
    let is = |key, values: &[&str]| {
        let value = config_value(config, key).flatten();
        value.is_none_or(|value| values.contains(&value.as_str()))
    };
    is("core.commentChar", &["#"])
        && is("core.commentString", &["#"])
        && is("commit.cleanup", &["strip", "default"])
}

/// Only when Continue makes the commit itself: after a manual commit in a sequence there is no message to write (GM-112).
fn message_editable(operation: &Operation, action: Action) -> bool {
    action == Action::Continue
        && match operation {
            Operation::Merge { .. } => true,
            Operation::CherryPick(pick) | Operation::Revert(pick) => !pick.stopped_after_commit,
            _ => false,
        }
}

// ---------------------------------------------------------------------------------------------------------------------
// Execution, readback
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OutcomeKind {
    /// Git ran and the operation is over (Abort: HEAD is back where Git keeps it).
    Completed,
    /// Git ran and the operation is still in progress: a later stop, or Git refused and nothing changed.
    Stopped,
    /// Nothing ran: the matrix refuses it, the page showed another step, or it would lose something.
    Refused,
    /// Git ran, changed the repository and did not end where the action leads.
    FailedPartway,
    /// The result cannot be established (timeout, readback failure, unexpected state).
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Detail {
    NewConflict,
    /// The operation moved to a later step before stopping or failing (ar32, ac30, g37, g86).
    AdvancedPartially,
    HookRejected {
        hook: String,
    },
    SignatureFailed,
    CommitBecameEmpty,
    /// A14: the autostash could not be applied; Git kept it as this stash entry.
    AutostashKept {
        stash: Option<String>,
        conflicts: bool,
    },
    Timeout,
    /// Git exited 0 but HEAD is not where the action leads (ac25).
    NoExpectedEffect,
    ReadbackFailed {
        message: String,
    },
    /// Issue #84: the local version of a file marked assume-unchanged, and where its copy is.
    NotPutBack {
        message: String,
    },
    /// GitMiro wrote the message to MERGE_MSG before running Git.
    MessageWritten,
    /// Git exited non-zero and nothing changed.
    GitRefused,
}

#[derive(Debug, Serialize)]
pub(crate) struct Summary {
    pub(crate) head: Option<String>,
    pub(crate) head_ref: Option<String>,
    pub(crate) stash: Option<String>,
    pub(crate) operation: OperationState,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub(crate) struct Differences {
    pub(crate) head: bool,
    pub(crate) head_ref: bool,
    /// Refs created, deleted or moved (at most 100 names).
    pub(crate) refs: Vec<String>,
    pub(crate) operation_files: bool,
    pub(crate) index: bool,
    pub(crate) worktree: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct Outcome {
    pub(crate) kind: OutcomeKind,
    pub(crate) action: Action,
    pub(crate) details: Vec<Detail>,
    pub(crate) refusal: Option<Refusal>,
    pub(crate) command: Option<String>,
    pub(crate) exit_code: Option<i32>,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
    pub(crate) before: Option<Summary>,
    pub(crate) after: Option<Summary>,
    pub(crate) differences: Option<Differences>,
}

impl Outcome {
    /// What the log says of an action that failed, for the page too: one that stops on conflicts did not, nor one that asks.
    pub(crate) fn failure(&self) -> Option<String> {
        let asks = |refusal: &Refusal| refusal.code == RefusalCode::WouldLose;
        if self.refusal.as_ref().is_some_and(asks) {
            return None;
        }
        let failed = |detail| matches!(detail, &Detail::GitRefused | &Detail::NotPutBack { .. });
        if matches!(self.kind, OutcomeKind::Completed | OutcomeKind::Stopped)
            && !self.details.iter().any(failed)
        {
            return None;
        }
        let command = self.command.as_deref().unwrap_or("not run");
        let mut lines = vec![format!("{command}: {:?}", self.kind)];
        lines.extend(self.refusal.iter().map(|refusal| refusal.message.clone()));
        lines.extend(self.details.iter().filter_map(|detail| match detail {
            Detail::HookRejected { .. } => None, // `TraceFile` told the log
            // Not as `{:?}`: the log would not find what Git printed under its escapes.
            Detail::ReadbackFailed { message } | Detail::NotPutBack { message } => {
                Some(message.clone())
            }
            detail => Some(format!("{detail:?}")),
        }));
        lines.extend([self.stdout.clone(), self.stderr.clone()]);
        Some(lines.join("\n"))
    }
}

fn refused(action: Action, refusal: Refusal) -> Outcome {
    Outcome {
        kind: OutcomeKind::Refused,
        action,
        details: Vec::new(),
        refusal: Some(refusal),
        command: None,
        exit_code: None,
        stdout: String::new(),
        stderr: String::new(),
        before: None,
        after: None,
        differences: None,
    }
}

fn summary(observed: &Observed) -> Summary {
    Summary {
        head: observed.snapshot.head.clone(),
        head_ref: observed.snapshot.head_ref.clone(),
        stash: ref_id(&observed.snapshot.refs, "refs/stash"),
        operation: observed.state.clone(),
    }
}

fn refs_map(refs: &[u8]) -> BTreeMap<&[u8], &[u8]> {
    refs.split(|byte| *byte == b'\n')
        .filter_map(|line| {
            let name = line.split(|byte| *byte == 0).next()?;
            (!name.is_empty()).then_some((name, line))
        })
        .collect()
}

fn ref_id(refs: &[u8], name: &str) -> Option<String> {
    refs_map(refs)
        .get(name.as_bytes())
        .and_then(|line| line.split(|byte| *byte == 0).nth(1))
        .map(|id| String::from_utf8_lossy(id).into_owned())
}

/// Checks a message the page sends for Continue: text Git can use as is (no NUL, not only blanks).
fn checked_message(message: &str) -> Result<(), Refusal> {
    if message.len() > MAX_MESSAGE || message.contains('\0') || message.trim().is_empty() {
        return Err(refusal(
            RefusalCode::InvalidMessage,
            "The commit message is empty, too long or holds a NUL",
        ));
    }
    Ok(())
}

/// Writes the message of an operation, or removes it for `None`, only if it is a regular file or absent (never a link).
fn write_message(path: &Path, message: Option<&[u8]>) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.is_file() => {
            return Err("The saved message is not a regular file".to_owned());
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound && message.is_none() => return Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "The saved message cannot be read ({})",
                error.kind()
            ));
        }
    }
    match message {
        Some(message) => fs::write(path, message),
        None => fs::remove_file(path),
    }
    .map_err(|error| format!("The saved message cannot be written ({})", error.kind()))
}

/// What Git's trace2 events say about the hooks and signing programs it ran.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Trace {
    failed_hooks: Vec<String>,
    signing_failed: bool,
}

/// Where Git writes its trace2 events while a command runs.
pub(crate) struct TraceFile(PathBuf);

impl TraceFile {
    pub(crate) fn of(command: &mut Command) -> Self {
        let path =
            std::env::temp_dir().join(format!("gitmiro-gm110-{}.json", uuid::Uuid::new_v4()));
        command.env("GIT_TRACE2_EVENT", &path);
        Self(path)
    }

    /// What it says once the command `ran`. The log is told which hooks made it fail (issue #71).
    pub(crate) fn read(self, ran: &Result<(Output, bool), String>) -> Trace {
        let trace = fs::File::open(&self.0)
            .map(|file| parse_trace(io::BufReader::new(io::Read::take(file, MAX_TRACE))))
            .unwrap_or_default();
        let _ = fs::remove_file(&self.0);
        if matches!(ran, Ok((output, _)) if !output.status.success()) {
            log::hooks_failed(&trace.failed_hooks);
        }
        trace
    }
}

/// Reads the events line by line: a line that is not valid JSON (cut at the size limit, foreign) is skipped, and
/// non-UTF-8 bytes (raw paths in an argv) are replaced, so the other events still count.
fn parse_trace(reader: impl io::BufRead) -> Trace {
    let mut started: HashMap<(String, i64), serde_json::Value> = HashMap::new();
    let mut trace = Trace::default();
    for line in reader.split(b'\n') {
        let Ok(line) = line else {
            break;
        };
        let Ok(event) = serde_json::from_str::<serde_json::Value>(&String::from_utf8_lossy(&line))
        else {
            continue;
        };
        let key = (
            event["sid"].as_str().unwrap_or_default().to_owned(),
            event["child_id"].as_i64().unwrap_or(-1),
        );
        match event["event"].as_str() {
            Some("child_start") => {
                started.insert(key, event);
            }
            Some("child_exit") => {
                let Some(start) = started.remove(&key) else {
                    continue;
                };
                if event["code"].as_i64().is_none_or(|code| code == 0) {
                    continue;
                }
                let argv: Vec<&str> = start["argv"]
                    .as_array()
                    .map(|argv| argv.iter().filter_map(|arg| arg.as_str()).collect())
                    .unwrap_or_default();
                if start["child_class"].as_str() == Some("hook") {
                    let hook = start["hook_name"].as_str().unwrap_or("hook").to_owned();
                    if !trace.failed_hooks.contains(&hook) {
                        trace.failed_hooks.push(hook);
                    }
                } else if argv.contains(&"-bsau")
                    || argv.windows(2).any(|pair| pair == ["-Y", "sign"])
                {
                    // gpg / gpgsm (`--status-fd=2 -bsau <key>`), ssh-keygen (`-Y sign`).
                    trace.signing_failed = true;
                }
            }
            _ => {}
        }
    }
    trace
}

struct Run {
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    /// Set when Git was stopped or could not be waited for.
    interrupted: Option<String>,
    trace: Trace,
}

fn run(
    root: &Path,
    kind: &str,
    action: Action,
    hashes: bool,
    timeout: Duration,
) -> Result<Run, String> {
    // A10: only the demonstrated per-call settings; options already recorded by Git for the operation are left alone.
    let mut args = vec![
        "-c",
        "rerere.autoUpdate=false",
        "-c",
        "submodule.recurse=false",
        // Nobody reads the comments for the editor, which some `commit.cleanup` leave in the message.
        "-c",
        "commit.status=false",
    ];
    if hashes {
        args.extend(["-c", operation::OWN_COMMENTS]);
    }
    args.extend([kind, action.flag()]);
    let mut command = git_in(root, &args);
    command
        .env("GIT_EDITOR", ":")
        .env("GIT_SEQUENCE_EDITOR", ":")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(Stdio::null());
    let trace = TraceFile::of(&mut command);
    let prompts = Session::open(&mut command, false);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start Git: {error}"))?;
    let collected = collect_output(
        &mut child,
        Collect {
            stop: Stop::After(timeout),
            prompts,
            ..Collect::default()
        },
    );
    let trace = trace.read(&collected);
    Ok(match collected {
        Ok((output, _)) => Run {
            exit_code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).trim().to_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            interrupted: None,
            trace,
        },
        Err(error) => Run {
            exit_code: None,
            stdout: String::new(),
            stderr: String::new(),
            interrupted: Some(error),
            trace,
        },
    })
}

fn differences(before: &Snapshot, after: &Snapshot) -> Differences {
    let (old, new) = (refs_map(&before.refs), refs_map(&after.refs));
    let refs = old
        .keys()
        .chain(new.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|name| old.get(**name) != new.get(**name))
        .take(MAX_LISTED_REFS)
        .map(|name| String::from_utf8_lossy(name).into_owned())
        .collect();
    Differences {
        head: before.head != after.head,
        head_ref: before.head_ref != after.head_ref,
        refs,
        operation_files: before.files != after.files,
        index: before.index != after.index,
        worktree: before.status != after.status || before.fingerprint != after.fingerprint,
    }
}

/// The autostash of the operation: only the running operation's file exists.
fn autostash_id(files: &Files) -> Option<String> {
    [
        "MERGE_AUTOSTASH",
        "rebase-merge/autostash",
        "rebase-apply/autostash",
    ]
    .into_iter()
    .find_map(|name| files.object_id(name).ok().flatten())
}

/// Where Abort must leave HEAD: the rebased branch at `orig-head`, the sequence's start, or HEAD unchanged.
fn abort_target(before: &Observed) -> Option<(Option<String>, Option<String>)> {
    Some(match &before.state.operation {
        Operation::Rebase(rebase) => (rebase.branch.clone(), Some(rebase.orig_head.clone())),
        Operation::CherryPick(pick) | Operation::Revert(pick) if pick.sequence => (
            before.snapshot.head_ref.clone(),
            before
                .snapshot
                .files
                .object_id("sequencer/head")
                .ok()
                .flatten(),
        ),
        Operation::Merge { .. } | Operation::CherryPick(_) | Operation::Revert(_) => (
            before.snapshot.head_ref.clone(),
            before.snapshot.head.clone(),
        ),
        _ => return None,
    })
}

/// The outcome from the two observations, the exit status and the trace; never from Git's (translated) messages.
fn classify(
    action: Action,
    before: &Observed,
    run: &Run,
    after: &Observed,
    changed: bool,
) -> (OutcomeKind, Vec<Detail>) {
    let mut details = Vec::new();
    for hook in &run.trace.failed_hooks {
        details.push(Detail::HookRejected { hook: hook.clone() });
    }
    if run.trace.signing_failed {
        details.push(Detail::SignatureFailed);
    }
    if run.interrupted.is_some() {
        // A15: Git was killed; whatever it did before stays, and the readback alone cannot say whether it finished.
        details.push(Detail::Timeout);
        return (OutcomeKind::Unknown, details);
    }
    let (old, new) = (&before.state.operation, &after.state.operation);
    let same_operation = std::mem::discriminant(old) == std::mem::discriminant(new);
    let over = matches!(new, Operation::None | Operation::ConflictsOnly);
    let stash_before = ref_id(&before.snapshot.refs, "refs/stash");
    let stash_after = ref_id(&after.snapshot.refs, "refs/stash");
    let autostash_kept = over
        && stash_after != stash_before
        && stash_after.is_some()
        && stash_after == autostash_id(&before.snapshot.files);
    if autostash_kept {
        details.push(Detail::AutostashKept {
            stash: stash_after,
            conflicts: !after.state.conflicts.is_empty(),
        });
    }
    // A later stop the operation itself reached: new conflicts, a step that became empty, an edit stop.
    let mut regular_stop = false;
    if same_operation && changed {
        if !after.state.conflicts.is_empty() {
            details.push(Detail::NewConflict);
            regular_stop = true;
        }
        let empty = match new {
            Operation::Rebase(rebase) => {
                rebase.stop == RebaseStop::Uncommitted && after.changes.staged.is_empty()
            }
            Operation::CherryPick(pick) | Operation::Revert(pick) => {
                pick.current.is_some()
                    && after.changes.staged.is_empty()
                    && after.state.conflicts.is_empty()
            }
            _ => false,
        };
        if empty {
            details.push(Detail::CommitBecameEmpty);
            regular_stop = true;
        }
        if matches!(new, Operation::Rebase(rebase) if rebase.stop == RebaseStop::Edit) {
            regular_stop = true;
        }
        if before.snapshot.head != after.snapshot.head {
            details.push(Detail::AdvancedPartially);
        }
    }
    if run.exit_code != Some(0) {
        if !changed {
            details.push(Detail::GitRefused);
            return (OutcomeKind::Stopped, details);
        }
        let kind = if same_operation && regular_stop {
            OutcomeKind::Stopped
        } else {
            OutcomeKind::FailedPartway
        };
        return (kind, details);
    }
    if over {
        if matches!(new, Operation::ConflictsOnly) && !autostash_kept {
            return (OutcomeKind::Unknown, details);
        }
        if action == Action::Abort
            && abort_target(before).is_none_or(|(head_ref, head)| {
                after.snapshot.head_ref != head_ref || after.snapshot.head != head
            })
        {
            details.push(Detail::NoExpectedEffect);
            return (OutcomeKind::FailedPartway, details);
        }
        return (OutcomeKind::Completed, details);
    }
    if same_operation && action != Action::Abort {
        if changed {
            return (OutcomeKind::Stopped, details);
        }
        details.push(Detail::NoExpectedEffect);
        return (OutcomeKind::FailedPartway, details);
    }
    (OutcomeKind::Unknown, details)
}

/// Git did not run after GitMiro wrote the message: puts it back as it was. Refused when that worked (nothing changed);
/// otherwise the written message is the one change, reported as such.
fn message_not_used(
    action: Action,
    written: Option<(PathBuf, Option<Vec<u8>>)>,
    reason: Refusal,
    before: &Observed,
) -> Result<Outcome, Refusal> {
    let restored = written
        .as_ref()
        .is_none_or(|(path, original)| write_message(path, original.as_deref()).is_ok());
    if restored {
        let message = format!("{}. Nothing was changed", reason.message);
        return Err(refusal(reason.code, message));
    }
    Ok(Outcome {
        kind: OutcomeKind::FailedPartway,
        details: vec![Detail::MessageWritten],
        before: Some(summary(before)),
        ..refused(action, reason)
    })
}

/// Whether the page showed this step of this operation. The conflicts do not count: they are there to be solved.
fn same_step(state: &OperationState, shown: &serde_json::Value) -> bool {
    let state = serde_json::to_value(state).unwrap_or_default();
    [
        "kind",
        "heads",
        "orig_head",
        "step",
        "current",
        "remaining",
        "stopped_after_commit",
    ]
    .iter()
    .all(|key| state.get(key) == shown.get(key))
}

/// Runs the action and tells what came of it. `shown`: the operation as the page shows it, for nothing to run on another step.
/// `message`: what the user typed for the commit. `accepted`: what they agreed to lose, once a refusal has told it. The caller
/// holds the mutation lock, and has refused while a pull runs.
pub(crate) fn run_action(
    root: &Path,
    action: Action,
    shown: &serde_json::Value,
    message: Option<&str>,
    accepted: &[String],
    timeout: Duration,
) -> Outcome {
    attempt(root, action, shown, message, accepted, timeout)
        .unwrap_or_else(|refusal| refused(action, refusal))
}

fn attempt(
    root: &Path,
    action: Action,
    shown: &serde_json::Value,
    message: Option<&str>,
    accepted: &[String],
    timeout: Duration,
) -> Result<Outcome, Refusal> {
    use RefusalCode as C;
    let unread = |error: String| Refusal::from(format!("{error}. Nothing was changed"));
    let mut before = observe(root).map_err(unread)?;
    if !same_step(&before.state, shown) {
        return Err(refusal(
            C::Stale,
            "The operation moved on or ended since this page showed it: look at where it is, then try again. Nothing was \
             changed",
        ));
    }
    let lost = assess(root, &before, action)?;
    let lost: Vec<_> = lost.iter().map(|path| display_git_path(path)).collect();
    if lost.iter().any(|path| !accepted.contains(path)) {
        return Err(Refusal {
            losses: lost,
            ..refusal(
                C::WouldLose,
                "This would lose changes that the operation did not bring. Nothing was changed",
            )
        });
    }
    let proposed = match action {
        Action::Continue => proposed_message(root, &before).map_err(unread)?,
        Action::Skip | Action::Abort => None,
    };
    let proposed = proposed.as_deref();
    let editable = message_editable(&before.state.operation, action);
    let typed = message.filter(|message| Some(*message) != proposed);
    if let Some(message) = typed {
        if !editable {
            return Err(refusal(
                C::InvalidMessage,
                "This action takes no message. Nothing was changed",
            ));
        }
        checked_message(message)?;
    }
    // Issue #73: the commit is signed like any other made here.
    let text = typed.or(proposed).filter(|_| editable);
    let signed = text.map(|text| sign_off::sign_as_committer(root, text));
    let signed = signed.transpose().map_err(unread)?;
    let message = signed.as_deref().filter(|signed| Some(*signed) != proposed);
    // Some of its letters could not be read: written back like this, they would be lost.
    if typed.is_none() && message.is_some_and(|message| message.contains('\u{FFFD}')) {
        return Err(refusal(
            C::InvalidMessage,
            "The message is not in UTF-8: type it again to sign it off. Nothing was changed",
        ));
    }
    let kind = kind_name(&before.state.operation).expect("an operation the matrix accepts");
    let mut details = Vec::new();
    let (file, path) = if kind == "rebase" {
        let state = before.snapshot.paths.get("rebase-merge");
        ("rebase-merge/message", state.join("message"))
    } else {
        (
            "MERGE_MSG",
            before.snapshot.paths.get("MERGE_MSG").to_owned(),
        )
    };
    // Issue #94: Git would remove the lines that start with `#` with its comments. The message is then written without these,
    // and the next ones start with something else. A message that is not UTF-8 is left to Git.
    let own = before.snapshot.files.hashes();
    let commented = hash_comments(&before.snapshot.config);
    let kept = message.or(proposed).filter(|text| {
        let hashes = commented && text.lines().any(|line| line.starts_with('#'));
        (own || hashes) && !text.contains('\u{FFFD}')
    });
    let hashes = own || kept.is_some();
    // The message as it was, put back if Git cannot run after GitMiro wrote another one.
    let mut written: Option<(PathBuf, Option<Vec<u8>>)> = None;
    if let Some(text) = message.or(kept) {
        let original = before.snapshot.files.bytes(file);
        let original = original.map_err(|error| unread(format!("{file} {error}")))?;
        let original = original.map(<[u8]>::to_vec);
        let text = if kept.is_some() && commented {
            format!("{}{OURS}", text.trim_end_matches('\n'))
        } else {
            text.to_owned()
        };
        write_message(&path, Some(text.as_bytes())).map_err(unread)?;
        written = Some((path, original));
        // So that "Git refused, nothing changed" stays visible.
        before.snapshot.files.wrote(file, text.into_bytes());
        if message.is_some() {
            details.push(Detail::MessageWritten);
        }
    }
    let mut ran = None;
    let kept = hidden::kept(root, |_| {
        ran = Some(run(root, kind, action, hashes, timeout)?);
        Ok(())
    });
    let Some(run) = ran else {
        let error = kept.err().unwrap_or_default();
        return message_not_used(action, written, refusal(C::GitNotStarted, error), &before);
    };
    if let Err(message) = kept {
        details.push(Detail::NotPutBack { message });
    }
    let mut outcome = Outcome {
        kind: OutcomeKind::Unknown,
        action,
        details,
        refusal: None,
        command: Some(format!("git {kind} {}", action.flag())),
        exit_code: run.exit_code,
        stdout: run.stdout.clone(),
        stderr: run
            .interrupted
            .clone()
            .unwrap_or_else(|| run.stderr.clone()),
        before: Some(summary(&before)),
        after: None,
        differences: None,
    };
    match observe(root) {
        Ok(after) => {
            let differences = differences(&before.snapshot, &after.snapshot);
            let (kind, details) = classify(
                action,
                &before,
                &run,
                &after,
                differences != Differences::default(),
            );
            outcome.kind = kind;
            outcome.details.extend(details);
            outcome.differences = Some(differences);
            outcome.after = Some(summary(&after));
        }
        Err(message) => {
            outcome.details.push(Detail::ReadbackFailed { message });
        }
    }
    Ok(outcome)
}

#[cfg(test)]
#[path = "recovery_tests.rs"]
pub(crate) mod tests;
