//! GM-92 (US5.4): read the remotes (URLs, push URLs, refspecs, remote-tracking refs), add one, edit its URLs, remove
//! one. Contracts and limits: `docs/gm91-remotes-fetch-audit.md` sections 5 and 8.
//!
//! An add or an edit runs under the mutation lock, reads the remotes again and is refused unless they read as the page's
//! `token` (every `remote.*`, `branch.*`, `url.*` and `fetch.bundleURI` setting of every config file
//! Git reads, and every ref under `refs/remotes/`). Git runs with separate arguments and `--` before names, and only writes the
//! repository's own config file (`git remote`, `git config --local`); a remote with a setting anywhere else is not
//! changed. After Git ran, the remotes are read again and the message says what Git really reached. URLs leave Rust
//! redacted (`redact`); a redacted value sent back means "keep the stored one".

use crate::{
    Collect, MAX_HISTORY_REFS_BYTES, branches, conflict_blocks::fault, execute, execute_ok, git_in,
    log, redact_url_credentials, stderr_text, validate_clone_source,
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    hash::{DefaultHasher, Hash, Hasher},
    path::Path,
};

const STALE: &str = "The remotes changed since they were shown. Nothing was changed; reload the remotes and try again";

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct RemoteRef {
    pub(crate) refname: String,
    pub(crate) id: String,
    /// The ref this one points to (`refs/remotes/origin/HEAD` -> `refs/remotes/origin/main`).
    pub(crate) symbolic_target: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Remote {
    pub(crate) name: String,
    /// `remote.<name>.url` values, redacted, in config order.
    pub(crate) urls: Vec<String>,
    /// `remote.<name>.pushurl` values, redacted; empty: push uses `urls`.
    pub(crate) push_urls: Vec<String>,
    /// What Git really contacts when `url.<base>.insteadOf` rewrites `urls`, redacted.
    pub(crate) effective_urls: Option<Vec<String>>,
    /// `remote.<name>.fetch` values, as written, in order.
    pub(crate) refspecs: Vec<String>,
    /// Where its settings come from: `local` (the repository's own config file), `included` (a file it includes),
    /// `worktree`, `global`, `system` or `command`. Only a `local`-only remote can be edited or removed.
    pub(crate) scopes: Vec<String>,
    /// The refs under `refs/remotes/<name>/`.
    pub(crate) refs: Vec<RemoteRef>,
    /// Remotes whose `refs/remotes/` namespace overlaps this one's (audit 8.3).
    pub(crate) collides_with: Vec<String>,
    /// Why GitMiro will not fetch it (GM-93), `None` when it may.
    pub(crate) fetch_blocked: Option<String>,
    /// Why its URLs cannot be edited here.
    pub(crate) edit_blocked: Option<String>,
    /// Why it cannot be removed here.
    pub(crate) remove_blocked: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Remotes {
    pub(crate) remotes: Vec<Remote>,
    /// Every mutation requires the remotes to still read as this.
    pub(crate) token: String,
}

/// One config entry as Git reads it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Entry {
    /// `local` only for the repository's own config file; `included` for a file it includes.
    scope: String,
    /// Section and variable lower-cased by Git, subsection as written.
    key: String,
    /// `None` for an entry without a value.
    value: Option<String>,
}

/// One remote's stored values, never sent to the page.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Raw {
    pub(crate) name: String,
    pub(crate) urls: Vec<String>,
    push_urls: Vec<String>,
    pub(crate) refspecs: Vec<String>,
}

pub(crate) struct State {
    pub(crate) entries: Vec<Entry>,
    refs: Vec<RemoteRef>,
    pub(crate) raw: Vec<Raw>,
    /// By remote, what `url.<base>.insteadOf` rewrites its URLs to, unredacted: Git prints these in its errors.
    effective: BTreeMap<String, Vec<String>>,
    pub(crate) remotes: Remotes,
}

impl State {
    /// The names of the remotes. A setting without a URL, such as a global `remote.origin.prune`, makes none.
    pub(crate) fn reachable(&self) -> impl Iterator<Item = &str> {
        let reachable = self.raw.iter().filter(|remote| !remote.urls.is_empty());
        reachable.map(|remote| remote.name.as_str())
    }

    /// What Git contacts to fetch this remote.
    pub(crate) fn fetch_url<'a>(&'a self, remote: &'a Raw) -> &'a str {
        let urls = self.effective.get(&remote.name).unwrap_or(&remote.urls);
        urls.first().map_or("", String::as_str)
    }

    /// The last value of a setting, the one that counts.
    pub(crate) fn setting(&self, key: &str) -> Option<&str> {
        last(&self.entries, key)?.value.as_deref()
    }
}

/// The remotes and the snapshot token. Writes nothing.
pub(crate) fn list(root: &Path) -> Result<Remotes, String> {
    read(root).map(|state| state.remotes)
}

const SETTINGS: &str = r"^(remote|branch|url)\.|^fetch\.bundleuri$";

fn config(root: &Path, own_file: bool) -> Result<Vec<u8>, String> {
    let mut args = vec!["config", "-z", "--show-scope"];
    if own_file {
        args.extend(["--local", "--no-includes"]);
    }
    args.extend(["--get-regexp", SETTINGS]);
    let (output, _) = execute(
        git_in(root, &args),
        Collect {
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        },
    )?;
    // 1: no such setting.
    if !output.status.success() && output.status.code() != Some(1) {
        return Err(stderr_text(&output));
    }
    Ok(output.stdout)
}

pub(crate) fn read(root: &Path) -> Result<State, String> {
    let listed = || {
        let options = Collect {
            stdout_limit: MAX_HISTORY_REFS_BYTES,
            ..Collect::default()
        };
        let list = git_in(root, &["for-each-ref", REF_FORMAT, "refs/remotes/"]);
        execute_ok(list, options).map(|output| output.stdout)
    };
    let (all, (own, listed)) = log::both(
        || config(root, false),
        || log::both(|| config(root, true), listed),
    );
    let (all, own, listed) = (all?, own?, listed?);
    let entries = label_own(parse_config(&all), &parse_config(&own));
    let mut state = described(root, entries, parse_refs(&listed))?;
    let mut token = DefaultHasher::new();
    (root, all, own, listed).hash(&mut token);
    state.remotes.token = format!("{:x}", token.finish());
    Ok(state)
}

/// The settings of the remotes alone, for what reaches one of them (issue #130): Git starts once.
pub(crate) fn settings(root: &Path) -> Result<State, String> {
    described(root, parse_config(&config(root, false)?), Vec::new())
}

fn described(root: &Path, entries: Vec<Entry>, refs: Vec<RemoteRef>) -> Result<State, String> {
    let raw = raw_remotes(&entries);
    let rewrites = entries.iter().any(|entry| entry.key.starts_with("url."));
    let mut effective = BTreeMap::new();
    for remote in raw
        .iter()
        .filter(|remote| rewrites && !remote.urls.is_empty())
    {
        let urls = effective_urls(root, &remote.name)?;
        if urls != remote.urls {
            effective.insert(remote.name.clone(), urls);
        }
    }
    let describe = |remote| describe(remote, &raw, &entries, &refs, effective.get(&remote.name));
    Ok(State {
        remotes: Remotes {
            remotes: raw.iter().map(describe).collect(),
            token: String::new(),
        },
        entries,
        refs,
        raw,
        effective,
    })
}

/// Reads `git config -z --show-scope --get-regexp`: `scope<NUL>key<LF>value<NUL>`, or `scope<NUL>key<NUL>`.
fn parse_config(output: &[u8]) -> Vec<Entry> {
    let output = String::from_utf8_lossy(output);
    let records: Vec<_> = output.split_terminator('\0').collect();
    records
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[scope, entry]| {
            let (key, value) = match entry.split_once('\n') {
                Some((key, value)) => (key, Some(value.to_owned())),
                None => (*entry, None),
            };
            Entry {
                scope: (*scope).to_owned(),
                key: key.to_owned(),
                value,
            }
        })
        .collect()
}

/// Git reports a file included from the repository's config as `local` too. The own file's entries (`own`, read
/// without includes) appear in `all` in their order, the included ones between them: the others become `included`.
fn label_own(mut all: Vec<Entry>, own: &[Entry]) -> Vec<Entry> {
    let mut own = own.iter().peekable();
    for entry in all.iter_mut().filter(|entry| entry.scope == "local") {
        if own
            .peek()
            .is_some_and(|next| next.key == entry.key && next.value == entry.value)
        {
            own.next();
        } else {
            entry.scope = "included".to_owned();
        }
    }
    all
}

/// `for-each-ref` records `parse_refs` reads.
pub(crate) const REF_FORMAT: &str = "--format=%(refname)%00%(objectname)%00%(symref)%00";

pub(crate) fn parse_refs(output: &[u8]) -> Vec<RemoteRef> {
    let output = String::from_utf8_lossy(output);
    let fields: Vec<_> = output.split('\0').collect();
    // Each record ends with NUL then a newline, which starts the next record's first field.
    fields
        .as_chunks::<3>()
        .0
        .iter()
        .map(|[refname, id, symref]| RemoteRef {
            refname: refname.trim_start_matches('\n').to_owned(),
            id: (*id).to_owned(),
            symbolic_target: (!symref.is_empty()).then(|| (*symref).to_owned()),
        })
        .collect()
}

/// `remote.<name>.<variable>`: the name may hold dots, the variable does not.
fn remote_key(key: &str) -> Option<(&str, &str)> {
    key.strip_prefix("remote.")?.rsplit_once('.')
}

/// The remotes in the order Git first reads them, with their stored values.
fn raw_remotes(entries: &[Entry]) -> Vec<Raw> {
    let mut raw: Vec<Raw> = Vec::new();
    for Entry { key, value, .. } in entries {
        let Some((name, variable)) = remote_key(key) else {
            continue;
        };
        let index = match raw.iter().position(|remote| remote.name == name) {
            Some(index) => index,
            None => {
                raw.push(Raw {
                    name: name.to_owned(),
                    urls: Vec::new(),
                    push_urls: Vec::new(),
                    refspecs: Vec::new(),
                });
                raw.len() - 1
            }
        };
        let values = match variable {
            "url" => &mut raw[index].urls,
            "pushurl" => &mut raw[index].push_urls,
            "fetch" => &mut raw[index].refspecs,
            _ => continue,
        };
        values.push(value.clone().unwrap_or_default());
    }
    raw
}

fn effective_urls(root: &Path, name: &str) -> Result<Vec<String>, String> {
    let output = execute_ok(
        git_in(root, &["remote", "get-url", "--all", "--", name]),
        Collect::default(),
    )?;
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::to_owned)
        .collect())
}

fn namespace(name: &str) -> String {
    format!("refs/remotes/{name}/")
}

/// The positive refspecs as `(source, destination)`, `+` dropped; a refspec without destination stores nothing.
fn positive(refspecs: &[String]) -> impl Iterator<Item = (&str, &str)> {
    refspecs
        .iter()
        .filter(|spec| !spec.starts_with('^'))
        .filter_map(|spec| {
            let (source, destination) = spec.strip_prefix('+').unwrap_or(spec).split_once(':')?;
            (!destination.is_empty()).then_some((source, destination))
        })
}

/// A refspec Git can only use to update `namespace`: negative, or `[+]<src>:<namespace><dst>` with one `*` on each
/// side or none.
fn stays_inside(spec: &str, namespace: &str) -> bool {
    if spec.starts_with('^') {
        return true;
    }
    let Some((source, destination)) = spec.strip_prefix('+').unwrap_or(spec).split_once(':') else {
        return false;
    };
    let stars = source.matches('*').count();
    !source.is_empty()
        && destination.starts_with(namespace)
        && destination.len() > namespace.len()
        && stars <= 1
        && destination.matches('*').count() == stars
}

/// Whether `a` and `b` may write the same ref (audit 8.3): nested namespaces, or a destination of one in the
/// other's namespace. Ignores case: one ref folder on Windows and macOS.
fn collide(a: &Raw, b: &Raw) -> bool {
    let (space_a, space_b) = (
        namespace(&a.name).to_lowercase(),
        namespace(&b.name).to_lowercase(),
    );
    let reaches = |remote: &Raw, space: &str| {
        positive(&remote.refspecs).any(|(_, destination)| {
            let destination = destination.to_lowercase();
            match destination.split_once('*') {
                Some((prefix, _)) => prefix.starts_with(space) || space.starts_with(prefix),
                None => destination.starts_with(space),
            }
        })
    };
    space_a.starts_with(&space_b)
        || space_b.starts_with(&space_a)
        || reaches(a, &space_b)
        || reaches(b, &space_a)
}

/// The part of `name` that `*` in `pattern` matches (`""` for a pattern without `*` equal to `name`).
fn capture<'a>(pattern: &str, name: &'a str) -> Option<&'a str> {
    match pattern.split_once('*') {
        Some((prefix, suffix)) => name.strip_prefix(prefix)?.strip_suffix(suffix),
        None => (pattern == name).then_some(""),
    }
}

/// Whether a negative refspec keeps the ref `source` of the remote out of a fetch.
fn excluded(refspecs: &[String], source: &str) -> bool {
    refspecs
        .iter()
        .filter_map(|spec| spec.strip_prefix('^'))
        .any(|pattern| capture(pattern, source).is_some())
}

/// Where a fetch may bring the remote-tracking ref `refname` from: a remote, and its ref. Several when refspecs overlap, as
/// `refs/heads/*` and `refs/pull/*/head` do under `refs/remotes/origin/`: only the remote knows which one it has.
pub(crate) fn sources(state: &State, refname: &str) -> Vec<(String, String)> {
    let of = |remote: &Raw| {
        positive(&remote.refspecs)
            .filter_map(|(source, destination)| {
                capture(destination, refname).map(|matched| source.replacen('*', matched, 1))
            })
            .filter(|source| !excluded(&remote.refspecs, source))
            .map(|source| (remote.name.clone(), source))
            .collect::<Vec<_>>()
    };
    state.raw.iter().flat_map(of).collect()
}

fn last<'a>(entries: &'a [Entry], key: &str) -> Option<&'a Entry> {
    entries.iter().rev().find(|entry| entry.key == key)
}

fn shown_setting(entry: &Entry) -> String {
    let origin = match entry.scope.as_str() {
        "local" => "repository config",
        "included" => "a file the repository config includes",
        scope => &format!("{scope} config"),
    };
    format!("{} ({origin})", entry.key)
}

fn describe(
    remote: &Raw,
    raw: &[Raw],
    entries: &[Entry],
    refs: &[RemoteRef],
    effective: Option<&Vec<String>>,
) -> Remote {
    let name = remote.name.as_str();
    let mut scopes: Vec<String> = Vec::new();
    for entry in entries {
        if remote_key(&entry.key).is_some_and(|(owner, _)| owner == name)
            && !scopes.contains(&entry.scope)
        {
            scopes.push(entry.scope.clone());
        }
    }
    let space = namespace(name);
    let collides_with: Vec<String> = raw
        .iter()
        .filter(|other| other.name != name && collide(remote, other))
        .map(|other| other.name.clone())
        .collect();
    let outside = remote
        .refspecs
        .iter()
        .find(|spec| !stays_inside(spec, &space))
        .map(|spec| format!("its refspec '{spec}' may write outside {space}; change it with Git"));
    let collision = (!collides_with.is_empty()).then(|| {
        format!(
            "its remote-tracking refs ({space}) overlap those of {}, so its refs cannot be told apart; rename or \
             remove one of them with Git",
            collides_with
                .iter()
                .map(|other| format!("'{other}'"))
                .collect::<Vec<_>>()
                .join(", ")
        )
    });
    let elsewhere = (scopes != ["local"]).then(|| {
        format!(
            "it is set outside this repository's own config ({}); change it with Git where it is set",
            scopes.join(", ")
        )
    });
    let several = (remote.urls.len() > 1 || remote.push_urls.len() > 1).then(|| {
        "it has several URLs or push URLs; GitMiro edits one of each, so change them with Git, which keeps the others"
            .to_owned()
    });
    let empty = remote
        .refspecs
        .is_empty()
        .then(|| "it has no fetch refspec, so a fetch would update nothing".to_owned());
    let no_url = remote
        .urls
        .is_empty()
        .then(|| "it has no URL, so Git would read its name as a local path".to_owned());
    // Git runs `git-remote-<vcs>` for it whatever its URL; `GIT_ALLOW_PROTOCOL` would refuse it anyway.
    let helper = entries
        .iter()
        .find(|entry| remote_key(&entry.key) == Some((name, "vcs")))
        .map(|entry| {
            format!(
                "it uses the remote helper '{}' (remote.{name}.vcs); GitMiro fetches over HTTPS, HTTP, SSH or a \
                 local path only",
                entry.value.as_deref().unwrap_or_default()
            )
        });
    let unportable = (!portable(name)).then(|| {
        format!(
            "its name cannot be a folder name on Windows, where {space} is stored, so Git for Windows cannot write \
             its refs; rename it with Git"
        )
    });
    // Git would first download bundles from that address, write `refs/bundles/` and `fetch.bundleCreationToken`
    // (probed on Git 2.51). An empty value turns it off. The address is never shown: it may hold a token.
    let bundle = last(entries, "fetch.bundleuri")
        .filter(|entry| entry.value.as_deref() != Some(""))
        .map(|entry| {
            format!(
                "fetch.bundleURI is set ({} config), so Git would also download bundles from another address and \
                 write refs/bundles/ and fetch.bundleCreationToken, which GitMiro does not support; remove the \
                 setting with Git to fetch here",
                match entry.scope.as_str() {
                    "local" => "repository",
                    "included" => "a file the repository config includes",
                    scope => scope,
                }
            )
        });
    Remote {
        name: name.to_owned(),
        urls: remote.urls.iter().map(|url| redact(url)).collect(),
        push_urls: remote.push_urls.iter().map(|url| redact(url)).collect(),
        effective_urls: effective.map(|urls| urls.iter().map(|url| redact(url)).collect()),
        refspecs: remote.refspecs.clone(),
        refs: refs
            .iter()
            .filter(|reference| reference.refname.starts_with(&space))
            .cloned()
            .collect(),
        collides_with,
        fetch_blocked: bundle
            .or(no_url)
            .or(empty)
            .or(helper)
            .or(unportable)
            .or(outside.clone())
            .or(collision.clone()),
        edit_blocked: elsewhere.clone().or(several),
        remove_blocked: elsewhere.or(outside).or(collision),
        scopes,
    }
}

/// A URL as the page may see it: no user-info (`https://***@host`), and for a `scheme://` URL no query string or
/// fragment (`?***`), where tokens also travel.
pub(crate) fn redact(url: &str) -> String {
    let url = redact_url_credentials(url);
    match url.find("://").and_then(|_| url.find(['?', '#'])) {
        Some(at) => format!("{}***", &url[..=at]),
        None => url,
    }
}

/// `text` with every raw URL in `secrets` replaced by its redacted form, then the user-info, query string and fragment
/// of every other `scheme://` URL in it masked: Git prints the URLs it contacted, after `insteadOf` rewrites and without
/// their user-info, so they need not match a stored value.
pub(crate) fn redact_text(text: &str, secrets: &[String]) -> String {
    let mut secrets: Vec<_> = secrets
        .iter()
        .filter(|secret| redact(secret) != **secret)
        .collect();
    secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    let mut text = text.to_owned();
    for secret in secrets {
        text = text.replace(secret.as_str(), &redact(secret));
    }
    let text = redact_url_credentials(&text);
    // A URL in a message ends at a blank or a quote (Git quotes it with ').
    let mut masked = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(index) = rest.find("://") {
        let (before, after) = rest.split_at(index + 3);
        masked.push_str(before);
        let end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '\'' | '"' | '<' | '>'))
            .unwrap_or(after.len());
        match after[..end].find(['?', '#']) {
            Some(at) => {
                masked.push_str(&after[..=at]);
                masked.push_str("***");
            }
            None => masked.push_str(&after[..end]),
        }
        rest = &after[end..];
    }
    masked.push_str(rest);
    masked
}

/// Every URL the remotes' config names or Git may print for them: stored URLs, their `insteadOf` rewrites, the
/// `url.<base>` settings, and `inputs`.
pub(crate) fn secrets(state: &State, inputs: &[&str]) -> Vec<String> {
    let rewrites = state.entries.iter().filter_map(|entry| {
        let (base, _) = entry.key.strip_prefix("url.")?.rsplit_once('.')?;
        Some([Some(base.to_owned()), entry.value.clone()])
    });
    state
        .raw
        .iter()
        .flat_map(|remote| remote.urls.iter().chain(&remote.push_urls))
        .chain(state.effective.values().flatten())
        .cloned()
        .chain(rewrites.flatten().flatten())
        .chain(inputs.iter().map(|input| (*input).to_owned()))
        .collect()
}

/// Reads the remotes again under the mutation lock and refuses them unless they read as `token`.
fn checked(root: &Path, token: &str) -> Result<State, String> {
    let state = read(root)?;
    if state.remotes.token != token {
        return Err(STALE.to_owned());
    }
    Ok(state)
}

/// The remote named exactly `name`, as stored and as listed.
pub(crate) fn find<'a>(state: &'a State, name: &str) -> Result<(&'a Raw, &'a Remote), String> {
    state
        .raw
        .iter()
        .zip(&state.remotes.remotes)
        .find(|(raw, _)| raw.name == name)
        .ok_or_else(|| format!("There is no remote named '{name}'. Nothing was changed"))
}

/// A fetch or push URL GitMiro may write: the clone rules, and never the masked form of another URL.
fn check_url(url: &str) -> Result<(), String> {
    if url.contains("***") {
        return Err(
            "This is the masked URL GitMiro shows, not a real one: type the full URL. Nothing was changed".to_owned(),
        );
    }
    validate_clone_source(url).map_err(|error| format!("{error}. Nothing was changed"))
}

/// Refuses a name Git would not take, one GitMiro does not create (leading `-`, `/`), and one whose namespace or
/// settings another remote, leftover refs or leftover settings already use (audit 8.3).
fn check_new_name(root: &Path, name: &str, state: &State) -> Result<(), String> {
    let invalid = || {
        Err(format!(
            "'{name}' is not a valid remote name. Nothing was changed"
        ))
    };
    if name.is_empty()
        || name.starts_with('-')
        || name.contains('/')
        || name.chars().any(|c| c.is_control() || c.is_whitespace())
        || !portable(name)
    {
        return invalid();
    }
    // The check `git remote add` makes.
    let probe = format!("refs/remotes/{name}/HEAD");
    let (output, _) = execute(
        git_in(root, &["check-ref-format", &probe]),
        Collect::default(),
    )?;
    if !output.status.success() {
        return invalid();
    }
    let new = Raw {
        name: name.to_owned(),
        urls: Vec::new(),
        push_urls: Vec::new(),
        refspecs: vec![default_refspec(name)],
    };
    for other in &state.raw {
        if other.name.to_lowercase() == name.to_lowercase() {
            return Err(format!(
                "A remote named '{}' already exists. Nothing was changed",
                other.name
            ));
        }
        if collide(&new, other) {
            return Err(format!(
                "The remote-tracking refs of '{name}' ({}) would overlap those of the remote '{}'. Choose another \
                 name. Nothing was changed",
                namespace(name),
                other.name
            ));
        }
    }
    let space = namespace(name).to_lowercase();
    let leftover: Vec<_> = state
        .refs
        .iter()
        .filter(|reference| reference.refname.to_lowercase().starts_with(&space))
        .map(|reference| reference.refname.as_str())
        .collect();
    if !leftover.is_empty() {
        return Err(format!(
            "Remote-tracking refs from an earlier remote are still there ({}): the new remote would take them over. \
             Delete them with Git or choose another name. Nothing was changed",
            leftover.join(", ")
        ));
    }
    let names = |entry: &&Entry| {
        let branch = entry.key.starts_with("branch.")
            && (entry.key.ends_with(".remote") || entry.key.ends_with(".pushremote"));
        (branch || entry.key == "remote.pushdefault") && entry.value.as_deref() == Some(name)
    };
    let naming: Vec<_> = state
        .entries
        .iter()
        .filter(names)
        .map(shown_setting)
        .collect();
    if !naming.is_empty() {
        return Err(format!(
            "Settings already name a remote '{name}' ({}): the new remote would take them over. Remove them with Git \
             or choose another name. Nothing was changed",
            naming.join(", ")
        ));
    }
    Ok(())
}

/// Whether every `/`-separated part of `name` can be a folder name on Windows, where `refs/remotes/<name>/` is stored:
/// none of `<>:"|?*\`, no trailing dot or space, no device name (`nul`, `con.x`, `com1`). Git for Windows refuses
/// to write such refs (`cannot lock ref`), and the same repository may be used on Windows.
fn portable(name: &str) -> bool {
    name.split('/').all(|part| {
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_lowercase();
        let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4
                && (stem.starts_with("com") || stem.starts_with("lpt"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'));
        !part.is_empty()
            && !part.ends_with(['.', ' '])
            && !part
                .chars()
                .any(|c| c.is_control() || r#"<>:"|?*\"#.contains(c))
            && !device
    })
}

fn default_refspec(name: &str) -> String {
    format!("+refs/heads/*:refs/remotes/{name}/*")
}

/// The repository after Git stopped. Unreadable: nothing is claimed, changed or not.
fn read_after(root: &Path, what: &str, error: Option<&str>) -> Result<State, String> {
    fault("remote-read-after")
        .map_err(|error| error.to_string())
        .and_then(|()| read(root))
        .map_err(|read_error| {
            format!(
                "Could not tell whether {what} ({}): the remotes could not be read again: {read_error}. Reload the \
                 remotes and review them before going on",
                error.unwrap_or("Git reported success")
            )
        })
}

/// Runs Git, which may fail, and says why (`point`: a fault injected after Git ran).
fn run(root: &Path, args: &[&str], point: &'static str) -> Option<String> {
    let done =
        branches::run(root, args).and_then(|_| fault(point).map_err(|error| error.to_string()));
    done.err()
}

/// Every entry except `remote.<name>.<variable>` for the given variables (all of them when empty).
fn others<'a>(entries: &'a [Entry], name: &str, variables: &[&str]) -> Vec<&'a Entry> {
    entries
        .iter()
        .filter(|entry| {
            !remote_key(&entry.key).is_some_and(|(owner, variable)| {
                owner == name && (variables.is_empty() || variables.contains(&variable))
            })
        })
        .collect()
}

/// `URL https://***@host/x.git, push URL none, refspec ...` (redacted).
fn shown(remote: &Raw) -> String {
    let list = |values: &[String]| match values {
        [] => "none".to_owned(),
        values => values
            .iter()
            .map(|value| redact(value))
            .collect::<Vec<_>>()
            .join(", "),
    };
    format!(
        "URL {}, push URL {}, refspec {}",
        list(&remote.urls),
        list(&remote.push_urls),
        list(&remote.refspecs)
    )
}

/// Checks what an add or edit reached: `expected`, with every other setting and ref as before.
fn reached(
    before: &State,
    now: &State,
    expected: &Raw,
    variables: &[&str],
    error: Option<String>,
    (action, done): (&str, &str),
) -> Result<Remotes, String> {
    let name = expected.name.as_str();
    let remote = now.raw.iter().find(|remote| remote.name == name);
    let untouched = others(&now.entries, name, variables)
        == others(&before.entries, name, variables)
        && now.refs == before.refs;
    if remote == Some(expected) && untouched {
        return match error {
            None => Ok(now.remotes.clone()),
            Some(error) => Err(format!(
                "The remote '{name}' was {done}, but Git reported an error afterwards: {error}"
            )),
        };
    }
    let error = error.unwrap_or_else(|| "Git reported success".to_owned());
    if now.remotes.token == before.remotes.token {
        return Err(format!(
            "Could not {action} the remote '{name}': {error}. Nothing was changed"
        ));
    }
    let mut message = format!(
        "The remote '{name}' was only partly {done} ({error}): it now {}, instead of {}",
        remote.map_or("does not exist".to_owned(), |remote| format!(
            "has {}",
            shown(remote)
        )),
        shown(expected)
    );
    if !untouched {
        message.push_str("; other remote settings or remote-tracking refs also changed meanwhile");
    }
    message.push_str(". Reload the remotes and review them before going on");
    Err(message)
}

/// Adds the remote `name` with `git remote add` (no fetch, Git's default refspec), and its push URL when one is given
/// and differs from `url`.
pub(crate) fn add(
    root: &Path,
    token: &str,
    name: &str,
    url: &str,
    push_url: Option<&str>,
) -> Result<Remotes, String> {
    let state = checked(root, token)?;
    let secrets = secrets(&state, &[url, push_url.unwrap_or_default()]);
    added(root, &state, name, url, push_url).map_err(|error| redact_text(&error, &secrets))
}

fn added(
    root: &Path,
    state: &State,
    name: &str,
    url: &str,
    push_url: Option<&str>,
) -> Result<Remotes, String> {
    check_new_name(root, name, state)?;
    check_url(url)?;
    let push_url = push_url.filter(|push| *push != url);
    if let Some(push) = push_url {
        check_url(push)?;
    }
    let mut error = run(
        root,
        &["remote", "add", "--", name, url],
        "remote-add-output",
    );
    if let Some(push) = push_url.filter(|_| error.is_none()) {
        error = push_step(root, name, Some(push));
    }
    let now = read_after(
        root,
        &format!("the remote '{name}' was added"),
        error.as_deref(),
    )?;
    let expected = Raw {
        name: name.to_owned(),
        urls: vec![url.to_owned()],
        push_urls: push_url.into_iter().map(str::to_owned).collect(),
        refspecs: vec![default_refspec(name)],
    };
    reached(state, &now, &expected, &[], error, ("add", "added"))
}

/// Sets the push URL of `name`, or removes it (`None`: push uses the URL). Fault point `remote-push`: the step fails
/// before Git runs.
fn push_step(root: &Path, name: &str, push_url: Option<&str>) -> Option<String> {
    if let Err(error) = fault("remote-push") {
        return Some(error.to_string());
    }
    match push_url {
        Some(push) => run(
            root,
            &["remote", "set-url", "--push", "--", name, push],
            "remote-push-output",
        ),
        None => run(
            root,
            &[
                "config",
                "--local",
                "--unset-all",
                &format!("remote.{name}.pushurl"),
            ],
            "remote-push-output",
        ),
    }
}

/// Sets the URL and the push URL of `name` (`push_url` `None`: push uses the URL). A value equal to the redacted form
/// of the stored one keeps the stored one. Refspecs and every other setting are left as they are.
pub(crate) fn update(
    root: &Path,
    token: &str,
    name: &str,
    url: &str,
    push_url: Option<&str>,
) -> Result<Remotes, String> {
    let state = checked(root, token)?;
    let secrets = secrets(&state, &[url, push_url.unwrap_or_default()]);
    updated(root, &state, name, url, push_url).map_err(|error| redact_text(&error, &secrets))
}

/// The stored value when the page sent back its redacted form unchanged.
fn kept<'a>(shown: &str, stored: Option<&'a str>) -> Option<&'a str> {
    stored.filter(|stored| redact(stored) == shown)
}

fn updated(
    root: &Path,
    state: &State,
    name: &str,
    url: &str,
    push_url: Option<&str>,
) -> Result<Remotes, String> {
    let (raw, remote) = find(state, name)?;
    if let Some(reason) = &remote.edit_blocked {
        return Err(format!(
            "'{name}' cannot be edited here: {reason}. Nothing was changed"
        ));
    }
    let current_url = raw.urls.first().map(String::as_str);
    let current_push = raw.push_urls.first().map(String::as_str);
    let new_url = match kept(url, current_url) {
        Some(stored) => stored,
        None => {
            check_url(url)?;
            url
        }
    };
    let new_push = match push_url {
        None => None,
        Some(push) => match kept(push, current_push).or_else(|| kept(push, current_url)) {
            Some(stored) => Some(stored),
            None => {
                check_url(push)?;
                Some(push)
            }
        },
    }
    .filter(|push| *push != new_url);
    let (url_changes, push_changes) = (current_url != Some(new_url), current_push != new_push);
    if !url_changes && !push_changes {
        return Ok(state.remotes.clone());
    }
    let mut error = url_changes
        .then(|| {
            run(
                root,
                &["remote", "set-url", "--", name, new_url],
                "remote-url-output",
            )
        })
        .flatten();
    if push_changes && error.is_none() {
        error = push_step(root, name, new_push);
    }
    let now = read_after(
        root,
        &format!("the remote '{name}' was changed"),
        error.as_deref(),
    )?;
    let expected = Raw {
        name: name.to_owned(),
        urls: vec![new_url.to_owned()],
        push_urls: new_push.into_iter().map(str::to_owned).collect(),
        refspecs: raw.refspecs.clone(),
    };
    reached(
        state,
        &now,
        &expected,
        &["url", "pushurl"],
        error,
        ("change", "changed"),
    )
}

/// Removes the remote `name`, with the refs of its branches and the settings that name it.
pub(crate) fn remove(root: &Path, name: &str) -> Result<(), String> {
    let state = read(root)?;
    let (_, remote) = find(&state, name)?;
    if let Some(reason) = &remote.remove_blocked {
        return Err(format!(
            "'{name}' cannot be removed here: {reason}. Nothing was changed"
        ));
    }
    let removed = branches::run(root, &["remote", "remove", "--", name]);
    removed
        .map(drop)
        .map_err(|error| redact_text(&error, &secrets(&state, &[])))
}

#[cfg(test)]
#[path = "remotes_tests.rs"]
mod tests;
