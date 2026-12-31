# GM-111: operation banner, confirmations and results

> Changed by issue #130: the confirmation dialog (sections 5 and 12) is gone. The only question left is about changes
> that the operation did not bring; the message is typed in the commit box, and what went as planned is only said in the
> status line.

T5.2.4 of US5.2 (GM-39), F5.2 (GM-19). The page side of the GM-109 detector (`docs/gm109-operation-detection.md`) and
of the GM-110 commands (`docs/gm110-operation-actions.md`), with the owner's decisions C1 to C5 (section 17 of the
latter). No Rust file, capability, CSP entry or dependency changed.

## 1. Graphic integration

| File | Role |
| --- | --- |
| `src/operations.ts` | Types of the IPC contract and pure logic: wording, availability, commit panel mode, confirmation and result. No DOM. |
| `src/OperationActions.tsx` | `OperationBanner`, `OperationDialog`, `OperationResult`. |
| `src/App.tsx` | State, IPC calls, refreshes, focus; commit panel; notes of the conflict view. |
| `src/dialog.ts` | The `showModal` helper, taken out of four identical copies. |

The banner sits between the toolbar and the panes, so it stays visible over the history, a diff or the conflict
resolver. Since the UX pass (section 12) it takes two lines: the operation, the branch, the step Git recorded, the
conflict count and the actions; then the stopped commit (short id, full id in the tooltip and in Details), the one
instruction to follow, and a Details button. Details holds the conflicted files, the full ids, the base, the todo
command, Git's marker files, and what Git shows for an ambiguous or unknown state.

A fact Git does not record is left out: a merge or a single pick has no progress, and a stop between two rebase steps
has no commit. During a rebase the branch is the one being rebased, not the detached HEAD.

The existing tokens, buttons and dialogs are reused. New visuals: `.button-danger` (an outlined button),
`.operation-toggle` (a text button that shows or hides a region) and `.visually-hidden`.

## 2. IPC contracts used

| Call | When | Sent |
| --- | --- | --- |
| `RepositoryStatus.operation`, `operation_actions` | every open and status read | nothing new |
| `prepare_operation_action` | the dialog opens, or Check again | path, action |
| `confirm_operation_action` | the confirm button, once per preparation | path, and the prepared action, token and message |
| `open_repository`, `list_branches` | after each confirmation, whatever its outcome | path |

- The page never builds a token, a path or a Git argument. A message is sent only when Rust says it is editable and
  the user changed it; otherwise `null`, and Git uses its own.
- Buttons come from `operation_actions` alone. The page only words an absence.
- The page no longer reads `RepositoryStatus.merging` (A17). Rust still uses the field in `commit_changes`; it is no
  longer needed in the serialized status.

## 3. Functional matrix

| State | Continue | Skip | Abort | Commit panel |
| --- | --- | --- | --- | --- |
| Merge | yes | no button (Git has none) | yes | off, "Continue merge…" |
| Rebase, conflict or uncommitted step | yes | yes | yes | off |
| Rebase, edit stop, HEAD not moved | yes | yes, the commit stays | yes | amend only |
| Rebase, edit stop, HEAD moved or unknown | yes | yes | yes | off |
| Rebase, other stop, merge backend | yes | refused | yes | off |
| Rebase, other stop, apply backend | refused | refused | yes | off |
| Cherry-pick, revert sequence | yes | yes | yes | off, "Continue…" |
| Single revert | yes (refused by C2 until issue #60) | yes | yes | off |
| Sequence after a manual commit | yes | nothing to skip | refused | off, "Continue…" |
| `rebase -r` on a merge (C1), `--no-commit` sequence, am, ambiguous, unknown | none | none | none | off |
| Conflicts only, bisect | none | none | none | normal |
| `index.lock` present | same buttons, a warning; the preparation refuses | | | unchanged |

While conflicts remain, Continue is shown disabled; the instruction says to resolve and stage them, and the count left is
the button's description (tooltip and screen reader). The other absences read differently: "has nothing to do" and
"unavailable", each with its reason, unless the instruction already says it. An action that is not available gets a
sentence, never a button.

The page is stricter than Rust in one place: Rust still accepts an ordinary commit during a merge, a pick or a revert
(and at an edit stop). The page offers none, so that every commit of an operation goes through a preparation.

## 4. Conflicts

The existing resolver is reused; Resolve conflicts opens the first file and gives it the focus. A sentence says what
Current (index stage 2) and Incoming (stage 3) are for this operation: during a rebase, Current is the new base with
the commits already replayed. They are never called local or remote. A second sentence explains the resolution in an
external editor. Resolving or staging never starts Continue.

## 5. Confirmations

Opening a dialog only reads. Its title and its footer (acknowledgement, Cancel, confirmation) stay in view; only the body
scrolls. The body shows what the action does, a summary ("Before you confirm": the risks, one line per group of files
with its certainty and full count, and for Skip and Abort "GitMiro does not create a backup. Discarded changes may be
unrecoverable."), the repository, HEAD, the branch, the step, the commit, the exact Git command, the message, then each
group of files: its explanation, the first 5 paths, and "Show all N files" for the rest.

| Group | Label | Source |
| --- | --- | --- |
| Changes that will be lost | Certain loss | `discarded`, path without conflict |
| Conflicted files | Possible loss | `discarded`, conflicted path (over-listed, C4) |
| Ignored files that may be overwritten | Possible loss | `overwritten_ignored` |
| Untracked files in the way | No loss | `blocks_untracked` |
| Staged changes committed or amended | No loss | `committed_into_step`, `amended_into_commit` |
| Other affected files | Possible loss | an effect the page does not know |

- `reinforced`, and any level the page does not know, needs a ticked acknowledgement and shows an outlined red button.
- Every path is reachable: a group shows 5 and Show all shows every one, in the body's single scroll; paths wrap and are
  never cut. The acknowledgement and the buttons stay in view at 800x560, whatever the length of the lists.
- Skip and Abort say that GitMiro makes no backup. No text promises a restoration.
- A preparation is dropped as soon as a status read no longer matches it. Changes a status does not tell (a file, the
  index) are caught by Rust's own check. In both cases nothing runs, the text typed is kept, and only Check again, by
  hand, prepares anew.
- Git cannot be cancelled once started: the dialog says so, disables its controls and ignores Escape.

## 6. Keyboard and focus

| Moment | Behavior |
| --- | --- |
| Dialog opens | focus on Cancel; React does not render `autoFocus`, so the dialog sets it after `showModal()` |
| Escape | presses Cancel, then the focus goes back to the button that opened the dialog |
| Tab, Shift+Tab | stay in the modal dialog |
| Enter, Ctrl+Enter in the message | a line break or nothing: there is no form to submit |
| Git runs | focus on the progress line |
| Refused | focus on Close |
| Finished | focus on the title of the result |
| F6, Shift+F6 | go through the banner too; ignored while a dialog is open |
| Details, Show all, Git's output | buttons with `aria-expanded` and `aria-controls`: Enter or Space opens and closes |

Pull and push shortcuts were already ignored while a dialog is open. The certainty and the tone are words, not colors
only.

## 7. Results

| `Outcome.kind` | Shown as |
| --- | --- |
| `completed` | Done ("Merge completed"); Attention when the autostash stayed in the stash |
| `stopped` | Attention: "Rebase paused: conflicts detected", "paused to edit a commit" or "paused before its end" |
| `stopped` with `git_refused` | Problem: "Merge could not continue", "… could not skip this step", "… could not be aborted"; the cause (hook, signature, missing identity, or "See Git's output"), then "The repository did not change" |
| `refused` | in the dialog, which stays without its preparation |
| `failed_partway` | Problem: what changed, "Nothing was rolled back" |
| `unknown`, or a kind the page does not know | Problem: the result is unknown, Refresh reads without running again |
| IPC call rejected | Problem: no result was received |

Every detail has its sentence (steps already done, HEAD moved, hook, signature, autostash, timeout, empty commit,
readback), all in one paragraph after the title; a stop on conflicts says so in its title only. Git's output is behind
a button, shown as text, with the credentials of URLs masked. A token printed outside a URL by a hook is not recognized.

The result is kept apart from the errors a refresh clears (GM-103 regression). It goes away when dismissed, replaced
by the next one, or when a repository is opened.

## 8. Refreshes

- After each confirmation: status, HEAD, history, branches, open file. Block choices of the previous step are dropped.
- When the window gets the focus back, the existing status read also compares the operation. If it started, moved or
  ended in a terminal, history and branches are read again. No watcher and no timer were added.
- Answers of an earlier read or of another repository are dropped by the existing `createRequestGuard`.
- The commit box does not take the draft on disk during an operation: Git wrote it for one of its own commits.

## 9. Tests and evidence

Product SHA `a038917f` (the executable was built from the same sources just before the commit), Windows 11, Git 2.51.0.windows.1, 2026-12-22.

| Check | Result |
| --- | --- |
| `npm test` | 98 passed, 21 of them in `tests/operations.test.mjs` (pure logic: no DOM, no focus) |
| `npm run build` (tsc and Vite), `git diff --check` | pass |
| `npm run tauri build -- --no-bundle` | pass; the installers were not built |
| `node docs/gm111/e2e-operations.mjs <release-exe> <shotsDir>` | 60 of 60, `docs/gm111/e2e-result.txt` |
| Rust tests, clippy | not run again: no Rust file changed since `31464456` |

The E2E drives the Release executable through DevTools on temporary repositories, with the real backend and real Git
operations; the focus return is a real minimize and restore of the window. It runs four independent groups side by
side, in about 75 s.

Captures, light and dark (`docs/gm111/captures/`): banner of a merge, a rebase, a cherry-pick, a revert, a `git am` and
an ambiguous state; details; resolver; Continue, Skip and Abort confirmations; stale preview; next step in conflict;
edit stop; failed hook; completed merge; 800x560.

![Merge banner, light](gm111/captures/gm111-merge-banner-light.png)
![Rebase stopped again, dark](gm111/captures/gm111-rebase-next-conflict-dark.png)
![Skip confirmation, light](gm111/captures/gm111-rebase-skip-light.png)
![Abort confirmation, dark](gm111/captures/gm111-rebase-abort-dark.png)

The E2E found two focus defects the logic tests could not see, both fixed: the first focus of the dialog was not on
Cancel, and after a refusal it stayed on the progress line. The captures showed that an edit stop proposed the message
of another commit; fixed too.

The figures above are those of the first delivery (`a038917f`); section 12 gives those of the UX pass.

## 10. Limits

- Continue cannot set a missing author identity, as "Commit merge" did (section 12, UX7): it says how to set one in a
  terminal, offers Check again, and names the missing identity when Git refuses.
- HEAD moved in a terminal without any operation is still not noticed on focus return (as before GM-111; section 12).
- The window between Rust's last check and Git's start remains (C5).

## 11. Left for GM-112

- The whole campaign on Windows, WSL and Debian, and the Release measurements (B5).
- On the real page: apply backend, `rebase -r`, a `--no-commit` sequence, a manual commit in a sequence, `index.lock`,
  signature failure, kept autostash, timeout, `failed_partway` and `unknown` outcomes. The page logic for them is
  tested, their rendering was not run.
- Switching repository while an answer is pending: tested in logic only.
- A screen reader pass.

## 12. UX pass after the review of the captures (2026-12-22)

The owner reviewed the 38 captures: the delivery works, an ergonomic pass was asked before closing GM-111. Arbitrations
A1 to A17, B1 to B7 and C1 to C5 are unchanged (no C6 is recorded in the repository or in Notion). No Rust file,
capability, CSP entry or dependency changed. Product SHA `ca3d42a9`.

### UX1, UX5: compact banners, plainer words

| Before | After |
| --- | --- |
| Banner on 4 or 5 lines: summary, commit, stop reason, "Continue: not yet, …", Details | 2 lines: `Rebase in progress · topic · Step 3 of 4 · 1 conflict` and actions; `5e43a35 Third change  Resolve and stage the remaining conflict to continue.  Details and conflicted files` |
| Result on 4 to 6 lines, one per fact, Git's output folded below | one paragraph: `Attention Rebase paused: conflicts detected  Some steps were done before it stopped. HEAD moved from 1dac01e to 6688228.`, then Git's output, Refresh and Dismiss on the same row |
| "Several operations at once", marker names in the main text | "Multiple Git operations detected", "Git left traces of more than one operation…"; what Git shows (marker names) in Details |
| Single revert: "a revert and a revert --no-commit look the same here…" | "GitMiro cannot determine whether this revert should create a commit. Finish it in a terminal or abort the operation."; the `--no-commit` explanation in Details |
| "Committing is off during a rebase. Use the actions…" | "Commit unavailable during rebase." |
| "Git refused to continue the merge" | "Merge could not continue", with its cause (section UX7) |

- The waiting reason of Continue (count left) is no longer a visible line: the instruction says it; the count stays the
  button's description (tooltip, `aria-describedby`). A refused or inapplicable action keeps its visible line unless the
  instruction already says it (single revert).
- Kept visible: steps already done, HEAD moved (from, to), `failed_partway` and its changes, unknown result, autostash
  kept and its conflicts, hook and signature failures, `index.lock`. A stop on conflicts says it in its title only.
- Font sizes are unchanged (12 and 13 px); the banners lost lines and 2 px of padding, not size. No em dash: the
  project's texts use none.

### UX2: small windows

Measured with DevTools on the Release executable (`layout` group of the E2E): a rebase stopped again at step 3 after a
Continue, so both the banner and the result of that Continue are shown, details folded. "Commit list" is the scrolling
list of commits (`.commit-history`), without its 44 px heading. Window scales above 100 % were emulated with
DevTools (`deviceScaleFactor`, viewport in CSS pixels) without touching the machine's settings.

| Viewport (CSS px) | Scale | Banner before / after | Result before / after | Commit list before / after | Status column before / after |
| --- | --- | --- | --- | --- | --- |
| 800x560 | 100 % | 127 / 63 | 114 / 46 | **68 / 197** | 113 / 116 |
| 1024x640 | 100 % | 127 / 63 | 114 / 43 | 261 / 396 | 305 / 440 |
| 1100x720 | 100 % | 127 / 63 | 114 / 43 | 341 / 476 | 385 / 520 |
| 1366x768 | 100 % | 127 / 63 | 114 / 43 | 389 / 524 | 433 / 568 |
| 1920x1080 | 100 % | 127 / 63 | 114 / 43 | 701 / 836 | 745 / 880 |
| 1093x614 (1366x768 at 125 %) | 125 % | 127 / 63 | 114 / 43 | 235 / 370 | 279 / 414 |
| 1280x720 (1920x1080 at 150 %) | 150 % | 127 / 63 | 114 / 43 | 341 / 476 | 385 / 520 |

"Before" is the Release executable of `a038917f`, "after" that of `ca3d42a9`, same driver. At every size no button of the
banner, the result or the commit panel is cut or outside the window, and the page does not overflow. Below 900 px the
status column goes under the history; during an operation it is now held to 132 px and its panes may shrink, their own
lists scrolling (the column itself does not). The window cannot be smaller than 800x560 (`tauri.conf.json`); a
1366x768 screen at 150 % (911x512) cannot hold that window, which is outside GitMiro.

### UX3: confirmation dialogs

- Fixed title; one scrolling body; fixed footer with the acknowledgement (when reinforced), Cancel and the confirmation.
  The acknowledgement is in view as soon as the dialog opens, at 800x560 too, whatever the number of files.
- "Before you confirm" summarizes the risks, one line per group (`Certain loss: changes that will be lost (300 files).`,
  `Possible loss: conflicted files (1 file).`) and, for Skip and Abort, "GitMiro does not create a backup. Discarded
  changes may be unrecoverable."
- Each group keeps its title, full count, certainty and explanation; it lists 5 paths and "Show all 300 files (295
  more)" lists every one, in the same scroll. Lists no longer scroll on their own: the double scroll is gone.
- Unchanged: first focus on Cancel, Escape, Tab kept inside, confirmation off until acknowledged, one confirmation per
  preparation, nothing written when the dialog opens.
- Checked on the real page: 0 file (Abort at an edit stop), 1 file (Abort of a rebase with autostash, Abort of a revert),
  2 files with a 207-character path (Abort of a merge), 300 files and two groups (Skip), at 1100x720 and 800x560.

### UX4: Amend at an edit stop

The capture's "A new commit" was typed by the E2E driver, but it showed a real defect: the box was empty, the button was
"Amend commit" yet stayed off until "Amend previous commit" was ticked. Now, at an identified edit stop (HEAD not moved):

- no box to tick; "Amend commit `5e43a35` To edit" names the commit and the message box holds its real message;
- the message is keyed on the repository and HEAD: a status refresh keeps what was typed; another commit, another
  repository, a moved HEAD or the end of the rebase empties the box, so the message never reaches another commit;
- Rust still refuses an amend once HEAD moved (B3). Outside a rebase the panel and its box are as before.

### UX6: stale preview

"The repository has changed. / The previous preview is no longer valid. Review the current repository state before
continuing. / GitMiro did not apply this action." It is shown when the page drops a preview (it sent nothing) and when
Rust refuses the confirmation as `stale` (a `refused` outcome is returned before any mutation, GM-110 section 6). Other
refusals keep Rust's words. Close keeps the first focus; Check again only prepares again.

### UX7: missing author identity

The former "Commit merge" called `commit_repository`; without an identity it opened the Commit author dialog, which
commits with `-c user.name -c user.email` and, if asked, writes them with `git config --global`. That path cannot serve
Continue: `commit_repository` concludes a merge with `git commit`, outside the preparation and its token, the bypass
this task forbids; `confirm_operation_action` takes no identity, and no command writes an identity alone. Giving
Continue an identity needs a backend change (an identity argument to the confirmation, or a configuration command with
its own consent), left to an owner decision. Without it:

- the Continue dialog says no author is set, gives the two `git config` commands, and offers Check again, which reads
  the repository (identity included) and prepares again;
- a refusal by Git is worded by its cause: hook (`hook_rejected`), signature (`signature_failed`), missing identity (no
  such detail and no identity in the local or global configuration), otherwise "See Git's output for the reason.";
- GitMiro writes no configuration and never runs Continue again by itself. The E2E checks the whole path: refused
  without identity, the user sets one in a terminal, Continue concludes the merge with it.

### Functional checks (section 9 of the request)

| Check | Result |
| --- | --- |
| No ordinary commit around a merge, rebase, cherry-pick or revert | no message box nor commit button during them (E2E: merge, rebase, cherry-pick, revert, am, ambiguous) |
| Conflicts only: no commit while unmerged entries remain | new: the button stays off with "Commit unavailable until every conflict is resolved and staged."; Ctrl+Enter commits nothing (E2E) |
| Shortcuts | Ctrl+Enter goes through the same `canCommit`; there is no message box during an operation |
| Errors after a refresh | the result survives Refresh (E2E, hook) |
| Another repository | prompt and result are reset when a repository opens (E2E) |
| Stale confirmations | dropped on status, refused by Rust (E2E) |
| Details with the keyboard | Enter opens them, Tab reaches each Resolve button (E2E) |

Focus return after HEAD moved in a terminal without operation (characterized on the Release executable): the status is
read, but the history and the HEAD of the sidebar stay those shown before (`HEAD On main at da330a5` while HEAD is
`8ea01e5`) until the repository is read again. The page only reloads the history when the operation key changes, and
`refresh_repository_status` returns no HEAD: noticing it needs HEAD in that answer (backend) or a full read on every
focus (cost). Recorded for GM-112.

### Tests and evidence

Windows 11, Git 2.51.0.windows.1, 2026-12-22, product SHA `ca3d42a9`.

| Check | Result |
| --- | --- |
| `npm test` | 102 passed, 25 of them in `tests/operations.test.mjs` (pure logic: wording, availability, composer, summary, stale, refusal causes) |
| `npm run build`, `git diff --check` | pass |
| `npm run tauri build -- --no-bundle` | pass, from the sources of `ca3d42a9` |
| `node docs/gm111/e2e-operations.mjs <release-exe> docs/gm111/captures` | 89 of 89 in six groups, `docs/gm111/e2e-result.txt` |
| Rust | not run: no Rust file changed |

The 60 assertions of the first delivery are kept, except these, replaced by equal or stronger ones:

| Former assertion | Replaced by |
| --- | --- |
| Continue "not yet" shown as a line | instruction line, and the count as the button's description |
| Skip: the 300 paths in the page at once | 5 shown, Show all gives the 300 |
| Skip at 800x560: the lists scroll | the body is the only scroller; acknowledgement and buttons in view; still so with the 300 shown |
| Edit stop: an empty message box | the box holds the stopped commit's own message |
| Edit stop: commit off and a box to tick | no box; Amend commit ready at once; typed text kept through a refresh; not carried after the end |
| Revert: "not available, a revert and a revert --no-commit…" | the plain instruction, and the explanation in Details |

New: footer and acknowledgement in view for 0, 1, 2 and 300 files, single scroller, full counts and certainties, the
Escape and focus return of Skip, details by keyboard, stale wording, hook as the cause, identity path, no configuration
written, no automatic retry, no commit with conflicts only, Ctrl+Enter, reset on another repository, 7 window sizes.

Captures, light and dark (`docs/gm111/captures/`, 46 files, fixtures under a neutral `D:/gitmiro-e2e` root): the 19
scenes of section 9, taken again, and four new ones: `rebase-result-small` (800x560, banner and result),
`rebase-skip-all` (the 300 paths shown), `merge-identity` (Continue without author) and `merge-identity-refused`.

![Rebase stopped again at 800x560, dark](gm111/captures/gm111-rebase-result-small-dark.png)
![Skip with 300 files at 800x560, light](gm111/captures/gm111-rebase-skip-small-light.png)
![Amend at an edit stop, light](gm111/captures/gm111-rebase-edit-light.png)
![Stale preview, dark](gm111/captures/gm111-rebase-stale-dark.png)

### Remaining limits

- Continue cannot set an identity (UX7): backend decision.
- HEAD moved outside an operation is not noticed on focus return: GM-112.
- Window scales were emulated in DevTools, not set in Windows; a screen reader pass and the scenarios of section 11
  stay in GM-112.

## 13. The look of the original app (issue #111, 2026-12-28)

The screens of an operation are now those of the original app (`main`, 2.0.5). Sections 2, 3 and 5 to 8 still hold; this one
replaces what sections 1, 4 and 12 say of the places and of the words. The differences that stay are in the issue.

| Zone | What it shows |
| --- | --- |
| Banner | the operation ("Merging topic into main"), under it what is left to do; at the right "⋮" (Details), Abort, Skip and Continue |
| Right column | the card "Needs your attention": the files in conflict, Resolve conflicts, and what comes next; then "Changes not staged" and the staged files. There is a message box only at an edit stop |
| Middle, for a rebase | the commits that it makes again: applied, the one it stopped at, waiting. "Show the history" brings the history and the side panel back, with the progress in one line above |
| A file in conflict | the conflicted files at the left; its two sides in the middle; the result under them |

- `src/operations.ts` has the words, `src/Conflicts.tsx` the card and the list of the conflicted files, `src/RebaseSteps.tsx` the
  commits of a rebase, `src/ConflictResolver.tsx` the two sides and the result.
- Classes of `.repository-layout` choose the panes: `operation-stopped`, `operation-resolving`, `operation-steps`. A hidden pane
  stays mounted, so the history keeps its scroll and what it loaded.
- `RepositoryStatus.operation.progress` (`src-tauri/src/operation.rs`) is new, for a rebase of the merge backend: it comes from
  the `done` and `git-rebase-todo` lists of Git. Only the lines that make a commit count, so "Commit 3 of 5" may differ from the step
  that Git counts. The subjects are read from the commits, never from the lists, whose format is a setting of Git. At most 200
  commits are told, around the one of the stop.
- A box per line, per side of a conflict and per side of the file says what is kept; "⋮" on a conflict has the five whole
  choices of GM-80, and "⋮" on the file has Reload conflict and the actions of its row. Once the result is edited by hand the
  boxes no longer change it: a line says so until Discard edits.
- A file that one side deleted opens with the choice of the original app, Delete file or Keep modified file. It is the whole-side
  resolution of GM-81: same token, same backup.
- An interactive rebase is planned over the whole page; it is still a modal dialog.
- Below 900 px the card goes under the side panel, and the history keeps its whole height. The `layout` group of
  `e2e-operations.mjs` measures it at the seven sizes of section 12: at 800x560, with the banner and the result of a Continue, at
  least 180 px of commits show, those of the rebase as well as those of the history.

Checks: `docs/gm111/e2e-operations.mjs` (its groups follow the new screens) and `docs/issue-111/e2e-conflicts.mjs` (boxes, result
edited by hand, file deleted on one side). `docs/gm111/e2e-result.txt` and the captures above are those of GM-111.
