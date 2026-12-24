//! Issue #62: the commits are made again in the order and the way chosen, the rest follows a stop, and a refusal changes
//! nothing, on throwaway repositories.
use super::{Step, run, steps};
use crate::branches::{list, tests::refused};
use crate::discard::tests::{files, lists};
use crate::merge::tests::commit;
use crate::operation::{Operation, Rebase, RebaseStop, detect, unmerged};
use crate::recovery::tests::act;
use crate::recovery::{Action, OutcomeKind};
use crate::regression_tests::{TempRepo, commit_changes};
use serde_json::json;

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
        ("edit", "#1 one"),
        ("squash", "two"),
        ("reword", "three"),
        ("pick", "four"),
    ];
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    assert_eq!(stop(&repo).stop, RebaseStop::Edit);
    repo.write("one.txt", "changed\n");
    repo.git(&["add", "."]);
    commit_changes(&repo.path, "one, changed", true, None, false).unwrap();
    let outcome = act(&repo, Action::Continue);
    assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
    assert_eq!(messages(&repo), ["one, changed\n\ntwo", NEW, "four"]);
    assert_eq!(files(&repo)["one.txt"], "changed\n");

    // A commit that goes into another one conflicts.
    let lines = [
        ("pick", "#1 one"),
        ("squash", "four"),
        ("squash", "two"),
        ("drop", "three"),
    ];
    for (action, expected, text) in [
        (
            Action::Continue,
            "#1 one\n\nWhy one\n\nfour\n\ntwo",
            "resolved",
        ),
        (Action::Skip, "#1 one\n\nWhy one\n\nfour\n\ntwo", "start\n"),
    ] {
        let repo = repository();
        assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
        assert_eq!(stop(&repo).stop, RebaseStop::Conflict);
        if action == Action::Continue {
            repo.write("f.txt", "resolved");
            repo.git(&["add", "."]);
        }
        let outcome = act(&repo, action);
        assert_eq!(outcome.kind, OutcomeKind::Completed, "{outcome:?}");
        assert_eq!(messages(&repo), [expected]);
        assert_eq!(files(&repo)["f.txt"], text);
    }

    let repo = repository();
    let before = repo.text(&["rev-parse", "HEAD"]);
    assert_eq!(rebase(&repo, &plan(&repo, &lines), false), Ok(false));
    act(&repo, Action::Abort);
    assert_eq!(repo.text(&["rev-parse", "HEAD"]), before);
    assert_eq!(lists(&repo), [vec![], Vec::<String>::new()]);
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
    assert!(error.contains("is empty"), "{error}");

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
