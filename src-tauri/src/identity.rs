//! Issue #73: the name and the e-mail written on the commits: those of all the repositories, and those of this one, which replace
//! them.

use crate::{Collect, CommitIdentity, execute, git_in, optional_text, read_identity};
use serde::Serialize;
use std::path::Path;

/// As the page keeps them (`CommitMetadata`).
#[derive(Serialize)]
pub(crate) struct Identities {
    global_identity: CommitIdentity,
    local_identity: CommitIdentity,
}

pub(crate) fn read(root: &Path) -> Result<Identities, String> {
    Ok(Identities {
        global_identity: read_identity(root, "--global"),
        local_identity: read_identity(root, "--local"),
    })
}

/// Saves what changed; an empty value is removed.
pub(crate) fn save(
    root: &Path,
    global: CommitIdentity,
    local: CommitIdentity,
) -> Result<Identities, String> {
    let (global, local) = (checked(global)?, checked(local)?);
    let global = write(root, "--global", &global);
    let local = write(root, "--local", &local);
    Ok(Identities {
        global_identity: global?,
        local_identity: local?,
    })
}

fn checked(CommitIdentity { name, email }: CommitIdentity) -> Result<CommitIdentity, String> {
    let text = |value: Option<String>| value.map(|value| value.trim().to_owned());
    let (name, email) = (text(name), text(email));
    let control = |value: &String| value.chars().any(char::is_control);
    if name.as_ref().is_some_and(control) || email.as_ref().is_some_and(control) {
        return Err(
            "A name or an e-mail holds a character that Git cannot keep. Nothing was changed"
                .to_owned(),
        );
    }
    Ok(CommitIdentity { name, email })
}

/// An empty value is one that is not set.
fn values(CommitIdentity { name, email }: &CommitIdentity) -> [(&'static str, String); 2] {
    [("user.name", name), ("user.email", email)]
        .map(|(key, value)| (key, value.clone().unwrap_or_default()))
}

/// Returns what Git then reads.
fn write(root: &Path, scope: &str, wanted: &CommitIdentity) -> Result<CommitIdentity, String> {
    let now = read_identity(root, scope);
    let mut changed = values(wanted).to_vec();
    changed.retain(|value| !values(&now).contains(value));
    if changed.is_empty() {
        return Ok(now);
    }
    for (key, value) in &changed {
        let args: &[&str] = if value.is_empty() {
            &["config", scope, "--unset-all", key]
        } else {
            &["config", scope, "--replace-all", key, value]
        };
        // Git fails without a word when the file itself has nothing to remove.
        optional_text(execute(git_in(root, args), Collect::default())?.0)?;
    }
    let now = read_identity(root, scope);
    let read = values(&now);
    let other = read
        .iter()
        .find(|value| !changed.contains(value) && changed.iter().any(|(key, _)| *key == value.0));
    match other {
        Some((key, value)) => Err(format!(
            "Saved, but Git still reads “{value}” for {key}: another file that its configuration includes sets it. Change it in that file"
        )),
        None => Ok(now),
    }
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
