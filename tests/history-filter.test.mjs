import assert from "node:assert/strict";
import test from "node:test";
import { PERIODS, keptCommits, reachableCommitIds } from "../src/history-filter.ts";

test("branch filter marks only the branch tip and its loaded ancestors as reachable", () => {
  const commits = [
    { id: "main", parents: ["base"] },
    { id: "feature", parents: ["merge"] },
    { id: "merge", parents: ["base", "other"] },
    { id: "other", parents: ["base"] },
    { id: "base", parents: [] },
  ];

  assert.deepEqual(
    [...reachableCommitIds(commits, "feature")].sort(),
    ["base", "feature", "merge", "other"],
  );
});

test("branch tip stays reachable when older pages have not loaded it", () => {
  assert.deepEqual([...reachableCommitIds([], "older-tip")], ["older-tip"]);
});

test("the filters add up: a commit stays when each of them keeps it", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const commits = [
    { id: "today", parents: ["week"], author: "Ada", date: "2026-12-28T09:00:00+01:00" },
    { id: "side", parents: ["week"], author: "Grace", date: "2026-12-27T13:00:00Z" },
    { id: "week", parents: ["old"], author: "Grace", date: "2026-12-22T00:00:00Z" },
    { id: "old", parents: [], author: "Ada", date: "2026-10-01T00:00:00Z" },
    { id: "broken", parents: [], author: "Ada", date: "" },
  ];
  const kept = (filter) => {
    const ids = keptCommits(commits, filter, now);
    return ids && [...ids].join();
  };
  assert.equal(kept({}), null, "without any filter, none is left out");
  assert.equal(kept({ tip: "today" }), "today,week,old");
  assert.equal(kept({ author: "Ada" }), "today,old,broken");
  assert.equal(kept({ days: 1 }), "today,side", "to the hour, whatever the time zone; a commit without a date is of no period");
  assert.equal(kept({ days: 7 }), "today,side,week");
  assert.equal(kept({ tip: "today", author: "Grace" }), "week");
  assert.equal(kept({ tip: "today", author: "Ada", days: 30 }), "today");
  assert.equal(kept({ author: "Nobody" }), "");
  assert.deepEqual(PERIODS.map(({ days }) => days), [undefined, 1, 7, 30]);
});
