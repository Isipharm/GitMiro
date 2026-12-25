// Issue #62: what becomes of each commit that an interactive rebase makes again (`interactive_rebase.rs`), the oldest first.

export const STEP_LABELS = { pick: "Pick", reword: "Reword", squash: "Squash", fixup: "Fixup", edit: "Edit", drop: "Drop" };
export type StepAction = keyof typeof STEP_LABELS;
/** `message`: the whole message of the commit; `newMessage`: the one typed to take its place, if any. */
export type Step = { id: string; action: StepAction; message: string; newMessage?: string };

export const subject = ({ message }: Step) => message.split("\n", 1)[0] || "(no message)";

/** The steps, with the one at `from` moved to `to`. */
export function moved(steps: Step[], from: number, to: number): Step[] {
  const others = steps.filter((_, index) => index !== from);
  return [...others.slice(0, to), steps[from], ...others.slice(to)];
}

/** Whether a commit before `index` stays, which a squash or a fixup can go into. */
export const canJoin = (steps: Step[], index: number) => steps.slice(0, index).some(({ action }) => action !== "drop");

/** Why Git could not do these steps, or null. Rust checks again. */
export function stepsBlocker(steps: Step[]): string | null {
  if (!steps.length) return "The current branch has no commit to make again after this one.";
  const joins = steps.find(({ action }, index) => (action === "squash" || action === "fixup") && !canJoin(steps, index));
  if (joins) return `No commit above “${subject(joins)}” stays for it to go into.`;
  const unnamed = steps.find(({ action, message, newMessage }) => action === "reword" && !(newMessage ?? message).trim());
  return unnamed ? `“${subject(unnamed)}” needs a message.` : null;
}

/** What the user chose, if these are still the commits; else as they were read. */
export function planned(read: Step[], chosen: Step[]): Step[] {
  const ids = new Set(chosen.map(({ id }) => id));
  return read.length === chosen.length && read.every(({ id }) => ids.has(id)) ? chosen : read;
}

/** The steps as the command takes them. */
export const sentSteps = (steps: Step[]) => steps.map(({ id, action, message, newMessage }) =>
  ({ id, action, message: action === "reword" ? newMessage ?? message : message }));
