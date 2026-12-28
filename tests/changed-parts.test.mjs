import assert from "node:assert/strict";
import test from "node:test";
import { changedParts, markChanged } from "../src/changed-parts.ts";

/** Each line of a patch, with its changed parts between brackets. */
const marked = (...patch) => {
  const lines = patch.map((line) => ({ kind: { " ": "context", "+": "added", "-": "removed" }[line[0]], text: line.slice(1), no_newline: false }));
  const parts = changedParts(lines);
  return lines.map(({ text }, index) => (parts[index] ? markChanged([{ text, kind: null }], parts[index]).map(({ text, kind }) => (kind ? `[${text}]` : text)).join("") : text));
};

test("the changed parts of a line are those that the original app marks", () => {
  assert.deepEqual(marked(" a", '-val version = "1.0.7"', '+val version = "1.0.8"', " b"), ["a", 'val version = "1.0.[7]"', 'val version = "1.0.[8]"', "b"]);
  // Only what a word got, and only what one side has.
  assert.deepEqual(marked("-listOf<Line>()", "+listOf<OrderLine>()"), ["listOf<Line>()", "listOf<[Order]Line>()"]);
  assert.deepEqual(marked("-add(a, b)", "+add(a, b, c)"), ["add(a, b)", "add(a, b[, c])"]);
  // What is common by chance between two changes is a part of them.
  assert.deepEqual(marked("-return one.two(3)", "+return four.five(6)"), ["return [one.two(3])", "return [four.five(6])"]);
});

test("a line that is new or gone as a whole has no mark, next to one that changed", () => {
  assert.deepEqual(marked("-    lines = new();", "+    lines = [];", "+    string id;"), ["    lines = [new()];", "    lines = [[]];", "    string id;"]);
  assert.deepEqual(marked("-one", "-two", "+two!"), ["one", "two", "two[!]"]);
  assert.deepEqual(marked("+only added", " a", "-only removed"), ["only added", "a", "only removed"]);
  assert.deepEqual(marked("-all", "+other"), ["all", "other"]);
  assert.deepEqual(marked("-  return a;", "+  // why", "+  return b;"), ["  return [a];", "  // why", "  return [b];"]);
  assert.deepEqual(marked("-  one();", "-  two();", "+  two();"), ["  one();", "  two();", "  two();"]);
  // Two changes apart are compared apart.
  assert.deepEqual(marked("-a1", " same", "+a2"), ["a1", "same", "a2"]);
});

test("a space, a carriage return and a character of two halves are marked whole", () => {
  assert.deepEqual(marked("-if (a)", "+  if (a)"), ["if (a)", "[  ]if (a)"]);
  assert.deepEqual(marked("-a;", "+a;\r"), ["a;", "a;[\r]"]);
  assert.deepEqual(marked("-x 😀 y", "+x 😁 y"), ["x [😀] y", "x [😁] y"]);
});

test("the marks take the place of the colors of the language, which stay around them", () => {
  const tokens = [{ text: "val", kind: "keyword" }, { text: " a = 1 ", kind: null }, { text: "// one", kind: "comment" }];
  assert.deepEqual(markChanged(tokens, [[1, 5], [13, 14]]), [
    { text: "v", kind: "keyword" }, { text: "al a", kind: "changed" }, { text: " = 1 ", kind: null },
    { text: "// ", kind: "comment" }, { text: "o", kind: "changed" }, { text: "ne", kind: "comment" },
  ]);
});

test("a change too long to be compared has no mark, and costs nothing", () => {
  const long = (word) => Array.from({ length: 5000 }, (_, index) => `${word}${index} = ${index};`);
  const start = performance.now();
  assert.deepEqual(changedParts([...long("a").map((text) => ({ kind: "removed", text })), ...long("b").map((text) => ({ kind: "added", text }))]), []);
  assert.ok(performance.now() - start < 500);
});
