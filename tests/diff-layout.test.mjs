import assert from "node:assert/strict";
import test from "node:test";
import { digits, keepLayout, parts, readLayout, sideBySide, unchangedLines, versionIds } from "../src/diff-layout.ts";
import { numberLines } from "../src/diff-selection.ts";

/** A hunk from its lines, written as in a patch. */
const hunk = (old_start, new_start, ...lines) => ({
  old_start,
  new_start,
  lines: lines.map((line) => ({ kind: { " ": "context", "+": "added", "-": "removed" }[line[0]], text: line.slice(1), no_newline: false })),
});

test("a run of changes pairs the removed lines with the added ones, and pads the shorter side", () => {
  const { lines } = hunk(1, 1, " a", "-b", "-c", "+B", " d", "+e", "+f", " g", "-h");
  assert.deepEqual(sideBySide(lines), [[0, 0], [1, 3], [2, null], [4, 4], [null, 5], [null, 6], [7, 7], [8, null]]);
  assert.deepEqual(sideBySide(hunk(0, 1, "+a", "+b").lines), [[null, 0], [null, 1]]);
  assert.deepEqual(sideBySide([]), []);
});

/** The file that the hunks and the lines around them make up: `[old number, new number, text]`. */
function whole(hunks, text) {
  const around = unchangedLines(hunks, text);
  assert.equal(around.length, hunks.length + 1);
  return around.flatMap((unchanged, index) => [unchanged, hunks[index]]).filter(Boolean)
    .flatMap((part) => numberLines(part).map((number, index) => [number.old, number.new, part.lines[index].text]));
}

test("the lines around the hunks complete the file, with the numbers of both versions", () => {
  const old = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  // Line 3 is replaced by two lines, line 9 is removed.
  const hunks = [
    hunk(2, 2, " line 2", "-line 3", "+three", "+and more", " line 4"),
    hunk(8, 9, " line 8", "-line 9", " line 10"),
  ];
  const lines = whole(hunks, `${old.join("\n")}\n`);
  assert.deepEqual(lines.filter(([number]) => number).map(([number, , text]) => [number, text]), old.map((text, index) => [index + 1, text]));
  const next = [...old.slice(0, 2), "three", "and more", ...old.slice(3, 8), ...old.slice(9)];
  assert.deepEqual(lines.filter(([, number]) => number).map(([, number, text]) => [number, text]), next.map((text, index) => [index + 1, text]));
});

test("the lines around the hunks follow Git at the ends of the file", () => {
  // The first and the last line are in the hunks: nothing is left out.
  assert.deepEqual(unchangedLines([hunk(1, 1, "-a", "+b", " c")], "a\nc\n").map(({ lines }) => lines), [[], []]);
  // Git says "@@ -2,0 +3 @@" for a line added after line 2 when it shows no context, and "@@ -0,0 +1 @@" for an empty file.
  assert.deepEqual(whole([hunk(2, 3, "+new")], "1\n2\n3\n"), [[1, 1, "1"], [2, 2, "2"], [null, 3, "new"], [3, 4, "3"]]);
  assert.deepEqual(whole([hunk(0, 1, "+new")], ""), [[null, 1, "new"]]);
  // A carriage return stays, and only the last line can lack its end.
  const [, after] = unchangedLines([hunk(1, 1, "-a", "+b")], "a\nb\r\nc");
  assert.deepEqual(after.lines, [{ kind: "context", text: "b\r", no_newline: false }, { kind: "context", text: "c", no_newline: true }]);
});

test("unchanged lines are cut in parts that keep their numbers", () => {
  const [before] = unchangedLines([hunk(6, 6, "-6", "+six")], "1\n2\n3\n4\n5\n6\n");
  assert.deepEqual(parts(before, 2).map(({ old_start, new_start, lines }) => [old_start, new_start, lines.map(({ text }) => text).join()]), [[1, 1, "1,2"], [3, 3, "3,4"], [5, 5, "5"]]);
  assert.deepEqual(parts({ old_start: 7, new_start: 7, lines: [] }, 2), []);
  // Always at the same lines of the old version, whatever changes before them: 5 and 6 stay together.
  const [, after] = unchangedLines([hunk(1, 1, "-1", "+one", "+and", " 2", " 3")], "1\n2\n3\n4\n5\n6\n7\n");
  assert.deepEqual(parts(after, 2).map(({ old_start, new_start, lines }) => [old_start, new_start, lines.map(({ text }) => text).join()]), [[4, 5, "4"], [5, 6, "5,6"], [7, 8, "7"]]);
});

test("the numbers of a hunk have the width of its highest one", () => {
  const nine = Array.from({ length: 9 }, () => " x");
  assert.equal(digits(hunk(1, 1, ...nine)), 1);
  assert.equal(digits(hunk(1, 1, ...nine, "+x")), 2);
  assert.equal(digits(hunk(91, 1, ...nine, "-x")), 3);
  assert.equal(digits(hunk(0, 1, "+x")), 1, "a new file");
});

test("the two versions come from the header of the diff", () => {
  const [a, b, none] = ["a", "b", "0"].map((digit) => digit.repeat(40));
  assert.deepEqual(versionIds(`diff --git a/x b/x\nindex ${a}..${b} 100644\n--- a/x\n+++ b/x\n`), { old: a, new: b });
  assert.deepEqual(versionIds(`diff --git a/x b/x\nnew file mode 100644\nindex ${none}..${b}\n`), { old: null, new: b });
  assert.deepEqual(versionIds(`diff --git a/x b/x\ndeleted file mode 100644\nindex ${a}..${none}\n`), { old: a, new: null });
  assert.deepEqual(versionIds("diff --git a/index b/index\nold mode 100644\nnew mode 100755\n"), { old: null, new: null });
  assert.deepEqual(versionIds(null), { old: null, new: null });
});

test("the choices are kept, and anything else reads as the defaults", () => {
  const items = new Map();
  globalThis.localStorage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const defaults = { split: false, whole: false };
  assert.deepEqual(readLayout(), defaults);
  keepLayout({ split: true, whole: false });
  assert.deepEqual(readLayout(), { split: true, whole: false });
  const [key] = items.keys();
  for (const odd of ["", "null", "[]", "3", '{"split":"yes","whole":1}', "{"]) {
    items.set(key, odd);
    assert.deepEqual(readLayout(), defaults, odd);
  }
  delete globalThis.localStorage;
  assert.deepEqual(readLayout(), defaults, "without storage");
  keepLayout({ split: true, whole: true });
});
