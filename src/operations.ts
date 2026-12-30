// GM-111: the page side of the operation in progress (GM-109, docs/gm109-operation-detection.md) and of its Continue,
// Skip and Abort (GM-110, docs/gm110-operation-actions.md), which start at the click (issue #130). The types mirror `operation.rs`
// and `recovery.rs`. Rust alone decides what is available, refused, lost or done; this file only puts words on what it returned.
import { type GitReference, shortId } from "./branches.ts";

export type CommitRef = { id: string; subject: string | null };
export type Step = { number: number; total: number };
export type RebaseStop = "conflict" | "edit" | "uncommitted" | "other";
/** How far a rebase is, in commits. `commits`: those around where it is, after the `first` ones; `stopped`: at the one that follows
 * those that are `done`, not between two of them. */
export type Progress = {
  total: number;
  done: number;
  stopped: boolean;
  first: number;
  commits: { command: string; id: string | null; subject: string | null }[];
};
export type Rebase = {
  backend: "merge" | "apply";
  branch: string | null;
  onto: CommitRef;
  orig_head: string;
  step: Step | null;
  progress: Progress | null;
  command: string | null;
  current: CommitRef | null;
  stop: RebaseStop;
  head_moved: boolean | null;
  message: string | null;
  autostash: boolean;
  update_refs: boolean;
  merge_step: boolean;
};
export type PickState = {
  current: CommitRef | null;
  message: string | null;
  sequence: boolean;
  remaining: number | null;
  stopped_after_commit: boolean;
  no_commit: boolean | null;
};
export type Operation =
  | { kind: "none" }
  | { kind: "conflicts_only" }
  | { kind: "merge"; heads: CommitRef[]; message: string | null; autostash: boolean }
  | ({ kind: "rebase" } & Rebase)
  | ({ kind: "cherry_pick" } & PickState)
  | ({ kind: "revert" } & PickState)
  | { kind: "am"; step: Step | null }
  | { kind: "bisect" }
  | { kind: "ambiguous"; reason: string }
  | { kind: "unknown"; reason: string };
export type Notice = "ambiguous" | "unknown" | "conflicts_only" | "am" | "bisect" | "rebase_merge_step" | "no_commit";
export type ConflictCode = "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU";
export type IndexStage = { mode: string; id: string };
export type Conflict = {
  path: string;
  path_bytes: number[];
  code: ConflictCode;
  stage1: IndexStage | null;
  stage2: IndexStage | null;
  stage3: IndexStage | null;
};
export type OperationState = Operation & {
  markers: string[];
  bisect: boolean;
  index_locked: boolean;
  conflicts: Conflict[];
  notice_only: Notice | null;
};

export type Action = "continue" | "skip" | "abort";
export type RefusalCode =
  | "no_operation" | "ambiguous" | "unknown" | "conflicts_only" | "am" | "bisect" | "rebase_merge_step"
  | "no_commit_sequence" | "not_offered" | "index_locked" | "unresolved_conflicts" | "nothing_to_continue"
  | "manual_commit_in_sequence" | "head_moved_since_sequence" | "exec_pending"
  | "todo_not_analyzable" | "unstaged_changes" | "staged_changes_at_stop" | "edit_head_moved_with_staged_changes"
  | "staged_and_modified" | "directory_collision" | "unverifiable" | "stale" | "would_lose" | "invalid_message" | "git_not_started";
/** `losses`, for `would_lose`: the paths of what the action loses once they are sent back as accepted. */
export type Refusal = { code: RefusalCode; message: string; losses: string[] };
export type Detail =
  | { kind: "new_conflict" | "advanced_partially" | "signature_failed" | "commit_became_empty" | "timeout"
      | "no_expected_effect" | "message_written" | "git_refused" }
  | { kind: "hook_rejected"; hook: string }
  | { kind: "autostash_kept"; stash: string | null; conflicts: boolean }
  | { kind: "readback_failed" | "not_put_back"; message: string };
export type OutcomeSummary = { head: string | null; head_ref: string | null; stash: string | null; operation: OperationState };
export type Differences = { head: boolean; head_ref: boolean; refs: string[]; operation_files: boolean; index: boolean; worktree: boolean };
export type Outcome = {
  kind: "completed" | "stopped" | "refused" | "failed_partway" | "unknown";
  action: Action;
  details: Detail[];
  refusal: Refusal | null;
  command: string | null;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  before: OutcomeSummary | null;
  after: OutcomeSummary | null;
  differences: Differences | null;
};

/** In the order of the buttons. */
export const ACTIONS: Action[] = ["abort", "skip", "continue"];
export const ACTION_LABEL: Record<Action, string> = { continue: "Continue", skip: "Skip", abort: "Abort" };

const NAMES: Partial<Record<Operation["kind"], string>> = {
  merge: "merge", rebase: "rebase", cherry_pick: "cherry-pick", revert: "revert", am: "git am session", bisect: "bisect",
};
/** The operation as it is named inside a sentence. */
export const operationName = (operation: Operation) => NAMES[operation.kind] ?? "operation";
/** One that GitMiro continues and aborts: the page makes room for what is left to do. */
export const isStopped = ({ kind }: Operation) => kind === "merge" || kind === "rebase" || kind === "cherry_pick" || kind === "revert";
/** What the button of an action says, as the original app. */
export const actionLabel = (action: Action, operation: Operation) => action === "skip" ? "Skip this commit"
  : action === "continue" && operation.kind === "rebase" ? "Continue" : `${ACTION_LABEL[action]} ${operationName(operation)}`;
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
export const branchName = (refname: string) => refname.replace(/^refs\/heads\//, "");

export function operationTitle(state: OperationState): string {
  switch (state.kind) {
    case "none": return "No operation in progress";
    case "conflicts_only": return "Conflicts without an operation";
    case "ambiguous": return "Multiple Git operations detected";
    case "unknown": return "Operation that cannot be identified";
    default: return `${capitalized(operationName(state))} in progress`;
  }
}

/** Whose version each side of a conflict is: a branch when its name is known, else a commit, else nothing. */
export type SideNames = { current: string | null; incoming: string | null };

/** `branch` is the one checked out. Git keeps neither the branch that a rebase goes onto (one of the `references` may be there)
 * nor, but in its message, the one that is merged. */
export function sideNames(state: OperationState, branch: string, references: GitReference[] = []): SideNames {
  const commit = (ref: CommitRef | null | undefined) => ref ? shortId(ref.id) : null;
  switch (state.kind) {
    case "merge": {
      const merged = state.message?.match(/^Merge (?:remote-tracking )?branch '([^']+)'/)?.[1];
      return { current: branch, incoming: merged ?? (state.heads.length === 1 ? commit(state.heads[0]) : null) };
    }
    case "rebase": {
      const at = (kind: GitReference["kind"]) => references.find((reference) => reference.kind === kind && reference.id === state.onto.id)?.name;
      return { current: at("local") ?? at("remote") ?? commit(state.onto), incoming: state.branch ? branchName(state.branch) : "detached HEAD" };
    }
    case "cherry_pick": return { current: branch, incoming: commit(state.current) };
    case "revert": return { current: branch, incoming: state.current && `before ${commit(state.current)}` };
    default: return { current: null, incoming: null };
  }
}

/** What is going on, and with what, as the original app says it. */
export function operationHeading(state: OperationState, { current, incoming }: SideNames): string {
  if (state.kind === "rebase") return `Rebasing ${incoming} onto ${current}`;
  return state.kind === "merge" && incoming ? `Merging ${incoming} into ${current}` : operationTitle(state);
}

/** The step Git recorded; nothing is computed when it recorded none. */
export function progressText(state: OperationState): string | null {
  if ((state.kind === "rebase" || state.kind === "am") && state.step) return `Step ${state.step.number} of ${state.step.total}`;
  if ((state.kind === "cherry_pick" || state.kind === "revert") && state.sequence && state.remaining !== null) {
    return state.stopped_after_commit ? `${plural(state.remaining, "commit")} left` : `${plural(state.remaining, "commit")} left, this one included`;
  }
  return null;
}

export const conflictCount = (state: OperationState) => plural(state.conflicts.length, "conflict");

/** The commit that a rebase is at. Git's own steps are also the other commands of its list. */
const rebaseStep = ({ progress, step }: Rebase): Step | null => progress ? { number: progress.done + Number(progress.stopped), total: progress.total } : step;

/** What becomes of the commit at this place of a rebase, and how the page says it. */
export function replayed({ done, stopped, first, commits }: Progress, index: number): { state: "done" | "current" | "waiting"; text: string } {
  const place = first + index;
  const state = place < done ? "done" : stopped && place === done ? "current" : "waiting";
  const { command } = commits[index];
  const text = { done: "Applied", current: "Stopped here, waiting for you", waiting: "Waiting" }[state];
  return { state, text: command === "pick" ? text : `${text} (${command})` };
}

/** The commits the operation is about at this stop (several for an octopus merge). */
export function stoppedCommits(state: OperationState): CommitRef[] {
  if (state.kind === "merge") return state.heads;
  if ((state.kind === "rebase" || state.kind === "cherry_pick" || state.kind === "revert") && state.current) return [state.current];
  return [];
}

// The banner's instruction: one sentence, the main thing to do. Git's own terms (markers, options) go to its details.
const NOTICES: Record<Notice, string> = {
  ambiguous: "Git left traces of more than one operation, so GitMiro cannot tell which one to resume. Finish it in a terminal.",
  unknown: "GitMiro cannot read this operation's state. Check it in a terminal.",
  conflicts_only: "No operation to continue or abort (a stash pop can leave this). Resolve and stage the files.",
  am: "GitMiro does not handle git am. Finish it in a terminal.",
  bisect: "GitMiro does not handle a bisect. Finish it in a terminal.",
  rebase_merge_step: "The rebase stopped on a merge commit (rebase -r), which GitMiro does not handle. Finish it in a terminal.",
  no_commit: "This sequence was started with --no-commit, which GitMiro does not handle. Finish it in a terminal.",
};

/** Git writes REBASE_HEAD when a rebase step stops on conflicts; it stays once they are resolved. */
const stoppedOnConflicts = (state: OperationState) =>
  state.kind === "rebase" && (state.stop === "conflict" || (state.stop === "other" && state.current !== null && state.markers.includes("REBASE_HEAD")));
/** The conflicts are what this stop is about, also once they are resolved. */
export const isAboutConflicts = (state: OperationState) => isStopped(state) && (state.kind !== "rebase" || state.conflicts.length > 0 || stoppedOnConflicts(state));

/** What the user has to do now, from the facts Rust detected. `staged` and `unstaged`: how many changes there are of files that
 * Git follows, the conflicts left out. */
export function stopText(state: OperationState, { staged, unstaged }: { staged: number; unstaged: number }): string {
  if (state.notice_only) return NOTICES[state.notice_only] ?? "GitMiro offers no action for this state.";
  const count = state.conflicts.length;
  if (count) {
    const progress = progressText(state);
    const at = state.kind === "rebase" ? rebaseStep(state) : null;
    const step = at ? `Commit ${at.number} of ${at.total} stopped on a conflict. ` : progress ? `${progress}. ` : "";
    const files = count === 1 ? "1 file still has conflicts. Resolve it" : `${count} files still have conflicts. Resolve them`;
    return `${step}${files}, then continue the ${operationName(state)}.`;
  }
  switch (state.kind) {
    case "rebase":
      if (state.stop === "edit") {
        return state.head_moved ? "Stopped to edit this commit. HEAD has moved since: GitMiro cannot amend it." : "Stopped to edit this commit. Amend it if needed, then continue.";
      }
      if (state.stop === "uncommitted") return "This step is applied but not committed: it is empty, or a hook or the signature failed.";
      if (!stoppedOnConflicts(state)) return "Stopped between two steps (a break, a failed command or a failed step).";
      if (unstaged) return "Some changes aren't staged. Stage them, then continue the rebase.";
      if (!staged) return "Nothing left to commit for this commit. Skip it to go on with the rebase.";
      break;
    case "cherry_pick":
    case "revert":
      if (state.stopped_after_commit) return "This step was committed by hand. The sequence waits for its next step.";
  }
  return `All conflicts are resolved. Continue the ${operationName(state)}.`;
}

/** Under the files in conflict: what comes once they are resolved. Nothing when GitMiro cannot continue. */
export function nextText(state: OperationState, offered: Action[], staged: number, unstaged: number): string | null {
  if (!offered.includes("continue")) return null;
  const at = state.kind === "rebase" ? rebaseStep(state) : null;
  const goesOn = state.kind === "rebase" ? at?.number !== at?.total || !at
    : (state.kind === "cherry_pick" || state.kind === "revert") && state.sequence && state.remaining !== 1;
  const next = `Continue ${goesOn ? "replays the next commit" : "finishes the operation"}.`;
  if (state.conflicts.length) return `Fixing the conflict stages the file. Then ${next}`;
  if (unstaged) return "Some changes aren't staged yet. Stage them to include them in the commit.";
  // With nothing left for this commit, the banner says to skip it.
  return state.kind === "rebase" && !staged ? null : `Everything is staged. ${next}`;
}

/** `available`: Rust offers it. `waiting`: offered, but not before the conflicts are resolved. `inapplicable`: Git has
 * nothing to do for it here. `refused`: it exists, and GitMiro refuses it because its effect is not safe or not known. */
export type Availability = { action: Action; state: "available" | "waiting" | "inapplicable" | "refused"; reason: string | null };

/** What the banner shows for each action. `offered` (`RepositoryStatus.operation_actions`) alone decides whether a
 * button can work; the rest is the wording of its absence. A merge has no Skip at all: it is left out. */
export function availability(state: OperationState, offered: Action[]): Availability[] {
  if (state.notice_only || state.kind === "none") return [];
  return ACTIONS.flatMap((action): Availability[] => {
    if (offered.includes(action)) {
      return [action === "continue" && state.conflicts.length
        ? { action, state: "waiting", reason: `${conflictCount(state)} left to resolve and stage.` }
        : { action, state: "available", reason: null }];
    }
    if (state.kind === "merge" && action === "skip") return [];
    if ((state.kind === "cherry_pick" || state.kind === "revert") && state.stopped_after_commit) {
      return [action === "skip"
        ? { action, state: "inapplicable", reason: "this step was committed by hand, so Git has nothing to skip." }
        : { action, state: "refused", reason: "a commit was made by hand inside the sequence, so Git would not move HEAD back." }];
    }
    return [{ action, state: "refused", reason: "its effect at this stop is not established. Use a terminal." }];
  });
}

/** What the commit panel offers. `commit`: as usual. `amend`: only an amend, at an identified edit stop. `operation`: no
 * commit; `note` says what to use instead. */
export type Composer = { mode: "commit" | "amend" | "operation"; note: string | null };

export function composer(state: OperationState, offered: Action[]): Composer {
  switch (state.kind) {
    case "none":
    case "bisect":
      return { mode: "commit", note: null };
    case "conflicts_only":
      // Git refuses a commit while unmerged entries remain; the draft stays the user's.
      return { mode: "commit", note: state.conflicts.length ? "Commit unavailable until every conflict is resolved and staged." : null };
    case "rebase":
      if (!state.notice_only && state.stop === "edit") {
        return state.head_moved === false
          ? { mode: "amend", note: "The rebase stopped here to edit this commit: it can only be amended." }
          : { mode: "operation", note: "Commit unavailable: HEAD moved since the rebase stopped, so GitMiro cannot tell which commit an amend would replace." };
      }
      return { mode: "operation", note: "Commit unavailable during rebase." };
    case "merge":
    case "cherry_pick":
    case "revert":
      return offered.includes("continue")
        ? { mode: "operation", note: null }
        : { mode: "operation", note: `Commit unavailable: GitMiro cannot finish this ${operationName(state)}. Finish it in a terminal.` };
    default:
      return { mode: "operation", note: "Commit unavailable until this operation is finished in a terminal." };
  }
}

const CONFLICTS: Record<ConflictCode, string> = {
  DD: "deleted on both sides",
  AU: "added on the current side only",
  UD: "changed on the current side, deleted on the incoming side",
  UA: "added on the incoming side only",
  DU: "deleted on the current side, changed on the incoming side",
  AA: "added on both sides",
  UU: "changed on both sides",
};
export const conflictText = (conflict: Conflict) => CONFLICTS[conflict.code] ?? conflict.code;

/** What Current (index stage 2) and Incoming (stage 3) hold: it depends on the operation, never on local or remote. */
export function sidesText(state: OperationState): string {
  const commit = (ref: CommitRef | null) => ref ? ` ${shortId(ref.id)}` : "";
  switch (state.kind) {
    case "merge": return `Current is HEAD, incoming is the merged commit${state.heads.length === 1 ? commit(state.heads[0]) : ""}.`;
    case "rebase": return `Current is the base ${shortId(state.onto.id)} with the commits already replayed, incoming is the commit being replayed${commit(state.current)}.`;
    case "cherry_pick": return `Current is HEAD, incoming is the picked commit${commit(state.current)}.`;
    case "revert": return `Current is HEAD, incoming is the version before the reverted commit${commit(state.current)}.`;
    default: return "Current is index stage 2, incoming is stage 3. GitMiro cannot tell which commits they come from.";
  }
}

/** Changes when the operation started, ended or moved to another step: HEAD, history and branches must be read again.
 * Resolving a file does not change it. */
export function operationKey(state: OperationState): string {
  switch (state.kind) {
    case "merge": return JSON.stringify([state.kind, state.heads]);
    case "rebase": return JSON.stringify([state.kind, state.orig_head, state.onto, state.step, state.current, state.head_moved]);
    case "cherry_pick":
    case "revert": return JSON.stringify([state.kind, state.current, state.remaining, state.stopped_after_commit]);
    default: return JSON.stringify([state.kind]);
  }
}

/** The message of the commit that Continue makes, without the comments that Git adds under it; null when it makes none. A rebase
 * keeps the one of the commit that it replays. */
export function commitMessageOf(state: OperationState, offered: Action[]): string | null {
  if (!offered.includes("continue") || !(state.kind === "merge" || state.kind === "rebase" || state.kind === "cherry_pick" || state.kind === "revert")) return null;
  if (state.kind === "rebase" ? !stoppedOnConflicts(state) : state.kind !== "merge" && state.stopped_after_commit) return null;
  const message = state.message ?? "";
  // One that GitMiro wrote has no comment: its lines that start with `#` are the user's (issue #94).
  return message.endsWith("\n\n\n") ? message : message.replace(/\n+(#[^\n]*\n?)+$/, "");
}

/** What an action says while it runs. */
export const runningText = (action: Action, state: OperationState) =>
  `${{ continue: "Continuing", skip: "Skipping this step of", abort: "Aborting" }[action]} the ${operationName(state)}…`;

// --- Result ----------------------------------------------------------------------------------------------------------

export type ResultView = {
  tone: "done" | "stopped" | "failed";
  title: string;
  lines: string[];
  /** Git's own text, for display only. */
  output: string | null;
  /** The title says it all: the banner shows what is next, if anything. */
  brief: boolean;
};

/** Hooks can print anything: credentials inside a URL are masked before Git's text is shown. */
export const maskUrls = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@");

function detailText(detail: Detail): string | null {
  switch (detail.kind) {
    case "new_conflict": return "There are conflicts to resolve.";
    case "advanced_partially": return "Some steps were done before it stopped.";
    case "hook_rejected": return `The ${detail.hook} hook failed.`;
    case "signature_failed": return "The commit could not be signed.";
    case "commit_became_empty": return "This commit has nothing left to change: skip it, or stage something for it.";
    case "autostash_kept": return `Your local changes (autostash) could not be applied again${detail.conflicts ? " without conflicts" : ""}. Git kept them in the stash${detail.stash ? ` as ${shortId(detail.stash)}` : ""}.`;
    case "timeout": return "Git was stopped before it finished, or could not be followed to its end.";
    case "no_expected_effect": return "Git reported success, but the repository is not in the state this action leads to.";
    case "readback_failed": return `The repository could not be read afterwards: ${detail.message}.`;
    case "not_put_back": return `${detail.message}.`;
    case "message_written": return "Your message was saved as the message of the operation.";
    case "git_refused": return null; // said by the title
    default: return `Unknown detail (${(detail as { kind: string }).kind}).`;
  }
}

function changesText({ head, head_ref, refs, operation_files, index, worktree }: Differences): string {
  const changed = [
    head || head_ref ? "HEAD" : null,
    refs.length ? `refs (${refs.slice(0, 5).map(branchName).join(", ")}${refs.length > 5 ? "…" : ""})` : null,
    index ? "the index" : null,
    worktree ? "the working tree" : null,
    operation_files ? "the operation's files" : null,
  ].filter((name) => name !== null);
  return changed.length ? `Changed: ${changed.join(", ")}.` : "Nothing else changed.";
}

const REFUSED_TITLE: Record<Action, string> = { continue: "could not continue", skip: "could not skip this step", abort: "could not be aborted" };

/** `noIdentity`: no author name and email in the local or global configuration, as the page read them. It names the likely
 * cause of a refusal that no hook or signature detail explains; Git's output stays the proof. */
export function outcomeView(outcome: Outcome, { noIdentity = false } = {}): ResultView {
  const name = operationName(outcome.before?.operation ?? { kind: "none" });
  const Name = capitalized(name);
  const has = (kind: Detail["kind"]) => outcome.details.some((detail) => detail.kind === kind);
  // Once the commit is made, its saved message is not news; a stop on conflicts says so in its title.
  const said = (kind: Detail["kind"]) => (outcome.kind === "completed" && kind === "message_written")
    || (outcome.kind === "stopped" && kind === "new_conflict" && !has("git_refused"));
  const lines = outcome.details.filter(({ kind }) => !said(kind)).map(detailText).filter((line) => line !== null);
  if (outcome.refusal) lines.unshift(outcome.refusal.message);
  const { before, after } = outcome;
  const moved = before?.head && after?.head && before.head !== after.head ? `HEAD moved from ${shortId(before.head)} to ${shortId(after.head)}.` : null;
  const output = maskUrls([outcome.stdout, outcome.stderr].filter(Boolean).join("\n")) || null;
  const brief = (outcome.kind === "completed" || outcome.kind === "stopped")
    && outcome.details.every(({ kind }) => kind === "new_conflict" || kind === "advanced_partially" || kind === "message_written");
  const view = (tone: ResultView["tone"], title: string, ...more: (string | null)[]): ResultView =>
    ({ tone, title, lines: [...lines, ...more.filter((line) => line !== null)], output, brief });
  switch (outcome.kind) {
    case "completed":
      return view(has("autostash_kept") || has("not_put_back") ? "stopped" : "done", outcome.action === "abort" ? `${Name} aborted` : `${Name} completed`, moved);
    case "stopped": {
      if (has("git_refused")) {
        const explained = has("hook_rejected") || has("signature_failed");
        const cause = explained ? null
          : noIdentity && outcome.action === "continue" ? "No author name and email are set: Git needs them to commit. See Git's output."
          : "See Git's output for the reason.";
        return view("failed", `${Name} ${REFUSED_TITLE[outcome.action] ?? "was refused by Git"}`, cause,
          has("message_written") ? "The repository did not change otherwise." : "The repository did not change.");
      }
      const edit = after?.operation.kind === "rebase" && after.operation.stop === "edit";
      return view("stopped", has("new_conflict") ? `${Name} paused: conflicts detected` : edit ? `${Name} paused to edit a commit` : `${Name} paused before its end`, moved);
    }
    case "refused":
      return view("failed", "Nothing was run");
    case "failed_partway":
      return view("failed", `The ${name} did not end as expected. Part of the action may be done`,
        outcome.differences && changesText(outcome.differences), moved, "Nothing was rolled back. Check the state before you go on.");
    default:
      return view("failed", `The result of the ${outcome.action} is unknown`,
        outcome.differences && changesText(outcome.differences), moved, "Refresh to read the repository again. The action is not run again.");
  }
}

/** The IPC call failed: nothing says whether Git ran. */
export const lostResultView = (action: Action, error: string): ResultView => ({
  tone: "failed",
  title: `GitMiro received no result for the ${action}`,
  lines: [error, "The repository was read again. Check its state: the action is not run again."],
  output: null,
  brief: false,
});
