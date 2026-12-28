// Issue #69: what the page says of the submodules that `submodules.rs` lists, and what it can ask for them.
import { shortId } from "./branches.ts";
import { type StatusEntry, samePathBytes } from "./diff-selection.ts";

export type Submodule = {
  path: string;
  path_bytes: number[];
  /** What `.gitmodules` says of it, if anything. */
  name: string | null;
  url: string | null;
  /** The commit that the repository records; none in a conflict. */
  commit: string | null;
  initialized: boolean;
};
/** What goes away with a submodule and is nowhere else, as Rust read it. */
export type Losses = { files: string[]; commits: number; stashes: number };
export type SubmoduleAction =
  | { add: { url: string; folder: string } }
  | { update: { path: number[] } }
  | { sync: { path: number[] } }
  | { delete: { path: number[]; losses: Losses } };

/** What the list says after the name of a submodule, and what it means. */
export const STATES = {
  conflict: "Its commit is in conflict: choose a side in the unstaged changes.",
  "not in .gitmodules": "'.gitmodules' does not describe it: Git cannot download it.",
  "not initialized": "Its files are not here: initialize it to download them.",
  "other commit": "It is not at the recorded commit: stage it to record the new one, or update it to go back.",
  changed: "It has changes of its own: open it to commit them.",
};
export type SubmoduleState = keyof typeof STATES;
/** The letter that the Kotlin app shows after the name, that of what JGit calls missing, uninitialized, initialized or checked out
 * at another revision. It does not know the conflicts. */
export const LETTERS: Record<SubmoduleState, string> = { conflict: "C", "not in .gitmodules": "M", "not initialized": "U", "other commit": "R", changed: "I" };

/** `changes` are the unstaged ones of the repository. */
export function submoduleStates({ path_bytes, name, commit, initialized }: Submodule, changes: StatusEntry[]) {
  const change = changes.find((entry) => entry.submodule && samePathBytes(entry.path_bytes, path_bytes));
  const states: Record<SubmoduleState, boolean> = {
    conflict: commit === null,
    "not in .gitmodules": name === null,
    "not initialized": !initialized,
    "other commit": !!change?.other_commit,
    changed: !!change?.changed_inside,
  };
  return (Object.keys(states) as SubmoduleState[]).filter((state) => states[state]);
}

/** What a submodule is, in the tooltip of its row. */
export const submoduleText = ({ path, url, commit }: Submodule, states: SubmoduleState[]) => [
  path,
  // What Git shows: `.gitmodules` can ask it to ignore the changes of a submodule.
  ...states.length ? states.map((state) => STATES[state]) : ["Git shows no change in it."],
  url && `URL ${url}`,
  commit && `Recorded commit ${shortId(commit)}`,
].filter(Boolean).join("\n");

/** Those that are not here and that Git can download. */
export const missing = (submodules: Submodule[]) =>
  submodules.filter(({ initialized, url, commit }) => !initialized && url !== null && commit !== null);

const count = (number: number, one: string, several = `${one}s`) => number > 0 && `${number} ${number === 1 ? one : several}`;

/** What a deletion loses for good, or null. */
export function lossesText({ files, commits, stashes }: Losses) {
  const lost = [
    count(files.length, "changed or new file"),
    count(commits, "commit that no remote branch has", "commits that no remote branch has"),
    count(stashes, "stash", "stashes"),
  ].filter(Boolean);
  return lost.length ? lost.join(", ") : null;
}

/** The diff of a submodule in words: Git writes it as one line, `Subproject commit <id>`, that changes. */
export function submoduleChange(patch: string) {
  const before = patch.match(/^-Subproject commit ([0-9a-f]{7})/m);
  const after = patch.match(/^\+Subproject commit ([0-9a-f]{7})[0-9a-f]*(-dirty)?/m);
  if (!before && !after) return "Submodule change";
  if (!before) return `Submodule added, at commit ${after![1]}`;
  if (!after) return `Submodule deleted; it was at commit ${before[1]}`;
  if (before[1] === after[1]) return "The submodule has changes of its own: they are committed there, then its new commit is staged here.";
  return `The submodule goes from commit ${before[1]} to ${after[1]}${after[2] ? ". It also has changes of its own, which are not recorded here." : ""}`;
}
