// What the diff view lays out (issue #63): the two versions side by side, the lines between the hunks, and the choices that
// are kept from one file to the next.
import { useSyncExternalStore } from "react";
import { type DiffLine, type Hunk, numberLines } from "./diff-selection.ts";

export type DiffLayout = { split: boolean; whole: boolean };
const LAYOUT_KEY = "gitmiro.diffLayout";

export function readLayout(): DiffLayout {
  try {
    const kept = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Partial<DiffLayout> | null;
    return { split: kept?.split === true, whole: kept?.whole === true };
  } catch {
    return { split: false, whole: false };
  }
}

export function keepLayout(layout: DiffLayout) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Storage is full or refused: the choice lasts as long as the page.
  }
}

let layout: DiffLayout | undefined;
const views = new Set<() => void>();
const follow = (view: () => void) => {
  views.add(view);
  return () => { views.delete(view); };
};

export const currentLayout = () => (layout ??= readLayout());
/** The choices of the user, the same ones for every diff on the page. */
export const useLayout = () => useSyncExternalStore(follow, currentLayout);

export function changeLayout(choice: Partial<DiffLayout>) {
  layout = { ...currentLayout(), ...choice };
  keepLayout(layout);
  views.forEach((view) => view());
}

/** The blobs of the two versions, from the header of the diff; `null` for a version that does not exist. */
export function versionIds(header: string | null): { old: string | null; new: string | null } {
  const [, ...ids] = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(header ?? "") ?? [];
  const [before = null, after = null] = ids.map((id) => (/^0+$/.test(id) ? null : id));
  return { old: before, new: after };
}

/** The lines of a hunk side by side, by index: a context line is on both sides; in a run of changes the removed lines are
 * on the left, the added ones on the right, and the shorter side ends with blanks. */
export function sideBySide(lines: DiffLine[]): Array<[number | null, number | null]> {
  const rows: Array<[number | null, number | null]> = [];
  let removed: number[] = [];
  let added: number[] = [];
  const endRun = () => {
    for (let row = 0; row < Math.max(removed.length, added.length); row++) rows.push([removed[row] ?? null, added[row] ?? null]);
    removed = [];
    added = [];
  };
  lines.forEach(({ kind }, index) => {
    if (kind === "removed") removed.push(index);
    else if (kind === "added") added.push(index);
    else {
      endRun();
      rows.push([index, index]);
    }
  });
  endRun();
  return rows;
}

/** The lines of the file that the hunks leave out: those before each hunk, then those after the last one, as hunks without
 * a change. `text` is the old version: outside the hunks, both are the same. */
export function unchangedLines(hunks: Hunk[], text: string): Hunk[] {
  const texts = text.split("\n");
  const unfinished = texts[texts.length - 1] !== "";
  if (!unfinished) texts.pop();
  let old = 1; // the next line of each version
  let current = 1;
  const upTo = (end: number): Hunk => {
    const lines = texts.slice(old - 1, end - 1).map((text, index): DiffLine =>
      ({ kind: "context", text, no_newline: unfinished && old + index === texts.length }));
    return { old_start: old, new_start: current, lines };
  };
  const between = hunks.map((hunk) => {
    const numbers = numberLines(hunk);
    const first = numbers.find((line) => line.old !== null)?.old;
    // A hunk without a line of the old version names the line it comes after.
    const lines = upTo(first ?? hunk.old_start + 1);
    const count = (side: "old" | "new") => numbers.filter((line) => line[side] !== null).length;
    old += lines.lines.length + count("old");
    current += lines.lines.length + count("new");
    return lines;
  });
  return [...between, upTo(texts.length + 1)];
}

/** How many digits the highest line number of a hunk has. */
export function digits({ old_start, new_start, lines }: Hunk) {
  const count = (without: DiffLine["kind"]) => lines.filter(({ kind }) => kind !== without).length;
  return String(Math.max(old_start + count("added"), new_start + count("removed")) - 1).length;
}

/** Cuts unchanged lines in parts of `size` lines at most, always at the same lines of the old version: a change elsewhere
 * in the file leaves the other parts as they are. */
export function parts({ old_start, new_start, lines }: Hunk, size: number): Hunk[] {
  const cut: Hunk[] = [];
  for (let from = 0, to; from < lines.length; from = to) {
    to = from + size - ((old_start + from - 1) % size);
    cut.push({ old_start: old_start + from, new_start: new_start + from, lines: lines.slice(from, to) });
  }
  return cut;
}
