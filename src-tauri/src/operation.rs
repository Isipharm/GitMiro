//! GM-109: the Git operation in progress in one worktree (merge, rebase, cherry-pick, revert, am, bisect) and its
//! conflicts, read from the state files Git keeps in that worktree's Git directory (rules from the GM-108 audit,
//! section 5.2; contract in `docs/gm109-operation-detection.md`).
//!
//! Read only: one `rev-parse --git-path` resolves every state path (per worktree, whatever `.git` is; kept while
//! that `.git` stays the same), the files are read directly with a size limit, and at most one `cat-file --batch`
//! checks the object ids they name (another one gives the subjects of the commits of a rebase). Nothing is written,
//! repaired or removed; no editor, hook, network or lazy fetch can run. A state that cannot be read or does not hold
//! together is reported as `Unknown` or `Ambiguous`, never as `None`.

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, execute, execute_ok, git_in, is_object_id, stderr_text,
};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

/// Every path `--git-path` resolves for the detection, the commit message draft and HEAD, in one call.
const NAMES: [&str; 13] = [
    "rebase-merge",
    "rebase-apply",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
    "sequencer",
    "BISECT_LOG",
    "MERGE_MSG",
    "MERGE_AUTOSTASH",
    "index",
    "COMMIT_EDITMSG",
    "HEAD",
];

/// The markers reported in `OperationState::markers`, in this order.
const MARKERS: [&str; 11] = [
    "rebase-merge",
    "rebase-apply",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "REBASE_HEAD",
    "sequencer",
    "BISECT_LOG",
    "MERGE_MSG",
    "MERGE_AUTOSTASH",
    "index.lock",
];

/// One object id per line (`*_HEAD`, `onto`, numbers, names).
const SMALL: u64 = 4 * 1024;
/// `MERGE_HEAD` of an octopus merge, `done`, `git-rebase-todo`, `sequencer/todo`.
const LIST: u64 = 4 * 1024 * 1024;
const MESSAGE: u64 = 1024 * 1024;
/// How many commits of a rebase are told, around the one where it is.
// ponytail: the page says how many others there are; it asks for them the day someone replays that many and looks for one.
const TOLD: usize = 200;

/// In the state of a rebase, by GitMiro: some of its messages have lines that start with `#`. Git takes them for comments, and
/// removes them from a message that it puts together or commits after a stop, unless its comments start with something else:
/// no message has a line that starts with this character.
// ponytail: a terminal that continues such a rebase shows these comments in its editor, and does not remove them.
pub(crate) const HASHES: &str = "gitmiro-hashes";
pub(crate) const OWN_COMMENTS: &str = "core.commentChar=\u{1}";

/// How a state file is read.
#[derive(Clone, Copy)]
enum Kind {
    Dir,
    /// Only whether it exists.
    Presence,
    /// Its bytes, up to this many.
    Read(u64),
}

const TOP: [(&str, Kind); 10] = [
    ("rebase-merge", Kind::Dir),
    ("rebase-apply", Kind::Dir),
    ("sequencer", Kind::Dir),
    ("MERGE_HEAD", Kind::Read(LIST)),
    ("CHERRY_PICK_HEAD", Kind::Read(SMALL)),
    ("REVERT_HEAD", Kind::Read(SMALL)),
    ("REBASE_HEAD", Kind::Presence),
    ("BISECT_LOG", Kind::Presence),
    ("MERGE_MSG", Kind::Read(MESSAGE)),
    ("MERGE_AUTOSTASH", Kind::Read(SMALL)),
];

const IN_DIRS: [(&str, &[(&str, Kind)]); 3] = [
    (
        "rebase-merge",
        &[
            ("head-name", Kind::Read(SMALL)),
            ("onto", Kind::Read(SMALL)),
            ("orig-head", Kind::Read(SMALL)),
            ("msgnum", Kind::Read(SMALL)),
            ("end", Kind::Read(SMALL)),
            ("done", Kind::Read(LIST)),
            ("git-rebase-todo", Kind::Read(LIST)),
            ("amend", Kind::Read(SMALL)),
            ("message", Kind::Read(MESSAGE)),
            ("autostash", Kind::Read(SMALL)),
            ("update-refs", Kind::Presence),
            ("gpg_sign_opt", Kind::Read(SMALL)),
            (HASHES, Kind::Presence),
        ],
    ),
    (
        "rebase-apply",
        &[
            ("applying", Kind::Presence),
            ("rebasing", Kind::Presence),
            ("head-name", Kind::Read(SMALL)),
            ("onto", Kind::Read(SMALL)),
            ("orig-head", Kind::Read(SMALL)),
            ("next", Kind::Read(SMALL)),
            ("last", Kind::Read(SMALL)),
            ("original-commit", Kind::Read(SMALL)),
            ("autostash", Kind::Read(SMALL)),
        ],
    ),
    (
        "sequencer",
        &[
            ("todo", Kind::Read(LIST)),
            ("opts", Kind::Read(SMALL)),
            ("head", Kind::Read(SMALL)),
            ("abort-safety", Kind::Read(SMALL)),
        ],
    ),
];

/// What `root/.git` is, for the `Paths` cache: `None` when it is absent, a link or unreadable (never cached).
fn dot_git_key(root: &Path) -> Option<Vec<u8>> {
    let dot_git = root.join(".git");
    let metadata = fs::symlink_metadata(&dot_git).ok()?;
    if metadata.is_dir() {
        Some(b"dir".to_vec())
    } else if metadata.is_file() && metadata.len() <= SMALL {
        let mut key = b"file:".to_vec();
        key.extend(fs::read(&dot_git).ok()?);
        Some(key)
    } else {
        None
    }
}

/// The state paths of one worktree, as Git resolves them.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Paths(Vec<PathBuf>);

impl Paths {
    /// Git's default `--git-path` format: `$GIT_DIR/<name>`, relative to `root` or absolute. Not
    /// `--path-format=absolute`, which runs realpath and so would follow a marker that is a symbolic link (seen on
    /// Git 2.39.5 and 2.43); the files are then checked without following links (`entry`).
    ///
    /// Resolved once per worktree and kept (16 worktrees at most): the status reads them on every refresh. The entry is
    /// keyed on the root and on what its `.git` is (a folder, or the bytes of a `gitdir:` file), so a worktree that is
    /// recreated or moved is resolved again; a root whose `.git` is neither is resolved every time.
    pub(crate) fn read(root: &Path) -> Result<Self, String> {
        static RESOLVED: Mutex<Vec<(PathBuf, Vec<u8>, Paths)>> = Mutex::new(Vec::new());
        let key = dot_git_key(root);
        let cache = || RESOLVED.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(key) = &key
            && let Some((_, _, paths)) = cache()
                .iter()
                .find(|(known, known_key, _)| known == root && known_key == key)
        {
            return Ok(paths.clone());
        }
        let paths = Self::resolve(root)?;
        if let Some(key) = key {
            let mut cache = cache();
            cache.retain(|(known, _, _)| known != root);
            if cache.len() >= 16 {
                cache.remove(0);
            }
            cache.push((root.to_owned(), key, paths.clone()));
        }
        Ok(paths)
    }

    fn resolve(root: &Path) -> Result<Self, String> {
        let mut args = vec!["--no-optional-locks", "rev-parse"];
        for name in NAMES {
            args.extend(["--git-path", name]);
        }
        let output = execute_ok(git_in(root, &args), Collect::default())?.stdout;
        let invalid = || "Git returned unexpected repository state paths".to_owned();
        let lines: Vec<_> = output
            .strip_suffix(b"\n")
            .ok_or_else(invalid)?
            .split(|byte| *byte == b'\n')
            .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
            .collect();
        // A worktree path holding a newline would add lines: refused, never guessed.
        if lines.len() != NAMES.len() {
            return Err(invalid());
        }
        lines
            .into_iter()
            .map(|line| {
                crate::branches::os_path(line)
                    .map(|path| root.join(path))
                    .ok_or_else(invalid)
            })
            .collect::<Result<_, _>>()
            .map(Self)
    }

    pub(crate) fn get(&self, name: &str) -> &Path {
        &self.0[NAMES
            .iter()
            .position(|known| *known == name)
            .expect("a resolved name")]
    }

    /// `MERGE_HEAD` exists: the commit then concludes a merge, and its message is MERGE_MSG.
    pub(crate) fn merging(&self) -> bool {
        !matches!(
            entry(self.get("MERGE_HEAD"), Kind::Presence),
            Ok(Entry::Absent)
        )
    }

    fn index_lock(&self) -> PathBuf {
        let mut lock = self.get("index").as_os_str().to_owned();
        lock.push(".lock");
        lock.into()
    }
}

#[derive(Debug, PartialEq)]
enum Entry {
    Absent,
    Dir,
    Present,
    File(Vec<u8>),
}

/// A state file as it is now; `Err` explains why it cannot be used (and it still counts as present). Never follows a
/// symbolic link: Git writes none here.
fn entry(path: &Path, kind: Kind) -> Result<Entry, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Entry::Absent),
        Err(error) => return Err(format!("cannot be read ({})", error.kind())),
    };
    let limit = match kind {
        Kind::Dir if metadata.is_dir() => return Ok(Entry::Dir),
        Kind::Dir => return Err("is not a directory".to_owned()),
        _ if !metadata.is_file() => return Err("is not a regular file".to_owned()),
        Kind::Presence => return Ok(Entry::Present),
        Kind::Read(limit) => limit,
    };
    if metadata.len() > limit {
        return Err(format!("is larger than {} KiB", limit / 1024));
    }
    let mut bytes = Vec::new();
    match fs::File::open(path) {
        Ok(file) => file.take(limit + 1).read_to_end(&mut bytes),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Entry::Absent),
        Err(error) => Err(error),
    }
    .map_err(|error| format!("cannot be read ({})", error.kind()))?;
    if bytes.len() as u64 > limit {
        return Err(format!("is larger than {} KiB", limit / 1024));
    }
    Ok(Entry::File(bytes))
}

type Raw = BTreeMap<String, Result<Entry, String>>;

/// The state files as one detection read them (GM-110 snapshots compare them whole, content included).
#[derive(Debug, PartialEq)]
pub(crate) struct Files(Raw);

impl Files {
    /// The bytes of a file read in full; `Ok(None)` when absent, `Err` when it exists but cannot be used.
    pub(crate) fn bytes(&self, name: &str) -> Result<Option<&[u8]>, String> {
        file(&self.0, name)
    }

    /// The first full object id of a file, as the detection checks them.
    pub(crate) fn object_id(&self, name: &str) -> Result<Option<String>, String> {
        oid(&self.0, name)
    }

    /// Whether the comments of Git start with the character of `OWN_COMMENTS`: from the start of the rebase, or since GitMiro
    /// continued the operation with it (issue #94).
    pub(crate) fn hashes(&self) -> bool {
        let own = |name| {
            let bytes = file(&self.0, name).ok().flatten().unwrap_or_default();
            bytes
                .split(|byte| *byte == b'\n')
                .any(|line| line.starts_with(&[1]))
        };
        present(&self.0, &format!("rebase-merge/{HASHES}"))
            || own("MERGE_MSG")
            || own("rebase-merge/message")
    }
}

fn read_raw(paths: &Paths) -> Raw {
    let mut raw = Raw::new();
    for (name, kind) in TOP {
        raw.insert(name.to_owned(), entry(paths.get(name), kind));
    }
    raw.insert(
        "index.lock".to_owned(),
        entry(&paths.index_lock(), Kind::Presence),
    );
    for (dir, files) in IN_DIRS {
        if matches!(raw[dir], Ok(Entry::Dir)) {
            for (file, kind) in files {
                raw.insert(
                    format!("{dir}/{file}"),
                    entry(&paths.get(dir).join(file), *kind),
                );
            }
        }
    }
    raw
}

/// Reads until two reads in a row agree (Git may be writing the files meanwhile); `None` after three changes.
fn stable_read(mut read: impl FnMut() -> Raw) -> Option<Raw> {
    let mut raw = read();
    for _ in 0..3 {
        let again = read();
        if again == raw {
            return Some(raw);
        }
        raw = again;
    }
    None
}

fn present(raw: &Raw, name: &str) -> bool {
    !matches!(raw.get(name), None | Some(Ok(Entry::Absent)))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct CommitRef {
    /// The full object id.
    pub(crate) id: String,
    /// `None` when the commit has no message.
    pub(crate) subject: Option<String>,
}

/// A position written by Git (`msgnum`/`end`, `next`/`last`), never computed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct Step {
    pub(crate) number: u32,
    pub(crate) total: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Backend {
    Merge,
    Apply,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RebaseStop {
    /// Unmerged index entries.
    Conflict,
    /// An `edit` stop (`rebase-merge/amend`).
    Edit,
    /// The step was applied but not committed (an empty commit, a failed hook or signature): `CHERRY_PICK_HEAD`
    /// names the current step.
    Uncommitted,
    Other,
}

/// A commit that a rebase makes again.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Replayed {
    /// Its command in the list of the rebase, long form.
    pub(crate) command: &'static str,
    /// `None` for a merge made without a model.
    pub(crate) id: Option<String>,
    pub(crate) subject: Option<String>,
}

/// How far a rebase is (issue #111), in commits: the other commands of its list do not count.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Progress {
    pub(crate) total: usize,
    pub(crate) done: usize,
    /// At the commit after those that are done, not between two commits.
    pub(crate) stopped: bool,
    /// How many commits come before those told.
    pub(crate) first: usize,
    pub(crate) commits: Vec<Replayed>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Rebase {
    pub(crate) backend: Backend,
    /// The branch being rewritten (`refs/heads/...`); `None` when the rebase started on a detached HEAD.
    pub(crate) branch: Option<String>,
    pub(crate) onto: CommitRef,
    pub(crate) orig_head: String,
    pub(crate) step: Option<Step>,
    /// Merge backend only: the other one names no commit but the current one.
    pub(crate) progress: Option<Progress>,
    /// The todo command of the current step (merge backend), as Git wrote it in `done`, long form.
    pub(crate) command: Option<String>,
    /// The commit of the current step.
    pub(crate) current: Option<CommitRef>,
    pub(crate) stop: RebaseStop,
    /// Edit stop only: HEAD is no longer the commit Git stopped at (the user committed or amended since).
    pub(crate) head_moved: Option<bool>,
    /// `rebase-merge/message`, the message Git keeps for the step (merge backend).
    pub(crate) message: Option<String>,
    pub(crate) autostash: bool,
    pub(crate) update_refs: bool,
    /// Stopped on a `merge` step of `rebase -r` (`MERGE_HEAD` belongs to the rebase).
    pub(crate) merge_step: bool,
}

/// A cherry-pick or a revert.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Pick {
    /// `CHERRY_PICK_HEAD` / `REVERT_HEAD`; `None` when a sequence waits after a manual commit.
    pub(crate) current: Option<CommitRef>,
    /// `MERGE_MSG`, as Git prepared it.
    pub(crate) message: Option<String>,
    /// `sequencer/` exists.
    pub(crate) sequence: bool,
    /// Commands left in `sequencer/todo`, the current one included.
    pub(crate) remaining: Option<u32>,
    /// The sequence has no `*_HEAD`: the user committed the stopped step by hand (c05, v05).
    pub(crate) stopped_after_commit: bool,
    /// `--no-commit`: known only for a sequence (`sequencer/opts`); a single pick or revert does not record it.
    pub(crate) no_commit: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Operation {
    #[default]
    None,
    /// Unmerged entries without any operation (stash pop, squash merge, `cherry-pick -n`).
    ConflictsOnly,
    Merge {
        /// Every commit of `MERGE_HEAD` (several for an octopus merge).
        heads: Vec<CommitRef>,
        message: Option<String>,
        autostash: bool,
    },
    Rebase(Rebase),
    CherryPick(Pick),
    Revert(Pick),
    Am {
        step: Option<Step>,
    },
    Bisect,
    /// Markers of several operations that do not belong together.
    Ambiguous {
        reason: String,
    },
    /// Markers that cannot be read or do not hold together.
    Unknown {
        reason: String,
    },
}

/// Why no Continue, Skip or Abort may be offered at all (A2, A13, D5). `None` does not make every action available:
/// GM-110 decides each one from the state.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Notice {
    Ambiguous,
    Unknown,
    ConflictsOnly,
    Am,
    Bisect,
    /// `rebase -r` stopped on a merge (A13).
    RebaseMergeStep,
    /// A `--no-commit` sequence (A13).
    NoCommit,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) enum ConflictCode {
    DD,
    AU,
    UD,
    UA,
    DU,
    AA,
    UU,
}

/// One index stage of a conflicted path.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct IndexStage {
    pub(crate) mode: String,
    pub(crate) id: String,
}

/// An unmerged path. Stages keep Git's numbers: 1 is the merge base; which side 2 and 3 stand for depends on the
/// operation (during a rebase, 2 is the branch being rebased onto and 3 the commit being replayed).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Conflict {
    pub(crate) path: String,
    pub(crate) path_bytes: Vec<u8>,
    pub(crate) code: ConflictCode,
    pub(crate) stage1: Option<IndexStage>,
    pub(crate) stage2: Option<IndexStage>,
    pub(crate) stage3: Option<IndexStage>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct OperationState {
    #[serde(flatten)]
    pub(crate) operation: Operation,
    /// The markers present (in `MARKERS` order), stale ones included: what the user can be shown.
    pub(crate) markers: Vec<&'static str>,
    /// `BISECT_LOG` exists, alone or next to another operation.
    pub(crate) bisect: bool,
    /// `index.lock` exists: another Git process is writing the index, or one crashed. Never removed here.
    pub(crate) index_locked: bool,
    pub(crate) conflicts: Vec<Conflict>,
    pub(crate) notice_only: Option<Notice>,
}

/// The operation of the worktree at `root`, with its `conflicts` (from the status already read, or `unmerged`).
/// `Err` only when Git cannot resolve the state paths; anything else unreadable is `Unknown`.
pub(crate) fn detect(root: &Path, conflicts: Vec<Conflict>) -> Result<OperationState, String> {
    detect_with_files(root, conflicts).map(|(state, ..)| state)
}

/// `detect`, with the state paths and the files it read (GM-110).
pub(crate) fn detect_with_files(
    root: &Path,
    conflicts: Vec<Conflict>,
) -> Result<(OperationState, Paths, Files), String> {
    let paths = Paths::read(root)?;
    let raw = stable_read(|| read_raw(&paths));
    let operation = match &raw {
        Some(raw) => classify(root, raw, !conflicts.is_empty())
            .unwrap_or_else(|reason| Operation::Unknown { reason }),
        None => Operation::Unknown {
            reason: "the operation files kept changing while they were read".to_owned(),
        },
    };
    let raw = raw.unwrap_or_else(|| read_raw(&paths));
    let state = OperationState {
        notice_only: notice(&operation),
        operation,
        markers: MARKERS
            .into_iter()
            .filter(|name| present(&raw, name))
            .collect(),
        bisect: present(&raw, "BISECT_LOG"),
        index_locked: present(&raw, "index.lock"),
        conflicts,
    };
    Ok((state, paths, Files(raw)))
}

/// The branches a rebase rewrites in any worktree of the repository whose common Git directory is `common` (A9):
/// `head-name` of `rebase-merge/` or `rebase-apply/` in the main worktree's Git directory (the common directory) and
/// in each `worktrees/<id>/`, Git's layout for linked worktrees, plus the branches `rebase-merge/update-refs` will move
/// (`--update-refs`: one ref name, then its old and new ids, per branch). Links are not followed. `Err` when a rebase
/// exists whose branches cannot be read: the caller cannot rule them out.
pub(crate) fn rewritten_branches(common: &Path) -> Result<Vec<String>, String> {
    let mut dirs = vec![common.to_owned()];
    match fs::read_dir(common.join("worktrees")) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry
                    .map_err(|error| format!("worktrees cannot be read ({})", error.kind()))?;
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    dirs.push(entry.path());
                }
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("worktrees cannot be read ({})", error.kind())),
    }
    let mut branches = Vec::new();
    for dir in dirs {
        for rebase in ["rebase-merge", "rebase-apply"] {
            let rebase = dir.join(rebase);
            match entry(&rebase, Kind::Dir) {
                Ok(Entry::Absent) => continue,
                Ok(_) => {}
                Err(reason) => return Err(format!("{} {reason}", rebase.display())),
            }
            // An am session (rebase-apply/applying) rewrites no branch of its own.
            if entry(&rebase.join("applying"), Kind::Presence)? != Entry::Absent {
                continue;
            }
            let mut raw = Raw::new();
            raw.insert(
                "head-name".to_owned(),
                entry(&rebase.join("head-name"), Kind::Read(SMALL)),
            );
            if let Some(branch) = branch(&raw, "head-name")
                .map_err(|reason| format!("{}: {reason}", rebase.display()))?
            {
                branches.push(branch);
            }
            let update_refs = rebase.join("update-refs");
            match entry(&update_refs, Kind::Read(LIST)) {
                Ok(Entry::Absent) => {}
                Ok(Entry::File(bytes)) => {
                    let text = std::str::from_utf8(&bytes)
                        .map_err(|_| format!("{} is not text", update_refs.display()))?;
                    let lines: Vec<_> = text.lines().collect();
                    if lines.len() % 3 != 0
                        || lines
                            .iter()
                            .step_by(3)
                            .any(|line| !line.starts_with("refs/"))
                    {
                        return Err(format!("{} is malformed", update_refs.display()));
                    }
                    branches.extend(lines.iter().step_by(3).map(|line| (*line).to_owned()));
                }
                Ok(_) => return Err(format!("{} is not a file", update_refs.display())),
                Err(reason) => return Err(format!("{} {reason}", update_refs.display())),
            }
        }
    }
    Ok(branches)
}

/// The markers present, without reading or checking their content (branch actions refuse on any of them).
pub(crate) fn markers(root: &Path) -> Result<Vec<&'static str>, String> {
    let raw = read_raw(&Paths::read(root)?);
    Ok(MARKERS
        .into_iter()
        .filter(|name| present(&raw, name))
        .collect())
}

fn notice(operation: &Operation) -> Option<Notice> {
    Some(match operation {
        Operation::Ambiguous { .. } => Notice::Ambiguous,
        Operation::Unknown { .. } => Notice::Unknown,
        Operation::ConflictsOnly => Notice::ConflictsOnly,
        Operation::Am { .. } => Notice::Am,
        Operation::Bisect => Notice::Bisect,
        Operation::Rebase(rebase) if rebase.merge_step => Notice::RebaseMergeStep,
        Operation::CherryPick(pick) | Operation::Revert(pick) if pick.no_commit == Some(true) => {
            Notice::NoCommit
        }
        _ => return None,
    })
}

/// Reads `raw` for one file: `Ok(None)` when absent, `Err` with the reason when it exists but cannot be used.
fn file<'a>(raw: &'a Raw, name: &str) -> Result<Option<&'a [u8]>, String> {
    match raw.get(name) {
        None | Some(Ok(Entry::Absent)) => Ok(None),
        Some(Ok(Entry::File(bytes))) => Ok(Some(bytes)),
        Some(Ok(_)) => Err(format!("{name} is not a regular file")),
        Some(Err(reason)) => Err(format!("{name} {reason}")),
    }
}

fn required<'a>(raw: &'a Raw, name: &str) -> Result<&'a [u8], String> {
    file(raw, name)?.ok_or_else(|| format!("{name} is missing"))
}

fn text(bytes: &[u8], name: &str) -> Result<String, String> {
    std::str::from_utf8(bytes)
        .map(|text| text.trim_end_matches(['\n', '\r']).to_owned())
        .map_err(|_| format!("{name} is not UTF-8"))
}

/// The object id on the first line of `name`.
fn oid(raw: &Raw, name: &str) -> Result<Option<String>, String> {
    file(raw, name)?
        .map(|bytes| {
            let line = text(bytes, name)?;
            let id = line.lines().next().unwrap_or_default().trim();
            if is_object_id(id) {
                Ok(id.to_owned())
            } else {
                Err(format!("{name} does not hold an object id"))
            }
        })
        .transpose()
}

fn required_oid(raw: &Raw, name: &str) -> Result<String, String> {
    oid(raw, name)?.ok_or_else(|| format!("{name} is missing"))
}

fn number(raw: &Raw, name: &str) -> Result<Option<u32>, String> {
    Ok(file(raw, name)?.and_then(|bytes| text(bytes, name).ok()?.trim().parse().ok()))
}

/// Git's progress, only when both numbers read and make sense.
fn step(raw: &Raw, number_name: &str, total_name: &str) -> Result<Option<Step>, String> {
    Ok(
        match (number(raw, number_name)?, number(raw, total_name)?) {
            (Some(number), Some(total)) if number >= 1 && number <= total => {
                Some(Step { number, total })
            }
            _ => None,
        },
    )
}

fn message(raw: &Raw, name: &str) -> Result<Option<String>, String> {
    Ok(file(raw, name)?.map(message_text))
}

/// A message in a file of Git, without the comments that start with the character of `OWN_COMMENTS`.
pub(crate) fn message_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines = text.split_inclusive('\n');
    lines.filter(|line| !line.starts_with('\u{1}')).collect()
}

/// `refs/heads/<name>`, or `None` for `detached HEAD`.
fn branch(raw: &Raw, name: &str) -> Result<Option<String>, String> {
    let head = text(required(raw, name)?, name)?;
    if head == "detached HEAD" {
        Ok(None)
    } else if head.starts_with("refs/") && !head.contains(char::is_whitespace) {
        Ok(Some(head))
    } else {
        Err(format!("{name} does not name a branch"))
    }
}

/// The lines of a todo list that are commands (not comments or blank).
pub(crate) fn commands(bytes: &[u8]) -> impl Iterator<Item = &str> {
    std::str::from_utf8(bytes)
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
}

/// The long name of a todo command, `None` when Git would not know it either.
pub(crate) fn command_name(word: &str) -> Option<&'static str> {
    // `revert` (sequencer only) and `noop` (an empty rebase todo) have no short form.
    const COMMANDS: [(&str, &str); 14] = [
        ("p", "pick"),
        ("r", "reword"),
        ("e", "edit"),
        ("s", "squash"),
        ("f", "fixup"),
        ("x", "exec"),
        ("b", "break"),
        ("d", "drop"),
        ("l", "label"),
        ("t", "reset"),
        ("m", "merge"),
        ("u", "update-ref"),
        ("revert", "revert"),
        ("noop", "noop"),
    ];
    COMMANDS
        .into_iter()
        .find(|(short, long)| word == *short || word == *long)
        .map(|(_, long)| long)
}

/// `(command, commit id)` of a line of the list of a rebase.
fn todo_line(line: &str) -> (Option<&'static str>, Option<String>) {
    let line = line.split('#').next().unwrap_or_default();
    let mut words = line.split_whitespace();
    let command = words.next().and_then(command_name);
    // `pick <id>`, `fixup -C <id>`, `merge -C <id> <label>`: the first full object id after the command.
    let id = words.find(|word| is_object_id(word)).map(str::to_owned);
    (command, id)
}

/// `(command, commit id)` of the last step in `rebase-merge/done`.
fn current_step(raw: &Raw) -> Result<(Option<&'static str>, Option<String>), String> {
    let Some(done) = file(raw, "rebase-merge/done")? else {
        return Ok((None, None));
    };
    Ok(commands(done).last().map(todo_line).unwrap_or_default())
}

/// What `done` and `git-rebase-todo` say of the commits. `None` rather than an error: the operation is known without it.
fn progress(root: &Path, raw: &Raw) -> Option<Progress> {
    let read = |name| -> Vec<_> {
        let bytes = file(raw, name).ok().flatten().unwrap_or_default();
        commands(bytes).collect()
    };
    let replayed = |line: &&str| {
        let (command, id) = todo_line(line);
        let command = command?;
        ["pick", "reword", "edit", "squash", "fixup", "merge"]
            .contains(&command)
            .then_some(Replayed {
                command,
                id,
                subject: None,
            })
    };
    let made = read("rebase-merge/done");
    let left = read("rebase-merge/git-rebase-todo");
    // Git puts a command that it could not start back in its list, and leaves it in `done`.
    let again = !made.is_empty() && made.last() == left.first();
    let left = &left[usize::from(again)..];
    let stopped = made.last().and_then(replayed).is_some();
    let done = made.iter().filter_map(replayed).count() - usize::from(stopped);
    let first = done.saturating_sub(TOLD / 2);
    let all = || made.iter().chain(left).filter_map(replayed);
    let mut commits: Vec<_> = all().skip(first).take(TOLD).collect();
    let ids: Vec<_> = commits.iter().filter_map(|told| told.id.clone()).collect();
    if let Ok((_, subjects)) = self::commits(root, &ids) {
        for told in &mut commits {
            let subject = told.id.as_ref().and_then(|id| subjects.get(id));
            told.subject = subject.cloned().flatten();
        }
    }
    let total = all().count();
    (total > 0).then_some(Progress {
        total,
        done,
        stopped,
        first,
        commits,
    })
}

fn no_commit(raw: &Raw) -> Result<bool, String> {
    Ok(file(raw, "sequencer/opts")?.is_some_and(|bytes| {
        commands(bytes).any(|line| {
            line.split_once('=').is_some_and(|(key, value)| {
                key.trim() == "no-commit"
                    && matches!(
                        value.trim().to_ascii_lowercase().as_str(),
                        "true" | "yes" | "on" | "1"
                    )
            })
        })
    }))
}

fn ambiguous(reason: &str) -> Result<Operation, String> {
    Ok(Operation::Ambiguous {
        reason: reason.to_owned(),
    })
}

fn classify(root: &Path, raw: &Raw, conflicts: bool) -> Result<Operation, String> {
    let rebase_merge = present(raw, "rebase-merge");
    let rebase_apply = present(raw, "rebase-apply");
    let sequencer = present(raw, "sequencer");
    for dir in ["rebase-merge", "rebase-apply", "sequencer"] {
        if let Some(Err(reason)) = raw.get(dir) {
            return Err(format!("{dir} {reason}"));
        }
    }
    let merge_heads = file(raw, "MERGE_HEAD")?
        .map(|bytes| {
            let ids: Vec<_> = commands(bytes).map(str::to_owned).collect();
            if ids.is_empty() || !ids.iter().all(|id| is_object_id(id)) {
                Err("MERGE_HEAD does not hold object ids".to_owned())
            } else {
                Ok(ids)
            }
        })
        .transpose()?;
    let pick_head = oid(raw, "CHERRY_PICK_HEAD")?;
    let revert_head = oid(raw, "REVERT_HEAD")?;
    if rebase_merge && rebase_apply {
        return ambiguous("rebase-merge and rebase-apply both exist");
    }

    // Every id the state names, checked at once below.
    let mut ids: Vec<String> = merge_heads.iter().flatten().cloned().collect();
    ids.extend(pick_head.iter().chain(&revert_head).cloned());
    let mut rebase = None;
    if rebase_merge {
        let onto = required_oid(raw, "rebase-merge/onto")?;
        let orig_head = required_oid(raw, "rebase-merge/orig-head")?;
        let branch = branch(raw, "rebase-merge/head-name")?;
        if !present(raw, "rebase-merge/git-rebase-todo")
            && file(raw, "rebase-merge/done")?.is_none()
        {
            return Err("rebase-merge has neither git-rebase-todo nor done".to_owned());
        }
        let (command, current) = current_step(raw)?;
        let amend = oid(raw, "rebase-merge/amend")?;
        ids.extend([onto.clone(), orig_head.clone()]);
        ids.extend(current.iter().chain(&amend).cloned());
        rebase = Some((
            Backend::Merge,
            branch,
            onto,
            orig_head,
            command,
            current,
            amend,
        ));
    } else if rebase_apply {
        let applying = present(raw, "rebase-apply/applying");
        if applying == present(raw, "rebase-apply/rebasing") {
            return Err("rebase-apply is neither a rebase nor an am session".to_owned());
        }
        if !applying {
            let onto = required_oid(raw, "rebase-apply/onto")?;
            let orig_head = required_oid(raw, "rebase-apply/orig-head")?;
            let branch = branch(raw, "rebase-apply/head-name")?;
            let current = oid(raw, "rebase-apply/original-commit")?;
            ids.extend([onto.clone(), orig_head.clone()]);
            ids.extend(current.clone());
            rebase = Some((Backend::Apply, branch, onto, orig_head, None, current, None));
        }
    }

    let (head_id, commits) = commits(root, &ids)?;
    let commit = |id: &str, name: &str| -> Result<CommitRef, String> {
        let subject = commits
            .get(id)
            .ok_or_else(|| format!("{name} names {id}, which is not a commit here"))?;
        Ok(CommitRef {
            id: id.to_owned(),
            subject: subject.clone(),
        })
    };
    let merge_heads = merge_heads
        .map(|ids| {
            ids.iter()
                .map(|id| commit(id, "MERGE_HEAD"))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let pick_head = pick_head
        .map(|id| commit(&id, "CHERRY_PICK_HEAD"))
        .transpose()?;
    let revert_head = revert_head
        .map(|id| commit(&id, "REVERT_HEAD"))
        .transpose()?;

    if let Some((backend, branch, onto, orig_head, command, current, amend)) = rebase {
        let dir = if backend == Backend::Merge {
            "rebase-merge"
        } else {
            "rebase-apply"
        };
        let onto = commit(&onto, &format!("{dir}/onto"))?;
        commit(&orig_head, &format!("{dir}/orig-head"))?;
        let current = current
            .map(|id| commit(&id, &format!("{dir}/done")))
            .transpose()?;
        let amend = amend
            .map(|id| commit(&id, "rebase-merge/amend"))
            .transpose()?;
        if sequencer {
            return ambiguous("a cherry-pick or revert sequence exists next to the rebase");
        }
        if revert_head.is_some() {
            return ambiguous("REVERT_HEAD exists next to the rebase");
        }
        // A rebase writes CHERRY_PICK_HEAD itself for a step it applied without committing it (r06, ar09): then it
        // names the current step. Any other one is a cherry-pick started by hand inside the rebase (o12).
        let uncommitted = match (&pick_head, &current) {
            (None, _) => false,
            (Some(pick), Some(current)) if backend == Backend::Merge && pick.id == current.id => {
                true
            }
            (Some(_), _) => return ambiguous("CHERRY_PICK_HEAD exists next to the rebase"),
        };
        // MERGE_HEAD belongs to the rebase only on a `merge` step of `rebase -r` (o11); else a merge started by hand
        // inside the rebase (o13).
        let merge_step = merge_heads.is_some();
        if merge_step && command != Some("merge") {
            return ambiguous("MERGE_HEAD exists next to the rebase");
        }
        // The GM-108 order: a step the rebase applied without committing it first, then conflicts, then `edit`.
        let (stop, head_moved) = if uncommitted {
            (RebaseStop::Uncommitted, None)
        } else if conflicts {
            (RebaseStop::Conflict, None)
        } else if let Some(amend) = &amend {
            (
                RebaseStop::Edit,
                Some(head_id.as_deref() != Some(amend.id.as_str())),
            )
        } else {
            (RebaseStop::Other, None)
        };
        let (step, message, autostash, update_refs) = match backend {
            Backend::Merge => (
                step(raw, "rebase-merge/msgnum", "rebase-merge/end")?,
                message(raw, "rebase-merge/message")?,
                present(raw, "rebase-merge/autostash"),
                present(raw, "rebase-merge/update-refs"),
            ),
            Backend::Apply => (
                step(raw, "rebase-apply/next", "rebase-apply/last")?,
                None,
                present(raw, "rebase-apply/autostash"),
                false,
            ),
        };
        return Ok(Operation::Rebase(Rebase {
            backend,
            branch,
            onto,
            orig_head,
            step,
            progress: (backend == Backend::Merge)
                .then(|| progress(root, raw))
                .flatten(),
            command: command.map(str::to_owned),
            current,
            stop,
            head_moved,
            message,
            autostash,
            update_refs,
            merge_step,
        }));
    }
    if rebase_apply {
        // An am session (rebase-apply/applying): another marker next to it is not part of it.
        if merge_heads.is_some() || pick_head.is_some() || revert_head.is_some() || sequencer {
            return ambiguous("another operation's marker exists next to the am session");
        }
        return Ok(Operation::Am {
            step: step(raw, "rebase-apply/next", "rebase-apply/last")?,
        });
    }

    let heads = [
        merge_heads.is_some(),
        pick_head.is_some(),
        revert_head.is_some(),
    ];
    if heads.into_iter().filter(|head| *head).count() > 1 {
        return ambiguous(
            "markers of several operations exist (MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD)",
        );
    }
    // The sequence: its first command decides whether it is a cherry-pick or a revert.
    let sequence = if sequencer {
        let todo = required(raw, "sequencer/todo")?;
        let first = commands(todo)
            .next()
            .and_then(|line| line.split_whitespace().next());
        let verb = match first.and_then(command_name) {
            Some(verb @ ("pick" | "revert")) => verb,
            _ => return Err("sequencer/todo does not start with pick or revert".to_owned()),
        };
        Some((verb, commands(todo).count() as u32, no_commit(raw)?))
    } else {
        None
    };
    if let Some(heads) = merge_heads {
        if sequencer {
            return ambiguous("a cherry-pick or revert sequence exists next to MERGE_HEAD");
        }
        return Ok(Operation::Merge {
            heads,
            message: message(raw, "MERGE_MSG")?,
            autostash: present(raw, "MERGE_AUTOSTASH"),
        });
    }
    let pick = |current: Option<CommitRef>, verb: &str| -> Result<Pick, String> {
        let (remaining, no_commit) = match sequence {
            Some((sequence_verb, _, _)) if sequence_verb != verb => {
                return Err(format!(
                    "sequencer/todo starts with {sequence_verb}, not {verb}"
                ));
            }
            Some((_, remaining, no_commit)) => (Some(remaining), Some(no_commit)),
            None => (None, None),
        };
        Ok(Pick {
            stopped_after_commit: current.is_none() && no_commit == Some(false),
            current,
            message: message(raw, "MERGE_MSG")?,
            sequence: sequencer,
            remaining,
            no_commit,
        })
    };
    let contradiction = |reason: String| Operation::Ambiguous { reason };
    if let Some(head) = pick_head {
        return Ok(pick(Some(head), "pick").map_or_else(contradiction, Operation::CherryPick));
    }
    if let Some(head) = revert_head {
        return Ok(pick(Some(head), "revert").map_or_else(contradiction, Operation::Revert));
    }
    if let Some((verb, ..)) = sequence {
        let state = pick(None, verb)?;
        return Ok(if verb == "pick" {
            Operation::CherryPick(state)
        } else {
            Operation::Revert(state)
        });
    }
    Ok(if present(raw, "BISECT_LOG") {
        Operation::Bisect
    } else if conflicts {
        Operation::ConflictsOnly
    } else {
        Operation::None
    })
}

type Subjects = HashMap<String, Option<String>>;

/// HEAD's commit id (`None` when unborn) and the commits among `ids` with their subjects. One `cat-file --batch`
/// call, no replace refs, no lazy fetch; an id that is not a commit (missing, a tree, a blob) is left out.
fn commits(root: &Path, ids: &[String]) -> Result<(Option<String>, Subjects), String> {
    let (mut head, mut found) = (None, HashMap::new());
    if ids.is_empty() {
        return Ok((head, found));
    }
    // HEAD first: ids were checked by `is_object_id`, so the input holds no revision expression from a file.
    let mut input = b"HEAD\n".to_vec();
    for id in ids {
        input.extend_from_slice(id.as_bytes());
        input.push(b'\n');
    }
    let mut command = git_in(root, &["--no-optional-locks", "cat-file", "--batch"]);
    command
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1");
    let (output, _) = execute(
        command,
        Collect {
            input: Some(&input),
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        },
    )
    .map_err(|error| format!("the commits named by the operation could not be read: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "the commits named by the operation could not be read: {}",
            stderr_text(&output)
        ));
    }
    let malformed = || "Git returned malformed object data".to_owned();
    let mut rest = output.stdout.as_slice();
    for (index, requested) in std::iter::once("HEAD")
        .chain(ids.iter().map(String::as_str))
        .enumerate()
    {
        let end = rest
            .iter()
            .position(|byte| *byte == b'\n')
            .ok_or_else(malformed)?;
        let header = std::str::from_utf8(&rest[..end]).map_err(|_| malformed())?;
        rest = &rest[end + 1..];
        let fields: Vec<_> = header.split(' ').collect();
        let [id, kind, size] = fields.as_slice() else {
            continue; // `<input> missing`, `<input> ambiguous`
        };
        let size: usize = size.parse().map_err(|_| malformed())?;
        let content = rest.get(..size).ok_or_else(malformed)?;
        rest = rest.get(size + 1..).ok_or_else(malformed)?;
        if *kind != "commit" {
            continue;
        }
        if index == 0 {
            head = Some((*id).to_owned());
        } else if *id == requested {
            found.insert(requested.to_owned(), subject(content));
        }
    }
    Ok((head, found))
}

/// The first line of a commit object's message.
fn subject(content: &[u8]) -> Option<String> {
    let start = content.windows(2).position(|pair| pair == b"\n\n")? + 2;
    let line = content[start..].split(|byte| *byte == b'\n').next()?;
    let line = String::from_utf8_lossy(line).trim().to_owned();
    (!line.is_empty()).then_some(line)
}

/// A `u` record of `git status --porcelain=v2 -z`: `u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>`.
pub(crate) fn conflict_record(fields: &[&[u8]]) -> Result<Conflict, String> {
    let malformed = || "Malformed Git status record".to_owned();
    let [_, xy, _, m1, m2, m3, _, h1, h2, h3, path] = fields else {
        return Err(malformed());
    };
    let code = match *xy {
        b"DD" => ConflictCode::DD,
        b"AU" => ConflictCode::AU,
        b"UD" => ConflictCode::UD,
        b"UA" => ConflictCode::UA,
        b"DU" => ConflictCode::DU,
        b"AA" => ConflictCode::AA,
        b"UU" => ConflictCode::UU,
        _ => return Err("Unsupported Git conflict code".to_owned()),
    };
    let stage = |mode: &[u8], id: &[u8]| -> Result<Option<IndexStage>, String> {
        let mode = std::str::from_utf8(mode).map_err(|_| malformed())?;
        let id = std::str::from_utf8(id).map_err(|_| malformed())?;
        if mode.len() != 6 || !mode.bytes().all(|byte| byte.is_ascii_digit()) || !is_object_id(id) {
            return Err(malformed());
        }
        Ok((mode != "000000").then(|| IndexStage {
            mode: mode.to_owned(),
            id: id.to_owned(),
        }))
    };
    Ok(Conflict {
        path: crate::display_git_path(path),
        path_bytes: path.to_vec(),
        code,
        stage1: stage(m1, h1)?,
        stage2: stage(m2, h2)?,
        stage3: stage(m3, h3)?,
    })
}

/// The unmerged paths from `git ls-files -u -z`, for when the status output was cut: the code follows from the
/// stages present, as Git defines it.
pub(crate) fn unmerged(root: &Path) -> Result<Vec<Conflict>, String> {
    let output = execute_ok(
        git_in(root, &["--no-optional-locks", "ls-files", "-u", "-z"]),
        Collect {
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        },
    )?
    .stdout;
    let malformed = || "Git returned an invalid unmerged index entry".to_owned();
    let mut conflicts: Vec<Conflict> = Vec::new();
    for record in output
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
    {
        let tab = record
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or_else(malformed)?;
        let (info, path) = (&record[..tab], &record[tab + 1..]);
        let info = std::str::from_utf8(info).map_err(|_| malformed())?;
        let [mode, id, stage] = info.split(' ').collect::<Vec<_>>()[..] else {
            return Err(malformed());
        };
        if !is_object_id(id) {
            return Err(malformed());
        }
        if conflicts.last().is_none_or(|last| last.path_bytes != path) {
            conflicts.push(Conflict {
                path: crate::display_git_path(path),
                path_bytes: path.to_vec(),
                code: ConflictCode::UU,
                stage1: None,
                stage2: None,
                stage3: None,
            });
        }
        let conflict = conflicts.last_mut().expect("pushed above");
        let slot = match stage {
            "1" => &mut conflict.stage1,
            "2" => &mut conflict.stage2,
            "3" => &mut conflict.stage3,
            _ => return Err(malformed()),
        };
        *slot = Some(IndexStage {
            mode: mode.to_owned(),
            id: id.to_owned(),
        });
    }
    for conflict in &mut conflicts {
        conflict.code = match (
            conflict.stage1.is_some(),
            conflict.stage2.is_some(),
            conflict.stage3.is_some(),
        ) {
            (true, false, false) => ConflictCode::DD,
            (false, true, false) => ConflictCode::AU,
            (true, true, false) => ConflictCode::UD,
            (false, false, true) => ConflictCode::UA,
            (true, false, true) => ConflictCode::DU,
            (false, true, true) => ConflictCode::AA,
            (true, true, true) => ConflictCode::UU,
            (false, false, false) => return Err(malformed()),
        };
    }
    Ok(conflicts)
}

#[cfg(test)]
#[path = "operation_tests.rs"]
mod tests;
