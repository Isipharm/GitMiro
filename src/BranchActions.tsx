import type { MouseEvent } from "react";
import {
  ACTION_LABELS,
  type Branch,
  type BranchAction,
  type BranchInput,
  type BranchRequest,
  type Head,
  type Snapshot,
  actionBlocker,
  aheadBehindText,
  branchActions,
  configText,
  hasConfig,
  shortId,
  trackingText,
  upstreamTargets,
} from "./branches";
import { showModal } from "./dialog";
import { FETCH_RUNNING } from "./RemoteActions";

/** A confirmation: what it was opened on, its fresh read (null while reading), and what the user typed or chose. */
export type BranchPrompt = BranchRequest & BranchInput & {
  snapshot: Snapshot | null;
  /** The read failed, or the target no longer accepts the action: nothing can be confirmed. */
  readError: string | null;
  /** The confirmed action failed (the repository was reloaded): a new read and confirmation are needed. */
  error: string | null;
};

/** Shown under the selected branch of the sidebar: its state and every action, each disabled with its reason. */
export function BranchDetails({ branch, head, busy, fetching, onAction }: {
  branch: Branch;
  head: Head;
  busy: boolean;
  fetching: boolean;
  onAction: (action: BranchAction, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const tracking = trackingText(branch);
  const actions = branchActions(branch);
  return (
    <div className="branch-details" role="group" aria-label={`Branch ${branch.name}`}>
      <p>{branch.current ? "Current branch at" : "At"} <code title={branch.id}>{shortId(branch.id)}</code></p>
      {tracking && <p>{tracking}</p>}
      {branch.worktree && <p>Checked out in another worktree: <code>{branch.worktree}</code></p>}
      {actions.length > 0 && (
        <div className="branch-actions">
          {actions.map((action) => {
            const blocker = actionBlocker(action, branch, head) ?? (action === "pull" && fetching ? FETCH_RUNNING : null);
            return (
              <button
                key={action}
                className="status-action"
                type="button"
                title={blocker ?? undefined}
                disabled={busy || blocker !== null}
                onClick={(event) => onAction(action, event)}
              >
                {ACTION_LABELS[action]}…
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const TITLES: Record<BranchAction, (name: string) => string> = {
  checkout: (name) => `Switch to ${name}?`,
  create: () => "Create a branch",
  track: (name) => `Create a local branch from ${name}`,
  pull: (name) => `Pull ${name} into the current branch?`,
  merge: (name) => `Merge ${name} into the current branch?`,
  rebase: (name) => `Rebase the current branch onto ${name}?`,
  rename: (name) => `Rename ${name}`,
  delete: (name) => `Delete the local branch ${name}?`,
  upstream: (name) => `Set the upstream of ${name}`,
  unupstream: (name) => `Remove the upstream of ${name}?`,
};

const CONFIRMS: Record<BranchAction, string> = {
  checkout: "Switch branch",
  create: "Create and switch",
  track: "Create and switch",
  pull: "Pull branch",
  merge: "Merge branch",
  rebase: "Rebase branch",
  rename: "Rename branch",
  delete: "Delete branch",
  upstream: "Set upstream",
  unupstream: "Remove upstream",
};

const CARRIED = "Local changes (staged and unstaged) that do not collide are carried to it. Git refuses the switch, "
  + "changing nothing, if a change or an untracked or ignored file would be overwritten.";

function Commit({ id }: { id: string }) {
  return <code title={id}>{shortId(id)}</code>;
}

function upstreamText(branch: Branch) {
  if (branch.upstream) {
    return branch.upstream.gone
      ? `${branch.upstream.name}, which no longer exists`
      : `${branch.upstream.name} (${aheadBehindText(branch.upstream)})`;
  }
  return hasConfig(branch) ? `not mappable: ${configText(branch)}` : "none";
}

/** Every branch confirmation. Nothing runs before the confirm button; Cancel has the focus first and Escape presses
 * it, except while the action runs (it cannot be stopped then, unless it is a pull). */
export function BranchDialog({ prompt, busy, progress, onChange, onCancel, onConfirm, onReload }: {
  prompt: BranchPrompt;
  busy: boolean;
  progress: string;
  onChange: (change: Partial<BranchInput>) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onReload: () => void;
}) {
  const { action, snapshot } = prompt;
  const branch = snapshot?.branch ?? null;
  const head = snapshot?.branches.head;
  const name = branch?.name ?? prompt.refname?.replace(/^refs\/(heads|remotes)\//, "") ?? "HEAD";
  const named = action === "create" || action === "track" || action === "rename";
  const targets = snapshot && branch && action === "upstream" ? upstreamTargets(snapshot.branches, branch) : [];
  const invalid = named ? !prompt.name || (action === "rename" && prompt.name === branch?.name)
    : action === "upstream" && (!prompt.target || prompt.target === branch?.upstream?.refname);
  const moved = branch && prompt.shownId && prompt.shownId !== branch.id;
  const leavesDetached = head?.state === "detached" && (action === "checkout" || action === "track" || (action === "create" && !!branch));
  const current = head?.state === "attached" ? <code>{head.name}</code> : "the detached HEAD";
  // A pull ends as one of them.
  const way = action !== "pull" ? action : prompt.rebase ? "rebase" : "merge";

  return (
    <dialog className="dialog branch-dialog" aria-labelledby="branch-title" aria-describedby="branch-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && snapshot && !invalid) onConfirm();
      }}>
        <h2 id="branch-title">{TITLES[action](name)}</h2>
        <div id="branch-body" className="conflict-confirm">
          {!snapshot && !prompt.readError && !prompt.error && <p role="status">Reading the branches…</p>}
          {snapshot && head && (
            <>
              {action === "checkout" && branch && <>
                <p>HEAD moves to <code>{branch.name}</code> at <Commit id={branch.id} />.</p>
                <p>{CARRIED}</p>
              </>}
              {action === "create" && <>
                <p>The new branch starts at {branch
                  ? <><code>{branch.name}</code> (<Commit id={branch.id} />)</>
                  : head.state !== "unborn" && <>HEAD{head.state === "attached" && <> (<code>{head.name}</code>)</>} at <Commit id={head.id} /></>}
                  {" "}and becomes the current branch.</p>
                <p>{CARRIED}</p>
              </>}
              {action === "track" && branch && <>
                <p>The new local branch starts at <code>{branch.name}</code> (<Commit id={branch.id} />), tracks it as its
                  upstream and becomes the current branch. The remote branch is not changed.</p>
                <p>{CARRIED}</p>
              </>}
              {action === "pull" && branch && <p>First, <code>{branch.name}</code> is fetched from its remote: it may then be on
                another commit than below.</p>}
              {way === "merge" && branch && head.state !== "unborn" && <>
                <p><code>{branch.name}</code> (<Commit id={branch.id} />) is merged into {current} (<Commit id={head.id} />).</p>
                <p>If they conflict, the merge stops: resolve the conflicts here, then continue it, or abort it.</p>
              </>}
              {way === "rebase" && branch && head.state !== "unborn" && <>
                <p>The commits that only {current} (<Commit id={head.id} />) has are made again, one by one and without merge commits, on
                  top of <code>{branch.name}</code> (<Commit id={branch.id} />).</p>
                <p>If one conflicts, the rebase stops: resolve the conflicts here, then continue it, skip the commit, or abort it.</p>
                <p>The commits get new ids: those that were already pushed then need a force push.</p>
              </>}
              {action === "rename" && branch && <>
                <p>Current name: <code>{branch.name}</code>{branch.current && " (the current branch: HEAD follows the new name)"}.</p>
                <p>Its commit, upstream and settings move to the new name. Refused if another branch, or settings left
                  under the new name, already use it.</p>
              </>}
              {action === "delete" && branch && <>
                <p>Branch <code>{branch.name}</code> at <Commit id={branch.id} />. Upstream: {upstreamText(branch)}.</p>
                <p>Only the local branch and its settings are deleted; no remote branch is changed.</p>
                <p>GitMiro deletes it only if every one of its commits is also on another local branch, a tag or a
                  remote-tracking branch, and Git agrees that it is merged (into its upstream, else into HEAD).
                  Otherwise nothing is deleted and the reason is shown. There is no forced delete.</p>
              </>}
              {(action === "upstream" || action === "unupstream") && branch && <>
                <p>Current upstream of <code>{branch.name}</code>: {upstreamText(branch)}.</p>
                {branch.upstream && hasConfig(branch)
                  && <p className="muted">{configText(branch)}</p>}
                <p>{action === "upstream"
                  ? "Only its upstream settings change: no branch is fetched, pushed, created or switched."
                  : "Its upstream settings are removed. No branch is deleted or switched."}</p>
              </>}
              {moved && <p>It moved since the list was shown: it now points to <Commit id={branch.id} />.</p>}
              {leavesDetached && <p>HEAD is detached: the switch is refused if its commits are on no branch, tag or
                remote-tracking branch.</p>}
              <p className="muted">Refused, with nothing changed, if the repository changes before you confirm.</p>
            </>
          )}
        </div>
        {named && <>
          <label htmlFor="branch-name">{action === "rename" ? "New name" : "Branch name"}</label>
          <input
            id="branch-name"
            value={prompt.name}
            disabled={busy || !snapshot}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </>}
        {action === "merge" && snapshot && (
          <label className="amend-option">
            <input type="checkbox" checked={prompt.fastForward} disabled={busy} onChange={(event) => onChange({ fastForward: event.target.checked })} />
            Fast-forward when possible: no merge commit if the current branch has no commit of its own
          </label>
        )}
        {action === "pull" && snapshot && <div role="radiogroup" aria-label="How to pull">
          <label className="amend-option">
            <input type="radio" name="pull" checked={!prompt.rebase} disabled={busy} onChange={() => onChange({ rebase: false })} />
            Pull with merge: a merge commit if both branches have commits of their own
          </label>
          <label className="amend-option">
            <input type="radio" name="pull" checked={prompt.rebase} disabled={busy} onChange={() => onChange({ rebase: true })} />
            Pull with rebase: no merge commit, the current branch goes on top of the other
          </label>
        </div>}
        {(way === "merge" || way === "rebase") && snapshot?.branches.local_changes && <>
          <label className="amend-option">
            <input type="checkbox" checked={prompt.autostash} disabled={busy} onChange={(event) => onChange({ autostash: event.target.checked })} />
            Put the local changes aside during the {action} (autostash)
          </label>
          <p className="muted">{prompt.autostash
            ? "They come back when it is done or aborted, unstaged for most. If they conflict with it, they stay in the stash."
            : way === "merge" ? "They stay in place. Git refuses the merge if it touches one of them, or if some are staged."
              : "Git refuses to rebase while there are some."}</p>
        </>}
        {action === "upstream" && <>
          <label htmlFor="branch-upstream">New upstream</label>
          <select id="branch-upstream" value={prompt.target} disabled={busy || !snapshot} onChange={(event) => onChange({ target: event.target.value })}>
            <option value="" disabled>Choose a branch</option>
            {(["remote", "local"] as const).map((kind) => (
              <optgroup key={kind} label={kind === "remote" ? "Remote-tracking branches" : "Local branches"}>
                {targets.filter((target) => target.refname.startsWith(kind === "remote" ? "refs/remotes/" : "refs/heads/")).map((target) => (
                  <option key={target.refname} value={target.refname}>
                    {target.name}{target.refname === branch?.upstream?.refname ? " (current)" : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </>}
        {(prompt.readError || prompt.error) && (
          <div className="branch-error">
            <p className="error-message" role="alert">{prompt.error ?? prompt.readError}</p>
            {prompt.error && <p className="muted">The repository and its branches were reloaded. Nothing is retried:
              reload to review the branch again before confirming.</p>}
            <button id="branch-reload" className="button button-secondary" type="button" disabled={busy} onClick={onReload}>
              Reload
            </button>
          </div>
        )}
        <footer>
          <p className="clone-progress" role="status">{busy ? progress : ""}</p>
          <button id="branch-cancel" className="button button-secondary" type="button" data-cancel autoFocus disabled={busy && action !== "pull"} onClick={onCancel}>
            Cancel
          </button>
          <button className="button button-primary" type="submit" disabled={busy || !snapshot || invalid}>
            {CONFIRMS[action]}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
