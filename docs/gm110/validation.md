# GM-110 validation

Product SHA `5fcd74f612f280ee466376dba55686bde79f641c` (branch `feat/GM-39-operation-recovery`, local). Story base
`main@2f46883d`.

| Environment | Versions | Checks | Result |
| --- | --- | --- | --- |
| Windows 11 (reference) | Git 2.51.0.windows.1, rustc 1.94.0, Node 24.16.0 | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `npm test`, `npm run build`, `git diff --check 2f46883d..HEAD` | fmt ok, clippy clean, 395 passed / 0 failed / 2 ignored, 77 frontend tests passed, build ok, no whitespace error |
| WSL Ubuntu 24.04.4 (clone on the Linux file system, removed afterwards) | Git 2.43.0, rustc 1.100.1 | fmt, clippy `--all-targets`, `cargo test` | fmt ok, clippy clean, 399 passed / 0 failed / 2 ignored |
| Docker `rust:1.94-bookworm`, Debian 12.13 (throwaway container, read-only mount, `git archive` of the SHA) | Git 2.39.5, rustc 1.94.1 | `run-debian-validation.sh` (SHA-256 `7e0c17db...7cb83`): `recovery::`, `operation::`, `branches::`, `push::`, `regression_tests::`, full suite | 28, 26 (+1 ignored), 60, 31, 15 passed; full 399 passed / 0 failed / 2 ignored; 41 323 Git processes, all 2.39.5 |

The four Unix-only tests (links, non-UTF-8 names) explain 399 against 395. Debian logs: `docs/gm110/debian-5fcd74f6/`.
Probe evidence: `docs/gm110/results/`.

No dependency was installed on Windows or WSL; the Tauri build libraries were installed in the throwaway container only.
Docker Desktop was stopped afterwards.

## After the Code Review (fix commit `8ac3d5c787b955bebde4c862fe65416d1298a0aa`)

| Environment | Checks | Result |
| --- | --- | --- |
| Windows 11, Git 2.51.0.windows.1 | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `npm test`, `npm run build`, `git diff --check 2f46883d..HEAD` | fmt ok, clippy clean, 404 passed / 0 failed / 2 ignored, 77 frontend tests passed, build ok, no whitespace error |
| WSL Ubuntu 24.04.4, Git 2.43.0 (clone removed afterwards) | fmt, clippy `--all-targets`, `cargo test` | fmt ok, clippy clean, 408 passed / 0 failed / 2 ignored |
| Docker Debian 12.13, Git 2.39.5 (same frozen runner, SHA-256 `7e0c17db...7cb83`) | `recovery::`, `operation::`, `branches::`, `push::`, `regression_tests::`, full suite | 36, 27 (+1 ignored), 60, 31, 15 passed; full 408 passed / 0 failed / 2 ignored; 41 258 Git processes, all 2.39.5 |

Debian logs: `docs/gm110/debian-8ac3d5c7/`. Docker Desktop was stopped afterwards.

## After the Ponytail Review (refactor commit `31464456`)

| Environment | Checks | Result |
| --- | --- | --- |
| Windows 11, Git 2.51.0.windows.1 | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `git diff --check` | fmt ok, clippy clean, 404 passed / 0 failed / 2 ignored, no whitespace error |
| WSL Ubuntu 24.04.4, Git 2.43.0 (clone removed afterwards) | fmt, clippy `--all-targets`, `cargo test` | fmt ok, clippy clean, 408 passed / 0 failed / 2 ignored |

No frontend file changed, so `npm test` and `npm run build` were not run again. The Debian run was not repeated: the
refactor changes no Git command line.
