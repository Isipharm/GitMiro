import assert from "node:assert/strict";
import test from "node:test";
import { moved } from "../src/drag.ts";
import { canJoin, planned, sentSteps, stepsBlocker, subject } from "../src/rebase-steps.ts";

const steps = ["One\n\nBody\n", "Two\n", ""].map((message, index) => ({ id: String(index + 1).repeat(40), action: "pick", message }));
const as = (...actions) => steps.map((step, index) => ({ ...step, action: actions[index] }));

test("a commit goes where it is moved", () => {
  const order = (from, to) => moved(steps, from, to).map(subject).join();
  assert.equal(order(0, 2), "Two,(no message),One");
  assert.equal(order(2, 0), "(no message),One,Two");
  assert.equal(order(1, 0), "Two,One,(no message)");
  assert.equal(order(1, 1), "One,Two,(no message)");
});

test("says what Git could not do", () => {
  for (const possible of [steps, as("edit", "squash", "fixup"), as("drop", "pick", "squash"), as("drop", "drop", "drop"), as("reword", "drop", "pick")]) {
    assert.equal(stepsBlocker(possible), null);
  }
  assert.match(stepsBlocker([]), /no commit to make again/);
  assert.equal(stepsBlocker(as("squash", "pick", "pick")), "No commit above “One” stays for it to go into.");
  assert.equal(stepsBlocker(as("drop", "fixup", "pick")), "No commit above “Two” stays for it to go into.");
  assert.deepEqual([0, 1, 2].map((index) => canJoin(as("drop", "pick", "pick"), index)), [false, false, true]);
  assert.equal(stepsBlocker([{ ...steps[0], action: "reword", newMessage: " \n" }]), "“One” needs a message.");
  assert.equal(stepsBlocker(as("pick", "pick", "reword")), "“(no message)” needs a message.");
});

test("sends the message typed for a commit only while it is reworded", () => {
  const [one] = steps;
  const sent = (step) => sentSteps([step])[0];
  assert.deepEqual(sent({ ...one, action: "reword", newMessage: "New" }), { id: one.id, action: "reword", message: "New" });
  assert.deepEqual(sent({ ...one, action: "reword" }), { id: one.id, action: "reword", message: one.message });
  assert.deepEqual(sent({ ...one, action: "squash", newMessage: "New" }), { id: one.id, action: "squash", message: one.message });
});

test("a second read keeps what was chosen about the same commits", () => {
  const chosen = moved(as("pick", "drop", "pick"), 0, 1);
  assert.equal(planned(steps, chosen), chosen);
  assert.equal(planned(steps, []), steps);
  assert.equal(planned(steps, chosen.slice(1)), steps);
  const others = [...steps.slice(1), { ...steps[0], id: "9".repeat(40) }];
  assert.equal(planned(others, chosen), others);
});
