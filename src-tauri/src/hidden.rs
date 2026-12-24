//! Issue #84: the files marked with `git update-index --assume-unchanged`. Their local changes show nowhere, and a stash, a
//! skip, an abort or a merge that Git refuses puts the version of the last commit over them without a word.

use crate::{Collect, execute, execute_ok, git_in, operation::Paths, stash::names, stderr_text};
use std::{collections::BTreeSet, fs, path::Path};

/// Runs `work` with a second mark on those that have local changes, `skip-worktree`: Git then leaves them in place. The
/// others go without it, or Git would not update them either.
pub(crate) fn sheltered<T>(
    root: &Path,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let paths = changed(root)?.join(&0);
    let mark = |flag| {
        if paths.is_empty() {
            return Ok(());
        }
        let options = Collect {
            input: Some(&paths),
            ..Collect::default()
        };
        let command = git_in(root, &["update-index", flag, "-z", "--stdin"]);
        execute_ok(command, options).map(drop)
    };
    mark("--skip-worktree")?;
    let result = work();
    let _ = mark("--no-skip-worktree"); // with both marks, they stay hidden as before
    result
}

/// The marked files that are not as Git left them.
fn changed(root: &Path) -> Result<Vec<Vec<u8>>, String> {
    let mut marked = names(root, &["ls-files", "-v", "-z"])?;
    marked.retain_mut(|file| {
        let hidden = file.starts_with(b"h ");
        file.drain(..2);
        hidden
    });
    if marked.is_empty() {
        return Ok(marked);
    }
    // On a copy of the index, for this takes the mark away from them.
    let copy = std::env::temp_dir().join(format!("gitmiro-{}.index", uuid::Uuid::new_v4()));
    fs::copy(Paths::read(root)?.get("index"), &copy)
        .map_err(|error| format!("Could not read the index: {error}"))?;
    let mut command = git_in(root, &["update-index", "--really-refresh"]);
    command.env("GIT_INDEX_FILE", &copy);
    let result = execute(command, Collect::default());
    let _ = fs::remove_file(&copy);
    let (output, _) = result?;
    if !matches!(output.status.code(), Some(0 | 1)) {
        return Err(stderr_text(&output));
    }
    let listed: BTreeSet<_> = output
        .stdout
        .split(|byte| *byte == b'\n')
        .filter_map(|line| line.strip_suffix(b": needs update"))
        .collect();
    marked.retain(|path| listed.contains(path.as_slice()));
    Ok(marked)
}
