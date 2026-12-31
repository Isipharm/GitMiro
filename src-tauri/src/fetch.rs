//! GM-93 (US5.4): fetch one remote or every remote of the open repository, and what reaches a server in general: one operation at
//! a time in a repository, that the user can cancel. Since issue #130, at the click as in the Kotlin application: the branches
//! that a remote no longer has go, and the new tags of the commits that come do come. Git behaviour measured in `docs/gm93/`.
//!
//! Git runs with separate arguments, `--` before the name, and with options that override every setting able to widen what it
//! writes: the checked refspecs given explicitly with `--refmap=` (the configured ones are ignored), `--no-prune-tags`,
//! `--upload-pack=git-upload-pack`, `--no-recurse-submodules`, no automatic maintenance,
//! `remote.<name>.followRemoteHEAD=never` (GM-105) and `GIT_ALLOW_PROTOCOL`. Never `--atomic`: a ref that this computer cannot
//! write, or `feature` replaced by `feature/x`, would keep all the others from coming.

use crate::{
    CANCELLED, CLONE_PROTOCOLS, Collect, MAX_HISTORY_REFS_BYTES, Stop, execute_asking,
    looks_like_option, network_error,
    remotes::{self, State},
};
use std::{
    path::Path,
    process::{Command, Output, Stdio},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

/// What reaches a server in a repository, one at a time, and a cancel that arrived before its operation started (IPC calls may
/// cross).
#[derive(Default)]
pub(crate) struct Fetches(Mutex<Slots>);

#[derive(Default)]
struct Slots {
    /// Its id, its cancel flag, and what the index and branch writers are told to wait for, if they must.
    running: Option<(String, Arc<AtomicBool>, Option<&'static str>)>,
    cancelled_early: Option<String>,
}

/// The slot of the running operation, freed when dropped, whatever the way it ended.
pub(crate) struct Running<'a> {
    fetches: &'a Fetches,
    pub(crate) cancel: Arc<AtomicBool>,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.fetches.slots().running = None;
    }
}

impl Fetches {
    fn slots(&self) -> std::sync::MutexGuard<'_, Slots> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the slot for `operation_id`. A cancel sent earlier for this id applies.
    pub(crate) fn start(
        &self,
        operation_id: &str,
        blocks: Option<&'static str>,
    ) -> Result<Running<'_>, String> {
        if operation_id.is_empty()
            || operation_id.len() > 64
            || !operation_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            return Err("Invalid fetch operation id".to_owned());
        }
        let mut slots = self.slots();
        if slots.running.is_some() {
            return Err(
                "A network operation is already running; wait for it to finish or cancel it"
                    .to_owned(),
            );
        }
        let early = slots.cancelled_early.take().as_deref() == Some(operation_id);
        let cancel = Arc::new(AtomicBool::new(early));
        slots.running = Some((operation_id.to_owned(), Arc::clone(&cancel), blocks));
        Ok(Running {
            fetches: self,
            cancel,
        })
    }

    /// Cancels `operation_id`: stops its Git process tree and what would come after it. Idempotent; never touches another
    /// operation. Returns whether it was running; otherwise the cancel is kept for an operation with this id that has not
    /// started yet.
    pub(crate) fn cancel(&self, operation_id: &str) -> bool {
        let mut slots = self.slots();
        match &slots.running {
            Some((id, cancel, _)) if id == operation_id => {
                cancel.store(true, Ordering::Relaxed);
                true
            }
            _ => {
                slots.cancelled_early = Some(operation_id.to_owned());
                false
            }
        }
    }

    pub(crate) fn running(&self) -> bool {
        self.slots().running.is_some()
    }

    pub(crate) fn blocks(&self) -> Option<&'static str> {
        self.slots().running.as_ref()?.2
    }
}

/// How an operation runs Git: `git_command` in the app; tests add their own `-c` settings (no credential helper).
pub(crate) struct Context<'a> {
    pub(crate) git: fn() -> Command,
    /// The index/config writers' lock, for what an operation changes here once the server has answered.
    pub(crate) mutation: &'a Mutex<()>,
    pub(crate) cancel: &'a AtomicBool,
    /// An HTTP transfer receiving nothing for this long fails (`GIT_HTTP_LOW_SPEED_*`).
    pub(crate) stall: Duration,
}

impl Context<'_> {
    /// Runs in `root` what `arguments` adds to a Git command, which reaches a server, until its end or a cancel.
    pub(crate) fn run(
        &self,
        root: &Path,
        arguments: impl FnOnce(&mut Command),
    ) -> Result<Output, String> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.to_owned());
        }
        let mut command = (self.git)();
        command
            .arg("-C")
            .arg(root)
            .env("LC_ALL", "C")
            .env("GIT_ALLOW_PROTOCOL", CLONE_PROTOCOLS.join(":"))
            .env("GIT_HTTP_LOW_SPEED_LIMIT", "1")
            .env("GIT_HTTP_LOW_SPEED_TIME", self.stall.as_secs().to_string())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Its own process group, so a cancel also stops its transport, index-pack and credential helper.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        arguments(&mut command);
        let options = Collect {
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            stop: Stop::WhenSet(self.cancel),
            ..Collect::default()
        };
        execute_asking(command, options).map(|(output, _)| output)
    }
}

/// Fetches `remote`, or every remote in config order when `None`, one after the other: one that fails does not stop the next
/// ones. The error has a line for each that failed.
pub(crate) fn fetch(root: &Path, remote: Option<&str>, context: &Context) -> Result<(), String> {
    let state = remotes::settings(root)?;
    let names: Vec<_> = match remote {
        Some(name) => vec![name],
        None => state.reachable().collect(),
    };
    if names.is_empty() {
        return Err("This repository has no remote: add one first".to_owned());
    }
    let mut failed = Vec::new();
    for name in names {
        if context.cancel.load(Ordering::Relaxed) {
            failed.push(CANCELLED.to_owned());
            break;
        }
        if let Err(error) = fetch_one(root, &state, name, None, context) {
            failed.push(format!("Could not fetch '{name}': {error}"));
        }
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(failed.join("\n"))
    }
}

/// A URL Git may fetch from for an existing remote, as rewritten by `insteadOf`: the clone transports, no remote
/// helper, nothing ssh or Git could read as an option. Unlike add (`check_url` in remotes.rs), a password in the URL
/// and a relative path are kept for remotes configured outside GitMiro (owner decision, audit 7.5): Git resolves the
/// path against the working tree, where GitMiro runs it.
fn check_fetch_url(url: &str) -> Result<(), String> {
    let refused = |why: &str| Err(format!("its URL {why}"));
    let transport_end = url
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')))
        .unwrap_or(url.len());
    if url.is_empty() || url.chars().any(char::is_control) {
        return refused("is empty or holds control characters");
    }
    if url.starts_with('-') {
        return refused("starts with '-', which Git could read as an option");
    }
    if url[transport_end..].starts_with("::") {
        return refused(
            "names a remote helper (<transport>::); GitMiro fetches over HTTPS, HTTP, SSH or a local path only",
        );
    }
    if let Some((scheme, rest)) = url.split_once("://") {
        let authority = rest.split('/').next().unwrap_or_default();
        let (user_info, host) = authority.rsplit_once('@').unwrap_or(("", authority));
        let user = user_info.split(':').next().unwrap_or_default();
        let scheme = scheme.to_ascii_lowercase();
        if !CLONE_PROTOCOLS.contains(&scheme.as_str()) {
            return refused(&format!(
                "uses '{scheme}://'; GitMiro fetches over HTTPS, HTTP, SSH or a local path only"
            ));
        }
        if (host.is_empty() && scheme != "file")
            || looks_like_option(host)
            || looks_like_option(user)
        {
            return refused("has a host or user that ssh could read as an option");
        }
        return Ok(());
    }
    if Path::new(url).is_absolute() {
        return Ok(());
    }
    // scp-like `[user@]host:path` when a colon comes before any slash, else a relative local path.
    match url.split_once(':') {
        Some((host, _)) if !host.contains(['/', '\\']) => {
            let name = host.rsplit_once('@').map_or(host, |(_, name)| name);
            let user = host.rsplit_once('@').map_or("", |(user, _)| user);
            if name.len() <= 1 {
                refused("could be a drive-relative Windows path or an SSH host; write it in full")
            } else if looks_like_option(name) || looks_like_option(user) {
                refused("has a host or user that ssh could read as an option")
            } else {
                Ok(())
            }
        }
        _ => Ok(()),
    }
}

/// The variable that carries `never` to `--config-env=remote.<name>.followRemoteHEAD` (GM-105).
const FOLLOW_REMOTE_HEAD: &str = "GITMIRO_FOLLOW_REMOTE_HEAD";

/// Fetches the remote `name`, as `state` has it. `required`, for a pull (GM-97): a ref that the remote must have, else nothing is
/// written. As it comes first and has no destination, it is the first line of `FETCH_HEAD`. A fetch also deletes the refs of
/// the branches that are gone; a pull only when the configuration says so.
pub(crate) fn fetch_one(
    root: &Path,
    state: &State,
    name: &str,
    required: Option<&str>,
    context: &Context,
) -> Result<(), String> {
    let secrets = remotes::secrets(state, &[]);
    let redact = |text: &str| remotes::redact_text(text, &secrets);
    let (raw, listed) = remotes::find(state, name)?;
    let blocked = listed.fetch_blocked.clone();
    blocked
        .map_or_else(|| check_fetch_url(state.fetch_url(raw)), Err)
        .map_err(|reason| redact(&format!("GitMiro does not fetch it: {reason}")))?;
    let output = context.run(root, |command| {
        command
            // GM-105: Git 2.48 and 2.49 also apply followRemoteHEAD (default "create") to refspecs given on the command
            // line, so they create or move refs/remotes/<name>/HEAD outside the checked refspecs; Git 2.50 limits it to the
            // configured ones (git c834d1a7). `--config-env` (Git 2.31+) splits at the last '=', so any remote name works,
            // and adds to the inherited command-line settings after them, so it wins without touching GIT_CONFIG_*.
            .arg(format!(
                "--config-env=remote.{name}.followRemoteHEAD={FOLLOW_REMOTE_HEAD}"
            ))
            .env(FOLLOW_REMOTE_HEAD, "never")
            .args([
                "fetch",
                "--refmap=",
                "--upload-pack=git-upload-pack",
                "--no-recurse-submodules",
                "--no-prune-tags",
                "--no-auto-maintenance",
                "--no-write-commit-graph",
                required.map_or("--prune", |_| "--write-fetch-head"),
                "--",
                name,
            ])
            .args(required)
            .args(&raw.refspecs);
    })?;
    if output.status.success() {
        Ok(())
    } else {
        Err(redact(&network_error(&output, "fetch")))
    }
}

#[cfg(test)]
#[path = "fetch_tests.rs"]
mod tests;
