//! Issue #63: a version of a file that a diff compares, held by Git or on disk: the whole text, or an image to show or to
//! open in another application. Nothing here writes to the repository, but the object that Git LFS downloads on demand.

use crate::{
    CANCELLED, Collect, credentials::Session, discard::standing, execute, git_in, git_text,
    is_object_id, read_blob, reveal, stderr_text,
};
use std::{
    fs,
    io::{self, Read},
    path::Path,
    process::Command,
    time::Duration,
};

/// The largest image that is read.
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

/// The first line of the text that Git holds in place of a file kept by Git LFS.
const LFS_POINTER: &str = "version https://git-lfs.github.com/spec/v1";

/// The formats that the Kotlin app shows, told by the extension: it also chooses the application that opens the file. SVG is
/// text there; it is markup too, which must not come from a repository into the page.
pub(crate) fn is_image(path_bytes: &[u8]) -> bool {
    let path = path_bytes.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico"]
        .iter()
        .any(|extension| path.ends_with(extension.as_bytes()))
}

/// Whether a patch shows a pointer to a file kept by Git LFS.
pub(crate) fn shows_lfs_pointer(patch: &str) -> bool {
    patch.lines().any(|line| line.get(1..) == Some(LFS_POINTER))
}

/// The SHA-256 that names, for Git LFS, the file that `pointer` stands for.
fn lfs_object(pointer: &[u8]) -> Option<&str> {
    std::str::from_utf8(pointer)
        .ok()?
        .strip_prefix(LFS_POINTER)?
        .lines()
        .find_map(|line| line.strip_prefix("oid sha256:"))
        .filter(|object| object.len() == 64 && object.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// The whole text of a version, as Git holds it: the form in which a diff shows its lines.
pub(crate) fn text(root: &Path, id: &str) -> Result<String, String> {
    if !is_object_id(id) {
        return Err("Invalid object ID".to_owned());
    }
    match read_blob(root, id.as_bytes())? {
        Some(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        None => Err("This file exceeds the 512 KiB preview limit".to_owned()),
    }
}

/// The version `id` of an image, or the one on disk without an `id`. `None` when only a Git LFS server has it: it is
/// downloaded if `download` says so.
pub(crate) fn image(
    root: &Path,
    path_bytes: &[u8],
    id: Option<&str>,
    download: bool,
) -> Result<Option<Vec<u8>>, String> {
    let bytes = match id {
        Some(id) if is_object_id(id) => {
            let command = git_in(root, &["cat-file", "blob", id]);
            from_git(command, Collect::default())?
        }
        Some(_) => return Err("Invalid object ID".to_owned()),
        None => {
            // No link is entered on the way, and what is not a plain file may have no end.
            let file = standing(root, path_bytes)?
                .filter(|file| file.symlink_metadata().is_ok_and(|item| item.is_file()));
            from_disk(&file.ok_or("The file is no longer on disk")?)?
        }
    };
    let Some(object) = lfs_object(&bytes) else {
        return Ok(Some(bytes));
    };
    // Where Git LFS keeps what it has: `lfs.storage`, from the Git folder that the worktrees share.
    let storage = [
        "config",
        "--type=path",
        "--default=lfs",
        "--get",
        "lfs.storage",
    ];
    let file = root
        .join(git_text(root, &["rev-parse", "--git-common-dir"])?)
        .join(git_text(root, &storage)?)
        .join("objects")
        .join(&object[..2])
        .join(&object[2..4])
        .join(object);
    if file.is_file() {
        return from_disk(&file).map(Some);
    }
    if !download {
        return Ok(None);
    }
    // The user asked for this one, whatever is left out of the other downloads.
    let mut command = git_in(
        root,
        &[
            "-c",
            "lfs.fetchinclude=",
            "-c",
            "lfs.fetchexclude=",
            "lfs",
            "smudge",
        ],
    );
    command.env_remove("GIT_LFS_SKIP_SMUDGE");
    let options = Collect {
        prompts: Session::open(&mut command, true),
        input: Some(&bytes),
        ..Collect::default()
    };
    let downloaded = from_git(command, options).map_err(|error| {
        if error == CANCELLED {
            "The download was cancelled".to_owned()
        } else {
            error
        }
    })?;
    // It gives the pointer back when `lfs.skipdownloaderrors` hides a failure.
    if lfs_object(&downloaded).is_some() {
        return Err("Git LFS could not download this version".to_owned());
    }
    Ok(Some(downloaded))
}

fn from_git(command: Command, options: Collect) -> Result<Vec<u8>, String> {
    let (output, truncated) = execute(
        command,
        Collect {
            allow_truncated_stdout: true,
            kill_on_truncated_stdout: true,
            stdout_limit: MAX_IMAGE_BYTES,
            ..options
        },
    )?;
    if truncated {
        Err(too_large())
    } else if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(stderr_text(&output))
    }
}

fn from_disk(file: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(file)
        .and_then(|file| {
            file.take(MAX_IMAGE_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(|error| format!("Could not read the file: {}", error.kind()))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(too_large());
    }
    Ok(bytes)
}

fn too_large() -> String {
    format!(
        "This image exceeds the {} MiB preview limit",
        MAX_IMAGE_BYTES >> 20
    )
}

/// Opens a version of an image with the application that the system associates with it: a copy, put in `copies`, so that
/// nothing done there reaches the repository. `launch` starts a command and tells whether it worked.
pub(crate) fn open_image(
    root: &Path,
    path_bytes: &[u8],
    id: Option<&str>,
    copies: &Path,
    launch: impl Fn(&mut Command) -> io::Result<bool>,
) -> Result<(), String> {
    // With another extension, the system could run what the repository holds.
    if !is_image(path_bytes) {
        return Err("Only an image can be opened in another application".to_owned());
    }
    let name = path_bytes.rsplit(|byte| *byte == b'/').next();
    let name = reveal::component(name.unwrap_or_default())?;
    let bytes = image(root, path_bytes, id, false)?
        .ok_or("Git LFS has not downloaded this version of the image")?;
    // The copies of more than a day go: a recent one may still be open, from another window too.
    let day = Duration::from_secs(24 * 60 * 60);
    for old in fs::read_dir(copies).into_iter().flatten().flatten() {
        let written = old.metadata().and_then(|folder| folder.modified());
        if written.is_ok_and(|time| time.elapsed().is_ok_and(|age| age > day)) {
            let _ = fs::remove_dir_all(old.path());
        }
    }
    // In a folder of its own: another version may be open under the same name.
    let folder = copies.join(uuid::Uuid::new_v4().to_string());
    let copy = folder.join(name);
    fs::create_dir_all(&folder)
        .and_then(|()| fs::write(&copy, bytes))
        .map_err(|error| format!("Could not write a copy of the image: {}", error.kind()))?;
    match launch(&mut reveal::open_file_command(&copy)) {
        Ok(true) => Ok(()),
        Ok(false) => Err("No application could open the image".to_owned()),
        Err(error) => Err(format!("Could not open the image: {error}")),
    }
}

#[cfg(test)]
#[path = "file_version_tests.rs"]
mod tests;
