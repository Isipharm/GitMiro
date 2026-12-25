import assert from "node:assert/strict";
import test from "node:test";
import { blameParts, linesMoved } from "../src/blame-parts.ts";

const commits = [{ id: "a" }, { id: "b" }];
const blame = (...runs) => ({ commits, runs: runs.map(([commit, count]) => ({ commit, lines: Array(count).fill("") })), binary: false, stamp: null });
const drawn = (parts) => parts.map((part) => part.map(({ commit, from, count }) => `${commit?.id ?? "-"} ${from}+${count}`));

test("a blame is cut in parts of the same number of lines, each with the commits of its lines", () => {
  assert.deepEqual(drawn(blameParts(blame([0, 2], [null, 1], [1, 9], [0, 1]), 4)), [
    ["a 0+2", "- 2+1", "b 3+1"],
    ["b 4+4"],
    ["b 8+4"],
    ["a 12+1"],
  ]);
  assert.deepEqual(drawn(blameParts(blame([0, 4], [1, 4]), 4)), [["a 0+4"], ["b 4+4"]]);
  assert.deepEqual(blameParts(blame(), 4), []);
});

test("a line is found again after a change of the file", () => {
  const of = (...lines) => ({ ...blame(), runs: [{ commit: 0, lines }] });
  const before = of("a", "{", "}", "b", "{", "}", "c", "}");
  const places = (after) => [0, 1, 3, 5, 6, 7].map(linesMoved(before, after));
  assert.deepEqual(places(of("new", "{", "a", "{", "}", "b", "{", "}", "c", "}")), [2, 3, 5, 7, 8, 9], "two lines more above");
  assert.deepEqual(places(of("b", "{", "}", "c", "}")), [-3, -2, 0, 2, 3, 4], "three lines less");
  assert.deepEqual(places(of("a", "{", "}", "new", "b", "{", "}", "c", "changed", "}")), [0, 2, 4, 6, 7, 8], "a change in two places");
  assert.deepEqual(places(of("another", "file")), [0, 1, 3, 5, 6, 7], "nothing in common");
  assert.deepEqual([0, 9].map(linesMoved(undefined, before)), [0, 9], "nothing before");
});
