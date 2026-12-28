// Who last changed each line of a file (issue #64): of the one on disk, or of its version in a commit. It takes the place of
// the history or of the diff. As in the Kotlin app, only a bar is left of it once something else is opened there: it comes
// back as it was.
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Blame, type BlameBlock, blameParts, linesMoved } from "./blame-parts";
import { LineText, LinesNearView, PART } from "./DiffView";
import { startReading } from "./reading";
import { useDates } from "./SettingsProvider";
import { type Token, highlight } from "./syntax";

const LINE_HEIGHT = 26;

const Block = memo(function Block({ blocks, tokens }: { blocks: BlameBlock[]; tokens: Token[][] }) {
  const write = useDates();
  return blocks.map(({ commit, from, count }) => {
    const date = commit && commit.date * 1000;
    return (
      <div className="blame-block" key={from}>
        <div className="blame-cell">
          {commit && date !== null ? (
            <button
              className="blame-commit"
              type="button"
              data-commit={commit.id}
              aria-label={`${count > 1 ? `Lines ${from + 1} to ${from + count}` : `Line ${from + 1}`}: ${commit.subject}, by ${commit.author}, ${write(date, "full")}. Show commit ${commit.id.slice(0, 7)}`}
              title={`${commit.subject}\n${commit.author} · ${write(date, "full")}\nShow commit ${commit.id.slice(0, 7)} in the history`}
            >
              <span>{commit.author}</span>
              <span>{write(date, "day")}</span>
              <code>{commit.id.slice(0, 7)}</code>
              {count > 1 && <span className="blame-subject">{commit.subject}</span>}
            </button>
          ) : <span className="blame-commit">Uncommitted change</span>}
        </div>
        <div>
          {tokens.slice(from, from + count).map((line, index) => (
            <div className="diff-line" key={index}>
              <span className="diff-number">{from + index + 1}</span>
              <LineText tokens={line} />
            </div>
          ))}
        </div>
      </div>
    );
  });
});

/** Mounted with the file as its `key`. `commitId`: the version of this commit, not the file on disk. */
export function BlameView({ repository, path, pathBytes, commitId, head, status, minimized, onCommit, onShow, onClose }: {
  repository: string;
  path: string;
  pathBytes: number[];
  commitId: string | null;
  head: string | null;
  /** The last status read: the file on disk may have changed. */
  status: unknown;
  minimized: boolean;
  onCommit: (id: string) => void;
  onShow: () => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<{ blame: Blame; head: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A status that comes during a reading waits for its end: a long blame would never finish otherwise.
  const [reading, setReading] = useState(true);
  const [seen, setSeen] = useState(status);
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!reading) setSeen(status); }, [reading, status]);
  // Git only runs again when HEAD moved or the file on disk is no longer what `known` says. A version never changes.
  useEffect(() => {
    setReading(true);
    return startReading<Blame | null>("blame_file", {
      path: repository,
      pathBytes,
      commitId,
      known: shown?.head === head ? shown.blame.stamp : null,
    }, (blame) => {
      if (blame) follow(blame);
      setError(null);
      setReading(false);
    }, (error) => {
      setShown(null);
      setError(error);
      setReading(false);
    });
  }, commitId ? [] : [head, seen]);
  /** Shows a newer blame: the lines in sight stay there, and the focus on the commit of the same line. */
  function follow(blame: Blame) {
    const list = view.current!, { scrollTop } = list, moved = linesMoved(shown?.blame, blame);
    const top = Math.floor(scrollTop / LINE_HEIGHT);
    const focused = list.querySelector(".blame-block:focus-within .diff-number")?.textContent;
    flushSync(() => setShown({ blame, head }));
    list.scrollTop = scrollTop + (moved(top) - top) * LINE_HEIGHT;
    if (!focused) return;
    const number = String(moved(Number(focused) - 1) + 1);
    const line = [...list.querySelectorAll(".diff-number")].find(({ textContent }) => textContent === number);
    (line?.closest(".blame-block")?.querySelector("button") ?? document.getElementById("blame-close"))?.focus({ preventScroll: true });
  }

  const blame = shown?.blame;
  const parts = useMemo(() => blame ? blameParts(blame, PART) : [], [blame]);
  const tokens = useMemo(() => {
    const lines = blame?.runs.flatMap(({ lines }) => lines) ?? [];
    return highlight({ old_start: 1, new_start: 1, lines: lines.map((text) => ({ kind: "context", text, no_newline: false })) }, path);
  }, [blame]);

  return (
    <section className={`blame-view${minimized ? " minimized" : ""}`} aria-label={`Blame of ${path}`}>
      {minimized ? (
        <div className="blame-bar">
          <p title={path}>Blame of <code>{path}</code></p>
          <button className="button button-secondary" type="button" onClick={onShow}>Show</button>
          <button className="button button-secondary" type="button" onClick={onClose}>Close blame</button>
        </div>
      ) : (
        <header className="file-diff-heading">
          <button id="blame-close" className="button button-secondary" type="button" onClick={onClose}>Close blame</button>
          <div>
            <h2 title={path}>{path}</h2>
            <span>{commitId ? `Blame in commit ${commitId.slice(0, 7)}` : "Blame of the local file"}</span>
          </div>
        </header>
      )}
      <div className="diff-hunks" ref={view} hidden={minimized} onClick={({ target }) => {
        const id = (target as Element).closest<HTMLElement>("[data-commit]")?.dataset.commit;
        if (id) onCommit(id);
      }}>
        {error ? <p className="error-message diff-note" role="alert">{error}</p>
          : !blame ? <p className="muted diff-note" role="status">Reading the blame…</p>
          : blame.binary ? <p className="muted diff-note" role="status">This file is not text: it has no lines to show.</p>
          : !parts.length ? <p className="muted diff-note" role="status">This file is empty.</p>
          : (
            <div className="diff-hunks-content">
              {parts.map((blocks, index) => (
                <LinesNearView count={blocks.reduce((sum, { count }) => sum + count, 0)} key={index}>
                  {() => <Block blocks={blocks} tokens={tokens} />}
                </LinesNearView>
              ))}
            </div>
          )}
      </div>
    </section>
  );
}
