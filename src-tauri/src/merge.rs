//! Issue #57: merging a local or remote-tracking branch into the current one, with `git merge`. Its conflicts are those
//! of any merge: the page resolves them, then continues or aborts it (GM-110).

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, RepositoryStatus,
    branches::{self, Head},
    execute, execute_ok, git_in, git_output,
    operation::{self, Operation},
    optional_text,
    stash::{self, compare, nothing_lost, replaced, slow, taken, unmark},
    stderr_text, stdout_text, whole_status,
};
use std::{collections::BTreeSet, path::Path};

/// Merges the branch `refname`, which must still point to `expected_id`. `fast_forward`: without a merge commit when the
/// current branch has no commit of its own. `autostash`: Git puts the local changes aside, then back once the merge is
/// done or aborted. A merge that stops on conflicts is not an error. Returns whether the changes put aside stay in the
/// stash, because they no longer apply as they were.
pub(crate) fn merge(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
    fast_forward: bool,
    autostash: bool,
) -> Result<bool, String> {
    let state = branches::checked(root, token)?;
    let into = match &state.branches.head {
        Head::Attached { name, .. } => name.as_str(),
        Head::Detached { .. } => "HEAD",
        Head::Unborn { .. } => {
            return Err("There is no commit yet. Nothing was changed".to_owned());
        }
    };
    let listed = if refname.starts_with("refs/heads/") {
        &state.branches.local
    } else {
        &state.branches.remote
    };
    let branch = branches::find(listed, refname, expected_id)?;
    let status = whole_status(root)?;
    if autostash {
        comes_back(root, &status)?;
    }
    let tree = merged_tree(root, expected_id)?;
    nothing_lost("merge", &in_the_way(root, &tree, &status)?)?;
    if autostash {
        unmark(root)?;
    }

    // As the Kotlin application names it.
    let message = format!("--message=Merge branch '{}' into {into}", branch.name);
    // `rerere.autoUpdate` would stage the conflicts it resolves, and the merge would wait with nothing to say why.
    // `--no-squash`, `--commit`: `branch.<name>.mergeOptions` may say otherwise.
    let args = [
        "-c",
        "rerere.autoUpdate=false",
        "merge",
        "--quiet",
        "--no-squash",
        "--commit",
        "--no-edit",
        "--no-overwrite-ignore",
        if fast_forward { "--ff" } else { "--no-ff" },
        if autostash {
            "--autostash"
        } else {
            "--no-autostash"
        },
        &message,
        expected_id,
    ];
    let before = last_stash(root)?;
    let result = execute(git_in(root, &args), slow());
    let after = operation::detect(root, operation::unmerged(root)?)?;
    let error = match result {
        Ok((output, _)) if output.status.success() || !after.conflicts.is_empty() => {
            return Ok(last_stash(root)? != before);
        }
        Ok((output, _)) => [stderr_text(&output), stdout_text(&output)]
            .into_iter()
            .find(|text| !text.is_empty())
            .unwrap_or_else(|| format!("Git merge failed with {}", output.status)),
        Err(error) => error,
    };
    if matches!(after.operation, Operation::Merge { .. }) {
        return Err(format!(
            "{error}\nThe merge is in progress, without its commit: continue or abort it"
        ));
    }
    if after.markers.contains(&"MERGE_AUTOSTASH")
        && let Err(reason) = put_back(root)
    {
        return Err(format!(
            "{error}\nYour local changes stay in the stash: {reason}"
        ));
    }
    Err(error)
}

/// The commit of the last entry of the stash.
fn last_stash(root: &Path) -> Result<Option<String>, String> {
    let args = ["rev-parse", "--verify", "--quiet", "refs/stash"];
    optional_text(git_output(root, &args)?)
}

/// Git may stop between the changes it puts aside and the merge, for want of an identity for example, and leave them out
/// of the stash, where nobody would find them.
fn put_back(root: &Path) -> Result<(), String> {
    execute_ok(git_in(root, &["merge", "--quit"]), Collect::default())?;
    let id = last_stash(root)?.ok_or("they are not in the list")?;
    stash::change(root, &stash::Action::Pop { id })
}

/// Refuses what the autostash of Git would lose: it does not put the index back, and restores the files of the last commit
/// over what took their place.
fn comes_back(root: &Path, status: &RepositoryStatus) -> Result<(), String> {
    if let Some(path) = replaced(root, status)? {
        return Err(format!(
            "Git could not bring back what stands in the place of {path}: stage, move or delete it first. Nothing was changed"
        ));
    }
    let unstaged: BTreeSet<_> = status
        .unstaged
        .iter()
        .filter(|entry| !entry.submodule)
        .map(|entry| &entry.path_bytes)
        .collect();
    let mut staged = status.staged.iter();
    match staged.find(|entry| unstaged.contains(&entry.path_bytes)) {
        Some(entry) => Err(format!(
            "{} is staged in another version than the one on disk, and Git would only bring back the latter: stage the \
             whole file, commit it, or leave the local changes in place. Nothing was changed",
            entry.path
        )),
        None => Ok(()),
    }
}

/// The files as the merge would leave them, conflicts included.
fn merged_tree(root: &Path, id: &str) -> Result<String, String> {
    let args = [
        "merge-tree",
        "--write-tree",
        "-z",
        "--name-only",
        "--no-messages",
        "HEAD",
        id,
    ];
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..slow()
    };
    let (output, _) = execute(git_in(root, &args), options)?;
    match output.status.code() {
        Some(0 | 1) => Ok(stdout_text(&output)
            .split('\0')
            .next()
            .unwrap_or_default()
            .to_owned()),
        Some(129) => Err("Merging here needs Git 2.38 or later. Nothing was changed".to_owned()),
        _ => Err(format!("{}. Nothing was changed", stderr_text(&output))),
    }
}

/// What stands where the merge would add a file. Git overwrites an ignored one without a word, but for a fast-forward,
/// whatever `--no-overwrite-ignore` says.
fn in_the_way(root: &Path, tree: &str, status: &RepositoryStatus) -> Result<Vec<Vec<u8>>, String> {
    // A file that the merge removes makes room for what it adds, unless it has local changes.
    let mut expected: BTreeSet<_> = compare(root, &["--diff-filter=D", "HEAD", tree])?
        .into_iter()
        .collect();
    for entry in status.staged.iter().chain(&status.unstaged) {
        expected.remove(&entry.path_bytes);
    }
    let mut lost = compare(root, &["--diff-filter=A", "HEAD", tree])?;
    lost.retain(|path| taken(root, path, &expected));
    Ok(lost)
}

#[cfg(test)]
#[path = "merge_tests.rs"]
mod tests;
