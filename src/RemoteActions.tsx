import type { RemoteInput } from "./remotes";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";

/** The dialog of a new remote, or of the URLs of one: what was typed. */
export type RemotePrompt = RemoteInput & { action: "add" | "edit"; error: string | null };

export function RemoteDialog({ prompt, busy, progress, onChange, onCancel, onConfirm }: {
  prompt: RemotePrompt;
  busy: boolean;
  progress: string;
  onChange: (change: Partial<RemoteInput>) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { action, name, url, pushUrl, error } = prompt;
  const invalid = !url.trim() || !name.trim();
  return (
    <dialog className="dialog branch-dialog remote-dialog" aria-labelledby="remote-title" aria-describedby="remote-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !invalid) onConfirm();
      }}>
        <DialogHeader name="remote" icon="cloud" title={action === "add" ? "Add a remote" : `Edit the remote ${name}`}>
          {action === "add" ? <p>The remote is only added: nothing is fetched. Git gives it the usual refspec
            (its branches go to <code>refs/remotes/&lt;name&gt;/</code>). Leave the push URL empty to push to the URL.</p> : <>
            <p>Only its URL and push URL change; its refspecs and other settings stay as they are.</p>
            <p className="muted">Parts shown as <code>***</code> are hidden secrets: leave a field as shown to keep the stored
              URL, or type the whole new URL. A masked value is never saved as a URL.</p>
          </>}
        </DialogHeader>
        {action === "add" && <>
          <label htmlFor="remote-name">Name</label>
          <input id="remote-name" data-first value={name} disabled={busy} spellCheck={false} autoComplete="off"
            onChange={(event) => onChange({ name: event.target.value })} />
        </>}
        <label htmlFor="remote-url">URL</label>
        <input id="remote-url" data-first value={url} disabled={busy} spellCheck={false} autoComplete="off"
          placeholder="https://host/owner/repository.git" onChange={(event) => onChange({ url: event.target.value })} />
        <label htmlFor="remote-push-url">Push URL (optional)</label>
        <input id="remote-push-url" value={pushUrl} disabled={busy} spellCheck={false} autoComplete="off"
          placeholder="Same as the URL" onChange={(event) => onChange({ pushUrl: event.target.value })} />
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <p className="clone-progress" role="status">{busy ? progress : ""}</p>
          <button id="remote-cancel" className="button button-secondary" type="button" data-cancel disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy || invalid}>{action === "add" ? "Add remote" : "Save"}</button>
        </footer>
      </form>
    </dialog>
  );
}
