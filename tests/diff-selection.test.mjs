import assert from "node:assert/strict";
import test from "node:test";
import {
  diffGroupAfterChange,
  hunkRange,
  keepsShownDiff,
  lineKey,
  movedTo,
  numberLines,
  selectFile,
  selectedKeys,
  selectionBlocker,
  toggleLine,
  toSelection,
  unstagesAllOfNewFile,
  wholeHunk,
} from "../src/diff-selection.ts";

const line = (kind, text = "x", no_newline = false) => ({ kind, text, no_newline });
// @@ -3,4 +3,4 @@: context, removed, added, added, context, removed (no newline at end of file).
const hunk = {
  old_start: 3,
  new_start: 3,
  lines: [line("context"), line("removed"), line("added"), line("added"), line("context"), line("removed", "end", true)],
};

test("line numbers follow the hunk offsets, each line only on its own side", () => {
  assert.deepEqual(numberLines(hunk), [
    { old: 3, new: 3 },
    { old: 4, new: null },
    { old: null, new: 4 },
    { old: null, new: 5 },
    { old: 5, new: 6 },
    { old: 6, new: null },
  ]);
  // A new file starts at old 0: only new numbers.
  assert.deepEqual(numberLines({ old_start: 0, new_start: 1, lines: [line("added"), line("added")] }), [
    { old: null, new: 1 },
    { old: null, new: 2 },
  ]);
  assert.equal(hunkRange(hunk), "@@ -3,4 +3,4 @@");
});

test("a whole hunk selects its added and removed lines, never a context line", () => {
  assert.deepEqual(wholeHunk([hunk, hunk], 1), [{ hunk: 1, lines: [1, 2, 3, 5] }]);
});

test("the IPC selection is grouped by hunk and sorted numerically", () => {
  const keys = [lineKey(10, 3), lineKey(2, 7), lineKey(2, 1), lineKey(10, 0)];
  assert.deepEqual(toSelection(keys), [
    { hunk: 2, lines: [1, 7] },
    { hunk: 10, lines: [0, 3] },
  ]);
  assert.deepEqual(toSelection([]), []);
});

test("a selection belongs to its snapshot: a new diff drops it", () => {
  let selection = { snapshot: null, keys: new Set() };
  selection = toggleLine(selection, "header-a", lineKey(0, 1));
  selection = toggleLine(selection, "header-a", lineKey(0, 2));
  assert.deepEqual([...selectedKeys(selection, "header-a")], ["0:1", "0:2"]);
  selection = toggleLine(selection, "header-a", lineKey(0, 1)); // toggled off
  assert.deepEqual([...selectedKeys(selection, "header-a")], ["0:2"]);
  // After an action or a reload the diff has another header: nothing stays selected, and a new toggle starts afresh.
  assert.equal(selectedKeys(selection, "header-b").size, 0);
  assert.equal(selectedKeys(selection, null).size, 0);
  assert.deepEqual([...selectedKeys(toggleLine(selection, "header-b", lineKey(1, 0)), "header-b")], ["1:0"]);
});

test("lines are selectable only on a text diff with hunks that is not a deletion", () => {
  const header = "diff --git a/f b/f\nindex 1111..2222 100644\n--- a/f\n+++ b/f\n";
  assert.equal(selectionBlocker({ snapshot: header, hunks: [hunk] }), null);
  assert.match(selectionBlocker({ snapshot: header, hunks: [] }), /whole file/); // symlink, mode only, empty file
  assert.match(selectionBlocker({ snapshot: null, hunks: [] }), /whole file/); // binary, conflict
  const deleted = "diff --git a/f b/f\ndeleted file mode 100644\nindex 1111..0000\n--- a/f\n+++ /dev/null\n";
  assert.match(selectionBlocker({ snapshot: deleted, hunks: [hunk] }), /deleted file/);
});

test("after an action the diff stays on its group while it lists the file, else moves to the other one", () => {
  const entry = (bytes) => ({ path_bytes: bytes });
  const both = { staged: [entry([97])], unstaged: [entry([98]), entry([97])] };
  assert.equal(diffGroupAfterChange(both, [97], "unstaged"), "unstaged");
  assert.equal(diffGroupAfterChange(both, [97], "staged"), "staged");
  const stagedOnly = { staged: [entry([97])], unstaged: [entry([98])] };
  assert.equal(diffGroupAfterChange(stagedOnly, [97], "unstaged"), "staged");
  assert.equal(diffGroupAfterChange(stagedOnly, [99], "unstaged"), null);
  assert.equal(diffGroupAfterChange(stagedOnly, [97, 0], "staged"), null); // byte identity, not prefix
});

test("files that are staged or unstaged change lists before Git has done it, as it will say then", () => {
  const entry = (path, kind = "modified", more = {}) =>
    ({ path, path_bytes: [...Buffer.from(path)], kind, submodule: false, other_commit: false, changed_inside: false, ...more });
  const lists = ({ staged, unstaged }) => [staged, unstaged].map((list) => list.map(({ path, kind }) => `${path} ${kind}`));
  const status = {
    staged: [entry("back", "removed"), entry("both"), entry("gone", "added"), entry("new", "added")],
    unstaged: [entry("B"), entry("a/z"), entry("back", "added"), entry("both", "removed"), entry("conflict", "conflicting"), entry("gone", "removed"),
      entry("nested/", "added"), entry("new"), entry("sub", "modified", { submodule: true, other_commit: true, changed_inside: true }), entry("é", "added")],
    seen: 7,
  };
  const staged = movedTo(status, status.unstaged, "staged");
  // Both lists had them: one entry is left, or none for a new file that is deleted. The order is that of the bytes, as Git has it.
  assert.deepEqual(lists(staged), [
    ["B modified", "a/z modified", "back modified", "both removed", "new added", "é added"],
    ["conflict conflicting", "nested/ added", "sub modified"], // only Git knows what is left of those
  ]);
  assert.equal(staged.seen, 7);
  assert.deepEqual(lists(movedTo(status, [status.staged[1], status.staged[3]], "unstaged")), [
    ["back removed", "gone added"],
    ["B modified", "a/z modified", "back added", "both removed", "conflict conflicting", "gone removed", "nested/ added", "new added", "sub modified", "é added"],
  ]);
  assert.deepEqual(lists(movedTo(status, [entry("elsewhere")], "staged")), lists(status));
});

test("unstaging every line of a staged new file is recognised, so the page can point to the whole-file Unstage", () => {
  const created = {
    snapshot: ["diff --git a/n b/n", "new file mode 100644", "index 0000..1111", "--- /dev/null", "+++ b/n", ""].join("\n"),
    hunks: [{ old_start: 0, new_start: 1, lines: [line("added"), line("added"), line("added")] }],
  };
  assert.equal(unstagesAllOfNewFile(created, "staged", wholeHunk(created.hunks, 0)), true);
  assert.equal(unstagesAllOfNewFile(created, "staged", [{ hunk: 0, lines: [0, 2] }]), false);
  assert.equal(unstagesAllOfNewFile(created, "unstaged", wholeHunk(created.hunks, 0)), false); // staging is fine
  const modified = { snapshot: "diff --git a/f b/f\nindex 1111..2222 100644\n", hunks: [hunk] };
  assert.equal(unstagesAllOfNewFile(modified, "staged", wholeHunk([hunk], 0)), false);
});

test("Ctrl adds or removes a file, Shift adds the files from the last one selected, in one list at a time", () => {
  const files = ["a", "b", "c", "d", "e"]; // of the unstaged list, without its conflicts
  const click = (selection, key, range = false, group = "unstaged") => selectFile(selection, group, files, key, range, files);
  const keys = (selection) => [...selection.keys].sort().join("");
  const opened = { group: "unstaged", keys: new Set(["d"]) };
  const two = click(opened, "b");
  assert.equal(keys(two), "bd");
  assert.equal(keys(click(two, "d")), "b");
  assert.equal(keys(opened), "d"); // the state React compares is never changed in place
  // From the last file selected, in both directions, next to what was already selected.
  assert.equal(keys(click(two, "a", true)), "abd");
  assert.equal(keys(click(two, "e", true)), "bcde");
  assert.equal(keys(click(click(two, "b"), "e", true)), "de"); // "b" is no longer selected
  assert.equal(keys(click(click(null, "a"), "c", true)), "abc");
  assert.equal(keys(click(click(click(null, "a"), "c"), "e", true)), "acde");
  assert.equal(keys(click(null, "c", true)), "c");
  // A conflict, "z", was opened: it does not count.
  assert.equal(keys(click({ group: "unstaged", keys: new Set(["a", "z"]) }, "c", true)), "abc");
  // Another list starts again; a file that cannot be selected changes nothing.
  assert.deepEqual(click(two, "c", true, "staged"), { group: "staged", keys: new Set(["c"]) });
  assert.equal(click(two, "z"), two);
});

test("a selected file that loses its row stays selected, and a range goes along the rows", () => {
  // The rows of a tree, in their order: the filter or a folded folder hides "b" and "d".
  const click = (selection, key, range = false) => selectFile(selection, "unstaged", ["a", "b", "c", "d", "e"], key, range, ["e", "c", "a"]);
  const keys = (selection) => [...selection.keys].sort().join("");
  const selection = { group: "unstaged", keys: new Set(["c", "d"]) };
  assert.equal(keys(click(selection, "a")), "acd");
  assert.equal(keys(click(selection, "e", true)), "cde"); // from "c", the last one with a row
  assert.equal(keys(click({ group: "unstaged", keys: new Set(["d"]) }, "a", true)), "ad"); // none has one
  assert.equal(click(selection, "b"), selection);
});

test("a re-read diff keeps the shown one only with the same snapshot and hunk count", () => {
  const hunk = { old_start: 1, new_start: 1, lines: [] };
  const shown = { snapshot: "diff --git a/f b/f\n", hunks: [hunk] };
  assert.equal(keepsShownDiff(shown, { snapshot: shown.snapshot, hunks: [hunk] }), true);
  // A `filter` attribute added in .gitattributes: same blobs, no hunks any more.
  assert.equal(keepsShownDiff(shown, { snapshot: shown.snapshot, hunks: [] }), false);
  assert.equal(keepsShownDiff(shown, { snapshot: "diff --git a/f b/f\nindex 1..2\n", hunks: [hunk] }), false);
  assert.equal(keepsShownDiff(null, shown), false);
  assert.equal(keepsShownDiff({ snapshot: null, hunks: [] }, { snapshot: null, hunks: [] }), false);
});
