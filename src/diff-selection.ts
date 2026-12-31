// Pure helpers of the interactive diff (GM-75): line numbers, selections sent to `apply_diff_selection`, and where the
// diff goes after the index changed. The page only sends a snapshot and line indices, never patch text (GM-60).
// And the selection of several files to stage or unstage (issue #54).

export type StatusGroup = "staged" | "unstaged";
export type StatusEntry = {
  path: string;
  path_bytes: number[];
  kind: "added" | "modified" | "removed" | "conflicting";
  submodule: boolean;
  /** For a submodule: it is at another commit than the recorded one, or its own files changed. */
  other_commit: boolean;
  changed_inside: boolean;
};

/** A conflict is settled on its own, a nested repository (final slash) is none of our business. */
export const isPlainChange = ({ kind, path }: StatusEntry) => kind !== "conflicting" && !path.endsWith("/");
/** Unstaged changes of a submodule are in its folder, which nothing here touches. */
export const isDiscardable = (group: StatusGroup, entry: StatusEntry) => isPlainChange(entry) && (group === "staged" || !entry.submodule);
/** What the user can give up of one file: its changes in this list, then the file itself. */
export function fileDiscards(group: StatusGroup, entry: StatusEntry) {
  const discards: Array<StatusGroup | "delete"> = [];
  if (!isDiscardable(group, entry)) return discards;
  if (group === "staged" || entry.kind !== "added") discards.push(group);
  if (group === "unstaged" && entry.kind !== "removed") discards.push("delete");
  return discards;
}
/** Staging a submodule records its commit: there is nothing to stage while it is the same. */
export const stageBlocker = ({ kind, other_commit, changed_inside }: StatusEntry) =>
  kind === "modified" && changed_inside && !other_commit ? "Commit its changes in the submodule first" : undefined;

export type DiffLine = { kind: "context" | "added" | "removed"; text: string; no_newline: boolean };
export type Hunk = { old_start: number; new_start: number; lines: DiffLine[] };
export type HunkSelection = { hunk: number; lines: number[] };
/** Selected `hunk:line` keys, valid only for the diff whose header is `snapshot`. */
export type LineSelection = { snapshot: string | null; keys: ReadonlySet<string> };
/** Files selected in one of the two lists, by `fileKey`, in the order they were: a Shift range starts at the last one. */
export type FileSelection = { group: StatusGroup; keys: ReadonlySet<string> };

export function samePathBytes(left: number[], right: number[]) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export function fileKey(pathBytes: number[]) {
  return pathBytes.join("-");
}

const compareBytes = (left: number[], right: number[]) => {
  const at = left.findIndex((byte, index) => byte !== right[index]);
  return at < 0 ? left.length - right.length : left[at] - (right[at] ?? -1);
};

/** What both lists say of one file: null when it is again what the last commit has. */
function both(staged: StatusEntry["kind"], unstaged: StatusEntry["kind"]) {
  if (staged === "added") return unstaged === "removed" ? null : staged;
  return staged === "removed" ? "modified" : unstaged;
}

/** `status` with `files` gone to the list `to`, as far as the page can tell: it is shown until Git has done it. What only Git
 * knows stays in place: a conflict, and a submodule with changes of its own. */
export function movedTo<T extends Record<StatusGroup, StatusEntry[]>>(status: T, files: StatusEntry[], to: StatusGroup): T {
  const from = to === "staged" ? "unstaged" : "staged";
  const going = new Set(files.filter((file) => isPlainChange(file) && !file.changed_inside).map(({ path_bytes }) => fileKey(path_bytes)));
  const there = new Map(status[to].map((entry) => [fileKey(entry.path_bytes), entry]));
  const left = status[from].filter((entry) => {
    const key = fileKey(entry.path_bytes);
    if (!going.has(key)) return true;
    const other = there.get(key);
    const kind = !other ? entry.kind : to === "staged" ? both(other.kind, entry.kind) : both(entry.kind, other.kind);
    if (kind) there.set(key, { ...entry, kind });
    else there.delete(key);
    return false;
  });
  // In the order of Git.
  return { ...status, [from]: left, [to]: [...there.values()].sort((one, other) => compareBytes(one.path_bytes, other.path_bytes)) };
}

/** After a Ctrl click on the file `key`, which adds or removes it, or a Shift click (`range`), which adds the files from
 * the last one selected to it. `selectable` lists the files that can be selected in `group`, `shown` those that have a
 * row, in order: the others stay selected if they are. */
export function selectFile(selection: FileSelection | null, group: StatusGroup, selectable: string[], key: string, range: boolean, shown: string[]): FileSelection | null {
  const rows = new Map(shown.map((shownKey, index) => [shownKey, index]));
  const clicked = rows.get(key);
  if (clicked === undefined) return selection;
  const allowed = new Set(selectable);
  const kept = selection?.group === group ? [...selection.keys].filter((candidate) => allowed.has(candidate)) : []; // one list at a time
  const keys = new Set(kept);
  if (range) {
    const from = kept.reduce((last, candidate) => rows.get(candidate) ?? last, clicked);
    shown.slice(Math.min(from, clicked), Math.max(from, clicked) + 1).forEach((candidate) => keys.add(candidate));
  } else if (!keys.delete(key)) keys.add(key);
  return { group, keys };
}

export function lineKey(hunk: number, line: number) {
  return `${hunk}:${line}`;
}

/** Old and new line numbers of each line, counted from the hunk starts; `null` on the side a line is not on. */
export function numberLines(hunk: Hunk) {
  let oldLine = hunk.old_start;
  let newLine = hunk.new_start;
  return hunk.lines.map(({ kind }) => ({
    old: kind === "added" ? null : oldLine++,
    new: kind === "removed" ? null : newLine++,
  }));
}

/** The hunk range as Git prints it, `@@ -old,count +new,count @@`. */
export function hunkRange(hunk: Hunk) {
  const count = (skip: DiffLine["kind"]) => hunk.lines.filter(({ kind }) => kind !== skip).length;
  return `@@ -${hunk.old_start},${count("added")} +${hunk.new_start},${count("removed")} @@`;
}

/** A whole hunk: every added and removed line, never a context line. */
export function wholeHunk(hunks: Hunk[], hunk: number): HunkSelection[] {
  const lines = hunks[hunk].lines.flatMap(({ kind }, index) => (kind === "context" ? [] : [index]));
  return [{ hunk, lines }];
}

/** The keys selected on the diff whose header is `snapshot`; a selection made on another diff is dropped. */
export function selectedKeys(selection: LineSelection, snapshot: string | null | undefined): ReadonlySet<string> {
  return snapshot && selection.snapshot === snapshot ? selection.keys : new Set();
}

export function toggleLine(selection: LineSelection, snapshot: string, key: string): LineSelection {
  const keys = new Set(selectedKeys(selection, snapshot));
  if (!keys.delete(key)) keys.add(key);
  return { snapshot, keys };
}

/** Selected keys as the IPC selection, by hunk then line order. */
export function toSelection(keys: Iterable<string>): HunkSelection[] {
  const byHunk = new Map<number, number[]>();
  for (const key of keys) {
    const [hunk, line] = key.split(":").map(Number);
    byHunk.set(hunk, [...(byHunk.get(hunk) ?? []), line]);
  }
  return [...byHunk]
    .sort(([left], [right]) => left - right)
    .map(([hunk, lines]) => ({ hunk, lines: lines.sort((left, right) => left - right) }));
}

/** Why lines of this text diff cannot be selected, or `null` when they can. The backend refuses the rest. */
export function selectionBlocker(diff: { hunks: Hunk[]; snapshot: string | null }) {
  if (!diff.snapshot || !diff.hunks.length) return "Line selection is not available for this change; stage or unstage the whole file.";
  if (/^deleted file mode /m.test(diff.snapshot)) return "A deleted file can only be staged or unstaged as a whole file.";
  return null;
}

/** Whether `selection` would unstage every line of a staged new file, which Rust refuses (it would leave an empty
 * blob, not a removal): only the whole-file Unstage removes it. */
export function unstagesAllOfNewFile(diff: { hunks: Hunk[]; snapshot: string | null }, group: StatusGroup, selection: HunkSelection[]) {
  return group === "staged" && /^new file mode /m.test(diff.snapshot ?? "")
    && selection.reduce((count, { lines }) => count + lines.length, 0)
      === diff.hunks.reduce((count, { lines }) => count + lines.length, 0);
}

/** Whether a re-read diff can keep the shown one (and its line selection): same snapshot and same hunk count, since
 * the hunks also depend on the `filter` attribute, which can change while the blobs stay the same. */
export function keepsShownDiff(shown: { hunks: Hunk[]; snapshot: string | null } | null, next: { hunks: Hunk[]; snapshot: string | null }) {
  return !!shown?.snapshot && shown.snapshot === next.snapshot && shown.hunks.length === next.hunks.length;
}

/** The group whose diff to show after the index changed: the same one while it still lists the file, else the other. */
export function diffGroupAfterChange(
  status: Record<StatusGroup, Array<{ path_bytes: number[] }>>,
  pathBytes: number[],
  group: StatusGroup,
): StatusGroup | null {
  const other: StatusGroup = group === "staged" ? "unstaged" : "staged";
  return [group, other].find((candidate) =>
    status[candidate].some((entry) => samePathBytes(entry.path_bytes, pathBytes))) ?? null;
}
