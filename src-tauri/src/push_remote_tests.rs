//! Issue #61: the tags that go with a pushed branch, and the deletion of a remote branch, on real bare repositories.
use super::*;
use crate::branches::tests::refused;
use serde_json::json;

fn pushed_with_tags(session: &Session, repo: &TempRepo) -> RemoteObservation {
    let request = Request {
        tags: true,
        ..request("refs/heads/main", Mode::Normal)
    };
    let preview = session.preview(repo, request).unwrap();
    session.observe(repo, &preview.preview_token).unwrap()
}

fn confirmed(observed: &RemoteObservation) -> &str {
    match &observed.preparation {
        Preparation::Confirmable {
            confirmation_token, ..
        } => confirmation_token,
        other => panic!("{}", serde_json::to_value(other).unwrap()),
    }
}

fn server_refs(repo: &TempRepo, server: &str) -> String {
    repo.text(&[
        "--git-dir",
        server,
        "for-each-ref",
        "--format=%(refname) %(objectname)",
    ])
}

/// A repository and its server, both with `v1`, then `main` a commit ahead, and tags that the server does not have.
fn with_tags(tmp: &TempDir) -> (TempRepo, String) {
    let repo = TempRepo::new();
    repo.commit_file("file", "one", "one");
    repo.git(&["tag", "v1"]);
    let server = bare(&repo, tmp, "server.git");
    repo.git(&["remote", "add", "origin", &server]);
    repo.git(&["fetch", "--quiet", "origin"]);
    repo.git(&["switch", "--quiet", "-c", "side"]);
    repo.commit_file("side", "side", "side");
    repo.git(&["tag", "of/side"]);
    repo.git(&["switch", "--quiet", "main"]);
    repo.commit_file("file", "two", "two");
    repo.git(&["tag", "-a", "v2", "-m", "Version 2"]);
    (repo, server)
}

#[test]
fn the_tags_that_the_remote_lacks_go_with_the_branch() {
    let tmp = TempDir::new("issue61-tags");
    let (repo, server) = with_tags(&tmp);
    // The remote has another v0.
    repo.git(&["--git-dir", &server, "tag", "v0", "main"]);
    let theirs = repo.text(&["--git-dir", &server, "rev-parse", "v0"]);
    repo.git(&["tag", "v0", "main"]);
    let session = Session::default();
    let observed = pushed_with_tags(&session, &repo);
    assert_eq!(
        serde_json::to_value(&observed.tags).unwrap(),
        json!({ "new": ["of/side", "v2"], "different": ["v0"] })
    );
    let report = session.push(&repo, confirmed(&observed), None).unwrap();
    assert_eq!(report["outcome"], "fast_forwarded");
    assert_eq!(report["tracking"]["state"], "updated");
    assert_eq!(
        report["tags"],
        json!([{ "name": "of/side", "refused": null }, { "name": "v2", "refused": null }])
    );
    let ids = ["main", "of/side", "v0", "v1", "v2"].map(|name| repo.text(&["rev-parse", name]));
    let [main, side, _, v1, v2] = &ids;
    assert_eq!(repo.text(&["cat-file", "-t", v2]), "tag");
    let expected = format!(
        "refs/heads/main {main}\nrefs/tags/of/side {side}\nrefs/tags/v0 {theirs}\nrefs/tags/v1 {v1}\nrefs/tags/v2 {v2}"
    );
    assert_eq!(server_refs(&repo, &server), expected);

    // Then nothing is left to send, and the push says so.
    let observed = pushed_with_tags(&session, &repo);
    assert_eq!(observed.tags.new, Vec::<String>::new());
    let report = session.push(&repo, confirmed(&observed), None).unwrap();
    assert_eq!(report["outcome"], "already_up_to_date");
    assert_eq!(report["tags"], json!([]));
    assert_eq!(server_refs(&repo, &server), expected);
}

#[test]
fn a_refused_tag_does_not_hide_that_the_branch_went() {
    let tmp = TempDir::new("issue61-refused-tag");
    let (repo, server) = with_tags(&tmp);
    // For Windows and macOS, two tags in one file: the server may refuse one of them.
    repo.git(&["tag", "case", "main"]);
    repo.git(&["pack-refs", "--all"]);
    repo.git(&["tag", "CASE", "of/side"]);
    repo.git(&["pack-refs", "--all"]);
    repo.git(&["tag", "same"]);
    // One made during the push changes nothing to it.
    let during = "#!/bin/sh\ngit tag during\n";
    hook(&repo.path.join(".git/hooks/pre-push"), during);
    let session = Session::default();
    let observed = pushed_with_tags(&session, &repo);
    let new = ["CASE", "case", "of/side", "same", "v2"];
    assert_eq!(observed.tags.new, new);
    // Meanwhile, someone else publishes the same tag, and another v2, and the server starts to refuse the tags of the side.
    repo.git(&["push", "--quiet", "--no-verify", "origin", "same"]);
    repo.git(&["--git-dir", &server, "tag", "v2", "main"]);
    let theirs = repo.text(&["--git-dir", &server, "rev-parse", "v2"]);
    let refuse = "#!/bin/sh\ncase $1 in refs/tags/of/*) exit 1;; esac\n";
    hook(&Path::new(&server).join("hooks/update"), refuse);
    let (report, log) = logged(|| session.push(&repo, confirmed(&observed), None));
    let report = report.unwrap();
    assert_eq!(report["outcome"], "fast_forwarded");
    assert!(
        log.len() == 1
            && log[0].contains("| \"'origin' refs/heads/main: tag '")
            && log[0].contains("tag 'of/side': [remote rejected] (hook declined)")
            && log[0].contains("tag 'v2': [rejected] (already exists)"),
        "{log:?}"
    );
    assert_eq!(report["tracking"]["state"], "updated");
    assert_eq!(repo.text(&["tag", "--list", "during"]), "during");
    let mut tags = report["tags"].as_array().unwrap().clone();
    tags.sort_by_key(|tag| tag["name"].to_string());
    let case: Vec<_> = tags
        .extract_if(.., |tag| {
            tag["name"].to_string().to_lowercase() == "\"case\""
        })
        .collect();
    assert_eq!(case.len(), 2, "{case:?}");
    assert!(case.iter().any(|tag| tag["refused"].is_null()), "{case:?}");
    assert_eq!(
        json!(tags),
        json!([
            { "name": "of/side", "refused": "[remote rejected] (hook declined)" },
            { "name": "v2", "refused": "[rejected] (already exists)" },
        ])
    );
    let main = repo.text(&["rev-parse", "main"]);
    let refs = server_refs(&repo, &server);
    assert!(refs.contains(&format!("refs/heads/main {main}")), "{refs}");
    assert!(refs.contains(&format!("refs/tags/v2 {theirs}")), "{refs}");
    assert!(!refs.contains("of/side"), "{refs}");
}

#[test]
fn a_tag_changed_since_the_confirmation_is_not_sent() {
    let tmp = TempDir::new("issue61-moved-tag");
    let (repo, server) = with_tags(&tmp);
    let session = Session::default();
    let observed = pushed_with_tags(&session, &repo);
    let before = server_refs(&repo, &server);
    repo.git(&["tag", "--force", "of/side", "main"]);
    let error = session.push(&repo, confirmed(&observed), None).unwrap_err();
    assert!(matches!(error, Issue::SnapshotStale));
    assert_eq!(server_refs(&repo, &server), before);
}

/// Deletes the branch that this remote-tracking ref follows, as the page showed it.
fn deleted(repo: &TempRepo, refname: &str) -> Result<(), String> {
    let id = repo.text(&["rev-parse", refname]);
    delete(&repo.path, refname, &id, &Session::default().context())
}

/// A repository with `feature/x` and `other`, on its server too, and both fetched.
fn with_remote_branches(tmp: &TempDir) -> (TempRepo, String) {
    let repo = TempRepo::new();
    repo.commit_file("file", "one", "one");
    repo.git(&["branch", "feature/x"]);
    repo.git(&["branch", "other"]);
    let server = bare(&repo, tmp, "server.git");
    repo.git(&["remote", "add", "origin", &server]);
    repo.git(&["fetch", "--quiet", "origin"]);
    (repo, server)
}

#[test]
fn deletes_a_remote_branch_and_the_ref_that_followed_it() {
    let tmp = TempDir::new("issue61-delete");
    let (repo, server) = with_remote_branches(&tmp);
    let id = repo.text(&["rev-parse", "main"]);
    // What a push would do without being asked.
    config(&repo, "remote.origin.push", "+refs/heads/*:refs/heads/*");
    config(&repo, "push.followTags", "true");
    repo.git(&["tag", "-a", "do-not-send", "-m", "tag"]);
    deleted(&repo, "refs/remotes/origin/feature/x").unwrap();
    assert_eq!(
        server_refs(&repo, &server),
        format!("refs/heads/main {id}\nrefs/heads/other {id}")
    );
    let refs = || {
        let names = repo.text(&["for-each-ref", "--format=%(refname:lstrip=1)"]);
        // The fetch of some versions of Git writes it.
        names.replace("remotes/origin/HEAD\n", "")
    };
    let local = "heads/feature/x\nheads/main\nheads/other";
    assert_eq!(
        refs(),
        format!("{local}\nremotes/origin/main\nremotes/origin/other\ntags/do-not-send")
    );

    // Deleted by someone else: only the ref is left to delete.
    repo.git(&["--git-dir", &server, "branch", "--delete", "other"]);
    deleted(&repo, "refs/remotes/origin/other").unwrap();
    assert_eq!(
        refs(),
        format!("{local}\nremotes/origin/main\ntags/do-not-send")
    );
    let error = refused(&repo, || {
        delete(
            &repo.path,
            "refs/remotes/origin/other",
            &id,
            &Session::default().context(),
        )
    });
    assert_eq!(
        error,
        "'origin/other' no longer exists. Nothing was changed"
    );
}

#[test]
fn a_remote_branch_is_only_deleted_as_it_was_shown() {
    let tmp = TempDir::new("issue61-moved");
    let (repo, server) = with_remote_branches(&tmp);
    let other = second_clone(&repo, &tmp, &server);
    repo.git(&["-C", &other, "switch", "--quiet", "other"]);
    repo.git(&[
        "-C",
        &other,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "theirs",
    ]);
    repo.git(&["-C", &other, "push", "--quiet", "origin", "other"]);
    let before = server_refs(&repo, &server);
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/other"));
    assert!(
        error.starts_with("'origin' no longer has it at "),
        "{error}"
    );
    assert!(error.ends_with("Nothing was deleted"), "{error}");

    // The server, then the hook of the repository, refuse.
    repo.git(&[
        "--git-dir",
        &server,
        "config",
        "receive.denyDeletes",
        "true",
    ]);
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/feature/x"));
    assert!(
        error.starts_with("'origin' did not delete it. [remote rejected] (deletion prohibited)"),
        "{error}"
    );
    hook(
        &repo.path.join(".git/hooks/pre-push"),
        "#!/bin/sh\nexit 1\n",
    );
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/feature/x"));
    assert_eq!(error, "The pre-push hook refused it. Nothing was deleted");

    // A local branch, a pointer, a remote that pushes elsewhere, or a ref that two remotes fetch.
    let error = refused(&repo, || deleted(&repo, "refs/heads/other"));
    assert!(error.contains("no longer exists"), "{error}");
    repo.git(&["remote", "set-head", "origin", "main"]);
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/HEAD"));
    assert!(error.contains("is a pointer"), "{error}");
    config(&repo, "remote.origin.pushurl", &other);
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/feature/x"));
    assert!(
        error.starts_with("'origin' does not push where it fetches"),
        "{error}"
    );
    repo.git(&["remote", "add", "twin", &server]);
    config(
        &repo,
        "remote.twin.fetch",
        "+refs/heads/*:refs/remotes/origin/*",
    );
    let error = refused(&repo, || deleted(&repo, "refs/remotes/origin/feature/x"));
    assert!(error.starts_with("2 remotes fetch "), "{error}");
    assert_eq!(server_refs(&repo, &server), before);
}

#[test]
fn a_cancelled_deletion_leaves_the_ref() {
    let tmp = TempDir::new("issue61-cancel");
    let (repo, server) = with_remote_branches(&tmp);
    let id = repo.text(&["rev-parse", "main"]);
    let session = Session::default();
    session.cancel.store(true, Ordering::Relaxed);
    let error = refused(&repo, || {
        let context = session.context();
        delete(&repo.path, "refs/remotes/origin/feature/x", &id, &context)
    });
    assert_eq!(
        error,
        "Cancelled, but 'origin' may have deleted it already: fetch to know"
    );
    drop(server);
}
