import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { flushSync } from "react-dom";
import { shortId } from "./branches";
import { STEP_LABELS, type Step, type StepAction, canJoin, moved, stepsBlocker, subject } from "./rebase-steps";

/** The commits of an interactive rebase. Their handle moves them, dragged or with the arrow keys. */
export function RebaseSteps({ steps, busy, onChange }: { steps: Step[]; busy: boolean; onChange: (steps: Step[]) => void }) {
  const [dragged, setDragged] = useState<string | null>(null);
  const blocker = stepsBlocker(steps);
  const change = (id: string, value: Partial<Step>) => onChange(steps.map((step) => step.id === id ? { ...step, ...value } : step));

  // The list holds the pointer: React may move the row, which would lose it.
  function drag({ currentTarget: list, clientY }: PointerEvent<HTMLOListElement>) {
    if (!dragged) return;
    const from = steps.findIndex(({ id }) => id === dragged);
    const to = [...list.children].filter((row, index) => {
      const { top, bottom } = row.getBoundingClientRect();
      return index !== from && (top + bottom) / 2 < clientY;
    }).length;
    if (to !== from) flushSync(() => onChange(moved(steps, from, to)));
    list.children[to].scrollIntoView({ block: "nearest" });
  }

  function moveWithKeys(event: KeyboardEvent<HTMLButtonElement>, from: number) {
    const to = event.key === "ArrowUp" ? from - 1 : event.key === "ArrowDown" ? from + 1 : from;
    if (to === from) return;
    event.preventDefault();
    if (!steps[to]) return;
    const handle = event.currentTarget;
    flushSync(() => onChange(moved(steps, from, to)));
    handle.focus(); // a row that React moves loses it
  }

  return <>
    <ol className="operation-list rebase-steps" aria-label="Commits to make again, the oldest first"
      onPointerMove={drag} onLostPointerCapture={() => setDragged(null)}>
      {steps.map((step, index) => {
        const { id, action, message, newMessage } = step;
        const name = subject(step);
        return (
          <li key={id} className={id === dragged ? "rebase-dragged" : undefined}>
            <button
              className="rebase-handle"
              type="button"
              aria-label={`Move “${name}”, ${index + 1} of ${steps.length}`}
              title="Drag it, or press the up and down arrows"
              disabled={busy}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.closest("ol")!.setPointerCapture(event.pointerId);
                setDragged(id);
              }}
              onKeyDown={(event) => moveWithKeys(event, index)}
            >
              ⠿
            </button>
            <select
              aria-label={`What becomes of “${name}”`}
              value={action}
              disabled={busy}
              onChange={(event) => change(id, { action: event.target.value as StepAction })}
            >
              {Object.entries(STEP_LABELS).map(([value, label]) => (
                <option key={value} value={value} disabled={(value === "squash" || value === "fixup") && !canJoin(steps, index)}>{label}</option>
              ))}
            </select>
            {action === "reword"
              ? <textarea
                aria-label={`New message of “${name}”`}
                rows={3}
                value={newMessage ?? message}
                disabled={busy}
                onChange={(event) => change(id, { newMessage: event.target.value })}
              />
              : <span className={action === "drop" ? "rebase-dropped" : undefined} title={message}>{name}</span>}
            <code title={id}>{shortId(id)}</code>
          </li>
        );
      })}
    </ol>
    <p className="muted">Squash puts the commit and its message into the one above it, Fixup leaves its message out. Edit stops after the
      commit, to change it.</p>
    <p role="status" className="error-message">{blocker}</p>
  </>;
}
