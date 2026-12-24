// The diff of one file: a status file, whose lines can be staged, unstaged or discarded, or a file of a commit, only read.
import { invoke } from "@tauri-apps/api/core";
import { Fragment, useEffect, useState } from "react";
import type { ChangedFile } from "./CommitDetails";
import {
  type Hunk,
  type HunkSelection,
  type StatusGroup,
  hunkRange,
  lineKey,
  numberLines,
  toSelection,
  wholeHunk,
} from "./diff-selection";

export type ConflictVersion = { kind: "text" | "binary" | "submodule" | "deleted" | "tooLarge"; content: string | null };
export type FileDiff = {
  kind: "text" | "binary" | "submodule" | "conflict" | "tooLarge";
  patch: string | null;
  current: ConflictVersion | null;
  incoming: ConflictVersion | null;
  /** The diff header (blob ids, modes) that `apply_diff_selection` checks; for a conflict, the snapshot token that
   * `resolve_conflict_file` checks (GM-81); `null` for binary diffs. */
  snapshot: string | null;
  hunks: Hunk[];
};

// A carriage return stays in the text (a CRLF blob keeps it in the index) and shows as a visible mark.
function LineText({ text }: { text: string }) {
  return (
    <span className="diff-text">
      {text.split("\r").map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="diff-cr" title="Carriage return">␍</span>}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** What the lines of a status diff offer. */
type LineControls = {
  group: StatusGroup;
  keys: ReadonlySet<string>;
  busy: boolean;
  unstagesAll: (selection: HunkSelection[]) => boolean;
  onToggle: (key: string) => void;
  onClear: () => void;
  onApply: (selection: HunkSelection[], noun: string) => void;
  /** Absent when the lines have no earlier version to go back to in the working tree. */
  onDiscard?: (selection: HunkSelection[], noun: string) => void;
  discardBlocked?: string;
};

function DiffToolbar({ hunks, group, keys, busy, unstagesAll, onClear, onApply, onDiscard, discardBlocked }: LineControls & { hunks: Hunk[] }) {
  const verb = group === "unstaged" ? "Stage" : "Unstage";
  const selection = toSelection(keys);
  const noun = keys.size === 1 ? "1 line" : `${keys.size} lines`;
  const allSelected = keys.size > 0 && unstagesAll(selection);
  // A staged new file is diffed against /dev/null: always one hunk.
  const wholeFileOnly = unstagesAll(wholeHunk(hunks, 0));
  return (
    <div className="diff-toolbar">
      <button
        className="button button-primary"
        type="button"
        disabled={busy || !keys.size || allSelected}
        onClick={() => onApply(selection, noun)}
      >
        {verb} selected lines{keys.size ? ` (${keys.size})` : ""}
      </button>
      {onDiscard && (
        <button className="button button-danger" type="button" disabled={busy || !keys.size || !!discardBlocked} title={discardBlocked} onClick={() => onDiscard(selection, noun)}>
          Discard…
        </button>
      )}
      <button className="button button-secondary" type="button" disabled={busy || !keys.size} onClick={onClear}>
        Clear selection
      </button>
      {wholeFileOnly && <p className="muted" role="status">Use Unstage on the whole file to remove a new file from the index.</p>}
    </div>
  );
}

// The hunks of a text diff. With `controls`, added and removed lines carry a native checkbox (the whole row is its label)
// and each hunk has its own action; without, the lines are only shown. An action that would unstage all of a staged new
// file is disabled: Rust refuses it, only the whole-file Unstage removes the file.
function DiffHunks({ hunks, controls }: { hunks: Hunk[]; controls?: LineControls }) {
  const verb = controls?.group === "unstaged" ? "Stage" : "Unstage";
  return (
    <>
      {controls && <DiffToolbar hunks={hunks} {...controls} />}
      <div className="diff-hunks">
        <div className="diff-hunks-content">
          {hunks.map((hunk, hunkIndex) => {
            const numbers = numberLines(hunk);
            const range = hunkRange(hunk);
            const position = `${hunkIndex + 1} of ${hunks.length}`;
            return (
              <section className="diff-hunk" aria-label={`Hunk ${position}, ${range}`} key={hunkIndex}>
                <header className="diff-hunk-header">
                  <code>{range}</code>
                  {controls && (
                    <button
                      className="status-action diff-hunk-action"
                      type="button"
                      aria-label={`${verb} hunk ${position}`}
                      disabled={controls.busy || controls.unstagesAll(wholeHunk(hunks, hunkIndex))}
                      onClick={() => controls.onApply(wholeHunk(hunks, hunkIndex), `hunk ${hunkIndex + 1}`)}
                    >
                      {verb} hunk
                    </button>
                  )}
                  {controls?.onDiscard && (
                    <button
                      className="status-action"
                      type="button"
                      aria-label={`Discard hunk ${position}`}
                      title={controls.discardBlocked}
                      disabled={controls.busy || !!controls.discardBlocked}
                      onClick={() => controls.onDiscard?.(wholeHunk(hunks, hunkIndex), `hunk ${hunkIndex + 1}`)}
                    >
                      Discard hunk…
                    </button>
                  )}
                </header>
                {hunk.lines.map((line, lineIndex) => {
                  const { old, new: added } = numbers[lineIndex];
                  const cells = (
                    <>
                      <span className="diff-number">{old ?? ""}</span>
                      <span className="diff-number">{added ?? ""}</span>
                      <span className="diff-sign" aria-hidden="true">
                        {line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}
                      </span>
                      <LineText text={line.text} />
                    </>
                  );
                  const key = lineKey(hunkIndex, lineIndex);
                  const checked = !!controls?.keys.has(key);
                  return (
                    <Fragment key={lineIndex}>
                      {!controls || line.kind === "context" ? (
                        <div className={`diff-line diff-${line.kind}`}><span />{cells}</div>
                      ) : (
                        <label className={`diff-line diff-${line.kind}${checked ? " diff-line-selected" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={controls.busy}
                            aria-label={`${line.kind === "added" ? `Added line ${added}` : `Removed line ${old}`}: ${line.text.replace(/\r/g, "").slice(0, 80)}`}
                            onChange={() => controls.onToggle(key)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                controls.onToggle(key);
                              }
                            }}
                          />
                          {cells}
                        </label>
                      )}
                      {line.no_newline && <div className="diff-no-newline">\ No newline at end of file</div>}
                    </Fragment>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

// The content of a diff other than a conflict. `blocker` says why the lines of a status diff have no controls; a commit's
// diff, which is only read, has neither.
export function FileDiffContent({ diff, blocker, controls }: { diff: FileDiff; blocker?: string | null; controls?: LineControls }) {
  const body = diff.patch?.slice(diff.snapshot?.length ?? 0); // the patch without its header
  return (
    <>
      {diff.kind === "binary" && <p className="muted" role="status">Binary file preview is not available.</p>}
      {diff.kind === "tooLarge" && <p className="muted" role="status">This diff exceeds the 512 KiB preview limit.</p>}
      {diff.kind === "submodule" && <p className="muted" role="status">Submodule change</p>}
      {(diff.kind === "text" || diff.kind === "submodule") && (
        <>
          {diff.snapshot && (
            <details className="file-diff-header">
              <summary>Git diff header</summary>
              <pre>{diff.snapshot}</pre>
            </details>
          )}
          {diff.kind === "text" && blocker && <p className="muted diff-note" role="status">{blocker}</p>}
          {diff.hunks.length ? <DiffHunks hunks={diff.hunks} controls={blocker ? undefined : controls} />
            // A symlink, a mode-only change or an empty file: shown without the header, nothing to select.
            : body ? <pre className="file-diff-patch">{body}</pre>
            : <p className="muted diff-note">No content change.</p>}
        </>
      )}
    </>
  );
}

/** What a commit (`source`, in words) changed in one file. Mounted with the file as its `key`: it reads that diff once. */
export function CommitFileDiff({ path, commitId, source, file, onBack }: { path: string; commitId: string; source: string; file: ChangedFile; onBack: () => void }) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<FileDiff>("get_commit_file_diff", { path, commitId: file.commit ?? commitId, file }).then(setDiff, (failure) => setError(String(failure)));
  }, []);
  return (
    <div className="file-diff-view" aria-label="File diff">
      <header className="file-diff-heading">
        <button id="diff-back" className="button button-secondary" onClick={onBack}>Back to history</button>
        <div>
          <h2 title={file.path}>{file.path}</h2>
          <span>{source} {commitId.slice(0, 7)}{file.original && ` · renamed from ${file.original.path}`}</span>
        </div>
      </header>
      {error ? <p className="error-message" role="alert">{error}</p>
        : diff ? <FileDiffContent diff={diff} />
        : <p className="muted" role="status">Loading diff…</p>}
    </div>
  );
}
