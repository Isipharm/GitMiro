// The commit selected in the history, shown in place of the local changes (issue #53), or a stash (issue #56). Read-only.
import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, useEffect, useState } from "react";
import { Avatar } from "./Avatar";
import { type FileLists, ChangedFiles, FileKind, FileListButtons, FilePath, useFileList } from "./ChangedFiles";
import { Icon } from "./icons";
import type { MenuGroups, MenuItem } from "./menus";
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

/** What it offers: two buttons, the main one first, and what the menu next to them holds. */
type Actions = { buttons: Array<MenuItem & { title?: string }>; more: MenuGroups };

const COPIED = "Copied!";

export const changedFileId = (file: ChangedFile) => `diff-commit-${file.commit ?? ""}${file.path_bytes.join("-")}`;

/** Mounted with the commit as its `key`: it reads that commit once, and an answer that comes late goes nowhere. */
export function CommitDetails({ path, commitId, branch, stash, actions, lists, openFile, onOpen, onMenu, onMore, onClose }: {
  path: string;
  commitId: string;
  /** The one that ends at this commit. */
  branch?: string;
  lists: FileLists;
  /** The stash this commit is. */
  stash?: Stash;
  /** Given the commit once it is read. */
  actions: (commit: Details | null) => Actions | null;
  /** The file whose diff is shown. */
  openFile: ChangedFile | null;
  onOpen: (file: ChangedFile) => void;
  onMenu: (event: MouseEvent, file: ChangedFile) => void;
  /** Opens the menu of a button. */
  onMore: (button: HTMLElement, label: string, groups: MenuGroups) => void;
  onClose: () => void;
}) {
  const write = useDates();
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const list = useFileList(lists, "commit", details?.files);
  const offered = actions(details);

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

  useEffect(() => {
    if (copied !== COPIED) return;
    const timer = setTimeout(() => setCopied(""), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyHash() {
    try {
      await navigator.clipboard.writeText(commitId);
      setCopied(COPIED);
    } catch (failure) {
      setCopied(`Could not copy: ${failure}`);
    }
  }

  return (
    <aside className="status-column" aria-label={stash ? "Stash details" : "Commit details"}>
      <section className="commit-details" aria-label={stash ? "Stash" : "Commit"}>
        <button id="commit-back" className="status-action" type="button" title="Back to local changes" onClick={onClose}>
          <Icon name="close" size={18} />
          <span className="visually-hidden">Back to local changes</span>
        </button>
        <p className="commit-hash">
          <button type="button" title={commitId} onClick={() => void copyHash()}><span className="unseen">Copy hash </span>{commitId.slice(0, 7)}</button>
          {branch && !copied && <span title={branch}>on {branch}</span>}
          <span role="status">{copied}</span>
        </p>
        {error ? <p className="error-message" role="alert">{error}</p>
          : !details ? <p className="muted" role="status">Reading the commit…</p>
          : <>
            <div className="commit-message" role="region" aria-label="Commit message" tabIndex={details.body ? 0 : undefined}>
              <h2>{details.subject}</h2>
              {details.body && <pre>{details.body}</pre>}
            </div>
            <div className="commit-author">
              <Avatar name={details.author} email={details.email} />
              <p title={details.email}>{details.author}<span className="unseen"> &lt;{details.email}&gt;</span></p>
              <p className="muted" title={write(details.date, "full")}>{write(details.date, "time")}</p>
            </div>
            {details.parents.length > 1 && !stash && (
              <p className="muted">Merge commit: its changes are those made to its first parent, {details.parents[0].slice(0, 7)}.</p>
            )}
          </>}
      </section>
      {details && (
        <section className="status-pane" aria-label="Files changed">
          <div className="status-heading">
            <h2>
              <span>{details.files.length} file{details.files.length === 1 ? "" : "s"}</span>
              {!details.truncated && <>
                <span className="status-added">+{details.added.toLocaleString()}</span>
                <span className="status-removed">−{details.removed.toLocaleString()}</span>
              </>}
            </h2>
            <span className="status-actions"><FileListButtons list={list} /></span>
          </div>
          {details.truncated && <p className="muted" role="status">This commit changes too many files: the list may be incomplete.</p>}
          {details.files.length ? (
            <ChangedFiles list={list} onMenu={(event, row) => "file" in row && onMenu(event, row.file)}>
              {(file, name) => (
                <>
                  <FileKind kind={file.kind} />
                  <button
                    id={changedFileId(file)}
                    className="commit-target-button commit-file"
                    type="button"
                    aria-label={`View diff for ${file.path}`}
                    aria-pressed={file === openFile}
                    title={file.original ? `Renamed from ${file.original.path}` : file.path}
                    onClick={() => onOpen(file)}
                  >
                    <FilePath path={name} />
                  </button>
                </>
              )}
            </ChangedFiles>
          ) : <p className="muted">No file changed.</p>}
        </section>
      )}
      {offered && (
        <div className="commit-actions">
          {offered.buttons.map(({ label, title, blocked, run }, index) => (
            <button
              key={label}
              className={`button ${index ? "button-secondary" : "button-primary"}`}
              type="button"
              title={typeof blocked === "string" ? blocked : title}
              disabled={!!blocked}
              onClick={(event) => run(event.currentTarget)}
            >
              {label}
            </button>
          ))}
          <button className="button button-secondary" type="button" aria-haspopup="menu" aria-label="More actions" title="More actions" onClick={(event) => onMore(event.currentTarget, "More actions", offered.more)}>
            <Icon name="more_vert" />
          </button>
        </div>
      )}
    </aside>
  );
}
