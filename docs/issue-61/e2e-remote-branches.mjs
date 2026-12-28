// Issue #61, Windows E2E: delete a remote branch, prune the local branches whose remote branch is gone, and push the tags
// with a branch, on a real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-61/e2e-remote-branches.mjs <exe> <out-dir> [delete|prune|tags]
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { DIALOG, askBranch, box, branch, button, check, clickOn as click, closed, commit, escape, ev, flat, focusOn, git, head, key, main, openRepository, refusal, run, said, shot, state, text, wait, withRemote } from "../gm112/harness.mjs";

const DELETE = button(".branch-details", "Delete remote branch…"), PRUNE = button(".remotes-group", "Prune…"), PUSH = button(".sync-group", "Push…");
const short = (id) => id.slice(0, 7);
const ask = (name) => askBranch(name, DELETE, "Delete remote branch");
const confirm = () => click(`document.querySelector('${DIALOG} footer [type=submit]')`);
const at = (repo, ref) => run(repo, ["rev-parse", "-q", "--verify", ref]).stdout.trim();
const locals = (repo) => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").join();

async function deleteGroup() {
  const { repo, push, bare } = withRemote({ "f.txt": "base\n" });
  git(repo, "push", "-q", "origin", "main:feature/x");
  const theirs = push("Theirs", { "theirs.txt": "1\n" }, "theirs"); push("Moving", { "moving.txt": "1\n" }, "moving");
  git(repo, "fetch", "-q"); git(repo, "branch", "-q", "--track", "feature/x", "origin/feature/x");
  await openRepository(repo);

  await click(branch("feature/x")); check("a local branch does not offer it", !await ev(`return !!${DELETE}`));
  await ask("origin/theirs");
  const asked = flat(await text(DIALOG));
  check("the dialog says what is deleted, and which commits nothing else holds", asked === `Delete the remote branch origin/theirs? It is deleted on its remote, for everyone, at ${short(theirs)}. The local branches stay. Refused, with nothing changed, if it moved there since the last fetch. Cancel Delete remote branch`, asked);
  check("it opens on Cancel", await focusOn("branch-cancel"));
  await escape();
  check("Escape changes nothing and gives the focus back", at(bare, "theirs") === theirs && await focusOn("Delete remote branch…"));
  await ask("origin/theirs"); await confirm(); await closed();
  check("the branch is deleted on the server, and the page no longer lists it", await said("Deleted origin/theirs on its remote") && !at(bare, "theirs") && !at(repo, "refs/remotes/origin/theirs") && await wait(`!${branch("origin/theirs")}`));

  const moving = at(repo, "refs/remotes/origin/moving");
  await ask("origin/moving");
  check("the commit that only this branch holds is named", flat(await text(DIALOG)).includes(`These 2 commits are on no other branch nor tag: Git only keeps them for a while. ${short(moving)} Moving ${short(theirs)} Theirs`), flat(await text(DIALOG)));
  await shot("delete-dialog");
  const newer = push("Newer", { "newer.txt": "1\n" }, "moving"); await confirm();
  const moved = await refusal();
  check("it moved on the server: nothing is deleted", moved === `'origin' no longer has it at ${moving}: fetch, then look at its commits. Nothing was deleted` && at(bare, "moving") === newer && at(repo, "refs/remotes/origin/moving") === moving, moved);
  await shot("delete-refused"); await escape();

  await ask("origin/feature/x"); await confirm(); await closed();
  check("the local branch stays, and shows that its remote branch is gone", await said("Deleted origin/feature/x on its remote") && !at(bare, "feature/x") && locals(repo) === "feature/x,main" && await wait(`/feature\\/x\\s*gone/.test(${branch("feature/x")}.innerText)`), locals(repo));

  let requests = 0;
  const server = createServer(() => { requests++; }); // never answers
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  git(repo, "remote", "set-url", "origin", `http://127.0.0.1:${server.address().port}/project.git`); await openRepository(repo);
  await ask("origin/moving"); await confirm();
  check("while it runs, only Cancel answers", await wait(`/Deleting origin\\/moving on its remote…/.test(document.querySelector('${DIALOG}').innerText)`) && await ev(`return !document.getElementById('branch-cancel').disabled&&${button(DIALOG, "Delete remote branch")}.disabled`));
  for (const end = Date.now() + 60000; !requests && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100));
  await key("Escape", "Escape", 27);
  const cancelled = await refusal();
  check("Escape stops it, and the page does not claim to know", requests > 0 && cancelled === "Cancelled, but 'origin' may have deleted it already: fetch to know" && at(repo, "refs/remotes/origin/moving") === moving, cancelled);
  await escape(); server.closeAllConnections(); server.close();
}

async function pruneGroup() {
  const { repo, bare } = withRemote({ "f.txt": "base\n" });
  for (const name of ["merged", "kept", "dev", "squashed"]) git(repo, "branch", "-q", name);
  git(repo, "switch", "-q", "squashed"); const squashed = commit(repo, "Squashed later", { "s.txt": "s\n" }); git(repo, "switch", "-q", "main");
  git(repo, "push", "-q", "-u", "origin", "merged", "kept", "dev", "squashed");
  const gone = (...names) => git(bare, "branch", "-q", "-D", ...names);
  gone("merged", "dev", "squashed");
  await openRepository(repo);
  const ready = () => wait(`document.querySelector('${DIALOG}')&&!/Reading the branches/.test(document.querySelector('${DIALOG}').innerText)`);
  const prune = async () => { await click(PRUNE); await ready(); };

  await prune();
  const asked = flat(await text(DIALOG)), base = short(head(repo));
  check("after a fetch, the branches whose remote branch is gone are proposed", asked === `Prune branches The remote branch of these local branches is gone. The selected ones are deleted, even if their commits are not merged, as happens with squash merges. Never offered: the current branch, those of other worktrees, main, master, develop and dev. Refused, with nothing changed, if the repository changes before you confirm. merged at ${base} squashed at ${short(squashed)} 2 of 2 selected Cancel Prune 2 branches` && !at(repo, "refs/remotes/origin/merged"), asked);
  check("all of them, on Cancel", await ev(`return ${box("merged")}.checked&&${box("squashed")}.checked`) && await focusOn("branch-cancel"));
  await shot("prune-dialog");
  await click(box("merged")); const one = flat(await text(`${DIALOG} footer`));
  await click(box("squashed")); const none = await ev(`return document.querySelector('${DIALOG} footer [type=submit]').disabled`);
  await click(box("squashed"));
  check("each can be left out", one === "1 of 2 selected Cancel Prune 1 branch" && none && await ev(`return !document.querySelector('${DIALOG} footer [type=submit]').disabled`), one);
  await confirm(); await closed();
  check("those selected are deleted, even not merged, the others stay", await said("Deleted squashed") && locals(repo) === "dev,kept,main,merged" && await wait(`!${branch("squashed")}`), locals(repo));
  check("the focus is back in the page", await focusOn("Prune…"));

  await prune(); git(repo, "switch", "-q", "kept"); await confirm();
  const stale = await refusal();
  check("a repository changed meanwhile: nothing is deleted", /changed/.test(stale) && locals(repo) === "dev,kept,main,merged", stale);
  await escape(); git(repo, "switch", "-q", "merged"); await openRepository(repo); await prune();
  check("the current branch is not offered", /Nothing to prune: no local branch lost its remote branch\./.test(await text(DIALOG)) && await ev(`return document.querySelector('${DIALOG} footer [type=submit]').disabled`), flat(await text(DIALOG)));
  await escape();

  git(repo, "remote", "set-url", "origin", `${bare}-missing`); await openRepository(repo); await click(PRUNE);
  check("a remote that cannot be fetched proposes nothing", await wait("/Could not fetch origin/.test(document.querySelector('.fetch-panel')?.innerText)") && !await ev(`return !!document.querySelector('${DIALOG}')`) && locals(repo) === "dev,kept,main,merged", flat(await text(".fetch-panel")));
}

async function tagsGroup() {
  const { repo, bare } = withRemote({ "f.txt": "base\n" });
  const tags = () => git(bare, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags").split("\n").join();
  git(repo, "tag", "v1"); git(repo, "push", "-q", "origin", "v1"); git(bare, "tag", "taken", "main"); const base = head(repo);
  const mine = commit(repo, "Mine", { "mine.txt": "1\n" });
  git(repo, "tag", "-a", "v2", "-m", "Version 2"); git(repo, "tag", "taken"); git(repo, "tag", "beta");
  await openRepository(repo);
  const TAGS = box("Push the tags too"), step = (label) => click(button(`${DIALOG} footer`, label));
  /** Opens the push of the branch, up to what the remote has. */
  const observe = async (tags) => {
    await click(PUSH); await wait(TAGS); if (tags) await click(TAGS);
    await step("Prepare preview"); await step("Observe remote"); await wait(button(DIALOG, "Validate confirmation"));
    return flat(await text(DIALOG));
  };

  const plain = await observe(false);
  check("without the box, no tag is spoken of", !/tag/.test(plain), plain); await escape();
  const listed = await observe(true);
  check("the tags that the remote does not have are listed before the push", listed.includes("2 tag(s) will be created on the remote: beta v2 Not pushed, as the remote has another tag of the same name: taken"), listed);
  await shot("push-tags");
  await step("Validate confirmation"); await step("Confirm push"); await wait(button(DIALOG, "Done"));
  const report = flat(await text(DIALOG));
  check("they go with the branch, and the report says so", /Remote result: fast_forwarded\..* Tags: beta created v2 created/.test(report) && at(bare, "main") === mine && tags() === `beta ${mine},taken ${base},v1 ${base},v2 ${at(repo, "refs/tags/v2")}`, `${report} / ${tags()}`);
  await shot("push-tags-done"); await step("Done"); await closed();

  const again = await observe(true);
  check("then there is none left to push", again.includes("No tag to create on the remote. Not pushed, as the remote has another tag of the same name: taken"), again);
  await escape();
  const next = commit(repo, "Next", { "next.txt": "1\n" }); git(repo, "tag", "v3"); git(repo, "tag", "v4"); await openRepository(repo);
  await observe(true); git(bare, "tag", "v3", base);
  await step("Validate confirmation"); await step("Confirm push"); await wait(button(DIALOG, "Done"));
  const refused = flat(await text(DIALOG));
  check("a tag published meanwhile for something else is left, and the rest goes", /Remote result: fast_forwarded\./.test(refused) && /v3 \[rejected\] \(already exists\)/.test(refused) && /v4 created/.test(refused) && at(bare, "main") === next && at(bare, "refs/tags/v3") === base && at(bare, "refs/tags/v4") === next && state(repo) === "", refused);
  await shot("push-tags-refused"); await step("Done"); await closed();
}

await main(fileURLToPath(import.meta.url), { delete: deleteGroup, prune: pruneGroup, tags: tagsGroup });
