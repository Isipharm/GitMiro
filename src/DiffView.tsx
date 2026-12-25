// The diff of one file: a status file, whose lines can be staged, unstaged or discarded, or a file of a commit, only read.
import { invoke } from "@tauri-apps/api/core";
import { type ReactNode, Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type ChangedFile, origin } from "./CommitDetails";
import { type DiffLayout, keepLayout, parts, readLayout, sideBySide, unchangedLines, versionIds } from "./diff-layout";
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
import { submoduleChange } from "./submodules";
import { type Token, highlight } from "./syntax";

export type ConflictVersion = { kind: "text" | "binary" | "submodule" | "deleted" | "tooLarge"; content: string | null };
export type FileDiff = {
  kind: "text" | "binary" | "image" | "submodule" | "conflict" | "tooLarge";
  patch: string | null;
  current: ConflictVersion | null;
  incoming: ConflictVersion | null;
  /** The diff header (blob ids, modes) that `apply_diff_selection` checks; for a conflict, the snapshot token that
   * `resolve_conflict_file` checks (GM-81). */
  snapshot: string | null;
  hunks: Hunk[];
};

/** The file of a diff, whose versions the view reads. */
export type DiffFile = {
  repository: string;
  path: string;
  pathBytes: number[];
  /** The new version is the file on disk: Git does not hold it. */
  onDisk?: boolean;
};

// A carriage return stays in the text (a CRLF blob keeps it in the index) and shows as a visible mark.
export const LineText = memo(function LineText({ tokens }: { tokens: Token[] }) {
  return (
    <span className="diff-text">
      {tokens.map(({ text, kind }, index) => {
        const shown = !text.includes("\r") ? text : text.split("\r").map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <span className="diff-cr" title="Carriage return">␍</span>}
            {part}
          </Fragment>
        ));
        return kind ? <span className={`syntax-${kind}`} key={index}>{shown}</span> : <Fragment key={index}>{shown}</Fragment>;
      })}
    </span>
  );
});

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

/** A choice between two ways to show the diff. */
function Choice({ label, options, second, onChange }: { label: string; options: [string, string]; second: boolean; onChange: (second: boolean) => void }) {
  return (
    <div className="diff-choice" role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        <label key={option}>
          <input type="radio" name={label} checked={second === (index === 1)} onChange={() => onChange(index === 1)} />
          {option}
        </label>
      ))}
    </div>
  );
}

/** The lines of a hunk, in one column or with a version on each side. With `controls`, added and removed lines carry a
 * native checkbox, and the whole line is its label. */
function Lines({ hunk, hunkIndex = 0, path, split, controls }: { hunk: Hunk; hunkIndex?: number; path: string; split: boolean; controls?: LineControls }) {
  const numbers = useMemo(() => numberLines(hunk), [hunk]);
  const tokens = useMemo(() => highlight(hunk, path), [hunk, path]);

  function line(index: number | null, side?: "old" | "new") {
    if (index === null) return <div className="diff-line diff-blank" />;
    const { kind, text } = hunk.lines[index];
    const { old, new: added } = numbers[index];
    const cells = (
      <>
        {side !== "new" && <span className="diff-number">{old}</span>}
        {side !== "old" && <span className="diff-number">{added}</span>}
        <span className="diff-sign" aria-hidden="true">
          {kind === "added" ? "+" : kind === "removed" ? "-" : " "}
        </span>
        <LineText tokens={tokens[index]} />
      </>
    );
    if (!controls || kind === "context") return <div className={`diff-line diff-${kind}`}><span />{cells}</div>;
    const key = lineKey(hunkIndex, index);
    const checked = controls.keys.has(key);
    return (
      <label className={`diff-line diff-${kind}${checked ? " diff-line-selected" : ""}`}>
        <input
          type="checkbox"
          checked={checked}
          disabled={controls.busy}
          aria-label={`${kind === "added" ? `Added line ${added}` : `Removed line ${old}`}: ${text.replace(/\r/g, "").slice(0, 80)}`}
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
    );
  }

  const unfinished = (index: number | null) => index !== null && hunk.lines[index].no_newline;
  const note = <div className="diff-no-newline">\ No newline at end of file</div>;
  if (!split) return hunk.lines.map((_, index) => <Fragment key={index}>{line(index)}{unfinished(index) && note}</Fragment>);
  return sideBySide(hunk.lines).map(([left, right], row) => (
    <Fragment key={row}>
      <div className="diff-row">{line(left, "old")}{line(right, "new")}</div>
      {(unfinished(left) || unfinished(right)) && (
        <div className="diff-row">{unfinished(left) ? note : <div />}{unfinished(right) ? note : <div />}</div>
      )}
    </Fragment>
  ));
}

/** The height of `.diff-line`, and how many lines of a long file are rendered together. */
export const LINE_HEIGHT = 11 * 1.7;
export const PART = 200;

/** `count` lines, rendered by `children`. They only hold their place until they come near the view: a long file opens as
 * fast as a short one. */
export function LinesNearView({ count, children }: { count: number; children: () => ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setNear(true);
      observer.disconnect();
    }, { root: place.current!.closest(".diff-hunks"), rootMargin: "1000px 0px" });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);
  return near ? children() : <div ref={place} style={{ height: count * LINE_HEIGHT }} />;
}

const UnchangedLines = memo(function UnchangedLines({ hunk, path, split }: { hunk: Hunk; path: string; split: boolean }) {
  return <LinesNearView count={hunk.lines.length}>{() => <Lines hunk={hunk} path={path} split={split} />}</LinesNearView>;
});

/** Runs `update`, which changes what stands above the hunk being read, and leaves that hunk where it was, or at the top of
 * the view when it was further down. Of the hunks in the view, it is the one with the focus, else the first one. */
function keepInPlace(view: HTMLElement | null, update: () => void) {
  const { top = 0, bottom = 0 } = view?.getBoundingClientRect() ?? {};
  const hunks = [...(view?.querySelectorAll(".diff-hunk") ?? [])].filter((hunk) => hunk.getBoundingClientRect().bottom > top);
  const hunk = hunks.find((hunk) => hunk.matches(":focus-within") && hunk.getBoundingClientRect().top < bottom) ?? hunks[0];
  const before = hunk?.getBoundingClientRect().top ?? 0;
  flushSync(update);
  if (hunk) view!.scrollTop += hunk.getBoundingClientRect().top - (before < bottom ? before : top);
}

// The hunks of a text diff, with the rest of the file around them if asked for. With `controls`, each hunk has its own
// action; without, the lines are only shown. An action that would unstage all of a staged new file is disabled: Rust
// refuses it, only the whole-file Unstage removes the file.
function DiffHunks({ file, hunks, header, controls }: { file: DiffFile; hunks: Hunk[]; header: string | null; controls?: LineControls }) {
  const verb = controls?.group === "unstaged" ? "Stage" : "Unstage";
  const view = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(readLayout);
  // A new or a deleted file has a single version, which its diff shows whole.
  const single = /^(new|deleted) file mode /m.test(header ?? "");
  const split = layout.split && !single;
  const wholeId = layout.whole && !single ? versionIds(header).old : null;
  const [old, setOld] = useState<{ id: string; text?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!wholeId) return;
    let gone = false;
    const show = (version: { text?: string; error?: string }) => {
      if (!gone) keepInPlace(view.current, () => setOld({ id: wholeId, ...version }));
    };
    invoke<string>("get_file_text", { path: file.repository, id: wholeId }).then((text) => show({ text }), (error) => show({ error: String(error) }));
    return () => { gone = true; };
  }, [wholeId]);
  // Until the version it wants is there, the one before holds its place.
  const whole = wholeId ? old : null;
  const unchanged = useMemo(
    () => (whole?.text === undefined ? [] : unchangedLines(hunks, whole.text).map((lines) => parts(lines, PART))),
    [hunks, whole?.text],
  );
  // Known by their place in the old version, what did not change stays as it is on the page, and in view.
  const around = (index: number) => (unchanged[index] ?? []).map((part) => (
    <UnchangedLines hunk={part} path={file.path} split={split} key={part.old_start} />
  ));

  function change(choice: Partial<DiffLayout>) {
    const next = { ...layout, ...choice };
    keepLayout(next);
    keepInPlace(view.current, () => setLayout(next));
  }

  return (
    <>
      {(controls || !single) && (
        <div className="diff-bar">
          {controls && <DiffToolbar hunks={hunks} {...controls} />}
          {!single && (
            <div className="diff-layout">
              {wholeId && old?.id !== wholeId && <span className="muted" role="status">Loading the whole file…</span>}
              <Choice label="Layout" options={["Unified", "Split"]} second={layout.split} onChange={(split) => change({ split })} />
              <Choice label="Lines shown" options={["Changes only", "Whole file"]} second={layout.whole} onChange={(whole) => change({ whole })} />
            </div>
          )}
        </div>
      )}
      {whole?.error && <p className="muted diff-note" role="status">{whole.error}: only its changes are shown.</p>}
      <div
        className={`diff-hunks${split ? " diff-split" : ""}`}
        ref={view}
        onPointerDown={({ currentTarget, target }) => {
          // The text selected on one side leaves out the other one.
          const row = (target as Element).closest(".diff-row");
          currentTarget.dataset.side = !row ? "" : row.lastElementChild!.contains(target as Element) ? "new" : "old";
        }}
      >
        <div className="diff-hunks-content">
          {[...hunks.flatMap((hunk, hunkIndex) => {
            const range = hunkRange(hunk);
            const position = `${hunkIndex + 1} of ${hunks.length}`;
            return [
              ...around(hunkIndex),
              <section className="diff-hunk" aria-label={`Hunk ${position}, ${range}`} key={`hunk ${hunk.old_start}`}>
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
                <Lines hunk={hunk} hunkIndex={hunkIndex} path={file.path} split={split} controls={controls} />
              </section>,
            ];
          }), ...around(hunks.length)]}
        </div>
      </div>
    </>
  );
}

/** A version of an image: `id`, or the file on disk without it. Mounted with the version as its `key`: it reads it once. */
function ImageVersion({ file, title, id }: { file: DiffFile; title: "Old" | "New"; id: string | null }) {
  const [image, setImage] = useState<{ url?: string; error?: string; elsewhere?: boolean } | null>(null);
  const [downloads, setDownloads] = useState(0); // how many times the download was asked for
  const [opened, setOpened] = useState("");
  const figure = useRef<HTMLElement>(null);
  const version = { path: file.repository, pathBytes: file.pathBytes, id };
  useEffect(() => {
    let gone = false;
    let url = "";
    setImage(null);
    invoke<ArrayBuffer | null>("get_image", { ...version, download: downloads > 0 }).then((bytes) => {
      if (gone) return;
      if (bytes) url = URL.createObjectURL(new Blob([bytes])); // without a type, never read as SVG
      setImage(bytes ? { url } : { elsewhere: true });
    }, (error) => { if (!gone) setImage({ error: String(error), elsewhere: downloads > 0 }); });
    return () => {
      gone = true;
      URL.revokeObjectURL(url);
    };
  }, [downloads]);
  // The Download button goes while it runs: the one that comes next takes its focus, unless the user went elsewhere.
  useEffect(() => {
    if (downloads && image && document.activeElement === document.body) figure.current?.querySelector("button")?.focus();
  }, [image]);

  async function open() {
    try {
      await invoke("open_image", version);
      setOpened("A copy was opened: what you change there stays out of the repository.");
    } catch (error) {
      setOpened(String(error));
    }
  }

  return (
    <figure ref={figure}>
      <figcaption>{title}</figcaption>
      {!image && <p className="muted" role="status">{downloads ? "Downloading the image…" : "Loading the image…"}</p>}
      {image?.error && <p className="muted" role="status">{image.error}</p>}
      {image?.elsewhere && (
        <>
          {!image.error && <p className="muted" role="status">Git LFS has not downloaded this version.</p>}
          <button className="button button-secondary" type="button" aria-label={`Download the ${title.toLowerCase()} version`} onClick={() => setDownloads(downloads + 1)}>Download</button>
        </>
      )}
      {image?.url && (
        <>
          {!image.error && (
            <img
              src={image.url}
              alt={`${title} version of ${file.path}`}
              onError={() => setImage({ ...image, error: "This version cannot be shown: it is damaged, or not an image." })}
            />
          )}
          <button className="button button-secondary" type="button" aria-label={`Open the ${title.toLowerCase()} version in another application`} onClick={() => void open()}>
            Open in another application
          </button>
          {opened && <p className="muted" role="status">{opened}</p>}
        </>
      )}
    </figure>
  );
}

// The content of a diff other than a conflict. `blocker` says why the lines of a status diff have no controls; a commit's
// diff, which is only read, has neither.
export function FileDiffContent({ file, diff, blocker, controls }: { file: DiffFile; diff: FileDiff; blocker?: string | null; controls?: LineControls }) {
  const versions = versionIds(diff.snapshot);
  const body = diff.patch?.slice(diff.snapshot?.length ?? 0); // the patch without its header
  return (
    <>
      {diff.kind === "binary" && <p className="muted" role="status">Binary file preview is not available.</p>}
      {diff.kind === "image" && (
        <div className="diff-images">
          {versions.old && <ImageVersion key={`old ${versions.old}`} file={file} title="Old" id={versions.old} />}
          {versions.new && <ImageVersion key={`new ${versions.new}`} file={file} title="New" id={file.onDisk ? null : versions.new} />}
        </div>
      )}
      {diff.kind === "tooLarge" && <p className="muted" role="status">This diff exceeds the 512 KiB preview limit.</p>}
      {diff.kind === "submodule" && <p className="muted diff-note" role="status">{submoduleChange(body ?? "")}</p>}
      {(diff.kind === "text" || diff.kind === "submodule") && (
        <>
          {diff.snapshot && (
            <details className="file-diff-header">
              <summary>Git diff header</summary>
              <pre>{diff.snapshot}</pre>
            </details>
          )}
          {diff.kind === "text" && blocker && <p className="muted diff-note" role="status">{blocker}</p>}
          {diff.hunks.length ? <DiffHunks file={file} hunks={diff.hunks} header={diff.snapshot} controls={blocker ? undefined : controls} />
            // A symlink, a mode-only change or an empty file: shown without the header, nothing to select.
            : body ? <pre className="file-diff-patch">{body}</pre>
            : <p className="muted diff-note">No content change.</p>}
        </>
      )}
    </>
  );
}

/** What a commit (`source`, in words) changed in one file. Mounted with the file as its `key`: it reads that diff once. */
export function CommitFileDiff({ path, commitId, source, file, actions, onBack }: { path: string; commitId: string; source: string; file: ChangedFile; actions?: ReactNode; onBack?: () => void }) {
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<FileDiff>("get_commit_file_diff", { path, commitId: file.commit ?? commitId, file }).then(setDiff, (failure) => setError(String(failure)));
  }, []);
  return (
    <div className="file-diff-view" aria-label="File diff">
      <header className="file-diff-heading">
        {onBack && <button id="diff-back" className="button button-secondary" onClick={onBack}>Back to history</button>}
        <div>
          <h2 title={file.path}>{file.path}</h2>
          <span>{source} {commitId.slice(0, 7)}{file.original && ` · ${origin(file)}`}</span>
        </div>
        {actions}
      </header>
      {error ? <p className="error-message" role="alert">{error}</p>
        : diff ? <FileDiffContent file={{ repository: path, path: file.path, pathBytes: file.path_bytes }} diff={diff} />
        : <p className="muted" role="status">Loading diff…</p>}
    </div>
  );
}
