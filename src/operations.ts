// GM-111: the page side of the operation in progress (GM-109, docs/gm109-operation-detection.md) and of its Continue,
// Skip and Abort (GM-110, docs/gm110-operation-actions.md). The types mirror `operation.rs` and `recovery.rs`. Rust alone
// decides what is available, refused, lost or done; this file only puts words on what it returned.
import { type Branches, type GitReference, type Head, type Invoke, shortId } from "./branches.ts";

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
export type EffectKind = "discarded" | "committed_into_step" | "amended_into_commit" | "overwritten_ignored" | "blocks_untracked";
export type Effect = { path: string; path_bytes: number[]; effect: EffectKind };
export type Risk =
  | { code: "commit_may_be_dropped" | "commit_skipped"; commit: CommitRef | null }
  | { code: "later_steps_may_be_dropped" | "autostash_reapplied" | "update_refs" | "signing" };
export type RefusalCode =
  | "no_operation" | "ambiguous" | "unknown" | "conflicts_only" | "am" | "bisect" | "rebase_merge_step"
  | "no_commit_sequence" | "not_offered" | "index_locked" | "unresolved_conflicts" | "nothing_to_continue"
  | "manual_commit_in_sequence" | "head_moved_since_sequence" | "exec_pending"
  | "todo_not_analyzable" | "unstaged_changes" | "staged_changes_at_stop" | "edit_head_moved_with_staged_changes"
  | "staged_and_modified" | "directory_collision" | "unverifiable" | "stale" | "token_unknown" | "action_mismatch"
  | "invalid_message" | "git_not_started";
export type Refusal = { code: RefusalCode; message: string };
export type Preparation = {
  token: string | null;
  action: Action;
  repository: string;
  worktree_git_dir: string;
  head: string | null;
  head_ref: string | null;
  operation: OperationState;
  command: string | null;
  message: string | null;
  message_editable: boolean;
  level: "standard" | "reinforced" | null;
  effects: Effect[];
  risks: Risk[];
  refusals: Refusal[];
};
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
        ? { mode: "operation", note: `The commit message is reviewed when you continue the ${operationName(state)}.` }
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

// --- Confirmation ----------------------------------------------------------------------------------------------------

/** The open confirmation. `preparation` is null while Rust reads the repository, and once it no longer applies. */
export type OperationPrompt = {
  action: Action;
  preparation: Preparation | null;
  /** Why there is nothing to confirm (read failure, stale preview, refused confirmation). */
  error: string | null;
  message: string;
  /** The message Git proposed when `message` was filled: what tells an edit. */
  proposed: string | null;
  acknowledged: boolean;
  running: boolean;
};

export const newOperationPrompt = (action: Action): OperationPrompt =>
  ({ action, preparation: null, error: null, message: "", proposed: null, acknowledged: false, running: false });

/** A preview that no longer applies, dropped by the page or refused by Rust's own check: in both cases nothing ran (the
 * page sent nothing, and a `refused` outcome is returned before any mutation). One line per paragraph. */
export const STALE = "The repository has changed.\nThe previous preview is no longer valid. Review the current repository state before continuing.\nGitMiro did not apply this action.";

/** What a refused confirmation shows in its dialog. */
export const refusalText = (refusal: Refusal | null) =>
  refusal?.code === "stale" ? STALE : refusal?.message ?? "The action was refused. Nothing was changed.";

/** Fills the prompt with a fresh preparation. What the user typed is kept only while Git still proposes the message it
 * was typed on. */
export function prepared(prompt: OperationPrompt, preparation: Preparation): OperationPrompt {
  const proposed = preparation.message ?? "";
  const keep = preparation.message_editable && prompt.proposed === proposed;
  return { ...prompt, preparation, error: null, message: keep ? prompt.message : proposed, proposed, acknowledged: false };
}

/** The preparation was made on the operation and the HEAD of this status. */
export function matchesStatus(preparation: Preparation, { operation, head }: { operation: OperationState; head: Head }): boolean {
  return JSON.stringify(preparation.operation) === JSON.stringify(operation)
    && preparation.head === (head.state === "unborn" ? null : head.id)
    && preparation.head_ref === (head.state === "detached" ? null : head.refname);
}

/** Drops a preparation the repository no longer matches; one being run is left to Rust's own check. */
export function dropStale(prompt: OperationPrompt | null, status: { operation: OperationState; head: Head }): OperationPrompt | null {
  if (!prompt?.preparation || prompt.running || matchesStatus(prompt.preparation, status)) return prompt;
  return { ...prompt, preparation: null, acknowledged: false, error: STALE };
}

export function confirmable(prompt: OperationPrompt | null): boolean {
  const preparation = prompt?.preparation;
  if (!prompt || !preparation?.token || prompt.running || preparation.refusals.length || preparation.action !== prompt.action) return false;
  if (preparation.level !== "standard" && !prompt.acknowledged) return false;
  return !preparation.message_editable || prompt.message.trim() !== "";
}

const TITLES: Record<Action, string> = { continue: "Continue", skip: "Skip this step of", abort: "Abort" };
export const promptTitle = (action: Action, state: OperationState | null) =>
  `${TITLES[action]} the ${state ? operationName(state) : "operation"}?`;

/** What the action does, in Git's own terms. It never promises that everything comes back. */
export function actionText({ action, operation, head_ref }: Preparation): string {
  if (operation.kind !== "merge" && operation.kind !== "rebase" && operation.kind !== "cherry_pick" && operation.kind !== "revert") return "";
  const branch = head_ref ? branchName(head_ref) : "the detached HEAD";
  if (action === "continue") {
    if (operation.kind === "merge") return `Git creates the merge commit on ${branch} from what is staged.`;
    if (operation.kind === "rebase") {
      if (operation.stop === "edit") return "Git goes on with the next steps. Staged changes are amended into the commit it stopped on.";
      return operation.stop === "other" && !stoppedOnConflicts(operation) ? "Git goes on with the next steps. It can stop again."
        : "Git commits what is staged as this step, then goes on with the next ones. It can stop again.";
    }
    if (operation.stopped_after_commit) return "Git goes on with the next commits of the sequence. It can stop again.";
    return `Git commits what is staged on ${branch}${operation.sequence ? ", then goes on with the sequence. It can stop again" : ""}.`;
  }
  if (action === "skip") {
    if (operation.kind === "rebase" && operation.stop === "edit") {
      return "The commit Git stopped on is already made: it stays. Git puts the tracked files back to it, then goes on with the next steps.";
    }
    return `Git leaves this commit out and puts the files back as they were before it${operation.kind === "rebase" || (operation.kind !== "merge" && operation.sequence) ? ", then goes on with the next ones. It can stop again" : ""}.`;
  }
  if (operation.kind === "rebase") {
    return `Git moves ${operation.branch ? branchName(operation.branch) : "HEAD"} back to ${shortId(operation.orig_head)}, where it was before the rebase. The commits replayed so far are left out.`;
  }
  return operation.kind !== "merge" && operation.sequence
    ? `Git moves ${branch} back to where the sequence started. The commits the sequence made so far are left out.`
    : `HEAD stays where it is. Git puts the files of the ${operationName(operation)} back to HEAD's version.`;
}

/** `certain`: Git discards it. `possible`: it can be lost, or there may be nothing to lose (GM-110 lists more files
 * rather than fewer). `kept`: no loss, but the action uses the file or stops on it. */
export type Certainty = "certain" | "possible" | "kept";
export type EffectGroup = { id: string; certainty: Certainty; title: string; text: string; paths: Effect[] };

export function effectGroups({ effects, operation }: Preparation): EffectGroup[] {
  const conflicts = new Set(operation.conflicts.map((conflict) => conflict.path_bytes.join(",")));
  const conflicted = (effect: Effect) => conflicts.has(effect.path_bytes.join(","));
  const of = (kind: EffectKind) => effects.filter((effect) => effect.effect === kind);
  const known: EffectKind[] = ["discarded", "overwritten_ignored", "blocks_untracked", "committed_into_step", "amended_into_commit"];
  const groups: EffectGroup[] = [
    { id: "discarded", certainty: "certain", title: "Changes that will be lost",
      text: "Git discards the changes in these files. GitMiro keeps no copy.", paths: of("discarded").filter((effect) => !conflicted(effect)) },
    { id: "conflicted", certainty: "possible", title: "Conflicted files",
      text: "Uncommitted edits and conflict resolutions in these files may be lost. A file you did not touch loses nothing.", paths: of("discarded").filter(conflicted) },
    { id: "overwritten_ignored", certainty: "possible", title: "Ignored files that may be overwritten",
      text: "Git may write these paths and does not protect ignored files.", paths: of("overwritten_ignored") },
    { id: "blocks_untracked", certainty: "kept", title: "Untracked files in the way",
      text: "Git keeps them, but it may stop on them, possibly after other steps are done.", paths: of("blocks_untracked") },
    { id: "committed_into_step", certainty: "kept", title: "Other staged changes that will be committed",
      text: "They are staged and do not belong to this commit: they become part of it.", paths: of("committed_into_step") },
    { id: "amended_into_commit", certainty: "kept", title: "Staged changes that will be amended into the commit",
      text: "They become part of the commit Git stopped on.", paths: of("amended_into_commit") },
    // An effect this page does not know is shown at the worst level, never hidden.
    { id: "other", certainty: "possible", title: "Other affected files",
      text: "GitMiro reports an effect it cannot describe here.", paths: effects.filter((effect) => !known.includes(effect.effect)) },
  ];
  return groups.filter((group) => group.paths.length > 0);
}

export const CERTAINTY_LABEL: Record<Certainty, string> = { certain: "Certain loss", possible: "Possible loss", kept: "No loss" };

/** Skip and Abort throw changes away: said once, in the summary, whether or not a list is open. */
export const NO_BACKUP = "GitMiro does not create a backup. Discarded changes may be unrecoverable.";

/** The paths a group shows before "Show all": the rest is one click away, never dropped. */
export const PREVIEW_PATHS = 5;

/** One line per group for the summary at the top of the dialog: certainty, count and what it is about. */
export const groupSummary = ({ certainty, title, paths }: EffectGroup) =>
  `${CERTAINTY_LABEL[certainty]}: ${title.charAt(0).toLowerCase()}${title.slice(1)} (${plural(paths.length, "file")}).`;

export function riskText(risk: Risk): string {
  const commit = "commit" in risk && risk.commit ? `${shortId(risk.commit.id)}${risk.commit.subject ? ` (${risk.commit.subject})` : ""}` : "This commit";
  switch (risk.code) {
    case "commit_may_be_dropped": return `${commit} may disappear: nothing is staged for it, and Git can drop an empty commit without saying so.`;
    case "commit_skipped": return `${commit} will not be part of the result.`;
    case "later_steps_may_be_dropped": return "Later commits whose changes are already in the new base may be dropped by Git.";
    case "autostash_reapplied": return "Git set local changes aside when it started (autostash) and applies them again at the end. If they conflict, it keeps them in the stash.";
    case "update_refs": return "Other branches move with this rebase (--update-refs).";
    case "signing": return "The commit will be signed: the passphrase of your key may be asked for.";
    default: return `GitMiro reports a risk it cannot describe here (${(risk as { code: string }).code}).`;
  }
}

/** The arguments of `confirm_operation_action`, only from the preparation shown. An unchanged message is sent as null:
 * Git then uses its own. */
export function confirmArgs(path: string, prompt: OperationPrompt) {
  const { preparation } = prompt;
  if (!preparation?.token || !confirmable(prompt)) throw "There is nothing to confirm. Nothing was run.";
  const edited = preparation.message_editable && prompt.message !== (preparation.message ?? "");
  return { path, action: preparation.action, token: preparation.token, message: edited ? prompt.message : null };
}

export const prepareOperation = (invoke: Invoke, path: string, action: Action) =>
  invoke<Preparation>("prepare_operation_action", { path, action });

/** Runs a confirmed action once, never again, then reads the repository and its branches whatever the outcome. `outcome`
 * is null when the call itself failed: nothing is known of what happened. */
export async function runOperation<Summary>(invoke: Invoke, path: string, prompt: OperationPrompt) {
  const args = confirmArgs(path, prompt);
  const attempt = <T>(command: string, commandArgs: Record<string, unknown>) =>
    invoke<T>(command, commandArgs).then((value) => ({ value, error: null }), (error) => ({ value: null, error: String(error) }));
  const { value: outcome, error } = await attempt<Outcome>("confirm_operation_action", args);
  const { value: summary, error: reloadError } = await attempt<Summary>("read_repository", { path });
  const { value: branches, error: branchesError } = await attempt<Branches>("list_branches", { path });
  return { outcome, error, summary, reloadError, branches, branchesError };
}

// --- Result ----------------------------------------------------------------------------------------------------------

export type ResultView = {
  tone: "done" | "stopped" | "failed";
  title: string;
  lines: string[];
  /** Git's own text, for display only. */
  output: string | null;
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
  if (outcome.refusal) lines.unshift(refusalText(outcome.refusal));
  const { before, after } = outcome;
  const moved = before?.head && after?.head && before.head !== after.head ? `HEAD moved from ${shortId(before.head)} to ${shortId(after.head)}.` : null;
  const output = maskUrls([outcome.stdout, outcome.stderr].filter(Boolean).join("\n")) || null;
  const view = (tone: ResultView["tone"], title: string, ...more: (string | null)[]): ResultView =>
    ({ tone, title, lines: [...lines, ...more.filter((line) => line !== null)], output });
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
export const lostResultView = (command: string | null, error: string): ResultView => ({
  tone: "failed",
  title: `GitMiro received no result for ${command ?? "the action"}`,
  lines: [error, "The repository was read again. Check its state: the action is not run again."],
  output: null,
});
