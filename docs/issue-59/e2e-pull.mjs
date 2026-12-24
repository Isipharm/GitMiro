// Issue #59, Windows E2E: pull the upstream or another remote branch, with a merge or a rebase, through conflicts, with local
// changes, and with a remote that does not answer, on a real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-59/e2e-pull.mjs <exe> <out-dir> [pull|conflicts|changes|network]
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, act, alerted, askBranch, banner, box, branch, button, check, clickOn as click, closed, commit, content, create, escape, ev, flat, focusOn, git, head, key, last, listed, main, openRepository, refusal, said, shot, state, subjects, text, wait, work, write } from "../gm112/harness.mjs";

const PULL = button(".branch-details", "Pull into current…"), SYNC = button(".sync-group", "Pull…");
const MERGE = box("Pull with merge"), REBASE = box("Pull with rebase"), ASIDE = box("autostash");
const ready = () => wait(`${button(DIALOG, "Pull branch")}&&!${button(DIALOG, "Pull branch")}.disabled`);
/** Opens the dialog for the upstream, once it has read the repository. */
const ask = async () => { await click(SYNC); await ready(); };
const confirm = () => click(button(DIALOG, "Pull branch"));
const remotely = (repo) => git(repo, "rev-parse", "origin/main");

/** `project`, on `main` as its remote has it, and `other`, a clone where someone else commits. */
function repositories(files) {
  const repo = create("project", files), bare = join(work, "remote.git"), other = join(work, "other");
  git(work, "init", "-q", "--bare", bare); git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "-u", "origin", "main"); git(work, "clone", "-q", bare, other);
  const push = (message, files, to = "main") => { const id = commit(other, message, files); git(other, "push", "-q", "origin", `HEAD:${to}`); return id; };
  return { repo, push, bare };
}

async function pullGroup() {
  const { repo, push } = repositories({ "f.txt": "base\n" });
  git(repo, "push", "-q", "origin", "main:feature/x"); git(repo, "switch", "-qc", "alone"); git(repo, "switch", "-q", "main");
  const base = head(repo), first = push("First", { "first.txt": "1\n" });
  await openRepository(repo);

  await click("document.querySelector('.commit-list')"); await key("u", "KeyU", 85, { modifiers: 2 }); await ready();
  const asked = flat(await text(DIALOG)), short = base.slice(0, 7);
  check("Ctrl+U asks how to pull the upstream", asked === `Pull origin/main into the current branch? First, origin/main is fetched from its remote: it may then be on another commit than below. origin/main (${short}) is merged into main (${short}). If they conflict, the merge stops: resolve the conflicts here, then continue it, or abort it. Refused, with nothing changed, if the repository changes before you confirm. Pull with merge: a merge commit if both branches have commits of their own Pull with rebase: no merge commit, the current branch goes on top of the other Cancel Pull branch`, asked);
  check("with a merge by default, on Cancel", await ev(`return ${MERGE}.checked&&!${REBASE}.checked`) && await focusOn("branch-cancel"));
  await shot("pull-dialog"); await escape();
  check("Escape changes nothing", head(repo) === base && remotely(repo) === base);
  await ask(); await confirm(); await closed();
  check("the branch moves to what the remote has, without a merge commit", await said("Pulled origin/main into main") && head(repo) === first && remotely(repo) === first && state(repo) === "", last(repo));
  check("the history shows it", (await subjects()).startsWith("First,Base"), await subjects());
  check("and so does the panel", await wait("/0 ahead \\/ 0 behind/.test(document.querySelector('.sync-group').innerText)"), flat(await text(".sync-group")));
  await shot("pull-done");
  await ask(); await confirm(); await closed();
  check("pulling again says that there is nothing to pull", await said("Nothing to pull: every commit is already there") && head(repo) === first, await text(".activity"));

  const mine = commit(repo, "Mine", { "mine.txt": "mine\n" }); push("Second", { "second.txt": "2\n" }); await openRepository(repo);
  await ask(); await confirm(); await closed();
  check("with commits on both sides, a merge", await said("Pulled origin/main into main") && last(repo) === "Merge branch 'origin/main' into main < Mine < Second", last(repo));
  git(repo, "reset", "-q", "--hard", mine); await openRepository(repo);
  await ask(); await click(REBASE);
  check("or a rebase, which the dialog explains", /The commits that only main \(.{7}\) has are made again, one by one and without merge commits, on top of origin\/main/.test(flat(await text(DIALOG))) && !/is merged into/.test(await text(DIALOG)));
  await shot("pull-rebase"); await confirm(); await closed();
  check("the commits go on top of the others", await said("Pulled origin/main into main") && last(repo) === "Mine < Second" && content(repo, "second.txt") === "2\n", last(repo));

  push("Feature", { "feature.txt": "x\n" }, "feature/x");
  await click(branch("main")); check("a local branch is not pulled into the current one", !await ev(`return !!${PULL}`));
  await askBranch("origin/feature/x", PULL, "Pull branch"); await confirm(); await closed();
  check("another remote branch can be pulled", await said("Pulled origin/feature/x into main") && last(repo) === "Merge branch 'origin/feature/x' into main < Mine < Feature" && git(repo, "rev-parse", "--abbrev-ref", "@{u}") === "origin/main", last(repo));

  git(repo, "switch", "-q", "alone"); await openRepository(repo);
  check("without an upstream, the button says why it is off", await ev(`return ${SYNC}.disabled&&${SYNC}.title`) === "alone has no upstream on a remote: set one, or pull one of the remote branches.");
}

async function conflictsGroup() {
  const { repo, push } = repositories({ "f.txt": "base\n" });
  commit(repo, "Mine", { "f.txt": "mine\n" }); push("Theirs", { "f.txt": "theirs\n" });
  const before = head(repo);
  await openRepository(repo);
  for (const [way, choice] of [["Merge", MERGE], ["Rebase", REBASE]]) {
    await ask(); await click(choice); await confirm(); await closed();
    check(`a conflict leads to the screen of the ${way.toLowerCase()} in progress`, await wait(`/^${way} in progress/.test(document.querySelector('.operation-banner')?.innerText)`) && /1 conflict/.test(await banner()), flat(await banner()));
    check("it is said, and it is no error", await said("The pull stopped on conflicts: resolve them, then continue or abort it") && await alerted() === "", await alerted());
    await shot(`pull-conflict-${way.toLowerCase()}`);
    if (way === "Merge") {
      await ask(); await confirm(); const other = await refusal(); await escape();
      check("no other pull meanwhile", other === "Not pulled: A merge is in progress: finish or abort it before changing branches. Nothing was changed", other);
    } else check("no other pull meanwhile: HEAD is on no branch", !await ev(`return !!${SYNC}`) && /Detached HEAD: pull and push require a current local branch/.test(await text(".sync-group")), flat(await text(".sync-group")));
    const aborted = await act("abort");
    check("aborted, the branch is as before", head(repo) === before && state(repo) === "", aborted);
  }
}

async function changesGroup() {
  const { repo, push } = repositories({ "f.txt": "base\n", "mine.txt": "base\n" });
  push("Theirs", { "f.txt": "theirs\n" });
  write(repo, "mine.txt", "mine\n"); write(repo, "new.txt", "new\n");
  const before = state(repo), start = head(repo);
  await openRepository(repo);
  await ask(); await click(REBASE);
  check("with local changes, the dialog offers to put them aside", await ev(`return ${ASIDE}.checked`) && /Put the local changes aside during the pull \(autostash\)/.test(await text(DIALOG)));
  await shot("pull-changes"); await click(ASIDE); await confirm();
  const refused = await refusal();
  check("left in place, Git refuses the rebase, once the branch is fetched", /^Fetched, but not pulled: .*cannot (rebase|pull)/.test(refused) && head(repo) === start && state(repo) === before && remotely(repo) !== start, refused);
  await click(button(DIALOG, "Reload")); await ready(); await click(ASIDE); await confirm(); await closed();
  check("put aside, they come back", await said("Pulled origin/main into main") && last(repo) === "Theirs < Base" && await listed(UNSTAGED) === "Modified mine.txt,Added new.txt" && await listed(STAGED) === "" && git(repo, "stash", "list") === "", `${last(repo)} / ${await listed(UNSTAGED)}`);
  push("Clash", { "mine.txt": "clash\n" });
  await ask(); await confirm(); await closed();
  check("a change that conflicts with what was pulled stays in the stash, and the page says so", await said("Pulled origin/main into main") && /they stay in the stash/.test(await alerted()) && last(repo) === "Clash < Theirs" && git(repo, "show", "stash@{0}:mine.txt") === "mine", `${await alerted()} / ${last(repo)}`);
}

async function networkGroup() {
  const { repo, push, bare } = repositories({ "f.txt": "base\n" });
  let requests = 0;
  const server = createServer(() => { requests++; }); // never answers
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const silent = `http://127.0.0.1:${server.address().port}/project.git`, start = head(repo);
  push("Theirs", { "f.txt": "theirs\n" });
  git(repo, "remote", "set-url", "origin", silent); await openRepository(repo);
  await ask(); await confirm();
  check("the dialog says that it pulls, and only Cancel answers", await wait(`/Pulling origin\\/main…/.test(document.querySelector('${DIALOG}').innerText)`) && await ev(`return !document.getElementById('branch-cancel').disabled&&${button(DIALOG, "Pull branch")}.disabled&&${REBASE}.disabled`));
  for (const end = Date.now() + 15000; !requests && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100));
  await shot("pull-running"); await key("Escape", "Escape", 27);
  const cancelled = await refusal();
  check("Escape cancels it, and nothing changed", requests > 0 && cancelled === "Not pulled: Fetch cancelled" && head(repo) === start && remotely(repo) === start && state(repo) === "", cancelled);
  await shot("pull-cancelled"); await escape();
  server.closeAllConnections(); server.close();
  await ask(); await confirm();
  const failed = await refusal();
  check("a server that is gone is an error", /^Not pulled: .*127\.0\.0\.1/.test(failed) && head(repo) === start, failed);
  git(repo, "remote", "set-url", "origin", bare); git(bare, "branch", "-m", "main", "trunk");
  await click(button(DIALOG, "Reload")); await ready(); await confirm();
  const gone = await refusal();
  check("so is a branch deleted on the remote", gone === "Not pulled: 'refs/heads/main' no longer exists on 'origin'" && head(repo) === start && remotely(repo) === start, gone);
  await escape();
}

await main(fileURLToPath(import.meta.url), { pull: pullGroup, conflicts: conflictsGroup, changes: changesGroup, network: networkGroup });
