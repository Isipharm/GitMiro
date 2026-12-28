import type { HunkSelection, StatusEntry } from "./diff-selection";
import { showOnCancel } from "./dialog";
import { DialogHeader } from "./DialogHeader";

/** What a discard is about to lose, as it was when the user asked for it. */
export type DiscardRequest =
  /** `all`: also the changes that a truncated list leaves out. */
  | { action: "staged" | "unstaged" | "delete"; entries: StatusEntry[]; all: boolean }
  | { action: "lines"; path: string; pathBytes: number[]; noun: string; selection: HunkSelection[]; snapshot: string; added: number; removed: number };

const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? "" : "s"}`;

function loss(request: DiscardRequest) {
  if (request.action === "lines") {
    const { added, removed } = request;
    const parts = [added && `${count(added, "added line")} removed`, removed && `${count(removed, "removed line")} put back`];
    return `In the working folder: ${parts.filter(Boolean).join(", ")}. What is staged stays.`;
  }
  const has = (test: (entry: StatusEntry) => boolean) => request.all || request.entries.some(test);
  if (request.action === "delete") {
    return request.entries[0].kind === "added" ? "It is not in Git: nothing else keeps its content."
      : "Its unstaged changes are lost. Git keeps its staged or committed version.";
  }
  return [
    ...request.action === "staged"
      ? ["The files go back to the last commit. Their unstaged changes are lost too.", has(({ submodule }) => submodule) && "The folders of submodules do not change."]
      : ["The files go back to what is staged, or to the last commit when nothing is. Staged changes stay."],
    has(({ kind }) => kind === "added") && "New files are deleted; ignored files stay.",
  ].filter(Boolean).join(" ");
}

function outcome(action: DiscardRequest["action"], { kind, submodule }: StatusEntry) {
  if (action === "delete" || (kind === "added" && !submodule)) return "deleted";
  return submodule ? "unstaged" : kind === "removed" ? "restored" : "reverted";
}

/** Modal, opened on Cancel; Escape presses Cancel. Nothing changes before the confirmation. */
export function DiscardDialog({ request, busy, onCancel, onConfirm }: {
  request: DiscardRequest; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const verb = request.action === "delete" ? "Delete" : "Discard";
  const what = request.action === "lines" ? request.noun : request.action === "delete" ? "this file" : `${request.action} changes`;
  return (
    <dialog className="dialog discard-dialog" aria-labelledby="discard-title" aria-describedby="discard-body" ref={showOnCancel}>
      <DialogHeader name="discard" icon="delete" tone="danger" title={`${verb} ${what}?`}>
        <p>{loss(request)}</p>
        <p className="error-message">
          {request.action !== "lines" && (request.all ? "Every change, also those that the truncated list leaves out. " : `${count(request.entries.length, "file")}. `)}
          This cannot be undone.
        </p>
      </DialogHeader>
      <ul className="operation-list discard-files" aria-label="Affected files" tabIndex={0}>
        {request.action === "lines" ? <li><code>{request.path}</code></li> : request.entries.map((entry) => (
          <li key={entry.path_bytes.join()}>
            <span className={`status-kind${outcome(request.action, entry) === "deleted" ? " status-removed" : ""}`}>{outcome(request.action, entry)}</span>
            <code>{entry.path}</code>
          </li>
        ))}
      </ul>
      <footer>
        <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
        <button className="button button-danger" type="button" disabled={busy} onClick={onConfirm}>{verb}</button>
      </footer>
    </dialog>
  );
}
