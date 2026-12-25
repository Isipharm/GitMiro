// GM-99: UI types mirror the serialized GM-98 IPC contracts. Rust owns every security snapshot and token.
import type { Invoke } from "./branches";
import type { Listen } from "./remotes";

export type PushMode = "normal" | "force_with_lease";
export type PushTarget = {
  source_ref: string; source_id: string; remote: string; destination: string; refspec: string; push_url: string;
  current_upstream: string | null; mode: PushMode; set_upstream: boolean; proposed_tracking_ref: string | null;
  upstream_unavailable_reason: string | null;
};
export type PushPreview = PushTarget & { preview_token: string; remote_state: "unknown" };
export type RemoteRef = { state: "present"; id: string } | { state: "absent" };
export type PushGraph = { remote_is_ancestor: boolean | null; outgoing_count: number; outgoing_ids: string[]; lost_count: number; lost_ids: string[]; total_count: number };
/** The local tags that a push creates on the remote, and those that it leaves as they are there: it has another object. */
export type PushTags = { new: string[]; different: string[] };
export type PushObservation = PushTarget & { operation_id: string; remote_state: RemoteRef; tags: PushTags; preparation:
  | { state: "confirmable"; confirmation_token: string; graph: PushGraph }
  | { state: "security_refusal"; message: string; graph: PushGraph | null } };
export type PushConfirmation = PushTarget & { remote_state: RemoteRef; graph: PushGraph };
export type PushReport = PushTarget & {
  operation_id: string; expected_remote: RemoteRef; outcome: string; unknown_reason: string | null; verification_token: string | null;
  tracking: { state: string; refname?: string; message?: string } | null;
  upstream: { state: string; refname?: string; message?: string } | null;
  tags: { name: string; refused: string | null }[];
};
export type RemoteCheck = PushTarget & { operation_id: string; expected_remote: RemoteRef; remote_state: RemoteRef; comparison: string };
export type PushProgress = { operation_id: string; phase: "preparing" | "transferring" | "updating_local_state" | "finished"; cancellable: boolean };
export const newSyncOperationId = () => `sync-${Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join("")}`;
export function pushLocalPreviewArgs(path: string, remote: string, destination: string, mode: PushMode, setUpstream: boolean, tags: boolean) {
  return { path, request: { remote, destination: destination.startsWith("refs/heads/") ? destination : `refs/heads/${destination}`, mode, set_upstream: setUpstream, tags } };
}
export function phaseText(event: PushProgress) {
  return event.phase === "preparing" ? "Preparing the confirmed push…"
    : event.phase === "transferring" ? "Transferring the confirmed branch…"
    : event.phase === "updating_local_state" ? "Updating local tracking state…" : "Finishing the push…";
}
export async function runPush(invoke: Invoke, listen: Listen, args: Record<string, unknown>, id: string, onProgress: (p: PushProgress) => void) {
  const stop = await listen<PushProgress>("push-progress", e => { if (e.payload.operation_id === id) onProgress(e.payload); });
  try { return await invoke<PushReport>("push_confirmed", args); } finally { stop(); }
}
export function shortOid(id: string | null | undefined) { return id ? id.slice(0, 12) : "unknown"; }
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>;
    if (typeof value.message === "string") return value.message;
    if (typeof value.kind === "string") return `${value.kind.replace(/_/g, " ")}${typeof value.reason === "string" ? `: ${value.reason}` : ""}`;
    try { return JSON.stringify(value); } catch { return "The operation failed."; }
  }
  return String(error);
}
