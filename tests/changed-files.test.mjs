import assert from "node:assert/strict";
import test from "node:test";
import { arrowKey, fileRows, folderBytes, folderCount, matching } from "../src/changed-files.ts";

const files = (...paths) => paths.map((path) => ({ path, path_bytes: [...Buffer.from(path)] }));
/** The rows as they show: two spaces a level, `/` after a folder, then what it says of its files, `…` when folded. */
const drawn = (rows) => rows.map((row) => "  ".repeat(row.depth) + ("file" in row ? row.name : `${row.name}/ ${folderCount(row)}${row.folded ? " …" : ""}`));
const rowsOf = (list, folded = [], filter) => fileRows(list, matching(list, filter), true, new Set(folded));
const tree = (list, { folded, filter } = {}) => drawn(rowsOf(list, folded, filter));

test("the tree has a row for each level of folders, and sorts files and folders together, name by name", () => {
  // In the order of a status, by bytes: "-" and "." come before "/".
  const list = files("app-old/z.txt", "app.txt", "app/src/main/B.kt", "app/src/main/a.kt", "app/src/test.kt", "lib/x.kt");
  assert.deepEqual(tree(list), [
    "app/ 3",
    "  src/ 3",
    "    main/ 2",
    "      B.kt",
    "      a.kt",
    "    test.kt",
    "app-old/ 1",
    "  z.txt",
    "app.txt",
    "lib/ 1",
    "  x.kt",
  ]);
  assert.deepEqual(drawn(fileRows(list, list, false, new Set())), list.map(({ path }) => path)); // a list keeps the order and the paths
});

test("a nested repository is one row, a file and the folder that took its place are two, any name is kept", () => {
  assert.deepEqual(tree(files("libs/nested/", "nested/", "a", "a/a", "dossier é/caf\\xE9 & co/[1].txt")), [
    "a",
    "a/ 1",
    "  a",
    "dossier é/ 1",
    "  caf\\xE9 & co/ 1",
    "    [1].txt",
    "libs/ 1",
    "  nested/",
    "nested/",
  ]);
});

test("a folded folder hides all that is under it and says how many files that is", () => {
  const list = files("a/b/c/1.txt", "a/b/2.txt", "a/3.txt", "ab/4.txt");
  assert.deepEqual(tree(list, { folded: ["a/b"] }), ["a/ 3", "  3.txt", "  b/ 2 …", "ab/ 1", "  4.txt"]);
  // Unfolding the outer one shows the inner one as it was left.
  assert.deepEqual(tree(list, { folded: ["a", "a/b"] }), ["a/ 3 …", "ab/ 1", "  4.txt"]);
  const [folder] = rowsOf(list, ["a"]);
  assert.deepEqual(folder.files.map(({ path }) => path), ["a/3.txt", "a/b/2.txt", "a/b/c/1.txt"]);
  const isSelected = ({ path }) => path !== "a/b/2.txt";
  assert.equal(folderCount(folder, isSelected), "3, 2 selected");
  assert.equal(folderCount(rowsOf(list)[0], isSelected), "3"); // unfolded, its files show which are
});

test("the filter looks for a part of the path, whatever the case, the spaces around it and how an accent is encoded", () => {
  const list = files("src/Main.ts", "src/main/other.ts", "docs/été.md", "docs/e\u0301te\u0301.txt");
  const found = (filter) => matching(list, filter).map(({ path }) => path);
  assert.deepEqual(found(" MAIN "), ["src/Main.ts", "src/main/other.ts"]);
  assert.deepEqual(found("src/m"), ["src/Main.ts", "src/main/other.ts"]);
  assert.deepEqual(found("Été"), ["docs/été.md", "docs/e\u0301te\u0301.txt"]);
  assert.deepEqual(found("nothing"), []);
  for (const filter of [undefined, "", "  "]) assert.equal(matching(list, filter), list);
  assert.deepEqual(drawn(fileRows(list, matching(list, "other"), false, new Set())), ["src/main/other.ts"]);
});

test("in the tree, the filter leaves the folders that hold a match, which still know all their files", () => {
  const list = files("a/b/1.txt", "a/b/2.log", "a/3.log", "c/4.txt");
  assert.deepEqual(tree(list, { filter: ".log" }), ["a/ 2 of 3", "  3.log", "  b/ 1 of 2", "    2.log"]);
  assert.deepEqual(tree(list, { filter: ".log", folded: ["a/b"] }), ["a/ 2 of 3", "  3.log", "  b/ 1 of 2 …"]);
  assert.deepEqual(tree(list, { filter: "nothing" }), []);
});

test("the arrows go from row to row, fold and unfold a folder, and go up to it", () => {
  const list = files("a/b/1.txt", "a/2.txt", "c.txt");
  const rows = rowsOf(list, ["a/b"]); // a/, a/2.txt, a/b/ (folded), c.txt
  const press = (key) => rows.map((_, at) => arrowKey(rows, at, key));
  assert.deepEqual(press("ArrowDown"), [1, 2, 3, 4]);
  assert.deepEqual(press("ArrowUp"), [-1, 0, 1, 2]);
  assert.deepEqual(press("ArrowRight"), [1, null, "a/b", null]);
  assert.deepEqual(press("ArrowLeft"), ["a", 0, 0, -1]);
  assert.deepEqual(press("Enter"), [null, null, null, null]);
});

test("a folder is named to Rust by the bytes that its files start with", () => {
  const list = [{ path: "caf\\xE9/b/1.txt", path_bytes: [99, 97, 102, 0xe9, 47, 98, 47, 49, 46, 116, 120, 116] }];
  const [outer, inner] = rowsOf(list);
  assert.deepEqual(folderBytes(outer), [99, 97, 102, 0xe9]);
  assert.deepEqual(folderBytes(inner), [99, 97, 102, 0xe9, 47, 98]);
});
