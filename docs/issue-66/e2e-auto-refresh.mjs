// Issue #66, Windows E2E: what an editor or a terminal changes shows by itself, on a real Tauri executable and real Git
// repositories (harness of GM-112). The page is never told that its window got the focus, unless a check says so.
// Usage: node docs/issue-66/e2e-auto-refresh.mjs <exe> <out-dir> [files|refs|operations|submodules|quiet|bursts|still|views|busy|limits|measures]
// `measures` needs GITMIRO_BIG, a repository of 50,000 files where `target/` is ignored.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, app, branch, button, cdp, check, choose, clickOn as click, closed, commit, create, env, escape, ev, gainFocus, git, head, id, ipc, keeps, key, listing, main, openMenu, openMore, openRepository, run, said, shot, sleep, target, text, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

// One file for each Git process that the app starts, and none for those of this script.
const traces = join(work, "traces");
mkdirSync(traces);
env.GIT_TRACE2_EVENT = traces;
const processes = () => readdirSync(traces).length;

const named = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
const calls = (name, from = 0) => ipc.slice(from).filter((call) => call.name === name).length;
const STATUS = "refresh_repository_status", SUMMARY = "read_repository";
/** What the page asked Rust for since `from`, in a few words. */
const asked = (from) => Object.entries(Object.groupBy(ipc.slice(from), ({ name }) => name)).map(([name, list]) => `${list.length} ${name}`).join(", ") || "nothing";
/** Waits until the page has asked for nothing for a while. */
async function calm(rest = 1500) {
  for (const end = Date.now() + 60000; Date.now() < end; await sleep(50)) {
    if (ipc.every((call) => call.end !== null) && Date.now() - Math.max(...ipc.map((call) => call.end)) > rest) return;
  }
}
/** Waits until the page has read the repository again since `from`, whether it shows something of it or not. */
async function readAgain(from) {
  for (const end = Date.now() + 60000; Date.now() < end && !calls(SUMMARY, from); await sleep(50)) { /* not yet */ }
  await calm(400);
  return calls(SUMMARY, from) > 0;
}
async function openCalm(repo) {
  delete env.GIT_TRACE2_EVENT;
  await openRepository(repo);
  // Counts the times Windows really gave the focus. `gainFocus` still talks to the listener of the page.
  await ev("const tauri=window.__TAURI_INTERNALS__,own=window.focusListener;window.focused=0;await tauri.invoke('plugin:event|listen',{event:'tauri://focus',target:{kind:'Any'},handler:tauri.transformCallback(()=>window.focused++)});window.focusListener=own");
  await calm();
}
/** Changes something behind the page, which must show `expression` by itself. */
async function shows(what, change, expression) {
  if (await ev(`return !!(${expression})`)) throw Error(`${what}: already shown`);
  const start = Date.now();
  change();
  const done = Date.now();
  const ok = await wait(expression);
  check(what, ok, `${Date.now() - done} ms after it was done${done - start > 1000 ? `, which took ${done - start} ms` : ""}`);
  await calm(400);
}
/** Makes commits without a file on the disk. */
function fastImport(repo, input) {
  const done = spawnSync("git", ["-C", repo, "fast-import", "--quiet", "--force"], { input, env, encoding: "utf8" });
  if (done.status !== 0) throw Error(`fast-import: ${done.stderr}`);
}
const lists = (staged, unstaged) => `${listing(STAGED)}===${JSON.stringify(staged)}&&${listing(UNSTAGED)}===${JSON.stringify(unstaged)}`;
const first = (subject) => `document.querySelector('.commit-list .commit-subject')?.textContent===${JSON.stringify(subject)}`;
const inSidebar = (name) => `/${name}/.test(document.querySelector('.reference-sidebar').innerText)`;
const bannerSays = (words) => `/${words}/.test(document.querySelector('.operation-banner')?.innerText.replace(/\\s+/g,' '))`;

/** No error on the page, and the window never took the focus. */
const untouched = async () => check("no error, and the window never took the focus", await alerted() === "" && await ev("return window.focused") === 0, `${await alerted()} ${await ev("return window.focused")}`);

/** What an editor changes, and the rules that say what Git ignores. */
async function filesGroup() {
  const repo = create("project", { "a.txt": "a\n", "b.txt": "b\n", "src/c.txt": "c\n", ".gitignore": "*.log\n" }), path = (name) => join(repo, name);
  await openCalm(repo);
  await shows("an edit shows", () => write(repo, "a.txt", "changed\n"), lists("", "Modified a.txt"));
  await shows("a new file shows", () => write(repo, "new.txt", "new\n"), lists("", "Modified a.txt,Added new.txt"));
  await shows("a renamed file shows", () => renameSync(path("new.txt"), path("other.txt")), lists("", "Modified a.txt,Added other.txt"));
  await shows("a removed file shows", () => rmSync(path("other.txt")), lists("", "Modified a.txt"));
  await shows("a folder moved in shows, and what is in it", () => { write(repo, "../elsewhere/deep/d.txt", "d\n"); renameSync(join(work, "elsewhere"), path("lib")); }, lists("", "Modified a.txt,Added lib/deep/d.txt"));
  await shows("a file in this folder too", () => write(repo, "lib/deep/e.txt", "e\n"), lists("", "Modified a.txt,Added lib/deep/d.txt,Added lib/deep/e.txt"));
  await shows("a removed folder shows", () => rmSync(path("lib"), { recursive: true }), lists("", "Modified a.txt"));
  await shows("a removed folder of tracked files shows", () => rmSync(path("src"), { recursive: true }), lists("", "Modified a.txt,Removed src/c.txt"));
  await shows("a file that comes back shows no more", () => git(repo, "checkout", "-q", "--", "."), lists("", ""));
  await shows("a rule of .gitignore hides a file", () => { write(repo, "notes.tmp", "x\n"); write(repo, ".gitignore", "*.log\n*.tmp\n"); }, lists("", "Modified .gitignore"));
  await shows("a rule of info/exclude too", () => { write(repo, "notes.bak", "x\n"); write(repo, ".git/info/exclude", "*.bak\n"); write(repo, "seen.txt", "x\n"); }, lists("", "Modified .gitignore,Added seen.txt"));
  await untouched();
}

/** What Git does in a terminal: each list follows. */
async function refsGroup() {
  const { repo, push } = withRemote({ "a.txt": "a\n" });
  await openCalm(repo);
  write(repo, "a.txt", "changed\n"); await wait(lists("", "Modified a.txt")); await calm();
  await shows("git add", () => git(repo, "add", "a.txt"), lists("Modified a.txt", ""));
  await shows("git commit: the lists and the history", () => git(repo, "commit", "-q", "-m", "In a terminal"), `${lists("", "")}&&${first("In a terminal")}`);
  await shows("git branch", () => git(repo, "branch", "topic"), branch("topic"));
  await shows("git switch", () => git(repo, "switch", "-q", "topic"), "document.querySelector('.branch-label').textContent==='topic'&&/topic/.test(document.querySelector('.branch-head').innerText)");
  git(repo, "switch", "-q", "main"); await calm();
  await shows("git tag", () => git(repo, "tag", "v1"), inSidebar("v1"));
  await shows("git tag -d", () => git(repo, "tag", "-d", "v1"), `!${inSidebar("v1")}`);
  push("On the server", { "server.txt": "server\n" }, "news");
  await shows("git fetch: the new remote branch", () => git(repo, "fetch", "-q"), branch("origin/news"));
  await shows("git remote add", () => git(repo, "remote", "add", "backup", "../nowhere.git"), inSidebar("backup"));
  await shows("git branch -D", () => git(repo, "branch", "-D", "topic"), `!${branch("topic")}`);
  await shows("git stash: the list, the history and the files", () => { write(repo, "a.txt", "put aside\n"); git(repo, "stash", "push", "-q", "-m", "work"); }, `${inSidebar("On main: work")}&&${lists("", "")}&&document.querySelector('.commit-list .ref-stash')`);
  await shows("git stash drop", () => git(repo, "stash", "drop", "-q"), inSidebar("No stash"));
  await shows("git reset", () => git(repo, "reset", "-q", "--hard", "HEAD~"), "![...document.querySelectorAll('.commit-subject')].some((row)=>row.textContent==='In a terminal')");
  await untouched();

  // Only the return to the window tells the page: it reads nothing by itself while a dialog is open.
  await openMenu("document.querySelector('.commit-list .commit-subject')"); await choose("New tag…"); await wait("document.activeElement.matches('dialog[open] input')");
  await cdp("Input.insertText", { text: "v2" });
  write(repo, "a.txt", "again\n"); git(repo, "stash", "push", "-q", "-m", "seen on return"); git(repo, "tag", "elsewhere");
  await sleep(1500);
  check("while a dialog is open nothing moves", !await ev(`return ${inSidebar("seen on return")}`));
  await gainFocus();
  check("a stash and a tag made in a terminal show when the user comes back to the window", await wait(`${inSidebar("seen on return")}&&${inSidebar("elsewhere")}`));
  check("and the dialog keeps what is typed in it", await ev("return document.activeElement.matches('dialog[open] input')&&document.activeElement.value") === "v2");
}

/** A merge and a rebase in a terminal. */
async function operationsGroup() {
  const repo = create("project", { "a.txt": "a\n" });
  git(repo, "switch", "-q", "-c", "theirs"); commit(repo, "Theirs", { "a.txt": "theirs\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", { "a.txt": "ours\n" });
  await openCalm(repo);
  await shows("a merge that stops on a conflict: its banner", () => run(repo, ["merge", "theirs"]), bannerSays("1 conflict"));
  await shot("merge-in-a-terminal");
  // A command that waits for its editor holds the index.
  const lock = join(repo, ".git", "index.lock"), held = bannerSays("index.lock exists");
  writeFileSync(lock, ""); await gainFocus(); await wait(held); await calm();
  await shows("the end of a lock that the return to the window had shown", () => rmSync(lock), `!(${held})`);
  await click(id("operation-resolve")); await click(keeps("incoming")); await click("document.querySelector('.conflict-edit')");
  await wait("document.activeElement.className==='conflict-edit'"); await cdp("Input.insertText", { text: "by hand" });
  const resolution = "const {value,selectionStart}=document.activeElement;return value+'|'+selectionStart", typed = await ev(resolution);
  await shows("a file made while a conflict is resolved", () => write(repo, "beside.txt", "x\n"), `/beside\\.txt/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`);
  check("the resolution typed by hand stays, with the focus", /by hand/.test(typed) && await ev(resolution) === typed, `${typed} / ${await ev(resolution)}`);
  rmSync(join(repo, "beside.txt"));
  await shows("the merge aborted", () => git(repo, "merge", "--abort"), "!document.querySelector('.operation-banner')");
  await shows("a rebase that stops", () => run(repo, ["rebase", "theirs"]), bannerSays("[Rr]ebas"));
  await shows("the rebase that goes on, to its end", () => { write(repo, "a.txt", "both\n"); git(repo, "add", "a.txt"); git(repo, "rebase", "--continue"); }, `!document.querySelector('.operation-banner')&&${first("Ours")}`);

  await untouched();
}

/** The submodules: their list, and what changes inside one of them. */
async function submodulesGroup() {
  const library = create("library", { "lib.txt": "lib\n" }), repo = create("project", { "a.txt": "a\n" });
  const listed = (item) => `[...document.querySelectorAll('#submodules .reference-item')].map((item)=>item.innerText.replace(/\\s+/g,' ').trim()).join()===${JSON.stringify(item)}`;
  await openCalm(repo);
  await shows("git submodule add", () => git(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "lib"), listed("lib"));
  git(repo, "commit", "-q", "-m", "With a submodule"); await calm();
  await shows("a file changed in the submodule", () => write(repo, "lib/lib.txt", "changed\n"), listed("lib changed"));
  await shows("a commit in the submodule", () => git(join(repo, "lib"), "commit", "-q", "-a", "-m", "In the submodule"), listed("lib other commit"));
  await shows("git submodule update", () => git(repo, "submodule", "--quiet", "update", "lib"), listed("lib"));
  await shows("git submodule deinit", () => git(repo, "submodule", "--quiet", "deinit", "-f", "lib"), listed("lib not initialized"));
  await untouched();
}

/** What must start no refresh. */
async function quietGroup() {
  const repo = create("project", { "a.txt": "a\n", "b.txt": "b\n", ".gitignore": "target/\n*.log\n" });
  write(repo, "target/kept.txt", "kept\n"); git(repo, "add", "-f", "."); git(repo, "commit", "-q", "-m", "A tracked file in an ignored folder");
  write(repo, "target/debug/x.o", "x\n"); write(repo, "app.log", "x\n");
  await openCalm(repo);

  // Only what Git ignores, all the time.
  let from = ipc.length, started = processes();
  for (const end = Date.now() + 6000; Date.now() < end; await sleep(1)) {
    for (let number = 0; number < 20; number++) write(repo, `target/debug/deps/${Date.now()}-${number}.o`, "x\n");
    appendFileSync(join(repo, "app.log"), "one more line\n");
  }
  const written = readdirSync(join(repo, "target/debug/deps")).length;
  await sleep(2000);
  check("ignored files that change for six seconds start no refresh", ipc.length === from, `${written} files; the page asked for ${asked(from)}`);
  check("and hardly any Git process", processes() - started <= 3, `${processes() - started} processes`);
  await shows("a tracked file of an ignored folder counts", () => write(repo, "target/kept.txt", "changed\n"), lists("", "Modified target/kept.txt"));

  // The same content written again: something is read, nothing moves. React writes the attributes of a field again at each
  // render, and ends on the same values: only what is not as it was before counts.
  await ev(`window.moved=[];window.observer=new MutationObserver((list)=>{
    const same=(m)=>m.type==='attributes'&&list.find((first)=>first.target===m.target&&first.attributeName===m.attributeName).oldValue===m.target.getAttribute(m.attributeName);
    moved.push(...list.filter((m)=>!same(m)).map((m)=>m.type+' '+(m.attributeName||'')+' '+(m.target.className||m.target.nodeName)));
  });observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true})`);
  from = ipc.length;
  write(repo, "target/kept.txt", "changed\n"); git(repo, "fetch", "-q", ".");
  await sleep(1500); await calm();
  check("a file written with the same content: one read, and the page does not move", calls(STATUS, from) === 1 && calls(SUMMARY, from) === 0 && await ev("return window.moved.join()") === "", `${asked(from)}; ${await ev("return window.moved.join()")}`);
  await ev("observer.disconnect()");

  // What the app does itself.
  const own = async (what, action, done) => {
    await calm();
    const from = ipc.length;
    await action();
    if (!await wait(done)) throw Error(`${what}: not done`);
    await sleep(2000);
    check(`${what}: no refresh after it`, calls(STATUS, from) === 0 && calls(SUMMARY, from) === 0, asked(from));
  };
  await own("staging a file", () => click(named("Stage target/kept.txt")), lists("Modified target/kept.txt", ""));
  await own("a commit", async () => { await type("commit-message", "In the app"); await click(button(".commit-composer", "Commit staged changes")); }, first("In the app"));
  write(repo, "a.txt", "changed\n"); await wait(lists("", "Modified a.txt"));
  await own("a stash", () => click(named("Stash all changes")), inSidebar("WIP on main"));
  await own("a draft being typed", async () => { await type("commit-message", "A draft"); await sleep(1500); }, `${id("commit-message")}.value==='A draft'`);
  check("no error", await alerted() === "", await alerted());
}

/** Many changes that count: few refreshes. */
async function burstsGroup() {
  const repo = create("project", { "a.txt": "a\n" });
  const many = Array.from({ length: 5000 }, (_, number) => `M 644 inline lib/${number % 100}/${number}.txt\ndata 2\nx\n`);
  fastImport(repo, `commit refs/heads/large\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 10\nMany files\nfrom ${head(repo)}\n${many.join("")}`);
  await openCalm(repo);
  let from;
  for (const [what, to] of [["a switch that makes 5,000 files", "large"], ["a switch that removes them", "main"]]) {
    from = ipc.length;
    await shows(what, () => git(repo, "switch", "-q", to), `document.querySelector('.branch-label').textContent==='${to}'&&${lists("", "")}`);
    await calm();
    // Once or twice; two more statuses when it takes over 10 s, for the page then shows that the index is locked (watch.rs).
    check("is read a few times", calls(STATUS, from) <= 4 && calls(SUMMARY, from) <= 2, asked(from));
  }

  from = ipc.length;
  const started = processes(), start = Date.now();
  for (let number = 0; Date.now() - start < 12000; number++) { write(repo, `src/${number % 50}/${number}.txt`, "new\n"); if (number % 20 === 0) await sleep(1); }
  const seen = calls(STATUS, from), count = `${UNSTAGED} .status-count`, files = git(repo, "ls-files", "-o", "--exclude-standard").split("\n").length;
  // After a burst, the last read comes in its turn: up to `PACE` later (watch.rs).
  const all = await wait(`document.querySelector(${JSON.stringify(count)}).textContent===${JSON.stringify(String(files))}`);
  await calm();
  const reads = ipc.slice(from).filter((call) => call.name === STATUS);
  check("twelve seconds of new files give a few reads, spaced out", seen >= 2 && seen <= 9, `${seen} reads, then ${reads.length - seen}; ${processes() - started} processes`);
  check("never two at the same time", reads.every((call, index) => !index || call.start >= reads[index - 1].end));
  check("the last one shows them all", all, `${await text(count)} of ${files}`);
  check("no error", await alerted() === "", await alerted());
}

/** The first row in sight of a list that scrolls, and how far it is from the top of the list. */
const sight = (list) => ev(`const list=document.querySelector(${JSON.stringify(list)}),top=list.getBoundingClientRect().top;
  const row=[...list.querySelectorAll('li')].find((row)=>row.getBoundingClientRect().top>=top);
  return row&&row.innerText.replace(/\\s+/g,' ').trim()+' @'+Math.round(row.getBoundingClientRect().top-top)`);
const scrollTo = (list, to) => ev(`const list=document.querySelector(${JSON.stringify(list)});list.scrollTop=${to};await new Promise((done)=>setTimeout(done,200));return list.scrollTop`);
/** `change` shows by itself, and leaves what is in sight in `list` where it is. */
async function keepsSight(what, list, change, expression) {
  const before = await sight(list), size = await ev(`return document.querySelector(${JSON.stringify(list)}).querySelectorAll('li').length`);
  change();
  const shown = await wait(expression);
  await calm(400);
  const after = await sight(list), now = await ev(`return document.querySelector(${JSON.stringify(list)}).querySelectorAll('li').length`);
  check(what, shown && before && before === after && now >= size, `${before} / ${after}; ${size} rows, then ${now}`);
}

async function stillGroup() {
  const names = Array.from({ length: 60 }, (_, number) => `file ${String(number).padStart(2, "0")}.txt`);
  const long = Array.from({ length: 300 }, (_, number) => `line ${number}`);
  const repo = create("project", { ...Object.fromEntries(names.map((name) => [name, `${name}\n`])), "long.txt": `${long.join("\n")}\n` });
  let input = "";
  for (let number = 1; number <= 1100; number++) input += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1700000000 + number * 60} +0000\ndata ${`Commit ${number}`.length}\nCommit ${number}\n${number === 1 ? `from ${head(repo)}\n` : ""}\n`;
  fastImport(repo, input);
  for (let number = 0; number < 40; number++) git(repo, "update-ref", `refs/heads/topic-${String(number).padStart(2, "0")}`, "main");
  for (const name of names) write(repo, name, "changed\n");
  await openCalm(repo);

  // What the user is doing: a message, a selection in it, the focus.
  await type("commit-message", "What I am writing");
  await ev(`${id("commit-message")}.setSelectionRange(5,9)`);
  const mine = "return [document.activeElement.id,document.activeElement.value,document.activeElement.selectionStart,document.activeElement.selectionEnd,document.querySelector('.activity').textContent].join('|')";
  const before = await ev(mine);
  await shows("a file made while a message is written", () => write(repo, "another.txt", "x\n"), `/another\\.txt/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`);
  check("the message, its selection, the focus and what is announced stay", await ev(mine) === before, await ev(mine));

  // The lists that scroll.
  await scrollTo(`${UNSTAGED} ul`, 400);
  await keepsSight("a file above those in sight does not move them", `${UNSTAGED} ul`, () => write(repo, "a first one.txt", "x\n"), `/a first one/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`);
  await scrollTo(".reference-sidebar", 900);
  await keepsSight("nor does a branch", ".reference-sidebar", () => git(repo, "branch", "a-first-one"), branch("a-first-one"));
  const more = "document.querySelector('.load-more')"; // the end of the list, once in sight, loads the next page by itself too
  while (await ev(`return !!${more}`)) {
    const count = await ev("return document.querySelectorAll('.commit-list li').length");
    await ev(`${more}?.click()`); await wait(`!${more}||document.querySelectorAll('.commit-list li').length>${count}`);
  }
  await calm();
  await scrollTo(".commit-history", 40000);
  await keepsSight("a commit made in a terminal does not move the history, nor cut it to its first page", ".commit-history", () => git(repo, "commit", "-q", "--allow-empty", "-m", "From a terminal"), first("From a terminal"));
  check("the message is still there", (await ev(mine)).startsWith("commit-message|What I am writing") || await ev(`return ${id("commit-message")}.value`) === "What I am writing", await ev(mine));
  await click("document.querySelectorAll('.commit-list .commit-subject')[800]"); await wait("document.querySelector('.commit-details h2')");
  const chosen = await text(".commit-details h2");
  await keepsSight("the commit selected further down stays selected, and in sight", ".commit-history", () => git(repo, "commit", "-q", "--allow-empty", "-m", "Another one"), first("Another one"));
  check("with its details", await text(".commit-details h2") === chosen && await ev("return document.querySelector('.commit-list [aria-current] .commit-subject')?.textContent") === chosen, `${chosen} / ${await text(".commit-details h2")}`);
  await escape();

  // The diff.
  write(repo, "long.txt", `${long.map((line, number) => number % 30 === 15 ? `${line} changed` : line).join("\n")}\n`);
  await click(named("View diff for long.txt")); await wait("document.querySelectorAll('.diff-hunk').length===10"); await calm();
  await ev("document.querySelectorAll('.diff-hunk')[6].querySelectorAll('.diff-line input')[1].click()");
  await ev("const view=document.querySelector('.diff-hunks');view.scrollTop=500;view.mark='same'");
  const diff = "const view=document.querySelector('.diff-hunks');return [view.mark,view.scrollTop,document.querySelectorAll('.diff-line-selected').length,document.querySelectorAll('.diff-hunk').length].join('|')";
  const shownDiff = await ev(diff);
  const from = ipc.length;
  git(repo, "commit", "-q", "--allow-empty", "-m", "Behind the diff");
  check("a commit made while a diff is open: the diff, its scroll and the lines selected in it stay", await readAgain(from) && await ev(diff) === shownDiff, `${shownDiff} / ${await ev(diff)}`);
  await shows("the file edited again: its diff follows", () => write(repo, "long.txt", `${long.map((line, number) => number % 30 === 15 || number === 210 ? `${line} changed` : line).join("\n")}\n`), "document.querySelectorAll('.diff-hunk').length===11");
  check("without going back to its top", /^same\|500\|/.test(await ev(diff)), await ev(diff));
  await shows("the file committed in a terminal: its diff closes", () => git(repo, "commit", "-q", "-m", "Long", "long.txt"), "document.querySelector('.commit-history')");
}

/** The views in which the user reads one file: its blame, its versions, and the search in the history (issue #64). */
async function viewsGroup() {
  const lines = Array.from({ length: 600 }, (_, number) => `line ${number}`), file = (list) => `${list.join("\n")}\n`;
  const second = lines.map((line, number) => number % 10 === 5 ? `${line} changed` : line);
  const repo = create("project", { "long.txt": file(lines) });
  commit(repo, "Second", { "long.txt": file(second) });
  write(repo, "long.txt", file([...second, "the end"]));
  await openCalm(repo);
  const VIEW = ".blame-view .diff-hunks", FOCUSED = "document.activeElement.closest('.blame-block')?.querySelector('.diff-text').textContent";
  const line = () => ev(`const top=document.querySelector('${VIEW}').getBoundingClientRect().top,line=[...document.querySelectorAll('${VIEW} .diff-line')].find((line)=>line.getBoundingClientRect().top>=top);
    return [line.querySelector('.diff-text').textContent,line.getBoundingClientRect().top-top]`);
  const blamed = (what) => `[...document.querySelectorAll('${VIEW} .diff-text')].some((line)=>line.textContent===${JSON.stringify(what)})`;

  await openMenu(named("View diff for long.txt")); await choose("Blame file"); await wait(blamed("line 3")); await calm();
  await scrollTo(VIEW, 6000); await wait(blamed("line 330"));
  await ev(`[...document.querySelectorAll('${VIEW} .blame-commit')].find((commit)=>commit.closest('.blame-block').querySelector('.diff-text').textContent==='line 336').focus({preventScroll:true})`);
  // The file is changed in an editor, whose window is then the active one (issue #137).
  const editor = spawn(target.exe, [], { env: { ...env, WEBVIEW2_USER_DATA_FOLDER: join(work, "editor") }, stdio: "ignore" }); editor.unref();
  process.prependOnceListener("exit", () => spawnSync("taskkill", ["/T", "/F", "/PID", String(editor.pid)]));
  const behind = await wait("!document.hasFocus()", 15000);
  // The page notes whenever it shows no line.
  await ev(`window.flashes=0;new MutationObserver(()=>{if(!document.querySelector('${VIEW} .diff-line'))window.flashes++}).observe(document.querySelector('.blame-view'),{childList:true,subtree:true})`);
  let before = [await line(), await ev(`return ${FOCUSED}`)], from = ipc.length;
  write(repo, "long.txt", file([...lines.slice(0, 50).map((line) => `new ${line}`), ...second, "the end"]));
  for (const end = Date.now() + 60000; Date.now() < end && !ipc.slice(from).some((call) => call.name === "blame_file" && call.end); await sleep(50)) { /* not yet */ }
  await calm(700);
  const after = [await line(), await ev(`return ${FOCUSED}`)];
  await scrollTo(VIEW, 0);
  check("a file edited again, whose status stays the same: its blame follows", await wait(blamed("new line 3")), asked(from));
  check("the lines in sight stay where they are", after[0][0] === before[0][0] && Math.abs(after[0][1] - before[0][1]) < 2, `${before[0]} / ${after[0]}`);
  check("so does the focus, behind another window", after[1] === before[1], `${before[1]} / ${after[1]}${behind ? "" : ", no other window came to the front"}`);
  check("the blame never went away", await ev("return window.flashes") === 0, await ev("return window.flashes"));
  await click(id("blame-close"));

  git(repo, "commit", "-q", "-am", "Third"); await wait(first("Third")); await calm();
  await click("document.querySelectorAll('.commit-list .commit-subject')[0]"); await openMenu("document.querySelector('.commit-file')"); await choose("File history");
  const version = "document.querySelector('.version-list [aria-pressed=true]')?.textContent", versions = "document.querySelectorAll('.version-list .commit-subject').length";
  await wait(`${versions}===3&&document.querySelector('.file-history .diff-line')`); await calm();
  await ev("document.querySelector('.file-history .diff-hunks').mark='same'");
  await shows("a commit made in a terminal: the file has one version more", () => commit(repo, "Fourth", { "long.txt": file(second) }), `${versions}===4`);
  check("the one being read stays, with its diff", await ev(`return ${version}`) === "Third" && await ev("return document.querySelector('.file-history .diff-hunks').mark") === "same", await ev(`return ${version}`));
  await escape(); await escape();

  await click(named("Search commits")); await cdp("Input.insertText", { text: "r" }); await wait("/^1 of 2/.test(document.querySelector('.history-search .status-count').textContent)");
  await key("Enter", "Enter", 13); await wait("/^2 of 2/.test(document.querySelector('.history-search .status-count').textContent)"); await calm();
  const shown = "document.querySelector('.commit-found-shown .commit-subject')?.textContent", was = await ev(`return ${shown}`);
  await shows("a commit made while a search is open is searched too", () => git(repo, "commit", "-q", "--allow-empty", "-m", "Another"), "/^3 of 3/.test(document.querySelector('.history-search .status-count').textContent)");
  check("the search stays on its result, and the focus in its field", await ev(`return ${shown}`) === was && await ev("return document.activeElement.id+document.activeElement.value") === "history-searchr", `${was} / ${await ev(`return ${shown}`)}`);
  await untouched();
}

/** The user is in the middle of something. */
async function busyGroup() {
  const names = Array.from({ length: 20 }, (_, number) => `file ${10 + number}.txt`);
  const repo = create("project", Object.fromEntries(names.map((name) => [name, `${name}\n`])));
  for (const subject of ["One", "Two", "Three"]) git(repo, "commit", "-q", "--allow-empty", "-m", subject);
  for (const name of names) write(repo, name, "changed\n");
  await openCalm(repo);

  // The focus, on a row that goes.
  await ev(`${named("Stage file 10.txt")}.focus()`);
  await shows("the file with the focus goes", () => git(repo, "checkout", "-q", "--", "file 10.txt"), `!${named("Stage file 10.txt")}`);
  check("the focus goes to the next one, where a key changes nothing", await ev("return document.activeElement.getAttribute('aria-label')") === "View diff for file 11.txt", await ev("return document.activeElement.getAttribute('aria-label')||document.activeElement.outerHTML.slice(0,80)"));

  // In the middle of something.
  await click(button(".branches-group", "New branch…")); await wait("document.querySelector('dialog[open]')"); await calm();
  let from = ipc.length;
  write(repo, "during a dialog.txt", "x\n"); await sleep(2000);
  check("nothing is read while a dialog is open", ipc.length === from, asked(from));
  await escape(); await closed();
  check("then it shows", await wait(`/during a dialog/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`)); await calm();
  const { x, y } = await ev("const {right,y}=document.querySelector('.commit-history-heading').getBoundingClientRect();return {x:right-80,y:y+5}");
  const mouse = (type, buttons) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
  await mouse("mousePressed", 1);
  from = ipc.length;
  write(repo, "during a drag.txt", "x\n"); await sleep(2000);
  check("nor while the button of the mouse is held", ipc.length === from, asked(from));
  await mouse("mouseReleased", 0);
  check("then it shows", await wait(`/during a drag/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`));

  // The dialog of the interactive rebase (issue #62), with commits moved and a message typed: even the return to the window
  // changes nothing in it.
  await click("document.querySelectorAll('.commit-list .commit-subject')[3]"); await openMore(".commit-actions"); await choose("Interactive rebase…");
  const steps = `${DIALOG} .rebase-steps li`;
  await wait(`document.querySelectorAll('${steps}').length>1`); await calm();
  await ev(`[...document.querySelectorAll('${steps} .rebase-handle')].at(-1).focus()`); await key("ArrowUp", "ArrowUp", 38);
  await ev(`const list=document.querySelector('${steps} select');list.value='reword';list.dispatchEvent(new Event('change',{bubbles:true}))`);
  await wait(`document.querySelector('${steps} textarea')`);
  await ev(`const box=document.querySelector('${steps} textarea');box.focus();box.select()`); await cdp("Input.insertText", { text: "A better message" });
  await ev(`document.querySelector('${steps} textarea').setSelectionRange(2,8)`);
  const plan = `return [...document.querySelectorAll('${steps}')].map((row)=>row.querySelector('select').value+' '+(row.querySelector('textarea')?.value??row.querySelector('span').textContent)).join()+' | '+document.activeElement.tagName+' '+document.activeElement.selectionStart+'-'+document.activeElement.selectionEnd`;
  const planned = await ev(plan);
  from = ipc.length;
  write(repo, "during a rebase plan.txt", "x\n"); git(repo, "branch", "during-a-rebase-plan"); await sleep(2000);
  check("nor while a rebase is prepared", ipc.length === from, asked(from));
  await gainFocus();
  check("coming back to the window then keeps its order, what is typed and the focus", await readAgain(from) && await ev(`return !!${branch("during-a-rebase-plan")}`) && await ev(plan) === planned, `${planned} / ${await ev(plan)}`);
  await escape(); await escape(); // the dialog, then the commit

  // An error that the user has not read yet.
  await calm();
  write(repo, "file 12.txt", "changed again\n"); await calm();
  writeFileSync(join(repo, ".git", "index.lock"), "");
  await click(named("Stage file 13.txt"));
  await wait(`document.querySelector('.status-column [role=alert]')`);
  const error = await alerted();
  rmSync(join(repo, ".git", "index.lock")); write(repo, "after the error.txt", "x\n");
  await wait(`/after the error/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).innerText)`);
  check("an error stays until the user does something", error !== "" && await alerted() === error, `${error} / ${await alerted()}`);
}

const NO_LONGER = "This repository can no longer be watched. Changes made elsewhere show when you come back to this window";
async function limitsGroup() {
  const repo = create("project", { "a.txt": "a\n", "folder/b.txt": "b\n" }), other = create("other", { "o.txt": "o\n" });
  const linked = join(work, "linked");
  git(repo, "worktree", "add", "-q", linked);
  await openCalm(linked);
  await shows("a linked worktree: a file", () => write(linked, "a.txt", "changed\n"), lists("", "Modified a.txt"));
  await shows("its index, kept elsewhere", () => git(linked, "add", "."), lists("Modified a.txt", ""));
  await shows("a commit", () => git(linked, "commit", "-q", "-m", "In the worktree"), first("In the worktree"));
  await shows("a branch made from the other worktree", () => git(repo, "branch", "there"), branch("there"));

  // Another repository takes its place, whichever is read first: a refresh of the one before may still run.
  const wrong = await ev(`const call=window.__TAURI_INTERNALS__.invoke,[before,after]=${JSON.stringify([linked, other])};let wrong=0;
    for(let round=0;round<6;round++){const late=call('open_repository',{path:before});await new Promise((done)=>setTimeout(done,20));await Promise.all([late,call('open_repository',{path:after})]);
      await call('refresh_repository_status',{path:after}).catch(()=>wrong++)}return wrong`);
  check("the last repository asked for is the open one", wrong === 0, `${wrong} of 6 rounds went wrong`);
  await openCalm(repo);
  const from = ipc.length;
  write(linked, "a.txt", "nobody looks\n"); await sleep(2000);
  check("the worktree that was open before is no longer watched", ipc.length === from, asked(from));
  git(repo, "worktree", "remove", "--force", linked);
  check("its folder can be removed", !existsSync(linked)); await calm();
  await shows("a folder of the open repository can be renamed", () => renameSync(join(repo, "folder"), join(repo, "renamed")), `/renamed\\/b\\.txt/.test(document.querySelector(${JSON.stringify(UNSTAGED)}).textContent)`);

  // The folder of the repository can be renamed: the watch goes with it.
  const away = join(work, "away"), alert = "document.querySelector('.status-column [role=alert]')";
  await openCalm(other);
  renameSync(other, away);
  await gainFocus();
  check("the folder of the repository can be renamed; coming back to the window says what is wrong", await wait(alert), await alerted());
  renameSync(away, other);
  await gainFocus(); await wait(`!${alert}`); await calm();
  await shows("renamed back, it is still followed", () => write(other, "o.txt", "changed\n"), lists("", "Modified o.txt"));

  // It goes for good.
  await ev("window.activities=[];new MutationObserver(()=>window.activities.push(document.querySelector('.activity').textContent)).observe(document.querySelector('.activity'),{childList:true,characterData:true,subtree:true})");
  cpSync(other, away, { recursive: true }); rmSync(other, { recursive: true });
  check("a repository that is removed: the page says once, quietly, that it no longer follows it", await said(NO_LONGER) && await alerted() === "", `${await text(".activity")} / ${await alerted()}`);
  await sleep(1500);
  const logged = readFileSync(join(work, "app-data", "logs", "gitmiro.log"), "utf8").trim().split("\n").at(-1);
  check("the log says why (debug build)", /ERROR Could not go on watching the repository \| ".*other" \| ".+"$/.test(logged), logged);
  check("once", await ev(`return window.activities.filter((text)=>text===${JSON.stringify(NO_LONGER)}).length`) === 1, await ev("return window.activities.join(' | ')"));
  await shot("no-longer-watched");
  await gainFocus();
  check("coming back to the window says what is wrong", await wait(alert), await alerted());
  renameSync(away, other); write(other, "new.txt", "new\n");
  await sleep(1500);
  check("put back, it is not followed", await ev(`return ${lists("", "Modified o.txt")}`));
  await gainFocus();
  check("but the return to the window still reads it", await wait(`${lists("", "Added new.txt,Modified o.txt")}&&!${alert}`), await alerted());
  await openCalm(other);
  await shows("and opening it again follows it", () => write(other, "o.txt", "o\n"), lists("", "Added new.txt"));
}

/** The processor time of the app and of its WebView, in milliseconds. */
function processorTime() {
  const script = `$all=Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime,Name;$own=$all|Where-Object ProcessId -eq ${app.pid};`
    + `$view=$all|Where-Object ParentProcessId -eq ${app.pid}|Where-Object Name -like 'msedgewebview2*';$views=@($view)+@($all|Where-Object {$_.ParentProcessId -in @($view).ProcessId});`
    + "$time={param($list)[long](($list|ForEach-Object {$_.KernelModeTime+$_.UserModeTime}|Measure-Object -Sum).Sum/10000)};\"$(& $time $own) $(& $time $views)\"";
  const [rust, webview] = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).trim().split(" ").map(Number);
  if (!(rust > 0 && webview > 0)) throw Error("the processor time cannot be read");
  return { rust, webview };
}
async function measuresGroup() {
  const repo = process.env.GITMIRO_BIG;
  if (!repo) return console.log("GITMIRO_BIG is not set: nothing to measure");
  await openCalm(repo);
  const watch = ipc.find(({ name }) => name === "watch_repository"), status = ipc.find(({ name }) => name === STATUS);
  const files = execFileSync("git", ["-C", repo, "ls-files"], { env, encoding: "utf8", maxBuffer: 1e8 }).trimEnd().split("\n").length;
  console.log(`     ${files} files: watched in ${watch.end - watch.start} ms; a status takes ${status.end - status.start} ms`);

  const burst = async (what, folder, seconds) => {
    await calm();
    const from = ipc.length, started = processes(), before = processorTime(), start = Date.now();
    // Another process writes, as fast as it can.
    const writer = spawn(process.execPath, ["-e", "const fs=require('fs'),[,folder,seconds]=process.argv;let n=0;for(const end=Date.now()+seconds*1000;Date.now()<end;n++){if(n%100===0)fs.mkdirSync(`${folder}/${n/100}`,{recursive:true});fs.writeFileSync(`${folder}/${Math.floor(n/100)}/${n}.o`,'x'.repeat(2000))}console.log(n)", folder, String(seconds)]);
    let count = ""; writer.stdout.on("data", (chunk) => { count += chunk; });
    await new Promise((done) => writer.once("close", done));
    const took = Date.now() - start, after = processorTime();
    console.log(`     ${what}: ${count.trim()} files in ${took} ms; GitMiro ${Math.round(after.rust - before.rust)} ms of processor, its WebView ${Math.round(after.webview - before.webview)} ms; ${processes() - started} Git processes; the page asked for ${asked(from)}`);
    await sleep(2000);
    return { rust: after.rust - before.rust, took, reads: calls(STATUS, from) };
  };
  await burst("nothing", join(work, "elsewhere"), 10);
  const ignored = await burst("a build in an ignored folder", join(repo, "target", "burst"), 10);
  check("a build in an ignored folder takes little of the processor", ignored.rust < ignored.took * 0.25, `${Math.round(ignored.rust)} ms in ${ignored.took} ms`);
  rmSync(join(repo, "target", "burst"), { recursive: true });
  await burst("files that count", join(repo, "burst"), 10);
  rmSync(join(repo, "burst"), { recursive: true });
}

await main(fileURLToPath(import.meta.url), { files: filesGroup, refs: refsGroup, operations: operationsGroup, submodules: submodulesGroup, quiet: quietGroup, bursts: burstsGroup, still: stillGroup, views: viewsGroup, busy: busyGroup, limits: limitsGroup, measures: measuresGroup });
