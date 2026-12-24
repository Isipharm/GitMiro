//! Issue #62: making again the commits that come after one of the history, in the order and the way chosen for each of them,
//! with `git rebase --interactive`: the list of the page takes the place of its editor. A stop, on conflicts or to edit a
//! commit, is continued, skipped or aborted like any other (GM-110).

use crate::{
    Collect, branches, execute_ok, git_in, git_output, merge, operation, optional_text,
    stash::{names, slow},
    stdout_text,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

/// More would freeze the page, and says that the commit chosen is not the right one.
const MAX_COMMITS: usize = 1000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Pick,
    /// Under another message.
    Reword,
    /// Into the commit before it, with both messages.
    Squash,
    /// Into the commit before it, whose message stays.
    Fixup,
    /// Git stops there: the commit can be changed.
    Edit,
    Drop,
}

/// What becomes of one commit.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Step {
    id: String,
    action: Action,
    /// Its whole message, or the one that takes its place.
    message: String,
}

/// A commit to make again.
struct Commit {
    id: String,
    parent: String,
    /// The name, the email address and the date.
    author: [String; 3],
    message: String,
}

/// The commits that a rebase of the current branch onto the commit `id` makes again, as Git lists them: the oldest first,
/// without the merges, nor those whose changes are on the other side already.
fn commits(root: &Path, id: &str) -> Result<Vec<Commit>, String> {
    branches::known_commit(root, id)?;
    let args = [
        "log",
        "-z",
        "--encoding=UTF-8",
        "--reverse",
        "--topo-order",
        "--no-merges",
        "--cherry-pick",
        "--right-only",
        &format!("--max-count={}", MAX_COMMITS + 1),
        "--date=raw",
        "--format=%H%x00%P%x00%an%x00%ae%x00%ad%x00%B",
        &format!("{id}...HEAD"),
    ];
    let listed = names(root, &args)?;
    let listed = listed.as_chunks::<6>().0;
    if listed.len() > MAX_COMMITS {
        return Err(format!(
            "More than {MAX_COMMITS} commits come after this one: choose a more recent one"
        ));
    }
    let commits = listed.iter().map(|fields| {
        let [id, parent, name, email, date, message] = fields
            .each_ref()
            .map(|field| String::from_utf8_lossy(field).into_owned());
        Commit {
            id,
            parent,
            author: [name, email, date],
            message,
        }
    });
    Ok(commits.collect())
}

/// These commits, all picked.
pub(crate) fn steps(root: &Path, id: &str) -> Result<Vec<Step>, String> {
    let steps = commits(root, id)?.into_iter().map(|commit| Step {
        id: commit.id,
        action: Action::Pick,
        message: commit.message,
    });
    Ok(steps.collect())
}

/// Rebases the current branch onto the commit `id` as `steps` say, unless they are not about these commits, each of them
/// once, or the repository no longer reads as it did for `token`. The rest is said by `merge::start`.
pub(crate) fn run(
    root: &Path,
    id: &str,
    steps: &[Step],
    token: &str,
    autostash: bool,
) -> Result<bool, String> {
    branches::checked(root, token)?;
    let listed = commits(root, id)?;
    let commits: BTreeMap<_, _> = listed.iter().map(|commit| (&commit.id, commit)).collect();
    let shown: BTreeSet<_> = steps.iter().map(|step| &step.id).collect();
    if steps.is_empty() || steps.len() != listed.len() || !shown.iter().eq(commits.keys()) {
        return Err(
            "The commits to make again are not those shown. Nothing was changed".to_owned(),
        );
    }
    // Git would only find out once it has started.
    let first = steps.iter().find(|step| step.action != Action::Drop);
    if first.is_some_and(|step| matches!(step.action, Action::Squash | Action::Fixup)) {
        return Err(
            "The first commit has none before it to go into. Nothing was changed".to_owned(),
        );
    }
    let signs = ["config", "--type=bool", "--get", "commit.gpgSign"];
    let signed = optional_text(git_output(root, &signs)?)?.as_deref() == Some("true");
    let mut todo = String::new();
    for Step {
        id,
        action,
        message,
    } in steps
    {
        todo += &match action {
            Action::Pick => format!("pick {id}\n"),
            Action::Edit => format!("edit {id}\n"),
            // Git would ask for the message in an editor when it gets there, maybe after a stop continued in a terminal.
            Action::Reword => format!("pick {}\n", copy(root, commits[id], message, signed)?),
            Action::Squash if !message.trim().is_empty() => format!("squash {id}\n"),
            // Git would refuse the message of a squash that stays empty.
            Action::Squash | Action::Fixup => format!("fixup {id}\n"),
            Action::Drop => format!("drop {id}\n"),
        };
    }
    let mut lines = steps.iter().flat_map(|step| step.message.lines());
    let hashes = lines.any(|line| line.starts_with('#'));
    let args = [
        "--interactive",
        "--quiet",
        merge::autostash_option(autostash),
        // Only what the user drops goes.
        "--empty=keep",
        "--no-autosquash",
        "--no-rebase-merges",
        "--no-update-refs",
        "--no-stat",
        id,
    ];
    let writes = merge::rebased(root, id)?;
    let todo = Some((todo.as_str(), hashes));
    merge::start(root, "rebase", &args, writes, autostash, todo)
}

/// Makes a copy of a commit, by the same author, with another message.
fn copy(root: &Path, commit: &Commit, message: &str, signed: bool) -> Result<String, String> {
    let id = &commit.id[..7];
    let message = accepted(root, message).map_err(|error| {
        format!(
            "The commit-msg hook did not accept the new message of {id}. Nothing was changed\n{error}"
        )
    })?;
    let message = format!("{}\n", message.trim());
    if message == "\n" {
        return Err(format!(
            "The new message of {id} is empty. Nothing was changed"
        ));
    }
    let tree = format!("{}^{{tree}}", commit.id);
    let mut args = vec!["-c", "i18n.commitEncoding=UTF-8", "commit-tree", "-F", "-"];
    if !commit.parent.is_empty() {
        args.extend(["-p", &commit.parent]);
    }
    // Git keeps this copy as it is when nothing changes before it, and only signs what it commits itself.
    if signed {
        args.push("-S");
    }
    args.push(&tree);
    let [name, email, date] = &commit.author;
    let mut command = git_in(root, &args);
    command
        .env("GIT_AUTHOR_NAME", name)
        .env("GIT_AUTHOR_EMAIL", email)
        .env("GIT_AUTHOR_DATE", format!("@{date}"));
    let options = Collect {
        input: Some(message.as_bytes()),
        ..slow()
    };
    match execute_ok(command, options) {
        Ok(output) => Ok(stdout_text(&output)),
        Err(error) => Err(format!(
            "Git could not make {id} again. Nothing was changed\n{error}"
        )),
    }
}

/// The message as the `commit-msg` hook leaves it, unless it refuses it: Git runs it for a commit whose message changes.
fn accepted(root: &Path, message: &str) -> Result<String, String> {
    let paths = operation::Paths::read(root)?;
    // Hooks look for the message there, where the page keeps the draft of the next commit.
    let file = paths.get("COMMIT_EDITMSG");
    let draft = fs::read(file);
    let text = |error: std::io::Error| error.to_string();
    fs::write(file, format!("{}\n", message.trim())).map_err(text)?;
    let hook = ["hook", "run", "--ignore-missing", "commit-msg", "--"];
    let mut command = git_in(root, &hook);
    command.arg(file);
    let left = execute_ok(command, slow()).and_then(|_| fs::read_to_string(file).map_err(text));
    match draft {
        Ok(draft) => fs::write(file, draft),
        Err(_) => fs::remove_file(file),
    }
    .map_err(text)?;
    left
}

#[cfg(test)]
#[path = "interactive_rebase_tests.rs"]
mod tests;
