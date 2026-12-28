// Issue #69: the submodules in the sidebar, what the selected one offers, and the dialogs that add or delete one.
import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { holds } from "./changed-files";
import { cloneFolderName } from "./clone";
import { showModal, showOnCancel } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import type { StatusEntry } from "./diff-selection";
import type { MenuGroups } from "./menus";
import { newOperationId, shortId } from "./remotes";
import { Section } from "./SidePanel";
import {
  type Losses,
  type Submodule,
  type SubmoduleAction,
  STATES,
  lossesText,
  missing,
  submoduleStates,
} from "./submodules";

/** The submodules of the repository at `path`, read again with each new `status`; null until they are. */
export function useSubmodules(path?: string, status?: object) {
  const [read, setRead] = useState<{ path?: string; list: Submodule[]; error: string | null } | null>(null);
  const latest = useRef(0);
  async function reload() {
    const request = ++latest.current;
    if (!path) return;
    const answer = await invoke<Submodule[]>("list_submodules", { path }).then(
      (list) => ({ path, list, error: null }),
      (error) => ({ path, list: [], error: String(error) }),
    );
    if (request === latest.current) setRead(answer);
  }
  useEffect(() => void reload(), [path, status]);
  return { read: read?.path === path ? read : null, reload };
}

type Step = { text: string; action: SubmoduleAction };
type Run = { text: string; cancelling: boolean };

/** The sections above may push the panel out of sight. Stable, so React calls it only when the panel mounts. */
const bringIntoView = (panel: HTMLElement | null) => panel?.scrollIntoView({ block: "nearest" });

export function SubmoduleActions({ path, filter, submodules: { read, reload }, changes, busy, bring, onNetwork, onStep, onFinished, onFocus, onOpen, onMenu }: {
  path: string;
  /** Of the side panel. */
  filter: string;
  submodules: ReturnType<typeof useSubmodules>;
  /** The unstaged changes of the repository. */
  changes: StatusEntry[];
  busy: boolean;
  /** The repository was just cloned with its submodules, which are still to download. */
  bring: boolean;
  /** Nothing else changes the repository while an action runs. */
  onNetwork: (busy: boolean) => void;
  onStep: (text: string) => void;
  onFinished: (path: string, message: string) => void;
  /** Where the focus goes once the action is done, if it was lost. */
  onFocus: (target: () => HTMLElement | null | undefined) => void;
  onOpen: (submodule: string) => void;
  onMenu: (event: MouseEvent, label: string, groups: MenuGroups) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"add" | Submodule | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const opener = useRef<HTMLElement | null>(null);
  const operation = useRef("");
  const cancelled = useRef(false);
  const brought = useRef(false);
  const list = read?.list ?? [];
  const kept = list.filter((submodule) => holds(submodule.path, filter));
  const absent = missing(list);
  const changed = changes.filter(({ submodule }) => submodule);

  // One that fails does not stop the next ones, a cancel does.
  async function change(steps: Step[], done: string) {
    const failed: string[] = [];
    let succeeded = 0;
    cancelled.current = false;
    setFailures([]);
    onNetwork(true);
    for (const [index, { text, action }] of steps.entries()) {
      operation.current = newOperationId();
      const doing = steps.length > 1 ? `${text} (${index + 1} of ${steps.length})` : text;
      setRun({ text: doing, cancelling: false });
      onStep(doing);
      await invoke("change_submodule", { path, action, operationId: operation.current }).then(() => succeeded++, (error) => failed.push(String(error)));
      // One can also cancel the question that Git asks (issue #67): the next ones would ask it again.
      if (cancelled.current || failed.some((error) => /: Cancelled\b/.test(error))) break;
    }
    await reload();
    setRun(null);
    setFailures(failed);
    if (!failed.length) setDialog(null);
    onFocus(() => [
      document.querySelector<HTMLElement>("dialog[open] input, dialog[open] [data-cancel]"),
      opener.current,
      document.querySelector<HTMLElement>("#submodules .reference-item-selected"),
      document.getElementById("submodule-add"),
    ].find((element) => element?.isConnected && !element.matches(":disabled")));
    onNetwork(false);
    // Only an initialization has several steps.
    onFinished(path, succeeded === steps.length ? done : steps.length > 1 ? `${succeeded} of ${steps.length} submodules initialized` : "");
  }

  function initialize(submodules: Submodule[]) {
    const steps = submodules.map(({ path, path_bytes }) => ({ text: `Initializing ${path}…`, action: { update: { path: path_bytes } } }));
    if (steps.length) void change(steps, steps.length > 1 ? `${steps.length} submodules initialized` : `Submodule ${submodules[0].path} initialized`);
  }

  function cancel() {
    cancelled.current = true;
    setRun((shown) => shown && { ...shown, cancelling: true });
    // A cancel that cannot be sent leaves it running: Cancel is offered again.
    void invoke("cancel_fetch", { operationId: operation.current }).catch(() => setRun((shown) => shown && { ...shown, cancelling: false }));
  }

  function openDialog(dialog: "add" | Submodule) {
    setFailures([]);
    setDialog(dialog);
  }

  function closeDialog() {
    setDialog(null);
    setFailures([]);
    queueMicrotask(() => opener.current?.focus());
  }

  useEffect(() => {
    if (!bring || !read || busy || brought.current) return;
    brought.current = true;
    initialize(absent);
  }, [bring, read, busy]);

  // The button that started it is disabled now. After a clone, the focus is on the title of the repository and stays there.
  useEffect(() => {
    if (run && document.activeElement === document.body) document.getElementById("submodule-cancel")?.focus();
  }, [!run]);

  function actionsOf(submodule: Submodule) {
    const { path: place, path_bytes, initialized, commit, url } = submodule;
    const conflict = commit === null ? "Resolve its conflict first" : undefined;
    const noAddress = url === null ? "'.gitmodules' gives no address for it" : undefined;
    const step = (doing: string, action: SubmoduleAction, done: string) =>
      () => void change([{ text: `${doing} ${place}…`, action }], `Submodule ${place} ${done}`);
    return [
      ...initialized ? [
        { label: "Open", icon: "open" as const, title: "Show it in another tab", start: () => onOpen(place) },
        { label: "Update", icon: "update" as const, title: "Go back to the recorded commit, with the submodules inside it", blocker: conflict, start: step("Updating", { update: { path: path_bytes } }, "updated") },
        {
          label: "Synchronize",
          icon: "sync" as const,
          title: "Take the address of .gitmodules again",
          blocker: noAddress,
          start: step("Synchronizing", { sync: { path: path_bytes } }, "synchronized"),
        },
      ] : [
        { label: "Initialize", title: "Download it, with the submodules inside it", blocker: conflict ?? noAddress, start: () => initialize([submodule]) },
      ],
      { label: "Delete…", icon: "delete" as const, title: undefined, blocker: conflict, start: () => openDialog(submodule) },
    ];
  }
  /** Remembers the button, which gets the focus back. */
  const from = (start: () => void) => (event: { currentTarget: HTMLElement }) => {
    opener.current = event.currentTarget;
    start();
  };
  function menuOf(submodule: Submodule): MenuGroups {
    const items = actionsOf(submodule).map(({ label, icon, blocker, start }) =>
      ({ label, icon, blocked: blocker ?? busy, run: (opener: HTMLElement) => from(start)({ currentTarget: opener }) }));
    return [items.slice(0, -1), items.slice(-1).map((item) => ({ ...item, danger: true }))];
  }

  const errors = failures.map((failure) => <p className="error-message" role="alert" key={failure}>{failure}</p>);
  const always = (
    <>
      {!dialog && (run || errors.length > 0) && (
        <div className="fetch-panel" key={run ? "run" : "failed"} aria-busy={!!run} ref={bringIntoView}>
          {run ? <>
            <p>{run.text}</p>
            <progress aria-label={run.text} />
            <button id="submodule-cancel" className="status-action" type="button" aria-disabled={run.cancelling} onClick={cancel}>
              {run.cancelling ? "Cancelling…" : "Cancel"}
            </button>
          </> : <>
            {errors}
            <button className="status-action" type="button" onClick={() => {
              setFailures([]);
              document.getElementById("submodule-add")?.focus();
            }}>
              Dismiss
            </button>
          </>}
        </div>
      )}
      {read?.error && <p className="error-message" role="alert">Could not read the submodules: {read.error}</p>}
      {dialog === "add" && (
        <AddDialog
          run={run}
          errors={errors}
          onCancel={run ? cancel : closeDialog}
          onAdd={(url, folder) => void change([{ text: `Adding ${folder}…`, action: { add: { url, folder } } }], `Submodule ${folder} added`)}
        />
      )}
      {dialog && dialog !== "add" && (
        <DeleteDialog
          path={path}
          submodule={dialog}
          run={run}
          errors={errors}
          onCancel={closeDialog}
          onDelete={(losses) => void change(
            [{ text: `Deleting ${dialog.path}…`, action: { delete: { path: dialog.path_bytes, losses } } }],
            `Submodule ${dialog.path} deleted`,
          )}
        />
      )}
    </>
  );
  return (
    <Section id="submodules" label="Submodules" count={read ? kept.length : undefined} always={always}>
      <div className="branch-actions">
        <button id="submodule-add" className="status-action" type="button" disabled={busy} onClick={from(() => openDialog("add"))}>
          Add submodule…
        </button>
        {absent.length > 1 && (
          <button className="status-action" type="button" disabled={busy} onClick={from(() => initialize(absent))}>
            Initialize all {absent.length}
          </button>
        )}
      </div>
      {read && !read.error && !list.length && <p className="muted">No submodule.</p>}
      <ul>
        {kept.map((submodule) => {
          const states = submoduleStates(submodule, changed);
          const shown = submodule.path === selected;
          return (
            <li key={submodule.path} onContextMenu={(event) => onMenu(event, submodule.path, menuOf(submodule))}>
              <button
                className={shown ? "reference-item reference-item-selected" : "reference-item"}
                type="button"
                aria-expanded={shown}
                title={[submodule.path, ...states].join("\n")}
                onClick={() => setSelected(shown ? null : submodule.path)}
                onDoubleClick={() => { if (submodule.initialized && !busy) onOpen(submodule.path); }}
              >
                <span className="reference-dot" aria-hidden="true" />
                <span className="reference-name">{submodule.path}</span>
                {states.length > 0 && <span className="branch-badge">{states[0]}</span>}
              </button>
              {shown && (
                <div className="branch-details remote-details" role="group" aria-label={`Submodule ${submodule.path}`}>
                  {/* What Git shows: `.gitmodules` can ask it to ignore the changes of a submodule. */}
                  {states.length ? states.map((state) => <p key={state}>{STATES[state]}</p>) : <p>Git shows no change in it.</p>}
                  {submodule.url && <p>URL <code>{submodule.url}</code></p>}
                  {submodule.commit && <p>Recorded commit <code title={submodule.commit}>{shortId(submodule.commit)}</code></p>}
                  <div className="branch-actions">
                    {actionsOf(submodule).map(({ label, title, blocker, start }) => (
                      <button key={label} className="status-action" type="button" title={blocker ?? title} disabled={busy || !!blocker} onClick={from(start)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

type DialogProps = { run: Run | null; errors: ReactNode; onCancel: () => void };

/** While Git downloads, Cancel stops it: only a click does that, never Escape. */
function AddDialog({ run, errors, onCancel, onAdd }: DialogProps & { onAdd: (url: string, folder: string) => void }) {
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  return (
    <dialog className="dialog submodule-dialog" aria-labelledby="submodule-title" aria-describedby="submodule-body" ref={showModal}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!run) onAdd(url.trim(), folder.trim());
      }}>
        <DialogHeader name="submodule" icon="topic" title="New submodule">
          <p>An existing repository is downloaded into a directory of this one, and staged with <code>.gitmodules</code>.</p>
        </DialogHeader>
        <label htmlFor="submodule-url">Repository URL</label>
        <input id="submodule-url" value={url} placeholder="https://host/owner/repository.git" disabled={!!run} spellCheck={false}
          onChange={({ target }) => {
            // The directory follows the URL until the user types a name of their own.
            if (!folder || folder === cloneFolderName(url)) setFolder(cloneFolderName(target.value));
            setUrl(target.value);
          }} />
        <label htmlFor="submodule-folder">Directory</label>
        <input id="submodule-folder" value={folder} disabled={!!run} spellCheck={false} onChange={({ target }) => setFolder(target.value)} />
        {errors}
        <footer>
          <p className="clone-progress" role="status">{run?.text}</p>
          <button className="button button-secondary" type="button" data-cancel={run ? undefined : ""} disabled={run?.cancelling} onClick={onCancel}>
            {run?.cancelling ? "Cancelling…" : "Cancel"}
          </button>
          <button className="button button-primary" type="submit" disabled={!!run || !url.trim() || !folder.trim()}>Add submodule</button>
        </footer>
      </form>
    </dialog>
  );
}

/** Opened on Cancel. What would be lost has to be confirmed by typing the path. */
function DeleteDialog({ path, submodule, run, errors, onCancel, onDelete }: DialogProps & {
  path: string;
  submodule: Submodule;
  onDelete: (losses: Losses) => void;
}) {
  const [losses, setLosses] = useState<Losses | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  // Read again after a deletion that failed: it is refused when something else would be lost than what was shown.
  useEffect(() => {
    if (run) return;
    setLosses(null);
    invoke<Losses>("submodule_losses", { path, submodule: submodule.path_bytes }).then(setLosses, (error) => setReadError(String(error)));
  }, [!run]);
  const lost = losses && lossesText(losses);
  const confirmed = losses && (!lost || typed === submodule.path);
  return (
    <dialog className="dialog branch-dialog" aria-labelledby="submodule-title" aria-describedby="submodule-body" ref={showOnCancel}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (confirmed && !run) onDelete(losses);
      }}>
        <DialogHeader name="submodule" icon="delete" tone="danger" title={`Delete the submodule ${submodule.path}?`}>
          <p>It is removed from the index and from <code>.gitmodules</code>, which is staged. A branch that still uses it can download it again.</p>
          <p>{submodule.initialized ? "Its folder and its repository are deleted, with the ignored files they hold."
            : <>Its files are not here. If its repository was downloaded before, it stays in <code>.git/modules</code>.</>}</p>
          {readError ? <p className="error-message" role="alert">{readError}</p>
            : !losses ? <p className="muted" role="status">Reading what would be lost…</p>
            : lost ? <p className="error-message">Lost for good: {lost}.</p>
            : submodule.initialized && <p>Its files are unchanged, and its remote has all its commits.</p>}
          {losses && losses.files.length > 0 && (
            <ul className="operation-list discard-files" aria-label="Files that are lost" tabIndex={0}>
              {losses.files.map((file) => <li key={file}><code>{file}</code></li>)}
            </ul>
          )}
          {lost && <p id="submodule-confirm">Type <code>{submodule.path}</code> to delete it anyway.</p>}
        </DialogHeader>
        {lost && (
          <input aria-labelledby="submodule-confirm" value={typed} disabled={!!run} spellCheck={false} autoComplete="off" onChange={({ target }) => setTyped(target.value)} />
        )}
        {errors}
        <footer>
          <p className="clone-progress" role="status">{run?.text}</p>
          <button className="button button-secondary" type="button" data-cancel disabled={!!run} onClick={onCancel}>Cancel</button>
          <button className="button button-danger" type="submit" disabled={!!run || !confirmed}>Delete submodule</button>
        </footer>
      </form>
    </dialog>
  );
}
