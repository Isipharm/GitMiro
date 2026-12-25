// The versions of a file (issue #64), the newest first, and what each one changed in it. As in the Kotlin app, they take the
// room of the whole repository: the list, then the diff. Also the buttons that open them, and the blame, from a list of files.
import { type KeyboardEvent, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { type ChangedFile, origin } from "./CommitDetails";
import { CommitFileDiff } from "./DiffView";
import { startReading } from "./reading";

type FileVersions = { versions: Array<{ id: string; author: string; date: string; subject: string; file: ChangedFile }>; has_more: boolean };

/** How many versions are read at a time. */
const PAGE = 200;

/** Mounted with the file as its `key`. `tips`: the commits whose history is read. */
export function FileHistory({ repository, path, pathBytes, tips, onClose }: { repository: string; path: string; pathBytes: number[]; tips: string[]; onClose: () => void }) {
  const [count, setCount] = useState(PAGE);
  const [found, setFound] = useState<FileVersions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const shown = found?.versions.find(({ id }) => id === selected) ?? found?.versions[0];
  // Read again when HEAD moved.
  useEffect(() => {
    setLoading(true);
    setError(null);
    return startReading<FileVersions>("get_file_versions", { path: repository, pathBytes, tips, count }, (next) => {
      // The button goes down with the list, or away: the first version it brought takes the focus.
      const from = document.activeElement?.id === "file-history-more" && found?.versions.length;
      flushSync(() => {
        setFound(next);
        setLoading(false);
      });
      if (from) document.querySelectorAll<HTMLElement>(".version-list button")[from]?.focus();
    }, (error) => {
      setError(error);
      setLoading(false);
    });
  }, [tips.join(), count]);
  // What opened it is hidden with the list it is in.
  useEffect(() => document.getElementById("file-history-close")?.focus(), []);

  function moveFocus(event: KeyboardEvent<HTMLOListElement>) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const next = step && buttons[buttons.indexOf(event.target as HTMLButtonElement) + step];
    if (!next) return;
    event.preventDefault(); // the list would scroll as well
    next.focus();
  }

  return (
    <section className="file-history" aria-label={`History of ${path}`}>
      <header className="file-diff-heading">
        <button id="file-history-close" className="button button-secondary" type="button" onClick={onClose}>Close file history</button>
        <div>
          <h2 title={path}>{path}</h2>
          <span role="status">
            {loading ? "Reading the history of the file…" : found && `${found.versions.length}${found.has_more ? "+" : ""} ${found.versions.length === 1 ? "version" : "versions"}`}
          </span>
        </div>
      </header>
      {error && <p className="error-message diff-note" role="alert">{error}</p>}
      {found && !shown && !found.has_more && <p className="muted diff-note">No commit changed a file of this name.</p>}
      {found && (shown || found.has_more) && (
        <div className="file-versions">
          <ol className="version-list" onKeyDown={moveFocus}>
            {found.versions.map(({ id, author, date, subject, file }) => (
              <li className={id === shown?.id ? "commit-selected" : undefined} key={id}>
                <button className="commit-target-button commit-subject" type="button" aria-pressed={id === shown?.id} title={subject} onClick={() => setSelected(id)}>{subject}</button>
                <span className="muted">{author} · {new Date(date).toLocaleString()}</span>
                <span className="muted">
                  <code>{id.slice(0, 7)}</code>
                  {file.kind !== "modified" && ` · ${origin(file) ?? file.kind}`}
                </span>
              </li>
            ))}
            {found.has_more && (
              <li>
                <button id="file-history-more" className="button button-secondary" type="button" aria-disabled={loading} onClick={() => !loading && setCount(count + PAGE)}>
                  {loading ? "Loading…" : "Load older versions"}
                </button>
              </li>
            )}
          </ol>
          {shown && <CommitFileDiff key={shown.id} path={repository} commitId={shown.id} source="Commit" file={shown.file} />}
        </div>
      )}
    </section>
  );
}

/** For the row of a file; each one is absent when Git has nothing to say. */
export function FileHistoryButtons({ path, onBlame, onHistory }: { path: string; onBlame?: (opener: HTMLElement) => void; onHistory?: (opener: HTMLElement) => void }) {
  return (
    <span className="file-history-buttons">
      {onBlame && (
        <button className="status-action" type="button" aria-label={`Blame ${path}`} title="Blame file" onClick={(event) => onBlame(event.currentTarget)}>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
            <path d="M7 9H2V7h5zm0 3H2v2h5zm13.59 7-3.83-3.83A5 5 0 1 1 19 11c0 1.02-.31 1.96-.83 2.75L22 17.59zM17 11a3 3 0 1 0-6 0 3 3 0 0 0 6 0M2 19h10v-2H2z" />
          </svg>
        </button>
      )}
      {onHistory && (
        <button className="status-action" type="button" aria-label={`History of ${path}`} title="File history" onClick={(event) => onHistory(event.currentTarget)}>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
            <path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6a7 7 0 1 1 2.06 4.94l-1.42 1.42A9 9 0 1 0 13 3m-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8z" />
          </svg>
        </button>
      )}
    </span>
  );
}
