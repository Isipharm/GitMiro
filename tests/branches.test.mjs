import assert from "node:assert/strict";
import test from "node:test";
import {
  actionBlocker,
  branchActions,
  branchAt,
  branchBadges,
  branchMutation,
  branchText,
  commitBlocker,
  commitLabels,
  createRequestGuard,
  defaultUpstream,
  headMoved,
  headText,
  pullSource,
  readSnapshot,
  runBranchMutation,
  startedBy,
  trackingName,
  trackingState,
  trackingText,
  upstreamTargets,
} from "../src/branches.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const TOKEN = "gm87-v2 /repo attached refs/heads/main " + A + " 0123";
const noConfig = { remote: null, merge: null };

function local(name, extra = {}) {
  return { refname: `refs/heads/${name}`, name, id: A, symbolic_target: null, current: false, upstream: null, config: noConfig, worktree: null, prunable: false, ...extra };
}
function remote(name, extra = {}) {
  return { ...local(name, extra), refname: `refs/remotes/${name}`, ...extra };
}
const upstream = (name, extra = {}) => ({ refname: `refs/remotes/${name}`, name, gone: false, ahead: 0, behind: 0, ...extra });
const originConfig = (branch) => ({ remote: "origin", merge: `refs/heads/${branch}` });

const main = local("main", { current: true, upstream: upstream("origin/main", { ahead: 2, behind: 1 }), config: originConfig("main") });
const topic = local("topic", { id: B });
const gone = local("gone", { upstream: upstream("origin/gone", { gone: true, ahead: null, behind: null }), config: originConfig("gone") });
const unmapped = local("unmapped", { config: { remote: "nowhere", merge: "refs/heads/unmapped" } });
const elsewhere = local("elsewhere", { worktree: "/tmp/other" });
const originMain = remote("origin/main", { id: C });
const originFeature = remote("origin/feature/x", { id: C });
const originHead = remote("origin/HEAD", { id: C, symbolic_target: "refs/remotes/origin/main" });
const list = (head = { state: "attached", refname: "refs/heads/main", name: "main", id: A }) => ({
  head,
  local: [elsewhere, gone, main, topic, unmapped],
  remote: [originHead, originFeature, originMain],
  local_changes: true,
  token: TOKEN,
});

// A fake `invoke` that records each call and answers from `handlers` (a value, or a function of the arguments).
function fakeInvoke(handlers) {
  const calls = [];
  const invoke = async (command, args) => {
    calls.push([command, args]);
    const handler = handlers[command];
    if (handler === undefined) throw new Error(`unexpected command ${command}`);
    return typeof handler === "function" ? handler(args) : handler;
  };
  return { invoke, calls };
}

test("HEAD states: attached shows the branch, detached the commit, unborn the name without an id", () => {
  assert.equal(headText({ state: "attached", refname: "refs/heads/main", name: "main", id: A }), "On main at aaaaaaa");
  assert.equal(headText({ state: "detached", id: B }), "Detached HEAD at bbbbbbb");
  assert.equal(headText({ state: "unborn", refname: "refs/heads/main", name: "main" }), "On main, no commit yet");
});

test("upstream states: none, present, gone and unmappable are told apart; unknown counts are never 0", () => {
  assert.equal(trackingState(topic), "none");
  assert.equal(trackingText(topic), "No upstream.");
  assert.equal(trackingState(main), "present");
  assert.equal(trackingText(main), "Tracks origin/main: 2 ahead, 1 behind.");
  assert.equal(trackingText(local("x", { upstream: upstream("origin/x"), config: originConfig("x") })), "Tracks origin/x: up to date with it.");
  assert.equal(trackingState(gone), "gone");
  assert.equal(trackingText(gone), "Tracks origin/gone, which no longer exists: ahead/behind unknown.");
  assert.equal(trackingState(unmapped), "unmapped");
  assert.match(trackingText(unmapped), /cannot map.*branch\.unmapped\.remote = nowhere, branch\.unmapped\.merge = refs\/heads\/unmapped/);
  const unknown = local("u", { upstream: upstream("origin/u", { ahead: null, behind: 3 }), config: originConfig("u") });
  assert.equal(trackingText(unknown), "Tracks origin/u: ahead/behind unknown.");
  for (const branch of [gone, unknown]) {
    assert.ok(!/\b0\b/.test(`${trackingText(branch)} ${branchBadges(branch).join(" ")}`), branch.name);
  }
  // No upstream is never "in sync", and a remote-tracking branch has no tracking line.
  assert.deepEqual(branchBadges(topic), []);
  assert.equal(trackingText(originMain), null);
});

test("sidebar badges: current, counts, gone, unmappable, worktree and symbolic target", () => {
  assert.deepEqual(branchBadges(main), ["current", "↑2 ↓1"]);
  assert.deepEqual(branchBadges(gone), ["gone"]);
  assert.deepEqual(branchBadges(unmapped), ["unmapped"]);
  assert.deepEqual(branchBadges(elsewhere), ["worktree"]);
  assert.deepEqual(branchBadges(originHead), ["→ origin/main"]);
  assert.deepEqual(branchBadges(local("u", { upstream: upstream("origin/u", { ahead: null, behind: null }), config: originConfig("u") })), ["↑? ↓?"]);
  // The tooltip of its row spells them out.
  assert.equal(branchText(main), "main\nCurrent branch at aaaaaaa\nTracks origin/main: 2 ahead, 1 behind.\nAhead and behind are those of the last fetch.");
  assert.equal(branchText(elsewhere), "elsewhere\nAt aaaaaaa\nNo upstream.\nChecked out in another worktree: /tmp/other");
  assert.equal(branchText(originMain), "origin/main\nAt ccccccc");
});

test("a symbolic reference and a branch of another worktree are no action targets", () => {
  const head = list().head;
  assert.deepEqual(branchActions(originHead), []);
  assert.match(actionBlocker("track", originHead, head), /symbolic reference/);
  assert.match(actionBlocker("checkout", elsewhere, head), /another worktree \(\/tmp\/other\)/);
  assert.match(actionBlocker("rename", elsewhere, head), /another worktree/);
  assert.match(actionBlocker("delete", elsewhere, head), /another worktree/);
  assert.equal(actionBlocker("upstream", elsewhere, head), null);
  assert.match(actionBlocker("checkout", main, head), /already the current branch/);
  assert.match(actionBlocker("delete", main, head), /current branch/);
  assert.equal(actionBlocker("checkout", topic, head), null);
  assert.equal(actionBlocker("delete", gone, head), null, "a gone branch follows the same rules");
  assert.match(actionBlocker("unupstream", topic, head), /has no upstream/);
  assert.equal(actionBlocker("unupstream", unmapped, head), null);
  assert.match(actionBlocker("checkout", originMain, head), /does not apply/);
  assert.match(actionBlocker("track", topic, head), /does not apply/);
  assert.deepEqual(branchActions(originMain), ["track", "pull", "merge", "rebase", "delete-remote"]);
});

test("upstream targets: remote-tracking and other local branches, never origin/HEAD nor the branch itself", () => {
  const targets = upstreamTargets(list(), topic).map((branch) => branch.name);
  assert.deepEqual(targets, ["origin/feature/x", "origin/main", "elsewhere", "gone", "main", "unmapped"]);
  assert.equal(defaultUpstream(list(), main), "refs/remotes/origin/main");
  assert.equal(defaultUpstream(list(), local("feature/x")), "refs/remotes/origin/feature/x");
  assert.equal(defaultUpstream(list(), topic), "");
  // The remote branch of the same name, not one that only ends like it (origin/feature/x sorts before origin/x).
  const withX = { ...list(), remote: [originFeature, remote("origin/x", { id: C })] };
  assert.equal(defaultUpstream(withX, local("x")), "refs/remotes/origin/x");
  assert.equal(defaultUpstream({ ...list(), remote: [originFeature] }, local("x")), "");
  assert.equal(trackingName(originFeature), "feature/x");
});

test("opening a confirmation only reads the branches, and shows the fresh read, not the id the graph showed", async () => {
  const fresh = list();
  fresh.local = fresh.local.map((branch) => branch.name === "topic" ? { ...branch, id: C } : branch);
  const { invoke, calls } = fakeInvoke({ list_branches: fresh });
  const snapshot = await readSnapshot(invoke, "/repo", { action: "checkout", refname: "refs/heads/topic", shownId: B });
  assert.deepEqual(calls, [["list_branches", { path: "/repo" }]]);
  assert.equal(snapshot.branch.id, C);
  const mutation = branchMutation("checkout", snapshot, { name: "", target: "" });
  assert.deepEqual(mutation.args, { refname: "refs/heads/topic", expectedId: C, token: TOKEN });
  assert.equal(mutation.command, "checkout_branch");
});

test("a branch gone, or no longer accepting the action, between selection and confirmation is refused", async () => {
  const { invoke } = fakeInvoke({ list_branches: list() });
  await assert.rejects(readSnapshot(invoke, "/repo", { action: "delete", refname: "refs/heads/vanished", shownId: A }), /vanished no longer exists\. Nothing was changed/);
  await assert.rejects(readSnapshot(invoke, "/repo", { action: "checkout", refname: "refs/heads/main", shownId: A }), /already the current branch/);
  await assert.rejects(readSnapshot(invoke, "/repo", { action: "track", refname: "refs/remotes/origin/HEAD", shownId: C }), /symbolic/);
});

test("create starts from HEAD's fresh commit, or a chosen branch, never from an unborn HEAD", async () => {
  const attached = await readSnapshot(fakeInvoke({ list_branches: list() }).invoke, "/repo", { action: "create", refname: null, shownId: null });
  assert.deepEqual(branchMutation("create", attached, { name: "new", target: "" }).args, { name: "new", startId: A, token: TOKEN });
  const detached = await readSnapshot(fakeInvoke({ list_branches: list({ state: "detached", id: B }) }).invoke, "/repo", { action: "create", refname: null, shownId: null });
  assert.equal(branchMutation("create", detached, { name: "new", target: "" }).args.startId, B);
  const fromTopic = await readSnapshot(fakeInvoke({ list_branches: list() }).invoke, "/repo", { action: "create", refname: "refs/heads/topic", shownId: B });
  assert.deepEqual(branchMutation("create", fromTopic, { name: "new", target: "" }).args, { name: "new", startId: B, token: TOKEN });
  const unborn = list({ state: "unborn", refname: "refs/heads/main", name: "main" });
  await assert.rejects(readSnapshot(fakeInvoke({ list_branches: unborn }).invoke, "/repo", { action: "create", refname: null, shownId: null }), /no commit yet/);
  assert.throws(() => branchMutation("create", { branches: unborn, branch: null }, { name: "new", target: "" }), /no commit yet/);
});

test("track, rename and delete send the shown branch, its id and the token", () => {
  const snapshot = (branch) => ({ branches: list(), branch });
  assert.deepEqual(branchMutation("track", snapshot(originFeature), { name: "feature/x", target: "" }), {
    command: "create_tracking_branch",
    args: { remoteRefname: "refs/remotes/origin/feature/x", expectedId: C, name: "feature/x", token: TOKEN },
    running: "Creating feature/x from origin/feature/x…",
    done: "Created feature/x, tracking origin/feature/x, and switched to it",
  });
  assert.deepEqual(branchMutation("rename", snapshot(main), { name: "trunk", target: "" }).args,
    { refname: "refs/heads/main", expectedId: A, newName: "trunk", token: TOKEN });
  const deletion = branchMutation("delete", snapshot(gone), { name: "", target: "" });
  assert.equal(deletion.command, "delete_branch");
  assert.deepEqual(deletion.args, { refname: "refs/heads/gone", expectedId: A, token: TOKEN });
});

test("merge and rebase take a local or remote-tracking branch, and put aside only what there is", () => {
  const head = list().head;
  for (const action of ["merge", "rebase"]) {
    assert.match(actionBlocker(action, main, head), /is the current branch/);
    assert.match(actionBlocker(action, topic, { state: "unborn", refname: "refs/heads/new", name: "new" }), /no commit yet/);
    for (const branch of [topic, originMain, elsewhere]) assert.equal(actionBlocker(action, branch, head), null);
  }
  const input = { name: "", target: "", fastForward: false, autostash: true };
  assert.deepEqual(branchMutation("merge", { branches: list(), branch: originMain }, input), {
    command: "merge_branch",
    args: { refname: "refs/remotes/origin/main", expectedId: C, token: TOKEN, fastForward: false, autostash: true },
    running: "Merging origin/main…",
    done: "Merged origin/main into main",
  });
  const clean = { ...list({ state: "detached", id: B }), local_changes: false };
  const mutation = branchMutation("merge", { branches: clean, branch: topic }, input);
  assert.deepEqual([mutation.args.autostash, mutation.done], [false, "Merged topic into HEAD"]);
  assert.deepEqual(branchMutation("rebase", { branches: list(), branch: originMain }, input), {
    command: "rebase_branch",
    args: { refname: "refs/remotes/origin/main", expectedId: C, token: TOKEN, autostash: true },
    running: "Rebasing onto origin/main…",
    done: "Rebased main onto origin/main",
  });
});

test("a pull takes a remote-tracking branch, and by itself the upstream or the branch of the same name", () => {
  const head = list().head;
  assert.match(actionBlocker("pull", topic, head), /does not apply/);
  assert.match(actionBlocker("pull", originMain, { state: "unborn", refname: "refs/heads/new", name: "new" }), /nothing to pull/);
  assert.equal(actionBlocker("pull", originFeature, head), null);
  const pull = () => branchMutation("pull", { branches: list(), branch: originFeature }, { name: "", target: "", fastForward: true, rebase: true, autostash: true });
  const { args: { operationId, ...args }, ...mutation } = pull();
  assert.deepEqual({ ...mutation, args }, {
    command: "pull_branch",
    args: { refname: "refs/remotes/origin/feature/x", expectedId: C, token: TOKEN, rebase: true, autostash: true },
    running: "Pulling origin/feature/x…",
    done: "Pulled origin/feature/x into main",
  });
  assert.match(operationId, /^[\w-]{1,64}$/);
  assert.notEqual(pull().args.operationId, operationId, "a cancel never reaches another pull");

  const on = (branch) => pullSource({ ...list(), local: [{ ...branch, current: true }] });
  assert.equal(on(main), originMain);
  assert.equal(on(local("feature/x")), originFeature);
  assert.match(on(topic), /^topic has no upstream on a remote/);
  assert.match(on(local("x", { upstream: { ...upstream("main"), refname: "refs/heads/main" } })), /has no upstream on a remote/);
  assert.match(on(gone), /origin\/gone, which no longer exists.* Fetch first/);
  assert.match(on(unmapped), /cannot map/);
  assert.match(pullSource({ ...list(), local: [topic] }), /No branch is checked out/);
  const fork = { ...originFeature, refname: "refs/remotes/fork/feature/x", name: "fork/feature/x" };
  assert.equal(pullSource({ ...list(), local: [{ ...local("feature/x"), current: true }], remote: [fork, originFeature] }), originFeature);
});

test("deleting a remote branch says what is lost with it, and sends what was shown", async () => {
  const { head } = list();
  assert.match(actionBlocker("delete-remote", topic, head), /does not apply/);
  assert.match(actionBlocker("delete-remote", originHead, head), /symbolic reference/);
  const lost = { commit_count: 1, commits: [{ id: C, subject: "Theirs" }], staged: [], files: [] };
  const { invoke, calls } = fakeInvoke({ list_branches: list(), remote_branch_losses: lost });
  const { refname } = originFeature;
  const snapshot = await readSnapshot(invoke, "/repo", { action: "delete-remote", refname, shownId: C });
  assert.deepEqual(calls[1], ["remote_branch_losses", { path: "/repo", refname, expectedId: C }]);
  assert.deepEqual(snapshot, { branches: list(), branch: originFeature, lost });
  const { args: { operationId, ...args }, ...mutation } = branchMutation("delete-remote", snapshot, {});
  assert.deepEqual({ ...mutation, args }, {
    command: "delete_remote_branch",
    args: { refname, expectedId: C },
    running: "Deleting origin/feature/x on its remote…",
    done: "Deleted origin/feature/x on its remote",
  });
  assert.match(operationId, /^[\w-]{1,64}$/);
});

test("a prune deletes the branches offered that are left ticked", () => {
  const branches = { ...list(), local: [main, gone, local("old", { prunable: true }), local("fix/dev", { id: B, prunable: true })] };
  assert.equal(actionBlocker("prune", null, { state: "unborn", refname: "refs/heads/new", name: "new" }), null);
  const prune = (kept) => branchMutation("prune", { branches, branch: null }, { kept });
  assert.deepEqual(prune(["refs/heads/old"]), {
    command: "delete_gone_branches",
    args: { branches: [{ refname: "refs/heads/fix/dev", id: B }], token: TOKEN },
    running: "Deleting fix/dev…",
    done: "Deleted fix/dev",
  });
  assert.deepEqual([prune([]).args.branches.length, prune([]).done], [2, "Deleted 2 branches"]);
});

test("an interactive rebase sends the steps chosen, about the commits read after the branches", async () => {
  const commit = { id: B, subject: "Topic", parents: [A] };
  const steps = [{ id: C, action: "pick", message: "Last\n" }];
  const { invoke, calls } = fakeInvoke({ list_branches: list(), interactive_rebase_steps: steps });
  const snapshot = await readSnapshot(invoke, "/repo", { action: "interactive-rebase", refname: null, shownId: null, commit });
  assert.deepEqual(calls, [["list_branches", { path: "/repo" }], ["interactive_rebase_steps", { path: "/repo", commitId: B }]]);
  assert.deepEqual(snapshot.steps, steps);
  const chosen = [{ ...steps[0], action: "reword", newMessage: "New" }];
  assert.deepEqual(branchMutation("interactive-rebase", snapshot, { steps: chosen, autostash: true }), {
    command: "interactive_rebase",
    args: { commitId: B, steps: [{ id: C, action: "reword", message: "New" }], token: TOKEN, autostash: true },
    running: "Rebasing onto bbbbbbb…",
    done: "Rebased main onto bbbbbbb",
  });
  const started = (action, rebase = false) => startedBy(action, { rebase });
  assert.deepEqual([started("interactive-rebase"), started("pull"), started("pull", true), started("revert")], ["rebase", "merge", "rebase", "revert"]);
});

test("a commit offers what applies to it, and a reset says what it loses as read after the branches", async () => {
  const commit = { id: B, subject: "Topic", parents: [A] };
  const merge = { ...commit, parents: [A, C] };
  const { head } = list();
  const actions = ["detach", "create", "interactive-rebase", "cherry-pick", "revert", "reset"];
  const blocked = (commit, head) => actions.filter((action) => commitBlocker(action, commit, head));
  assert.deepEqual(blocked(commit, head), []);
  for (const other of [merge, { ...commit, parents: [] }]) assert.deepEqual(blocked(other, head), ["cherry-pick", "revert"]);
  assert.deepEqual(blocked(commit, { state: "unborn", refname: "refs/heads/new", name: "new" }), ["interactive-rebase", "cherry-pick", "revert", "reset"]);
  assert.deepEqual(blocked({ ...commit, id: A }, head), ["interactive-rebase"], "nothing comes after HEAD");

  const lost = { commit_count: 1, commits: [{ id: A, subject: "Main" }], staged: [], files: ["f.txt"] };
  const { invoke, calls } = fakeInvoke({ list_branches: list(), reset_losses: lost });
  const read = (action, on = commit) => readSnapshot(invoke, "/repo", { action, refname: null, shownId: null, commit: on });
  const snapshot = await read("reset");
  assert.deepEqual(calls, [["list_branches", { path: "/repo" }], ["reset_losses", { path: "/repo", commitId: B }]]);
  assert.deepEqual(snapshot, { branches: list(), branch: null, commit, lost, steps: undefined });
  await assert.rejects(read("revert", merge), /Only a commit with one parent/);
  assert.equal((await read("detach")).lost, undefined);

  const mutation = (action) => branchMutation(action, snapshot, { name: "new", target: "", reset: "hard" });
  for (const [action, sent, running, done] of [
    ["detach", "detach", "Checking out bbbbbbb…", "Checked out bbbbbbb"],
    ["cherry-pick", "cherry-pick", "Cherry-picking bbbbbbb…", "Cherry-picked bbbbbbb"],
    ["revert", "revert", "Reverting bbbbbbb…", "Reverted bbbbbbb"],
    ["reset", "hard", "Resetting to bbbbbbb…", "Reset to bbbbbbb"],
  ]) {
    assert.deepEqual(mutation(action), { command: "commit_action", args: { commitId: B, token: TOKEN, action: sent, lostCommits: 1 }, running, done });
  }
  assert.deepEqual(mutation("create").args, { name: "new", startId: B, token: TOKEN });
});

test("set and remove upstream send the shown settings, upstream and target; removal sends null targets", () => {
  const set = branchMutation("upstream", { branches: list(), branch: main }, { name: "", target: "refs/heads/topic" });
  assert.equal(set.command, "set_branch_upstream");
  assert.deepEqual(set.args, {
    refname: "refs/heads/main",
    expectedId: A,
    expectedConfig: { remote: "origin", merge: "refs/heads/main" },
    expectedUpstream: "refs/remotes/origin/main",
    upstreamRefname: "refs/heads/topic",
    upstreamId: B,
    token: TOKEN,
  });
  const first = branchMutation("upstream", { branches: list(), branch: topic }, { name: "", target: "refs/remotes/origin/main" });
  assert.deepEqual([first.args.expectedConfig, first.args.expectedUpstream], [noConfig, null]);
  const removal = branchMutation("unupstream", { branches: list(), branch: unmapped }, { name: "", target: "refs/remotes/origin/main" });
  assert.deepEqual(removal.args, {
    refname: "refs/heads/unmapped",
    expectedId: A,
    expectedConfig: { remote: "nowhere", merge: "refs/heads/unmapped" },
    expectedUpstream: null,
    upstreamRefname: null,
    upstreamId: null,
    token: TOKEN,
  });
  assert.throws(() => branchMutation("upstream", { branches: list(), branch: topic }, { name: "", target: "refs/remotes/origin/HEAD" }), /Choose the upstream/);
  assert.throws(() => branchMutation("upstream", { branches: list(), branch: topic }, { name: "", target: "refs/heads/topic" }), /Choose the upstream/);
});

const checkout = () => branchMutation("checkout", { branches: list(), branch: topic }, { name: "", target: "" });

test("success: the action's own summary is shown and the branches are read again, nothing else", async () => {
  const { invoke, calls } = fakeInvoke({ checkout_branch: { branch: "topic" }, list_branches: list() });
  const result = await runBranchMutation(invoke, "/repo", checkout());
  assert.deepEqual(calls.map(([command]) => command), ["checkout_branch", "list_branches"]);
  assert.deepEqual(calls[0][1], { path: "/repo", refname: "refs/heads/topic", expectedId: B, token: TOKEN });
  assert.deepEqual(result.summary, { branch: "topic" });
  assert.equal(result.error, null);
  assert.equal(result.branches.token, TOKEN);
});

test("a stale token is refused once, not retried, and the repository and branches are read again", async () => {
  const stale = "The repository changed since the branches were shown (HEAD, index or working tree). Nothing was changed; reload the branches and try again";
  const { invoke, calls } = fakeInvoke({
    checkout_branch: () => Promise.reject(stale),
    read_repository: { branch: "main" },
    list_branches: list(),
  });
  const result = await runBranchMutation(invoke, "/repo", checkout());
  assert.deepEqual(calls.map(([command]) => command), ["checkout_branch", "read_repository", "list_branches"]);
  assert.deepEqual(calls[1][1], { path: "/repo" });
  assert.equal(result.error, stale);
  assert.deepEqual(result.summary, { branch: "main" });
});

test("an error after a partial change reloads the repository, and a failed reload is reported, not hidden", async () => {
  const partial = "Switched to 'topic', but Git reported an error afterwards: hook failed";
  const reloaded = await runBranchMutation(fakeInvoke({
    checkout_branch: () => Promise.reject(partial),
    read_repository: { branch: "topic" },
    list_branches: list(),
  }).invoke, "/repo", checkout());
  assert.deepEqual([reloaded.error, reloaded.summary], [partial, { branch: "topic" }]);
  const unreadable = await runBranchMutation(fakeInvoke({
    checkout_branch: () => Promise.reject(partial),
    read_repository: () => Promise.reject("Could not read repository"),
    list_branches: () => Promise.reject("Could not read the branches"),
  }).invoke, "/repo", checkout());
  assert.equal(unreadable.summary, null);
  assert.equal(unreadable.reloadError, "Could not read repository");
  assert.equal(unreadable.branches, null);
  assert.equal(unreadable.branchesError, "Could not read the branches");
});

test("an answer for a repository closed or reopened since, or overtaken by a later list, is dropped", () => {
  const guard = createRequestGuard();
  guard.setRepository("/one");
  const action = guard.begin("/one");
  const firstList = guard.begin("/one", true);
  const secondList = guard.begin("/one", true);
  assert.equal(action(), true);
  assert.equal(firstList(), false, "a later list wins");
  assert.equal(secondList(), true);
  guard.setRepository("/two");
  assert.equal(action(), false, "another repository was opened meanwhile");
  assert.equal(secondList(), false);
  const reopened = guard.begin("/two");
  guard.setRepository("/two");
  assert.equal(reopened(), false, "the same repository opened again starts afresh");
  assert.equal(guard.begin("/one")(), false, "a request for a repository that is not open never applies");
});

test("HEAD moved in a terminal: another commit, another branch on the same commit, detached, or no commit any more", () => {
  const on = (name, id = A) => ({ state: "attached", refname: `refs/heads/${name}`, name, id });
  const shown = { branch: "main", history_head: A };
  assert.equal(headMoved(shown, on("main")), false);
  assert.equal(headMoved(shown, on("main", B)), true, "same branch, another commit");
  assert.equal(headMoved(shown, on("topic")), true, "another branch, same commit");
  assert.equal(headMoved(shown, { state: "detached", id: A }), true, "detached on the same commit");
  assert.equal(headMoved(shown, { state: "unborn", refname: "refs/heads/main", name: "main" }), true, "an orphan branch");
  const detached = { branch: "Detached HEAD", history_head: A };
  assert.equal(headMoved(detached, { state: "detached", id: A }), false);
  assert.equal(headMoved(detached, on("main")), true);
  // `(detached)` is a valid branch name: the state tells it from a detached HEAD, never the label.
  assert.equal(headMoved({ branch: "(detached)", history_head: A }, on("(detached)")), false);
  assert.equal(headMoved({ branch: "(detached)", history_head: A }, { state: "detached", id: A }), true);
  assert.equal(headMoved(detached, on("(detached)")), true);
  const unborn = { branch: "main", history_head: null };
  assert.equal(headMoved(unborn, { state: "unborn", refname: "refs/heads/main", name: "main" }), false);
  assert.equal(headMoved(unborn, on("main")), true, "the first commit");
});

test("a branch and the remote one that it follows make one label", () => {
  const reference = (kind, name, upstream = null) => ({ id: A, kind, name, upstream });
  const labels = (...references) => commitLabels(references, true).map(({ name, followed }) => followed ? `${name}=` : name);
  const origin = [reference("remote", "origin/HEAD"), reference("remote", "origin/main")];
  assert.deepEqual(labels(reference("local", "main", "origin/main"), ...origin, reference("tag", "v1")), ["main=", "origin/HEAD", "v1"]);
  assert.deepEqual(labels(reference("local", "feat/a", "origin/feat/a"), reference("remote", "origin/feat/a")), ["feat/a="]);
  // On another commit, or followed by nobody: each has its own.
  assert.deepEqual(labels(reference("local", "main", "origin/main")), ["main"]);
  assert.deepEqual(labels(reference("local", "main"), ...origin), ["main", "origin/HEAD", "origin/main"]);
  assert.deepEqual(labels(reference("local", "main", "origin/main"), ...origin, reference("remote", "fork/main")), ["main=", "origin/HEAD", "fork/main"]);
  // A tag may be named as a remote branch.
  assert.deepEqual(labels(reference("local", "main", "origin/main"), reference("tag", "origin/main")), ["main", "origin/main"]);
  const all = [reference("local", "main", "origin/main"), ...origin];
  assert.deepEqual(commitLabels(all, false), all);
});

test("the details of a commit name the branch that ends there, a local one first", () => {
  const reference = (kind, name, id = A) => ({ id, kind, name, upstream: null });
  const remote = [reference("remote", "origin/HEAD"), reference("remote", "origin/main")];
  assert.equal(branchAt(A, [...remote, reference("tag", "v1"), reference("local", "main")]), "main");
  assert.equal(branchAt(A, remote), "origin/main");
  assert.equal(branchAt(A, [remote[0], reference("tag", "v1"), reference("local", "main", B)]), undefined);
});
