//! Issue #64: the commits of the history that hold a text in their message, in the name of their author or of their
//! committer, or in their id, as in the Kotlin app. Nothing here writes to the repository.

use crate::{
    Collect, GIT_TIMEOUT, HistoryRefs, Stop, execute, git_in, history_revisions, stderr_text,
};
use serde::Serialize;
use std::{collections::HashSet, path::Path, sync::atomic::AtomicBool};

/// How much of the history is searched: more than 100,000 commits with messages of an ordinary length.
// ponytail: all of it is held in memory; read what Git prints as it comes if longer histories have to be searched whole.
const MAX_HISTORY_BYTES: usize = 64 * 1024 * 1024;
/// More than anyone goes through one by one.
const MAX_RESULTS: usize = 10_000;

#[derive(Debug, Serialize)]
pub(crate) struct Found {
    id: String,
    /// How many commits Git lists before it, those the history hides included: `load_more_commits` can read down to it.
    position: usize,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct SearchResults {
    results: Vec<Found>,
    /// The oldest commits were not searched.
    incomplete: bool,
}

/// `git log --grep` and `--author` only give the commits that match both, by regular expressions; here Git only lists the
/// commits, and what the user typed never reaches it. `tip`: only the commits of the branch that ends there.
pub(crate) fn search(
    root: &Path,
    history_refs: &HistoryRefs,
    text: &str,
    tip: Option<&str>,
    stop: &AtomicBool,
) -> Result<SearchResults, String> {
    let revisions = history_revisions(history_refs)?;
    if text.trim().is_empty() || revisions.is_empty() {
        return Ok(SearchResults::default());
    }
    let (history, truncated) = read(root, &revisions, stop)?;
    let hidden = history_refs
        .stashes
        .iter()
        .flat_map(|stash| stash.parents.iter().skip(1).map(String::as_str))
        .collect();
    let mut found = find(&history, text, tip, &hidden);
    found.incomplete |= truncated;
    Ok(found)
}

/// The history in lower case, five fields for each commit; `true` when it was cut.
fn read(root: &Path, revisions: &[u8], stop: &AtomicBool) -> Result<(String, bool), String> {
    let args = [
        "log",
        "--stdin",
        "--date-order", // as `commit_page`, whose places these are
        "--no-show-signature",
        "--encoding=UTF-8",
        "-z",
        "--format=%H%x00%P%x00%an%x00%cn%x00%B",
    ];
    let (output, truncated) = execute(
        git_in(root, &args),
        Collect {
            input: Some(revisions),
            allow_truncated_stdout: true,
            kill_on_truncated_stdout: true,
            stdout_limit: MAX_HISTORY_BYTES,
            stop: Stop::AfterOrWhenSet(GIT_TIMEOUT, stop),
            ..Collect::default()
        },
    )?;
    if !truncated && !output.status.success() {
        return Err(stderr_text(&output));
    }
    let history = String::from_utf8_lossy(&output.stdout).to_lowercase();
    Ok((history, truncated))
}

fn find(history: &str, text: &str, tip: Option<&str>, hidden: &HashSet<&str>) -> SearchResults {
    let text = text.to_lowercase();
    let mut found = SearchResults::default();
    // With a branch, the commits still to come that belong to it: Git lists a commit before its parents.
    let mut branch = tip.map(|tip| HashSet::from([tip]));
    let fields: Vec<&str> = history.split('\0').collect();
    for (position, commit) in fields.as_chunks().0.iter().enumerate() {
        let [id, parents, author, committer, message] = *commit;
        if let Some(branch) = &mut branch {
            if !branch.remove(id) {
                continue;
            }
            branch.extend(parents.split(' '));
        }
        let matches = [message, author, committer]
            .iter()
            .any(|field| field.contains(&text))
            || id.contains(text.trim()); // often pasted with the spaces around it
        if !matches || hidden.contains(id) {
            continue;
        }
        if found.results.len() == MAX_RESULTS {
            found.incomplete = true;
            break;
        }
        found.results.push(Found {
            id: id.to_owned(),
            position,
        });
    }
    found
}

#[cfg(test)]
#[path = "history_search_tests.rs"]
pub(crate) mod tests;
