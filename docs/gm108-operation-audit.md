# GM-108: operations in progress, audit and Continue / Skip / Abort probes (T5.2.1)

Task GM-108 (US5.2 / GM-39, Feature F5.2 / GM-19). Audit only: no product code changes. It maps what the Kotlin app and
the Rust backend do today with a merge, rebase, cherry-pick or revert in progress, measures Git's own behaviour on
throwaway repositories with three Git versions, and proposes the detection rule, the action matrix, the confirmation
levels and the backend/IPC contract that T5.2.2 (GM-109, detection backend), T5.2.3 (GM-110, Continue/Skip/Abort
backend), T5.2.4 (GM-111, UI) and T5.2.5 (GM-112, validation) will implement. Section 15 lists the points the owner
must settle before GM-109 starts. The F5.2 decisions D1 to D17 (GM-19, validated 2026-12-21) are the frame; where a
probe contradicts an assumption behind one of them, the section says so.

References, read only:

- Kotlin/JGit: `Isipharm/GitMiro:main@17ebdde538bb8d6be39b881e62b91949c72df804` (v2.0.3), read with `git show` in a
  local clone; no checkout, no execution of the app.
- Rust: `PierreOudin/GitMiro-rust:main@2f46883d4e9173a279a0964cbc732151ffa2121a` (US5.5 and GM-105 merged). Branch
  `feat/GM-39-operation-recovery` created from it for US5.2.
- Probes: [`docs/gm108/probe-ops.sh`](gm108/probe-ops.sh) (182 probes), runners
  [`run-wsl.sh`](gm108/run-wsl.sh) and [`run-docker.sh`](gm108/run-docker.sh), comparison
  [`compare.sh`](gm108/compare.sh). Results in [`docs/gm108/results/`](gm108/results/).

Probe ids (`d01`, `am23`, `ar32`...) refer to the script and to the result tables. "Lost" means the content Git had in
the working tree or index before the action is no longer there after it (the probe compares the file content).

## Contents

1. Environments and isolation
2. Results at a glance
3. What Kotlin does
4. What Rust already has
5. Detection: markers and priority rule
6. Continue, Skip, Abort: measured behaviour
7. Data-loss risks and confirmation levels
8. Non-interactive execution, hooks, signing and configuration (D14)
9. Timeouts and interruption (D15)
10. Proposed backend contract and IPC
11. Compatibility with the F5.1 mutations
12. Kotlin / Rust differences
13. Test scenarios for GM-109 and GM-110
14. Limits
15. Recommendations and decisions to validate before GM-109
16. Decisions validated by the owner

## 1. Environments and isolation

| Environment | Git | System | Script SHA-256 |
| --- | --- | --- | --- |
| Windows (reference product platform) | 2.51.0.windows.1 | Windows 11 26200, Git Bash (MSYS 3.6.4) | `47aa078a...` |
| WSL | 2.43.0 | Ubuntu 24.04.4, WSL2 kernel 6.6.87.2, Linux file system (`/tmp`) | `47aa078a...` |
| Docker | 2.39.5 | Debian 12.13, image `rust:1.94-bookworm` (already local, `--pull never`), `--network none`, user `gm108probe` | `47aa078a...` |

The full hash is `47aa078ab62c03a9b4b34cca76671dadd72e1bf713c44243ec00855735b22ed6` in the three `env.txt` files. The
script is copied before it runs (Windows: read-only copy in a scratch folder; WSL: `/tmp/gm108-<pid>`, read-only;
Docker: `/p/probe-ops.sh`, mode 555, never bind-mounted for execution), so editing the repository copy during a run
cannot change it. The versions are those printed by the Git that ran (`git version` in the header of each
`console.txt`), not assumed.

Isolation, in `probe-ops.sh` itself (lines 23-35):

- Every repository is created under a new, empty work directory (the script refuses a non-empty one); no user
  repository is used and there is no remote at all.
- `HOME`, `XDG_CONFIG_HOME`, `GNUPGHOME` point into the work directory; `GIT_CONFIG_NOSYSTEM=1`;
  `GIT_CONFIG_GLOBAL` is an empty file in it (only `init.defaultBranch`, `core.autocrlf=false`,
  `advice.detachedHead=false`). Every inherited `GIT_*` variable is unset, as are `EDITOR`, `VISUAL`, `GPG_TTY`,
  `SSH_AUTH_SOCK`, `SSH_ASKPASS`, `GCM_INTERACTIVE`.
- Identity `GM108 Probe <probe@example.invalid>`, fixed author and committer dates: object ids are the same on the
  three versions, which makes the outputs comparable line by line.
- Hooks: `core.hooksPath` of each fixture points to logging hooks (12 hook names); a hook fails or sleeps only when a
  probe sets `HOOK_FAIL` / `HOOK_SLEEP`. Editors are two scripts (`editor-ok` logs and exits 0, `editor-fail` exits
  1); `GIT_EDITOR` is always set except in the probes that study its absence. Signing uses fake `gpg.program`
  scripts (`gpg-ok` prints a fake signature and the `SIG_CREATED` status line, `gpg-fail` exits 2); no key, no agent,
  no real GPG or SSH configuration is read.
- Every Git action runs under `timeout` (60 s, 3 s or 15 s for the interruption probes) with stdin from `/dev/null`.
- Outputs are anonymized: the work directory reads `<W>` and the account name `<user>`.

Nothing was installed on Windows or WSL. Docker Desktop and the WSL distribution `Ubuntu` were started for this task
and stopped at the end (section 14).

Run it again (Git Bash, from the repository root):

```bash
cp docs/gm108/probe-ops.sh "$TMP/p.sh" && bash "$TMP/p.sh" "$TMP/gm108-win"   # Windows, about 30 min
bash docs/gm108/run-wsl.sh <out-dir>                                       # WSL Git 2.43, about 3 min
bash docs/gm108/run-docker.sh <out-dir>                                    # Debian Git 2.39.5, about 3 min
bash docs/gm108/compare.sh 2.39.5=<a>/results.tsv 2.43=<b>/results.tsv 2.51=<c>/results.tsv
```

A comma-separated list of probe ids as second argument of `probe-ops.sh` runs only those probes.

## 2. Results at a glance

182 probes per version, by category of the `results.tsv`: detection 51, merge 16, rebase 21, rebase apply backend 4,
cherry-pick 18, revert 10, configuration and non-interactive execution 23, data-loss risk 36 (actions whose purpose is
to measure what survives), interruption 3. Counters (verdict column of `results.tsv`):

| Verdict | Git 2.39.5 (Debian) | Git 2.43.0 (WSL) | Git 2.51.0 (Windows) |
| --- | ---: | ---: | ---: |
| Passed (invariants hold) | 146 | 146 | 146 |
| Expected refusals (Git refused and nothing changed, or the documented partial state) | 36 | 36 | 36 |
| Unexpected failures | 0 | 0 | 0 |
| Not applicable | 0 | 0 | 0 |
| Not run | 0 | 0 | 0 |
| Total | 182 | 182 | 182 |

A probe passes when every invariant written in it holds: the expected exit status class, the detected state after the
action, HEAD and refs, the file contents asserted, and, for every non-zero exit announced as a refusal, a byte-for-byte
identical snapshot before and after (HEAD, refs, operation files and their content, index with stages, porcelain v2
status with ignored files, hashes and content of every working tree file, stash list, last reflog entries). Data-loss
observations (`b.txt kept`, `b.txt LOST(...)`) are recorded as notes; they never change a verdict, they feed section 7.

How the final verdicts were reached, honestly: a first run on WSL (and a partial one on Windows) of the first version
of the script had 14 unexpected results. They were all wrong expectations or fixture mistakes, not Git divergences,
and each became a finding: plain `git rebase` writes `rebase-merge/interactive` (r01); `cherry-pick --continue` and
`revert --continue` never open the editor without a terminal (ac13, av10); a rebase records the signing choice at
launch (ar06); a rebase stop on an empty commit writes `CHERRY_PICK_HEAD` (r06); `cherry-pick --abort` after a manual
commit exits 0 without rewinding (ac25); reverting an already reverted commit leaves `MERGE_MSG` and no operation
(av09); `merge --no-overwrite-ignore` did not protect an ignored file (e17); plus a fixture whose edit stop conflicted
on the next step and a mailbox written to the wrong file. The final script records the observed behaviour; the
earlier runs are not kept as evidence.

Divergences between versions (`compare.sh`, full text in `results/comparison.md`):

- o11 (`rebase -r` stopped on a merge): Git 2.39.5 reports progress `7/9`, 2.43 and 2.51 `7/7` (the todo of a
  rebase with merges counts `label`/`reset` lines differently). Same markers, same detection. Progress shown to the
  user must therefore come from `msgnum`/`end` as written, never be checked against a computed count.
- e03b (no editor configured, `TERM=xterm`, no terminal): the result depends on whether `vi` is installed (absent in
  the Debian image: "cannot run editor"; WSL and Windows: vi starts, finds no terminal and fails). Not a Git
  difference; in every case `merge --continue` fails and the merge stays in progress.
- t02 (`merge --continue` sent SIGTERM while pre-commit sleeps): on Windows the hook log also shows
  `prepare-commit-msg`, and the sleeping pre-commit never logged its end: under Git Bash the signal stopped the hook
  script, and `git.exe` went on to the next hook before it stopped too. The final state is the same as on Linux (exit
  124, merge in progress, HEAD unchanged, no `index.lock`). This is an MSYS signal effect, not GitMiro's path
  (`taskkill /T /F` kills the whole tree at once, like t01, which is identical on the three versions); it confirms
  that after an interruption only a re-read of the state can say what happened.

Everything else (182 x verdict, exit code, detected state, changed or not, editor and hook calls, notes) is identical
across the three versions.

## 3. What Kotlin does

All paths under `D:\WS\GitMiro` at 17ebdde5: `app/...` = `app/src/main/kotlin/com/hugodehu/gitmiro/`, `data/...`,
`domain/...` likewise.

| Area | Source | Behaviour |
| --- | --- | --- |
| Detection | `data/.../mappers/RepositoryStateMapper.kt:12-27`, `domain/.../models/RepositoryState.kt:3-30` | JGit `repository.repositoryState`, mapped 1:1: SAFE, MERGING(_RESOLVED), CHERRY_PICKING(_RESOLVED), REVERTING(_RESOLVED), REBASING, REBASING_REBASING, APPLY, REBASING_MERGE, REBASING_INTERACTIVE, BISECTING, BARE. Unknown falls back to SAFE (`RepositoryOpenViewModel.kt:159-162`, with a TODO). JGit reads `rebase-merge/interactive` to tell REBASING_INTERACTIVE from REBASING_MERGE: since Git 2.26 every CLI rebase writes that file (r01), so every rebase started in a terminal shows as interactive. |
| Banner | `app/.../ui/RepositoryStateBanner.kt:39-65` | Merge, rebase, cherry-pick, revert only; no banner for APPLY (am), BISECTING, BARE. Merge title parsed from the message with a regex. Rebase "Commit n of m" from `rebase-merge/done` and `git-rebase-todo` (`GetRebaseProgressGitAction.kt:20-66`); `msgnum`/`end` not read; `rebase-apply` not read at all. |
| Conflicts | `RepositoryStateBanner.kt:47`, `StatusState.kt:51` | Count of unstaged entries of type CONFLICTING; no XY code. |
| Rebase actions | `ContinueRebaseGitAction.kt:12-16`, `SkipRebaseGitAction.kt:15-19`, `AbortRebaseGitAction.kt:12-16`, `RebaseStepResult.kt:14-33` | JGit `RebaseCommand` CONTINUE / SKIP / ABORT. Continue and Skip check the result (fix 225a596c); Abort's result is not checked (TODO). Interactive amend step: `ContinueRebaseUseCase.kt:30-43` starts a commit whose `Deferred` is never awaited before continuing. |
| Merge, cherry-pick, revert Abort | `data/.../git/repository/ResetRepositoryStateGitAction.kt:14-24` | Clears MERGE_MSG and MERGE_HEAD by hand, then JGit `reset --hard` to HEAD. CHERRY_PICK_HEAD and REVERT_HEAD are left to JGit's reset. Every tracked change in the working tree and index is discarded, related to the operation or not. |
| Merge, cherry-pick, revert Continue | `RepositoryStateBanner.kt:145`, `DoCommitGitAction.kt:37-68` | A plain JGit commit (`setAllowEmpty(amend or merging)`), hooks run by JGit (`AbortedByHookException` shown), signing from `commit.gpgSign` through JGit signers. For a cherry-pick or revert sequence, nothing continues the remaining commits. |
| Skip | `RepositoryStateBanner.kt:119-149` | Rebase only. |
| Message | `StatusViewModelExtender.kt:102-124`, `PersistCommitMessageGitAction.kt:16-19` | MERGE_MSG shown without `#` lines while merging, reverting or cherry-picking; written back while merging, rebasing or reverting (not cherry-picking). |
| Starting operations | `CherryPickCommitGitAction.kt:15-19`, `RevertCommitGitAction.kt:23-30`, `MergeBranchGitAction.kt:40-46` | Cherry-pick result ignored (a failed or conflicting pick is silent); revert and merge checked. |
| Confirmation | banner | None before Abort, Skip or Continue. |
| Refresh | `UseCaseExecutor.kt:117-139`, `ObserveRepositoryToRefreshUseCase.kt:63-131` | Abort/Skip/Continue refresh everything on success only; revert does not refresh the repository state. A file watcher refreshes on changes in the Git dir (MERGE_MSG/COMMIT_EDITMSG/SQUASH_MSG ignored), skipped while a task runs. |
| Concurrency | `InMemoryRepositoryStateRepository.kt:24-35` | No mutex around Git operations; tasks run on the tab scope, so two can overlap. |
| Dead code | `StatusPane.kt:716-838` | `MergeButtons`, `CherryPickingButtons`, `RebasingButtons`, `RevertingButtons` have no caller. |

## 4. What Rust already has

Rust references at `main@2f46883d`, `src-tauri/src/`.

| Responsibility | Where | What it does | Note for US5.2 |
| --- | --- | --- | --- |
| Git process | `lib.rs:47` `git_command` | `-c core.fsmonitor=false -c log.showSignature=false`, `GIT_TERMINAL_PROMPT=0`, stdin null, `CREATE_NO_WINDOW`. Hooks, signing and filters deliberately not hardened (comment lines 50-58). | No `GIT_EDITOR`: a Continue run through it would try `vi` and fail ("Terminal is dumb, but EDITOR unset" when `TERM` is unset or dumb, as for a GUI app; e03, e03b). |
| Timeouts | `lib.rs:38-44`, `execute` at `lib.rs:483` (loop at 380-430), `kill_process_tree` at `lib.rs:313` | 120 s default, 600 s for commits; on timeout the whole process tree is killed (`kill -9 -- -pgid` on Unix, `taskkill /T /F` on Windows). | Same kill as probes t01-t03 (process group, SIGKILL). |
| Merge detection | `lib.rs:730` `merge_in_progress` | `MERGE_HEAD` exists, via `.git/MERGE_HEAD` when `.git` is a directory, else `rev-parse --git-path`. Feeds `RepositoryStatus.merging` (`lib.rs:144`, `lib.rs:726`). | Only operation the UI knows. |
| Operation refusal | `branches.rs:575` `refusal` | One `rev-parse --path-format=absolute --git-path` call for 7 markers (MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD, rebase-merge, rebase-apply, sequencer, BISECT_LOG), then unverifiable changes and unmerged entries. Used by `branches::checked` (`branches.rs:564`: checkout, create, rename, delete, upstream), pull (`pull.rs:382`, `pull.rs:464`), tag checkout (`tags.rs:1334`). | Second detector, duplicate of `merge_in_progress` for MERGE_HEAD. Already per worktree. |
| Snapshot token | `branches.rs:192` `read`, `branches.rs:317` `fingerprint` | `gm87-v2 <root> <HEAD> <object id of (status v2 + content of changed and untracked files)>`; above 256 MiB, unverifiable and refused. | Skips `u` (unmerged) records (`branches.rs:333-341`): the content of a conflicted file is not covered (probe o14 shows the status line is unchanged after editing it). Operation markers are not covered either. |
| Conflicts | `lib.rs:559` `parse_status`, `lib.rs:612` | `u` records and `U` in XY become `StatusKind::Conflicting`; the XY code (UU, AA, DU...) is dropped. | XY to be exposed (AC 7 of US5.2). |
| Conflict resolution | `conflict_blocks.rs`, `conflict_side.rs` (GM-80, GM-81) | Block and whole-side resolution, snapshot token per conflict, backups in `<git-dir>/gitmiro/conflict-backups` (`conflict_blocks.rs:911`). "Current" = stage 2, "Incoming" = stage 3. | During a rebase, stage 2 is the rebased base (onto side) and stage 3 the commit being replayed: labels stay correct in Git's sense but need wording in US5.7. |
| Commit | `lib.rs:1811` `commit_changes`, `lib.rs:1730` `commit_message_path`, `lib.rs:1758` `commit_message_metadata` | `git -c user.name -c user.email commit [--allow-empty when merging] --file -`; draft from MERGE_MSG while merging (comments stripped), else COMMIT_EDITMSG. Hooks and signing run. | During a cherry-pick or revert the draft is COMMIT_EDITMSG although Git prepared MERGE_MSG; the Commit button concludes the pick or creates an extra commit inside a rebase (section 11). |
| Locks | `lib.rs:2066` `mutation`, `lib.rs:2167` `in_open_repository`, `lib.rs:2789` `no_pull_running` | One process-wide mutex for index/ref writers; refused while a pull or push runs; the open repository root is checked on every call. | Reuse as is. |
| Refresh | `src/App.tsx:1309` `refreshStatusAndDiff` on window focus (`App.tsx:420`), `open_repository` after mutations | Status (with `merging`) re-read on focus; full summary after an action. | An operation started in a terminal is seen at the next focus; no file watcher (Kotlin has one). |
| UI | `src/App.tsx:350, 629, 1850-1861` | "Commit merge" label, amend disabled while merging. | No banner, no other operation. |

Duplicates GM-109 should fold into one `operation.rs` (no refactoring done here):

1. `lib.rs:730` `merge_in_progress` and the marker loop of `branches.rs:575-601`: one detector, one `rev-parse` call.
2. `lib.rs:1722` `git_path` and the ad hoc `--git-path` calls (`branches.rs:593`, `push.rs:185-187`,
   `push_transport.rs:346`, `tags.rs:946`): one helper taking several names.
3. `commit_message_path` (`lib.rs:1730`) choosing MERGE_MSG from `merge_in_progress` only: should follow the detected
   operation (merge, cherry-pick, revert).
4. Conflict presence computed twice (`branches.rs:213-216` from status, `lib.rs:612` in `parse_status`): one parse
   that keeps XY.
5. HEAD readings (`branches.rs` `head`, `lib.rs` `history_head`, `current_branch`, pull and push readers): the operation
   snapshot needs HEAD symbolic and resolved together; reuse `branches::Head`.

## 5. Detection: markers and priority rule

### 5.1 What Git writes (identical on the three versions)

| State (probe) | Files present (`rev-parse --git-path`) | Git's own `status` text |
| --- | --- | --- |
| Merge conflict (m01) | MERGE_HEAD, MERGE_MSG, MERGE_MODE, AUTO_MERGE, ORIG_HEAD | "You have unmerged paths" |
| `merge --no-commit` (m02) | MERGE_HEAD, MERGE_MSG, MERGE_MODE, ORIG_HEAD | "All conflicts fixed but you are still merging" |
| `merge --autostash` conflict (m06) | + MERGE_AUTOSTASH | idem |
| `merge --squash` conflict (d09) | MERGE_MSG, SQUASH_MSG, AUTO_MERGE, no MERGE_HEAD | unmerged paths only |
| `stash pop` conflict (d08) | none; unmerged index entries; the stash entry is kept | unmerged paths only |
| Rebase, merge backend (r01), `-i` (r07), edit stop (r03), reword failure (r04) | `rebase-merge/` with `interactive`, `head-name`, `onto`, `orig-head`, `msgnum`, `end`, `done`, `git-rebase-todo`, `stopped-sha`...; REBASE_HEAD; MERGE_MSG on a conflict; `amend` at an edit stop | "interactive rebase in progress" for every rebase-merge run |
| Rebase stop on an empty commit (`--empty=ask`, r06) or a failed commit (signing, ar09) | rebase-merge/ + CHERRY_PICK_HEAD = the current step (last line of `done`), no unmerged entry | interactive rebase |
| Rebase `--autostash` (r08), `--update-refs` (r09) | + `rebase-merge/autostash`, + `rebase-merge/update-refs` | |
| `rebase -r` stopped on a merge (o11) | rebase-merge/ + MERGE_HEAD + MERGE_MODE; current step `merge` | |
| Rebase, apply backend (r02) | `rebase-apply/` with `rebasing`, `next`, `last`, `head-name`, `onto`, `orig-head`, patches; REBASE_HEAD | "You are currently rebasing" |
| `git am -3` conflict (o01) | `rebase-apply/` with `applying`, `next`, `last` | "You are in the middle of an am session" |
| Cherry-pick, one commit (c01) | CHERRY_PICK_HEAD, MERGE_MSG, AUTO_MERGE; no `sequencer/` | "You are currently cherry-picking" |
| Cherry-pick sequence (c02, c03) | + `sequencer/` (`todo`, `head`, `abort-safety`; `todo` lists the stopped commit and the rest) | |
| Cherry-pick of an already applied commit (c04) | CHERRY_PICK_HEAD, MERGE_MSG, no unmerged entry | |
| Sequence after a manual `git commit` (c05, v05) | `sequencer/` only | "Cherry-pick currently in progress" |
| `cherry-pick -n` conflict (c06) | MERGE_MSG, AUTO_MERGE, no CHERRY_PICK_HEAD | unmerged paths only |
| Revert (v01), sequence (v02, v03; + `sequencer/opts`) | REVERT_HEAD, MERGE_MSG, AUTO_MERGE | "You are currently reverting" |
| `revert -n` conflict (v06) | REVERT_HEAD (unlike `cherry-pick -n`) | |
| Revert of an already reverted commit (v04, av09) | MERGE_MSG only, no REVERT_HEAD (Git refuses with "nothing to commit") | |
| Bisect (o02) | BISECT_LOG, BISECT_START, BISECT_TERMS | "You are currently bisecting" |

Facts that shape the rule:

- `rebase-merge/interactive` is written by every merge-backend rebase (r01): a plain `git rebase` and `git rebase -i`
  cannot be told apart on disk, and need not be (same commands). Kotlin/JGit calls both "interactive".
- `git status` does not mention a cherry-pick started by hand inside a rebase stop (o12): GitMiro must read the
  markers itself, not parse Git's text.
- Per worktree (o03, o04): in a linked worktree `.git` is a file; `rev-parse --git-path rebase-merge` answers
  `.git/worktrees/<name>/rebase-merge`, and each worktree reports its own operation (merge in the main worktree,
  rebase in a linked one, nothing in a third). `merge --abort` in one worktree leaves the other's rebase alone (am32).
  `rev-parse --git-path` is the only reliable way; `lib.rs:733`'s `.git` directory shortcut is correct for the main
  worktree only, and falls back correctly otherwise.
- `index.lock` (o05) does not change the detected state; every action then fails with exit 128 and nothing changed
  (am30, am31, ar37, ar38, ac31).
- Stale or broken markers stay as they are: GitMiro never removes them.

### 5.2 Priority rule (implemented as `detect()` in the script, validated by the 51 detection probes)

1. Read in one call `rev-parse --path-format=absolute --git-path rebase-merge --git-path rebase-apply --git-path
   MERGE_HEAD --git-path CHERRY_PICK_HEAD --git-path REVERT_HEAD --git-path sequencer --git-path BISECT_LOG`, then the
   unmerged paths (`ls-files -u`, or the `u` records of the status already read).
2. Validate every `*_HEAD` present: its first line must resolve to a commit (`rev-parse --verify <id>^{commit}`).
   Otherwise: **unknown** (o09).
3. Both `rebase-merge/` and `rebase-apply/`: **ambiguous**.
4. `rebase-merge/`: requires `head-name`, `onto` and `git-rebase-todo` or `done`, else **unknown** (o08). Then
   **rebase** (backend merge), progress `msgnum`/`end`, stop kind: `conflict` (unmerged paths), `edit` (`amend`
   present), `uncommitted` (see 5), `other`.
5. Inside a rebase, CHERRY_PICK_HEAD equal to the current step (object of the last line of `done`) belongs to the
   rebase (stop `uncommitted`: empty commit, failed commit). Any other CHERRY_PICK_HEAD or a REVERT_HEAD:
   **ambiguous** (o12). MERGE_HEAD inside a rebase belongs to it only when the current step is a `merge` command
   (o11, `rebase -r`); otherwise **ambiguous** (o13, a merge started by hand at an edit stop).
6. `rebase-apply/`: `applying` = **am** (notice only, D5); `rebasing` = **rebase** (backend apply, progress
   `next`/`last`); neither = **unknown**.
7. No rebase: two of MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD = **ambiguous** (o06). MERGE_HEAD = **merge**;
   CHERRY_PICK_HEAD = **cherry-pick**; REVERT_HEAD = **revert** (with `sequence: n remaining` when `sequencer/todo`
   exists).
8. `sequencer/` without its `*_HEAD`: first verb of `sequencer/todo` `pick` = **cherry-pick stopped** (sequence
   waiting after a manual commit, c05), `revert` = **revert stopped** (v05), anything else = **unknown** (o10).
9. Otherwise: BISECT_LOG = **bisect** (notice only, D5); unmerged paths = **conflicts only** (stash pop, squash merge,
   `cherry-pick -n`); else **none**. Bisect is also reported as a flag next to another operation.

`unknown` and `ambiguous` carry the raw marker list so the UI can explain them; no action is offered (section 7.2).

## 6. Continue, Skip, Abort: measured behaviour

Results identical on 2.39.5, 2.43 and 2.51 unless noted. "Exit" is Git's status. Hooks as logged.

### 6.1 Merge (no Skip: `git merge --skip` is a usage error, exit 129, am11)

| Probe | Action and situation | Exit | After | Notes |
| --- | --- | --- | --- | --- |
| am01 | `merge --continue`, resolved and staged | 0 | none, 2 parents | Editor opened once on MERGE_MSG; hooks pre-commit, prepare-commit-msg, commit-msg, post-commit |
| am02 | `merge --continue`, unresolved | 128 | unchanged | |
| am03 / am04 / am05 | editor fails / pre-commit fails / commit-msg fails | 1 | merge, HEAD unchanged, index keeps the resolution | |
| am06 / am07 | signing program fails / succeeds | 128 / 0 | merge kept / signed merge commit | Signing read when continuing |
| am08 | Continue after `merge --no-commit` | 0 | merge commit | |
| am09 | `merge --continue --no-edit` | 129 | unchanged | Option refused |
| am10 | `git commit --no-edit` while merging | 0 | merge commit with MERGE_MSG's subject, no editor | Same hooks as `merge --continue` |
| e04 | `GIT_EDITOR=: git merge --continue` | 0 | merge commit, MERGE_MSG kept as written | |
| am20, am27 | `merge --abort` | 0 | none, HEAD = before the merge | |
| am28 | abort with `--autostash` | 0 | autostash re-applied, stash list empty | |
| am29 | Continue when the autostash no longer applies | **0** | merge commit made, then **conflicts only** (unmerged entries), stash entry kept | "Applying autostash resulted in conflicts. Your changes are safe in the stash." |
| am30, am31 | abort / continue with `index.lock` | 128 | unchanged | |
| am33 | `git -c submodule.recurse=false merge --abort` | 0 | none | `-c` accepted |
| am34 | `merge --abort --no-overwrite-ignore` | 129 | unchanged | Option refused |
| e18 | `merge --abort` | 0 | none | No hook runs |

### 6.2 Rebase, merge backend

| Probe | Action and situation | Exit | After | Notes |
| --- | --- | --- | --- | --- |
| ar01 | `rebase --continue`, resolved | 0 | done, branch rewritten | **Editor opened** (once) on the step's message; hooks prepare-commit-msg, post-commit, post-rewrite; **no pre-commit, no commit-msg** |
| ar02 | Continue, unresolved | 1 | unchanged | |
| ar03 | Continue with the resolution equal to HEAD | **0** | done, **commit silently dropped** (2 of 3 kept) | Nothing on stderr says so |
| ar04 | editor fails | 1 | rebase, unchanged | |
| ar05 / ar41 | pre-commit / commit-msg would fail | 0 | done | Those hooks do not run on rebase Continue |
| ar06 | `commit.gpgSign` set after the rebase started | 0 | done, **not signed** | The rebase recorded "no signing" at launch |
| ar07 / ar08 | signing set before launch, program OK / fails at Continue | 0 / 1 | signed / rebase kept (step 2/3, nothing lost) | |
| ar09 | launch with a failing signing program | 1 | rebase stopped at 1/3, stop `uncommitted` (CHERRY_PICK_HEAD of the step) | A rebase can stop without any conflict |
| ar10 | `rebase --skip` on a conflict | 0 | done, that commit dropped | |
| ar20 | `rebase --abort` | 0 | none, branch and HEAD back to before | |
| ar25 | abort with `--autostash` | 0 | autostash re-applied | |
| ar26 | Continue when the autostash no longer applies | **0** | rebase done, **conflicts only**, stash entry kept | Same as am29 |
| ar27 / ar28 | `--update-refs`: abort / continue | 0 / 0 | stacked branch untouched / moved to the rewritten commit | |
| ar29 / ar30 | edit stop: Continue / Skip | 0 / 0 | done; Skip at an edit stop keeps the edited commit (it is already made) | |
| ar31 | Continue after a reword whose editor failed | 0 | done | |
| ar32 | Continue, an untracked file collides with the next step | **1** | **step 2 committed**, stopped at 3/3, untracked file kept | Non-zero exit after a real change |
| ar33 | Continue, an **ignored** file collides with the next step | 0 | done, **ignored file overwritten** | |
| ar34 / ar35 / ar36 | `--continue --no-autostash` / `--no-update-refs` / `--no-autosquash` | 129 | unchanged | Options refused with `--continue` |
| ar37 / ar38 | abort / skip with `index.lock` | 128 | unchanged | |
| ar39 / ar40 | `--empty=ask` stop: Continue / Skip | 0 / 0 | done, empty commit dropped either way | |

### 6.3 Rebase, apply backend

| Probe | Action | Exit | After | Notes |
| --- | --- | --- | --- | --- |
| aa01 | Continue, resolved | 0 | done | Hooks applypatch-msg, pre-applypatch, post-applypatch, post-rewrite; no editor |
| aa02 | Continue with the resolution equal to HEAD | 1 | unchanged ("No changes - did you forget to use 'git add'?") | Unlike the merge backend |
| aa03 | Skip | 0 | done, commit dropped | |
| aa06 | Continue, pre-commit would fail | 0 | done | Not run |
| aa07 | Continue, untracked collision | 1 | step committed, stopped at 3/3, file kept | |

### 6.4 Cherry-pick

| Probe | Action and situation | Exit | After | Notes |
| --- | --- | --- | --- | --- |
| ac01 | `cherry-pick --continue`, one commit | 0 | none, new commit on HEAD | **No editor** (no terminal), hooks pre-commit, prepare-commit-msg, commit-msg, post-commit |
| ac02 | Continue, unresolved | 128 | unchanged | |
| ac03, ac26 | Continue when the result is empty | 1 | cherry-pick kept | Git refuses an empty pick |
| ac04 / ac27 | Skip (conflict / empty pick) | 0 | none, HEAD unchanged | |
| ac05 | Abort | 0 | none, HEAD unchanged | |
| ac13 | Continue with a failing editor | 0 | done | Editor not called |
| ac14 / ac15 / ac16 | pre-commit fails / signing fails / commit-msg fails | 1 / 128 / 1 | cherry-pick kept, HEAD unchanged | Signing read at Continue (ac32 signs) |
| ac20 / ac21 / ac22 | sequence: Continue / Skip / Abort | 0 | 3 picks / 2 picks / back to the original HEAD (first pick undone) | |
| ac24 | Continue a sequence stopped after a manual commit | 0 | remaining picks applied | |
| ac25 | **Abort** a sequence after a manual commit | **0** | sequence cleared, **HEAD not rewound** | "You seem to have moved HEAD. Not rewinding, check your HEAD!" |
| ac28 | Abort after `cherry-pick -n` conflict | 128 | unchanged | No operation to abort |
| ac29 | `--continue --no-rerere-autoupdate` | 128 | unchanged | Option refused |
| ac30 | sequence Continue, untracked collision | **128** | **step committed**, sequence stopped (`cherry-pick stopped`), file kept | |
| ac31 | sequence Abort with `index.lock` | 128 | unchanged | |

### 6.5 Revert

| Probe | Action | Exit | After | Notes |
| --- | --- | --- | --- | --- |
| av01 / av12 | Continue (one / sequence) | 0 | done | No editor without a terminal (av10) |
| av02 / av07 | Skip (one / sequence) | 0 | done, that revert dropped | |
| av03 / av06 | Abort (one / sequence) | 0 | HEAD back to before | |
| av08 / av11 | pre-commit fails / signing fails | 1 / 128 | revert kept | |
| av09 | revert of an already reverted commit | 1 | no operation, MERGE_MSG left behind | |

### 6.6 am and bisect

Detected (o01, o02), not acted on (D5). `am` shares `rebase-apply/` with the apply backend; only `applying` tells them
apart.

## 7. Data-loss risks and confirmation levels

### 7.1 What each action does to changes that are not the operation's

Probes make a change, then run the action, then read the file. "Before" = present before the operation started
(possible only where Git lets the operation start with it); "during" = made while the operation was stopped. The
conflicted file itself is listed as "resolution".

| Change | merge `--abort` | rebase `--abort` (both backends) | rebase `--skip` (both backends) | cherry-pick / revert `--abort` | cherry-pick / revert `--skip` |
| --- | --- | --- | --- | --- | --- |
| Unstaged change, before | kept (am21) | n/a: rebase refuses a dirty tree without autostash (e10) | n/a | kept (ac06) | not probed |
| Unstaged change, during | kept (am22) | **lost** (ar21, aa04) | **lost** (ar11, aa05) | kept (ac07, av04; sequence ac23) | kept (ac11) |
| Staged change, during | **lost**: index and file back to HEAD (am23) | **lost** (ar22) | **lost** (ar12) | **lost** (ac08, av05) | **lost** (ac12) |
| Staged, then modified again | refused, exit 128, nothing changed (am24) | not probed | not probed | not probed | not probed |
| Untracked file, during | kept (am25) | kept (ar23) | kept (ar13) | kept (ac09) | not probed |
| Resolution not staged | lost (am26) | lost (ar24) | lost (by design) | lost (ac10) | lost (by design) |
| Resolution staged | lost (am27) | lost | lost | lost | lost |
| Autostash | re-applied (am28) | re-applied (ar25) | kept for the end | n/a | n/a |

`merge --abort` and the cherry-pick/revert aborts behave as `git reset --merge`: unstaged changes survive, staged
ones do not. `rebase --abort` and `rebase --skip` behave as a hard reset of the tracked files: every tracked change
made during the stop is gone. Untracked files survive every action probed. A refused action (exit 128 on a staged then
modified file, `index.lock`, unresolved Continue) changed nothing, byte for byte.

Other risks measured:

- Continue can change the repository and still fail: rebase (ar32, aa07) and cherry-pick sequence (ac30) commit the
  current step, then stop on the next one (untracked collision) with exit 1 or 128.
- Continue can succeed and leave conflicts: autostash restoration (am29, ar26) exits 0, leaves unmerged entries and
  keeps the stash entry.
- Continue can silently drop the commit: merge-backend rebase when the resolution equals HEAD (ar03), or at an empty
  stop (ar39).
- Continue or a merge overwrites **ignored** files at paths the operation writes: rebase Continue (ar33), merge (e16),
  and merge even with `--no-overwrite-ignore` (e17, see 8.3).
- Abort can exit 0 without restoring: `cherry-pick --abort` after a manual commit inside the sequence (ac25).
- An external action between two reads (o15: `rebase --skip` in a terminal) changes the step, REBASE_HEAD and the
  progress; editing a conflicted file (o14) changes nothing in `git status` but the file content.

### 7.2 What GitMiro can know about an operation it did not start

Git keeps no record of the working tree at the start of an operation. For an operation started in a terminal, before a
restart, or by another tool, GitMiro can read only the current state: HEAD and ORIG_HEAD, the operation files (onto,
original head, todo, done, the stopped commit), the index stages and the working tree. It can say which paths differ
from HEAD, which are conflicted, which are untracked or ignored, and which paths the remaining steps will write
(`git diff-tree` of the todo commits), but not whether a change was made before or during the operation, nor whether it
is "related" to it. The confirmation therefore lists what the action will discard or overwrite, as facts, without
claiming an origin (D4's "changements locaux non liés" becomes "changes this action will discard").

### 7.3 Proposed levels

Standard confirmation: preview and Confirm button (F5.1 pattern). Reinforced: preview listing the affected paths, focus
on Cancel, and an explicit statement that the content cannot be recovered by GitMiro. Refusal: no action button, the
reason, and the manual recovery text.

| Situation | Continue | Skip | Abort |
| --- | --- | --- | --- |
| Merge, no change outside conflicted paths | standard | not offered | standard |
| Merge, staged changes outside conflicted paths | standard | not offered | **reinforced** (staged content lost) |
| Merge, a path staged and modified again | standard | not offered | refused by Git: pre-refuse with the path |
| Rebase, no change outside conflicted paths | standard; **reinforced** "this commit will be dropped" when the index equals HEAD (merge backend) | standard | standard |
| Rebase, tracked changes outside conflicted paths (staged or not) | standard | **reinforced** (lost) | **reinforced** (lost) |
| Cherry-pick / revert, staged changes outside conflicted paths | standard | **reinforced** | **reinforced** |
| Cherry-pick / revert, only unstaged changes outside | standard | standard | standard (kept) |
| Ignored files at paths the remaining steps write (rebase, sequences) | **reinforced** listing them | idem for the next step | n/a |
| Unresolved conflicts | refused (Git refuses: 128/1); conflict resolution offered | allowed | allowed |
| Autostash present | standard + "the autostash will be re-applied; if it conflicts, it stays in the stash" | idem | standard + "re-applied" |
| Empty pick or revert (c04) | refused ("empty"; Git refuses) with Skip suggested | standard | standard |
| Sequence stopped after a manual commit (c05, v05) | standard | not probed: not offered | refused (Git would exit 0 without rewinding, ac25); manual recovery text |
| Rebase stop `uncommitted` (empty commit, failed signing/hook) | standard (Git commits or drops as configured) | standard | per row "tracked changes" |
| `rebase -r` stopped on a merge (`rebase+merge`) | not probed: not offered until GM-110 probes it | idem | idem |
| am, bisect | notice only (D5) | | |
| Conflicts only (stash pop, squash, `cherry-pick -n`) | resolution only; no operation action | | |
| `revert -n` conflict (REVERT_HEAD, no commit intended) | not probed: notice only until GM-110 | | |
| Ambiguous or unknown | refused, markers listed, manual recovery text | | |
| `index.lock` present | refused ("another Git process is running or crashed"); GitMiro never deletes it | | |

No reset as an Abort mechanism, no automatic rollback, no automatic second action (no Continue after Skip, no stash
pop after an autostash conflict).

## 8. Non-interactive execution, hooks, signing and configuration (D14)

### 8.1 Editor

- `merge --continue` and merge-backend `rebase --continue` open the editor (am01, ar01). `cherry-pick --continue`,
  `revert --continue` and the apply backend do not when stdin is not a terminal (ac13, av10, aa01).
- With no editor configured: `TERM` unset or `dumb` (a GUI app) gives "Terminal is dumb, but EDITOR unset" and the
  operation stays in progress (e03); with a terminal type but no terminal, `vi` runs and fails, or is missing (e03b).
- `GIT_EDITOR` overrides `core.editor` (e01); `core.editor` is used when `GIT_EDITOR` is absent (e02).
- `GIT_EDITOR=:` keeps the prepared message (MERGE_MSG for merge and picks, `rebase-merge/message` for a rebase step)
  (e04). `merge --continue` has no `--no-edit` (am09); `git commit --no-edit` concludes a merge with the same hooks
  (am10).

Recommendation: every Continue runs with `GIT_EDITOR=:` (and `GIT_SEQUENCE_EDITOR=:` as a guard) set on that call
only, never in the user's config. A message edited in GitMiro is written to MERGE_MSG before Continue for merge,
cherry-pick and revert (what `write_commit_message` already does for merges); a rebase step keeps its message (reword
is US5.14).

### 8.2 Hooks and signing

| Command | Hooks run | Signing |
| --- | --- | --- |
| `merge --continue`, `git commit` while merging | pre-commit, prepare-commit-msg, commit-msg, post-commit | `commit.gpgSign` read at Continue (am06, am07) |
| `cherry-pick --continue`, `revert --continue` | pre-commit, prepare-commit-msg, commit-msg, post-commit | read at Continue (ac15, ac32, av11) |
| `rebase --continue` (merge backend) | prepare-commit-msg, post-commit, post-rewrite; not pre-commit nor commit-msg (ar05, ar41) | **recorded at launch** (ar06 to ar09) |
| `rebase --continue` (apply backend) | applypatch-msg, pre-applypatch, post-applypatch, post-rewrite | not probed |
| `merge --abort`, `rebase --abort`, `cherry-pick --abort`, `--skip` of a single pick | none (e18, ar20, ac04, ac05) | n/a |
| `rebase --skip`, sequence `--skip` | only those of the steps applied afterwards (ar10, ac21) | as for Continue |
| Launching a merge | pre-merge-commit, prepare-commit-msg, commit-msg, post-merge (e16) | |

A failing hook or signing program leaves the operation in progress with HEAD unchanged and the resolution staged
(am04 to am06, ac14 to ac16, av08, av11, ar08). GitMiro must show Git's message and the state re-read, never "done".
Hooks and signing are never bypassed (`--no-verify`, `--no-gpg-sign` are not used). For a rebase, signing cannot be
changed at Continue: the preview states what the rebase recorded.

### 8.3 Options of D14, measured

| Option | At launch | With `--continue` / `--skip` / `--abort` |
| --- | --- | --- |
| `--no-autostash` | overrides `rebase.autoStash=true` (e10: dirty tree refused, nothing changed) | **usage error 129** (ar34) |
| `--no-update-refs` | overrides `rebase.updateRefs=true` (e12) | **129** (ar35) |
| `--no-autosquash` | overrides `rebase.autoSquash=true` in `-i` (e15) | **129** (ar36) |
| `--no-overwrite-ignore` | accepted by `merge`, **but the ignored file is overwritten anyway** with the default `ort` strategy (e17, all three versions) | **129** with `merge --abort` (am34) |
| `--no-rerere-autoupdate` | not probed at launch | **128** with `cherry-pick --continue` (ac29) |
| `-c rerere.autoUpdate=false` | keeps a replayed resolution unstaged: the conflict stays visible (e06), while `rerere.autoUpdate=true` stages it silently (e05) | accepted (global option) |
| `-c submodule.recurse=false` | accepted | accepted (am33); effect on submodules not probed (US5.15) |
| `merge.verifySignatures=true` | refuses an unsigned merge at launch (e07) | ignored by Continue (e08) |
| `rebase.autoStash=true` | creates `rebase-merge/autostash` (e09) | n/a |
| `rebase.updateRefs=true` | writes `rebase-merge/update-refs` (e11) | n/a |
| `rebase.autoSquash=true` | squashes in `-i` (e14); not in a plain rebase on these versions (e13) | n/a |

Consequences: the D14 command-line options are launch options. They belong to the Stories that start operations
(US5.9 merge, US5.10 rebase, US5.11 pull, US5.13 cherry-pick/revert, US5.14 interactive rebase) and must not be passed
to US5.2's Continue/Skip/Abort, which accept only global `-c` settings (`rerere.autoUpdate=false`,
`submodule.recurse=false`). Settings already recorded by Git in the operation files (autostash, update-refs,
signing, empty handling, strategy) are honoured by Continue and cannot be changed by it. `--no-overwrite-ignore` gives
no protection with merge-ort: GitMiro needs its own check of ignored files at the paths an operation will write.

## 9. Timeouts and interruption (D15)

| Probe | Interruption | Result |
| --- | --- | --- |
| t01 | `merge --continue` killed (SIGKILL to the process group, as `kill_process_tree` does) while pre-commit sleeps | exit 137, merge still in progress, HEAD unchanged, no `index.lock` left |
| t02 | same with SIGTERM | exit 124, same state |
| t03 | `rebase --continue` with a sleeping commit-msg hook | the hook is not run by rebase (8.2): completed normally |

On Windows (Git 2.51) the same probes end in the same states (`results/windows-git-2.51/probes/t01` to `t03`); under
Git Bash a SIGTERM let `git.exe` run one more hook before stopping (t02, section 2). Not covered: a kill while Git writes the
index or a ref (milliseconds, not reproducible by a timer); then `index.lock` or `<ref>.lock` may remain. GitMiro must
treat it like o05: show it, refuse actions, never delete it. Proposal per D15: no user cancel for Continue/Skip/Abort;
the existing commit timeout (600 s, `GIT_COMMIT_TIMEOUT`) for Continue (it runs hooks and signing), 120 s for Skip
and Abort; after a timeout, outcome `Unknown` with the state re-read and shown.

## 10. Proposed backend contract and IPC

Design only; nothing implemented. Names are proposals for GM-109/GM-110.

### 10.1 Module

`src-tauri/src/operation.rs`: one detector (section 5.2) used by status, branch actions, pull, tag checkout and the
new commands; replaces `merge_in_progress` and the marker loop of `branches::refusal` (which keeps its messages and
calls the detector).

### 10.2 State (read-only, part of `RepositoryStatus` and `RepositorySummary`)

```rust
#[serde(tag = "kind", rename_all = "snake_case")]
enum Operation {
    None,
    ConflictsOnly,
    Merge { head: Commit, merge_heads: Vec<Commit>, autostash: bool },
    Rebase { backend: Backend /* merge | apply */, branch: Option<String>, onto: Commit, orig_head: String,
             step: Option<Step /* done, total */>, current: Option<Commit>, stop: Stop, autostash: bool,
             update_refs: bool, merge_step: bool /* rebase -r */ },
    CherryPick { current: Option<Commit>, remaining: Option<u32>, stopped_after_commit: bool },
    Revert { current: Option<Commit>, remaining: Option<u32>, stopped_after_commit: bool, no_commit: bool },
    Am { step: Option<Step> },            // notice only
    Ambiguous { markers: Vec<String> },   // no action
    Unknown { markers: Vec<String>, reason: String },
}
enum Stop { Conflict, Edit, Uncommitted, Other }
struct OperationState {
    operation: Operation,
    bisect: bool,
    conflicts: Vec<Conflict /* path, xy: "UU"|"AA"|"DU"|"UD"|"AU"|"UA"|"DD", stages: [bool; 3] */>,
    index_locked: bool,
    actions: Actions,      // Continue / Skip / Abort: Available { level } | Refused { code, message } | NotOffered
    token: String,         // "gm109-v1 ..." see 10.4
}
```

`Commit` = object id and subject. `actions` is computed by the backend from the matrix of section 7.3; the frontend
only displays it.

### 10.3 Commands

| Command | Input | Output | Writes |
| --- | --- | --- | --- |
| `refresh_repository_status`, `open_repository` (existing) | path | status with `operation` | nothing |
| `prepare_operation_action` | path, `action: "continue" \| "skip" \| "abort"`, `token` | `Preview { action, operation, level, effects: [{path, effect: "discarded" \| "overwritten_ignored" \| "kept"}], message: Option<String>, notes, confirmation_id, token }` or a refusal | nothing |
| `confirm_operation_action` | path, `confirmation_id`, `message: Option<String>` (merge, cherry-pick, revert Continue only) | `Outcome` | Git |

The frontend never sends a command, an argument, an option or a path for Git. The backend maps (detected kind,
action) to one fixed argument vector:

| Kind | Continue | Skip | Abort |
| --- | --- | --- | --- |
| merge | `git -c rerere.autoUpdate=false -c submodule.recurse=false merge --continue` with `GIT_EDITOR=:` (MERGE_MSG written first when a message is given) | none | `git ... merge --abort` |
| rebase (both backends) | `git ... rebase --continue`, `GIT_EDITOR=:`, `GIT_SEQUENCE_EDITOR=:` | `git ... rebase --skip` | `git ... rebase --abort` |
| cherry-pick | `git ... cherry-pick --continue`, `GIT_EDITOR=:` | `git ... cherry-pick --skip` | `git ... cherry-pick --abort` |
| revert | `git ... revert --continue`, `GIT_EDITOR=:` | `git ... revert --skip` | `git ... revert --abort` |

All through `git_command()` (no shell, no window), with the GM-80 identity handling for commits (`-c user.name`,
`-c user.email` when GitMiro supplies them), never `--no-verify`, `--no-gpg-sign`, `--force`, `--quit` or
`reset`.

### 10.4 Snapshot and token

Covered: HEAD (symbolic ref and id), every ref (`for-each-ref`, `refs/stash` included), ORIG_HEAD; the detected
operation and the content of its files (`*_HEAD`, MERGE_MSG, MERGE_MODE, MERGE_AUTOSTASH; for `rebase-merge/`:
`head-name`, `onto`, `orig-head`, `msgnum`, `end`, `done`, `git-rebase-todo`, `stopped-sha`, `amend`, `autostash`,
`update-refs`; for `rebase-apply/`: `next`, `last`, `head-name`, `onto`, `orig-head`; `sequencer/todo`, `head`,
`abort-safety`); the index with stages (`ls-files -s` hash); status v2 with untracked files; the content of every
changed, **unmerged** and untracked file (the GM-87 fingerprint extended to `u` records, o14); the names of ignored
files at paths the remaining steps write; the stash list; `index.lock` presence. The token is the object id of that
serialization, like `gm87-v2`, prefixed `gm109-v1`, with the same 256 MiB limit (unverifiable means refused).

Not covered and stated: file system attributes Git ignores, ignored files elsewhere, other worktrees (their own
state), submodule contents (US5.15).

### 10.5 Sequence under the lock

1. `prepare`: read the state, compute the action and its effects, store `{confirmation_id, action, token}` (one
   pending action at a time, like `pending_pull`).
2. `confirm`: take the mutation lock, refuse if a pull or push runs, read the state again, compare the token:
   different, or a different kind/action, gives `Refused { code: "stale" }` and a new preview. Then run the one Git
   command, read the state again, release the lock.
3. Outcome from the state re-read, never from the exit code alone:
   - `Completed { state }`: exit 0 and no operation left (or the next stop of a sequence/rebase: `Stopped`).
   - `Stopped { state, reason: conflict | edit | uncommitted | untracked_collision | hook_or_signing | editor }`:
     the operation is still there, at the same or a later step (ar32, ac30: later step with a non-zero exit).
   - `CompletedWithConflicts { state, stash }`: exit 0 and conflicts only, autostash kept (am29, ar26).
   - `Refused { code, message }`: Git exited non-zero and the state re-read equals the one before (verified, not
     assumed).
   - `FailedPartway { before, after, stderr }`: non-zero exit and a different state that is not a recognised stop.
   - `Unknown { state }`: timeout or kill; state re-read and shown.
   - `NotRewound` for ac25 is prevented by refusing that Abort (7.3).
4. The page reloads the summary (`open_repository`) after every outcome, as for the F5.1 actions.

### 10.6 Concurrency windows that remain

The mutation lock serializes GitMiro's own writers only. Git CLI in a terminal, an IDE, or another GitMiro instance
can still: change the repository between the re-read under the lock and the spawn (milliseconds); edit working tree
files while Git runs (Git locks only the index and refs it writes); run its own operation command in the same
worktree after GitMiro's re-read. Git's `index.lock` makes the second writer fail rather than interleave (o05, am30).
The outcome classification (10.5 step 3) is what keeps GitMiro honest in these cases: it reports what it reads after,
and never claims a result it did not observe. GitMiro does not watch files (Kotlin does); an external change is seen
at the next focus refresh or prepare.

## 11. Compatibility with the F5.1 mutations

| Existing action | Today | Proposal |
| --- | --- | --- |
| Branch checkout, create+switch, rename, delete, upstream (`branches::checked`) | refused on 7 markers or conflicts | unchanged behaviour, through `operation::detect`; also refuse on `ambiguous`/`unknown` and `index.lock` |
| Pull (`pull.rs:382, 464`) | refused likewise | unchanged |
| Tag checkout (`tags.rs:1334`) | refused likewise | unchanged |
| Tag create/delete, remote add/update/remove, fetch | allowed during an operation | allowed (no index or HEAD change) |
| Push (`push.rs`) | **allowed** during an operation | decision needed (15, A9): refuse pushing the branch being rebased |
| Stage, unstage, partial staging, conflict resolution | allowed | allowed: they are how an operation is completed; their tokens are per file |
| Commit (`commit_changes`) | merge: "Commit merge" (concludes it); cherry-pick/revert: commits with the COMMIT_EDITMSG draft, which concludes the pick (sequence: leaves `cherry-pick stopped`); rebase stop: creates an extra commit | merge: Commit becomes Continue (same Git effect, MERGE_MSG draft); cherry-pick/revert: Commit replaced by Continue; rebase: Commit disabled except amend at an edit stop (decision A8) |
| Commit message draft | MERGE_MSG while merging, else COMMIT_EDITMSG | MERGE_MSG while merging, cherry-picking or reverting |
| `RepositoryStatus.merging` | boolean | kept for compatibility during US5.2, derived from `operation`, removed when the UI uses `operation` |

## 12. Kotlin / Rust differences

| Topic | Kotlin 17ebdde5 | Rust today | US5.2 proposal |
| --- | --- | --- | --- |
| Abort of merge, cherry-pick, revert | `reset --hard` + manual MERGE_HEAD/MERGE_MSG removal: every tracked change lost | none | native `--abort` (D4). Measured: unstaged changes now kept (am22, ac07, av04), staged changes still lost (am23, ac08, av05): the confirmation must say so |
| Abort of rebase | JGit ABORT, result unchecked | none | native `rebase --abort`; still discards every tracked change (ar21, ar22): reinforced confirmation |
| Skip | rebase only | none | rebase, cherry-pick, revert (native) |
| Continue of a sequence | plain commit, rest of the sequence never applied | Commit concludes only the current pick | native `--continue` |
| Rebase kinds | REBASING_MERGE vs INTERACTIVE from `interactive` (always present) | none | one "rebase", backend merge or apply |
| Rebase progress | `done`/`git-rebase-todo`, merge backend only | none | `msgnum`/`end` and `next`/`last` |
| am, bisect | no banner | refused by branch actions | notice only (D5) |
| Nested / contradictory markers | first JGit state wins | refused by branch actions | ambiguous, no action |
| Worktrees | JGit per repository | per worktree via `--git-path` | per worktree |
| Hooks and signing | JGit hooks and signers | Git CLI | Git CLI, never bypassed; rebase signing recorded at launch |
| Confirmation | none | n/a | preview + standard/reinforced levels |
| Concurrency | none | mutation lock + token | lock + operation token + re-read |
| Refresh | file watcher; on success only | focus + after actions | same as Rust today, outcome always followed by a reload |
| Cherry-pick start | result ignored | n/a | US5.13 |

## 13. Test scenarios for GM-109 and GM-110

Rust tests on temporary repositories (fixtures of `probe-ops.sh` ported to the existing test helpers), run on Windows
2.51, WSL 2.43 and Debian 2.39.5.

GM-109 (detection, read-only):

1. Each row of 5.1: kind, backend, progress, stop, current commit, remaining count (d01-d09, m01-m06, r01-r09,
   c01-c06, v01-v06, o01, o02).
2. Linked worktrees: per-worktree result, `.git` file (o03, o04).
3. Ambiguous and unknown: o06, o08, o09, o10, o12, o13; o11 recognised as rebase with a merge step.
4. Stale markers ignored and left in place: o07 (REBASE_HEAD alone), v04 (MERGE_MSG alone).
5. XY codes for every conflict kind (UU, AA, DU, UD, AU, UA, DD) and stages.
6. Token changes on: conflicted file content (o14), external step (o15), marker content, `index.lock`.
7. `branches::refusal` still refuses with its current messages; `merging` still set.
8. Nothing written by detection (snapshot equality, `--no-optional-locks`).

GM-110 (actions):

1. The action matrix of 7.3 for every kind (available, refused, not offered) from the state.
2. Each probe of 6.1-6.5 as a test: outcome kind, HEAD, refs, index, files, stash, before/after snapshot.
3. Data-loss table 7.1: the preview lists exactly the paths the action discards; after Confirm, kept paths are
   byte-identical.
4. Stale token between prepare and confirm (external `git add`, external `rebase --skip`): refused, nothing changed.
5. Hook and signing failures (am04-am06, ac14-ac16, av08, av11, ar08): `Stopped`, nothing claimed.
6. Partial progress (ar32, ac30) and autostash conflicts (am29, ar26): `Stopped` / `CompletedWithConflicts`.
7. `index.lock`: refused before Git runs; never deleted.
8. Timeout: a sleeping hook beyond a test timeout gives `Unknown`, state re-read (t01).
9. Command vectors: no frontend-provided argument reaches Git (unit test on the mapping).

## 14. Limits

- Kotlin was read, not run (JGit hooks, JGit reset on CHERRY_PICK_HEAD/REVERT_HEAD, watcher timing not observed).
- Not probed: Skip of a stopped sequence after a manual commit; actions on `rebase -r` merge stops; `revert -n`
  actions; staged-then-modified files with rebase and picks; signing with the apply backend; submodules
  (`submodule.recurse` effect), LFS, sparse checkout, partial clones; a kill during an index or ref write; Git 2.44 to
  2.50 (the three versions agree, so the GM-105 builds were not needed); macOS (not used, as requested).
- The fake GPG program proves that Git calls the signing program and honours its failure; it does not exercise real
  GPG or SSH signing.
- The Windows run uses Git Bash (MSYS) to drive `git.exe`; GitMiro spawns `git.exe` directly. Process-kill semantics
  differ (MSYS `timeout` vs `taskkill /T /F`); both left the operation intact here.
- Evidence committed: `results/<env>/{env.txt,console.txt,results.tsv}` for the three versions and the full probe
  folders (snapshots, commands, outputs) of the risk, interruption and contradictory-state probes for Windows 2.51.
  The other folders are reproducible with the script and were not committed (about 2.5 MB per version).
- Environment handling: Docker Desktop and WSL `Ubuntu` were stopped at the end; the containers ran with `--rm`; the
  WSL temporary folders were removed; the Windows scratch folders are in the session scratchpad.

## 15. Recommendations and decisions to validate before GM-109

Recommended defaults are in bold; each is the proposal above.

| # | Question | Recommendation |
| --- | --- | --- |
| A1 | Rebase kinds | **One "rebase" state** (backend merge or apply shown as detail); no "interactive" label, since Git cannot tell. |
| A2 | Ambiguous / unknown / nested states | **No action, markers and manual instructions shown**; GitMiro never repairs or deletes a marker. |
| A3 | Abort confirmation (D4 refined by measures) | **Reinforced when Abort will discard content**: staged changes outside conflicted paths for merge/cherry-pick/revert, every tracked change for rebase; listed as "will be discarded", without claiming they are unrelated (7.2). Standard otherwise. |
| A4 | Skip for cherry-pick and revert (Kotlin had none) | **Offer it** (native, US5.2 AC 2), reinforced when staged changes exist. |
| A5 | Rebase Continue whose resolution equals HEAD (silent drop, ar03) | **Allow, with a reinforced "this commit will be dropped" preview** (Skip has the same effect). |
| A6 | Editor and message | **`GIT_EDITOR=:` on every Continue**; editable message for merge, cherry-pick, revert written to MERGE_MSG first; rebase step messages unchanged (reword in US5.14). |
| A7 | Merge Continue command | **`merge --continue`** with `GIT_EDITOR=:` (same hooks as `git commit`, refuses when nothing is in progress); the existing "Commit merge" path becomes this action. |
| A8 | Commit button during operations | **Merge, cherry-pick, revert: replaced by Continue; rebase: disabled except amend at an edit stop.** |
| A9 | Push during an operation | **Refuse pushing the branch a rebase is rewriting**; other pushes allowed. (Or leave push unchanged: owner's call.) |
| A10 | D14 options | **Not passed to Continue/Skip/Abort** (rejected by Git, 129/128); only `-c rerere.autoUpdate=false -c submodule.recurse=false`. Launch options move to the launching Stories. |
| A11 | `--no-overwrite-ignore` ineffective with merge-ort | **GitMiro checks ignored files at the paths an operation writes** (rebase Continue/Skip, sequences, and later merge/pull) and asks a reinforced confirmation; D14's reliance on the option is dropped. |
| A12 | Sequence stopped after a manual commit | **Continue offered; Abort refused** (Git exits 0 without rewinding, ac25); Skip not offered until probed. |
| A13 | `rebase -r` merge stops, `revert -n` | **Notice only until GM-110 probes their actions.** |
| A14 | Autostash conflict after Continue | **Outcome "completed, autostash kept in stash@{n} with conflicts"**; no automatic pop or drop (US5.8 handles the stash). |
| A15 | Timeouts (D15) | **600 s for Continue, 120 s for Skip/Abort, no cancel button**; `Unknown` outcome with state re-read; `index.lock` never deleted. |
| A16 | Operation detection refresh | **Status refresh on focus (existing) carries the operation**; no file watcher in US5.2. |
| A17 | `RepositoryStatus.merging` | **Kept, derived from the operation, until the UI migrates** (GM-111). |

## 16. Decisions validated by the owner

On 2026-12-21 the owner validated GM-108 (closed Done / Quality Gate Passed) and the arbitrations A1 to A17 of section
15, with the wording below. They form the contract of US5.2 as a whole; GM-109 implements only the detection and the
data it needs. Sections 1 to 15 are kept as observed and proposed.

| # | Validated decision |
| --- | --- |
| A1 | One Rebase state, with backend and stop metadata when available. |
| A2 | No action offered on an unknown, ambiguous, inconsistent or unsupported state. |
| A3 | Reinforced confirmation for Abort as soon as a loss is possible or the origin of the changes is uncertain. |
| A4 | Skip available for cherry-pick and revert in the states the probes demonstrated. |
| A5 | Rebase Continue allowed, with a reinforced warning when a commit may be dropped; never announce a certain drop without proof. |
| A6 | `GIT_EDITOR=:` for Continue, controlled handling of editable messages, hooks respected. |
| A7 | `merge --continue` replaces Commit merge. |
| A8 | Commit becomes Continue for merge, cherry-pick and revert; disabled during a rebase except at an identified Edit stop, which allows Amend. |
| A9 | Push and publication of the branch being rewritten refused; independent actions kept when they are shown to be harmless. |
| A10 | No D14 option that the recovery commands reject; only the demonstrated temporary settings, notably `rerere.autoUpdate=false` and `submodule.recurse=false`. |
| A11 | Collisions with ignored and untracked files checked; reinforced confirmation when the possible losses are identified and can be shown; refusal when their extent cannot be assessed reliably; the probe observations are not generalised. |
| A12 | After a manual commit inside a sequence: Continue as probed, Abort refused, Skip unavailable until further validation. |
| A13 | Notice only for merge stops of `rebase -r` and for `revert -n`, until the GM-110 probes. |
| A14 | A distinct outcome for an autostash conflict, with no automatic pop or drop. |
| A15 | Timeout 600 s for Continue, 120 s for Skip and Abort; no local user cancel; unknown outcome and re-read after an interruption. |
| A16 | Refresh on focus and re-read before any mutation. |
| A17 | `RepositoryStatus.merging` kept for now and derived from the new state. |
