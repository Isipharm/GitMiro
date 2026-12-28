// GM-89: the page side of the branch commands of GM-87/GM-88 (docs/gm87-branches-backend.md,
// docs/gm88-branches-backend.md). Results are snake_case, command arguments camelCase (Tauri default).
import { type Step, sentSteps } from "./rebase-steps.ts";
import { newOperationId } from "./remotes.ts";

export type Head =
  | { state: "attached"; refname: string; name: string; id: string }
  | { state: "detached"; id: string }
  | { state: "unborn"; refname: string; name: string };
export type Upstream = { refname: string; name: string; gone: boolean; ahead: number | null; behind: number | null };
export type UpstreamConfig = { remote: string | null; merge: string | null };
export type Branch = {
  refname: string;
  name: string;
  id: string;
  symbolic_target: string | null;
  current: boolean;
  upstream: Upstream | null;
  config: UpstreamConfig;
  worktree: string | null;
  /** A prune offers to delete it: its branch on a remote is gone. */
  prunable: boolean;
};
/** `local_changes`: staged or unstaged changes of tracked files. */
export type Branches = { head: Head; local: Branch[]; remote: Branch[]; local_changes: boolean; token: string };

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
/** What a dialog was opened on: a branch (`refname`, as the list showed it at `shownId`), a commit of the history, HEAD
 * (create) or every branch (prune). */
export type BranchRequest = { action: BranchAction; refname: string | null; shownId: string | null; commit?: Commit };
/** What a reset or the deletion of a remote branch loses (`commit_actions.rs`): the commits that nothing else holds, `commits`
 * being the last ones; a mixed reset, the staged version of the files `staged`; a hard one, the local changes of `files`. */
export type Lost = { commit_count: number; commits: { id: string; subject: string }[]; staged: string[]; files: string[] };
/** The fresh read a confirmation shows and sends back: neither `branch` nor `commit` means HEAD. `steps`: what an interactive
 * rebase makes again. */
export type Snapshot = { branches: Branches; branch: Branch | null; commit?: Commit; lost?: Lost; steps?: Step[] };
export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export const ACTION_LABELS: Record<BranchAction, string> = {
  checkout: "Switch to",
  create: "New branch from here",
  track: "Create local branch",
  pull: "Pull into current",
  merge: "Merge into current",
  rebase: "Rebase current onto it",
  rename: "Rename",
  delete: "Delete",
  upstream: "Set upstream",
  unupstream: "Remove upstream",
  "delete-remote": "Delete remote branch",
  prune: "Prune",
  detach: "Check out",
  "interactive-rebase": "Interactive rebase",
  "cherry-pick": "Cherry-pick",
  revert: "Revert",
  reset: "Reset to it",
};

export const shortId = (id: string) => id.slice(0, 7);
const isRemote = (branch: Branch) => branch.refname.startsWith("refs/remotes/");
export const hasConfig = ({ config }: Branch) => config.remote !== null || config.merge !== null;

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

export function configText({ name, config }: Branch) {
  return `branch.${name}.remote = ${config.remote ?? "(not set)"}, branch.${name}.merge = ${config.merge ?? "(not set)"}`;
}

/** The four upstream states of a local branch (GM-88): none, present, gone, set but not mappable to a ref. */
export function trackingState(branch: Branch): "none" | "present" | "gone" | "unmapped" {
  if (branch.upstream) return branch.upstream.gone ? "gone" : "present";
  return hasConfig(branch) ? "unmapped" : "none";
}

/** One sentence on what the branch tracks; `null` for a remote-tracking branch. */
export function trackingText(branch: Branch): string | null {
  if (branch.symbolic_target) return `Points to ${branch.symbolic_target}: no action applies to it.`;
  if (isRemote(branch)) return null;
  const { upstream } = branch;
  switch (trackingState(branch)) {
    case "gone": return `Tracks ${upstream!.name}, which no longer exists: ahead/behind unknown.`;
    case "present": return `Tracks ${upstream!.name}: ${aheadBehindText(upstream!)}.`;
    case "unmapped": return `Upstream settings Git cannot map to a branch: ${configText(branch)}.`;
    default: return "No upstream.";
  }
}

/** What a branch of the sidebar is, in its tooltip. */
export const branchText = (branch: Branch) => [
  branch.name,
  `${branch.current ? "Current branch at" : "At"} ${shortId(branch.id)}`,
  trackingText(branch),
  trackingState(branch) === "present" && "Ahead and behind are those of the last fetch.",
  branch.worktree && `Checked out in another worktree: ${branch.worktree}`,
].filter(Boolean).join("\n");

/** Short marks for the sidebar, that `branchText` spells out. */
export function branchBadges(branch: Branch): string[] {
  if (branch.symbolic_target) return [`→ ${branch.symbolic_target.replace(/^refs\/(heads|remotes)\//, "")}`];
  const badges = branch.current ? ["current"] : [];
  const { upstream } = branch;
  const state = isRemote(branch) ? "none" : trackingState(branch);
  if (state === "gone") badges.push("gone");
  else if (state === "unmapped") badges.push("unmapped");
  else if (state === "present" && (upstream!.ahead === null || upstream!.behind === null)) badges.push("↑? ↓?");
  else if (state === "present" && (upstream!.ahead || upstream!.behind)) badges.push(`↑${upstream!.ahead} ↓${upstream!.behind}`);
  if (branch.worktree) badges.push("worktree");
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
    case "unupstream": return hasConfig(branch) ? null : `${branch.name} has no upstream.`;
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
  if (trackingState(current) === "unmapped") return trackingText(current)!;
  const refname = defaultUpstream(branches, current);
  return branches.remote.find((branch) => branch.refname === refname)
    ?? `${current.name} has no upstream on a remote: set one, or pull one of the remote branches.`;
}

/** The local name proposed for a remote-tracking branch: `origin/feature/x` -> `feature/x`. Rust validates it. */
export function trackingName(remote: Branch) {
  return remote.name.slice(remote.name.indexOf("/") + 1);
}

/** Reads the branches again when a confirmation opens, and finds what it was opened on in that read. Throws the
 * reason when it no longer exists or no longer accepts the action. */
export async function readSnapshot(invoke: Invoke, path: string, request: BranchRequest): Promise<Snapshot> {
  const { action, commit } = request;
  const branches = await invoke<Branches>("list_branches", { path });
  if (commit) {
    const blocker = commitBlocker(action, commit, branches.head);
    if (blocker) throw blocker;
    // After the branches: with their token, Rust then refuses a reset that would lose anything else.
    const lost = action === "reset" ? await invoke<Lost>("reset_losses", { path, commitId: commit.id }) : undefined;
    const steps = action === "interactive-rebase" ? await invoke<Step[]>("interactive_rebase_steps", { path, commitId: commit.id }) : undefined;
    return { branches, branch: null, commit, lost, steps };
  }
  if (request.refname === null) {
    const blocker = actionBlocker(request.action, null, branches.head);
    if (blocker) throw blocker;
    return { branches, branch: null };
  }
  const branch = [...branches.local, ...branches.remote].find((candidate) => candidate.refname === request.refname);
  if (!branch) throw `${request.refname.replace(/^refs\/(heads|remotes)\//, "")} no longer exists. Nothing was changed.`;
  const blocker = actionBlocker(request.action, branch, branches.head);
  if (blocker) throw blocker;
  const { refname, id: expectedId } = branch;
  const lost = action === "delete-remote" ? await invoke<Lost>("remote_branch_losses", { path, refname, expectedId }) : undefined;
  return { branches, branch, lost };
}

export type Mutation = { command: string; args: Record<string, unknown>; running: string; done: string };

/** What the user typed or chose in a dialog. `rebase`: how to pull; `kept`: the branches that a prune leaves; `steps`: those of
 * an interactive rebase. */
export type BranchInput = {
  name: string; target: string; fastForward: boolean; rebase: boolean; autostash: boolean; reset: "soft" | "mixed" | "hard";
  kept: string[]; steps: Step[];
};

/** The operation that an action starts, under its name in Git: a pull ends as a merge or a rebase. */
export const startedBy = (action: BranchAction, { rebase }: Pick<BranchInput, "rebase">) =>
  action === "interactive-rebase" || (action === "pull" && rebase) ? "rebase" : action === "pull" ? "merge" : action;

/** The command for a confirmed dialog, built only from the snapshot it showed and what the user typed or chose. */
export function branchMutation(action: BranchAction, { branches, branch, commit, lost }: Snapshot, input: BranchInput): Mutation {
  const { token } = branches;
  const current = branches.head.state === "attached" ? branches.head.name : "HEAD";
  const autostash = input.autostash && branches.local_changes;
  if (action === "create") {
    const head = branches.head;
    const startId = branch?.id ?? commit?.id ?? (head.state === "unborn" ? null : head.id);
    if (!startId) throw "HEAD has no commit yet. Nothing was changed.";
    return {
      command: "create_branch",
      args: { name: input.name, startId, token },
      running: `Creating ${input.name}…`,
      done: `Created ${input.name} and switched to it`,
    };
  }
  if (action === "detach" || action === "cherry-pick" || action === "revert" || action === "reset") {
    if (!commit) throw "No commit was chosen. Nothing was changed.";
    const [running, done] = COMMIT_WORDS[action];
    return {
      command: "commit_action",
      args: { commitId: commit.id, token, action: action === "reset" ? input.reset : action, lostCommits: lost?.commit_count ?? 0 },
      running: `${running} ${shortId(commit.id)}…`,
      done: `${done} ${shortId(commit.id)}`,
    };
  }
  if (action === "interactive-rebase") {
    if (!commit) throw "No commit was chosen. Nothing was changed.";
    return {
      command: "interactive_rebase",
      args: { commitId: commit.id, steps: sentSteps(input.steps), token, autostash },
      running: `Rebasing onto ${shortId(commit.id)}…`,
      done: `Rebased ${current} onto ${shortId(commit.id)}`,
    };
  }
  if (action === "prune") {
    const pruned = branches.local.filter(({ refname, prunable }) => prunable && !input.kept.includes(refname));
    const names = pruned.length === 1 ? pruned[0].name : `${pruned.length} branches`;
    return {
      command: "delete_gone_branches",
      args: { branches: pruned.map(({ refname, id }) => ({ refname, id })), token },
      running: `Deleting ${names}…`,
      done: `Deleted ${names}`,
    };
  }
  if (!branch) throw "No branch was chosen. Nothing was changed.";
  const target = { refname: branch.refname, expectedId: branch.id, token };
  switch (action) {
    case "checkout":
      return { command: "checkout_branch", args: target, running: `Switching to ${branch.name}…`, done: `Switched to ${branch.name}` };
    case "track":
      return {
        command: "create_tracking_branch",
        args: { remoteRefname: branch.refname, expectedId: branch.id, name: input.name, token },
        running: `Creating ${input.name} from ${branch.name}…`,
        done: `Created ${input.name}, tracking ${branch.name}, and switched to it`,
      };
    case "pull":
      return {
        command: "pull_branch",
        args: { ...target, rebase: input.rebase, autostash, operationId: newOperationId() },
        running: `Pulling ${branch.name}…`,
        done: `Pulled ${branch.name} into ${current}`,
      };
    case "merge":
      return {
        command: "merge_branch",
        args: { ...target, fastForward: input.fastForward, autostash },
        running: `Merging ${branch.name}…`,
        done: `Merged ${branch.name} into ${current}`,
      };
    case "rebase":
      return {
        command: "rebase_branch",
        args: { ...target, autostash },
        running: `Rebasing onto ${branch.name}…`,
        done: `Rebased ${current} onto ${branch.name}`,
      };
    case "rename":
      return {
        command: "rename_branch",
        args: { refname: branch.refname, expectedId: branch.id, newName: input.name, token },
        running: `Renaming ${branch.name} to ${input.name}…`,
        done: `Renamed ${branch.name} to ${input.name}`,
      };
    case "delete":
      return { command: "delete_branch", args: target, running: `Deleting ${branch.name}…`, done: `Deleted ${branch.name}` };
    case "delete-remote":
      return {
        command: "delete_remote_branch",
        args: { refname: branch.refname, expectedId: branch.id, operationId: newOperationId() },
        running: `Deleting ${branch.name} on its remote…`,
        done: `Deleted ${branch.name} on its remote`,
      };
    case "upstream":
    case "unupstream": {
      const upstream = action === "upstream"
        ? upstreamTargets(branches, branch).find((candidate) => candidate.refname === input.target)
        : null;
      if (action === "upstream" && !upstream) throw "Choose the upstream branch. Nothing was changed.";
      return {
        command: "set_branch_upstream",
        args: {
          refname: branch.refname,
          expectedId: branch.id,
          expectedConfig: branch.config,
          expectedUpstream: branch.upstream?.refname ?? null,
          upstreamRefname: upstream?.refname ?? null,
          upstreamId: upstream?.id ?? null,
          token,
        },
        running: upstream ? `Setting the upstream of ${branch.name} to ${upstream.name}…` : `Removing the upstream of ${branch.name}…`,
        done: upstream ? `${branch.name} now tracks ${upstream.name}` : `Removed the upstream of ${branch.name}`,
      };
    }
  }
}

/** Runs a confirmed mutation once (never retried), then reads the repository again: from its result on success, with
 * `read_repository` after an error (the action may have partly happened), and the branches in both cases. */
export async function runBranchMutation<Summary>(invoke: Invoke, path: string, { command, args }: Mutation) {
  let summary: Summary | null = null;
  let error: string | null = null;
  let reloadError: string | null = null;
  try {
    summary = await invoke<Summary>(command, { path, ...args });
  } catch (failure) {
    error = String(failure);
    try {
      summary = await invoke<Summary>("read_repository", { path });
    } catch (failure) {
      reloadError = String(failure);
    }
  }
  let branches: Branches | null = null;
  let branchesError: string | null = null;
  try {
    branches = await invoke<Branches>("list_branches", { path });
  } catch (failure) {
    branchesError = String(failure);
  }
  return { summary, error, reloadError, branches, branchesError };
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

/** Drops answers that no longer apply: any request made for another (or a reopened) repository, and, for
 * `latestWins` requests, every one but the last. */
export function createRequestGuard() {
  let repository: string | null = null;
  let generation = 0;
  let latest = 0;
  return {
    setRepository(path: string | null) {
      repository = path;
      generation++;
    },
    begin(path: string, latestWins = false) {
      const opened = generation;
      const id = latestWins ? ++latest : latest;
      return () => opened === generation && repository === path && (!latestWins || id === latest);
    },
  };
}
