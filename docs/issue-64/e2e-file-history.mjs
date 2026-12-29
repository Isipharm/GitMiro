// Issue #64, Windows E2E: the search in the history, the blame of a file and its versions, on a real Tauri executable and
// real Git repositories (harness of GM-112). Clicks and keys are real events inside the page.
// Usage: node docs/issue-64/e2e-file-history.mjs <exe> <out-dir> [search|far|blame|texts|versions]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNSTAGED, branch, button, cdp, check, choose, click, clickOn, commit, content, create, env, ev, flat, focusOn, gainFocus, git, has, ipc, key, main, menu, openMenu, openRepository, run, shot, sleep, text, wait, work, write } from "../gm112/harness.mjs";

// What Git runs, the app's included.
const trace = join(work, "trace.log");
env.GIT_TRACE = trace;
const traced = () => (existsSync(trace) ? readFileSync(trace, "utf8") : "");

const [CTRL, SHIFT] = [2, 8], COMMIT = "[aria-label='Files changed']";
const [ADA, GRACE, ZOLA] = ["Ada Lovelace", "Grace Hopper", "Émile Zola"];
/** A repository made in one Git process, however long its history is. A commit an hour. */
function imported(name, commits) {
  const repo = join(work, name);
  mkdirSync(repo); git(repo, "init", "-q");
  const data = (value) => `data ${Buffer.byteLength(value)}\n${value}\n`;
  execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { env, input: commits.map(({ branch = "main", from, merge, author = GRACE, committer = author, message, files = {}, more = "" }, index) => {
    const who = (role, name) => `${role} ${name} <someone@example.invalid> ${1700000000 + index * 3600} +0000\n`;
    return `commit refs/heads/${branch}\n${who("author", author)}${who("committer", committer)}${data(message)}${from ? `from refs/heads/${from}\n` : ""}${merge ? `merge refs/heads/${merge}\n` : ""}${more}`
      + Object.entries(files).map(([path, value]) => `M 100644 inline ${path}\n${data(value)}`).join("");
  }).join("") });
  git(repo, "reset", "-q", "--hard");
  return repo;
}
const work_ = (count, more = {}) => Array.from({ length: count }, (_, index) => ({ message: `Work ${index + 1}`, ...more }));
const idOf = (repo, subject) => git(repo, "log", "--all", "--format=%H", "-1", "--fixed-strings", `--grep=${subject}`);
const named = (label, scope = "") => `document.querySelector(${JSON.stringify(`${scope} [aria-label=${JSON.stringify(label)}]`)})`;
const row = (id) => `document.getElementById('history-commit-${id}')`;
const inside = (expression, view) => ev(`const v=document.querySelector(${JSON.stringify(view)}).getBoundingClientRect(),r=${expression}?.getBoundingClientRect();return !!r&&r.top>=v.top-1&&r.bottom<=v.bottom+1`);
const shows = (expression) => ev(`return !!${expression}?.checkVisibility()`);
const focused = () => ev("const e=document.activeElement;return e.id||e.getAttribute('aria-label')||e.textContent");
const typed = (value) => cdp("Input.insertText", { text: value });
const enter = (modifiers = 0) => key("Enter", "Enter", 13, { modifiers });
const escape = () => key("Escape", "Escape", 27);
const ctrlF = () => key("f", "KeyF", 70, { modifiers: CTRL });
async function point(expression) {
  return ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
}
/** A mouse inside the page: it goes to a control, then clicks. */
async function hover(expression) { const at = await point(expression); await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }); return at; }
async function mouse(expression) {
  if (!await wait(expression, 20000)) throw Error(`no ${expression}`);
  const at = await hover(expression);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
}
const narrow = (on) => cdp(on ? "Emulation.setDeviceMetricsOverride" : "Emulation.clearDeviceMetricsOverride", on ? { width: 800, height: 560, deviceScaleFactor: 1, mobile: false } : {});

/** The row of a file, whose menu has its blame and its history. */
const fileRow = (path, list) => named(`View diff for ${path}`, list);
const onRow = (path, list) => wait(`document.activeElement===${fileRow(path, list)}`, 3000);
const blameFile = async (path, list) => { await openMenu(fileRow(path, list)); await choose("Blame file"); };
const fileHistory = async (path, list) => { await openMenu(fileRow(path, list)); await choose("File history"); };
const offered = async (path, list) => { await openMenu(fileRow(path, list)); const found = await menu(); await escape(); return found; };

// The search.
const count = () => ev("return document.querySelector('.history-search .status-count')?.textContent");
const counts = async (expected) => { await wait(`document.querySelector('.history-search .status-count')?.textContent===${JSON.stringify(expected)}`, 15000); return await count() === expected; };
/** The results in the list, the one shown with a star. */
const results = () => ev("return [...document.querySelectorAll('.commit-found')].map((e)=>(e.classList.contains('commit-found-shown')?'*':'')+e.querySelector('.commit-subject').textContent).join()");
async function look(value) { await ev("const e=document.getElementById('history-search');e.focus();e.select()"); await typed(value); }

async function searchGroup() {
  const commits = [{ message: "Open the door", author: ADA }, ...work_(24), { message: "Fix the window\n\nThe DOOR was open.", author: ZOLA, committer: ADA }, ...work_(24),
    { branch: "garden", from: "main", message: "Plant a tree" }, { branch: "garden", message: "Water [it] .*" }, { message: "Close the Door", author: ADA }];
  const repo = imported("search", commits);
  const id = (subject) => idOf(repo, subject);
  await openRepository(repo);
  const total = commits.length;
  check("the search is closed at first", !await has("#history-search") && await has("#history-search-open"));
  await mouse(named("Search commits"));
  check("its button opens a field, which takes the focus", await focusOn("Search by message, author name or commit ID") && await count() === "" && await results() === "");
  await shot("search-empty");
  await typed("door");
  check("a word of the message, whatever the case and the line: the first result shows, and which one it is", await counts("1 of 3: Close the Door") && await results() === "*Close the Door,Fix the window,Open the door", `${await count()} / ${await results()}`);
  check("the others are dimmed, no commit is selected", await ev("return document.querySelectorAll('.commit-dimmed').length") === total - 3 && !await has("#commit-back"));
  await enter();
  check("Enter goes to the next one, brings it into view and stays in the field", await counts("2 of 3: Fix the window") && await inside(row(id("Fix the window")), ".commit-history") && await focused() === "history-search", await count());
  await shot("search");
  await enter(); await counts("3 of 3: Open the door"); await enter();
  check("the last one is the last: no going round", await counts("3 of 3: Open the door") && await inside(row(id("Open the door")), ".commit-history") && await ev(`return ${named("Next result")}.getAttribute('aria-disabled')`) === "true");
  await enter(SHIFT);
  check("Shift+Enter goes back", await counts("2 of 3: Fix the window"));
  await mouse(named("Previous result")); await counts("1 of 3: Close the Door"); await mouse(named("Previous result"));
  check("so does the button, which keeps the focus at the end", await counts("1 of 3: Close the Door") && await focused() === "Previous result" && await inside(row(id("Close the Door")), ".commit-history"), await focused());

  for (const [value, expected, name] of [
    ["ada love", "1 of 3: Close the Door", "the name of the author, and of the committer"],
    ["ÉMILE", "1 of 1: Fix the window", "an author with an accent, in capital letters"],
    [` ${id("Plant a tree").slice(0, 9).toUpperCase()} `, "1 of 1: Plant a tree", "the start of an id, pasted with spaces"],
    ["[it] .*", "1 of 1: Water [it] .*", "signs of a regular expression are only signs"],
    ["d..r", "No commit found", "no regular expression"],
    ["--all", "No commit found", "no option"],
    ["\" & calc | $(x) %PATH%", "No commit found", "nor a command"],
  ]) { await look(value); check(`found: ${name}`, await counts(expected), await count()); }
  await shot("search-nothing");
  check("nothing found: every commit is dimmed, the arrows and Enter do nothing", await ev("return document.querySelectorAll('.commit-dimmed').length") === total && (await enter(), await key("ArrowDown", "ArrowDown", 40), await focused()) === "history-search");

  // From the field to the commit, and back.
  await look("door"); await counts("1 of 3: Close the Door"); await enter(); await counts("2 of 3: Fix the window");
  await key("ArrowDown", "ArrowDown", 40);
  check("the arrow down goes to the row of the result", await ev(`return document.activeElement===${row(id("Fix the window"))}.querySelector('button')`));
  await key("Enter", "Enter", 13, { text: "\r" });
  check("Enter opens it there", await wait("document.querySelector('.commit-details h2')?.innerText.includes('Fix the window')") && await count() === "2 of 3: Fix the window");
  await ev(`${row(id("Open the door"))}.scrollIntoView()`); await mouse(`${row(id("Open the door"))}.querySelector('button')`);
  check("a result clicked in the list is the one shown", await counts("3 of 3: Open the door"), await count());
  await mouse(`${row(id("Work 3"))}.querySelector('button')`);
  check("another commit changes nothing to the search", await counts("3 of 3: Open the door") && await ev(`return ${row(id("Work 3"))}.classList.contains('commit-selected')`));
  await ev("document.getElementById('history-search').focus()"); await escape();
  check("Escape closes the search first, and gives the focus back to its button", !await has("#history-search") && await has("#commit-back") && await focused() === "history-search-open" && await wait("!document.querySelector('.commit-found, .commit-dimmed')", 2000), await focused());
  await escape(); await wait("!document.querySelector('#commit-back')");

  // The keyboard, wherever the focus is.
  await ev("document.getElementById('commit-message').focus()"); await ctrlF();
  check("Ctrl+F opens it from anywhere", await focusOn("Search by message, author name or commit ID"));
  await typed("door"); await counts("1 of 3: Close the Door"); await ev("document.getElementById('commit-message').focus()"); await ctrlF();
  check("then goes back to its text, selected", await focused() === "history-search" && await ev("const e=document.activeElement;return e.selectionStart===0&&e.selectionEnd===4"));
  await escape();
  check("Escape gives the focus back to what had it", await focused() === "commit-message", await focused());

  // The branch the history is filtered by.
  await ctrlF(); await typed("door"); await counts("1 of 3: Close the Door"); await enter(); await counts("2 of 3: Fix the window");
  await clickOn(branch("garden"));
  check("with a branch, only its commits", await counts("1 of 2: Fix the window"), await count());
  await look("close");
  check("nothing found there: the branch is named", await counts("No commit found in garden"), await count());
  await shot("search-branch");
  await clickOn(branch("garden"));
  check("without it, the commit is found again", await counts("1 of 1: Close the Door"), await count());

  // The history changes while the search is open; a diff hides it.
  await look("door"); await counts("1 of 3: Close the Door"); await enter(); await counts("2 of 3: Fix the window");
  commit(repo, "Paint the door", { "door.txt": "red\n" }); write(repo, "door.txt", "blue\n");
  await gainFocus();
  check("a new commit is found too, the result shown stays the same", await counts("3 of 4: Fix the window"), await count());
  await clickOn(named("View diff for door.txt", UNSTAGED)); await wait("document.querySelector('.diff-line')");
  await escape(); await wait("document.querySelector('.commit-list')");
  check("a diff opened then closed leaves the search as it was", await counts("3 of 4: Fix the window") && (await results()).includes("*Fix the window"), await count());
  git(repo, "stash", "push", "-q", "-m", "Half a door"); await openRepository(repo);
  await ctrlF(); await typed("door"); await counts("1 of 5: On main: Half a door");
  check("a stash is one result", (await results()).startsWith("*On main: Half a door,Paint the door,Close the Door"), `${await count()} / ${await results()}`);

  await narrow(true); await sleep(300);
  check("in the smallest window the search stays whole, and leaves the history its room", await ev("const v=document.querySelector('.history-panel').getBoundingClientRect(),s=document.querySelector('.history-search').getBoundingClientRect();return s.left>=v.left&&s.right<=v.right&&document.querySelector('.commit-history').getBoundingClientRect().height>100&&document.documentElement.scrollWidth<=innerWidth"));
  await shot("search-narrow");
  await narrow(false);
  await openRepository(create("other", { "a.txt": "a\n" }));
  check("another repository opens without a search", !await has("#history-search") && !await has(".commit-dimmed"));
}

async function farGroup() {
  const commits = [{ message: "Needle, the first" }, ...work_(10000), { message: "Needle, in the middle" }, ...work_(12000)];
  const repo = imported("far", commits);
  await openRepository(repo);
  const loaded = () => ev("return document.querySelectorAll('.commit-list li').length");
  await ev("new PerformanceObserver((list)=>{window.longest=Math.max(window.longest||0,...list.getEntries().map((e)=>e.duration))}).observe({type:'longtask'})");
  /** What an action costs to the page: its longest task. */
  const cost = async (action) => { await sleep(500); await ev("window.longest=0"); await action(); await sleep(500); return Math.round(await ev("return window.longest||0")); };
  const first = await loaded();
  await ctrlF();
  const started = Date.now(); await typed("needle");
  const found = await counts("1 of 2: Needle, in the middle") && await wait(`${row(idOf(repo, "Needle, in the middle"))}`, 30000);
  await sleep(100);
  check("a result far from the commits loaded is reached at once", found && await inside(row(idOf(repo, "Needle, in the middle")), ".commit-history"), `${first} rows, then ${await loaded()}, in ${Date.now() - started} ms; ${await count()}`);
  check("in one reading", ipc.filter(({ name }) => name === "load_more_commits").length === 1, String(ipc.filter(({ name }) => name === "load_more_commits").length));
  // The rows that are loaded cost nothing to what does not change them.
  await ev("document.getElementById('commit-message').focus()");
  const letter = await cost(() => typed("a")), selecting = await cost(() => ev("document.querySelectorAll('.commit-list li')[3].querySelector('button').click()"));
  check("with so many rows, a letter typed and a commit selected stay quick", letter < 100 && selecting < 300, `longest tasks ${letter} and ${selecting} ms, ${await loaded()} rows`);
  await ev("document.querySelector('#commit-back').click()");

  const rows = await loaded(), oldest = idOf(repo, "Needle, the first");
  await ev("document.getElementById('history-search').focus()"); await enter();
  check("too far to be listed: the details of the commit, and why", await counts("2 of 2") && await wait("document.querySelector('.commit-details h2')?.innerText.includes('Needle, the first')") && await loaded() === rows && await text(".activity") === `Commit ${oldest.slice(0, 7)} is too far back to be listed: here are its details`, await text(".activity"));
  await shot("search-far");
  await enter(SHIFT);
  check("the one before shows in the list again", await counts("1 of 2: Needle, in the middle") && await inside(row(idOf(repo, "Needle, in the middle")), ".commit-history"));

  await look("");
  ipc.length = 0;
  for (const letter of "work 12") { await typed(letter); await sleep(260); }
  const expected = commits.filter(({ message }) => message.startsWith("Work 12"));
  check("each letter starts a new search, which stops the one before: only the last answer shows", await counts(`1 of ${expected.length}: ${expected.at(-1).message}`), `${await count()}; ${ipc.filter(({ name }) => name === "search_history").length} searches, ${ipc.filter(({ name }) => name === "stop_reading").length} stopped`);
  await look("work");
  check("too many results: the first ones, and it says so", await counts("1 of 10000+: Work 12000") && await ev("return document.querySelector('.history-search .status-count').title") === "The oldest commits were not searched", await count());
  await typed(" 1"); await sleep(220); await escape(); await sleep(1000);
  check("closed during a search, it stays closed", !await has("#history-search") && !await has(".commit-found"));
}

// The blame.
/** The blocks shown, as `author first-last`. */
const blame = () => ev("return [...document.querySelectorAll('.blame-block')].map((e)=>{const n=[...e.querySelectorAll('.diff-number')].map((e)=>e.textContent);return e.querySelector('.blame-commit > span:first-child, span.blame-commit').textContent+' '+(n.length>1?n[0]+'-'+n.at(-1):n[0])}).join()");
const blameLines = () => ev("return [...document.querySelectorAll('.blame-view .diff-text')].map((e)=>e.textContent)");
const blameOf = async (path) => await wait(`document.querySelector('.blame-view h2')?.textContent===${JSON.stringify(path)}&&!/Reading the blame/.test(document.querySelector('.blame-view').innerText)&&!document.querySelector('.blame-view .diff-hunks-content:not(:has(.diff-line))')`, 30000);
const commitOf = (author) => `[...document.querySelectorAll('.blame-commit')].find((e)=>e.innerText.startsWith(${JSON.stringify(author)}))`;
const bar = () => shows("document.querySelector('.blame-bar')");
const CODE = Array.from({ length: 60 }, (_, index) => `export const value${index + 1} = ${index + 1}; // number ${index + 1}`);
const fileOf = (lines) => `${lines.join("\n")}\n`;
const changedLines = (lines, ...changes) => changes.reduce((lines, [number, value]) => lines.with(number - 1, value), lines);

async function blameGroup() {
  const second = changedLines(CODE, [5, "// Five"], [6, "// Six"]), third = changedLines(second, [40, "const forty = \"forty\";"]);
  const repo = imported("blame", [
    { message: "First draft\n\nWith a body", author: ADA, files: { "src/cart.ts": fileOf(CODE), "notes.txt": "a\nb\n", "gone.txt": "x\n" } },
    { message: "Say it in words", author: ZOLA, files: { "src/cart.ts": fileOf(second) } },
    { message: "Rename the cart", more: "R src/cart.ts src/order.ts\n" }, ...work_(30),
    { message: "Forty is special, and this is a rather long subject that does not fit in the column", files: { "src/order.ts": fileOf(third) } }, ...work_(5)]);
  const id = (subject) => idOf(repo, subject);
  write(repo, "src/order.ts", `${fileOf(changedLines(third, [12, "// twelve, not committed"]))}added`); write(repo, "notes.txt", "a\nB\n"); write(repo, "new.txt", "new\n"); rmSync(join(repo, "gone.txt"));
  await openRepository(repo);
  const fresh = await offered("new.txt", UNSTAGED), gone = await offered("gone.txt", UNSTAGED);
  check("neither for a new file, nor a blame for a removed one", !/Blame file|File history/.test(fresh) && !/Blame file/.test(gone) && /File history/.test(gone), `${fresh} / ${gone}`);
  await blameFile("src/order.ts", UNSTAGED);
  check("the blame takes the place of the history, not that of the changes", await blameOf("src/order.ts") && !await shows("document.querySelector('.commit-list')") && await shows(`document.querySelector(${JSON.stringify(UNSTAGED)})`) && /Blame of the local file/.test(await text(".blame-view header")));
  check("each line has its commit, through the rename; those of the disk have none", await blame() === "Ada Lovelace 1-4,Émile Zola 5-6,Ada Lovelace 7-11,Uncommitted change 12,Ada Lovelace 13-39,Grace Hopper 40,Ada Lovelace 41-60,Uncommitted change 61", await blame());
  check("the text is that of the file, with its colors", JSON.stringify(await blameLines()) === JSON.stringify(content(repo, "src/order.ts").split("\n")) && await has(".blame-view .syntax-keyword"));
  const line = (number) => `[...document.querySelectorAll('.blame-view .diff-line')].find((e)=>e.querySelector('.diff-number').textContent==='${number}').querySelector('.blame-commit')`;
  const [first, next, about] = [await ev(`return ${line(5)}.innerText`), await ev(`return ${line(6)}.innerText`), flat(await ev(`return ${line(6)}.title`))];
  check("each line says the author and the subject of its commit", [first, next].every((said) => flat(said) === `${ZOLA} Say it in words`), `${flat(first)} / ${flat(next)}`);
  check("its tooltip has the date and the id too", about.startsWith(`Say it in words ${ZOLA} · `) && /\d{4}/.test(about) && about.includes(id("Say it in words").slice(0, 7)), about);
  check("and to a screen reader, the lines too", /^Lines 5 to 6: Say it in words, by Émile Zola, .*Show commit [0-9a-f]{7}$/.test(await ev(`return ${commitOf(ZOLA)}.getAttribute('aria-label')`)), await ev(`return ${commitOf(ZOLA)}.getAttribute('aria-label')`));
  await shot("blame");

  // A window that gets the focus reads the status again: Git blames nothing again when the file did not change.
  await ev("document.querySelector('.blame-view .diff-hunks').scrollTop=200;document.querySelector('.blame-block').marked=true");
  const already = traced().length; await gainFocus(); await sleep(2000);
  const ran = traced().slice(already);
  check("a window that gets the focus blames nothing again, and nothing moves", /status/.test(ran) && !/blame/.test(ran) && await ev("return document.querySelector('.blame-view .diff-hunks').scrollTop===200&&document.querySelector('.blame-block').marked"));
  write(repo, "src/order.ts", fileOf(changedLines(third, [12, "// twelve, not committed"], [13, "// saved in an editor"]))); await gainFocus();
  check("a file saved in an editor is read again", await wait("[...document.querySelectorAll('.blame-view .diff-line')].some((e)=>/saved in an editor/.test(e.textContent))") && (await blame()).includes("Uncommitted change 12-13,"), await blame());

  // The history of a file over its blame.
  await ev("document.querySelector('.blame-view .diff-hunks').scrollTop=200"); await fileHistory("src/order.ts", UNSTAGED);
  check("the history of the file opens over the blame", await historyOf("src/order.ts") && await shows("document.querySelector('.version-list li')") && await wait("document.querySelector('.file-history .diff-line')?.checkVisibility()", 10000) && !await shows("document.querySelector('.blame-view')"));
  await escape();
  check("which comes back when it closes, where it was", await shows("document.querySelector('.blame-view .diff-line')") && await ev("return document.querySelector('.blame-view .diff-hunks').scrollTop") === 200 && await onRow("src/order.ts", UNSTAGED), await focused());

  // To the commit, and back.
  await ev("document.querySelector('.blame-view .diff-hunks').scrollTop=0");
  await mouse(commitOf(ZOLA));
  const said_ = id("Say it in words");
  check("a click leads to the commit in the history: selected, in view, with the focus", await wait(`document.activeElement===${row(said_)}?.querySelector('button')`, 10000) && await inside(row(said_), ".commit-history") && await wait("document.querySelector('.commit-details h2')?.innerText.includes('Say it in words')"), await focused());
  check("a bar is left of the blame", await bar() && flat(await text(".blame-bar")) === "Minimized file blame src/order.ts Show Close blame", flat(await text(".blame-bar")));
  await shot("blame-minimized");
  await mouse(button(".blame-bar", "Show"));
  check("Show brings it back", await shows("document.querySelector('.blame-view .diff-line')") && !await has(".blame-bar") && await focused() === "blame-close", await focused());
  await ev(`${commitOf(GRACE)}.scrollIntoView({block:'center'})`); await sleep(200);
  const top = await ev("return document.querySelector('.blame-view .diff-hunks').scrollTop");
  await mouse(commitOf(GRACE)); await wait("document.querySelector('.commit-details h2')?.innerText.includes('Forty')");
  await mouse(named("View diff for src/order.ts", COMMIT)); await wait("document.querySelector('.file-diff-view .diff-line')");
  check("the bar stays under a diff", await bar() && await shows("document.querySelector('.file-diff-view')"));
  await shot("blame-under-diff");
  await mouse(button(".blame-bar", "Show"));
  check("the blame comes back as it was left", await shows("document.querySelector('.blame-view .diff-line')") && await ev("return document.querySelector('.blame-view .diff-hunks').scrollTop") === top && !await shows("document.querySelector('.file-diff-view')"), `${top}, then ${await ev("return document.querySelector('.blame-view .diff-hunks').scrollTop")}`);
  await escape();
  check("Escape closes the blame, then the diff, then the commit", !await has(".blame-view") && await shows("document.querySelector('.file-diff-view')"));
  await escape(); await wait("!document.querySelector('.file-diff-view')"); await escape(); await wait("document.getElementById('commit-message')");
  check("and the local changes are back", !await has("#commit-back"));

  // The version of a commit.
  await clickOn(`${row(id("Say it in words"))}.querySelector('button')`); await wait(fileRow("src/cart.ts", COMMIT));
  await blameFile("src/cart.ts", COMMIT);
  check("in a commit, the blame is the one of its version, under the name it had", await blameOf("src/cart.ts") && await blame() === "Ada Lovelace 1-4,Émile Zola 5-6,Ada Lovelace 7-60" && new RegExp(`Blame in commit ${said_.slice(0, 7)}`).test(await text(".blame-view header")), await blame());
  await escape();
  check("closed at once, the focus is back on its row", await onRow("src/cart.ts", COMMIT), await focused());
  await blameFile("src/cart.ts", COMMIT); await blameOf("src/cart.ts"); await mouse(commitOf(ADA));
  await wait("document.querySelector('.commit-details h2')?.innerText.includes('First draft')"); await mouse(button(".blame-bar", "Close blame"));
  check("once its row is gone, the focus is on the commit selected", !await has(".blame-view") && await wait(`document.activeElement===${row(id("First draft"))}.querySelector('button')`, 3000), await focused());

  // From a stash, whose commits are not in the history.
  await escape(); git(repo, "add", "-A"); git(repo, "stash", "push", "-q", "-m", "Half done"); await openRepository(repo);
  await clickOn("document.querySelector('[aria-label=\"Stashes\"] li button')"); await wait(fileRow("src/order.ts", COMMIT));
  await blameFile("src/order.ts", COMMIT); await blameOf("src/order.ts");
  check("a stash has its version too", (await blame()).includes("12-13"), await blame());
  await mouse("[...document.querySelectorAll('.blame-block')].find((e)=>e.querySelector('.diff-number').textContent==='12').querySelector('button')");
  check("its lines lead to the stash", await wait("document.querySelector('.commit-details')?.innerText.includes('Half done')") && await wait(`document.activeElement===${row(git(repo, "rev-parse", "stash@{0}"))}?.querySelector('button')`, 5000), await focused());
}

async function textsGroup() {
  const long = "x".repeat(300000), many = Array.from({ length: 20000 }, (_, index) => `const value${index + 1} = ${index + 1};`);
  const base = { "crlf.txt": "a\r\nb\r\n", "empty.txt": "x\n", "image.bin": "a\n", "long.txt": "short\n", "many.ts": `${many.join("\n")}\n`, "both.txt": "base\n", "latin.txt": "e\n", "[1] é.txt": "one\n" };
  const repo = create("texts", base);
  git(repo, "switch", "-q", "-c", "side"); commit(repo, "Theirs", { "both.txt": "theirs\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", { "both.txt": "ours\n", "many.ts": `${many.map((line, index) => (index % 3 ? line : `${line} // third`)).join("\n")}\n` });
  const module = create("module", { "m.txt": "m\n" });
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", module.replaceAll("\\", "/"), "module"); commit(repo, "Module", {});
  commit(join(repo, "module"), "Second", { "m.txt": "n\n" });
  run(repo, ["merge", "side"]);
  for (const [path, value] of Object.entries({ "crlf.txt": "a\r\nb\r\nc\r\n", "empty.txt": "", "image.bin": Buffer.from([0, 1, 2, 0]), "long.txt": long, "latin.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]), "[1] é.txt": "one\ntwo\n", "many.ts": `${content(repo, "many.ts")}// last\n` })) write(repo, path, value);
  await openRepository(repo);
  const view = () => text(".blame-view .diff-hunks").then(flat);
  const open = async (path) => { await blameFile(path, UNSTAGED); if (!await blameOf(path)) throw Error(`no blame of ${path}: ${await text(".history-panel")}`); };
  await open("crlf.txt"); check("carriage returns do not show", (await blameLines()).join() === "a,b,c" && await blame() === "GM-112 1-2,Uncommitted change 3", `${await blame()} ${(await blameLines()).join()}`);
  await open("empty.txt"); check("an empty file says so", await view() === "This file is empty.", await view());
  await open("image.bin"); check("so does a file that is not text", await view() === "This file is not text: it has no lines to show.", await view());
  await open("latin.txt"); check("a byte that is no UTF-8 does not stop it", (await blameLines()).join() === "caf\ufffd", (await blameLines()).join());
  await open("[1] é.txt"); check("a name with brackets, a space and an accent", await blame() === "GM-112 1,Uncommitted change 2", await blame());
  await open("both.txt"); check("a conflict: the lines of each side, the marks being on disk only", await blame() === "Uncommitted change 1,GM-112 2,Uncommitted change 3,GM-112 4,Uncommitted change 5" && (await blameLines()).slice(1, 4).join() === "ours,=======,theirs", `${await blame()} ${(await blameLines()).join()}`);
  await shot("blame-conflict");
  let started = Date.now(); await open("long.txt");
  check("a line of 300 000 characters", (await blameLines())[0].length === long.length && await ev("const e=document.querySelector('.blame-cell').getBoundingClientRect(),v=document.querySelector('.blame-view').getBoundingClientRect();return e.left>=v.left&&e.width<300"), `${Date.now() - started} ms`);
  await ev("new PerformanceObserver((list)=>{window.longest=Math.max(window.longest||0,...list.getEntries().map((e)=>e.duration))}).observe({type:'longtask'})"); await sleep(300); await ev("window.longest=0");
  started = Date.now(); await open("many.ts"); const time = Date.now() - started; await sleep(300);
  const rendered = await ev("return document.querySelectorAll('.blame-view .diff-line').length");
  check("20 000 lines open without a freeze", rendered > 0 && rendered < 3000 && await ev("return window.longest||0") < 1000, `${time} ms, longest task ${Math.round(await ev("return window.longest||0"))} ms, ${rendered} lines rendered`);
  await ev("window.longest=0;const v=document.querySelector('.blame-view .diff-hunks');v.scrollTop=v.scrollHeight"); await sleep(500); await ev("const v=document.querySelector('.blame-view .diff-hunks');v.scrollTop=v.scrollHeight"); await sleep(300);
  check("its last line is there", (await blameLines()).at(-1) === "// last" && await ev("return window.longest||0") < 1000, `${(await blameLines()).at(-1)}, longest task ${Math.round(await ev("return window.longest||0"))} ms`);
  const module_ = await offered("module", UNSTAGED);
  check("a submodule has a history, no blame", /File history/.test(module_) && !/Blame file/.test(module_), module_);
  // A filter that takes its time makes a long blame.
  git(repo, "config", "filter.slow.clean", "sleep 4; cat"); write(repo, ".gitattributes", "crlf.txt filter=slow\n");
  const already = traced().length, blames = () => traced().slice(already).split("built-in: git blame").length - 1;
  await blameFile("crlf.txt", UNSTAGED); await wait("/Reading the blame/.test(document.querySelector('.blame-view').innerText)");
  started = Date.now(); for (let times = 0; times < 3; times++) { await gainFocus(); await sleep(800); }
  check("a window that gets the focus during a long blame does not start it again", await blameOf("crlf.txt") && (await sleep(1000), blames()) === 1, `${blames()} run, ${Date.now() - started} ms`);
  rmSync(join(repo, "latin.txt")); await blameFile("latin.txt", UNSTAGED);
  check("a file deleted meanwhile: it says why", await wait("/no longer in the working folder/.test(document.querySelector('.blame-view [role=alert]')?.innerText)"), await view());
  await shot("blame-error");
}

// The versions of a file.
/** The versions listed, as `subject | what it did`. */
const versions = () => ev("return [...document.querySelectorAll('.version-list li:has(code)')].map((e)=>e.querySelector('button').textContent+(e.lastElementChild.textContent.includes('·')?' |'+e.lastElementChild.textContent.split('·')[1]:'')).join()");
const version = (subject) => `[...document.querySelectorAll('.version-list button')].find((e)=>e.textContent===${JSON.stringify(subject)})`;
const historyOf = (path) => wait(`document.querySelector('.file-history h2')?.textContent===${JSON.stringify(path)}&&!/Reading/.test(document.querySelector('.file-history header').innerText)`, 30000);
const diffLines = () => ev("return [...document.querySelectorAll('.file-history .diff-line')].map((e)=>[...e.children].slice(3).map((c)=>c.textContent).join('')).join()");
const diffHeading = async () => flat(await text(".file-history .file-diff-view header"));
/** A PNG of one color. */
const pixel = (hex) => Buffer.from(hex, "base64");

async function versionsGroup() {
  const body = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`), at = (...changes) => fileOf(changedLines(body, ...changes));
  const repo = imported("versions", [
    { message: "Base", author: ADA, files: { "old name.txt": at(), "gone.txt": "a\n", "later.txt": "a\n", "many.txt": "0\n" } },
    { branch: "side", from: "main", message: "On the side", author: ZOLA, files: { "old name.txt": at([12, "twelve"]) } },
    { message: "Rename and edit", more: "R \"old name.txt\" docs/new.txt\n", files: { "docs/new.txt": at([1, "one"]) } }, ...work_(25),
    { message: "Merge the side", merge: "side", more: "D old name.txt\n", files: { "docs/new.txt": at([1, "one"], [12, "twelve"]) } },
    { message: "Remove it", author: ADA, more: "D gone.txt\n" },
    { message: "Edit in the middle", files: { "docs/new.txt": at([1, "one"], [6, "six"], [12, "twelve"]) } },
    { message: "Copy it", files: { "docs/copy.txt": at([1, "one"], [6, "six"], [12, "twelve"]) } }, ...work_(10)]);
  const id = (subject) => idOf(repo, subject);
  write(repo, "docs/new.txt", at([1, "ONE"], [6, "six"], [12, "twelve"]));
  await openRepository(repo);
  const list = "document.querySelector('.commit-history')";
  await ev(`${list}.scrollTop=700`); await sleep(100);
  await fileHistory("docs/new.txt", UNSTAGED);
  check("the history of a file takes the room of the repository", await historyOf("docs/new.txt") && await focused() === "file-history-close" && !await shows("document.querySelector('.reference-sidebar')") && !await shows(`document.querySelector(${JSON.stringify(UNSTAGED)})`), await focused());
  check("a version is the picture of its author, its subject, then its id and its date on one line", await ev("const [face,subject,id,day]=['.avatar','button','code','.row-tip'].map((e)=>document.querySelector('.version-list li:first-child '+e).getBoundingClientRect());return face.right<=subject.left&&subject.left===id.left&&subject.bottom<=id.top&&id.right<day.left&&day.top<id.bottom&&id.top<day.bottom"));
  check("its author is told too", (await ev("return document.querySelector('.version-list li:first-child button').title")) === `Edit in the middle\n${GRACE}`, await ev("return document.querySelector('.version-list li:first-child button').title"));
  check("its versions, the newest first, through the rename and the merge", await versions() === "Edit in the middle,Merge the side,Rename and edit | renamed from old name.txt,On the side,Base | added" && /^docs\/new\.txt 5 versions$/.test(flat(await text(".file-history > header > div"))), `${await versions()} / ${flat(await text(".file-history > header > div"))}`);
  check("the newest one is shown, with what it changed", await wait("document.querySelector('.file-history .diff-line')") && /-\s?line 6,\+\s?six/.test(await diffLines()), await diffLines());
  await shot("file-history");
  await ev(`${version("Rename and edit")}.focus()`); await key("Enter", "Enter", 13, { text: "\r" });
  check("Enter shows a version: the rename, and what it changed", await wait("/renamed from old name\\.txt/.test(document.querySelector('.file-history .file-diff-view header')?.innerText)&&document.querySelector('.file-history .diff-line')") && await focused() === "Rename and edit" && (await diffLines()).includes("one"), `${await diffHeading()} / ${await diffLines()}`);
  await mouse(version("On the side"));
  check("a version under its former name", await wait("document.querySelector('.file-history .file-diff-view h2')?.textContent==='old name.txt'&&document.querySelector('.file-history .diff-line')") && (await diffHeading()).includes(id("On the side").slice(0, 7)) && (await diffLines()).includes("twelve"), await diffHeading());
  await mouse(version("Merge the side"));
  check("a merge: what it brought", await wait(`document.querySelector('.file-history .file-diff-view header')?.innerText.includes(${JSON.stringify(id("Merge the side").slice(0, 7))})&&document.querySelector('.file-history .diff-line')`) && (await diffLines()).includes("twelve"), await diffLines());
  await click("[...document.querySelectorAll('.file-history .diff-choice label')].find((e)=>e.innerText.trim()==='Split').querySelector('input')");
  check("side by side, as elsewhere", await wait("document.querySelector('.file-history .diff-row')"));
  await shot("file-history-split");
  await click("[...document.querySelectorAll('.file-history .diff-choice label')].find((e)=>e.innerText.trim()==='Unified').querySelector('input')");
  const already = traced().length; await gainFocus(); await sleep(1500);
  check("a window that gets the focus does not read it again", /status/.test(traced().slice(already)) && !/--follow/.test(traced().slice(already)) && await ev(`return ${version("Merge the side")}.getAttribute('aria-pressed')`) === "true");
  await escape();
  check("Escape closes it: the history is where it was, the focus on the row", !await has(".file-history") && await ev(`return ${list}.scrollTop`) === 700 && await onRow("docs/new.txt", UNSTAGED), `${await ev(`return ${list}.scrollTop`)} / ${await focused()}`);

  // From a commit, whose files have their own names and may be gone since.
  await ev(`${row(id("Remove it"))}.scrollIntoView({block:'center'})`); await mouse(`${row(id("Remove it"))}.querySelector('button')`);
  await wait(fileRow("gone.txt", COMMIT));
  const scroll = await ev(`return ${list}.scrollTop`);
  const removed = await offered("gone.txt", COMMIT);
  check("a removed file has a history, no blame", /File history/.test(removed) && !/Blame file/.test(removed), removed);
  await fileHistory("gone.txt", COMMIT); await historyOf("gone.txt");
  check("a file deleted since", await versions() === "Remove it | removed,Base | added", await versions());
  await mouse(button(".file-history", "Close file history"));
  check("closed by its button: the commit is still selected, nothing moved", await shows("document.querySelector('#commit-back')") && await ev(`return ${list}.scrollTop`) === scroll && await onRow("gone.txt", COMMIT) && await ev(`return ${row(id("Remove it"))}.classList.contains('commit-selected')`), await focused());
  await mouse(named("View diff for gone.txt", COMMIT)); await wait("document.querySelector('.file-diff-view .diff-line')");
  await fileHistory("gone.txt", COMMIT); await historyOf("gone.txt"); await escape();
  check("opened over a diff, it leaves it there", await shows("document.querySelector('.file-diff-view')") && await has("#diff-back"));
  await escape();

  // A commit of another branch, the smallest window, and a history longer than a page.
  await clickOn(`${row(id("On the side"))}.querySelector('button')`); await wait(fileRow("old name.txt", COMMIT));
  await fileHistory("old name.txt", COMMIT); await historyOf("old name.txt");
  check("a former name: its versions until it was renamed", await versions() === "Rename and edit | removed,On the side,Base | added", await versions());
  await escape();
  await clickOn(`${row(id("Copy it"))}.querySelector('button')`); await fileHistory("docs/copy.txt", COMMIT); await historyOf("docs/copy.txt");
  check("a copy: its own versions, then those of the file it comes from", (await versions()).startsWith("Copy it | copied from docs/new.txt,Edit in the middle,Merge the side,") && await wait("/copied from docs\\/new\\.txt/.test(document.querySelector('.file-history .file-diff-view header')?.innerText)&&document.querySelectorAll('.file-history .diff-added').length===12"), await versions());
  await narrow(true); await sleep(300);
  check("in the smallest window, the list and the diff have their room", await ev("const v=document.querySelector('.file-versions').getBoundingClientRect(),l=document.querySelector('.version-list').getBoundingClientRect(),d=document.querySelector('.file-history .file-diff-view').getBoundingClientRect();return l.width>=200&&d.width>=300&&l.height>200&&d.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth"));
  await shot("file-history-narrow"); await narrow(false); await escape();

  const long = imported("long", [...Array.from({ length: 450 }, (_, index) => ({ message: `Version ${index + 1}`, files: { "many.txt": `${index + 1}\n` } })), { message: "Images", files: {} }]);
  commit(long, "First logo", { "logo.png": pixel("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==") });
  commit(long, "Second logo", { "logo.png": pixel("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==") });
  write(long, "many.txt", "now\n");
  await openRepository(long);
  await fileHistory("many.txt", UNSTAGED); await historyOf("many.txt");
  check("a long history comes by pages", /200\+ versions/.test(await text(".file-history > header")) && await ev("return document.querySelectorAll('.version-list code').length") === 200, flat(await text(".file-history > header")));
  await mouse(version("Version 300")); await ev("document.getElementById('file-history-more').focus()"); await key("Enter", "Enter", 13, { text: "\r" });
  check("the next one leaves the version chosen, the focus goes to the first one it brings", await wait("document.querySelectorAll('.version-list code').length===400") && await ev(`return ${version("Version 300")}.getAttribute('aria-pressed')`) === "true" && await focused() === "Version 250", await focused());
  await ev("document.getElementById('file-history-more').focus()"); await key("Enter", "Enter", 13, { text: "\r" }); await wait("document.querySelectorAll('.version-list code').length===450");
  check("then all of them", /450 versions/.test(await text(".file-history > header")) && !await has(".version-list .button") && await focused() === "Version 50", `${flat(await text(".file-history > header"))}, ${await focused()}`);
  await escape();
  await clickOn(`document.querySelector('.commit-list li button')`); await fileHistory("logo.png", COMMIT); await historyOf("logo.png");
  check("an image has its versions, before and after", await versions() === "Second logo,First logo | added" && await wait("document.querySelectorAll('.file-history .file-diff-view img').length===2"), await versions());
  await shot("file-history-image");
}

await main(fileURLToPath(import.meta.url), { search: searchGroup, far: farGroup, blame: blameGroup, texts: textsGroup, versions: versionsGroup });
