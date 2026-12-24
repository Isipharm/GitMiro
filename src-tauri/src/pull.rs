//! Pulling a remote-tracking branch into the current branch (issue #59): a fetch of its remote (GM-93), then the merge or
//! the rebase of `merge.rs`. Never `git pull`, whose settings may ask for something else than what the page showed.

use crate::{
    branches,
    fetch::{self, Context, Outcome},
    is_object_id, merge, remotes,
};
use std::{
    fs,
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
    integrated(root, refname, &fetched, token, rebase, autostash, context)
        .map_err(|error| format!("Fetched, but not pulled: {error}"))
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
    let remotes = {
        let _mutation = lock(context);
        let branches = branches::checked(root, token)?.branches;
        branches::find(&branches.remote, refname, expected_id)?;
        remotes::read(root)?
    };
    let mut error = format!("no remote fetches '{refname}'");
    for (remote, source) in remotes::sources(&remotes, refname) {
        // Required: a branch deleted on the remote is an error, not its last known commit.
        let fetch = fetch::fetch_one(root, &remotes, &remote, false, Some(&source), context);
        if fetch.outcome == Outcome::Fetched {
            return fetched_id(root);
        }
        error = fetch.message.unwrap_or_default();
        if !error.contains("couldn't find remote ref") {
            break;
        }
        error = format!("'{source}' no longer exists on '{remote}'");
    }
    Err(error)
}

/// The id of the first line of `FETCH_HEAD`: the `required` ref of `fetch_one`, as the remote advertised it.
fn fetched_id(root: &Path) -> Result<String, String> {
    let path = crate::git_path(root, "FETCH_HEAD")?;
    let text = fs::read_to_string(&path).map_err(|error| format!("FETCH_HEAD: {error}"))?;
    let mut fields = text.lines().next().unwrap_or_default().split('\t');
    match (fields.next(), fields.next()) {
        (Some(id), Some("")) if is_object_id(id) => Ok(id.to_owned()),
        _ => Err("FETCH_HEAD does not hold the fetched branch".to_owned()),
    }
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
        merge::rebase(root, refname, id, token, autostash)
    } else {
        merge::merge(root, refname, id, token, true, autostash)
    }
}

#[cfg(test)]
#[path = "pull_tests.rs"]
mod tests;
