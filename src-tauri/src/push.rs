//! Pushes (GM-98, GM-103), at the click as in the Kotlin application (issue #130): the current branch where it is followed, else
//! under its own name, a tag, and the deletion of a remote branch. One `git push` does it all and says what became of each ref.

use crate::{
    CANCELLED, branches,
    fetch::Context,
    git_path, log, network_error,
    remotes::{self, State},
    stderr_text,
    tags::FOLDER as TAGS,
};
use serde::Deserialize;
use std::{path::Path, sync::atomic::Ordering};

/// Whether the branch of the remote may lose commits.
#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Force {
    No,
    /// Those that were last fetched, and no other.
    WithLease,
    Always,
}

/// Pushes the current branch, to the remote-tracking branch `to` when it is not where it usually goes, and with the local tags
/// that the remote does not have. Says what was done.
pub(crate) fn branch(
    root: &Path,
    to: Option<&str>,
    tags: bool,
    force: Force,
    context: &Context,
) -> Result<String, String> {
    let current = branches::current(root)?
        .ok_or("HEAD is on no branch: create one there first. Nothing was pushed")?;
    let name = branches::short_name(&current);
    let state = remotes::settings(root)?;
    let (remote, branch, followed) = match to {
        Some(to) => source(&state, to).map(|(remote, branch)| (remote, branch, true))?,
        None => destination(&state, name)?,
    };
    let there = format!("{remote}/{}", branches::short_name(&branch));
    let lease = format!("--force-with-lease={branch}");
    let mut options = Vec::new();
    if !followed {
        options.push("--set-upstream");
    }
    if force == Force::WithLease {
        options.push(&lease);
    }
    let forced = if force == Force::Always { "+" } else { "" };
    let mut refspecs = vec![format!("{forced}{current}:{branch}")];
    if tags {
        // Without force: Git refuses a tag that the remote has for something else.
        refspecs.push(format!("{TAGS}*:{TAGS}*"));
    }
    let Sent { rows, error } = send(root, &state, &options, &remote, &refspecs, context)?;
    let is_tag = |row: &&Row| row.to.starts_with(TAGS);
    let row = rows.iter().find(|row| row.to == branch);
    let row = row.ok_or_else(|| error.clone())?;
    match (row.flag.as_str(), row.summary.as_str()) {
        ("!", "[rejected] (fetch first)" | "[rejected] (non-fast-forward)") => {
            return Err(format!(
                "'{there}' has commits that '{name}' does not have: pull them first"
            ));
        }
        ("!", "[rejected] (stale info)") => {
            return Err(format!(
                "'{there}' has commits that were never fetched: fetch them first, then look at what would be lost"
            ));
        }
        ("!", summary) => return Err(format!("'{there}' was refused: {summary}\n{error}")),
        _ => (),
    }
    let mut done = if row.flag == "=" {
        format!("'{there}' already has '{name}'")
    } else {
        format!("Pushed '{name}' to '{there}'")
    };
    let refused: Vec<_> = rows
        .iter()
        .filter(is_tag)
        .filter(|row| row.flag == "!")
        .map(|row| format!("{} {}", &row.to[TAGS.len()..], row.summary))
        .collect();
    if !refused.is_empty() {
        return Err(format!(
            "{done}, but not these tags: {}",
            refused.join(", ")
        ));
    }
    match rows
        .iter()
        .filter(is_tag)
        .filter(|row| row.flag == "*")
        .count()
    {
        0 => (),
        1 => done += ", with 1 tag",
        count => done += &format!(", with {count} tags"),
    }
    Ok(done)
}

/// Pushes the tag `refname` to `remote`, under the same name.
pub(crate) fn tag(
    root: &Path,
    refname: &str,
    remote: &str,
    context: &Context,
) -> Result<String, String> {
    let name = refname
        .strip_prefix(TAGS)
        .filter(|name| !name.contains([':', '*']));
    let name = name.ok_or("Choose a tag. Nothing was pushed")?;
    let state = remotes::settings(root)?;
    let refspec = [format!("{refname}:{refname}")];
    let Sent { rows, error } = send(root, &state, &[], remote, &refspec, context)?;
    match rows
        .first()
        .map(|row| (row.flag.as_str(), row.summary.as_str()))
    {
        Some(("=", _)) => Ok(format!("'{remote}' already has the tag '{name}'")),
        Some(("*", _)) => Ok(format!("Pushed the tag '{name}' to '{remote}'")),
        Some((_, "[rejected] (already exists)")) => {
            Err(format!("'{remote}' has another tag named '{name}'"))
        }
        Some((_, summary)) => Err(format!("'{remote}' did not take it: {summary}\n{error}")),
        None => Err(error),
    }
}

/// Deletes on its remote the branch that `refname` follows (issue #61), unless it has got other commits there than `shown_id`.
/// Git then deletes `refname`. Every local branch stays.
pub(crate) fn delete(
    root: &Path,
    refname: &str,
    shown_id: &str,
    context: &Context,
) -> Result<(), String> {
    branches::commit_id(shown_id)?;
    let state = remotes::settings(root)?;
    let (remote, branch) = source(&state, refname)?;
    let lease = format!("--force-with-lease={branch}:{shown_id}");
    let refspec = [format!(":{branch}")];
    let Sent { rows, error } = send(root, &state, &[&lease], &remote, &refspec, context)?;
    match rows
        .first()
        .map(|row| (row.flag.as_str(), row.summary.as_str()))
    {
        Some(("-", _)) => Ok(()),
        Some((_, "[rejected] (stale info)")) => Err(format!(
            "'{remote}' no longer has it as shown: fetch, then look at its commits. Nothing was deleted"
        )),
        Some((_, summary)) => Err(format!("'{remote}' did not delete it: {summary}\n{error}")),
        None => Err(error),
    }
}

/// The remote, and its branch, that the remote-tracking branch `refname` follows.
fn source(state: &State, refname: &str) -> Result<(String, String), String> {
    let name = branches::remote(refname)?;
    let mut sources = remotes::sources(state, refname);
    // No branch has these in its name, and they would make another refspec of it.
    sources.retain(|(_, branch)| !branch.contains([':', '*']));
    if sources.len() == 1 {
        return Ok(sources.remove(0));
    }
    Err(format!(
        "{} remotes fetch '{name}': only one can tell which branch it follows. Nothing was changed",
        sources.len()
    ))
}

/// Where the branch `name` goes: the remote, its branch, and whether `name` follows one already. The configuration may have it
/// follow a branch of a remote and go to another remote, then under its own name.
fn destination(state: &State, name: &str) -> Result<(String, String, bool), String> {
    let setting = |variable: &str| state.setting(&format!("branch.{name}.{variable}"));
    let followed = setting("remote").filter(|remote| *remote != "."); // a branch of this repository
    let chosen = setting("pushremote").or_else(|| state.setting("remote.pushdefault"));
    let usual = || {
        let remotes: Vec<_> = state.reachable().collect();
        let only = (remotes.len() == 1).then(|| remotes[0]);
        only.or_else(|| remotes.into_iter().find(|remote| *remote == "origin"))
    };
    let remote = chosen.or(followed).or_else(usual).ok_or(
        "Nothing says to which remote this branch goes: add a remote, or push it to one of its branches. Nothing was pushed",
    )?;
    let merged = setting("merge");
    let own = format!("refs/heads/{name}");
    let branch = merged.filter(|_| followed == Some(remote));
    Ok((
        remote.to_owned(),
        branch.map_or(own, str::to_owned),
        merged.is_some(),
    ))
}

/// What Git says of a ref: a flag, and a summary with the reason when it was refused (`!`).
struct Row {
    flag: String,
    to: String,
    summary: String,
}

struct Sent {
    rows: Vec<Row>,
    /// What Git says of the whole.
    error: String,
}

fn send(
    root: &Path,
    state: &State,
    options: &[&str],
    remote: &str,
    refspecs: &[String],
    context: &Context,
) -> Result<Sent, String> {
    let secrets = remotes::secrets(state, &[]);
    let redact = |text: &str| remotes::redact_text(text, &secrets);
    // Never the URL or the path that a setting may hold in its place.
    let (_, known) = remotes::find(state, remote).map_err(|error| redact(&error))?;
    let addresses = if known.push_urls.is_empty() {
        &known.urls
    } else {
        &known.push_urls
    };
    let output = context.run(root, |command| {
        command
            .args([
                "push",
                "--porcelain",
                "--no-follow-tags",
                "--no-signed",
                "--recurse-submodules=no",
                "--receive-pack=git-receive-pack",
            ])
            .args(options)
            .args(["--", remote])
            .args(refspecs);
    });
    let output = output.map_err(|error| {
        // Not when the user gave no password: it was asked for before anything was sent.
        if error == CANCELLED && context.cancel.load(Ordering::Relaxed) {
            format!("'{remote}' may have done it already: fetch to know. {CANCELLED}")
        } else {
            error
        }
    })?;
    let text = String::from_utf8_lossy(&output.stdout);
    let row = |line: &str| {
        let mut row = line.splitn(3, '\t');
        let flag = row.next().filter(|flag| flag.len() == 1)?.to_owned();
        let to = row.next()?.split_once(':')?.1.to_owned();
        let summary = row.next()?.to_owned();
        Some(Row { flag, to, summary })
    };
    let mut rows: Vec<_> = text.lines().filter_map(row).collect();
    // It says nothing of the refs when it did not come to them: the hook refused, or there is no such ref here.
    let said = stderr_text(&output);
    let hook = output.status.code() == Some(1)
        && rows.is_empty()
        && !said.contains("src refspec")
        && git_path(root, "hooks/pre-push").is_ok_and(|hook| hook.is_file());
    let error = if hook {
        log::hooks_failed(&["pre-push".to_owned()]);
        format!("The pre-push hook refused it\n{said}")
    } else {
        redact(&network_error(&output, "push"))
    };
    if addresses.len() > 1 {
        // Git goes to each one in turn, and gives a row of its own for each.
        if !output.status.success() {
            return Err(format!("Not every address of '{remote}' took it: {error}"));
        }
        rows.sort_by_key(|row| (row.to.clone(), row.flag == "="));
        rows.dedup_by(|next, kept| next.to == kept.to);
    }
    Ok(Sent { rows, error })
}

#[cfg(test)]
#[path = "push_tests.rs"]
mod tests;
