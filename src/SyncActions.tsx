import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref, type SyntheticEvent } from "react";
import { pullSource, type Branch, type Branches, type Invoke } from "./branches";
import type { Listen, Remotes } from "./remotes";
import { useSettings } from "./SettingsProvider";
import { errorMessage, newSyncOperationId, phaseText, pushLocalPreviewArgs, runPush, shortOid, type PushConfirmation, type PushGraph, type PushMode, type PushObservation, type PushPreview, type PushProgress, type PushReport, type PushTags, type RemoteCheck } from "./sync";

/** Opens the push dialog, for the menus and the toolbar; `change`: what it starts with instead of its usual values. */
export type SyncHandle = { push: (opener: HTMLElement | null, change?: Partial<Pick<PushDialog, "mode" | "remote" | "destination" | "tags">>) => void };
type Props = { ref: Ref<SyncHandle>; path: string; branches: Branches | null; remotes: Remotes | null; networkBusy: boolean; locked: boolean; onNetwork: (busy: boolean) => void; onFinished: (path: string, message: string) => void; onPull: (branch: Branch, opener: HTMLElement | null) => void };
type PushDialog = { mode: PushMode; remote: string; destination: string; setUpstream: boolean; tags: boolean; upstreamBlocked: string | null; local: PushPreview | null; observation: PushObservation | null; confirmation: PushConfirmation | null; typed: string; report: PushReport | null; check: RemoteCheck | null; error: string | null; operationId: string | null; progress: PushProgress | null; cancelling: boolean };
const branchOf = (b: Branches | null) => b?.local.find(x => x.current) ?? null;
function Id({ id }: { id: string | null | undefined }) { return <code className="sync-id" title={id ?? "unknown"}>{shortOid(id)}</code>; }

/** Push uses only the Rust snapshots and confirmation tokens returned by its IPC commands; Pull opens the dialog of the branches. */
export function SyncActions({ ref, path, branches, remotes, networkBusy, locked, onNetwork, onFinished, onPull }: Props) {
  const settings = useSettings();
  const [push, setPush] = useState<PushDialog | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const pushRef = useRef<HTMLDialogElement>(null);
  const branch = branchOf(branches);
  const source = branches && pullSource(branches);
  const noSource = typeof source === "string" ? source : null;
  const remoteNames = useMemo(() => remotes?.remotes.map(r => r.name) ?? [], [remotes]);
  const context = `${path}:${branches?.token ?? ""}:${remotes?.token ?? ""}`;
  const pushContextRef = useRef(context);
  const operationBusy = networkBusy || !!push?.operationId;
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (document.querySelector("dialog[open]")) return;
      const target = e.target;
      if (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable)) return;
      if (e.key.toLowerCase() === "u" && !operationBusy && !locked && source && typeof source !== "string") { e.preventDefault(); onPull(source, document.activeElement as HTMLElement); }
      if (e.key.toLowerCase() === "p" && !operationBusy && !locked && branch) { e.preventDefault(); openPush(document.activeElement as HTMLElement); }
    }
    document.addEventListener("keydown", keys); return () => document.removeEventListener("keydown", keys);
  });
  useEffect(() => {
    if (!push || push.report || push.operationId || pushContextRef.current === context) return;
    pushContextRef.current = context;
    if (push.local || push.observation || push.confirmation) setPush({ ...push, local: null, observation: null, confirmation: null, typed: "", error: "Repository context changed. Prepare and observe the destination again.", upstreamBlocked: null });
  }, [context]);
  function close() {
    setPush(null);
    queueMicrotask(() => { if (opener.current?.isConnected) opener.current.focus(); });
  }
  const openPush: SyncHandle["push"] = (from, change) => {
    if (!branch || locked || operationBusy) return;
    opener.current = from;
    pushContextRef.current = context;
    // Git has no lease on a branch that the remote does not have.
    setPush({ mode: branch.upstream && !branch.upstream.gone ? settings.push_mode : "normal", remote: branch?.config.remote ?? "", destination: branch?.config.merge?.replace(/^refs\/heads\//, "") ?? branch?.name ?? "", setUpstream: false, tags: false, upstreamBlocked: null, local: null, observation: null, confirmation: null, typed: "", report: null, check: null, error: null, operationId: null, progress: null, cancelling: false, ...change });
  };
  useImperativeHandle(ref, () => ({ push: openPush }));
  function cancelNetwork() {
    const id = push?.operationId; if (!id) return;
    setPush(s => s?.operationId === id ? { ...s, cancelling: true } : s);
    void invoke("cancel_fetch", { operationId: id }).catch(error => {
      setPush(s => s?.operationId === id ? { ...s, cancelling: false, error: `Could not request cancellation: ${error}` } : s);
    });
  }
  function updatePush(change: Partial<PushDialog>) { setPush(s => s ? { ...s, ...change, ...(Object.keys(change).some(k => ["remote","destination","mode","setUpstream","tags"].includes(k)) ? { local:null, observation:null, confirmation:null, typed:"", report:null, check:null, error:null, upstreamBlocked:null } : {}) } : s); }
  async function prepareLocal() {
    const s = push; if (!s?.remote || !s.destination || operationBusy) return;
    updatePush({ local:null, observation:null, confirmation:null, report:null, check:null, error:null });
    try { const local = await invoke<PushPreview>("push_local_preview", pushLocalPreviewArgs(path, s.remote, s.destination, s.mode, s.setUpstream, s.tags));
      setPush(p => p && p.remote===s.remote && p.destination===s.destination && p.mode===s.mode && p.setUpstream===s.setUpstream && p.tags===s.tags
        ? {...p,local: local.upstream_unavailable_reason && local.set_upstream ? null : local, setUpstream: local.upstream_unavailable_reason ? false : p.setUpstream, upstreamBlocked:local.upstream_unavailable_reason, error:local.upstream_unavailable_reason && local.set_upstream ? "Fetch and push destinations differ. Upstream was turned off; prepare the preview again to continue without configuring it." : null} : p); }
    catch (error) { setPush(p => p ? {...p,error:errorMessage(error)} : p); }
  }
  async function observeRemote() {
    const s=push; if (!s?.local || operationBusy) return; const id=newSyncOperationId(); const preview=s.local;
    setPush({...s,operationId:id,error:null,progress:null,cancelling:false}); onNetwork(true);
    try { const observation=await invoke<PushObservation>("push_observe_remote",{path,previewToken:preview.preview_token,operationId:id});
      setPush(p=>p?.operationId===id?{...p,operationId:null,observation,confirmation:null,error:null,progress:null}:p);
    } catch(error) { setPush(p=>p?.operationId===id?{...p,operationId:null,local:null,observation:null,confirmation:null,error:errorMessage(error)}:p); }
    finally { onNetwork(false); }
  }
  async function confirmPush() {
    const s=push; const obs=s?.observation; if (!s || !obs || obs.preparation.state!=="confirmable" || operationBusy) return;
    const token=obs.preparation.confirmation_token; const typed=s.mode==="force_with_lease"?s.typed:null;
    try { const confirmation=await invoke<PushConfirmation>("push_validate_confirmation",{path,confirmationToken:token,typedDestination:typed}); setPush(p=>p?.observation?.preparation.state==="confirmable"&&p.observation.preparation.confirmation_token===token?{...p,confirmation,error:null}:p); }
    catch(error) { setPush(p=>p?{...p,local:null,observation:null,confirmation:null,error:errorMessage(error)}:p); }
  }
  async function executePush() {
    const s=push; const obs=s?.observation; const confirmation=obs?.preparation.state==="confirmable"?obs.preparation:null;
    if(!s||!confirmation||!s.confirmation||operationBusy) return;
    const id=newSyncOperationId(); const token=confirmation.confirmation_token; const typed=s.mode==="force_with_lease"?s.typed:null;
    setPush({...s,operationId:id,progress:null,cancelling:false,error:null}); onNetwork(true);
    try { const report=await runPush(invoke as Invoke,listen as Listen,{path,confirmationToken:token,typedDestination:typed,operationId:id},id,p=>setPush(x=>x?.operationId===id?{...x,progress:p}:x));
      setPush(x=>x?.operationId===id?{...x,operationId:null,progress:null,report,confirmation:null}:x);
      onFinished(path,report.outcome==="remote_unknown"?"Push result is unknown; remote verification is available.":`Push result: ${report.outcome}.`);
    } catch(error) { setPush(x=>x?.operationId===id?{...x,operationId:null,progress:null,error:errorMessage(error),local:null,observation:null,confirmation:null}:x); onFinished(path,"Push finished with an error; repository state refreshed."); }
    finally { onNetwork(false); }
  }
  async function verifyRemote() {
    const s=push; const report=s?.report; if(!s||!report?.verification_token||operationBusy) return; const id=newSyncOperationId(); setPush({...s,operationId:id,cancelling:false,error:null}); onNetwork(true);
    try {const check=await invoke<RemoteCheck>("push_recheck_remote",{path,verificationToken:report.verification_token,operationId:id}); setPush(p=>p?.operationId===id?{...p,operationId:null,check}:p);}
    catch(error){setPush(p=>p?.operationId===id?{...p,operationId:null,error:errorMessage(error)}:p);}
    finally{onNetwork(false);onFinished(path,"Remote verification finished; repository state refreshed.");}
  }
  const onEscape = (event: SyntheticEvent<HTMLDialogElement>) => { event.preventDefault(); if(!operationBusy) close(); };
  return <section className="reference-group sync-group" aria-label="Branch synchronization">
    <h2>Sync</h2>
    {branches?.head.state === "detached" && <p className="muted">Detached HEAD: pull and push require a current local branch.</p>}
    {branch && <>
      <p>Current branch <code>{branch.name}</code> · <Id id={branch.id}/></p>
      {branch.upstream ? <p>Upstream <code>{branch.upstream.name}</code> · {branch.upstream.gone ? "missing" : `${branch.upstream.ahead ?? "?"} ahead / ${branch.upstream.behind ?? "?"} behind`} <span className="muted">(last fetched refs)</span></p> : <p>No upstream is configured.</p>}
      {branch.upstream?.gone && <p className="sync-warning">The tracked remote branch is missing locally. Last fetched refs do not prove current server state.</p>}
      <div className="branch-actions">
        <button className="status-action" type="button" title={noSource??"Ctrl+U"} disabled={locked||operationBusy||noSource!==null} onClick={e=>onPull(source as Branch,e.currentTarget)}>Pull… <kbd>Ctrl+U</kbd></button>
        <button className="status-action" type="button" title="Ctrl+P" disabled={locked||operationBusy} onClick={e=>openPush(e.currentTarget)}>Push… <kbd>Ctrl+P</kbd></button>
      </div>
    </>}
    {push&&<dialog className="dialog branch-dialog sync-dialog" aria-labelledby="sync-push-title" ref={node=>{pushRef.current=node;if(node&&!node.open){node.showModal();node.querySelector<HTMLElement>("[data-cancel]")?.focus();}}} onCancel={onEscape}>
      <form onSubmit={e=>{e.preventDefault();if(push.report?.outcome==="remote_unknown")void verifyRemote();else if(push.confirmation)void executePush();else if(push.observation)void confirmPush();else if(push.local)void observeRemote();else void prepareLocal();}}>
        <h2 id="sync-push-title">{push.mode==="force_with_lease"?"Force push with lease":"Push branch"}</h2>
        {!push.observation&&!push.report&&<>
          <label htmlFor="sync-remote">Remote</label><select id="sync-remote" value={push.remote} disabled={!!push.operationId} onChange={e=>updatePush({remote:e.target.value})}><option value="">Choose a remote…</option>{remoteNames.map(n=><option key={n}>{n}</option>)}</select>
          <label htmlFor="sync-destination">Remote branch under refs/heads/</label><input id="sync-destination" value={push.destination} disabled={!!push.operationId} onChange={e=>updatePush({destination:e.target.value})}/>
          <div className="branch-actions"><button type="button" className={push.mode==="normal"?"button button-primary":"button button-secondary"} onClick={()=>updatePush({mode:"normal"})}>Normal push</button><button type="button" className={push.mode==="force_with_lease"?"button button-danger":"button button-secondary"} onClick={()=>updatePush({mode:"force_with_lease"})}>Force-with-lease…</button></div>
          {push.mode==="force_with_lease"&&<p className="error-message">This rewrites the remote branch history. Commits listed as lost may no longer be reachable from this branch.</p>}
          <label className="amend-option"><input type="checkbox" checked={push.setUpstream} disabled={!!push.operationId||!push.remote||!push.destination||push.upstreamBlocked==="fetch_destination_not_shared"} onChange={e=>updatePush({setUpstream:e.target.checked})}/> Configure upstream after a successful push (optional)</label>
          <label className="amend-option"><input type="checkbox" checked={push.tags} disabled={!!push.operationId} onChange={e=>updatePush({tags:e.target.checked})}/> Push the tags too: those that the remote does not have</label>
          {push.upstreamBlocked==="fetch_destination_not_shared"&&<p className="sync-warning">Fetch and push destinations differ. A reliable local tracking branch cannot be configured automatically.</p>}
          {push.local&&<dl><dt>Local source</dt><dd><code>{push.local.source_ref}</code> <Id id={push.local.source_id}/></dd><dt>Push URL</dt><dd><code>{push.local.push_url}</code></dd><dt>Remote destination / refspec</dt><dd><code>{push.local.destination}</code> · <code>{push.local.refspec}</code></dd><dt>Current upstream</dt><dd><code>{push.local.current_upstream??"none"}</code></dd></dl>}
        </>}
        {push.observation&&<><dl><dt>Remote destination</dt><dd><code>{push.observation.remote}</code> / <code>{push.observation.destination}</code></dd><dt>Push URL</dt><dd><code>{push.observation.push_url}</code></dd><dt>Exact refspec</dt><dd><code>{push.observation.refspec}</code></dd><dt>Source OID</dt><dd><Id id={push.observation.source_id}/></dd><dt>Observed remote OID</dt><dd>{push.observation.remote_state.state==="present"?<Id id={push.observation.remote_state.id}/>:"Branch absent"}</dd></dl>
          {push.observation.preparation.state==="security_refusal"?<p role="alert" className="error-message">Push refused: {push.observation.preparation.message}</p>:<><Graph graph={push.observation.preparation.graph} mode={push.mode}/>{push.tags&&!push.report&&<Tags tags={push.observation.tags}/>}{push.mode==="force_with_lease"&&<><p className="error-message"><strong>History rewrite warning:</strong> the lease expects {push.observation.remote_state.state==="present"?push.observation.remote_state.id:"an absent branch"}.</p><label htmlFor="sync-type-destination">Type exactly <code>{push.observation.destination.replace(/^refs\/heads\//,"")}</code> to confirm</label><input id="sync-type-destination" autoComplete="off" value={push.typed} onChange={e=>updatePush({typed:e.target.value})}/></>}</>}
        </>}
        {push.confirmation&&<p role="status">Confirmation revalidated by Rust for <code>{push.confirmation.refspec}</code>. Review the final report before execution.</p>}
        {push.report&&<div role="status" className={push.report.outcome==="remote_unknown"?"sync-warning":""}><p>Remote result: <strong>{push.report.outcome}</strong>.</p><p>Expected destination state: {push.report.expected_remote.state==="present"?shortOid(push.report.expected_remote.id):"absent"}.</p><p>Tracking update: {push.report.tracking?.state??"not reported"}{push.report.tracking?.message&&`: ${push.report.tracking.message}`}. Upstream update: {push.report.upstream?.state??"not reported"}{push.report.upstream?.message&&`: ${push.report.upstream.message}`}</p>{push.report.tags.length>0&&<><p>Tags:</p><ul aria-label="Tags pushed" tabIndex={0}>{push.report.tags.map(({name,refused})=><li key={name} className={refused?"error-message":""}><code>{name}</code> {refused??"created"}</li>)}</ul></>}{push.report.outcome==="remote_unknown"&&<p>GitMiro cannot confirm whether the server received the push. Verify remote reads the frozen destination and never retries the push.</p>}</div>}
        {push.check&&<p role="status">Remote state observed now: <strong>{push.check.comparison}</strong>. This read cannot prove which operation caused the state.</p>}
        {push.error&&<p role="alert" className="error-message">{push.error}</p>}
        {push.operationId&&<div aria-busy="true"><p role="status">{push.cancelling?"Cancellation requested; waiting for Git…":push.progress?phaseText(push.progress):"Checking remote…"}</p>{push.progress?.cancellable===false&&<p className="muted">This phase cannot be interrupted.</p>}<progress aria-label="Push operation in progress"/><button type="button" className="status-action" disabled={push.cancelling||push.progress?.cancellable===false} onClick={cancelNetwork}>Cancel network operation</button></div>}
        <footer><button data-cancel autoFocus type="button" className="button button-secondary" disabled={!!push.operationId} onClick={close}>Cancel</button>
          {!push.observation&&!push.report&&<button className="button button-primary" type="button" disabled={!push.remote||!push.destination||!!push.operationId} onClick={()=>push.local?void observeRemote():void prepareLocal()}>{push.local?"Observe remote…":"Prepare preview"}</button>}
          {push.observation?.preparation.state==="confirmable"&&!push.confirmation&&!push.report&&<button className="button button-primary" type="button" disabled={push.mode==="force_with_lease"&&push.typed!==push.observation.destination.replace(/^refs\/heads\//,"")} onClick={()=>void confirmPush()}>Validate confirmation</button>}
          {push.confirmation&&!push.report&&<button className={push.mode==="force_with_lease"?"button button-danger":"button button-primary"} type="submit" disabled={!!push.operationId||push.mode==="force_with_lease"&&push.typed!==push.confirmation.destination.replace(/^refs\/heads\//,"")}>{push.mode==="force_with_lease"?"Rewrite remote branch":"Confirm push"}</button>}
          {push.report?.outcome==="remote_unknown"&&push.report.verification_token&&<button type="button" className="button button-primary" disabled={!!push.operationId||!!push.check} onClick={()=>void verifyRemote()}>Verify remote</button>}
          {(push.report||push.check)&&<button type="button" className="button button-primary" onClick={close}>Done</button>}
        </footer>
      </form>
    </dialog>}
  </section>;
}
function Tags({tags}:{tags:PushTags}) { return <><p>{tags.new.length?`${tags.new.length} tag(s) will be created on the remote:`:"No tag to create on the remote."}</p>
  {tags.new.length>0&&<ul aria-label="Tags to push" tabIndex={0}>{tags.new.map(name=><li key={name}><code>{name}</code></li>)}</ul>}
  {tags.different.length>0&&<p className="sync-warning">Not pushed, as the remote has another tag of the same name: <code>{tags.different.join(", ")}</code></p>}</>; }
function Graph({graph,mode}:{graph:PushGraph;mode:PushMode}) { return <div><p>{graph.outgoing_count} outgoing commit(s). Remote is {graph.remote_is_ancestor===null?"not verifiably related":graph.remote_is_ancestor?"an ancestor of source":"not an ancestor of source"}.</p>{mode==="force_with_lease"&&<><p><strong>{graph.lost_count} commit(s)</strong> will no longer be reachable from this remote branch:</p>{graph.lost_ids.length?<ul>{graph.lost_ids.map(id=><li key={id}><Id id={id}/></li>)}</ul>:<p>None listed.</p>}</>}</div>;}
