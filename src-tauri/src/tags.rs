//! Making and deleting tags (GM-102), at the click as in the Kotlin application (issue #130). The page has them from the
//! references of the history, goes to one as to a commit (`branches::detach`), and pushes one with `push::tag`.

use crate::{branches, execute_asking, git_in, stash::slow, succeeded};
use std::path::Path;

pub(crate) const FOLDER: &str = "refs/tags/";

/// Makes the annotated tag `name` on the commit `id`, signed when `tag.gpgSign` says so. One that exists never moves.
pub(crate) fn create(root: &Path, name: &str, id: &str, message: &str) -> Result<(), String> {
    branches::commit_id(id)?;
    branches::check_new_name(root, FOLDER, name)?;
    let message = format!("--message={message}");
    let commit = format!("{id}^{{commit}}");
    // `whitespace`: the lines that start with `#` stay.
    let args = ["tag", &message, "--cleanup=whitespace", "--", name, &commit];
    execute_asking(git_in(root, &args), slow())
        .and_then(succeeded)
        .map(drop)
}

/// Deletes the tag `refname`, here only. Git says where it was.
pub(crate) fn delete(root: &Path, refname: &str) -> Result<String, String> {
    let name = refname.strip_prefix(FOLDER);
    let name = name.ok_or("Choose a tag. Nothing was changed")?;
    branches::run(root, &["tag", "--delete", "--", name])
}

#[cfg(test)]
#[path = "tags_tests.rs"]
mod tests;
