// Issue #56: the stashes in the sidebar, what the one shown in place of the local changes offers, and their dialog.
import { type MouseEvent, useState } from "react";
import { holds } from "./changed-files";
import { showModal, showOnCancel } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { useDates } from "./SettingsProvider";
import { Section } from "./SidePanel";

/** An entry of the stash (`stash.rs`), named by its commit. Its parents: the commit it was made on, its index, then its
 * new files if there were any. */
export type Stash = { id: string; parents: string[]; message: string; date: string };
export type StashAction = "push" | "apply" | "pop" | "drop";

/** The last one first. A click shows a stash in place of the local changes, a second one the local changes again. */
export function StashList({ stashes, filter, selected, busy, blocked, onSelect, onStash, onMenu }: {
  stashes: Stash[];
  /** Of the side panel. */
  filter: string;
  selected?: Stash;
  busy: boolean;
  /** Why nothing can be stashed now. */
  blocked?: string;
  onSelect: (stash: Stash | null) => void;
  onStash: (opener: HTMLElement) => void;
  onMenu: (event: MouseEvent, stash: Stash) => void;
}) {
  const write = useDates();
  const kept = stashes.filter(({ message }) => holds(message, filter));
  return (
    <Section label="Stashes" count={kept.length}>
      <div className="branch-actions">
        <button className="status-action" type="button" title={blocked} disabled={busy || !!blocked} onClick={(event) => onStash(event.currentTarget)}>
          Stash all…
        </button>
      </div>
      {!stashes.length && <p className="muted">No stash.</p>}
      <ul>
        {kept.map((stash) => (
          <li key={stash.id} onContextMenu={(event) => onMenu(event, stash)}>
            <button
              className={stash === selected ? "reference-item reference-item-selected" : "reference-item"}
              type="button"
              aria-pressed={stash === selected}
              title={`${stash.message}\n${write(stash.date, "full")}`}
              onClick={() => onSelect(stash === selected ? null : stash)}
            >
              <span className="reference-dot" aria-hidden="true" />
              <span className="reference-name">{stash.message}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function StashButtons({ busy, blocked, onApply, onDelete }: {
  busy: boolean;
  /** Why no stash can be applied now; it can still be deleted. */
  blocked?: string;
  onApply: (action: "apply" | "pop", opener: HTMLElement) => void;
  onDelete: (opener: HTMLElement) => void;
}) {
  return (
    <div className="actions">
      <button className="button button-primary" type="button" title={blocked ?? "The stash stays in the list"} disabled={busy || !!blocked} onClick={(event) => onApply("apply", event.currentTarget)}>
        Apply
      </button>
      <button className="button button-secondary" type="button" title={blocked ?? "Applies the stash, then deletes it"} disabled={busy || !!blocked} onClick={(event) => onApply("pop", event.currentTarget)}>
        Pop
      </button>
      <button className="button button-danger" type="button" disabled={busy} onClick={(event) => onDelete(event.currentTarget)}>
        Delete…
      </button>
    </div>
  );
}

/** Asks for the message of a new stash or, opened on Cancel, confirms the deletion of `stash`. Escape presses Cancel. */
export function StashDialog({ stash, busy, onCancel, onConfirm }: {
  stash?: Stash; busy: boolean; onCancel: () => void; onConfirm: (message: string) => void;
}) {
  const [message, setMessage] = useState("");
  return (
    <dialog className="dialog" aria-labelledby="stash-title" aria-describedby="stash-body" ref={stash ? showOnCancel : showModal}>
      <form onSubmit={(event) => { event.preventDefault(); onConfirm(message); }}>
        <DialogHeader name="stash" icon={stash ? "delete" : "stash"} tone={stash && "danger"} title={stash ? "Delete this stash?" : "Stash all changes"}>
          {stash ? <>
            <p>{stash.message}</p>
            <p className="error-message">Its changes are lost. This cannot be undone.</p>
          </> : <p>The files go back to the last commit. Staged and unstaged changes and new files are put aside; ignored files stay.</p>}
        </DialogHeader>
        {!stash && <>
          <label htmlFor="stash-message">Message (optional)</label>
          <input id="stash-message" value={message} onChange={(event) => setMessage(event.target.value)} />
        </>}
        <footer>
          <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
          <button className={`button ${stash ? "button-danger" : "button-primary"}`} type="submit" disabled={busy}>{stash ? "Delete" : "Stash"}</button>
        </footer>
      </form>
    </dialog>
  );
}
