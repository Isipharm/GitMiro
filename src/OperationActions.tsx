// GM-111: the banner of the Git operation in progress, what its Continue, Skip or Abort would lose, and the result of the last
// one. Everything shown comes from Rust; the words are in operations.ts.
import { useState } from "react";
import { showOnCancel } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Icon } from "./icons";
import {
  ACTION_LABEL,
  type Action,
  type CommitRef,
  type Conflict,
  type OperationState,
  type ResultView,
  actionLabel,
  availability,
  branchName,
  conflictCount,
  conflictText,
  operationName,
  operationTitle,
  progressText,
  stoppedCommits,
} from "./operations";
import { shortId } from "./branches";

export function Commit({ commit, full = false }: { commit: CommitRef; full?: boolean }) {
  return <><code title={commit.id}>{full ? commit.id : shortId(commit.id)}</code> {commit.subject || <span className="muted">(no message)</span>}</>;
}

/** Shown above the panes as long as an operation (or a conflict) is there, whatever the panes show, as in the original app: what
 * is going on and with what, what to do now, and the actions. Git's own facts are one click away. */
export function OperationBanner({ state, offered, heading, instruction, branch, showResolve, busy, onAction, onResolve }: {
  state: OperationState;
  offered: Action[];
  heading: string;
  instruction: string;
  /** The checked-out branch, for the operations that do not record theirs. */
  branch: string;
  /** When nothing else on the page leads to the conflicts. */
  showResolve: boolean;
  busy: boolean;
  onAction: (action: Action, opener: HTMLElement) => void;
  onResolve: (conflict: Conflict) => void;
}) {
  const [open, setOpen] = useState(false);
  const actions = availability(state, offered);
  const commits = stoppedCommits(state);
  const rebase = state.kind === "rebase" ? state : null;
  const conflicts = state.conflicts.length > 0;
  const title = operationTitle(state);
  const facts = [rebase ? (rebase.branch ? branchName(rebase.branch) : "detached HEAD") : branch, progressText(state), conflicts && conflictCount(state)];
  return (
    <section className="operation-banner" aria-labelledby="operation-title">
      <div className="operation-summary">
        <Icon name="warning" size={20} />
        <div className="operation-text">
          {/* The name of the operation and its facts, for who does not see the rest of the page. */}
          <h2 id="operation-title" className={heading === title ? undefined : "visually-hidden"}>{title}</h2>
          <p className="visually-hidden">{facts.filter(Boolean).join(" ")}</p>
          {heading !== title && <p className="operation-heading" title={heading}>{heading}</p>}
          <p role="status">{instruction}</p>
        </div>
        <div className="operation-actions">
          <button
            className="operation-toggle operation-more"
            type="button"
            aria-label="Details"
            title="Details"
            aria-expanded={open}
            aria-controls="operation-details"
            onClick={() => setOpen(!open)}
          >
            <Icon name="more_vert" />
          </button>
          {conflicts && showResolve && (
            <button id="operation-resolve" className="button button-secondary" type="button" disabled={busy} onClick={() => onResolve(state.conflicts[0])}>
              Resolve conflicts
            </button>
          )}
          {actions.filter((shown) => shown.state === "available" || shown.state === "waiting").map(({ action, reason, state: availability }) => (
            <button
              key={action}
              id={`operation-${action}`}
              className={`button ${action === "continue" ? "button-primary" : action === "abort" ? "button-danger" : "button-secondary"}`}
              type="button"
              title={reason ?? undefined}
              disabled={busy || availability === "waiting"}
              aria-describedby={reason ? `operation-${action}-reason` : undefined}
              onClick={(event) => onAction(action, event.currentTarget)}
            >
              {actionLabel(action, state)}
            </button>
          ))}
        </div>
      </div>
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

/** Asks before an action loses what the operation did not bring: the paths `losses`. Opened on Cancel, which Escape presses. */
export function LossesDialog({ action, state, losses, busy, onCancel, onConfirm }: {
  action: Action;
  state: OperationState;
  losses: string[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const label = actionLabel(action, state);
  return (
    <dialog className="dialog discard-dialog" aria-labelledby="losses-title" aria-describedby="losses-body" ref={showOnCancel}>
      <DialogHeader name="losses" icon={action === "abort" ? "undo" : "warning"} tone="danger" title={`${label} and lose changes?`}>
        <p>What these files hold now is not part of the {operationName(state)}, and nothing else keeps it.</p>
        <p className="error-message">It is lost. This cannot be undone.</p>
      </DialogHeader>
      <ul className="operation-list discard-files" aria-label="Files that are lost" tabIndex={0}>
        {losses.map((path) => <li key={path}><code>{path}</code></li>)}
      </ul>
      <footer>
        <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
        <button id="losses-confirm" className="button button-danger" type="button" disabled={busy} onClick={onConfirm}>{label}</button>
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
        {view.output && (
          <button className="operation-toggle" type="button" aria-expanded={output} aria-controls="operation-output" onClick={() => setOutput(!output)}>
            {output ? "Hide Git's output" : "Git's output"}
          </button>
        )}
        {view.tone !== "done" && <button id="operation-refresh" className="button button-secondary" type="button" disabled={busy} onClick={onRefresh}>Refresh</button>}
        <button className="button button-secondary" type="button" onClick={onDismiss}>Dismiss</button>
      </div>
      {output && view.output && <pre id="operation-output" className="operation-message" tabIndex={0}>{view.output}</pre>}
    </section>
  );
}
