# GitMiro - Desktop Git Client

GitMiro is a desktop Git client built with Tauri v2, React/TypeScript and Rust; every Git operation runs through the Git CLI.
It looked at so many Git repositories that it went *miro* (French slang for short-sighted), hence the name.

- **Repositories**: each in its own tab, found again at the next start. Open, clone or create one; its submodules open in tabs
  too. What an editor or a terminal changes shows by itself.
- **History**: a graph of the local branches, the remote ones and the tags, searched by message, author or id. The changes of
  each commit, the blame of a file, and its history through its renames.
- **Changes**: stage, unstage or discard files, folders, blocks or lines; as a list or as a tree of folders. Diffs in one column
  or side by side, with syntax colors, and images before and after. Commit, amend, sign off, stash.
- **Branches, tags and remotes**: merge, rebase (interactive too), cherry-pick, revert, reset, fetch, pull and push. They run
  at the click; only the deletion of a remote branch asks first.
- **Conflicts**: keep a whole side, or pick blocks with checkboxes, preview and edit the result.
- Light and dark themes, plus custom themes in JSON; context menus and keyboard shortcuts; Git asks for its passwords and
  passphrases in the app; a log keeps the operations that failed.

## Install

Windows: each release has an installer (for you only, no administrator rights needed) and a portable ZIP, on the
[releases page](https://github.com/Isipharm/GitMiro/releases). The app says when there is a newer version, and
installs it, unless it is the portable one.

The releases up to 2.0.5 are those of the Kotlin app; this one starts at 3.0.0, which is not released yet. Its installer takes
the place of the Kotlin app, and it starts with the
[settings, the repositories and the tabs](docs/gm77-settings-storage.md#from-the-kotlin-gitmiro-issue-72) of that app.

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
