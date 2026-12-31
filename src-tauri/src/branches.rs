//! The branches (GM-87, GM-88): their list, and what the page does with them, at the click as in the Kotlin application (issue
//! #130). Git itself refuses a switch while an operation is in progress, over a local change, or to a branch that another
//! worktree has. `git switch` never forces, merges, stashes nor overwrites an ignored file here (`--no-overwrite-ignore`), and
//! the commits that only a detached HEAD holds are not left behind.

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, execute_asking, execute_ok, git_in, git_output, git_text,
    history_head, is_object_id, operation::Paths, optional_text, stash::slow, stdout_text,
    succeeded, tags,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// Above this many bytes of changed and untracked files, no fingerprint is computed: hashing them would be slow.
const MAX_FINGERPRINT_BYTES: u64 = 256 * 1024 * 1024;

/// What HEAD stands on. `Unborn`: HEAD names a branch that has no commit yet (a new repository, an orphan branch).
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(crate) enum Head {
    Attached {
        refname: String,
        name: String,
        id: String,
    },
    Detached {
        id: String,
    },
    Unborn {
        refname: String,
        name: String,
    },
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Upstream {
    /// `refs/remotes/<remote>/<branch>`, or `refs/heads/<branch>` for a local upstream.
    pub(crate) refname: String,
    pub(crate) name: String,
    /// The upstream is configured but its ref no longer exists (deleted on the remote and pruned).
    pub(crate) gone: bool,
    /// `None` when unknown (upstream gone); never a made-up 0.
    pub(crate) ahead: Option<u32>,
    pub(crate) behind: Option<u32>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Branch {
    /// Full ref name, the identity the page sends back.
    pub(crate) refname: String,
    /// `refname` without `refs/heads/` or `refs/remotes/` (`feature/x`, `origin/feature/x`).
    pub(crate) name: String,
    /// Full object id of the commit it points to.
    pub(crate) id: String,
    /// The ref this one points to (`origin/HEAD` -> `refs/remotes/origin/main`): never a target of an action.
    pub(crate) symbolic_target: Option<String>,
    /// HEAD is this branch.
    pub(crate) current: bool,
    pub(crate) upstream: Option<Upstream>,
    /// Another worktree has this branch checked out: it cannot be checked out here.
    pub(crate) worktree: Option<String>,
    /// A prune offers to delete it (issue #61): its branch on a remote is gone.
    pub(crate) prunable: bool,
}

/// Never pruned, even without their branch on a remote, as in the Kotlin application.
const NEVER_PRUNED: [&str; 4] = ["main", "master", "develop", "dev"];

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Branches {
    pub(crate) local: Vec<Branch>,
    pub(crate) remote: Vec<Branch>,
}

/// Writes nothing.
fn list(root: &Path) -> Result<Branches, String> {
    let current = current(root)?;
    Ok(among(root, current.as_deref(), &listed(root)?))
}

/// What the status does not show: the bytes, type and executable bit of every untracked file, of every tracked
/// file whose working tree copy differs from the index (`.M`, `.T`, `.A` intent-to-add), and of every unmerged file
/// (GM-110; `absent` when deleted), whose status line stays the same when they are edited again. An unchanged tracked
/// file is left to Git: any edit makes it `.M`. Ignored files
/// are not in the status, so not here either (`--no-overwrite-ignore` protects them on a switch). Reads the files and
/// writes nothing (`hash-object` without `-w` or filters, no index refresh). An unreadable or vanished file, another
/// file type, or over `MAX_FINGERPRINT_BYTES` is an error, never a partial fingerprint.
pub(crate) fn fingerprint(root: &Path, status: &[u8]) -> Result<Vec<u8>, String> {
    let malformed = || "Malformed Git status record".to_owned();
    // (path, type and mode, read by hash-object)
    let mut entries = Vec::new();
    let mut stdin_paths = Vec::new();
    let mut size = 0;
    let mut records = status.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        let changed = |fields: usize| -> Result<Option<&[u8]>, String> {
            let fields: Vec<_> = record.splitn(fields, |byte| *byte == b' ').collect();
            let worktree = fields
                .get(1)
                .and_then(|xy| xy.get(1))
                .ok_or_else(malformed)?;
            Ok((!b".D".contains(worktree)).then(|| fields[fields.len() - 1]))
        };
        let path = match record.first() {
            Some(b'1') => changed(9)?,
            Some(b'2') => {
                records.next(); // the original path of a rename
                changed(10)?
            }
            Some(b'?') => Some(record.get(2..).ok_or_else(malformed)?),
            // GM-110: a conflicted file's content changes without changing its status line (GM-108 o14).
            Some(b'u') => record.splitn(11, |byte| *byte == b' ').nth(10),
            _ => None,
        };
        let Some(path) = path else { continue };
        let shown = String::from_utf8_lossy(path);
        let unreadable = |error: std::io::Error| format!("'{shown}' could not be read: {error}");
        let file =
            root.join(os_path(path).ok_or_else(|| format!("'{shown}' is not a valid path here"))?);
        let metadata = match fs::symlink_metadata(&file) {
            // An unmerged path deleted in the working tree (DD, UD, DU resolved by deletion).
            Err(error)
                if error.kind() == std::io::ErrorKind::NotFound
                    && record.first() == Some(&b'u') =>
            {
                entries.push((path, b"absent".to_vec(), false));
                continue;
            }
            result => result.map_err(unreadable)?,
        };
        let kind = metadata.file_type();
        let description = if kind.is_symlink() {
            // The target's own bytes: display() or a UTF-8 conversion maps different non-UTF-8 targets to one text.
            let target = fs::read_link(&file).map_err(unreadable)?;
            let mut description = b"link ".to_vec();
            description.extend_from_slice(target.as_os_str().as_encoded_bytes());
            description
        } else if kind.is_dir() {
            // A submodule or a nested repository: Git does not look inside it, nor does a switch.
            b"dir".to_vec()
        } else if kind.is_file() {
            size += metadata.len();
            quote(path, &mut stdin_paths);
            #[cfg(unix)]
            let executable =
                std::os::unix::fs::PermissionsExt::mode(&metadata.permissions()) & 0o111 != 0;
            #[cfg(not(unix))]
            let executable = false;
            if executable {
                b"file x".to_vec()
            } else {
                b"file".to_vec()
            }
        } else {
            return Err(format!("'{shown}' is not a file, a folder or a link"));
        };
        entries.push((path, description, kind.is_file()));
    }
    if size > MAX_FINGERPRINT_BYTES {
        return Err(format!(
            "the changed and untracked files hold over {} MiB",
            MAX_FINGERPRINT_BYTES / 1024 / 1024
        ));
    }
    let ids = if stdin_paths.is_empty() {
        String::new()
    } else {
        stdout_text(&execute_ok(
            git_in(root, &["hash-object", "--no-filters", "--stdin-paths"]),
            Collect {
                input: Some(&stdin_paths),
                stdout_limit: MAX_HISTORY_REFS_BYTES,
                ..Collect::default()
            },
        )?)
    };
    let invalid = || "Git returned invalid object IDs".to_owned();
    let mut ids = ids.lines();
    let mut fingerprint = Vec::new();
    for (path, description, hashed) in entries {
        fingerprint.extend_from_slice(path);
        fingerprint.push(0);
        fingerprint.extend(description);
        if hashed {
            let id = ids
                .next()
                .filter(|id| is_object_id(id))
                .ok_or_else(invalid)?;
            fingerprint.push(b' ');
            fingerprint.extend_from_slice(id.as_bytes());
        }
        fingerprint.push(0);
    }
    if ids.next().is_some() {
        return Err(invalid());
    }
    Ok(fingerprint)
}

/// Appends `path` as one `--stdin-paths` line, C-quoted so that no name can end the line or start Git's own quoting
/// (a leading `"`, a newline, a trailing CR).
pub(crate) fn quote(path: &[u8], out: &mut Vec<u8>) {
    out.push(b'"');
    for &byte in path {
        if byte < 0x20 || byte == 0x7f || byte == b'"' || byte == b'\\' {
            out.extend_from_slice(format!("\\{byte:03o}").as_bytes());
        } else {
            out.push(byte);
        }
    }
    out.extend_from_slice(b"\"\n");
}

/// A path from Git's output: any bytes on Unix, UTF-8 on Windows (Git for Windows writes UTF-8).
pub(crate) fn os_path(bytes: &[u8]) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        Some(<std::ffi::OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(bytes).into())
    }
    #[cfg(not(unix))]
    {
        std::str::from_utf8(bytes).ok().map(PathBuf::from)
    }
}

/// What the file of HEAD holds; nothing for an old repository that has a link to the ref instead: only Git reads those.
fn head_file(root: &Path) -> Result<String, String> {
    let paths = Paths::read(root)?;
    let head = Some(paths.get("HEAD")).filter(|file| !file.is_symlink());
    let head = head.and_then(|file| fs::read_to_string(file).ok());
    Ok(head.unwrap_or_default().trim_end().to_owned())
}

/// The branch that HEAD is on, even without any commit; `None` when it is on a commit alone. From its file, without Git, but
/// for the repositories whose refs are in a table: that file then says nothing.
pub(crate) fn current(root: &Path) -> Result<Option<String>, String> {
    let head = head_file(root)?;
    match head.strip_prefix("ref: ") {
        Some(refname) if refname != "refs/heads/.invalid" => Ok(Some(refname.to_owned())),
        None if is_object_id(&head) => Ok(None),
        _ => optional_text(git_output(root, &["symbolic-ref", "--quiet", "HEAD"])?),
    }
}

/// The commit that HEAD is on, `None` when there is none yet: without Git when it `listed` its branch.
pub(crate) fn head_id(root: &Path, listed: &str) -> Result<Option<String>, String> {
    let id = match current(root)? {
        Some(on) => {
            let mut records = records(listed).into_iter();
            let branch = records.find(|[refname, ..]| *refname == on);
            branch.map(|[_, id, ..]| id.to_owned())
        }
        None => Some(head_file(root)?).filter(|id| is_object_id(id)),
    };
    id.map_or_else(|| history_head(root), |id| Ok(Some(id)))
}

pub(crate) fn head(root: &Path) -> Result<Head, String> {
    Ok(match (current(root)?, history_head(root)?) {
        (Some(refname), Some(id)) => Head::Attached {
            name: short_name(&refname).to_owned(),
            refname,
            id,
        },
        (Some(refname), None) => {
            // Git fails here on a branch that it cannot read: it is not one without any commit.
            optional_text(git_output(root, &["symbolic-ref", "--quiet", "HEAD"])?)?;
            Head::Unborn {
                name: short_name(&refname).to_owned(),
                refname,
            }
        }
        (None, Some(id)) => Head::Detached { id },
        (None, None) => return Err("HEAD is neither a branch nor a commit".to_owned()),
    })
}

pub(crate) fn short_name(refname: &str) -> &str {
    refname
        .strip_prefix("refs/heads/")
        .or_else(|| refname.strip_prefix("refs/remotes/"))
        .unwrap_or(refname)
}

/// What Git says of a ref: its name, the id and the type of its object, the ref it points to, the upstream, how far from it, the
/// worktree that has it; the id and the type of what a tag names; the ref of the upstream on its remote.
type Ref<'a> = [&'a str; 10];

/// The branches, the tags and the stash, in one reading: `records` cuts it.
pub(crate) fn listed(root: &Path) -> Result<String, String> {
    let mut command = git_in(
        root,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)%00%(upstream)%00%(upstream:track)\
             %00%(worktreepath)%00%(*objectname)%00%(*objecttype)%00%(upstream:remoteref)%00",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
            "refs/stash",
        ],
    );
    // `ahead`, `behind` and `gone` are translated otherwise.
    command.env("LC_ALL", "C");
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..Collect::default()
    };
    execute_ok(command, options).map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn records(listed: &str) -> Vec<Ref<'_>> {
    let fields: Vec<_> = listed.split('\0').collect();
    let mut records: Vec<Ref> = fields.as_chunks().0.to_vec();
    for record in &mut records {
        record[0] = record[0].trim_start_matches('\n'); // the end of the one before
    }
    records
}

/// The branches among what Git `listed`; HEAD is on the one named `on`.
pub(crate) fn among(root: &Path, on: Option<&str>, listed: &str) -> Branches {
    let here = fs::canonicalize(root).ok();
    let (mut local, mut remote) = (Vec::new(), Vec::new());
    for [refname, id, kind, symref, upstream, track, worktree, ..] in records(listed) {
        let is_local = refname.starts_with("refs/heads/");
        if !(is_local || refname.starts_with("refs/remotes/"))
            || kind != "commit"
            || !is_object_id(id)
        {
            continue;
        }
        let current = on == Some(refname);
        let worktree = (!worktree.is_empty()
            && fs::canonicalize(worktree)
                .ok()
                .zip(here.as_ref())
                .is_none_or(|(path, here)| path != *here))
        .then(|| worktree.to_owned());
        let name = short_name(refname);
        let upstream = (!upstream.is_empty()).then(|| tracking(upstream, track));
        let gone = upstream
            .as_ref()
            .is_some_and(|upstream| upstream.gone && upstream.refname.starts_with("refs/remotes/"));
        let spared =
            current || worktree.is_some() || !symref.is_empty() || NEVER_PRUNED.contains(&name);
        let branch = Branch {
            refname: refname.to_owned(),
            name: name.to_owned(),
            id: id.to_owned(),
            symbolic_target: (!symref.is_empty()).then(|| symref.to_owned()),
            current,
            upstream,
            worktree,
            prunable: gone && !spared,
        };
        if is_local {
            local.push(branch);
        } else {
            remote.push(branch);
        }
    }
    Branches { local, remote }
}

/// Reads `%(upstream:track)`: empty when in sync, `[gone]`, `[ahead N]`, `[behind N]`, `[ahead N, behind M]`.
fn tracking(refname: &str, track: &str) -> Upstream {
    let mut upstream = Upstream {
        refname: refname.to_owned(),
        name: short_name(refname).to_owned(),
        gone: track == "[gone]",
        ahead: None,
        behind: None,
    };
    if upstream.gone {
        return upstream;
    }
    let (mut ahead, mut behind) = (Some(0), Some(0));
    if let Some(counts) = track.strip_prefix('[').and_then(|t| t.strip_suffix(']')) {
        for count in counts.split(", ") {
            match count.split_once(' ') {
                Some(("ahead", n)) => ahead = n.parse().ok(),
                Some(("behind", n)) => behind = n.parse().ok(),
                _ => (ahead, behind) = (None, None),
            }
        }
    } else if !track.is_empty() {
        (ahead, behind) = (None, None);
    }
    (upstream.ahead, upstream.behind) = (ahead, behind);
    upstream
}

/// Runs a Git command that changes a branch or a tag, and gives what it printed. Hooks may run, and Git LFS download files.
pub(crate) fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    execute_asking(git_in(root, args), slow())
        .and_then(succeeded)
        .map(|output| stdout_text(&output))
}

/// The name of the local branch `refname`.
fn local(refname: &str) -> Result<&str, String> {
    refname
        .strip_prefix("refs/heads/")
        .ok_or_else(|| "Choose a local branch. Nothing was changed".to_owned())
}

/// The name of the remote-tracking branch `refname`, never the HEAD of a remote, which only points to one.
pub(crate) fn remote(refname: &str) -> Result<&str, String> {
    refname
        .strip_prefix("refs/remotes/")
        .filter(|name| !name.ends_with("/HEAD"))
        .ok_or_else(|| "Choose a remote-tracking branch. Nothing was changed".to_owned())
}

/// The name of the branch `refname`, local or remote-tracking.
pub(crate) fn named(refname: &str) -> Result<&str, String> {
    local(refname).or_else(|_| remote(refname))
}

/// Refuses leaving a detached HEAD for `target`, a ref or a commit, when nothing else keeps its commits (only the reflog would).
pub(crate) fn check_leaving(root: &Path, target: &str) -> Result<(), String> {
    if current(root)?.is_some() {
        return Ok(());
    }
    // Without what is not here yet, such as a commit of a submodule that is still to fetch.
    let args = ["rev-list", "--ignore-missing", "--max-count=1", "HEAD"];
    let held = ["--not", target, "--branches", "--tags", "--remotes"];
    let args = [&args[..], &held].concat();
    if git_text(root, &args)?.is_empty() {
        Ok(())
    } else {
        Err("HEAD is detached on commits that no branch holds; create a branch on HEAD first, or they would only be \
             kept by the reflog. Nothing was changed"
            .to_owned())
    }
}

const FOLDER: &str = "refs/heads/";

/// Refuses the name of another ref of `folder` in another case, or one that is a folder of the other (`feature`, `feature/x`):
/// they would be one file on Windows and macOS. Git checks the rest.
pub(crate) fn check_new_name(root: &Path, folder: &str, name: &str) -> Result<(), String> {
    let kind = if folder == tags::FOLDER {
        "tag"
    } else {
        "branch"
    };
    let args = ["for-each-ref", "--format=%(refname)", folder];
    let options = Collect {
        stdout_limit: MAX_HISTORY_REFS_BYTES,
        ..Collect::default()
    };
    let taken = stdout_text(&execute_ok(git_in(root, &args), options)?);
    // The current branch may have no commit yet, and is then not in the list.
    let current = current(root)?;
    let new = name.to_lowercase();
    let taken = taken.lines().chain(current.as_deref());
    for existing in taken.filter_map(|refname| refname.strip_prefix(folder)) {
        let lower = existing.to_lowercase();
        if lower == new {
            return Err(format!(
                "A {kind} named '{existing}' already exists. Nothing was changed"
            ));
        }
        if new.starts_with(&format!("{lower}/")) || lower.starts_with(&format!("{new}/")) {
            return Err(format!(
                "'{name}' clashes with the {kind} '{existing}': a name cannot also be a folder of names. Nothing was \
                 changed"
            ));
        }
    }
    Ok(())
}

/// Goes to `target`, a ref or a commit. When a hook of the user fails once there, the error starts with what Git says of it.
fn switch(root: &Path, options: &[&str], target: &str) -> Result<(), String> {
    check_leaving(root, target)?;
    run(
        root,
        &[&["switch", "--no-overwrite-ignore"], options].concat(),
    )
    .map(drop)
}

/// Switches to the local branch `refname`.
pub(crate) fn checkout(root: &Path, refname: &str) -> Result<(), String> {
    // `--`: a name may start with `-`.
    switch(root, &["--no-guess", "--", local(refname)?], refname)
}

/// Goes to the commit `id`, on no branch.
pub(crate) fn detach(root: &Path, id: &str) -> Result<(), String> {
    commit_id(id)?;
    switch(root, &["--detach", id], id)
}

/// Creates the local branch `name` on the commit `start`, and switches to it.
pub(crate) fn create(root: &Path, name: &str, start: &str) -> Result<(), String> {
    commit_id(start)?;
    create_and_switch(root, name, "--no-track", start)
}

/// Creates the local branch `name` on the remote-tracking branch `refname`, which it follows, and switches to it.
pub(crate) fn create_tracking(root: &Path, refname: &str, name: &str) -> Result<(), String> {
    remote(refname)?;
    create_and_switch(root, name, "--track", refname)
}

fn create_and_switch(root: &Path, name: &str, track: &str, start: &str) -> Result<(), String> {
    check_new_name(root, FOLDER, name)?;
    // Before the switch: `git switch --create` updates the files first, and leaves them so when it cannot write the ref.
    git_text(root, &["branch", track, "--", name, start])?;
    let refname = format!("refs/heads/{name}");
    checkout(root, &refname).inspect_err(|_| {
        // Unless HEAD is there, and only what comes after the switch failed.
        if current(root).is_ok_and(|current| current.as_deref() != Some(&refname)) {
            let _ = delete(root, &refname);
        }
    })
}

const NO_COMMIT: &str = "This commit does not exist in this repository. Nothing was changed";

/// Refuses what cannot be the id of a commit. Git says whether it is one.
pub(crate) fn commit_id(id: &str) -> Result<(), String> {
    is_object_id(id).then_some(()).ok_or(NO_COMMIT.to_owned())
}

/// Refuses what is not the id of a commit of this repository.
pub(crate) fn known_commit(root: &Path, id: &str) -> Result<(), String> {
    commit_id(id)?;
    let commit = format!("{id}^{{commit}}");
    let args = ["rev-parse", "--verify", "--quiet", &commit];
    let found = optional_text(git_output(root, &args)?)?;
    (found.as_deref() == Some(id))
        .then_some(())
        .ok_or(NO_COMMIT.to_owned())
}

/// Renames the local branch `refname`: its commits, its reflog and its settings go with it, and so does HEAD.
pub(crate) fn rename(root: &Path, refname: &str, new_name: &str) -> Result<(), String> {
    let name = local(refname)?;
    check_new_name(root, FOLDER, new_name)?;
    run(root, &["branch", "--move", "--", name, new_name]).map(drop)
}

/// Deletes the local branch `refname`, with its commits, as the Kotlin application does. Git says where it was.
pub(crate) fn delete(root: &Path, refname: &str) -> Result<String, String> {
    run(
        root,
        &["branch", "--delete", "--force", "--", local(refname)?],
    )
}

/// A branch as the page showed it.
#[derive(Deserialize)]
pub(crate) struct Shown {
    refname: String,
    id: String,
}

/// Deletes local branches whose branch on a remote is gone (issue #61), even with commits that nothing else holds: a squash
/// merge leaves them so. Refused before any is deleted when one is not as shown, or not to be pruned.
pub(crate) fn delete_gone(root: &Path, shown: &[Shown]) -> Result<(), String> {
    let local = list(root)?.local;
    let mut args = vec!["branch", "--delete", "--force", "--"];
    for Shown { refname, id } in shown {
        let branch = local.iter().find(|branch| branch.refname == *refname);
        let Some(branch) = branch.filter(|branch| branch.id == *id && branch.prunable) else {
            return Err(format!(
                "'{}' is no longer a branch to prune. Nothing was changed",
                short_name(refname)
            ));
        };
        args.push(&branch.name);
    }
    run(root, &args).map(drop)
}

/// Makes the local branch `refname` follow the branch `upstream`, or none.
pub(crate) fn set_upstream(
    root: &Path,
    refname: &str,
    upstream: Option<&str>,
) -> Result<(), String> {
    let name = local(refname)?;
    let option = match upstream {
        Some(upstream) => {
            named(upstream)?;
            format!("--set-upstream-to={upstream}")
        }
        None => "--unset-upstream".to_owned(),
    };
    run(root, &["branch", &option, "--", name]).map(drop)
}

#[cfg(test)]
#[path = "branches_tests.rs"]
pub(crate) mod tests;
