import assert from "node:assert/strict";
import test from "node:test";
import { LETTERS, STATES, lossesText, missing, submoduleChange, submoduleStates, submoduleText } from "../src/submodules.ts";

const bytes = (path) => [...Buffer.from(path)];
const submodule = (path, change = {}) => ({ path, path_bytes: bytes(path), name: path, url: "https://host/lib.git", commit: "a".repeat(40), initialized: true, ...change });
const entry = (path, change = {}) => ({ path, path_bytes: bytes(path), kind: "modified", submodule: true, other_commit: false, changed_inside: false, ...change });

test("the list tells the state of each submodule, the one that matters most first", () => {
  assert.deepEqual(submoduleStates(submodule("libs/é"), []), []);
  assert.deepEqual(submoduleStates(submodule("libs/é"), [entry("libs/é", { other_commit: true, changed_inside: true })]), ["other commit", "changed"]);
  // Another submodule, or a file that took its place.
  assert.deepEqual(submoduleStates(submodule("a"), [entry("b", { other_commit: true }), entry("a", { submodule: false, changed_inside: true })]), []);
  const nothing = submodule("a", { name: null, url: null, commit: null, initialized: false });
  assert.deepEqual(submoduleStates(nothing, []), ["conflict", "not in .gitmodules", "not initialized"]);
  const all = submoduleStates(nothing, [entry("a", { other_commit: true, changed_inside: true })]);
  for (const state of all) assert.ok(STATES[state], state);
  // One letter each, for the row.
  assert.equal(new Set(all.map((state) => LETTERS[state])).size, 5);
  assert.equal(submoduleText(nothing, ["conflict"]), `a\n${STATES.conflict}`);
  assert.equal(submoduleText(submodule("a"), []), "a\nGit shows no change in it.\nURL https://host/lib.git\nRecorded commit aaaaaaa");
});

test("only a submodule that is not here, with an address and a recorded commit, can be downloaded", () => {
  const list = [submodule("here"), submodule("absent", { initialized: false }), submodule("no address", { initialized: false, url: null }), submodule("conflict", { initialized: false, commit: null })];
  assert.deepEqual(missing(list).map(({ path }) => path), ["absent"]);
});

test("a deletion tells what it loses, and nothing when there is nothing", () => {
  assert.equal(lossesText({ files: [], commits: 0, stashes: 0 }), null);
  assert.equal(lossesText({ files: ["a"], commits: 1, stashes: 1 }), "1 changed or new file, 1 commit that no remote branch has, 1 stash");
  assert.equal(lossesText({ files: ["a", "b"], commits: 0, stashes: 2 }), "2 changed or new files, 2 stashes");
  assert.equal(lossesText({ files: [], commits: 3, stashes: 0 }), "3 commits that no remote branch has");
});

test("the diff of a submodule is told in words", () => {
  const [one, two] = ["1111111", "2222222"].map((id) => id.padEnd(40, "0"));
  const change = (before, after) => submoduleChange(["@@ -1 +1 @@", before && `-Subproject commit ${before}`, after && `+Subproject commit ${after}`].filter(Boolean).join("\n"));
  assert.equal(change(one, two), "The submodule goes from commit 1111111 to 2222222");
  assert.match(change(one, `${two}-dirty`), /from commit 1111111 to 2222222\. It also has changes of its own/);
  assert.match(change(one, `${one}-dirty`), /^The submodule has changes of its own/);
  assert.equal(change(null, two), "Submodule added, at commit 2222222");
  assert.equal(change(one, null), "Submodule deleted; it was at commit 1111111");
  assert.equal(submoduleChange(""), "Submodule change");
});
