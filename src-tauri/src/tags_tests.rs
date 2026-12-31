//! GM-102: tags made and deleted on throwaway repositories.
use super::{create, delete};
use crate::branches::tests::refused;
use crate::regression_tests::TempRepo;

#[test]
fn a_tag_is_annotated_on_its_commit_and_never_moves() {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", "1\n", "one");
    let one = repo.text(&["rev-parse", "HEAD"]);
    repo.commit_file("f.txt", "2\n", "two");
    let two = repo.text(&["rev-parse", "HEAD"]);
    for (name, message) in [("v1.0", ""), ("version/été", "# first\n\nbody")] {
        create(&repo.path, name, &one, message).unwrap();
        let refname = format!("refs/tags/{name}");
        assert_eq!(repo.text(&["cat-file", "-t", &refname]), "tag");
        assert_eq!(repo.text(&["rev-parse", &format!("{refname}^{{}}")]), one);
        let contents = ["for-each-ref", "--format=%(contents)", &refname];
        assert_eq!(repo.text(&contents), message);
    }
    for (name, expected) in [
        ("v1.0", "A tag named 'v1.0' already exists"),
        ("V1.0", "A tag named 'v1.0' already exists"),
        ("version", "clashes with the tag 'version/été'"),
        ("v1.0/x", "clashes with the tag 'v1.0'"),
        ("a..b", "not a valid tag name"),
        ("--list", "not a valid tag name"),
        ("", "not a valid tag name"),
    ] {
        let error = refused(&repo, || create(&repo.path, name, &two, ""));
        assert!(error.contains(expected), "'{name}': {error}");
    }
    let nothing = "0".repeat(40);
    for id in ["main", "--all", &nothing] {
        refused(&repo, || create(&repo.path, "new", id, ""));
    }
}

#[test]
fn a_tag_that_cannot_be_signed_is_not_made() {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", "1\n", "one");
    let id = repo.text(&["rev-parse", "HEAD"]);
    repo.git(&["config", "tag.gpgSign", "true"]);
    repo.git(&["config", "gpg.program", "false"]);
    let error = refused(&repo, || create(&repo.path, "v1", &id, "one"));
    assert!(error.contains("sign"), "{error}");
}

#[test]
fn a_tag_is_deleted_here() {
    let repo = TempRepo::new();
    repo.commit_file("f.txt", "1\n", "one");
    for name in ["v1", "v2"] {
        repo.git(&["tag", "--annotate", "--message=tag", name]);
    }
    for refname in [
        "refs/heads/main",
        "v1",
        "refs/tags/gone",
        "refs/tags/--list",
    ] {
        refused(&repo, || delete(&repo.path, refname).map(drop));
    }
    let said = delete(&repo.path, "refs/tags/v1").unwrap();
    assert!(said.starts_with("Deleted tag 'v1' (was "), "{said}");
    assert_eq!(repo.text(&["tag"]), "v2");
}
