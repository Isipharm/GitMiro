// Issue #68, Windows E2E: several repositories in tabs, found again at the next start, and a repository made of a folder, on a
// real Tauri executable and real Git repositories (harness of GM-112). Only the folder picker of Windows is answered in its place.
// Usage: node docs/issue-68/e2e-tabs.mjs <exe> <out-dir> [switch|background|saved|close|order|start|submodule|many|frame]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, app, button, cdp, check, clickOn as click, closed, commit, content, create, env, escape, ev, flat, focusOn, git, head, id, ipc, key, launch, listed, main, openRepository, quit, run, said, shot, sleep, state, subjects, text, type, wait, work, write } from "../gm112/harness.mjs";

const slashed = (path) => path.replaceAll("\\", "/");
const make = (name, files = { "f.txt": "1\n" }) => slashed(create(name, files));
/** The tabs as the bar shows them, the selected one between brackets. */
const TABS = "[...document.querySelectorAll('.tab-bar [role=tab]')].map((tab)=>tab.getAttribute('aria-selected')==='true'?`[${tab.textContent}]`:tab.textContent).join(' ')";
const tabs = () => ev(`return ${TABS}`);
const shows = (expected) => wait(`${TABS}===${JSON.stringify(expected)}`, 15000);
const tab = (name) => `[...document.querySelectorAll('.tab-bar [role=tab]')].find((tab)=>tab.textContent===${JSON.stringify(name)})`;
const title = (name) => wait(`document.querySelector('.repository-heading h1')?.textContent===${JSON.stringify(name)}`);
const recent = (repo) => `[...document.querySelectorAll('.recent-repository')].find((item)=>item.querySelector('span').textContent===${JSON.stringify(repo)})`;
const CTRL = { modifiers: 2 }, ALT = { modifiers: 1 }, SHIFT = { modifiers: 8 };
const control = (letter) => key(letter, `Key${letter.toUpperCase()}`, letter.toUpperCase().charCodeAt(0), CTRL);
const next = () => key("Tab", "Tab", 9, CTRL), previous = () => key("Tab", "Tab", 9, { modifiers: 10 });
/** The commands that the page called since the last call. */
let seen = 0;
const calls = () => { const names = ipc.slice(seen).map((call) => call.name); seen = ipc.length; return names; };
const opens = () => calls().filter((name) => name === "open_repository").length;
/** What the page would answer to a folder picker. */
const answer = (folder) => ev(`window.chosen=${JSON.stringify(folder)}`);

/** The welcome page, with these repositories as the recent ones. */
async function welcome(...repos) {
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(url,options)=>/dialog(%7C|\\|)open$/.test(String(url))?Promise.resolve(new Response(JSON.stringify(window.chosen??null),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})):real(url,options)})()" });
  await ev(`localStorage.setItem('gitmiro.recentRepositories',${JSON.stringify(JSON.stringify(repos))});localStorage.removeItem('gitmiro.tabs')`);
  await cdp("Page.reload"); await sleep(200);
  await wait("document.querySelector('.welcome-panel')");
}
async function pick(repo) { await click(recent(repo)); await title(repo.split("/").pop()); await wait("!/Reading (the )?(branches|remotes|tags)/.test(document.querySelector('.reference-sidebar').innerText)"); }
/** Each repository in its tab, the last one shown. */
async function openAll(...repos) {
  await welcome(...repos);
  for (const [index, repo] of repos.entries()) { if (index) await control("t"); await pick(repo); }
}
const windowTitle = () => execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${app.pid}).MainWindowTitle`], { encoding: "utf8" }).trim();
/** The middle of an element. */
const at = (expression) => ev(`const {left,top,width,height}=${expression}.getBoundingClientRect();return {x:left+width/2,y:top+height/2}`);
const mouse = (type, { x, y }, more = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...more });
async function clickAt(expression, more) { const place = await at(expression); await mouse("mousePressed", place, more); await mouse("mouseReleased", place, more); }
const SCROLLED = "document.querySelector('.commit-history').scrollTop";

async function switchGroup() {
  const one = make("one", { "f.txt": "1\n", "src/a.txt": "a\n" }), two = make("two", { "g.txt": "1\n" });
  for (let i = 0; i < 40; i++) git(two, "commit", "-q", "--allow-empty", "-m", `Commit ${i}`);
  write(one, "f.txt", "one\n"); write(two, "g.txt", "two\n"); write(two, "new.txt", "new\n");
  await welcome(one, two);
  check("it starts with an empty tab, ready to choose", await tabs() === "[New tab]" && await focusOn("recent-filter"), await tabs());
  await pick(one);
  check("a repository opens in it", await shows("[one]") && await title("one"), await tabs());
  await clickAt("document.querySelector('.tab-new')");
  check("another tab opens last, ready to choose", await shows("one [New tab]") && await focusOn("recent-filter"), await tabs());
  await pick(two);
  check("a second repository opens there", await shows("one [two]") && await focusOn("two") && await listed(UNSTAGED) === "Modified g.txt,Added new.txt", `${await tabs()} / ${await listed(UNSTAGED)}`);
  check("the window says which one shows", windowTitle() === "GitMiro - two", windowTitle());

  // What the user leaves in a tab.
  await click(`document.querySelector("[aria-label='Stage new.txt']")`); await said("Staged new.txt");
  await type("commit-message", "Message of two");
  await ev("document.querySelector('.commit-history').scrollTop=600"); await sleep(100);
  const scrolled = await ev(`return ${SCROLLED}`);
  await ev("document.getElementById('commit-message').setSelectionRange(3,7)");
  await clickAt(tab("one"));
  check("the other tab shows its own page", await shows("[one] two") && await title("one") && await listed(UNSTAGED) === "Modified f.txt" && await ev(`return ${id("commit-message")}.value`) === "" && await subjects() === "Base", `${await listed(UNSTAGED)} / ${await subjects()}`);
  check("only one page is in the document", await ev("return document.querySelectorAll('.repository-view').length") === 1);
  await click(`document.querySelector("[aria-label='View diff for f.txt']")`); await wait("document.querySelector('.diff-hunk-action')");
  await shot("switch-one");
  await clickAt(tab("two"));
  check("what was typed, staged, scrolled and focused is still there", await shows("one [two]") && await ev(`const box=${id("commit-message")};return box.value==='Message of two'&&document.activeElement===box&&box.selectionStart===3&&box.selectionEnd===7`)
    && await ev(`return ${SCROLLED}`) === scrolled && scrolled === 600 && await listed(STAGED) === "Added new.txt" && await text(".activity") === "Staged new.txt", `${await ev(`return ${SCROLLED}`)} / ${await text(".activity")} / ${await listed(STAGED)}`);
  await shot("switch-two");

  await previous();
  check("Ctrl+Shift+Tab shows the tab before, with its diff", await shows("[one] two") && await ev("return !!document.querySelector('.file-diff-view')"), await tabs());
  await previous(); check("nothing comes before the first one", await shows("[one] two"), await tabs());
  await next(); check("Ctrl+Tab shows the next one", await shows("one [two]") && !await ev("return !!document.querySelector('.file-diff-view')"), await tabs());
  await next(); check("nothing comes after the last one", await shows("one [two]"), await tabs());
  await key("ArrowLeft", "ArrowLeft", 37, ALT); check("Alt and an arrow do the same", await shows("[one] two"), await tabs());
  await key("ArrowRight", "ArrowRight", 39, ALT); check("both ways", await shows("one [two]"), await tabs());

  // Escape and the other keys of a page are for the one that shows.
  await key("Escape", "Escape", 27); await previous();
  check("Escape did nothing to the diff of the other tab", await shows("[one] two") && await ev("return !!document.querySelector('.file-diff-view')"));
  await key("Escape", "Escape", 27);
  check("it closes the one that shows", await wait("!document.querySelector('.file-diff-view')", 5000));
  await control("b"); // these repositories have no remote to push to
  check("Ctrl+B asks for this repository only", await wait(`document.querySelectorAll('${DIALOG}').length===1`, 5000), String(await ev(`return document.querySelectorAll('${DIALOG}').length`)));
  await next(); await control("w"); await control("t"); await sleep(300);
  check("a dialog keeps the tabs as they are", await tabs() === "[one] two", await tabs());
  await escape();

  // In the bar.
  await ev(`${tab("one")}.focus()`); await key("ArrowRight", "ArrowRight", 39);
  check("an arrow in the bar shows the next tab, and keeps the focus there", await shows("one [two]") && await focusOn("tab-" + (await ev(`return ${tab("two")}.id.slice(4)`))), await ev("return document.activeElement.outerHTML.slice(0,120)"));
  await key("Home", "Home", 36); check("Home shows the first one", await shows("[one] two"));
  await key("End", "End", 35); check("End shows the last one", await shows("one [two]"));
  await key("Tab", "Tab", 9); check("one Tab leaves the tabs", await focusOn("New tab"), await ev("return document.activeElement.outerHTML.slice(0,120)"));

  await ev(`${id("unstaged-search")}?.focus()`); await click("document.querySelector('.file-view')");
  await wait("document.querySelector('.file-view').getAttribute('aria-label')==='Show as a list'"); await previous(); await shows("[one] two");
  check("files as a tree in a tab are so in the others", await wait("document.querySelector('.file-view').getAttribute('aria-label')==='Show as a list'", 5000));
  // One tab for each repository.
  await control("t"); await shows("one two [New tab]"); await click(recent(two));
  check("a repository that has a tab shows there", await shows("one [two]") && await ev(`return ${id("commit-message")}.value`) === "Message of two", await tabs());
}

async function backgroundGroup() {
  const one = make("one", { "f.txt": "1\n" }), two = make("two", { "g.txt": "1\n" });
  await openAll(one, two);
  await sleep(1500); calls();
  write(one, "f.txt", "changed\n"); git(one, "branch", "elsewhere"); await sleep(2500);
  const meanwhile = calls();
  check("a repository that does not show is not read again", !meanwhile.length, meanwhile.join());
  await clickAt(tab("one"));
  check("its changes are there once it shows", await wait(`document.querySelector(${JSON.stringify(`${UNSTAGED} li`)})`, 10000) && await listed(UNSTAGED) === "Modified f.txt" && await wait("[...document.querySelectorAll('.reference-name')].some((name)=>name.textContent==='elsewhere')", 10000), await listed(UNSTAGED));

  // A commit that takes time.
  const hook = join(one, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\nwhile [ ! -e ../go ]; do sleep 0.2; done\n");
  await click(`document.querySelector("[aria-label='Stage f.txt']")`); await said("Staged f.txt"); await type("commit-message", "Slow");
  await click(button(".commit-composer", "Commit")); await wait("document.querySelector('.activity').innerText==='Committing…'");
  await clickAt(tab("two")); await shows("one [two]");
  check("another tab can be used while it runs, with its own line", !/Committing/.test(await text(".activity")) && await ev(`return !${id("commit-message")}.disabled`), await text(".activity"));
  write(two, "new.txt", "new\n"); await wait(`document.querySelector("[aria-label='Stage new.txt']")`);
  await click(`document.querySelector("[aria-label='Stage new.txt']")`);
  check("an action runs there meanwhile", await said("Staged new.txt") && state(two) === "A  new.txt", state(two));
  await clickAt(`${tab("one")}.nextElementSibling`);
  check("the tab where it runs does not close: it shows, and says so", await shows("[one] two") && await said("Something is still running here: close this tab once it is done"), await text(".activity"));
  await shot("background-busy");
  await clickAt(tab("two")); await shows("one [two]"); await type("commit-message", "Mine"); writeFileSync(join(work, "go"), "");
  for (const end = Date.now() + 20000; git(one, "log", "-1", "--format=%s") !== "Slow" && Date.now() < end;) await sleep(100);
  await sleep(700);
  check("its end changes nothing here", await ev(`return document.activeElement===${id("commit-message")}`) && await text(".activity") === "Staged new.txt" && await subjects() === "Base", `${await text(".activity")} / ${await subjects()}`);
  await clickAt(tab("one"));
  check("and is there once the tab shows", await shows("[one] two") && await wait("document.querySelector('.commit-list .commit-subject')?.textContent==='Slow'") && await said(`Committed ${head(one).slice(0, 7)} on main`) && await ev(`return ${id("commit-message")}.value`) === "", `${await text(".activity")} / ${await subjects()}`);
}

async function savedGroup() {
  const one = make("one"), two = make("two"), three = make("three");
  await openAll(one, two, three); await control("t"); await shows("one two three [New tab]");
  await clickAt(tab("two")); await shows("one [two] three New tab");
  await sleep(500); await quit(); calls(); await launch();
  check("the tabs are found again, without the empty one", await shows("one [two] three") && await title("two"), await tabs());
  check("only the one that shows opens its repository", opens() === 1 && await focusOn("two"), await ev("return document.activeElement.outerHTML.slice(0,120)"));
  check("the start says nothing over the page", await text(".activity") === "", await text(".activity"));
  await clickAt(tab("three"));
  check("another one opens when it shows", await title("three") && opens() === 1);
  await clickAt(tab("two")); await sleep(300);
  check("once", await title("two") && opens() === 0);
  await quit(); await launch(); await title("two"); await ev(`${tab("two")}.focus()`); await key("ArrowLeft", "ArrowLeft", 37); await title("one"); await sleep(300);
  check("a tab that opens while the user goes through them leaves the focus in the bar", await shows("[one] two three") && await focusOn(await ev(`return ${tab("one")}.id`)), await ev("return document.activeElement.outerHTML.slice(0,120)"));

  // A repository that is gone, and settings that cannot be read.
  await clickAt(tab("one")); await title("one"); await sleep(500); await quit();
  rmSync(one, { recursive: true, force: true, maxRetries: 40 }); writeFileSync(join(env.GITMIRO_DATA_DIR, "settings.json"), "{ nonsense"); await launch();
  check("a repository that is gone keeps its tab, which says so", await shows("[one] two three") && await wait("document.querySelector('.welcome-panel [role=alert]')") && (await alerted()).length > 0, await alerted());
  check("what the settings have to say is not lost", /settings/i.test(await text(".activity")), await text(".activity"));
  await shot("saved-gone");
  await clickAt(tab("two")); await title("two"); await ev(`${tab("two")}.focus()`); await key("ArrowLeft", "ArrowLeft", 37); await shows("[one] two three"); await sleep(500);
  check("the focus stays in the bar then too", await focusOn(await ev(`return ${tab("one")}.id`)), await ev("return document.activeElement.outerHTML.slice(0,120)"));
  await clickAt(tab("two")); make("one"); await clickAt(tab("one"));
  check("it is tried again each time it shows", await title("one") && await shows("[one] two three"), await alerted());
  await quit(); rmSync(one, { recursive: true, force: true, maxRetries: 40 }); await launch();
  const four = make("four"); await ev(`localStorage.setItem('gitmiro.recentRepositories',${JSON.stringify(JSON.stringify([four]))})`);
  await cdp("Page.reload"); await sleep(300); await shows("[one] two three"); await click(recent(four));
  check("another repository can take its place", await shows("[four] two three") && await title("four"), await tabs());

  // The command line.
  await quit(); mkdirSync(join(four, "sub")); await launch([two]);
  check("a folder given on the command line shows in the tab it has", await shows("four [two] three") && await title("two"), await tabs());
  await cdp("Page.reload"); await sleep(300); await clickAt(tab("four")); await title("four"); await cdp("Page.reload"); await sleep(300);
  check("only at the start", await shows("[four] two three"), await tabs());
  const five = make("five"); await quit(); await launch([join("five", ".git")], work);
  check("another one opens in the last tab, even from its .git folder", await shows("four two three [five]") && await title("five"), await tabs());
  await quit(); await launch([join(four, "sub")]);
  check("a folder inside a repository shows its tab, and no other", await shows("[four] two three five") && await title("four"), await tabs());
  await quit(); await launch(["--nonsense"]);
  check("anything else is ignored", await shows("[four] two three five") && await title("four"), await tabs());
}

async function closeGroup() {
  const repos = ["one", "two", "three", "four", "five"].map((name) => make(name));
  await openAll(...repos); await shows("one two three four [five]");
  await clickAt(`${tab("two")}.nextElementSibling`);
  check("the cross of another tab closes it", await shows("one three four [five]"), await tabs());
  await clickAt(tab("one"), { button: "middle", buttons: 4 });
  check("so does the middle button", await shows("three four [five]"), await tabs());
  await clickAt(tab("four")); await shows("three [four] five"); await control("w");
  check("Ctrl+W closes the one that shows, and the one before takes its place", await shows("[three] five") && await title("three"), await tabs());
  await ev(`${tab("three")}.focus()`); await key("Delete", "Delete", 46);
  check("Delete closes a tab from the bar, where the focus stays", await shows("[five]") && await title("five") && await focusOn(await ev(`return ${tab("five")}.id`)), await ev("return document.activeElement.outerHTML.slice(0,120)"));
  const asked = await ev(`return window.__TAURI_INTERNALS__.invoke('refresh_repository_status',{path:${JSON.stringify(repos[1])}}).then(()=>'done',String)`);
  check("nothing acts on a repository that is closed", asked === "This repository is not open; open it again", asked);

  await type("commit-message", "Typed just before"); await control("w");
  check("the last one leaves an empty tab", await shows("[New tab]") && await wait("document.querySelector('.welcome-panel')"), await tabs());
  await pick(repos[4]);
  check("a message typed just before is kept", await ev(`return ${id("commit-message")}.value`) === "Typed just before", await ev(`return ${id("commit-message")}.value`));
  await control("t"); await shows("five [New tab]"); await control("w");
  check("an empty tab closes too", await shows("[five]") && await title("five"), await tabs());

  // What is held down, and a window that is loaded again.
  await welcome(...repos.slice(0, 3)); for (const [index, repo] of repos.slice(0, 3).entries()) { if (index) await control("t"); await pick(repo); }
  const prevented = await ev("return ['w','t'].map((key)=>!document.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:true,repeat:true,cancelable:true}))).join()");
  await ev(`${tab("three")}.focus()`); await key("Delete", "Delete", 46, { autoRepeat: true }); await sleep(300);
  check("a key held down closes no other tab, nor the window", prevented === "true,true" && await tabs() === "one two [three]", `${prevented} / ${await tabs()}`);
  await cdp("Page.reload"); await sleep(300); await title("three"); await clickAt(`${tab("one")}.nextElementSibling`); await shows("two [three]");
  const still = await ev(`return window.__TAURI_INTERNALS__.invoke('refresh_repository_status',{path:${JSON.stringify(repos[0])}}).then(()=>'done',String)`);
  check("loaded again, a tab that did not show yet closes its repository", still === "This repository is not open; open it again", still);
}

async function orderGroup() {
  const repos = ["one", "two", "three", "four"].map((name) => make(name));
  for (let i = 0; i < 40; i++) git(repos[0], "commit", "-q", "--allow-empty", "-m", `Commit ${i}`);
  await openAll(...repos);
  await clickAt(tab("one")); await shows("[one] two three four"); await type("commit-message", "Kept");
  await ev("document.querySelector('.commit-history').scrollTop=500"); await sleep(100);
  const from = await at(tab("one")), to = await at(tab("three"));
  await mouse("mousePressed", from); await mouse("mouseMoved", { ...from, x: from.x + 3 });
  check("a press that hardly moves is no drag", await tabs() === "[one] two three four");
  for (let step = 1; step <= 10; step++) await mouse("mouseMoved", { y: from.y, x: from.x + (to.x + 20 - from.x) * step / 10 });
  check("a tab follows the pointer", await shows("two three [one] four"), await tabs());
  await shot("order-drag");
  await mouse("mouseReleased", { ...to, x: to.x + 20 });
  check("its page did not move", await ev(`return ${SCROLLED}===500&&document.activeElement===${id("commit-message")}&&${id("commit-message")}.value==='Kept'`), String(await ev(`return ${SCROLLED}`)));
  await mouse("mouseMoved", from, { buttons: 0, button: "none" }); await sleep(100);
  check("it stays there once released", await tabs() === "two three [one] four", await tabs());
  const other = await at(tab("four"));
  await mouse("mousePressed", other); for (let step = 1; step <= 10; step++) await mouse("mouseMoved", { y: other.y, x: other.x - (other.x - from.x + 60) * step / 10 });
  await mouse("mouseReleased", { ...from, x: from.x - 60 });
  check("dragging another tab shows it", await shows("[four] two three one") && await title("four"), await tabs());
  await ev(`${tab("four")}.focus()`); await key("ArrowRight", "ArrowRight", 39, SHIFT);
  check("Shift and an arrow move it from the keyboard", await shows("two [four] three one") && await focusOn(await ev(`return ${tab("four")}.id`)), await tabs());
  await sleep(300); await cdp("Page.reload"); await sleep(300);
  check("the order is found again", await shows("two [four] three one"), await tabs());
}

async function startGroup() {
  const kept = make("kept"), folder = join(work, "new é"), before = head(kept);
  mkdirSync(folder); write(folder, "f.txt", "1\n");
  await welcome(kept);
  await shot("start-welcome");
  await answer(null); await click(button(".welcome-panel", "Start a local repository")); await sleep(300);
  check("a picker that is closed changes nothing", await ev("return !!document.querySelector('.welcome-panel')&&!document.querySelector('[role=alert]')") && await focusOn("Start a local repository"), await ev("return document.activeElement.outerHTML.slice(0,120)"));
  await answer(folder); await click(button(".welcome-panel", "Start a local repository"));
  check("a folder becomes a repository, which opens", await title("new é") && await shows("[new é]") && git(folder, "symbolic-ref", "HEAD") === "refs/heads/main" && await listed(UNSTAGED) === "Added f.txt" && /No commits yet/.test(await text(".history-panel")), `${await tabs()} / ${await listed(UNSTAGED)}`);
  await click(`document.querySelector("[aria-label='Stage f.txt']")`); await said("Staged f.txt"); await type("commit-message", "First"); await click(button(".commit-composer", "Commit"));
  check("its first commit can be made", await wait("document.querySelector('.commit-list .commit-subject')?.textContent==='First'") && git(folder, "log", "--format=%s") === "First", await alerted());
  await control("t"); await answer(kept); await click(button(".welcome-panel", "Start a local repository"));
  check("one that is there already opens as it is", await title("kept") && head(kept) === before && state(kept) === "", state(kept));
  await control("t"); await answer(join(work, "nowhere")); await click(button(".welcome-panel", "Start a local repository"));
  check("a folder that is not there is refused", await wait("document.querySelector('.welcome-panel [role=alert]')", 10000) && await alerted() === "Choose a folder that exists", await alerted());
  await answer(kept); await click(button(".welcome-panel", "Open repository"));
  check("the picker also opens a repository", await shows("new é [kept]"), await tabs());
}

async function submoduleGroup() {
  const lib = make("lib"), repo = make("project");
  run(repo, ["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "libs/lib"]); git(repo, "commit", "-q", "-m", "Add lib");
  await openRepository(repo);
  await click("document.querySelector('#submodules .reference-item')"); await click(button("#submodules", "Open"));
  check("a submodule opens in a tab of its own", await shows("project [lib]") && await title("lib"), await tabs());
  await shot("submodule");
  write(`${repo}/libs/lib`, "f.txt", "2\n"); await wait(`document.querySelector("[aria-label='Stage f.txt']")`); await click(`document.querySelector("[aria-label='Stage f.txt']")`); await said("Staged f.txt");
  await type("commit-message", "Inside"); await click(button(".commit-composer", "Commit")); await wait("document.querySelector('.commit-list .commit-subject')?.textContent==='Inside'");
  await clickAt(tab("project"));
  check("the project shows what changed there", await shows("[project] lib") && await wait(`document.querySelector(${JSON.stringify(`${UNSTAGED} li`)})`, 15000) && await listed(UNSTAGED) === "Modified libs/lib", await listed(UNSTAGED));
  await click(`document.querySelector("[aria-label='View diff for libs/lib']")`); await click(button(".file-diff-heading", "Open submodule"));
  check("its diff leads to the same tab", await shows("project [lib]") && await title("lib"), await tabs());

  // Its deletion, while it is open.
  git(`${repo}/libs/lib`, "push", "-q", "origin", "HEAD:refs/heads/other");
  await clickAt(tab("project")); await click(button("#submodules .branch-details", "Delete…"));
  const erase = `${DIALOG} footer [type=submit]:not(:disabled)`;
  await wait(`document.querySelector('${erase}')`); await click(`document.querySelector('${erase}')`); await wait(`document.querySelector('${DIALOG} [role=alert]')`);
  check("a submodule that is open is not deleted", await text(`${DIALOG} [role=alert]`) === `${repo}/libs/lib is open in a tab: close it first. Nothing was changed` && content(repo, "libs/lib/f.txt") === "2\n", await alerted());
  await escape(); await closed(); await clickAt(`${tab("lib")}.nextElementSibling`); await shows("[project]");
  await click(button("#submodules .branch-details", "Delete…")); await wait(`document.querySelector('${erase}')`); await click(`document.querySelector('${erase}')`);
  check("it is once its tab is closed", await said("Submodule libs/lib deleted") && /D {2}libs\/lib/.test(state(repo)), `${await alerted()} / ${state(repo)}`);
}

async function manyGroup() {
  const big = make("big"), other = make("other"), names = Array.from({ length: 30 }, (_, index) => `repository-${index}`);
  let input = "";
  for (let i = 0; i < 6000; i++) input += `commit refs/heads/main\ncommitter a <a@example.invalid> ${1700000000 + i} +0000\ndata 8\nmessage\n\n`;
  for (const repo of [big, other]) execFileSync("git", ["-C", repo, "fast-import", "--quiet", "--force"], { input, env });
  await openAll(big, other);
  const rows = "document.querySelectorAll('.commit-list li').length";
  for (const repo of ["big", "other"]) {
    await clickAt(tab(repo)); await title(repo);
    while (await ev(`return ${rows}`) < 3000) { const before = await ev(`return ${rows}`); await click("document.querySelector('.load-more')"); await wait(`${rows}>${before}`); }
  }
  const times = [];
  for (let i = 0; i < 10; i++) times.push(await ev(`const start=performance.now();${tab(i % 2 ? "other" : "big")}.click();await new Promise((done)=>requestAnimationFrame(()=>setTimeout(done)));return Math.round(performance.now()-start)`));
  times.sort((a, b) => a - b);
  check("a tab with 3,000 commits listed shows at once", times[5] < 500, `${await ev(`return ${rows}`)} commits, median ${times[5]} ms, worst ${times[9]} ms`);

  await ev(`localStorage.setItem('gitmiro.tabs',${JSON.stringify(JSON.stringify({ paths: [other, ...names.map((name) => `${slashed(work)}/${name}`)], selected: 25 }))})`);
  await cdp("Page.reload"); await sleep(300); await wait("document.querySelector('.welcome-panel [role=alert]')");
  const inSight = (name) => ev(`const bar=document.querySelector('.tab-bar').getBoundingClientRect(),tab=${tab(name)}.parentElement.getBoundingClientRect();return tab.left>=bar.left-1&&tab.right<=bar.right+1`);
  check("among many tabs, the one that shows is in sight", await inSight("repository-24"), await tabs());
  check("the buttons of the window stay there, with something to move it by", await ev("const box=(name)=>document.querySelector(name).getBoundingClientRect();return box('.tab-new').right<=box('.window-buttons').left-20&&box('.window-buttons').right<=innerWidth"));
  await shot("many");
  for (let i = 0; i < 30; i++) await previous();
  check("the first one comes into sight", await title("other") && await inSight("other"), await tabs());
  const place = await at("document.querySelector('.tab-bar')");
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...place, deltaX: 0, deltaY: 400 }); await sleep(300);
  check("the wheel scrolls the tabs", await ev("return document.querySelector('.tab-bar').scrollLeft") > 0 && await tabs().then((shown) => shown.startsWith("[other]")));
}

/** What is the window's, whatever its page does (issue #108): the settings, the messages and the buttons. */
async function frameGroup() {
  const one = make("one"), two = make("two"), SETTINGS = "document.getElementById('open-settings')", DIALOG_OPEN = "document.querySelector('.settings-dialog')?.open===true";
  await welcome(one, two);
  // The answer of the commands `window.held` waits for `window.goOn()`; `window.changed` can change it.
  await ev("const real=window.fetch;window.fetch=async(url,options)=>{const answer=await real(url,options);if(!/open_repository$/.test(String(url)))return answer;if(window.held)await new Promise((go)=>{window.goOn=go});if(!window.changed)return answer;const body=await answer.json();window.changed(body);return new Response(JSON.stringify(body),{headers:answer.headers})}");
  await ev("window.held=true"); await click(recent(one)); await wait("window.goOn"); await click(SETTINGS); await wait("document.getElementById('theme-mode')");
  await ev("const box=document.getElementById('theme-mode');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(box,'light');box.dispatchEvent(new Event('change',{bubbles:true}));window.held=false;window.goOn()");
  check("the settings stay open, with what is chosen, when the repository behind them opens", await title("one") && await ev(`return ${DIALOG_OPEN}&&document.getElementById('theme-mode').value==='light'&&document.documentElement.dataset.theme==='light'`));
  await escape();
  check("then the focus is on the button of the page that came, and the colors are back", await focusOn("open-settings") && await ev("return document.documentElement.dataset.theme") !== "light");

  await cdp("Emulation.setDeviceMetricsOverride", { width: 400, height: 280, deviceScaleFactor: 2, mobile: false }); await sleep(200);
  await key("F5", "F5", 116);
  check("in a small window a message is read whole, over neither the bar nor the edges", await said("Repository read again") && await ev("const box=document.querySelector('.activity span'),{left,top,right,bottom}=box.getBoundingClientRect();return getComputedStyle(box).clipPath==='none'&&left>=0&&top>=0&&right<=innerWidth&&bottom<=document.querySelector('.bottom-bar').getBoundingClientRect().top&&box.scrollWidth<=box.clientWidth&&box.scrollHeight<=box.clientHeight"));
  check("the bar keeps its other buttons whole: the author gives way", await ev("const bar=document.querySelector('.bottom-bar');return bar.scrollWidth<=bar.clientWidth&&[...bar.querySelectorAll('button')].slice(1).every((button)=>button.scrollWidth<=button.clientWidth)"));
  await shot("bottom-bar-narrow"); await cdp("Emulation.clearDeviceMetricsOverride");

  await control("t"); await ev("window.changed=(opened)=>{opened.status.staged=null}"); await click(recent(two));
  check("a page that cannot be drawn says so", await wait("document.querySelector('.welcome-panel h1')?.textContent==='GitMiro cannot show this tab'"));
  await shot("broken"); await ev("window.changed=null");
  check("and leaves the tabs and the buttons of the window", await shows("one [two]") && await ev("return document.querySelectorAll('.window-buttons button').length") === 3);
  await control("w");
  check("its tab closes, and the other one goes on", await shows("[one]") && await title("one"));
  await control("t"); await pick(two);
  check("its repository opens again", await shows("one [two]") && await alerted() === "", await alerted());
}

await main(fileURLToPath(import.meta.url), { switch: switchGroup, background: backgroundGroup, saved: savedGroup, close: closeGroup, order: orderGroup, start: startGroup, submodule: submoduleGroup, many: manyGroup, frame: frameGroup });
