# GM-109: detection of in-progress Git operations and XY conflicts (T5.2.2)

Task GM-109 (US5.2 / GM-39, Feature F5.2 / GM-19). Backend only: one Rust detector of the operation in progress in a
worktree and of its conflicts, exposed in the repository status, and used by the existing refusals. No Continue, Skip
or Abort, no UI change, no new mutating Git command. The rules come from the GM-108 audit
([`gm108-operation-audit.md`](gm108-operation-audit.md), section 5.2) and the arbitrations A1 to A17 the owner
validated on 2026-12-21 (section 16 of that report).

References:

- Branch `feat/GM-39-operation-recovery`, Story base `main@2f46883d4e9173a279a0964cbc732151ffa2121a`, GM-108 commits
  `5aaa895a`, `057132e9`; GM-108 decisions `b9d3e0c7`; product commits `a580372c` (detector) and `d9731b01` (fix
  found on Unix, section 12; validated SHA); Debian runner `ad32f610`.
- Code: [`src-tauri/src/operation.rs`](../src-tauri/src/operation.rs), tests
  [`src-tauri/src/operation_tests.rs`](../src-tauri/src/operation_tests.rs); integration in `lib.rs`
  (`RepositoryStatus`, `parse_status`, `repository_status`, `commit_message_path`) and `branches.rs` (`read`,
  `refusal`).

## 1. Architecture

One module, `operation.rs`, with three entry points:

| Function | Used by | Git processes |
| --- | --- | --- |
| `detect(root, conflicts)` | `repository_status` (status refresh, `open_repository`, every action that returns a status) | 1 `rev-parse`, plus 1 `cat-file --batch` when a marker names a commit |
| `markers(root)` | `branches::refusal` (branch actions, pull, tag checkout) | 1 `rev-parse` |
| `Paths::read(root)` | `detect`, `markers`, the commit message draft (`commit_message_metadata`, `write_commit_message`) | 1 `rev-parse` |

Plus two conflict parsers: `conflict_record` (a `u` record of the status `parse_status` already reads) and `unmerged`
(`ls-files -u -z`, only when the status output was cut at its 512 KiB limit).

How it reads, and what it never does:

1. `git --no-optional-locks rev-parse --git-path <name>...` resolves the 13 state paths in one call (`rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `REBASE_HEAD`, `sequencer`,
   `BISECT_LOG`, `MERGE_MSG`, `MERGE_AUTOSTASH`, `index`, `COMMIT_EDITMSG`, and `HEAD` since GM-112). Git answers for the worktree it runs in:
   `.git` may be a directory or a file, the Git directory may differ from the common directory. The output must have
   exactly 13 lines (a path with a newline is refused, not guessed). Each line is joined to the worktree directory
   (Git prints `.git/MERGE_HEAD` in a main worktree, an absolute path in a linked one). The default format is
   required: `--path-format=absolute` runs `realpath`, so on Git 2.39.5 and 2.43 a marker that is a symbolic link
   came back as its target and was then read as a regular file (found by the Unix runs of `a580372c`, section 12).
2. The files are read directly, never through Git: `symlink_metadata` first (a symbolic link, a directory where a file
   is expected, a special file are refused, never followed), then at most 4 KiB (object ids, names, numbers), 1 MiB
   (messages) or 4 MiB (`MERGE_HEAD`, `done`, `sequencer/todo`). Larger, unreadable or invalid: the state is `Unknown`.
   Presence-only markers (`REBASE_HEAD`, `BISECT_LOG`, `MERGE_AUTOSTASH`, `index.lock`, `rebase-merge/autostash`...)
   are not opened.
3. Everything is read twice and must read the same; otherwise again, up to three more times, then `Unknown` ("the
   operation files kept changing while they were read"). This catches Git writing the files during the observation.
4. Every object id must be a full hexadecimal id (40 or 64 characters) before it reaches Git; the ids are then checked
   in one `git --no-optional-locks cat-file --batch` with `GIT_NO_REPLACE_OBJECTS=1` and `GIT_NO_LAZY_FETCH=1` (as
   `tags.rs` does): a replace ref cannot substitute a commit, a partial clone cannot fetch. Only `HEAD` and those ids
   are sent on stdin, never text from a state file. The same call gives each commit's subject and HEAD's id.
5. Nothing is written: no index refresh, no marker removed, repaired or rewritten, no editor, hook, filter or network
   access (`rev-parse`, `cat-file` and `ls-files` run none of them). The test `detection_writes_nothing` compares every
   byte of the fixture (Git directory included) before and after `detect` and `markers` on four states.

Errors: `detect` and `markers` return `Err` only when Git cannot resolve the state paths (the status would fail too).
Anything else that cannot be read or does not hold together becomes `Operation::Unknown { reason }`, with the markers
listed: an error is never turned into `None`.

## 2. Rust model

```rust
struct OperationState {
    #[serde(flatten)] operation: Operation,
    markers: Vec<&'static str>,   // present, in a fixed order, stale ones included
    bisect: bool,                 // BISECT_LOG, alone or next to another operation
    index_locked: bool,           // <index>.lock exists; never removed
    conflicts: Vec<Conflict>,
    notice_only: Option<Notice>,  // why no Continue/Skip/Abort may be offered at all
}

#[serde(tag = "kind", rename_all = "snake_case")]
enum Operation {
    None,
    ConflictsOnly,
    Merge { heads: Vec<CommitRef>, message: Option<String>, autostash: bool },
    Rebase(Rebase),
    CherryPick(Pick),
    Revert(Pick),
    Am { step: Option<Step> },
    Bisect,
    Ambiguous { reason: String },
    Unknown { reason: String },
}

struct Rebase {
    backend: Backend,               // merge | apply (A1: one rebase state)
    branch: Option<String>,         // head-name; None = started on a detached HEAD
    onto: CommitRef,
    orig_head: String,
    step: Option<Step>,             // msgnum/end or next/last as written, never computed
    command: Option<String>,        // current todo command (merge backend), long form
    current: Option<CommitRef>,     // commit of the current step
    stop: RebaseStop,               // conflict | edit | uncommitted | other
    head_moved: Option<bool>,       // edit stop only: HEAD is no longer the stopped commit
    message: Option<String>,        // rebase-merge/message
    autostash: bool, update_refs: bool,
    merge_step: bool,               // rebase -r stopped on a merge (MERGE_HEAD belongs to it)
}

struct Pick {                       // cherry-pick or revert
    current: Option<CommitRef>,     // CHERRY_PICK_HEAD / REVERT_HEAD
    message: Option<String>,        // MERGE_MSG
    sequence: bool,                 // sequencer/ exists
    remaining: Option<u32>,         // commands in sequencer/todo, the current one included
    stopped_after_commit: bool,     // sequence without its *_HEAD after a manual commit (c05, v05)
    no_commit: Option<bool>,        // known for a sequence only (sequencer/opts)
}

struct CommitRef { id: String /* full */, subject: Option<String> }
struct Step { number: u32, total: u32 }
struct Conflict { path: String, path_bytes: Vec<u8>, code: ConflictCode,
                  stage1: Option<IndexStage>, stage2: Option<IndexStage>, stage3: Option<IndexStage> }
struct IndexStage { mode: String, id: String }
enum ConflictCode { DD, AU, UD, UA, DU, AA, UU }
enum Notice { Ambiguous, Unknown, ConflictsOnly, Am, Bisect, RebaseMergeStep, NoCommit }
```

Absent optional data is `None` (`null` in JSON), never a made-up value: no step when `msgnum`/`end` are missing,
unparsable or out of range (o11 shows 7/9 on Git 2.39.5 and 7/7 later: the numbers are shown as written, never checked
against a count), no `current` when `done` names no full object id, no subject for a commit without a message, no
`no_commit` for a single pick or revert (Git does not record it).

## 3. IPC representation

`RepositoryStatus` (returned by `refresh_repository_status`, inside `RepositorySummary` for `open_repository` and the
other commands that return a summary) gains one field, `operation`; every existing field is unchanged. A merge-backend
rebase stopped on a conflict:

```json
{
  "staged": [],
  "unstaged": [{ "path": "a.txt", "path_bytes": [97, 46, 116, 120, 116], "kind": "conflicting" }],
  "truncated": false,
  "merging": false,
  "operation": {
    "kind": "rebase",
    "backend": "merge",
    "branch": "refs/heads/topic",
    "onto": { "id": "<40 or 64 hex>", "subject": "main: add w" },
    "orig_head": "<id>",
    "step": { "number": 2, "total": 3 },
    "command": "pick",
    "current": { "id": "<id>", "subject": "topic: a3" },
    "stop": "conflict",
    "head_moved": null,
    "message": "topic: a3\n",
    "autostash": false,
    "update_refs": false,
    "merge_step": false,
    "markers": ["rebase-merge", "REBASE_HEAD", "MERGE_MSG"],
    "bisect": false,
    "index_locked": false,
    "conflicts": [{
      "path": "a.txt", "path_bytes": [97, 46, 116, 120, 116], "code": "UU",
      "stage1": { "mode": "100644", "id": "<id>" },
      "stage2": { "mode": "100644", "id": "<id>" },
      "stage3": { "mode": "100644", "id": "<id>" }
    }],
    "notice_only": null
  }
}
```

Other kinds serialize the same way: `{"kind": "none", ...}`, `{"kind": "merge", "heads": [...], "message": ...,
"autostash": ...}`, `{"kind": "cherry_pick", "current": ..., "sequence": ..., ...}`, `{"kind": "unknown", "reason":
"MERGE_HEAD names ..., which is not a commit here"}`. No command was added: the frontend type `RepositoryStatus` in
`src/App.tsx` is unchanged and ignores the new field until GM-111.

## 4. Detection order

As implemented in `classify` (GM-108 rule 5.2, with the additions marked "new"):

1. Read errors: a `rebase-merge`, `rebase-apply` or `sequencer` that is not a directory, or any file the rule needs
   that is unreadable, too large, a link or not a file: **unknown**.
2. `MERGE_HEAD` (one full id per line, at least one), `CHERRY_PICK_HEAD`, `REVERT_HEAD` (first line a full id):
   otherwise **unknown** (o09; new: an empty `MERGE_HEAD`).
3. `rebase-merge/` and `rebase-apply/` together: **ambiguous**.
4. `rebase-merge/`: `head-name` (a `refs/` name or `detached HEAD`), `onto`, `orig-head` (new: required, Git always
   writes it) and `git-rebase-todo` or `done` required, else **unknown** (o08). `rebase-apply/`: exactly one of
   `applying` (am) and `rebasing` (rebase), else **unknown**; a rebase needs `head-name`, `onto`, `orig-head`.
5. One `cat-file --batch` checks every id: each `*_HEAD`, `onto`, `orig-head`, the current step, `amend`,
   `original-commit` must be a commit, else **unknown**.
6. Rebase (either backend):
   - `sequencer/` next to it (new) or `REVERT_HEAD`: **ambiguous**;
   - `CHERRY_PICK_HEAD` equal to the current step of a merge-backend rebase: the rebase's own (stop `uncommitted`,
     r06); any other: **ambiguous** (o12);
   - `MERGE_HEAD` with current command `merge`: `rebase -r` merge step (o11); otherwise **ambiguous** (o13);
   - stop: `uncommitted`, else `conflict` (unmerged entries), else `edit` (`amend` present; `head_moved` compares it
     with HEAD), else `other` (the GM-108 order).
7. am session (`rebase-apply/applying`): any `*_HEAD` or `sequencer/` next to it (new): **ambiguous**; else **am**.
8. Two of `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`: **ambiguous** (o06).
9. `sequencer/todo` must start with `pick`/`p` or `revert`, else **unknown** (o10).
10. `MERGE_HEAD`: **merge**; with `sequencer/` (new): **ambiguous**.
11. `CHERRY_PICK_HEAD` / `REVERT_HEAD`: **cherry-pick** / **revert**; a sequence whose todo starts with the other verb
    (new): **ambiguous**.
12. `sequencer/` alone: **cherry-pick** or **revert** after a manual commit (c05, v05), unless `sequencer/opts` holds
    `no-commit = true`: then a `--no-commit` sequence stopped on a conflict (new, see 5).
13. `BISECT_LOG`: **bisect**; unmerged entries: **conflicts only**; otherwise **none**. `bisect` is also a flag next
    to any operation.

`REBASE_HEAD` alone (o07) and `MERGE_MSG` alone (v04, a revert with nothing to commit) are stale: kind `none`, listed
in `markers`, never removed.

`notice_only` is set for ambiguous, unknown, conflicts only, am, bisect (D5), `rebase -r` merge steps and `--no-commit`
sequences (A13). It does not mean the other states allow every action: GM-110 decides each action.

## 5. Ambiguous and unsupported states, beyond GM-108

- **`cherry-pick -n` over a range** (found while preparing GM-109, not probed by GM-108): Git keeps `sequencer/` with
  `opts` = `no-commit = true` and writes no `CHERRY_PICK_HEAD`. GM-108's rule would have read it as "a sequence waiting
  after a manual commit" (c05), whose Continue is offered (A12). It is now a cherry-pick with `no_commit: Some(true)`,
  `stopped_after_commit: false` and `notice_only: no_commit` (test `cherry_pick_no_commit_sequence`).
- **Single `revert -n`** (v06): Git writes `REVERT_HEAD` and `MERGE_MSG` exactly as for a plain revert, and records
  no option. The detector cannot tell them apart and says so (`no_commit: None`). On Git 2.51 a plain single revert
  also wrote `ORIG_HEAD` and `revert -n` did not, but `ORIG_HEAD` survives from earlier commands in real repositories,
  so it is not used. A13 ("notice only for `revert -n`") therefore needs a GM-110 decision (section 11).
- Several markers that Git would not write together are ambiguous rather than resolved by a priority (A2):
  rebase + sequence, am + any `*_HEAD`, merge + sequence, `CHERRY_PICK_HEAD` + a revert sequence.

## 6. Conflicts, XY codes and stages

The status `repository_status` already reads (`git status --porcelain=v2 -z`) lists every unmerged path as a `u`
record with its XY code and the mode and object id of stages 1, 2 and 3 (`000000` / zeros for an absent stage). They
are parsed from there (no extra process, no process per file); the existing `StatusKind::Conflicting` entries are kept
unchanged. A record with an unknown code, a malformed mode or an id that is not a full hexadecimal id is rejected (the
whole status fails, as for any malformed record).

| Code | Meaning in Git | Stages present |
| --- | --- | --- |
| DD | both deleted | 1 |
| AU | added by us | 2 |
| UD | deleted by them | 1, 2 |
| UA | added by them | 3 |
| DU | deleted by us | 1, 3 |
| AA | both added | 2, 3 |
| UU | both modified | 1, 2, 3 |

The model keeps Git's stage numbers (`stage1`, `stage2`, `stage3`), not "mine/theirs": during a rebase stage 2 is the
branch being rebased onto and stage 3 the commit being replayed (asserted in `rebase_merge_backend_in_conflict`).
`path_bytes` is the path as Git wrote it (any bytes on Unix); `path` is the display text of `display_git_path`, never
used to rebuild a path.

When the status was cut (`truncated: true`), the `u` records past the cut are lost, so the conflicts are read again
from `git ls-files -u -z` (16 MiB limit) and the code is derived from the stages present, the bijection of the table
above. `every_conflict_code_with_its_stages` checks that both sources give the same list.

The test fixture produces all seven codes in one merge, with Git itself: rename/rename (DD, AU, UA), deletion on
either side (UD, DU), add/add (AA), text, binary, executable bit (stage modes `100644` / `100755`), a gitlink
(`160000`) and a path with spaces and non-ASCII characters; on Unix a second test covers a non-UTF-8 path.

## 7. Linked worktrees

Every path comes from `rev-parse --git-path` run in the worktree itself, so a linked worktree reads
`<common-dir>/worktrees/<name>/rebase-merge`, its own `index.lock`, its own `MERGE_HEAD`. The test
`linked_worktrees_each_report_their_own_operation` (o03, o04) has a merge in the main worktree, a rebase in a linked
worktree and nothing in a third one, in folders whose names hold spaces and non-ASCII characters: each status reports
its own state, `merging` is false in the rebasing worktree, and the linked worktree's `.git` is a file.

## 8. Compatibility with F5.1

| Area | Before | After |
| --- | --- | --- |
| `RepositoryStatus.merging` | `MERGE_HEAD` exists (`merge_in_progress`) | same meaning, read from the detector's markers (A17). It stays true for a `rebase -r` merge step and for ambiguous or unknown states holding `MERGE_HEAD`, as before; the page keeps its "Commit merge" behaviour until GM-111 |
| Commit message draft | `MERGE_MSG` while `MERGE_HEAD` exists, else `COMMIT_EDITMSG` | unchanged (`Paths::merging`); cherry-pick and revert follow in GM-110/GM-111 (A8) |
| `commit_changes` | `--allow-empty` while merging | unchanged |
| `branches::refusal` (checkout, create, rename, delete, upstream, pull, tag checkout) | 7 markers via `rev-parse --git-path` and `exists()`, first match gives the message, then conflicts | same 7 markers, same order, same messages, through `operation::markers`; conflicts from the same status records. A marker that is a dangling symbolic link was missed by `exists()` and now refuses (stricter, never weaker) |
| `branches::read` conflicts flag | any `Conflicting` entry | any `u` record (the same records) |
| Push, fetch, tags, remotes, staging, conflict resolution | unchanged | unchanged (A9's push refusal belongs to GM-110) |
| IPC | `RepositoryStatus` without `operation` | one added field; no command added or changed |

Duplicates removed: `lib.rs` `merge_in_progress` (and its `.git` directory shortcut), the marker loop of
`branches::refusal`, the second resolution of the commit message path (`commit_message_metadata` resolved
`MERGE_HEAD` and the draft path in two calls, now one). Left as they are, outside this task: the other ad hoc
`--git-path` calls (`push.rs`, `push_transport.rs`, `tags.rs`, `pull.rs`, `conflict_blocks.rs`, which resolve other
paths) and the HEAD readers.

Tests changed: the `parse_status` unit test fed a `u` record with 3-character ids (`abc`), which Git never prints; it
now uses full-length ids and also checks the parsed conflict. Its malformed-record test gained three unmerged records
Git would never print (short ids, unknown code, bad mode).

## 9. Performance

Git processes started, counted with `GIT_TRACE` (ignored test `trace_git_calls`, Windows Git 2.51):

| Scenario | `repository_status` before (main worktree) | after | `branches::read` + `refusal` before | after |
| --- | --- | --- | --- | --- |
| Clean repository | 1 (`status`) | 2 (`status`, `rev-parse`) | 7 | 7 |
| Merge in conflict | 1 | 3 (+ `cat-file --batch`) | 7 | 7 |
| Rebase in conflict | 1 | 3 | 7 | 7 |
| Cherry-pick sequence | 1 | 3 | 7 | 7 |
| Linked worktree (any) | 2 (`status`, `rev-parse` for `MERGE_HEAD`) | 2 or 3 | 7 | 7 |
| Status cut at 512 KiB | 1 | + `ls-files -u` | | |

`open_repository`: the draft path took one `rev-parse` before (plus one in a linked worktree) and takes one now. No
process per conflicted file, per sequencer step or per marker; files are read once or twice each, bounded.

Mean durations on the Windows development machine (debug build, `GIT_TRACE` on, 20 runs, same fixtures):
`repository_status` 87 ms on a clean repository (of which detection 42 ms, the `rev-parse` alone 39 ms) and about 124
ms during an operation (detection about 82 ms). The added cost is one process start, or two during an operation. The
former `.git` directory shortcut saved that start in the main worktree; GM-108 (section 5.1) found `rev-parse
--git-path` to be the only reliable resolution and the task asked not to assume `.git` is a directory, so the shortcut
was not kept. Reintroducing it for main worktrees is possible if the owner wants the 40 ms back (section 11).

## 10. Not covered

- Octopus merges (`MERGE_HEAD` with several ids is parsed, not tested), reftable repositories, sparse checkouts, partial clones (a missing commit is `Unknown`
  since lazy fetch is off), submodule contents (US5.15), Git between 2.44 and 2.50.
- `rebase-apply` details beyond progress and the original commit; am and bisect beyond detection (D5).
- Unreadable files by permission (only links, directories, too large and malformed content are tested); symbolic
  link markers (present and dangling) are tested on Unix only, since creating one on Windows needs a privilege.
- SHA-256 repositories are tested for a merge and a rebase in conflict (`sha256_repositories_use_64_character_ids`),
  not for every state.
- `GIT_DIR`, `GIT_INDEX_FILE` and other environment overrides of the Git process: Git honours them when it resolves
  the paths; not tested.
- Race windows: the status and the markers are read by different processes; an external `rebase --skip` between them
  can pair a new step with old conflicts (o15). The detection never claims more than one consistent read of the files;
  GM-110's token and re-read under the lock (A16) handle actions.
- The detector does not compute the GM-110 matrix (available, reinforced, refused per action), the confirmation token,
  nor the "commit may be dropped" (A5) or ignored-file collision (A11) indicators, which need the index and the todo
  commits at prepare time.

## 11. Contracts for GM-110 and GM-111

GM-110 (Continue, Skip, Abort backend):

1. Re-run `operation::detect` under the mutation lock before any action (A16) and refuse when `notice_only` is set,
   `index_locked` is true, or the kind is not merge, rebase, cherry-pick or revert (A2, D5, A13).
2. Map (kind, action) to the fixed argument vectors of GM-108 section 10.3 with `-c rerere.autoUpdate=false -c
   submodule.recurse=false` and `GIT_EDITOR=:` for Continue (A6, A10); timeouts 600 s / 120 s, outcome `Unknown`
   after a timeout (A15).
3. Per-kind facts it relies on: `Rebase.backend` and `stop` (A1, A5, A8), `Rebase.branch` for the push refusal (A9),
   `Pick.stopped_after_commit` (A12: Continue, Abort refused, Skip unavailable), `Merge.autostash` /
   `Rebase.autostash` (A14), `conflicts` for Continue refusal and previews, `Rebase.head_moved` for Amend at an edit
   stop (A8).
4. The snapshot token of GM-108 section 10.4 (markers and their content, index stages, unmerged file contents) is to
   be built by GM-110; the detector's `markers`, `conflicts` and raw reads are its inputs.

To decide before or during GM-110:

1. Single `revert -n` cannot be told from a plain single revert (section 5): treat every single revert as notice only
   until probed, probe a discriminating fact, or accept the plain revert actions for both.
2. `--no-commit` cherry-pick or revert sequences: notice only (A13 by analogy) until probed.
3. Edit stop after the user amended or committed (`head_moved: true`): whether Amend stays allowed (A8).
4. `uncommitted` is recognised for the merge backend only (r06, ar09 were merge-backend probes).
5. Whether to restore the `.git` directory shortcut for main worktrees (section 9).

GM-111 (UI): read `status.operation` instead of `status.merging` (then remove `merging`, A17); label stages by the
operation (rebase: stage 2 is the onto side); show `reason` and `markers` for ambiguous and unknown states; show
progress only when `step` is present.

## 12. Validation

Validated product SHA: `d9731b01fc58bc0865434095c3ccfd249a2a944e` (detector `a580372c` plus the fix below).

| Environment | Versions | Command | Result on `d9731b01` |
| --- | --- | --- | --- |
| Windows 11 (reference) | Git 2.51.0.windows.1, rustc 1.94.0, Node 24.16.0 | `cargo fmt --check` | OK |
| | | `cargo clippy --all-targets -- -D warnings` | OK, no warning |
| | | `cargo test` | 367 passed, 0 failed, 2 ignored |
| | | `npm test` | 77 tests, 77 passed |
| | | `npm run build` | OK |
| | | `git diff --check` | OK |
| WSL Ubuntu | Git 2.43.0, rustc 1.100.1 | `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` | OK |
| | | `cargo test` | 370 passed, 0 failed, 2 ignored |
| Docker Debian 12.13 | Git 2.39.5, rustc 1.94.1, image `rust:1.94-bookworm` `sha256:6ae102bdbf52...` | `cargo test --locked operation::` | 26 passed, 0 failed, 1 ignored |
| | | `cargo test --locked` | 370 passed, 0 failed, 2 ignored |

The counts differ by platform because some tests are Unix-only or Windows-only (among GM-109's, the symbolic link
marker and the non-UTF-8 path). The two ignored tests are `trace_git_calls` (measurement only, section 9) and the GM-80
evidence test. The WSL run used a
clone of this repository checked out at `d9731b01` (`git fetch` from the Windows working copy).

Debian evidence (`docs/gm109/debian-d9731b01/`): the frozen runner `docs/gm109/run-debian-validation.sh` (committed
in `ad32f610`, SHA-256 `40ded441f7cd7066b98aec12f24526372bc842b147c4f55d332d6c43200262c2`, checked inside the
container) exports the tested commit with `git archive`, installs the Tauri build libraries in the throwaway
container only, runs the tests as an unprivileged user, and records `env.txt`, `source-sha.txt`, `script-sha256.txt`,
both test logs and `git-versions.txt` (a wrapper counted 26,879 Git calls, all `git version 2.39.5`). No exclusion:
every test of the suite ran except the two `#[ignore]` ones.

First run, on `a580372c` (evidence kept in `docs/gm109/debian-a580372c/`; the same three failures on WSL Git 2.43,
Windows was green):

- `a_symbolic_link_marker_is_not_followed`: `rev-parse --path-format=absolute --git-path MERGE_HEAD` printed the
  symbolic link's target, so the link was read as a regular file and the merge reported as valid. Fixed in
  `d9731b01` by using the default `--git-path` format (section 1); the test now also covers a dangling link.
- `every_conflict_code_with_its_stages`, `detection_writes_nothing`: test fixture only. It set the executable bit
  in the index alone; with `core.fileMode` (Unix) the next `git switch` refused ("Your local changes to the following
  files would be overwritten by checkout: x.sh"). The fixture now sets the file mode too.

`d9731b01` also adds `sha256_repositories_use_64_character_ids`. Not run: Tauri release build and installers, the
application end to end (deferred by the task), the GitHub Actions CI (excluded), macOS.

## 13. Decisions validated by the owner

On 2026-12-21 the owner validated GM-109 (closed Done / Quality Gate Passed) and settled the open points of section
11 with the arbitrations B1 to B7 below. They complete A1 to A17 for US5.2; GM-110 implements them. Sections 1 to 12
are kept as observed.

| # | Validated decision |
| --- | --- |
| B1 | Single `revert` and single `revert -n` cannot be told apart: probe further before implementing (an index already holding changes before `revert -n` in particular). When the original intent cannot be told, never assume an automatic commit was wanted; refuse the actions whose consequences cannot be established precisely enough; never create a commit silently. |
| B2 | `cherry-pick -n` and `revert -n` sequences stay notice only in US5.2; no automatic resume. |
| B3 | Amend is refused when `head_moved` is true or when the identity of the expected commit cannot be established; it is available only at an identified, compatible Edit stop. This refusal is separate from the Continue rules. |
| B4 | The detection rules of the merge backend are not extended to the apply backend without proof; a state not demonstrated stays unknown or unavailable. |
| B5 | The Git path resolution of GM-109 is kept; no `.git` shortcut is reintroduced. The Release measurement moves to GM-112. |
| B6 | The A5 (commit may disappear) and A11 (file collisions) risks are computed while GM-110 prepares an action. |
| B7 | External interactive rebase: detect the `exec` / `x` instructions that a resume could run, remaining or rescheduled by Git; never run the todo's content directly; refuse Continue or Skip when they can trigger an `exec` not explicitly supported; keep Abort when it is safe; never edit the todo. Full support moves to GM-121. |
