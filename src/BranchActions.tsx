import type { MouseEvent } from "react";
import {
  ACTION_LABELS,
  type Branch,
  type BranchAction,
  type BranchInput,
  type BranchRequest,
  type Head,
  type Lost,
  type Snapshot,
  actionBlocker,
  aheadBehindText,
  branchActions,
  configText,
  hasConfig,
  shortId,
  startedBy,
  trackingText,
  upstreamTargets,
} from "./branches";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import type { IconName } from "./icons";
import { Commit as NamedCommit } from "./OperationActions";
import { RebaseSteps } from "./RebaseSteps";
import { stepsBlocker } from "./rebase-steps";
import { FETCH_RUNNING } from "./RemoteActions";

/** A confirmation: what it was opened on, its fresh read (null while reading), and what the user typed or chose. */
export type BranchPrompt = BranchRequest & BranchInput & {
  snapshot: Snapshot | null;
  /** The read failed, or the target no longer accepts the action: nothing can be confirmed. */
  readError: string | null;
  /** The confirmed action failed (the repository was reloaded): a new read and confirmation are needed. */
  error: string | null;
};

type OnAction = (action: BranchAction, event: MouseEvent<HTMLButtonElement>) => void;

/** Each action, disabled with its reason when there is one. */
export function ActionButtons({ actions, blocker, busy, onAction }: {
  actions: BranchAction[];
  blocker: (action: BranchAction) => string | null;
  busy: boolean;
  onAction: OnAction;
}) {
  return (
    <div className="branch-actions">
      {actions.map((action) => (
        <button
          key={action}
          className="status-action"
          type="button"
          title={blocker(action) ?? undefined}
          disabled={busy || blocker(action) !== null}
          onClick={(event) => onAction(action, event)}
        >
          {ACTION_LABELS[action]}…
        </button>
      ))}
    </div>
  );
}

/** Shown under the selected branch of the sidebar: its state and every action. */
export function BranchDetails({ branch, head, busy, fetching, onAction }: {
  branch: Branch;
  head: Head;
  busy: boolean;
  fetching: boolean;
  onAction: OnAction;
}) {
  const tracking = trackingText(branch);
  const actions = branchActions(branch);
  return (
    <div className="branch-details" role="group" aria-label={`Branch ${branch.name}`}>
      <p>{branch.current ? "Current branch at" : "At"} <code title={branch.id}>{shortId(branch.id)}</code></p>
      {tracking && <p>{tracking}</p>}
      {branch.worktree && <p>Checked out in another worktree: <code>{branch.worktree}</code></p>}
      {actions.length > 0 && (
        <ActionButtons
          actions={actions}
          blocker={(action) => actionBlocker(action, branch, head) ?? (action === "pull" && fetching ? FETCH_RUNNING : null)}
          busy={busy}
          onAction={onAction}
        />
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
  "delete-remote": (name) => `Delete the remote branch ${name}?`,
  prune: () => "Prune branches",
  detach: (name) => `Check out ${name}?`,
  "interactive-rebase": (name) => `Rebase the commits after ${name}`,
  "cherry-pick": (name) => `Cherry-pick ${name}?`,
  revert: (name) => `Revert ${name}?`,
  reset: (name) => `Reset to ${name}?`,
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
  "delete-remote": "Delete remote branch",
  prune: "Prune branches",
  detach: "Check out commit",
  "interactive-rebase": "Rebase commits",
  "cherry-pick": "Cherry-pick commit",
  revert: "Revert commit",
  reset: "Reset",
};

const ICONS: Record<BranchAction, IconName> = {
  checkout: "start",
  create: "branch",
  track: "branch",
  pull: "download",
  merge: "merge",
  rebase: "branch",
  rename: "branch",
  delete: "delete",
  upstream: "branch",
  unupstream: "branch",
  "delete-remote": "delete",
  prune: "cut",
  detach: "start",
  "interactive-rebase": "list",
  "cherry-pick": "copy_all",
  revert: "revert",
  reset: "undo",
};

const RESETS = [
  ["soft", "Soft reset", "Keep the changes in the index (staged)"],
  ["mixed", "Mixed reset", "Keep the changes (unstaged)"],
  ["hard", "Hard", "Discard all the changes"],
] as const;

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

function Choice({ name, title, checked, disabled, onChoose, children }: {
  name: string; title: string; checked: boolean; disabled: boolean; onChoose: () => void; children: string;
}) {
  return (
    <label>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChoose} />
      <span>{title}<small>{children}</small></span>
    </label>
  );
}

/** What the reset, or the deletion of a remote branch, loses, as Rust read it for this dialog. */
function Losses({ lost: { commit_count, commits, staged, files }, reset }: { lost: Lost; reset?: BranchInput["reset"] }) {
  const paths = reset ? { soft: [], mixed: staged, hard: files }[reset] : [];
  const these = paths.length === 1 ? "this file" : `these ${paths.length} files`;
  return <>
    {commit_count > 0 && <>
      <p>{commit_count === 1 ? "This commit is on no other branch nor tag: Git only keeps it for a while"
        : `These ${commit_count} commits are on no other branch nor tag: Git only keeps them for a while`}{reset && " (reflog)"}.</p>
      <ul className="operation-list discard-files" aria-label="Commits left behind" tabIndex={0}>
        {commits.map((commit) => <li key={commit.id}><span><NamedCommit commit={commit} /></span></li>)}
        {commit_count > commits.length && <li>and {commit_count - commits.length} more</li>}
      </ul>
    </>}
    {paths.length > 0 ? <>
      <p className="error-message">{reset === "hard" ? `The local changes of ${these} are lost. This cannot be undone.`
        : `The staged version of ${these} is lost: only the one on disk stays.`}</p>
      <ul className="operation-list discard-files" aria-label="Files whose changes are lost" tabIndex={0}>
        {paths.map((path) => <li key={path}><code>{path}</code></li>)}
      </ul>
    </> : reset === "hard" && <p>There are no local changes to lose.</p>}
  </>;
}

/** Every branch confirmation. Nothing runs before the confirm button; Cancel has the focus first and Escape presses
 * it, except while the action runs (it cannot be stopped then, unless it talks to a remote). */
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
  const commit = snapshot?.commit;
  const head = snapshot?.branches.head;
  const name = prompt.commit ? shortId(prompt.commit.id) : branch?.name ?? prompt.refname?.replace(/^refs\/(heads|remotes)\//, "") ?? "HEAD";
  const named = action === "create" || action === "track" || action === "rename";
  const targets = snapshot && branch && action === "upstream" ? upstreamTargets(snapshot.branches, branch) : [];
  const gone = action === "prune" && snapshot?.branches.local.filter(({ prunable }) => prunable) || [];
  const pruned = gone.filter(({ refname }) => !prompt.kept.includes(refname)).length;
  const invalid = named ? !prompt.name || (action === "rename" && prompt.name === branch?.name)
    : action === "prune" ? !pruned
    : action === "interactive-rebase" ? stepsBlocker(prompt.steps) !== null
    : action === "upstream" && (!prompt.target || prompt.target === branch?.upstream?.refname);
  const moved = branch && prompt.shownId && prompt.shownId !== branch.id;
  const leavesDetached = head?.state === "detached"
    && (action === "checkout" || action === "track" || action === "detach" || (action === "create" && !!(branch || commit)));
  const current = head?.state === "attached" ? <code>{head.name}</code> : "the detached HEAD";
  const way = startedBy(action, prompt);

  return (
    <dialog className={`dialog branch-dialog${action === "interactive-rebase" ? " rebase-dialog" : action === "prune" ? " prune-dialog" : ""}`} aria-labelledby="branch-title" aria-describedby="branch-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && snapshot && !invalid) onConfirm();
      }}>
        <DialogHeader name="branch" icon={ICONS[action]} tone={ICONS[action] === "delete" ? "danger" : undefined} title={TITLES[action](name)}>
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
                  : commit ? <>“<NamedCommit commit={commit} />”</>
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
              {action === "detach" && commit && <>
                <p>HEAD moves to “<NamedCommit commit={commit} />”, on no branch: create one there before committing.</p>
                <p>{CARRIED}</p>
              </>}
              {action === "interactive-rebase" && commit && <>
                <p>Reorder the commits by dragging, and pick what happens to each one. They are made again on top of
                  “<NamedCommit commit={commit} />”, the first of the list first, without the merge commits.</p>
                <p>At a commit to edit, or if one conflicts, the rebase stops: change the commit or resolve the conflicts here, then
                  continue it, skip the commit, or abort it.</p>
                <p>The commits get new ids: those that were already pushed then need a force push.</p>
              </>}
              {(action === "cherry-pick" || action === "revert") && commit && head.state !== "unborn" && <>
                <p>The changes of “<NamedCommit commit={commit} />” are {action === "revert" ? "undone" : "made again"} on {current} (<Commit
                  id={head.id} />), by a new commit.</p>
                <p>If they conflict, the {action} stops: resolve the conflicts here, then continue it, or abort it.</p>
                {snapshot.branches.local_changes && <p>The local changes stay in place. Git refuses the {action} if it touches one of
                  them, or if some are staged.</p>}
              </>}
              {action === "reset" && commit && head.state !== "unborn" && <p>{current} {head.id === commit.id ? "stays at"
                : <>moves from <Commit id={head.id} /> to</>} “<NamedCommit commit={commit} />”.</p>}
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
              {action === "delete-remote" && branch && <>
                <p>It is deleted on its remote, for everyone, at <Commit id={branch.id} />. The local branches stay.</p>
                <p className="muted">Refused, with nothing changed, if it moved there since the last fetch.</p>
              </>}
              {action === "prune" && <>
                <p>{gone.length ? "The remote branch of these local branches is gone. The selected ones are deleted, even if their commits are not merged, as happens with squash merges."
                  : "Nothing to prune: no local branch lost its remote branch."}</p>
                <p className="muted">Never offered: the current branch, those of other worktrees, main, master, develop and dev.</p>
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
              {action !== "delete-remote" && <p className="muted">Refused, with nothing changed, if the repository changes before you confirm.</p>}
            </>
          )}
        </DialogHeader>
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
        {action === "pull" && snapshot && <div className="choices" role="radiogroup" aria-label="How to pull">
          <Choice name="pull" title="Pull with merge" checked={!prompt.rebase} disabled={busy} onChoose={() => onChange({ rebase: false })}>
            A merge commit if both branches have commits of their own
          </Choice>
          <Choice name="pull" title="Pull with rebase" checked={prompt.rebase} disabled={busy} onChoose={() => onChange({ rebase: true })}>
            No merge commit, the current branch goes on top of the other
          </Choice>
        </div>}
        {gone.length > 0 && <ul className="prune-list" aria-label="Branches to delete">
          {gone.map(({ refname, name, id }) => <li key={refname}>
            <label className="amend-option">
              <input
                type="checkbox"
                checked={!prompt.kept.includes(refname)}
                disabled={busy}
                onChange={({ target }) => onChange({ kept: target.checked ? prompt.kept.filter((kept) => kept !== refname) : [...prompt.kept, refname] })}
              />
              <span><code>{name}</code> at <Commit id={id} /></span>
            </label>
          </li>)}
        </ul>}
        {action === "reset" && snapshot && <div className="choices" role="radiogroup" aria-label="What becomes of the changes">
          {RESETS.map(([reset, title, result]) => (
            <Choice name="reset" title={title} checked={prompt.reset === reset} disabled={busy} onChoose={() => onChange({ reset })} key={reset}>{result}</Choice>
          ))}
        </div>}
        {snapshot?.steps && <RebaseSteps steps={prompt.steps} busy={busy} onChange={(steps) => onChange({ steps })} />}
        {snapshot?.lost && <div role="status">
          <Losses lost={snapshot.lost} reset={action === "reset" ? prompt.reset : undefined} />
        </div>}
        {(way === "merge" || way === "rebase") && snapshot?.branches.local_changes && <>
          <label className="amend-option">
            <input type="checkbox" checked={prompt.autostash} disabled={busy} onChange={(event) => onChange({ autostash: event.target.checked })} />
            Put the local changes aside during the {action === "pull" ? action : way} (autostash)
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
          <p className="clone-progress" role="status">{busy ? progress : gone.length ? `${pruned} of ${gone.length} selected` : ""}</p>
          <button id="branch-cancel" className="button button-secondary" type="button" data-cancel autoFocus
            disabled={busy && action !== "pull" && action !== "delete-remote"} onClick={onCancel}>
            Cancel
          </button>
          <button
            className={`button ${action === "delete" || action === "delete-remote" || (action === "reset" && prompt.reset === "hard") ? "button-danger" : "button-primary"}`}
            type="submit"
            disabled={busy || !snapshot || invalid}
          >
            {pruned ? `Prune ${pruned} branch${pruned === 1 ? "" : "es"}` : CONFIRMS[action]}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
