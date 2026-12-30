// Issue #56: the stashes in the sidebar, and their dialog.
import { type MouseEvent, useState } from "react";
import { holds } from "./changed-files";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Icon } from "./icons";
import { useDates } from "./SettingsProvider";
import { Section } from "./SidePanel";

/** An entry of the stash (`stash.rs`), named by its commit. Its parents: the commit it was made on, its index, then its
 * new files if there were any. */
export type Stash = { id: string; parents: string[]; message: string; date: string };
export type StashAction = "push" | "apply" | "pop" | "drop";

/** The last one first. A click shows a stash in place of the local changes, a second one the local changes again. */
export function StashList({ stashes, filter, selected, onSelect, onMenu }: {
  stashes: Stash[];
  /** Of the side panel. */
  filter: string;
  selected?: Stash;
  onSelect: (stash: Stash | null) => void;
  onMenu: (event: MouseEvent, stash: Stash) => void;
}) {
  const write = useDates();
  const kept = stashes.filter(({ message }) => holds(message, filter));
  return (
    <Section label="Stashes" count={kept.length}>
      {!stashes.length && <p className="visually-hidden">No stash.</p>}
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
              <Icon name="stash" size={14} />
              <span className="reference-name">{stash.message}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Asks for the message of a new stash. Escape presses Cancel. */
export function StashDialog({ busy, onCancel, onConfirm }: { busy: boolean; onCancel: () => void; onConfirm: (message: string) => void }) {
  const [message, setMessage] = useState("");
  return (
    <dialog className="dialog" aria-labelledby="stash-title" aria-describedby="stash-body" ref={showModal}>
      <form onSubmit={(event) => { event.preventDefault(); onConfirm(message); }}>
        <DialogHeader name="stash" icon="stash" title="Stash all changes">
          <p>The files go back to the last commit. Staged and unstaged changes and new files are put aside; ignored files stay.</p>
        </DialogHeader>
        <label htmlFor="stash-message">Message (optional)</label>
        <input id="stash-message" value={message} onChange={(event) => setMessage(event.target.value)} />
        <footer>
          <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy}>Stash</button>
        </footer>
      </form>
    </dialog>
  );
}
