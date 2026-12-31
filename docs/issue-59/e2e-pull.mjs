// Issue #59, Windows E2E: pulls the upstream or another remote branch, with a merge or a rebase, through conflicts, with local
// changes, and with a remote that does not answer, on a real Tauri executable and real Git repositories (harness of GM-112). It
// starts at the click, the way the settings say (issue #130).
// Usage: node docs/issue-59/e2e-pull.mjs <exe> <out-dir> [pull|conflicts|changes|network]
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, act, alerted, banner, branch, button, check, choose, chooseOn, clickOn as click, commit, content, escape, ev, failure, flat, git, head, key, last, listed, main, menu, openRepository, openWith, said, shot, sleep, state, subjects, text, wait, whyNot, withRemote, write } from "../gm112/harness.mjs";

const PULL = "Pull into current", SYNC = button(".toolbar", "Pull");
const pull = () => click(SYNC);
const otherWays = () => click("document.querySelector('[aria-label=\"Pull: other ways\"]')");
const remotely = (repo) => git(repo, "rev-parse", "origin/main");

async function pullGroup() {
  const { repo, push } = withRemote({ "f.txt": "base\n" });
  git(repo, "push", "-q", "origin", "main:feature/x"); git(repo, "switch", "-qc", "alone"); git(repo, "switch", "-q", "main");
  const first = push("First", { "first.txt": "1\n" });
  await openRepository(repo);

  await click("document.querySelector('.commit-list')"); await key("u", "KeyU", 85, { modifiers: 2 });
  check("Ctrl+U moves the branch to what the remote has, without a merge commit", await said("Pulled origin/main into main") && head(repo) === first && remotely(repo) === first && state(repo) === "", last(repo));
  check("the history shows it", (await subjects()).startsWith("First,Base"), await subjects());
  check("and so does the panel", await wait(`/Tracks origin\\/main: up to date with it/.test(${branch("main")}.title)`), flat(await ev(`return ${branch("main")}.title`)));
  await shot("pull-done");
  await pull();
  check("pulling again says that there is nothing to pull", await said("Nothing to pull: every commit is already there") && head(repo) === first, await text(".activity"));

  const mine = commit(repo, "Mine", { "mine.txt": "mine\n" }); push("Second", { "second.txt": "2\n" }); await openRepository(repo);
  await pull();
  check("with commits on both sides, a merge", await said("Pulled origin/main into main") && last(repo) === "Merge branch 'origin/main' into main < Mine < Second", last(repo));
  git(repo, "reset", "-q", "--hard", mine); await openRepository(repo);
  await otherWays(); const other = await menu(); await choose("Pull with rebase");
  check("or a rebase, from the arrow next to the button: the commits go on top of the others", other === "Pull with rebase" && await said("Pulled origin/main into main") && last(repo) === "Mine < Second" && content(repo, "second.txt") === "2\n", `${other} / ${last(repo)}`);
  git(repo, "reset", "-q", "--hard", mine); await openWith({ pull_with_rebase: true }, repo);
  await pull();
  check("the settings can make it the usual way", await said("Pulled origin/main into main") && last(repo) === "Mine < Second", last(repo));
  await otherWays(); const usual = await menu(); await escape();
  check("the arrow then has the merge", usual === "Pull with merge", usual);

  push("Feature", { "feature.txt": "x\n" }, "feature/x"); await openWith({ pull_with_rebase: false }, repo);
  check("a local branch is not pulled into the current one", await whyNot(branch("alone"), PULL) === null);
  await chooseOn(branch("origin/feature/x"), PULL);
  check("another remote branch can be pulled", await said("Pulled origin/feature/x into main") && last(repo) === "Merge branch 'origin/feature/x' into main < Mine < Feature" && git(repo, "rev-parse", "--abbrev-ref", "@{u}") === "origin/main", last(repo));
  git(repo, "switch", "-q", "alone"); await openRepository(repo);
  check("without an upstream, the button says why it is off", await ev(`return ${SYNC}.disabled&&${SYNC}.title`) === "alone has no upstream on a remote: set one, or pull one of the remote branches.");
}

async function conflictsGroup() {
  const { repo, push } = withRemote({ "f.txt": "base\n" });
  commit(repo, "Mine", { "f.txt": "mine\n" }); push("Theirs", { "f.txt": "theirs\n" });
  const before = head(repo);
  for (const way of ["Merge", "Rebase"]) {
    await openWith({ pull_with_rebase: way === "Rebase" }, repo);
    await pull();
    check(`a conflict leads to the screen of the ${way.toLowerCase()} in progress`, await wait(`/^${way} in progress/.test(document.querySelector('.operation-banner')?.innerText)`) && /1 conflict/.test(await banner()), flat(await banner()));
    check("it is said, and it is no error", await said("The pull stopped on conflicts: resolve them, then continue or abort it") && await alerted() === "", await alerted());
    await shot(`pull-conflict-${way.toLowerCase()}`);
    if (way === "Merge") {
      await pull();
      const other = await failure();
      check("no other pull meanwhile", other === "Not pulled: A Git operation is in progress: finish or abort it first. Nothing was changed", other);
    } else check("no other pull meanwhile: HEAD is on no branch", await wait(`${SYNC}.disabled&&${SYNC}.title==="No branch is checked out."`), await ev(`return ${SYNC}.title`));
    const aborted = await act("abort");
    check("aborted, the branch is as before", head(repo) === before && state(repo) === "", aborted);
  }
}

async function changesGroup() {
  const { repo, push } = withRemote({ "f.txt": "base\n", "mine.txt": "base\n" });
  push("Theirs", { "f.txt": "theirs\n" });
  write(repo, "mine.txt", "mine\n"); write(repo, "new.txt", "new\n");
  const before = state(repo), start = head(repo);
  await openWith({ pull_with_rebase: true, auto_stash_on_merge: false }, repo);
  await pull();
  const refused = await failure();
  check("the local changes left in place, Git refuses the rebase, once the branch is fetched", /^Fetched, but not pulled: .*cannot (rebase|pull)/.test(refused) && head(repo) === start && state(repo) === before && remotely(repo) !== start, refused);
  await openWith({ auto_stash_on_merge: true }, repo);
  await pull();
  check("put aside, they come back", await said("Pulled origin/main into main") && last(repo) === "Theirs < Base" && await listed(UNSTAGED) === "Modified mine.txt,Added new.txt" && await listed(STAGED) === "" && git(repo, "stash", "list") === "", `${last(repo)} / ${await listed(UNSTAGED)}`);

  push("Clash", { "mine.txt": "clash\n" });
  await pull();
  check("a change that conflicts with what was pulled stays in the stash, and the page says so", await said("Pulled origin/main into main") && /they stay in the stash/.test(await alerted()) && last(repo) === "Clash < Theirs" && git(repo, "show", "stash@{0}:mine.txt") === "mine", `${await alerted()} / ${last(repo)}`);
}

async function networkGroup() {
  const { repo, push, bare } = withRemote({ "f.txt": "base\n" });
  let requests = 0;
  const server = createServer(() => { requests++; }); // never answers
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const silent = `http://127.0.0.1:${server.address().port}/project.git`, start = head(repo);
  push("Theirs", { "f.txt": "theirs\n" });
  git(repo, "remote", "set-url", "origin", silent); await openRepository(repo);

  await pull();
  check("the page says that it pulls, with a button to cancel it", await wait("/^Pulling origin\\/main…/.test(document.querySelector('.activity').innerText)&&document.querySelector('#network-cancel')"), await text(".activity"));
  for (const end = Date.now() + 15000; !requests && Date.now() < end;) await sleep(100);
  await shot("pull-running"); await click("document.querySelector('#network-cancel')");
  check("cancelled, nothing changed, and it is no error", await said("Not pulled: Cancelled") && requests > 0 && head(repo) === start && remotely(repo) === start && state(repo) === "" && await alerted() === "", `${await text(".activity")} / ${await alerted()}`);
  server.closeAllConnections(); server.close();
  await pull();
  const failed = await failure();
  check("a server that is gone is an error", /^Not pulled: .*127\.0\.0\.1/.test(failed) && head(repo) === start, failed);

  git(repo, "remote", "set-url", "origin", bare); git(bare, "branch", "-m", "main", "trunk"); await openRepository(repo);
  await pull();
  const gone = await failure();
  check("so is a branch deleted on the remote", gone === "Not pulled: 'origin/main' no longer exists on 'origin'" && head(repo) === start && remotely(repo) === start, gone);
}

await main(fileURLToPath(import.meta.url), { pull: pullGroup, conflicts: conflictsGroup, changes: changesGroup, network: networkGroup });
