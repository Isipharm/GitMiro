// What changed inside the lines of a diff (issue #114). As in the original app, the lines that go and those that come in their
// place are compared as one text, and what is common by chance does not count. Here by words: an end of line holds the lines
// together, and a long change costs little.
import type { DiffLine } from "./diff-selection.ts";
import type { Token } from "./syntax.ts";

/** Where a part of a text starts and ends. */
type Part = [number, number];
/** A text that both sides have: where it is in each one, and its length. `line`: an end of line is in it. */
type Same = { old: number; now: number; size: number; line?: boolean };

const WORDS = /\n|[^\S\n]+|[\p{L}\p{M}\p{N}_]+|[^]/gu;
// ponytail: compares each word with each other one, so about 50 lines with 50 others at most; an algorithm in O(ND) for more.
const LIMIT = 1_000_000;

function sameTexts(before: string[], after: string[]): Same[] {
  // How many words the ends of both texts share, from each place in them.
  const width = after.length + 1, shared = new Uint16Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      shared[i * width + j] = before[i] === after[j] ? shared[(i + 1) * width + j + 1] + 1
        : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
    }
  }
  const same: Same[] = [];
  let old = 0, now = 0;
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (before[i] === after[j]) {
      const word = before[i++], last = same[same.length - 1];
      j++;
      if (last && last.old + last.size === old && last.now + last.size === now) {
        last.size += word.length;
        last.line ||= word === "\n";
      } else same.push({ old, now, size: word.length, line: word === "\n" });
      old += word.length;
      now += word.length;
    } else if (shared[(i + 1) * width + j] >= shared[i * width + j + 1]) old += before[i++].length;
    else now += after[j++].length;
  }
  return same;
}

/** What changed between two texts, in each one. */
function changes(old: string, now: string): [Part[], Part[]] | null {
  const before = old.match(WORDS) ?? [], after = now.match(WORDS) ?? [];
  if (before.length * after.length > LIMIT) return null;
  const same = [{ old: 0, now: 0, size: 0, line: true }, ...sameTexts(before, after), { old: old.length, now: now.length, size: 0, line: true }];
  // A few letters between two longer changes are the same by chance.
  for (let at = 1; at < same.length - 1;) {
    const { size, line } = same[at];
    const change = (from: Same, to: Same) => Math.max(to.old - from.old, to.now - from.now) - from.size;
    if (line || size > change(same[at - 1], same[at]) || size > change(same[at], same[at + 1])) at++;
    else {
      same.splice(at, 1);
      at = Math.max(at - 1, 1);
    }
  }
  // The lines that come or go have their own indentation, not that of the line that follows them.
  same.slice(1).forEach((to, index) => {
    const from = same[index], [text, side, other] = to.old === from.old + from.size ? [now, "now", "old"] as const : [old, "old", "now"] as const;
    const start = from[side] + from.size, end = to[side], indent = end - text.lastIndexOf("\n", end - 1) - 1;
    if (to[other] !== from[other] + from.size || indent > Math.min(end - start, from.size) || text.slice(start - indent, start) !== text.slice(end - indent, end)) return;
    from.size -= indent;
    to.old -= indent;
    to.now -= indent;
    to.size += indent;
  });
  const parts: [Part[], Part[]] = [[], []];
  same.slice(1).forEach((to, index) => {
    const from = same[index], start = [from.old + from.size, from.now + from.size];
    // A word that got longer keeps its start or its end.
    const [was, is] = [[...old.slice(start[0], to.old)], [...now.slice(start[1], to.now)]], most = Math.min(was.length, is.length);
    let head = 0, tail = 0;
    while (head < most && was[head] === is[head]) head++;
    while (tail < most - head && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail++;
    [was, is].forEach((text, side) => {
      const at = start[side] + text.slice(0, head).join("").length, size = text.slice(head, text.length - tail).join("").length;
      if (size) parts[side].push([at, at + size]);
    });
  });
  return parts;
}

/** The parts that changed in the lines of a hunk, by line; none in one that is new, or gone, as a whole. */
export function changedParts(lines: DiffLine[]): Part[][] {
  const found: Part[][] = [];
  let run: [number[], number[]] = [[], []]; // the lines that go, then those that come
  const endRun = () => {
    const [old, now] = run.map((indexes) => indexes.map((index) => `${lines[index].text}\n`).join(""));
    const parts = old && now && changes(old, now);
    if (parts) run.forEach((indexes, side) => {
      let start = 0;
      for (const index of indexes) {
        const end = start + lines[index].text.length;
        const inside = parts[side].map(([from, to]): Part => [Math.max(from, start) - start, Math.min(to, end) - start]).filter(([from, to]) => from < to);
        if (inside.length && inside[0][1] - inside[0][0] < end - start) found[index] = inside;
        start = end + 1;
      }
    });
    run = [[], []];
  };
  lines.forEach(({ kind }, index) => {
    if (kind === "context") endRun();
    else run[kind === "removed" ? 0 : 1].push(index);
  });
  endRun();
  return found;
}

/** The tokens of a line once its changed parts are tokens of their own, without a color of the language. */
export function markChanged(tokens: Token[], parts: Part[]): Token[] {
  const text = tokens.map(({ text }) => text).join(""), marked: Token[] = [];
  const keep = (from: number, to: number) => {
    let start = 0;
    for (const { text, kind } of tokens) {
      const part = text.slice(Math.max(from - start, 0), Math.max(to - start, 0));
      if (part) marked.push({ text: part, kind });
      start += text.length;
    }
  };
  let at = 0;
  for (const [from, to] of parts) {
    keep(at, from);
    marked.push({ text: text.slice(from, to), kind: "changed" });
    at = to;
  }
  keep(at, text.length);
  return marked;
}
