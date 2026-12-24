use super::{LFS_POINTER, MAX_IMAGE_BYTES, image, is_image, open_image, text};
use crate::{
    FileDiff, FileDiffKind, MAX_GIT_STDOUT_BYTES,
    StatusGroup::{self, Staged, Unstaged},
    file_diff,
    regression_tests::TempRepo,
    reveal::{open_file_command, tests::link_outside},
    test_dirs::TempDir,
};
use std::{
    cell::RefCell,
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, SystemTime},
};

const OLD: &[u8] = b"\x89PNG\r\n\x1a\n\0old";
const NEW: &[u8] = b"\x89PNG\r\n\x1a\n\0new, longer";

fn put(repo: &TempRepo, name: &str, bytes: &[u8]) {
    let file = repo.path.join(name);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, bytes).unwrap();
}

/// The kind of the diff of `name`, and the ids of its two versions, as the page reads them in the header.
fn versions(repo: &TempRepo, name: &str, group: StatusGroup) -> (FileDiffKind, String, String) {
    let FileDiff {
        kind,
        snapshot,
        patch,
        hunks,
        ..
    } = file_diff(&repo.path, name.as_bytes(), group).unwrap();
    assert!(patch.is_none() && hunks.is_empty(), "{name}");
    let header = snapshot.unwrap();
    let ids = header.lines().find_map(|line| line.strip_prefix("index "));
    let (old, new) = ids.unwrap().split_once("..").unwrap();
    let new = new.split(' ').next().unwrap();
    (kind, old.to_owned(), new.to_owned())
}

fn pointer(object: &str) -> String {
    format!("{LFS_POINTER}\noid sha256:{object}\nsize 12\n")
}

#[test]
fn an_image_is_told_by_its_extension() {
    for name in [
        "a.png",
        "a/b.JPG",
        "c.jpeg",
        "d.gif",
        "e.WebP",
        "f.bmp",
        "g.ico",
        "h.exe.png",
    ] {
        assert!(is_image(name.as_bytes()), "{name}");
    }
    for name in [
        "a.svg",
        "png",
        "a.png/b",
        "a.png.exe",
        "a.png ",
        "a.tiff",
        "a.",
    ] {
        assert!(!is_image(name.as_bytes()), "{name}");
    }
}

#[test]
fn gives_an_image_before_and_after() {
    let repo = TempRepo::new();
    put(&repo, "art/logo.png", OLD);
    put(&repo, "gone.gif", OLD);
    put(&repo, "data.bin", OLD);
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", "Images"]);
    let read = |name: &str, id: Option<&str>| {
        image(&repo.path, name.as_bytes(), id, false)
            .unwrap()
            .unwrap()
    };

    // The old version is in the repository, the new one still on disk only: Git has its id, not its content.
    put(&repo, "art/logo.png", NEW);
    let (kind, old, new) = versions(&repo, "art/logo.png", Unstaged);
    assert!(matches!(kind, FileDiffKind::Image));
    assert_eq!(read("art/logo.png", Some(&old)), OLD);
    assert_eq!(read("art/logo.png", None), NEW);
    assert!(image(&repo.path, b"art/logo.png", Some(&new), false).is_err());

    repo.git(&["add", "--all"]);
    assert_eq!(versions(&repo, "art/logo.png", Staged).2, new);
    assert_eq!(read("art/logo.png", Some(&new)), NEW);

    // A new image has no old version, a deleted one no new version.
    put(&repo, "new.ico", NEW);
    fs::remove_file(repo.path.join("gone.gif")).unwrap();
    let none = "0".repeat(old.len());
    assert_eq!(versions(&repo, "new.ico", Unstaged).1, none);
    let (kind, old, new) = versions(&repo, "gone.gif", Unstaged);
    assert!(matches!(kind, FileDiffKind::Image) && new == none);
    assert_eq!(read("gone.gif", Some(&old)), OLD);

    // Another binary file is no image, and a text is one of no format shown here.
    put(&repo, "data.bin", NEW);
    assert!(matches!(
        versions(&repo, "data.bin", Unstaged).0,
        FileDiffKind::Binary
    ));
    put(&repo, "drawing.svg", b"<svg/>\n");
    let drawing = file_diff(&repo.path, b"drawing.svg", Unstaged).unwrap();
    assert!(matches!(drawing.kind, FileDiffKind::Text) && drawing.hunks.len() == 1);
}

#[test]
fn a_link_replaced_by_an_image_is_no_earlier_version_of_it() {
    let repo = TempRepo::new();
    put(&repo, "target", b"other.png");
    put(&repo, "image", NEW);
    let stage = |mode: &str, name: &str| {
        let entry = format!("{mode},{},x.png", repo.text(&["hash-object", "-w", name]));
        repo.git(&["update-index", "--add", "--cacheinfo", &entry]);
    };
    stage("120000", "target");
    repo.git(&["commit", "--quiet", "-m", "Link"]);
    stage("100644", "image");
    let (kind, ..) = versions(&repo, "x.png", Staged);
    assert!(matches!(kind, FileDiffKind::Binary));
}

#[test]
fn reads_only_plain_files_of_the_working_tree_and_objects() {
    let repo = TempRepo::new();
    repo.commit_file("file.txt", "text\n", "File");
    let outside = TempDir::new("issue63-outside");
    fs::write(outside.0.join("secret.png"), NEW).unwrap();
    link_outside(&repo, &outside.0);
    fs::create_dir(repo.path.join("folder.png")).unwrap();
    for path in [
        "link/secret.png",
        "folder.png",
        "missing.png",
        "../secret.png",
        "",
    ] {
        assert!(
            image(&repo.path, path.as_bytes(), None, false).is_err(),
            "{path}"
        );
    }
    let head = repo.text(&["rev-parse", "HEAD"]);
    for id in ["HEAD", "HEAD:file.txt", "--batch", "", &head] {
        assert!(
            image(&repo.path, b"a.png", Some(id), false).is_err(),
            "{id}"
        );
        assert!(text(&repo.path, id).is_err(), "{id}");
    }
}

#[test]
fn a_whole_text_and_an_image_have_a_limit() {
    let repo = TempRepo::new();
    let id = |name: &str| repo.text(&["hash-object", "-w", "--no-filters", name]);
    put(&repo, "kept.txt", "é\r\nend".as_bytes());
    assert_eq!(text(&repo.path, &id("kept.txt")).unwrap(), "é\r\nend");
    put(&repo, "long.txt", &vec![b'a'; MAX_GIT_STDOUT_BYTES + 1]);
    assert_eq!(
        text(&repo.path, &id("long.txt")).unwrap_err(),
        "This file exceeds the 512 KiB preview limit"
    );

    put(&repo, "large.bmp", &vec![0; MAX_IMAGE_BYTES + 1]);
    let id = id("large.bmp");
    for id in [Some(id.as_str()), None] {
        assert_eq!(
            image(&repo.path, b"large.bmp", id, false).unwrap_err(),
            "This image exceeds the 20 MiB preview limit"
        );
    }
}

#[test]
fn a_git_lfs_pointer_gives_the_image_it_stands_for() {
    let repo = TempRepo::new();
    let object = "0a".repeat(32);
    let missing = "0b".repeat(32);
    put(&repo, "x.png", pointer(&missing).as_bytes());
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", "Pointer"]);
    put(&repo, "x.png", pointer(&object).as_bytes());
    let stored = |object: &str| format!(".git/lfs/objects/{0}/{0}/{object}", &object[..2]);
    put(&repo, &stored(&object), NEW);

    // Two texts for Git, two images for the user.
    let (kind, old, _) = versions(&repo, "x.png", Unstaged);
    assert!(matches!(kind, FileDiffKind::Image));
    let read = |id: Option<&str>| image(&repo.path, b"x.png", id, false);
    assert_eq!(read(None).unwrap().as_deref(), Some(NEW));
    assert_eq!(read(Some(&old)).unwrap(), None, "only the server has it");

    // From a linked worktree too, which shares the objects.
    let linked = TempDir::new("issue63-linked");
    let folder = linked.0.join("tree");
    repo.git(&["worktree", "add", "--quiet", folder.to_str().unwrap()]);
    put(&repo, &stored(&missing), OLD);
    assert_eq!(
        image(&folder, b"x.png", Some(&old), false)
            .unwrap()
            .as_deref(),
        Some(OLD)
    );

    // What only looks like a pointer is what it is.
    let odd = format!("{LFS_POINTER}\noid sha256:../../../config\n");
    put(&repo, "x.png", odd.as_bytes());
    assert_eq!(read(None).unwrap().as_deref(), Some(odd.as_bytes()));
}

#[test]
fn git_lfs_downloads_a_missing_image_on_demand() {
    // The server is a folder, for which Git LFS needs no network.
    let server = TempDir::new("issue63-server");
    crate::regression_tests::git_in(&server.0, &["init", "--quiet", "--bare"]);
    let repo = TempRepo::new();
    let url = server.0.to_str().unwrap().replace('\\', "/");
    let url = format!("file:///{}", url.trim_start_matches('/'));
    repo.git(&["remote", "add", "origin", &url]);
    put(&repo, "content", NEW);
    // The id of an object is the SHA-256 of its content.
    let pointer = repo.text(&["lfs", "pointer", "--file=content"]);
    let object = pointer.split(['\n', ':']).find(|text| text.len() == 64);
    let object = object.unwrap().to_owned();
    let folder = server
        .0
        .join("lfs/objects")
        .join(&object[..2])
        .join(&object[2..4]);
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join(&object), NEW).unwrap();

    // Left out of what a pull downloads, and kept in a folder of the user's choice.
    put(&repo, ".lfsconfig", b"[lfs]\n\tfetchexclude = *\n");
    repo.git(&["config", "lfs.fetchinclude", "other/**"]);
    repo.git(&["config", "lfs.storage", "kept"]);
    put(&repo, "x.png", format!("{pointer}\n").as_bytes());
    let read = |download| image(&repo.path, b"x.png", None, download);
    assert_eq!(read(false).unwrap(), None);
    assert_eq!(read(true).unwrap().as_deref(), Some(NEW));
    assert_eq!(read(false).unwrap().as_deref(), Some(NEW), "it is kept");
    assert!(repo.path.join(".git/kept/objects").exists());

    // What the server does not have either is an error, even when Git LFS is told to hide it.
    repo.git(&["config", "lfs.skipdownloaderrors", "true"]);
    put(&repo, "x.png", self::pointer(&"0c".repeat(32)).as_bytes());
    assert_eq!(
        read(true).unwrap_err(),
        "Git LFS could not download this version"
    );
}

/// Makes a folder two days old.
fn age(folder: &Path) {
    let mut options = fs::OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES, and FILE_FLAG_BACKUP_SEMANTICS, without which no folder opens.
        options.access_mode(0x100).custom_flags(0x0200_0000);
    }
    #[cfg(not(windows))]
    options.read(true);
    let time = SystemTime::now() - Duration::from_secs(2 * 24 * 60 * 60);
    options.open(folder).unwrap().set_modified(time).unwrap();
}

#[test]
fn opens_a_copy_of_an_image_and_nothing_else() {
    let repo = TempRepo::new();
    put(&repo, "art/my logo, é.png", OLD);
    put(&repo, "run.bat", b"\0 echo");
    repo.git(&["add", "--all"]);
    repo.git(&["commit", "--quiet", "-m", "Files"]);
    put(&repo, "art/my logo, é.png", NEW);
    let copies = TempDir::new("issue63-copies");
    let started: RefCell<Vec<Vec<OsString>>> = RefCell::default();
    let args = |command: &Command| -> Vec<OsString> {
        std::iter::once(command.get_program())
            .chain(command.get_args())
            .map(ToOwned::to_owned)
            .collect()
    };
    let open = |path: &str, id: Option<&str>| {
        open_image(&repo.path, path.as_bytes(), id, &copies.0, |command| {
            started.borrow_mut().push(args(command));
            Ok(true)
        })
    };
    let copied = |folder: &Path| -> Vec<PathBuf> {
        let folders = fs::read_dir(folder).unwrap();
        folders.map(|entry| entry.unwrap().path()).collect()
    };

    let path = "art/my logo, é.png";
    let id = repo.text(&["rev-parse", &format!("HEAD:{path}")]);
    open(path, Some(&id)).unwrap();
    let old = copied(&copied(&copies.0)[0]).remove(0);
    assert!(old.ends_with("my logo, é.png"), "{}", old.display());
    assert_eq!(fs::read(&old).unwrap(), OLD);
    assert_eq!(started.borrow()[0], args(&open_file_command(&old)));

    // The version on disk has its own copy, and the first one stays.
    open(path, None).unwrap();
    assert_eq!((copied(&copies.0).len(), started.borrow().len()), (2, 2));
    assert!(old.exists());

    for (path, id) in [
        ("run.bat", None),
        ("missing.png", None),
        ("a.png", Some("HEAD")),
    ] {
        assert!(open(path, id).is_err(), "{path}");
    }
    assert_eq!(started.borrow().len(), 2, "nothing else was started");

    // An old copy goes, a recent one stays.
    age(old.parent().unwrap());
    let failed = open_image(&repo.path, path.as_bytes(), None, &copies.0, |_| Ok(false));
    assert_eq!(failed.unwrap_err(), "No application could open the image");
    assert!(!old.exists());
    assert_eq!(copied(&copies.0).len(), 2);
}
