import assert from "node:assert/strict";
import test from "node:test";
import { editFields, fetchOf, ownsRef, pushOf, pushOfTag, remoteBadges, remoteMutation, remoteText, removal, scopeText } from "../src/remotes.ts";

const A = "a".repeat(40);
const TOKEN = "gm92-v1 /repo 0123";

function remote(name, extra = {}) {
  return {
    name,
    urls: [`https://***@host/${name}.git`],
    push_urls: [],
    effective_urls: null,
    refspecs: [`+refs/heads/*:refs/remotes/${name}/*`],
    scopes: ["local"],
    refs: [{ refname: `refs/remotes/${name}/main`, id: A, symbolic_target: null }],
    collides_with: [],
    fetch_blocked: null,
    edit_blocked: null,
    remove_blocked: null,
    ...extra,
  };
}
const origin = remote("origin");
const mirror = remote("mirror", {
  urls: ["https://host/a.git?***", "https://host/b.git"],
  push_urls: ["ssh://***@host/a.git"],
  effective_urls: ["https://proxy/a.git?***"],
  collides_with: ["origin"],
  fetch_blocked: "its remote-tracking refs overlap those of 'origin'",
  edit_blocked: "it has several URLs or push URLs",
  remove_blocked: "it is set outside this repository's own config (global)",
  scopes: ["global", "local"],
});
test("shows several URLs, a push URL, a rewrite, an overlap and a refused fetch as marks", () => {
  assert.deepEqual(remoteBadges(origin), []);
  assert.deepEqual(remoteBadges(mirror), ["2 URLs", "push URL", "rewritten", "overlaps", "no fetch"]);
  // The tooltip of its row spells them out.
  assert.equal(remoteText(origin), [
    "origin", "URL https://***@host/origin.git", "Refspecs +refs/heads/*:refs/remotes/origin/*", `Defined in ${scopeText(["local"])}. 1 remote-tracking ref.`,
  ].join("\n"));
  assert.equal(remoteText(mirror), [
    "mirror", "URL https://host/a.git?***", "URL https://host/b.git", "Push URL ssh://***@host/a.git",
    "Git contacts https://proxy/a.git?*** (rewritten by insteadOf)", "Refspecs +refs/heads/*:refs/remotes/mirror/*",
    `Defined in ${scopeText(["global", "local"])}. 1 remote-tracking ref.`, "Its refs overlap those of origin.",
    "Fetch refused: its remote-tracking refs overlap those of 'origin'.", "Edit refused: it has several URLs or push URLs.",
    "Remove refused: it is set outside this repository's own config (global).",
  ].join("\n"));
  assert.equal(scopeText(["local", "included", "global", "elsewhere"]),
    "this repository's config, a file the repository's config includes, your global Git config, elsewhere");
  assert.ok(ownsRef(origin, "refs/remotes/origin/main"));
  assert.ok(!ownsRef(origin, "refs/remotes/origin-old/main"), "by the refs Rust listed, never by a name prefix");
});

test("builds add, edit and remove; an untouched masked URL is sent back as shown", () => {
  const add = remoteMutation("add", TOKEN, { name: " up ", url: " https://host/up.git ", pushUrl: "  " });
  assert.equal(add.command, "add_remote");
  assert.deepEqual(add.args, { token: TOKEN, name: "up", url: "https://host/up.git", pushUrl: null });

  const fields = editFields(origin);
  assert.deepEqual(fields, { name: "origin", url: "https://***@host/origin.git", pushUrl: "" });
  const edit = remoteMutation("edit", TOKEN, fields);
  // Rust reads the redacted value back as "keep the stored URL": the page never holds, nor sends, the secret.
  assert.deepEqual(edit.args, { token: TOKEN, name: "origin", url: "https://***@host/origin.git", pushUrl: null });
  assert.equal(remoteMutation("edit", TOKEN, { ...fields, pushUrl: "ssh://git@host/o.git" }).args.pushUrl, "ssh://git@host/o.git");

  const { command, args } = removal("origin");
  assert.deepEqual([command, args], ["remove_remote", { name: "origin" }]);
});

test("a fetch or a push runs beside the rest of the page, under an id of its own that the backend accepts", () => {
  const { operationId, ...sent } = pushOf("main").args;
  assert.deepEqual(sent, { to: null, tags: false, force: "no" }, "where it goes by itself");
  const ids = new Set([operationId, ...Array.from({ length: 50 }, () => fetchOf(null).args.operationId)]);
  assert.equal(ids.size, 51);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
  const words = ({ args: { operationId, ...args }, ...rest }) => ({ ...rest, args });
  assert.deepEqual(words(fetchOf(null)),
    { command: "fetch_remotes", args: { remote: null }, running: "Fetching every remote…", done: "Fetched every remote", aside: true });
  assert.deepEqual(words(fetchOf("origin")),
    { command: "fetch_remotes", args: { remote: "origin" }, running: "Fetching origin…", done: "Fetched origin", aside: true });
  assert.deepEqual(words(pushOf("main", { to: { refname: "refs/remotes/fork/main", name: "fork/main" }, force: "with_lease" })), {
    command: "push_branch",
    args: { to: "refs/remotes/fork/main", tags: false, force: "with_lease" },
    running: "Pushing main to fork/main…",
    done: "Pushed main",
    aside: true,
  });
  assert.deepEqual(words(pushOfTag("v1", "origin")).args, { refname: "refs/tags/v1", remote: "origin" });
});
