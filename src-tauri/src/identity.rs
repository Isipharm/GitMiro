//! Issue #73: the name and the e-mail written on the commits: those of all the repositories, and those of this one, which replace
//! them.

use crate::{Collect, CommitIdentity, execute, git_in, git_output, optional_text};
use serde::Serialize;
use std::path::Path;

/// As the page keeps them (`CommitMetadata`).
#[derive(Serialize)]
pub(crate) struct Identities {
    pub(crate) global_identity: CommitIdentity,
    pub(crate) local_identity: CommitIdentity,
}

impl Identities {
    /// The one written on a commit made here.
    pub(crate) fn in_use(self) -> CommitIdentity {
        let (local, global) = (self.local_identity, self.global_identity);
        CommitIdentity {
            name: local.name.or(global.name),
            email: local.email.or(global.email),
        }
    }
}

pub(crate) fn read(root: &Path) -> Identities {
    let found = found(root, &[]);
    Identities {
        global_identity: of_scope(&found, |scope| scope == "global"),
        local_identity: of_scope(&found, |scope| scope == "local"),
    }
}

/// That of one file, or of one scope, by the option that names it.
fn read_identity(root: &Path, scope: &str) -> CommitIdentity {
    of_scope(&found(root, &[scope]), |_| true)
}

/// The scope, the key and the value of all that Git finds in one reading; nothing when there is none.
fn found(root: &Path, options: &[&str]) -> Vec<[String; 3]> {
    // --includes: a scope flag turns include.path off by default, but identities are often kept in included files.
    let all = ["config", "--null", "--show-scope", "--includes"];
    let wanted = ["--get-regexp", r"^user\.(name|email)$"];
    let output = git_output(root, &[&all[..], options, &wanted].concat());
    let output = output.map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
    let output = output.unwrap_or_default();
    let fields: Vec<_> = output.split('\0').collect();
    let entries = fields.as_chunks::<2>().0.iter();
    let entries = entries.map(|[scope, entry]| {
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        [scope, key, value.trim_end()].map(str::to_owned)
    });
    entries.collect()
}

/// The last value is the one that counts.
fn of_scope(found: &[[String; 3]], scope: impl Fn(&str) -> bool) -> CommitIdentity {
    let value = |wanted: &str| {
        let mut last = found.iter().rev();
        let entry = last.find(|[of, key, _]| scope(of) && key == wanted);
        entry.map(|[.., value]| value.clone())
    };
    CommitIdentity {
        name: value("user.name"),
        email: value("user.email"),
    }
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
