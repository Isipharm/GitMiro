# GM-110: secure Continue, Skip and Abort backend

> Changed by issue #130: an action runs at the click, as in the original app. `run_operation_action` takes the step that
> the page shows and, once a refusal has said what would be lost, what the user agrees to lose.
> `prepare_operation_action`, `confirm_operation_action`, the token, the risk levels and the acknowledgements (sections
> 4 and 6) are gone; the action matrix and the outcomes still hold.

T5.2.3 of US5.2 (GM-39), F5.2 (GM-19). Backend only: no page uses these commands yet (GM-111). Sources: the GM-108
audit (`docs/gm108-operation-audit.md`, risks A1 to A17, decisions D1 to D15), the GM-109 detector
(`docs/gm109-operation-detection.md`) and the decisions B1 to B7 validated by the owner (section 13 of the GM-109
document).

Code: `src-tauri/src/recovery.rs` (preparation, confirmation, execution, readback), `recovery_tests.rs`, the commit
guard in `commit_changes` (`lib.rs`), the push guard in `push.rs`, small additions to `operation.rs` (raw state files,
`rewritten_branches`) and `branches.rs` (fingerprint of unmerged files).

## Contents

1. [Decisions B1 to B7 and how they are applied](#1-decisions-b1-to-b7-and-how-they-are-applied)
2. [Complementary probes](#2-complementary-probes)
3. [Architecture](#3-architecture)
4. [IPC contract](#4-ipc-contract)
5. [Action matrix](#5-action-matrix)
6. [Snapshot and confirmation](#6-snapshot-and-confirmation)
7. [Effects and data-loss protection](#7-effects-and-data-loss-protection)
8. [Hooks, signing, configuration and timeouts](#8-hooks-signing-configuration-and-timeouts)
9. [Outcomes](#9-outcomes)
10. [F5.1 interactions](#10-f51-interactions)
11. [Concurrency windows](#11-concurrency-windows)
12. [Tests and validation](#12-tests-and-validation)
13. [Contract for GM-111](#13-contract-for-gm-111)
14. [Restrictions and open points](#14-restrictions-and-open-points)
15. [Code review fixes](#15-code-review-fixes)
16. [Ponytail Review simplifications](#16-ponytail-review-simplifications)
17. [Decisions validated by the owner](#17-decisions-validated-by-the-owner)

## 1. Decisions B1 to B7 and how they are applied

| | Decision | Implementation |
| --- | --- | --- |
| B1 | A single revert and a `revert -n` are indistinguishable: never create a commit that may not be wanted. | Probes g01, g02 (same markers, same `MERGE_MSG`) and g05 (Continue of a `revert -n` commits the pre-staged change). Continue of a single revert is refused (`revert_intent_unknown`); Skip and Abort stay, with the pre-staged changes listed as discarded (g03, g04). |
| B2 | `cherry-pick -n` and `revert -n` sequences are notices only. | `Notice::NoCommit` refuses the three actions (`no_commit_sequence`). g10 to g13 confirm the state. |
| B3 | Amend only at an identified edit stop, of the commit Git stopped at. | `commit_refusal`: during a rebase, an amend needs `stop = edit` and `head_moved = false`; a plain commit is refused at every stop (since GM-112; it was accepted at an edit stop before). Continue at an edit stop with staged changes and HEAD moved is refused (g33). |
| B4 | No extrapolation from the merge backend to the apply backend. | Apply backend: Continue and Skip only at a conflict stop (g25 to g29, aa01 to aa03), Continue refused with nothing staged (aa02), Abort always offered. Its remaining patches are not read: the paths of every commit of the rebased range are the collision bound. |
| B5 | Keep the GM-109 path resolution. | `operation::Paths` and its 12 `--git-path` names are reused; no `.git` shortcut. Release measurement left to GM-112. |
| B6 | Compute A5 and A11 during the preparation. | A5: `commit_may_be_dropped` risk (reinforced level). A11: collisions computed from the paths the remaining steps write (section 7). |
| B7 | Detect `exec`/`x` in an external interactive rebase; never run or edit the todo. | Any `exec` line in `git-rebase-todo` (remaining or rescheduled, g40 to g44) refuses Continue and Skip (`exec_pending`); Abort stays (g41 runs none). The todo is read, never written. Full support: GM-121. |

## 2. Complementary probes

`docs/gm110/probe-actions.sh` (66 probes g01 to g88, GM-108 harness, frozen SHA-256 `4bf40f35...5a74`), run on
throwaway repositories with fictitious identities, independent configuration (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`)
and test hooks; exec fixtures only append to a witness file inside the fixture. Runners: `run-wsl.sh`,
`run-docker.sh`; comparison: `compare.sh`.

| Environment | Git | Result |
| --- | --- | --- |
| Windows 11, Git Bash | 2.51.0.windows.1 | 57 pass, 9 expected refusals, 0 unexpected |
| WSL Ubuntu 24.04.4 | 2.43.0 | 57 pass, 9 expected refusals, 0 unexpected |
| Docker `rust:1.94-bookworm`, Debian 12.13 | 2.39.5 | 57 pass, 9 expected refusals, 0 unexpected |

Evidence (anonymized): `docs/gm110/results/<environment>/{env.txt,console.txt,results.tsv}` and
`docs/gm110/results/comparison.md`. Two differences only: `AUTO_MERGE` at an apply stop on 2.51 (not a marker), and
g85 on Windows, where `timeout` under Git Bash does not stop the native `git.exe` (harness limit; the production kill
path is validated by a Rust test, section 12).

What the probes established and the backend relies on:

| Probes | Finding | Consequence |
| --- | --- | --- |
| g03, g04, g12, g26 | Abort or Skip of a pick, revert or apply rebase drops pre-staged changes (index back to HEAD). | Listed as `discarded`, reinforced level. |
| g05, g61, g32 | Continue commits whatever is staged: into the step (g61), into the stopped commit at an edit stop (g32). | `committed_into_step`, `amended_into_commit`. |
| g15, g16 | Skip after a manual commit in a sequence: "nothing to skip", exit 128. | Skip not offered there. |
| g20 to g22 | `rebase -r` merge stop: the three actions work. | Kept notice-only: collisions of a merge step are not computed (open point). |
| g33, g36, g60 | Continue refused by Git with HEAD moved plus staged changes, or with unstaged changes. | Refused before launch, same reason. |
| g37, g38 | A later step that becomes empty stops a sequence (g37) and is dropped by a rebase (g38). | `commit_became_empty` detail; `later_steps_may_be_dropped` risk. |
| g40 to g44 | Continue and Skip run remaining and rescheduled exec lines; a rescheduled one is at the top of the todo. | Scanning `git-rebase-todo` is sufficient (B7). |
| g25, g50, g51, g53, g56, g57 | Ignored files are overwritten; an ignored folder where a file comes is emptied. | `overwritten_ignored`; a folder holding ignored files is refused. |
| g52, g54, g55 | Untracked files block Git, sometimes after earlier steps. | `blocks_untracked`, reinforced. |
| g65, g66 | An autostash that cannot be applied stays in the stash, exit 0. | `autostash_kept` detail. |
| g70 to g72 | `index.lock` refuses every action without change. | Refused before launch; the lock is never removed. |
| g73 to g80 | Hooks and signing programs appear in trace2 (`child_class` `hook` with `hook_name`; signing as `-bsau` or `-Y sign`). | Outcome details `hook_rejected`, `signature_failed` without parsing messages. |
| g85 to g88 | A killed Continue can leave a partial state: steps committed, branch rewritten with the rebase directory still present, merge commit made. | A timeout is always `unknown`, then read back. |

## 3. Architecture

`recovery.rs` keeps the steps apart:

1. `observe`: GM-109 detection with its raw state files (`detect_with_files`), `symbolic-ref HEAD`, HEAD id,
   `for-each-ref` of every ref, `ls-files -s`, `status --porcelain=v2 --untracked-files=all`, the content fingerprint
   of changed, unmerged and untracked files (`branches::fingerprint`), `config --list`. All read-only
   (`--no-optional-locks`, no index refresh, `hash-object` without `-w`), with replace refs and lazy fetch disabled.
2. `static_refusal` / `offers`: the matrix from the detected state alone (section 5). `RepositoryStatus` carries
   `operation_actions`.
3. `assess`: what the content decides (conflicts, exec lines, todo commands, staged and unstaged changes, collisions,
   risks), producing effects, risks and refusals.
4. `prepare`: stores the observation behind a token when nothing refuses.
5. `confirm`: token, re-observation, comparison, message check and write, one native command, readback, `classify`.

No frontend code was changed.

## 4. IPC contract

Both commands take `path` (the open repository, resolved by `in_open_repository`) and `action`, one of `"continue"`,
`"skip"`, `"abort"`. The page never sends a Git command, a path inside `.git` or a Git argument.

### `prepare_operation_action({ path, action })` -> `Preparation`

Read-only, not under the mutation lock. A confirmable preparation replaces the pending one (one at a time). `Err`
(a string) only when the repository is not the open one or cannot be read.

```json
{
  "token": "uuid v4, or null when refused",
  "action": "continue",
  "repository": "<worktree root>",
  "worktree_git_dir": "<this worktree's Git directory>",
  "head": "<id or null>",
  "head_ref": "refs/heads/<name> or null (detached)",
  "operation": { "kind": "rebase", "...": "GM-109 OperationState, conflicts included" },
  "command": "git rebase --continue",
  "message": "<message Git will use, without the comments it adds, or null>",
  "message_editable": false,
  "level": "standard | reinforced | null when refused",
  "effects": [{ "path": "b.txt", "path_bytes": [98, 46, 116, 120, 116], "effect": "discarded" }],
  "risks": [{ "code": "commit_may_be_dropped", "commit": { "id": "...", "subject": "..." } }],
  "refusals": [{ "code": "unresolved_conflicts", "message": "..." }]
}
```

- `effect`: `discarded`, `committed_into_step`, `amended_into_commit`, `overwritten_ignored`, `blocks_untracked`.
- `risks[].code`: `commit_may_be_dropped` (with `commit`), `commit_skipped` (with `commit`), `later_steps_may_be_dropped`,
  `autostash_reapplied`, `update_refs`, `signing`.
- `refusals[].code`: `no_operation`, `ambiguous`, `unknown`, `conflicts_only`, `am`, `bisect`, `rebase_merge_step`,
  `no_commit_sequence`, `not_offered`, `index_locked`, `unresolved_conflicts`, `nothing_to_continue`,
  `revert_intent_unknown`, `manual_commit_in_sequence`, `head_moved_since_sequence`, `exec_pending`,
  `todo_not_analyzable`, `unstaged_changes`, `staged_changes_at_stop`, `edit_head_moved_with_staged_changes`,
  `staged_and_modified`, `directory_collision`, `unverifiable`; at confirmation also `stale`, `token_unknown`,
  `action_mismatch`, `invalid_message`, `git_not_started`.
- `message_editable` is true for Continue of a merge, cherry-pick or revert sequence.

### `confirm_operation_action({ path, action, token, message })` -> `Outcome`

Under the mutation lock; `Err` while a pull, push (`no_pull_running`) or fetch (`no_fetch_running`) runs, or when the
repository is not the open one. `message` is optional: null, or equal to the prepared one, means Git's own message.

```json
{
  "kind": "completed | stopped | refused | failed_partway | unknown",
  "action": "continue",
  "details": [{ "kind": "new_conflict" }, { "kind": "hook_rejected", "hook": "pre-commit" }],
  "refusal": { "code": "stale", "message": "..." },
  "command": "git merge --continue",
  "exit_code": 1,
  "stdout": "...",
  "stderr": "...",
  "before": { "head": "...", "head_ref": "...", "stash": "...", "operation": { "kind": "merge", "...": "..." } },
  "after": { "head": "...", "head_ref": "...", "stash": null, "operation": { "kind": "none", "...": "..." } },
  "differences": { "head": true, "head_ref": false, "refs": ["refs/heads/main"], "operation_files": true,
                   "index": true, "worktree": false }
}
```

- `details[].kind`: `new_conflict`, `advanced_partially`, `hook_rejected` (`hook`), `signature_failed`,
  `commit_became_empty`, `autostash_kept` (`stash`, `conflicts`), `timeout`, `no_expected_effect`,
  `readback_failed` (`message`), `message_written`, `git_refused`.
- `refused`: nothing ran, `refusal` set, `command`, `exit_code`, `before`, `after` null.
- `stdout` and `stderr` are Git's, for display only (bounded by `collect_output`); the kind never depends on them.

## 5. Action matrix

Static (from the state; `operation_actions` lists what passes):

| State | Continue | Skip | Abort |
| --- | --- | --- | --- |
| No operation, conflicts only, am, bisect, ambiguous, unknown | refused | refused | refused |
| Merge | yes | not offered (no `merge --skip`) | yes |
| Rebase, merge backend, conflict / uncommitted / edit stop | yes | yes | yes |
| Rebase, merge backend, other stop (`break`, failed exec, failed pick) | yes | not offered | yes |
| Rebase, apply backend, conflict stop (resolved or not) | yes | yes | yes |
| Rebase, apply backend, other stop | not offered | not offered | yes |
| `rebase -r` stopped on a merge | refused (notice) | refused | refused |
| Cherry-pick (single or sequence) | yes | yes | yes |
| Revert sequence | yes | yes | yes |
| Single revert | yes (refused by B1 until issue #60) | yes | yes |
| Sequence after a manual commit | yes | not offered | refused (A12) |
| `--no-commit` sequence | refused (B2) | refused | refused |

A conflict stop includes a resolved one: no unmerged path left but `REBASE_HEAD` names the current step.

Dynamic (from the content, at preparation and again at confirmation):

| Refusal | Actions | Source |
| --- | --- | --- |
| `index.lock` exists | all | g70 to g72 |
| unmerged paths | Continue | Git refuses |
| exec line in the rebase todo | Continue, Skip | B7, g40 to g44 |
| `merge`, `reset` or unknown todo command; unresolvable todo id | Continue, Skip | collisions not computable |
| nothing staged for a pick, or for an apply step | Continue | ac03, aa02, g37 |
| unstaged tracked changes (merge-backend rebase) | Continue | g36, g60 |
| HEAD moved at an edit stop with staged changes | Continue | g33 |
| staged changes at an other stop (not a resolved conflict) | Continue | not demonstrated |
| the commit would be left out, none is made yet and the next one is a squash or a fixup: it would go into the commit the rebase starts from | Continue, Skip | issue #62 |
| path staged then modified again (`reset --merge`) | merge Abort, pick and revert Skip and Abort | am24 |
| HEAD moved since the sequence's last step (`abort-safety`) | Abort | ac25 |
| folder holding ignored or unlisted files where a file is written | the action | g53 |
| path not representable, file unreadable, output too large | the action | `unverifiable` |

## 6. Snapshot and confirmation

The snapshot is compared whole and byte for byte: root, resolved state paths, symbolic HEAD, HEAD id, every ref with
its id and symref target, every state file's raw content (markers, `MERGE_MSG`, rebase and sequencer files, todo,
autostash, signing option), the full index with modes, ids and stages, the raw status, the content fingerprint, the
configuration, and the `hash-object` of every ignored file the action would overwrite. It never relies on names,
XY codes, sizes or timestamps: a file edited again with the same status line, a different resolution with the same
path, or a changed ignored file all make it stale.

`confirm`, with the mutation lock held by the caller and no fetch, pull or push running:

1. Takes the pending preparation only if the token and the repository match; otherwise `token_unknown`, the pending one
   kept. A matching token is consumed whatever follows (single use). Another action: `action_mismatch`.
2. Observes and assesses again: any refusal is returned as is (the state may now be refused for its own reason).
3. Compares the new snapshot with the stored one: any difference is `stale`.
4. Checks an edited message (at most 1 MiB, no NUL, not blank); refused for an action that takes none.
5. Writes the message only when it was edited, or when Git must not take its lines that start with `#` for comments
   (issue #94: it then goes without the comments of Git, and ends with two blank lines, which tell the next preparation
   that every `#` in it belongs to the message), in `MERGE_MSG`, or `rebase-merge/message` for a rebase: a regular file
   or absent, never through a link. Then observes again: that observation, written message included, is the baseline of
   the readback, so a Git that refuses without changing anything is still `stopped` / `git_refused`. From here the
   outcome of an edited message reports `message_written`. If the observation fails or Git cannot be started, the file
   is put back as the preparation read it and the confirmation is refused (`unverifiable`, `git_not_started`); only if
   that write fails is the outcome `failed_partway` with `message_written`. A file the preparation could not read is
   never replaced.
6. Runs the one native command, reads back, classifies.

Tokens are UUID v4 kept in `AppState.pending_recovery`; the page cannot forge one. Two confirmations of one token are
serialized by the mutation lock; the second finds it consumed.

## 7. Effects and data-loss protection

Each change is put in one class; nothing is called unrelated without proof.

| Class | How it is known |
| --- | --- |
| staged | status `X != .`; both paths of a rename |
| unstaged | status `Y != .` |
| unmerged / manual resolution | status `u` records; resolution content in the index and fingerprint |
| untracked | status `?` |
| ignored | on disk at a written path, not in the index, not untracked |
| the operation's own result | staged path whose index id equals the incoming version (merged head, picked commit, reverted commit's parent): not listed |
| unknown origin | any other staged change: listed |

Effects per action (paths listed, level reinforced when any is listed):

| Action | Discarded | Other effects |
| --- | --- | --- |
| Merge Abort, pick / revert Skip and Abort (`reset --merge`) | staged changes not the operation's own, unmerged paths | collisions with the paths a sequence's later steps write or the sequence start restores |
| Rebase Skip and Abort (`reset --hard`) | staged and unstaged changes, unmerged paths | collisions with the paths written: later steps (Skip), `HEAD..orig-head` (Abort) |
| Continue (rebase, pick, revert) | nothing | `committed_into_step` (staged path the current commit does not change, g61), `amended_into_commit` (edit stop, g32), collisions with later steps |
| Merge Continue | nothing | none (the index is the commit) |

Collisions are checked at every written path and its parent folders: an ignored file is `overwritten_ignored`, an
untracked file or a folder holding only untracked files is `blocks_untracked`, a folder holding anything the status
does not list (ignored files, empty folders) is refused. `--no-overwrite-ignore` is not relied on (it does not exist
for these commands). Later steps of a sequence are included (remaining todo commits, `diff-tree -m`; for the apply
backend, the whole rebased range).

Never done: automatic stash or backup, `reset --hard` or any substitute for a native action, cleanup or rollback after
a failure, removal of state files, of `index.lock` or of a stash, `git clean`, persistent configuration changes.

## 8. Hooks, signing, configuration and timeouts

- Command: `git -c rerere.autoUpdate=false -c submodule.recurse=false -c commit.status=false
  <merge|rebase|cherry-pick|revert> --continue|--skip|--abort`, plus `git_command`'s own `-c core.fsmonitor=false
  -c log.showSignature=false`, `GIT_TERMINAL_PROMPT=0`, no window on Windows, stdin closed. Options Git recorded for the
  operation (strategy, signing, `--empty`, `--update-refs`, reschedule) are left alone. No implicit network:
  `GIT_NO_LAZY_FETCH=1`.
- An interactive rebase GitMiro started with messages that have lines starting with `#` leaves `gitmiro-hashes` in
  `rebase-merge` (issue #62): the command then also gets `-c core.commentChar=<U+0001>`, as at its start, so that Git
  removes its own comments from the messages, and not these lines. So does Continue when the message to commit has such
  lines, whatever started the operation, and then until its end (issue #94). It does not when the message is not UTF-8,
  nor when the configuration has another comment character or a `commit.cleanup` that keeps the comments: the message is
  then shown, and committed, as its file has it.
- While it does, a comment that a `prepare-commit-msg` hook adds with a `#` stays in the message.
- Editor: `GIT_EDITOR=:` and `GIT_SEQUENCE_EDITOR=:` keep Git's message (D14).
- Hooks run; they are never bypassed. Signing runs as configured or recorded (`gpg_sign_opt`, `commit.gpgSign`); it is
  never disabled. A `signing` risk is shown when it will run (`commit.gpgSign` read as Git reads booleans: last value
  wins, a bare key is true).
- Trace2: `GIT_TRACE2_EVENT` points at a file in the system temporary directory, read line by line (at most 64 MiB;
  non-UTF-8 bytes replaced, a cut or invalid line skipped) and deleted after the action. Failed hooks and signing
  programs become outcome details.
- Timeouts: Continue 600 s (`GIT_COMMIT_TIMEOUT`), Skip and Abort 120 s (`GIT_TIMEOUT`). On expiry
  `kill_process_tree` stops Git and its children (`taskkill /T /F` on Windows); the outcome is `unknown`, the
  repository read back, nothing retried. There is no cancel button.

## 9. Outcomes

From the observation before, the observation after, the exit status and the trace (never Git's text):

| Condition | Kind | Details |
| --- | --- | --- |
| Pre-launch refusal (token, stale, invalid message, matrix, Git not started) | `refused` | `refusal` |
| Timeout, or Git could not be waited for | `unknown` | `timeout` |
| Readback failed | `unknown` | `readback_failed` |
| Exit non-zero, nothing changed | `stopped` | `git_refused`, hook / signature |
| Exit non-zero, same operation at a regular stop (new conflict, empty step, edit stop) | `stopped` | `new_conflict`, `commit_became_empty`, `advanced_partially` |
| Exit non-zero, something changed otherwise | `failed_partway` | `advanced_partially`, hook / signature |
| Exit 0, operation over, Abort back at `orig-head` / sequence start / unchanged HEAD | `completed` | `autostash_kept` if so |
| Exit 0, Abort without that restoration | `failed_partway` | `no_expected_effect` |
| Exit 0, same operation, changed | `stopped` | as above |
| Exit 0, same operation, unchanged | `failed_partway` | `no_expected_effect` |
| Anything else (another operation, conflicts left without operation) | `unknown` | |

A completed Abort is only announced when HEAD and its branch are verified, never from the exit status.

## 10. F5.1 interactions

| Mutation | During an operation |
| --- | --- |
| Push of a branch a rebase is rewriting (any worktree), including the branches `--update-refs` will move (`rebase-merge/update-refs`) | Refused at preparation and again under the mutation lock just before the push, also when the push was prepared before the rebase started (A9, test `a_branch_being_rebased_is_never_pushed_even_when_prepared_before`). Reported as a security refusal, not a stale preview. |
| Push of another branch, tag publication | Allowed. |
| Pull | Unchanged: requires a current branch (detached during a rebase) and the mutation lock. |
| Status refresh (not under the mutation lock) | `git --no-optional-locks status`: it never takes `index.lock`, so it cannot make a running action stop or a confirmation see a transient lock. |
| Fetch | Allowed (remote-tracking refs only); a running fetch refuses a confirmation. A fetch that moves a ref between preparation and confirmation makes it stale. |
| Branch and tag checkout, branch actions | Unchanged GM-87 / GM-103 refusal on any operation marker. |
| Commit | A8/B3 guard (section 1). Since GM-112 a merge, cherry-pick or revert takes no ordinary commit or amend either: `docs/gm112-operation-validation.md`, section 14. |
| Staging, unstaging, conflict resolution | Allowed (needed to resolve); any such change makes a pending preparation stale. |
| Linked worktrees | Each worktree prepares and confirms its own operation (`worktree_git_dir`); `rewritten_branches` scans every worktree for A9. |

GM-98 and GM-103 protections are kept: the push snapshot, its revalidation and its pinned destination are unchanged.

## 11. Concurrency windows

No atomicity is claimed. GitMiro's own writers are excluded by the mutation lock and the network-operation checks.
Remaining windows, outside GitMiro:

- A terminal, IDE or scheduled Git process can change the repository between the comparison (step 3) and Git's
  start (step 6): milliseconds, not detected. Git's own `index.lock` serializes index writers from then on.
- The same applies between the push's last check and its transport start (A9).
- A process can change files while the readback runs: the outcome may then be `unknown` or name a difference GitMiro did
  not cause.
- A pull or fetch in another worktree that moves a branch being rebased elsewhere requires Git's
  `--ignore-other-worktrees` and is not prevented by GitMiro.

## 12. Tests and validation

Rust tests (`recovery_tests.rs`, 35 tests, plus one A9 test in `push_tests.rs` and the paths cache test in
`operation_tests.rs`), on throwaway repositories produced by Git itself:

- matrix and status `operation_actions`; notices (`rebase -r` merge step, ambiguous, `--no-commit` sequence);
- merge Continue (with and without an edited message, invalid messages), Abort with listed discarded paths, am24;
- tokens: forged, other repository, other action, reused, replaced by a later preparation;
- stale: worktree content with the same status line, index, resolution content, ref, `MERGE_MSG`, configuration,
  untracked file, operation replaced, operation gone, HEAD moved at an edit stop, ignored file changed;
- `index.lock` at preparation and at confirmation, left in place;
- rebase Continue (completed, new conflict, dropped commit with reinforced risk), unstaged refusal, staged change
  committed into the step, Skip and Abort with discarded paths, apply backend, exec lines, edit stops (amend effect,
  HEAD moved), commit guard;
- collisions: ignored file overwritten (and stale when it changes), untracked file blocking, ignored folder refused;
- kept autostash; cherry-pick sequence Continue, Skip, Abort; empty pick; single revert Abort;
- rejecting hook (`stopped`, `hook_rejected`, no difference), failing signature (`signature_failed`), timeout through
  the production path (`unknown`, read back);
- linked worktree, linked `MERGE_MSG` (Unix), trace2 and status parsing units;
- every pre-launch refusal checks that no file of the repository folder changed.

Validation on product SHA `5fcd74f6`: Windows Git 2.51
(fmt, clippy `--all-targets`, full `cargo test`, `npm test`, `npm run build`, `git diff --check`), WSL Git 2.43 (fmt,
clippy, full `cargo test`), Debian 12 Git 2.39.5 in Docker (`docs/gm110/run-debian-validation.sh`: `recovery::`,
`operation::`, `branches::`, `push::`, `regression_tests::`, full suite). Results: `docs/gm110/validation.md`.

## 13. Contract for GM-111

- Show the buttons listed in `RepositoryStatus.operation_actions` (next to `operation`); they refresh with the
  status.
- On click, call `prepare_operation_action`; show `refusals` (no token) or the preview: operation, step, current
  commit, `command`, `message` (editable when `message_editable`), `effects` grouped by `effect` with full paths, and
  `risks`. When `level` is `reinforced`, focus Cancel and require an explicit confirmation of the listed paths.
- Confirm with `confirm_operation_action` and the token, at most once; never retry automatically. Any action of the
  user that changes the repository (staging, resolving, editing a file) makes the token stale: prepare again.
- Render the outcome by `kind` and `details`; show `stderr` as Git's text only. After `unknown`, refresh the status and
  say the result could not be established; never claim a rollback.
- Keep using `merging` only until the page reads `operation` (A17).

## 14. Restrictions and open points

- `rebase -r` merge stops stay notice-only although g20 to g22 succeed: the collisions of a merge step are not
  computed. Enabling them needs an owner decision (and the paths of the merge commit's parents).
- Skip is not offered after a manual commit inside a sequence (Git has nothing to skip); Abort is refused there.
- The apply backend's collision bound is the whole rebased range (may over-list).
- Unresolved conflicts are listed as `discarded` for Skip and Abort even when untouched (over-listing, safe side).
- `exec`, `merge`, `reset` and `label`-based todos (full interactive support) are GM-121.
- The Windows probe harness cannot interrupt `git.exe` (g85); the interruption behaviour on Windows rests on the Rust
  timeout test through `kill_process_tree`.
- Release-build measurement of the observation cost: GM-112.

## 15. Code review fixes

One Code Review ran on the branch (high effort, ten findings). All were fixed, each with a regression test:

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| 1 | A Continue with an edited message refused by Git was `failed_partway` (the written `MERGE_MSG` counted as a change). | The readback baseline is observed after the write. | `an_edited_message_refused_by_a_hook_is_a_stop_without_change` |
| 2 | Skip at an edit stop announced `commit_skipped`; Git keeps that commit (ar29, ar30). | No `commit_skipped` at an edit stop. | `skip_at_an_edit_stop_keeps_the_commit` |
| 3 | Every status refresh spawned `rev-parse --git-path`. | `Paths::read` keeps the resolution per worktree root, keyed on what `.git` is (a folder, or the bytes of a `gitdir:` file); no `.git` shortcut (B5). | `cached_state_paths_follow_a_recreated_worktree` |
| 4 | A9 ignored the branches of `--update-refs`. | `rewritten_branches` adds the refs of `rebase-merge/update-refs`. | `update_refs_branches_count_as_rewritten` |
| 5 | The status refresh, outside the mutation lock, could take `index.lock`. | `--no-optional-locks` on the status. | `a_status_refresh_never_writes_the_index` |
| 6 | `commit.gpgSign` as a bare key, or overridden, was misread. | Git's boolean rules. | `config_booleans_follow_git` |
| 7 | A `noop` todo line was refused as unknown. | `command_name` knows `noop`. | `a_noop_line_is_a_known_todo_command` |
| 8 | Pick and revert Skip and Abort were offered with a path staged then changed again; Git refuses. | `staged_and_modified` for every `reset --merge` action. | `pick_skip_and_abort_refuse_a_path_staged_then_changed_again` |
| 9 | Git not started after the message write was reported as a readback failure. | `MERGE_MSG` put back, refused as `git_not_started`. | `a_message_git_cannot_use_is_put_back` |
| 10 | A trace over the limit or with non-UTF-8 bytes was dropped whole. | Read line by line, lossy. | `trace_events_name_failed_hooks_and_signing_programs` |

## 16. Ponytail Review simplifications

One Ponytail Review ran on `20bf0a95` (seven findings, no correctness or security finding). All were applied in one
refactor commit, without a behavior change:

| # | Simplification |
| --- | --- |
| 1 | One helper (`read_input`) for the read-only Git calls of `read`, `resolve` and `paths_output`. |
| 2 | `ls-files -s` is parsed once per observation (`Observed.tracked` and `Observed.merged`). |
| 3 | `Differences` is compared to its default instead of a field-by-field `any()`. |
| 4 | `autostash_id` takes the first autostash file present (only the running operation's file exists). |
| 5 | The `message_not_used` outcome is built from `refused()` with struct update syntax. |
| 6 | `Run.success` is gone: the exit code says it. |
| 7 | `revert` and `noop` are entries of the todo command table instead of a special case. |

## 17. Decisions validated by the owner

On 2026-12-22 the owner validated GM-110 (closed Done / Quality Gate Passed) and settled the open points of section 14
before GM-111:

| # | Validated decision |
| --- | --- |
| C1 | A `rebase -r` stopped on a merge stays notice only, without any action: the protection against file collisions is not established well enough. Extended support moves to GM-121. |
| C2 | Continue of a single revert stays refused; no UI confirmation works around it. The improvement moves to GM-118. Lifted by issue #60: GitMiro starts reverts itself, and the confirmation shows the message and lists what else is staged. |
| C3 | The GM-110 reviews are done and kept. No new review during GM-111; the final validation of the Story stays in GM-112. |
| C4 | The conservative over-listing of affected files is accepted. The messages tell certain losses from potential ones. |
| C5 | The concurrency limits of section 11 are kept; no further atomicity is announced. |
