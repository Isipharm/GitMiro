// GM-111: the banner of the Git operation in progress, the confirmation of its Continue, Skip and Abort, and the result
// of the last one. Everything shown comes from Rust; the words are in operations.ts.
import { type MouseEvent, useState } from "react";
import { showModal } from "./dialog";
import {
  ACTION_LABEL,
  type Action,
  CERTAINTY_LABEL,
  type CommitRef,
  type Conflict,
  type EffectGroup,
  NO_BACKUP,
  type OperationPrompt,
  type OperationState,
  PREVIEW_PATHS,
  type ResultView,
  actionText,
  availability,
  branchName,
  confirmable,
  conflictCount,
  conflictText,
  effectGroups,
  groupSummary,
  operationName,
  operationTitle,
  progressText,
  promptTitle,
  riskText,
  singleRevert,
  stopText,
  stoppedCommits,
} from "./operations";
import { shortId } from "./branches";

export function Commit({ commit, full = false }: { commit: CommitRef; full?: boolean }) {
  return <><code title={commit.id}>{full ? commit.id : shortId(commit.id)}</code> {commit.subject ?? <span className="muted">(no message)</span>}</>;
}

/** A text button that shows or hides a region below it. */
function Toggle({ open, controls, onToggle, children }: { open: boolean; controls: string; onToggle: () => void; children: string }) {
  return <button className="operation-toggle" type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle}>{children}</button>;
}

/** Shown above the panes as long as an operation (or a conflict) is there, whatever the panes show. Two lines: what, where
 * and the actions; then the commit and what to do. Git's own facts are one click away. */
export function OperationBanner({ state, offered, branch, busy, busyReason, onAction, onResolve }: {
  state: OperationState;
  offered: Action[];
  /** The checked-out branch, for the operations that do not record theirs. */
  branch: string;
  busy: boolean;
  busyReason: string | undefined;
  onAction: (action: Action, event: MouseEvent<HTMLButtonElement>) => void;
  onResolve: (conflict: Conflict) => void;
}) {
  const [open, setOpen] = useState(false);
  const actions = availability(state, offered);
  const progress = progressText(state);
  const commits = stoppedCommits(state);
  const rebase = state.kind === "rebase" ? state : null;
  const instruction = stopText(state);
  const conflicts = state.conflicts.length > 0;
  return (
    <section className="operation-banner" aria-labelledby="operation-title">
      <div className="operation-summary">
        <h2 id="operation-title">{operationTitle(state)}</h2>
        <span className="branch-label">{rebase ? (rebase.branch ? branchName(rebase.branch) : "detached HEAD") : branch}</span>
        {progress && <span className="operation-fact">{progress}</span>}
        {conflicts && <span className="operation-fact operation-conflict-count">{conflictCount(state)}</span>}
        <div className="operation-actions">
          {conflicts && (
            <button id="operation-resolve" className="button button-secondary" type="button" disabled={busy} title={busyReason} onClick={() => onResolve(state.conflicts[0])}>
              Resolve conflicts
            </button>
          )}
          {actions.filter(({ state }) => state === "available" || state === "waiting").map(({ action, state, reason }) => (
            <button
              key={action}
              id={`operation-${action}`}
              className={`button ${action === "continue" ? "button-primary" : action === "abort" ? "button-danger" : "button-secondary"}`}
              type="button"
              title={busyReason ?? reason ?? undefined}
              disabled={busy || state === "waiting"}
              aria-describedby={reason ? `operation-${action}-reason` : undefined}
              onClick={(event) => onAction(action, event)}
            >
              {ACTION_LABEL[action]}…
            </button>
          ))}
        </div>
      </div>
      <p className="operation-line">
        {commits.length > 0 && <span className="operation-commit">
          {state.kind === "merge" ? "Merging " : state.kind === "revert" ? "Reverting " : state.kind === "cherry_pick" ? "Picking " : ""}
          <Commit commit={commits[0]} />
          {commits.length > 1 && ` and ${commits.length - 1} more`}
        </span>}
        <span role="status">{instruction}</span>
        <Toggle open={open} controls="operation-details" onToggle={() => setOpen(!open)}>
          {`${open ? "Hide details" : "Details"}${conflicts ? " and conflicted files" : ""}`}
        </Toggle>
      </p>
      {state.index_locked && (
        <p className="error-message">index.lock exists: another Git process is writing, or one crashed. GitMiro never removes it.</p>
      )}
      {actions.filter(({ reason }) => reason).map(({ action, state, reason }) => state === "waiting" || instruction.includes(reason ?? "")
        // Said by the instruction: kept for the button's description only.
        ? <span className="visually-hidden" id={`operation-${action}-reason`} key={action}>{ACTION_LABEL[action]}: {reason}</span>
        : (
          <p className="muted" id={`operation-${action}-reason`} key={action}>
            <strong>{ACTION_LABEL[action]} {state === "inapplicable" ? "has nothing to do" : "unavailable"}</strong>: {reason}
          </p>
        ))}
      {open && (
        <div id="operation-details">
          {conflicts && (
            <ul className="operation-list" aria-label="Conflicted files">
              {state.conflicts.map((conflict) => (
                <li key={conflict.path_bytes.join(",")}>
                  <code>{conflict.path}</code>
                  <span className="muted">{conflictText(conflict)} ({conflict.code})</span>
                  <button className="status-action" type="button" disabled={busy} aria-label={`Resolve ${conflict.path}`} onClick={() => onResolve(conflict)}>Resolve</button>
                </li>
              ))}
            </ul>
          )}
          <dl className="operation-facts">
            {(state.kind === "ambiguous" || state.kind === "unknown") && <div><dt>What Git shows</dt><dd>{state.reason}</dd></div>}
            {singleRevert(state) && (
              <div><dt>Why no Continue</dt><dd>A revert and a <code>revert --no-commit</code> leave the same state, so GitMiro cannot tell whether Git should create a commit.</dd></div>
            )}
            {commits.map((commit) => <div key={commit.id}><dt>Commit</dt><dd><Commit commit={commit} full /></dd></div>)}
            {rebase && <>
              <div><dt>Onto</dt><dd><Commit commit={rebase.onto} full /></dd></div>
              <div><dt>Before the rebase</dt><dd><code>{rebase.orig_head}</code></dd></div>
              {rebase.command && <div><dt>Step command</dt><dd><code>{rebase.command}</code></dd></div>}
            </>}
            {(state.kind === "merge" || state.kind === "rebase") && state.autostash && <div><dt>Autostash</dt><dd>Git set local changes aside when it started.</dd></div>}
            {state.bisect && state.kind !== "bisect" && <div><dt>Bisect</dt><dd>A bisect is also in progress.</dd></div>}
            {state.markers.length > 0 && <div><dt>Git files</dt><dd><code>{state.markers.join(", ")}</code></dd></div>}
          </dl>
        </div>
      )}
    </section>
  );
}

// Focused here: React does not render autoFocus as an attribute, and showModal() would pick the first focusable element.
function showPrompt(dialog: HTMLDialogElement | null) {
  showModal(dialog);
  dialog?.querySelector<HTMLElement>("#operation-cancel")?.focus();
}

/** One group of affected paths: the first ones, and every one on demand. Nothing is cut: a path wraps. */
function EffectGroupView({ group }: { group: EffectGroup }) {
  const [all, setAll] = useState(false);
  const count = group.paths.length;
  const shown = all ? group.paths : group.paths.slice(0, PREVIEW_PATHS);
  const id = `operation-effects-${group.id}`;
  return (
    <section className={`operation-effects operation-effects-${group.certainty}`} aria-label={group.title}>
      <h3>{group.title} ({count}) <span className="operation-certainty">{CERTAINTY_LABEL[group.certainty]}</span></h3>
      <p>{group.text}</p>
      <ul className="operation-list" id={id} aria-label={`${group.title}, ${count}`}>
        {shown.map((effect) => <li key={effect.path_bytes.join(",")}><code>{effect.path}</code></li>)}
      </ul>
      {count > PREVIEW_PATHS && (
        <Toggle open={all} controls={id} onToggle={() => setAll(!all)}>
          {all ? `Show the first ${PREVIEW_PATHS} only` : `Show all ${count} files (${count - PREVIEW_PATHS} more)`}
        </Toggle>
      )}
    </section>
  );
}

/** The confirmation. Opening it only reads; Cancel has the focus first and Escape presses it, except while Git runs (it
 * cannot be stopped then). There is no form: Enter never confirms from a field. The title and the buttons stay in view;
 * the body, and only the body, scrolls. */
export function OperationDialog({ prompt, state, noIdentity, onChange, onCancel, onConfirm, onReload }: {
  prompt: OperationPrompt;
  /** The operation shown before the preparation answers. */
  state: OperationState;
  noIdentity: boolean;
  onChange: (change: Partial<Pick<OperationPrompt, "message" | "acknowledged">>) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onReload: () => void;
}) {
  const { action, preparation, running } = prompt;
  const operation = preparation?.operation ?? state;
  const refused = !!preparation?.refusals.length;
  const progress = preparation && progressText(operation);
  const reinforced = !!preparation?.token && preparation.level !== "standard";
  const label = action === "skip" ? "Skip this step" : `${ACTION_LABEL[action]} ${operationName(operation)}`;
  const groups = preparation && !refused ? effectGroups(preparation) : [];
  const [heading, ...rest] = prompt.error?.split("\n") ?? [];
  return (
    <dialog className="dialog operation-dialog" aria-labelledby="operation-dialog-title" aria-describedby="operation-dialog-text" ref={showPrompt}>
      <h2 id="operation-dialog-title">{promptTitle(action, operation)}</h2>
      <div className="operation-dialog-body">
        {!preparation && !prompt.error && <p id="operation-dialog-text" role="status">Reading the repository…</p>}
        {prompt.error && (
          <div id="operation-dialog-text" role="alert">
            <p className="error-message"><strong>{heading}</strong></p>
            {rest.map((line) => <p key={line}>{line}</p>)}
          </div>
        )}
        {preparation && refused && (
          <div id="operation-dialog-text" role="alert">
            <p><strong>{ACTION_LABEL[action]} is not possible now. Nothing was changed.</strong></p>
            {preparation.refusals.map((refusal) => <p className="error-message" key={refusal.code}>{refusal.message}</p>)}
          </div>
        )}
        {preparation && !refused && <p id="operation-dialog-text">{actionText(preparation)}</p>}
        {preparation && !refused && (preparation.risks.length > 0 || groups.length > 0 || action !== "continue") && <>
          <h3>Before you confirm</h3>
          <ul className="operation-risks">
            {preparation.risks.map((risk) => <li key={risk.code}>{riskText(risk)}</li>)}
            {groups.map((group) => <li key={group.id}>{groupSummary(group)}</li>)}
            {action !== "continue" && <li><strong>{NO_BACKUP}</strong></li>}
          </ul>
        </>}
        {preparation && (
          <dl className="operation-facts">
            <div><dt>Repository</dt><dd><code>{preparation.repository}</code></dd></div>
            <div><dt>HEAD</dt><dd>{preparation.head_ref ? <code>{branchName(preparation.head_ref)}</code> : "detached"}{preparation.head && <> at <code>{preparation.head}</code></>}</dd></div>
            {operation.kind === "rebase" && <div><dt>Rebased branch</dt><dd>{operation.branch ? <code>{branchName(operation.branch)}</code> : "none (detached HEAD)"}</dd></div>}
            {progress && <div><dt>Progress</dt><dd>{progress}</dd></div>}
            {stoppedCommits(operation).map((commit) => <div key={commit.id}><dt>Commit</dt><dd><Commit commit={commit} full /></dd></div>)}
            {preparation.command && <div><dt>Git command</dt><dd><code>{preparation.command}</code></dd></div>}
          </dl>
        )}
        {preparation && !refused && <>
          {action === "continue" && preparation.message_editable && <>
            <label htmlFor="operation-message">Commit message</label>
            <textarea id="operation-message" rows={5} value={prompt.message} disabled={running} onChange={(event) => onChange({ message: event.target.value })} />
            <p className="muted">Git removes the lines that start with # when it commits.</p>
          </>}
          {action === "continue" && !preparation.message_editable && preparation.message && <>
            <h3>Commit message (kept as it is)</h3>
            <pre className="operation-message" tabIndex={0}>{preparation.message}</pre>
          </>}
          {action === "continue" && noIdentity && (
            <div className="operation-identity" role="note">
              <p className="error-message">No author name and email are set in this repository or in your global configuration: Git will likely refuse to commit.</p>
              <p>
                GitMiro cannot set them during an operation. Set them in a terminal (<code>git config user.name "Your Name"</code> and{" "}
                <code>git config user.email you@example.com</code>), then check again.{" "}
                <button id="operation-identity-reload" className="operation-toggle" type="button" disabled={running} onClick={onReload}>Check again</button>
              </p>
            </div>
          )}
          {groups.map((group) => <EffectGroupView group={group} key={group.id} />)}
        </>}
      </div>
      <footer>
        {reinforced && (
          <label className="amend-option operation-acknowledge">
            <input id="operation-acknowledge" type="checkbox" checked={prompt.acknowledged} disabled={running} onChange={(event) => onChange({ acknowledged: event.target.checked })} />
            I have read what this action affects.
          </label>
        )}
        <p id="operation-progress" className="clone-progress" role="status" tabIndex={-1}>
          {running ? `Running ${preparation?.command ?? "Git"}… It cannot be cancelled.` : ""}
        </p>
        <button id="operation-cancel" className="button button-secondary" type="button" data-cancel disabled={running} onClick={onCancel}>
          {refused || prompt.error ? "Close" : "Cancel"}
        </button>
        {refused || prompt.error ? (
          <button id="operation-reload" className="button button-secondary" type="button" onClick={onReload}>Check again</button>
        ) : (
          <button
            id="operation-confirm"
            className={`button ${reinforced || action === "abort" ? "button-danger" : "button-primary"}`}
            type="button"
            disabled={!confirmable(prompt)}
            onClick={onConfirm}
          >
            {label}
          </button>
        )}
      </footer>
    </dialog>
  );
}

const TONE_LABEL: Record<ResultView["tone"], string> = { done: "Done", stopped: "Attention", failed: "Problem" };

/** What the last action did, in one paragraph. It stays through every refresh, until it is dismissed, replaced, or the
 * repository changes. */
export function OperationResult({ view, busy, onRefresh, onDismiss }: {
  view: ResultView;
  busy: boolean;
  onRefresh: () => void;
  onDismiss: () => void;
}) {
  const [output, setOutput] = useState(false);
  return (
    <section className={`operation-result operation-result-${view.tone}`} aria-labelledby="operation-result-title">
      <div className="operation-result-text">
        <h2 id="operation-result-title" tabIndex={-1}><span className="operation-certainty">{TONE_LABEL[view.tone]}</span> {view.title}</h2>
        {view.lines.length > 0 && <p>{view.lines.join(" ")}</p>}
      </div>
      <div className="operation-actions">
        {view.output && <Toggle open={output} controls="operation-output" onToggle={() => setOutput(!output)}>{output ? "Hide Git's output" : "Git's output"}</Toggle>}
        {view.tone !== "done" && <button id="operation-refresh" className="button button-secondary" type="button" disabled={busy} onClick={onRefresh}>Refresh</button>}
        <button className="button button-secondary" type="button" onClick={onDismiss}>Dismiss</button>
      </div>
      {output && view.output && <pre id="operation-output" className="operation-message" tabIndex={0}>{view.output}</pre>}
    </section>
  );
}
