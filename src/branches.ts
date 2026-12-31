// GM-89: the page side of the branch commands (docs/gm87-branches-backend.md, docs/gm88-branches-backend.md), which start at the
// click since issue #130. Results are snake_case, command arguments camelCase (Tauri default).
import type { OperationState } from "./operations";
import { type Step, sentSteps } from "./rebase-steps.ts";
import { newOperationId } from "./remotes.ts";
import type { Settings } from "./settings";

export type Head =
  | { state: "attached"; refname: string; name: string; id: string }
  | { state: "detached"; id: string }
  | { state: "unborn"; refname: string; name: string };
export type Upstream = { refname: string; name: string; gone: boolean; ahead: number | null; behind: number | null };
export type Branch = {
  refname: string;
  name: string;
  id: string;
  symbolic_target: string | null;
  current: boolean;
  /** None either when Git cannot tell which branch its settings name. */
  upstream: Upstream | null;
  worktree: string | null;
  /** A prune offers to delete it: its branch on a remote is gone. */
  prunable: boolean;
};
/** Those of a repository, read with it. */
export type Branches = { local: Branch[]; remote: Branch[] };

/** What only a commit of the history offers (issue #60): the words while it runs, then once it is done. */
const COMMIT_WORDS = {
  detach: ["Checking out", "Checked out"],
  "cherry-pick": ["Cherry-picking", "Cherry-picked"],
  revert: ["Reverting", "Reverted"],
  reset: ["Resetting to", "Reset to"],
};
type CommitAction = keyof typeof COMMIT_WORDS;
export type BranchAction = "checkout" | "create" | "track" | "pull" | "merge" | "rebase" | "rename" | "delete" | "upstream" | "unupstream"
  | "delete-remote" | "prune" | "interactive-rebase" | CommitAction;
export type Commit = { id: string; subject: string; parents: string[] };
/** What an action is about: a branch, or a commit of the history; neither means HEAD (create) or every branch (prune). */
export type Target = { branch: Branch | null; commit?: Commit; lost?: Lost };
/** What a reset or the deletion of a remote branch loses (`commit_actions.rs`): the commits that nothing else holds, `commits`
 * being the last ones; a mixed reset, the staged version of the files `staged`; a hard one, the local changes of `files`. */
export type Lost = { commit_count: number; commits: { id: string; subject: string }[]; staged: string[]; files: string[] };
export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export const ACTION_LABELS: Record<BranchAction, string> = {
  checkout: "Checkout branch",
  create: "New branch from here",
  track: "Checkout branch",
  pull: "Pull into current",
  merge: "Merge into current",
  rebase: "Rebase current onto it",
  rename: "Rename",
  delete: "Delete",
  upstream: "Set upstream",
  unupstream: "Remove upstream",
  "delete-remote": "Delete remote branch",
  prune: "Prune",
  detach: "Checkout commit",
  "interactive-rebase": "Interactive rebase",
  "cherry-pick": "Cherry-pick",
  revert: "Revert",
  reset: "Reset to it",
};

/** Those that have something to choose or to type, and the one that deletes a branch for everyone. The others start at the click. */
const ASKED = ["create", "rename", "upstream", "delete-remote", "prune", "interactive-rebase", "reset"] as const;
export type AskedAction = typeof ASKED[number];
export const asks = (action: BranchAction): action is AskedAction => ASKED.includes(action as AskedAction);
/** What its button and its entry in a menu say. */
export const labelOf = (action: BranchAction) => `${ACTION_LABELS[action]}${asks(action) ? "…" : ""}`;

export const shortId = (id: string) => id.slice(0, 7);
export const isRemote = (branch: Branch) => branch.refname.startsWith("refs/remotes/");

export function headText(head: Head) {
  if (head.state === "attached") return `On ${head.name} at ${shortId(head.id)}`;
  if (head.state === "detached") return `Detached HEAD at ${shortId(head.id)}`;
  return `On ${head.name}, no commit yet`;
}

/** HEAD is no longer the one the history was read on: another commit, another branch (on the same commit too), detached or
 * attached again. `shown` is the summary Rust filled from one read of HEAD (GM-112). */
export function headMoved(shown: { branch: string; history_head: string | null }, head: Head): boolean {
  return shown.history_head !== (head.state === "unborn" ? null : head.id)
    || shown.branch !== (head.state === "detached" ? "Detached HEAD" : head.name);
}

/** Ahead/behind of a present upstream; `null` is unknown, never shown as 0. */
export function aheadBehindText({ ahead, behind }: Upstream) {
  if (ahead === null || behind === null) return "ahead/behind unknown";
  return ahead === 0 && behind === 0 ? "up to date with it" : `${ahead} ahead, ${behind} behind`;
}

/** One sentence on what the branch tracks; `null` for a remote-tracking branch. */
export function trackingText(branch: Branch): string | null {
  const { upstream } = branch;
  if (branch.symbolic_target) return `Points to ${branch.symbolic_target}: no action applies to it.`;
  if (isRemote(branch)) return null;
  if (!upstream) return "No upstream.";
  return upstream.gone ? `Tracks ${upstream.name}, which no longer exists: ahead/behind unknown.` : `Tracks ${upstream.name}: ${aheadBehindText(upstream)}.`;
}

/** What a branch of the sidebar is, in its tooltip. */
export const branchText = (branch: Branch) => [
  branch.name,
  `${branch.current ? "Current branch at" : "At"} ${shortId(branch.id)}`,
  trackingText(branch),
  branch.upstream && !branch.upstream.gone && "Ahead and behind are those of the last fetch.",
  branch.worktree && `Checked out in another worktree: ${branch.worktree}`,
].filter(Boolean).join("\n");

/** Short marks for the sidebar, that `branchText` spells out. */
export function branchBadges({ symbolic_target, current, upstream, worktree }: Branch): string[] {
  if (symbolic_target) return [`→ ${symbolic_target.replace(/^refs\/(heads|remotes)\//, "")}`];
  const badges = current ? ["current"] : [];
  if (upstream?.gone) badges.push("gone");
  else if (upstream && (upstream.ahead === null || upstream.behind === null)) badges.push("↑? ↓?");
  else if (upstream && (upstream.ahead || upstream.behind)) badges.push(`↑${upstream.ahead} ↓${upstream.behind}`);
  if (worktree) badges.push("worktree");
  return badges;
}

/** The actions a branch offers (each shown, disabled with its reason when it cannot apply). */
export function branchActions(branch: Branch): BranchAction[] {
  if (branch.symbolic_target) return [];
  return isRemote(branch) ? ["track", "pull", "merge", "rebase", "delete-remote"] : ["checkout", "create", "merge", "rebase", "rename", "delete", "upstream", "unupstream"];
}

/** Why `action` cannot apply to `branch` (null: create on HEAD, or prune), or null. Rust checks again; this only avoids
 * offering what it would always refuse. */
export function actionBlocker(action: BranchAction, branch: Branch | null, head: Head): string | null {
  if (!branch) return action === "create" && head.state === "unborn" ? "HEAD has no commit yet: make a first commit before creating a branch." : null;
  if (branch.symbolic_target) return `${branch.name} is a symbolic reference to ${branch.symbolic_target}: no action applies to it.`;
  if (!branchActions(branch).includes(action)) return `${ACTION_LABELS[action]} does not apply to ${branch.name}.`;
  const elsewhere = `${branch.name} is checked out in another worktree (${branch.worktree}).`;
  switch (action) {
    case "checkout": return branch.current ? `${branch.name} is already the current branch.` : branch.worktree && elsewhere;
    case "pull":
    case "merge":
    case "rebase": return branch.current ? `${branch.name} is the current branch.`
      : head.state === "unborn" ? `HEAD has no commit yet: there is nothing to ${action}.` : null;
    case "rename": return branch.worktree && elsewhere;
    case "delete": return branch.current
      ? `${branch.name} is the current branch: switch to another branch before deleting it.`
      : branch.worktree && elsewhere;
    case "unupstream": return branch.upstream ? null : `${branch.name} has no upstream.`;
    default: return null;
  }
}

/** Why `action` cannot apply to `commit`, or null, as for a branch. */
export function commitBlocker(action: BranchAction, commit: Commit, head: Head): string | null {
  if (action === "detach" || action === "create") return null;
  if (head.state === "unborn") return "HEAD has no commit yet.";
  if (action === "interactive-rebase") return head.id === commit.id ? "HEAD is on this commit: there is none to make again after it." : null;
  return action === "reset" || commit.parents.length === 1 ? null
    : "Only a commit with one parent has changes of its own: not a merge, nor the first commit.";
}

/** Why the current branch cannot be pushed, or null. */
export const pushBlocker = (head: Head) => head.state === "attached" ? null
  : head.state === "unborn" ? "There is no commit yet: make a first one before pushing." : "No branch is checked out.";

/** Upstream candidates: remote-tracking branches (never a symbolic one or `*\/HEAD`) and the other local branches. */
export function upstreamTargets(branches: Branches, branch: Branch): Branch[] {
  return [
    ...branches.remote.filter((target) => !target.symbolic_target && !target.refname.endsWith("/HEAD")),
    ...branches.local.filter((target) => !target.symbolic_target && target.refname !== branch.refname),
  ];
}

/** The target preselected: the current upstream, else a remote-tracking branch of the same name (of `origin` first, as in the
 * Kotlin application), else none. */
export function defaultUpstream(branches: Branches, branch: Branch): string {
  const targets = upstreamTargets(branches, branch);
  return (targets.find((target) => target.refname === branch.upstream?.refname)
    ?? targets.find((target) => target.refname === `refs/remotes/origin/${branch.name}`)
    ?? targets.find((target) => isRemote(target) && trackingName(target) === branch.name))?.refname ?? "";
}

/** The remote-tracking branch that the current branch pulls: its upstream, else the one of the same name; or why there is none. */
export function pullSource(branches: Branches): Branch | string {
  const current = branches.local.find((branch) => branch.current);
  if (!current) return "No branch is checked out.";
  if (current.upstream?.gone) return `${trackingText(current)} Fetch first, in case its remote has it again.`;
  const refname = defaultUpstream(branches, current);
  return branches.remote.find((branch) => branch.refname === refname)
    ?? `${current.name} has no upstream on a remote: set one, or pull one of the remote branches.`;
}

/** The local name proposed for a remote-tracking branch: `origin/feature/x` -> `feature/x`. Rust validates it. */
export function trackingName(remote: Branch) {
  return remote.name.slice(remote.name.indexOf("/") + 1);
}

/** The local branch that already follows the remote-tracking branch `remote`, if any, that of the same name first. */
function follower({ local }: Branches, remote: Branch): Branch | undefined {
  const following = local.filter(({ upstream }) => upstream?.refname === remote.refname);
  return following.find(({ name }) => name === trackingName(remote)) ?? following[0];
}

/** Whether checking out `remote` needs another name than its own, which clashes with a local branch that does not follow it: the
 * same one, in any case, or a folder of the other, as Rust tells it. */
export function nameTaken(branches: Branches, remote: Branch) {
  const own = `${trackingName(remote)}/`.toLowerCase();
  const others = branches.local.map(({ name }) => `${name}/`.toLowerCase());
  return !follower(branches, remote) && others.some((other) => other.startsWith(own) || own.startsWith(other));
}

/** What a dialog says that the page does not know: what is lost with a reset or with a remote branch, the commits that an
 * interactive rebase makes again. Null when it is nothing. */
export function readTarget(invoke: Invoke, path: string, action: BranchAction, { branch, commit }: Target): Promise<{ lost?: Lost; steps?: Step[] }> | null {
  const commitId = commit?.id;
  if (action === "reset") return invoke<Lost>("reset_losses", { path, commitId }).then((lost) => ({ lost }));
  if (action === "delete-remote") return invoke<Lost>("remote_branch_losses", { path, refname: branch?.refname, expectedId: branch?.id }).then((lost) => ({ lost }));
  return action === "interactive-rebase" ? invoke<Step[]>("interactive_rebase_steps", { path, commitId }).then((steps) => ({ steps })) : null;
}

/** A command to run once, and the words while it runs, then once it is done unless Rust has its own. With an `operationId`, it
 * reaches a server and can be cancelled. `aside`: it changes no file, and the rest of the page goes on meanwhile. */
export type Mutation = { command: string; args: Record<string, unknown>; running: string; done: string; aside?: boolean };

/** What the user typed or chose. `kept`: the branches that a prune leaves; `steps`: those of an interactive rebase. */
export type BranchInput = {
  name: string; target: string; fastForward: boolean; rebase: boolean; autostash: boolean; reset: "soft" | "mixed" | "hard";
  kept: string[]; steps: Step[];
};
/** What the settings say, for what has not been typed nor chosen. */
export const inputOf = ({ fast_forward_merge: fastForward, pull_with_rebase: rebase, auto_stash_on_merge: autostash }: Settings): BranchInput =>
  ({ name: "", target: "", fastForward, rebase, autostash, reset: "mixed", kept: [], steps: [] });

/** The command of an action, on the repository that the page shows. */
export function branchMutation(action: BranchAction, { head, branches, branch, commit, lost }: Target & { head: Head; branches: Branches }, input: BranchInput): Mutation {
  const current = head.state === "attached" ? head.name : "HEAD";
  const { autostash } = input;
  if (action === "create" && branch && isRemote(branch)) {
    return {
      command: "create_tracking_branch",
      args: { refname: branch.refname, name: input.name },
      running: `Creating ${input.name} from ${branch.name}…`,
      done: `Created ${input.name}, tracking ${branch.name}, and switched to it`,
    };
  }
  if (action === "create") {
    const startId = branch?.id ?? commit?.id ?? (head.state === "unborn" ? null : head.id);
    if (!startId) throw "HEAD has no commit yet. Nothing was changed.";
    return {
      command: "create_branch",
      args: { name: input.name, startId },
      running: `Creating ${input.name}…`,
      done: `Created ${input.name} and switched to it`,
    };
  }
  if (action === "prune") {
    const pruned = branches.local.filter(({ refname, prunable }) => prunable && !input.kept.includes(refname));
    const names = pruned.length === 1 ? pruned[0].name : `${pruned.length} branches`;
    return {
      command: "delete_gone_branches",
      args: { branches: pruned.map(({ refname, id }) => ({ refname, id })) },
      running: `Deleting ${names}…`,
      done: `Deleted ${names}`,
    };
  }
  if (action === "detach" || action === "cherry-pick" || action === "revert" || action === "reset" || action === "interactive-rebase") {
    if (!commit) throw "No commit was chosen. Nothing was changed.";
    if (action === "interactive-rebase") {
      return {
        command: "interactive_rebase",
        args: { commitId: commit.id, steps: sentSteps(input.steps), autostash },
        running: `Rebasing onto ${shortId(commit.id)}…`,
        done: `Rebased ${current} onto ${shortId(commit.id)}`,
      };
    }
    const [running, done] = COMMIT_WORDS[action];
    return {
      command: "commit_action",
      args: { commitId: commit.id, action: action === "reset" ? input.reset : action, lost: lost ?? null },
      running: `${running} ${shortId(commit.id)}…`,
      done: `${done} ${shortId(commit.id)}`,
    };
  }
  if (!branch) throw "No branch was chosen. Nothing was changed.";
  const { refname, name } = branch;
  switch (action) {
    case "checkout":
      return { command: "checkout_branch", args: { refname }, running: `Switching to ${name}…`, done: `${branch.current ? "Already on" : "Switched to"} ${name}` };
    case "track": {
      const local = follower(branches, branch);
      return local ? branchMutation("checkout", { head, branches, branch: local }, input)
        : branchMutation("create", { head, branches, branch }, { ...input, name: trackingName(branch) });
    }
    case "pull":
      return {
        command: "pull_branch",
        args: { refname, rebase: input.rebase, autostash, operationId: newOperationId() },
        running: `Pulling ${name}…`,
        done: `Pulled ${name} into ${current}`,
      };
    case "merge":
      return {
        command: "merge_branch",
        args: { refname, fastForward: input.fastForward, autostash },
        running: `Merging ${name}…`,
        done: `Merged ${name} into ${current}`,
      };
    case "rebase":
      return { command: "rebase_branch", args: { refname, autostash }, running: `Rebasing onto ${name}…`, done: `Rebased ${current} onto ${name}` };
    case "rename":
      return {
        command: "rename_branch",
        args: { refname, newName: input.name },
        running: `Renaming ${name} to ${input.name}…`,
        done: `Renamed ${name} to ${input.name}`,
      };
    case "delete":
      return { command: "delete_branch", args: { refname }, running: `Deleting ${name}…`, done: `Deleted ${name}` };
    case "delete-remote":
      return {
        command: "delete_remote_branch",
        args: { refname, expectedId: branch.id, operationId: newOperationId() },
        running: `Deleting ${name} on its remote…`,
        done: `Deleted ${name} on its remote`,
        aside: true,
      };
    case "upstream":
    case "unupstream": {
      const upstream = action === "upstream" ? input.target : null;
      const target = upstream?.replace(/^refs\/(heads|remotes)\//, "");
      return {
        command: "set_branch_upstream",
        args: { refname, upstream },
        running: target ? `Setting the upstream of ${name} to ${target}…` : `Removing the upstream of ${name}…`,
        done: target ? `${name} now tracks ${target}` : `Removed the upstream of ${name}`,
      };
    }
  }
}

/** How a merge, a rebase, a cherry-pick or a revert ended, when its `done` words would be wrong: it `stopped`, or HEAD is where it
 * was, at `head`. */
export function endingOf(action: BranchAction, { head, commit }: { head: Head; commit?: Commit }, { rebase }: Pick<BranchInput, "rebase">, after: { head: string | null; operation: OperationState }) {
  // Under its name in Git: a pull ends as a merge or a rebase.
  const way = action === "interactive-rebase" || (action === "pull" && rebase) ? "rebase" : action === "pull" ? "merge" : action;
  if (way !== "merge" && way !== "rebase" && way !== "cherry-pick" && way !== "revert") return null;
  const { operation } = after;
  if (operation.kind === way.replace("-", "_")) {
    const editing = operation.kind === "rebase" && operation.stop === "edit";
    return {
      stopped: true,
      text: `The ${action === "pull" ? action : way} stopped ${editing ? "to edit a commit: amend it if needed" : "on conflicts: resolve them"}, then continue or abort it`,
    };
  }
  if (head.state === "unborn" || after.head !== head.id) return null;
  const why = action === "interactive-rebase" ? "the commits are the same" : way === "revert" ? "its changes are no longer there"
    : commit ? "its changes are already there" : "every commit is already there";
  return { stopped: false, text: `Nothing to ${action === "interactive-rebase" ? way : action}: ${why}` };
}

/** The repository as it is now, or why it cannot be read. */
export const readAgain = <Summary>(invoke: Invoke, path: string) => invoke<Summary>("read_repository", { path }).then(
  (summary) => ({ summary, reloadError: null }),
  (error) => ({ summary: null, reloadError: `Could not read the repository again: ${error}. Open it again to see its state.` }),
);

/** Runs a command once, never again, then gives the repository as it is now: its answer, else read again. */
export async function runMutation<Summary extends object>(invoke: Invoke, path: string, { command, args, done }: Mutation) {
  const answer = await invoke<Summary | string | null>(command, { path, ...args });
  const read = answer && typeof answer === "object" ? { summary: answer, reloadError: null } : await readAgain<Summary>(invoke, path);
  return { ...read, said: typeof answer === "string" ? answer : done };
}

/** `upstream`: the remote branch of the same name that a local one follows. */
export type GitReference = { id: string; name: string; kind: "local" | "remote" | "tag"; upstream: string | null };

/** The labels of a commit (issue #70). When `merged`, a branch and the remote one that it follows make one if both are here:
 * `followed` is set on the local one, and the other is left out. */
export function commitLabels(references: GitReference[], merged: boolean): Array<GitReference & { followed?: boolean }> {
  const names = new Set(references.filter(({ kind }) => kind === "remote").map(({ name }) => name));
  const followed = references.filter(({ upstream }) => merged && upstream && names.has(upstream));
  const upstreams = new Set(followed.map(({ upstream }) => upstream));
  return references
    .filter(({ kind, name }) => kind !== "remote" || !upstreams.has(name))
    .map((reference) => followed.includes(reference) ? { ...reference, followed: true } : reference);
}

/** The branch that ends at a commit, for its details: a local one first. */
export function branchAt(id: string, references: GitReference[]) {
  const tips = references.filter((reference) => reference.id === id && (reference.kind === "local" || (reference.kind === "remote" && !reference.name.endsWith("/HEAD"))));
  return (tips.find(({ kind }) => kind === "local") ?? tips[0])?.name;
}
