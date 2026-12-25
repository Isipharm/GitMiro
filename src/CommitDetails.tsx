// The commit selected in the history, shown in place of the local changes (issue #53), or a stash (issue #56). Read-only.
import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { Avatar } from "./Avatar";
import { type FileLists, ChangedFiles, FileKind, FileListButtons, useFileList } from "./ChangedFiles";
import { useDates } from "./SettingsProvider";
import type { Stash } from "./StashActions";

type GitPath = { path: string; path_bytes: number[] };
/** A file the commit changed; `original` is the path a rename took away, `commit` the one that holds a new file of a stash. */
export type ChangedFile = GitPath & { kind: "added" | "modified" | "removed" | "renamed"; submodule: boolean; original: GitPath | null; commit?: string };

/** What a renamed file was called or, in the history of a file, which goes through copies, the file it is a copy of. */
export const origin = ({ kind, original }: ChangedFile) => original && `${kind === "renamed" ? "renamed" : "copied"} from ${original.path}`;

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

export const changedFileId = (file: ChangedFile) => `diff-commit-${file.commit ?? ""}${file.path_bytes.join("-")}`;

/** Mounted with the commit as its `key`: it reads that commit once, and an answer that comes late goes nowhere. */
export function CommitDetails({ path, commitId, stash, actions, fileActions, lists, openFile, onOpen, onMenu, onClose }: {
  path: string;
  commitId: string;
  lists: FileLists;
  /** The stash this commit is. */
  stash?: Stash;
  /** The buttons, given the commit once it is read. */
  actions: (commit: Details | null) => ReactNode;
  fileActions: (file: ChangedFile) => ReactNode;
  /** The file whose diff is shown. */
  openFile: ChangedFile | null;
  onOpen: (file: ChangedFile) => void;
  onMenu: (event: MouseEvent, file: ChangedFile) => void;
  onClose: () => void;
}) {
  const write = useDates();
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const list = useFileList(lists, "commit", details?.files);

  useEffect(() => {
    const read = (id: string) => invoke<Details>("get_commit_details", { path, commitId: id });
    // Git keeps the new files of a stash in a commit of their own.
    const commit = stash?.parents[2];
    Promise.all([read(commitId), commit && read(commit)]).then(([details, extra]) => setDetails(extra ? {
      ...details,
      files: [...details.files, ...extra.files.map((file) => ({ ...file, commit }))],
      added: details.added + extra.added,
      truncated: details.truncated || extra.truncated,
    } : details), (failure) => setError(String(failure)));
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
    <aside className="status-column" aria-label={stash ? "Stash details" : "Commit details"}>
      <section className="commit-details" aria-label={stash ? "Stash" : "Commit"}>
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
            <div className="commit-author">
              <Avatar name={details.author} email={details.email} />
              <p>{details.author} <span className="muted">&lt;{details.email}&gt;</span></p>
              <p className="muted" title={write(details.date, "full")}>{write(details.date, "time")}</p>
            </div>
            {details.parents.length > 1 && !stash && (
              <p className="muted">Merge commit: its changes are those made to its first parent, {details.parents[0].slice(0, 7)}.</p>
            )}
          </>}
        {actions(details)}
      </section>
      {details && (
        <section className="status-pane" aria-label="Files changed">
          <div className="status-heading">
            <h2>
              Files changed <span className="status-count">{details.files.length}</span>
              {!details.truncated && <>
                <span className="status-count status-added">+{details.added}</span>
                <span className="status-count status-removed">−{details.removed}</span>
              </>}
            </h2>
            <span className="status-actions"><FileListButtons list={list} /></span>
          </div>
          {details.truncated && <p className="muted" role="status">This commit changes too many files: the list may be incomplete.</p>}
          {details.files.length ? (
            <ChangedFiles list={list} onMenu={(event, row) => "file" in row && onMenu(event, row.file)}>
              {(file, name) => (
                <>
                  <FileKind kind={file.kind} tree={list.tree} />
                  <button
                    id={changedFileId(file)}
                    className="commit-target-button commit-file"
                    type="button"
                    aria-label={`View diff for ${file.path}`}
                    aria-pressed={file === openFile}
                    title={file.original ? `Renamed from ${file.original.path}` : file.path}
                    onClick={() => onOpen(file)}
                  >
                    {name}
                  </button>
                  {fileActions(file)}
                </>
              )}
            </ChangedFiles>
          ) : <p className="muted">No file changed.</p>}
        </section>
      )}
    </aside>
  );
}
