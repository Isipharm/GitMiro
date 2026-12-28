// GM-80: block choices and the result preview of a conflicting file. Display only: Rust rebuilds the bytes it writes
// from the index stages and these choices (docs/gm80-conflict-resolution.md).

export type ConflictChunk =
  | { kind: "common"; lines: string[] }
  | { kind: "conflict"; current: string[]; incoming: string[] };
export type ConflictBlock = Extract<ConflictChunk, { kind: "conflict" }>;
export type ReadyBlocks = {
  status: "ready";
  token: string;
  /** Lines keep their line ending; the last line of a side may have none. */
  chunks: ConflictChunk[];
  newline: "\n" | "\r\n";
  edit_blocker: string | null;
};
export type ConflictBlocks = ReadyBlocks | { status: "unsupported"; reason: string };

/** Kept lines of each side, by index in file order. Both empty is "keep neither"; an undecided block is `null`. */
export type BlockChoice = { current: number[]; incoming: number[]; incoming_first: boolean };
export type Choices = Array<BlockChoice | null>;
export type Resolution = { kind: "blocks"; choices: Choices } | { kind: "text"; text: string };
export type WholeChoice = "current" | "incoming" | "current-incoming" | "incoming-current" | "neither";
export type Side = "current" | "incoming";
export const SIDES = ["current", "incoming"] as const;
export const OTHER_SIDE: Record<Side, Side> = { current: "incoming", incoming: "current" };

export const WHOLE_CHOICES: Array<[WholeChoice, string]> = [
  ["current", "Current"],
  ["incoming", "Incoming"],
  ["current-incoming", "Current then incoming"],
  ["incoming-current", "Incoming then current"],
  ["neither", "Neither"],
];

export function blocksOf(chunks: ConflictChunk[]): ConflictBlock[] {
  return chunks.filter((chunk): chunk is ConflictBlock => chunk.kind === "conflict");
}

const every = (lines: string[]) => lines.map((_, index) => index);

export function wholeChoice(block: ConflictBlock, which: WholeChoice): BlockChoice {
  const current = which === "incoming" || which === "neither" ? [] : every(block.current);
  const incoming = which === "current" || which === "neither" ? [] : every(block.incoming);
  return { current, incoming, incoming_first: which === "incoming-current" };
}

/** Whether two choices write the same lines in the same order. */
export function sameResult(left: BlockChoice | null, right: BlockChoice | null) {
  if (!left || !right) return left === right;
  const order = (choice: BlockChoice) => choice.incoming_first
    ? [...choice.incoming.map((line) => `i${line}`), ...choice.current.map((line) => `c${line}`)]
    : [...choice.current.map((line) => `c${line}`), ...choice.incoming.map((line) => `i${line}`)];
  return order(left).join() === order(right).join();
}

/** What a block's choice amounts to, for its label. */
export function choiceLabel(block: ConflictBlock, choice: BlockChoice | null) {
  if (!choice) return "Undecided";
  const whole = WHOLE_CHOICES.find(([which]) => sameResult(choice, wholeChoice(block, which)));
  if (whole?.[0] === "neither") return "Neither (both sides removed)";
  return whole?.[1] ?? "Selected lines";
}

/** Keeps these lines of a side, the other side staying as it is. A side that starts being kept goes after the other one, as in
 * Kotlin; without any line left the block is undecided again, never "neither", which only its own item decides. */
function keepLines(choice: BlockChoice | null, side: Side, lines: number[]): BlockChoice | null {
  const base = choice ?? { current: [], incoming: [], incoming_first: false };
  const others = base[OTHER_SIDE[side]].length > 0;
  if (!lines.length && !others) return null;
  return { ...base, [side]: lines, incoming_first: base[side].length ? base.incoming_first : (side === "current") === others };
}

/** Keeps or drops one line. */
export function toggleLine(choice: BlockChoice | null, side: Side, index: number): BlockChoice | null {
  const lines = choice?.[side] ?? [];
  return keepLines(choice, side, lines.includes(index) ? lines.filter((line) => line !== index) : [...lines, index].sort((a, b) => a - b));
}

/** How much of a side is kept. `null`: it has no line and the other one is kept, which tells nothing of it. */
export function sideState(block: ConflictBlock, choice: BlockChoice | null, side: Side): "all" | "some" | "none" | null {
  const kept = choice?.[side].length ?? 0;
  if (kept) return kept < block[side].length ? "some" : "all";
  if (block[side].length || !choice) return "none";
  return choice[OTHER_SIDE[side]].length ? null : "all";
}

/** Keeps a whole side, or drops it once it is kept whole. */
export function toggleSide(block: ConflictBlock, choice: BlockChoice | null, side: Side): BlockChoice | null {
  const all = sideState(block, choice, side) === "all";
  // To keep a side that has no line is to leave out the lines of the other one.
  if (!block[side].length) return all ? null : wholeChoice(block, "neither");
  return keepLines(choice, side, all ? [] : every(block[side]));
}

/** The same for all the blocks at once. */
export function fileState(blocks: ConflictBlock[], choices: Choices, side: Side): "all" | "some" | "none" {
  const states = blocks.map((block, index) => sideState(block, choices[index], side)).filter((state) => state !== null);
  if (states.length && states.every((state) => state === "all")) return "all";
  return states.some((state) => state !== "none") ? "some" : "none";
}

export function toggleFile(blocks: ConflictBlock[], choices: Choices, side: Side): Choices {
  const all = fileState(blocks, choices, side) === "all";
  const next = blocks.map((block, index) => {
    const state = sideState(block, choices[index], side);
    return state === null || (state === "all") !== all ? choices[index] : toggleSide(block, choices[index], side);
  });
  // The side has no line anywhere, and the other one is kept.
  return next.some((choice, index) => choice !== choices[index]) ? next : blocks.map((block) => wholeChoice(block, side));
}

/** The part of a line that the one at the same place on the other side does not have, from one character to another. `null` for a
 * line that has nothing else, or nothing of its own. */
export function changedPart(line: string, other: string | undefined): [number, number] | null {
  if (other === undefined || line === other) return null;
  const most = Math.min(line.length, other.length);
  let start = 0, end = 0;
  while (start < most && line[start] === other[start]) start++;
  while (end < most - start && line[line.length - 1 - end] === other[other.length - 1 - end]) end++;
  // Never one half of a character that takes two.
  if (/[\uD800-\uDBFF]$/.test(line.slice(0, start))) start--;
  if (/^[\uDC00-\uDFFF]/.test(line.slice(line.length - end))) end--;
  return start < line.length - end && (line.slice(0, start) + line.slice(line.length - end)).trim() ? [start, line.length - end] : null;
}

export type ResultLine = { text: string; block: number | null } | { undecided: number };

/** The lines of the result, in order: common lines (`block: null`), kept block lines, and a placeholder per
 * undecided block. */
export function resultLines(chunks: ConflictChunk[], choices: Choices): ResultLine[] {
  const lines: ResultLine[] = [];
  let block = 0;
  for (const chunk of chunks) {
    if (chunk.kind === "common") {
      lines.push(...chunk.lines.map((text) => ({ text, block: null })));
      continue;
    }
    const index = block++;
    const choice = choices[index];
    if (!choice) {
      lines.push({ undecided: index });
      continue;
    }
    const current = choice.current.map((line) => chunk.current[line]);
    const incoming = choice.incoming.map((line) => chunk.incoming[line]);
    const kept = choice.incoming_first ? [...incoming, ...current] : [...current, ...incoming];
    lines.push(...kept.map((text) => ({ text, block: index })));
  }
  return lines;
}

/** The result as text, `null` while a block is undecided. As in Rust, a line without a line ending (the end of a
 * side) gets `newline` when another line follows it. */
export function resultText(chunks: ConflictChunk[], choices: Choices, newline: string): string | null {
  const lines = resultLines(chunks, choices);
  if (lines.some((line) => "undecided" in line)) return null;
  return lines
    .map((line, index) => {
      const { text } = line as { text: string };
      return index < lines.length - 1 && !text.endsWith("\n") ? text + newline : text;
    })
    .join("");
}

/** Text for the edit box: a text area only holds `\n` line breaks; Rust puts the file's line ending back. */
export function editableText(text: string) {
  return text.replace(/\r\n/g, "\n");
}

/** The first line (1-based) that is a conflict marker as Git writes them (7 or more `<`, `|` or `>`, then a space or
 * the end of the line), as Rust checks it. A `=======` line alone is text. */
export function markerLine(text: string): number | null {
  const index = text.split("\n").findIndex((line) => /^(?:<{7,}|\|{7,}|>{7,})(?:[ \t]|\r?$)/.test(line));
  return index < 0 ? null : index + 1;
}

/** A line without its line ending, for display. */
export function lineBody(line: string) {
  return line.replace(/\r?\n$/, "");
}

/** Choices and edits kept per file while the user looks elsewhere; choices only apply to identical blocks. */
export type ConflictDraft = { chunks: string; choices: Choices; edited: string | null };

export function restoreDraft(draft: ConflictDraft | undefined, chunks: ConflictChunk[]) {
  const signature = JSON.stringify(chunks);
  return {
    choices: draft?.chunks === signature ? draft.choices : blocksOf(chunks).map(() => null),
    edited: draft?.edited ?? null,
  };
}
