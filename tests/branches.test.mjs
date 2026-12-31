import assert from "node:assert/strict";
import test from "node:test";
import {
  actionBlocker,
  asks,
  branchActions,
  branchAt,
  branchBadges,
  branchMutation,
  branchText,
  commitBlocker,
  commitLabels,
  defaultUpstream,
  endingOf,
  headMoved,
  headText,
  inputOf,
  labelOf,
  nameTaken,
  pullSource,
  pushBlocker,
  readTarget,
  runMutation,
  trackingName,
  trackingText,
  upstreamTargets,
} from "../src/branches.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

function local(name, extra = {}) {
  return { refname: `refs/heads/${name}`, name, id: A, symbolic_target: null, current: false, upstream: null, worktree: null, prunable: false, ...extra };
}
function remote(name, extra = {}) {
  return { ...local(name, extra), refname: `refs/remotes/${name}`, ...extra };
}
const upstream = (name, extra = {}) => ({ refname: `refs/remotes/${name}`, name, gone: false, ahead: 0, behind: 0, ...extra });

const main = local("main", { current: true, upstream: upstream("origin/main", { ahead: 2, behind: 1 }) });
const topic = local("topic", { id: B });
const gone = local("gone", { upstream: upstream("origin/gone", { gone: true, ahead: null, behind: null }) });
const elsewhere = local("elsewhere", { worktree: "/tmp/other" });
const originMain = remote("origin/main", { id: C });
const originFeature = remote("origin/feature/x", { id: C });
const originHead = remote("origin/HEAD", { id: C, symbolic_target: "refs/remotes/origin/main" });
const branches = { local: [elsewhere, gone, main, topic], remote: [originHead, originFeature, originMain] };
const onMain = { state: "attached", refname: "refs/heads/main", name: "main", id: A };
const detached = { state: "detached", id: B };
const unborn = { state: "unborn", refname: "refs/heads/new", name: "new" };
const input = inputOf({ fast_forward_merge: false, pull_with_rebase: true, auto_stash_on_merge: true });
/** The command of an action on what the page shows. */
const mutationOf = (action, target, chosen = {}, head = onMain) => branchMutation(action, { branch: null, head, branches, ...target }, { ...input, ...chosen });
/** The same without the random id that only its cancel uses. */
function online(action, target, chosen) {
  const { args: { operationId, ...args }, ...mutation } = mutationOf(action, target, chosen);
  assert.match(operationId, /^[\w-]{1,64}$/);
  return { ...mutation, args };
}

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

test("upstream states: none, present and gone are told apart; unknown counts are never 0", () => {
  assert.equal(trackingText(topic), "No upstream.");
  assert.equal(trackingText(main), "Tracks origin/main: 2 ahead, 1 behind.");
  assert.equal(trackingText(local("x", { upstream: upstream("origin/x") })), "Tracks origin/x: up to date with it.");
  assert.equal(trackingText(gone), "Tracks origin/gone, which no longer exists: ahead/behind unknown.");
  const unknown = local("u", { upstream: upstream("origin/u", { ahead: null, behind: 3 }) });
  assert.equal(trackingText(unknown), "Tracks origin/u: ahead/behind unknown.");
  for (const branch of [gone, unknown]) {
    assert.ok(!/\b0\b/.test(`${trackingText(branch)} ${branchBadges(branch).join(" ")}`), branch.name);
  }
  // No upstream is never "in sync", and a remote-tracking branch has no tracking line.
  assert.deepEqual(branchBadges(topic), []);
  assert.equal(trackingText(originMain), null);
});

test("sidebar badges: current, counts, gone, worktree and symbolic target", () => {
  assert.deepEqual(branchBadges(main), ["current", "↑2 ↓1"]);
  assert.deepEqual(branchBadges(gone), ["gone"]);
  assert.deepEqual(branchBadges(elsewhere), ["worktree"]);
  assert.deepEqual(branchBadges(originHead), ["→ origin/main"]);
  assert.deepEqual(branchBadges(local("u", { upstream: upstream("origin/u", { ahead: null, behind: null }) })), ["↑? ↓?"]);
  // The tooltip of its row spells them out.
  assert.equal(branchText(main), "main\nCurrent branch at aaaaaaa\nTracks origin/main: 2 ahead, 1 behind.\nAhead and behind are those of the last fetch.");
  assert.equal(branchText(elsewhere), "elsewhere\nAt aaaaaaa\nNo upstream.\nChecked out in another worktree: /tmp/other");
  assert.equal(branchText(originMain), "origin/main\nAt ccccccc");
});

test("a symbolic reference and a branch of another worktree are no action targets", () => {
  const head = onMain;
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
  assert.equal(actionBlocker("unupstream", gone, head), null);
  assert.match(actionBlocker("checkout", originMain, head), /does not apply/);
  assert.match(actionBlocker("track", topic, head), /does not apply/);
  assert.deepEqual(branchActions(originMain), ["track", "pull", "merge", "rebase", "delete-remote"]);
});

test("upstream targets: remote-tracking and other local branches, never origin/HEAD nor the branch itself", () => {
  const targets = upstreamTargets(branches, topic).map((branch) => branch.name);
  assert.deepEqual(targets, ["origin/feature/x", "origin/main", "elsewhere", "gone", "main"]);
  assert.equal(defaultUpstream(branches, main), "refs/remotes/origin/main");
  assert.equal(defaultUpstream(branches, local("feature/x")), "refs/remotes/origin/feature/x");
  assert.equal(defaultUpstream(branches, topic), "");
  // The remote branch of the same name, not one that only ends like it (origin/feature/x sorts before origin/x).
  assert.equal(defaultUpstream({ ...branches, remote: [originFeature, remote("origin/x", { id: C })] }, local("x")), "refs/remotes/origin/x");
  assert.equal(defaultUpstream({ ...branches, remote: [originFeature] }, local("x")), "");
  assert.equal(trackingName(originFeature), "feature/x");
});

test("only what is chosen or typed, and the deletion of a remote branch, has a dialog", () => {
  const actions = ["checkout", "track", "pull", "merge", "rebase", "delete", "unupstream", "detach", "cherry-pick", "revert"];
  assert.deepEqual(actions.filter(asks), []);
  assert.deepEqual(actions.map(labelOf).filter((label) => label.endsWith("…")), []);
  const asked = ["create", "rename", "upstream", "delete-remote", "prune", "interactive-rebase", "reset"];
  assert.deepEqual(asked.filter((action) => !asks(action) || !labelOf(action).endsWith("…")), []);
});

test("a switch goes to the branch shown, and a remote one to the local branch that follows it, else to a new one", () => {
  assert.deepEqual(mutationOf("checkout", { branch: topic }),
    { command: "checkout_branch", args: { refname: "refs/heads/topic" }, running: "Switching to topic…", done: "Switched to topic" });
  assert.deepEqual(mutationOf("track", { branch: originFeature }), {
    command: "create_tracking_branch",
    args: { refname: "refs/remotes/origin/feature/x", name: "feature/x" },
    running: "Creating feature/x from origin/feature/x…",
    done: "Created feature/x, tracking origin/feature/x, and switched to it",
  });
  const { args, done } = mutationOf("track", { branch: originMain });
  assert.deepEqual([args, done], [{ refname: "refs/heads/main" }, "Already on main"]);
  // Whatever its name; of several, the one of the same name.
  const follower = (name) => local(name, { upstream: upstream("origin/feature/x") });
  const to = (...local) => mutationOf("track", { branch: originFeature, branches: { ...branches, local } }).args.refname;
  assert.equal(to(topic, follower("mine")), "refs/heads/mine");
  assert.equal(to(follower("a"), follower("feature/x")), "refs/heads/feature/x");
});

test("a remote branch whose name clashes with a local one that does not follow it needs another name", () => {
  const taken = (remote, ...local) => nameTaken({ ...branches, local }, remote);
  const follower = local("mine", { upstream: upstream("origin/feature/x") });
  assert.deepEqual(["feature/x", "Feature/X", "feature", "feature/x/y"].filter((name) => !taken(originFeature, topic, local(name))), []);
  assert.deepEqual(["feature/xy", "feat", "x"].filter((name) => taken(originFeature, local(name))), []);
  assert.equal(taken(originFeature, local("feature/x"), follower), false, "it goes to the one that follows it");
  assert.deepEqual(mutationOf("create", { branch: remote("fork/main", { id: B }) }, { name: "theirs" }), {
    command: "create_tracking_branch",
    args: { refname: "refs/remotes/fork/main", name: "theirs" },
    running: "Creating theirs from fork/main…",
    done: "Created theirs, tracking fork/main, and switched to it",
  });
});

test("create starts from HEAD, a branch or a commit, never from an unborn HEAD", () => {
  const start = (target, head) => mutationOf("create", target, { name: "new" }, head).args;
  assert.deepEqual(start({}), { name: "new", startId: A });
  assert.equal(start({}, detached).startId, B);
  assert.equal(start({ branch: topic }).startId, B);
  assert.equal(start({ commit: { id: C, subject: "Topic", parents: [A] } }).startId, C);
  assert.match(actionBlocker("create", null, unborn), /no commit yet/);
  assert.throws(() => start({}, unborn), /no commit yet/);
});

test("rename and delete name the branch shown", () => {
  assert.deepEqual(mutationOf("rename", { branch: main }, { name: "trunk" }).args, { refname: "refs/heads/main", newName: "trunk" });
  assert.deepEqual(mutationOf("delete", { branch: gone }),
    { command: "delete_branch", args: { refname: "refs/heads/gone" }, running: "Deleting gone…", done: "Deleted gone" });
});

test("merge and rebase take a local or remote-tracking branch, and follow the settings", () => {
  for (const action of ["merge", "rebase"]) {
    assert.match(actionBlocker(action, main, onMain), /is the current branch/);
    assert.match(actionBlocker(action, topic, unborn), /no commit yet/);
    for (const branch of [topic, originMain, elsewhere]) assert.equal(actionBlocker(action, branch, onMain), null);
  }
  assert.deepEqual(mutationOf("merge", { branch: originMain }), {
    command: "merge_branch",
    args: { refname: "refs/remotes/origin/main", fastForward: false, autostash: true },
    running: "Merging origin/main…",
    done: "Merged origin/main into main",
  });
  assert.equal(mutationOf("merge", { branch: topic }, {}, detached).done, "Merged topic into HEAD");
  assert.deepEqual(mutationOf("rebase", { branch: originMain }), {
    command: "rebase_branch",
    args: { refname: "refs/remotes/origin/main", autostash: true },
    running: "Rebasing onto origin/main…",
    done: "Rebased main onto origin/main",
  });
});

test("a pull takes a remote-tracking branch, and by itself the upstream or the branch of the same name", () => {
  assert.match(actionBlocker("pull", topic, onMain), /does not apply/);
  assert.match(actionBlocker("pull", originMain, unborn), /nothing to pull/);
  assert.equal(actionBlocker("pull", originFeature, onMain), null);
  assert.deepEqual(online("pull", { branch: originFeature }), {
    command: "pull_branch",
    args: { refname: "refs/remotes/origin/feature/x", rebase: true, autostash: true },
    running: "Pulling origin/feature/x…",
    done: "Pulled origin/feature/x into main",
  });
  const id = () => mutationOf("pull", { branch: originFeature }).args.operationId;
  assert.notEqual(id(), id(), "a cancel never reaches another pull");

  const on = (branch) => pullSource({ ...branches, local: [{ ...branch, current: true }] });
  assert.equal(on(main), originMain);
  assert.equal(on(local("feature/x")), originFeature);
  assert.match(on(topic), /^topic has no upstream on a remote/);
  assert.match(on(local("x", { upstream: { ...upstream("main"), refname: "refs/heads/main" } })), /has no upstream on a remote/);
  assert.match(on(gone), /origin\/gone, which no longer exists.* Fetch first/);
  assert.match(pullSource({ ...branches, local: [topic] }), /No branch is checked out/);
  const fork = { ...originFeature, refname: "refs/remotes/fork/feature/x", name: "fork/feature/x" };
  assert.equal(pullSource({ local: [{ ...local("feature/x"), current: true }], remote: [fork, originFeature] }), originFeature);
});

test("only a branch with a commit is pushed", () => {
  assert.equal(pushBlocker(onMain), null);
  assert.match(pushBlocker(detached), /No branch/);
  assert.match(pushBlocker(unborn), /no commit yet/);
});

test("deleting a remote branch says what is lost with it, and names the commit that was shown", async () => {
  assert.match(actionBlocker("delete-remote", topic, onMain), /does not apply/);
  assert.match(actionBlocker("delete-remote", originHead, onMain), /symbolic reference/);
  const lost = { commit_count: 1, commits: [{ id: C, subject: "Theirs" }], staged: [], files: [] };
  const { invoke, calls } = fakeInvoke({ remote_branch_losses: lost });
  const { refname } = originFeature;
  assert.deepEqual(await readTarget(invoke, "/repo", "delete-remote", { branch: originFeature }), { lost });
  assert.deepEqual(calls, [["remote_branch_losses", { path: "/repo", refname, expectedId: C }]]);
  assert.deepEqual(online("delete-remote", { branch: originFeature, lost }), {
    command: "delete_remote_branch",
    args: { refname, expectedId: C },
    running: "Deleting origin/feature/x on its remote…",
    done: "Deleted origin/feature/x on its remote",
    aside: true,
  });
});

test("a prune deletes the branches offered that are left ticked", () => {
  const pruned = { ...branches, local: [main, gone, local("old", { prunable: true }), local("fix/dev", { id: B, prunable: true })] };
  assert.equal(actionBlocker("prune", null, unborn), null);
  const prune = (kept) => mutationOf("prune", { branches: pruned }, { kept });
  assert.deepEqual(prune(["refs/heads/old"]), {
    command: "delete_gone_branches",
    args: { branches: [{ refname: "refs/heads/fix/dev", id: B }] },
    running: "Deleting fix/dev…",
    done: "Deleted fix/dev",
  });
  assert.deepEqual([prune([]).args.branches.length, prune([]).done], [2, "Deleted 2 branches"]);
});

test("an interactive rebase sends the steps chosen", async () => {
  const commit = { id: B, subject: "Topic", parents: [A] };
  const steps = [{ id: C, action: "pick", message: "Last\n" }];
  const { invoke, calls } = fakeInvoke({ interactive_rebase_steps: steps });
  assert.deepEqual(await readTarget(invoke, "/repo", "interactive-rebase", { branch: null, commit }), { steps });
  assert.deepEqual(calls, [["interactive_rebase_steps", { path: "/repo", commitId: B }]]);
  const chosen = [{ ...steps[0], action: "reword", newMessage: "New" }];
  assert.deepEqual(mutationOf("interactive-rebase", { commit }, { steps: chosen }), {
    command: "interactive_rebase",
    args: { commitId: B, steps: [{ id: C, action: "reword", message: "New" }], autostash: true },
    running: "Rebasing onto bbbbbbb…",
    done: "Rebased main onto bbbbbbb",
  });
});

test("a commit offers what applies to it, and a reset agrees to all that its dialog said was lost", async () => {
  const commit = { id: B, subject: "Topic", parents: [A] };
  const merge = { ...commit, parents: [A, C] };
  const actions = ["detach", "create", "interactive-rebase", "cherry-pick", "revert", "reset"];
  const blocked = (commit, head) => actions.filter((action) => commitBlocker(action, commit, head));
  assert.deepEqual(blocked(commit, onMain), []);
  for (const other of [merge, { ...commit, parents: [] }]) assert.deepEqual(blocked(other, onMain), ["cherry-pick", "revert"]);
  assert.deepEqual(blocked(commit, unborn), ["interactive-rebase", "cherry-pick", "revert", "reset"]);
  assert.deepEqual(blocked({ ...commit, id: A }, onMain), ["interactive-rebase"], "nothing comes after HEAD");

  const lost = { commit_count: 1, commits: [{ id: A, subject: "Main" }], staged: [], files: ["f.txt"] };
  const { invoke, calls } = fakeInvoke({ reset_losses: lost });
  assert.deepEqual(await readTarget(invoke, "/repo", "reset", { branch: null, commit }), { lost });
  assert.deepEqual(calls, [["reset_losses", { path: "/repo", commitId: B }]]);
  assert.equal(readTarget(invoke, "/repo", "create", { branch: null, commit }), null, "nothing to read");

  for (const [action, target, sent, running, done] of [
    ["detach", { commit }, { action: "detach", lost: null }, "Checking out bbbbbbb…", "Checked out bbbbbbb"],
    ["cherry-pick", { commit }, { action: "cherry-pick", lost: null }, "Cherry-picking bbbbbbb…", "Cherry-picked bbbbbbb"],
    ["revert", { commit }, { action: "revert", lost: null }, "Reverting bbbbbbb…", "Reverted bbbbbbb"],
    ["reset", { commit, lost }, { action: "hard", lost }, "Resetting to bbbbbbb…", "Reset to bbbbbbb"],
  ]) {
    assert.deepEqual(mutationOf(action, target, { reset: "hard" }), { command: "commit_action", args: { commitId: B, ...sent }, running, done });
  }
});

test("set and remove upstream", () => {
  const set = mutationOf("upstream", { branch: main }, { target: "refs/remotes/origin/feature/x" });
  assert.deepEqual([set.command, set.args], ["set_branch_upstream", { refname: "refs/heads/main", upstream: "refs/remotes/origin/feature/x" }]);
  assert.equal(set.done, "main now tracks origin/feature/x");
  const removal = mutationOf("unupstream", { branch: main });
  assert.deepEqual([removal.args, removal.done], [{ refname: "refs/heads/main", upstream: null }, "Removed the upstream of main"]);
});

test("an action that stopped, or that had nothing to do, is not said to be done", () => {
  const none = { kind: "none" };
  const end = (action, after, { head = onMain, commit, rebase = false } = {}) => endingOf(action, { head, commit }, { rebase }, { operation: none, ...after });
  assert.equal(end("merge", { head: B }), null, "done");
  assert.equal(end("checkout", { head: A }), null, "it is said by its own words");
  assert.deepEqual(end("merge", { head: A, operation: { kind: "merge" } }), { stopped: true, text: "The merge stopped on conflicts: resolve them, then continue or abort it" });
  assert.match(end("pull", { head: A, operation: { kind: "rebase", stop: "conflict" } }, { rebase: true }).text, /^The pull stopped on conflicts/);
  assert.match(end("cherry-pick", { head: A, operation: { kind: "cherry_pick" } }).text, /^The cherry-pick stopped/);
  assert.match(end("interactive-rebase", { head: B, operation: { kind: "rebase", stop: "edit" } }).text, /^The rebase stopped to edit a commit: amend it if needed/);
  assert.deepEqual(end("pull", { head: A }), { stopped: false, text: "Nothing to pull: every commit is already there" });
  const commit = { id: B, subject: "Topic", parents: [A] };
  assert.equal(end("cherry-pick", { head: A }, { commit }).text, "Nothing to cherry-pick: its changes are already there");
  assert.equal(end("revert", { head: A }, { commit }).text, "Nothing to revert: its changes are no longer there");
  assert.equal(end("interactive-rebase", { head: A }, { commit }).text, "Nothing to rebase: the commits are the same");
  assert.equal(end("merge", { head: A }, { head: unborn }), null);
});

/** What it gives, or its error, and what it ran. */
async function running(answers, mutation = mutationOf("checkout", { branch: topic })) {
  const { invoke, calls } = fakeInvoke(answers);
  const result = await runMutation(invoke, "/repo", mutation).catch((error) => ({ error }));
  return { ...result, commands: calls.map(([command]) => command), args: calls[0][1] };
}

test("success: the action's own summary is shown, and nothing else is read", async () => {
  const result = await running({ checkout_branch: { branch: "topic" } });
  assert.deepEqual([result.commands, result.args], [["checkout_branch"], { path: "/repo", refname: "refs/heads/topic" }]);
  assert.deepEqual([result.summary, result.said], [{ branch: "topic" }, "Switched to topic"]);
});

test("a command that answers with words, or with nothing, is followed by a reading of the repository", async () => {
  const deletion = mutationOf("delete", { branch: gone });
  const words = await running({ delete_branch: "Deleted branch gone (was aaaaaaa).", read_repository: { branch: "main" } }, deletion);
  assert.deepEqual([words.commands, words.said], [["delete_branch", "read_repository"], "Deleted branch gone (was aaaaaaa)."]);
  const silent = await running({ delete_branch: null, read_repository: { branch: "main" } }, deletion);
  assert.deepEqual([silent.summary, silent.said], [{ branch: "main" }, "Deleted gone"]);
  const unreadable = await running({ delete_branch: null, read_repository: () => Promise.reject("no such folder") }, deletion);
  assert.deepEqual([unreadable.summary, unreadable.reloadError], [null, "Could not read the repository again: no such folder. Open it again to see its state."]);
});

test("an error is told at once, and never retried", async () => {
  const failed = await running({ checkout_branch: () => Promise.reject("the hook failed") });
  assert.deepEqual([failed.error, failed.commands], ["the hook failed", ["checkout_branch"]]);
});

test("HEAD moved in a terminal: another commit, another branch on the same commit, detached, or no commit any more", () => {
  const on = (name, id = A) => ({ state: "attached", refname: `refs/heads/${name}`, name, id });
  const shown = { branch: "main", history_head: A };
  assert.equal(headMoved(shown, on("main")), false);
  assert.equal(headMoved(shown, on("main", B)), true, "same branch, another commit");
  assert.equal(headMoved(shown, on("topic")), true, "another branch, same commit");
  assert.equal(headMoved(shown, { state: "detached", id: A }), true, "detached on the same commit");
  assert.equal(headMoved(shown, { state: "unborn", refname: "refs/heads/main", name: "main" }), true, "an orphan branch");
  const loose = { branch: "Detached HEAD", history_head: A };
  assert.equal(headMoved(loose, { state: "detached", id: A }), false);
  assert.equal(headMoved(loose, on("main")), true);
  // `(detached)` is a valid branch name: the state tells it from a detached HEAD, never the label.
  assert.equal(headMoved({ branch: "(detached)", history_head: A }, on("(detached)")), false);
  assert.equal(headMoved({ branch: "(detached)", history_head: A }, { state: "detached", id: A }), true);
  assert.equal(headMoved(loose, on("(detached)")), true);
  const empty = { branch: "main", history_head: null };
  assert.equal(headMoved(empty, { state: "unborn", refname: "refs/heads/main", name: "main" }), false);
  assert.equal(headMoved(empty, on("main")), true, "the first commit");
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
