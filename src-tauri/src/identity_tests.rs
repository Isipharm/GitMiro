//! Issue #73: only what the user changed is written, on throwaway repositories. A file of the test stands for the global
//! configuration, which no test may write.
use super::{Identities, checked, of_scope, read_identity, write};
use crate::CommitIdentity;
use crate::regression_tests::TempRepo;

fn identity(name: &str, email: &str) -> CommitIdentity {
    checked(CommitIdentity {
        name: Some(name.to_owned()),
        email: Some(email.to_owned()),
    })
    .unwrap()
}

fn read(repo: &TempRepo, scope: &str) -> [String; 2] {
    let CommitIdentity { name, email } = read_identity(&repo.path, scope);
    [name, email].map(|value| value.unwrap_or("not set".to_owned()))
}

#[test]
fn a_value_is_replaced_and_an_empty_one_is_removed() {
    let repo = TempRepo::new();
    repo.git(&["config", "--add", "user.name", "Another one"]);
    write(
        &repo.path,
        "--local",
        &identity("  Zoé \"Z\" #1 ", "zoe@example.invalid"),
    )
    .unwrap();
    assert_eq!(
        read(&repo, "--local"),
        ["Zoé \"Z\" #1", "zoe@example.invalid"]
    );
    assert_eq!(
        repo.text(&["config", "--local", "--get-all", "user.name"]),
        "Zoé \"Z\" #1"
    );

    write(&repo.path, "--local", &identity(" ", "zoe@example.invalid")).unwrap();
    assert_eq!(read(&repo, "--local"), ["not set", "zoe@example.invalid"]);
    write(&repo.path, "--local", &identity("", "")).unwrap();
    assert_eq!(read(&repo, "--local"), ["not set", "not set"]);
    assert_eq!(repo.text(&["config", "--local", "core.autocrlf"]), "false");
}

/// Git gives those of all the scopes in one reading, the widest one first.
#[test]
fn a_commit_takes_what_the_repository_has_then_what_all_have() {
    let found = [
        ["system", "user.name", "Machine"],
        ["global", "user.name", "Everywhere"],
        ["global", "user.email", "all@example.invalid"],
        ["local", "user.name", "First"],
        ["local", "user.name", "Here"],
    ]
    .map(|entry| entry.map(str::to_owned));
    let of = |wanted: &str| of_scope(&found, |scope| scope == wanted);
    let read = Identities {
        global_identity: of("global"),
        local_identity: of("local"),
    };
    assert_eq!(read.global_identity.name.as_deref(), Some("Everywhere"));
    assert_eq!(read.local_identity.email, None);
    let CommitIdentity { name, email } = read.in_use();
    assert_eq!(name.as_deref(), Some("Here"));
    assert_eq!(email.as_deref(), Some("all@example.invalid"));
}

#[test]
fn a_file_that_is_included_is_never_written_but_named() {
    let repo = TempRepo::new();
    repo.write("work.gitconfig", "[user]\n\temail = work@example.invalid\n");
    repo.write(
        "home.gitconfig",
        "[user]\n\tname = Home\n\temail = home@example.invalid\n[include]\n\tpath = work.gitconfig\n",
    );
    let home = format!("--file={}", repo.path.join("home.gitconfig").display());
    let file = || std::fs::read_to_string(repo.path.join("home.gitconfig")).unwrap();
    let before = file();
    // As the window shows it: nothing to write.
    write(&repo.path, &home, &identity("Home", "work@example.invalid")).unwrap();
    assert_eq!(file(), before);

    for email in ["new@example.invalid", ""] {
        let saved = write(&repo.path, &home, &identity("Home", email));
        let error = saved.err().unwrap();
        assert!(
            error.starts_with("Saved, but Git still reads “work@example.invalid” for user.email"),
            "{error}"
        );
    }
    assert_eq!(read(&repo, &home), ["Home", "work@example.invalid"]);
}

#[test]
fn a_text_of_several_lines_is_refused() {
    for (name, email) in [("a\nb", ""), ("", "a\0b")] {
        let error = checked(CommitIdentity {
            name: Some(name.to_owned()),
            email: Some(email.to_owned()),
        });
        assert!(error.is_err_and(|error| error.ends_with("Nothing was changed")));
    }
}
