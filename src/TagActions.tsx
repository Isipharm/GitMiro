// Issue #130: the dialog of a new tag. The tags are in the side panel with the branches, and what can be done with one in its menu.
import { useState } from "react";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Commit } from "./OperationActions";

export type TagPrompt = { commit: { id: string; subject: string }; error: string | null };

export function TagDialog({ prompt: { commit, error }, busy, progress, onCancel, onConfirm }: {
  prompt: TagPrompt;
  busy: boolean;
  progress: string;
  onCancel: () => void;
  onConfirm: (name: string, message: string) => void;
}) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  return (
    <dialog className="dialog branch-dialog" aria-labelledby="tag-title" aria-describedby="tag-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && name.trim()) onConfirm(name.trim(), message);
      }}>
        <DialogHeader name="tag" icon="tag" title="New tag"><p>Create a new tag on “<Commit commit={commit} />”</p></DialogHeader>
        <label htmlFor="tag-name">Tag name</label>
        <input id="tag-name" data-first value={name} disabled={busy} spellCheck={false} autoComplete="off" onChange={({ target }) => setName(target.value)} />
        <label htmlFor="tag-message">Message (optional)</label>
        <textarea id="tag-message" rows={3} value={message} disabled={busy} onChange={({ target }) => setMessage(target.value)} />
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <p className="clone-progress" role="status">{busy ? progress : ""}</p>
          <button className="button button-secondary" type="button" data-cancel disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy || !name.trim()}>Create tag</button>
        </footer>
      </form>
    </dialog>
  );
}
