// GM-94: the page side of the remote commands of GM-92, and of what reaches a server (docs/gm93-fetch-backend.md,
// docs/gm98-push-backend.md). Results are snake_case as Rust serializes them, command arguments camelCase (Tauri default). Rust
// checks every rule again (names, URLs, refspecs, collisions, tokens); this file only shows its answers.
import type { Mutation } from "./branches";

/** Why what reaches a server cannot start now: one thing at a time does. */
export const NETWORK_BUSY = "Git is using the network: wait for it to finish or cancel it";
export const NO_REMOTE = "Not available without a remote repository";

export type RemoteRef = { refname: string; id: string; symbolic_target: string | null };
export type Remote = {
  name: string;
  /** Redacted, in config order. */
  urls: string[];
  /** Redacted; empty: push uses `urls`. */
  push_urls: string[];
  /** What Git really contacts when `insteadOf` rewrites `urls`, redacted. */
  effective_urls: string[] | null;
  refspecs: string[];
  scopes: string[];
  refs: RemoteRef[];
  collides_with: string[];
  fetch_blocked: string | null;
  edit_blocked: string | null;
  remove_blocked: string | null;
};
export type Remotes = { remotes: Remote[]; token: string };

const SCOPES: Record<string, string> = {
  local: "this repository's config",
  included: "a file the repository's config includes",
  worktree: "the worktree config",
  global: "your global Git config",
  system: "the system Git config",
  command: "the command line",
};
export const scopeText = (scopes: string[]) => scopes.map((scope) => SCOPES[scope] ?? scope).join(", ");

/** What a remote of the sidebar is, in its tooltip: its settings, and why an action is refused. */
export const remoteText = (remote: Remote) => [
  remote.name,
  ...remote.urls.length ? remote.urls.map((url) => `URL ${url}`) : ["No URL."],
  ...remote.push_urls.map((url) => `Push URL ${url}`),
  remote.effective_urls && `Git contacts ${remote.effective_urls.join(", ")} (rewritten by insteadOf)`,
  `Refspecs ${remote.refspecs.join(" ") || "none"}`,
  `Defined in ${scopeText(remote.scopes)}. ${remote.refs.length} remote-tracking ref${remote.refs.length === 1 ? "" : "s"}.`,
  remote.collides_with.length > 0 && `Its refs overlap those of ${remote.collides_with.join(", ")}.`,
  remote.fetch_blocked && `Fetch refused: ${remote.fetch_blocked}.`,
  remote.edit_blocked && `Edit refused: ${remote.edit_blocked}.`,
  remote.remove_blocked && remote.remove_blocked !== remote.edit_blocked && `Remove refused: ${remote.remove_blocked}.`,
].filter(Boolean).join("\n");

/** Short marks for the sidebar, that `remoteText` spells out. */
export function remoteBadges(remote: Remote): string[] {
  const badges: string[] = [];
  if (remote.urls.length > 1) badges.push(`${remote.urls.length} URLs`);
  if (remote.push_urls.length) badges.push("push URL");
  if (remote.effective_urls) badges.push("rewritten");
  if (remote.collides_with.length) badges.push("overlaps");
  if (remote.fetch_blocked) badges.push("no fetch");
  return badges;
}

/** Whether a remote-tracking ref (`refs/remotes/<name>/...`) belongs to `remote`, by the refs Rust listed for it. */
export const ownsRef = (remote: Remote, refname: string) => remote.refs.some((ref) => ref.refname === refname);

/** What the dialog of a remote holds. */
export type RemoteInput = { name: string; url: string; pushUrl: string };
/** An edit starts with the redacted values, which Rust reads back as "keep the stored one". */
export const editFields = (remote: Remote): RemoteInput => ({ name: remote.name, url: remote.urls[0] ?? "", pushUrl: remote.push_urls[0] ?? "" });

/** `token`: that of the remotes shown. An empty push URL means "push uses the URL". */
export function remoteMutation(action: "add" | "edit", token: string, input: RemoteInput): Mutation {
  const name = input.name.trim();
  const args = { token, name, url: input.url.trim(), pushUrl: input.pushUrl.trim() || null };
  return action === "add"
    ? { command: "add_remote", args, running: `Adding the remote ${name}…`, done: `Added the remote ${name}` }
    : { command: "update_remote", args, running: `Saving the remote ${name}…`, done: `Saved the remote ${name}` };
}

export const removal = (name: string): Mutation =>
  ({ command: "remove_remote", args: { name }, running: `Removing the remote ${name}…`, done: `Removed the remote ${name}` });

/** A new id for each thing that reaches a server, so that its cancel never reaches another one. */
export const newOperationId = () =>
  `fetch-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** Every remote, or the one named. The remote-tracking branches that are gone there go here too, as in the original app. */
export const fetchOf = (remote: string | null): Mutation => ({
  command: "fetch_remotes",
  args: { remote, operationId: newOperationId() },
  running: `Fetching ${remote ?? "every remote"}…`,
  done: `Fetched ${remote ?? "every remote"}`,
  aside: true,
});

/** The current branch, where it goes or to the remote-tracking branch `to`. Rust says where it went. */
export const pushOf = (branch: string, { to, tags = false, force = "no" }: { to?: { refname: string; name: string }; tags?: boolean; force?: "no" | "with_lease" | "always" } = {}): Mutation => ({
  command: "push_branch",
  args: { to: to?.refname ?? null, tags, force, operationId: newOperationId() },
  running: `Pushing ${branch}${to ? ` to ${to.name}` : ""}…`,
  done: `Pushed ${branch}`,
  aside: true,
});

export const pushOfTag = (tag: string, remote: string): Mutation => ({
  command: "push_tag",
  args: { refname: `refs/tags/${tag}`, remote, operationId: newOperationId() },
  running: `Pushing the tag ${tag} to ${remote}…`,
  done: `Pushed the tag ${tag}`,
  aside: true,
});
