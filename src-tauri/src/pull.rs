//! Pulling a remote-tracking branch into the current branch (issue #59): a fetch of its remote (GM-93), then the merge or
//! the rebase of `merge.rs`. Never `git pull`, whose settings may ask for something else than what the page showed.

use crate::{
    branches,
    fetch::{self, Context, Outcome},
    git_output, git_text, merge, optional_text, remotes,
};
use std::{
    path::Path,
    sync::{MutexGuard, PoisonError, atomic::Ordering},
};

/// Fetches the branch `refname`, shown at `expected_id`, then merges what its remote has now into the current branch, or
/// rebases the current branch onto it. The rest is said by `merge.rs`. A cancel applies until the merge or the rebase starts.
pub(crate) fn pull(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
    rebase: bool,
    autostash: bool,
    context: &Context,
) -> Result<bool, String> {
    let fetched = fetched(root, refname, expected_id, token, context)
        .map_err(|error| format!("Not pulled: {error}"))?;
    integrated(root, refname, &fetched, token, rebase, autostash, context).map_err(|error| {
        let error = error.replace("Nothing was", "Nothing else was");
        format!("Fetched, but not pulled: {error}")
    })
}

fn lock<'a>(context: &Context<'a>) -> MutexGuard<'a, ()> {
    context
        .mutation
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// The commit of the branch on its remote, which a fetch just brought here.
fn fetched(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
    context: &Context,
) -> Result<String, String> {
    let (name, remotes) = {
        let _mutation = lock(context);
        let branches = branches::checked(root, token)?.branches;
        let branch = branches::find(&branches.remote, refname, expected_id)?;
        (branch.name.clone(), remotes::read(root)?)
    };
    let mut error = format!("no remote fetches '{name}'");
    for (remote, source) in remotes::sources(&remotes, refname) {
        // Required: a branch deleted on the remote is an error, not its last known commit.
        let fetch = fetch::fetch_one(root, &remotes, &remote, false, Some(&source), context);
        if fetch.outcome == Outcome::Fetched {
            // Its first line: the required branch, as the remote has it.
            return git_text(root, &["rev-parse", "--verify", "FETCH_HEAD"]);
        }
        error = fetch.message.unwrap_or_default();
        if !error.contains("couldn't find remote ref") {
            break;
        }
        error = format!("'{name}' no longer exists on '{remote}'");
    }
    Err(error)
}

/// Merges the branch, fetched at `id`, or rebases onto it, unless the repository changed during the fetch.
fn integrated(
    root: &Path,
    refname: &str,
    id: &str,
    token: &str,
    rebase: bool,
    autostash: bool,
    context: &Context,
) -> Result<bool, String> {
    let _mutation = lock(context);
    if context.cancel.load(Ordering::Relaxed) {
        Err("it was cancelled".to_owned())
    } else if rebase {
        signed(root, id)?;
        merge::rebase(root, refname, id, token, autostash)
    } else {
        merge::merge(root, refname, id, token, true, autostash)
    }
}

/// `merge.verifySignatures` for a rebase, where Git ignores it: what a merge refuses must not come in without a word.
fn signed(root: &Path, id: &str) -> Result<(), String> {
    let setting = ["config", "--type=bool", "--get", "merge.verifySignatures"];
    if optional_text(git_output(root, &setting)?)?.as_deref() != Some("true") {
        return Ok(());
    }
    // As a merge: the last commit of the branch, unless it is already here. `git rev-list` ignores `gpg.*` in older versions.
    let new = format!("HEAD..{id}");
    let args = [
        "log",
        "--max-count=1",
        "--no-show-signature",
        "--format=%G?",
        &new,
    ];
    match git_text(root, &args)?.as_str() {
        "" | "G" => Ok(()),
        _ => Err(format!(
            "commit {id} does not have a valid GPG signature, which merge.verifySignatures asks for"
        )),
    }
}

#[cfg(test)]
#[path = "pull_tests.rs"]
mod tests;
