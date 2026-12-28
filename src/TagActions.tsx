import { invoke } from "@tauri-apps/api/core";
import { type MouseEvent, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { MenuGroups } from "./menus";
import { type CheckoutPreparation, checkoutConfirmable, checkoutHeadLabel, deleteSnapshotMatches } from "./tag-actions";
import { holds } from "./changed-files";
import { DialogHeader } from "./DialogHeader";
import { useDates } from "./SettingsProvider";
import { Section } from "./SidePanel";
import { TagPublish } from "./TagPublish";

type TagMode = "lightweight" | "annotated";
type Tag = {
  name: string | null; refname: string | null; ref_object_id: string | null; ref_object_type: string | null; mode: TagMode | null;
  tag_object_id: string | null; target_object_id: string | null; target_object_type: string | null; commit_id: string | null; tagger: string | null; tagger_date: string | null;
  message: string | null; message_has_invalid_utf8: boolean; signature_present: boolean; resolved: boolean; unavailable_reason: string | null; mutable: boolean;
};
type TagList = { tags: Tag[]; token: string };
type CreateRequest = { name: string; commit_id: string; mode: TagMode; message: string | null; sign: boolean };
type CreatePreparation = { signature_required: boolean; token: string };
type DeletePreparation = { refname: string; ref_object_id: string; commit_id: string | null; token: string };
/** For the menus of the history. */
export type TagHandle = {
  create: (commitId: string, opener: HTMLElement) => void;
  /** That of a tag; empty until the tags are read. */
  menu: (name: string) => MenuGroups;
};
/** `target`: the commit a new tag starts from. */
type Props = { ref: Ref<TagHandle>; onMenu: (event: MouseEvent, label: string, groups: MenuGroups) => void; onCopy: (name: string) => void; path: string;
  /** Of the side panel. */
  filter: string; target: string; refreshKey: string; selectedCommit: { id: string; subject: string; author: string; date: string } | null; busy: boolean; onNavigate: (refname: string, commitId: string) => void; onChanged: () => void;
  /** Runs the confirmed detached checkout and refreshes the repository; resolves to the error, if any. */
  onCheckout: (preparation: CheckoutPreparation) => Promise<string | null>;
  /** GM-103 publication: remote names and the token of the remote list they come from; the sync network callbacks. */
  remotes: string[]; remotesToken: string; onNetwork: (busy: boolean) => void; onFinished: (path: string, message: string) => void };

const NO_COMMIT = "This tag does not resolve to a commit";

export function TagActions({ ref, onMenu, onCopy, path, filter, target, refreshKey, selectedCommit, busy, onNavigate, onChanged, onCheckout, remotes, remotesToken, onNetwork, onFinished }: Props) {
  const write = useDates();
  const [list, setList] = useState<TagList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<Tag | null>(null);
  const [name, setName] = useState("");
  const [commitId, setCommitId] = useState(target);
  const [mode, setMode] = useState<TagMode>("lightweight");
  const [message, setMessage] = useState("");
  const [sign, setSign] = useState(false);
  const [createPreparation, setCreatePreparation] = useState<CreatePreparation | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletePreparation, setDeletePreparation] = useState<DeletePreparation | null>(null);
  const [checkoutPreparation, setCheckoutPreparation] = useState<CheckoutPreparation | null>(null);
  // A refused checkout often comes with changed refs, whose refresh resets this panel: keep its error until another try.
  const [checkoutFailure, setCheckoutFailure] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const publishButton = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState("");
  const createDialog = useRef<HTMLDialogElement>(null);
  const actionDialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const listRequest = useRef(0);

  async function reload() {
    const request = ++listRequest.current;
    try {
      const result = await invoke<TagList>("list_tags", { path });
      if (request !== listRequest.current) return;
      setList(result); setError(null);
      // An open dialog shows its tag as it is now: only that one can be confirmed.
      setSelected((shown) => result.tags.find((tag) => tag.refname && tag.refname === shown?.refname && tag.ref_object_id !== shown.ref_object_id) ?? shown);
    } catch (e) { if (request === listRequest.current) setError(String(e)); }
  }
  useEffect(() => {
    setError(null); setNotice("");
    void reload();
    return () => { listRequest.current++; };
  }, [path, refreshKey]);
  // Only for another repository: when a terminal changes the tags, their list is replaced without flashing, and an open dialog
  // stays as the user filled it (Rust checks what it confirms).
  useEffect(() => {
    setList(null); setCheckoutFailure(null);
    setSelected(null); setCreateOpen(false); setConfirmDelete(false); setDeletePreparation(null); setCheckoutPreparation(null); setPublishOpen(false);
  }, [path]);
  useEffect(() => { createOpen ? createDialog.current?.showModal() : createDialog.current?.close(); }, [createOpen]);
  useEffect(() => { selected ? actionDialog.current?.showModal() : actionDialog.current?.close(); }, [selected]);
  useLayoutEffect(() => { if ((confirmDelete || checkoutPreparation) && !working) cancelButton.current?.focus(); }, [confirmDelete, checkoutPreparation, working]);
  function closeCreate() { setCreateOpen(false); queueMicrotask(() => opener.current?.focus()); }
  function closeAction() { setSelected(null); setConfirmDelete(false); setDeletePreparation(null); setCheckoutPreparation(null); setPublishOpen(false); queueMicrotask(() => opener.current?.focus()); }
  function closePublish() { setPublishOpen(false); queueMicrotask(() => publishButton.current?.focus()); }
  function createRequest(): CreateRequest {
    return { name: name.trim(), commit_id: commitId.trim(), mode, message: mode === "annotated" ? message : null, sign: mode === "annotated" && sign };
  }
  async function prepareCreate() {
    const request = createRequest();
    setWorking(true); setError(null);
    try {
      const preparation = await invoke<CreatePreparation>("prepare_tag_creation", { path, request });
      setCreatePreparation(preparation);
    } catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  }
  async function create() {
    const request = createRequest();
    const preparation = createPreparation;
    if (!preparation) return;
    setWorking(true); setError(null);
    try {
      if (preparation.signature_required && !request.sign) throw new Error("This repository requires a signature. Select signing and review the policy again.");
      await invoke("create_tag_confirmed", { path, request, preparation });
      setNotice(`Created tag ${request.name}`); setCreateOpen(false); await reload(); onChanged();
    } catch (e) { setError(String(e)); await reload(); }
    finally { setWorking(false); }
  }
  async function remove() {
    if (!selected?.refname) return;
    setWorking(true); setError(null);
    try {
      const preparation = deletePreparation;
      if (!preparation || !deleteSnapshotMatches(selected, preparation)) {
        throw new Error("The selected tag changed. Prepare and review deletion again.");
      }
      await invoke("delete_tag_confirmed", { path, preparation, confirmation: { token: preparation.token } });
      setNotice(`Deleted tag ${selected.name ?? selected.refname}`); setSelected(null); setConfirmDelete(false); await reload(); onChanged();
    } catch (e) { setError(String(e)); await reload(); }
    finally { setWorking(false); }
  }
  async function prepareDelete(tag = selected) {
    if (!tag?.refname || !tag.mutable) return;
    setWorking(true); setError(null); setDeletePreparation(null); setCheckoutPreparation(null);
    try {
      const preparation = await invoke<DeletePreparation>("prepare_tag_deletion", { path, refname: tag.refname });
      if (preparation.ref_object_id !== tag.ref_object_id) throw new Error("The tag changed. Reload it and review deletion again.");
      setDeletePreparation(preparation);
      setConfirmDelete(true);
    } catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  }
  // GM-103: read-only preparation; the dialog shows it and only it can be confirmed.
  async function prepareCheckout(tag = selected) {
    if (!tag?.refname || !tag.commit_id) return;
    setWorking(true); setError(null); setCheckoutFailure(null); setConfirmDelete(false); setDeletePreparation(null); setCheckoutPreparation(null);
    try {
      setCheckoutPreparation(await invoke<CheckoutPreparation>("prepare_tag_checkout", { path, refname: tag.refname }));
    } catch (e) { setError(String(e)); }
    finally { setWorking(false); }
  }
  // Sent once; any error drops the preparation, so trying again needs a new review and confirmation.
  async function checkout() {
    const preparation = checkoutPreparation;
    if (!selected || !preparation || !checkoutConfirmable(selected, preparation, busy)) return;
    setWorking(true); setError(null);
    const failure = await onCheckout(preparation);
    setWorking(false); setCheckoutPreparation(null);
    if (failure) {
      const message = `Tag checkout failed: ${failure} Review the tag and prepare the checkout again.`;
      setCheckoutFailure(message); await reload(); return;
    }
    setNotice(`Checked out tag ${preparation.name}: HEAD is detached at ${preparation.commit_id}`);
    closeAction(); await reload();
  }
  function openCreate(commitId: string, from: HTMLElement) {
    opener.current = from;
    setName(""); setCommitId(commitId); setMode("lightweight"); setMessage(""); setSign(false); setCreatePreparation(null); setError(null); setCreateOpen(true);
  }
  function show(tag: Tag, from: HTMLElement) {
    opener.current = from;
    setSelected(tag); setError(null); setCheckoutFailure(null); setDeletePreparation(null); setConfirmDelete(false); setCheckoutPreparation(null); setPublishOpen(false);
  }
  /** Its dialog says what the action does and asks for the confirmation. */
  const menuOf = (tag: Tag): MenuGroups => [
    [
      { label: "Checkout tag…", icon: "start", blocked: tag.commit_id ? busy || working : NO_COMMIT, run: (from) => { show(tag, from); void prepareCheckout(tag); } },
      { label: "Delete…", icon: "delete", danger: true, blocked: busy || working || !tag.mutable, run: (from) => { show(tag, from); void prepareDelete(tag); } },
    ],
    [{ label: "Copy tag name", icon: "copy", blocked: !tag.name, run: () => onCopy(tag.name ?? "") }],
  ];
  useImperativeHandle(ref, () => ({
    create: openCreate,
    menu(name) {
      const tag = list?.tags.find((tag) => tag.name === name);
      return tag ? menuOf(tag) : [];
    },
  }));
  const kept = list?.tags.filter((tag) => holds(tag.name ?? "", filter)) ?? [];
  const always = <>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && !createOpen && !selected && <p className="error-message" role="alert">{error}</p>}
    {checkoutFailure && !selected && <p className="error-message" role="alert">{checkoutFailure}</p>}
    <dialog ref={createDialog} className="dialog branch-dialog" aria-labelledby="tag-create-title" onCancel={(e) => { e.preventDefault(); if (!working) closeCreate(); }}>
      <form method="dialog" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <DialogHeader name="tag-create" icon="tag" title="Create local tag"><p>Create a new tag on the specified commit</p></DialogHeader>
        <label className="field">Tag name<input autoFocus required value={name} onChange={(e) => { setName(e.target.value); setCreatePreparation(null); }} disabled={working} /></label>
        {selectedCommit && selectedCommit.id === commitId && <p>Selected history commit: <strong>{selectedCommit.subject}</strong> · {selectedCommit.author} · {write(selectedCommit.date, "time")}<br /><code>{selectedCommit.id}</code></p>}
        <label className="field">Target commit ID<input required spellCheck={false} value={commitId} onChange={(e) => { setCommitId(e.target.value); setCreatePreparation(null); }} disabled={working} /></label>
        <label className="field">Type<select value={mode} onChange={(e) => { setMode(e.target.value as TagMode); setCreatePreparation(null); }} disabled={working}><option value="lightweight">Lightweight</option><option value="annotated">Annotated</option></select></label>
        {mode === "annotated" && <><label className="field">Message<textarea value={message} onChange={(e) => { setMessage(e.target.value); setCreatePreparation(null); }} disabled={working} /></label><label className="amend-option"><input type="checkbox" checked={sign} onChange={(e) => { setSign(e.target.checked); setCreatePreparation(null); }} disabled={working} /> Sign this tag</label></>}
        {createPreparation && <p role="status">Signature policy: {createPreparation.signature_required ? "required; this tag must be signed" : sign ? "sign this annotated tag" : "optional; this tag will not be signed"}. Review before creating.</p>}
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer><button className="button button-secondary" type="button" data-cancel disabled={working} onClick={closeCreate}>Cancel</button>{createPreparation ? <button className="button button-primary" type="submit" disabled={working || busy || (createPreparation.signature_required && !sign)}>{working ? "Creating…" : "Confirm creation"}</button> : <button className="button button-primary" type="button" disabled={working || busy || !name.trim() || !commitId.trim()} onClick={() => void prepareCreate()}>{working ? "Reviewing…" : "Review creation"}</button>}</footer>
      </form>
    </dialog>
      <dialog ref={actionDialog} className="dialog branch-dialog" aria-labelledby="tag-detail-title" onCancel={(e) => { e.preventDefault(); if (!working) closeAction(); }}>
      {selected && <><DialogHeader name="tag-detail" icon={confirmDelete ? "delete" : "tag"} tone={confirmDelete ? "danger" : undefined} title={selected.name ?? "Tag details"}>
        <p>Type: {selected.mode ?? "Unknown"} · Direct OID: <code>{selected.ref_object_id ?? "unavailable"}</code>{selected.tag_object_id && <> · Tag object OID: <code>{selected.tag_object_id}</code></>}</p>
        {selected.target_object_id && <p>Direct target: {selected.target_object_type ?? "object"} <code>{selected.target_object_id}</code></p>}
        {selected.commit_id ? <p>Final commit: <code>{selected.commit_id}</code></p> : <p className="muted">{selected.unavailable_reason ?? "No commit target is available."}</p>}
        {selected.tagger && <p>Tagger: {selected.tagger}{selected.tagger_date ? ` · ${selected.tagger_date}` : ""}</p>}
        {selected.signature_present && <p className="muted">Signature block detected; signature not verified.</p>}
        {selected.message_has_invalid_utf8 && <p className="muted">Annotation contains non-UTF-8 bytes; displayed with replacement characters.</p>}
        </DialogHeader>
        {selected.message && <pre className="tag-message">{selected.message}</pre>}
        {(error ?? checkoutFailure) && <p className="error-message" role="alert">{error ?? checkoutFailure}</p>}
        {publishOpen ? <TagPublish path={path} tag={selected} remotes={remotes} remotesToken={remotesToken} busy={busy || working} onNetwork={onNetwork} onFinished={onFinished} onClose={closePublish} /> : <>
        <div className="actions">
        {selected.commit_id && <button className="button button-secondary" type="button" onClick={() => { onNavigate(selected.refname ?? "", selected.commit_id!); closeAction(); }}>Show commit in history</button>}
        <button id="tag-publish" ref={publishButton} className="button button-secondary" type="button" disabled={working || busy || !selected.mutable || !!checkoutPreparation || confirmDelete} title={selected.mutable ? undefined : "Only a direct, readable local tag can be published"} onClick={() => { setError(null); setPublishOpen(true); }}>Publish tag…</button>
        <button id="tag-checkout" className="button button-secondary" type="button" disabled={working || busy || !selected.commit_id || !selected.refname} title={selected.commit_id ? undefined : NO_COMMIT} onClick={() => void prepareCheckout()}>Checkout tag…</button>
        </div>
        {checkoutPreparation && <div className="tag-checkout-review" role="alert" aria-labelledby="tag-checkout-title">
          <h3 id="tag-checkout-title">Check out tag {checkoutPreparation.name}?</h3>
          <p>Tag: <strong>{checkoutPreparation.name}</strong> (<code>{checkoutPreparation.refname}</code>, {checkoutPreparation.mode})</p>
          <p>Target commit: {checkoutPreparation.commit_subject}<br /><code>{checkoutPreparation.commit_id}</code></p>
          <p>Current HEAD: {checkoutHeadLabel(checkoutPreparation)}</p>
          <p>HEAD will be detached at this exact commit. No branch is created or moved; untracked and ignored files are kept.</p>
          {checkoutPreparation.blocker && <p className="error-message">Cannot check out: {checkoutPreparation.blocker}</p>}
        </div>}
        {confirmDelete && <div className="tag-checkout-review" role="alert"><p>Delete this local tag? Its target commit and other refs will remain unchanged.</p><p>{selected.name} · {selected.ref_object_id} · {selected.mode} · {selected.target_object_id}</p></div>}
        <footer><button ref={cancelButton} data-cancel autoFocus className="button button-secondary" type="button" disabled={working} onClick={confirmDelete ? () => { setConfirmDelete(false); setDeletePreparation(null); } : checkoutPreparation ? () => setCheckoutPreparation(null) : closeAction}>{confirmDelete ? "Keep tag" : checkoutPreparation ? "Cancel" : "Close"}</button>{checkoutPreparation ? <button id="tag-checkout-confirm" className="button button-primary" type="button" disabled={working || !checkoutConfirmable(selected, checkoutPreparation, busy)} onClick={() => void checkout()}>{working ? "Checking out…" : "Confirm checkout"}</button> : confirmDelete ? <button className="button button-danger" type="button" disabled={working || busy || !deletePreparation} onClick={() => void remove()}>Confirm delete</button> : <button className="button button-secondary" type="button" disabled={working || busy || !selected.mutable} onClick={() => void prepareDelete()}>Delete…</button>}</footer></>}
      </>}
    </dialog>
  </>;
  return <Section className="tag-group" label="Tags" count={list ? kept.length : undefined} folded always={always}>
    <div className="branch-actions">
      <button className="status-action" type="button" disabled={busy || working} onClick={(e) => openCreate(target, e.currentTarget)}>New tag…</button>
      <button className="status-action" type="button" disabled={working} onClick={() => void reload()}>Reload</button>
    </div>
    {!list && !error && <p className="muted">Reading tags…</p>}
    {list && list.tags.length === 0 && <p className="muted">No local tags.</p>}
    <ul>{kept.map((tag, i) => <li key={tag.refname ?? `invalid-${i}`} onContextMenu={(event) => onMenu(event, tag.name ?? "Tag", menuOf(tag))}>
      <button className="reference-item" type="button" onClick={(e) => show(tag, e.currentTarget)}>
        <span className="reference-dot" aria-hidden="true" /><span className="reference-name">{tag.name ?? "Unrepresentable tag"}</span>
      </button>
    </li>)}</ul>
  </Section>;
}
