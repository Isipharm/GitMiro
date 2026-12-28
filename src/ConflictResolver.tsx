// GM-80, issue #111: a conflicting file, resolved as in the original app: the two sides, the lines to keep of each, and the result.
// Nothing here writes: `onApply` and `onKeep` ask Rust, after an explicit confirmation, and it checks the snapshot token first.
import { type CSSProperties, type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type BlockChoice,
  type Choices,
  type ConflictBlock,
  type ConflictBlocks,
  type ConflictDraft,
  type ReadyBlocks,
  type Resolution,
  type Side,
  SIDES,
  WHOLE_CHOICES,
  blocksOf,
  choiceLabel,
  editableText,
  fileState,
  lineBody,
  markerLine,
  restoreDraft,
  resultLines,
  resultText,
  sideState,
  toggleFile,
  toggleLine,
  toggleSide,
  wholeChoice,
} from "./conflict-blocks";
import { changedParts, markChanged } from "./changed-parts";
import { DialogHeader } from "./DialogHeader";
import { type FileDiff, LineText } from "./DiffView";
import { Icon } from "./icons";
import type { MenuGroups } from "./menus";
import type { SideNames } from "./operations";
import { useWindowSettings } from "./SettingsProvider";
import { type Token, highlight } from "./syntax";

type OnMenu = (button: HTMLElement, label: string, groups: MenuGroups) => void;
type Work = { token: string; choices: Choices; edited: string | null; /** A box was pressed since the result was edited. */ warned: boolean };

const SIDE_LABEL: Record<Side, string> = { current: "Current", incoming: "Incoming" };
// ponytail: without its colors beyond, a longer file opens as fast; the lines on the screen alone could be colored.
const COLORED_LINES = 5000;

// Stable, so React opens the dialog only when it mounts.
function openModal(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}

/** The lines of each side with their colors, and what only that side has: those of a chunk start at `starts`. */
function readSides(path: string, { chunks }: ReadyBlocks) {
  const starts: Record<Side, number>[] = [];
  const next = { current: 0, incoming: 0 };
  for (const chunk of chunks) {
    starts.push({ ...next });
    for (const side of SIDES) next[side] += (chunk.kind === "common" ? chunk.lines : chunk[side]).length;
  }
  const read = (side: Side): Token[][] => {
    const lines = chunks.flatMap((chunk) => (chunk.kind === "common" ? chunk.lines : chunk[side])).map((line) => ({ kind: "context" as const, text: lineBody(line), no_newline: false }));
    return highlight({ old_start: 1, new_start: 1, lines }, lines.length > COLORED_LINES ? "" : path);
  };
  const tokens = { current: read("current"), incoming: read("incoming") };
  chunks.forEach((chunk, at) => {
    if (chunk.kind === "common") return;
    const lines = SIDES.flatMap((side) => chunk[side].map((line, index) => (
      { side, place: starts[at][side] + index, kind: side === "current" ? "removed" as const : "added" as const, text: lineBody(line), no_newline: false }
    )));
    changedParts(lines).forEach((parts, index) => {
      const { side, place } = lines[index];
      tokens[side][place] = markChanged(tokens[side][place], parts);
    });
  });
  return { starts, tokens };
}

function Line({ line, tokens }: { line: string; tokens: Token[] }) {
  return (
    <span className="conflict-text">
      <LineText tokens={tokens} />
      {!line.endsWith("\n") && <span className="conflict-no-newline"> (no newline at end of file)</span>}
    </span>
  );
}

const plain = (line: string): Token[] => [{ text: lineBody(line), kind: null }];
/** The numbers of the lines are counted by the sheet, from the one before. */
const from = (line: number) => ({ counterReset: `line ${line}` });

/** The lines that both sides have. */
const Common = memo(function Common({ lines, starts, tokens }: { lines: string[]; starts: Record<Side, number>; tokens: Record<Side, Token[][]> }) {
  return (
    <div className="conflict-common conflict-block-sides">
      {SIDES.map((side) => (
        <div key={side} style={from(starts[side])} aria-hidden={side === "incoming" || undefined}>
          {lines.map((line, index) => <div className="conflict-line" key={index}><Line line={line} tokens={tokens[side][starts[side] + index]} /></div>)}
        </div>
      ))}
    </div>
  );
});

const Block = memo(function Block({ block, choice, index, count, starts, tokens, busy, onChoose, onMenu }: {
  block: ConflictBlock;
  choice: BlockChoice | null;
  index: number;
  count: number;
  starts: Record<Side, number>;
  tokens: Record<Side, Token[][]>;
  busy: boolean;
  onChoose: (index: number, choose: (choice: BlockChoice | null) => BlockChoice | null) => void;
  onMenu: OnMenu;
}) {
  const name = `Conflict ${index + 1}`;
  const removed = !!choice && !choice.current.length && !choice.incoming.length;
  return (
    <section className={choice ? "conflict-block" : "conflict-block conflict-block-undecided"} aria-label={`${name} of ${count}: ${choiceLabel(block, choice)}`}>
      <div className="conflict-block-sides" style={{ "--rows": 1 + Math.max(block.current.length, block.incoming.length) } as CSSProperties}>
        {SIDES.map((side) => {
          const lines = block[side];
          const state = sideState(block, choice, side);
          return (
            <div className={`conflict-side conflict-side-${side}`} style={from(starts[side])} key={side}>
              <div className={state === "all" ? "conflict-block-head conflict-picked" : "conflict-block-head"}>
                <label>
                  <input
                    className="conflict-whole"
                    type="checkbox"
                    aria-label={`Keep the ${side} side of conflict ${index + 1}`}
                    checked={state === "all"}
                    ref={(box) => { if (box) box.indeterminate = state === "some"; }}
                    disabled={busy}
                    onChange={() => onChoose(index, (choice) => toggleSide(block, choice, side))}
                  />
                  {name} · {!lines.length ? "no lines" : removed ? "left out" : "whole block"}
                </label>
                <button
                  className="status-action conflict-block-actions"
                  type="button"
                  aria-haspopup="menu"
                  aria-label={`${name}: what to keep`}
                  title="What to keep"
                  disabled={busy}
                  onClick={(event) => onMenu(event.currentTarget, name, [WHOLE_CHOICES.map(([which, label]) => (
                    { label, run: () => onChoose(index, () => wholeChoice(block, which)) }
                  ))])}
                >
                  <Icon name="more_vert" size={16} />
                </button>
              </div>
              {lines.map((line, at) => {
                const kept = choice?.[side].includes(at) ?? false;
                return (
                  <label className={kept ? "conflict-line conflict-pick conflict-picked" : "conflict-line conflict-pick"} key={at}>
                    <input
                      type="checkbox"
                      checked={kept}
                      disabled={busy}
                      aria-label={`Keep ${side} line ${at + 1} of conflict ${index + 1}: ${lineBody(line).slice(0, 80)}`}
                      onChange={() => onChoose(index, (choice) => toggleLine(choice, side, at))}
                    />
                    <Line line={line} tokens={tokens[side][starts[side] + at]} />
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
});

export function ConflictView({ path, names, hint, diff, blocks, draft, busy, error, more, children, onBack, onKeep, onMenu, onDraft, onApply, onReload }: {
  path: string;
  /** Whose version each side is, and what that is for this operation. */
  names: SideNames;
  hint: string;
  diff: FileDiff | null;
  blocks: ConflictBlocks | { status: "error"; reason: string } | null;
  draft: ConflictDraft | undefined;
  busy: boolean;
  error: string | null;
  /** The other actions on the file. */
  more: MenuGroups;
  /** What the page says of the reading of the file. */
  children: ReactNode;
  onBack: () => void;
  onKeep: (side: Side, opener: HTMLElement) => void;
  onMenu: OnMenu;
  onDraft: (draft: ConflictDraft) => void;
  onApply: (resolution: Resolution, stage: boolean) => void;
  onReload: () => void;
}) {
  const { theme: { graphColors } } = useWindowSettings();
  const ready = blocks?.status === "ready" ? blocks : null;
  // Of the blocks it was made on: others start from what was kept of the file (`draft`).
  const [saved, setWork] = useState<Work | null>(null);
  const work = ready && saved?.token === ready.token ? saved : null;
  if (ready && !work) setWork({ token: ready.token, ...restoreDraft(draft, ready.chunks), warned: false });
  const [confirming, setConfirming] = useState<string | null>(null);
  // Set by an action that removes the focused control: the first of these places takes the focus once rendered.
  const focusRef = useRef<string[]>([]);
  useEffect(() => {
    focusRef.current.map((place) => document.querySelector<HTMLElement>(place)).find(Boolean)?.focus();
    focusRef.current = [];
  });
  useEffect(() => {
    if (ready && work) onDraft({ chunks: JSON.stringify(ready.chunks), choices: work.choices, edited: work.edited });
  }, [work]);

  // The boxes say nothing of a result edited by hand: the first try says why they stay as they are.
  const change = useCallback((choose: (choices: Choices) => Choices) => setWork((work) => (
    work && (work.edited === null ? { ...work, choices: choose(work.choices) } : { ...work, warned: true })
  )), []);
  const onChoose = useCallback((index: number, choose: (choice: BlockChoice | null) => BlockChoice | null) => (
    change((choices) => choices.map((choice, at) => (at === index ? choose(choice) : choice)))
  ), []);
  const menuRef = useRef(onMenu);
  menuRef.current = onMenu;
  const openMenu = useCallback<OnMenu>((...args) => menuRef.current(...args), []);

  const list = useMemo(() => (ready ? blocksOf(ready.chunks) : []), [ready]);
  const sides = useMemo(() => (ready ? readSides(path, ready) : null), [ready, path]);
  const choices = work?.choices ?? [];
  const edited = work?.edited ?? null;
  const written = useMemo(() => {
    const text = ready && work && resultText(ready.chunks, choices, ready.newline);
    return text === null ? null : editableText(text);
  }, [ready, work?.choices]);
  const text = edited ?? written;
  const marker = text === null ? null : markerLine(text);
  const lineCount = !text ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const left = edited === null ? choices.filter((choice) => !choice).length : 0;
  const name = path.lastIndexOf("/") + 1;
  const results = useMemo(() => (ready && work ? resultLines(ready.chunks, choices) : []), [ready, work?.choices]);

  const whole = (label: string, which: "current" | "incoming" | "current-incoming") => (
    <button className="button button-secondary" type="button" disabled={busy || edited !== null} onClick={() => change(() => list.map((block) => wholeChoice(block, which)))}>
      {label}
    </button>
  );
  const heads = SIDES.map((side) => {
    const version = diff?.[side];
    const state = work && fileState(list, choices, side);
    const label = <>
      <span className="conflict-dot" aria-hidden="true" />
      <span className="conflict-side-name">{SIDE_LABEL[side]}{names[side] && ` · ${names[side]}`}</span>
    </>;
    return (
      <section className={`conflict-head conflict-side-${side}`} aria-label={`${SIDE_LABEL[side]} side`} title={hint} key={side}>
        {state ? (
          <label>
            <input
              type="checkbox"
              aria-label={`Keep the ${side} side of every conflict`}
              checked={state === "all"}
              ref={(box) => { if (box) box.indeterminate = state === "some"; }}
              disabled={busy}
              onChange={() => change((choices) => toggleFile(list, choices, side))}
            />
            {label}
          </label>
        ) : <h3>{label}</h3>}
        {version && (
          <button
            className={state ? "status-action conflict-keep" : "status-action"}
            type="button"
            title={diff.snapshot ? `Keep this version of the whole file${version.kind === "deleted" ? ", which is to delete it" : ""}` : "The file in the working tree cannot be read"}
            disabled={busy || !diff.snapshot}
            onClick={(event) => onKeep(side, event.currentTarget)}
          >
            {version.kind === "deleted" ? `Keep ${side} (delete)` : `Keep ${side}`}
          </button>
        )}
        {!state && version && (version.kind === "submodule" ? <p className="muted" role="status">Submodule commit: {version.content}</p>
          : version.content !== null ? <pre>{version.content}</pre>
            : (
              <p className="muted" role="status">
                {version.kind === "deleted" ? "File is deleted on this side."
                  : version.kind === "tooLarge" ? "Side exceeds the 512 KiB preview limit."
                    : "Binary side preview is unavailable."}
              </p>
            ))}
      </section>
    );
  });
  // Only what the choices change is rendered again, not at each letter typed in the result.
  const columns = useMemo(() => {
    let index = 0;
    return ready && sides && work && ready.chunks.map((chunk, at) => {
      if (chunk.kind === "common") return <Common lines={chunk.lines} starts={sides.starts[at]} tokens={sides.tokens} key={at} />;
      const block = index++;
      return (
        <Block block={chunk} choice={choices[block]} index={block} count={list.length} starts={sides.starts[at]} tokens={sides.tokens}
          busy={busy} onChoose={onChoose} onMenu={openMenu} key={at} />
      );
    });
  }, [ready, sides, work?.choices, busy]);

  return (
    <div className="file-diff-view conflict-view" aria-label="File diff" style={{ "--conflict-current": graphColors[1 % graphColors.length] } as CSSProperties}>
      <header className="file-diff-heading conflict-heading">
        <button id="diff-back" className="status-action" type="button" aria-label="Back to history" title="Back to history (Escape)" onClick={onBack}>
          <Icon name="arrow_back" size={16} />
        </button>
        <h2 id="conflict-blocks-title" tabIndex={-1} title={path}>
          <small>{path.slice(0, name)}</small><b>{path.slice(name)}</b>
        </h2>
        <span className={work && !left ? "conflict-state conflict-state-done" : "conflict-state"} role="status">
          {!work ? diff && "1 conflict" : !left ? "Resolved" : list.length === 1 ? "1 conflict" : `${left} of ${list.length} conflicts left`}
        </span>
        <p className="visually-hidden">{hint}</p>
        <span className="conflict-actions">
          {work && <>{whole("Use current", "current")}{whole("Use incoming", "incoming")}{whole("Use both", "current-incoming")}</>}
          <button
            id="conflict-more"
            className="status-action"
            type="button"
            aria-haspopup="menu"
            aria-label="More actions"
            title="More actions"
            onClick={(event) => onMenu(event.currentTarget, path, [[{ label: "Reload conflict", blocked: busy, run: onReload }], ...more])}
          >
            <Icon name="more_vert" size={18} />
          </button>
        </span>
      </header>
      {children}
      {error && (
        <div className="file-diff-error">
          <p className="error-message" role="alert">{error}</p>
          <button id="conflict-reload" className="button button-secondary" type="button" disabled={busy} onClick={onReload}>Reload conflict</button>
        </div>
      )}
      {diff && !work && (
        <>
          {blocks && blocks.status !== "ready" && (
            <p className={`${blocks.status === "error" ? "error-message" : "muted"} conflict-note`} role={blocks.status === "error" ? "alert" : "status"}>
              Block resolution is not available: {blocks.reason}
            </p>
          )}
          <div className="conflict-preview">{heads}</div>
        </>
      )}
      {ready && work && (
        <div className="conflict-blocks">
          <div className="conflict-chunks">
            <div className="conflict-heads conflict-block-sides">{heads}</div>
            {columns}
          </div>
          <section className="conflict-result" aria-labelledby="conflict-result-title">
            {edited !== null && work.warned && (
              <p className="conflict-locked" role="alert">
                The result has been edited by hand: the boxes no longer change it. Discard the edits to use them again.
              </p>
            )}
            <header>
              <h3 id="conflict-result-title">Result</h3>
              <span className={edited === null ? undefined : "conflict-edited"}>
                {edited !== null ? "Edited by hand" : left ? "Resolve every conflict to edit the result"
                  : ready.edit_blocker ?? "Editable, saved when you mark the file resolved"}
              </span>
              {edited !== null && (
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setWork({ ...work, edited: null, warned: false });
                    focusRef.current = [".conflict-edit", ".conflict-chunks input:not(:disabled)"];
                  }}
                >
                  Discard edits
                </button>
              )}
              <button id="conflict-apply" className="button button-primary" type="button" disabled={busy || text === null || marker !== null} onClick={() => setConfirming(work.token)}>
                Mark as resolved
              </button>
            </header>
            {marker !== null && (
              <p className="error-message conflict-note" role="alert">
                Line {marker} is still a conflict marker (&lt;&lt;&lt;&lt;&lt;&lt;&lt;, ||||||| or &gt;&gt;&gt;&gt;&gt;&gt;&gt;): remove it to mark the file as resolved.
              </p>
            )}
            {text !== null && (edited !== null || !ready.edit_blocker) ? (
              <div className="conflict-edit-lines">
                <pre aria-hidden="true">{Array.from({ length: text.split("\n").length }, (_, index) => index + 1).join("\n")}</pre>
                <textarea
                  className="conflict-edit"
                  aria-label={edited === null ? "Result" : "Result, edited by hand"}
                  value={text}
                  rows={text.split("\n").length}
                  disabled={busy}
                  spellCheck={false}
                  wrap="off"
                  style={{ backgroundImage: edited === null ? keptLines(results) : undefined }}
                  onChange={({ target: { value } }) => setWork({ ...work, edited: value === written ? null : value, warned: false })}
                />
              </div>
            ) : (
              <div className="conflict-preview-lines" role="region" aria-label="Result preview" tabIndex={0}>
                {results.map((line, index) => "undecided" in line ? (
                  <div className="conflict-undecided" key={index}>Conflict {line.undecided + 1} not resolved yet. Pick a side above.</div>
                ) : (
                  <div className={line.block === null ? "conflict-line" : "conflict-line conflict-kept"} key={index}><Line line={line.text} tokens={plain(line.text)} /></div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      {ready && work && confirming === work.token && (
        // Modal: the page behind is inert. Escape presses Cancel (App's key handler), which writes nothing.
        <dialog className="dialog" aria-labelledby="conflict-confirm-title" aria-describedby="conflict-confirm-body" ref={openModal}>
          <DialogHeader name="conflict-confirm" icon="merge" title="Write the resolution?">
            <p>
              GitMiro replaces the content of <code>{path}</code> in the working tree with the result shown
              ({lineCount} {lineCount === 1 ? "line" : "lines"}{ready.newline === "\r\n" ? ", CRLF line endings" : ""}).
            </p>
            <p><strong>Write and stage</strong> also stages it: the conflict is then resolved in the index, ready to commit.</p>
            <p><strong>Write file only</strong> leaves the conflict in the index; stage the file later.</p>
            <p className="muted">Nothing is written if the file, its index entries or its attributes changed since the conflict was loaded.
              The file's current content, including any edits made by hand, is first backed up in the Git folder (<code>gitmiro/conflict-backups</code>).</p>
          </DialogHeader>
          <footer>
            <button
              className="button button-secondary"
              type="button"
              data-cancel
              autoFocus
              onClick={() => {
                setConfirming(null);
                focusRef.current = ["#conflict-apply"];
              }}
            >
              Cancel
            </button>
            {([["Write file only", false], ["Write and stage", true]] as const).map(([label, stage]) => (
              <button
                className={stage ? "button button-primary" : "button button-secondary"}
                type="button"
                key={label}
                onClick={() => {
                  setConfirming(null);
                  onApply(edited !== null ? { kind: "text", text: edited } : { kind: "blocks", choices }, stage);
                }}
              >
                {label}
              </button>
            ))}
          </footer>
        </dialog>
      )}
    </div>
  );
}

/** Behind the text of the result: the lines that a choice brought, as a background since a text area has no other way. */
function keptLines(lines: ReturnType<typeof resultLines>): string | undefined {
  const kept = lines.flatMap((line, index) => ("block" in line && line.block !== null ? [index] : []));
  const runs: [number, number][] = [];
  for (const index of kept) {
    const last = runs[runs.length - 1];
    if (last?.[1] === index) last[1]++;
    else runs.push([index, index + 1]);
  }
  const stops = runs.map(([start, end]) => `transparent ${start}lh, var(--diff-added) ${start}lh ${end}lh, transparent ${end}lh`);
  return stops.length ? `linear-gradient(${stops.join(", ")})` : undefined;
}
