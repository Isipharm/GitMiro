//! Merging a local or remote-tracking branch into the current one, with `git merge` (issue #57), rebasing the current branch
//! onto one, with `git rebase` (issue #58), and making the changes of a commit again or undoing them, with `git cherry-pick`
//! and `git revert` (issue #60). On conflicts they stop: the page resolves them, then continues, skips or aborts (GM-110).

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, RepositoryStatus,
    branches::{self, Head},
    execute, execute_asking, execute_ok, git_in, git_output, git_text,
    hidden::{self, Hidden},
    operation::{self, Operation},
    optional_text,
    recovery::range_paths,
    stash::{self, compare, names, nothing_lost, nothing_replaced, slow, taken, unmark},
    stderr_text, stdout_text, whole_status,
};
use std::{collections::BTreeSet, fs, path::Path};

/// Merges the branch `refname`, which must still point to `expected_id`. `fast_forward`: without a merge commit when the
/// current branch has no commit of its own. The rest is said by `start`.
pub(crate) fn merge(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
    fast_forward: bool,
    autostash: bool,
) -> Result<bool, String> {
    let (current, name) = checked(root, refname, expected_id, token)?;
    let (tree, _) = merged(root, None, expected_id)?;
    let writes = compare(root, &["HEAD", &tree])?;
    // As the Kotlin application names it.
    let message = format!("--message=Merge branch '{name}' into {current}");
    // `--no-squash`, `--commit`: `branch.<name>.mergeOptions` may say otherwise.
    let args = [
        "--quiet",
        autostash_option(autostash),
        "--no-squash",
        "--commit",
        "--no-edit",
        "--no-overwrite-ignore",
        if fast_forward { "--ff" } else { "--no-ff" },
        &message,
        expected_id,
    ];
    start(root, "merge", &args, writes, autostash, None)
}

/// Rebases the current branch onto the branch `refname`, which must still point to `expected_id`: a simple rebase, that
/// keeps no merge commit and moves no other branch, whatever the settings say. The rest is said by `start`.
pub(crate) fn rebase(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
    autostash: bool,
) -> Result<bool, String> {
    checked(root, refname, expected_id, token)?;
    let (missing, own) = (
        format!("HEAD..{expected_id}"),
        format!("{expected_id}..HEAD"),
    );
    if git_text(root, &["rev-list", "--max-count=1", &missing])?.is_empty()
        && git_text(root, &["rev-list", "--max-count=1", "--merges", &own])?.is_empty()
    {
        return Ok(false); // already on top of it: Git would write nothing
    }
    let args = [
        "--quiet",
        autostash_option(autostash),
        "--merge",
        "--no-stat",
        "--no-rebase-merges",
        "--no-update-refs",
        expected_id,
    ];
    start(
        root,
        "rebase",
        &args,
        rebased(root, expected_id)?,
        autostash,
        None,
    )
}

/// The files that a rebase of the current branch onto the commit `onto` writes.
pub(crate) fn rebased(root: &Path, onto: &str) -> Result<Vec<Vec<u8>>, String> {
    // Git goes to that commit, then makes the others again one by one: each step writes files, and may follow the folders
    // that the other side renamed.
    // ponytail: a file moved so by one commit, then removed by a later one, is not seen.
    let mut writes = range_paths(root, onto, "HEAD")?;
    writes.extend(compare(root, &["--diff-filter=A", "HEAD", onto])?);
    let (tree, _) = merged(root, None, onto)?;
    writes.extend(compare(root, &["HEAD", &tree])?);
    Ok(writes.into_iter().collect())
}

pub(crate) fn autostash_option(autostash: bool) -> &'static str {
    if autostash {
        "--autostash"
    } else {
        "--no-autostash"
    }
}

/// Makes the changes of the commit `id` again on the current branch, or undoes them there (`revert`), by a new commit; does
/// nothing when that is already so. The rest is said by `start`.
pub(crate) fn pick(root: &Path, id: &str, revert: bool) -> Result<(), String> {
    let parents = git_text(root, &["rev-list", "--max-count=1", "--parents", id])?;
    let mut parents = parents.split(' ').skip(1);
    let (Some(parent), None) = (parents.next(), parents.next()) else {
        return Err(
            "Only a commit with one parent has changes of its own: not a merge, nor the first commit. Nothing was changed"
                .to_owned(),
        );
    };
    let (base, other) = if revert { (id, parent) } else { (parent, id) };
    let (tree, conflicts) = merged(root, Some(base), other)?;
    if !conflicts && tree == git_text(root, &["rev-parse", "HEAD^{tree}"])? {
        return Ok(()); // Git would stop on an empty commit
    }
    let writes = compare(root, &["HEAD", &tree])?;
    let action = if revert { "revert" } else { "cherry-pick" };
    start(root, action, &["--no-edit", id], writes, false, None).map(drop)
}

/// The names of the current branch and of the branch `refname`, when both are as the page showed them.
fn checked(
    root: &Path,
    refname: &str,
    expected_id: &str,
    token: &str,
) -> Result<(String, String), String> {
    let branches = branches::checked(root, token)?.branches;
    let current = match branches.head {
        Head::Attached { name, .. } => name,
        Head::Detached { .. } => "HEAD".to_owned(),
        Head::Unborn { .. } => {
            return Err("There is no commit yet. Nothing was changed".to_owned());
        }
    };
    let listed = if refname.starts_with("refs/heads/") {
        &branches.local
    } else {
        &branches.remote
    };
    let branch = branches::find(listed, refname, expected_id)?;
    Ok((current, branch.name.clone()))
}

/// Runs an action that writes the files `writes`, unless it would overwrite something else. `autostash`: Git puts the local
/// changes aside, then back once it is done or aborted. A stop on conflicts is not an error. Returns whether the changes put
/// aside stay in the stash, because they no longer apply as they were. `todo`: what an interactive rebase does, instead of
/// asking for it in an editor, and whether one of its messages has a line that starts with `#`.
pub(crate) fn start(
    root: &Path,
    action: &str,
    args: &[&str],
    writes: Vec<Vec<u8>>,
    autostash: bool,
    todo: Option<(&str, bool)>,
) -> Result<bool, String> {
    let status = whole_status(root)?;
    // `rerere.autoUpdate` would stage the conflicts it resolves, and Git would stop with nothing to say why. A reworded commit
    // is another one, that `rebase.missingCommitsCheck` would miss.
    let mut options = vec![
        "-c",
        "rerere.autoUpdate=false",
        "-c",
        "rebase.missingCommitsCheck=ignore",
    ];
    let hashes = todo.is_some_and(|(_, hashes)| hashes);
    if hashes {
        options.extend(["-c", operation::OWN_COMMENTS]);
    }
    options.push(action);
    let before = last_stash(root)?;
    let result = hidden::kept(root, |hidden| {
        if autostash {
            comes_back(root, &status, hidden)?;
        }
        nothing_lost(action, &in_the_way(root, writes, &status, hidden)?)?;
        if autostash {
            unmark(root)?;
        }
        let mut command = git_in(root, &[&options, args].concat());
        if todo.is_some() {
            // The shell of Git writes its input as the list. The messages of a squash stay as Git puts them together.
            let copy = r#"while read -r line; do echo "$line"; done >"#;
            command
                .env("GIT_SEQUENCE_EDITOR", copy)
                .env("GIT_EDITOR", ":");
        }
        let options = Collect {
            input: todo.map(|(todo, _)| todo.as_bytes()),
            ..slow()
        };
        Ok(execute_asking(command, options))
    })?;
    if hashes {
        // For what continues it. Git removes this folder with the rebase: there is none when it is over.
        let state = operation::Paths::read(root)?;
        let _ = fs::write(state.get("rebase-merge").join(operation::HASHES), "");
    }
    let (after, _, files) = operation::detect_with_files(root, operation::unmerged(root)?)?;
    let error = match result {
        Ok((output, _)) if output.status.success() || !after.conflicts.is_empty() => {
            return Ok(last_stash(root)? != before);
        }
        Ok((output, _)) => [stderr_text(&output), stdout_text(&output)]
            .into_iter()
            .find(|text| !text.is_empty())
            .unwrap_or_else(|| format!("Git {action} failed with {}", output.status)),
        Err(error) => error,
    };
    if matches!(
        after.operation,
        Operation::Merge { .. }
            | Operation::Rebase(_)
            | Operation::CherryPick(_)
            | Operation::Revert(_)
    ) {
        return Err(format!(
            "{error}\nThe {action} is still in progress: continue or abort it"
        ));
    }
    // Git may stop between the changes it puts aside and the rest, for want of an identity or because of a hook, and leave
    // them out of the stash, where nobody would find them (2.46 or earlier for a rebase, which has no `onto` by then).
    let there = |name: &str| !matches!(files.bytes(name), Ok(None));
    if (there("MERGE_AUTOSTASH") || there("rebase-merge/autostash") && !there("rebase-merge/onto"))
        && let Err(reason) = put_back(root, action)
    {
        return Err(format!(
            "{error}\nYour local changes stay in the stash: {reason}"
        ));
    }
    Err(error)
}

/// The commit of the last entry of the stash.
fn last_stash(root: &Path) -> Result<Option<String>, String> {
    let args = ["rev-parse", "--verify", "--quiet", "refs/stash"];
    optional_text(git_output(root, &args)?)
}

/// Brings back the changes that a merge or a rebase put aside before it started.
fn put_back(root: &Path, action: &str) -> Result<(), String> {
    execute_ok(git_in(root, &[action, "--quit"]), Collect::default())?; // moves them to the stash
    let id = last_stash(root)?.ok_or("they are not in the list")?;
    stash::change(root, &stash::Action::Pop { id })
}

/// Refuses what the autostash of Git would lose: it does not put the index back, and restores the files of the last commit
/// over what took their place.
fn comes_back(root: &Path, status: &RepositoryStatus, hidden: &Hidden) -> Result<(), String> {
    nothing_replaced(root, status)?;
    let unstaged: BTreeSet<_> = status
        .unstaged
        .iter()
        .filter(|entry| !entry.submodule)
        .map(|entry| &entry.path_bytes)
        .chain(hidden.keys())
        .collect();
    let mut staged = status.staged.iter();
    match staged.find(|entry| unstaged.contains(&entry.path_bytes)) {
        Some(entry) => Err(format!(
            "{} is staged in another version than the one on disk, and Git would only bring back the latter: stage the \
             whole file, commit it, or leave the local changes in place. Nothing was changed",
            entry.path
        )),
        None => Ok(()),
    }
}

/// The tree that merging the commit `id` would give, conflicts included, and whether there are some. `base`: the commit that
/// takes the place of the last one in common.
fn merged(root: &Path, base: Option<&str>, id: &str) -> Result<(String, bool), String> {
    let (option, version) = match base {
        Some(base) => (format!("--merge-base={base}"), "2.40"),
        None => ("--allow-unrelated-histories".to_owned(), "2.38"),
    };
    let args = [
        "merge-tree",
        "--write-tree",
        "-z",
        "--name-only",
        "--no-messages",
        &option,
        "HEAD",
        id,
    ];
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..slow()
    };
    let (output, _) = execute(git_in(root, &args), options)?;
    match output.status.code() {
        Some(code @ (0 | 1)) => {
            let listed = stdout_text(&output);
            let tree = listed.split('\0').next().unwrap_or_default();
            Ok((tree.to_owned(), code == 1))
        }
        Some(129) => Err(format!(
            "This needs Git {version} or later. Nothing was changed"
        )),
        _ => Err(format!("{}. Nothing was changed", stderr_text(&output))),
    }
}

/// Which of these files to write would take the place of something else than a file of the last commit. Git overwrites an
/// ignored file without a word, but for the fast-forward of a merge, whatever `--no-overwrite-ignore` says; and with an
/// autostash, the hidden changes of a marked file too.
fn in_the_way(
    root: &Path,
    mut writes: Vec<Vec<u8>>,
    status: &RepositoryStatus,
    hidden: &Hidden,
) -> Result<Vec<Vec<u8>>, String> {
    let mut head = names(root, &["ls-tree", "-r", "-z", "--name-only", "HEAD"])?;
    head.retain(|path| !hidden.contains_key(path));
    let mut expected: BTreeSet<_> = head.into_iter().collect();
    writes.retain(|path| !expected.contains(path));
    for entry in status.staged.iter().chain(&status.unstaged) {
        expected.remove(&entry.path_bytes);
    }
    writes.retain(|path| taken(root, path, &expected));
    Ok(writes)
}

#[cfg(test)]
#[path = "merge_tests.rs"]
pub(crate) mod tests;
