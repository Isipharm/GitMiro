//! Issue #64: the history of one file: who last changed each of its lines, and its versions. Nothing here writes to the
//! repository.

use crate::{
    Collect, GIT_TIMEOUT, Stop, check_git_path,
    commit_details::{ChangedFile, changed_file, raw_status, revision},
    discard::standing,
    execute, git_in, git_path_os_string, stderr_text,
};
use serde::Serialize;
use std::{
    collections::HashMap, path::Path, process::Output, sync::atomic::AtomicBool, time::UNIX_EPOCH,
};

/// What Git may print of a file: more than 100,000 lines of code.
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct BlameCommit {
    id: String,
    author: String,
    /// In seconds.
    date: i64,
    subject: String,
}

/// Consecutive lines that the same commit changed last.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Run {
    /// Its place in `Blame::commits`; none for lines that are not committed yet.
    commit: Option<usize>,
    lines: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Blame {
    commits: Vec<BlameCommit>,
    /// The lines of the file, in order.
    runs: Vec<Run>,
    /// The file is no text: it has no lines to show.
    binary: bool,
    /// What the file on disk looked like, for `known`; none for a version of a commit, which never changes.
    stamp: Option<String>,
}

pub(crate) fn blame(
    root: &Path,
    path_bytes: &[u8],
    commit_id: Option<&str>,
    known: Option<&str>,
    stop: &AtomicBool,
) -> Result<Option<Blame>, String> {
    check_git_path(path_bytes)?;
    let revision = commit_id.map(revision).transpose()?;
    let mut stamp = None;
    if revision.is_none() {
        // No link is entered on the way: Git would read a file outside the repository.
        let file =
            standing(root, path_bytes)?.ok_or("This file is no longer in the working folder")?;
        let item = file
            .symlink_metadata()
            .map_err(|error| format!("Could not read this file: {error}"))?;
        if item.len() > MAX_BYTES as u64 {
            return Err(too_large("This file"));
        }
        let changed = item
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        stamp = Some(format!("{changed:?} {}", item.len()));
        if known.is_some() && known == stamp.as_deref() {
            return Ok(None);
        }
    }
    let run = |options: &[&str]| {
        let mut command = git_in(
            root,
            &["blame", "--porcelain", "--no-textconv", "--encoding=UTF-8"],
        );
        command
            .args(options)
            .args(&revision)
            .arg("--")
            .arg(git_path_os_string(path_bytes)?);
        read(command, "The blame of this file", stop)
    };
    let mut output = run(&[])?;
    if !output.status.success() {
        // Git blames nothing when it cannot read the file named by blame.ignoreRevsFile, which a project sets once for all of
        // its branches, or a user for all of their projects.
        output = run(&["--no-ignore-revs-file"])?;
    }
    if !output.status.success() {
        return Err(stderr_text(&output));
    }
    let binary = output.stdout.contains(&0);
    let (commits, runs) = if binary {
        Default::default()
    } else {
        parse_blame(&output.stdout).ok_or("Git returned an unexpected blame of this file")?
    };
    Ok(Some(Blame {
        commits,
        runs,
        binary,
        stamp,
    }))
}

fn read(command: std::process::Command, what: &str, stop: &AtomicBool) -> Result<Output, String> {
    let (output, truncated) = execute(
        command,
        Collect {
            allow_truncated_stdout: true,
            kill_on_truncated_stdout: true,
            stdout_limit: MAX_BYTES,
            stop: Stop::AfterOrWhenSet(GIT_TIMEOUT, stop),
            ..Collect::default()
        },
    )?;
    if truncated {
        Err(too_large(what))
    } else {
        Ok(output)
    }
}

fn too_large(what: &str) -> String {
    format!("{what} is too large: more than {} MiB", MAX_BYTES >> 20)
}

/// Each line comes as `<commit id> <its number then> <its number now>`, the description of the commit the first time that it
/// shows, and the text after a tab.
fn parse_blame(output: &[u8]) -> Option<(Vec<BlameCommit>, Vec<Run>)> {
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut places = HashMap::new();
    let mut runs: Vec<Run> = Vec::new();
    let mut lines = output.split(|byte| *byte == b'\n');
    while let Some(id) = lines
        .next()?
        .split(|byte| *byte == b' ')
        .next()
        .filter(|id| !id.is_empty())
    {
        let commit = id.iter().any(|digit| *digit != b'0').then(|| {
            *places.entry(id).or_insert_with(|| {
                commits.push(BlameCommit {
                    id: text(id),
                    author: String::new(),
                    date: 0,
                    subject: String::new(),
                });
                commits.len() - 1
            })
        });
        let line = loop {
            let line = lines.next()?;
            if let Some(line) = line.strip_prefix(b"\t") {
                break text(line.strip_suffix(b"\r").unwrap_or(line));
            }
            let Some(commit) = commit.map(|commit| &mut commits[commit]) else {
                continue;
            };
            if let Some(author) = line.strip_prefix(b"author ") {
                commit.author = text(author);
            } else if let Some(date) = line.strip_prefix(b"author-time ") {
                commit.date = text(date).parse().ok()?;
            } else if let Some(subject) = line.strip_prefix(b"summary ") {
                commit.subject = text(subject);
            }
        };
        match runs.last_mut().filter(|run| run.commit == commit) {
            Some(run) => run.lines.push(line),
            None => runs.push(Run {
                commit,
                lines: vec![line],
            }),
        }
    }
    Some((commits, runs))
}

/// A commit that changed a file, and what it changed in it, under the name that the file had.
#[derive(Debug, Serialize)]
pub(crate) struct Version {
    id: String,
    author: String,
    email: String,
    date: String,
    subject: String,
    file: ChangedFile,
}

#[derive(Debug, Serialize)]
pub(crate) struct FileVersions {
    versions: Vec<Version>,
    /// There are older ones.
    has_more: bool,
}

pub(crate) fn versions(
    root: &Path,
    path_bytes: &[u8],
    tips: &[String],
    count: usize,
    stop: &AtomicBool,
) -> Result<FileVersions, String> {
    check_git_path(path_bytes)?;
    if tips.is_empty() {
        return Err("There is no commit yet".to_owned());
    }
    // With --follow, --skip counts the commits that do not change the file, and loses its former names: the first versions are
    // read again with the next ones.
    let mut command = git_in(root, &["--literal-pathspecs", "log", "--follow"]);
    command
        .args([
            "--raw",
            "-z",
            "--no-abbrev",
            "--find-renames",
            "--root",
            "--ignore-submodules=none",
            // A merge counts when the file it makes is in none of its parents, as in the history that Git gives of a path.
            "--diff-merges=combined",
            "--combined-all-paths",
            "--encoding=UTF-8",
            "--format=%H%x00%an%x00%ae%x00%aI%x00%s%x00",
        ])
        .arg(format!("--max-count={}", count.saturating_add(1)));
    for tip in tips {
        command.arg(revision(tip)?);
    }
    command.arg("--").arg(git_path_os_string(path_bytes)?);
    let output = read(command, "The history of this file", stop)?;
    if !output.status.success() {
        return Err(stderr_text(&output));
    }
    let (mut versions, commits) = parse_versions(&output.stdout, path_bytes)
        .ok_or("Git returned an unexpected history of this file")?;
    let has_more = commits > count;
    versions.truncate(count);
    Ok(FileVersions { versions, has_more })
}

/// The versions, and how many commits Git listed to find them.
fn parse_versions(output: &[u8], path_bytes: &[u8]) -> Option<(Vec<Version>, usize)> {
    let mut versions = Vec::new();
    let mut commits = 0;
    // The names that the file had. A folder that takes its place, or that it takes, is another thing: its files, listed under
    // the same path, are left out.
    let mut names = vec![path_bytes];
    let mut tokens = output
        .split(|byte| *byte == 0)
        .map(|token| token.strip_prefix(b"\n").unwrap_or(token))
        .peekable();
    loop {
        while tokens.next_if(|token| token.is_empty()).is_some() {}
        if tokens.peek().is_none() {
            return Some((versions, commits));
        }
        commits += 1;
        let mut text = || Some(String::from_utf8_lossy(tokens.next()?).into_owned());
        let (id, author, email, date, subject) = (text()?, text()?, text()?, text()?, text()?);
        let mut file = None;
        while let Some(record) = tokens.next_if(|token| token.is_empty() || token.starts_with(b":"))
        {
            if record.is_empty() {
                continue;
            }
            // A merge has a colon, a status and a path for each parent; the changes of a commit are those made to the first one.
            let parents = record.iter().take_while(|byte| **byte == b':').count();
            // --follow goes on with the file that a new one is a copy of.
            let has_former = matches!(raw_status(record)?, b'R' | b'C');
            let formers = if parents > 1 {
                parents
            } else {
                usize::from(has_former)
            };
            let mut paths = Vec::new();
            for _ in 0..=formers {
                paths.push(tokens.next()?);
            }
            let path = *paths.last()?;
            let below = |name: &&[u8]| {
                path.strip_prefix(*name)
                    .is_some_and(|rest| rest.starts_with(b"/"))
            };
            if file.is_some() || !names.contains(&path) && names.iter().any(below) {
                continue;
            }
            file = changed_file(record, path, has_former.then(|| paths[0]));
            for name in paths {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        if let Some(file) = file {
            versions.push(Version {
                id,
                author,
                email,
                date,
                subject,
                file,
            });
        }
    }
}

#[cfg(test)]
#[path = "file_history_tests.rs"]
mod tests;
