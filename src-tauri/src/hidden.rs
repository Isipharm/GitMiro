//! Issue #84: the files marked with `git update-index --assume-unchanged`. Their local changes show nowhere, and a stash, a
//! skip, an abort or a merge that Git refuses writes the version of the last commit over them without a word.

use crate::{Collect, discard::standing, execute_ok, git_in, operation::Paths, stash::slow};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

/// The marked files that have local changes: where each one is, and its copy.
pub(crate) type Hidden = BTreeMap<Vec<u8>, (PathBuf, PathBuf)>;

/// Runs `work`, then puts back those of the `marked` files whose local changes were overwritten.
pub(crate) fn kept<T>(
    root: &Path,
    marked: BTreeSet<Vec<u8>>,
    work: impl FnOnce(&Hidden) -> Result<T, String>,
) -> Result<T, String> {
    if marked.is_empty() {
        return work(&Hidden::new());
    }
    let index = Paths::read(root)?.get("index").to_owned();
    // In the folder of the repository: these files often hold private settings.
    let folder = index.with_file_name(format!("gitmiro-{}", uuid::Uuid::new_v4()));
    let hidden = copy_changed(root, &index, &marked, &folder).map_err(|error| {
        let _ = fs::remove_dir_all(&folder);
        format!("The files marked assume-unchanged could not be copied: {error}")
    })?;
    let result = work(&hidden);
    put_back(&hidden)?; // on an error, the copies stay
    let _ = fs::remove_dir_all(&folder);
    result
}

/// The marked files of the repository.
pub(crate) fn marked(root: &Path) -> Result<BTreeSet<Vec<u8>>, String> {
    marked_in(root, Paths::read(root)?.get("index"))
}

fn marked_in(root: &Path, index: &Path) -> Result<BTreeSet<Vec<u8>>, String> {
    let mut command = git_in(root, &["ls-files", "-v", "-z"]);
    command.env("GIT_INDEX_FILE", index);
    let options = Collect {
        stdout_limit: usize::MAX, // every file of the repository, whatever its size
        ..Collect::default()
    };
    let listed = execute_ok(command, options)?.stdout;
    let files = listed.split(|byte| *byte == 0);
    let marked = files.filter_map(|file| file.strip_prefix(b"h "));
    Ok(marked.map(<[u8]>::to_vec).collect())
}

/// Copies those of these files that Git finds changed.
fn copy_changed(
    root: &Path,
    index: &Path,
    files: &BTreeSet<Vec<u8>>,
    folder: &Path,
) -> io::Result<Hidden> {
    fs::create_dir(folder)?;
    let copy = folder.join("index");
    fs::copy(index, &copy)?;
    // Git reads again the files that are not older than the index.
    let written = fs::metadata(index)?.modified()?;
    let mut open = fs::File::options();
    open.write(true).open(&copy)?.set_modified(written)?;
    // This takes the mark off those that changed.
    let args = ["update-index", "-q", "--unmerged", "--really-refresh"];
    let mut refresh = git_in(root, &args);
    refresh.env("GIT_INDEX_FILE", &copy);
    execute_ok(refresh, slow()).map_err(io::Error::other)?;
    let same = marked_in(root, &copy).map_err(io::Error::other)?;

    let mut hidden = Hidden::new();
    for path in files.difference(&same) {
        // Git does not touch a submodule. ponytail: a link that was changed is still overwritten.
        if let Ok(Some(file)) = standing(root, path)
            && file.symlink_metadata()?.is_file()
        {
            let copy = folder.join(hidden.len().to_string());
            fs::copy(&file, &copy)?;
            hidden.insert(path.clone(), (file, copy));
        }
    }
    Ok(hidden)
}

/// Git refuses any other change to these files: one that differs from its copy was overwritten.
// ponytail: or written by a hook, or by a later step of a rebase. It comes back all the same, and the status shows it when
// the last commit has another version.
fn put_back(hidden: &Hidden) -> Result<(), String> {
    let mut lost = Vec::new();
    for (path, (file, copy)) in hidden {
        if fs::read(copy).ok() == fs::read(file).ok() {
            continue;
        }
        let _ = fs::remove_file(file); // not through a link that Git put there
        if let Err(error) = fs::copy(copy, file) {
            lost.push(format!(
                "Git replaced {}, and your version could not be put back ({error}): it is in {}",
                String::from_utf8_lossy(path),
                copy.display()
            ));
        }
    }
    if lost.is_empty() {
        Ok(())
    } else {
        Err(lost.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::{kept, marked};
    use crate::{discard::tests::files, regression_tests::TempRepo};
    use std::fs;

    #[test]
    fn what_git_overwrites_comes_back() {
        let repo = TempRepo::new();
        repo.write("folder/mine.txt", "one\n");
        repo.git(&["add", "."]);
        repo.commit_file("same.txt", "one\n", "one");
        repo.commit_file("same.txt", "two\n", "two");
        let mark = ["update-index", "--assume-unchanged"];
        repo.git(&[&mark[..], &["same.txt", "folder/mine.txt"]].concat());
        repo.write("folder/mine.txt", "mine\n");

        // The file that was not changed is updated.
        let reset = kept(&repo.path, marked(&repo.path).unwrap(), |hidden| {
            assert!(hidden.keys().eq([b"folder/mine.txt"]));
            repo.git(&["reset", "--quiet", "--hard", "HEAD~"]);
            assert_eq!(files(&repo)["folder/mine.txt"], "one\n");
            Ok(())
        });
        reset.unwrap();
        assert_eq!(files(&repo)["folder/mine.txt"], "mine\n");
        assert_eq!(files(&repo)["same.txt"], "one\n");
        let left = || {
            let git = fs::read_dir(repo.path.join(".git")).unwrap();
            let names = git.map(|item| item.unwrap().file_name().into_string().unwrap());
            names.filter(|name| name.starts_with("gitmiro")).count()
        };
        assert_eq!(left(), 0);

        // When it cannot come back, the error says where to find it.
        let folder = repo.path.join("folder");
        let error = kept(&repo.path, marked(&repo.path).unwrap(), |_| {
            fs::remove_dir_all(&folder).unwrap();
            fs::write(&folder, "").unwrap();
            Ok(())
        });
        let error = error.unwrap_err();
        let (_, copy) = error.split_once("it is in ").unwrap();
        assert_eq!(fs::read(copy).unwrap(), b"mine\n");
        assert_eq!(left(), 1);
    }
}
