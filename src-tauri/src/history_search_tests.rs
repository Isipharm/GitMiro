use super::{MAX_RESULTS, SearchResults, find, read, search};
use crate::{
    Collect, GraphState, HistoryRefs, commit_page, execute_ok, git_in, history_refs,
    history_revisions, regression_tests::TempRepo,
};
use std::{collections::HashSet, path::Path, sync::atomic::AtomicBool};

/// Makes a whole history in one process, from a `git fast-import` stream, then checks `main` out.
pub(crate) fn import(repo: &TempRepo, stream: &str) {
    let options = Collect {
        input: Some(stream.as_bytes()),
        ..Collect::default()
    };
    execute_ok(git_in(&repo.path, &["fast-import", "--quiet"]), options).unwrap();
    repo.git(&["reset", "--quiet", "--hard", "main"]);
}

/// A commit of such a stream, made on the last one of `branch`: `changes` are its lines `M`, `D`, `R`, `from` and `merge`.
pub(crate) fn commit(
    branch: &str,
    date: u32,
    people: [&str; 2],
    message: &str,
    changes: &str,
) -> String {
    let [author, committer] = people;
    let size = message.len();
    format!(
        "commit refs/heads/{branch}\nauthor {author} <a@example.invalid> {date} +0000\n\
         committer {committer} <c@example.invalid> {date} +0000\ndata {size}\n{message}\n{changes}\n"
    )
}

fn refs(repo: &TempRepo) -> HistoryRefs {
    let listed = crate::branches::listed(&repo.path).unwrap();
    let head = repo.text(&["rev-parse", "HEAD"]);
    history_refs(&repo.path, Some(&head), &listed).unwrap()
}

/// The commits of the history found, by the first word of their message.
fn subjects(repo: &TempRepo, refs: &HistoryRefs, found: &SearchResults) -> Vec<String> {
    let page = commit_page(&repo.path, refs, 0, None, GraphState::default()).unwrap();
    let subjects = found.results.iter().map(|found| {
        let shown = page.commits.iter().find(|commit| commit.id == found.id);
        let subject = &shown.unwrap().subject;
        subject.split_whitespace().next().unwrap().to_owned()
    });
    subjects.collect()
}

#[test]
fn finds_the_commits_by_message_author_committer_or_id() {
    let repo = TempRepo::new();
    let mut stream = commit("main", 1000, ["Ada Lovelace", "Builder"], "Base", "");
    stream += &commit(
        "main",
        2000,
        ["Émile Zola", "Builder"],
        "Fix the PRINTER\n\nIt lost its café.\n[x] .* --all\\",
        "",
    );
    stream += &commit(
        "side",
        3000,
        ["Grace", "Grace"],
        "Side printer",
        "from refs/heads/main",
    );
    stream += &commit("main", 4000, ["Grace", "Émile Zola"], "Last", "");
    import(&repo, &stream);
    let refs = refs(&repo);
    let (history, truncated) = read(
        &repo.path,
        &history_revisions(&refs).unwrap(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(!truncated);
    let ids: Vec<_> = history.split('\0').step_by(5).take(4).collect();
    let [last, side, _, base] = ids[..] else {
        panic!("{ids:?}")
    };
    let found = |text: &str, tip: Option<&str>| {
        let found = find(&history, text, tip, &HashSet::new());
        let results = found.results.iter().map(|found| {
            assert_eq!(ids[found.position], found.id);
            ["Last", "Side", "Fix", "Base"][found.position]
        });
        results.collect::<Vec<_>>()
    };

    assert_eq!(found("printer", None), ["Side", "Fix"]);
    assert_eq!(found("CAFÉ", None), ["Fix"]);
    assert_eq!(found("émile", None), ["Last", "Fix"]);
    assert_eq!(found("ada love", None), ["Base"]);
    assert_eq!(found("builder", None), ["Fix", "Base"]);
    assert_eq!(found(&format!(" {} ", &base[..9]), None), ["Base"]);
    // Only of a branch.
    assert_eq!(found("printer", Some(last)), ["Fix"]);
    assert_eq!(found("a", Some(side)), ["Side", "Fix", "Base"]);
    // What is typed is no pattern.
    for text in [".*", "[x]", "--all", "\\"] {
        assert_eq!(found(text, None), ["Fix"], "{text}");
    }
    assert_eq!(found("pr.nter", None), [""; 0]);

    // The whole way, as the page asks for it.
    let search = |text| search(&repo.path, &refs, text, None, &AtomicBool::new(false)).unwrap();
    assert_eq!(subjects(&repo, &refs, &search("printer")), ["Side", "Fix"]);
    assert!(search("  ").results.is_empty());
}

#[test]
fn a_stash_is_one_result_and_hides_what_git_makes_with_it() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "1\n", "Base");
    repo.write("file.txt", "2\n");
    repo.write("new.txt", "new\n");
    repo.git(&[
        "stash",
        "push",
        "--quiet",
        "--include-untracked",
        "-m",
        "Later",
    ]);
    let refs = refs(&repo);
    // "On main: Later", "index on main: …" and "untracked files on main: …", then "Base".
    let found = search(&repo.path, &refs, "a", None, &AtomicBool::new(false)).unwrap();
    assert_eq!(subjects(&repo, &refs, &found), ["On", "Base"]);
    let places: Vec<_> = found.results.iter().map(|found| found.position).collect();
    assert_eq!(places, [0, 3]);
}

#[test]
fn a_result_far_away_is_reached_in_one_reading() {
    let repo = TempRepo::new();
    let count = MAX_RESULTS + 50;
    let stream: String = (0..count)
        .map(|n| {
            commit(
                "main",
                n as u32,
                ["Ada", "Ada"],
                &format!("Commit {n}."),
                "",
            )
        })
        .collect();
    import(&repo, &stream);
    let refs = refs(&repo);
    let go = AtomicBool::new(false);
    let at = |text: &str| {
        let found = search(&repo.path, &refs, text, None, &go).unwrap();
        (
            found.results.len(),
            found.results[0].position,
            found.incomplete,
        )
    };
    assert_eq!(at("commit"), (MAX_RESULTS, 0, true));
    assert_eq!(at("commit 7."), (1, count - 8, false));

    let read = |skip, until| {
        let page = commit_page(&repo.path, &refs, skip, until, GraphState::default()).unwrap();
        (page.commits.len(), page.next_skip, page.has_more_commits)
    };
    assert_eq!(read(0, Some(count - 8)), (count, count, false));
    // Whole pages, so that the next ones start where they always did.
    assert_eq!(read(500, Some(999)), (500, 1000, true));
    assert_eq!(read(500, Some(1000)), (1000, 1500, true));
    assert_eq!(read(500, Some(3)), (500, 1000, true));
    // A place that no history has is no reason to read without a limit.
    assert_eq!(read(0, Some(usize::MAX)), (count, count, false));
}

#[test]
fn a_search_stops_when_nobody_waits_for_it() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "1\n", "Base");
    let stopped = search(
        &repo.path,
        &refs(&repo),
        "base",
        None,
        &AtomicBool::new(true),
    );
    assert_eq!(stopped.unwrap_err(), "This reading was stopped");

    let mut forged = refs(&repo);
    forged.tips.push("--all".to_owned());
    assert!(
        search(
            Path::new("nowhere"),
            &forged,
            "base",
            None,
            &AtomicBool::new(false)
        )
        .is_err()
    );
}
