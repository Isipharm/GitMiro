// Issue #130, Windows E2E: the actions start at the click, as in the original app, but for the deletion of a remote branch. On a
// real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-130/e2e-actions.mjs <exe> <out-dir> [remote|push|prune|network|local|commits|operations|asks|remotes|names]
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DIALOG, STAGED, UNSTAGED, act, alerted, banner, branch, button, check, choose, chooseOn, clickOn as click, closed, commit, content, create, escape, ev, flat, focusOn, git, has, head,
  key, last, main, openMore, openRepository, press, refusal, run, shot, sleep, state, text, type, wait as waitLong, whyNot, withRemote, work, write,
} from "../gm112/harness.mjs";

const wait = (condition, timeout = 15000) => waitLong(condition, timeout);
const said = (words) => wait(`document.querySelector('.activity').innerText===${JSON.stringify(words)}`);
const tool = (label) => button(".toolbar", label);
const at = (repo, name) => run(repo, ["rev-parse", "--verify", "-q", name]).stdout.trim();
const on = (repo) => git(repo, "branch", "--show-current");
const upstream = (repo, name) => run(repo, ["rev-parse", "--abbrev-ref", `${name}@{u}`]).stdout.trim();
/** What a click opens is there at once: nothing asks when there is still nothing after the action. */
let asked = 0;
const watchDialogs = () => ev("window.asked=0;new MutationObserver((all)=>all.forEach(({addedNodes})=>addedNodes.forEach((node)=>{if(node.matches?.('dialog.dialog'))window.asked++}))).observe(document.body,{childList:true,subtree:true})");
/** How many windows were opened since the last call. */
const windows = async () => { const total = await ev("return window.asked??0"); const count = total - asked; asked = total; return count; };
async function open(repo) { await openRepository(repo); asked = 0; await watchDialogs(); }
const enter = () => key("Enter", "Enter", 13, { text: "\r" });
const remote = (name) => `[...document.querySelectorAll('.remote-name')].find((e)=>e.textContent===${JSON.stringify(name)})?.closest('button')`;
const row = (id) => `document.querySelector('#history-commit-${id} button')`;
const errorLine = () => ev("return document.querySelector('.repository-error span')?.innerText??''");
/** What the arrow next to a button of the toolbar offers. */
async function toolMenu(label, item) { await click(`document.querySelector(${JSON.stringify(`.toolbar [aria-label="${label}: other ways"]`)})`); await choose(item); }

async function remoteGroup() {
  const { repo, push } = withRemote({ "f.txt": "base\n" });
  git(repo, "push", "-q", "origin", "main:feature/x"); git(repo, "fetch", "-q");
  await open(repo);
  const first = push("First", { "first.txt": "1\n" });
  await click(tool("Fetch"));
  check("Fetch starts at the click, and names the only remote", await said("Fetched origin") && at(repo, "origin/main") === first && head(repo) !== first, await text(".activity"));
  await click(tool("Pull"));
  check("so does Pull, with the settings", await said("Pulled origin/main into main") && head(repo) === first, await text(".activity"));
  await click(tool("Pull"));
  check("it says when there was nothing to pull", await said("Nothing to pull: every commit is already there"), await text(".activity"));
  commit(repo, "Mine", { "mine.txt": "mine\n" }); push("Second", { "second.txt": "2\n" }); await open(repo);
  await key("u", "KeyU", 85, { modifiers: 2 });
  check("Ctrl+U too: a merge", await said("Pulled origin/main into main") && last(repo) === "Merge branch 'origin/main' into main < Mine < Second", last(repo));
  push("Feature", { "feature.txt": "x\n" }, "feature/x");
  await chooseOn(branch("origin/feature/x"), "Pull into current");
  check("and Pull from the menu of another remote branch", await said("Pulled origin/feature/x into main") && /< Feature$/.test(last(repo)), last(repo));
  await chooseOn(branch("origin/feature/x"), "Checkout branch");
  check("a remote branch is checked out in a new local one that follows it", await said("Created feature/x, tracking origin/feature/x, and switched to it") && on(repo) === "feature/x" && upstream(repo, "feature/x") === "origin/feature/x", on(repo));
  await chooseOn(branch("origin/main"), "Checkout branch");
  check("or in the local branch that already follows it", await said("Switched to main") && on(repo) === "main", on(repo));
  check("no window asked for anything", await windows() === 0);

  git(repo, "push", "-q", "origin", "main:taken"); git(repo, "branch", "Taken"); await open(repo);
  await chooseOn(branch("origin/taken"), "Checkout branch");
  check("a name that clashes with a local branch asks for another one", await focusOn("branch-name") && /It follows origin\/taken, under another name than taken/.test(flat(await text(DIALOG))) && await windows() === 1, flat(await text(DIALOG))); await shot("name-taken");
  await type("branch-name", "theirs"); await enter();
  check("which follows it too", await said("Created theirs, tracking origin/taken, and switched to it") && on(repo) === "theirs" && upstream(repo, "theirs") === "origin/taken", `${await text(".activity")} / ${await alerted()}`);
}

async function pushGroup() {
  const { repo, push, bare } = withRemote({ "f.txt": "base\n" });
  const mine = commit(repo, "Mine", { "mine.txt": "mine\n" });
  await open(repo);
  await click(tool("Push"));
  check("Push starts at the click, and says where it went", await said("Pushed 'main' to 'origin/main'") && at(bare, "main") === mine && at(repo, "origin/main") === mine, await text(".activity"));
  check("the side panel shows it", await wait(`/up to date with it/.test(${branch("main")}.title)`), flat(await ev(`return ${branch("main")}.title`)));

  git(repo, "switch", "-qc", "topic"); const topic = commit(repo, "Topic", { "topic.txt": "t\n" }); git(repo, "tag", "-a", "v1", "-m", "One"); await open(repo);
  await click(tool("Push"));
  check("a branch without a remote one is published under its name, and follows it", await said("Pushed 'topic' to 'origin/topic'") && at(bare, "topic") === topic && upstream(repo, "topic") === "origin/topic", `${await text(".activity")} / ${await alerted()}`);
  await toolMenu("Push", "Push including tags");
  check("Push including tags", await said("'origin/topic' already has 'topic', with 1 tag") && at(bare, "v1") === at(repo, "v1"), await text(".activity"));
  await chooseOn(branch("origin/main"), "Push current to it");
  check("Push current to another remote branch", await said("Pushed 'topic' to 'origin/main'") && at(bare, "main") === topic, `${await text(".activity")} / ${await alerted()}`);

  const other = join(repo, "..", "other"); git(other, "fetch", "-q"); git(other, "switch", "-qc", "topic", "origin/topic");
  const newer = push("Newer", { "newer.txt": "n\n" }, "topic");
  git(repo, "commit", "-q", "--amend", "-m", "Topic again"); await open(repo);
  await click(tool("Push"));
  check("a push that the server refuses says why", await wait("document.querySelector('.repository-error')") && /^'origin\/topic' has commits that 'topic' does not have: pull them first/.test(await errorLine()) && at(bare, "topic") === newer, await errorLine());
  await shot("push-refused");
  await click("document.querySelector('.repository-error button')");
  check("its error can be dismissed", await wait("!document.querySelector('.repository-error')"));
  await toolMenu("Push", "Force push");
  check("a force push is refused as long as the server has commits never fetched", await wait("document.querySelector('.repository-error')") && /never fetched/.test(await errorLine()) && at(bare, "topic") === newer, await errorLine());
  await click(tool("Fetch")); await said("Fetched origin");
  check("the error goes with the next action", !await has(".repository-error"));
  await toolMenu("Push", "Force push");
  check("then it goes through", await said("Pushed 'topic' to 'origin/topic'") && at(bare, "topic") === head(repo), `${await text(".activity")} / ${await alerted()}`);
  check("no window asked for anything", await windows() === 0);
}

async function pruneGroup() {
  const { repo, bare } = withRemote({ "f.txt": "base\n" });
  for (const name of ["old", "kept", "local"]) git(repo, "branch", name);
  git(repo, "push", "-q", "-u", "origin", "old", "kept");
  await open(repo);
  await click(tool("Prune"));
  check("Prune fetches first, and says when there is nothing to delete", await said("Nothing to prune") && await windows() === 0, await text(".activity"));
  git(bare, "branch", "-D", "old", "kept");
  await click(tool("Prune")); await wait(`document.querySelector('${DIALOG}')`);
  const listed = await ev(`return [...document.querySelectorAll('${DIALOG} .prune-list code')].map((e)=>e.textContent).filter((text)=>!/^[0-9a-f]{7}$/.test(text)).join()`);
  check("then it lists the local branches whose remote one is gone", listed === "kept,old" && await windows() === 1, listed);
  await shot("prune");
  await click(`[...document.querySelectorAll('${DIALOG} .prune-list input')][0]`);
  await click(button(DIALOG, "Prune 1 branch")); await closed();
  check("only those left ticked are deleted", await said("Deleted old") && git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads") === "kept\nlocal\nmain", git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads"));

  git(repo, "push", "-q", "-u", "origin", "local"); git(bare, "branch", "-D", "local"); git(repo, "remote", "add", "away", join(repo, "..", "away.git")); await open(repo);
  await click(tool("Prune"));
  check("a remote that fails says why, and the others still tell what is gone", await wait(`/kept/.test(document.querySelector('${DIALOG} .prune-list')?.innerText)&&/local/.test(document.querySelector('${DIALOG} .prune-list').innerText)`) && /^Could not fetch 'away': /.test(await errorLine()), `${await text(DIALOG)} / ${await errorLine()}`);
  await click(button(DIALOG, "Prune 2 branches")); await closed();
  check("they are deleted, and the error goes", await said("Deleted 2 branches") && git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads") === "main" && await errorLine() === "", `${await text(".activity")} / ${await errorLine()}`);
}

async function networkGroup() {
  const { repo, push, bare } = withRemote({ "f.txt": "base\n", "g.txt": "base\n" });
  let requests = 0;
  const server = createServer(() => { requests++; }); // never answers
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const asked = async (count) => { for (const end = Date.now() + 15000; requests < count && Date.now() < end;) await sleep(100); return requests >= count; };
  const start = head(repo), theirs = push("Theirs", { "f.txt": "theirs\n" });
  git(repo, "remote", "set-url", "origin", `http://127.0.0.1:${server.address().port}/project.git`); write(repo, "g.txt", "mine\n"); await open(repo);

  await click(tool("Fetch"));
  check("a fetch that lasts shows, with a button to cancel it", await wait("getComputedStyle(document.querySelector('#network-cancel').closest('.running')).opacity==='1'", 10000) && /Fetching origin…/.test(await text(".activity")), flat(await text(".activity")));
  await asked(1); await shot("fetch-running");
  check("what reaches a server waits for its end", await ev(`return ['Fetch','Pull','Push','Prune'].every((label)=>[...document.querySelectorAll('.toolbar button')].find((b)=>b.textContent.trim().startsWith(label)).disabled)`) && await whyNot(branch("origin/main"), "Pull into current") === "Git is using the network: wait for it to finish or cancel it");
  await click(button(UNSTAGED, "Stage")); await wait(`document.querySelector("${STAGED} .status-file")`);
  await type("commit-message", "Meanwhile"); await click(button(".commit-composer", "Commit"));
  check("the rest of the page does not: a file is staged and committed meanwhile", await wait("document.querySelector('#commit-message').value===''") && await wait(row(head(repo))) && last(repo) === "Meanwhile < Base" && await has("#network-cancel"), last(repo));
  await click("document.querySelector('#network-cancel')");
  check("Cancel stops it, and it is no error", await said("Could not fetch 'origin': Cancelled") && !await has("#network-cancel") && await alerted() === "" && at(repo, "origin/main") === start, `${await text(".activity")} / ${await alerted()}`);

  await click(tool("Pull")); await asked(2);
  check("a pull keeps the files as they are meanwhile", await wait("document.querySelector('#network-cancel')") && await ev("return document.querySelector('.commit-composer .button').disabled"));
  await click("document.querySelector('#network-cancel')");
  check("it is cancelled in the same way", await said("Not pulled: Cancelled") && last(repo) === "Meanwhile < Base" && await alerted() === "", `${await text(".activity")} / ${await alerted()}`);
  await click(tool("Push")); await asked(3); await wait("document.querySelector('#network-cancel')"); await click("document.querySelector('#network-cancel')");
  check("and a push", await wait("!document.querySelector('#network-cancel')&&/ancelled/.test(document.querySelector('.activity').innerText)") && await alerted() === "", `${await text(".activity")} / ${await alerted()}`);
  server.closeAllConnections(); server.close();
  await click(tool("Fetch"));
  check("a server that is gone is an error, which names the remote", await wait("document.querySelector('.repository-error')") && /^Could not fetch 'origin': .*127\.0\.0\.1/.test(await errorLine()), await errorLine());
  await shot("fetch-error");
  git(repo, "remote", "set-url", "origin", bare); await click(tool("Fetch"));
  check("the next try clears it", await said("Fetched origin") && !await has(".repository-error") && at(repo, "origin/main") === theirs, await alerted());
  check("no window asked for anything", await windows() === 0);
}

async function localGroup() {
  const repo = create("local", { "f.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); const topic = commit(repo, "Topic", { "topic.txt": "t\n" }); git(repo, "switch", "-q", "main");
  git(repo, "branch", "spare", "topic"); commit(repo, "Main", { "main.txt": "m\n" }); git(repo, "remote", "add", "fork", "https://example.invalid/fork.git");
  await open(repo);
  const branches = () => git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").replace(/\n/g, ",");

  await chooseOn(branch("topic"), "Checkout branch");
  check("a branch is checked out at the click", await said("Switched to topic") && on(repo) === "topic", await text(".activity"));
  await chooseOn(branch("main"), "Checkout branch"); await said("Switched to main");
  await chooseOn(branch("topic"), "Merge into current");
  check("merged", await said("Merged topic into main") && last(repo) === "Merge branch 'topic' into main < Main < Topic", `${last(repo)} / ${await alerted()}`);
  await chooseOn(branch("topic"), "Merge into current");
  check("it says when there was nothing to merge", await said("Nothing to merge: every commit is already there"), await text(".activity"));
  await chooseOn(branch("spare"), "Delete");
  check("a local branch is deleted at the click", await wait(`!${branch("spare")}`) && branches() === "main,topic" && /^Deleted/.test(await text(".activity")), `${branches()} / ${await text(".activity")}`);
  await chooseOn(branch("topic"), "Checkout branch"); await said("Switched to topic");
  const more = commit(repo, "More", { "more.txt": "m\n" }); await open(repo);
  await chooseOn(branch("main"), "Rebase current onto it");
  check("rebased", await said("Rebased topic onto main") && /^More < Merge/.test(last(repo)) && head(repo) !== more, last(repo));

  git(repo, "branch", "--set-upstream-to", "main", "topic"); await open(repo);
  const amend = "document.querySelector('.amend-option input')"; await click(amend);
  await chooseOn(branch("topic"), "Remove upstream");
  check("its upstream is removed", await said("Removed the upstream of topic") && upstream(repo, "topic") === "", await text(".activity"));
  check("HEAD did not move: an amend that was ticked stays so", await ev(`return ${amend}.checked`)); await click(amend);
  await chooseOn(remote("fork"), "Remove");
  check("so is a remote", await said("Removed the remote fork") && git(repo, "remote") === "" && await wait("!document.querySelector('.remote-name')"), await text(".activity"));

  write(repo, "f.txt", "changed\n"); await open(repo);
  await openMore(UNSTAGED); await choose("Stash all changes");
  check("the changes are stashed", await said("Stashed all changes") && state(repo) === "" && git(repo, "stash", "list").split("\n").length === 1);
  await chooseOn("document.querySelector('[aria-label=Stashes] li button')", "Delete");
  check("a stash is deleted", await said("Deleted the stash") && git(repo, "stash", "list") === "", await text(".activity"));
  check("no window asked for anything", await windows() === 0);
}

async function commitsGroup() {
  const repo = create("commits", { "f.txt": "base\n" });
  git(repo, "switch", "-qc", "side"); const side = commit(repo, "Side", { "side.txt": "s\n" }); git(repo, "switch", "-q", "main");
  const second = commit(repo, "Second", { "second.txt": "2\n" }); git(repo, "tag", "light", side); const blob = git(repo, "hash-object", "-w", "f.txt"); git(repo, "tag", "odd", blob);
  await open(repo);
  await chooseOn(row(side), "Cherry-pick");
  check("a commit is cherry-picked at the click", await said(`Cherry-picked ${side.slice(0, 7)}`) && last(repo) === "Side < Second", last(repo));
  const picked = head(repo);
  await chooseOn(row(picked), "Revert");
  check("and reverted", await said(`Reverted ${picked.slice(0, 7)}`) && last(repo) === 'Revert "Side" < Side', last(repo));
  await click(row(second)); await click(button(".commit-actions", "Checkout"));
  check("the button of its details checks it out", await said(`Checked out ${second.slice(0, 7)}`) && on(repo) === "" && head(repo) === second, await text(".activity"));

  await chooseOn(row(second), "New tag…"); await wait("document.querySelector('#tag-name')"); await windows();
  await shot("new-tag");
  await type("tag-name", "v1"); await type("tag-message", "First version\n# not a comment"); await click(button(DIALOG, "Create tag")); await closed();
  check("a tag is created with its message", await said("Created the tag v1") && git(repo, "cat-file", "-t", "v1") === "tag" && git(repo, "for-each-ref", "--format=%(contents)", "refs/tags/v1") === "First version\n# not a comment", `${await text(".activity")} / ${await alerted()}`);
  await chooseOn(row(second), "New tag…"); await type("tag-name", "v1"); await click(button(DIALOG, "Create tag"));
  check("a name already taken is said in the window, which stays", await wait(`/already exists/.test(document.querySelector('${DIALOG} [role=alert]')?.innerText)`) && await ev("return document.querySelector('#tag-name').value") === "v1" && await wait("document.activeElement.id==='tag-name'"), await text(`${DIALOG} [role=alert]`));
  await escape(); await windows();
  await click(branch("light"));
  check("a click on a tag shows its commit", await wait(`document.querySelector('.commit-details')?.innerText.includes('Side')`), flat(await text(".commit-details")).slice(0, 80));
  await click(branch("odd"));
  check("one that leads to no commit says so", await said("The tag odd does not lead to a commit") && /does not lead/.test(await whyNot(branch("odd"), "Checkout tag's commit")), await text(".activity"));
  await chooseOn(branch("light"), "Checkout tag's commit");
  check("a tag is checked out", await said("Checked out light") && head(repo) === side && on(repo) === "", await text(".activity"));
  await chooseOn(branch("light"), "Delete tag");
  check("and deleted", await wait(`!${branch("light")}`) && git(repo, "tag") === "odd\nv1" && /^Deleted tag 'light'/.test(await text(".activity")), await text(".activity"));
  check("no window asked for anything else", await windows() === 0);
}

async function operationsGroup() {
  const repo = create("operations", { "f.txt": "base\n", "g.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Theirs", { "f.txt": "theirs\n" }); git(repo, "switch", "-q", "main"); const mine = commit(repo, "Mine", { "f.txt": "mine\n" });
  writeFileSync(join(repo, ".git", "info", "exclude"), "*.log\n"); write(repo, "g.txt", "mine\n");
  await open(repo);
  await chooseOn(branch("topic"), "Merge into current");
  check("a merge that conflicts says so, and the page shows what is left to do", await said("The merge stopped on conflicts: resolve them, then continue or abort it") && await alerted() === "" && /Merging topic into main/.test(await banner()), await alerted());
  check("the commit box has its message, without Git's comments, and no button", await wait("document.querySelector('#operation-message')?.value===\"Merge branch 'topic' into main\"") && !await ev("return document.querySelector('.commit-composer .button')"), await ev("return document.querySelector('#operation-message')?.value"));
  await shot("merge-conflict");
  const aborted = await act("abort");
  check("Abort starts at the click", aborted === "Merge aborted" && head(repo) === mine && state(repo) === " M g.txt" && await windows() === 0, `${aborted} / ${state(repo)}`);

  await chooseOn(branch("topic"), "Merge into current"); await wait("document.querySelector('.operation-banner')");
  write(repo, "extra.txt", "mine\n"); git(repo, "add", "extra.txt"); await wait(`document.querySelector("${STAGED} .status-file")`);
  await press("operation-abort");
  check("one that would lose what the merge did not bring asks first, and names it", await wait("document.querySelector('#losses-confirm')") && /extra\.txt/.test(await text(DIALOG)) && !/f\.txt/.test(await text(DIALOG)) && await ev("return document.activeElement.matches('[data-cancel]')"), flat(await text(DIALOG)));
  await shot("losses"); await escape();
  check("nothing has changed when it is refused", await has(".operation-banner") && existsSync(join(repo, "extra.txt")));
  git(repo, "restore", "--staged", "extra.txt"); await windows();

  await chooseOn("document.querySelector('.attention-card .commit-target-button')", "Resolve conflict: keep incoming");
  check("a side of a conflict is kept at the click", await wait("/All conflicts are resolved/.test(document.querySelector('.operation-banner').innerText)") && content(repo, "f.txt") === "theirs\n" && git(repo, "ls-files", "-u") === "" && !await has(".conflict-view,.file-diff-view") && await windows() === 0, `${flat(await banner())} / ${await alerted()}`);
  await wait("document.querySelector('#operation-message')"); await type("operation-message", "Bring theirs\n\n#12 is closed");
  const continued = await act("continue");
  check("Continue makes the commit with the message of the box", continued === "Merge completed" && git(repo, "log", "-1", "--format=%B") === "Bring theirs\n\n#12 is closed" && await wait("!document.querySelector('.operation-banner')"), `${continued} / ${git(repo, "log", "-1", "--format=%B")}`);
  check("the local change is still there", content(repo, "g.txt") === "mine\n" && state(repo) === " M g.txt,?? extra.txt", state(repo));
  check("no window asked for anything else", await windows() === 0);
}

async function asksGroup() {
  const { repo, push, bare } = withRemote({ "f.txt": "base\n" });
  git(repo, "push", "-q", "origin", "main:feature/x"); push("Theirs", { "x.txt": "x\n" }, "feature/x"); git(repo, "fetch", "-q"); write(repo, "f.txt", "mine\n");
  await open(repo);
  await chooseOn(branch("origin/feature/x"), "Delete remote branch…"); await wait(`${button(DIALOG, "Delete remote branch")}&&!${button(DIALOG, "Delete remote branch")}.disabled`);
  check("the deletion of a remote branch asks, and says what is lost", /for everyone/.test(await text(DIALOG)) && /Theirs/.test(await text(DIALOG)) && await windows() === 1, flat(await text(DIALOG)));
  await shot("delete-remote"); await escape();
  check("Escape leaves it", at(bare, "feature/x") !== "");
  await chooseOn(branch("origin/feature/x"), "Delete remote branch…"); await click(button(DIALOG, "Delete remote branch")); await closed();
  check("confirmed, it is deleted for everyone", await said("Deleted origin/feature/x on its remote") && at(bare, "feature/x") === "" && await wait(`!${branch("origin/feature/x")}`), `${await text(".activity")} / ${await alerted()}`);
  await windows();
  for (const [name, action] of [["main", "New branch from here…"], ["main", "Rename…"], ["main", "Set upstream…"]]) {
    await chooseOn(branch(name), action); await wait(`document.querySelector('${DIALOG}')`);
    check(`${action} has something to type or to choose`, await windows() === 1); await escape(); await windows();
  }
  await chooseOn(row(head(repo)), "Reset to it…"); await wait(`document.querySelector('${DIALOG}')`);
  check("so has a reset", await windows() === 1); await escape(); await windows();
  await chooseOn(`document.querySelector("${UNSTAGED} .status-file")`, "Discard file changes…"); await wait(`document.querySelector('${DIALOG}')`);
  check("Discard asks: nothing keeps what it erases", await windows() === 1 && content(repo, "f.txt") === "mine\n"); await escape();
}

/** Their windows keep what is typed on an error, and nothing shows a secret of their addresses. */
async function remotesGroup() {
  const { repo, bare, push } = withRemote({ "f.txt": "base\n" }), SECRET = "hunter2-7d1e", secret = `http://me:${SECRET}@127.0.0.1:1/r.git?token=${SECRET}`;
  const config = (name) => run(repo, ["config", "--get-all", name]).stdout.trim(), value = (name) => ev(`return document.getElementById('remote-${name}').value`);
  const fill = async (values) => { for (const [name, typed] of Object.entries(values)) await type(`remote-${name}`, typed); }, save = () => click(`document.querySelector('${DIALOG} [type=submit]')`);
  for (const [name, url] of [["fork", bare], ["secret", secret], ["double", "http://127.0.0.1:1/a.git"], ["hostile", bare]]) git(repo, "remote", "add", name, url);
  git(repo, "config", "--add", "remote.double.url", "http://127.0.0.1:1/b.git"); git(repo, "config", "remote.hostile.fetch", "+refs/heads/main:refs/heads/victim");
  await open(repo); await wait(remote("hostile"));

  await click("document.getElementById('remote-add')");
  check("the window of a new remote is ready to type in", await focusOn("remote-name")); await shot("add-remote");
  await fill({ name: "fork", url: "http://127.0.0.1:1/new.git" }); await save();
  const taken = await refusal();
  check("a name already taken is said there, and what was typed stays", /already exists/.test(taken) && await value("url") === "http://127.0.0.1:1/new.git" && config("remote.fork.url") === bare, taken);
  await fill({ name: "new" }); await save();
  check("another name is added, and nothing is fetched", await said("Added the remote new") && await wait(remote("new")) && config("remote.new.url") === "http://127.0.0.1:1/new.git" && await alerted() === "", await text(".activity"));

  await chooseOn(remote("secret"), "Edit…"); await wait("document.getElementById('remote-url')");
  check("an address shows without its secrets", await value("url") === "http://***@127.0.0.1:1/r.git?***" && !await ev(`return document.documentElement.outerHTML.includes('${SECRET}')`), await value("url"));
  await fill({ "push-url": "http://127.0.0.1:1/push.git" }); await save();
  check("another one to push is saved, the first one stays as it was", await said("Saved the remote secret") && config("remote.secret.url") === secret && config("remote.secret.pushurl") === "http://127.0.0.1:1/push.git", await text(".activity"));
  await chooseOn(remote("secret"), "Edit…"); await wait("document.getElementById('remote-url')"); await fill({ url: "http://***@127.0.0.1:2/r.git" }); await save();
  const masked = await refusal();
  check("what hides a secret is never saved as an address", /masked URL/.test(masked) && config("remote.secret.url") === secret, masked); await escape();
  check("one with two addresses says why it cannot be edited", /URL/.test(await whyNot(remote("double"), "Edit…") ?? ""), await whyNot(remote("double"), "Edit…"));

  await windows(); const first = push("First", { "first.txt": "1\n" });
  await chooseOn(remote("fork"), "Fetch");
  check("a remote is fetched alone from its menu", await said("Fetched fork") && at(repo, "fork/main") === first && at(repo, "origin/main") !== first, `${await text(".activity")} / ${await alerted()}`);
  await click(tool("Fetch")); await wait("document.querySelector('.repository-error')");
  const failed = await ev("return document.querySelector('.repository-error span').textContent");
  check("Fetch brings every remote: those that fail are named, the others come", ["secret", "double", "new", "hostile"].every((name) => failed.includes(`'${name}'`)) && !/'(origin|fork)'/.test(failed) && at(repo, "origin/main") === first, flat(failed));
  check("no error shows a secret", !failed.includes(SECRET) && failed.includes("http://127.0.0.1:1/r.git"), flat(failed)); await shot("fetch-all");
  check("a remote that would write over a branch of the repository is not fetched", at(repo, "refs/heads/victim") === "");
  await chooseOn(remote("fork"), "Remove");
  check("a remote is removed with what is known of its branches: its server and the local branches stay", await said("Removed the remote fork") && at(repo, "fork/main") === "" && config("remote.fork.url") === "" && at(bare, "main") === first && on(repo) === "main", await text(".activity"));
  check("no window asked for anything", await windows() === 0);
}

/** The windows where the name or the upstream of a branch is given. */
async function namesGroup() {
  const { repo } = withRemote({ "f.txt": "base\n" }), NAME = "document.getElementById('branch-name')";
  git(repo, "branch", "taken"); write(repo, "f.txt", "mine\n");
  await open(repo);
  await click(button(".branches-group", "New branch…"));
  check("the window of a new branch is ready to type in", await focusOn("branch-name"));
  await type("branch-name", "taken"); await enter();
  const taken = await refusal();
  check("a name already taken is said there, and stays", /already exists/.test(taken) && await ev(`return ${NAME}.value`) === "taken" && on(repo) === "main", taken); await shot("branch-taken");
  await type("branch-name", "feature/new"); await enter();
  check("another one is created and checked out, with the local changes", await said("Created feature/new and switched to it") && on(repo) === "feature/new" && state(repo) === " M f.txt" && await wait(`!document.querySelector('${DIALOG}')`), await text(".activity"));
  await chooseOn(branch("feature/new"), "Rename…");
  check("its name is there to change", await wait(`${NAME}?.value==='feature/new'`) && await focusOn("branch-name"));
  await type("branch-name", "feature/old"); await enter();
  check("it is renamed", await said("Renamed feature/new to feature/old") && on(repo) === "feature/old" && await wait(branch("feature/old")), await text(".activity"));
  await chooseOn(branch("feature/old"), "Set upstream…"); await wait("document.getElementById('branch-upstream')");
  await ev("const s=document.getElementById('branch-upstream');s.value='refs/remotes/origin/main';s.dispatchEvent(new Event('change',{bubbles:true}))");
  await click(button(DIALOG, "Set upstream"));
  check("and follows the branch that is chosen", await said("feature/old now tracks origin/main") && upstream(repo, "feature/old") === "origin/main", await text(".activity"));

  const unborn = join(work, "unborn"); git(work, "init", "-q", unborn);
  await open(unborn);
  check("without any commit, the page says so", /no commit yet/.test(await text(".branches-group")) && await alerted() === "", flat(await text(".branches-group")));
}

await main(fileURLToPath(import.meta.url), {
  remote: remoteGroup, push: pushGroup, prune: pruneGroup, network: networkGroup, local: localGroup, commits: commitsGroup, operations: operationsGroup, asks: asksGroup, remotes: remotesGroup, names: namesGroup,
});
