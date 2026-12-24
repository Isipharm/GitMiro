import assert from "node:assert/strict";
import test from "node:test";
import { answered, countText, shownResult } from "../src/history-search.ts";

const found = (...ids) => ({ results: ids.map((id, position) => ({ id, position })), incomplete: false });
const shown = ({ results, current }) => results[current]?.id;

test("a new search shows its first result, the same one made again stays where it was", () => {
  const first = answered(null, "fix", found("a", "b", "c"));
  assert.equal(shown(first), "a");
  const third = shownResult(first, "c");
  assert.equal(shown(answered(third, "fix", found("new", "a", "c"))), "c");
  assert.equal(shown(answered(third, "fix it", found("a", "c"))), "a");
  assert.equal(shown(answered(third, "fix", found("new", "a"))), "new"); // that commit is gone
});

test("a commit selected in the history becomes the result shown, unless it is none", () => {
  const search = answered(null, "fix", found("a", "b"));
  assert.equal(shown(shownResult(search, "b")), "b");
  assert.equal(shownResult(search, "z"), search);
  assert.equal(shownResult(search, null), search);
});

test("the count says which result is shown, that there is none, or that the search is not complete", () => {
  const search = answered(null, "fix", found("a", "b"));
  assert.equal(countText(search), "1 of 2");
  assert.equal(countText({ ...search, incomplete: true, current: 1 }), "2 of 2+");
  const nothing = answered(null, "fix", found());
  assert.deepEqual([countText(nothing), countText(nothing, "main")], ["No commit found", "No commit found in main"]);
});
