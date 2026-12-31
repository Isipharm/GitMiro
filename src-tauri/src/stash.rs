//! Issue #56: putting every local change aside, and taking it back, with `git stash`.

use crate::{
    Collect, GIT_COMMIT_TIMEOUT, MAX_HISTORY_REFS_BYTES, RepositoryStatus, StatusKind, Stop,
    branches::Head,
    change_index,
    discard::{delete as delete_file, standing},
    execute, execute_ok, git_in, hidden,
    operation::{self, Operation},
    stderr_text, whole_status,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, fs, path::Path};

/// An entry of the stash, named by its commit: `stash@{n}` changes with each stash made or deleted.
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Stash {
    pub(crate) id: String,
    /// The commit the changes were made on, that of the index, then that of the new files if there were any.
    pub(crate) parents: Vec<String>,
    message: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    /// Every change and new file. Without a message, Git names the stash after the commit they were made on.
    Push {
        message: String,
    },
    /// The stash stays in the list.
    Apply {
        id: String,
    },
    /// Applied, then deleted unless there are conflicts.
    Pop {
        id: String,
    },
    Drop {
        id: String,
    },
}

impl Action {
    pub(crate) fn failure(&self) -> &'static str {
        match self {
            Action::Push { .. } => "Could not stash the changes",
            Action::Apply { .. } => "Could not apply the stash",
            Action::Pop { .. } => "Could not pop the stash",
            Action::Drop { .. } => "Could not delete the stash",
        }
    }
}

pub(crate) fn change(root: &Path, action: &Action) -> Result<(), String> {
    match action {
        Action::Push { message } => push(root, message.trim()),
        Action::Apply { id } => apply(root, id).map(drop),
        Action::Pop { id } => {
            if apply(root, id)? {
                delete(root, id).map_err(|error| {
                    format!("The changes are back, but the stash could not be deleted: {error}")
                })?;
            }
            Ok(())
        }
        Action::Drop { id } => delete(root, id),
    }
}

/// The whole stash, the last entry first.
pub(crate) fn list(root: &Path) -> Result<Vec<Stash>, String> {
    let list = names(
        root,
        &["stash", "list", "-z", "--format=%H%x00%P%x00%gs%x00%cI"],
    )?;
    let text = |field: &[u8]| String::from_utf8_lossy(field).into_owned();
    Ok(list
        .as_chunks::<4>()
        .0
        .iter()
        .map(|[id, parents, message, date]| Stash {
            id: text(id),
            parents: text(parents)
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            message: text(message),
            date: text(date),
        })
        .collect())
}

/// What Git lists with `-z`.
pub(crate) fn names(root: &Path, args: &[&str]) -> Result<Vec<Vec<u8>>, String> {
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..Collect::default()
    };
    Ok(execute_ok(git_in(root, args), options)?
        .stdout
        .split_inclusive(|byte| *byte == 0)
        .map(|name| name.strip_suffix(&[0]).unwrap_or(name).to_vec())
        .collect())
}

/// The entry of that commit, and its position now.
fn find(root: &Path, id: &str) -> Result<(usize, Stash), String> {
    list(root)?
        .into_iter()
        .enumerate()
        .find(|(_, stash)| stash.id == id)
        .ok_or_else(|| "This stash is no longer in the list. Nothing was changed".to_owned())
}

/// Refuses what needs a commit, no conflict and no operation in progress: `git stash push` for one ends a merge without a word
/// (`MERGE_HEAD` is gone).
pub(crate) fn idle(status: &RepositoryStatus) -> Result<(), String> {
    if matches!(status.head, Some(Head::Unborn { .. })) {
        return Err("There is no commit yet. Nothing was changed".to_owned());
    }
    if !matches!(
        status.operation.operation,
        Operation::None | Operation::Bisect | Operation::ConflictsOnly
    ) {
        return Err(
            "A Git operation is in progress: finish or abort it first. Nothing was changed"
                .to_owned(),
        );
    }
    if !status.operation.conflicts.is_empty() {
        return Err("Resolve and stage the conflicts first. Nothing was changed".to_owned());
    }
    Ok(())
}

fn push(root: &Path, message: &str) -> Result<(), String> {
    let status = whole_status(root)?;
    idle(&status)?;
    // Git leaves submodules and nested repositories in place, and says it is done.
    if [&status.staged, &status.unstaged]
        .into_iter()
        .flatten()
        .all(|entry| entry.submodule || entry.path_bytes.ends_with(b"/"))
    {
        return Err("There is nothing to stash".to_owned());
    }
    nothing_replaced(root, &status)?;

    let message = format!("--message={message}");
    let mut args = vec!["stash", "push", "--quiet", "--include-untracked"];
    if message != "--message=" {
        args.push(&message);
    }
    hidden::kept(root, |hidden| {
        // Git would stop halfway.
        let mut staged = status.staged.iter();
        if let Some(entry) = staged.find(|entry| hidden.contains_key(&entry.path_bytes)) {
            return Err(format!(
                "{} is marked assume-unchanged, and staged in another version than the one on disk: commit or unstage it \
                 first. Nothing was changed",
                entry.path
            ));
        }
        unmark(root)?;
        execute_ok(git_in(root, &args), slow()).map(drop)
    })
}

/// Git cannot stash a file marked with `git add --intent-to-add`. Without its mark, it is a new file like the others.
pub(crate) fn unmark(root: &Path) -> Result<(), String> {
    let marked = names(
        root,
        &["diff-files", "-z", "--name-only", "--diff-filter=A"],
    )?;
    change_index(root, &["reset", "--quiet"], &marked)
}

/// Refuses to stash when the place of a file is taken by something else. Git deletes what is there to put the file back, a
/// nested repository or ignored files too; and a new file, once stashed, cannot be written over the one it replaces. What
/// is staged comes back.
pub(crate) fn nothing_replaced(root: &Path, status: &RepositoryStatus) -> Result<(), String> {
    let mut kept: BTreeSet<_> = status
        .staged
        .iter()
        .map(|entry| entry.path_bytes.clone())
        .collect();
    // Still there but no longer tracked (`git rm --cached`), a file comes back only if Git ignores it.
    for entry in &status.unstaged {
        if entry.kind == StatusKind::Added {
            kept.remove(&entry.path_bytes);
        }
    }
    // A repository that takes the place of a file is a change of type.
    let mut retyped = names(
        root,
        &["diff-index", "-z", "--name-only", "--diff-filter=T", "HEAD"],
    )?;
    retyped.retain(|path| {
        standing(root, path).is_ok_and(|item| {
            item.is_some_and(|item| item.symlink_metadata().is_ok_and(|kind| kind.is_dir()))
        })
    });
    let found = [&status.staged, &status.unstaged]
        .into_iter()
        .flatten()
        .filter(|entry| entry.kind == StatusKind::Removed && !entry.submodule)
        .map(|entry| &entry.path_bytes)
        .find(|path| taken(root, path, &kept))
        .or(retyped.first());
    found.map_or(Ok(()), |path| {
        Err(format!(
            "Git could not bring back what stands in the place of {}: stage, move or delete it first. Nothing was changed",
            String::from_utf8_lossy(path)
        ))
    })
}

/// Filters run on every file written, as in a commit.
pub(crate) fn slow<'a>() -> Collect<'a> {
    Collect {
        stop: Stop::After(GIT_COMMIT_TIMEOUT),
        ..Collect::default()
    }
}

/// Puts the changes back, and leaves the stash in the list; whether there was no conflict.
fn apply(root: &Path, id: &str) -> Result<bool, String> {
    let (_, stash) = find(root, id)?;
    let status = whole_status(root)?;
    idle(&status)?;
    let mut new_files = match stash.parents.get(2) {
        Some(commit) => names(root, &["ls-tree", "-r", "-z", "--name-only", commit])?,
        None => Vec::new(),
    };
    nothing_lost("stash", &in_the_way(root, &stash, &new_files, &status)?)?;
    new_files.retain(|path| matches!(standing(root, path), Ok(None)));
    let mut error = String::new();
    // What was staged is staged again, unless its staging conflicts (Git then does nothing) or other files are staged
    // (Git would unstage them).
    for index in [&["--index"][..], &[]] {
        if !index.is_empty() && !status.staged.is_empty() {
            continue;
        }
        let args = [&["stash", "apply", "--quiet"], index, &[id]].concat();
        let (output, _) = execute(git_in(root, &args), slow())?;
        if output.status.success() {
            if index.is_empty()
                && let Some(path) = staged_apart(root, &stash)?
            {
                return Err(format!(
                    "The changes are back, except what was staged of {path}, which only the stash holds: it stays in the list"
                ));
            }
            return Ok(true);
        }
        if !operation::unmerged(root)?.is_empty() {
            return Ok(false);
        }
        error = stderr_text(&output);
        // Git writes the new files even when it refuses the other changes, for a file renamed since for example.
        for path in &new_files {
            let _ = delete_file(root, path);
        }
    }
    Err(error)
}

/// Refuses an action that would overwrite these paths.
pub(crate) fn nothing_lost(action: &str, lost: &[Vec<u8>]) -> Result<(), String> {
    let Some(first) = lost.first() else {
        return Ok(());
    };
    let more = match lost.len() - 1 {
        0 => String::new(),
        count => format!(" (and {count} more)"),
    };
    Err(format!(
        "The {action} would overwrite {}{more}. Commit, move or discard what is there first. Nothing was changed",
        String::from_utf8_lossy(first)
    ))
}

/// What going from one commit to another, the last two arguments, writes or deletes.
pub(crate) fn compare(root: &Path, args: &[&str]) -> Result<Vec<Vec<u8>>, String> {
    let args = [&["diff-tree", "-r"], &RAW_DIFF[..], args].concat();
    Ok(written(root, &names(root, &args)?))
}

/// The diff that `written` reads: short ids, as the output is limited, and every submodule, whatever `.gitmodules` says.
pub(crate) const RAW_DIFF: [&str; 5] = [
    "-z",
    "--raw",
    "--abbrev=4",
    "--no-renames",
    "--ignore-submodules=none",
];

/// The paths of a raw diff, where each one follows its modes (`:<old> <new> ...`), but for the submodules whose folder is
/// there: Git leaves it as it is, and takes it back.
pub(crate) fn written(root: &Path, raw: &[Vec<u8>]) -> Vec<Vec<u8>> {
    let kept = |modes: &[u8], path: &[u8]| {
        (modes.get(8..14) == Some(b"160000") || modes.starts_with(b":160000 000000"))
            && matches!(standing(root, path), Ok(Some(item)) if item.is_dir() && !item.is_symlink())
    };
    let entries = raw.as_chunks::<2>().0.iter();
    let entries = entries.filter(|[modes, path]| !kept(modes, path));
    entries.map(|[_, path]| path.clone()).collect()
}

/// A file staged in a version that is not the one it had on disk: only the index of the stash holds it.
fn staged_apart(root: &Path, stash: &Stash) -> Result<Option<String>, String> {
    let [base, index, ..] = stash.parents.as_slice() else {
        return Ok(None);
    };
    let command = ["diff-tree", "-r", "-z", "--name-only", "--no-renames"];
    let paths = |from, to| names(root, &[&command[..], &[from, to]].concat());
    let staged: BTreeSet<_> = paths(base, index)?.into_iter().collect();
    let apart = paths(index, &stash.id)?;
    let found = apart.iter().find(|path| staged.contains(*path));
    Ok(found.map(|path| String::from_utf8_lossy(path).into_owned()))
}

/// What stands where the stash would write. Git overwrites an ignored file without a word; for anything else it stops, but
/// halfway: the new files of the stash are written even when its other changes are refused, and the other way round.
fn in_the_way(
    root: &Path,
    stash: &Stash,
    new_files: &[Vec<u8>],
    status: &RepositoryStatus,
) -> Result<Vec<Vec<u8>>, String> {
    let [base, index, ..] = stash.parents.as_slice() else {
        return Ok(Vec::new()); // not made by `git stash`, which refuses it
    };
    let paths = |args: &[&str]| compare(root, args).map(BTreeSet::from_iter);
    // The changes in the folder of a submodule stay there: neither side of a stash touches it.
    let changed: BTreeSet<_> = [&status.staged, &status.unstaged]
        .into_iter()
        .flatten()
        .filter(|entry| !entry.submodule)
        .map(|entry| entry.path_bytes.clone())
        .collect();
    // A file that the stash removes, and that is still the one of the last commit, makes room for what it adds. By its
    // index: on Windows and macOS, Git keeps both `f` and `F` in the other tree when `f` is renamed.
    let mut expected: BTreeSet<_> = paths(&["--diff-filter=D", base, index])?;
    let tracked: BTreeSet<_> = paths(&["--diff-filter=D", "HEAD", index])?;
    expected.retain(|path| tracked.contains(path) && !changed.contains(path));
    for path in new_files {
        expected.remove(path);
    }
    let untracked: BTreeSet<_> = paths(&["--diff-filter=A", "HEAD", &stash.id])?;
    let mut lost = compare(root, &[base, &stash.id])?;
    lost.retain(|path| {
        changed.contains(path) || (untracked.contains(path) && taken(root, path, &expected))
    });
    let new_files = new_files.iter().cloned();
    lost.extend(new_files.filter(|path| taken(root, path, &expected)));
    Ok(lost)
}

/// Whether something stands at that path, besides the files expected there: the same one with its name in another case,
/// those of a folder in the place of a file, or a file in the place of a folder.
pub(crate) fn taken(root: &Path, path: &[u8], expected: &BTreeSet<Vec<u8>>) -> bool {
    match standing(root, path) {
        Ok(None) => false,
        // `canonicalize` gives the name on disk, and follows links.
        Ok(Some(item)) => match (root.canonicalize(), item.canonicalize()) {
            (Ok(root), Ok(real)) => item.is_symlink() || !holds_only(&root, &real, expected),
            _ => true,
        },
        Err(_) => {
            let mut bytes = path.iter().enumerate();
            !bytes.any(|(end, byte)| *byte == b'/' && expected.contains(&path[..end]))
        }
    }
}

/// Whether the item is an expected file, or a folder with nothing else in it.
fn holds_only(root: &Path, item: &Path, expected: &BTreeSet<Vec<u8>>) -> bool {
    match fs::symlink_metadata(item) {
        Ok(kind) if kind.is_dir() => fs::read_dir(item).is_ok_and(|entries| {
            let mut entries = entries.peekable();
            entries.peek().is_some()
                && entries
                    .all(|entry| entry.is_ok_and(|entry| holds_only(root, &entry.path(), expected)))
        }),
        Ok(_) => item.strip_prefix(root).is_ok_and(|path| {
            let names = path.iter().map(|name| name.as_encoded_bytes());
            expected.contains(&names.collect::<Vec<_>>().join(&b'/'))
        }),
        Err(_) => false,
    }
}

// ponytail: Git only deletes by position: a stash made by another program between the two commands would go instead. Its
// commit stays in the repository for a while (`git fsck --unreachable`).
fn delete(root: &Path, id: &str) -> Result<(), String> {
    let (position, _) = find(root, id)?;
    let name = format!("stash@{{{position}}}");
    execute_ok(
        git_in(root, &["stash", "drop", "--quiet", &name]),
        Collect::default(),
    )
    .map(drop)
}

#[cfg(test)]
#[path = "stash_tests.rs"]
pub(crate) mod tests;
