// Issue #61, Windows E2E: deletes a remote branch, prunes the local branches whose remote branch is gone, and pushes the tags,
// with a branch or alone, on a real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-61/e2e-remote-branches.mjs <exe> <out-dir> [delete|prune|tags]
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { DIALOG, alerted, askBranch, box, branch, button, check, choose, chooseOn, clickOn as click, closed, commit, escape, ev, failure, flat, focusOn, git, has, head, main, openRepository, refusal, run, said, shot, sleep, state, text, wait, whyNot, withRemote } from "../gm112/harness.mjs";

const DELETE = "Delete remote branch…", PRUNE = button(".toolbar", "Prune");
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

  check("a local branch does not offer it", await whyNot(branch("feature/x"), DELETE) === null);
  await ask("origin/theirs");
  const asked = flat(await text(DIALOG));
  check("the dialog says what is deleted, and which commits nothing else holds", asked === `Delete the remote branch origin/theirs? It is deleted on its remote, for everyone, at ${short(theirs)}. The local branches stay. Refused, with nothing changed, if it moved there since the last fetch. Cancel Delete remote branch`, asked);
  check("it opens on Cancel", await focusOn("branch-cancel"));
  await escape();
  check("Escape changes nothing and gives the focus back", at(bare, "theirs") === theirs && await focusOn("origin/theirs"));
  await ask("origin/theirs"); await confirm(); await closed();
  check("the branch is deleted on the server, and the page no longer lists it", await said("Deleted origin/theirs on its remote") && !at(bare, "theirs") && !at(repo, "refs/remotes/origin/theirs") && await wait(`!${branch("origin/theirs")}`));

  const moving = at(repo, "refs/remotes/origin/moving");
  await ask("origin/moving");
  check("the commit that only this branch holds is named", flat(await text(DIALOG)).includes(`These 2 commits are on no other branch nor tag: Git only keeps them for a while. ${short(moving)} Moving ${short(theirs)} Theirs`), flat(await text(DIALOG)));
  await shot("delete-dialog");
  const newer = push("Newer", { "newer.txt": "1\n" }, "moving"); await confirm();
  const moved = await failure();
  check("it moved on the server: nothing is deleted", moved === "'origin' no longer has it as shown: fetch, then look at its commits. Nothing was deleted" && at(bare, "moving") === newer && at(repo, "refs/remotes/origin/moving") === moving, moved);
  await shot("delete-refused");

  await ask("origin/feature/x"); await confirm(); await closed();
  check("the local branch stays, and shows that its remote branch is gone", await said("Deleted origin/feature/x on its remote") && !at(bare, "feature/x") && locals(repo) === "feature/x,main" && await wait(`/feature\\/x\\s*gone/.test(${branch("feature/x")}.innerText)`), locals(repo));

  let requests = 0;
  const server = createServer(() => { requests++; }); // never answers
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  git(repo, "remote", "set-url", "origin", `http://127.0.0.1:${server.address().port}/project.git`); await openRepository(repo);
  await ask("origin/moving"); await confirm();
  check("while it runs, the page says so, with a button to cancel it", await wait("/Deleting origin\\/moving on its remote…/.test(document.querySelector('.activity').innerText)&&document.querySelector('#network-cancel')"), await text(".activity"));
  for (const end = Date.now() + 60000; !requests && Date.now() < end;) await sleep(100);
  await click("document.querySelector('#network-cancel')");
  check("cancelled, the page does not claim to know", await said("'origin' may have done it already: fetch to know. Cancelled") && requests > 0 && at(repo, "refs/remotes/origin/moving") === moving && await alerted() === "", `${await text(".activity")} / ${await alerted()}`);
  server.closeAllConnections(); server.close();
}

async function pruneGroup() {
  const { repo, bare } = withRemote({ "f.txt": "base\n" });
  for (const name of ["merged", "kept", "dev", "squashed"]) git(repo, "branch", "-q", name);
  git(repo, "switch", "-q", "squashed"); const squashed = commit(repo, "Squashed later", { "s.txt": "s\n" }); git(repo, "switch", "-q", "main");
  git(repo, "push", "-q", "-u", "origin", "merged", "kept", "dev", "squashed");
  const gone = (...names) => git(bare, "branch", "-q", "-D", ...names);
  gone("merged", "dev", "squashed");
  await openRepository(repo);
  const prune = async () => { await click(PRUNE); await wait(`document.querySelector('${DIALOG}')`); };

  await prune();
  const asked = flat(await text(DIALOG)), base = short(head(repo));
  check("after a fetch, the branches whose remote branch is gone are proposed", asked === `Prune branches The remote branch of these local branches is gone. The selected ones are deleted, even if their commits are not merged, as happens with squash merges. Never offered: the current branch, those of other worktrees, main, master, develop and dev. merged at ${base} squashed at ${short(squashed)} 2 of 2 selected Cancel Prune 2 branches` && !at(repo, "refs/remotes/origin/merged"), asked);
  check("all of them, on Cancel", await ev(`return ${box("merged")}.checked&&${box("squashed")}.checked`) && await focusOn("branch-cancel"));
  await shot("prune-dialog");
  await click(box("merged")); const one = flat(await text(`${DIALOG} footer`));
  await click(box("squashed")); const none = await ev(`return document.querySelector('${DIALOG} footer [type=submit]').disabled`);
  await click(box("squashed"));
  check("each can be left out", one === "1 of 2 selected Cancel Prune 1 branch" && none && await ev(`return !document.querySelector('${DIALOG} footer [type=submit]').disabled`), one);
  await confirm(); await closed();
  check("those selected are deleted, even not merged, the others stay", await said("Deleted squashed") && locals(repo) === "dev,kept,main,merged" && await wait(`!${branch("squashed")}`), locals(repo));
  check("the focus is back in the page", await focusOn("Prune"), await ev("return document.activeElement.outerHTML.slice(0,120)"));

  await prune(); git(repo, "switch", "-q", "merged"); commit(repo, "Later", { "later.txt": "1\n" }); git(repo, "switch", "-q", "main"); await confirm();
  const stale = await refusal();
  check("a branch that has moved meanwhile is not deleted", /moved|changed/.test(stale) && locals(repo) === "dev,kept,main,merged", stale);
  await escape(); git(repo, "switch", "-q", "merged"); await openRepository(repo); await click(PRUNE);
  check("the current branch is not offered", await said("Nothing to prune") && !await has(DIALOG), await text(".activity"));

  git(repo, "remote", "set-url", "origin", `${bare}-missing`); await openRepository(repo); await click(PRUNE);
  const missing = await failure();
  check("a remote that cannot be fetched proposes nothing", /^Could not fetch 'origin'/.test(missing) && !await has(DIALOG) && locals(repo) === "dev,kept,main,merged", missing);
}

async function tagsGroup() {
  const { repo, bare } = withRemote({ "f.txt": "base\n" });
  const tags = () => git(bare, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/tags").split("\n").join();
  git(repo, "tag", "v1"); git(repo, "push", "-q", "origin", "v1"); git(bare, "tag", "taken", "main"); const base = head(repo);
  const mine = commit(repo, "Mine", { "mine.txt": "1\n" });
  git(repo, "tag", "-a", "v2", "-m", "Version 2"); git(repo, "tag", "beta"); git(repo, "tag", "alone");
  await openRepository(repo);
  const push = async () => { await click("document.querySelector('[aria-label=\"Push: other ways\"]')"); await choose("Push including tags"); };

  await chooseOn(branch("alone"), "Push to origin");
  check("a tag goes alone", await said("Pushed the tag 'alone' to 'origin'") && tags() === `alone ${mine},taken ${base},v1 ${base}` && at(bare, "main") === base, `${await text(".activity")} / ${tags()}`);
  await chooseOn(branch("alone"), "Push to origin");
  check("it is there already the second time", await said("'origin' already has the tag 'alone'"), await text(".activity"));
  await push();
  check("those that the remote does not have go with the branch", await said("Pushed 'main' to 'origin/main', with 2 tags") && at(bare, "main") === mine && tags() === `alone ${mine},beta ${mine},taken ${base},v1 ${base},v2 ${at(repo, "refs/tags/v2")}`, `${await text(".activity")} / ${tags()}`);
  await shot("push-tags");
  await push();
  check("then there is nothing left to push", await said("'origin/main' already has 'main'"), await text(".activity"));

  git(repo, "tag", "taken"); await openRepository(repo);
  await chooseOn(branch("taken"), "Push to origin");
  const other = await failure();
  check("another tag of the same name is never replaced", other === "'origin' has another tag named 'taken'" && at(bare, "refs/tags/taken") === base, other);
  const next = commit(repo, "Next", { "next.txt": "1\n" }); git(repo, "tag", "v3"); await openRepository(repo);
  await push();
  const refused = await failure();
  check("with a branch neither: the rest goes, and the page says which one did not", /taken/.test(refused) && at(bare, "main") === next && at(bare, "refs/tags/v3") === next && at(bare, "refs/tags/taken") === base && state(repo) === "", refused);
  await shot("push-tags-refused");
}

await main(fileURLToPath(import.meta.url), { delete: deleteGroup, prune: pruneGroup, tags: tagsGroup });
