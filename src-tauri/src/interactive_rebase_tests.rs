//! Issue #62: the commits are made again in the order and the way chosen, the rest follows a stop, and a refusal changes
//! nothing, on throwaway repositories.
use super::{Step, run, steps};
use crate::branches::{list, tests::refused};
use crate::discard::tests::{files, lists};
use crate::merge::tests::commit;
use crate::operation::{Operation, Rebase, RebaseStop, detect, unmerged};
use crate::recovery::tests::{act, hook, refused_with};
use crate::recovery::{Action, OutcomeKind, RefusalCode};
use crate::regression_tests::{TempRepo, commit_changes};
use serde_json::json;
use std::fs;

const NEW: &str = "#9 new\n\n# Why\nBecause";

/// The commit `start`, then four others: each has a file of its own, and the last two change `f.txt` too.
fn repository() -> TempRepo {
    let repo = TempRepo::new();
    let start = [(".gitignore", "*.log\n"), ("f.txt", "start\n")];
    commit(&repo, &start, "start");
    repo.git(&["tag", "start"]);
    commit(&repo, &[("one.txt", "one\n")], "#1 one\n\nWhy one");
    commit(&repo, &[("two.txt", "two\n")], "two");
    for name in ["three", "four"] {
        let file = format!("{name}.txt");
        commit(&repo, &[(&file, name), ("f.txt", name)], name);
    }
    repo
}

/// The commits after `start` as these lines say: what becomes of a commit, and the start of its message. A new one is `NEW`.
fn plan(repo: &TempRepo, lines: &[(&str, &str)]) -> Vec<Step> {
    let listed = steps(&repo.path, &repo.text(&["rev-parse", "start^{commit}"])).unwrap();
    let step = |(action, message): &(&str, &str)| {
        let step = listed.iter().find(|step| step.message.starts_with(message));
        let step = step.unwrap_or_else(|| panic!("no commit {message}: {listed:?}"));
        let message = if *action == "reword" {
            NEW
        } else {
            &step.message
        };
        // As the page sends it.
        serde_json::from_value(json!({ "id": step.id, "action": action, "message": message }))
            .unwrap()
    };
    lines.iter().map(step).collect()
}

fn rebase(repo: &TempRepo, steps: &[Step], autostash: bool) -> Result<bool, String> {
    let start = repo.text(&["rev-parse", "start^{commit}"]);
    let token = list(&repo.path).unwrap().token;
    run(&repo.path, &start, steps, &token, autostash)
}

/// The messages of the commits after `start`, the oldest first.
fn messages(repo: &TempRepo) -> Vec<String> {
    let log = repo.text(&["log", "--reverse", "--format=%B%x00", "start..HEAD"]);
    let messages = log.split('\0').map(|message| message.trim().to_owned());
    messages.filter(|message| !message.is_empty()).collect()
}

fn stop(repo: &TempRepo) -> Rebase {
    match detect(&repo.path, unmerged(&repo.path).unwrap()) {
        Ok(state) => match state.operation {
            Operation::Rebase(rebase) => rebase,
            other => panic!("no rebase in progress: {other:?}"),
        },
        Err(error) => panic!("{error}"),
    }
}

#[test]
fn makes_the_commits_again_as_chosen() {
    let repo = repository();
    repo.git(&["branch", "other", "HEAD~2"]);
    repo.git(&[
        "commit",
        "--quiet",
        "--amend",
        "--no-edit",
        "--author=Someone <someone@example.invalid>",
        "--date=@1700000000 +0230",
    ]);
    // The settings of the user say otherwise.
    for (key, value) in [
        ("rebase.missingCommitsCheck", "error"),
        ("rebase.autoSquash", "true"),
        ("rebase.updateRefs", "true"),
        ("rebase.abbreviateCommands", "true"),
        ("sequence.editor", "false"),
        ("core.editor", "false"),
    ] {
        repo.git(&["config", key, value]);
    }
    let listed = steps(&repo.path, &repo.text(&["rev-parse", "start^{commit}"])).unwrap();
    let shown = serde_json::to_value(&listed[0]).unwrap();
    let id = repo.text(&["rev-parse", "HEAD~3"]);
    assert_eq!(
        shown,
        json!({ "id": id, "action": "pick", "message": "#1 one\n\nWhy one\n" })
    );
    let messages_of = listed.iter().map(|step| step.message.trim());
    assert_eq!(
        messages_of.collect::<Vec<_>>(),
        ["#1 one\n\nWhy one", "two", "three", "four"]
    );

    // Nothing to do, then the first commits stay as they are.
    let head = || repo.text(&["rev-parse", "HEAD"]);
    let before = head();
    assert_eq!(rebase(&repo, &listed, false), Ok(false));
    assert_eq!(head(), before);
    let lines = [
        ("pick", "#1 one"),
        ("pick", "two"),
        ("pick", "three"),
        ("reword", "four"),
    ];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(repo.text(&["rev-parse", "HEAD~3"]), id);
    assert_eq!(messages(&repo), ["#1 one\n\nWhy one", "two", "three", NEW]);
    assert_eq!(files(&repo)["four.txt"], "four");
    let author = repo.text(&["log", "-1", "--format=%an <%ae> %ad", "--date=raw"]);
    assert_eq!(author, "Someone <someone@example.invalid> 1700000000 +0230");

    // Another order, a squash and a fixup.
    let lines = [
        ("pick", "two"),
        ("squash", "#1 one"),
        ("drop", "#9 new"),
        ("fixup", "three"),
    ];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(messages(&repo), ["two\n\n#1 one\n\nWhy one"]);
    let left = [".gitignore", "f.txt", "one.txt", "three.txt", "two.txt"];
    assert!(files(&repo).keys().eq(left), "{:?}", files(&repo));
    assert_eq!(repo.text(&["symbolic-ref", "HEAD"]), "refs/heads/main");
    let other = repo.text(&["log", "-1", "--format=%s", "other"]);
    assert_eq!(other, "two", "the other branches stay");

    // Nothing is kept.
    let nothing = plan(&repo, &[("drop", "two")]);
    assert_eq!(rebase(&repo, &nothing, false), Ok(false));
    assert_eq!(head(), repo.text(&["rev-parse", "start^{commit}"]));
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
}

/// Git drops a commit that brings nothing any more, and leaves its own comments in the message of the squash it ends.
#[test]
fn a_commit_that_brings_nothing_stays() {
    let repo = repository();
    for (text, message) in [("x\n", "add"), ("", "remove"), ("x\n", "# add again")] {
        commit(&repo, &[("x.txt", text)], message);
    }
    let mut lines = vec![
        ("pick", "#1 one"),
        ("squash", "add"),
        ("drop", "remove"),
        ("squash", "# add again"),
        ("pick", "two"),
        ("pick", "three"),
        ("pick", "four"),
    ];
    let expected = "#1 one\n\nWhy one\n\nadd\n\n# add again";
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(messages(&repo), [expected, "two", "three", "four"]);

    let repo = repository();
    commit(&repo, &[("f.txt", "three")], "back");
    lines = vec![
        ("pick", "#1 one"),
        ("pick", "two"),
        ("pick", "three"),
        ("drop", "four"),
        ("pick", "back"),
    ];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(messages(&repo)[2..], ["three", "back"]);
}

#[test]
fn the_rest_follows_a_stop() {
    // The commit is changed, under another message, and the next one goes into it.
    let repo = repository();
    let lines = [
        ("edit", "two"),
        ("squash", "#1 one"),
        ("reword", "three"),
        ("pick", "four"),
    ];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    let stopped = stop(&repo);
    assert_eq!(stopped.stop, RebaseStop::Edit);
    // The page shows what is left of the list, which GitMiro writes without the messages.
    let progress = stopped.progress.unwrap();
    assert_eq!(
        (progress.total, progress.done, progress.stopped),
        (4, 0, true)
    );
    let subjects = progress.commits.iter().map(|told| told.subject.as_deref());
    assert_eq!(
        subjects.collect::<Vec<_>>(),
        ["two", "#1 one", "#9 new", "four"].map(Some)
    );
    repo.write("two.txt", "changed\n");
    repo.git(&["add", "."]);
    commit_changes(&repo.path, "#2 changed", true, None, false).unwrap();
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    let squashed = "#2 changed\n\n#1 one\n\nWhy one";
    assert_eq!(messages(&repo), [squashed, NEW, "four"]);
    assert_eq!(files(&repo)["two.txt"], "changed\n");
}

const ONE: &str = "#1 one\n\nWhy one";

/// A rebase as these lines say, stopped at the commit `four`, which conflicts without `three`.
fn stopped(lines: &[(&str, &str)]) -> TempRepo {
    let repo = repository();
    let lines = [&[("drop", "three")], lines].concat();
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    let stop = stop(&repo);
    assert_eq!(stop.stop, RebaseStop::Conflict);
    let message = stop.message.unwrap();
    assert!(!message.contains(['\u{1}', '\t']), "{message}");
    repo
}

fn resolve(repo: &TempRepo) {
    repo.write("f.txt", "resolved");
    repo.git(&["add", "."]);
}

/// Alone, or on its way into another one.
#[test]
fn a_resolved_commit_keeps_its_message() {
    let all = format!("{ONE}\n\nfour\n\ntwo");
    for (lines, expected) in [
        (
            [("reword", "four"), ("pick", "#1 one"), ("pick", "two")],
            &[NEW, ONE, "two"][..],
        ),
        (
            [("pick", "#1 one"), ("squash", "four"), ("squash", "two")],
            &[&all],
        ),
    ] {
        let repo = stopped(&lines);
        resolve(&repo);
        let outcome = act(&repo, Action::Continue);
        assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
        assert_eq!(messages(&repo), expected);
    }
}

#[test]
fn a_commit_left_out_takes_its_message_along() {
    for action in ["pick", "squash"] {
        let repo = stopped(&[("pick", "#1 one"), (action, "four"), ("squash", "two")]);
        let outcome = act(&repo, Action::Skip);
        assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
        assert_eq!(messages(&repo), [format!("{ONE}\n\ntwo")]);
    }

    // The next one would go into `start`.
    let repo = stopped(&[("pick", "four"), ("squash", "two"), ("pick", "#1 one")]);
    let refused = |action| {
        let refusals = refused_with(&repo, action, RefusalCode::NotOffered).refusals;
        assert!(refusals[0].message.contains("none before"), "{refusals:?}");
    };
    refused(Action::Skip);
    // Resolved, and nothing is left of it.
    repo.git(&["checkout", "--quiet", "HEAD", "f.txt"]);
    repo.git(&["rm", "--quiet", "--force", "four.txt"]);
    refused(Action::Continue);
    act(&repo, Action::Abort);
    assert_eq!(repo.text(&["log", "-1", "--format=%s"]), "four");
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
}

/// None of the messages has a line that starts with `#`.
#[test]
fn a_terminal_can_end_it() {
    let repo = repository();
    repo.git(&["tag", "--force", "start", "HEAD~3"]);
    let lines = [("pick", "four"), ("drop", "three"), ("pick", "two")];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    resolve(&repo);
    repo.git(&["-c", "core.editor=true", "rebase", "--continue"]);
    assert_eq!(messages(&repo), ["four", "two"]);
}

#[test]
fn a_hook_checks_a_new_message() {
    let repo = repository();
    let script = "#!/bin/sh\ngrep -q '^#9' \"$1\" || { echo 'no number'; exit 1; }\necho '# checked' >> \"$1\"\n";
    hook(&repo, "commit-msg", script);
    repo.write(".git/COMMIT_EDITMSG", "a draft\n");
    let lines = [
        ("pick", "#1 one"),
        ("pick", "two"),
        ("pick", "three"),
        ("reword", "four"),
    ];
    let mut steps = plan(&repo, &lines);
    steps[3].message = "wip".to_owned();
    let error = refused(&repo, || rebase(&repo, &steps, false).map(drop));
    assert!(error.contains("no number"), "{error}");
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(messages(&repo)[3], format!("{NEW}\n# checked"));
    let draft = fs::read_to_string(repo.path.join(".git/COMMIT_EDITMSG"));
    assert_eq!(draft.unwrap(), "a draft\n");
}

#[test]
fn commits_without_a_message_go_together() {
    let repo = repository();
    repo.git(&["tag", "--force", "start", "HEAD"]);
    for name in ["five", "six"] {
        repo.write(name, name);
        repo.git(&["add", "."]);
        repo.git(&["commit", "--quiet", "--allow-empty-message", "-m", ""]);
    }
    let mut steps = steps(&repo.path, &repo.text(&["rev-parse", "start^{commit}"])).unwrap();
    steps[1].action = super::Action::Squash;
    assert_eq!(rebase(&repo, &steps, false), Ok(false));
    let made = repo.text(&["log", "--format=[%B]", "--name-only", "start..HEAD"]);
    assert_eq!(made, "[]\n\nfive\nsix");
}

#[test]
fn a_refusal_changes_nothing() {
    let repo = repository();
    let shown = plan(
        &repo,
        &[
            ("pick", "#1 one"),
            ("pick", "two"),
            ("pick", "three"),
            ("pick", "four"),
        ],
    );
    let refusal = |steps: &[Step]| refused(&repo, || rebase(&repo, steps, false).map(drop));
    let twice = [&shown[..3], &shown[..1]].concat();
    let mut other = shown.clone();
    other[0].id = repo.text(&["rev-parse", "start^{commit}"]);
    for steps in [&[][..], &shown[1..], &twice, &other] {
        let error = refusal(steps);
        assert!(error.contains("not those shown"), "{error}");
    }
    for action in ["squash", "fixup"] {
        let lines = [
            ("drop", "two"),
            (action, "#1 one"),
            ("pick", "three"),
            ("pick", "four"),
        ];
        let error = refusal(&plan(&repo, &lines));
        assert!(error.contains("none before it"), "{error}");
    }
    let mut empty = shown.clone();
    empty[1].action = super::Action::Reword;
    empty[1].message = " \n".to_owned();
    let error = refusal(&empty);
    assert!(error.contains("It is empty"), "{error}");

    // The commits it would make again need a signature.
    repo.git(&["config", "commit.gpgsign", "yes"]);
    repo.git(&["config", "gpg.program", "no-such-program"]);
    empty[1].message = NEW.to_owned();
    let error = refusal(&empty);
    assert!(error.contains("no-such-program"), "{error}");
    repo.git(&["config", "commit.gpgsign", "false"]);

    let start = repo.text(&["rev-parse", "start^{commit}"]);
    let token = list(&repo.path).unwrap().token;
    repo.write("one.txt", "mine\n");
    let stale = || run(&repo.path, &start, &shown, &token, false).map(drop);
    let error = refused(&repo, stale);
    assert!(error.contains("changed"), "{error}");
    for id in ["--exec=false", "HEAD", &"0".repeat(40)] {
        steps(&repo.path, id).unwrap_err();
    }
}

#[test]
fn local_changes_and_ignored_files_stay() {
    let lines = [
        ("pick", "two"),
        ("pick", "#1 one"),
        ("pick", "three"),
        ("pick", "four"),
    ];
    let repo = repository();
    repo.write("one.txt", "mine\n");
    let steps = plan(&repo, &lines);
    let error = refused(&repo, || rebase(&repo, &steps, false).map(drop));
    assert!(error.contains("cannot rebase"), "{error}");
    assert_eq!(rebase(&repo, &steps, true), Ok(false));
    assert_eq!(files(&repo)["one.txt"], "mine\n");
    assert_eq!(messages(&repo)[..2], ["two", "#1 one\n\nWhy one"]);

    // One of the commits has a file under the name of an ignored one.
    let repo = repository();
    commit(&repo, &[("kept.log", "theirs\n")], "add");
    repo.git(&["rm", "--quiet", "kept.log"]);
    repo.git(&["commit", "--quiet", "-m", "remove"]);
    repo.write("kept.log", "precious\n");
    let lines = [&lines[..], &[("pick", "add"), ("pick", "remove")]].concat();
    let steps = plan(&repo, &lines);
    let error = refused(&repo, || rebase(&repo, &steps, false).map(drop));
    assert!(error.contains("would overwrite kept.log"), "{error}");
}
