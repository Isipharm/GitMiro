//! Execute one confirmed ref update through the frozen Git transport.
use super::{
    Config, Intent, Issue, Mode, Pending, RemoteRef, Repository, Scratch, Snapshot, Tag, Target,
    Transport, UnknownReason, observe_ref, remote_refs, source, tag_name,
};
use crate::{
    CANCELLED, Collect, MAX_HISTORY_REFS_BYTES, Stop, branches, collect_output,
    credentials::Session, execute_asking, execute_ok, fetch, git_in, git_output, is_object_id, log,
    network_error, remotes,
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::{Arc, Mutex, PoisonError, atomic::Ordering},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Outcome {
    AlreadyUpToDate,
    FastForwarded,
    Published,
    ForceWithLeaseSucceeded,
    LeaseStale,
    NonFastForward,
    HookRejected,
    ServerRejected,
    CancelledBeforeLaunch,
    RemoteUnknown,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Preparing,
    Transferring,
    UpdatingLocalState,
    Finished,
}

#[derive(Clone, Serialize)]
pub(crate) struct Progress<'a> {
    operation_id: &'a str,
    phase: Phase,
    cancellable: bool,
}

#[derive(Serialize)]
pub(crate) struct PushReport {
    operation_id: String,
    #[serde(flatten)]
    target: Target,
    expected_remote: RemoteRef,
    outcome: Outcome,
    unknown_reason: Option<UnknownReason>,
    verification_token: Option<String>,
    tracking: Option<LocalUpdate>,
    upstream: Option<LocalUpdate>,
    tags: Vec<PushedTag>,
}

impl PushReport {
    /// For the log: what the remote does not have after this push, or may not have, and what failed here once it has it.
    fn failure(&self) -> Option<String> {
        let mut lines = match self.outcome {
            Outcome::LeaseStale
            | Outcome::NonFastForward
            | Outcome::HookRejected
            | Outcome::ServerRejected => vec![format!("{:?}", self.outcome), log::last_printed()],
            Outcome::RemoteUnknown => match &self.unknown_reason {
                Some(UnknownReason::Cancelled) => Vec::new(), // no failure: the user did it
                reason => vec![format!("RemoteUnknown: {reason:?}"), log::last_printed()],
            },
            _ => Vec::new(),
        };
        lines.extend(self.tags.iter().filter_map(|tag| {
            let refused = tag.refused.as_ref()?;
            Some(format!("tag '{}': {refused}", tag.name))
        }));
        for update in [&self.tracking, &self.upstream].into_iter().flatten() {
            if let LocalUpdate::Unconfirmed { message, error } = update {
                lines.extend([(*message).to_owned(), error.clone()]);
            }
        }
        let Target {
            remote,
            destination,
            ..
        } = &self.target;
        (!lines.is_empty()).then(|| format!("'{remote}' {destination}: {}", lines.join("\n")))
    }
}

/// What Git says of a tag that went with the branch.
#[derive(Serialize)]
struct PushedTag {
    name: String,
    /// Why the remote does not have it, in Git's words.
    refused: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum LocalUpdate {
    Updated {
        refname: String,
    },
    Unchanged {
        refname: String,
    },
    Skipped {
        message: &'static str,
    },
    Unconfirmed {
        message: &'static str,
        /// For the log.
        #[serde(skip)]
        error: String,
    },
}

pub(super) struct Recovery {
    token: String,
    intent: Arc<Intent>,
    previous: RemoteRef,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Comparison {
    MatchesSource,
    MatchesPrevious,
    Different,
}

#[derive(Serialize)]
pub(crate) struct RemoteCheck {
    operation_id: String,
    #[serde(flatten)]
    target: Target,
    expected_remote: RemoteRef,
    remote_state: RemoteRef,
    comparison: Comparison,
}

pub(crate) fn confirmed_push(
    root: &Path,
    token: &str,
    typed_destination: Option<&str>,
    operation_id: &str,
    context: &fetch::Context<'_>,
    pending: &Mutex<Pending>,
    notify: &mut impl FnMut(Progress<'_>),
) -> Result<PushReport, Issue> {
    let mut progress = |phase| {
        notify(Progress {
            operation_id,
            phase,
            cancellable: matches!(phase, Phase::Preparing | Phase::Transferring),
        });
    };
    progress(Phase::Preparing);
    let result = run(
        root,
        token,
        typed_destination,
        operation_id,
        context,
        pending,
        &mut progress,
    );
    progress(Phase::Finished);
    if let Some(cause) = result.as_ref().ok().and_then(PushReport::failure) {
        log::failed("Could not push", root, &cause);
    }
    result
}

/// One `git push` of `refspec` and of the tags, through the frozen transport. Git reads its isolated context as long as it
/// runs. The file is there once the pre-push hook has refused.
fn command(
    repository: &Repository,
    transport: &Transport,
    lease: &str,
    refspec: &str,
    tags: &[Tag],
    context: &fetch::Context<'_>,
) -> Result<(Scratch, Command, PathBuf), String> {
    let root = &repository.root;
    let scratch = Scratch::new(&repository.object_format)?;
    let mut command = transport.command(&scratch, root, (context.git)())?;
    let hook_refusal = transport.install_push_hook(&scratch, root, &mut command)?;
    command
        .args([
            "-c",
            "push.negotiate=false",
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--no-signed",
            "--recurse-submodules=no",
            "--receive-pack=git-receive-pack",
            &format!("--force-with-lease={lease}"),
            "--",
            transport.remote(),
            refspec,
        ])
        .env("GIT_OBJECT_DIRECTORY", &repository.objects)
        .env("GIT_HTTP_LOW_SPEED_LIMIT", "1")
        .env(
            "GIT_HTTP_LOW_SPEED_TIME",
            context.stall.as_secs().to_string(),
        );
    if !tags.is_empty() {
        scratch.copy(tags)?;
        // Without force: Git refuses a tag that the remote has got since for something else.
        command.arg("refs/tags/*:refs/tags/*");
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    Ok((scratch, command, hook_refusal))
}

fn run(
    root: &Path,
    token: &str,
    typed_destination: Option<&str>,
    operation_id: &str,
    context: &fetch::Context<'_>,
    pending: &Mutex<Pending>,
    progress: &mut impl FnMut(Phase),
) -> Result<PushReport, Issue> {
    let (intent, scratch, prompts, mut child, hook_refusal, tracking_before, mut report) = {
        let _mutation = context
            .mutation
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut pending = pending.lock().unwrap_or_else(PoisonError::into_inner);
        pending.check_confirmation(root, token, typed_destination)?;
        let Some((
            _,
            Snapshot::Confirmation {
                intent,
                remote,
                tags,
                ..
            },
        )) = pending.0.take()
        else {
            return Err(Issue::SnapshotStale);
        };
        let report = PushReport {
            operation_id: operation_id.to_owned(),
            target: intent.target.clone(),
            expected_remote: remote,
            outcome: Outcome::CancelledBeforeLaunch,
            unknown_reason: None,
            verification_token: None,
            tracking: None,
            upstream: None,
            tags: Vec::new(),
        };
        if context.cancel.load(Ordering::Relaxed) {
            return Ok(report);
        }
        let expected = match &report.expected_remote {
            RemoteRef::Present { id } => id.as_str(),
            RemoteRef::Absent => "",
        };
        let (scratch, mut command, hook_refusal) = command(
            &intent.repository,
            &intent.transport,
            &format!("{}:{expected}", intent.target.destination),
            &intent.target.refspec,
            &tags,
            context,
        )
        .map_err(Issue::refused)?;
        let tracking_before = intent
            .tracking_ref
            .as_deref()
            .filter(|_| intent.transport.shares_fetch_destination())
            .and_then(|refname| tracking_id(root, refname).ok());
        if context.cancel.load(Ordering::Relaxed) {
            return Ok(report);
        }
        let prompts = Session::open(&mut command, true);
        let child = command
            .spawn()
            .map_err(|_| Issue::unavailable("Could not start Git push"))?;
        (
            intent,
            scratch,
            prompts,
            child,
            hook_refusal,
            tracking_before,
            report,
        )
    };

    progress(Phase::Transferring);
    let collected = collect_output(
        &mut child,
        Collect {
            stop: Stop::WhenSet(context.cancel),
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            prompts,
            ..Collect::default()
        },
    );
    let cancelled = collected.as_ref().is_err_and(|error| error == CANCELLED);
    let output = collected.as_ref().ok().map(|(output, _)| output);
    (report.outcome, report.tags) = output
        .and_then(|output| classify(output, &report))
        .unwrap_or_else(|| {
            let outcome = if output.is_some_and(|output| !output.status.success())
                && hook_refusal.is_file()
            {
                log::hooks_failed(&["pre-push".to_owned()]);
                Outcome::HookRejected
            } else {
                Outcome::RemoteUnknown
            };
            (outcome, Vec::new())
        });
    drop(scratch);

    match report.outcome {
        Outcome::RemoteUnknown => {
            report.unknown_reason = Some(if cancelled {
                UnknownReason::Cancelled
            } else if output.is_some_and(|output| {
                network_error(output, "push").starts_with("Authentication failed:")
            }) {
                UnknownReason::Authentication
            } else if output.is_some_and(|output| {
                let stderr = String::from_utf8_lossy(&output.stderr);
                stderr.contains("Operation too slow") || stderr.contains("Operation timed out")
            }) {
                UnknownReason::Timeout
            } else if output.is_some_and(|output| output.status.success()) {
                UnknownReason::InvalidResponse
            } else {
                UnknownReason::Transport
            });
            let token = uuid::Uuid::new_v4().to_string();
            report.verification_token = Some(token.clone());
            pending.lock().unwrap_or_else(PoisonError::into_inner).1 = Some(Recovery {
                token,
                intent,
                previous: report.expected_remote.clone(),
            });
        }
        // A tag publication changes no local ref (GM-103).
        Outcome::AlreadyUpToDate
        | Outcome::FastForwarded
        | Outcome::Published
        | Outcome::ForceWithLeaseSucceeded
            if intent.target.tag.is_none() =>
        {
            progress(Phase::UpdatingLocalState);
            let _mutation = context
                .mutation
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            update_local(root, &intent, tracking_before, &mut report);
        }
        _ => (),
    }
    Ok(report)
}

/// What Git says of each ref: a flag, `<from>:<to>`, and a summary, which says why a ref was refused (`!`).
fn rows(text: &str) -> impl Iterator<Item = (&str, &str, &str)> {
    text.lines().filter_map(|line| {
        let mut row = line.splitn(3, '\t');
        let flag = row.next().filter(|flag| flag.len() == 1)?;
        Some((flag, row.next()?, row.next()?))
    })
}

fn classify(output: &Output, report: &PushReport) -> Option<(Outcome, Vec<PushedTag>)> {
    let text = std::str::from_utf8(&output.stdout).ok()?;
    let (branch, tags): (Vec<_>, Vec<_>) =
        rows(text).partition(|(_, refspec, _)| *refspec == report.target.refspec);
    let [(flag, _, summary)] = branch[..] else {
        return None;
    };
    let tags = tags
        .into_iter()
        // Those that the remote has got since are not news.
        .filter(|(flag, ..)| *flag != "=")
        .map(|(flag, refspec, summary)| {
            let (_, name) = refspec.split_once(':')?;
            name.starts_with("refs/tags/").then(|| PushedTag {
                name: tag_name(name),
                refused: (flag == "!").then(|| summary.to_owned()),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    // Git fails for a refused tag, but the branch went.
    let done = output.status.success() || tags.iter().any(|tag| tag.refused.is_some());
    let outcome = if flag != "!" && done && text.lines().last() == Some("Done") {
        match flag {
            "=" if matches!(&report.expected_remote, RemoteRef::Present { id } if id == &report.target.source_id) => {
                Some(Outcome::AlreadyUpToDate)
            }
            // GM-103: the tag was observed absent, but another writer sent this
            // exact object first. Git wrote nothing; the remote holds our OID.
            "=" if report.target.tag.is_some() => Some(Outcome::AlreadyUpToDate),
            // Git checks equality before checking the lease. In this case
            // another writer already sent this OID, and Git wrote nothing.
            "=" => Some(Outcome::LeaseStale),
            " " if matches!(report.expected_remote, RemoteRef::Present { .. }) => {
                Some(Outcome::FastForwarded)
            }
            "*" if matches!(report.expected_remote, RemoteRef::Absent) => Some(Outcome::Published),
            "+" if report.target.mode == Mode::ForceWithLease => {
                Some(Outcome::ForceWithLeaseSucceeded)
            }
            _ => None,
        }
    } else if flag == "!" {
        if summary.starts_with("[rejected] (stale info)")
            || summary.starts_with("[rejected] (already exists)")
        {
            Some(Outcome::LeaseStale)
        } else if summary.starts_with("[rejected] (non-fast-forward)")
            || summary.starts_with("[rejected] (fetch first)")
        {
            Some(Outcome::NonFastForward)
        } else if summary.starts_with("[remote rejected]") {
            Some(Outcome::ServerRejected)
        } else {
            None
        }
    } else {
        None
    };
    Some((outcome?, tags))
}

/// Deletes on its remote the branch that the ref `refname` follows (issue #61), then this ref, unless the branch has got
/// other commits there than `expected_id`, the one shown. Every local branch stays.
pub(crate) fn delete(
    root: &Path,
    refname: &str,
    expected_id: &str,
    context: &fetch::Context<'_>,
) -> Result<(), String> {
    let mutation = || {
        context
            .mutation
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    };
    let (repository, transport, branch, secrets) = {
        let _mutation = mutation();
        branches::find(&branches::list(root)?.remote, refname, expected_id)?;
        let remotes = remotes::read(root)?;
        let sources = remotes::sources(&remotes, refname);
        let [(remote, branch)] = &sources[..] else {
            return Err(format!(
                "{} remotes fetch '{refname}': only one can tell which branch it follows. Nothing was deleted",
                sources.len()
            ));
        };
        let repository = Repository::read(root)?;
        let config = Config::read(root)?;
        let transport = Transport::capture(root, &repository.common_dir, remote, &config)?;
        if !transport.shares_fetch_destination() {
            return Err(format!(
                "'{remote}' does not push where it fetches, and this branch is the one that it fetches. Nothing was deleted"
            ));
        }
        let secrets = remotes::secrets(&remotes, &[]);
        (repository, transport, branch.clone(), secrets)
    };
    let remote = transport.remote();
    let (scratch, command, hook_refusal) = command(
        &repository,
        &transport,
        &format!("{branch}:{expected_id}"),
        &format!(":{branch}"),
        &[],
        context,
    )?;
    let ran = execute_asking(
        command,
        Collect {
            stop: Stop::WhenSet(context.cancel),
            ..Collect::default()
        },
    );
    let refused_by_hook = hook_refusal.is_file();
    drop(scratch);
    let (output, _) = ran.map_err(|error| {
        if context.cancel.load(Ordering::Relaxed) {
            format!("Cancelled, but '{remote}' may have deleted it already: fetch to know")
        } else if error == CANCELLED {
            // A question: the server waited for its answer.
            "Cancelled. Nothing was deleted".to_owned()
        } else {
            error
        }
    })?;
    let text = String::from_utf8_lossy(&output.stdout);
    match rows(&text).next() {
        Some(("-", ..)) => (),
        Some(("!", _, summary)) if summary.starts_with("[rejected] (stale info)") => {
            // Someone else may have deleted it.
            let gone = remote_refs(&repository, &transport, &[&branch], context)
                .is_ok_and(|refs| !refs.contains_key(&branch));
            if !gone {
                return Err(format!(
                    "'{remote}' no longer has it at {expected_id}: fetch, then look at its commits. Nothing was deleted"
                ));
            }
        }
        _ if refused_by_hook => {
            return Err("The pre-push hook refused it. Nothing was deleted".to_owned());
        }
        row => {
            let why = row.map_or("", |(_, _, summary)| summary);
            let error = remotes::redact_text(&network_error(&output, "push"), &secrets);
            return Err(format!("'{remote}' did not delete it. {why}\n{error}"));
        }
    }
    let _mutation = mutation();
    let args = ["update-ref", "--no-deref", "-d", refname, expected_id];
    execute_ok(git_in(root, &args), Collect::default())
        .map(drop)
        .map_err(|error| {
            format!("Deleted on '{remote}', but not the ref that followed it here: {error}")
        })
}

fn tracking_id(root: &Path, refname: &str) -> Result<Option<String>, ()> {
    let symbolic = git_output(root, &["symbolic-ref", "--quiet", refname]).map_err(|_| ())?;
    if symbolic.status.code() != Some(1) {
        return Err(());
    }
    let value = git_output(
        root,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            refname,
        ],
    )
    .map_err(|_| ())?;
    let id = crate::stdout_text(&value);
    match value.status.code() {
        Some(0) if is_object_id(&id) => Ok(Some(id)),
        Some(1) => Ok(None),
        _ => Err(()),
    }
}

fn update_local(
    root: &Path,
    intent: &Intent,
    before: Option<Option<String>>,
    report: &mut PushReport,
) {
    let skipped = |message| LocalUpdate::Skipped { message };
    let skip = if !intent.transport.shares_fetch_destination()
        && (intent.tracking_ref.is_some() || intent.request.set_upstream)
    {
        Some("The fetch destination is not the single confirmed push destination")
    } else if intent.tracking_ref.is_some() && before.is_none() {
        Some("The local tracking ref could not be read safely before push")
    } else if intent.tracking_ref.is_some() && intent.revalidate(root).is_err() {
        Some("The local branch or remote configuration changed during push")
    } else {
        None
    };
    if let Some(message) = skip {
        report.tracking = Some(skipped(message));
        if intent.request.set_upstream {
            report.upstream = Some(skipped(message));
        }
        return;
    }
    let (Some(tracking), Some(before)) = (&intent.tracking_ref, before) else {
        return;
    };
    let id = &intent.target.source_id;
    let old = before.unwrap_or_else(|| "0".repeat(id.len()));
    let update = if &old == id {
        match tracking_id(root, tracking) {
            Ok(Some(current)) if current == *id => Ok(()),
            _ => Err(String::new()),
        }
    } else {
        let command = git_in(root, &["update-ref", "--no-deref", tracking, id, &old]);
        execute_ok(command, Collect::default()).map(drop)
    };
    if let Err(error) = update {
        report.tracking = Some(LocalUpdate::Unconfirmed {
            message: "Could not confirm the local tracking ref update",
            error,
        });
        if intent.request.set_upstream {
            report.upstream = Some(skipped("The local tracking ref was not confirmed"));
        }
        return;
    }
    report.tracking = Some(if &old == id {
        LocalUpdate::Unchanged {
            refname: tracking.clone(),
        }
    } else {
        LocalUpdate::Updated {
            refname: tracking.clone(),
        }
    });
    if !intent.request.set_upstream {
        return;
    }
    if intent.revalidate(root).is_err()
        || !matches!(tracking_id(root, tracking), Ok(Some(current)) if current == *id)
    {
        report.upstream = Some(skipped(
            "The local branch or remote configuration changed after push",
        ));
        return;
    }
    let branch = intent
        .target
        .source_ref
        .strip_prefix("refs/heads/")
        .expect("checked branch ref");
    let mut command = git_in(
        root,
        &[
            "branch",
            &format!("--set-upstream-to={tracking}"),
            "--",
            branch,
        ],
    );
    command
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1");
    let written = execute_ok(command, Collect::default());
    let matches_target = || {
        source(root).is_ok_and(|(current, actual, upstream)| {
            current == intent.target.source_ref
                && actual == *id
                && upstream.as_deref() == Some(tracking)
        }) && super::Config::read(root).is_ok_and(|config| {
            config
                .values(&format!("branch.{branch}.remote"))
                .last()
                .flatten()
                == Some(intent.request.remote.as_str())
                && config
                    .values(&format!("branch.{branch}.merge"))
                    .eq([Some(intent.request.destination.as_str())])
        })
    };
    report.upstream = Some(if written.is_ok() && matches_target() {
        LocalUpdate::Updated {
            refname: tracking.clone(),
        }
    } else {
        LocalUpdate::Unconfirmed {
            message: "Could not confirm the upstream configuration",
            error: written.err().unwrap_or_default(),
        }
    });
}

pub(crate) fn recheck(
    root: &Path,
    token: &str,
    operation_id: &str,
    context: &fetch::Context<'_>,
    pending: &Mutex<Pending>,
) -> Result<RemoteCheck, Issue> {
    let (intent, previous) = {
        let pending = pending.lock().unwrap_or_else(PoisonError::into_inner);
        let recovery = pending
            .1
            .as_ref()
            .filter(|entry| entry.token == token && entry.intent.repository.root == root)
            .ok_or(Issue::SnapshotStale)?;
        (Arc::clone(&recovery.intent), recovery.previous.clone())
    };
    if Repository::read(root).ok().as_ref() != Some(&intent.repository) {
        return Err(Issue::SnapshotStale);
    }
    let observed = observe_ref(&intent, context)?;
    if Repository::read(root).ok().as_ref() != Some(&intent.repository)
        || pending
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .1
            .as_ref()
            .is_none_or(|recovery| recovery.token != token)
    {
        return Err(Issue::SnapshotStale);
    }
    let comparison = if matches!(&observed, RemoteRef::Present { id } if id == &intent.target.source_id)
    {
        Comparison::MatchesSource
    } else if observed == previous {
        Comparison::MatchesPrevious
    } else {
        Comparison::Different
    };
    Ok(RemoteCheck {
        operation_id: operation_id.to_owned(),
        target: intent.target.clone(),
        expected_remote: previous,
        remote_state: observed,
        comparison,
    })
}
