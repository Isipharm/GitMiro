# Agent instructions

Guidance for coding agents (Codex, Claude Code) and contributors working in this repository. `CLAUDE.md` imports this
file.

GitMiro is a desktop Git client being rewritten with Tauri v2, React/TypeScript and Rust. The Rust backend runs every
Git operation through the Git CLI; there is no Kotlin, Gradle or JGit code here.

## Repositories and workflow

- Active repository: `Isipharm/GitMiro`. The rewrite lives on the branch `feat/rust-port`; this replaces the GM-68
  repository split recorded in ADR-001.
- Reference app: `main` of the same repository, the original Kotlin/Compose/JGit app, still released. Read it to compare
  behavior and UI. `feat/rust-port` no longer holds the Kotlin code, so merging it into `main` removes that app: never
  do it without the owner's approval.
- `PierreOudin/GitMiro-rust` is the fork this branch was taken from, at `b5e445c2`. Fetch from it if needed; never push,
  open PRs or change anything there.
- One branch per User Story, created from `feat/rust-port`, then one PR back to it. GitHub proposes `main` as the
  default PR base: always set the base to `Isipharm/GitMiro:feat/rust-port` and check it before creating a PR. Do not
  merge without the owner's approval, and do not force-push.
- The issues of `Isipharm/GitMiro` labeled `rust-port` are the backlog: one issue per User Story, with its acceptance
  criteria. Record commits, SHAs, test results and reviews on the issue; only record what was actually done.
- Commits follow Conventional Commits and cite the issue (e.g. `Refs: #53`). The `GM-` and `US` numbers in older commits
  and docs come from the fork's Notion backlog, which this project does not use.
- GitHub closes an issue by keyword only from the default branch: after a merge into `feat/rust-port`, close it by hand.
- Reviews (from US4.2 / GM-36 on): exactly one Code Review (diff, risks, security, regressions) and one Ponytail
  Review (useful simplifications, superfluous code, maintainability) per Story, preferably on the final SHA. Fix the
  blocking findings and re-check only what changed; no extra review rounds. Record each report with its SHA.
- Caveman (concise mode) is optional: use it in `lite` mode when it is already installed; never install it
  automatically, and never let it cut correctness, tests, security or evidence.
- Do not rewrite the GM-61 to GM-66 evidence (ADR-001 snapshots, `docs/perf/`); its paths and SHAs are those of
  `Isipharm/GitMiro`.

## Layout

```
src/              React/TypeScript UI. index.css: colors and fonts; styles/: one sheet per area; icons.tsx: every icon
src-tauri/        Rust backend (src/lib.rs: Tauri commands and Git CLI calls), tauri.conf.json, capabilities/
tests/            frontend tests (node:test, run with --experimental-strip-types)
assets/fonts/     Geist and Geist Mono (Git LFS) + OFL.txt
assets/icons/     app icons used by the Tauri bundle
gitmiro.iss       the Windows installer (Inno Setup)
docs/             ADR-001, GM-66 benchmark report and scripts (docs/perf/gm66/)
.impeccable/      design tool config and decision mocks
```

## Build and checks

Requirements: see [DEVELOPMENT.md](DEVELOPMENT.md#requirements).

```bash
npm ci
npm test                       # frontend tests
npm run build                  # tsc + Vite build into dist/
npm run tauri dev              # run the app
npm run tauri build            # release build, and the packages on macOS and Linux
ISCC.exe gitmiro.iss           # Windows: then the installer, in Output/. Never run it where someone uses GitMiro
```

```bash
cd src-tauri
cargo fmt --check
cargo clippy -- -D warnings
cargo test                     # Git tests run against temporary repositories
```

Avoid repeated full builds and benchmarks: the GM-66 campaign is already recorded; re-run it only when a task asks for
it (protocol in `docs/perf/gm66-benchmark-report.md`).

## Conventions

- Rust owns application behavior and Git access; the frontend only calls the narrow commands registered in
  `tauri::generate_handler!` (`src-tauri/src/lib.rs`). Treat every IPC argument as untrusted.
- Spawn Git through `git_command()`, which sets `CREATE_NO_WINDOW` on Windows; a bare `Command::new("git")` opens a
  console window per call and costs hundreds of milliseconds (GM-66).
- On Windows, each Git process costs about 100 ms, whatever it does (issue #131): ask for several things in one, and start those
  that do not wait for each other with `log::both()`. `docs/issue-131/measure.mjs` counts them and times the everyday actions.
- What runs in a tab is in refs (`runs()` in `src/App.tsx`), and shows only when it lasts (`src/running.ts`): test the refs before
  an action, never what shows, and let it wait for its `turn()`.
- Run with `execute_asking()` a command that may sign or reach a server, as Git LFS does when Git writes files: GitMiro then
  asks for the password or passphrase that Git needs (`src-tauri/src/credentials.rs`, issue #67).
- Run every operation on a repository through `in_open_repository()` or `log::operation()`: its error is then a line of the log
  (`src-tauri/src/log.rs`, issue #71). When it tells a failure by something else than an `Err`, call `log::failed()`. A debug
  build keeps its log in `$GITMIRO_DATA_DIR/logs` when this variable is set: the end-to-end scripts must set it.
- Keep Tauri capabilities (`src-tauri/capabilities/default.json`) and the CSP in `tauri.conf.json` minimal.
- Windows is the reference product platform. macOS is a supported development platform; do not claim a Windows
  validation from macOS.
- Do not change the identifier `com.isipharm.gitmiro` or the product name: the owner decided to keep them, and a
  change moves the WebView data (recent repositories) and the install identity. See ADR-001.

## CI

`.github/workflows/build_with_tests.yml` runs only on non-draft pull requests to `main` and `feat/rust-port` (not on
branch pushes, merges or docs-only changes), to save GitHub Actions minutes: open the PR as a draft while work is in
progress. The Windows job runs the frontend tests, `cargo fmt`, `clippy`, `cargo test`, builds the installer and tries it
over the last Kotlin release (`docs/issue-72/installer.ps1`). Linux and macOS jobs build their packages; they do not run the
tests, so run `npm test` and `cargo clippy`/`cargo test` locally on macOS.

`.github/workflows/release.yml` publishes a release. Never run it: that is for the owner, since every installed GitMiro, the
Kotlin ones included, offers what it publishes. How it works is in [DEVELOPMENT.md](DEVELOPMENT.md#release).

## Continuous execution

- For an explicitly scoped task, carry out its authorized steps through implementation, relevant checks, documentation and delivery; do not stop at analysis or a partial change. Record real progress, blockers and evidence as work proceeds. Ask only for a genuine blocker, a major out-of-scope decision or an irreversible action that lacks authorization.
