//! Pulling a remote-tracking branch into the current branch (issue #59): a fetch of its remote (GM-93), then the merge or
//! the rebase of `merge.rs`. Never `git pull`, whose settings may ask for something else than those of GitMiro.

use crate::{
    CANCELLED, branches,
    fetch::{self, Context},
    git_output, git_text, is_object_id, log, merge,
    operation::Paths,
    optional_text, remotes,
    stash::idle,
    whole_status,
};
use std::{
    fs,
    path::Path,
    sync::{PoisonError, atomic::Ordering},
};

/// Fetches the branch `refname`, then merges what its remote has now into the current branch, or rebases the current branch onto
/// it. The rest is said by `merge.rs`. A cancel applies until the merge or the rebase starts.
pub(crate) fn pull(
    root: &Path,
    refname: &str,
    rebase: bool,
    autostash: bool,
    context: &Context,
) -> Result<bool, String> {
    let id = fetched(root, refname, context).map_err(|error| format!("Not pulled: {error}"))?;
    let _mutation = context
        .mutation
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let pulled = if context.cancel.load(Ordering::Relaxed) {
        Err(CANCELLED.to_owned())
    } else if rebase {
        signed(root, &id).and_then(|()| merge::rebase(root, refname, Some(&id), autostash))
    } else {
        merge::merge(root, refname, Some(&id), true, autostash)
    };
    pulled.map_err(|error| {
        let error = error.replace("Nothing was", "Nothing else was");
        format!("Fetched, but not pulled: {error}")
    })
}

/// The commit of the branch on its remote, which a fetch just brought here.
fn fetched(root: &Path, refname: &str, context: &Context) -> Result<String, String> {
    let name = branches::named(refname)?;
    // What the merge or the rebase would refuse anyway does not go to the server first.
    let (status, state) = log::both(|| whole_status(root), || remotes::settings(root));
    idle(&status?)?;
    let state = state?;
    let mut error = format!("no remote fetches '{name}'");
    for (remote, source) in remotes::sources(&state, refname) {
        // Required: a branch deleted on the remote is an error, not its last known commit.
        match fetch::fetch_one(root, &state, &remote, Some(&source), context) {
            // Its first line: the required branch, as the remote has it.
            Ok(()) => return first_fetched(root),
            Err(why) if why.contains("couldn't find remote ref") => {
                error = format!("'{name}' no longer exists on '{remote}'");
            }
            Err(why) => return Err(why),
        }
    }
    Err(error)
}

fn first_fetched(root: &Path) -> Result<String, String> {
    let file = Paths::read(root)?.get("HEAD").with_file_name("FETCH_HEAD");
    let text = fs::read(file).map_err(|error| format!("FETCH_HEAD cannot be read: {error}"))?;
    let id = text.split(|byte| *byte == b'\t').next();
    let id = id.and_then(|id| str::from_utf8(id).ok());
    let id = id.filter(|id| is_object_id(id));
    id.map(str::to_owned)
        .ok_or_else(|| "Git did not say what it fetched".to_owned())
}

/// `merge.verifySignatures` for a rebase, where Git ignores it: what a merge refuses must not come in without a word.
fn signed(root: &Path, id: &str) -> Result<(), String> {
    let setting = ["config", "--type=bool", "--get", "merge.verifySignatures"];
    if optional_text(git_output(root, &setting)?)?.as_deref() != Some("true") {
        return Ok(());
    }
    // As a merge: the last commit of the branch, unless it is already here. `git rev-list` ignores `gpg.*` in older versions.
    let new = format!("HEAD..{id}");
    let args = ["log", "--max-count=1", "--format=%G?", &new];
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
