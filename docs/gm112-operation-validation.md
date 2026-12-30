# GM-112: global validation of US5.2, final fixes and reviews

> Since issue #130, an action runs at the click: what is below on the preparation and the acknowledgements is history.
> `docs/gm112/e2e-recovery.mjs` checks the same recoveries with today's page, and no longer takes the focus of the
> desktop.

T5.2.5 of US5.2 (GM-39), F5.2 (GM-19). Closes the work of GM-108 (audit), GM-109 (detection), GM-110 (Continue, Skip,
Abort) and GM-111 (UI) before the pull request. Windows 11 is the reference; WSL and Debian run the Rust suite. Nothing
here comes from a Mac.

Evidence: `docs/gm112/`. Every repository of the tests is temporary, with a fictitious identity.

## Contents

1. [Checklist](#1-checklist)
2. [Commits: product, reviewed, final](#2-commits-product-reviewed-final)
3. [HEAD moved in a terminal](#3-head-moved-in-a-terminal)
4. [Conformity matrix](#4-conformity-matrix)
5. [Environments and results](#5-environments-and-results)
6. [Windows Release E2E](#6-windows-release-e2e)
7. [Git invariants](#7-git-invariants)
8. [US5.1 non-regression](#8-us51-non-regression)
9. [Release measures](#9-release-measures)
10. [Accessibility](#10-accessibility)
11. [Final reviews](#11-final-reviews)
12. [Limits](#12-limits)
13. [Waiting for a human decision](#13-waiting-for-a-human-decision)
14. [Last targeted fixes](#14-last-targeted-fixes)
15. [First CI: the Windows failure](#15-first-ci-the-windows-failure)

## 1. Checklist

- [x] GM-111 closed, GM-112 started, P2 identity task created (Notion)
- [x] HEAD refresh defect reproduced on `ca3d42a9`, fixed, tested, measured
- [x] `RepositoryStatus.merging` removed
- [x] GM-39 criteria checked against code, tests and E2E
- [x] Windows: frontend, fmt, clippy, full Rust suite, Release build, MSI, NSIS
- [x] WSL Git 2.43 and Debian Git 2.39.5: full Rust suite on the same `src-tauri` tree
- [x] Windows Release E2E: GM-111 replayed, GM-112 added
- [x] US5.1 E2E replayed (GM-89, 94, 95, 99, 100, 103)
- [x] One Code Review, one Ponytail Review, fixes, final checks
- [x] Draft pull request
- [x] Last targeted fixes asked by the owner (section 14): ordinary commit, `(detached)`, amend draft, M3 test; everything
  replayed on the new product SHA
- [x] Task created for a real screen reader campaign (GM-124, not run)
- [ ] Final CI on the exact PR head. The first run, on `1774274f`, failed one Rust test on Windows only; the test is
  fixed (section 15) and a new run follows the push
- [ ] Human validation, then merge

## 2. Commits: product, reviewed, final

| Role | SHA |
| --- | --- |
| Story base (`main`) | `2f46883d` |
| Last backend product SHA before GM-112 | `31464456` |
| Last frontend product SHA before GM-112 | `ca3d42a9` |
| HEAD fix, `merging` removal, sequence fix | `42af8b66` |
| **Reviewed** by the two final reviews | `62a3cb49` (same product code as `42af8b66`) |
| Review fixes | `0183dff5` |
| Limit of one Rust test (section 5) | `f5fa8ece`: no product code |
| Previous product: lost read after a step change (section 3) | `3ea70634`: `src/App.tsx` only, `src-tauri` is that of `f5fa8ece` |
| **Final product**: last targeted fixes (section 14) | `dece577e` |
| Test fixed after the first CI (section 15) | `36c2bcbd`: `src-tauri/src/operation_tests.rs` only |
| Head of the branch | apart from `36c2bcbd`, later commits hold only `docs/`: `git diff dece577e HEAD -- src src-tauri tests` names only that test file |

What the reviews did not see is exactly `git diff 62a3cb49 dece577e -- src src-tauri tests`: the fixes of section 11, the
test limit of section 5, the third defect of section 3 (6 lines), then the fixes of section 14. No new global review was
asked for the latter: section 14 has the targeted check of that diff, made by its author, which is not a review.

## 3. HEAD moved in a terminal

**Defect** (GM-111, last INFO line of its E2E): with no operation in progress, a commit, switch or detach made in a
terminal stayed unnoticed when the window got the focus back. The history and the branch were the old ones, and an
amend ticked before would have replaced the terminal's commit.

**Cause**: `refresh_repository_status` said nothing about HEAD, and the page read the history again only when the
operation changed.

**Fix**

| Where | What |
| --- | --- |
| `status_head` (`lib.rs`) | HEAD comes from the `# branch.*` lines of the `git status` that already ran (`--branch --no-ahead-behind`): `attached`, `detached` or `unborn`, with branch and object id. No new process. |
| Unreadable HEAD | Git's status calls a branch it cannot read `(initial)`, as if there were no commit. GitMiro then reads HEAD again and reports the error; the page keeps what it showed. |
| `repository_summary` | Branch, history and status come from that same read: two Git processes less, and no mix of two moments. |
| `commit_changes` | Takes the HEAD the page showed. On another one, nothing is committed or amended, and the message says why. |
| `headMoved` (`branches.ts`) | Another commit, another branch on the same commit, detached, attached, or no commit any more. |
| Focus refresh (`App.tsx`) | One status. History and branches are read again only when HEAD moved or the operation did. |
| `matchesStatus`, `dropStale` | An open confirmation is dropped when HEAD moved, even if the operation did not. |

What the user typed stays (commit message, history filter, open diff); Amend is unticked, and only the message Amend
itself had copied goes with it. There is no watcher and no polling.

`RepositoryStatus.merging` (A17) had no reader left in the page: removed. `commit_changes` asks the operation's markers.

**Second defect, found by the E2E**: after a commit made by hand inside a cherry-pick or revert sequence, Continue was
offered (A12) but could not be confirmed: the dialog waited for a message, while Git creates no commit there. The
preparation no longer declares a message (`message_editable`), test `a_sequence_continues_after_a_manual_commit`.

**Third defect, found by the last replay** and fixed in `3ea70634`: a second focus during the full read that follows a
step change dropped that read. When HEAD had not moved (`rebase --skip` in a terminal), nothing asked for it again: the
banner showed step 2, the resolver still showed step 1 and what was typed for it. Rust would have refused to write it,
since its token no longer matches. The step is now compared with the last full read, not with the last status. The E2E
check fails on the executable of `0183dff5` and passes on the final one.

## 4. Conformity matrix

"E2E" names a group of `docs/gm112/e2e-recovery.mjs` or, with `111:`, of `docs/gm111/e2e-operations.mjs`. Rust tests are
in `operation_tests.rs`, `recovery_tests.rs`, `push.rs` and `lib.rs`, on real repositories.

| GM-39 criterion | Implementation | Rust and frontend tests | E2E on the Release application | Limits | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1. Right type, rebase progress and conflict count for every operation started in a terminal, also after a restart | `operation.rs` (`a580372c`, `d9731b01`), banner (`a038917f`) | 28 in `operation`, among them `rebase_merge_backend_in_conflict`, `rebase_apply_backend_in_conflict`, `every_conflict_code_with_its_stages`; `operationTitle`, `progressText` | merge (restart), rebase (both backends), sequences, states; 111: merge, rebase, others | no progress shown when Git records none | met |
| 2. Continue, Skip, Abort only as in the matrix | `static_refusal`, `offers`, `assess` (`4216be0f`, `8ac3d5c7`), `availability`; no ordinary commit in their place: `commit_refusal` (`dece577e`) | `the_status_lists_the_actions_the_matrix_offers`, `rebase_r_merge_steps_and_ambiguous_states_stay_notices`, `exec_instructions_refuse_continue_and_skip_but_not_abort` | rebase-stops, sequences, states; 111: others | narrower than the criterion by decision: single revert without Continue (B1, C2), `rebase -r` merge steps (C1) and `--no-commit` sequences (B2) are notices | met, with the validated restrictions |
| 3. Abort is Git's own `--abort`, confirmed with the list of local changes, Cancel first | `run`, `assess`, `OperationDialog` (`df088b3b`, `ca3d42a9`) | `merge_abort_lists_what_it_discards`, `collisions_with_untracked_and_ignored_files`; `effectGroups`, `confirmable` | merge (risky Abort), keyboard; 111: merge, recovery | conflicted files are listed even if untouched (C4) | met |
| 4. HEAD, refs, reflog, index, files and stash end as Git documents | `differences`, `classify` | `rebase_skip_and_abort`, `apply_backend_continue_and_abort`, `autostash_that_cannot_be_applied_is_reported_kept` | full snapshots before and after, section 7 | concurrent writers: section 11 of GM-110 | met |
| 5. Hook or signature failure: the real state, never a success | `parse_trace`, `classify`, `outcomeView` | `a_rejecting_hook_is_a_stop_without_change`, `a_failing_signature_is_reported`, `a_timeout_is_unknown_and_read_back` | merge (signature), rebase-stops (partial result), timeout; 111: merge (hook), identity | none | met |
| 6. Detection per worktree | `Paths::read`, `cached_state_paths` | `linked_worktrees_each_report_their_own_operation`, `a_linked_worktree_acts_on_its_own_operation` | states, head (linked HEAD) | none | met |
| 7. One detector, and the XY codes exposed | `operation::detect`; `branches::refusal` and the commit use it; `merging` removed (`42af8b66`) | `branch_refusal_covers_every_operation`, `every_conflict_code_with_its_stages` | conflict codes in the banner details; 111: merge | none | met |

Decisions checked again: A1 to A16 and B1 to B7 behave as recorded in GM-109 and GM-110 (matrix, E2E above); A17 is
closed by the removal. C1, C2, C4 and C5 hold. C6 (the native Windows timeout test is accepted as the interruption proof)
is now also covered by a real 120 s timeout in the Release application. Definition of Done: the final CI is the only item
left open.

## 5. Environments and results

| | Windows (reference) | WSL Ubuntu | Debian 12 container |
| --- | --- | --- | --- |
| Git | 2.51.0.windows.1 | 2.43.0 | 2.39.5 |
| Rust | 1.94.0 | 1.100.1 | 1.94.1 |
| `cargo fmt --check` | pass | pass | not run |
| `cargo clippy --all-targets -- -D warnings` | pass | pass | not run |
| `cargo test` | 416 passed, 2 ignored | 420 passed, 2 ignored | 420 passed, 2 ignored |
| Evidence | `docs/gm112/windows-git-2.51/` | `docs/gm112/wsl-git-2.43/` | `docs/gm112/debian-git-2.39.5/` |

- Same source for the three: the final product `dece577e`, `src-tauri` tree
  `9d360994fdbfcff8147087752a3e1862b3008805`, recorded in each `env.txt`. Real exit codes are in `exit-codes.txt`.
- Unix runs more tests than Windows: some are for Unix only (links, permissions, reflinks).
- The two ignored tests are tools, not checks: an export for GM-80 and a trace of Git calls.
- Debian: a wrapper logged the version of each of the 29,764 Git processes the tests started: all 2.39.5. That run holds
  the detection tests (`operation`, 27), Continue, Skip, Abort and the ordinary commit (`recovery`, 46) and the push
  protections (`push`, 31). The GM-110 probes were not run again: no fix changed a Git command, an option or an order of theirs.
- The scripts were piped or copied before they ran, the container script with its SHA-256; the source was a `git
  archive` of the SHA; nothing was installed on Windows or in WSL.
- Frontend, on `dece577e`: `npm test` 102 passed; `npm run build` pass; `git diff --check 2f46883d HEAD` clean.

Before `f5fa8ece`, two full Windows runs (the code of `42af8b66`, then `0183dff5`) had one failure each, the same:
`a_commit_does_not_wait_for_a_process_its_hook_left_running` waited 16 s for a limit of 15 s. Cause: the suite itself
slows every Git process down on this machine, and that commit runs many of them in a row. Alone the test takes 5 s; next
to only 15 to 18 other tests it takes 10 to 11 s with the code before GM-112 and 12 to 13 s now. No new wait was found
in the product. The margin was too small, for the CI too: `f5fa8ece` makes the process left by the hook live 60 s for a
limit of 45 s. With the product's protection removed, the test still fails (61 s).

Windows artifacts, built by `npm run tauri build` from `dece577e` (not signed, not published):

| Artifact | Size | SHA-256 |
| --- | --- | --- |
| `gitmiro.exe` | 6,815,744 bytes | `b478d638d209c833a3bd7f924d34aa3f3b418e91d3810da05f2dd93c802555c5` |
| `GitMiro_0.1.0_x64_en-US.msi` | 3,448,832 bytes | `a554062b48d397087b3d4373b62c344283e14fa32c66a0e20de066b85321732a` |
| `GitMiro_0.1.0_x64-setup.exe` | 2,351,947 bytes | `ba9cf71961ce558f861c9fc3d7412c48f743dbc9fec708cd66fd6b69e5d3d16d` |

The installers were built, not installed.

## 6. Windows Release E2E

Executable of `dece577e` (SHA-256 above), real Git, driven by its WebView2 DevTools port. No test hook was added to the
application.

| Driver | Result | Evidence |
| --- | --- | --- |
| `docs/gm111/e2e-operations.mjs` (unchanged) | 89/89 | `docs/gm112/e2e/gm111.txt` |
| `docs/gm112/e2e-recovery.mjs` | 157/157, 15 groups, six applications at a time | `docs/gm112/e2e/gm112.txt` |

On the former executables the new groups fail, which reproduces the defects: `head` 5 out of 22 on `ca3d42a9`
(`docs/gm112/e2e/head-before-the-fix.txt`), then `commits`, `forged`, `forged-sequences` and `owners` on `3ea70634`
(`docs/gm112/e2e/commits-before-the-fix.txt`, section 14).

| Group | Scenarios |
| --- | --- |
| `head` | commit, switch on the same commit, detach, orphan branch; one reload, none when nothing changed; draft kept; amend and commit refused when clicked before the refresh; copied message; unreadable HEAD; merge unseen by the page; author dialog; linked worktrees |
| `commits` | commit prepared, then a merge started in a terminal on the same HEAD: refused, nothing changed, Continue offered and working; global identity saved only once the commit succeeded, not after a hook's refusal |
| `forged`, `forged-sequences` | `commit_repository` called from the page with forged arguments in ten states of an operation: every commit and amend refused, full snapshot unchanged |
| `owners` | amend prepared at an edit stop left in a terminal; message of an amend given back for its own commit only; draft of another tool; branch named `(detached)`: shown, Continue, Abort, told apart from a detached HEAD |
| `late` | HEAD found moved, then a staging that fails while the read is on its way (review M3) |
| `answers` | confirmation dropped on a HEAD move, and refused by Rust before the refresh; a status answered after another repository was opened |
| `merge` | opening, restart in the conflict, ConflictResolver, resolution in an editor, staging, signature refusal, typed message, risky Abort cancelled then done, file staged then changed again |
| `rebase` | merge and apply backends: conflict, Continue to the next conflict, Skip to the end, Abort after a replayed step |
| `rebase-stops` | edit stop with HEAD moved, draft given back, resolution not carried to the next step, commit become empty, `exec`, `rebase -r`, autostash not restorable, partial result after a hook |
| `sequences` | single pick, sequence to the next conflict, Abort, commit by hand then Continue, revert sequence, single revert Skip, `--no-commit` sequences |
| `states` | `index.lock`, file edited after the preview, linked worktrees, unreadable state files, am, bisect and stash conflicts appearing on focus |
| `keyboard` | section 10 |
| `timeout` | a Skip stopped by the product's own 120 s limit: unknown result, run once, real state shown |
| `sync` | push prepared before a rebase, push and checkout during it, both again after Abort |

Hook refusal, missing identity, double confirmation, ambiguous markers and Amend at an edit stop are in the GM-111
driver.

Not shown by a real interaction, and why:

| Case | Covered by |
| --- | --- |
| Continue stopped by its 600 s limit | same code path as the 120 s Skip; `a_timeout_is_unknown_and_read_back` |
| Lost result (the IPC call itself fails) | `lostResultView` in `tests/operations.test.mjs`: logic only |
| Push of a branch moved by `--update-refs` | `update_refs_branches_count_as_rewritten`: only the current branch can be pushed from the page, and Git does not move a checked-out branch that way |

In the replay of `dece577e`, six applications ran at a time and 3 checks out of 536 failed. None was a defect of the product:

| Check | Cause | What was done |
| --- | --- | --- |
| GM-103, local tag created | 20 s limit of the driver. Traced under a similar load, the tag is listed after 13.2 s on `dece577e` and on `3ea70634` alike | replayed alone, driver unchanged: 37/37 |
| `owners`, amend refused after the rebase was left | not reproduced, alone or busy; most likely the window got the focus back before the click, so the page had already read the new state | the driver now tells when that happens; replayed alone: 12/12 |
| `late`, second read | the first version of this test held the answers through DevTools, which sometimes let them through, on an idle machine too | the driver now holds them in the page (section 14): 9 runs out of 9 pass, 6 of them in parallel |

The files of these three groups hold the later run. The replays of `3ea70634` and before are in the history of
`docs/gm112/e2e/`. One of them had two failures. One led to the third defect of section 3; the check itself had read the
page too early and now waits. The other was a driver wait of 15 s on a button, now 40 s. The GM-111 driver prints that
the history does not show a terminal's commit after 2 s: six applications start at that time; alone it takes 1.2 s
(section 9).

Captures, light and dark: `docs/gm112/captures/`.

## 7. Git invariants

`snapshot` (`docs/gm112/harness.mjs`) records HEAD and its branch, refs, `ORIG_HEAD`, reflog, index with stages, the
content of tracked, untracked and ignored files, operation markers, sequencer and rebase folders, stash, configuration
and hooks, and the other worktrees.

| Moment | What differed |
| --- | --- |
| Opening, restart, preview, cancelled confirmation | nothing |
| Refusal before running (stale, `index.lock`, `exec`, HEAD moved, file staged then changed) | nothing |
| Signature refusal | nothing |
| Merge Continue | HEAD, its branch, the reflog, the operation's files |
| Abort of a merge, of both rebase backends and of a sequence, against the state before the operation | `ORIG_HEAD` and the reflog, which Git writes itself |
| Abort in a linked worktree, seen from the main one | only the list of worktrees (the branch is checked out again there) |
| Partial result, timeout | told as partial or unknown, with what changed; no rollback is claimed |

## 8. US5.1 non-regression

Release executable of `dece577e`, evidence in `docs/gm112/e2e/`. All of them were replayed: `commit_changes`,
`status_head` and the page's refresh are shared with them.

| Driver | Result |
| --- | --- |
| GM-89 branches and worktrees | 83/83 |
| GM-94 remotes and fetch | 65/65 |
| GM-95 US5.4 story | 62/62 |
| GM-99 pull and push | 14/14 |
| GM-100 global sync and signatures | 14/14, and 15/15 signature checks |
| GM-103 tags, checkout, publication | 37/37 |

GM-95, GM-99 and GM-100 first failed, on the former executable too, and always at the same place: the drivers, not the
product. GM-99 and GM-100 clicked Confirm pull while the preview was still being read (visible on their capture); GM-95
committed before Git had contacted the slow remote. Three waits were added; no check was removed or weakened. GM-103
missed one 20 s wait while the full Rust suite was running; it passed on the idle machine, then again on the final
executable.

## 9. Release measures

`docs/gm112/measure.mjs`: round trip in the page around Tauri's IPC, 500 tracked files, both executables measured twice
in turn on an otherwise idle machine. Milliseconds, 25 status refreshes and 10 full reads per run. Git processes counted
from Git's own trace2 files. The new executable is that of `42af8b66`. A third run of each, with `0183dff5`, agrees:
`docs/gm112/measures-new.txt` and `measures-ca3d42a9.txt`. `3ea70634` changes neither reading path. Not measured again on
`dece577e`: a refresh starts the same Git processes. The `rev-parse` that finds the state files gives one more path and is cached; a
detached HEAD costs the reading of one small file.

| State | Read | `ca3d42a9` median (p95) | New median (p95) | Git processes |
| --- | --- | --- | --- | --- |
| no operation | status refresh | 78 (88), 78 (92) | 84 (132), 88 (172) | 1, was 1 |
| merge | status refresh | 144 (161), 155 (194) | 148 (163), 159 (174) | 2, was 2 |
| rebase | status refresh | 146 (161), 184 (261) | 147 (164), 159 (171) | 2, was 2 |
| no operation | full read | 805 (822), 810 (828) | 699 (729), 752 (789) | 10, was 12 |
| merge | full read | 875 (891), 1036 (1337) | 757 (786), 814 (826) | 11, was 13 |
| rebase | full read | 873 (904), 1015 (1059) | 754 (790), 825 (866) | 11, was 13 |

- The HEAD check starts no Git process. On a clean repository the status median is 6 to 10 ms higher, which is within
  the spread between two runs of the same executable; during an operation no difference stands out.
- A full read is about 60 to 220 ms shorter: two processes less.
- A focus with nothing new costs one status. Windows sometimes reports the focus twice when a window is restored, before
  and after this change alike: the second status replaces the first.
- A focus after a HEAD move costs a status, one full read and one branch list. That is the price of showing the right
  history, paid only when HEAD moved.
- A commit made in a terminal is in the history 1.17 s after the focus (median of 8, 1.30 s at most); never before
  GM-112.
- 10 samples give a rough p95. No `.git` file is read as a shortcut (B5).

## 10. Accessibility

| Check | How | Result |
| --- | --- | --- |
| Abort of a merge without the mouse: Tab, Enter, Shift+Tab, Space, Enter; focus on the result | real key events, `keyboard` group | pass |
| Tab does not reach the page behind an open dialog; Escape closes and gives the focus back | real key events, `keyboard`, 111: merge and rebase | pass |
| Names, roles and descriptions: banner region, live instruction, reason of a disabled Continue, dialog title and text, lists named with their count, checkbox, refusal as an alert | WebView accessibility tree, automated | pass |
| Small windows, 125 % and 150 % scales | emulated, 111: layout | pass |
| A screen reader reading the screens aloud | **not executed**: Narrator is on the machine, but its speech cannot be collected by a script, and nobody listened to it | deferred: GM-124 |

The accessibility tree is what a screen reader is given; it does not prove what one says. A real campaign (Narrator,
NVDA, keyboard, live announcements, destructive confirmations, Git operations, conflicts, errors and partial results) has
its own backlog task, GM-124; no such task existed. Nothing was installed or run for it here.

## 11. Final reviews

One Code Review and one Ponytail Review, both on `62a3cb49`, over `31464456..62a3cb49` (the backend up to `31464456` had
the GM-110 reviews). Each was done by a separate AI agent, without the findings of the other. No global review was run
after the fixes. The GM-110 reviews are counted apart.

### Code Review: nothing blocking, 2 significant, 4 minor, all fixed in `0183dff5`

| # | Finding | Fix | Check |
| --- | --- | --- | --- |
| S1 | A conflict resolution edited by hand but not applied came back on the next step, or in another repository, for the same path. | The drafts are cleared when the repository or the operation's step changes. | E2E `rebase-stops`, and the third defect of section 3 |
| S2 | A commit draft was lost when a rebase reached an edit stop. | It is set aside and given back after the stop. | E2E `rebase-stops` |
| M1 | HEAD moved behind the author dialog: its Continue made a plain commit instead of the amend. | The dialog closes; the message stays. | E2E `head` |
| M2 | A refused amend replaced the message of a merge the page had not seen; an emptied box erased it. | `write_commit_message` leaves a merge's message alone. | `a_draft_never_touches_the_message_of_a_merge`, E2E `head` |
| M3 | HEAD found moved while an action ran and failed: Commit stayed off without a reason until the next focus. | The end of any action reads again when HEAD moved. This replaced a special case. | E2E `late` (section 14) |
| M4 | The message copied by Amend outlived Amend. | It goes with Amend and is never saved as a draft. | E2E `head` |

The review also noted that the late answer check could pass without proving anything: it now requires the late answer.

### Ponytail Review: already lean, findings 1 to 9 applied in `0183dff5`

Applied: a duplicate test, two empty assertions, four dead CSS pieces, an unreachable branch, a second `showModal`, a
second `Commit` component, the single revert rule written twice, one Git process per amend, an outdated comment. Optional
finding 17 (one `operation` constant) came along.

Not applied: 10, 13 and 15 touch validated code or behavior for one to fourteen lines; 11 would lose a compile-time
check; 14 changes behavior; 12, 16, 18 and 19 save a few lines each. None is a debt to track.

## 12. Limits

- Refs changed in a terminal without a move of HEAD or of the operation (a new branch, a fetch) are still not noticed on
  focus: Reload shows them. Watching them would cost a branch list per focus.
- Between the last read of HEAD and of the operation and Git's start, a few milliseconds remain (C5). Section 14 says what
  can still happen there.
- Drafts of an amend: three limits in section 14.
- Continue cannot set a missing identity: separate P2 task in the backlog, not part of US5.2.
- Restrictions kept by decision: C1 (`rebase -r`, GM-121), C2 (single revert, GM-118), B2 (`--no-commit` sequences), am
  and bisect.
- WebView2 left `msedgeedge_BITS_*` folders in `D:/gitmiro-e2e`: not deleted, as asked.

## 13. Waiting for a human decision

1. Marking the pull request ready for review, which starts the only CI run (Windows, Linux and macOS jobs).
2. Human validation of US5.2, then the merge.

The screen reader campaign is no longer one of them: it is deferred to GM-124.

## 14. Last targeted fixes

Asked by the owner after the validation of `3ea70634`, before the final CI. One product commit: `dece577e`.

### An ordinary commit never stands in for Continue

**Defect**: `commit_repository` compared HEAD, not the operation. A merge started in a terminal does not move HEAD: a commit
or an amend prepared before it was accepted, and `git commit` concluded the merge without the preview, the token and the
confirmation of GM-110. The same held for a cherry-pick, a revert and their sequences, and a merge whose result equals HEAD
even got `--allow-empty`. On the Release application of `3ea70634`, the merge commit is really created.

**Contract**, applied under the mutation lock, from a state read there, before anything is written:

| State read by Rust | Ordinary commit | Amend |
| --- | --- | --- |
| no operation, bisect | yes | yes |
| conflicts without an operation | once every path is staged | once every path is staged |
| merge, also when its result equals HEAD | refused | refused |
| cherry-pick or revert: single, sequence, `--no-commit`, sequence after a commit by hand | refused | refused |
| rebase at an identified edit stop | refused | only of the commit Git stopped at, HEAD not moved since |
| rebase, any other stop, both backends | refused | refused |
| `am`, unknown or ambiguous state | refused | refused |
| `index.lock` present | refused | refused |

- The page also sends HEAD and the operation it showed. A difference is one more refusal (`HEAD_MOVED`,
  `OPERATION_CHANGED`); no value of these arguments, and no other argument, removes one. A missing or false `operation`
  fails.
- A refusal changes nothing: neither files, index, refs, reflog, messages, markers nor configuration. The global identity,
  when asked for, is now written after the commit succeeded; it used to be written before Git ran, so a refusal by a hook
  left it changed.
- The merge equal to HEAD is concluded by Continue: the former test of `commit_changes` moved there.

**Tests**: Rust compares every byte of the repository folder around each refusal, with the true state, the state of before,
and forged ones. In the application, `forged` and `forged-sequences` call the IPC command itself.

| On the former code | Result | Evidence |
| --- | --- | --- |
| 8 new Rust tests on `22943855` (WSL) | 8 failed; a merge, a pick sequence and a merge equal to HEAD were committed | `docs/gm112/commit-guard-before-the-fix.txt` |
| E2E `commits`, `forged`, `forged-sequences`, `owners` on `3ea70634` | 0/4 (stops there), 0/5, 1/5, 5/12 | `docs/gm112/e2e/commits-before-the-fix.txt` |

**Left**: Git offers no commit tied to an expected operation. After the last read, Git takes a few milliseconds to start. An
operation begun by another program in that window can still be concluded by this commit, or HEAD moved under it. The mutation
lock only holds GitMiro's own actions. No atomicity is claimed.

### A branch named `(detached)`

It is a valid branch name, and the label `git status` prints for a detached HEAD. The label is no longer trusted alone: HEAD
is detached when its own file holds the commit id; otherwise Git is asked (`symbolic-ref`). Head, summary and page keep
`attached` and `detached` as different states, whatever the name. Checked on such a branch: status, commit, amend, merge
Continue, Abort, and a really detached HEAD on the same commit (`a_branch_named_detached_is_a_branch`, E2E `owners`).

### The message of an amend belongs to its commit

It is saved apart, under the name of the commit it rewrites (`gitmiro/amend-drafts/<commit>` in the Git directory of the
worktree), never in `COMMIT_EDITMSG`. It is offered again only when Amend is chosen on that very commit, and removed once the
amend succeeded. When Git refuses an amend, `COMMIT_EDITMSG` gets back what it held: the draft of an ordinary commit, or of
another tool, is neither replaced nor deleted.

Limits:

- What the user typed stays in the open message box when HEAD moves, with Amend unticked: it is visible and editable, and
  nothing sends it alone.
- An amend that failed in a terminal leaves its message in `COMMIT_EDITMSG`. Git does not say whose it is: GitMiro offers it
  as an ordinary, editable draft.
- The drafts of amends never finished stay in the Git directory (a few bytes each).

### Review M3, now tested

The E2E group `late` wraps the page's own `fetch`, keeps the answer of the full read, makes a staging fail on a real
`index.lock`, and expects a second read. No product code or debug hook serves it, and nothing depends on a delay. On a
Release build with only that fix removed, the second read never comes and the three checks fail, twice out of two:
`docs/gm112/e2e/late-without-the-m3-fix.txt`.

### Targeted check of the diff

`git diff 3ea70634 dece577e -- src src-tauri tests` was read again in full. The reviews of `62a3cb49` do not cover it.

| Invariant | Where it holds |
| --- | --- |
| The decision uses only the state read under the lock | `commit_changes`: `repository_status`, then `commit_refusal`; the two `shown` arguments are only compared |
| Nothing is written before the last refusal | the first write is Git's own commit; identity and drafts come after its success |
| No other path makes a commit during an operation | `git commit` runs only in `commit_changes`; Continue goes through `confirm_operation_action` |
| Every kind of operation is decided | the match of `commit_refusal` names merge, pick, revert and rebase; what is unknown is refused first |
| Continue, Skip and Abort are unchanged | `recovery.rs` differs in `commit_refusal` only |
| An amend draft cannot leave its folder | the commit id is checked as hexadecimal before it names a file |
| No new Git process in a refresh with a branch | `status_head` reads one file, only for the label `(detached)` |

## 15. First CI: the Windows failure

The owner marked the pull request ready. The first CI run (`51094027552`, head `1774274f`) failed on Windows: 415 passed,
1 failed, 2 ignored, with Git 2.56.1.windows.2. Ubuntu passed. macOS never started: "The job was not acquired by Runner of
type hosted even after multiple attempts", 0 steps, no runner, and a notice about the capacity of macOS arm64 runners; it is
not counted as a pass.

### Cause

Certain. Only the test was wrong; the product is unchanged.

`operation::tests::cached_state_paths_follow_a_recreated_worktree` failed at its last check, `starts_with(second.path
.join(".git"))`. The `assert_ne!(after, before)` before it passed: the cache had resolved the recreated worktree again.

- The runner's TEMP is an 8.3 alias, `C:\Users\RUNNER~1\AppData\Local\Temp`, so the fixtures are named in that form.
- `git worktree add` writes the `gitdir:` of a linked worktree as a real path, in its long form. `rev-parse --git-path`
  answers from it: `C:/Users/runneradmin/AppData/Local/Temp/gitmiro-gm67-1872-212/.git/worktrees/wt/MERGE_HEAD` in the CI log.
- The same folder in two spellings: a lexical `starts_with` is false.

Reproduced on this PC with Git 2.51.0.windows.1, TMP and TEMP set to an 8.3 alias: the same failure, on the path of the
second fixture (counter 1 of 0, 1, 2: first, second, folder). Git 2.56 is not needed. With a long TEMP the test passes,
which is why the local runs did not see it. Same family as GM-81.

Hypotheses ruled out on the real values: case (Windows keeps the case of the long name), an extended `\\?\` prefix (Git
prints none), a symbolic link (none in the fixture), a difference of Git version (2.51 reproduces it), a stale cache (the
`assert_ne!` passed, and the mutation below fails).

Product: `Paths::resolve` joins Git's answer to the root, and the absolute path replaces it. Both spellings name the same
existing files: the detector reads the right markers. No product code compares these paths by prefix (`operation.rs` and
`recovery.rs` compare only ref names and repository-relative paths).

### Fix: `36c2bcbd`, the test only

- The folders are compared by identity: `fs::canonicalize` of the existing `.git/worktrees/wt` must be inside the second
  repository's `.git` and outside the first one's. The message prints the paths obtained and expected, raw and resolved.
- A commit only the second repository has (`second only` on `topic`), checked to differ from the first one's `topic`.
- Behaviour: a merge started in the recreated worktree; `Paths::read` then says `merging`, and its `MERGE_HEAD` holds that
  commit of the second repository.
- Kept: the check of the cache, `assert_ne!(after, before)`. Not done: no lowercase, no comparison of a suffix only, no test
  ignored on Windows, no canonicalization in the product, no `--path-format=absolute` (GM-109).

Mutation: with the `gitdir:` bytes left out of the cache key (`dot_git_key`), the test fails at `assert_ne!`. Restored.

### Results on `36c2bcbd`

| | Windows Git 2.51 | WSL Git 2.43 | Debian Git 2.39.5 |
| --- | --- | --- | --- |
| The test, TEMP 8.3 | failed before the fix; 5/5 after | | |
| The test, long TEMP | 5/5 | | |
| `cargo fmt --check` | pass | pass | not run |
| `cargo clippy --all-targets -- -D warnings` | pass | pass | not run |
| `cargo test` | 414 passed, 2 failed (see below) | 420 passed | 420 passed |
| Evidence | `docs/gm112/ci-fix/windows-git-2.51/` | `docs/gm112/ci-fix/wsl-git-2.43/` | `docs/gm112/ci-fix/debian-git-2.39.5/` |

All 29,776 Git processes of the Debian run were 2.39.5. `git diff --check` is clean.

Windows full runs, three of them, all with the new test passing:

| Run | Result | Duration |
| --- | --- | --- |
| TEMP 8.3 alias of a short folder, like the runner | 415 passed, 1 failed | 1749 s |
| Long TEMP | 414 passed, 2 failed | 1635 s |
| Long TEMP, **former** test file of `1774274f` | 414 passed, 2 failed, the same two | 1703 s |

The failures are the 20 s limits of `fetch::tests::cancels_the_running_fetch_and_starts_no_other` and
`pull::tests::cancels_a_hanging_fetch_and_leaves_the_branch`, after their functional checks passed (cancelled, nothing
started after, branch unchanged). Neither test nor the code under them changed since `main`. The former code fails them the
same way on the same machine, the fetch test passes 3 times out of 3 alone (7 s), and the CI passed both on `1774274f`.
Cause: this PC was slower that evening (27 to 29 min per run, 17 to 21 min earlier the same day; section 5 describes how the
suite slows its own Git processes). Their limits were not changed: that is outside this fix.

A first run with an 8.3 alias placed in a deep folder failed 10 tests, 7 of them "Filename too long": the alias added about
120 characters to every path. That setup was dropped; it is not the runner's.

Not run again: the Windows Release E2E and the frontend, since only a Rust test changed.

| | SHA |
| --- | --- |
| Head of the failed CI | `1774274f` |
| Test fix | `36c2bcbd` |
| Product | `dece577e`, unchanged |
