//! Issue #73: which commits are signed, and how, on throwaway repositories.
use super::{DEFAULT_FORMAT, SignOff, read, save, sign_as_committer};
use crate::operation::Paths;
use crate::regression_tests::{TempRepo, commit_changes, git_in};
use crate::test_dirs::TempDir;
use std::{fs, path::Path};

fn sign_off(enabled: bool, format: &str) -> SignOff {
    SignOff {
        enabled,
        format: format.to_owned(),
    }
}

/// Where the original app has it, for this repository.
fn kept(root: &Path) -> std::path::PathBuf {
    let folder = git_in(root, &["rev-parse", "--absolute-git-dir"]);
    Path::new(String::from_utf8(folder.stdout).unwrap().trim()).join("gitnuro")
}

const LINE: &str = "Signed-off-by: GitMiro Test <gitmiro-test@example.invalid>";

#[test]
fn the_line_ends_the_message_once() {
    let sign = |message: &str| sign_off(true, DEFAULT_FORMAT).sign(message, "Zoé", "z@e.fr");
    for (message, signed) in [
        ("Fix", "Fix\n\nSigned-off-by: Zoé <z@e.fr>\n"),
        (
            "fix: a\n\nWhy.\n\n",
            "fix: a\n\nWhy.\n\nSigned-off-by: Zoé <z@e.fr>\n",
        ),
        // The title is no trailer, what ends the message is.
        ("fix: a", "fix: a\n\nSigned-off-by: Zoé <z@e.fr>\n"),
        (
            "Fix\n\nRefs: #7\nCo-authored-by: A <a@b.c>\n",
            "Fix\n\nRefs: #7\nCo-authored-by: A <a@b.c>\nSigned-off-by: Zoé <z@e.fr>\n",
        ),
        (
            "Fix\n\nCo-authored-by: A <a@b.c>\n(cherry picked from commit 1a2b)",
            "Fix\n\nCo-authored-by: A <a@b.c>\n(cherry picked from commit 1a2b)\nSigned-off-by: Zoé <z@e.fr>\n",
        ),
        // That of someone else stays.
        (
            "Fix\n\nSigned-off-by: A <a@b.c>",
            "Fix\n\nSigned-off-by: A <a@b.c>\nSigned-off-by: Zoé <z@e.fr>\n",
        ),
    ] {
        assert_eq!(sign(message), signed);
        assert_eq!(sign(signed), signed);
    }
    // Git removes the spaces at the end of a line.
    for message in ["Fix", "Fix\n\n-- Zoé"] {
        let signed = sign_off(true, "-- %user ").sign(message, "Zoé", "");
        assert_eq!(signed.trim_end(), "Fix\n\n-- Zoé");
    }
    assert_eq!(
        sign_off(false, "-- %user").sign("Fix\n", "Zoé", ""),
        "Fix\n"
    );
}

#[test]
fn it_is_kept_in_the_file_of_the_original_app() {
    let repo = TempRepo::new();
    let file = kept(&repo.path);
    assert_eq!(read(&repo.path).unwrap(), sign_off(false, DEFAULT_FORMAT));
    assert!(!file.exists()); // only looked for
    fs::write(&file, "").unwrap();
    assert_eq!(read(&repo.path).unwrap(), sign_off(false, DEFAULT_FORMAT));

    // As the original app writes it, with a section of another version.
    fs::write(
        &file,
        "[other]\n\tkey = 1\n[signoff]\n\tenabled = true\n\tformat = \"By: %user # <%email>\"\n",
    )
    .unwrap();
    assert_eq!(
        read(&repo.path).unwrap(),
        sign_off(true, "By: %user # <%email>")
    );
    save(&repo.path, &sign_off(false, "")).unwrap();
    assert_eq!(read(&repo.path).unwrap(), sign_off(false, DEFAULT_FORMAT));
    save(&repo.path, &sign_off(true, " \"%user\"; é ")).unwrap();
    assert_eq!(read(&repo.path).unwrap(), sign_off(true, " \"%user\"; é "));
    assert!(
        fs::read_to_string(&file)
            .unwrap()
            .starts_with("[other]\n\tkey = 1\n")
    );

    let before = fs::read(&file).unwrap();
    for format in ["a\nb", "a\0b"] {
        let refused = save(&repo.path, &sign_off(true, format)).unwrap_err();
        assert!(refused.ends_with("Nothing was changed"));
    }
    assert_eq!(fs::read(&file).unwrap(), before);
}

#[test]
fn a_commit_and_its_amend_are_signed_with_the_identity_of_the_commit() {
    let repo = TempRepo::new();
    save(&repo.path, &sign_off(true, "")).unwrap();
    let message = || repo.text(&["log", "-1", "--format=%B"]);
    repo.write("a.txt", "1\n");
    repo.git(&["add", "a.txt"]);
    commit_changes(&repo.path, "First", false, None, false).unwrap();
    assert_eq!(message(), format!("First\n\n{LINE}"));
    // The message of the last commit comes back with its line.
    commit_changes(&repo.path, &message(), true, None, false).unwrap();
    assert_eq!(message(), format!("First\n\n{LINE}"));

    let other = crate::CommitIdentity {
        name: Some("Zoé".to_owned()),
        email: Some("z@e.fr".to_owned()),
    };
    commit_changes(&repo.path, "Again", true, Some(other), false).unwrap();
    assert_eq!(message(), "Again\n\nSigned-off-by: Zoé <z@e.fr>");
    // The line alone is no message.
    save(&repo.path, &sign_off(true, "By %user")).unwrap();
    let blank = commit_changes(&repo.path, " \n", true, None, false);
    let refused = blank.err().unwrap();
    assert!(refused.contains("empty commit message"), "{refused}");
    save(&repo.path, &sign_off(false, "")).unwrap();
    commit_changes(&repo.path, "Alone", true, None, false).unwrap();
    assert_eq!(message(), "Alone");
}

/// A commit that should be signed is never made without its line.
#[test]
fn a_file_that_cannot_be_read_refuses_the_commit() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "1\n", "First");
    fs::write(kept(&repo.path), "[signoff\n").unwrap();
    repo.write("a.txt", "2\n");
    repo.git(&["add", "a.txt"]);
    let refused = commit_changes(&repo.path, "Second", false, None, false)
        .err()
        .unwrap();
    assert!(
        refused.starts_with("The sign-off of the repository cannot be read: "),
        "{refused}"
    );
    assert!(sign_as_committer(&repo.path, "Second").is_err());
    assert_eq!(repo.text(&["log", "--format=%s"]), "First");
}

/// Their Git folder is not the `.git` of their files.
#[test]
fn a_linked_worktree_and_a_submodule_have_their_own() {
    let repo = TempRepo::new();
    repo.commit_file("a.txt", "1\n", "First");
    let folder = TempDir::new("gh73-sign-off");
    let (worktree, library) = (folder.0.join("linked"), folder.0.join("library"));
    repo.git(&["worktree", "add", "--quiet", worktree.to_str().unwrap()]);
    git_in(
        &folder.0,
        &[
            "clone",
            "--quiet",
            repo.path.to_str().unwrap(),
            library.to_str().unwrap(),
        ],
    );
    let library = library.to_str().unwrap();
    repo.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "add",
        library,
        "sub",
    ]);

    for root in [worktree, repo.path.join("sub")] {
        assert!(root.join(".git").is_file());
        save(&root, &sign_off(true, "By %user")).unwrap();
        assert!(kept(&root).is_file());
        assert_eq!(read(&root).unwrap(), sign_off(true, "By %user"));
        git_in(&root, &["config", "user.name", "Zoé"]);
        git_in(&root, &["config", "user.email", "z@e.fr"]);
        assert_eq!(sign_as_committer(&root, "Fix").unwrap(), "Fix\n\nBy Zoé\n");
    }
    assert_eq!(read(&repo.path).unwrap(), sign_off(false, DEFAULT_FORMAT));
    assert!(Paths::read(&repo.path).is_ok());
}
