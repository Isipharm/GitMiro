//! Issue #71: what the log says of a failure, and what it never says. The words come from real commands on throwaway repositories.
use super::{FILE, MAX_BYTES, MAX_CHARS, OLD_FILE, append, described, line, masked, watched};
use crate::{
    GIT_CLONE_STALL_TIMEOUT, HistoryRefs, branches, clone_repository_to,
    clone_tests::{git_without_credential_helpers, local_server},
    history_search,
    recovery::{self, Action, Detail},
    regression_tests::{TempRepo, commit_changes},
    test_dirs::TempDir,
};
use std::{
    cell::RefCell,
    fmt::Display,
    fs,
    path::Path,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

thread_local! {
    /// What `failed` told the log.
    pub(crate) static LOGGED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// Runs `action`, with the lines that it leaves in the log, without their time.
pub(crate) fn logged<T, E: Display>(
    action: impl FnOnce() -> Result<T, E>,
) -> (Result<T, E>, Vec<String>) {
    LOGGED.take();
    let result = watched("Could not", "C:/repo", action);
    (result, LOGGED.take())
}

fn hook(repo: &TempRepo, name: &str, commands: &str) {
    recovery::tests::hook(repo, name, &format!("#!/bin/sh\n{commands}\n"));
}

fn cloned(source: &str, cancel: bool) -> Vec<String> {
    let temp = TempDir::new("issue71");
    logged(|| {
        clone_repository_to(
            git_without_credential_helpers(),
            source,
            &temp.0.join("clone"),
            GIT_CLONE_STALL_TIMEOUT,
            &AtomicBool::new(cancel),
        )
    })
    .1
}

#[test]
fn the_words_of_a_hook_stay_out() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    repo.write("a.txt", "token = hunter2\n");
    repo.git(&["add", "a.txt"]);
    let commit = || commit_changes(&repo.path, "My message", false, None, false);
    // As a hook that looks for secrets, with the line of the file.
    let secret = "echo a.txt: token = hunter2; echo 'fatal secret' >&2; exit 1";
    hook(&repo, "pre-commit", secret);
    let left_out = r#"Could not | "C:/repo" | "" (lines of output left out: 2)"#;
    assert_eq!(logged(commit).1, [left_out]);
    // As one that checks the message.
    hook(&repo, "pre-commit", "exit 0");
    let message = "cat \"$1\"; echo 'error: too long' >&2; exit 1";
    hook(&repo, "commit-msg", message);
    let said = r#"Could not | "C:/repo" | "error: too long" (lines of output left out: 1)"#;
    assert_eq!(logged(commit).1, [said]);
    hook(&repo, "commit-msg", "exit 0");
    assert!(logged(commit).1.is_empty());

    repo.git(&["branch", "other"]);
    let secret = "echo first secret; echo last secret >&2; exit 1";
    hook(&repo, "post-checkout", secret);
    let token = branches::list(&repo.path).unwrap().token;
    let id = repo.text(&["rev-parse", "HEAD"]);
    let switch = || branches::checkout(&repo.path, "refs/heads/other", &id, &token);
    // The third line is the notice of Git: "Switched to branch 'other'".
    let said = "Switched to 'other', but Git reported an error afterwards: …";
    let said = format!(r#"Could not | "C:/repo" | "{said}" (lines of output left out: 3)"#);
    assert_eq!(logged(switch).1, [said]);
}

#[test]
fn no_url_gives_a_secret_away() {
    let refused =
        "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic\r\nContent-Length: 0\r\n\r\n";
    let port = local_server(Some(refused));
    // A token in the place of the name, then a password that Git prints: for it, a path starts at the `/`.
    for secret in ["hunter2@", "me:hunt/er2@"] {
        let url = format!("http://{secret}127.0.0.1:{port}/r.git?token=hunter2");
        let [said] = &cloned(&url, false)[..] else {
            panic!("one line");
        };
        assert!(
            said.contains("fatal: ") && said.contains("http://"),
            "{said}"
        );
        assert!(!said.contains("hunt") && !said.contains("er2"), "{said}");
    }
    for (line, expected) in [
        ("'http://me:hunt@er2@h/r.git'", "'http://***@h/r.git'"),
        ("'http://me:hunt?er2@h/r.git'", "'http://***@?***'"),
        (
            "'https://h/r.git?key=a@b&token=c' x",
            "'https://***@?***' x",
        ),
        ("'https://h/r.git' and 'ssh://u:p@h/r'", "'https://***@h/r'"),
        ("me@h: 'https://h/r.git'", "me@h: 'https://h/r.git'"),
    ] {
        assert_eq!(masked(line), expected);
    }
}

#[test]
fn a_failure_is_one_short_line() {
    let error =
        "Not 'a\u{1b}[31m\u{202e}b'\r\nfatal: \"é\"\nerror: could not apply 123... My message";
    let text = described("Could not", Path::new("C:/dépôt\n2026"), error).unwrap();
    let cause = r#""Not 'a\u{1b}[31m\u{202e}b'\nfatal: \"é\"\nerror: could not apply 123...""#;
    assert_eq!(text, format!(r#"Could not | "C:/dépôt\n2026" | {cause}"#));

    let long = "é\0".repeat(100_000);
    let text = described("Could not", Path::new(&long), &long).unwrap();
    assert!(text.len() < 12 * MAX_CHARS, "{}", text.len());
    // A hook can say a lot.
    let said: String = (0..50_000)
        .map(|id| format!("file {id}\nerror: {id}\n"))
        .collect();
    let started = Instant::now();
    assert_eq!(super::cause(&said, std::slice::from_ref(&said)).1, 50_000);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    let line = line("ERROR", &text);
    assert_eq!(line.lines().count(), 1);
    // 2026-12-25 08:31:07Z ERROR
    let digits = line[..19].chars().filter(char::is_ascii_digit).count();
    assert!(digits == 14 && line[19..].starts_with("Z ERROR Could not"));
}

#[test]
fn what_was_stopped_is_no_failure() {
    assert!(cloned("http://127.0.0.1:1/r.git", true).is_empty());
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    let refs = HistoryRefs {
        tips: vec![repo.text(&["rev-parse", "HEAD"])],
        references: Vec::new(),
        stashes: Vec::new(),
    };
    let stop = AtomicBool::new(true);
    let search = || history_search::search(&repo.path, &refs, "a", None, &stop);
    let (found, log) = logged(search);
    assert!(found.is_err() && log.is_empty());
    let told = |error| described("Could not", Path::new("C:/repo"), error).is_some();
    for stopped in [
        "it was cancelled",
        "libs/a: Cancelled. Nothing was changed",
        "libs/a: it is at the recorded commit, but not 'b' inside it: Cancelled",
        "Cancelled. Nothing was deleted",
    ] {
        assert!(!told(stopped), "{stopped}");
    }
    // What a cancel leaves behind is worth a line.
    for failed in [
        "Cancelled. Remove what is left of it in C:/a",
        "Cancelled, but 'origin' may have deleted it already: fetch to know",
        "fatal: invalid reference: cancelled",
    ] {
        assert!(told(failed), "{failed}");
    }
}

#[test]
fn an_action_that_git_refuses_is_a_failure() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    repo.git(&["checkout", "--quiet", "-b", "other"]);
    repo.commit_file("b.txt", "b\n", "other");
    repo.git(&["checkout", "--quiet", "-"]);
    repo.commit_file("c.txt", "c\n", "main");
    repo.git(&["merge", "--quiet", "--no-commit", "other"]);
    let finish = || {
        let mut pending = None;
        let action = Action::Continue;
        let prepared = recovery::prepare(&repo.path, action, &mut pending).unwrap();
        let token = prepared.token.unwrap_or_default();
        let limit = action.timeout();
        recovery::confirm(&repo.path, action, &token, None, &mut pending, limit)
    };
    let lost = || Detail::NotPutBack {
        message: "a.txt: say \"hunter2\"".to_owned(),
    };
    hook(&repo, "pre-commit", "echo 'say \"hunter2\"'; exit 1");
    let (_, log) = logged(|| {
        let mut outcome = finish();
        outcome.details.push(lost());
        outcome.failure().map_or(Ok(()), Err)
    });
    let why = r#""git merge --continue: Stopped\nHookRejected { hook: \"pre-commit\" }\nGitRefused\na.txt: …""#;
    let said = format!(r#"Could not | "C:/repo" | {why} (lines of output left out: 2)"#);
    assert_eq!(log, [said]);

    hook(&repo, "pre-commit", "exit 0");
    let mut done = finish();
    assert_eq!(done.failure(), None);
    // It went through, but a local file did not come back.
    done.details.push(lost());
    assert!(done.failure().is_some());
}

#[test]
fn the_file_does_not_grow_for_ever() {
    let temp = TempDir::new("issue71");
    let folder = temp.0.join("logs");
    let read = |name| fs::read_to_string(folder.join(name)).unwrap();
    append(&folder, "one\n").unwrap();
    append(&folder, "two\n").unwrap();
    assert_eq!(read(FILE), "one\ntwo\n");

    for (byte, line) in [("x", "three\n"), ("y", "four\n")] {
        let full = byte.repeat(usize::try_from(MAX_BYTES).unwrap());
        fs::write(folder.join(FILE), &full).unwrap();
        append(&folder, line).unwrap();
        assert!(read(FILE) == line && read(OLD_FILE) == full);
    }

    // No folder can be made where there is a file of this name.
    assert!(append(&folder.join(FILE), "five\n").is_err());
}
