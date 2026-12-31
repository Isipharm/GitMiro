// Issue #69: the submodules in the sidebar, what the menu of each one offers, and the dialogs that add or delete one.
import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { holds } from "./changed-files";
import { cloneFolderName } from "./clone";
import { showModal, showOnCancel } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import type { StatusEntry } from "./diff-selection";
import { Icon } from "./icons";
import type { MenuGroups } from "./menus";
import { newOperationId } from "./remotes";
import { Section } from "./SidePanel";
import {
  type Losses,
  type Submodule,
  type SubmoduleAction,
  LETTERS,
  lossesText,
  missing,
  submoduleStates,
  submoduleText,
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

export function SubmoduleActions({ path, filter, submodules: { read, reload }, changes, busy, bring, onNetwork, onStep, onFinished, onFocus, onOpen, onMenu, onMenuUnder }: {
  path: string;
  /** Of the side panel. */
  filter: string;
  submodules: ReturnType<typeof useSubmodules>;
  /** The unstaged changes of the repository. */
  changes: StatusEntry[];
  busy: boolean;
  /** The repository was just cloned with its submodules, which are still to download. */
  bring: boolean;
  /** Nothing else changes the repository while an action runs. What runs already goes first: false when it failed, nothing starts then. */
  onNetwork: (busy: boolean) => Promise<boolean>;
  onStep: (text: string) => void;
  onFinished: (message: string) => void;
  /** Where the focus goes once the action is done, if it was lost. */
  onFocus: (target: () => HTMLElement | null | undefined) => void;
  onOpen: (submodule: string) => void;
  onMenu: (event: MouseEvent, label: string, groups: MenuGroups) => void;
  onMenuUnder: (button: HTMLElement, label: string, groups: MenuGroups) => void;
}) {
  /** `losses`: what goes away with the submodule to delete. */
  const [dialog, setDialog] = useState<"add" | { submodule: Submodule; losses: Losses } | null>(null);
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

  // One that fails does not stop the next ones, a cancel does. False when none could start.
  async function change(steps: Step[], done: string) {
    if (!await onNetwork(true)) return false;
    const failed: string[] = [];
    let succeeded = 0;
    cancelled.current = false;
    setFailures([]);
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
      document.getElementById("submodule-add"),
    ].find((element) => element?.isConnected && !element.matches(":disabled")));
    void onNetwork(false);
    // Only an initialization has several steps.
    onFinished(succeeded === steps.length ? done : steps.length > 1 ? `${succeeded} of ${steps.length} submodules initialized` : "");
    return true;
  }

  async function initialize(submodules: Submodule[]) {
    const steps = submodules.map(({ path, path_bytes }) => ({ text: `Initializing ${path}…`, action: { update: { path: path_bytes } } }));
    return !steps.length || change(steps, steps.length > 1 ? `${steps.length} submodules initialized` : `Submodule ${submodules[0].path} initialized`);
  }

  function cancel() {
    cancelled.current = true;
    setRun((shown) => shown && { ...shown, cancelling: true });
    // A cancel that cannot be sent leaves it running: Cancel is offered again.
    void invoke("cancel_fetch", { operationId: operation.current }).catch(() => setRun((shown) => shown && { ...shown, cancelling: false }));
  }

  function openDialog(shown: NonNullable<typeof dialog>) {
    setFailures([]);
    setDialog(shown);
  }

  const remove = ({ path: place, path_bytes }: Submodule, losses: Losses) =>
    void change([{ text: `Deleting ${place}…`, action: { delete: { path: path_bytes, losses } } }], `Submodule ${place} deleted`);

  /** At once, unless something is lost with it: its dialog asks first. */
  async function askRemoval(submodule: Submodule) {
    if (!await onNetwork(true)) return;
    setFailures([]);
    const read = await invoke<Losses>("submodule_losses", { path, submodule: submodule.path_bytes }).catch(String);
    void onNetwork(false);
    if (typeof read === "string") setFailures([read]);
    else if (lossesText(read)) openDialog({ submodule, losses: read });
    else remove(submodule, read); // at once: what was read is still true
  }

  function closeDialog() {
    setDialog(null);
    setFailures([]);
    queueMicrotask(() => opener.current?.focus());
  }

  useEffect(() => {
    if (!bring || !read || busy || brought.current) return;
    brought.current = true;
    void initialize(absent).then((started) => { brought.current = started; }); // else once what runs is over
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
        { label: "Open", icon: "open" as const, start: () => onOpen(place) },
        // Goes back to the recorded commit, with the submodules inside it.
        { label: "Update", icon: "update" as const, blocker: conflict, start: step("Updating", { update: { path: path_bytes } }, "updated") },
        // Takes the address of .gitmodules again.
        { label: "Synchronize", icon: "sync" as const, blocker: noAddress, start: step("Synchronizing", { sync: { path: path_bytes } }, "synchronized") },
      ] : [
        { label: "Initialize", blocker: conflict ?? noAddress, start: () => void initialize([submodule]) },
        ...absent.length > 1 ? [{ label: `Initialize all ${absent.length}`, start: () => void initialize(absent) }] : [],
      ],
      { label: "Delete", icon: "delete" as const, blocker: conflict, start: () => void askRemoval(submodule) },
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
          {...dialog}
          onCancel={closeDialog}
          onDelete={() => {
            setDialog(null);
            remove(dialog.submodule, dialog.losses);
          }}
        />
      )}
    </>
  );
  return (
    <Section
      id="submodules"
      label="Submodules"
      count={read ? kept.length : undefined}
      action={{ id: "submodule-add", label: "Add submodule…", blocked: busy, run: (opener) => from(() => openDialog("add"))({ currentTarget: opener }) }}
      always={always}
    >
      {read && !read.error && !list.length && <p className="visually-hidden">No submodule.</p>}
      <ul>
        {kept.map((submodule) => {
          const states = submoduleStates(submodule, changed);
          return (
            <li key={submodule.path} onContextMenu={(event) => onMenu(event, submodule.path, menuOf(submodule))}>
              <button
                className="reference-item"
                type="button"
                title={submoduleText(submodule, states)}
                // One that is not here cannot be opened: its menu says what can be done.
                onClick={(event) => submodule.initialized ? !busy && onOpen(submodule.path) : onMenuUnder(event.currentTarget, submodule.path, menuOf(submodule))}
              >
                <Icon name="topic" size={14} />
                <span className="reference-name">{submodule.path}</span>
                <span className="submodule-state" data-letter={states.length ? LETTERS[states[0]] : "I"}>{states[0]}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** While Git downloads, Cancel stops it: only a click does that, never Escape. */
function AddDialog({ run, errors, onCancel, onAdd }: { run: Run | null; errors: ReactNode; onCancel: () => void; onAdd: (url: string, folder: string) => void }) {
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

/** Opened on Cancel, when something is lost with the submodule: that has to be confirmed by typing the path. */
function DeleteDialog({ submodule, losses, onCancel, onDelete }: { submodule: Submodule; losses: Losses; onCancel: () => void; onDelete: () => void }) {
  const [typed, setTyped] = useState("");
  const confirmed = typed === submodule.path;
  return (
    <dialog className="dialog branch-dialog" aria-labelledby="submodule-title" aria-describedby="submodule-body" ref={showOnCancel}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (confirmed) onDelete();
      }}>
        <DialogHeader name="submodule" icon="delete" tone="danger" title={`Delete the submodule ${submodule.path}?`}>
          <p>It is removed from the index and from <code>.gitmodules</code>, which is staged. A branch that still uses it can download it again.</p>
          <p>Its folder and its repository are deleted, with the ignored files they hold.</p>
          <p className="error-message">Lost for good: {lossesText(losses)}.</p>
          {losses.files.length > 0 && (
            <ul className="operation-list discard-files" aria-label="Files that are lost" tabIndex={0}>
              {losses.files.map((file) => <li key={file}><code>{file}</code></li>)}
            </ul>
          )}
          <p id="submodule-confirm">Type <code>{submodule.path}</code> to delete it anyway.</p>
        </DialogHeader>
        <input aria-labelledby="submodule-confirm" value={typed} spellCheck={false} autoComplete="off" onChange={({ target }) => setTyped(target.value)} />
        <footer>
          <button className="button button-secondary" type="button" data-cancel onClick={onCancel}>Cancel</button>
          <button className="button button-danger" type="submit" disabled={!confirmed}>Delete submodule</button>
        </footer>
      </form>
    </dialog>
  );
}
