import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { shortId } from "./branches";
import { moved, placeOf } from "./drag";
import { Icon } from "./icons";
import { type Progress, replayed } from "./operations";
import { STEP_LABELS, type Step, type StepAction, canJoin, stepsBlocker, subject } from "./rebase-steps";

/** Issue #111: the commits that a rebase makes again, and where it is. They take the place of the history, or stay in a line above it. */
export function RebaseProgress({ progress, shown, onShow }: { progress: Progress; shown: boolean; onShow: (shown: boolean) => void }) {
  const { total, done, first, commits } = progress;
  const currentRef = useRef<HTMLLIElement>(null);
  // In braces: the WebView may return a promise, which React would take for what undoes the effect.
  useEffect(() => { currentRef.current?.scrollIntoView({ block: "nearest" }); }, [shown, done]);
  const others = (count: number, where: string) => count > 0 && <li className="replayed-others">{count} {where}</li>;
  return (
    <div className={shown ? "rebase-progress" : "rebase-progress rebase-progress-line"}>
      <header>
        <h2 className="panel-label">Replaying {total} {total === 1 ? "commit" : "commits"}</h2>
        <progress aria-label="Commits applied" max={total} value={done} />
        <span>{done} done</span>
        <button id="rebase-history" className="button button-secondary" type="button" onClick={() => onShow(!shown)}>
          {shown ? "Show the history" : "Show the steps"}
        </button>
      </header>
      {shown && (
        <ol aria-label="Commits to replay, in order">
          {others(first, "before these")}
          {commits.map(({ id, subject }, index) => {
            const { state, text } = replayed(progress, index);
            const name = subject ?? (id ? shortId(id) : "Merge commit");
            return (
              <li key={index} ref={state === "current" ? currentRef : undefined} className={`replayed-${state}`} aria-current={state === "current" ? "step" : undefined}>
                <span className="replayed-mark" aria-hidden="true">{state === "done" ? <Icon name="done" size={14} /> : state === "current" ? "!" : null}</span>
                <span className="replayed-subject" title={id ? `${shortId(id)} ${name}` : name}>{name}</span>
                <span className="replayed-text">{text}</span>
              </li>
            );
          })}
          {others(total - first - commits.length, "after these")}
        </ol>
      )}
    </div>
  );
}

/** The commits of an interactive rebase. Their handle moves them, dragged or with the arrow keys. */
export function RebaseSteps({ steps, busy, onChange }: { steps: Step[]; busy: boolean; onChange: (steps: Step[]) => void }) {
  const [dragged, setDragged] = useState<string | null>(null);
  const blocker = stepsBlocker(steps);
  const change = (id: string, value: Partial<Step>) => onChange(steps.map((step) => step.id === id ? { ...step, ...value } : step));

  // The list holds the pointer: React may move the row, which would lose it.
  function drag(event: PointerEvent<HTMLOListElement>) {
    if (!dragged) return;
    const list = event.currentTarget;
    const from = steps.findIndex(({ id }) => id === dragged);
    const to = placeOf(list, from, event);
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
    <div className="rebase-labels" aria-hidden="true"><span>Action</span><span>Commit</span><span>Hash</span></div>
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
              data-action={action}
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
                rows={2}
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
