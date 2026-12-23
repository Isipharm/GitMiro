//! Issue #53: what a commit changed. Read-only: nothing here writes to the repository.

use crate::{
    Collect, FileDiff, FileDiffKind, StatusEntry, StatusKind, check_git_path, diff_command,
    execute, git_in, git_path_os_string, is_object_id, no_preview, parse_file_diff, status_entry,
    stderr_text,
};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    process::{Command, Output},
};

/// What "the changes of a commit" means, whatever the config: a merge against its first parent, the first commit
/// against an empty tree.
const COMMIT_CHANGES: [&str; 3] = [
    "--root",
    "--diff-merges=first-parent",
    "--ignore-submodules=none",
];

#[derive(Debug, Serialize)]
pub(crate) struct CommitDetails {
    id: String,
    parents: Vec<String>,
    author: String,
    email: String,
    date: String,
    subject: String,
    body: String,
    files: Vec<ChangedFile>,
    /// Lines of all the files, a binary file counting none; not complete when `truncated`.
    added: u64,
    removed: u64,
    /// The list of files was cut at the output limit.
    truncated: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct ChangedFile {
    #[serde(flatten)]
    entry: StatusEntry,
    /// The path a rename took away.
    original: Option<StatusEntry>,
}

// ponytail: one Git call for everything, so the message waits for the lines to be counted; count them in a second call if
// commits with huge text files make that slow.
pub(crate) fn commit_details(root: &Path, commit_id: &str) -> Result<CommitDetails, String> {
    let mut command = git_in(root, &["show"]);
    command.args(COMMIT_CHANGES).args([
        "-z",
        "--raw",
        "--numstat",
        "--find-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--diff-algorithm=myers", // as in the file diffs, so that the totals match them
        "--encoding=UTF-8",
        "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%b%x00",
        &revision(commit_id)?,
        "--",
    ]);
    let (output, truncated) = run(command)?;
    parse_details(&output.stdout, truncated)
        .ok_or_else(|| "Git returned an unexpected description of this commit".to_owned())
}

/// The diff of one file of the commit.
pub(crate) fn file_diff(
    root: &Path,
    commit_id: &str,
    file: &ChangedFile,
) -> Result<FileDiff, String> {
    let mut command = diff_command(root, &["show", "--format="]);
    // The path of a file also selects the files below it, when a directory of that name takes its place or leaves it:
    // the kind of its change tells it apart, as one is then removed and the other added.
    command
        .args(COMMIT_CHANGES)
        .args(match file.entry.kind {
            StatusKind::Added => &["--diff-filter=A"][..],
            StatusKind::Removed => &["--diff-filter=D"],
            StatusKind::Renamed => &["--diff-filter=R", "--find-renames"], // wins over --no-renames
            _ => &[],
        })
        .args([&revision(commit_id)?, "--"]);
    for entry in file.original.iter().chain([&file.entry]) {
        check_git_path(&entry.path_bytes)?;
        command.arg(git_path_os_string(&entry.path_bytes)?);
    }
    let (output, truncated) = run(command)?;
    if truncated {
        return Ok(no_preview(FileDiffKind::TooLarge));
    }
    if output.stdout.is_empty() {
        return Err("This commit does not change this file".to_owned());
    }
    Ok(parse_file_diff(output.stdout))
}

/// A full commit id as a revision that can only name a commit.
fn revision(commit_id: &str) -> Result<String, String> {
    if is_object_id(commit_id) {
        Ok(format!("{commit_id}^{{commit}}"))
    } else {
        Err("Invalid commit ID".to_owned())
    }
}

/// The output of a Git that succeeded, or that was stopped at the output limit (`true`).
fn run(command: Command) -> Result<(Output, bool), String> {
    let (output, truncated) = execute(
        command,
        Collect {
            allow_truncated_stdout: true,
            kill_on_truncated_stdout: true,
            ..Collect::default()
        },
    )?;
    if truncated || output.status.success() {
        Ok((output, truncated))
    } else {
        Err(stderr_text(&output))
    }
}

/// `None` when the output is not what `commit_details` asked for.
fn parse_details(output: &[u8], truncated: bool) -> Option<CommitDetails> {
    let mut tokens: Vec<_> = output.split(|byte| *byte == 0).collect();
    tokens.pop(); // what follows the last NUL: nothing, or the token the limit cut
    let mut tokens = tokens.into_iter();
    let mut text = || Some(String::from_utf8_lossy(tokens.next()?).into_owned());
    let mut details = CommitDetails {
        id: text()?,
        parents: text()?.split_whitespace().map(str::to_owned).collect(),
        author: text()?,
        email: text()?,
        date: text()?,
        subject: text()?,
        body: text()?.trim_end().to_owned(),
        files: Vec::new(),
        added: 0,
        removed: 0,
        truncated,
    };
    while let Some(token) = tokens.next() {
        // A newline separates the description from the first record.
        let token = token.strip_prefix(b"\n").unwrap_or(token);
        if token.starts_with(b":") {
            // `:<modes> <blob ids> <status>`, then the path; a rename (`R<similarity>`) has its old path first.
            let status = *token.rsplit(|byte| *byte == b' ').next()?.first()?;
            let original = if status == b'R' { tokens.next() } else { None };
            let Some(path) = tokens.next() else {
                return truncated.then_some(details);
            };
            let kind = match status {
                b'A' => StatusKind::Added,
                b'D' => StatusKind::Removed,
                b'R' => StatusKind::Renamed,
                _ => StatusKind::Modified,
            };
            details.files.push(ChangedFile {
                entry: status_entry(path, kind),
                original: original.map(|path| status_entry(path, StatusKind::Removed)),
            });
        } else if !token.is_empty() {
            // `<added>\t<removed>\t<path>`, with `-` for a binary file; a rename leaves the path empty and adds both.
            let mut fields = token.splitn(3, |byte| *byte == b'\t');
            for total in [&mut details.added, &mut details.removed] {
                let count = fields.next()?;
                if count != b"-" {
                    *total += std::str::from_utf8(count).ok()?.parse::<u64>().ok()?;
                }
            }
            if fields.next()?.is_empty() {
                tokens.nth(1);
            }
        }
    }
    Some(details)
}

#[cfg(test)]
#[path = "commit_details_tests.rs"]
mod tests;
