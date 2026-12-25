import assert from "node:assert/strict";
import test from "node:test";
import { closeTab, holdRepository, kept, nameOf, openTab, readTabs, restored, selectTab, stepTab } from "../src/tabs.ts";

/** What the tab bar shows: the paths, the selected one between brackets, a star when the page was never made. */
const shown = ({ list, selected }) =>
  list.map(({ id, path, seen }) => `${id === selected ? `[${path}]` : path}${seen ? "" : "*"}`).join(" ");
const three = (selected = 1) => restored(JSON.stringify({ paths: ["a", "b", "c"], selected }));
const id = ({ list }, path) => list.find((tab) => tab.path === path).id;

test("the tabs come back as they were, and only the selected one opens its repository", () => {
  assert.equal(shown(three()), "a* [b] c*");
  const tabs = openTab(selectTab(three(), id(three(), "b")));
  assert.equal(kept(tabs), JSON.stringify({ paths: ["a", "b", "c"], selected: -1 }), "an empty tab is not kept");
  assert.equal(shown(restored(kept(tabs))), "[a] b* c*");
  const same = three(2);
  assert.equal(shown(restored(kept(same))), shown(same));
});

test("the folder that the command line asks for shows, in the tab it has or in the last one", () => {
  assert.equal(shown(restored(kept(three()), "c")), "a* b* [c]");
  assert.equal(shown(restored(kept(three()), "d")), "a* b* c* [d]");
  assert.equal(shown(restored(null, "d")), "[d]");
});

test("what was not written by GitMiro gives an empty tab, or the paths that make sense", () => {
  for (const text of [null, "", "{", "null", "[]", "3", '{"paths":3}', '{"paths":[]}', '{"paths":[null,""]}']) {
    globalThis.localStorage = { getItem: () => text };
    assert.equal(shown(readTabs(null)), "[null]", text);
  }
  assert.equal(shown(restored('{"paths":["a",4,"b","a"],"selected":"9"}')), "[a] b*");
  assert.equal(shown(restored('{"paths":["a","b"],"selected":-1}')), "[a] b*");
});

test("a repository opens in the last tab, or shows in the one it has", () => {
  const tabs = openTab(three(), "d");
  assert.equal(shown(tabs), "a* b c* [d]");
  assert.equal(shown(openTab(tabs, "a")), "[a] b c* d");
  assert.equal(shown(openTab(openTab(three()))), "a* b c* null [null]", "each empty tab is another one");
});

test("a tab that opens the repository of another one leaves it the place", () => {
  const empty = openTab(three());
  assert.equal(shown(holdRepository(empty, empty.selected, "d")), "a* b c* [d]");
  assert.equal(shown(holdRepository(empty, empty.selected, "a")), "[a] b c*");
  // The user went to another tab while it was opening.
  const left = selectTab(empty, id(empty, "c"));
  assert.equal(shown(holdRepository(left, empty.selected, "a")), "a* b [c]");
  assert.equal(shown(holdRepository(left, empty.selected, "d")), "a* b [c] d");
  // It was closed meanwhile.
  assert.equal(shown(holdRepository(closeTab(empty, empty.selected), empty.selected, "d")), "a* b [c]");
});

test("the tab before the one that closes takes its place, the next one for the first", () => {
  const close = (tabs, path) => closeTab(tabs, id(tabs, path));
  assert.equal(shown(close(three(), "b")), "[a] c*");
  assert.equal(shown(close(three(0), "a")), "[b] c*");
  assert.equal(shown(close(three(), "c")), "a* [b]");
  assert.equal(shown(close(close(close(three(), "a"), "b"), "c")), "[null]");
});

test("nothing comes before the first tab nor after the last", () => {
  const tabs = three();
  assert.equal(shown(stepTab(tabs, 1)), "a* b [c]");
  assert.equal(shown(stepTab(stepTab(tabs, 1), 1)), "a* b [c]");
  assert.equal(shown(stepTab(stepTab(tabs, -1), -1)), "[a] b c*");
});

test("a repository is called as its folder", () => {
  assert.deepEqual(["C:/a/repo", "C:\\a\\repo\\", "/a/repo", "/", null].map(nameOf), ["repo", "repo", "repo", "/", "New tab"]);
});
