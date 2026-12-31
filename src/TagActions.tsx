// Issue #130: the dialog of a new tag. The tags are in the side panel with the branches, and what can be done with one in its menu.
import { useState } from "react";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Commit } from "./OperationActions";

/** `error`: why the tag could not be made, with what was typed. */
export type TagPrompt = { commit: { id: string; subject: string }; name: string; message: string; error: string | null };

export function TagDialog({ prompt, busy, onCancel, onConfirm }: {
  prompt: TagPrompt;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (prompt: TagPrompt) => void;
}) {
  const { commit, error } = prompt;
  const [name, setName] = useState(prompt.name);
  const [message, setMessage] = useState(prompt.message);
  return (
    <dialog className="dialog branch-dialog" aria-labelledby="tag-title" aria-describedby="tag-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && name.trim()) onConfirm({ ...prompt, name: name.trim(), message });
      }}>
        <DialogHeader name="tag" icon="tag" title="New tag"><p>Create a new tag on “<Commit commit={commit} />”</p></DialogHeader>
        <label htmlFor="tag-name">Tag name</label>
        <input id="tag-name" data-first value={name} spellCheck={false} autoComplete="off" onChange={({ target }) => setName(target.value)} />
        <label htmlFor="tag-message">Message (optional)</label>
        <textarea id="tag-message" rows={3} value={message} onChange={({ target }) => setMessage(target.value)} />
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy || !name.trim()}>Create tag</button>
        </footer>
      </form>
    </dialog>
  );
}
