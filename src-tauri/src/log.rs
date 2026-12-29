//! Issue #71: the log of the operations that failed, for the reports of the users: `gitmiro.log`, in the folder that Tauri gives
//! for logs. The time is UTC.
//!
//! One line per failure: the operation, its repository and the cause. Nothing else of the repository belongs there. What a Git
//! command prints is also what its hooks, its filters and the servers print, which can be the content of a file, the message of
//! a commit or a secret: of all this, the log only keeps the lines that start as the errors of Git do, and none when a hook made
//! the command fail. The rest of an error is the words of GitMiro, which name files, branches and remotes.
//!
//! One thread writes the lines: a slow disk delays no operation, and a line that cannot be written is lost without a word.

use crate::{askpass, conflict_blocks, remotes, reveal};
use std::{
    cell::RefCell,
    cmp::Reverse,
    collections::HashSet,
    fmt::Display,
    fs::{self, OpenOptions},
    io::{self, Write},
    panic,
    path::{Path, PathBuf},
    process::{ExitStatus, Output},
    sync::{OnceLock, mpsc},
    thread,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const FILE: &str = "gitmiro.log";
/// What the log held before it was full; the next time, it takes its place.
const OLD_FILE: &str = "gitmiro.old.log";
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_CHARS: usize = 1000;
/// How an error starts that comes from Git, or from what it signs, connects and downloads large files with. The last one: a ref
/// that a push did not update, with the reason.
const ERRORS: [&str; 6] = [
    "fatal: ",
    "error: ",
    "gpg: ",
    "ssh: ",
    "Error downloading object: ",
    "!\t",
];
/// How GitMiro ends an error that is no failure: the user stopped the operation, or nobody waits for this reading any more.
const STOPPED: [&str; 5] = [
    "cancelled",
    "Cancelled",
    "Cancelled. Nothing was changed",
    "Cancelled. Nothing was deleted",
    "This reading was stopped",
];

struct Log {
    folder: PathBuf,
    lines: mpsc::Sender<String>,
}

/// Not set in the Rust tests: nothing is written there.
static LOG: OnceLock<Log> = OnceLock::new();

/// A Git command that failed.
struct Failed {
    status: ExitStatus,
    printed: String,
    /// The hooks that made it fail.
    hooks: Vec<String>,
}

thread_local! {
    /// Since the operation of this thread started; `None` outside of one.
    static FAILED: RefCell<Option<Vec<Failed>>> = const { RefCell::new(None) };
}

pub(crate) fn start(app: &AppHandle) {
    let Some(folder) = folder(app) else { return };
    let (lines, received) = mpsc::channel::<String>();
    let target = folder.clone();
    thread::spawn(move || {
        for line in received {
            let _ = append(&target, &line);
        }
    });
    let version = &app.package_info().version;
    let _ = lines.send(line("INFO", &format!("GitMiro {version} starting")));
    // A bug of GitMiro, which closes it: this line cannot wait for the thread. It only says where, as the message can hold
    // anything.
    let (target, print) = (folder.clone(), panic::take_hook());
    panic::set_hook(Box::new(move |panic| {
        if let Some(place) = panic.location() {
            let _ = append(
                &target,
                &line("ERROR", &format!("GitMiro failed at {place}")),
            );
        }
        print(panic);
    }));
    let _ = LOG.set(Log { folder, lines });
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    // For the end-to-end tests, which must leave the folders of the user alone.
    #[cfg(debug_assertions)]
    if let Some(data) = std::env::var_os("GITMIRO_DATA_DIR") {
        return Some(Path::new(&data).join("logs"));
    }
    app.path().app_log_dir().ok()
}

/// Shows the log in the file manager.
pub(crate) fn show() -> Result<(), String> {
    let log = LOG.get().ok_or("This computer has no folder for logs")?;
    // The file manager would show another folder in its place.
    fs::create_dir_all(&log.folder)
        .map_err(|error| format!("Could not create {}: {error}", log.folder.display()))?;
    reveal::reveal(&log.folder, FILE.as_bytes(), reveal::launch).map(drop)
}

/// Runs `action` off the async runtime, and logs its error under the name of `failure`: what could not be done, in `repository`.
pub(crate) async fn operation<T, E>(
    failure: &'static str,
    repository: String,
    action: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, E>
where
    T: Send + 'static,
    E: Display + From<String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || watched(failure, &repository, action))
        .await
        .unwrap_or_else(|_| Err(failure.to_owned().into())) // it panicked, which `start` logs
}

fn watched<T, E: Display>(
    failure: &str,
    repository: &str,
    action: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    FAILED.set(Some(Vec::new()));
    let result = action();
    if let Err(error) = &result {
        failed(failure, Path::new(repository), &error.to_string());
    }
    FAILED.set(None);
    result
}

/// Logs a failure that the action tells by something else than an error.
pub(crate) fn failed(failure: &str, repository: &Path, error: &str) {
    let Some(text) = described(failure, repository, error) else {
        return;
    };
    #[cfg(test)]
    {
        eprintln!("{text}"); // shown with a test that fails
        tests::LOGGED.with_borrow_mut(|logged| logged.push(text.clone()));
    }
    if let Some(log) = LOG.get() {
        let _ = log.lines.send(line("ERROR", &text));
    }
}

/// Remembers what a Git command that failed printed, to know it again in the error of the operation.
pub(crate) fn remember(output: &Output) {
    FAILED.with_borrow_mut(|failed| {
        if let Some(failed) = failed {
            let printed = [&output.stdout[..], b"\n", &output.stderr].concat();
            failed.push(Failed {
                status: output.status,
                printed: String::from_utf8_lossy(&printed).into_owned(),
                hooks: Vec::new(),
            });
        }
    });
}

/// Runs both at the same time. What the Git commands of `other` that failed printed is remembered with the rest.
pub(crate) fn both<A, B: Send>(
    one: impl FnOnce() -> A,
    other: impl FnOnce() -> B + Send,
) -> (A, B) {
    thread::scope(|scope| {
        let other = scope.spawn(|| {
            FAILED.set(Some(Vec::new()));
            (other(), FAILED.take())
        });
        let one = one();
        let (other, printed) = other.join().unwrap_or_else(|it| panic::resume_unwind(it));
        FAILED.with_borrow_mut(|failed| {
            if let Some(failed) = failed {
                failed.extend(printed.into_iter().flatten());
            }
        });
        (one, other)
    })
}

/// These hooks made the last Git command that failed do so: the log names them, and keeps nothing of what it printed.
pub(crate) fn hooks_failed(hooks: &[String]) {
    FAILED.with_borrow_mut(|failed| {
        if let Some(last) = failed.iter_mut().flatten().last() {
            last.hooks = hooks.to_vec();
        }
    });
}

/// What the last Git command that failed printed, for an outcome that does not tell it.
pub(crate) fn last_printed() -> String {
    FAILED.with_borrow(|failed| {
        let last = failed.iter().flatten().last();
        last.map(|last| last.printed.clone()).unwrap_or_default()
    })
}

/// The failure in one line, or `None` when it is none. `{:?}` puts in quotes what comes from outside, and escapes the line breaks
/// and the characters that do not show.
fn described(failure: &str, repository: &Path, error: &str) -> Option<String> {
    let (cause, left_out) =
        FAILED.with_borrow(|failed| cause(error, failed.as_deref().unwrap_or_default()));
    // Git says it, among its own errors, of a commit that the user did not want to sign.
    let unsigned = error.contains(askpass::CANCELLED);
    let last = cause.lines().last().unwrap_or_default();
    if unsigned || (!is_error(last) && STOPPED.iter().any(|end| last.ends_with(end))) {
        return None;
    }
    let repository = cut(&format!("{repository:?}"));
    let mut text = format!("{failure} | {repository} | {:?}", cut(&cause));
    if left_out > 0 {
        text += &format!(" (lines of output left out: {left_out})");
    }
    Some(text)
}

fn is_error(line: &str) -> bool {
    ERRORS.iter().any(|start| line.starts_with(start))
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().map(str::trim).filter(|line| !line.is_empty())
}

/// `error` with the hooks of the commands that `failed`, without what these printed that is not from Git, and the number of
/// lines left out.
fn cause(error: &str, failed: &[Failed]) -> (String, usize) {
    let printed = failed.iter().flat_map(|Failed { printed, hooks, .. }| {
        lines(printed).filter(|line| !hooks.is_empty() || !is_error(line))
    });
    let others: HashSet<_> = printed.collect();
    // The first one and the last one are often inside a sentence of GitMiro, which may have hidden the passwords of their URLs.
    // A shorter one is no secret, and could be any word.
    let inside = others.iter().filter(|other| other.len() > 3);
    let inside = inside.flat_map(|other| [(*other).to_owned(), remotes::redact_text(other, &[])]);
    let mut inside: Vec<_> = inside.collect();
    inside.sort_by_key(|other| Reverse(other.len())); // one can be a part of another one
    let others: HashSet<_> = others.into_iter().map(masked).collect();

    let hooks = failed.iter().flat_map(|failed| &failed.hooks);
    let mut kept: Vec<_> = hooks
        .map(|hook| format!("The {hook} hook failed"))
        .collect();
    let mut left_out = 0;
    for line in lines(error) {
        if others.contains(&masked(line)) {
            left_out += 1;
            continue;
        }
        let mut line = line.to_owned();
        if !is_error(&line) {
            for other in &inside {
                if line.contains(other) {
                    line = line.replace(other, "…");
                    left_out += 1;
                }
            }
        }
        // `error: could not apply <id>... <first line of the message>`
        if let Some(at) = line.find("... ") {
            line.truncate(at + 3);
        }
        kept.push(masked(&line));
    }
    if let (true, Some(last)) = (kept.is_empty(), failed.last()) {
        kept.push(format!("Git failed with {}", last.status));
    }
    (kept.join("\n"), left_out)
}

/// `line` without what can be a secret in its URLs. For Git and `redact_text`, a URL has no password after its first `/`: Git
/// then prints one that holds a `/` as it is. Here, it goes to the last `@` of the line.
fn masked(line: &str) -> String {
    let line = match (line.find("://"), line.rfind('@')) {
        (Some(scheme), Some(at)) if scheme < at => {
            // This `@` can be in the query string: what follows is then hidden too.
            let query = line[scheme..at].contains(['?', '#']);
            let query = if query { "?" } else { "" };
            format!("{}://***@{query}{}", &line[..scheme], &line[at + 1..])
        }
        _ => line.to_owned(),
    };
    remotes::redact_text(&line, &[])
}

fn cut(text: &str) -> String {
    match text.char_indices().nth(MAX_CHARS) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_owned(),
    }
}

fn line(level: &str, text: &str) -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let now = conflict_blocks::utc(now.unwrap_or_default()); // 20261225T083107.123Z
    format!(
        "{}-{}-{} {}:{}:{}Z {level} {text}\n",
        &now[..4],
        &now[4..6],
        &now[6..8],
        &now[9..11],
        &now[11..13],
        &now[13..15]
    )
}

/// The file is opened for each line: the user can delete it, and another window of GitMiro can write there too.
fn append(folder: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    let file = folder.join(FILE);
    if fs::metadata(&file).is_ok_and(|file| file.len() >= MAX_BYTES) {
        // A failure loses the line: the file must not grow for ever.
        fs::rename(&file, folder.join(OLD_FILE))?;
    }
    let mut file = OpenOptions::new().create(true).append(true).open(file)?;
    file.write_all(line.as_bytes())
}

#[cfg(test)]
#[path = "log_tests.rs"]
pub(crate) mod tests;
