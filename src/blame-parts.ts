// The blame of a file (issue #64), as `blame_file` gives it, and the parts in which the page renders it.

export type BlameCommit = { id: string; author: string; /** In seconds. */ date: number; subject: string };
export type Blame = {
  commits: BlameCommit[];
  /** Consecutive lines of one commit, by its place in `commits`; `null`: not committed yet. */
  runs: Array<{ commit: number | null; lines: string[] }>;
  binary: boolean;
  /** What the file on disk looked like. */
  stamp: string | null;
};
/** Consecutive lines of one commit: `count` of them from the line `from`, counted from 0. */
export type BlameBlock = { commit: BlameCommit | null; from: number; count: number };

/** Where a line of `before` is in `after`: as far as it was from the nearest line, below else above, that both hold only once. */
export function linesMoved(before: Blame | undefined, after: Blame): (line: number) => number {
  const linesOf = (blame?: Blame) => blame?.runs.flatMap(({ lines }) => lines) ?? [];
  const once = (lines: string[]) => {
    const places = new Map<string, number>();
    lines.forEach((text, place) => places.set(text, places.has(text) ? -1 : place));
    return places;
  };
  const lines = linesOf(before), was = once(lines), is = once(linesOf(after));
  return (line) => {
    const places = [...lines.keys()];
    const near = [...places.slice(line), ...places.slice(0, line).reverse()].find((at) => was.get(lines[at]) === at && (is.get(lines[at]) ?? -1) >= 0);
    return near === undefined ? line : is.get(lines[near])! + line - near;
  };
}

/** Cuts a blame in parts of `size` lines. The lines of a commit that go on in the next part make another block there. */
export function blameParts({ commits, runs }: Blame, size: number): BlameBlock[][] {
  const parts: BlameBlock[][] = [];
  let from = 0;
  for (const { commit, lines } of runs) {
    for (const end = from + lines.length; from < end;) {
      const part = Math.floor(from / size);
      const count = Math.min(end, (part + 1) * size) - from;
      (parts[part] ??= []).push({ commit: commit === null ? null : commits[commit], from, count });
      from += count;
    }
  }
  return parts;
}
