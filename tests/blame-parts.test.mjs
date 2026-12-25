import assert from "node:assert/strict";
import test from "node:test";
import { blameParts } from "../src/blame-parts.ts";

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
