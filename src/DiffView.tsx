// The diff of one file: a status file, whose lines can be staged, unstaged or discarded, or a file of a commit, only read.
import { invoke } from "@tauri-apps/api/core";
import { type CSSProperties, type MouseEvent, type ReactNode, Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { changedParts, markChanged } from "./changed-parts";
import { type ChangedFile, origin } from "./CommitDetails";
import { changeLayout, currentLayout, digits, parts, sideBySide, unchangedLines, useLayout, versionIds } from "./diff-layout";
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
import { Icon } from "./icons";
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
  /** Opens the menu of a changed line, whose only entry runs `discard`. */
  onMenu: (event: MouseEvent, discard: () => void) => void;
};

/** Under the diff, as long as lines are selected: nothing moves when it comes. */
function DiffToolbar({ group, keys, busy, unstagesAll, onClear, onApply, onDiscard, discardBlocked }: LineControls) {
  const verb = group === "unstaged" ? "Stage" : "Unstage";
  const selection = toSelection(keys);
  const noun = keys.size === 1 ? "1 line" : `${keys.size} lines`;
  // A staged new file is diffed against /dev/null: always one hunk.
  const allSelected = unstagesAll(selection);
  return (
    <div className="diff-toolbar" hidden={!keys.size}>
      <button
        className="button button-primary"
        type="button"
        disabled={busy || allSelected}
        onClick={() => onApply(selection, noun)}
      >
        {verb} selected lines ({keys.size})
      </button>
      {onDiscard && (
        <button className="button button-danger" type="button" disabled={busy || !!discardBlocked} title={discardBlocked} onClick={() => onDiscard(selection, noun)}>
          Discard…
        </button>
      )}
      <button className="button button-secondary" type="button" disabled={busy} onClick={onClear}>
        Clear selection
      </button>
      {allSelected && <p className="muted" role="status">Use Unstage file to remove a new file from the index.</p>}
    </div>
  );
}

const CHOICES = [
  { key: "split", label: "Layout", options: ["Unified", "Split"] },
  { key: "whole", label: "Lines shown", options: ["Changes only", "Whole file"] },
] as const;

/** The ways to show the diff that is under them. */
function LayoutChoices() {
  const layout = useLayout();
  const id = useId(); // two diffs can be on the page, one over the other
  return CHOICES.map(({ key, label, options }) => (
    <div className="diff-choice" role="radiogroup" aria-label={label} key={key}>
      {options.map((option, index) => (
        <label key={option}>
          <input
            type="radio"
            name={`${id}${key}`}
            checked={layout[key] === (index === 1)}
            onChange={({ currentTarget }) => keepInPlace(currentTarget.closest(".file-diff-view")!.querySelector(".diff-hunks"), () => changeLayout({ [key]: index === 1 }))}
          />
          {option}
        </label>
      ))}
    </div>
  ));
}

/** A new or a deleted file has a single version, which its diff shows whole. */
const isSingle = (header: string | null) => /^(new|deleted) file mode /m.test(header ?? "");

type Version = { id: string; text?: string; error?: string };
const readVersion = (path: string, id: string): Promise<Version> =>
  invoke<string>("get_file_text", { path, id }).then((text) => ({ id, text }), (error) => ({ id, error: String(error) }));
/** The version that came with the last diff. */
let ahead: Version | null = null;

/** The diff that `command` reads, with the whole file when it is asked for: both show at once (issue #129). */
export async function readDiff(command: string, args: { path: string } & Record<string, unknown>) {
  const diff = await invoke<FileDiff>(command, args);
  const id = currentLayout().whole && diff.hunks.length && !isSingle(diff.snapshot) ? versionIds(diff.snapshot).old : null;
  if (id) ahead = await readVersion(args.path, id);
  return diff;
}

/** Above the diff of the file `path`, once there is one: `source` says in words which one it is, `origin` where the file comes
 * from, and `children` are what can be done with it. */
export function DiffHeader({ path, source, origin, diff, onBack, children }: { path: string; source: string; origin?: string; diff: FileDiff | null; onBack?: () => void; children?: ReactNode }) {
  const name = path.lastIndexOf("/", path.length - 2) + 1; // a nested repository ends with a slash
  const count = (kind: "added" | "removed") => diff!.hunks.reduce((sum, { lines }) => sum + lines.filter((line) => line.kind === kind).length, 0);
  return (
    <header className="file-diff-heading">
      {onBack && <button id="diff-back" className="button" type="button" onClick={onBack}><Icon name="arrow_back" size={15} />Back to log</button>}
      <div>
        <h2 title={path}><small>{path.slice(0, name)}</small><b>{path.slice(name)}</b></h2>
        <span className="visually-hidden">{source}</span>
        {origin && <span className="muted">{origin}</span>}
        {!!diff?.hunks.length && <><code className="diff-count-added">+{count("added")}</code><code className="diff-count-removed">-{count("removed")}</code></>}
      </div>
      <div className="diff-tools">
        {!!diff?.hunks.length && !isSingle(diff.snapshot) && <LayoutChoices />}
        {children}
      </div>
    </header>
  );
}

export function CloseButton({ id, name, onClick }: { id?: string; name: string; onClick: () => void }) {
  return <button id={id} className="file-close" type="button" onClick={onClick}><Icon name="close" size={24} /><span className="visually-hidden">{name}</span></button>;
}

/** Above the blame or the versions of the file `path`: `children` say more about them, and the button `id` closes them. */
export function FileHeading({ path, id, close, onClose, children }: { path: string; id: string; close: string; onClose: () => void; children: ReactNode }) {
  return (
    <header className="file-heading">
      <div>
        <h2 title={path}>{path}</h2>
        {children}
      </div>
      <CloseButton id={id} name={close} onClick={onClose} />
    </header>
  );
}

/** The lines of a hunk, in one column or with a version on each side. With `controls`, added and removed lines carry a
 * native checkbox, and the whole line is its label. */
function Lines({ hunk, hunkIndex = 0, path, split, controls }: { hunk: Hunk; hunkIndex?: number; path: string; split: boolean; controls?: LineControls }) {
  const numbers = useMemo(() => numberLines(hunk), [hunk]);
  const tokens = useMemo(() => {
    const changed = changedParts(hunk.lines);
    return highlight(hunk, path).map((line, index) => (changed[index] ? markChanged(line, changed[index]) : line));
  }, [hunk, path]);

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
      <label
        className={`diff-line diff-${kind}${checked ? " diff-line-selected" : ""}`}
        onContextMenu={(event) => {
          if (!controls.onDiscard) return;
          event.currentTarget.querySelector("input")!.focus({ preventScroll: true });
          controls.onMenu(event, () => controls.onDiscard!(toSelection(new Set([key])), "1 line"));
        }}
      >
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

/** How many lines of a long file are rendered together. */
export const PART = 200;

/** `count` lines, rendered by `children`. They only hold their place until they come near the view, with the height that a
 * line has when it does not wrap: a long file opens as fast as a short one. `shown`: they are in the view from the start. */
export function LinesNearView({ count, height = 26, shown = false, children }: { count: number; height?: number; shown?: boolean; children: () => ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(shown);
  useEffect(() => {
    if (!place.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setNear(true);
      observer.disconnect();
    }, { root: place.current!.closest(".diff-hunks"), rootMargin: "1000px 0px" });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);
  return near ? children() : <div ref={place} style={{ height: count * height }} />;
}

const UnchangedLines = memo(function UnchangedLines({ hunk, path, split, shown }: { hunk: Hunk; path: string; split: boolean; shown: boolean }) {
  return <LinesNearView count={hunk.lines.length} shown={shown}>{() => <Lines hunk={hunk} path={path} split={split} />}</LinesNearView>;
});

/** Runs `update`, which changes what stands above the hunk being read, and leaves that hunk where it was, or at the top of
 * the view when it was further down. Of the hunks in the view, it is the one with the focus, else the first one. */
function keepInPlace(view: HTMLElement | null, update: () => void) {
  const { top = 0, bottom = 0 } = view?.getBoundingClientRect() ?? {};
  const hunks = [...(view?.querySelectorAll(".diff-hunk") ?? [])].filter((hunk) => hunk.getBoundingClientRect().bottom > top);
  const hunk = hunks.find((hunk) => hunk.contains(document.activeElement) && hunk.getBoundingClientRect().top < bottom) ?? hunks[0];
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
  const layout = useLayout();
  const single = isSingle(header);
  const split = layout.split && !single;
  const wholeId = layout.whole && !single ? versionIds(header).old : null;
  const [old, setOld] = useState<Version | null>(null);
  // Before the page is drawn: one that is already there shows with the hunks.
  useLayoutEffect(() => {
    if (!wholeId) return;
    let gone = false;
    void (async () => {
      const version = await (ahead?.id === wholeId ? ahead : readVersion(file.repository, wholeId));
      if (!gone) keepInPlace(view.current, () => setOld(version));
    })();
    return () => { gone = true; };
  }, [wholeId]);
  // Until the version it wants is there, the one before holds its place.
  const whole = wholeId ? old : null;
  const unchanged = useMemo(
    () => (whole?.text === undefined ? [] : unchangedLines(hunks, whole.text).map((lines) => parts(lines, PART))),
    [hunks, whole?.text],
  );
  // The view opens on the first hunk: what is less than a screen away from it shows at once.
  const first = hunks[0]?.old_start;
  const shown = ({ old_start, lines }: Hunk) => old_start < first + 100 && old_start + lines.length > first - 100;
  // Known by their place in the old version, what did not change stays as it is on the page, and in view.
  const around = (index: number) => (unchanged[index] ?? []).map((part) => (
    <UnchangedLines hunk={part} path={file.path} split={split} shown={shown(part)} key={part.old_start} />
  ));

  // The width of the numbers: that of each hunk, or of the whole file, whose text is in one column.
  const width = (hunk: Hunk) => ({ "--digits": digits(hunk) }) as CSSProperties;
  const end = unchanged[hunks.length];

  return (
    <>
      {wholeId && old?.id !== wholeId && <p className="diff-loading" role="status">Loading the whole file…</p>}
      {whole?.error && <p className="muted diff-note" role="status">{whole.error}: only its changes are shown.</p>}
      <div
        className={`diff-hunks${split ? " diff-split" : ""}`}
        data-group={controls?.group}
        style={end && width(end[end.length - 1] ?? hunks[hunks.length - 1])}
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
              <section className="diff-hunk" aria-label={`Hunk ${position}, ${range}`} style={end ? undefined : width(hunk)} key={`hunk ${hunk.old_start}`}>
                <header className="diff-hunk-header">
                  <code>{range}</code>
                  {controls?.onDiscard && (
                    <button
                      className="button button-danger"
                      type="button"
                      aria-label={`Discard hunk ${position}`}
                      title={controls.discardBlocked}
                      disabled={controls.busy || !!controls.discardBlocked}
                      onClick={() => controls.onDiscard?.(wholeHunk(hunks, hunkIndex), `hunk ${hunkIndex + 1}`)}
                    >
                      Discard hunk
                    </button>
                  )}
                  {controls && !single && ( // the only hunk of a new file is the file: it has its button in the header
                    <button
                      className={`button diff-hunk-action${controls.group === "staged" ? " button-danger" : ""}`}
                      type="button"
                      aria-label={`${verb} hunk ${position}`}
                      disabled={controls.busy}
                      onClick={() => controls.onApply(wholeHunk(hunks, hunkIndex), `hunk ${hunkIndex + 1}`)}
                    >
                      {verb} hunk
                    </button>
                  )}
                </header>
                <Lines hunk={hunk} hunkIndex={hunkIndex} path={file.path} split={split} controls={controls} />
              </section>,
            ];
          }), ...around(hunks.length)]}
          <GitHeader text={header} />
        </div>
      </div>
      {controls && <DiffToolbar {...controls} />}
    </>
  );
}

/** What Git says of the versions: their ids, and the modes, which can be all that changed. */
function GitHeader({ text }: { text: string | null }) {
  return text && (
    <details className="file-diff-header">
      <summary>Git diff header</summary>
      <pre>{text}</pre>
    </details>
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
      {!image && <p className="muted late" role="status">{downloads ? "Downloading the image…" : "Loading the image…"}</p>}
      {image?.error && <p className="muted" role="status">{image.error}</p>}
      {image?.elsewhere && (
        <>
          {!image.error && <p className="muted" role="status">Git LFS has not downloaded this version.</p>}
          <button className="button button-secondary" type="button" aria-label={`Download the ${title.toLowerCase()} version`} onClick={() => setDownloads(downloads + 1)}>Download</button>
        </>
      )}
      {image?.url && (
        <>
          <button className={image.error ? "button" : "diff-image"} type="button" aria-label={`Open the ${title.toLowerCase()} version in another application`} title="Open in another application" onClick={() => void open()}>
            {image.error ? "Open in another application" : (
              <img
                src={image.url}
                alt={`${title} version of ${file.path}`}
                onError={() => setImage({ ...image, error: "This version cannot be shown: it is damaged, or not an image." })}
              />
            )}
          </button>
          {opened && <p className="muted" role="status">{opened}</p>}
        </>
      )}
    </figure>
  );
}

// The content of a diff other than a conflict. `blocker` says why the lines of a status diff have no controls; a commit's
// diff, which is only read, has neither. `openSubmodule`: the button that does it, when it can be done.
export function FileDiffContent({ file, diff, blocker, controls, openSubmodule }: { file: DiffFile; diff: FileDiff; blocker?: string | null; controls?: LineControls; openSubmodule?: ReactNode }) {
  const versions = versionIds(diff.snapshot);
  const body = diff.patch?.slice(diff.snapshot?.length ?? 0) ?? ""; // the patch without its header
  return (
    <>
      {diff.kind === "binary" && (
        <>
          <p className="muted visually-hidden" role="status">Binary file preview is not available.</p>
          <div className="diff-images" title="Binary file preview is not available.">
            {versions.old && <figure><figcaption>Old</figcaption><Icon name="binary" size={400} /></figure>}
            {versions.new && <figure><figcaption>New</figcaption><Icon name="binary" size={400} /></figure>}
          </div>
        </>
      )}
      {diff.kind === "image" && (
        <div className="diff-images">
          {versions.old && <ImageVersion key={`old ${versions.old}`} file={file} title="Old" id={versions.old} />}
          {versions.new && <ImageVersion key={`new ${versions.new}`} file={file} title="New" id={file.onDisk ? null : versions.new} />}
        </div>
      )}
      {diff.kind === "tooLarge" && <p className="muted diff-note" role="status">This diff exceeds the 512 KiB preview limit.</p>}
      {diff.kind === "submodule" && (
        <div className="diff-submodule">
          <h3>Submodule {file.path}</h3>
          {[...body.matchAll(/^([-+])Subproject commit ([0-9a-f]+)/gm)].map(([, sign, id]) => <p key={sign}><b>{sign === "-" ? "Old" : "New"} ID: </b>{id}</p>)}
          <p className="muted" role="status">{submoduleChange(body)}</p>
          {openSubmodule}
        </div>
      )}
      {diff.kind === "text" && (
        <>
          {blocker && <p className="visually-hidden" role="status">{blocker}</p>}
          {diff.hunks.length ? <DiffHunks file={file} hunks={diff.hunks} header={diff.snapshot} controls={blocker ? undefined : controls} /> : (
            // A symlink, a mode-only change or an empty file: nothing to select.
            <>
              {body ? <pre className="file-diff-patch">{body}</pre> : <p className="muted diff-note">No content change.</p>}
              <GitHeader text={diff.snapshot} />
            </>
          )}
        </>
      )}
    </>
  );
}

export const readCommitFile = (path: string, commitId: string, file: ChangedFile) => readDiff("get_commit_file_diff", { path, commitId: file.commit ?? commitId, file });

/** What a commit (`source`, in words) changed in one file: `read` is the answer of `readCommitFile`. */
export function CommitFileDiff({ path, commitId, source, file, read, openSubmodule, onBack, inert }: { path: string; commitId: string; source: string; file: ChangedFile; read: { value?: FileDiff; error?: string }; openSubmodule?: ReactNode; onBack?: () => void; inert?: boolean }) {
  return (
    <div className="file-diff-view" aria-label="File diff" inert={inert}>
      <DiffHeader path={file.path} source={`${source} ${commitId.slice(0, 7)}`} origin={origin(file) ?? undefined} diff={read.value ?? null} onBack={onBack} />
      {read.error && <p className="error-message diff-note" role="alert">{read.error}</p>}
      {read.value && <FileDiffContent file={{ repository: path, path: file.path, pathBytes: file.path_bytes }} diff={read.value} openSubmodule={openSubmodule} />}
    </div>
  );
}
