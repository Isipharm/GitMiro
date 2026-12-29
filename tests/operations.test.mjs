// GM-111: the logic behind the operation banner, its confirmations and its results. It does not touch the DOM: focus,
// Escape and the rendering are checked on the real application (docs/gm111/e2e-operations.mjs).
import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_BACKUP,
  STALE,
  actionLabel,
  actionText,
  availability,
  composer,
  confirmArgs,
  confirmable,
  dropStale,
  effectGroups,
  groupSummary,
  isAboutConflicts,
  isStopped,
  lostResultView,
  matchesStatus,
  maskUrls,
  newOperationPrompt,
  nextText,
  operationHeading,
  operationKey,
  operationTitle,
  outcomeView,
  prepared,
  progressText,
  promptTitle,
  refusalText,
  replayed,
  riskText,
  runOperation,
  sideNames,
  sidesText,
  stopText,
  stoppedCommits,
} from "../src/operations.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const commit = { id: A, subject: "Fix the parser" };
const bytes = (path) => [...new TextEncoder().encode(path)];
const conflict = (path, code = "UU") => ({ path, path_bytes: bytes(path), code, stage1: null, stage2: null, stage3: null });
const common = { markers: [], bisect: false, index_locked: false, conflicts: [], notice_only: null };
const none = { kind: "none", ...common };
const merge = (extra) => ({ kind: "merge", heads: [commit], message: "Merge topic", autostash: false, ...common, ...extra });
const rebase = (extra) => ({
  kind: "rebase", backend: "merge", branch: "refs/heads/topic", onto: { id: B, subject: "Base" }, orig_head: C, step: { number: 2, total: 5 },
  command: `pick ${A}`, current: commit, stop: "conflict", head_moved: null, message: null, autostash: false, update_refs: false,
  merge_step: false, ...common, ...extra,
});
const pick = (extra) => ({
  kind: "cherry_pick", current: commit, message: "Fix the parser", sequence: false, remaining: null, stopped_after_commit: false,
  no_commit: false, ...common, ...extra,
});
const revert = (extra) => ({ ...pick({ no_commit: null, ...extra }), kind: "revert" });
const effect = (path, kind) => ({ path, path_bytes: bytes(path), effect: kind });
const preparation = (extra) => ({
  token: "token-1", action: "continue", repository: "D:\\repo", worktree_git_dir: "D:\\repo\\.git", head: B, head_ref: "refs/heads/main",
  operation: merge(), command: "git merge --continue", message: "Merge topic", message_editable: true, level: "standard", effects: [],
  risks: [], refusals: [], ...extra,
});
const prompt = (extra, action = extra?.action ?? "continue") => prepared(newOperationPrompt(action), preparation(extra));
const outcome = (extra) => ({
  kind: "completed", action: "continue", details: [], refusal: null, command: "git merge --continue", exit_code: 0, stdout: "", stderr: "",
  before: { head: A, head_ref: "refs/heads/main", stash: null, operation: merge() },
  after: { head: B, head_ref: "refs/heads/main", stash: null, operation: none }, differences: null, ...extra,
});
const states = (state, offered) => Object.fromEntries(availability(state, offered).map(({ action, state }) => [action, state]));

test("the banner names every operation and its commits", () => {
  assert.equal(operationTitle(merge()), "Merge in progress");
  assert.equal(operationTitle(rebase()), "Rebase in progress");
  assert.equal(operationTitle(pick()), "Cherry-pick in progress");
  assert.equal(operationTitle(revert()), "Revert in progress");
  assert.equal(operationTitle({ kind: "conflicts_only", ...common }), "Conflicts without an operation");
  assert.equal(operationTitle({ kind: "ambiguous", reason: "x", ...common }), "Multiple Git operations detected");
  assert.equal(operationTitle({ kind: "unknown", reason: "x", ...common }), "Operation that cannot be identified");
  assert.deepEqual(stoppedCommits(merge({ heads: [commit, { id: B, subject: null }] })).map(({ id }) => id), [A, B]);
  assert.deepEqual(stoppedCommits(rebase({ current: null })), []);
  assert.deepEqual(stoppedCommits({ kind: "am", step: null, ...common }), []);
});

test("the banner says what is going on with what, in the words of the original app", () => {
  const references = [{ id: B, name: "v1", kind: "tag" }, { id: B, name: "origin/main", kind: "remote" }, { id: B, name: "main", kind: "local" }];
  const heading = (state, known = references) => operationHeading(state, sideNames(state, "main", known));
  assert.equal(heading(merge({ message: "Merge branch 'feat/ui' into main\n\n# Conflicts:\n" })), "Merging feat/ui into main");
  assert.equal(heading(merge({ message: "Merge remote-tracking branch 'origin/feat/ui'" })), "Merging origin/feat/ui into main");
  assert.equal(heading(merge()), "Merging aaaaaaa into main", "a message written by hand does not name the branch: the commit does");
  assert.equal(heading(merge({ heads: [commit, { id: B, subject: null }], message: "Merge branches 'a' and 'b'" })), "Merge in progress");
  assert.equal(heading(rebase()), "Rebasing topic onto main");
  assert.equal(heading(rebase(), references.slice(0, 2)), "Rebasing topic onto origin/main");
  assert.equal(heading(rebase({ branch: null }), []), "Rebasing detached HEAD onto bbbbbbb");
  assert.equal(heading(pick()), "Cherry-pick in progress");
  assert.equal(heading(revert()), "Revert in progress");
  assert.deepEqual(sideNames(pick(), "main"), { current: "main", incoming: "aaaaaaa" });
  assert.deepEqual(sideNames(revert(), "main"), { current: "main", incoming: "before aaaaaaa" });
  assert.deepEqual(sideNames({ kind: "conflicts_only", ...common }, "main"), { current: null, incoming: null }, "Git does not say where they come from");
  assert.deepEqual([merge(), rebase(), pick(), revert()].map(isStopped), [true, true, true, true]);
  assert.deepEqual(["none", "conflicts_only", "am", "bisect", "ambiguous", "unknown"].map((kind) => isStopped({ kind })), Array(6).fill(false));
});

test("the buttons are in the order and the words of the original app", () => {
  const labels = (state, offered) => availability(state, offered).map(({ action }) => actionLabel(action, state));
  assert.deepEqual(labels(rebase(), ["continue", "skip", "abort"]), ["Abort rebase", "Skip this commit", "Continue"]);
  assert.deepEqual(labels(merge(), ["continue", "abort"]), ["Abort merge", "Continue merge"]);
  assert.deepEqual(labels(revert(), ["continue", "skip", "abort"]), ["Abort revert", "Skip this commit", "Continue revert"]);
});

test("progress is only what Git recorded", () => {
  assert.equal(progressText(rebase()), "Step 2 of 5");
  assert.equal(progressText(rebase({ step: null })), null);
  assert.equal(progressText({ kind: "am", step: { number: 1, total: 3 }, ...common }), "Step 1 of 3");
  assert.equal(progressText(merge()), null);
  assert.equal(progressText(pick()), null, "a single pick has no progress");
  assert.equal(progressText(pick({ sequence: true, remaining: null })), null);
  assert.equal(progressText(pick({ sequence: true, remaining: 1 })), "1 commit left, this one included");
  assert.equal(progressText(pick({ sequence: true, remaining: 2, stopped_after_commit: true })), "2 commits left");
});

test("the instruction follows the detected facts, in one sentence", () => {
  const text = (state, staged = 1, unstaged = 0) => stopText(state, { staged, unstaged });
  assert.equal(text(merge({ conflicts: [conflict("a")] })), "1 file still has conflicts. Resolve it, then continue the merge.");
  assert.equal(text(rebase({ conflicts: [conflict("a"), conflict("b")] })),
    "Commit 2 of 5 stopped on a conflict. 2 files still have conflicts. Resolve them, then continue the rebase.");
  assert.equal(text(pick({ sequence: true, remaining: 3, conflicts: [conflict("a")] })),
    "3 commits left, this one included. 1 file still has conflicts. Resolve it, then continue the cherry-pick.");
  assert.equal(text(merge()), "All conflicts are resolved. Continue the merge.");
  assert.equal(text(merge(), 0, 2), "All conflicts are resolved. Continue the merge.", "what is not staged stays out of the merge");
  assert.match(text(rebase({ stop: "edit", head_moved: false })), /Amend it if needed/);
  assert.match(text(rebase({ stop: "edit", head_moved: true })), /HEAD has moved/);
  assert.match(text(rebase({ stop: "other", current: null })), /between two steps/);
  const settled = rebase({ stop: "other", markers: ["REBASE_HEAD"] });
  assert.equal(text(settled), "All conflicts are resolved. Continue the rebase.");
  assert.equal(text(settled, 1, 1), "Some changes aren't staged. Stage them, then continue the rebase.");
  assert.equal(text(settled, 0), "Nothing left to commit for this commit. Skip it to go on with the rebase.");
  assert.equal(text(revert()), "All conflicts are resolved. Continue the revert.");
  assert.match(text(revert({ stopped_after_commit: true })), /committed by hand/);
});

test("the card of the conflicts says what comes next, and promises nothing that GitMiro cannot do", () => {
  const all = ["continue", "skip", "abort"], conflicts = [conflict("a")];
  assert.equal(nextText(merge({ conflicts }), all, 0, 0), "Fixing the conflict stages the file. Then Continue finishes the operation.");
  assert.equal(nextText(rebase({ conflicts }), all, 0, 3), "Fixing the conflict stages the file. Then Continue replays the next commit.");
  assert.equal(nextText(rebase({ step: { number: 5, total: 5 } }), all, 1, 0), "Everything is staged. Continue finishes the operation.");
  assert.equal(nextText(rebase(), all, 0, 0), null, "the banner says to skip this commit");
  assert.equal(nextText(pick({ sequence: true, remaining: 2 }), all, 1, 0), "Everything is staged. Continue replays the next commit.");
  assert.equal(nextText(pick({ sequence: true, remaining: 1 }), all, 1, 0), "Everything is staged. Continue finishes the operation.");
  assert.equal(nextText(merge(), all, 0, 1), "Some changes aren't staged yet. Stage them to include them in the commit.");
  assert.equal(nextText(pick({ no_commit: true, notice_only: "no_commit", conflicts }), [], 0, 0), null);
  const about = (state) => isAboutConflicts(state);
  assert.deepEqual([merge(), pick(), rebase(), rebase({ stop: "other", markers: ["REBASE_HEAD"] })].map(about), [true, true, true, true]);
  assert.deepEqual([rebase({ stop: "edit" }), rebase({ stop: "uncommitted" }), rebase({ stop: "other", current: null }), { kind: "conflicts_only", ...common, conflicts }].map(about),
    [false, false, false, false]);
});

test("contradictory or unreadable markers are explained simply, their names left to the details", () => {
  const reason = "Markers of several operations exist (MERGE_HEAD, CHERRY_PICK_HEAD)";
  const none = { staged: 0, unstaged: 0 };
  const ambiguous = stopText({ kind: "ambiguous", reason, ...common, notice_only: "ambiguous" }, none);
  assert.match(ambiguous, /more than one operation.*Finish it in a terminal/);
  assert.doesNotMatch(ambiguous, /MERGE_HEAD|CHERRY_PICK_HEAD/);
  assert.doesNotMatch(stopText({ kind: "unknown", reason: "HEAD is unreadable", ...common, notice_only: "unknown" }, none), /HEAD is unreadable/);
});

test("actions follow what Rust offers, whatever the state looks like", () => {
  const all = ["continue", "skip", "abort"];
  assert.deepEqual(states(merge(), ["continue", "abort"]), { continue: "available", abort: "available" });
  assert.deepEqual(states(merge({ conflicts: [conflict("a")] }), ["continue", "abort"]), { continue: "waiting", abort: "available" });
  assert.deepEqual(states(rebase(), all), { continue: "available", skip: "available", abort: "available" });
  assert.deepEqual(states(rebase({ backend: "apply" }), all), { continue: "available", skip: "available", abort: "available" });
  assert.deepEqual(states(pick({ sequence: true, remaining: 3 }), all), { continue: "available", skip: "available", abort: "available" });
  assert.deepEqual(states(pick({ stopped_after_commit: true }), ["continue"]), { continue: "available", skip: "inapplicable", abort: "refused" });
  assert.deepEqual(states(revert(), all), { continue: "available", skip: "available", abort: "available" });
  assert.deepEqual(states(rebase(), []), { continue: "refused", skip: "refused", abort: "refused" }, "nothing offered, no button");
  for (const { state, reason } of availability(revert(), ["abort"])) assert.equal(state === "available", reason === null, "an absence is explained");
});

test("notice-only states never get an action, even if one were offered", () => {
  for (const [kind, notice] of [["conflicts_only", "conflicts_only"], ["am", "am"], ["bisect", "bisect"], ["ambiguous", "ambiguous"], ["unknown", "unknown"]]) {
    const state = { kind, reason: "r", step: null, ...common, notice_only: notice };
    assert.deepEqual(availability(state, ["continue", "skip", "abort"]), [], kind);
    assert.ok(stopText(state, { staged: 0, unstaged: 0 }).length > 20, kind);
  }
  assert.deepEqual(availability(rebase({ merge_step: true, notice_only: "rebase_merge_step" }), ["abort"]), []);
  assert.deepEqual(availability(pick({ no_commit: true, notice_only: "no_commit" }), ["continue"]), []);
  assert.deepEqual(availability(none, ["abort"]), []);
});

test("the commit panel cannot bypass an operation", () => {
  assert.deepEqual(composer(none, []), { mode: "commit", note: null });
  const stashPop = composer({ kind: "conflicts_only", ...common, conflicts: [conflict("a")], notice_only: "conflicts_only" }, []);
  assert.equal(stashPop.mode, "commit", "the draft stays the user's");
  assert.match(stashPop.note, /until every conflict is resolved and staged/);
  assert.equal(composer({ kind: "bisect", ...common, notice_only: "bisect" }, []).mode, "commit");
  for (const state of [merge(), rebase(), pick(), revert(), { kind: "am", step: null, ...common, notice_only: "am" },
    { kind: "ambiguous", reason: "r", ...common, notice_only: "ambiguous" }, { kind: "unknown", reason: "r", ...common, notice_only: "unknown" }]) {
    assert.equal(composer(state, []).mode, "operation", state.kind);
    assert.ok(composer(state, []).note, state.kind);
  }
  assert.match(composer(merge(), ["continue", "abort"]).note, /reviewed when you continue the merge/);
  assert.equal(composer(rebase(), ["continue"]).note, "Commit unavailable during rebase.");
  assert.match(composer(pick({ no_commit: true, notice_only: "no_commit" }), []).note, /Finish it in a terminal/);
  assert.equal(composer(rebase({ stop: "edit", head_moved: false }), []).mode, "amend");
  assert.equal(composer(rebase({ stop: "edit", head_moved: true }), []).mode, "operation");
  assert.equal(composer(rebase({ stop: "edit", head_moved: null }), []).mode, "operation", "an unknown HEAD is not an unmoved HEAD");
  assert.equal(composer(rebase({ stop: "uncommitted" }), []).mode, "operation");
  assert.equal(composer(rebase({ stop: "edit", head_moved: false, notice_only: "rebase_merge_step" }), []).mode, "operation");
});

test("the sides of a conflict are named by the operation, never by local or remote", () => {
  assert.match(sidesText(merge()), /incoming is the merged commit aaaaaaa/);
  assert.match(sidesText(rebase()), /Current is the base bbbbbbb.*incoming is the commit being replayed aaaaaaa/);
  assert.match(sidesText(revert()), /version before the reverted commit/);
  assert.match(sidesText({ kind: "unknown", reason: "r", ...common }), /cannot tell/);
  for (const state of [merge(), rebase(), pick(), revert(), none]) assert.doesNotMatch(sidesText(state), /\b(local|remote|ours|theirs|yours)\b/i);
});

test("resolving a file is not a new step; a new step, HEAD move or end is", () => {
  const at = operationKey(rebase({ conflicts: [conflict("a")] }));
  assert.equal(at, operationKey(rebase()));
  assert.notEqual(at, operationKey(rebase({ step: { number: 3, total: 5 } })));
  assert.notEqual(operationKey(rebase({ stop: "edit", head_moved: false })), operationKey(rebase({ stop: "edit", head_moved: true })));
  assert.notEqual(operationKey(merge()), operationKey(none));
  assert.notEqual(operationKey(pick()), operationKey(revert()));
});

test("a standard confirmation needs its preparation, a message and no refusal", () => {
  assert.equal(confirmable(null), false);
  assert.equal(confirmable(newOperationPrompt("continue")), false, "nothing prepared yet");
  assert.equal(confirmable(prompt()), true);
  assert.equal(confirmable({ ...prompt(), message: " \n" }), false);
  assert.equal(confirmable({ ...prompt(), running: true }), false);
  assert.equal(confirmable(prompt({ token: null, refusals: [{ code: "unstaged_changes", message: "m" }] })), false);
  assert.equal(confirmable(prompt({ refusals: [{ code: "stale", message: "m" }] })), false, "a refusal wins over a token");
  assert.equal(confirmable(prepared(newOperationPrompt("skip"), preparation())), false, "prepared for another action");
});

test("a reinforced or unknown level needs the acknowledgement", () => {
  for (const level of ["reinforced", null, "critical"]) {
    const shown = prompt({ action: "abort", level, message: null, message_editable: false });
    assert.equal(confirmable(shown), false, String(level));
    assert.equal(confirmable({ ...shown, acknowledged: true }), true, String(level));
  }
});

test("only an edited message is sent; the token and the action are those prepared", () => {
  assert.deepEqual(confirmArgs("D:\\repo", prompt()), { path: "D:\\repo", action: "continue", token: "token-1", message: null });
  assert.equal(confirmArgs("p", { ...prompt(), message: "Mine" }).message, "Mine");
  const fixed = prompt({ message_editable: false });
  assert.equal(confirmArgs("p", { ...fixed, message: "Mine" }).message, null);
  assert.throws(() => confirmArgs("p", newOperationPrompt("abort")));
});

test("a preparation the repository no longer matches is dropped, the text typed is kept", () => {
  const shown = { ...prompt(), message: "Mine" };
  const at = (operation, head = { state: "attached", refname: "refs/heads/main", name: "main", id: B }) => ({ operation, head });
  assert.equal(dropStale(shown, at(merge())), shown, "same state: untouched");
  const stale = dropStale(shown, at(merge({ conflicts: [conflict("a")] })));
  assert.equal(stale.preparation, null);
  assert.equal(stale.error, STALE);
  assert.deepEqual(STALE.split("\n"), ["The repository has changed.",
    "The previous preview is no longer valid. Review the current repository state before continuing.", "GitMiro did not apply this action."]);
  assert.equal(confirmable(stale), false);
  assert.equal(prepared(stale, preparation({ token: "token-2" })).message, "Mine");
  assert.equal(prepared(stale, preparation({ message: "Next step" })).message, "Next step", "the text of another commit is not reused");
  assert.equal(prepared({ ...shown, acknowledged: true }, preparation()).acknowledged, false);
  const running = { ...shown, running: true };
  assert.equal(dropStale(running, at(none)), running, "Rust checks the one it runs");
  assert.equal(dropStale(null, at(none)), null);
  // The same operation on another HEAD: another commit, another branch on the same commit, detached.
  for (const head of [{ state: "attached", refname: "refs/heads/main", name: "main", id: C },
    { state: "attached", refname: "refs/heads/other", name: "other", id: B }, { state: "detached", id: B }]) {
    assert.equal(dropStale(shown, at(merge(), head)).preparation, null, JSON.stringify(head));
  }
  assert.ok(matchesStatus(preparation({ head: null }), at(merge(), { state: "unborn", refname: "refs/heads/main", name: "main" })));
  assert.ok(matchesStatus(preparation({ head_ref: null }), at(merge(), { state: "detached", id: B })));
});

test("losses are separated from possible losses and from files that are kept", () => {
  const conflicts = [conflict("both.txt")];
  const groups = effectGroups(preparation({
    action: "abort", operation: merge({ conflicts }),
    effects: [effect("both.txt", "discarded"), effect("staged.txt", "discarded"), effect("build/out.bin", "overwritten_ignored"),
      effect("notes.txt", "blocks_untracked"), effect("new.txt", "a_later_effect")],
  }));
  assert.deepEqual(groups.map(({ id, certainty, paths }) => [id, certainty, paths.map(({ path }) => path)]), [
    ["discarded", "certain", ["staged.txt"]],
    ["conflicted", "possible", ["both.txt"]],
    ["overwritten_ignored", "possible", ["build/out.bin"]],
    ["blocks_untracked", "kept", ["notes.txt"]],
    ["other", "possible", ["new.txt"]],
  ]);
  assert.equal(effectGroups(preparation({ effects: [effect("a", "amended_into_commit")] }))[0].certainty, "kept");
  const many = Array.from({ length: 1200 }, (_, index) => effect(`dir/${index}`, "discarded"));
  assert.equal(effectGroups(preparation({ effects: many }))[0].paths.length, 1200, "no path is left out");
});

test("the summary keeps every count and the certainty, whether or not a list is open", () => {
  const many = Array.from({ length: 300 }, (_, index) => effect(`bulk/${index}.txt`, "discarded"));
  const groups = effectGroups(preparation({ action: "skip", operation: rebase({ conflicts: [conflict("c.txt")] }), effects: [...many, effect("c.txt", "discarded")] }));
  assert.deepEqual(groups.map(groupSummary), ["Certain loss: changes that will be lost (300 files).", "Possible loss: conflicted files (1 file)."]);
  assert.equal(groups[1].text, "Uncommitted edits and conflict resolutions in these files may be lost. A file you did not touch loses nothing.");
  assert.equal(groups[0].paths.length, 300, "the preview is a view: every path stays in the group");
  assert.equal(NO_BACKUP, "GitMiro does not create a backup. Discarded changes may be unrecoverable.");
});

test("a stale refusal says the repository changed and nothing was applied; others keep Rust's words", () => {
  assert.equal(refusalText({ code: "stale", message: "Rust words" }), STALE);
  assert.equal(refusalText({ code: "token_unknown", message: "Prepare again. Nothing was changed" }), "Prepare again. Nothing was changed");
  assert.match(refusalText(null), /Nothing was changed/);
});

test("two paths that read the same but differ in bytes stay apart", () => {
  const raw = { ...conflict("caf\uFFFD"), path_bytes: [99, 97, 102, 233] };
  const other = { ...effect("caf\uFFFD", "discarded"), path_bytes: [99, 97, 102, 232] };
  assert.deepEqual(effectGroups(preparation({ operation: merge({ conflicts: [raw] }), effects: [other] })).map(({ id }) => id), ["discarded"]);
});

test("the texts never promise a restoration", () => {
  assert.match(actionText(preparation()), /creates the merge commit on main/);
  assert.match(actionText(preparation({ action: "skip", operation: rebase({ stop: "edit", head_moved: false }) })), /already made: it stays/);
  assert.match(actionText(preparation({ action: "skip", operation: rebase() })), /leaves this commit out/);
  assert.match(actionText(preparation({ action: "abort", operation: rebase() })), /moves topic back to ccccccc/);
  assert.match(actionText(preparation({ action: "abort", operation: pick({ sequence: true, remaining: 2 }) })), /where the sequence started/);
  assert.match(actionText(preparation({ action: "abort", head_ref: null, operation: pick({ sequence: true }) })), /detached HEAD/);
  for (const operation of [merge(), rebase(), pick(), pick({ sequence: true }), revert()]) {
    for (const action of ["continue", "skip", "abort"]) assert.doesNotMatch(actionText(preparation({ action, operation })), /restore|undo|recover/i);
  }
  assert.equal(promptTitle("skip", rebase()), "Skip this step of the rebase?");
});

test("every risk has its words, an unknown one included", () => {
  assert.match(riskText({ code: "commit_may_be_dropped", commit }), /^aaaaaaa \(Fix the parser\) may disappear/);
  assert.match(riskText({ code: "commit_skipped", commit: null }), /^This commit will not/);
  assert.match(riskText({ code: "autostash_reapplied" }), /keeps them in the stash/);
  assert.match(riskText({ code: "later_steps_may_be_dropped" }), /may be dropped/);
  assert.match(riskText({ code: "update_refs" }), /Other branches move/);
  assert.match(riskText({ code: "signing" }), /signed/);
  assert.match(riskText({ code: "brand_new" }), /cannot describe here \(brand_new\)/);
});

test("a confirmation runs once and the repository is read again whatever happened", async () => {
  const calls = [];
  const invoke = (answers) => (command, args) => {
    calls.push([command, args]);
    const answer = answers[command];
    return answer instanceof Error ? Promise.reject(answer.message) : Promise.resolve(answer);
  };
  const done = await runOperation(invoke({ confirm_operation_action: outcome(), read_repository: { path: "p" }, list_branches: { local: [] } }), "p", prompt());
  assert.deepEqual(calls.map(([command]) => command), ["confirm_operation_action", "read_repository", "list_branches"]);
  assert.deepEqual(calls[0][1], { path: "p", action: "continue", token: "token-1", message: null });
  assert.equal(done.outcome.kind, "completed");

  calls.length = 0;
  const lost = await runOperation(invoke({ confirm_operation_action: new Error("A pull is running."), read_repository: new Error("gone"), list_branches: { local: [] } }), "p", prompt());
  assert.deepEqual(calls.map(([command]) => command), ["confirm_operation_action", "read_repository", "list_branches"], "never run again");
  assert.equal(lost.outcome, null);
  assert.equal(lost.error, "A pull is running.");
  assert.equal(lost.reloadError, "gone");
  assert.deepEqual(lost.branches, { local: [] });

  calls.length = 0;
  await assert.rejects(runOperation(invoke({}), "p", { ...prompt(), running: true }));
  assert.deepEqual(calls, [], "an action already running is not sent again");
});

test("a result says what is established, by kind and detail", () => {
  const completed = outcomeView(outcome());
  assert.deepEqual([completed.tone, completed.title], ["done", "Merge completed"]);
  assert.deepEqual(completed.lines, ["HEAD moved from aaaaaaa to bbbbbbb."]);
  assert.equal(outcomeView(outcome({ action: "abort" })).title, "Merge aborted");
  assert.equal(outcomeView(outcome({ details: [{ kind: "message_written" }] })).lines.length, 1, "a made commit does not mention its saved message");

  const stash = outcomeView(outcome({ details: [{ kind: "autostash_kept", stash: C, conflicts: true }] }));
  assert.equal(stash.tone, "stopped", "local changes left in the stash are not a plain success");
  assert.match(stash.lines[0], /kept them in the stash as ccccccc/);
  const replaced = outcomeView(outcome({ action: "abort", details: [{ kind: "not_put_back", message: "Git replaced a.json" }] }));
  assert.deepEqual([replaced.tone, replaced.lines[0]], ["stopped", "Git replaced a.json."]);

  const before = { head: A, head_ref: null, stash: null, operation: rebase() };
  const next = outcomeView(outcome({ kind: "stopped", before, after: { ...before, head: B }, details: [{ kind: "new_conflict" }, { kind: "advanced_partially" }] }));
  assert.deepEqual([next.tone, next.title], ["stopped", "Rebase paused: conflicts detected"]);
  assert.deepEqual(next.lines, ["Some steps were done before it stopped.", "HEAD moved from aaaaaaa to bbbbbbb."], "the title says the conflicts, once");
  assert.equal(outcomeView(outcome({ kind: "stopped", before, after: { ...before, operation: rebase({ stop: "edit" }) } })).title, "Rebase paused to edit a commit");
  assert.match(outcomeView(outcome({ kind: "stopped", before, after: before, details: [{ kind: "commit_became_empty" }] })).lines[0], /nothing left to change/);
  assert.match(outcomeView(outcome({ kind: "stopped", details: [{ kind: "hook_rejected", hook: "pre-commit" }] })).lines[0], /pre-commit hook failed/);
  assert.match(outcomeView(outcome({ kind: "stopped", details: [{ kind: "signature_failed" }] })).lines[0], /could not be signed/);

  const refusedByGit = outcomeView(outcome({ kind: "stopped", details: [{ kind: "git_refused" }, { kind: "message_written" }] }));
  assert.deepEqual([refusedByGit.tone, refusedByGit.title], ["failed", "Merge could not continue"]);
  assert.match(refusedByGit.lines.join(" "), /message was saved.*See Git's output.*did not change otherwise/);
  assert.equal(outcomeView(outcome({ kind: "stopped", action: "abort", details: [{ kind: "git_refused" }] })).title, "Merge could not be aborted");

  assert.equal(outcomeView(outcome({ kind: "refused", refusal: { code: "stale", message: "It changed." }, before: null, after: null })).lines[0], STALE);
  assert.deepEqual(outcomeView(outcome({ kind: "refused", refusal: { code: "index_locked", message: "Locked." }, before: null, after: null })).lines, ["Locked."]);
});

test("a refusal by Git names its cause: hook, signature, missing identity or Git's own reason", () => {
  const refused = (details, options) => outcomeView(outcome({ kind: "stopped", details: [{ kind: "git_refused" }, ...details] }), options).lines.join(" ");
  assert.match(refused([{ kind: "hook_rejected", hook: "pre-commit" }], { noIdentity: true }), /^The pre-commit hook failed\. The repository did not change\.$/);
  assert.match(refused([{ kind: "signature_failed" }]), /^The commit could not be signed\. The repository did not change\.$/);
  assert.match(refused([], { noIdentity: true }), /^No author name and email are set/);
  assert.match(refused([]), /^See Git's output for the reason\./);
  assert.doesNotMatch(outcomeView(outcome({ kind: "stopped", action: "abort", details: [{ kind: "git_refused" }] }), { noIdentity: true }).lines.join(" "), /author/,
    "an abort commits nothing");
});

test("a partial or unknown result is never a success nor a rollback", () => {
  const differences = { head: true, head_ref: false, refs: ["refs/heads/topic"], operation_files: true, index: true, worktree: false };
  const partial = outcomeView(outcome({ kind: "failed_partway", differences, details: [{ kind: "no_expected_effect" }] }));
  assert.equal(partial.tone, "failed");
  assert.match(partial.lines.join(" "), /Changed: HEAD, refs \(topic\), the index, the operation's files\..*Nothing was rolled back/);
  const unknown = outcomeView(outcome({ kind: "unknown", after: null, exit_code: null, details: [{ kind: "timeout" }, { kind: "readback_failed", message: "denied" }] }));
  assert.equal(unknown.tone, "failed");
  assert.match(unknown.title, /unknown/);
  assert.match(unknown.lines.join(" "), /could not be read afterwards: denied.*not run again/);
  assert.equal(outcomeView(outcome({ kind: "a_later_kind" })).tone, "failed", "a kind this page does not know is not a success");
  assert.match(outcomeView(outcome({ details: [{ kind: "later" }] })).lines[0], /Unknown detail \(later\)/);
  const lost = lostResultView("git rebase --skip", "channel closed");
  assert.equal(lost.tone, "failed");
  assert.match(lost.title, /no result for git rebase --skip/);
});

test("credentials in a URL printed by a hook are masked", () => {
  assert.equal(maskUrls("push to https://user:s3cret@host/x.git failed"), "push to https://***@host/x.git failed");
  assert.equal(maskUrls("see https://host/a@b"), "see https://host/a@b");
  assert.doesNotMatch(outcomeView(outcome({ stderr: "ssh://bob:pw@host/r" })).output, /pw/);
});

test("a rebase that says which commits it makes again counts them, and not the other steps of its list", () => {
  const commit = (command) => ({ command, id: A, subject: "s" });
  const progress = { total: 4, done: 1, stopped: true, first: 0, commits: ["pick", "edit", "pick", "squash"].map(commit) };
  const conflicted = rebase({ step: { number: 3, total: 9 }, progress, conflicts: [conflict("a.txt")] });
  assert.match(stopText(conflicted, { staged: 0, unstaged: 0 }), /^Commit 2 of 4 stopped on a conflict\. /);
  assert.deepEqual([0, 1, 2, 3].map((index) => replayed(progress, index)), [
    { state: "done", text: "Applied" },
    { state: "current", text: "Stopped here, waiting for you (edit)" },
    { state: "waiting", text: "Waiting" },
    { state: "waiting", text: "Waiting (squash)" },
  ]);
  // Stopped between two commits, and a list told from its second commit on.
  assert.deepEqual([0, 1].map((index) => replayed({ ...progress, first: 1, stopped: false }, index).state), ["waiting", "waiting"]);
  assert.match(nextText({ ...conflicted, conflicts: [] }, ["continue"], 1, 0), /replays the next commit/);
  const last = { ...progress, done: 3, stopped: true };
  assert.match(nextText(rebase({ step: { number: 4, total: 9 }, progress: last }), ["continue"], 1, 0), /finishes the operation/);
});
