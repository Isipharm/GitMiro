//! Issue #55: giving up the changes of files, or deleting a file of the working tree. Lines and hunks go through
//! `apply_selection`.
//!
//! What is lost here is not in Git, so only what the page listed may go. `git restore` alone does not hold to that: over a
//! folder that took the place of a file it deletes every file in it, also those that a junction leads to, outside the
//! repository; and it deletes a file that took the place of a folder. A status lists the files behind a junction too. So
//! each path is walked first (`reveal::resolve`), without entering any link.

use crate::{
    Collect, RepositoryStatus, StatusEntry, StatusFiles, StatusKind, change_index, execute_ok,
    git_in,
    operation::{Operation, OperationState},
    repository_status,
    reveal::{Revealed, resolve},
    whole_status,
};
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

/// What to do with the files, and the list they are taken from.
#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Discard {
    /// Staged files go back to the last commit; their unstaged changes are lost too.
    Staged,
    /// Unstaged files go back to what is staged, else to the last commit.
    Unstaged,
    /// Unstaged files are deleted from the working tree; the index keeps them.
    Delete,
}

/// A merge, a rebase and the like have their own Abort. Conflicts alone (a stash that did not apply) are not one.
pub(crate) fn no_operation(state: &OperationState) -> Result<(), String> {
    match state.operation {
        Operation::None | Operation::ConflictsOnly => Ok(()),
        _ => Err(
            "A Git operation is in progress: finish or abort it before discarding changes. Nothing was changed"
                .to_owned(),
        ),
    }
}

/// New files are deleted, with the folders this leaves empty. Conflicts, nested repositories and the folders of
/// submodules are never touched; neither are ignored files, which a status does not list. A file that cannot be
/// discarded does not keep the others from it: the error names it.
pub(crate) fn discard(
    root: &Path,
    action: Discard,
    files: &StatusFiles,
) -> Result<RepositoryStatus, String> {
    let status = whole_status(root)?;
    no_operation(&status.operation)?;
    let staged = action == Discard::Staged;
    let (list, group) = if staged {
        (&status.staged, "staged")
    } else {
        (&status.unstaged, "unstaged")
    };
    let mut entries = files.among(list, group)?;
    entries.retain(|entry| {
        entry.kind != StatusKind::Conflicting
            && !entry.path_bytes.ends_with(b"/")
            && (staged || !entry.submodule)
    });
    if entries.is_empty() {
        return Err("Conflicts, submodules and nested repositories cannot be discarded".to_owned());
    }
    let paths = |entries: &[&StatusEntry]| -> Vec<_> {
        entries
            .iter()
            .map(|entry| entry.path_bytes.clone())
            .collect()
    };
    let named = |entry: &StatusEntry, result: Result<(), String>| {
        result.err().map(|error| format!("{}: {error}", entry.path))
    };
    if staged {
        change_index(root, &["reset", "--quiet"], &paths(&entries))?;
        entries.retain(|entry| !entry.submodule);
    }

    let mut errors = Vec::new();
    let (new, mut known): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|entry| entry.kind == StatusKind::Added);
    for entry in &new {
        errors.extend(named(entry, delete(root, &entry.path_bytes)));
    }
    if !new.is_empty() {
        // The empty entry that `git add --intent-to-add` puts in the index goes with its file. By name: a pathspec would
        // also match what the index holds under a folder that the file replaced.
        let removed = execute_ok(
            git_in(root, &["update-index", "--force-remove", "-z", "--stdin"]),
            Collect {
                input: Some(&paths(&new).join(&0)),
                ..Collect::default()
            },
        );
        errors.extend(removed.err());
    }
    if action == Discard::Delete {
        for entry in &known {
            errors.extend(named(entry, delete(root, &entry.path_bytes)));
        }
    } else {
        known.retain(|entry| {
            let error = named(entry, unobstructed(root, &entry.path_bytes));
            let clear = error.is_none();
            errors.extend(error);
            clear
        });
        errors.extend(change_index(root, &["restore", "--worktree"], &paths(&known)).err());
    }
    match errors.len() {
        0 => repository_status(root),
        1 => Err(format!("Not everything could be discarded. {}", errors[0])),
        count => Err(format!(
            "Not everything could be discarded. {} (and {} more)",
            errors[0],
            count - 1
        )),
    }
}

/// What stands at a listed path, if anything. No link is entered on the way.
fn standing(root: &Path, path_bytes: &[u8]) -> Result<Option<PathBuf>, String> {
    match resolve(root, path_bytes, |path| fs::symlink_metadata(path))?.1 {
        Ok(item) => Ok(Some(item)),
        Err(Revealed::Missing) => Ok(None),
        Err(_) => Err("a file or a link stands in the place of its folder".to_owned()),
    }
}

/// Deletes a file or a link, never what a folder holds, then the folders this leaves empty.
fn delete(root: &Path, path_bytes: &[u8]) -> Result<(), String> {
    let Some(item) = standing(root, path_bytes)? else {
        return Ok(());
    };
    // On Windows, a link to a folder is removed as a folder.
    fs::remove_file(&item)
        .or_else(|error| fs::remove_dir(&item).map_err(|_| error))
        .map_err(|error| error.to_string())?;
    for folder in item
        .ancestors()
        .skip(1)
        .take_while(|folder| *folder != root)
    {
        if fs::remove_dir(folder).is_err() {
            break;
        }
    }
    Ok(())
}

/// Refuses a path that Git could only restore by deleting something else.
// ponytail: checked here, then restored by Git: a folder put there in between would be lost.
fn unobstructed(root: &Path, path_bytes: &[u8]) -> Result<(), String> {
    let Some(item) = standing(root, path_bytes)? else {
        return Ok(());
    };
    let metadata = item.symlink_metadata().map_err(|error| error.to_string())?;
    // A junction is a folder to Git, but not to `Metadata::is_dir`.
    #[cfg(windows)]
    let folder = std::os::windows::fs::MetadataExt::file_attributes(&metadata) & 0x10 != 0;
    #[cfg(not(windows))]
    let folder = metadata.is_dir();
    if folder {
        return Err("a folder has taken its place; move or delete it first".to_owned());
    }
    Ok(())
}

#[cfg(test)]
#[path = "discard_tests.rs"]
mod tests;
