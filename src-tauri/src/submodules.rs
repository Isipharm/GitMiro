//! Issue #69: the submodules that the index of the open repository records. Those inside one of them show once it is opened,
//! as any other repository.
//!
//! Their addresses come from whoever wrote the repository: Git applies the rules it keeps for them, and never those of a
//! clone that the user asked for (`network`). No link is entered on the way to a folder. Git alone would move the HEAD of a
//! submodule away from commits that nothing else holds, write over the files that stand in the folder of one that is not
//! here, and leave a failed addition half staged.

use crate::{
    Collect, Stop,
    branches::{self, Head},
    discard::standing,
    display_git_path, execute, execute_ok,
    fetch::Context,
    git_in, git_output, git_path, git_path_os_string, git_text, is_gitlink, network_error,
    operation::Paths,
    parse_status, remotes, remove_partial_clone,
    stash::names,
    validate_clone_source, whole_status,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    fs,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::{MutexGuard, PoisonError, atomic::Ordering},
};

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Submodule {
    path: String,
    path_bytes: Vec<u8>,
    /// What `.gitmodules` says of it: its name, which is not always its path, and its address, without its secrets.
    name: Option<String>,
    url: Option<String>,
    /// The commit that the index records; none in a conflict.
    commit: Option<String>,
    /// Its repository is in its folder.
    initialized: bool,
}

/// What goes away with a submodule, and is nowhere else.
#[derive(Debug, Default, Deserialize, PartialEq, Serialize)]
pub(crate) struct Losses {
    /// The changed and new files, those of the submodules inside it too.
    files: BTreeSet<String>,
    /// The commits that no remote branch holds.
    commits: usize,
    stashes: usize,
}

/// Each submodule by the bytes of its path.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Add {
        url: String,
        folder: String,
    },
    /// Goes to the recorded commit, with the submodules inside it. One that is not here is downloaded first.
    Update {
        path: Vec<u8>,
    },
    /// Takes the address of `.gitmodules` again.
    Sync {
        path: Vec<u8>,
    },
    /// Unless something else would be lost than the `losses` that were shown.
    Delete {
        path: Vec<u8>,
        losses: Losses,
    },
}

/// Runs the action. A cancel applies while Git downloads.
pub(crate) fn change(root: &Path, action: &Action, context: &Context) -> Result<(), String> {
    match action {
        Action::Add { url, folder } => add(root, url.trim(), folder.trim(), context),
        Action::Update { path } => update(root, path, context)
            .map_err(|error| format!("{}: {error}", display_git_path(path))),
        Action::Sync { path } => {
            let _mutation = lock(context);
            // Git would write an empty address in place of one it refuses.
            find(root, path)?.url.ok_or(NO_ADDRESS)?;
            let args = ["--literal-pathspecs", "submodule", "--quiet", "sync", "--"];
            let mut command = git_in(root, &args);
            command.arg(git_path_os_string(path)?);
            execute_ok(command, Collect::default()).map(drop)
        }
        Action::Delete { path, losses } => {
            let _mutation = lock(context);
            delete(root, path, losses)
        }
    }
}

const NO_ADDRESS: &str = "'.gitmodules' gives no address for this submodule. Nothing was changed";

fn lock<'a>(context: &Context<'a>) -> MutexGuard<'a, ()> {
    context
        .mutation
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// The submodules, by path. No Git runs for a repository without any, two do whatever their number.
pub(crate) fn list(root: &Path) -> Result<Vec<Submodule>, String> {
    let described = described(root)?;
    if described.is_empty() {
        // Their mode in the index. ponytail: a split index holds its entries elsewhere; only `.gitmodules` tells then.
        let index = fs::read(Paths::read(root)?.get("index")).unwrap_or_default();
        if !index.windows(4).any(|bytes| bytes == [0, 0, 0xE0, 0]) {
            return Ok(Vec::new());
        }
    }
    let options = Collect {
        stdout_limit: usize::MAX, // every file of the repository, whatever its size
        ..Collect::default()
    };
    let index = execute_ok(git_in(root, &["ls-files", "--stage", "-z"]), options)?.stdout;
    let mut submodules = BTreeMap::new();
    for entry in index.split(|byte| *byte == 0) {
        // `160000 <commit> <stage>\t<path>`
        let Some((entry, path)) = entry
            .strip_prefix(b"160000 ")
            .and_then(|entry| split_once(entry, b'\t'))
        else {
            continue;
        };
        let commit = entry.strip_suffix(b" 0");
        let commit = commit.map(|id| String::from_utf8_lossy(id).into_owned());
        submodules.insert(path, commit);
    }
    let submodules = submodules.into_iter().map(|(path, commit)| {
        let known = described
            .iter()
            .find(|(_, [place, _])| place.as_deref() == Some(path));
        let url = known.and_then(|(_, [_, url])| url.as_ref());
        let git = standing(root, &[path, b"/.git"].concat());
        Submodule {
            path: display_git_path(path),
            path_bytes: path.to_vec(),
            name: known.map(|(name, _)| name.clone()),
            url: url.map(|url| remotes::redact(&String::from_utf8_lossy(url))),
            commit,
            initialized: matches!(git, Ok(Some(_))),
        }
    });
    Ok(submodules.collect())
}

fn split_once(bytes: &[u8], at: u8) -> Option<(&[u8], &[u8])> {
    let position = bytes.iter().position(|byte| *byte == at)?;
    Some((&bytes[..position], &bytes[position + 1..]))
}

/// The path and the address of each name.
type Described = BTreeMap<String, [Option<Vec<u8>>; 2]>;

/// What `.gitmodules` tells, but for a name that leaves the folder of the repositories, and for what Git ignores there: a
/// value that it could take for an option, a link in place of the file.
fn described(root: &Path) -> Result<Described, String> {
    let mut described = Described::new();
    let file = fs::symlink_metadata(root.join(".gitmodules"));
    if !file.is_ok_and(|file| file.is_file()) {
        return Ok(described);
    }
    for entry in names(root, &["config", "--file", ".gitmodules", "--list", "-z"])? {
        let Some((key, value)) = split_once(&entry, b'\n') else {
            continue;
        };
        let key = String::from_utf8_lossy(key);
        let key = key.strip_prefix("submodule.");
        let (name, field) = match key.and_then(|key| key.rsplit_once('.')) {
            Some((name, "path")) => (name, 0),
            Some((name, "url")) => (name, 1),
            _ => continue,
        };
        let folder = name.replace('\\', "/");
        let mut folder = Path::new(&folder).components();
        let inside = !name.is_empty() && folder.all(|part| matches!(part, Component::Normal(_)));
        if inside && !value.starts_with(b"-") {
            described.entry(name.to_owned()).or_default()[field] = Some(value.to_vec());
        }
    }
    Ok(described)
}

fn find(root: &Path, path: &[u8]) -> Result<Submodule, String> {
    let mut submodules = list(root)?.into_iter();
    submodules
        .find(|submodule| submodule.path_bytes == path)
        .ok_or_else(|| "This submodule is no longer in the index. Nothing was changed".to_owned())
}

/// The repository that `root` is a submodule of.
pub(crate) fn parent(root: &Path) -> Result<Option<String>, String> {
    // No Git runs for a repository that is not inside another one.
    let mut above = root.ancestors().skip(1);
    if !above.any(|folder| folder.join(".git").exists()) {
        return Ok(None);
    }
    let parent = git_text(root, &["rev-parse", "--show-superproject-working-tree"])?;
    Ok(Some(parent).filter(|parent| !parent.is_empty()))
}

/// The folder of a submodule that is here, and its repository. Without a valid one, Git would answer for the parent, and act on it.
fn opened(root: &Path, submodule: &Submodule) -> Result<(PathBuf, PathBuf), String> {
    let folder = root.join(git_path_os_string(&submodule.path_bytes)?);
    let args = ["rev-parse", "--show-prefix", "--absolute-git-dir"];
    match git_text(&folder, &args)?.split_once('\n') {
        Some(("", repository)) => Ok((folder, repository.trim_end().into())),
        _ => Err("There is no valid repository in its folder. Nothing was changed".to_owned()),
    }
}

/// The folder of a submodule that is not here: nothing stands there, or an empty folder. The status of the parent never
/// shows what it would hold.
fn vacant(root: &Path, path: &[u8]) -> Result<PathBuf, String> {
    let empty = |folder: &Path| {
        folder.symlink_metadata().is_ok_and(|item| item.is_dir()) // not a link
            && fs::read_dir(folder).is_ok_and(|mut items| items.next().is_none())
    };
    match standing(root, path).map_err(|error| format!("{error}. Nothing was changed"))? {
        Some(folder) if !empty(&folder) => Err(format!(
            "'{}' already holds other files: move them away first. Nothing was changed",
            display_git_path(path)
        )),
        _ => Ok(root.join(git_path_os_string(path)?)),
    }
}

/// Git stages the whole of `.gitmodules` when it changes a submodule there.
fn gitmodules_staged(root: &Path) -> Result<(), String> {
    let args = ["--no-optional-locks", "status", "--porcelain=v2", "-z"];
    let args = [&args[..], &["--untracked-files=all", "--", ".gitmodules"]].concat();
    let status = execute_ok(git_in(root, &args), Collect::default())?.stdout;
    if parse_status(&status, false)?.unstaged.is_empty() {
        Ok(())
    } else {
        Err(
            "'.gitmodules' has changes that are not staged: stage or discard them first. Nothing was changed"
                .to_owned(),
        )
    }
}

/// Runs a Git that downloads what the repository asks for. `GIT_PROTOCOL_FROM_USER` is how Git tells it from what the user
/// asks for: a folder of this computer is then refused, unless their settings always allow it. `ext` runs commands: never.
fn network(context: &Context, folder: &Path, args: &[&str], more: &[&OsStr]) -> Result<(), String> {
    let mut command: Command = (context.git)();
    command
        .args(["-c", "protocol.ext.allow=never", "-C"])
        .arg(folder)
        .args(args)
        .args(more)
        .env("LC_ALL", "C")
        .env("GIT_PROTOCOL_FROM_USER", "0")
        .env("GIT_HTTP_LOW_SPEED_LIMIT", "1")
        .env(
            "GIT_HTTP_LOW_SPEED_TIME",
            context.stall.as_secs().to_string(),
        )
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Its own process group, as a clone: a cancel also stops what it started.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let options = Collect {
        allow_truncated_stdout: true,
        stop: Stop::WhenSet(context.cancel),
        ..Collect::default()
    };
    let output = match execute(command, options) {
        Ok((output, _)) if output.status.success() => return Ok(()),
        Ok((output, _)) => output,
        Err(_) if context.cancel.load(Ordering::Relaxed) => return Err("Cancelled".to_owned()),
        Err(error) => return Err(error),
    };
    let error = remotes::redact_text(&network_error(&output, "submodule"), &[]);
    // Git tries a clone twice.
    let error = error.split("\nFailed to clone").next().unwrap_or_default();
    let meaning = if error.contains("transport 'file' not allowed") {
        "Git does not take a submodule from a folder of this computer, unless protocol.file.allow is set to always\n"
    } else if error.contains("not our ref") {
        "Its remote does not have the recorded commit, which was perhaps never pushed\n"
    } else {
        ""
    };
    Err(format!("{meaning}{error}"))
}

/// Brings a submodule, then those inside it, until one fails. The others can be asked for once it is opened.
fn update(root: &Path, path: &[u8], context: &Context) -> Result<(), String> {
    bring(root, path, context)?;
    let folder = root.join(git_path_os_string(path)?);
    for inside in list(&folder)? {
        // Nobody could bring one that `.gitmodules` does not describe.
        if inside.initialized || inside.url.is_some() {
            update(&folder, &inside.path_bytes, context).map_err(|error| {
                format!(
                    "it is at the recorded commit, but not '{}' inside it: {}",
                    inside.path,
                    error.trim_end_matches(". Nothing was changed")
                )
            })?;
        }
    }
    Ok(())
}

/// Puts a submodule at the recorded commit.
fn bring(root: &Path, path: &[u8], context: &Context) -> Result<(), String> {
    let mutation = lock(context);
    let submodule = find(root, path)?;
    let commit = submodule
        .commit
        .as_deref()
        .ok_or("it is in conflict: resolve it first. Nothing was changed")?;
    if !submodule.initialized {
        return download(root, &submodule, commit, context, mutation);
    }

    // Always the recorded commit, whatever `submodule.<name>.update` asks for.
    let (folder, _) = opened(root, &submodule)?;
    let ready = || {
        let state = branches::read(&folder)?;
        branches::refusal(&folder, &state)?;
        branches::check_leaving(&folder, &state.branches.head, commit)?;
        Ok::<_, String>(state)
    };
    if matches!(branches::head(&folder)?, Head::Attached { id, .. } | Head::Detached { id } if id == commit)
    {
        return Ok(());
    }
    let state = ready()?;
    if branches::known_commit(&folder, commit).is_ok() {
        return branches::detach(&folder, &state, commit);
    }
    drop(mutation);
    fetch(&folder, commit, context)?;
    let _mutation = lock(context);
    branches::detach(&folder, &ready()?, commit)
}

/// Brings the recorded commit in a submodule: with the branches of its remote, or alone.
fn fetch(folder: &Path, commit: &str, context: &Context) -> Result<(), String> {
    let remotes = git_text(folder, &["remote"])?;
    let remote = remotes.lines().find(|name| *name == "origin");
    let remote = remote
        .or(remotes.lines().next())
        .ok_or("it does not have the recorded commit, nor a remote to ask. Nothing was changed")?;
    let args = [
        "fetch",
        "--quiet",
        "--no-recurse-submodules",
        "--upload-pack=git-upload-pack",
        "--",
        remote,
    ];
    network(context, folder, &args, &[])?;
    if branches::known_commit(folder, commit).is_err() {
        network(context, folder, &args, &[commit.as_ref()])?;
    }
    Ok(())
}

/// Clones a submodule into its folder, and goes to the recorded commit.
fn download(
    root: &Path,
    submodule: &Submodule,
    commit: &str,
    context: &Context,
    mutation: MutexGuard<()>,
) -> Result<(), String> {
    let (Some(name), Some(_)) = (&submodule.name, &submodule.url) else {
        return Err(NO_ADDRESS.to_owned());
    };
    let folder = vacant(root, &submodule.path_bytes)?;
    fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let repository = git_path(root, "modules")?.join(name);
    let known = repository.exists();
    if known {
        // Its folder was emptied, but its repository stayed: Git takes it back, and moves its HEAD.
        branches::check_leaving(&repository, &branches::head(&repository)?, commit).map_err(
            |error| {
                format!(
                    "its repository is still in {}: {error}",
                    repository.display()
                )
            },
        )?;
    }
    let setting = format!("submodule.{name}.url");
    let registered = git_output(root, &["config", "--local", "--get", &setting])?;
    drop(mutation);

    let path = git_path_os_string(&submodule.path_bytes)?;
    let args = ["--literal-pathspecs", "submodule", "--quiet", "update"];
    let args = [&args[..], &["--init", "--checkout", "--"]].concat();
    let Err(error) = network(context, root, &args, &[&path]) else {
        return Ok(());
    };
    let repository = (!known).then_some(repository);
    let name = (!registered.status.success()).then_some(name.as_str());
    let left = undo(root, &folder, repository.as_deref(), name);
    let _ = fs::create_dir_all(&folder); // Git keeps an empty folder in place of a submodule that is not here
    Err(format!("{error}. {left}"))
}

/// Removes what a download created before it failed, so that the next try starts again: the folder, and the repository and
/// the settings if they were not there before. Says what is left.
fn undo(root: &Path, folder: &Path, repository: Option<&Path>, name: Option<&str>) -> String {
    if let Some(name) = name {
        forget(root, name);
    }
    // The folder first: Git cannot read the parent when it names a repository that is gone.
    for created in [Some(folder), repository].into_iter().flatten() {
        if !remove_partial_clone(created) {
            return format!("Remove what is left of it in {}", created.display());
        }
    }
    // A name can hold slashes: the folders above the repository go too, up to the first that is not empty.
    let mut above = repository
        .into_iter()
        .flat_map(|place| place.ancestors().skip(1));
    let _ = above.all(|folder| fs::remove_dir(folder).is_ok());
    "Nothing was changed".to_owned()
}

/// Removes the settings of a submodule from the repository, if there are any.
fn forget(root: &Path, name: &str) {
    let section = format!("submodule.{name}");
    let _ = git_output(root, &["config", "--local", "--remove-section", &section]);
}

/// Adds the repository at `url` in `folder`, and stages it with `.gitmodules`.
fn add(root: &Path, url: &str, folder: &str, context: &Context) -> Result<(), String> {
    let folder = if cfg!(windows) {
        folder.replace('\\', "/")
    } else {
        folder.to_owned()
    };
    let path = folder.trim_end_matches('/');
    if url.is_empty() {
        return Err("Invalid empty URL. Nothing was changed".to_owned());
    }
    if path.is_empty() {
        return Err("Invalid empty directory. Nothing was changed".to_owned());
    }
    // Git resolves a relative address against the one of the parent.
    if !(url.starts_with("./") || url.starts_with("../")) || url.contains(char::is_control) {
        validate_clone_source(url).map_err(|error| format!("{error}. Nothing was changed"))?;
    }
    if path
        .split('/')
        .any(|name| name.eq_ignore_ascii_case(".git"))
    {
        return Err(
            "Git keeps its own files in '.git': choose another directory. Nothing was changed"
                .to_owned(),
        );
    }

    let mutation = lock(context);
    gitmodules_staged(root)?;
    let place = vacant(root, path.as_bytes())?;
    if is_gitlink(root, path.as_bytes())? {
        return Err(
            "A submodule is already recorded there: initialize it. Nothing was changed".to_owned(),
        );
    }
    let absent = place.ancestors().take_while(|folder| !folder.exists());
    let absent: Vec<_> = absent.collect();
    let described = described(root)?;
    let modules = git_path(root, "modules")?;
    let free = |name: &String| !described.contains_key(name) && !modules.join(name).exists();
    let name = Some(path.to_owned()).filter(free).unwrap_or_else(|| {
        // The repository of a submodule that was deleted or moved may still have that name.
        let names = (2..).map(|number| format!("{path}-{number}"));
        names.into_iter().find(free).expect("one is free")
    });
    let gitmodules = root.join(".gitmodules");
    let before = fs::read(&gitmodules).ok();
    let _ = fs::remove_dir(&place); // Git refuses even an empty folder
    drop(mutation);

    let args = ["--literal-pathspecs", "submodule", "--quiet", "add"];
    let args = [&args[..], &["--name", &name, "--", url, path]].concat();
    let Err(error) = network(context, root, &args, &[]) else {
        return Ok(());
    };
    // It may have stopped between the index and `.gitmodules`.
    let _mutation = lock(context);
    if is_gitlink(root, path.as_bytes()).unwrap_or_default() {
        let _ = git_output(root, &["update-index", "--force-remove", "--", path]);
    }
    if fs::read(&gitmodules).ok() != before {
        let _ = match before {
            Some(before) => fs::write(&gitmodules, before),
            None => fs::remove_file(&gitmodules),
        };
    }
    let left = undo(root, &place, Some(&modules.join(&name)), Some(&name));
    if absent.is_empty() {
        let _ = fs::create_dir(&place);
    }
    // Those above it that Git created, unless something else is there since.
    for folder in absent {
        let _ = fs::remove_dir(folder);
    }
    Err(format!("{error}. {left}"))
}

/// What deleting this submodule would lose. Changes nothing.
pub(crate) fn losses(root: &Path, path: &[u8]) -> Result<Losses, String> {
    count(root, &find(root, path)?).map(|(losses, _)| losses)
}

/// What is lost with a submodule, and the repositories that go away with it.
fn count(root: &Path, submodule: &Submodule) -> Result<(Losses, BTreeSet<PathBuf>), String> {
    let mut losses = Losses::default();
    let mut repositories = BTreeSet::new();
    visit(root, submodule, "", &mut losses.files, &mut repositories)?;
    for repository in &repositories {
        let git = |args: &[&str]| {
            // Its folder may be gone.
            let args = [&["--git-dir=.", "--work-tree=."], args].concat();
            git_text(repository, &args)
                .map_err(|error| format!("{}: {error}", repository.display()))
        };
        let args = ["rev-list", "--count", "--exclude=refs/stash", "--all"];
        let commits = git(&[&args[..], &["--not", "--remotes"]].concat())?;
        losses.commits += commits
            .parse::<usize>()
            .map_err(|error| error.to_string())?;
        losses.stashes += git(&["stash", "list"])?.lines().count();
    }
    Ok((losses, repositories))
}

/// Adds the changed and new files of a submodule that is here and of those inside it, and their repositories.
fn visit(
    root: &Path,
    submodule: &Submodule,
    above: &str,
    files: &mut BTreeSet<String>,
    repositories: &mut BTreeSet<PathBuf>,
) -> Result<(), String> {
    if !submodule.initialized {
        return Ok(());
    }
    let (folder, repository) = opened(root, submodule)?;
    let above = format!("{above}{}/", submodule.path);
    let status = whole_status(&folder)?;
    let changed = status.staged.iter().chain(&status.unstaged);
    files.extend(changed.map(|entry| format!("{above}{}", entry.path)));
    stored(repository, repositories);
    for inside in list(&folder)? {
        visit(&folder, &inside, &above, files, repositories)?;
    }
    Ok(())
}

/// Adds a repository and those that it keeps, even for submodules that are no longer in a folder.
fn stored(repository: PathBuf, repositories: &mut BTreeSet<PathBuf>) {
    let mut folders = vec![repository.join("modules")];
    repositories.insert(repository);
    while let Some(folder) = folders.pop() {
        for item in fs::read_dir(folder).into_iter().flatten().flatten() {
            if item.path().join("HEAD").exists() {
                stored(item.path(), repositories);
            } else if item.file_type().is_ok_and(|kind| kind.is_dir()) {
                folders.push(item.path()); // a name can hold slashes
            }
        }
    }
}

/// Removes a submodule from the index, `.gitmodules` and the settings, with its folder and its repository.
fn delete(root: &Path, path: &[u8], shown: &Losses) -> Result<(), String> {
    let submodule = find(root, path)?;
    if submodule.commit.is_none() {
        return Err(
            "The submodule is in conflict: resolve it first. Nothing was changed".to_owned(),
        );
    }
    gitmodules_staged(root)?;
    let (losses, repositories) = count(root, &submodule)?;
    if losses != *shown {
        return Err("What would be lost is not what was shown. Nothing was changed".to_owned());
    }
    let mut places = Vec::new();
    if submodule.initialized {
        let (folder, repository) = opened(root, &submodule)?;
        // Only from where Git puts them: it may be the worktree of a repository that has nothing to do with this one.
        let modules = git_path(root, "modules")?;
        let own = repository.starts_with(&modules) && repository != modules;
        let shared = own
            && list(root)?.iter().any(|other| {
                let name = other.name.as_ref().filter(|_| other.path_bytes != path);
                name.is_some_and(|name| modules.join(name).starts_with(&repository))
            });
        let mut worktrees = repositories.iter().map(|place| place.join("worktrees"));
        if shared
            || worktrees.any(|place| fs::read_dir(place).is_ok_and(|mut all| all.next().is_some()))
        {
            return Err(format!(
                "Another submodule or worktree has its repository in {}. Nothing was changed",
                repository.display()
            ));
        }
        places.push(folder);
        if own {
            places.push(repository);
        }
    } else {
        vacant(root, path)?;
    }

    // Renamed first, which a file in use prevents, and deleted once Git has let them go. The folder before the repository:
    // Git cannot read the parent when a folder names a repository that is gone.
    let trash = format!("gitmiro-{}", uuid::Uuid::new_v4());
    let trash = Paths::read(root)?.get("index").with_file_name(trash);
    let moves: Vec<_> = (0..)
        .map(|place| trash.join(place.to_string()))
        .zip(places)
        .collect();
    let remove = || {
        fs::create_dir(&trash).map_err(|error| error.to_string())?;
        for (to, from) in &moves {
            fs::rename(from, to)
                .map_err(|error| format!("{} could not be moved: {error}", from.display()))?;
        }
        let mut command = git_in(
            root,
            &["--literal-pathspecs", "rm", "--quiet", "--force", "--"],
        );
        command.arg(git_path_os_string(path)?);
        execute_ok(command, Collect::default())
    };
    if let Err(error) = remove() {
        for (to, from) in moves.iter().rev().filter(|(to, _)| to.exists()) {
            if let Err(failure) = fs::rename(to, from) {
                return Err(format!(
                    "{error}. It could not be put back ({failure}): move {} to {}",
                    to.display(),
                    from.display()
                ));
            }
        }
        let _ = fs::remove_dir(&trash);
        return Err(format!("{error}. Nothing was changed"));
    }
    if let Some(name) = &submodule.name {
        forget(root, name);
    }
    if remove_partial_clone(&trash) {
        Ok(())
    } else {
        Err(format!(
            "The submodule was deleted, but its files are still in {}",
            trash.display()
        ))
    }
}

#[cfg(test)]
#[path = "submodules_tests.rs"]
mod tests;
