// The versions of a file (issue #64), the newest first, and what each one changed in it. As in the Kotlin app, they take the
// room of the whole repository: the list, then the diff.
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Avatar } from "./Avatar";
import { type ChangedFile, origin } from "./CommitDetails";
import { CommitFileDiff, FileHeading, readCommitFile } from "./DiffView";
import { Kept, startReading, useRead } from "./reading";
import { RowDay } from "./SettingsProvider";

type FileVersions = { versions: Array<{ id: string; author: string; email: string; date: string; subject: string; file: ChangedFile }>; has_more: boolean };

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
  const read = useRead(shown?.id ?? null, () => readCommitFile(repository, shown!.id, shown!.file));
  // Read again when HEAD moved.
  useEffect(() => {
    setLoading(true);
    setError(null);
    return startReading<FileVersions>("get_file_versions", { path: repository, pathBytes, tips, count }, (next) => {
      // The button goes down with the list, or away: the first version it brought takes the focus.
      const from = document.activeElement?.id === "file-history-more" && found?.versions.length;
      flushSync(() => {
        setFound(next);
        setSelected((id) => id ?? shown?.id ?? null); // the version being read, when a newer one comes above it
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

  return (
    <section className="file-history" aria-label={`History of ${path}`}>
      <FileHeading path={path} id="file-history-close" close="Close file history" onClose={onClose}>
        <span className={loading ? "muted" : "visually-hidden"} role="status">
          {loading ? "Reading the history of the file…" : found && `${found.versions.length}${found.has_more ? "+" : ""} ${found.versions.length === 1 ? "version" : "versions"}`}
        </span>
      </FileHeading>
      {error && <p className="error-message diff-note" role="alert">{error}</p>}
      {found && !shown && !found.has_more && <p className="muted diff-note">No commit changed a file of this name.</p>}
      {read.wait && <p className="diff-loading" role="status">Loading diff…</p>}
      {found && (shown || found.has_more) && (
        <div className="file-versions">
          <ol className="version-list">
            {found.versions.map(({ id, author, email, date, subject, file }) => (
              <li className={id === shown?.id ? "commit-selected" : undefined} key={id}>
                <Avatar name={author} email={email} />
                <button className="commit-target-button commit-subject" type="button" aria-pressed={id === shown?.id} title={`${subject}\n${author}`} onClick={() => setSelected(id)}>{subject}</button>
                <span className="muted"><code>{id.slice(0, 7)}</code><RowDay date={date} onPress={() => setSelected(id)} /></span>
                <span className="visually-hidden">{author}{file.kind !== "modified" && ` · ${origin(file) ?? file.kind}`}</span>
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
          {shown && <Kept wait={read.wait}><CommitFileDiff key={shown.id} path={repository} commitId={shown.id} source="Commit" file={shown.file} read={read} /></Kept>}
        </div>
      )}
    </section>
  );
}
