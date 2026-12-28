//! Issue #66: what the page is told when an editor or a terminal changes a repository, on throwaway ones.
use super::{Message, Repository, Watch, Watched, last_event, refs_marks};
use crate::regression_tests::{TempRepo, git_in, listed};
use crate::test_dirs::TempDir;
use crate::{Collect, execute, repository_status, stage_status_paths};
use std::{
    fs, iter,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{Receiver, channel},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

/// Runs each test with one watch for everything, as on Windows and macOS, and with one for each folder, as on Linux.
macro_rules! both_ways {
    ($($name:ident,)+) => {
        mod one_watch {
            $(#[test] fn $name() { super::$name(false); })+
        }
        mod one_for_each_folder {
            $(#[test] fn $name() { super::$name(true); })+
        }
    };
}

both_ways!(
    files_of_the_working_tree,
    folders_made_after_the_opening,
    git_in_a_terminal,
    a_stash_and_an_operation_in_a_terminal,
    what_does_not_count,
    a_folder_that_only_holds_ignored_files,
    what_git_ignores_can_change,
    the_configuration_can_change_it_too,
    a_linked_worktree,
    a_submodule,
    a_nested_repository,
    a_nested_repository_that_nobody_opened,
    what_the_app_does_is_covered_by_the_status_it_reads,
    the_watch_ends_with_the_folder_or_the_page,
);

/// What a page that opened the repository hears.
struct Page {
    told: Receiver<Option<u64>>,
    _watch: Watch,
}

impl Page {
    fn open(root: &Path, by_folder: bool) -> Self {
        let (tell, told) = channel();
        let tell = move |number| tell.send(number).unwrap_or(());
        let watch = Watch::start(root, by_folder, tell).unwrap();
        // For what changed while the repository was being read.
        assert!(told.recv().unwrap().is_some());
        Self {
            told,
            _watch: watch,
        }
    }

    /// Requires the page to be told of `change`. A generous limit: a busy machine takes seconds to start Git.
    fn hears(&self, what: &str, change: impl FnOnce()) {
        let before = last_event();
        change();
        // The change before this one may have been told in two parts: they do not count.
        let mut told = iter::from_fn(|| self.told.recv_timeout(Duration::from_secs(60)).ok());
        let told = told.find(|told| told.is_none_or(|number| number > before));
        assert!(matches!(told, Some(Some(_))), "{what}: {told:?}");
    }

    /// Requires the page to be told nothing after `change`.
    fn hears_nothing(&self, what: &str, change: impl FnOnce()) {
        while self.told.recv_timeout(Duration::from_secs(1)).is_ok() {}
        change();
        let told = self.told.recv_timeout(Duration::from_secs(2));
        assert!(told.is_err(), "{what}: {told:?}");
    }
}

/// Each change on a repository that the page has just opened.
fn hears_each(root: &Path, by_folder: bool, changes: &[(&str, &dyn Fn())]) {
    for (what, change) in changes {
        Page::open(root, by_folder).hears(what, change);
    }
}

/// All the changes in a row, then one that counts: the page did listen.
fn hears_none(root: &Path, by_folder: bool, changes: &[(&str, &dyn Fn())]) {
    let page = Page::open(root, by_folder);
    let mut done = Vec::new();
    for (what, change) in changes {
        change();
        done.push((last_event(), what));
    }
    page.hears_nothing(&format!("{done:?}"), || {});
    page.hears("a new file", || {
        fs::write(root.join("new.txt"), fresh()).unwrap();
    });
}

/// `src/a.txt` and `src/b.txt` committed, `target/` and `*.log` ignored but for a tracked file of `target/`.
fn repository() -> TempRepo {
    let repo = TempRepo::new();
    repo.write(".gitignore", "target/\n*.log\n");
    repo.write("src/a.txt", "a\n");
    repo.write("src/b.txt", "b\n");
    repo.write("target/keep.txt", "keep\n");
    repo.git(&["add", "--force", "."]);
    repo.git(&["commit", "--quiet", "-m", "one"]);
    repo.write("target/debug/deps/x.o", "x\n");
    repo.write("src/old.log", "x\n");
    repo
}

/// A text that was never written before: each write is a change.
fn fresh() -> String {
    static WRITTEN: AtomicU64 = AtomicU64::new(0);
    format!("{}\n", WRITTEN.fetch_add(1, Ordering::Relaxed))
}

fn files_of_the_working_tree(by_folder: bool) {
    let repo = repository();
    let path = |name: &str| repo.path.join(name);
    hears_each(
        &repo.path,
        by_folder,
        &[
            ("an edit", &|| repo.write("src/a.txt", &fresh())),
            ("a new file", &|| repo.write("src/new.txt", &fresh())),
            ("a renamed file", &|| {
                fs::rename(path("src/new.txt"), path("src/other.txt")).unwrap();
            }),
            ("a removed file", &|| {
                fs::remove_file(path("src/other.txt")).unwrap();
            }),
            ("a new folder", &|| {
                repo.write("lib/deep/c.txt", "c\n");
            }),
            ("a renamed folder", &|| {
                fs::rename(path("lib/deep"), path("lib/moved")).unwrap();
            }),
            ("a removed folder", &|| {
                fs::remove_dir_all(path("lib")).unwrap();
            }),
            ("a tracked file of an ignored folder", &|| {
                repo.write("target/keep.txt", &fresh());
            }),
        ],
    );
}

fn folders_made_after_the_opening(by_folder: bool) {
    let repo = repository();
    let elsewhere = TempDir::new("elsewhere");
    fs::create_dir_all(elsewhere.0.join("moved/in")).unwrap();
    fs::write(elsewhere.0.join("moved/in/m.txt"), "m\n").unwrap();
    let page = Page::open(&repo.path, by_folder);
    page.hears("a folder", || repo.write("lib/deep/c.txt", &fresh()));
    page.hears("then a file in it", || {
        repo.write("lib/deep/c.txt", &fresh())
    });
    page.hears("a folder with files, all at once", || {
        fs::rename(elsewhere.0.join("moved"), repo.path.join("moved")).unwrap();
    });
    page.hears("then a file in it", || {
        repo.write("moved/in/m.txt", &fresh())
    });
    page.hears_nothing("an ignored folder in it", || {
        repo.write("moved/in/target/y.o", "y\n");
    });
    page.hears("two folders at once", || {
        repo.write("one/target/y.o", &fresh());
        repo.write("two/t.txt", &fresh());
    });
    page.hears("then a file in the second", || {
        repo.write("two/t.txt", &fresh())
    });
    page.hears_nothing("then an ignored one in the first", || {
        repo.write("one/target/y.o", &fresh());
    });
    // Windows renames no folder that holds watched ones: there is a single watch there.
    if by_folder && cfg!(windows) {
        return;
    }
    page.hears("a renamed folder", || {
        fs::rename(repo.path.join("moved"), repo.path.join("again")).unwrap();
    });
    page.hears("then a file in it", || {
        repo.write("again/in/m.txt", &fresh())
    });
    page.hears_nothing("then an ignored one", || {
        repo.write("again/in/target/y.o", &fresh());
    });
}

fn git_in_a_terminal(by_folder: bool) {
    let repo = repository();
    let origin = TempRepo::new();
    origin.commit_file("o.txt", "o\n", "origin");
    let url = origin.path.to_str().unwrap();
    let git = |args: &[&str]| {
        repo.git(args);
    };
    let edit = || repo.write("src/a.txt", &fresh());
    hears_each(
        &repo.path,
        by_folder,
        &[
            ("an edit", &edit),
            ("add", &|| git(&["add", "."])),
            ("commit", &|| git(&["commit", "--quiet", "-m", "two"])),
            ("branch", &|| git(&["branch", "topic/deep"])),
            ("checkout", &|| git(&["checkout", "--quiet", "topic/deep"])),
            ("back, detached", &|| {
                git(&["checkout", "--quiet", "--detach", "main"]);
            }),
            ("back on the branch", &|| {
                git(&["checkout", "--quiet", "main"]);
            }),
            ("branch deleted", &|| git(&["branch", "-D", "topic/deep"])),
            ("tag", &|| git(&["tag", "v1"])),
            ("references packed", &|| git(&["pack-refs", "--all"])),
            ("tag deleted", &|| git(&["tag", "-d", "v1"])),
            ("a remote", &|| git(&["remote", "add", "origin", url])),
            ("fetch", &|| git(&["fetch", "--quiet", "origin"])),
            ("remote removed", &|| git(&["remote", "remove", "origin"])),
            ("commit undone", &|| {
                git(&["reset", "--quiet", "--soft", "HEAD~"])
            }),
        ],
    );
}

fn a_stash_and_an_operation_in_a_terminal(by_folder: bool) {
    let repo = repository();
    let git = |args: &[&str]| {
        repo.git(args);
    };
    let stash = || {
        repo.write("src/a.txt", &fresh());
        git(&["stash", "--quiet"]);
    };
    git(&["checkout", "--quiet", "-b", "topic"]);
    repo.commit_file("src/b.txt", "topic\n", "topic");
    git(&["checkout", "--quiet", "main"]);
    repo.commit_file("src/b.txt", "main\n", "main");
    let conflict = |args: &[&str]| assert!(!repo.run(args).status.success());
    hears_each(
        &repo.path,
        by_folder,
        &[
            ("stash", &stash),
            ("another stash", &stash),
            // The last one stays: the reference does not move, only its log does.
            ("the first stash dropped", &|| {
                git(&["stash", "drop", "--quiet", "stash@{1}"]);
            }),
            ("the last stash dropped", &|| {
                git(&["stash", "drop", "--quiet"]);
            }),
            ("a merge that stops", &|| conflict(&["merge", "topic"])),
            ("the merge aborted", &|| git(&["merge", "--abort"])),
            ("a rebase that stops", &|| conflict(&["rebase", "topic"])),
            ("a rebase that goes on", &|| {
                repo.write("src/b.txt", "both\n");
                git(&["add", "src/b.txt"]);
                git(&["-c", "core.editor=true", "rebase", "--continue"]);
            }),
            ("back", &|| {
                git(&["reset", "--quiet", "--hard", "ORIG_HEAD"]);
            }),
        ],
    );
}

fn what_does_not_count(by_folder: bool) {
    let repo = repository();
    let path = |name: &str| repo.path.join(name);
    // Old enough for Git to trust their dates. Else a status in a terminal also updates the index, which counts.
    let old = SystemTime::now() - Duration::from_secs(60);
    for name in [".gitignore", "src/a.txt", "src/b.txt", "target/keep.txt"] {
        let file = fs::File::options().write(true).open(path(name));
        file.unwrap().set_modified(old).unwrap();
    }
    repo.git(&["status"]);
    hears_none(
        &repo.path,
        by_folder,
        &[
            ("a build", &|| {
                for number in 0..500 {
                    repo.write(&format!("target/debug/{number}/x.o"), &fresh());
                }
                fs::remove_dir_all(path("target/debug/1")).unwrap();
            }),
            ("a log", &|| repo.write("src/x.log", &fresh())),
            ("a removed log", &|| {
                fs::remove_file(path("src/old.log")).unwrap();
            }),
            ("the temporary file of a save", &|| {
                repo.write("src/a.txt.tmp", "a\n");
                fs::remove_file(path("src/a.txt.tmp")).unwrap();
            }),
            ("a draft", &|| {
                crate::write_commit_message(&repo.path, &fresh()).unwrap();
            }),
            ("what a fetch without news writes", &|| {
                repo.write(".git/FETCH_HEAD", &fresh());
            }),
            ("objects", &|| {
                repo.git(&["hash-object", "-w", "src/a.txt"]);
                repo.write(".git/objects/info/x", &fresh());
            }),
            ("a status that takes the lock", &|| {
                repo.git(&["status"]);
            }),
            ("the reads of the app", &|| {
                repository_status(&repo.path).unwrap();
                crate::repository_summary(&repo.path).unwrap();
            }),
        ],
    );
}

/// Git lists such a folder with the ignored ones, once there are too many files to ask about each of them.
fn a_folder_that_only_holds_ignored_files(by_folder: bool) {
    let repo = repository();
    repo.write("logs/old/x.log", "x\n");
    let page = Page::open(&repo.path, by_folder);
    page.hears_nothing("many logs", || {
        for number in 0..50 {
            repo.write(&format!("logs/{number}.log"), &fresh());
        }
    });
    page.hears("a file beside them", || {
        repo.write("logs/old/x.txt", &fresh());
    });
}

fn what_git_ignores_can_change(by_folder: bool) {
    let repo = repository();
    let ignored = || repo.write("target/debug/deps/x.o", &fresh());
    let page = Page::open(&repo.path, by_folder);
    page.hears_nothing("ignored", ignored);
    page.hears("a rule less", || repo.write(".gitignore", "*.log\n"));
    page.hears("no longer ignored", ignored);
    page.hears("another rule", || {
        repo.write(".git/info/exclude", "target/\n")
    });
    page.hears_nothing("ignored again", ignored);
    page.hears("a file of it staged all the same", || {
        repo.git(&["add", "--force", "target/debug/deps/x.o"]);
    });
    page.hears("it is tracked", ignored);
}

/// `core.excludesFile` is a file like another: only the configuration that names it is watched.
fn the_configuration_can_change_it_too(by_folder: bool) {
    let repo = repository();
    let text = || repo.write("src/a.tmp", &fresh());
    repo.write(".git/rules", "*.tmp\n");
    let rules = repo.path.join(".git/rules");
    let page = Page::open(&repo.path, by_folder);
    page.hears("not ignored", text);
    page.hears("a configuration", || {
        repo.git(&["config", "core.excludesFile", rules.to_str().unwrap()]);
    });
    page.hears_nothing("ignored by it", text);
}

fn a_linked_worktree(by_folder: bool) {
    let repo = repository();
    let dir = TempDir::new("worktree");
    let linked = dir.0.join("linked");
    repo.git(&["worktree", "add", "--quiet", linked.to_str().unwrap()]);
    let here = |args: &[&str]| {
        git_in(&linked, args);
    };
    hears_each(
        &linked,
        by_folder,
        &[
            ("an edit", &|| {
                fs::write(linked.join("src/a.txt"), fresh()).unwrap();
            }),
            ("staged", &|| here(&["add", "."])),
            ("committed", &|| here(&["commit", "--quiet", "-m", "here"])),
            ("a branch made in the other one", &|| {
                repo.git(&["branch", "--force", "there"]);
                repo.git(&["branch", "-D", "there"]);
            }),
        ],
    );
    hears_none(
        &linked,
        by_folder,
        &[
            ("staged in the other one", &|| {
                repo.write("src/a.txt", &fresh());
                repo.git(&["add", "."]);
            }),
            ("an edit in the other one", &|| {
                repo.write("src/b.txt", &fresh());
            }),
        ],
    );
}

fn a_submodule(by_folder: bool) {
    let repo = repository();
    let library = TempRepo::new();
    library.write(".gitignore", "*.tmp\n");
    library.write("l.txt", "l\n");
    library.git(&["add", "."]);
    library.git(&["commit", "--quiet", "-m", "library"]);
    let url = library.path.to_str().unwrap();
    let allow = "protocol.file.allow=always";
    // A name with a `/`, as Git makes it from the path.
    repo.git(&["-c", allow, "submodule", "--quiet", "add", url, "libs/sub"]);
    repo.git(&["commit", "--quiet", "-m", "submodule"]);
    let sub = repo.path.join("libs/sub");
    let write = |name: &str| fs::write(sub.join(name), fresh()).unwrap();
    let identity = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
    let commit = || {
        write("l.txt");
        let args = ["commit", "--quiet", "--allow-empty", "-am", "sub"];
        git_in(&sub, &[&identity[..], &args].concat());
    };
    // From the repository that holds it, then opened itself: its Git folder is in the one of the other.
    for root in [&repo.path, &sub] {
        hears_each(
            root,
            by_folder,
            &[
                ("an edit in it", &|| write("l.txt")),
                ("a commit in it", &commit),
            ],
        );
        hears_none(
            root,
            by_folder,
            &[("a file it ignores", &|| write("l.tmp"))],
        );
    }
}

fn a_nested_repository(by_folder: bool) {
    let repo = repository();
    // In an ignored folder: whatever it holds is ignored as well.
    let nested = repo.path.join("target/nested");
    fs::create_dir_all(&nested).unwrap();
    git_in(&nested, &["init", "--quiet"]);
    hears_none(
        &repo.path,
        by_folder,
        &[("in an ignored folder", &|| {
            fs::write(nested.join("n.txt"), fresh()).unwrap();
            git_in(&nested, &["add", "."]);
        })],
    );
}

/// It may come from an archive: asking what it ignores must not run the program that it names, here to fetch the `.gitignore`
/// that it lacks.
fn a_nested_repository_that_nobody_opened(by_folder: bool) {
    let repo = repository();
    let nested = repo.path.join("nested");
    fs::create_dir(&nested).unwrap();
    let missing = format!("100644,{},.gitignore", "1".repeat(40));
    for args in [
        &["init", "--quiet"][..],
        &["update-index", "--add", "--cacheinfo", &missing],
        &["update-index", "--skip-worktree", ".gitignore"],
        &["config", "remote.origin.promisor", "true"],
        &["config", "remote.origin.url", "ssh://nowhere.invalid/x"],
        &["config", "core.sshCommand", "echo ran > ran.txt; false"],
    ] {
        git_in(&nested, args);
    }
    let ran = nested.join("ran.txt");
    let _ = execute(
        crate::git_in(&nested, &["check-ignore", "x.txt"]),
        Collect::default(),
    );
    assert!(ran.exists(), "this repository is no trap");
    fs::remove_file(&ran).unwrap();
    hears_each(
        &repo.path,
        by_folder,
        &[("a file in it", &|| {
            fs::write(nested.join("x.txt"), fresh()).unwrap()
        })],
    );
    assert!(!ran.exists(), "its program ran");
}

fn what_the_app_does_is_covered_by_the_status_it_reads(by_folder: bool) {
    let repo = repository();
    let page = Page::open(&repo.path, by_folder);
    // A busy system can be late to say what was written, which costs the page one more read: one try out of a few is enough.
    let covered = (0..5).any(|_| {
        repo.write("src/a.txt", &fresh());
        let status = stage_status_paths(&repo.path, &listed(&["src/a.txt"])).unwrap();
        assert_eq!(status.staged.len(), 1);
        let mut told = iter::from_fn(|| page.told.recv_timeout(Duration::from_secs(2)).ok());
        told.all(|number| number <= Some(status.seen))
    });
    assert!(covered);
    // A change that comes after the read is not.
    page.hears("an edit", || repo.write("src/a.txt", &fresh()));
}

/// On Linux, where each folder is watched for itself.
#[cfg(unix)]
#[test]
fn links_and_closed_folders() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let repo = repository();
    let elsewhere = TempDir::new("elsewhere");
    let closed = repo.path.join("closed");
    fs::create_dir(&closed).unwrap();
    fs::set_permissions(&closed, PermissionsExt::from_mode(0o000)).unwrap();
    let page = Page::open(&repo.path, true);
    page.hears("a link to a folder", || {
        symlink(&elsewhere.0, repo.path.join("link")).unwrap();
    });
    page.hears_nothing("a file behind it", || {
        fs::write(elsewhere.0.join("x.txt"), "x\n").unwrap();
    });
    page.hears("an edit", || repo.write("src/a.txt", &fresh()));
}

#[test]
fn a_long_command_is_told_once_done_and_a_burst_few_times() {
    let repo = repository();
    let index = repo.path.join(".git/index");
    let lock = repo.path.join(".git/index.lock");
    fs::copy(&index, &lock).unwrap();
    let page = Page::open(&repo.path, false);
    page.hears("the end of a lock that the page may show", || {
        fs::remove_file(&lock).unwrap();
    });

    fs::copy(&index, &lock).unwrap();
    page.hears_nothing("the files of a checkout", || {
        for number in 0..200 {
            repo.write(&format!("src/{number}.txt"), "new\n");
        }
    });
    page.hears("the end of the checkout", || {
        fs::rename(&lock, &index).unwrap();
    });
    drop(page);

    // Something new all the time for twelve seconds: a few quick ones, then one every five seconds.
    let page = Page::open(&repo.path, false);
    let start = Instant::now();
    let mut number = 0;
    while start.elapsed() < Duration::from_secs(12) {
        number += 1;
        repo.write(&format!("src/burst/{number}.txt"), "new\n");
        thread::sleep(Duration::from_millis(5));
    }
    let told = page.told.try_iter().count();
    assert!((3..=9).contains(&told), "told {told} times");
}

fn the_watch_ends_with_the_folder_or_the_page(by_folder: bool) {
    let repo = repository();
    let dir = TempDir::new("gone");
    let root = dir.0.join("repository");
    let copy = root.to_str().unwrap();
    repo.git(&["clone", "--quiet", "--no-hardlinks", ".", copy]);

    // What is in it can be renamed and removed, and so can the folder itself.
    let page = Page::open(&root, by_folder);
    page.hears("a removed folder", || {
        fs::remove_dir_all(root.join("src")).unwrap();
    });
    fs::remove_dir_all(&root).unwrap();
    let end = page.told.iter().find(Option::is_none);
    assert_eq!(end, Some(None));
    assert!(page.told.recv().is_err(), "the watch goes on");
    assert!(Watch::start(&root, by_folder, |_| {}).is_err());

    let Page { told, _watch } = Page::open(&repo.path, by_folder);
    drop(_watch);
    assert!(told.recv().is_err(), "it goes on without its page");
}

/// Where each folder has its watch, that of a removed one can end with an error. That of a folder which is still there tells nothing
/// more of it.
#[test]
fn an_error_ends_the_watch_unless_its_folder_is_gone() {
    let repo = repository();
    let told_after = |folder: Option<&str>| {
        let repository = Repository::find(&repo.path).unwrap();
        let paths = folder.map(|folder| repository.root.join(folder));
        let error = notify::Error::generic("Access is denied").set_paths(Vec::from_iter(paths));
        let watched = Watched {
            watcher: notify::recommended_watcher(|_| {}).unwrap(),
            by_folder: true,
            repository,
        };
        let (sender, messages) = channel();
        sender.send(Message::Event(1, Err(error))).unwrap();
        sender.send(Message::Stop).unwrap();
        let (tell, told) = channel();
        watched.follow(&messages, move |number| tell.send(number).unwrap());
        told.iter().collect::<Vec<_>>()
    };
    for folder in [None, Some(""), Some(".git"), Some("src")] {
        assert_eq!(told_after(folder), [None], "{folder:?}");
    }
    assert_eq!(told_after(Some("removed")), []);
}

/// Not a check: prints how long the watch of a large repository takes to start, for issue #66. Run alone with
/// `GITMIRO_BIG=<repository> cargo test watch::tests::time_to_start -- --ignored --exact --nocapture`.
#[test]
#[ignore]
fn time_to_start() {
    let root = std::env::var_os("GITMIRO_BIG").expect("GITMIRO_BIG=<repository>");
    for by_folder in [false, true] {
        let start = Instant::now();
        let _watch = Watch::start(Path::new(&root), by_folder, |_| {}).unwrap();
        let took = start.elapsed().as_millis();
        eprintln!("one watch for each folder: {by_folder}, started in {took} ms");
    }
}

#[test]
fn the_marks_of_the_references() {
    let repo = repository();
    let dir = TempDir::new("mark");
    let linked = dir.0.join("linked");
    let linked = linked.to_str().unwrap();
    let marks = || refs_marks(&repo.path);
    let git = |args: &[&str]| {
        repo.git(args);
    };
    let stash = || {
        repo.write("src/a.txt", &fresh());
        git(&["stash", "--quiet"]);
    };
    // With whether the list of the remotes is to be read again too.
    let changes: [(&str, bool, &dyn Fn()); 13] = [
        ("commit", false, &|| {
            repo.commit_file("src/a.txt", &fresh(), "two");
        }),
        ("branch", false, &|| git(&["branch", "topic"])),
        ("tag", false, &|| git(&["tag", "v1"])),
        ("stash", false, &stash),
        ("another stash", false, &stash),
        ("the first stash dropped", false, &|| {
            git(&["stash", "drop", "--quiet", "stash@{1}"]);
        }),
        ("remote", true, &|| git(&["remote", "add", "origin", "."])),
        ("fetch", true, &|| git(&["fetch", "--quiet", "origin"])),
        // Git writes the configuration again, whether it named the branch or not.
        ("branch deleted", true, &|| git(&["branch", "-D", "topic"])),
        ("worktree", false, &|| {
            git(&["worktree", "add", "--quiet", "-b", "linked", linked]);
        }),
        ("another branch in it", false, &|| {
            git_in(Path::new(linked), &["checkout", "--quiet", "-b", "other"]);
        }),
        ("a commit in it", false, &|| {
            let identity = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
            let args = ["commit", "--quiet", "--allow-empty", "-m", "x"];
            git_in(Path::new(linked), &[&identity[..], &args].concat());
        }),
        ("the last stash dropped", false, &|| {
            git(&["stash", "drop", "--quiet"]);
        }),
    ];
    let mut before = marks();
    for (what, remotes, change) in changes {
        change();
        let after = marks();
        assert_ne!(after.0, before.0, "{what}");
        assert_eq!(after.1 != before.1, remotes, "{what}, the remotes");
        assert_eq!(after, marks(), "{what}, read again");
        before = after;
    }
    repo.write("src/a.txt", &fresh());
    git(&["add", "."]);
    git(&["fetch", "--quiet", "."]);
    let status = repository_status(&repo.path).unwrap();
    assert_eq!((status.refs, status.remotes), before, "nothing that shows");
}
