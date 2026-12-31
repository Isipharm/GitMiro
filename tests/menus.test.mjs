import assert from "node:assert/strict";
import test from "node:test";
import { branchMenu, commitFileMenu, commitMenu, fileMenu, remoteMenu, systemPath, tagMenu } from "../src/menus.ts";

/** What shows, group by group: "!" before an entry in red, "×" before one that cannot be chosen. */
const shown = (groups) => groups
  .map((group) => group.filter(Boolean).map(({ label, danger, blocked }) => `${danger ? "!" : ""}${blocked ? "×" : ""}${label}`))
  .filter((group) => group.length);
const reasons = (groups) => groups.flat().filter((item) => typeof item?.blocked === "string").map(({ label, blocked }) => [label, blocked]);
/** Chooses an entry as the page does. */
const choose = (groups, label) => groups.flat().find((item) => item?.label === label).run("row");

const A = "a".repeat(40);
const B = "b".repeat(40);
const onMain = { state: "attached", refname: "refs/heads/main", name: "main", id: A };
const idle = { busy: false };
const NETWORK = "The network is in use";

const local = (name, extra = {}) => ({
  refname: `refs/heads/${name}`, name, id: A, symbolic_target: null, current: false, upstream: null, worktree: null, prunable: false, ...extra,
});
const originMain = { ...local("origin/main"), refname: "refs/remotes/origin/main" };

test("the menu of a branch: what makes no sense on the current one is absent, not blocked", () => {
  assert.deepEqual(shown(branchMenu(local("main", { current: true }), onMain, idle)), [["New branch from here…"], ["Rename…", "Set upstream…"], ["Copy branch name"]]);
  const followed = local("main", { current: true, upstream: { refname: "refs/remotes/origin/main", name: "origin/main", gone: false, ahead: 0, behind: 0 } });
  assert.deepEqual(shown(branchMenu(followed, onMain, idle))[1], ["Rename…", "Set upstream…", "Remove upstream"]);
  assert.deepEqual(shown(branchMenu(local("topic"), onMain, idle)), [
    ["Checkout branch", "New branch from here…", "Merge into current", "Rebase current onto it"],
    ["Rename…", "Set upstream…"],
    ["!Delete"],
    ["Copy branch name"],
  ]);
});

test("the menu of a remote branch: a detached HEAD has no branch to push, and one thing at a time reaches a server", () => {
  const rows = (blocked) => [
    ["Checkout branch", "Merge into current", "Rebase current onto it"],
    [`${blocked}Push current to it`, "Pull into current"],
    ["!Delete remote branch…"],
    ["Copy branch name"],
  ];
  assert.deepEqual(shown(branchMenu(originMain, onMain, idle)), rows(""));
  assert.deepEqual(shown(branchMenu(originMain, { state: "detached", id: B }, idle)), rows("×"));
  const online = branchMenu(originMain, onMain, { busy: false, network: NETWORK });
  assert.deepEqual(reasons(online), ["Push current to it", "Pull into current", "Delete remote branch…"].map((label) => [label, NETWORK]));
});

test("a branch of another worktree says why it cannot be taken; a busy page blocks all but the copy", () => {
  const elsewhere = branchMenu(local("elsewhere", { worktree: "/tmp/other" }), onMain, idle);
  assert.deepEqual(reasons(elsewhere).map(([label]) => label), ["Checkout branch", "Rename…", "Delete"]);
  assert.deepEqual(shown(branchMenu(local("topic"), onMain, { busy: true })).flat().filter((label) => !label.includes("×")), ["Copy branch name"]);
});

test("a symbolic reference can only be copied", () => {
  assert.deepEqual(shown(branchMenu({ ...originMain, symbolic_target: "refs/remotes/origin/main" }, onMain, idle)), [["Copy branch name"]]);
});

test("the menu of a commit: the last one is not rebased but can be amended", () => {
  const calls = [];
  const on = { ...idle, onAction: (...call) => calls.push(call) };
  const last = commitMenu({ id: A, parents: [B] }, onMain, { ...on, onAmend() {} });
  assert.deepEqual(shown(last), [
    ["Show status to amend this commit"],
    ["Checkout commit", "New branch from here…", "New tag…"],
    ["Revert", "Cherry-pick", "!Reset to it…"],
    ["Copy hash"],
  ]);
  const merge = commitMenu({ id: B, parents: [A, A] }, onMain, on);
  assert.deepEqual(shown(merge), [
    ["Checkout commit", "New branch from here…", "New tag…"],
    ["Interactive rebase…", "×Revert", "×Cherry-pick", "!Reset to it…"],
    ["Copy hash"],
  ]);
  choose(merge, "Reset to it…");
  assert.deepEqual(calls, [["reset", "row"]]);
  assert.deepEqual(shown(commitMenu({ id: B, parents: [A] }, onMain, { ...on, shown: ["detach", "cherry-pick"] })), [
    ["New branch from here…", "New tag…"],
    ["Interactive rebase…", "Revert", "!Reset to it…"],
    ["Copy hash"],
  ], "without what has a button next to it");
});

test("the menu of a tag: it is pushed to a remote by its name; one that leads to no commit cannot be checked out", () => {
  const calls = [];
  const on = { ...idle, lost: false, remotes: ["origin", "fork"], onPush: (...call) => calls.push(call) };
  const menu = tagMenu(on);
  assert.deepEqual(shown(menu), [["Checkout tag's commit"], ["Push to origin", "Push to fork"], ["!Delete tag"], ["Copy tag name"]]);
  choose(menu, "Push to fork");
  assert.deepEqual(calls, [["fork", "row"]]);
  assert.deepEqual(reasons(tagMenu({ ...on, lost: true, network: NETWORK })),
    [["Checkout tag's commit", "This tag does not lead to a commit"], ["Push to origin", NETWORK], ["Push to fork", NETWORK]]);
  assert.deepEqual(shown(tagMenu({ ...on, busy: true })).flat().filter((label) => !label.includes("×")), ["Copy tag name"]);
});

test("the menu of a remote says why it cannot be changed here", () => {
  const remote = { edit_blocked: null, remove_blocked: null, fetch_blocked: null };
  assert.deepEqual(shown(remoteMenu(remote, idle)), [["Edit…", "!Remove"], ["Fetch"]]);
  assert.deepEqual(reasons(remoteMenu({ ...remote, edit_blocked: "it has several URLs" }, idle)), [["Edit…", "it has several URLs"]]);
  assert.deepEqual(reasons(remoteMenu(remote, { busy: false, network: NETWORK })).length, 3);
  assert.deepEqual(shown(remoteMenu(remote, { busy: true })), [["×Edit…", "!×Remove"], ["×Fetch"]]);
});

const entry = (kind, extra = {}) => ({ path: "a/b.txt", path_bytes: [97], kind, submodule: false, other_commit: false, changed_inside: false, ...extra });
const files = (kind, group, extra = {}, on = {}) => shown(fileMenu(entry(kind, extra), group, { busy: false, onBlame() {}, onHistory() {}, ...on }));
const copies = ["Copy path", "Copy relative path"];

test("the menu of a changed file offers what its list allows", () => {
  assert.deepEqual(files("modified", "unstaged"), [
    ["Stage file"], ["!Discard file changes…", "Blame file", "File history", "!Delete file…", "Show in file explorer"], copies,
  ]);
  assert.deepEqual(files("modified", "staged"), [["Unstage file"], ["!Discard file changes…", "Blame file", "File history", "Show in file explorer"], copies]);
  // Git has nothing to say of a new file, and nothing keeps what is in it.
  assert.deepEqual(files("added", "unstaged", {}, { onBlame: undefined, onHistory: undefined }), [["Stage file"], ["!Delete file…", "Show in file explorer"], copies]);
  assert.deepEqual(files("removed", "unstaged", {}, { onBlame: undefined }), [["Stage file"], ["!Discard file changes…", "File history", "Show in file explorer"], copies]);
});

test("a conflict is settled, never discarded; a submodule keeps its folder", () => {
  assert.deepEqual(files("conflicting", "unstaged"), [
    ["Stage resolution"],
    ["Resolve conflict: keep current", "Resolve conflict: keep incoming"],
    ["Blame file", "File history", "Show in file explorer"],
    copies,
  ]);
  const inside = fileMenu(entry("modified", { submodule: true, changed_inside: true }), "unstaged", { busy: false });
  assert.deepEqual(reasons(inside), [["Stage file", "Commit its changes in the submodule first"]]);
  assert.deepEqual(shown(inside), [["×Stage file"], ["Show in file explorer"], copies]);
});

test("an operation in progress keeps its changes; the paths can always be copied", () => {
  const reason = "Finish or abort the merge before discarding changes";
  assert.deepEqual(reasons(fileMenu(entry("modified"), "unstaged", { busy: false, discardBlocked: reason })), [["Discard file changes…", reason], ["Delete file…", reason]]);
  const copied = [];
  const menu = commitFileMenu({ onReveal() {}, onCopy: (absolute) => copied.push(absolute) });
  assert.deepEqual(shown(menu), [["Show in file explorer"], copies]);
  copies.forEach((label) => choose(menu, label));
  assert.deepEqual(copied, [true, false]);
});

test("an absolute path is the one of the system", () => {
  assert.equal(systemPath("C:/repos/one", "a/b c.txt"), "C:\\repos\\one\\a\\b c.txt");
  assert.equal(systemPath("//server/share/one", "a"), "\\\\server\\share\\one\\a");
  assert.equal(systemPath("/home/me/one", "a/b\\c"), "/home/me/one/a/b\\c");
  assert.equal(systemPath("D:/", "a"), "D:\\a");
});
