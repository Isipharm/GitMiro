// Issue #69, Windows E2E: list, initialize, update, synchronize, open, add and delete submodules, and clone a repository with
// them, on a real Tauri executable and real Git repositories served over HTTP (harness of GM-112).
// Usage: node docs/issue-69/e2e-submodules.mjs <exe> <out-dir> [states|inside|change|clone|private|many]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGitServer } from "../gm112/git-server.mjs";
import { DIALOG, STAGED, UNSTAGED, alerted, banner, box, button, cdp, check, chooseOn, clickOn as click, closed, commit, content, create, env, escape, ev, flat, focusOn, gainFocus, git, has, head, idle, ipc, key, listed, listing, main, menu, openMenu, openRepository, run, said, shot, sleep, state, subjects, text, type, wait, whyNot, work, write } from "../gm112/harness.mjs";

const SIDE = "#submodules", PANEL = `${SIDE} .fetch-panel`;
const short = (id) => id.slice(0, 7);
const name = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
/** The submodules as the side panel shows them: the path, then its state. */
const items = () => ev(`return [...document.querySelectorAll('${SIDE} .reference-item')].map((item)=>item.innerText.replace(/\\s+/g,' ').trim()).join()`);
const lists = async (expected) => await wait(`[...document.querySelectorAll('${SIDE} .reference-item')].map((item)=>item.innerText.replace(/\\s+/g,' ').trim()).join()===${JSON.stringify(expected)}`, 20000);
/** The staged changes follow once the page has read the repository again. */
const staged = (expected) => wait(`${listing(STAGED)}===${JSON.stringify(expected)}`, 20000);
const item = (path) => `[...document.querySelectorAll('${SIDE} .reference-item')].find((item)=>item.querySelector('.reference-name').textContent===${JSON.stringify(path)})`;
/** From the menu of its row. */
const act = (path, label) => chooseOn(item(path), label);
/** What its row says of it, in its tooltip. */
const details = (path) => ev(`return ${item(path)}.title`).then(flat);
/** Why the last action failed, in the side panel or in the dialog. */
const refusal = async (where = PANEL) => { await wait(`document.querySelector('${where} [role=alert]')`); return flat(await text(`${where} [role=alert]`)); };
const opened = (title) => wait(`document.querySelector('.repository-heading h1')?.textContent===${JSON.stringify(title)}`);
const modules = (repo) => existsSync(join(repo, ".git", "modules")) ? readdirSync(join(repo, ".git", "modules"), { recursive: true }).filter((path) => /HEAD$/.test(path) && !/logs|refs/.test(path)).map((path) => path.replaceAll("\\", "/").replace(/\/?HEAD$/, "")).sort().join() : "";
const settings = (repo) => run(repo, ["config", "--local", "--get-regexp", "^submodule\\."]).stdout.trim();

/** A repository, and what the server gives of it: `push` sends it there. */
function library(name, files) {
  const repo = create(`${name}-work`, files), bare = join(work, `${name}.git`);
  git(work, "clone", "-q", "--bare", repo, bare); git(repo, "remote", "add", "origin", bare);
  return { repo, bare, push: () => git(repo, "push", "-q", "origin", "main") };
}
/** Records submodules as a clone without them finds it: `[path, address, commit, name]`. */
function record(repo, submodules) {
  write(repo, ".gitmodules", submodules.map(([path, url, , name = path]) => `[submodule "${name}"]\n\tpath = ${path}\n\turl = ${url}\n`).join(""));
  git(repo, "add", ".gitmodules");
  for (const [path, , id] of submodules) {
    mkdirSync(join(repo, path), { recursive: true });
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${id},${path}`);
  }
  git(repo, "commit", "-q", "-m", "Record the submodules");
}
/** `lib` holds a submodule of its own, `deep`; `tool` has two commits. */
function libraries() {
  const deep = library("deep", { "deep.txt": "deep\n" }), lib = library("lib", { "lib.txt": "one\n" }), tool = library("tool", { "tool.txt": "one\n" });
  record(lib.repo, [["deep", "../deep.git", head(deep.repo)]]); lib.push();
  commit(tool.repo, "Second", { "tool.txt": "two\n" }); tool.push();
  return { deep, lib, tool };
}
const LIB = "libs/lib é";
/** `project`, whose submodules are not here: one with another name, whose address is relative to the one of the project. */
function project(server, { lib, tool }, more = []) {
  const repo = create("project", { "f.txt": "base\n" });
  git(repo, "remote", "add", "origin", server.url("project.git"));
  record(repo, [[LIB, "../lib.git", head(lib.repo), "odd/name"], ["tool", server.url("tool.git"), head(tool.repo)], ...more]);
  return repo;
}

async function statesGroup() {
  const server = await startGitServer(work, env), all = libraries(), repo = project(server, all), plain = create("plain", { "f.txt": "1\n" });
  // One file for each Git process that the page starts, with its arguments.
  const trace = env.GIT_TRACE2_EVENT;
  const traced = () => readdirSync(trace).map((file) => readFileSync(join(trace, file), "utf8")).filter((log) => /"ls-files","--stage"|"\.gitmodules"/.test(log)).length;
  const fixture = traced(), started = () => traced() - fixture;
  await openRepository(plain); await wait(`/No submodule/.test(document.querySelector('${SIDE}')?.innerText)`);
  check("a repository without submodules says so, and starts no Git for them", flat(await text(SIDE)) === "SUBMODULES 0 Add submodule… No submodule." && started() === 0, `${flat(await text(SIDE))} / ${started()}`);
  await idle(); // the other one is not read any more
  const from = ipc.length, reads = () => ipc.slice(from).filter(({ name, end }) => name === "list_submodules" && end !== null).length;
  await openRepository(repo);
  check("each submodule is listed with its state", await lists(`${LIB} not initialized,tool not initialized`), await items());
  // The page reads the repository once more when it starts to follow what changes on disk (issue #66).
  for (const end = Date.now() + 20000; reads() < 2 && Date.now() < end; await sleep(50)) { /* not yet */ }
  check("two processes read them, each time", started() === 2 * reads(), `${started()} for ${reads()} readings`);

  await click(item(LIB)); await wait("document.querySelector('.context-menu')");
  const shown = await details(LIB), offered = await menu();
  check("its row says what it is, and a click what can be done", shown === `${LIB} Its files are not here: initialize it to download them. URL ../lib.git Recorded commit ${short(head(all.lib.repo))}` && offered === "Initialize, Initialize all 2 | Delete", `${shown} / ${offered}`);
  await shot("states-not-here"); await escape();
  await act(LIB, "Initialize");
  check("it is downloaded from an address relative to the one of the project, with the submodule inside it", await said(`Submodule ${LIB} initialized`) && content(repo, `${LIB}/lib.txt`) === "one\n" && content(repo, `${LIB}/deep/deep.txt`) === "deep\n" && await lists(`${LIB},tool not initialized`), `${await items()} / ${await alerted()}`);
  check("nothing changed in the project, and the repository is where Git puts it", state(repo) === "" && modules(repo) === "odd/name,odd/name/modules/deep", `${state(repo)} / ${modules(repo)}`);
  check("the focus is not lost", await ev(`return document.querySelector('${SIDE}').contains(document.activeElement)`), await ev("return document.activeElement.outerHTML.slice(0,200)"));
  await openMenu(item(LIB)); const settled = `${await details(LIB)} / ${await menu()}`; await escape();
  check("the row follows", settled === `${LIB} Git shows no change in it. URL ../lib.git Recorded commit ${short(head(all.lib.repo))} / Open, Update, Synchronize | Delete`, settled);

  // Another commit, that only the HEAD of the submodule holds.
  const inside = join(repo, "tool");
  await act("tool", "Initialize"); await said("Submodule tool initialized");
  const recorded = head(inside), mine = commit(inside, "Mine", { "mine.txt": "mine\n" }); write(inside, "new.txt", "new\n");
  await gainFocus();
  await wait(`/It has changes of its own/.test(${item("tool")}?.title)`, 20000);
  check("another commit and changes inside are told", await lists(`${LIB},tool other commit`) && /It is not at the recorded commit.*It has changes of its own/.test(await details("tool")) && await listed(UNSTAGED) === "Modified tool", `${await items()} / ${await details("tool")}`);
  await click(name("View diff for tool"));
  check("the diff says it in words, and opens the submodule", await wait(`/The submodule goes from commit ${short(recorded)} to ${short(mine)}\\. It also has changes of its own, which are not recorded here\\./.test(document.querySelector('.file-diff-view').innerText)`) && await ev(`return !!${button(".file-diff-view", "Open submodule")}`), flat(await text(".file-diff-view")));
  await shot("states-diff");
  await escape();
  await act("tool", "Update");
  const refused = await refusal();
  check("an update that would lose this commit is refused, by name", refused.startsWith("tool: ") && refused.includes("Nothing was changed") && head(inside) === mine, refused);
  await shot("states-refused");
  git(inside, "branch", "keep");
  await click(button(PANEL, "Dismiss")); check("the message goes away", await wait(`!document.querySelector('${PANEL}')`) && await focusOn("submodule-add"));
  await act("tool", "Update");
  check("once a branch holds it, the submodule goes back to the recorded commit; the new file stays", await said("Submodule tool updated") && head(inside) === recorded && content(inside, "new.txt") === "new\n" && await lists(`${LIB},tool changed`), `${await alerted()} / ${await items()}`);
  check("changes inside cannot be staged from here, and the button says why", await ev(`const b=${name("Stage tool")};return b.disabled&&b.title`) === "Commit its changes in the submodule first");
  git(inside, "switch", "-q", "keep"); await gainFocus(); await lists(`${LIB},tool other commit`);
  await click(name("Stage tool"));
  check("another commit can be staged, which records it", await wait(`document.querySelector(${JSON.stringify(`${STAGED} li`)})`) && git(repo, "rev-parse", ":tool") === mine, state(repo));
  git(repo, "reset", "-q", "--", "tool");

  git(repo, "config", "--file", ".gitmodules", "submodule.odd/name.url", "../moved.git"); await gainFocus();
  await act(LIB, "Synchronize");
  check("the address of .gitmodules is taken again", await said(`Submodule ${LIB} synchronized`) && git(join(repo, LIB), "remote", "get-url", "origin") === server.url("moved.git"), git(join(repo, LIB), "remote", "get-url", "origin"));
  git(repo, "checkout", "-q", "--", ".gitmodules");

  // A conflict on the commit of the submodule.
  run(inside, ["clean", "-qfd"]); git(inside, "switch", "-q", "--detach", recorded);
  const link = (id) => { git(repo, "update-index", "--cacheinfo", `160000,${id},tool`); git(repo, "commit", "-q", "-m", `Tool at ${short(id)}`); };
  git(repo, "switch", "-qc", "theirs"); link(mine); git(repo, "switch", "-q", "main"); link(git(inside, "rev-parse", "HEAD~1"));
  run(repo, ["merge", "theirs"]); await openRepository(repo);
  check("a conflict is told, and nothing but opening it is offered", await lists(`${LIB},tool conflict`), await items());
  const refusals = [await whyNot(item("tool"), "Update"), await whyNot(item("tool"), "Delete")];
  check("each refused action says why", refusals.every((why) => why === "Resolve its conflict first"), refusals.join());
  server.close();
}

async function insideGroup() {
  const server = await startGitServer(work, env), all = libraries(), repo = project(server, all), folder = join(repo, "tool");
  await openRepository(repo); await act("tool", "Initialize"); await said("Submodule tool initialized");
  await click(item("tool"));
  check("a click opens the submodule as a repository, in its own tab", await opened("tool") && await ev("return [...document.querySelectorAll('.tab-bar [role=tab]')].map((tab)=>tab.textContent).join()") === "project,tool");
  check("its history is there, and its HEAD is detached", await subjects() === "Second,Base" && await wait("/detached/i.test(document.querySelector('.branch-head').innerText)"), `${await subjects()} / ${flat(await text(".branch-head"))}`);
  await shot("inside");
  write(folder, "new.txt", "new\n"); await gainFocus();
  await click(name("Stage new.txt")); await wait(`document.querySelector(${JSON.stringify(`${STAGED} li`)})`);
  await type("commit-message", "Inside"); await click(button(".commit-composer", "Commit"));
  check("a commit goes to the submodule", await wait("document.querySelector('.commit-list .commit-subject')?.textContent==='Inside'") && git(folder, "log", "-1", "--format=%s") === "Inside" && git(repo, "log", "-1", "--format=%s") === "Record the submodules", `${await subjects()} / ${await alerted()}`);

  // An operation in progress there.
  git(folder, "switch", "-qc", "topic", "HEAD~1"); commit(folder, "Topic", { "tool.txt": "topic\n" }); git(folder, "switch", "-qc", "work", "HEAD~1"); commit(folder, "Work", { "tool.txt": "work\n" });
  run(folder, ["merge", "topic"]); await gainFocus();
  check("a merge that stopped there has its banner, and its conflict", await wait("/Merge/.test(document.querySelector('.operation-banner')?.innerText)") && await wait(`/Conflicting\\s+tool.txt/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`), `${flat(await banner())} / ${await listed(UNSTAGED)}`);
  git(folder, "merge", "--abort"); await gainFocus(); await wait("!document.querySelector('.operation-banner')");

  await click(button(".tab-bar", "project"));
  check("one click comes back to the parent, which shows what changed", await opened("project") && await lists(`${LIB} not initialized,tool other commit`) && await listed(UNSTAGED) === "Modified tool", `${await items()} / ${await listed(UNSTAGED)}`);
  await click(name("View diff for tool")); await click(button(".file-diff-view", "Open submodule"));
  check("its diff opens it too", await opened("tool"));
  server.close();
}

async function changeGroup() {
  const server = await startGitServer(work, env), all = libraries(), repo = project(server, all);
  await openRepository(repo);
  const ask = async () => { await click(button(SIDE, "Add submodule…")); await wait(`document.querySelector('${DIALOG} #submodule-url')`); };
  const confirm = () => click(`document.querySelector('${DIALOG} footer [type=submit]')`);
  await ask();
  check("the dialog opens ready to type", await focusOn("submodule-url") && await ev(`return document.querySelector('${DIALOG} footer [type=submit]').disabled`));
  await type("submodule-url", server.url("nowhere.git"));
  check("the directory follows the address", await ev("return document.getElementById('submodule-folder').value") === "nowhere");
  await confirm();
  const missing = await refusal(DIALOG);
  check("an address without a repository changes nothing, and can be corrected", /not found/.test(missing) && missing.endsWith("Nothing was changed") && state(repo) === "" && !existsSync(join(repo, "nowhere")) && modules(repo) === "" && settings(repo) === "" && await focusOn("submodule-url"), missing);
  await shot("add-refused");
  await type("submodule-url", server.url("deep.git"));
  await ev("document.getElementById('submodule-folder').focus();document.getElementById('submodule-folder').select()"); await cdp("Input.insertText", { text: "third party/deep" });
  await confirm(); await closed();
  check("the repository is added and staged, with .gitmodules", await said("Submodule third party/deep added") && await staged("Modified .gitmodules,Added third party/deep") && content(repo, "third party/deep/deep.txt") === "deep\n", `${await listed(STAGED)} / ${await alerted()}`);
  check("it is in the list, and the focus is back", await lists(`${LIB} not initialized,third party/deep,tool not initialized`) && await focusOn("submodule-add"), await items());
  await ask(); await type("submodule-url", server.url("deep.git"));
  await ev("document.getElementById('submodule-folder').focus();document.getElementById('submodule-folder').select()"); await cdp("Input.insertText", { text: "tool-work/../f.txt" });
  await confirm();
  check("a place that is taken or odd is refused", (await refusal(DIALOG)).endsWith("Nothing was changed") && content(repo, "f.txt") === "base\n", await refusal(DIALOG));
  await escape(); check("Escape closes the dialog and gives the focus back", await focusOn("submodule-add"));

  // A server that never answers.
  let requests = 0;
  const silent = createServer(() => { requests++; }); await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  await ask(); await type("submodule-url", `http://127.0.0.1:${silent.address().port}/slow.git`); await confirm();
  for (const end = Date.now() + 60000; !requests && Date.now() < end;) await sleep(100);
  await key("Escape", "Escape", 27); await sleep(300);
  check("while it downloads, Escape does nothing, Cancel is there", await has(DIALOG) && /Adding slow…/.test(await text(`${DIALOG} footer`)), flat(await text(`${DIALOG} footer`)));
  await click(button(`${DIALOG} footer`, "Cancel"));
  const cancelled = await refusal(DIALOG);
  check("Cancel stops it and leaves nothing", cancelled === "Cancelled. Nothing was changed" && !existsSync(join(repo, "slow")) && modules(repo) === "third party/deep", `${cancelled} / ${modules(repo)}`);
  await escape(); silent.closeAllConnections(); silent.close();

  // Nothing would be lost: no question.
  git(repo, "commit", "-q", "-m", "Add deep"); await gainFocus();
  await act("third party/deep", "Delete");
  check("deleted, it leaves no trace and the change is staged", await said("Submodule third party/deep deleted") && await staged("Modified .gitmodules,Removed third party/deep") && !existsSync(join(repo, "third party/deep")) && modules(repo) === "" && settings(repo) === "", `${state(repo)} / ${modules(repo)} / ${settings(repo)}`);

  // Something would be lost.
  await act("tool", "Initialize"); await said("Submodule tool initialized");
  const folder = join(repo, "tool");
  write(folder, "tool.txt", "stashed\n"); git(folder, "stash", "push", "-q"); commit(folder, "Mine", { "mine.txt": "mine\n" }); write(folder, "new é.txt", "new\n"); await gainFocus();
  const before = state(repo);
  await act("tool", "Delete");
  check("while what it loses is read, nothing else starts", await ev("const add=document.getElementById('submodule-add');add.click();return add.disabled"));
  await wait(`document.querySelector('${DIALOG} .discard-files')`);
  const lost = flat(await text(DIALOG));
  check("what is nowhere else is named, and has to be confirmed", lost.includes("Lost for good: 1 changed or new file, 1 commit that no remote branch has, 1 stash. tool/new é.txt Type tool to delete it anyway.") && await ev(`return document.querySelector('${DIALOG} footer [type=submit]').disabled`), lost);
  await ev(`document.querySelector('${DIALOG} input').focus()`); await cdp("Input.insertText", { text: "tool" });
  await shot("delete-losses");
  write(folder, "newer.txt", "newer\n"); await confirm();
  const changed = await refusal();
  check("something else would be lost since: nothing is deleted", changed === "What would be lost is not what was shown. Nothing was changed" && state(repo) === before, changed);
  await act("tool", "Delete");
  check("the next time, it is shown", await wait(`document.querySelectorAll('${DIALOG} .discard-files li').length===2`), flat(await text(DIALOG)));
  await ev(`document.querySelector('${DIALOG} input').focus()`); await cdp("Input.insertText", { text: "tool" }); await confirm(); await closed();
  check("confirmed again, it is gone", await said("Submodule tool deleted") && !existsSync(folder) && modules(repo) === "" && await lists(`${LIB} not initialized`), `${await items()} / ${modules(repo)}`);

  await act(LIB, "Delete");
  check("the last one is gone", await said(`Submodule ${LIB} deleted`) && await wait(`/No submodule/.test(document.querySelector('${SIDE}').innerText)`) && await focusOn("submodule-add"), flat(await text(SIDE)));
  server.close();
}

async function cloneGroup() {
  const server = await startGitServer(work, env), all = libraries(), repo = project(server, all, [["broken", "../nowhere.git", head(all.tool.repo)]]);
  git(work, "clone", "-q", "--bare", repo, join(work, "project.git"));
  const start = async (folder, submodules = true) => {
    await click("document.querySelector('.tab-new')"); await click(button("body", "Clone")); await wait("document.getElementById('clone-source')");
    await type("clone-source", server.url("project.git")); await type("clone-parent", work); await type("clone-folder", folder);
    const ticked = await ev(`return ${box("Clone submodules recursively")}.checked`);
    if (!submodules) await click(box("Clone submodules recursively"));
    if (folder === "whole") await shot("clone-dialog");
    await click("document.querySelector('#clone-dialog [type=submit]')"); await closed();
    return ticked;
  };
  const whole = join(work, "whole");
  check("the box is ticked", await start("whole"));
  const why = await refusal();
  check("the repository is open whatever its submodules do, and the one that failed is named", await opened("whole") && why.startsWith("broken: ") && /not found/.test(why) && await lists(`broken not initialized,${LIB},tool`), `${why} / ${await items()}`);
  check("this is in sight, and said", await ev(`const box=document.querySelector('${PANEL}').getBoundingClientRect(),side=document.querySelector('.reference-sidebar').getBoundingClientRect();return box.top>=side.top&&box.bottom<=side.bottom`) && await said("2 of 3 submodules initialized"), await text(".activity"));
  check("the others are here, with the one inside them", content(whole, `${LIB}/lib.txt`) === "one\n" && content(whole, `${LIB}/deep/deep.txt`) === "deep\n" && content(whole, "tool/tool.txt") === "two\n" && state(whole) === "" && modules(whole) === "odd/name,odd/name/modules/deep,tool", `${state(whole)} / ${modules(whole)}`);
  check("the focus stays on the title of the repository", await ev("return document.activeElement.tagName") === "H1");
  await shot("clone-one-failed");
  git(whole, "config", "--file", ".gitmodules", "submodule.broken.url", "../tool.git"); await gainFocus();
  await act("broken", "Initialize");
  check("once its address is right, it comes from the list", await said("Submodule broken initialized") && content(whole, "broken/tool.txt") === "two\n" && await lists(`broken,${LIB},tool`), `${await items()} / ${await alerted()}`);

  check("the choice is not remembered", await start("bare", false));
  await opened("bare"); await lists(`broken not initialized,${LIB} not initialized,tool not initialized`); await sleep(1000);
  check("without the box, nothing is downloaded", modules(join(work, "bare")) === "" && !await has(PANEL) && !await has(`${SIDE} [role=alert]`), modules(join(work, "bare")));

  // Something runs when they are listed.
  await ev("window.real=window.fetch;window.fetch=async(url,options)=>{if(/list_submodules$/.test(String(url)))await new Promise((resolve)=>setTimeout(resolve,2000));return window.real(url,options)}");
  await start("busy"); await opened("busy"); writeFileSync(join(work, "busy/.git/hooks/post-checkout"), "#!/bin/sh\nsleep 3\n");
  await chooseOn("document.querySelector('.commit-list .commit-subject')", "Checkout commit");
  check("what runs when they are listed goes first, then they are downloaded", await said("2 of 3 submodules initialized") && content(join(work, "busy"), "tool/tool.txt") === "two\n" && run(join(work, "busy"), ["symbolic-ref", "-q", "HEAD"]).status === 1, `${await text(".activity")} / ${await items()}`);
  await ev("window.fetch=window.real");

  // The address of the first one never answers: the clone can be used without waiting for it.
  let requests = 0;
  const silent = createServer(() => { requests++; }); await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  git(repo, "config", "--file", ".gitmodules", "submodule.broken.url", `http://127.0.0.1:${silent.address().port}/slow.git`);
  git(repo, "commit", "-qam", "Slow"); git(repo, "push", "-q", join(work, "project.git"), "main");
  await start("slow"); await opened("slow");
  for (const end = Date.now() + 60000; !requests && Date.now() < end;) await sleep(100);
  check("the page follows them one by one", await said("Initializing broken… (1 of 3)") && flat(await text(PANEL)) === "Initializing broken… (1 of 3) Cancel", flat(await text(PANEL)));
  await shot("clone-progress");
  await click(button(PANEL, "Cancel"));
  const cancelled = await refusal();
  check("Cancel stops there: the clone stays, and all can be asked again", await said("0 of 3 submodules initialized") && cancelled === "broken: Cancelled. Nothing was changed" && modules(join(work, "slow")) === "" && await whyNot(item("broken"), "Initialize all 3") === "" && state(join(work, "slow")) === "", `${cancelled} / ${state(join(work, "slow"))}`);
  silent.closeAllConnections(); silent.close(); server.close();
}

/** Everything is on a server that wants a password (issue #67). A question too many would stop the script. */
async function privateGroup() {
  const pass = `Basic ${Buffer.from("tester:right").toString("base64")}`;
  const server = await startGitServer(work, env, ({ headers }) => headers.authorization === pass), all = libraries(), repo = project(server, all);
  git(work, "clone", "-q", "--bare", repo, join(work, "project.git"));
  const TARGET = "dialog[open] .credential-target", host = new URL(server.url("")).origin;
  const asked = async () => { await wait(`document.querySelector('${TARGET}')`); return text(TARGET); };
  await openRepository(repo);

  await act(LIB, "Initialize all 2");
  const first = await asked(); await key("Escape", "Escape", 27);
  const cancelled = await refusal();
  check("the password is asked for; without it, the next ones do not ask again", first === host && await said("0 of 2 submodules initialized") && cancelled === `${LIB}: Cancelled. Nothing was changed` && await ev(`return document.querySelectorAll('${PANEL} [role=alert]').length`) === 1 && !await has(TARGET) && modules(repo) === "" && settings(repo) === "" && state(repo) === "", `${first} / ${await alerted()} / ${modules(repo)}`);

  await click(button(SIDE, "Add submodule…")); await wait("document.getElementById('submodule-url')");
  await type("submodule-url", server.url("deep.git")); await click(`document.querySelector('${DIALOG} footer [type=submit]')`);
  await asked(); await shot("private-asked"); await key("Escape", "Escape", 27); await wait(`!document.querySelector('${TARGET}')`);
  const kept = await refusal(DIALOG);
  check("above the dialog of an addition, Escape only answers the question", kept === "Cancelled. Nothing was changed" && await focusOn("submodule-url") && !existsSync(join(repo, "deep")) && modules(repo) === "" && state(repo) === "", kept);
  await escape();

  await click("document.querySelector('.tab-new')"); await click(button("body", "Clone")); await wait("document.getElementById('clone-source')");
  await type("clone-source", server.url("project.git")); await type("clone-parent", work); await type("clone-folder", "whole");
  await click("document.querySelector('#clone-dialog [type=submit]')"); await asked();
  for (const value of ["tester", "right"]) { await cdp("Input.insertText", { text: value }); await key("Enter", "Enter", 13, { text: "\r" }); }
  const whole = join(work, "whole");
  check("a clone asks once, for itself and all its submodules", await opened("whole") && await said("2 submodules initialized") && content(whole, `${LIB}/deep/deep.txt`) === "deep\n" && content(whole, "tool/tool.txt") === "two\n" && !await has(PANEL), `${await text(".activity")} / ${await alerted()}`);

  const next = commit(all.tool.repo, "Third", { "tool.txt": "three\n" }); all.tool.push();
  git(whole, "update-index", "--cacheinfo", `160000,${next},tool`); git(whole, "commit", "-q", "-m", "Record the third"); await gainFocus();
  await lists(`${LIB},tool other commit`); await act("tool", "Update");
  check("nor does an update that has to fetch", await said("Submodule tool updated") && content(whole, "tool/tool.txt") === "three\n" && state(whole) === "", `${await alerted()} / ${state(whole)}`);
  server.close();
}

/** What 50 submodules cost to list, when they are here and when they are not. */
async function manyGroup() {
  const { repo: tool, bare } = library("tool", { "tool.txt": "one\n" });
  const repo = create("many", { "f.txt": "base\n" }), paths = Array.from({ length: 50 }, (_, number) => `libs/lib-${String(number).padStart(2, "0")}`);
  const cost = async (count = paths.length) => {
    const calls = ipc.length, started = Date.now();
    await openRepository(repo); await wait(`document.querySelectorAll('${SIDE} .reference-item').length===${count}&&document.querySelector('${SIDE}').children.length>2`);
    const [list, open] = ["list_submodules", "open_repository"].map((name) => ipc.slice(calls).find((call) => call.name === name)).map(({ start, end }) => end - start);
    return { list, text: `opened in ${Date.now() - started} ms, of which open_repository ${open} ms; list_submodules ${list} ms` };
  };
  await cost(0); const none = await cost(0); // the first opening also warms the machine up
  check("no submodule", none.list < 200, none.text);
  record(repo, paths.map((path) => [path, "https://example.invalid/tool.git", head(tool)]));
  const absent = await cost();
  check("50 submodules that are not here", absent.list < 3000, absent.text);
  for (const path of paths) git(work, "clone", "-q", "--shared", bare, join(repo, path));
  const here = await cost();
  check("50 submodules that are here", here.list < 3000 && !/not initialized/.test(await items()), here.text);
}

if (process.argv[4] === "states") mkdirSync(env.GIT_TRACE2_EVENT = join(work, "trace"));
await main(fileURLToPath(import.meta.url), { states: statesGroup, inside: insideGroup, change: changeGroup, clone: cloneGroup, private: privateGroup, many: manyGroup });
