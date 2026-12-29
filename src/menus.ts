// Issue #73: what the menus offer, in the order of the Kotlin app. An entry has the words of the button that does the same, calls
// the same function and is blocked for the same reason.
import { type Branch, type BranchAction, type Commit, type Head, ACTION_LABELS, actionBlocker, branchActions, commitBlocker, hasConfig } from "./branches.ts";
import { type StatusEntry, type StatusGroup, fileDiscards, stageBlocker } from "./diff-selection.ts";
import type { IconName } from "./icons";

/** What a choice does, given the control that the focus is on again. */
export type Run = (opener: HTMLElement) => void;
/** `blocked`: it shows, but cannot be chosen now; the reason, or `true` while GitMiro is busy. `icon`: that of the Kotlin app, which
 * has none for some of them. */
export type MenuItem = { label: string; icon?: IconName; run: Run; danger?: boolean; blocked?: string | boolean | null };
/** A line goes between the groups. What does not apply is left out. */
export type MenuGroups = Array<Array<MenuItem | false | null | undefined>>;

const ACTION_ICONS: Partial<Record<BranchAction, IconName>> = {
  checkout: "start", track: "start", detach: "start", create: "branch", rename: "edit",
  delete: "delete", "delete-remote": "delete", revert: "revert", reset: "undo",
};

/** `fetching`: why what a fetch excludes cannot start, while one runs. */
type Busy = { busy: boolean; fetching?: string };

export function branchMenu(branch: Branch, head: Head, { busy, fetching, onAction, onPush, onCopy }: Busy & {
  onAction: (action: BranchAction, opener: HTMLElement) => void;
  /** Sends the current branch to this one. */
  onPush: Run;
  onCopy: Run;
}): MenuGroups {
  const offered = branchActions(branch);
  const entry = (action: BranchAction, danger = false) => {
    const blocker = actionBlocker(action, branch, head);
    // What makes no sense on the current branch is absent rather than blocked.
    return offered.includes(action) && !(branch.current && blocker) && {
      label: `${ACTION_LABELS[action]}…`,
      icon: ACTION_ICONS[action],
      danger,
      blocked: blocker ?? (busy || (action === "pull" && fetching)),
      run: (opener: HTMLElement) => onAction(action, opener),
    };
  };
  return [
    [entry("checkout"), entry("track"), entry("create"), entry("merge"), entry("rebase")],
    [
      offered.includes("pull") && { label: "Push current to it…", blocked: head.state === "attached" ? busy || fetching : "No branch is checked out.", run: onPush },
      entry("pull"),
    ],
    [entry("rename"), entry("upstream"), hasConfig(branch) && entry("unupstream")],
    [entry("delete-remote", true), entry("delete", true)],
    [{ label: "Copy branch name", icon: "copy", run: onCopy }],
  ];
}

/** `shown`: what has a button next to the menu. `onAmend`: only for the last commit, when nothing else is to commit. */
export function commitMenu(commit: Commit, head: Head, { busy, fetching, shown = [], onAmend, onAction, onTag, onCopy }: Busy & {
  shown?: BranchAction[];
  onAmend?: Run;
  onAction: (action: BranchAction, opener: HTMLElement) => void;
  onTag: Run;
  onCopy: Run;
}): MenuGroups {
  const entry = (action: BranchAction, danger = false) => !shown.includes(action) && ({
    label: `${ACTION_LABELS[action]}…`,
    icon: ACTION_ICONS[action],
    danger,
    blocked: commitBlocker(action, commit, head) ?? busy,
    run: (opener: HTMLElement) => onAction(action, opener),
  });
  return [
    [onAmend && { label: "Show status to amend this commit", icon: "edit", run: onAmend }],
    [entry("detach"), entry("create"), { label: "New tag…", icon: "tag", blocked: busy || fetching, run: onTag }],
    [(head.state === "unborn" || head.id !== commit.id) && entry("interactive-rebase"), entry("revert"), entry("cherry-pick"), entry("reset", true)],
    [{ label: "Copy hash", icon: "copy", run: onCopy }],
  ];
}

/** `absolute`: as the system writes them, else as Git does, from the root of the repository. */
export const copyPaths = (several: boolean, onCopy: (absolute: boolean) => void): MenuItem[] => [
  { label: several ? "Copy paths" : "Copy path", icon: "copy", run: () => onCopy(true) },
  { label: several ? "Copy relative paths" : "Copy relative path", icon: "copy_all", run: () => onCopy(false) },
];

/** `onBlame`, `onHistory`: absent when Git has nothing to say of the file. */
type FileRuns = { onBlame?: Run; onHistory?: Run; onReveal: Run; onCopy: (absolute: boolean) => void };
const history = ({ onBlame, onHistory }: FileRuns): MenuGroups[number] => [
  onBlame && { label: "Blame file", icon: "blame", run: onBlame },
  onHistory && { label: "File history", icon: "history", run: onHistory },
];
const reveal = ({ onReveal }: FileRuns): MenuItem => ({ label: "Show in file explorer", icon: "folder_open", run: onReveal });

/** A file that a commit changed. */
export const commitFileMenu = (on: FileRuns): MenuGroups => [[...history(on), reveal(on)], copyPaths(false, on.onCopy)];

/** A file of the local changes. */
export function fileMenu(entry: StatusEntry, group: StatusGroup, { busy, discardBlocked, onChange, onKeep, onDiscard, ...on }: FileRuns & {
  busy: boolean;
  discardBlocked?: string;
  /** Stages or unstages it. */
  onChange: Run;
  onKeep: (side: "current" | "incoming", opener: HTMLElement) => void;
  onDiscard: (action: StatusGroup | "delete") => void;
}): MenuGroups {
  const staged = group === "staged";
  const conflict = entry.kind === "conflicting";
  const discards = fileDiscards(group, entry);
  const discard = (label: string, icon: IconName, action: StatusGroup | "delete") => discards.includes(action)
    && { label, icon, danger: true, blocked: discardBlocked ?? busy, run: () => onDiscard(action) };
  return [
    [staged ? { label: "Unstage file", icon: "remove_done", blocked: busy, run: onChange }
      : { label: conflict ? "Stage resolution" : "Stage file", icon: "done", blocked: stageBlocker(entry) ?? busy, run: onChange }],
    conflict ? (["current", "incoming"] as const).map((side) => ({
      label: `Resolve conflict: keep ${side}…`,
      icon: "merge",
      blocked: busy,
      run: (opener) => onKeep(side, opener),
    })) : [],
    [discard("Discard file changes…", "undo", group), ...history(on), discard("Delete file…", "delete", "delete"), reveal(on)],
    copyPaths(false, on.onCopy),
  ];
}

/** The path of a file in the repository at `root`, as the system writes it: Git writes "/", on Windows too. */
export function systemPath(root: string, path: string) {
  const whole = `${root.replace(/\/$/, "")}/${path}`;
  return /^([a-z]:|\/)\//i.test(root) ? whole.replace(/\//g, "\\") : whole;
}
