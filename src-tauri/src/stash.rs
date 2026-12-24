//! Issue #56: putting every local change aside, and taking it back, with `git stash`.

use crate::{
    Collect, GIT_COMMIT_TIMEOUT, MAX_HISTORY_REFS_BYTES, RepositoryStatus, Stop,
    branches::Head,
    change_index,
    discard::standing,
    execute, execute_ok, git_in,
    operation::{self, Operation},
    stderr_text, whole_status,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::Path};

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
fn names(root: &Path, args: &[&str]) -> Result<Vec<Vec<u8>>, String> {
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..Collect::default()
    };
    let mut output = execute_ok(git_in(root, args), options)?.stdout;
    output.pop(); // the last NUL
    Ok(if output.is_empty() {
        Vec::new()
    } else {
        output
            .split(|byte| *byte == 0)
            .map(<[u8]>::to_vec)
            .collect()
    })
}

/// The entry of that commit, and its position now.
fn find(root: &Path, id: &str) -> Result<(usize, Stash), String> {
    list(root)?
        .into_iter()
        .enumerate()
        .find(|(_, stash)| stash.id == id)
        .ok_or_else(|| "This stash is no longer in the list. Nothing was changed".to_owned())
}

/// `git stash push` ends a merge without a word (`MERGE_HEAD` is gone), and Git stashes no conflict, nor anything before
/// the first commit.
fn idle(status: &RepositoryStatus) -> Result<(), String> {
    if matches!(status.head, Some(Head::Unborn { .. })) {
        return Err("There is no commit yet. Nothing was changed".to_owned());
    }
    match status.operation.operation {
        Operation::None | Operation::Bisect => Ok(()),
        Operation::ConflictsOnly => {
            Err("Resolve and stage the conflicts first. Nothing was changed".to_owned())
        }
        _ => Err(
            "A Git operation is in progress: finish or abort it first. Nothing was changed"
                .to_owned(),
        ),
    }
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
    // Git cannot stash a file marked with `git add --intent-to-add`. Without its mark, it is a new file like the others.
    let marked = names(
        root,
        &["diff-files", "-z", "--name-only", "--diff-filter=A"],
    )?;
    change_index(root, &["reset", "--quiet"], &marked)?;

    let message = format!("--message={message}");
    let mut args = vec!["stash", "push", "--quiet", "--include-untracked"];
    if message != "--message=" {
        args.push(&message);
    }
    execute_ok(git_in(root, &args), slow()).map(drop)
}

/// Filters run on every file written, as in a commit.
fn slow<'a>() -> Collect<'a> {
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
    let lost = in_the_way(root, &stash, &status)?;
    if let Some(first) = lost.first() {
        let more = match lost.len() - 1 {
            0 => String::new(),
            count => format!(" (and {count} more)"),
        };
        return Err(format!(
            "The stash would overwrite {first}{more}. Commit, move or discard what is there first. Nothing was changed"
        ));
    }
    let mut errors = Vec::new();
    // What was staged is staged again, unless its staging conflicts (Git then does nothing) or other files are staged
    // (Git would unstage them).
    for index in [&["--index"][..], &[]] {
        if !index.is_empty() && !status.staged.is_empty() {
            continue;
        }
        let args = [&["stash", "apply", "--quiet"], index, &[id]].concat();
        let (output, _) = execute(git_in(root, &args), slow())?;
        if output.status.success() {
            return Ok(true);
        }
        if !operation::unmerged(root)?.is_empty() {
            return Ok(false);
        }
        errors.push(stderr_text(&output));
    }
    Err(errors.join("\n"))
}

/// What stands where the stash would write. Git overwrites an ignored file without a word; for anything else it stops, but
/// halfway: the new files of the stash are written even when its other changes are refused, and the other way round.
fn in_the_way(
    root: &Path,
    stash: &Stash,
    status: &RepositoryStatus,
) -> Result<Vec<String>, String> {
    let compare = |filter: &[&str], from: &str| {
        let args = [
            &["diff-tree", "-r", "-z", "--name-only", "--no-renames"],
            filter,
            &[from, &stash.id],
        ];
        names(root, &args.concat())
    };
    let mut lost = Vec::new();
    if let Some(base) = stash.parents.first() {
        let untracked: BTreeSet<_> = compare(&["--diff-filter=A"], "HEAD")?.into_iter().collect();
        // The changes in the folder of a submodule stay there: neither side of a stash touches it.
        let changed: BTreeSet<_> = [&status.staged, &status.unstaged]
            .into_iter()
            .flatten()
            .filter(|entry| !entry.submodule)
            .map(|entry| &entry.path_bytes)
            .collect();
        lost = compare(&[], base)?;
        lost.retain(|path| {
            changed.contains(path) || (untracked.contains(path) && taken(root, path))
        });
    }
    if let Some(new_files) = stash.parents.get(2) {
        let mut new = names(root, &["ls-tree", "-r", "-z", "--name-only", new_files])?;
        new.retain(|path| taken(root, path));
        lost.append(&mut new);
    }
    Ok(lost
        .iter()
        .map(|path| String::from_utf8_lossy(path).into_owned())
        .collect())
}

fn taken(root: &Path, path: &[u8]) -> bool {
    !matches!(standing(root, path), Ok(None))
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
mod tests;
