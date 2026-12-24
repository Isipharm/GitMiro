//! Issue #55: giving up the changes of files or of lines, or deleting a file of the working tree.
//!
//! What is lost here is not in Git, so only what the page listed may go. `git restore` alone does not hold to that: over a
//! folder that took the place of a file it deletes every file in it, also those that a junction leads to, outside the
//! repository; and it deletes a file that took the place of a folder. A status lists the files behind a junction too. So
//! each path is walked first (`reveal::resolve`), without entering any link. Lines are not left to `git apply` either: it
//! writes through a junction, and gives the whole file the line endings of the configuration.

use crate::{
    Collect, Hunk, HunkSelection, LineKind, RepositoryStatus, StatusEntry, StatusFiles, StatusKind,
    change_index,
    conflict_blocks::{open_alone, write_over},
    execute_ok, git_in,
    operation::{Operation, OperationState},
    repository_status,
    reveal::{Revealed, resolve},
    whole_status,
};
use serde::Deserialize;
use std::{
    collections::BTreeSet,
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
/// submodules are never touched; neither are ignored files, which a status does not list. A file still there after its
/// removal was staged is kept: nothing else may hold what it has become. A file that cannot be discarded does not keep
/// the others from it: the error names it.
// ponytail: checked here, then restored by Git: a folder put there in between would be lost.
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
    let named = |entry: &StatusEntry, error: &str| format!("{}: {error}", entry.path);
    if staged {
        change_index(root, &["reset", "--quiet"], &paths(&entries))?;
        entries.retain(|entry| !entry.submodule);
    }

    let mut errors = Vec::new();
    let (new, mut known): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|entry| entry.kind == StatusKind::Added);
    let mut delete_all = |entries: &[&StatusEntry]| {
        for entry in entries {
            let error = delete(root, &entry.path_bytes).err();
            errors.extend(error.map(|error| named(entry, &error)));
        }
    };
    delete_all(&new);
    if action == Discard::Delete {
        delete_all(&known);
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
    if action != Discard::Delete {
        // Git sees no file where a folder or a junction stands, and would delete what it holds.
        let missing: BTreeSet<_> = status
            .unstaged
            .iter()
            .filter(|entry| entry.kind == StatusKind::Removed)
            .map(|entry| &entry.path_bytes)
            .collect();
        known.retain(|entry| {
            let error = match standing(root, &entry.path_bytes) {
                Ok(Some(_)) if missing.contains(&entry.path_bytes) => {
                    "a folder has taken its place; move or delete it first".to_owned()
                }
                Ok(item) => return item.is_none() || !staged || entry.kind != StatusKind::Removed,
                Err(error) => error,
            };
            errors.push(named(entry, &error));
            false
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
pub(crate) fn standing(root: &Path, path_bytes: &[u8]) -> Result<Option<PathBuf>, String> {
    match resolve(root, path_bytes, |path| fs::symlink_metadata(path))?.1 {
        Ok(item) => Ok(Some(item)),
        Err(Revealed::Missing) => Ok(None),
        Err(_) => Err("a file or a link stands in the place of its folder".to_owned()),
    }
}

/// Deletes a file or a link, never what a folder holds, then the folders this leaves empty.
pub(crate) fn delete(root: &Path, path_bytes: &[u8]) -> Result<(), String> {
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

/// Takes the selected added lines out of the file and puts the removed ones back; every other byte stays. `selection`
/// has been checked against `hunks`, the unstaged diff of the file.
pub(crate) fn discard_lines(
    root: &Path,
    path_bytes: &[u8],
    hunks: &[Hunk],
    selection: &[HunkSelection],
) -> Result<(), String> {
    const CHANGED: &str = "The lines on disk are not those of the diff: the file has just changed, or Git converts it \
                           (ident, working-tree-encoding). Nothing was changed";
    let file = standing(root, path_bytes)
        .map_err(|error| format!("Nothing was changed: {error}"))?
        .ok_or(CHANGED)?;
    let (handle, old) = open_alone(&file, CHANGED)?;
    let new = without_lines(&old, hunks, selection).ok_or(CHANGED)?;
    write_over(handle, &old, &new, "")
}

/// `None` when a line of the diff is not the one on disk.
fn without_lines(content: &[u8], hunks: &[Hunk], selection: &[HunkSelection]) -> Option<Vec<u8>> {
    let selected: BTreeSet<_> = selection
        .iter()
        .flat_map(|choice| choice.lines.iter().map(|line| (choice.hunk, *line)))
        .collect();
    let on_disk: Vec<&[u8]> = content.split_inclusive(|byte| *byte == b'\n').collect();
    let (mut result, mut next) = (Vec::with_capacity(content.len()), 0);
    for (hunk, hunk_index) in hunks.iter().zip(0..) {
        let kept: Vec<_> = hunk
            .lines
            .iter()
            .filter(|line| line.kind != LineKind::Removed)
            .collect();
        let start = (hunk.new_start as usize).checked_sub(usize::from(!kept.is_empty()))?;
        let shown = on_disk.get(start..start + kept.len())?;
        // The diff does not show a CR that Git converts: the ending is read on disk.
        let endings = shown
            .iter()
            .zip(kept)
            .map(|(bytes, line)| {
                let ending = bytes.strip_prefix(line.text.as_bytes())?;
                let known = if line.no_newline {
                    ending.is_empty()
                } else {
                    matches!(ending, b"\n" | b"\r\n")
                };
                known.then_some(ending)
            })
            .collect::<Option<Vec<_>>>()?;
        result.extend(on_disk.get(next..start)?.concat());
        let mut seen = 0;
        for (line, line_index) in hunk.lines.iter().zip(0..) {
            let selected = selected.contains(&(hunk_index, line_index));
            if line.kind != LineKind::Removed {
                if !selected {
                    result.extend_from_slice(shown[seen]);
                }
                seen += 1;
            } else if selected {
                result.extend_from_slice(line.text.as_bytes());
                if !line.no_newline {
                    // As the line before it ends, else the one after it.
                    // ponytail: LF without such a line (an emptied file), whatever `core.autocrlf` says.
                    let ending = endings
                        .get(seen.saturating_sub(1))
                        .filter(|ending| !ending.is_empty());
                    result.extend_from_slice(ending.copied().unwrap_or(b"\n"));
                }
            }
        }
        next = start + shown.len();
    }
    result.extend(on_disk.get(next..)?.concat());
    Some(result)
}

#[cfg(test)]
#[path = "discard_tests.rs"]
pub(crate) mod tests;
