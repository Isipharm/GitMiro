// Issue #73, Windows E2E: the context menus, the toolbar, the side panel, the shortcuts and the bottom bar with its windows, on a
// real Tauri executable and real Git repositories (harness of GM-112). Clicks and keys are real events inside the page, except on a text field: its menu is the one of the WebView,
// which would open on the screen. The clipboard is the user's: only the text given to it is checked.
// Usage: node docs/issue-73/e2e-actions.mjs <exe> <out-dir> [branches|commits|others|files|versions|toolbar|panel|shortcuts|author|actions]
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, box, branch, button, cdp, check, clickOn as click, closed, commit, content, create, escape, ev, flat, gainFocus, git, gitConfig, has, head, ipc, key, listed, main, openRepository, run, said, shot, sleep, state, text, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

const MENU = ".context-menu [role=menu]", SIDE = ".reference-sidebar";
const item = (label) => `[...document.querySelectorAll('${MENU} button')].find((e)=>e.textContent===${JSON.stringify(label)})`;
/** The open menu: "|" between its groups, "!" before an entry in red, "×" before one that cannot be chosen. */
const menu = () => ev(`return [...document.querySelector('${MENU}')?.children??[]].map((e)=>e.matches('hr')?'|':(e.matches('.context-menu-danger')?'!':'')+(e.getAttribute('aria-disabled')==='true'?'×':'')+e.textContent).join(', ').replaceAll(', |, ',' | ')`);
const offers = async (name, expected) => { const found = await menu(); check(name, found === expected, found === expected ? "" : found); };
async function mouse(expression, button = "right", { x = 0.5, y = 0.5 } = {}) {
  await wait(expression);
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width*${x},y:r.top+r.height*${y}}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button, clickCount: 1 });
}
async function openMenu(expression, place) { await mouse(expression, "right", place); await wait(`document.querySelector('${MENU}')`, 5000); }
async function choose(label) { await wait(item(label), 5000); await ev(`${item(label)}.click()`); }
const gone = () => wait(`!document.querySelector('${MENU}')`, 5000);
const row = (id) => `document.querySelector('#history-commit-${id} button')`;
const chip = (name) => `[...document.querySelectorAll('.ref-chip')].find((e)=>e.textContent===${JSON.stringify(name)})`;
const reference = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(`[aria-label='${scope}'] .reference-item`)})].find((e)=>e.querySelector('.reference-name').textContent===${JSON.stringify(name)})`;
const focused = (expression) => wait(`document.activeElement===${expression}`, 3000);
const heading = async () => { await wait(`document.querySelector('${DIALOG} h2')`, 15000); return text(`${DIALOG} h2`); };
const fakeClipboard = () => ev("window.copied=[];navigator.clipboard.writeText=async(value)=>{window.copied.push(value)}");
const copied = () => ev("return window.copied.join('\\n---\\n')");
const file = (list, path) => `document.querySelector(${JSON.stringify(`${list} [aria-label=${JSON.stringify(`View diff for ${path}`)}]`)})`;

async function branches() {
  const { repo, push, bare } = withRemote({ "f.txt": "1\n" });
  git(repo, "branch", "topic"); git(repo, "branch", "other");
  push("Theirs", { "theirs.txt": "1\n" }, "feature/x"); git(repo, "fetch", "-q");
  commit(repo, "Ahead", { "f.txt": "2\n" });
  await openRepository(repo);
  await fakeClipboard();
  const kept = (selector) => ev(`const e=document.querySelector(${JSON.stringify(selector)});const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});e.dispatchEvent(event);return !event.defaultPrevented`);
  const webview = [];
  for (const selector of [".titlebar", "h1", ".commit-history-heading", ".commit-graph", ".status-heading", "#commit-message"]) webview.push(await kept(selector));
  check("the menu of the WebView only shows on a text field", webview.join() === "false,false,false,false,false,true", webview.join());
  if (webview.slice(0, 5).some(Boolean)) return; // a real right click would open it on the screen
  await key("Escape", "Escape", 27); await gone(); // the graph is in the row of its commit, which has a menu

  const topic = reference("Local branches", "topic");
  await openMenu(topic);
  await offers("a right click on a branch: what applies to it", "Switch to…, New branch from here…, Merge into current…, Rebase current onto it… | Rename…, Set upstream… | !Delete… | Copy branch name");
  check("the first entry has the focus", await focused(item("Switch to…")));
  check("the row is not selected by it", await ev(`return ${topic}.getAttribute('aria-pressed')`) === "false");
  await shot("menu-branch");
  await key("End", "End", 35);
  check("End goes to the last entry, the arrow to the first one again", await focused(item("Copy branch name")) && await key("ArrowDown", "ArrowDown", 40) === undefined && await focused(item("Switch to…")));
  await key("ArrowUp", "ArrowUp", 38);
  check("and back", await focused(item("Copy branch name")));
  await key("Escape", "Escape", 27);
  check("Escape only closes the menu: the focus is on its row", await gone() && await focused(topic));

  await openMenu(topic); await choose("Copy branch name");
  check("the name is copied, and the page says so", await said('"topic" copied to clipboard') && await copied() === "topic" && await gone(), await copied());
  await openMenu(topic); await choose("Switch to…");
  check("an entry opens the dialog of the button", await heading() === "Switch to topic?", await heading());
  await escape();
  check("which gives the focus back to the row", await focused(topic));

  for (const [name, close] of [["a click outside", () => mouse("document.querySelector('h1')", "left")], ["the wheel", async () => {
    const { x, y } = await ev("const r=document.querySelector('.commit-history').getBoundingClientRect();return {x:r.left+r.width/2,y:r.bottom-10}");
    await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: 100 });
  }]]) {
    await openMenu(topic); await close();
    check(`${name} closes the menu`, await gone());
  }
  await openMenu(reference("Local branches", "main"));
  await offers("the current branch is neither switched to, merged nor deleted", "New branch from here… | Rename…, Set upstream…, Remove upstream… | Copy branch name");
  await key("Escape", "Escape", 27); await gone();

  // The keyboard, on the row that has the focus.
  await ev(`${topic}.focus()`);
  for (const [name, events] of [["Shift+F10", [["rawKeyDown", { key: "F10", code: "F10", windowsVirtualKeyCode: 121, modifiers: 8 }], ["keyUp", { key: "F10", code: "F10", windowsVirtualKeyCode: 121 }]]],
    ["the menu key", [["rawKeyDown", { key: "ContextMenu", code: "ContextMenu", windowsVirtualKeyCode: 93 }], ["keyUp", { key: "ContextMenu", code: "ContextMenu", windowsVirtualKeyCode: 93 }]]]]) {
    for (const [type, event] of events) await cdp("Input.dispatchKeyEvent", { type, ...event });
    const place = await wait(`document.querySelector('${MENU}')`, 3000) && await ev(`const menu=document.querySelector('${MENU}').getBoundingClientRect(),row=${topic}.getBoundingClientRect();return (menu.top>=row.top-1&&menu.top<=row.bottom||Math.abs(menu.bottom-innerHeight)<1)&&menu.left>=row.left&&menu.left<=row.right`);
    check(`${name} opens the menu of the row, on it, or as low as the window has room for it`, place && (await menu()).startsWith("Switch to…"), await menu());
    await key("Escape", "Escape", 27); await gone();
  }

  const theirs = reference("Remotes", "origin/feature/x");
  await openMenu(theirs);
  await offers("a remote branch", "Create local branch…, Merge into current…, Rebase current onto it… | Push current to it…, Pull into current… | !Delete remote branch… | Copy branch name");
  await choose("Push current to it…");
  check("the push dialog starts with this branch as its destination", await heading() === "Push branch" && await ev("return document.getElementById('sync-remote').value+' '+document.getElementById('sync-destination').value") === "origin feature/x");
  await escape();
  await openMenu(theirs); await choose("Copy branch name");
  check("the name of a remote branch is copied without its remote", await said('"feature/x" copied to clipboard') && await copied() === "topic\n---\nfeature/x", await copied());
  await openMenu("document.querySelector('.remote-name')");
  await offers("a remote", "Edit…, !Remove… | Fetch…");
  await choose("Edit…");
  check("its dialog", await heading() === "Edit the remote origin", await heading());
  await escape();
  git(repo, "remote", "add", "team/fork", bare); git(repo, "fetch", "-q", "team/fork"); await press("F5");
  await openMenu(reference("Remotes", "team/fork/feature/x")); await choose("Copy branch name");
  check("the name of a remote may hold a slash", await said('"feature/x" copied to clipboard') && (await copied()).split("\n---\n")[2] === "feature/x", await copied());
  check("no error", await alerted() === "", await alerted());
}

async function commits() {
  const { repo } = withRemote({ "f.txt": "1\n" });
  const base = head(repo);
  git(repo, "tag", "v1"); git(repo, "branch", "topic");
  const last = commit(repo, "Second", { "f.txt": "2\n" });
  for (let i = 0; i < 25; i++) commit(repo, `Commit ${i}`, { "g.txt": `${i}\n` });
  const tip = commit(repo, "Tip\n\nBody", { "f.txt": "3\n" });
  await openRepository(repo);
  await fakeClipboard();
  await openMenu(row(tip));
  await offers("the last commit can be amended, when nothing else is to commit", "Show status to amend this commit | Check out…, New branch from here…, New tag… | Revert…, Cherry-pick…, !Reset to it… | Copy hash");
  await shot("menu-commit");
  await choose("Show status to amend this commit");
  check("the message box is ready to amend it", await focused("document.getElementById('commit-message')") && await ev("return document.getElementById('commit-message').value.trim()") === "Tip\n\nBody" && await ev("return document.querySelector('.amend-option input').checked"));
  await click("document.querySelector('.amend-option input')");
  write(repo, "f.txt", "4\n"); await gainFocus(); await wait(file(UNSTAGED, "f.txt"));
  await openMenu(row(tip));
  check("no longer with a change to commit", !(await menu()).includes("amend"), await menu());
  await choose("Copy hash");
  check("the hash is copied", await copied() === tip, await copied());

  // A menu open on a row in sight, near the corner of the window.
  const low = "[...document.querySelectorAll('.commit-list li')].findLast((e)=>e.getBoundingClientRect().bottom<innerHeight).querySelector('button')";
  await openMenu(low, { x: 0.98, y: 0.9 });
  check("the menu stays inside the window", await ev(`const r=document.querySelector('${MENU}').getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.height>150`));
  await shot("menu-corner");
  // It is read again when the window gets the focus: what is open stays.
  const elsewhere = commit(repo, "Elsewhere", { "h.txt": "1\n" });
  await gainFocus();
  check("the page is read again under an open menu, which stays", await wait(row(elsewhere)) && await has(MENU) && await ev(`return document.querySelector('${MENU}').contains(document.activeElement)`));
  await key("Escape", "Escape", 27); await gone();
  await openMenu(row(elsewhere)); const moved = commit(repo, "Moved", { "h.txt": "2\n" }); await gainFocus(); await wait(row(moved));
  await choose("Show status to amend this commit");
  check("a commit that is no longer the last one is not amended", await said("The branch has moved since: this is no longer its last commit") && !await ev("return document.querySelector('.amend-option input').checked"));

  await openMenu(row(last)); await choose("Reset to it…");
  check("another commit: its dialog", /^Reset to /.test(await heading()), await heading());
  await escape();
  await ev(`${row(base)}.scrollIntoView()`);
  await openMenu(row(base));
  await offers("the first commit has no changes of its own to take", "Check out…, New branch from here…, New tag… | Interactive rebase…, ×Revert…, ×Cherry-pick…, !Reset to it… | Copy hash");
  await choose("New tag…");
  check("a new tag starts from it", await heading() === "Create local tag" && await ev(`return [...document.querySelectorAll('${DIALOG} input')].some((e)=>e.value===${JSON.stringify(base)})`));
  await escape();
  await openMenu(chip("topic"));
  check("the name of a branch in the history has the menu of that branch", (await menu()).startsWith("Switch to…, New branch from here…, Merge into current…"), await menu());
  await key("Escape", "Escape", 27); await gone();
  await openMenu(chip("v1"));
  await offers("and that of a tag, the menu of the tag", "Checkout tag…, !Delete… | Copy tag name");
  await choose("Checkout tag…");
  check("its dialog asks before anything", await wait("document.getElementById('tag-checkout-confirm')") && head(repo) === moved);
  await key("Escape", "Escape", 27); await wait("!document.getElementById('tag-checkout-confirm')"); await escape();
  await openMenu(chip("v1")); await choose("Delete…");
  await click(button(DIALOG, "Confirm delete"));
  check("a tag deleted from its menu", await wait(`!${chip("v1")}`) && git(repo, "tag") === "");
  check("no error", await alerted() === "", await alerted());
}

async function others() {
  const repo = create("project", { "f.txt": "1\n" }), library = create("library", { "lib.txt": "1\n" });
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "libs/one"); commit(repo, "Submodule", {});
  for (const name of ["First", "Second"]) { write(repo, "f.txt", `${name}\n`); git(repo, "stash", "push", "-q", "-m", name); }
  await openRepository(repo);
  await fakeClipboard();
  const stash = reference("Stashes", "On main: First");
  await openMenu(stash);
  await offers("a stash", "Apply, Pop, !Delete…");
  await shot("menu-stash");
  await choose("Pop");
  check("popped from its menu", await said("Applied the stash, then deleted it") && content(repo, "f.txt") === "First\n" && run(repo, ["stash", "list"]).stdout.split("\n").length === 2, state(repo));
  const second = git(repo, "rev-parse", "stash@{0}");
  await openMenu(row(second));
  await offers("its row in the history has the same menu", "Apply, Pop, !Delete…");
  await choose("Delete…");
  check("and the same dialog", await heading() === "Delete this stash?");
  await escape();
  await openMenu(reference("Submodules", "libs/one"));
  await offers("a submodule", "Open, Update, Synchronize | !Delete…");
  await choose("Synchronize");
  check("its action runs", await said("Submodule libs/one synchronized"));
  await openMenu(reference("Submodules", "libs/one")); await choose("Open");
  check("opened in its tab", await wait("document.querySelector('.repository-heading h1')?.textContent==='one'"));
  check("no error", await alerted() === "", await alerted());
}

async function files() {
  const repo = create("project", { "src/a.txt": "1\n", "src/b.txt": "1\n", "top é.txt": "1\n" });
  const slashed = git(repo, "rev-parse", "--show-toplevel"), system = slashed.replaceAll("/", "\\");
  write(repo, "src/a.txt", "3\n"); write(repo, "src/b.txt", "3\n"); write(repo, "top é.txt", "3\n"); write(repo, "new.txt", "new\n");
  await openRepository(repo);
  await fakeClipboard();
  const a = file(UNSTAGED, "src/a.txt");
  await openMenu(a);
  await offers("a changed file", "Stage file | !Discard file changes…, Blame file, File history, !Delete file…, Show in file explorer | Copy path, Copy relative path");
  check("its diff is not read by the right click", !await has(".file-diff-view"));
  await shot("menu-file");
  await choose("Copy path"); await openMenu(file(UNSTAGED, "top é.txt")); await choose("Copy relative path");
  check("the whole path as Windows writes it, the relative one as Git does", await copied() === `${system}\\src\\a.txt\n---\ntop é.txt`, await copied());
  await openMenu(file(UNSTAGED, "new.txt"));
  await offers("a new file has no history", "Stage file | !Delete file…, Show in file explorer | Copy path, Copy relative path");
  await choose("Stage file");
  check("staged from its menu", await said("Staged new.txt") && await listed(STAGED) === "Added new.txt", await listed(STAGED));
  await openMenu(file(STAGED, "new.txt"));
  await offers("in the staged list", "Unstage file | !Discard file changes…, Show in file explorer | Copy path, Copy relative path");
  await key("Escape", "Escape", 27); await gone();
  await openMenu(a); await choose("Discard file changes…");
  check("the loss is confirmed first", await heading() === "Discard unstaged changes?" && content(repo, "src/a.txt") === "3\n");
  await escape();
  check("the focus is back on the file", await focused(a));
  await openMenu(a); await choose("Blame file");
  check("its blame", await wait("document.querySelector('.blame-view .blame-block')"));
  await click("document.getElementById('blame-close')");

  // Several files, then a folder.
  await click(a); await wait("document.querySelector('.file-diff-view')");
  await ev(`${file(UNSTAGED, "src/b.txt")}.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))`);
  await wait(`${file(UNSTAGED, "src/b.txt")}.getAttribute('aria-pressed')==='true'`);
  await openMenu(file(UNSTAGED, "src/b.txt"));
  await offers("on a file of a selection: the menu of the selection", "Stage 2 files, !Discard 2 files… | Copy paths, Copy relative paths");
  await choose("Copy relative paths");
  check("a path a line", (await copied()).endsWith("---\nsrc/a.txt\nsrc/b.txt") && await said("2 paths copied to clipboard"), await copied());
  await openMenu(file(UNSTAGED, "top é.txt"));
  check("on another file: its own", (await menu()).startsWith("Stage file"), await menu());
  await key("Escape", "Escape", 27); await gone();
  await click(`document.querySelector("${UNSTAGED} [aria-label='Show as a tree']")`);
  const folder = `document.querySelector("${UNSTAGED} .file-folder[title='src']")`;
  await openMenu(folder);
  await offers("a folder", "Stage changes in the directory, Show in file explorer | !Discard changes…");
  await choose("Discard changes…");
  check("what would be lost in it", await heading() === "Discard unstaged changes?" && flat(await text(`${DIALOG} .discard-files`)) === "Reverted src/a.txt Reverted src/b.txt", flat(await text(`${DIALOG} .discard-files`)));
  await escape();
  await openMenu(folder); await choose("Stage changes in the directory");
  check("staged whole", await said("Staged 2 files of src") && await listed(UNSTAGED) === "Modified top é.txt" || /M top é\.txt/.test(await listed(UNSTAGED)), await listed(UNSTAGED));

  check("no error", await alerted() === "", await alerted());
}

async function versions() {
  const repo = create("project", { "src/a.txt": "1\n", "clash.txt": "1\n" });
  git(repo, "switch", "-q", "-c", "side"); commit(repo, "Side", { "clash.txt": "side\n" });
  git(repo, "switch", "-q", "main"); const tip = commit(repo, "Main", { "clash.txt": "main\n", "src/a.txt": "2\n" });
  await openRepository(repo);
  await click(row(tip)); await wait("document.querySelector('[aria-label=\"Files changed\"] li')");
  await openMenu(file("[aria-label='Files changed']", "src/a.txt"));
  await offers("a file of a commit", "Blame file, File history, Show in file explorer | Copy path, Copy relative path");
  await choose("File history");
  check("its versions", await wait("document.querySelector('.file-history .version-list')"));
  await click("document.getElementById('file-history-close')");
  await escape();

  // A conflict, whose menu is used while the repository is still being read again.
  run(repo, ["merge", "-q", "side"]);
  await gainFocus(); await wait(file(UNSTAGED, "clash.txt"));
  await openMenu(file(UNSTAGED, "clash.txt"));
  await offers("a file in conflict", "Stage resolution | Resolve conflict: keep current…, Resolve conflict: keep incoming… | Blame file, File history, Show in file explorer | Copy path, Copy relative path");
  await choose("Resolve conflict: keep incoming…");
  check("the side is shown and confirmed first", await heading() === "Keep the incoming side?" && await wait("document.querySelector('.conflict-view')") && /<<<<<<</.test(content(repo, "clash.txt")), await heading());
  await click(`document.querySelector('${DIALOG} .button:not([data-cancel])')`);
  check("the incoming side is kept", await wait(`!${file(UNSTAGED, "clash.txt")}`) && content(repo, "clash.txt") === "side\n", content(repo, "clash.txt"));
  check("no error", await alerted() === "", await alerted());
}

const tool = (label) => `[...document.querySelectorAll('.tool > button:first-child')].find((e)=>e.querySelector('.tool-label').textContent===${JSON.stringify(label)})`;
const arrow = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}: other ways"]`)})`;
/** The buttons of the toolbar: what cannot be used now, with its reason. */
const tools = () => ev("return [...document.querySelectorAll('.tool > button:first-child')].map((e)=>e.innerText.replace(/\\s+/g,' ').trim()+(e.disabled?` (${e.title})`:'')).join(', ')");

async function toolbar() {
  const alone = create("alone", { "f.txt": "1\n" });
  await openRepository(alone);
  const none = "(Not available without a remote repository)";
  check("without a remote, the network says why it is off", await tools() === `Fetch ${none}, Pull ${none}, Push ${none}, Prune ${none}`, await tools());
  check("nor do their menus open", await ev(`return ${arrow("Pull")}.disabled&&${arrow("Push")}.disabled`));

  const { repo, push } = withRemote({ "f.txt": "1\n" });
  push("Theirs", { "theirs.txt": "1\n" }); git(repo, "fetch", "-q"); git(repo, "tag", "v1");
  commit(repo, "One", { "a.txt": "1\n" }); commit(repo, "Two", { "a.txt": "2\n" });
  write(repo, "f.txt", "changed\n");
  await openRepository(repo);
  check("with one: every tool, and how many commits are ahead", await wait(`${tool("Push")}?.innerText.replace(/\\s+/g,' ')==='Push 2'`) && await tools() === "Fetch, Pull, Push 2, Prune", await tools());
  await shot("toolbar");
  await click(tool("Fetch")); check("Fetch asks as before", await heading() === "Fetch every remote", await heading()); await escape();
  check("and gives the focus back", await focused(tool("Fetch")));
  await click(tool("Pull"));
  check("Pull", /^Pull origin\/main/.test(await heading()) && await wait(`${box("Pull with merge")}?.checked`), await heading());
  await escape();
  await click(arrow("Pull"));
  await offers("the other way to pull", "Pull with rebase…");
  check("the menu opens under its button", await ev(`const m=document.querySelector('${MENU}').getBoundingClientRect(),b=${arrow("Pull")}.getBoundingClientRect();return m.top>=b.bottom&&m.top<b.bottom+8&&Math.abs(m.left-b.left)<2`));
  await shot("toolbar-menu");
  await choose("Pull with rebase…");
  check("rebase is chosen in the dialog", await wait(`${box("Pull with rebase")}?.checked`));
  await escape();
  check("the focus is back on the arrow", await focused(arrow("Pull")));
  // Between the render that shows what was read and its effects.
  await ev(`new MutationObserver((_, watch)=>{if(!${box("Pull with rebase")}?.checked)return;watch.disconnect();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))}).observe(document.body,{subtree:true,childList:true,attributes:true})`);
  await click(arrow("Pull")); await choose("Pull with rebase…");
  check("also when it closes at the very moment it is ready", await wait(`!document.querySelector('${DIALOG}')`) && await focused(arrow("Pull")), await ev("return document.activeElement.outerHTML.slice(0,80)"));
  await click(arrow("Push"));
  await offers("the other ways to push", "Push including tags…, !Force push…");
  await choose("Push including tags…");
  check("with the tags", await heading() === "Push branch" && await ev(`return ${box("Push the tags too")}.checked`)); await escape();
  await click(arrow("Push")); await choose("Force push…");
  check("forced", await heading() === "Force push with lease"); await escape();

  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  check("at the smallest size of the window the toolbar is one line, with nothing cut", await ev("const bar=document.querySelector('.repository-toolbar'),r=document.querySelector('.toolbar').getBoundingClientRect();return bar.scrollWidth<=bar.clientWidth&&r.right<=document.getElementById('open-settings').getBoundingClientRect().left&&r.height<=40"));
  await shot("toolbar-narrow");
  // At 200 % it has half of this: the icons alone, which keep their names.
  await cdp("Emulation.setDeviceMetricsOverride", { width: 400, height: 280, deviceScaleFactor: 2, mobile: false }); await sleep(200);
  check("in half of it the buttons keep their names, and their place", await tools() === "Fetch, Pull, Push 2, Prune" && await ev("const bar=document.querySelector('.repository-toolbar');return bar.scrollWidth<=bar.clientWidth&&document.querySelector('.tool-label').clientWidth<=1"), await tools());
  await cdp("Emulation.clearDeviceMetricsOverride");
  git(repo, "switch", "-q", "-c", "local"); await press("F5"); await wait("document.querySelector('.reference-item-current .reference-name')?.textContent==='local'");
  await click(arrow("Push"));
  await offers("a branch that was never pushed has nothing to force", "Push including tags…, !×Force push…");
  await key("Escape", "Escape", 27); await gone();
  check("no error", await alerted() === "", await alerted());
}

const title = (label) => `[...document.querySelectorAll('.reference-title')].find((e)=>e.innerText.trim().toLowerCase().startsWith(${JSON.stringify(label.toLowerCase())}))`;
/** The titles of the side panel: "-" before an open section, "+" before a folded one, then how many it holds. */
const sections = () => ev("return [...document.querySelectorAll('.reference-title')].map((e)=>(e.getAttribute('aria-expanded')==='true'?'- ':'+ ')+e.innerText.replace(/\\s+/g,' ').trim().toLowerCase()).join(', ')");
const ORIGIN = "document.querySelector('.remote-name').closest('button')"; // its row, which folds its branches
const names = (scope) => ev(`return [...document.querySelectorAll(${JSON.stringify(`[aria-label='${scope}'] .reference-name`)})].map((e)=>e.textContent).join()`);
const EDGE = { left: "document.querySelector('.pane-edge-left')", right: "document.querySelector('.pane-edge-right')" };
const width = (selector) => ev(`return Math.round(document.querySelector('${selector}').getBoundingClientRect().width)`);
const widths = async () => `${await width(SIDE)} ${await width(".status-column")}`;
async function drag(edge, by) {
  const { x, y } = await ev(`const r=${edge}.getBoundingClientRect();return {x:r.left+2,y:r.top+100}`);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  for (const part of [0.3, 0.7, 1]) await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + by * part, y, button: "left", buttons: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + by, y, button: "left", clickCount: 1 });
  await sleep(100);
}

async function panel() {
  const { repo, push } = withRemote({ "f.txt": "1\n" });
  git(repo, "fetch", "-q", ".", ...["heads/zeta", "heads/Alpha", "heads/feature/one", "heads/feature/two", "tags/v1", "tags/v2"].map((name) => `HEAD:refs/${name}`));
  git(repo, "switch", "-q", "feature/two");
  push("Theirs", { "theirs.txt": "1\n" }, "feature/remote"); push("More", { "theirs.txt": "2\n" }, "fix"); git(repo, "fetch", "-q");
  for (const name of ["Fix of one", "Other"]) { write(repo, "f.txt", `${name}\n`); git(repo, "stash", "push", "-q", "-m", name); }
  await openRepository(repo, { unfold: false });
  await wait("/tags\\s+2/i.test(document.querySelector('.tag-group').innerText)&&/submodules\\s+0/i.test(document.querySelector('#submodules').innerText)");
  check("the sections, with how many they hold; the remotes and the tags start folded", await sections() === "- local branches 5, + remotes 1, + tags 2, - stashes 2, - submodules 0", await sections());
  check("the current branch is first and marked, the others by name", await names("Local branches") === "feature/two,Alpha,feature/one,main,zeta" && await ev("return document.querySelector('.reference-item-current .reference-name').textContent") === "feature/two", await names("Local branches"));
  await shot("panel");
  await click(title("Tags"));
  check("a title unfolds its section, a second click folds it", await names("Tags") === "v1,v2" && await ev(`${title("Tags")}.click()`) === undefined && await wait(`${title("Tags")}.getAttribute('aria-expanded')==='false'`) && await names("Tags") === "");
  await click(title("Remotes"));
  check("the branches of a remote", await names("Remotes") === "origin,origin/HEAD,origin/feature/remote,origin/fix,origin/main", await names("Remotes"));
  await click(ORIGIN);
  check("which fold under it", await wait("!document.querySelector('.remote-branches')") && await names("Remotes") === "origin");
  await click(ORIGIN);

  await ev("document.getElementById('reference-filter').focus()"); await cdp("Input.insertText", { text: "FIX" });
  check("the filter keeps what holds its text, whatever the case; a remote always shows", await wait(`${title("Local branches")}.innerText.endsWith('0')`)
    && await sections() === "- local branches 0, - remotes 1, + tags 0, - stashes 1, - submodules 0" && await names("Remotes") === "origin,origin/fix" && await names("Stashes") === "On feature/two: Fix of one", `${await sections()} / ${await names("Remotes")} / ${await names("Stashes")}`);
  await shot("panel-filter");
  const theirs = commit(repo, "Elsewhere", { "g.txt": "1\n" }); await gainFocus();
  check("it stays when the repository is read again", await wait(row(theirs)) && await ev("return document.getElementById('reference-filter').value") === "FIX" && await names("Remotes") === "origin,origin/fix" && await focused("document.getElementById('reference-filter')"));
  await key("Escape", "Escape", 27);
  check("Escape empties it and leaves the field", await wait("document.getElementById('reference-filter').value===''") && await ev("return document.activeElement!==document.getElementById('reference-filter')") && await names("Local branches") === "feature/two,Alpha,feature/one,main,zeta");

  await ev("document.getElementById('reference-filter').focus()"); await cdp("Input.insertText", { text: "e" });
  check("the count of the remotes is then that of their branches", await wait(`${title("Local branches")}.innerText.endsWith('3')`) && await sections() === "- local branches 3, - remotes 2, + tags 0, - stashes 2, - submodules 0", await sections());
  await key("Escape", "Escape", 27); await wait(`${title("Local branches")}.innerText.endsWith('5')`);

  // A fetch asked for in the toolbar shows even with its section folded.
  await click(title("Remotes")); await click(tool("Fetch")); await click(button(DIALOG, "Fetch"));
  check("what a fetch did shows above a folded section", await wait("document.querySelector('.remotes-group .fetch-panel #fetch-summary')") && (await sections()).includes("+ remotes 1"), await text(".remotes-group"));
  await click(button(".remotes-group .fetch-panel", "Dismiss"));

  check("the panes start as they were", await widths() === "240 330", await widths());
  await drag(EDGE.left, 0);
  check("a click on an edge does not move it", await widths() === "240 330" && !await ev("return localStorage.getItem('gitmiro.paneWidths')"), await widths());
  await drag(EDGE.left, 60); await drag(EDGE.right, -80);
  check("their edges are dragged", await widths() === "300 410", await widths());
  await shot("panes");
  const kept = await widths();
  await drag(EDGE.left, -280); await drag(EDGE.right, -600);
  check("neither too narrow nor over 40 % of the window", await widths() === `150 ${Math.round(await ev("return innerWidth") * 0.4)}`, await widths());
  await ev(`${EDGE.left}.focus()`);
  await key("ArrowRight", "ArrowRight", 39); await key("ArrowRight", "ArrowRight", 39);
  await ev(`${EDGE.right}.focus()`); await key("Home", "Home", 36); await key("ArrowLeft", "ArrowLeft", 37);
  check("the arrows move them as well", await widths() === "182 166" && await ev(`return ${EDGE.right}.getAttribute('aria-valuenow')`) === "166", await widths());
  await openRepository(repo);
  check("the widths are remembered", await widths() === "182 166", `${kept} / ${await widths()}`);
  check("no error", await alerted() === "", await alerted());
}

/** "Ctrl+Shift+S", held for `repeats` more. */
async function press(keys, repeats = 0) {
  const parts = keys.split("+"), name = parts.pop(), vk = name === "F5" ? 116 : name.charCodeAt(0);
  const modifiers = (parts.includes("Alt") ? 1 : 0) + (parts.includes("Ctrl") ? 2 : 0) + (parts.includes("Shift") ? 8 : 0);
  const event = { key: parts.includes("Shift") || name === "F5" ? name : name.toLowerCase(), code: name === "F5" ? name : `Key${name}`, windowsVirtualKeyCode: vk, modifiers };
  for (let at = 0; at <= repeats; at++) await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event, autoRepeat: at > 0 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}
const WEBVIEW = ["F5", "Shift+F5", "Ctrl+R", "Ctrl+Shift+R", "Ctrl+P", "Ctrl+U", "Ctrl+S"];
/** Presses them, and gives those that the page left to the WebView. */
async function left(keys) {
  await ev("window.pressed=[];window.listens??=(document.addEventListener('keydown',(event)=>window.pressed.push(event.defaultPrevented?'':event.key),true),true)");
  for (const each of keys) await press(each);
  await wait(`window.pressed.length===${keys.length}`);
  return ev("return window.pressed.join('')");
}
/** The folder that a picker gives is `window.chosen`: none ever opens on the screen. */
const PICKER = "(()=>{const real=window.fetch;window.fetch=(url,options)=>/dialog(%7C|\\|)open$/.test(String(url))?Promise.resolve(new Response(JSON.stringify(window.chosen??null),{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}})):real(url,options)})()";
const tip = (label) => ev(`return ${tool(label)}.title`);

async function shortcuts() {
  const { repo } = withRemote({ "f.txt": "1\n" });
  const other = create("second", { "f.txt": "1\n" });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: PICKER });
  const stashed = () => git(repo, "stash", "list", "--format=%gs").split("\n").map((name) => name.split(":")[0]).join();
  await openRepository(repo); await wait(`!${tool("Pull")}.disabled`);
  await ev("window.samePage=true");
  check("the tooltip of a button has its shortcut", await tip("Pull") === "Pull current branch (Ctrl+U)" && await tip("Push") === "Push current branch changes (Ctrl+P)");
  write(repo, "f.txt", "2\n"); await press("F5");
  check("F5 reads the repository again", await said("Repository read again") && await listed(UNSTAGED) === "Modified f.txt" && await ev("return window.samePage"), await listed(UNSTAGED));
  write(repo, "g.txt", "2\n"); await press("Ctrl+R");
  check("so does Ctrl+R", await wait(file(UNSTAGED, "g.txt")) && await ev("return window.samePage"));
  const headFile = join(repo, ".git", "HEAD"), ref = readFileSync(headFile);
  writeFileSync(headFile, "none\n"); await press("F5");
  check("a repository that cannot be read is an error, no longer a reading", await wait("/Could not read the repository again/.test(document.querySelector('.repository-view').innerText)") && await said(""), await text(".activity"));
  writeFileSync(headFile, ref); await press("F5");
  check("which goes once it can", await said("Repository read again") && await wait("!document.querySelector('[role=alert]')"), await alerted());

  await ev("document.getElementById('commit-message').focus()"); await cdp("Input.insertText", { text: "Draft" });
  await press("Ctrl+U");
  check("Ctrl+U asks to pull, also from a text field", await wait("document.querySelector('dialog[open] #branch-title')") && /^Pull origin\/main/.test(await heading()), await heading());
  const calls = ipc.length;
  check("with a dialog open they do nothing, and the WebView neither", await left([...WEBVIEW, "Ctrl+B", "Ctrl+O", "Ctrl+Shift+S", "Ctrl+Alt+S"]) === "" && await ev("return document.querySelectorAll('dialog[open]').length") === 1
    && !ipc.slice(calls).some(({ name }) => /stash|(open|read)_repository/.test(name)) && state(repo) !== "", ipc.slice(calls).map(({ name }) => name).join());
  await escape();
  check("the focus and the text are back", await focused("document.getElementById('commit-message')") && await ev("return document.getElementById('commit-message').value") === "Draft");
  await press("Ctrl+P"); check("Ctrl+P asks to push", await heading() === "Push branch", await heading()); await escape();
  await press("Ctrl+B"); check("Ctrl+B asks for a branch", /branch/i.test(await heading()) && await wait("document.getElementById('branch-name')"), await heading()); await escape();
  await press("Ctrl+Alt+S"); check("Ctrl+Alt+S opens the settings", await wait("document.getElementById('theme-mode')")); await escape();
  await press("Ctrl+Shift+P"); await press("Ctrl+Shift+U"); await press("Ctrl+Shift+B"); await sleep(300);
  check("another modifier is another shortcut", !await has(DIALOG));

  await press("Ctrl+S");
  check("Ctrl+S stashes without a message", await said("Stashed all changes") && state(repo) === "" && stashed() === "WIP on main", `${state(repo)} / ${stashed()}`);
  await wait(`!document.querySelector("${UNSTAGED} li")`); const asked = ipc.length; await press("Ctrl+S"); await sleep(300);
  check("with nothing to stash it does nothing", !ipc.slice(asked).some(({ name }) => /stash/.test(name)) && stashed() === "WIP on main");
  write(repo, "f.txt", "3\n"); git(repo, "stash", "push", "-q", "-u", "-m", "Second"); await gainFocus(); await wait(reference("Stashes", "On main: Second"));
  await press("Ctrl+Shift+S", 4);
  check("Ctrl+Shift+S pops the last one, once however long it is held", await said("Applied the stash, then deleted it") && content(repo, "f.txt") === "3\n" && stashed() === "WIP on main", stashed());

  // Another tab: its repository only.
  await press("Ctrl+T"); await wait("document.getElementById('open-repository')");
  check("in an empty tab there is nothing to do them on", await left([...WEBVIEW, "Ctrl+B", "Ctrl+Shift+S"]) === "" && !await has(DIALOG) && await alerted() === "");
  await ev(`window.chosen=${JSON.stringify(other)}`); await press("Ctrl+O");
  check("Ctrl+O opens the folder that is chosen", await wait("document.querySelector('.repository-heading h1')?.textContent==='second'"));
  await wait("document.querySelector('.commit-list .commit-subject')"); write(other, "f.txt", "other\n"); await press("F5"); await wait(file(UNSTAGED, "f.txt"));
  const before = state(repo);
  await press("Ctrl+S");
  check("the shown repository is stashed, not that of the other tab", await wait(`!${file(UNSTAGED, "f.txt")}`) && state(other) === "" && state(repo) === before && before !== "", `${state(other)} / ${state(repo)}`);
  await press("Ctrl+O"); await sleep(300);
  check("Ctrl+O is for an empty tab", await text(".repository-heading h1") === "second");
  check("no error", await alerted() === "", await alerted());
}

const AUTHOR = "document.querySelector('.bottom-bar button')", ACTIONS = "document.querySelector('.bottom-bar [title=\"Additional actions\"]')";
const author = () => text(".bottom-bar button");
const SAVE = button(DIALOG, "Save");
const values = () => ev(`return [...document.querySelectorAll('${DIALOG} input:not([type=checkbox])')].map((e)=>e.value||'('+e.placeholder+')').join(', ')`);
async function commitFromPage(repo, message) {
  await type("commit-message", message); await click(button(".commit-composer", "Commit staged changes"));
  await wait("/^Committed/.test(document.querySelector('.activity').innerText)");
  return git(repo, "log", "-1", "--format=%an <%ae>%n%B");
}

async function author_() {
  const repo = create("project", { "f.txt": "1\n" }), other = create("second", { "f.txt": "1\n" });
  const global = (key) => git(repo, "config", "--global", "--default", "not set", key), local = (key) => git(repo, "config", "--local", "--default", "not set", key);
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: PICKER });
  await openRepository(repo);
  check("the bar tells who makes the commits", await wait(`/GM-112 <gm112@example.invalid>/.test(${AUTHOR}.innerText)`), await author());
  git(repo, "config", "user.email", "terminal@example.invalid");
  await click(AUTHOR);
  check("the window shows what Git has now, also when it was changed in a terminal", await heading() === "Git identity" && await values() === "GM-112, gm112@example.invalid, (GM-112), terminal@example.invalid", await values());
  await shot("author");
  await type("local-name", 'Zoé "Z" B'); await type("local-email", " ");
  const before = readFileSync(gitConfig, "utf8");
  await click(SAVE);
  check("an empty value goes back to the global one", await closed() && await said("Git identity saved") && local("user.name") === 'Zoé "Z" B' && local("user.email") === "not set" && await author() === 'Zoé "Z" B <gm112@example.invalid>', `${local("user.name")} ${local("user.email")} / ${await author()}`);
  check("the global configuration is left alone, the focus is back on the bar", readFileSync(gitConfig, "utf8") === before && await focused(AUTHOR));
  write(repo, "f.txt", "2\n"); git(repo, "add", "f.txt"); await press("F5"); await wait(file(STAGED, "f.txt"));
  const made = await commitFromPage(repo, "Mine");
  check("the next commit has it", made === 'Zoé "Z" B <gm112@example.invalid>\nMine', made);

  // Another program holds the global configuration.
  writeFileSync(`${gitConfig}.lock`, ""); await click(AUTHOR); await heading(); await type("global-email", "new@example.invalid"); await click(SAVE);
  check("when it cannot be saved the window says why and keeps what is typed", await wait(`/could not lock config file/.test(document.querySelector('${DIALOG} [role=alert]')?.innerText)`) && (await values()).includes("new@example.invalid") && global("user.email") === "gm112@example.invalid", await text(`${DIALOG} [role=alert]`));
  rmSync(`${gitConfig}.lock`);
  await press("Ctrl+B"); await click(SAVE);
  check("then it can be saved again", await closed() && global("user.email") === "new@example.invalid" && await author() === 'Zoé "Z" B <new@example.invalid>', await author());

  // The global one is written, not that of the repository.
  const lock = join(repo, ".git", "config.lock"); writeFileSync(lock, "");
  await click(AUTHOR); await heading(); await type("global-email", "part@example.invalid"); await type("local-name", "Other"); await click(SAVE);
  await wait(`/could not lock config file/.test(document.querySelector('${DIALOG} [role=alert]')?.innerText)`); rmSync(lock); await escape();
  check("what could be saved shows, even when the rest could not", global("user.email") === "part@example.invalid" && await wait(`${AUTHOR}.innerText==='Zoé "Z" B <part@example.invalid>'`, 5000), await author());

  // Another tab, without an identity of its own.
  await press("Ctrl+T"); await wait("document.getElementById('open-repository')"); await ev(`window.chosen=${JSON.stringify(other)}`); await press("Ctrl+O");
  await wait("document.querySelector('.repository-heading h1')?.textContent==='second'");
  await click(AUTHOR); await heading(); await type("global-name", ""); await key("Delete", "Delete", 46); await type("global-email", ""); await key("Delete", "Delete", 46); await click(SAVE);
  check("without a name or an e-mail the bar says so", await closed() && await author() === "Name not set <Email not set>" && global("user.name") === "not set", `${await author()} / ${global("user.name")}`);
  await key("Tab", "Tab", 9, { modifiers: 10 }); await wait("document.querySelector('.repository-heading h1')?.textContent==='project'");
  check("the other tabs follow", await author() === 'Zoé "Z" B <Email not set>', await author());
  check("no error", await alerted() === "", await alerted());
}

const quick = () => ev("return [...document.querySelectorAll('.quick-actions li')].map((e)=>(e.getAttribute('aria-selected')==='true'?'> ':'')+e.innerText).join(', ')");
const down = () => key("ArrowDown", "ArrowDown", 40), up = () => key("ArrowUp", "ArrowUp", 38), enter = () => key("Enter", "Enter", 13, { text: "\r" });

async function quickActions() {
  const repo = create("project", { "f.txt": "1\n" });
  // No window of the file manager opens on the screen.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(url,options)=>/open_repository_folder$/.test(String(url))?(window.opened=options.body,Promise.resolve(new Response('null',{headers:{'Content-Type':'application/json','Tauri-Response':'ok'}}))):real(url,options)})()" });
  await openRepository(repo);
  await click(ACTIONS);
  check("the first action is selected", await quick() === "> Open repository in file manager, Open repository in terminal, Clone new repository, Refresh repository data, Signoff config" && await focused("document.querySelector('.quick-actions input')"), await quick());
  await shot("quick-actions");
  await up(); check("the arrows stop at the ends", (await quick()).startsWith("> Open")); for (let at = 0; at < 5; at++) await down();
  check("at the last one too", (await quick()).endsWith("> Signoff config"), await quick());
  await cdp("Input.insertText", { text: "RE" });
  check("the filter selects the first one it leaves", await quick() === "> Open repository in file manager, Open repository in terminal, Clone new repository, Refresh repository data", await quick());
  await cdp("Input.insertText", { text: "f" }); await enter();
  check("Enter runs it, and does not open them again", await said("Repository read again") && await focused(ACTIONS) && !await has(DIALOG));
  await click(ACTIONS); await cdp("Input.insertText", { text: "xyz" }); await enter();
  check("nothing found, nothing run", await wait("document.querySelector('.quick-actions').innerText.includes('No matching action.')") && await has(".quick-actions"));
  await escape(); check("Escape closes them", await focused(ACTIONS));
  await click(ACTIONS); await enter();
  check("the folder of the repository is opened", await said("Opened the folder of the repository") && JSON.parse(await ev("return typeof window.opened==='string'?window.opened:new TextDecoder().decode(window.opened)")).path === repo.replaceAll("\\", "/"), await ev("return String(window.opened)"));

  await click(ACTIONS); await click("document.querySelector('.quick-actions li:last-child')");
  check("the sign-off, off at first", await heading() === "Edit sign-off" && await values() === "Signed-off-by: %user <%email>" && !await ev(`return ${box("Enable sign-off")}.checked`), await values());
  await shot("sign-off");
  await click(box("Enable sign-off")); await click(SAVE);
  check("it is enabled for the repository", await closed() && await said("Sign-off enabled for this repository") && git(repo, "config", "--file", join(repo, ".git", "gitnuro"), "--list") === "signoff.format=Signed-off-by: %user <%email>\nsignoff.enabled=true" && await focused(ACTIONS));
  write(repo, "f.txt", "2\n"); git(repo, "add", "f.txt"); await press("F5"); await wait(file(STAGED, "f.txt"));
  const signed = "Signed\n\nSigned-off-by: GM-112 <gm112@example.invalid>", made = await commitFromPage(repo, "Signed");
  check("the commits are signed off", made.endsWith(signed), made);
  await click(box_("Amend previous commit")); await wait("document.getElementById('commit-message').value.includes('Signed-off-by')"); await click(button(".commit-composer", "Amend"));
  await wait("/^Amended/.test(document.querySelector('.activity').innerText)");
  check("an amend does not repeat the line", git(repo, "log", "-1", "--format=%B") === signed, git(repo, "log", "-1", "--format=%B"));
  writeFileSync(join(repo, ".git", "gitnuro"), "[signoff\n"); await click(ACTIONS); await click("document.querySelector('.quick-actions li:last-child')");
  check("a file that cannot be read is said", await wait("/The sign-off of the repository cannot be read: .*bad config/.test(document.querySelector('[role=alert]')?.innerText)") && !await has(DIALOG), await alerted());

  await click(ACTIONS); await cdp("Input.insertText", { text: "clone" }); await enter();
  check("another repository is cloned in its own tab", await wait("document.querySelector('dialog[open] #clone-source')") && await ev("return document.querySelectorAll('.tab-bar [role=tab]').length") === 2);
  await escape(); check("no error there", await has(".welcome-panel") && await alerted() === "", await alerted());
}
const box_ = (label) => `[...document.querySelectorAll('.commit-composer label')].find((e)=>e.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;

await main(fileURLToPath(import.meta.url), { branches, commits, others, files, versions, toolbar, panel, shortcuts, author: author_, actions: quickActions });
