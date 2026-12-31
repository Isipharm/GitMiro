//! Issue #69: a submodule is brought, moved and deleted without losing anything that is nowhere else, on throwaway
//! repositories. Git refuses a submodule from a folder of this computer: only the settings of these tests allow it.
use super::{Action, Losses, Submodule, change, list, losses};
use crate::branches::tests::{everything, refused};
use crate::clone_tests::{git_without_credential_helpers, local_server};
use crate::discard::tests::{files, lists};
use crate::fetch::Context;
use crate::network::tests::proxied;
use crate::regression_tests::{TempRepo, git_in};
use crate::reveal::tests::link_outside;
use crate::settings::{self, ProxyType};
use crate::test_dirs::TempDir;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// Its name is another one: `NAME`.
const PATH: &str = "libs/my lib é";
const NAME: &str = "odd/name";
const NO_COMMIT: &str = "1111111111111111111111111111111111111111";

fn git() -> Command {
    let mut command = git_without_credential_helpers();
    command.args(["-c", "protocol.file.allow=always"]);
    command
}

fn run_with(
    repo: &TempRepo,
    action: Action,
    git: fn() -> Command,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let mutation = Mutex::new(());
    let context = Context {
        git,
        mutation: &mutation,
        cancel,
        stall: Duration::from_secs(60),
    };
    let result = change(&repo.path, &action, &context);
    assert!(mutation.try_lock().is_ok(), "the lock is released");
    result
}

fn run(repo: &TempRepo, action: Action) -> Result<(), String> {
    run_with(repo, action, git, &AtomicBool::new(false))
}

fn add(repo: &TempRepo, url: &str, folder: &str) -> Result<(), String> {
    let (url, folder) = (url.to_owned(), folder.to_owned());
    run(repo, Action::Add { url, folder })
}

fn update_of(path: &str) -> Action {
    let path = path.as_bytes().to_vec();
    Action::Update { path }
}

fn update(repo: &TempRepo) -> Result<(), String> {
    run(repo, update_of(PATH))
}

/// Deletes the submodule at `path`, once what it loses was shown.
fn delete(repo: &TempRepo, path: &str) -> Result<Losses, String> {
    let path = path.as_bytes().to_vec();
    let losses = losses(&repo.path, &path)?;
    let shown = serde_json::to_value(&losses).unwrap();
    let shown = serde_json::from_value(shown).unwrap();
    run(
        repo,
        Action::Delete {
            path,
            losses: shown,
        },
    )
    .map(|()| losses)
}

fn text(folder: &Path, args: &[&str]) -> String {
    let output = git_in(folder, args).stdout;
    String::from_utf8(output).unwrap().trim().to_owned()
}

fn url(repo: &TempRepo) -> String {
    repo.path.to_str().unwrap().replace('\\', "/")
}

/// Commits in the folder of a submodule, which has no identity of its own.
fn commit(folder: &Path, message: &str) -> String {
    let identity = [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
    ];
    let args = ["commit", "--quiet", "--all", "--allow-empty", "-m", message];
    git_in(folder, &[&identity[..], &args].concat());
    text(folder, &["rev-parse", "HEAD"])
}

/// Commits a submodule, as a terminal adds it.
fn nest(repo: &TempRepo, source: &TempRepo, name: &str, path: &str) {
    let args = ["-c", "protocol.file.allow=always", "submodule", "--quiet"];
    let add = ["add", "--name", name, "--", &url(source), path];
    repo.git(&[&args[..], &add].concat());
    repo.git(&["commit", "--quiet", "-m", "add a submodule"]);
}

/// `lib`, with two commits, is a submodule of `parent`.
struct Fx {
    lib: TempRepo,
    parent: TempRepo,
}

impl Fx {
    fn new() -> Self {
        let lib = TempRepo::new();
        lib.commit_file("a.txt", "one\n", "one");
        lib.commit_file("a.txt", "two\n", "two");
        let parent = TempRepo::new();
        parent.commit_file("p.txt", "p\n", "base");
        nest(&parent, &lib, NAME, PATH);
        Self { lib, parent }
    }

    /// A clone of the parent: the submodule is not here.
    fn clone(&self) -> TempRepo {
        let clone = TempRepo::new();
        clone.git(&["pull", "--quiet", &url(&self.parent), "main"]);
        clone
    }

    fn folder(&self) -> PathBuf {
        self.parent.path.join(PATH)
    }
}

/// The only submodule of a repository.
fn only(repo: &TempRepo) -> Submodule {
    let mut submodules = list(&repo.path).unwrap();
    assert_eq!(submodules.len(), 1);
    submodules.remove(0)
}

/// Records another commit of the submodule, which may not exist.
fn record(repo: &TempRepo, commit: &str) {
    let entry = format!("160000,{commit},{PATH}");
    repo.git(&["update-index", "--cacheinfo", &entry]);
    repo.git(&["commit", "--quiet", "-m", "another commit"]);
}

fn head(folder: &Path) -> String {
    text(folder, &["log", "-1", "--format=%s %D"])
}

#[test]
fn lists_what_the_index_records() {
    let fx = Fx::new();
    let two = fx.lib.text(&["rev-parse", "HEAD"]);
    let expected = Submodule {
        path: PATH.to_owned(),
        path_bytes: PATH.as_bytes().to_vec(),
        name: Some(NAME.to_owned()),
        url: Some(url(&fx.lib)),
        commit: Some(two),
        initialized: true,
    };
    assert_eq!(only(&fx.parent), expected);
    assert_eq!(list(&fx.lib.path), Ok(Vec::new()));

    let clone = fx.clone();
    assert!(!only(&clone).initialized);
    let describe = |field: &str, value: &str| {
        let key = format!("submodule.{field}");
        clone.git(&["config", "--file", ".gitmodules", &key, value]);
        only(&clone)
    };
    let shown = describe("odd/name.url", "https://me:secret@host/lib.git?token=1");
    assert_eq!(shown.url.as_deref(), Some("https://***@host/lib.git?***"));
    // What Git ignores there: it could take this for an option.
    assert_eq!(describe("odd/name.url", "--upload-pack=x").url, None);
    // Names that leave `.git/modules`.
    describe("../../x.path", PATH);
    describe("/x.path", PATH);
    assert_eq!(describe("odd/name.path", "elsewhere").name, None);

    // `.gitmodules` does not list it, or cannot be read.
    fs::remove_file(clone.path.join(".gitmodules")).unwrap();
    assert_eq!(only(&clone).name, None);
    clone.write(".gitmodules", "<<<<<<< HEAD\n");
    assert!(list(&clone.path).unwrap_err().contains("bad config line 1"));
}

#[test]
fn the_status_tells_another_commit_from_changes_inside() {
    let fx = Fx::new();
    let flags = || {
        let status = crate::repository_status(&fx.parent.path).unwrap();
        let entry = &status.unstaged[0];
        (entry.submodule, entry.other_commit, entry.changed_inside)
    };
    // The diff tells as much, and never offers its line to stage.
    let added = || {
        let group = crate::StatusGroup::Unstaged;
        let diff = crate::file_diff(&fx.parent.path, PATH.as_bytes(), group).unwrap();
        assert!(matches!(diff.kind, crate::FileDiffKind::Submodule) && diff.hunks.is_empty());
        let patch = diff.patch.unwrap();
        patch.lines().last().unwrap().to_owned()
    };
    fx.parent.write(&format!("{PATH}/new.txt"), "new\n");
    assert_eq!(flags(), (true, false, true));
    let two = text(&fx.folder(), &["rev-parse", "HEAD"]);
    assert_eq!(added(), format!("+Subproject commit {two}-dirty"));
    let three = commit(&fx.folder(), "three");
    assert_eq!(flags(), (true, true, true));
    assert_eq!(added(), format!("+Subproject commit {three}-dirty"));
    fs::remove_file(fx.folder().join("new.txt")).unwrap();
    assert_eq!(flags(), (true, true, false));
}

#[test]
fn a_file_of_a_submodule_shows_in_the_file_explorer() {
    let shown = crate::reveal::reveal(&Fx::new().folder(), b"a.txt", |_| Ok(true));
    assert_eq!(shown, Ok(crate::reveal::Revealed::Selected));
}

#[test]
fn a_submodule_is_downloaded_with_those_inside_it() {
    let (fx, middle) = (Fx::new(), TempRepo::new());
    middle.commit_file("m.txt", "m\n", "middle");
    nest(&middle, &fx.lib, "deep", "deep");
    nest(&fx.parent, &middle, "middle", "middle");
    let clone = fx.clone();
    run(&clone, update_of("middle")).unwrap();
    assert!(clone.path.join("middle/m.txt").exists());
    assert!(clone.path.join("middle/deep/a.txt").exists());
    assert!(!clone.path.join(PATH).join("a.txt").exists());
    assert_eq!(lists(&clone), [Vec::<String>::new(), vec![]]);

    // One inside it cannot be downloaded: the submodule itself stays, and an update tries again.
    middle.git(&[
        "config",
        "--file",
        ".gitmodules",
        "submodule.deep.url",
        "/nowhere",
    ]);
    middle.git(&["commit", "--quiet", "--all", "-m", "a wrong address"]);
    git_in(&fx.parent.path.join("middle"), &["pull", "--quiet"]);
    fx.parent
        .git(&["commit", "--quiet", "--all", "-m", "newer"]);
    let clone = fx.clone();
    let error = run(&clone, update_of("middle")).unwrap_err();
    let but = "middle: it is at the recorded commit, but not 'deep' inside it: ";
    assert!(error.starts_with(but), "{error}");
    assert!(clone.path.join("middle/m.txt").exists());
    assert_eq!(lists(&clone), [Vec::<String>::new(), vec![]]);
    let folder = clone.path.join("middle");
    let address = ["config", "--file", ".gitmodules", "submodule.deep.url"];
    git_in(&folder, &[&address[..], &[&url(&fx.lib)]].concat());
    run(&clone, update_of("middle")).unwrap();
    let deep = folder.join("deep");
    assert!(head(&deep).starts_with("two HEAD, origin/main"));

    // It is updated too, unless something would be lost.
    commit(&deep, "only here");
    let error = run(&clone, update_of("middle")).unwrap_err();
    assert!(error.contains("inside it: HEAD is detached"), "{error}");
    assert!(!error.contains("Nothing was changed"), "{error}");
    git_in(&deep, &["branch", "kept"]);
    run(&clone, update_of("middle")).unwrap();
    assert!(head(&deep).starts_with("two HEAD, origin/main"));
}

#[test]
fn a_download_that_fails_leaves_nothing() {
    let fx = Fx::new();
    let clone = fx.clone();
    // Without the settings of these tests.
    let never = AtomicBool::new(false);
    let action = || update_of(PATH);
    let error = refused(&clone, || {
        run_with(&clone, action(), git_without_credential_helpers, &never)
    });
    assert!(error.contains("protocol.file.allow"), "{error}");
    assert_eq!(error.matches("not allowed").count(), 1, "{error}");
    assert!(error.ends_with("Nothing was changed"), "{error}");

    // Commands in place of an address, even when the settings of the user allow everything.
    fn trusting() -> Command {
        let mut command = git();
        command.args(["-c", "protocol.allow=always"]);
        command
    }
    let ran = clone.path.join(".git/ran");
    let command = format!("ext::touch {}", ran.to_str().unwrap().replace('\\', "/"));
    let address = |url: &str| {
        clone.git(&[
            "config",
            "--file",
            ".gitmodules",
            "submodule.odd/name.url",
            url,
        ]);
    };
    address(&command);
    let error = refused(&clone, || run_with(&clone, action(), trusting, &never));
    assert!(error.contains("'ext' not allowed"), "{error}");
    assert!(!ran.exists());

    // The server answers nothing: the user cancels.
    address(&format!("http://127.0.0.1:{}/lib.git", local_server(None)));
    let cancel = AtomicBool::new(false);
    let started = Instant::now();
    let error = refused(&clone, || {
        thread::scope(|scope| {
            scope.spawn(|| {
                while !clone.path.join(".git/modules").join(NAME).exists() {
                    assert!(started.elapsed() < Duration::from_secs(60));
                    thread::sleep(Duration::from_millis(20));
                }
                cancel.store(true, Ordering::Relaxed);
            });
            run_with(&clone, action(), git, &cancel)
        })
    });
    assert!(error.contains("Cancelled. Nothing was changed"), "{error}");

    // The Git that the first one starts goes through the proxy of the settings too (issue #70).
    address("http://server.invalid/lib.git");
    let answer = "HTTP/1.1 418 No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    proxied(
        ProxyType::Http,
        "127.0.0.1",
        local_server(Some(answer)),
        None,
    );
    let error = refused(&clone, || update(&clone));
    assert!(error.contains("returned error: 418"), "{error}");
    settings::tests::CURRENT.set(None);
    address(&url(&fx.lib));

    // A commit that its author did not push.
    let good = only(&clone).commit.unwrap();
    record(&clone, NO_COMMIT);
    let error = refused(&clone, || update(&clone));
    assert!(error.contains("never pushed"), "{error}");
    assert!(!clone.path.join(".git/modules").join(NAME).exists());

    record(&clone, &good);
    update(&clone).unwrap();
    assert!(clone.path.join(PATH).join("a.txt").exists());
}

/// Git alone writes over them, as the repository of the submodule is still there.
#[test]
fn what_stands_in_place_of_a_submodule_stays() {
    let fx = Fx::new();
    let folder = fx.folder();
    // A commit that nothing else holds.
    git_in(&folder, &["switch", "--quiet", "--detach"]);
    commit(&folder, "only here");
    fs::remove_dir_all(&folder).unwrap();
    let own = format!("{PATH}/a.txt");
    fx.parent.write(&own, "mine\n");
    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(error.contains("already holds other files"), "{error}");
    let error = refused(&fx.parent, || delete(&fx.parent, PATH).map(drop));
    assert!(error.contains("already holds other files"), "{error}");
    fs::remove_file(fx.parent.path.join(&own)).unwrap();

    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(error.contains("no branch holds"), "{error}");
    let repository = fx.parent.path.join(".git/modules").join(NAME);
    git_in(&repository, &["branch", "kept"]);
    update(&fx.parent).unwrap();
    assert!(folder.join("a.txt").exists());
    assert_eq!(lists(&fx.parent), [Vec::<String>::new(), vec![]]);

    // A link: nothing is written where it leads.
    let outside = TempDir::new("outside");
    let clone = fx.clone();
    clone.git(&["mv", PATH, "link"]);
    fs::remove_dir_all(clone.path.join("link")).unwrap();
    link_outside(&clone, &outside.0);
    let error = run(&clone, update_of("link")).unwrap_err();
    assert!(error.contains("already holds other files"), "{error}");
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
}

/// As `git submodule deinit` leaves it, on a detached HEAD: the parent has since recorded a commit that is not in it.
#[test]
fn a_repository_that_stayed_gets_the_commit_it_does_not_have() {
    let fx = Fx::new();
    let folder = fx.folder();
    git_in(&folder, &["switch", "--quiet", "--detach"]);
    fs::remove_dir_all(&folder).unwrap();
    fx.lib.commit_file("a.txt", "three\n", "three");
    record(&fx.parent, &fx.lib.text(&["rev-parse", "HEAD"]));
    assert_eq!(update(&fx.parent), Ok(()));
    assert!(head(&folder).starts_with("three HEAD, origin/main"));
}

#[test]
fn goes_back_to_the_recorded_commit_unless_something_would_be_lost() {
    let fx = Fx::new();
    let folder = fx.folder();
    let two = fx.lib.text(&["rev-parse", "HEAD"]);
    // Git would run it.
    let ran = fx.parent.path.join(".git/ran");
    let command = format!("!touch {}", ran.to_str().unwrap().replace('\\', "/"));
    let setting = format!("submodule.{NAME}.update");
    fx.parent.git(&["config", &setting, &command]);

    // The recorded commit: the branch stays.
    update(&fx.parent).unwrap();
    assert!(head(&folder).starts_with("two HEAD -> main"));
    // A branch keeps the newer commit; a change that does not collide is carried.
    let three = commit(&folder, "three");
    fs::write(folder.join("new.txt"), "new\n").unwrap();
    update(&fx.parent).unwrap();
    assert!(head(&folder).starts_with("two HEAD, origin/main"));
    assert_eq!(text(&folder, &["rev-parse", "main"]), three);
    assert!(folder.join("new.txt").exists() && !ran.exists());

    // Nothing else holds that one.
    fs::write(folder.join("a.txt"), "four\n").unwrap();
    commit(&folder, "four");
    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(
        error.starts_with(&format!("{PATH}: HEAD is detached")),
        "{error}"
    );
    assert!(head(&folder).starts_with("four HEAD"));
    git_in(&folder, &["switch", "--quiet", "--create", "mine"]);
    // A change of a file that differs there, then an ignored file that is one there.
    fs::write(folder.join("a.txt"), "five\n").unwrap();
    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(error.contains("a.txt"), "{error}");
    git_in(&folder, &["rm", "--quiet", "--force", "a.txt"]);
    commit(&folder, "five");
    fs::write(folder.join("a.txt"), "ignored\n").unwrap();
    fs::write(folder.join(".gitignore"), "a.txt\n").unwrap();
    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(error.contains("a.txt"), "{error}");
    fs::remove_file(folder.join("a.txt")).unwrap();

    // A commit that is not here yet, or nowhere.
    fx.lib.commit_file("a.txt", "six\n", "six");
    record(&fx.parent, &fx.lib.text(&["rev-parse", "HEAD"]));
    update(&fx.parent).unwrap();
    assert!(head(&folder).starts_with("six HEAD, origin/main"));
    record(&fx.parent, NO_COMMIT);
    let error = refused(&fx.parent, || update(&fx.parent));
    assert!(error.contains("never pushed"), "{error}");

    // A folder without a valid repository: Git would answer for the parent, and move its HEAD.
    record(&fx.parent, &two);
    fs::remove_file(folder.join(".git")).unwrap();
    fs::create_dir(folder.join(".git")).unwrap();
    let error = update(&fx.parent).unwrap_err();
    assert!(error.contains("no valid repository"), "{error}");
    assert!(head(&fx.parent.path).ends_with("HEAD -> main"));
}

#[test]
fn a_conflict_is_resolved_first() {
    let fx = Fx::new();
    let repo = &fx.parent;
    repo.git(&["switch", "--quiet", "--create", "other"]);
    record(repo, NO_COMMIT);
    repo.git(&["switch", "--quiet", "main"]);
    record(repo, &NO_COMMIT.replace('1', "2"));
    assert!(!repo.run(&["merge", "other"]).status.success());
    assert_eq!(only(repo).commit, None);
    let error = refused(repo, || {
        let error = update(repo).unwrap_err();
        assert!(error.contains("in conflict"), "{error}");
        delete(repo, PATH).map(drop)
    });
    assert!(error.contains("in conflict"), "{error}");
}

#[test]
fn takes_the_address_of_gitmodules_again() {
    let fx = Fx::new();
    let sync = || {
        let path = PATH.as_bytes().to_vec();
        run(&fx.parent, Action::Sync { path })
    };
    let address = |url: &str| {
        let args = ["config", "--file", ".gitmodules", "submodule.odd/name.url"];
        fx.parent.git(&[&args[..], &[url]].concat());
    };
    address("https://example.invalid/moved.git");
    sync().unwrap();
    let remote = ["config", "remote.origin.url"];
    let moved = "https://example.invalid/moved.git";
    assert_eq!(text(&fx.folder(), &remote), moved);
    assert_eq!(fx.parent.text(&["config", "submodule.odd/name.url"]), moved);
    // Git alone empties the address.
    address("-u./payload");
    let error = refused(&fx.parent, sync);
    assert!(error.contains("gives no address"), "{error}");
    assert_eq!(text(&fx.folder(), &remote), moved);
}

#[test]
fn adds_a_repository_and_stages_it() {
    let fx = Fx::new();
    let repo = &fx.parent;
    fs::create_dir_all(repo.path.join("libs/new")).unwrap();
    add(repo, &url(&fx.lib), " libs/new/ ").unwrap();
    let staged = ["Modified .gitmodules", "Added libs/new"];
    assert_eq!(lists(repo), [staged.map(str::to_owned).to_vec(), vec![]]);
    assert!(repo.path.join("libs/new/a.txt").exists());
    let added = list(&repo.path).unwrap().remove(1);
    assert_eq!(added.name.as_deref(), Some("libs/new"));

    // Its name was given to another one, or its repository is still there. The address is that of the parent, plus this.
    repo.git(&["commit", "--quiet", "-m", "new"]);
    repo.git(&["mv", "libs/new", "libs/moved"]);
    repo.git(&["remote", "add", "origin", &url(repo)]);
    let relative = format!("../{}", fx.lib.path.file_name().unwrap().to_str().unwrap());
    add(repo, &relative, "libs/new").unwrap();
    let submodules = list(&repo.path).unwrap();
    let named = |path: &str| {
        let submodule = submodules.iter().find(|submodule| submodule.path == path);
        submodule.map(|submodule| {
            (
                submodule.name.as_deref().unwrap(),
                submodule.url.as_deref().unwrap(),
            )
        })
    };
    assert_eq!(named("libs/new"), Some(("libs/new-2", &relative[..])));
    assert_eq!(named("libs/moved").unwrap().0, "libs/new");
}

#[test]
fn an_addition_that_fails_changes_nothing() {
    let fx = Fx::new();
    let (repo, lib) = (&fx.parent, url(&fx.lib));
    repo.write("full/mine.txt", "mine\n");
    repo.write(".gitignore", "/ignored/\n");
    let empty = TempRepo::new();
    let empty = url(&empty);
    fs::create_dir(repo.path.join("empty")).unwrap();
    // The folder of a submodule that is not here is empty too.
    let clone = fx.clone();
    let error = refused(&clone, || add(&clone, &lib, PATH));
    assert!(error.contains("already recorded there"), "{error}");
    let before = everything(repo);
    for (url, folder, reason) in [
        ("", "new", "Enter an HTTPS or SSH"),
        (&lib, "", "Invalid Git path"),
        (&lib, "full", "already holds other files"),
        (&lib, "p.txt", "already holds other files"),
        (&lib, "p.txt/new", "stands in the place"),
        (&lib, PATH, "already holds other files"),
        (&lib, "../new", "outside the repository"),
        (&lib, "/new", "outside the repository"),
        (&lib, ".git/new", "choose another directory"),
        (&lib, "ignored/new", "ignored"),
        ("--upload-pack=x", "new", "Enter an HTTPS or SSH"),
        ("ext::sh -c x", "new", "Enter an HTTPS or SSH"),
        ("https://me:secret@host/lib", "new", "Remove the password"),
        // Git stops half-way.
        (&empty, "some/where/new", "unable to checkout"),
        (&empty, "empty", "unable to checkout"),
    ] {
        let error = add(repo, url, folder).unwrap_err();
        assert!(error.contains(reason), "{folder}: {error}");
        assert!(error.ends_with("Nothing was changed"), "{error}");
    }
    assert_eq!(everything(repo), before);
    assert!(repo.path.join("empty").is_dir() && !repo.path.join("some").exists());
    let modules = || {
        fs::read_dir(repo.path.join(".git/modules"))
            .unwrap()
            .count()
    };
    assert_eq!(modules(), 1);

    // It is in the index, and `.gitmodules` cannot be written.
    let locked = repo.path.join(".gitmodules.lock");
    fs::write(&locked, "").unwrap();
    let read = || {
        let config = repo.text(&["config", "--list", "--local"]);
        (lists(repo), list(&repo.path), files(repo), config)
    };
    let before = read();
    let error = add(repo, &lib, "new").unwrap_err();
    assert!(error.contains("could not lock"), "{error}");
    assert_eq!(read(), before);
    fs::remove_file(&locked).unwrap();
    // Its own changes would be staged.
    let file = repo.path.join(".gitmodules");
    let changed = fs::read_to_string(&file).unwrap() + "# mine\n";
    fs::write(&file, changed).unwrap();
    let error = refused(repo, || {
        let error = add(repo, &lib, "new").unwrap_err();
        assert!(error.contains("not staged"), "{error}");
        delete(repo, PATH).map(drop)
    });
    assert!(error.contains("not staged"), "{error}");
    repo.git(&["add", "."]);
    add(repo, &lib, "new").unwrap();
    assert!(fs::read_to_string(&file).unwrap().contains("# mine"));
}

#[test]
fn a_deleted_submodule_leaves_no_trace() {
    let fx = Fx::new();
    let (repo, clone) = (&fx.parent, fx.clone());
    nest(repo, &fx.lib, "libs/other", "libs/other");
    let shown = delete(repo, PATH).unwrap();
    assert_eq!(shown, Losses::default());
    let staged = ["Modified .gitmodules".to_owned(), format!("Removed {PATH}")];
    assert_eq!(lists(repo), [staged.to_vec(), vec![]]);
    assert!(!repo.path.join(PATH).exists());
    assert!(!repo.path.join(".git/modules").join(NAME).exists());
    assert!(!repo.text(&["config", "--list", "--local"]).contains(NAME));
    let left = fs::read_dir(repo.path.join(".git")).unwrap();
    let left = left.map(|item| item.unwrap().file_name().into_string().unwrap());
    assert_eq!(left.filter(|name| name.starts_with("gitmiro")).count(), 0);
    // The other one is as it was, and it can be added again.
    assert_eq!(only(repo).path, "libs/other");
    assert!(repo.path.join("libs/other/a.txt").exists());
    repo.git(&["commit", "--quiet", "-m", "one less"]);
    add(repo, &url(&fx.lib), PATH).unwrap();
    // Only staged.
    delete(repo, PATH).unwrap();
    assert_eq!(lists(repo), [Vec::<String>::new(), vec![]]);

    // Not here; then `.gitmodules` does not list it, and it has a repository of its own.
    delete(&clone, PATH).unwrap();
    assert_eq!(list(&clone.path), Ok(Vec::new()));
    clone.git(&["commit", "--quiet", "-m", "one less"]);
    let own = clone.path.join("own");
    clone.git(&["init", "--quiet", "own"]);
    commit(&own, "mine");
    clone.git(&["add", "own"]);
    assert_eq!(delete(&clone, "own").unwrap().commits, 1);
    assert!(!own.exists());
    assert_eq!(lists(&clone), [Vec::<String>::new(), vec![]]);
}

#[test]
fn tells_what_a_deletion_loses_and_loses_nothing_else() {
    let (fx, middle) = (Fx::new(), TempRepo::new());
    middle.commit_file("m.txt", "m\n", "middle");
    nest(&middle, &fx.lib, "deep", "deep");
    nest(&fx.parent, &middle, "middle", "middle");
    let repo = &fx.parent;
    let args = ["-c", "protocol.file.allow=always", "submodule", "--quiet"];
    repo.git(&[&args[..], &["update", "--init", "--recursive"]].concat());
    let folder = repo.path.join("middle");
    let deep = folder.join("deep");
    let of = |path: &str| losses(&repo.path, path.as_bytes()).unwrap();
    assert_eq!(of("middle"), Losses::default());

    // Stashed, on a branch, on no branch, changed, new.
    fs::write(folder.join("m.txt"), "stashed\n").unwrap();
    let identity = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
    git_in(&folder, &[&identity[..], &["stash", "--quiet"]].concat());
    commit(&folder, "on a branch");
    git_in(&deep, &["switch", "--quiet", "--detach"]);
    commit(&deep, "on no branch");
    fs::write(folder.join("m.txt"), "changed\n").unwrap();
    fs::write(deep.join("new.txt"), "new\n").unwrap();
    let shown = of("middle");
    let expected = ["middle/deep", "middle/deep/new.txt", "middle/m.txt"];
    assert!(shown.files.iter().eq(expected), "{shown:?}");
    assert_eq!((shown.commits, shown.stashes), (2, 1));
    // Also when Git is told not to show them.
    git_in(&folder, &["config", "submodule.deep.ignore", "all"]);
    assert!(of("middle").files.contains("middle/deep/new.txt"));
    git_in(&folder, &["config", "--unset", "submodule.deep.ignore"]);

    // One more since it was shown.
    fs::write(folder.join("late.txt"), "late\n").unwrap();
    let path = b"middle".to_vec();
    let losses = shown;
    let error = refused(repo, || run(repo, Action::Delete { path, losses }));
    assert!(error.contains("not what was shown"), "{error}");
    // Git cannot write the index: everything comes back.
    let locked = repo.path.join(".git/index.lock");
    fs::write(&locked, "").unwrap();
    let error = refused(repo, || delete(repo, "middle").map(drop));
    assert!(error.contains("index.lock"), "{error}");
    fs::remove_file(&locked).unwrap();
    assert_eq!(of("middle").commits, 2);
    // Another worktree has its files elsewhere.
    let elsewhere = TempDir::new("worktree");
    let worktree = elsewhere.0.join("w");
    let args = ["worktree", "add", "--quiet", "--detach"];
    git_in(&deep, &[&args[..], &[worktree.to_str().unwrap()]].concat());
    let error = refused(repo, || delete(repo, "middle").map(drop));
    assert!(error.contains("Another submodule or worktree"), "{error}");
    git_in(&deep, &["worktree", "remove", worktree.to_str().unwrap()]);
    // Its repository stays when its folder goes.
    fs::write(deep.join("a.txt"), "stashed\n").unwrap();
    git_in(&deep, &[&identity[..], &["stash", "--quiet"]].concat());
    git_in(
        &folder,
        &["submodule", "--quiet", "deinit", "--force", "deep"],
    );
    fs::remove_dir(&deep).unwrap();
    let shown = of("middle");
    assert_eq!((shown.commits, shown.stashes), (2, 2));
    delete(repo, "middle").unwrap();
    assert!(!files(repo).keys().any(|name| name.starts_with("middle")));
}
