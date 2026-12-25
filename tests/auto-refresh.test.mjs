import assert from "node:assert/strict";
import test from "node:test";
import { LOOK_AGAIN, createAutoRefresh, sameStatus, trackHold } from "../src/auto-refresh.ts";

/** A page under a clock of its own: each refresh waits for `end`, which says whether it was shown. */
function page(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const shown = { seen: 0, blocked: false, started: 0, end: () => {} };
  const auto = createAutoRefresh({
    refresh: () => {
      shown.started++;
      return new Promise((resolve) => {
        shown.end = (settled = true, seen = shown.seen) => {
          shown.seen = seen;
          resolve(settled);
          return new Promise(setImmediate); // what follows the answer
        };
      });
    },
    blocked: () => shown.blocked,
    seen: () => shown.seen,
  });
  return { shown, auto, wait: (ms) => t.mock.timers.tick(ms) };
}

test("a change is read once, and never two at the same time", async (t) => {
  const { shown, auto, wait } = page(t);
  auto.changed(3);
  wait(0);
  assert.equal(shown.started, 1);

  auto.changed(4);
  auto.changed(5);
  wait(60_000);
  assert.equal(shown.started, 1); // the first one still runs
  await shown.end(true, 3);
  wait(60_000);
  assert.equal(shown.started, 2); // once for both
  await shown.end(true, 5);
  wait(60_000);
  assert.equal(shown.started, 2);
});

test("a change that what is shown covers is not read: an action of the app, the window that came back", async (t) => {
  const { shown, auto, wait } = page(t);
  shown.seen = 7;
  auto.changed(7);
  wait(60_000);
  assert.equal(shown.started, 0);

  shown.blocked = true;
  auto.changed(8);
  wait(LOOK_AGAIN);
  shown.seen = 9; // the action ended with a read
  shown.blocked = false;
  wait(60_000);
  assert.equal(shown.started, 0);
});

test("nothing is read while the user is in the middle of something, then it is", async (t) => {
  const { shown, auto, wait } = page(t);
  shown.blocked = true;
  auto.changed(1);
  wait(60_000);
  assert.equal(shown.started, 0);
  shown.blocked = false;
  wait(LOOK_AGAIN);
  assert.equal(shown.started, 1);

  await shown.end(false); // a dialog was opened meanwhile: what was read is not shown
  wait(LOOK_AGAIN);
  assert.equal(shown.started, 2);
  await shown.end(true, 1);
  wait(60_000);
  assert.equal(shown.started, 2);
});

test("a read is done once, even if it says that it covers less", async (t) => {
  const { shown, auto, wait } = page(t);
  auto.changed(1);
  wait(0);
  await shown.end(true, 0);
  wait(60_000);
  assert.equal(shown.started, 1);
});

test("a read that fails is done again a few times, each time later, then once for each change", async (t) => {
  const { shown, auto, wait } = page(t);
  auto.changed(1);
  wait(0);
  for (let tries = 1; tries < 5; tries++) {
    await shown.end(false);
    wait(LOOK_AGAIN * tries - 1);
    assert.equal(shown.started, tries);
    wait(1);
    assert.equal(shown.started, tries + 1);
  }
  await shown.end(false);
  wait(600_000);
  assert.equal(shown.started, 5);

  auto.changed(2);
  wait(0);
  await shown.end(false);
  wait(600_000);
  assert.equal(shown.started, 6);
});

test("a slow repository that keeps changing rests as long as it took to read", async (t) => {
  const { shown, auto, wait } = page(t);
  auto.changed(1);
  wait(0);
  auto.changed(2);
  wait(3000);
  await shown.end(true, 1);
  auto.changed(3); // no sooner for one more
  wait(2999);
  assert.equal(shown.started, 1);
  wait(1);
  assert.equal(shown.started, 2);

  wait(3000);
  await shown.end(true, 3);
  auto.changed(4); // on its own, it does not wait
  wait(0);
  assert.equal(shown.started, 3);
});

test("nothing is read for a repository that was closed, not even after the read that was running", async (t) => {
  const { shown, auto, wait } = page(t);
  auto.changed(1);
  wait(0);
  auto.changed(2);
  auto.stop();
  await shown.end(true, 1);
  auto.changed(3);
  wait(60_000);
  assert.equal(shown.started, 1);
});

test("a button of the mouse is held until any event says it is not", () => {
  const target = new EventTarget();
  const held = trackHold(target);
  const send = (type, buttons) => target.dispatchEvent(Object.assign(new Event(type), { buttons }));
  assert.equal(held(), false);
  send("pointerdown", 1);
  assert.equal(held(), true);
  send("pointermove", 0); // released on the scroll bar
  assert.equal(held(), false);
  send("pointerdown", 1);
  send("blur");
  assert.equal(held(), false);
});

test("two reads of the same status are the same, however many changes they cover", () => {
  const status = { staged: [{ path: "a" }], unstaged: [], seen: 1 };
  assert.ok(sameStatus(status, { ...status, seen: 9 }));
  assert.ok(!sameStatus(status, { ...status, unstaged: [{ path: "a" }] }));
});
