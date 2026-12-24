// The commit selected in the history, shown in place of the local changes (issue #53). Read-only.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type GitPath = { path: string; path_bytes: number[] };
/** A file the commit changed; `original` is the path a rename took away. */
export type ChangedFile = GitPath & { kind: "added" | "modified" | "removed" | "renamed"; original: GitPath | null };

type Details = {
  id: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  files: ChangedFile[];
  added: number;
  removed: number;
  truncated: boolean;
};

export const changedFileId = (file: ChangedFile) => `diff-commit-${file.path_bytes.join("-")}`;

/** Mounted with the commit as its `key`: it reads that commit once, and an answer that comes late goes nowhere. */
export function CommitDetails({ path, commitId, openFile, onOpen, onClose }: {
  path: string;
  commitId: string;
  /** The file whose diff is shown. */
  openFile: ChangedFile | null;
  onOpen: (file: ChangedFile) => void;
  onClose: () => void;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState("");

  useEffect(() => {
    invoke<Details>("get_commit_details", { path, commitId }).then(setDetails, (failure) => setError(String(failure)));
  }, []);

  async function copyHash() {
    try {
      await navigator.clipboard.writeText(commitId);
      setCopied("Copied");
    } catch (failure) {
      setCopied(`Could not copy: ${failure}`);
    }
  }

  return (
    <aside className="status-column" aria-label="Commit details">
      <section className="commit-details" aria-label="Commit">
        <button id="commit-back" className="button button-secondary" type="button" onClick={onClose}>Back to local changes</button>
        <p className="commit-hash">
          <code title={commitId}>{commitId.slice(0, 7)}</code>
          <button className="status-action" type="button" aria-label="Copy the full commit hash" onClick={() => void copyHash()}>Copy hash</button>
          <span className="muted" role="status">{copied}</span>
        </p>
        {error ? <p className="error-message" role="alert">{error}</p>
          : !details ? <p className="muted" role="status">Reading the commit…</p>
          : <>
            <h2>{details.subject}</h2>
            {details.body && <pre className="commit-body" role="region" aria-label="Commit message body" tabIndex={0}>{details.body}</pre>}
            <p>{details.author} <span className="muted">&lt;{details.email}&gt;</span></p>
            <p className="muted">{new Date(details.date).toLocaleString()}</p>
            {details.parents.length > 1 && (
              <p className="muted">Merge commit: its changes are those made to its first parent, {details.parents[0].slice(0, 7)}.</p>
            )}
          </>}
      </section>
      {details && (
        <section className="status-pane" aria-label="Files changed">
          <h2>
            Files changed <span className="status-count">{details.files.length}</span>
            {!details.truncated && <>
              <span className="status-count status-added">+{details.added}</span>
              <span className="status-count status-removed">−{details.removed}</span>
            </>}
          </h2>
          {details.truncated && <p className="muted" role="status">This commit changes too many files: the list may be incomplete.</p>}
          {details.files.length ? (
            <ul>
              {details.files.map((file) => (
                <li key={changedFileId(file)}>
                  <span className={`status-kind status-${file.kind}`}>{file.kind}</span>
                  <button
                    id={changedFileId(file)}
                    className="commit-target-button commit-file"
                    type="button"
                    aria-label={`View diff for ${file.path}`}
                    aria-pressed={file === openFile}
                    title={file.original ? `Renamed from ${file.original.path}` : undefined}
                    onClick={() => onOpen(file)}
                  >
                    {file.path}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="muted">No file changed.</p>}
        </section>
      )}
    </aside>
  );
}
