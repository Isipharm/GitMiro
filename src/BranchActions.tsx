import {
  type AskedAction,
  type Branch,
  type BranchInput,
  type Branches,
  type Head,
  type Lost,
  type Target,
  aheadBehindText,
  isRemote,
  shortId,
  trackingName,
  upstreamTargets,
} from "./branches";
import { showModal } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import type { IconName } from "./icons";
import { Commit as NamedCommit } from "./OperationActions";
import { RebaseSteps } from "./RebaseSteps";
import { stepsBlocker } from "./rebase-steps";

/** An open dialog: what it is about, and what the user typed or chose. */
export type BranchPrompt = Target & BranchInput & {
  action: AskedAction;
  /** What is lost, or the commits to make again, is still to read. */
  reading: boolean;
  error: string | null;
};

const DIALOGS: Record<AskedAction, { icon: IconName; confirm: string; title: (name: string) => string }> = {
  create: { icon: "branch", confirm: "Create and switch", title: () => "Create a branch" },
  rename: { icon: "branch", confirm: "Rename branch", title: (name) => `Rename ${name}` },
  upstream: { icon: "branch", confirm: "Set upstream", title: (name) => `Set the upstream of ${name}` },
  "delete-remote": { icon: "delete", confirm: "Delete remote branch", title: (name) => `Delete the remote branch ${name}?` },
  prune: { icon: "cut", confirm: "Prune branches", title: () => "Prune branches" },
  "interactive-rebase": { icon: "list", confirm: "Rebase commits", title: (name) => `Rebase the commits after ${name}` },
  reset: { icon: "undo", confirm: "Reset", title: (name) => `Reset to ${name}?` },
};

const RESETS = [
  ["soft", "Soft reset", "Keep the changes in the index (staged)"],
  ["mixed", "Mixed reset", "Keep the changes (unstaged)"],
  ["hard", "Hard", "Discard all the changes"],
] as const;

function Commit({ id }: { id: string }) {
  return <code title={id}>{shortId(id)}</code>;
}

function upstreamText({ upstream }: Branch) {
  if (!upstream) return "none";
  return upstream.gone ? `${upstream.name}, which no longer exists` : `${upstream.name} (${aheadBehindText(upstream)})`;
}

/** What the reset, or the deletion of a remote branch, loses. */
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

/** Those of `asks`. Cancel has the focus first when there is nothing to type, and Escape presses it. */
export function BranchDialog({ prompt, head, branches, busy, progress, onChange, onCancel, onConfirm }: {
  prompt: BranchPrompt;
  head: Head;
  branches: Branches;
  busy: boolean;
  progress: string;
  onChange: (change: Partial<BranchInput>) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { action, branch, commit, lost } = prompt;
  const { icon, confirm, title } = DIALOGS[action];
  const named = action === "create" || action === "rename";
  const targets = branch && action === "upstream" ? upstreamTargets(branches, branch) : [];
  const gone = action === "prune" ? branches.local.filter(({ prunable }) => prunable) : [];
  const pruned = gone.filter(({ refname }) => !prompt.kept.includes(refname)).length;
  const invalid = named ? !prompt.name || (action === "rename" && prompt.name === branch?.name)
    : action === "prune" ? !pruned
    : action === "interactive-rebase" ? stepsBlocker(prompt.steps) !== null
    : action === "upstream" ? !prompt.target || prompt.target === branch?.upstream?.refname
    : !lost;
  const current = head.state === "attached" ? <code>{head.name}</code> : "the detached HEAD";

  return (
    <dialog className={`dialog branch-dialog${action === "interactive-rebase" ? " rebase-dialog" : action === "prune" ? " prune-dialog" : ""}`} aria-labelledby="branch-title" aria-describedby="branch-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !prompt.reading && !invalid) onConfirm();
      }}>
        <DialogHeader name="branch" icon={icon} tone={icon === "delete" ? "danger" : undefined} title={title(commit ? shortId(commit.id) : branch?.name ?? "HEAD")}>
          {action === "create" && <p>The new branch starts at {branch
            ? <><code>{branch.name}</code> (<Commit id={branch.id} />)</>
            : commit ? <>“<NamedCommit commit={commit} />”</>
            : head.state !== "unborn" && <>HEAD{head.state === "attached" && <> (<code>{head.name}</code>)</>} at <Commit id={head.id} /></>}
            {" "}and becomes the current branch. The local changes stay.</p>}
          {action === "create" && branch && isRemote(branch) && <p>It follows <code>{branch.name}</code>, under another name
            than <code>{trackingName(branch)}</code>: that one clashes with a local branch.</p>}
          {action === "rename" && <p>Its upstream and its settings follow. The branch of its remote keeps its name.</p>}
          {action === "upstream" && branch && <>
            <p>Current upstream of <code>{branch.name}</code>: {upstreamText(branch)}.</p>
            <p>Only its upstream settings change: no branch is fetched, pushed, created or switched.</p>
          </>}
          {action === "delete-remote" && branch && <>
            <p>It is deleted on its remote, for everyone, at <Commit id={branch.id} />. The local branches stay.</p>
            <p className="muted">Refused, with nothing changed, if it moved there since the last fetch.</p>
          </>}
          {action === "prune" && <>
            <p>The remote branch of these local branches is gone. The selected ones are deleted, even if their commits are not merged, as happens with squash merges.</p>
            <p className="muted">Never offered: the current branch, those of other worktrees, main, master, develop and dev.</p>
          </>}
          {action === "interactive-rebase" && commit && <>
            <p>Reorder the commits by dragging, and pick what happens to each one. They are made again on top of
              “<NamedCommit commit={commit} />”, the first of the list first, without the merge commits.</p>
            <p>At a commit to edit, or if one conflicts, the rebase stops: change the commit or resolve the conflicts here, then
              continue it, skip the commit, or abort it.</p>
            <p>The commits get new ids: those that were already pushed then need a force push.</p>
          </>}
          {action === "reset" && commit && head.state !== "unborn" && <p>{current} {head.id === commit.id ? "stays at"
            : <>moves from <Commit id={head.id} /> to</>} “<NamedCommit commit={commit} />”.</p>}
          {prompt.reading && <p role="status">{action === "interactive-rebase" ? "Reading the commits…" : "Reading what would be lost…"}</p>}
        </DialogHeader>
        {named && <>
          <label htmlFor="branch-name">{action === "rename" ? "New name" : "Branch name"}</label>
          <input
            id="branch-name"
            data-first
            value={prompt.name}
            disabled={busy}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </>}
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
        {action === "reset" && <div className="choices" role="radiogroup" aria-label="What becomes of the changes">
          {RESETS.map(([reset, title, result]) => (
            <label key={reset}>
              <input type="radio" name="reset" checked={prompt.reset === reset} disabled={busy} onChange={() => onChange({ reset })} />
              <span>{title}<small>{result}</small></span>
            </label>
          ))}
        </div>}
        {action === "interactive-rebase" && !prompt.reading && <RebaseSteps steps={prompt.steps} busy={busy} onChange={(steps) => onChange({ steps })} />}
        {lost && <div role="status"><Losses lost={lost} reset={action === "reset" ? prompt.reset : undefined} /></div>}
        {action === "upstream" && <>
          <label htmlFor="branch-upstream">New upstream</label>
          <select id="branch-upstream" data-first value={prompt.target} disabled={busy} onChange={(event) => onChange({ target: event.target.value })}>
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
        {prompt.error && <p className="error-message" role="alert">{prompt.error}</p>}
        <footer>
          <p className="clone-progress" role="status">{busy ? progress : gone.length ? `${pruned} of ${gone.length} selected` : ""}</p>
          <button id="branch-cancel" className="button button-secondary" type="button" data-cancel data-first disabled={busy} onClick={onCancel}>Cancel</button>
          <button
            className={`button ${action === "delete-remote" || (action === "reset" && prompt.reset === "hard") ? "button-danger" : "button-primary"}`}
            type="submit"
            disabled={busy || prompt.reading || invalid}
          >
            {pruned ? `Prune ${pruned} branch${pruned === 1 ? "" : "es"}` : confirm}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
