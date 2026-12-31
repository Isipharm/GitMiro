# Developing GitMiro

GitMiro is a Tauri v2 app: React/TypeScript UI in `src/`, Rust backend in `src-tauri/`. The commands to build, test
and package are listed in [AGENTS.md](AGENTS.md#build-and-checks).

## Requirements

- **Git** 2.26 or later on `PATH`, 2.38 or later to merge or rebase, 2.40 or later to cherry-pick or revert: the backend runs the Git CLI for every operation. Install
  **Git LFS** before cloning, the fonts in `assets/fonts` are stored in LFS (`git lfs pull` fixes a clone made without
  it).
- **Node.js 22.6 or later** and npm (the frontend tests use `node --experimental-strip-types`).
- **Rust** stable toolchain with `rustfmt` and `clippy` (`rustup component add rustfmt clippy`).
- **Tauri v2 platform prerequisites** (see the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)):
  - Windows: Microsoft C++ Build Tools and WebView2 (preinstalled on Windows 10 1803+ and 11). The installer also needs
    [Inno Setup](https://jrsoftware.org/isdl.php) 6.5 or later.
  - macOS (Intel or Apple Silicon): Xcode command line tools.
  - Linux: webkit2gtk 4.1 and the packages listed in `.github/workflows/build_with_tests.yml`.

In a clone that was used for the Kotlin app, run `git clean -fdX` on the old `main` before switching, or delete the
leftover `app/`, `domain/`, `data/`, `rs/` and `build/` folders: they are no longer ignored.

## Windows checks

Windows-specific behavior (WebView2, `CREATE_NO_WINDOW` on Git spawns, installers) can only be validated on Windows.
Before calling a change that touches startup, packaging or Git spawning done, check on Windows:

1. `npm run tauri build`, then `ISCC.exe gitmiro.iss`, produce `Output/GitMiro_Windows_Installer_<version>.exe`. Running it
   replaces the GitMiro of the computer, the Kotlin one included: the CI does it on a machine of its own
   (`docs/issue-72/installer.ps1`).
2. The built app starts, opens a temporary Git repository, shows history and status, and stages, unstages and commits
   a file without console windows appearing.
3. Fonts (Geist) and the window/installer icons are displayed.

## Release

Only the owner of the repository publishes one: **it is offered to every installed GitMiro, the Kotlin ones included**.

1. Set `version` in `src-tauri/Cargo.toml`, the only place that has it, run `cargo check` there for `Cargo.lock`, and merge that.
2. On GitHub, Actions > Release > Run workflow, on the branch to release and with the same version. It builds the installer
   and the portable ZIP, publishes them with their SHA-256 checksums and the list of the pull requests, then writes
   `latest.json`, which the installed apps read every five minutes.
3. With « draft », nothing is offered: look at the release first, delete it, and run the workflow again without « draft ».

The Kotlin app compares the `appCode` of `latest.json`, and this one its `appVersion`. A release must keep the name of its
installer, `GitMiro_Windows_Installer_<version>.exe`: both apps download it by that name, and start it with `/SILENT /SP-`.
