//! Issue #66: tells the page that the open repository changed on disk, so that what an editor or a terminal did shows
//! without coming back to the window. The page learns nothing else: it reads the repository again with its usual commands.
//!
//! No event costs a Git process. What happens in the Git folder is sorted out by name; a file of the working tree counts
//! unless Git ignores it, which is asked for several files at once, and remembered.

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, branches::os_path, execute, execute_ok, git_in, log,
    operation, stderr_text,
};
use notify::{
    Config, Event, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher,
    event::ModifyKind,
};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io, mem,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

/// The page is told once nothing has happened for this long…
const QUIET: Duration = Duration::from_millis(250);
/// …or after this long, when changes keep coming.
const LONGEST: Duration = Duration::from_secs(1);
/// It is told that many times in a row, then once every `PACE`: a build that writes for minutes.
const QUICK: u32 = 6;
const PACE: Duration = Duration::from_secs(5);
/// How long a Git command that holds the index (a checkout) is left to end: its lock may also have been left behind.
const LOCKED: Duration = Duration::from_secs(10);
/// How many files one question to Git is about: each costs it a walk of the whole index.
const SAMPLE: usize = 20;

static EVENTS: AtomicU64 = AtomicU64::new(0);

/// The number of the last file event. A status carries the one read just before it: the page needs no other read for the
/// events up to there. What the app does itself ends with such a read, so it starts none.
pub(crate) fn last_event() -> u64 {
    EVENTS.load(Ordering::SeqCst)
}

fn next_event() -> u64 {
    EVENTS.fetch_add(1, Ordering::SeqCst) + 1
}

/// Watches a repository until it is dropped.
pub(crate) struct Watch(mpsc::Sender<Message>);

enum Message {
    Event(u64, notify::Result<Event>),
    Stop,
}

impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.0.send(Message::Stop);
    }
}

impl Watch {
    /// `tell` gets the number of the last event that counts, or `None`, once, when the watch ends by itself: the folder is
    /// gone, or the system gave up. It gets a first number at once, for what changed before the watch began.
    ///
    /// `by_folder` is for Linux, whose watches have no depth and are counted (`max_user_watches`): one for each folder that
    /// Git does not ignore. Elsewhere there is a single one, which on Windows also lets the user rename or delete the
    /// folders under it.
    pub(crate) fn start(
        root: &Path,
        by_folder: bool,
        tell: impl Fn(Option<u64>) + Send + 'static,
    ) -> Result<Self, String> {
        let (sender, messages) = mpsc::channel();
        let events = sender.clone();
        let watcher = RecommendedWatcher::new(
            move |event| {
                let _ = events.send(Message::Event(next_event(), event));
            },
            // Without the files that are only read: Git reads them all.
            Config::default().with_event_kinds(EventKindMask::CORE),
        );
        let started = watcher.and_then(|watcher| {
            let mut watched = Watched {
                watcher,
                by_folder,
                repository: Repository::find(root)
                    .map_err(|error| notify::Error::generic(&error))?,
            };
            watched.begin()?;
            Ok(watched)
        });
        let watched = started.map_err(|mut error| {
            error.paths.clear(); // the user knows which repository it is
            error.to_string()
        })?;
        tell(Some(next_event()));
        thread::spawn(move || watched.follow(&messages, tell));
        Ok(Self(sender))
    }
}

/// What happened since the page was last told.
struct Batch {
    first: Instant,
    last: Instant,
    not_before: Instant,
    /// The last event that counts whatever Git ignores, 0 when there is none.
    certain: u64,
    paths: HashMap<PathBuf, Seen>,
    /// What Git ignores may have changed.
    rules: bool,
}

impl Batch {
    /// The batch that waits, or a new one, for an event that happens now.
    fn open(waiting: &mut Option<Self>, not_before: Instant) -> &mut Self {
        let now = Instant::now();
        let batch = waiting.get_or_insert_with(|| Self {
            first: now,
            last: now,
            not_before,
            certain: 0,
            paths: HashMap::new(),
            rules: false,
        });
        batch.last = now;
        batch
    }

    fn due(&self) -> Instant {
        (self.last + QUIET)
            .min(self.first + LONGEST)
            .max(self.not_before)
    }
}

/// What happened to a file or folder of the working tree.
#[derive(Debug)]
struct Seen {
    number: u64,
    /// The first event made it.
    created: bool,
    /// Every event was about its content or its attributes.
    written: bool,
}

impl Seen {
    fn counts(&self, path: &Path) -> bool {
        match fs::symlink_metadata(path) {
            // The content of a folder is a list of names, which have events of their own.
            Ok(metadata) => !(self.written && metadata.is_dir()),
            // Made then removed: the temporary file of a save.
            Err(_) => !self.created,
        }
    }
}

struct Watched {
    watcher: RecommendedWatcher,
    by_folder: bool,
    repository: Repository,
}

impl Watched {
    fn begin(&mut self) -> notify::Result<()> {
        if self.by_folder {
            let root = self.repository.root.clone();
            self.repository.learn(&root);
        }
        let tops = BTreeSet::from(self.repository.folders().map(PathBuf::clone));
        for top in &tops {
            if tops
                .iter()
                .any(|other| top != other && top.starts_with(other))
            {
                continue;
            }
            if self.by_folder {
                self.watch_below(top)?;
            } else {
                self.watcher.watch(top, RecursiveMode::Recursive)?;
            }
        }
        Ok(())
    }

    /// A watch for `top` and for each folder below it where something can count.
    fn watch_below(&mut self, top: &Path) -> notify::Result<()> {
        let mut folders = vec![top.to_owned()];
        while let Some(folder) = folders.pop() {
            if !self.repository.may_hold(&folder) {
                continue;
            }
            if let Err(error) = self.watcher.watch(&folder, RecursiveMode::NonRecursive) {
                if fs::read_dir(&folder).is_ok() {
                    return Err(error);
                }
                continue; // removed meanwhile, or closed to the user: Git passes over it too
            }
            for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    let path = entry.path();
                    // Another repository says itself what it ignores.
                    if self.repository.in_tree(&path) && path.join(".git").exists() {
                        self.repository.learn(&path);
                    }
                    folders.push(path);
                }
            }
        }
        Ok(())
    }

    fn follow(mut self, messages: &mpsc::Receiver<Message>, tell: impl Fn(Option<u64>)) {
        let mut waiting: Option<Batch> = None;
        // Each batch adds `PACE` to it, and it goes down with time: `QUICK` of them fit in before one has to wait.
        let mut spent = Instant::now();
        let root = self.repository.root.clone();
        let end = |why: &str| {
            log::failed("Could not go on watching the repository", &root, why);
            tell(None);
        };
        loop {
            let message = match &waiting {
                // Nothing runs while nothing happens.
                None => messages.recv().map_err(RecvTimeoutError::from),
                // The delay first: there may always be another message.
                Some(batch) => match batch.due().checked_duration_since(Instant::now()) {
                    Some(left) => messages.recv_timeout(left),
                    None => Err(RecvTimeoutError::Timeout),
                },
            };
            match message {
                Ok(Message::Event(_, event)) if self.repository.ended_by(&event) => {
                    let removed = |event: Event| format!("{:?} was removed", event.paths);
                    return end(&event.map_or_else(|error| error.to_string(), removed));
                }
                Ok(Message::Event(number, Ok(event))) => {
                    let not_before = spent.checked_sub(PACE * QUICK).unwrap_or(spent);
                    if let Err(error) = self.note(number, event, &mut waiting, not_before) {
                        return end(&error.to_string());
                    }
                }
                Ok(Message::Event(_, Err(_))) => {}
                Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => {
                    let Some(mut batch) = waiting.take() else {
                        continue;
                    };
                    // A Git command is at work: what it leaves is read once, when it is done.
                    if batch.first.elapsed() < LOCKED && self.repository.locked() {
                        batch.not_before = Instant::now() + QUIET;
                        waiting = Some(batch);
                        continue;
                    }
                    if !self.repository.root.is_dir() {
                        return end("its folder is gone");
                    }
                    if let Err(error) = self.update(&batch) {
                        return end(&error.to_string());
                    }
                    if let Some(number) = self.repository.last_that_counts(batch) {
                        self.repository.was_locked = self.repository.locked();
                        tell(Some(number));
                    }
                    spent = spent.max(Instant::now()) + PACE;
                }
            }
        }
    }

    /// Adds an event to the batch, unless it is already known not to count.
    fn note(
        &mut self,
        number: u64,
        event: Event,
        waiting: &mut Option<Batch>,
        not_before: Instant,
    ) -> notify::Result<()> {
        if event.need_rescan() {
            // The system lost some events: anything may have changed, and any folder may have been made.
            let batch = Batch::open(waiting, not_before);
            batch.certain = number;
            batch.rules = true;
            let made = Seen {
                number,
                created: false,
                written: false,
            };
            batch.paths.insert(self.repository.root.clone(), made);
        }
        let written =
            matches!(event.kind, EventKind::Modify(kind) if !matches!(kind, ModifyKind::Name(_)));
        let created = matches!(event.kind, EventKind::Create(_));
        for path in event.paths {
            match self.repository.change(&path) {
                Change::Nothing => {}
                // As `Seen::counts`: what it holds has events of its own. Windows reports this one late.
                Change::Git { .. } if written && is_folder(&path) => {}
                Change::Git { rules } => {
                    let batch = Batch::open(waiting, not_before);
                    batch.certain = number;
                    batch.rules |= rules;
                }
                // Once the rules may have changed, what was known says nothing.
                Change::Tree(path)
                    if waiting.as_ref().is_none_or(|batch| !batch.rules)
                        && self.repository.ignores(&path) == Some(true) => {}
                Change::Tree(path) => {
                    let batch = Batch::open(waiting, not_before);
                    batch.rules |= path.ends_with(".gitignore");
                    let seen = batch.paths.entry(path).or_insert(Seen {
                        number,
                        // macOS says it again of a file made a while ago.
                        created: created && !cfg!(target_os = "macos"),
                        written,
                    });
                    seen.number = number;
                    seen.written &= written;
                }
            }
            if self.by_folder && !written && !self.repository.in_tree(&path) && is_folder(&path) {
                self.watch_below(&path)?;
            }
        }
        Ok(())
    }

    /// Forgets what Git ignored if the rules may have changed. Then, where each folder has its watch: one for those made
    /// since, and for those that Git ignored and no longer does.
    fn update(&mut self, batch: &Batch) -> notify::Result<()> {
        let repository = &mut self.repository;
        let known = if batch.rules {
            mem::take(&mut repository.ignored)
        } else {
            HashMap::new()
        };
        if !self.by_folder {
            return Ok(());
        }
        let made = batch.paths.iter().filter(|(_, seen)| !seen.written);
        let made = made.map(|(path, _)| path).filter(|path| is_folder(path));
        let mut folders: Vec<_> = made.cloned().collect();
        // What Git ignores there, asked once.
        match &folders[..] {
            [] if !batch.rules => return Ok(()),
            [folder] if !batch.rules => repository.learn(folder),
            _ => repository.learn(&repository.root.clone()),
        }
        let known = known.into_iter().filter(|(_, ignored)| *ignored);
        let mut freed: Vec<_> = known.map(|(path, _)| path).collect();
        freed.retain(|path| repository.ignores(path).is_none() && is_folder(path));
        // The list does not say it for a repository inside this one.
        let _ = repository.ask(&freed);
        freed.retain(|path| repository.ignores(path) != Some(true));
        folders.append(&mut freed);
        folders
            .iter()
            .try_for_each(|folder| self.watch_below(folder))
    }
}

/// Whether it is a folder, not a link to one: Git does not follow it.
fn is_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
}

/// What the change of a path is to the page.
#[derive(Debug, PartialEq)]
enum Change {
    Nothing,
    /// The state of the repository; `rules`: it may change what Git ignores.
    Git {
        rules: bool,
    },
    /// Something in the working tree, which counts unless Git ignores it.
    Tree(PathBuf),
}

struct Repository {
    root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    /// The index was locked when the page was last told: it may show it, so the end of the lock counts.
    was_locked: bool,
    /// What Git said: whether it ignores this path. An ignored folder answers for all that it holds. Forgotten when the
    /// rules or the index change (`Watched::update`).
    // ponytail: a file that takes the name of an ignored folder (`foo/`) is taken for ignored until then, or until the user
    // comes back to the window.
    ignored: HashMap<PathBuf, bool>,
}

impl Repository {
    fn find(root: &Path) -> Result<Self, String> {
        // As the system names them in its events. Not `canonicalize` on Windows: Git does not take the paths it makes.
        let real = |path: &Path| {
            let real = if cfg!(windows) {
                std::path::absolute(path)
            } else {
                fs::canonicalize(path)
            };
            real.map_err(|error| error.to_string())
        };
        let (git_dir, common_dir) = git_folders(root)?;
        let mut repository = Self {
            root: real(root)?,
            git_dir: real(&git_dir)?,
            common_dir: real(&common_dir)?,
            was_locked: false,
            ignored: HashMap::new(),
        };
        repository.was_locked = repository.locked();
        Ok(repository)
    }

    fn folders(&self) -> [&PathBuf; 3] {
        [&self.root, &self.git_dir, &self.common_dir]
    }

    /// Whether a Git command holds the index of this worktree.
    fn locked(&self) -> bool {
        self.git_dir.join("index.lock").exists()
    }

    /// One of the three folders was removed: nothing more comes from it, even if it is made again. Or the system gave up. Where
    /// each folder has its watch, an error can also be the removal of another one, which the one above it tells too.
    fn ended_by(&self, event: &notify::Result<Event>) -> bool {
        let is_one = |path: &PathBuf| self.folders().contains(&path);
        match event {
            Ok(event) => {
                matches!(event.kind, EventKind::Remove(_)) && event.paths.iter().any(is_one)
            }
            Err(error) => {
                error.paths.is_empty()
                    || error
                        .paths
                        .iter()
                        .any(|path| is_one(path) || is_folder(path))
            }
        }
    }

    /// The innermost of the three folders that holds `path`: the Git folder is in the working tree, but a worktree can also
    /// be in the Git folder of a bare repository.
    fn folder_of(&self, path: &Path) -> Option<&Path> {
        self.folders()
            .into_iter()
            .filter(|folder| path.starts_with(folder))
            .max_by_key(|folder| folder.as_os_str().len())
            .map(PathBuf::as_path)
    }

    fn in_tree(&self, path: &Path) -> bool {
        self.folder_of(path) == Some(&self.root)
    }

    fn change(&self, path: &Path) -> Change {
        let Some(folder) = self.folder_of(path) else {
            return Change::Nothing;
        };
        let names: Vec<_> = path
            .strip_prefix(folder)
            .into_iter()
            .flatten()
            .map(|name| name.to_string_lossy())
            .collect();
        let names: Vec<&str> = names.iter().map(AsRef::as_ref).collect();
        if folder != self.root {
            let counts = folder == self.git_dir
                && (counts_here(&names) || self.was_locked && names == ["index.lock"])
                || folder == self.common_dir && counts_everywhere(&names);
            let rules = matches!(
                names[..],
                ["index" | "config" | "config.worktree"] | ["info", _]
            );
            return if counts {
                Change::Git { rules }
            } else {
                Change::Nothing
            };
        }
        match names.iter().position(|name| *name == ".git") {
            None => Change::Tree(path.to_owned()),
            // Another repository in this one changes as the folder it is.
            Some(at) if counts_here(&names[at + 1..]) || counts_everywhere(&names[at + 1..]) => {
                Change::Tree(
                    names[..at]
                        .iter()
                        .fold(self.root.clone(), |path, name| path.join(name)),
                )
            }
            Some(_) => Change::Nothing,
        }
    }

    /// Whether a change in this folder may count, or in one that it holds.
    fn may_hold(&self, folder: &Path) -> bool {
        if self.in_tree(folder) && !folder.iter().any(|name| name == ".git") {
            self.ignores(folder) != Some(true)
        } else {
            // ponytail: this also leaves out a folder of branches with one of these names.
            !folder.ends_with("objects") && !folder.ends_with("lfs")
        }
    }

    /// Whether Git ignores a path of the working tree, as far as is known.
    fn ignores(&self, path: &Path) -> Option<bool> {
        let mut holders = path.ancestors().take_while(|holder| *holder != self.root);
        if path == self.root {
            Some(false)
        } else if holders.any(|holder| self.ignored.get(holder) == Some(&true)) {
            Some(true)
        } else {
            self.ignored.get(path).copied()
        }
    }

    /// The number of the last event of the batch that counts, if there is one.
    fn last_that_counts(&mut self, batch: Batch) -> Option<u64> {
        let mut paths: Vec<_> = batch
            .paths
            .into_iter()
            .filter(|(_, seen)| seen.number > batch.certain)
            .collect();
        paths.sort_unstable_by_key(|(_, seen)| seen.number);
        let mut questions = 0;
        // The last one first: once it counts, the others make no difference.
        while let Some((path, seen)) = paths.last() {
            match self.ignores(path) {
                Some(true) => {
                    paths.pop();
                }
                _ if !seen.counts(path) => {
                    paths.pop();
                }
                Some(false) => return Some(seen.number),
                None => {
                    questions += 1;
                    let unknown = paths.iter().rev().map(|(path, _)| path);
                    let unknown = unknown.filter(|path| self.ignores(path).is_none());
                    let unknown: Vec<_> = unknown.take(SAMPLE).cloned().collect();
                    let answered = match questions {
                        1 => self.ask(&unknown).is_ok(),
                        // Ignored files all over the place: their list costs less.
                        2 => {
                            let root = self.root.clone();
                            self.learn(&root);
                            true
                        }
                        // Not in the list: not ignored, or gone. A status costs less than to go on.
                        _ => false,
                    };
                    if !answered {
                        return Some(seen.number);
                    }
                }
            }
        }
        (batch.certain > 0).then_some(batch.certain)
    }

    /// Asks Git whether it ignores `paths`, or a folder they are in. A folder with a tracked file is never ignored itself.
    fn ask(&mut self, paths: &[PathBuf]) -> Result<(), String> {
        let mut questions: BTreeMap<PathBuf, BTreeSet<PathBuf>> = BTreeMap::new();
        for path in paths {
            let mut repository = self.root.clone();
            let steps: Vec<_> = path
                .ancestors()
                .take_while(|step| *step != self.root)
                .collect();
            for step in steps.into_iter().rev() {
                questions
                    .entry(repository.clone())
                    .or_default()
                    .insert(step.to_owned());
                // Git refuses a path in a submodule: that repository answers for what it holds.
                if step.join(".git").exists() {
                    repository = step.to_owned();
                }
            }
        }
        for (repository, paths) in questions {
            if self.ignores(&repository) == Some(true) {
                continue;
            }
            // `./` first: a name can start with a `:`, which means something else to Git. It takes the separators of Windows.
            let question = |path: &Path| {
                let path = path.strip_prefix(&repository).unwrap_or(path);
                [b"./", path.as_os_str().as_encoded_bytes()].concat()
            };
            let input = paths.iter().map(|path| question(path));
            let input = input.collect::<Vec<_>>().join(&0);
            let (output, _) = execute(
                git_to_ask(&repository, &["check-ignore", "-z", "--stdin"]),
                Collect {
                    input: Some(&input),
                    ..Collect::default()
                },
            )?;
            // 1: none of them is ignored.
            if !matches!(output.status.code(), Some(0 | 1)) {
                return Err(stderr_text(&output));
            }
            let ignored: HashSet<_> = output.stdout.split(|byte| *byte == 0).collect();
            for path in paths {
                let answer = ignored.contains(&question(&path)[..]);
                self.ignored.insert(path, answer);
            }
        }
        Ok(())
    }

    /// Asks Git for all that it ignores in `folder`: a repository, or a folder in one. Without an answer, more is watched
    /// than needed.
    fn learn(&mut self, folder: &Path) {
        let args = [
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ];
        let options = Collect {
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        };
        if let Ok(output) = execute_ok(git_to_ask(folder, &args), options) {
            let paths = output.stdout.split(|byte| *byte == 0);
            let mut paths = paths.filter(|path| !path.is_empty()).peekable();
            while let Some(path) = paths.next() {
                // A folder that only holds ignored files is listed too, before them, but is not ignored itself.
                let holds_next = |next: &&[u8]| path == b"./" || next.starts_with(path);
                if !paths.peek().is_some_and(holds_next)
                    && let Some(path) = os_path(path)
                {
                    self.ignored.insert(folder.join(path), true);
                }
            }
        }
    }
}

/// Git, to ask what it ignores in `folder`. That may be in a repository that nobody opened and that only lies in this one, as an
/// archive can bring: it fetches no object it lacks, which would run the programs that such a repository names.
fn git_to_ask(folder: &Path, args: &[&str]) -> Command {
    let mut command = git_in(folder, args);
    // The second one for a Git that does not know the first.
    command.envs([("GIT_NO_LAZY_FETCH", "1"), ("GIT_ALLOW_PROTOCOL", "none")]);
    command
}

/// Whether the page shows something of a file that each worktree has in its own Git folder. The messages are not in it:
/// the app saves the draft of a commit in them.
fn counts_here(names: &[&str]) -> bool {
    match names {
        [.., last] if last.ends_with(".lock") => false,
        [
            "HEAD" | "index" | "config.worktree" | "MERGE_HEAD" | "CHERRY_PICK_HEAD"
            | "REVERT_HEAD" | "REBASE_HEAD" | "MERGE_AUTOSTASH" | "BISECT_LOG",
        ] => true,
        [
            "rebase-merge" | "rebase-apply" | "sequencer" | "reftable",
            ..,
        ] => true,
        _ => false,
    }
}

/// The same for the files that all the worktrees of a repository share.
fn counts_everywhere(names: &[&str]) -> bool {
    match names {
        [.., last] if last.ends_with(".lock") => false,
        ["HEAD" | "packed-refs" | "config" | "shallow"] => true,
        ["info", "exclude" | "attributes"] => true,
        ["refs" | "reftable", ..] | ["logs", "refs", "stash"] => true,
        ["worktrees", _, "HEAD"] => true,
        // The Git folder of a submodule, whose name can hold a `/`.
        ["modules", inside @ ..] => (1..inside.len())
            .any(|at| counts_here(&inside[at..]) || counts_everywhere(&inside[at..])),
        _ => false,
    }
}

/// The Git folder of a worktree, and the one that all the worktrees share: the same one, but in a linked worktree.
pub(crate) fn git_folders(root: &Path) -> Result<(PathBuf, PathBuf), String> {
    let paths = operation::Paths::read(root)?;
    let git_dir = paths.get("HEAD").parent().unwrap_or(root).to_owned();
    let common_dir = fs::read(git_dir.join("commondir"))
        .ok()
        .and_then(|path| os_path(path.trim_ascii_end()))
        .map_or_else(|| git_dir.clone(), |path| git_dir.join(path));
    Ok((git_dir, common_dir))
}

/// A text that changes with the branches, tags, stashes, remotes and worktrees, and one that only does with the remotes and
/// their branches: the page then reads them again. Taken from the dates of the files, without a Git process: every status
/// carries them.
pub(crate) fn refs_marks(root: &Path) -> (String, String) {
    fn add(path: &Path, metadata: io::Result<fs::Metadata>, sum: &mut u64) {
        let Ok(metadata) = metadata else { return };
        if metadata.is_dir() {
            for entry in fs::read_dir(path).into_iter().flatten().flatten() {
                add(&entry.path(), entry.metadata(), sum);
            }
        } else if path.extension().is_none_or(|kind| kind != "lock") {
            let mut hasher = DefaultHasher::new();
            (path, metadata.len(), metadata.modified().ok()).hash(&mut hasher);
            // A sum: folders are listed in any order.
            *sum = sum.wrapping_add(hasher.finish());
        }
    }
    let Ok((_, common_dir)) = git_folders(root) else {
        return Default::default();
    };
    let sum = |names: &[&str]| {
        let mut sum = 0;
        for path in names.iter().map(|name| common_dir.join(name)) {
            add(&path, fs::metadata(&path), &mut sum);
        }
        sum
    };
    let remotes = sum(&["config", "packed-refs", "refs/remotes", "reftable"]);
    let mut others = sum(&[
        "HEAD",
        "refs/heads",
        "refs/tags",
        "refs/stash",
        "logs/refs/stash",
        "shallow",
    ]);
    let worktrees = fs::read_dir(common_dir.join("worktrees"));
    for worktree in worktrees.into_iter().flatten().flatten() {
        let head = worktree.path().join("HEAD");
        add(&head, fs::metadata(&head), &mut others);
    }
    (format!("{others:x} {remotes:x}"), format!("{remotes:x}"))
}

#[cfg(test)]
#[path = "watch_tests.rs"]
mod tests;
