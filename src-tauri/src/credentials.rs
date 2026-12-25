//! Issue #67: the passwords and passphrases that Git, OpenSSH and gpg need, asked for in a dialog of GitMiro.
//!
//! Git has no terminal here. `Session::open` prepares a command that may need a secret: where Git would have asked in the
//! terminal, it starts GitMiro's own executable instead (`askpass.rs`). That process brings the question here over a connection
//! that only this command can use, a port of 127.0.0.1 and a random token that both end with it, and prints the answer. The
//! user's credential helpers, agents and own askpass programs still come first.
//!
//! A secret is only in the memory of these processes and in the pipes between them: never in an argument, a variable, a file,
//! an error or a trace. What a question shows comes from outside (a server, a repository): the page shows it as plain text.

use crate::{network, settings};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::PathBuf,
    process::Command,
    sync::{
        Mutex, MutexGuard, OnceLock, PoisonError,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

/// `port:token`, where and with what the process that Git starts asks.
pub(crate) const ADDRESS: &str = "GITMIRO_ASKPASS";
pub(crate) const PROGRAM: &str = "GITMIRO_PROGRAM";
/// The credential helper, for the hook of a push too (`push_transport.rs`).
pub(crate) const HELPER: &str = "GITMIRO_HELPER";
/// Git also tells its helpers what to store: the shell alone answers then. The program is named by a variable, so no character
/// of its path means anything to the shell.
const CREDENTIAL_HELPER: &str =
    "!f() { test \"$1\" = store || \"$GITMIRO_PROGRAM\" credential \"$1\"; }; f";
const SETTINGS: &str = "GIT_CONFIG_COUNT";

/// Longer is not a host, a key or a question to show; cut, it could hide who asks.
const MAX_SHOWN: usize = 2000;
const MAX_QUESTION: usize = 64 * 1024;
/// How OpenSSH asks for the passphrase of a key to connect with.
const KEY_QUESTION: &str = "Enter passphrase for key '";

static APP: OnceLock<AppHandle> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(0);
/// The questions on screen, and where their answers go.
static ASKED: Mutex<BTreeMap<u64, mpsc::Sender<Option<Answer>>>> = Mutex::new(BTreeMap::new());
/// The answers that no server and no key refused, by what asked for them, until GitMiro closes. None when the settings say so.
static KEPT: Mutex<BTreeMap<String, Answer>> = Mutex::new(BTreeMap::new());

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the process that Git started asks for. `again`: its last answer was refused.
#[derive(Deserialize, Serialize)]
pub(crate) enum Question {
    /// A user name and a password, for a server.
    Http {
        url: String,
        username: Option<String>,
        again: bool,
    },
    /// Not a question: the server refused the password. Git LFS then asks again, as if for the first time.
    Refused { url: String },
    /// The passphrase of a key, to sign with it.
    Sign { key: String, again: bool },
    /// OpenSSH, in its own words. `asker`: its process, which asks the same thing twice only when the answer was wrong.
    Ssh { text: String, asker: u32 },
}

// No `Debug`: a secret must not reach a message by accident.
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Answer {
    pub(crate) username: Option<String>,
    pub(crate) secret: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Http,
    /// A user name and a password too, for the proxy of the settings.
    Proxy,
    /// The passphrase of a client certificate, to connect over HTTP.
    Certificate,
    /// The passphrase of an SSH key, to connect.
    Key,
    Sign,
    /// Whether to trust an SSH host seen for the first time: `yes` is the answer.
    Host,
    /// Any other question of OpenSSH.
    Other,
}

/// A question, for the page.
#[derive(Clone, Serialize)]
struct Shown {
    id: u64,
    kind: Kind,
    /// The host, the key or the question.
    target: String,
    username: Option<String>,
    again: bool,
}

/// From now on, questions can be shown.
pub(crate) fn start(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

fn emit(event: &str, payload: impl Serialize + Clone) {
    #[cfg(test)]
    tests::see(event, &payload);
    if let Some(app) = APP.get() {
        let _ = app.emit(event, payload);
    }
}

/// The answer the user gave, `None` when they cancelled. A question that is no longer asked is ignored.
pub(crate) fn answer(id: u64, answer: Option<Answer>) -> Result<(), String> {
    // Git, OpenSSH and gpg read a line: the rest would be taken for something else.
    if answer.iter().any(|answer| {
        [Some(&answer.secret), answer.username.as_ref()]
            .into_iter()
            .flatten()
            .any(|text| text.contains(['\n', '\r', '\0']))
    }) {
        return Err("A line break cannot be part of it".to_owned());
    }
    if let Some(asked) = lock(&ASKED).remove(&id) {
        let _ = asked.send(answer);
    }
    Ok(())
}

/// Refuses the questions on screen: the page was loaded again, and no longer shows them.
pub(crate) fn refuse_all() {
    lock(&ASKED).clear();
}

/// GitMiro's own executable, once there is a window to ask in.
fn program() -> Option<PathBuf> {
    #[cfg(not(test))]
    APP.get()?;
    #[cfg(test)]
    if !tests::ASKING.get() {
        return None;
    }
    std::env::current_exe().ok()
}

/// Adds settings to the configuration of `command`, whose arguments are already there: they come after those of its
/// environment, and before those of its command line.
pub(crate) fn configure(command: &mut Command, settings: &[(&str, &str)]) {
    let count: usize = variable(command, SETTINGS)
        .and_then(|count| count.to_str()?.parse().ok())
        .unwrap_or(0);
    for (index, (key, value)) in (count..).zip(settings) {
        command
            .env(format!("GIT_CONFIG_KEY_{index}"), key)
            .env(format!("GIT_CONFIG_VALUE_{index}"), value);
    }
    command.env(SETTINGS, (count + settings.len()).to_string());
}

/// A variable, as `command` will see it.
fn variable(command: &Command, name: &str) -> Option<OsString> {
    match command.get_envs().find(|(key, _)| *key == name) {
        Some((_, value)) => value.map(ToOwned::to_owned),
        None => std::env::var_os(name),
    }
}

/// Text from outside, without the characters that would hide or reorder what they come with.
fn plain(text: &str) -> String {
    let hidden = |c: char| {
        c.is_control() && c != '\n'
            || matches!(c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    text.replace(hidden, "")
}

/// What OpenSSH wants, and what names it. Since version 8.5 it puts `(user@host)` before the words of a server, which therefore
/// cannot pass for one of its own questions.
fn read_ssh(text: &str) -> (Kind, &str) {
    let key = text.trim_end().strip_prefix(KEY_QUESTION);
    if let Some(key) = key.and_then(|key| key.strip_suffix("':")) {
        (Kind::Key, key)
    } else if text.starts_with("The authenticity of host ") {
        // Its last line asks for `yes` or `no`: the dialog has buttons.
        let body = text.trim_end().rsplit_once('\n');
        (Kind::Host, body.map_or(text, |(body, _)| body))
    } else {
        (Kind::Other, text)
    }
}

/// An answer given to the command that runs.
pub(crate) struct Given {
    answer: Answer,
    /// The OpenSSH it went to.
    asker: u32,
    /// Whether the next commands may use it.
    lasts: bool,
    /// The server refused it.
    refused: bool,
}

/// By what asked for them.
pub(crate) type Answers = BTreeMap<String, Given>;

/// Forgets the answers kept for the next commands: the settings no longer want any.
pub(crate) fn forget() {
    lock(&KEPT).clear();
}

/// A command ended with `errors`: keeps the answers it was given for the next ones, or forgets them if they were refused.
pub(crate) fn settle(answers: Answers, errors: &[u8]) {
    let mut kept = lock(&KEPT); // before the settings are read: `forget` comes after they change
    let settings = settings::current();
    if !settings.cache_credentials_in_memory {
        return;
    }
    let errors = String::from_utf8_lossy(errors);
    let has = |known: &[&str]| known.iter().any(|error| errors.contains(error));
    let by_proxy = has(&crate::PROXY_AUTH_ERRORS);
    // Not found: a server hides a repository from an account that has no right on it. The last two are of Git LFS.
    let by_server = has(&crate::CLONE_AUTH_ERRORS)
        || has(&["' not found", "object not found", "Authorization error"]);
    let proxy = network::proxy(&settings).map(|(proxy, _)| proxy);
    for (name, given) in answers.into_iter().filter(|(_, given)| given.lasts) {
        // The proxy that led to a server is not the one that refused.
        let refused = by_proxy || by_server && Some(&name) != proxy.as_ref();
        if refused || given.refused {
            kept.remove(&name);
        } else {
            kept.insert(name, given.answer);
        }
    }
}

/// A question on screen.
struct Pending {
    id: u64,
    name: String,
    asker: u32,
    lasts: bool,
    since: Instant,
    stream: TcpStream,
    answer: mpsc::Receiver<Option<Answer>>,
}

/// What lets one Git command ask the user, from before it starts until it ends: dropped, nothing can ask any more and the
/// question on screen goes away.
pub(crate) struct Session {
    listener: TcpListener,
    token: String,
    /// The command reaches a server. Only then are the kept answers used: the hooks of a local one, which come with the
    /// repository, must not get them without a dialog. What was typed for this same command is given to all that it runs.
    remote: bool,
    given: Answers,
    pending: Option<Pending>,
    waited: Duration,
    cancelled: bool,
}

impl Session {
    /// Lets `command`, about to start, ask the user. `None` when there is no window to ask in: Git then fails, as it does
    /// without a terminal. Every command that may reach a server comes here: it gets the proxy of the settings too.
    pub(crate) fn open(command: &mut Command, remote: bool) -> Option<Self> {
        network::apply(command);
        let mut program = program()?.into_os_string().into_string().ok()?;
        if cfg!(windows) {
            program = program.replace('\\', "/"); // for the shell and the SSH of Git
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).ok()?;
        listener.set_nonblocking(true).ok()?;
        let port = listener.local_addr().ok()?.port();
        let token = uuid::Uuid::new_v4().simple().to_string();

        let mut settings = vec![
            ("credential.helper", CREDENTIAL_HELPER),
            ("gpg.program", program.as_str()),
        ];
        // An askpass that the user has set goes on answering OpenSSH.
        if variable(command, "SSH_ASKPASS").is_none_or(|own| own.is_empty()) {
            command
                .env("SSH_ASKPASS", &program)
                .env("SSH_ASKPASS_REQUIRE", "force");
            settings.push(("gpg.ssh.program", &program));
        }
        configure(command, &settings);
        command
            .env(ADDRESS, format!("{port}:{token}"))
            .env(PROGRAM, &program)
            .env(HELPER, CREDENTIAL_HELPER);
        Some(Self {
            listener,
            token,
            remote,
            given: Answers::new(),
            pending: None,
            waited: Duration::ZERO,
            cancelled: false,
        })
    }

    /// Shows the question that came, or passes on its answer. Called again and again while Git runs: it never waits for the
    /// user.
    pub(crate) fn serve(&mut self) {
        let Some(pending) = &self.pending else {
            if let Some((stream, question)) = self.receive() {
                self.consider(stream, question);
            }
            return;
        };
        let answer = match pending.answer.try_recv() {
            Err(mpsc::TryRecvError::Empty) if still_there(&pending.stream) => return,
            Err(mpsc::TryRecvError::Empty) => return self.close(), // whoever asked is gone
            answer => answer.ok().flatten(),
        };
        let Some(pending) = self.pending.take() else {
            return;
        };
        self.waited += pending.since.elapsed();
        let Some(answer) = answer else {
            self.cancelled = true;
            // A command that reaches a server is stopped (`cancelled`): without an answer until then, it cannot fail first.
            if self.remote {
                self.pending = Some(pending);
            } else {
                reply(pending.stream, None);
            }
            return;
        };
        reply(pending.stream, Some(&answer));
        let given = Given {
            answer,
            asker: pending.asker,
            lasts: pending.lasts,
            refused: false,
        };
        self.given.insert(pending.name, given);
    }

    /// The user cancelled a question: a command that reaches a server stops there. A local one fails by itself, and leaves the
    /// repository in order.
    pub(crate) fn cancelled(&self) -> bool {
        self.remote && self.cancelled
    }

    /// How long the user was asked something: time that Git did not have.
    pub(crate) fn waited(&self) -> Duration {
        let pending = self.pending.as_ref();
        self.waited + pending.map_or(Duration::ZERO, |pending| pending.since.elapsed())
    }

    /// Git ended: nothing can ask for it any more.
    pub(crate) fn end(mut self) -> Answers {
        std::mem::take(&mut self.given)
    }

    /// A question that comes with the token. Anything else that finds the port gets no answer, and holds Git for a second at
    /// most.
    fn receive(&self) -> Option<(TcpStream, Question)> {
        let (mut stream, _) = self.listener.accept().ok()?;
        stream.set_nonblocking(false).ok()?; // inherited from the listener, except on Linux
        let end = Instant::now() + Duration::from_secs(1);
        let mut line = Vec::new();
        while !line.ends_with(b"\n") {
            let left = end.checked_duration_since(Instant::now())?;
            stream
                .set_read_timeout(Some(left.max(Duration::from_millis(1))))
                .ok()?;
            let mut chunk = [0; 4096];
            let read = stream.read(&mut chunk).ok().filter(|read| *read > 0)?;
            line.extend_from_slice(&chunk[..read]);
            if line.len() > MAX_QUESTION {
                return None;
            }
        }
        let question = line.strip_prefix(self.token.as_bytes())?;
        Some((stream, serde_json::from_slice(question).ok()?))
    }

    fn consider(&mut self, stream: TcpStream, question: Question) {
        if self.cancelled {
            return reply(stream, None);
        }
        let (name, kind, target, mut username, asker, again) = match question {
            Question::Http {
                url,
                username,
                again,
            } => {
                let again = again || self.given.get(&url).is_some_and(|given| given.refused);
                let proxy = network::proxy(&settings::current());
                let kind = if proxy.is_some_and(|(proxy, _)| proxy == url) {
                    Kind::Proxy
                } else {
                    Kind::Http
                };
                let (kind, target) = match url.strip_prefix("cert:///") {
                    Some(file) => (Kind::Certificate, Ok(file.to_owned())),
                    // A name in look-alike letters shows as what it is, `xn--…`.
                    None => (kind, tauri::Url::parse(&url).map(String::from)),
                };
                let target = target.unwrap_or_default().trim_end_matches('/').to_owned();
                (url, kind, target, username, 0, again)
            }
            Question::Refused { url } => {
                if let Some(given) = self.given.get_mut(&url) {
                    given.refused = true;
                }
                return; // the end of the connection is the answer
            }
            Question::Sign { key, again } => (key.clone(), Kind::Sign, key, None, 0, again),
            Question::Ssh { text, asker } => {
                let (kind, target) = read_ssh(&text);
                let target = target.to_owned();
                // Another one is another connection, such as that of Git LFS: the passphrase of a key still holds.
                let given = self.given.get(&text);
                let again = given.is_some_and(|given| given.asker == asker);
                (text, kind, target, None, asker, again)
            }
        };
        let lasts = self.remote
            && matches!(
                kind,
                Kind::Http | Kind::Proxy | Kind::Certificate | Kind::Key
            );
        if again {
            let refused = self.given.remove(&name);
            username = username.or_else(|| refused?.answer.username);
            if lasts {
                lock(&KEPT).remove(&name);
            }
        }
        let known = match self.given.get(&name) {
            Some(_) if kind == Kind::Other => None, // a code may only be good once
            Some(given) => Some(given.answer.clone()),
            None if lasts => lock(&KEPT).get(&name).cloned(),
            None => None,
        };
        if let Some(answer) = known.filter(|known| username.is_none() || username == known.username)
        {
            reply(stream, Some(&answer));
            let given = Given {
                answer,
                asker,
                lasts,
                refused: false,
            };
            self.given.insert(name, given);
            return;
        }
        let target = plain(target.trim());
        if target.is_empty()
            || target.chars().count() > MAX_SHOWN
            || stream.set_nonblocking(true).is_err()
        {
            return reply(stream, None);
        }
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (sender, answer) = mpsc::channel();
        lock(&ASKED).insert(id, sender);
        self.pending = Some(Pending {
            id,
            name,
            asker,
            lasts,
            since: Instant::now(),
            stream,
            answer,
        });
        emit(
            "credential-question",
            Shown {
                id,
                kind,
                target,
                username: username.map(|username| plain(&username)),
                again,
            },
        );
    }

    /// Takes the question off the screen, unanswered.
    fn close(&mut self) {
        if let Some(pending) = self.pending.take() {
            self.waited += pending.since.elapsed();
            lock(&ASKED).remove(&pending.id);
            emit("credential-closed", pending.id);
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.close();
    }
}

/// Whether the process that asks still waits. Its connection does not block here.
fn still_there(stream: &TcpStream) -> bool {
    match stream.peek(&mut [0]) {
        Ok(read) => read > 0,
        Err(error) => error.kind() == std::io::ErrorKind::WouldBlock,
    }
}

fn reply(mut stream: TcpStream, answer: Option<&Answer>) {
    if let Ok(line) = serde_json::to_vec(&answer) {
        let _ = stream.set_nonblocking(false);
        let _ = stream.write_all(&line);
    }
}

#[cfg(test)]
#[path = "credentials_tests.rs"]
mod tests;
