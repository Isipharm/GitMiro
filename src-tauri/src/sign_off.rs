//! Issue #73: the line that signs the commits made here. It stays where the original app keeps it: a file named `gitnuro`, written
//! as a Git configuration, in the Git folder of the repository (its own for a linked worktree and for a submodule).

use crate::{Collect, execute, git_in, git_text, operation::Paths, optional_text};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const DEFAULT_FORMAT: &str = "Signed-off-by: %user <%email>";

#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct SignOff {
    enabled: bool,
    /// `%user` and `%email` stand for those of the author.
    format: String,
}

fn file(root: &Path) -> Result<PathBuf, String> {
    let message = Paths::read(root)?.get("COMMIT_EDITMSG").to_owned();
    Ok(message.with_file_name("gitnuro"))
}

fn config(root: &Path, file: &Path, args: &[&str]) -> Result<Option<String>, String> {
    let mut command = git_in(root, &["config", "--file"]);
    command.arg(file).args(args);
    optional_text(execute(command, Collect::default())?.0)
}

pub(crate) fn read(root: &Path) -> Result<SignOff, String> {
    let file = file(root)?;
    // The original app leaves an empty one in each repository that it opens.
    let empty = match fs::metadata(&file) {
        Ok(file) => file.len() == 0,
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    };
    let get = |args: &[&str]| {
        if empty {
            return Ok(None);
        }
        config(root, &file, args)
            .map_err(|error| format!("The sign-off of the repository cannot be read: {error}"))
    };
    Ok(SignOff {
        enabled: get(&["--type=bool", "--get", "signoff.enabled"])?.as_deref() == Some("true"),
        format: get(&["--get", "signoff.format"])?
            .filter(|format| !format.is_empty())
            .unwrap_or(DEFAULT_FORMAT.to_owned()),
    })
}

pub(crate) fn save(root: &Path, SignOff { enabled, format }: &SignOff) -> Result<(), String> {
    if format.chars().any(char::is_control) {
        return Err("The sign-off is one line of text. Nothing was changed".to_owned());
    }
    let file = file(root)?;
    let enabled = enabled.to_string();
    for (key, value) in [("signoff.format", format), ("signoff.enabled", &enabled)] {
        config(root, &file, &["--replace-all", key, value])?;
    }
    Ok(())
}

impl SignOff {
    /// The message of a commit with this line at its end, unless it ends with it already; an empty one is left to Git, which
    /// refuses it. Like that of Git, the line goes with the ones of its kind that end the message (`Co-authored-by: …`): after a
    /// blank line, these would not be read any more.
    pub(crate) fn sign(&self, message: &str, name: &str, email: &str) -> String {
        let line = self.format.replace("%user", name).replace("%email", email);
        let (text, line) = (message.trim_end(), line.trim_end()); // as Git leaves them
        let done = text.is_empty() || text == line || text.ends_with(&format!("\n{line}"));
        if !self.enabled || done {
            return message.to_owned();
        }
        let trailer = |line: &str| {
            let key = line.split_once(": ").map(|(key, _)| key);
            line.starts_with("(cherry picked from commit ")
                || key.is_some_and(|key| {
                    key.bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                })
        };
        let (_, last) = text.rsplit_once("\n\n").unwrap_or_default();
        let gap = if !last.is_empty() && last.lines().all(trailer) {
            "\n"
        } else {
            "\n\n"
        };
        format!("{text}{gap}{line}\n")
    }
}

/// For a commit that Git makes at the end of an operation: whoever makes it signs it.
pub(crate) fn sign_as_committer(root: &Path, message: &str) -> Result<String, String> {
    let sign_off = read(root)?;
    if !sign_off.enabled {
        return Ok(message.to_owned());
    }
    // `Name <email> 1767225600 +0100`
    let committer = git_text(root, &["var", "GIT_COMMITTER_IDENT"])?;
    let (name, rest) = committer.split_once(" <").unwrap_or_default();
    let (email, _) = rest.split_once('>').unwrap_or_default();
    Ok(sign_off.sign(message, name, email))
}

#[cfg(test)]
#[path = "sign_off_tests.rs"]
mod tests;
