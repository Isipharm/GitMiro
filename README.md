# GitMiro - Desktop Git Client

GitMiro is a desktop Git client. This branch holds its rewrite with Tauri v2, React/TypeScript and Rust, where
every Git operation runs through the Git CLI. It looked at so many Git repositories that it went *miro* (French slang
for short-sighted), hence the name.

The rewrite is in progress. The current app opens repositories, each in its own tab, finds them again at the next start and
makes one of a folder, shows a merge-aware commit graph across local branches, remote branches and tags (500 commits per
page, more on scroll), filters history by local branch, searches it by message, author or id, shows the message, changed files and diffs of a commit, the blame of a file and its history through
its renames, shows staged and unstaged changes, lists changed files by path or as a tree
of folders and searches them, stages and unstages one, several or all files, or a folder, shows a diff in one column or side
by side, with the whole file if asked and its syntax colors, shows an image before and after, resolves a conflict by keeping
a whole side, commits or amends staged changes, and manages submodules: clones with them, adds, updates and deletes them, and
opens one as a repository. What an editor or a terminal changes shows by itself, and a log keeps the operations that failed. It
is not released yet.

## Repositories

| Repository | Role |
| --- | --- |
| [Isipharm/GitMiro, `feat/rust-port`](https://github.com/Isipharm/GitMiro/tree/feat/rust-port) (this one) | Active Tauri/React/Rust application. All rewrite work lands here. |
| [Isipharm/GitMiro, `main`](https://github.com/Isipharm/GitMiro) | Original Kotlin/Compose/JGit application, released and still evolving. Functional and visual reference for the rewrite. |
| [PierreOudin/GitMiro-rust](https://github.com/PierreOudin/GitMiro-rust) | Fork where the rewrite continued from GM-68 to `b5e445c2`. Read-only from this project. |

The Rust port started in Isipharm/GitMiro, moved to the fork with GM-68 (source commits in
[ADR-001](docs/adr-001-tauri-react.md#repository-split-gm-68)) and came back here from `b5e445c2`. The Kotlin
application remains in this branch's Git history.

## Development

See [DEVELOPMENT.md](DEVELOPMENT.md) to build, test and package the app, and [AGENTS.md](AGENTS.md) for the
project conventions. Architecture decisions are in [docs/adr-001-tauri-react.md](docs/adr-001-tauri-react.md),
performance measurements in [docs/perf/](docs/perf/gm66-benchmark-report.md).

## License

GPL-3.0-only, see [LICENSE](LICENSE). GitMiro started as a fork of [Gitnuro](https://github.com/JetpackDuba/Gitnuro)
(GPL-3.0), whose authors are credited in this repository's Git history. The Geist fonts in `assets/fonts` are under
the SIL Open Font License 1.1, see [assets/fonts/OFL.txt](assets/fonts/OFL.txt). Provenance of the other assets and
open licensing points are listed in [ADR-001](docs/adr-001-tauri-react.md#repository-split-gm-68).
