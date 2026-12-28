// Issue #111: the files in conflict of an operation that stopped, as the original app shows them: the card that says what is left to
// do, and the list beside an open file. Their rows have the keys and the menu of the other lists of files.
import { invoke } from "@tauri-apps/api/core";
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { type ConflictBlocks, blocksOf } from "./conflict-blocks";
import { type StatusEntry, fileKey } from "./diff-selection";
import { Icon } from "./icons";
import { type Conflict, conflictText } from "./operations";

/** The files in conflict since the operation stopped where `key` says, those resolved since included. */
export function useSeenConflicts(key: string, conflicts: Conflict[]) {
  const seen = useRef({ key, files: new Map<string, Conflict>() });
  if (seen.current.key !== key) seen.current = { key, files: new Map() };
  for (const conflict of conflicts) seen.current.files.set(fileKey(conflict.path_bytes), conflict);
  return [...seen.current.files.values()];
}

/** The arrow keys go from a row to another. */
function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".commit-target-button")];
  const at = rows.indexOf(event.target as HTMLElement);
  if (!step || at < 0) return;
  event.preventDefault(); // the list would scroll as well
  rows[at + step]?.focus();
}

/** What is left to do before the operation goes on. */
export function Attention({ files, hint, resolved, busy, onOpen, onStage, onMenu }: {
  files: StatusEntry[];
  hint: string | null;
  /** How many are since the operation stopped. */
  resolved: number;
  busy: boolean;
  onOpen: (file: StatusEntry) => void;
  onStage: (file: StatusEntry) => void;
  onMenu: (event: MouseEvent, file: StatusEntry) => void;
}) {
  return (
    <>
      <h2 className="panel-label">Needs your attention</h2>
      <div className={files.length ? "attention-card" : "attention-card attention-done"}>
        <h3>
          <Icon name={files.length ? "warning" : "done"} />
          {files.length === 1 ? "1 file in conflict" : files.length ? `${files.length} files in conflict` : "All conflicts resolved"}
        </h3>
        {files.length > 0 && <>
          <ul aria-label="Files in conflict" onKeyDown={moveFocus}>
            {files.map((file) => {
              const key = fileKey(file.path_bytes), name = file.path.lastIndexOf("/") + 1;
              return (
                <li key={key} onContextMenu={(event) => onMenu(event, file)}>
                  <span className="visually-hidden">Conflicting</span>
                  <button id={`diff-unstaged-${key}`} className="commit-target-button status-file" type="button" aria-label={`View diff for ${file.path}`} title={file.path} onClick={() => onOpen(file)}>
                    <span className="attention-folder">{file.path.slice(0, name)}</span><span>{file.path.slice(name)}</span>
                  </button>
                  <span className="status-actions">
                    <button className="status-action" type="button" data-group="unstaged" aria-label={`Stage resolution for ${file.path}`} disabled={busy} onClick={() => onStage(file)}>Stage resolution</button>
                  </span>
                </li>
              );
            })}
          </ul>
          <button id="operation-resolve" className="button button-primary" type="button" disabled={busy} onClick={() => onOpen(files[0])}>Resolve conflicts</button>
        </>}
      </div>
      {hint && <p className="muted attention-hint">{hint}</p>}
      {resolved > 0 && <p className="muted attention-resolved">{resolved} resolved so far</p>}
    </>
  );
}

/** Reading the blocks of a file costs several Git processes. */
const MOST_COUNTED = 20;
/** The blocks of a conflict come from its three versions alone. */
const versions = ({ path_bytes, stage1, stage2, stage3 }: Conflict) => [fileKey(path_bytes), stage1?.id, stage2?.id, stage3?.id].join();
type Read = ConflictBlocks | { status: "error" } | null;
/** None when the file cannot be resolved by blocks. */
const count = (blocks: Read) => blocks?.status === "ready" ? blocksOf(blocks.chunks).length : null;

/** Beside an open file: every file in conflict since the operation stopped, and its state. */
export function ConflictedFiles({ repository, files, left, shown, blocks, counts, onOpen, onMenu }: {
  repository: string;
  files: Conflict[];
  /** Those that are still in conflict. */
  left: Conflict[];
  /** The file that is open, and its blocks once they are read. */
  shown: number[];
  blocks: Read;
  /** How many blocks each version of a file has, once it is known: kept by the page. */
  counts: Map<string, number | null>;
  onOpen: (file: Conflict) => void;
  onMenu: (event: MouseEvent, file: Conflict) => void;
}) {
  const [, setRead] = useState(0);
  const unresolved = new Set(left.map(versions));
  const open = left.find(({ path_bytes }) => fileKey(path_bytes) === fileKey(shown));
  if (open && blocks) counts.set(versions(open), count(blocks));

  // One file after the other, once the open one is there: it goes first.
  const waited = !!open && !blocks && !counts.has(versions(open));
  useEffect(() => {
    if (waited) return;
    let active = true;
    void (async () => {
      for (const file of left.slice(0, MOST_COUNTED).filter((file) => !counts.has(versions(file)))) {
        const read = await invoke<ConflictBlocks>("get_conflict_blocks", { path: repository, pathBytes: file.path_bytes }).catch(() => null);
        if (!active) return;
        counts.set(versions(file), count(read));
        setRead((times) => times + 1);
      }
    })();
    return () => { active = false; };
  }, [repository, waited, [...unresolved].join()]);

  return (
    <aside className="conflicted-files" aria-label="Conflicted files">
      <h2 className="panel-label">Conflicted files</h2>
      <ul onKeyDown={moveFocus}>
        {files.map((file) => {
          const resolved = !unresolved.has(versions(file)), blocks = counts.get(versions(file));
          return (
            <li className={resolved ? "conflict-resolved" : undefined} key={fileKey(file.path_bytes)} onContextMenu={(event) => onMenu(event, file)}>
              <Icon name={resolved ? "done" : "warning"} />
              <button className="commit-target-button" type="button" aria-pressed={fileKey(file.path_bytes) === fileKey(shown)} title={`${file.path}\n${conflictText(file)}`} onClick={() => onOpen(file)}>
                <span>{file.path}</span>
                <span className="conflict-count">{resolved ? "Resolved" : !blocks ? "Conflict" : blocks === 1 ? "1 conflict" : `${blocks} conflicts`}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
