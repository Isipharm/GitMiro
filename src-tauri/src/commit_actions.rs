//! Issue #60: what the page offers on a commit of the history: going to it, making its changes again, undoing them, and
//! moving the current branch to it.

use crate::{
    StatusEntry, StatusKind,
    branches::{self, Head},
    execute_asking, git_in, git_text, hidden, merge,
    operation::CommitRef,
    stash::{compare, names, nothing_lost, nothing_replaced, slow, taken, unmark},
    succeeded, whole_status,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::Path};

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Action {
    /// HEAD goes there, on no branch.
    Detach,
    CherryPick,
    Revert,
    /// The current branch goes there, or the detached HEAD. The index and the files stay as they are.
    Soft,
    /// The index goes there too.
    Mixed,
    /// The index and the files go there too: the local changes are lost.
    Hard,
}

impl Action {
    pub(crate) fn failure(self) -> &'static str {
        match self {
            Action::Detach => "Could not check out the commit",
            Action::CherryPick => "Could not cherry-pick the commit",
            Action::Revert => "Could not revert the commit",
            Action::Soft | Action::Mixed | Action::Hard => "Could not reset to the commit",
        }
    }
}

/// Runs the action on the commit `id`, unless the repository no longer reads as it did for `token`, or a reset would leave
/// other commits behind than the `lost_commits` that were announced. Conflicts leave a cherry-pick or a revert in progress:
/// this is not an error.
pub(crate) fn act(
    root: &Path,
    id: &str,
    token: &str,
    action: Action,
    lost_commits: usize,
) -> Result<(), String> {
    let state = branches::checked(root, token)?;
    branches::known_commit(root, id)?;
    if action != Action::Detach && matches!(state.branches.head, Head::Unborn { .. }) {
        return Err("There is no commit yet. Nothing was changed".to_owned());
    }
    match action {
        Action::Detach => branches::detach(root, &state, id),
        Action::CherryPick => merge::pick(root, id, false),
        Action::Revert => merge::pick(root, id, true),
        // The token does not cover the other branches nor the tags, which may have gone since.
        _ if lost(root, id)?.commit_count != lost_commits => Err(
            "Other commits would be left behind than those shown. Nothing was changed".to_owned(),
        ),
        Action::Soft => reset(root, id, "--soft"),
        Action::Mixed => reset(root, id, "--mixed"),
        Action::Hard => reset_files(root, id),
    }
}

/// The submodules stay as they are, whatever `submodule.recurse` says.
fn reset(root: &Path, id: &str, mode: &str) -> Result<(), String> {
    let args = ["reset", "--quiet", "--no-recurse-submodules", mode, id];
    execute_asking(git_in(root, &args), slow())
        .and_then(succeeded)
        .map(drop)
}

/// The local changes were given up, but nothing else: Git writes the files of the commit over what stands in their place
/// without a word, new or ignored files too.
fn reset_files(root: &Path, id: &str) -> Result<(), String> {
    let status = whole_status(root)?;
    nothing_replaced(root, &status)?;
    let mut tracked: BTreeSet<_> = names(root, &["ls-files", "-z"])?.into_iter().collect();
    // Marked with `git add --intent-to-add`: a new file like the others.
    for entry in status.unstaged {
        if entry.kind == StatusKind::Added {
            tracked.remove(&entry.path_bytes);
        }
    }
    let mut written = compare(root, &["--diff-filter=A", "HEAD", id])?;
    written.retain(|path| !tracked.contains(path) && taken(root, path, &tracked));
    nothing_lost("reset", &written)?;
    hidden::kept(root, |_| {
        unmark(root)?;
        reset(root, id, "--hard")
    })
}

/// What moving the current branch elsewhere loses, or deleting a remote branch.
#[derive(Debug, Default, PartialEq, Serialize)]
pub(crate) struct Lost {
    /// The commits that nothing else holds, but the reflog for a while: how many, and the last ones.
    commit_count: usize,
    commits: Vec<CommitRef>,
    /// The files staged in another version than the one on disk, which only a soft reset keeps.
    staged: BTreeSet<String>,
    /// The files with local changes, that only a hard reset loses. New files stay, unless they are staged.
    files: BTreeSet<String>,
}

/// What moving the current branch to the commit `id` would lose. Changes nothing.
pub(crate) fn lost(root: &Path, id: &str) -> Result<Lost, String> {
    branches::known_commit(root, id)?;
    // Itself, once moved, holds what the commit holds.
    let itself = match branches::head(root)? {
        Head::Attached { name, .. } => name,
        _ => String::new(),
    };
    let itself = format!("--exclude={itself}");
    let left = [
        "HEAD",
        "--not",
        id,
        &itself,
        "--branches",
        "--tags",
        "--remotes",
    ];
    let (commit_count, commits) = commits(root, &left)?;
    let mut status = whole_status(root)?;
    let new = |entry: &StatusEntry| entry.kind == StatusKind::Added;
    status.unstaged.retain(|entry| !new(entry));
    let [staged, unstaged] = [status.staged, status.unstaged].map(|entries| {
        let files = entries.into_iter().filter(|entry| !entry.submodule);
        files.map(|entry| entry.path).collect::<BTreeSet<_>>()
    });
    Ok(Lost {
        commit_count,
        commits,
        staged: &staged & &unstaged,
        files: &staged | &unstaged,
    })
}

/// What deleting the remote branch `refname`, at the commit `id`, would lose (issue #61). Changes nothing.
pub(crate) fn lost_with(root: &Path, refname: &str, id: &str) -> Result<Lost, String> {
    branches::known_commit(root, id)?;
    let itself = refname.strip_prefix("refs/remotes/").unwrap_or(refname);
    let itself = format!("--exclude={itself}");
    let left = [
        id,
        "--not",
        "--branches",
        "--tags",
        &itself,
        // The HEAD of a remote only points to a branch, maybe this one.
        "--exclude=*/HEAD",
        "--remotes",
    ];
    let (commit_count, commits) = commits(root, &left)?;
    Ok(Lost {
        commit_count,
        commits,
        ..Lost::default()
    })
}

/// How many commits these revisions name, and the last ones.
fn commits(root: &Path, revisions: &[&str]) -> Result<(usize, Vec<CommitRef>), String> {
    let count = git_text(root, &[&["rev-list", "--count"], revisions].concat())?;
    let last = ["log", "-z", "--max-count=10", "--format=%H%x00%s"];
    let last = names(root, &[&last, revisions].concat())?;
    let text = |field: &[u8]| String::from_utf8_lossy(field).into_owned();
    let commits = last
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[id, subject]| CommitRef {
            id: text(id),
            subject: Some(text(subject)),
        });
    Ok((
        count.parse().map_err(|_| "Git counted no commits")?,
        commits.collect(),
    ))
}

#[cfg(test)]
#[path = "commit_actions_tests.rs"]
mod tests;
