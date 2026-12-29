// GM-111 Windows E2E of the operation banner, its confirmations and its results, on a real Tauri Release executable and
// real Git repositories made in an isolated temporary folder. Nothing is mocked and no network is used but the loopback
// DevTools port. The six groups are independent: without a group name they run side by side, each in its own process.
// Usage: node docs/gm111/e2e-operations.mjs <release-exe> <shotsDir> [merge|rebase|recovery|others|layout|identity]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkDir } from "../gm89/e2e-workdir.mjs";

const GROUPS = ["merge", "rebase", "recovery", "others", "layout", "identity"];
const [exe, shots, group, ...rest] = process.argv.slice(2);
if (!shots || rest.length || (group && !GROUPS.includes(group)) || !existsSync(exe) || !statSync(exe).isFile()) {
  console.error("usage: node docs/gm111/e2e-operations.mjs <release-exe> <shotsDir> [merge|rebase|recovery|others|layout|identity]");
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
if (!group) {
  const codes = await Promise.all(GROUPS.map((name) => new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), exe, shots, name], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.on("close", (code) => { console.log(`== ${name}\n${text.trimEnd()}`); resolve(code); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}

// Fixture paths show in the captures: a neutral root keeps the Windows user name out of them.
const neutral = join(parse(process.cwd()).root, "gitmiro-e2e");
mkdirSync(neutral, { recursive: true });
process.env.TEMP = process.env.TMP = neutral;
const { work, gitConfig, webviewData, cleanup } = createWorkDir();
process.once("exit", () => { cleanup(); try { rmdirSync(neutral); } catch { /* used by another group */ } });
// The identity group starts with no author at all; useConfigOnly keeps Git from guessing one from the machine.
const IDENTITY = group === "identity" ? "[user]\n\tuseConfigOnly = true\n" : "[user]\n\tname = GM-111\n\temail = gm111@example.invalid\n";
writeFileSync(gitConfig, `${IDENTITY}[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n\teditor = true\n[init]\n\tdefaultBranch = main\n`);
const env = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
delete env.GIT_ASKPASS;
const run = (cwd, argv, extra = {}) => spawnSync("git", ["-C", cwd, ...argv], { encoding: "utf8", env: { ...env, ...extra } });
const git = (cwd, ...argv) => {
  const done = run(cwd, argv);
  if (done.status !== 0) throw Error(`git ${argv.join(" ")}: ${done.stderr}${done.stdout}`);
  return done.stdout.trim();
};
const write = (repo, path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const commit = (repo, message, files) => {
  for (const [path, text] of Object.entries(files)) write(repo, path, text);
  git(repo, "add", "-A"); git(repo, "-c", "user.name=GM-111", "-c", "user.email=gm111@example.invalid", "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};
const create = (name, files) => { const repo = join(work, name); mkdirSync(repo); git(repo, "init", "-q"); commit(repo, "Base", files); return repo; };
const head = (repo) => git(repo, "rev-parse", "HEAD");
/** Everything a preview must leave alone: HEAD, refs, index and worktree, operation files. */
const state = (repo) => JSON.stringify([head(repo), git(repo, "for-each-ref"), git(repo, "ls-files", "-s"), git(repo, "status", "--porcelain=v2"),
  readdirSync(join(repo, ".git")).filter((name) => name !== "index").sort(), existsSync(join(repo, ".git/MERGE_MSG")) && readFileSync(join(repo, ".git/MERGE_MSG"), "utf8")]);

const port = await new Promise((resolve) => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let app, ws, seq = 1;
const pending = new Map();
const ipc = []; // the Tauri commands the page called, from the WebView's own network log
const cdp = (method, params = {}) => new Promise((resolve) => { const id = seq++; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
async function launch() {
  app = spawn(exe, [], { env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: webviewData }, stdio: "ignore" });
  let url;
  for (let i = 0; i < 150 && !url; i++) {
    try { url = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((page) => page.type === "page")?.webSocketDebuggerUrl; } catch { /* not listening yet */ }
    if (!url) await sleep(200);
  }
  if (!url) throw Error("No WebView2 DevTools page");
  ws = new WebSocket(url);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(Error("DevTools connect failed")); });
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    else if (message.method === "Network.requestWillBeSent" && message.params.request.method === "POST") {
      const at = message.params.request.url.match(/^http:\/\/ipc\.localhost\/(.+)$/);
      if (at) ipc.push(decodeURIComponent(at[1]));
    }
  };
  for (const domain of ["Runtime", "Page", "Network"]) await cdp(`${domain}.enable`);
  await wait("document.querySelector('.titlebar')");
  // Kept for `refocus`: how the page hears that its window got the focus.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(url,options)=>{if(/event(%7C|\\|)listen$/.test(String(url))){const {event,handler}=JSON.parse(options.body);if(event==='tauri://focus')window.focusListener=handler}return real(url,options)}})()" });
}
async function ev(code) {
  const { result } = await cdp("Runtime.evaluate", { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
async function wait(expression, timeout = 60000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) { try { if (await ev(`return !!(${expression})`)) return true; } catch { /* reloading */ } }
  return false;
}
const id = (name) => `document.getElementById(${JSON.stringify(name)})`;
const text = (selector) => ev(`return document.querySelector(${JSON.stringify(selector)})?.innerText??''`);
const flat = (value) => value.replace(/\s+/g, " ").trim();
const focused = () => ev("return document.activeElement?.id||document.activeElement?.tagName");
const enabled = (name) => `(${id(name)}&&!${id(name)}.disabled)`;
async function press(name) { if (!await wait(enabled(name))) throw Error(`${name} is not available`); await ev(`${id(name)}.focus();${id(name)}.click()`); }
async function key(name, code = name, vk = 0, more = {}) {
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: vk, ...more });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: vk });
}
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` -> ${detail.trim()}` : ""}`); };
async function theme(name) {
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: name }] });
  await wait(`document.documentElement.dataset.theme===${JSON.stringify(name)}`);
}
async function shot(name) {
  for (const mode of ["light", "dark"]) {
    await theme(mode); await sleep(200);
    const { result } = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shots, `gm111-${name}-${mode}.png`), Buffer.from(result.data, "base64"));
  }
}
async function openRepository(repo) {
  await ev(`localStorage.removeItem('gitmiro.tabs');localStorage.setItem('gitmiro.recentRepositories',JSON.stringify([${JSON.stringify(repo)}]))`);
  await cdp("Page.reload"); await sleep(200);
  await wait("document.querySelector('.recent-repository')");
  await ev("document.querySelector('.recent-repository').click()");
  if (!await wait("document.querySelector('.repository-layout')")) throw Error(`cannot open ${repo}`);
  await wait("document.querySelector('.commit-target-button')&&!/Reading (the )?(branches|remotes|tags)/.test(document.querySelector('.reference-sidebar').innerText)");
}
/** Tells the page that its window got the focus, which makes it read the repository again; the desktop keeps its own (issue #111). */
async function refocus() {
  await ev("const id=window.focusListener,event={event:'tauri://focus',id:0,payload:null},tauri=window.__TAURI_INTERNALS__;if(tauri.runCallback)tauri.runCallback(id,event);else window['_'+id](event)");
}
const prepared = () => wait("document.querySelector('.operation-dialog #operation-dialog-text:not([role=status])')");
async function openDialog(action) { await press(`operation-${action}`); await prepared(); }
async function confirm({ acknowledge = false } = {}) {
  if (acknowledge) await ev(`${id("operation-acknowledge")}.click()`);
  await press("operation-confirm");
  return wait(`!document.querySelector('.operation-dialog')&&document.querySelector('.operation-result')`, 30000);
}
const banner = () => text(".operation-banner");
/** The dialog as laid out: footer, buttons and acknowledgement in view without scrolling, which elements scroll, and
 * whether anything is wider than the dialog. */
const dialogLayout = () => ev(`const d=document.querySelector('.operation-dialog'),b=d.querySelector('.operation-dialog-body'),dr=d.getBoundingClientRect();
  const inView=(e)=>{if(!e)return null;const r=e.getBoundingClientRect();return r.height>0&&r.top>=dr.top&&r.bottom<=Math.min(dr.bottom,innerHeight)&&r.left>=dr.left&&r.right<=Math.min(dr.right,innerWidth)};
  const scrollers=[...d.querySelectorAll('*'),d].filter((e)=>{const o=getComputedStyle(e).overflowY;return (o==='auto'||o==='scroll')&&e.scrollHeight>e.clientHeight+1}).map((e)=>e.className||e.tagName);
  return {footer:inView(d.querySelector('footer')),cancel:inView(d.querySelector('#operation-cancel')),confirm:inView(d.querySelector('#operation-confirm')),
    ack:inView(d.querySelector('#operation-acknowledge')),bodyTop:b.scrollTop,scrollers,wide:d.scrollWidth>d.clientWidth||b.scrollWidth>b.clientWidth}`);
/** Footer, Cancel, confirmation and (when reinforced) acknowledgement in view at the top of the body; one scroller at most. */
const dialogFits = (m, reinforced = true) => m.footer && m.cancel && m.confirm && (!reinforced || m.ack) && m.bodyTop === 0 && !m.wide
  && m.scrollers.every((name) => name === "operation-dialog-body");
const result = () => text(".operation-result");
const LONG = `src/${"a-rather-long-folder-name/".repeat(5)}component-with-a-very-long-file-name-that-has-to-stay-readable.config.txt`;

async function mergeGroup() {
  const files = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`generated/file-${index}.txt`, "base\n"]));
  const repo = create("merge", { "readme.txt": "base\n", [LONG]: "base\n", "kept.txt": "base\n", ...files });
  git(repo, "switch", "-q", "-c", "topic");
  const topic = commit(repo, "Reword the introduction", { "readme.txt": "topic\n", [LONG]: "topic\n", ...Object.fromEntries(Object.keys(files).map((path) => [path, "topic\n"])) });
  git(repo, "switch", "-q", "main");
  const main = commit(repo, "Shorten the introduction", { "readme.txt": "main\n", [LONG]: "main\n" });
  run(repo, ["merge", "topic"]);
  await openRepository(repo);

  let shown = await banner();
  check("merge: banner with operation, branch, commit and conflicts", /Merge in progress/.test(shown) && /Merging topic into main/.test(shown) && /2 conflicts/.test(shown) && /2 files still have conflicts\. Resolve them, then continue the merge\./.test(shown), flat(shown));
  check("merge: no progress is invented and there is no Skip", !/Step|left, this/.test(shown) && !await ev(`return !!${id("operation-skip")}`));
  check("merge: Continue waits for the conflicts and says why", await ev(`return ${id("operation-continue")}.disabled`)
    && /2 conflicts left/.test(await ev(`return ${id("operation-continue-reason")}.textContent`))
    && await ev(`return ${id("operation-continue")}.getAttribute('aria-describedby')==='operation-continue-reason'`));
  check("merge: the banner takes two lines while its details are folded", await ev("return document.querySelector('.operation-banner').getBoundingClientRect().height") <= 70 && !/MERGE_HEAD/.test(shown),
    `${await ev("return Math.round(document.querySelector('.operation-banner').getBoundingClientRect().height)")}px`);
  check("merge: no commit is offered", !await ev(`return !!document.querySelector('#commit-message,.commit-composer')`));
  const card = flat(await text(".attention-card"));
  check("merge: what is left to do is beside the history: the files in conflict, and how to go on", /^2 files in conflict/.test(card) && /readme\.txt/.test(card) && /Resolve conflicts/.test(card)
    && /Then Continue finishes the operation\./.test(await text("[aria-label='Unstaged changes']")) && await ev("return document.querySelector('.commit-history').checkVisibility()"), card);
  await shot("merge-banner");
  await ev("document.querySelector('.operation-banner .operation-toggle').focus()");
  await key("Enter", "Enter", 13, { text: "\r" });
  check("details: the keyboard opens them, with the conflicted files and Git's markers", await wait(`${id("operation-details")}`) && await ev("return document.querySelector('.operation-banner .operation-toggle').getAttribute('aria-expanded')==='true'")
    && /MERGE_HEAD/.test(await text("#operation-details")) && /Reword the introduction/.test(await text("#operation-details"))
    && await ev(`return [...document.querySelectorAll('#operation-details [title]')].some((e)=>e.title===${JSON.stringify(topic)})`) && await ev(`return document.querySelectorAll('#operation-details li').length===2`));
  await key("Tab", "Tab", 9); await key("Tab", "Tab", 9); // past Abort; Continue waits
  check("details: Tab reaches the Resolve button of a conflicted file", /^Resolve /.test(await ev("return document.activeElement?.getAttribute('aria-label')??''")), await ev("return document.activeElement?.getAttribute('aria-label')??document.activeElement?.tagName"));
  await shot("merge-details");
  await ev("document.querySelector('.operation-banner .operation-toggle').click()");

  await press("operation-resolve");
  check("merge: Resolve opens the existing resolver and gives it the focus", await wait("document.activeElement?.id==='conflict-blocks-title'"), await focused());
  check("merge: the banner stays above the resolver, which names its sides by operation", /Merge in progress/.test(await banner()) && /incoming is the merged commit/.test(await text(".conflict-view")));
  check("merge: the files in conflict are listed beside the open one, in the place of the side panel", await ev("return document.querySelectorAll('.conflicted-files li').length===2&&!document.querySelector('.reference-sidebar').checkVisibility()&&!document.querySelector('.status-column').checkVisibility()"));
  await shot("merge-resolver");

  const before = state(repo);
  ipc.length = 0;
  await openDialog("abort");
  check("abort: Cancel has the first focus", await focused() === "operation-cancel", await focused());
  check("abort: reinforced, off until acknowledged", await ev(`return ${id("operation-confirm")}.disabled&&!!${id("operation-acknowledge")}`));
  check("abort: the conflicted files are possible losses, long path whole", await ev(`const s=document.querySelector('.operation-effects-possible');return s.innerText.includes(${JSON.stringify(LONG)})&&s.innerText.includes('Possible loss')`));
  check("abort, 2 files: summary with the no-backup warning, footer and acknowledgement in view, one scroller", /Possible loss: conflicted files \(2 files\)\./.test(await text(".operation-risks"))
    && /GitMiro does not create a backup\. Discarded changes may be unrecoverable\./.test(await text(".operation-risks")) && dialogFits(await dialogLayout()), JSON.stringify(await dialogLayout()));
  await shot("merge-abort");
  await key("Tab", "Tab", 9, { modifiers: 8 });
  const back = await focused();
  await key("Tab", "Tab", 9);
  check("abort: Shift+Tab and Tab move inside the dialog", await ev("return !!document.activeElement.closest('dialog')") && back !== "operation-cancel" && await focused() === "operation-cancel", `${back}, ${await focused()}`);
  await key("F6", "F6", 117);
  check("abort: F6 does not leave the dialog", await ev("return !!document.activeElement.closest('dialog')"));
  await key("Escape", "Escape", 27);
  check("abort: Escape cancels and the focus returns to its button", await wait("!document.querySelector('dialog[open]')&&document.activeElement?.id==='operation-abort'"), await focused());
  check("abort: a preview changes nothing", state(repo) === before && ipc.includes("prepare_operation_action") && !ipc.includes("confirm_operation_action"));

  for (const path of ["readme.txt", LONG]) {
    write(repo, path, "resolved in an editor\n");
    await ev(`document.querySelector(${JSON.stringify(`[aria-label="Stage resolution for ${path}"]`)}).click()`);
    await wait(`!document.querySelector(${JSON.stringify(`[aria-label="Stage resolution for ${path}"]`)})&&!document.querySelector('.status-action:disabled')`);
  }
  check("merge: files resolved outside enable Continue without running it", await wait(enabled("operation-continue")) && head(repo) === main && !ipc.includes("confirm_operation_action"));

  write(repo, ".git/hooks/pre-commit", "#!/bin/sh\necho 'rejected by https://bob:gm111-secret@example.invalid/policy' >&2\nexit 1\n");
  await openDialog("continue");
  check("continue: Cancel has the first focus, the message can be edited", await focused() === "operation-cancel" && /Merge branch 'topic'/.test(await ev(`return ${id("operation-message")}.value`)));
  await shot("merge-continue");
  await ev(`${id("operation-message")}.focus();${id("operation-message")}.select()`);
  await cdp("Input.insertText", { text: "Merge the introduction" });
  await key("Enter", "Enter", 13, { text: "\r" });
  await key("Enter", "Enter", 13, { modifiers: 2 });
  check("continue: Enter and Ctrl+Enter in the message confirm nothing", await ev(`return !!${id("operation-confirm")}`) && !ipc.includes("confirm_operation_action"));
  await confirm();
  check("hook: the failure is told, HEAD did not move", /hook/i.test(await result()) && !/completed/.test(await result()) && head(repo) === main, (await result()).replace(/\s+/g, " ").slice(0, 160));

  check("hook: the title says the merge could not continue, the cause is the hook", /Merge could not continue/.test(await result()) && /The pre-commit hook failed\./.test(await result()) && !/author name/.test(await result()));
  await ev("document.querySelector('.operation-result .operation-toggle').click()");
  check("hook: Git's output opens on demand, its credential masked", await wait("document.querySelector('#operation-output')") && !await ev("return document.body.textContent.includes('gm111-secret')")
    && await ev("return document.querySelector('#operation-output').textContent.includes('https://***@example.invalid')"));
  await shot("merge-hook-failed");
  const opened = ipc.filter((name) => name === "read_repository").length;
  await press("operation-refresh"); await wait(enabled("operation-refresh")); await sleep(1500);
  check("hook: the result survives a refresh, which runs nothing again", ipc.filter((name) => name === "read_repository").length > opened && /hook/i.test(await result()) && ipc.filter((name) => name === "confirm_operation_action").length === 1);

  rmSync(join(repo, ".git/hooks/pre-commit"));
  await openDialog("continue");
  await ev(`${id("operation-message")}.focus();${id("operation-message")}.select()`);
  await cdp("Input.insertText", { text: "Merge the introduction" });
  ipc.length = 0;
  await ev(`const b=${id("operation-confirm")};b.click();b.click()`);
  await wait("!document.querySelector('.operation-dialog')&&document.querySelector('.operation-result')", 30000);
  check("continue: a double click confirms once", ipc.filter((name) => name === "confirm_operation_action").length === 1);
  check("continue: one merge commit with the edited message", git(repo, "log", "-1", "--format=%P|%s") === `${main} ${topic}|Merge the introduction`, git(repo, "log", "-1", "--format=%P|%s"));
  check("continue: result shown and focused, banner gone, commit panel back, history read again", /Merge completed/.test(await result()) && await focused() === "operation-result-title"
    && await banner() === "" && await ev(`return !!${id("commit-message")}`) && /Merge the introduction/.test(await text(".history-panel")));
  await shot("merge-completed");
}

const bulk = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`bulk/${"nested-folder/".repeat(4)}tracked-file-${String(index).padStart(3, "0")}.txt`, "base\n"]));
const setUp = (name) => {
  const repo = create(name, { "a.txt": "base\n", "c.txt": "base\n", ...bulk });
  git(repo, "switch", "-q", "-c", "topic");
  const ids = [commit(repo, "First change", { "a.txt": "topic\n" }), commit(repo, "Second change", { "b.txt": "topic\n" }),
    commit(repo, "Third change", { "c.txt": "topic\n" }), commit(repo, "Fourth change", { "d.txt": "topic\n" })];
  git(repo, "switch", "-q", "main"); commit(repo, "Main moved", { "a.txt": "main\n", "c.txt": "main\n" });
  git(repo, "switch", "-q", "topic");
  return { repo, ids };
};
async function rebaseGroup() {
  const { repo, ids } = setUp("rebase");
  run(repo, ["rebase", "main"]);
  await openRepository(repo);
  let shown = await banner();
  check("rebase: progress, branch and stopped commit", /Rebase in progress/.test(shown) && /Step 1 of 4/.test(shown) && /Rebasing topic onto main/.test(shown) && /Commit 1 of 4 stopped on a conflict\./.test(shown), flat(shown));
  const steps = () => ev("return [...document.querySelectorAll('.rebase-progress li')].map((li)=>li.innerText.replace(/\\s+/g,' ').trim())");
  check("rebase: its commits take the place of the history, with the one it is at", JSON.stringify(await steps()) === JSON.stringify(["! First change Stopped here, waiting for you", "Second change Waiting", "Third change Waiting", "Fourth change Waiting"])
    && await ev("return !document.querySelector('.commit-history').checkVisibility()&&!document.querySelector('.reference-sidebar').checkVisibility()"), JSON.stringify(await steps()));
  await press("rebase-history");
  check("rebase: the history and the side panel are one click away, and the steps too", await ev("return document.querySelector('.commit-history').checkVisibility()&&document.querySelector('.reference-sidebar').checkVisibility()&&!document.querySelector('.rebase-progress li')")
    && await focused() === "rebase-history" && /^Show the steps$/.test(await text("#rebase-history")));
  await press("rebase-history");
  check("rebase: committing is off", !await ev(`return !!document.querySelector('#commit-message,.commit-composer')`));
  await shot("rebase-banner");

  write(repo, "a.txt", "resolved\n"); git(repo, "add", "a.txt"); await refocus();
  check("rebase: a resolution made in a terminal shows when the window gets the focus back", await wait(enabled("operation-continue")) && /All conflicts are resolved\. Continue the rebase\./.test(await banner()) && !/\d conflict/.test(await banner()));

  await openDialog("continue");
  write(repo, "extra.txt", "staged meanwhile\n"); git(repo, "add", "extra.txt");
  const before = state(repo);
  await press("operation-confirm");
  check("stale: the confirmation is refused, the dialog says so and has nothing to confirm", await wait("document.querySelector('.operation-dialog [role=alert]')") && !await ev(`return !!${id("operation-confirm")}`), (await text(".operation-dialog [role=alert]")).replace(/\s+/g, " ").slice(0, 160));
  check("stale: nothing ran", state(repo) === before);
  check("stale: Close has the focus", await wait("document.activeElement?.id==='operation-cancel'"), await focused());
  const stale = await text(".operation-dialog [role=alert]");
  check("stale: it says the repository changed, the preview is no longer valid, the action was not applied", /^The repository has changed\./.test(stale)
    && /previous preview is no longer valid/.test(stale) && /GitMiro did not apply this action\./.test(stale) && /^Close$/.test(await text("#operation-cancel")) && await ev(`return !!${id("operation-reload")}`), stale.replace(/\s+/g, " "));
  await shot("rebase-stale");
  await press("operation-reload"); await wait(enabled("operation-confirm") + `||${id("operation-acknowledge")}`);
  check("stale: Check again shows the new state, for a new confirmation", /extra\.txt/.test(await text(".operation-dialog")));
  await confirm({ acknowledge: await ev(`return !!${id("operation-acknowledge")}`) });
  shown = await banner();
  check("next step: stopped on the conflicts of step 3", /Rebase paused: conflicts detected/.test(await result()) && /Step 3 of 4/.test(shown) && /1 conflict/.test(shown) && /^! Third change Stopped here/.test((await steps())[2]) && /^First change Applied$/.test((await steps())[0]), (await result()).replace(/\s+/g, " ").slice(0, 160));
  await shot("rebase-next-conflict");

  for (const path of Object.keys(bulk)) write(repo, path, "edited\n");
  await openDialog("skip");
  const risks = await text(".operation-risks");
  check("skip, 300 files and two groups: full counts and certainties in the summary", /Certain loss: changes that will be lost \(300 files\)\./.test(risks) && /Possible loss: conflicted files \(1 file\)\./.test(risks)
    && /\(300\)/.test(await text(".operation-effects-certain h3")) && /Uncommitted edits and conflict resolutions in these files may be lost\./.test(await text(".operation-effects-possible"))
    && /will not be part of the result/.test(risks) && /GitMiro does not create a backup/.test(risks), risks.replace(/\s+/g, " "));
  check("skip: a preview of the paths, the rest one click away", await ev("return document.querySelectorAll('.operation-effects-certain li').length") === 5 && /Show all 300 files \(295 more\)/.test(await text(".operation-effects-certain .operation-toggle")));
  check("skip: Cancel first, off until acknowledged", await focused() === "operation-cancel" && await ev(`return ${id("operation-confirm")}.disabled`));
  check("skip: acknowledgement, Cancel and confirmation in view without scrolling, one scroller", dialogFits(await dialogLayout()), JSON.stringify(await dialogLayout()));
  await shot("rebase-skip");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  const small = await dialogLayout();
  check("skip at 800x560: acknowledgement and buttons in view, the body is the only scroller, nothing wider", dialogFits(small) && small.scrollers.length === 1, JSON.stringify(small));
  await shot("rebase-skip-small");
  await ev("document.querySelector('.operation-effects-certain .operation-toggle').click()");
  const all = await dialogLayout();
  check("skip at 800x560: all 300 paths shown on demand, still one scroller and the footer in view", await ev("return document.querySelectorAll('.operation-effects-certain li').length") === 300
    && dialogFits(all) && all.scrollers.length === 1 && await ev("return document.querySelector('.operation-effects-certain .operation-toggle').getAttribute('aria-expanded')==='true'"), JSON.stringify(all));
  await cdp("Emulation.clearDeviceMetricsOverride"); await sleep(200);
  await shot("rebase-skip-all");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  await key("Escape", "Escape", 27);
  check("skip: Escape cancels and the focus returns to its button", await wait("!document.querySelector('dialog[open]')&&document.activeElement?.id==='operation-skip'"), await focused());
  check("small window: the banner leaves the history in view", await ev("const h=document.querySelector('.history-panel').getBoundingClientRect(),b=document.querySelector('.operation-banner').getBoundingClientRect();return b.width<=innerWidth&&h.height>=80&&h.top>=b.bottom&&h.bottom<=innerHeight"), await ev("return Math.round(document.querySelector('.history-panel').getBoundingClientRect().height)+'px'"));
  await shot("rebase-banner-small");
  await cdp("Emulation.clearDeviceMetricsOverride");
  await openDialog("skip"); await confirm({ acknowledge: true });
  check("skip: the rebase ended without the skipped commit", /Rebase completed/.test(await result()) && git(repo, "log", "--format=%s", "main..topic") === "Fourth change\nSecond change\nFirst change", git(repo, "log", "--format=%s", "main..topic").replace(/\n/g, ", "));
  check("skip: what was announced as lost is lost", git(repo, "status", "--porcelain", "--untracked-files=no") === "");

}

/** Abort, autostash, an operation that ends and starts in a terminal, then an edit stop. */
async function recoveryGroup() {
  const second = setUp("abort");
  const tip = head(second.repo);
  write(second.repo, "b.txt", "local work\n");
  run(second.repo, ["rebase", "--autostash", "main"]);
  await openRepository(second.repo);
  await openDialog("abort");
  check("abort: the autostash risk is told", /autostash/.test(await text(".operation-risks")));
  check("abort, 1 file: footer and acknowledgement in view", dialogFits(await dialogLayout()) && await ev("return document.querySelectorAll('.operation-effects li').length") === 1, JSON.stringify(await dialogLayout()));
  await shot("rebase-abort");
  git(second.repo, "rebase", "--abort"); await refocus();
  check("external end: the open preview is dropped and the banner goes", await wait("document.querySelector('.operation-dialog [role=alert]')&&!document.querySelector('.operation-banner')") && !await ev(`return !!${id("operation-confirm")}`));
  await key("Escape", "Escape", 27);
  check("external end: the commit panel is back with the focus", await wait("document.activeElement?.id==='commit-message'"), await focused());
  run(second.repo, ["rebase", "--autostash", "main"]); await refocus();
  check("external start: the banner appears", await wait(enabled("operation-abort")));
  await openDialog("abort"); await confirm({ acknowledge: true });
  check("abort: the branch is back where it was, the local change too", /Rebase aborted/.test(await result()) && head(second.repo) === tip && git(second.repo, "branch", "--show-current") === "topic" && readFileSync(join(second.repo, "b.txt"), "utf8") === "local work\n");

  // Edit stop: only an amend, then neither once HEAD moved.
  const edit = create("edit", { "a.txt": "base\n" });
  commit(edit, "To edit", { "a.txt": "one\n" }); commit(edit, "After", { "b.txt": "two\n" });
  run(edit, ["rebase", "-i", "HEAD~2"], { GIT_SEQUENCE_EDITOR: "sed -i 1s/pick/edit/" });
  await openRepository(edit);
  const toEdit = git(edit, "rev-parse", "HEAD");
  const commitButton = "document.querySelector('.commit-composer .button-primary')";
  check("edit stop: Amend commit names the stopped commit and holds its real message", /^Amend commit\s+\S+\s+To edit$/.test(await text("#composer-amend-target"))
    && (await text("#composer-amend-target")).includes(toEdit.slice(0, 7)) && (await ev(`return ${id("commit-message")}.value`)).trim() === "To edit", await ev(`return ${id("commit-message")}.value`));
  check("edit stop: no Amend previous commit box, the amend is the only commit and is ready", !await ev("return !!document.querySelector('.commit-composer [type=checkbox]')")
    && await ev(`return ${commitButton}.innerText`) === "Amend commit" && await ev(`return !${commitButton}.disabled`));
  await ev(`${id("commit-message")}.focus();${id("commit-message")}.select()`); await cdp("Input.insertText", { text: "Edited" });
  await refocus();
  check("edit stop: the message typed is kept through a status refresh", await wait(`${id("commit-message")}?.value==='Edited'`, 3000) && await ev(`return ${id("commit-message")}.value`) === "Edited", await ev(`return ${id("commit-message")}?.value`));
  await shot("rebase-edit");
  await openDialog("abort");
  check("abort, 0 file: no file group, the summary still warns there is no backup", await ev("return document.querySelectorAll('.operation-effects').length") === 0
    && /GitMiro does not create a backup/.test(await text(".operation-risks")) && dialogFits(await dialogLayout(), await ev(`return !!${id("operation-acknowledge")}`)), JSON.stringify(await dialogLayout()));
  await key("Escape", "Escape", 27); await wait("!document.querySelector('dialog[open]')");
  check("edit stop: the message typed is still there after a dialog", await ev(`return ${id("commit-message")}.value`) === "Edited");
  await openDialog("skip");
  check("edit stop: Skip says the commit stays", /already made: it stays/.test(await text(".operation-dialog")));
  await key("Escape", "Escape", 27); await wait("!document.querySelector('dialog[open]')");
  await ev(`${commitButton}.click()`);
  check("edit stop: once amended, HEAD moved and no second amend is offered", await wait(`!${id("commit-message")}`) && git(edit, "log", "-1", "--format=%s") === "Edited" && /HEAD moved/.test(await text(".commit-composer")));
  await openDialog("continue"); await confirm({ acknowledge: await ev(`return !!${id("operation-acknowledge")}`) });
  check("edit stop: Continue ends the rebase", /Rebase completed/.test(await result()) && git(edit, "log", "--format=%s") === "After\nEdited\nBase");
  check("edit stop: the amended message is not carried to the next ordinary commit", await ev(`return ${id("commit-message")}.value`) === "", await ev(`return ${id("commit-message")}.value`));
}

/** The real sizes of the main areas, in CSS pixels, and whatever does not fit. */
const measure = () => ev(`const h=(s)=>{const e=document.querySelector(s);return e?Math.round(e.getBoundingClientRect().height):0};
  const cut=[...document.querySelectorAll('.operation-banner button,.operation-result button,.commit-composer button,.rebase-progress button,.attention-card button')].filter((b)=>{const r=b.getBoundingClientRect();return r.width>0&&(b.scrollWidth>b.clientWidth+1||r.right>innerWidth+0.5||r.left<-0.5)}).map((b)=>b.innerText);
  return {viewport:innerWidth+'x'+innerHeight,dpr:devicePixelRatio,banner:h('.operation-banner'),result:h('.operation-result'),commits:h('.rebase-progress ol')||h('.commit-history'),
    historyPanel:h('.history-panel'),status:h('.status-column'),header:h('.repository-toolbar'),overflow:document.documentElement.scrollWidth>innerWidth||document.documentElement.scrollHeight>innerHeight,cut}`);
const SIZES = [[800, 560], [1024, 640], [1100, 720], [1366, 768], [1920, 1080]];
/** A Windows scale above 100 % leaves fewer CSS pixels on the same screen: 1366x768 at 125 % and 1920x1080 at 150 %. */
const SCALED = [[1093, 614, 1.25], [1280, 720, 1.5]];

/** UX2: a rebase stopped again after a Continue, so that its banner and the result of that Continue are both shown. */
async function layoutGroup() {
  const { repo } = setUp("layout");
  run(repo, ["rebase", "main"]);
  write(repo, "a.txt", "resolved\n"); git(repo, "add", "a.txt");
  await openRepository(repo);
  await openDialog("continue"); await confirm({ acknowledge: await ev(`return !!${id("operation-acknowledge")}`) });
  await wait("/Step 3 of 4/.test(document.querySelector('.operation-banner')?.innerText??'')");
  const sizes = {};
  // The commits: those of the rebase, then the history that takes their place.
  const histories = [];
  for (const [width, height, scale = 1] of [...SIZES, ...SCALED]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false }); await sleep(300);
    const m = sizes[`${width}x${height}@${scale}`] = await measure();
    console.log(`INFO ${width}x${height} at ${scale * 100} %: ${JSON.stringify(m)}`);
    if (width === 800) await shot("rebase-result-small");
    await press("rebase-history"); await sleep(200);
    histories.push(await measure());
    if (width === 800) await shot("rebase-history-small");
    await press("rebase-history"); await sleep(200);
  }
  const small = sizes["800x560@1"];
  check("800x560: at least 180 px of commits with the banner and the result, details folded: those of the rebase, or the history", small.commits >= 180 && histories[0].commits >= 180, `${small.commits}px, ${histories[0].commits}px`);
  check("every size: no control cut or out of the window, no page overflow", [...Object.values(sizes), ...histories].every((m) => !m.cut.length && !m.overflow), JSON.stringify([...Object.values(sizes), ...histories].map((m) => [m.viewport, m.cut, m.overflow])));
  await cdp("Emulation.clearDeviceMetricsOverride");
}

/** UX7: Continue of a merge with no author identity, then the same merge once the user set one in a terminal. Also the
 * focus return after a commit made in a terminal without any operation (a known limit, recorded for GM-112). */
async function identityGroup() {
  const repo = create("identity", { "a.txt": "base\n" });
  git(repo, "switch", "-q", "-c", "topic"); commit(repo, "Topic change", { "a.txt": "topic\n" });
  git(repo, "switch", "-q", "main"); const main = commit(repo, "Main change", { "a.txt": "main\n" });
  run(repo, ["-c", "user.name=GM-111", "-c", "user.email=gm111@example.invalid", "merge", "topic"]);
  write(repo, "a.txt", "resolved\n"); git(repo, "add", "a.txt");
  const globalBefore = readFileSync(gitConfig, "utf8");
  await openRepository(repo);
  ipc.length = 0;
  await openDialog("continue");
  check("identity: the Continue dialog says no author is set, how to set it, and offers Check again", /No author name and email are set/.test(await text(".operation-identity"))
    && /git config user\.name/.test(await text(".operation-identity")) && await ev(`return ${enabled("operation-identity-reload")}`));
  await shot("merge-identity");
  await confirm();
  const refused = await result();
  check("identity: Git's refusal is shown as a missing author, not a hook or signature, and nothing changed", /Merge could not continue/.test(refused) && /No author name and email are set/.test(refused)
    && !/hook|signed/.test(refused) && head(repo) === main && existsSync(join(repo, ".git/MERGE_HEAD")), refused.replace(/\s+/g, " ").slice(0, 200));
  await ev("document.querySelector('.operation-result .operation-toggle')?.click()"); await shot("merge-identity-refused");
  check("identity: GitMiro wrote no configuration, local or global", readFileSync(gitConfig, "utf8") === globalBefore && run(repo, ["config", "--local", "--get", "user.name"]).status === 1);

  // The user sets an identity in a terminal; nothing runs again until a new preparation is confirmed.
  git(repo, "config", "user.name", "Terminal User"); git(repo, "config", "user.email", "terminal@example.invalid");
  await sleep(1000);
  check("identity: nothing is retried on its own", ipc.filter((name) => name === "confirm_operation_action").length === 1);
  await openDialog("continue");
  check("identity: a new preparation reads the identity again, the warning goes", await wait(`!document.querySelector('.operation-identity')`));
  await confirm();
  check("identity: the merge is concluded with the identity the user set", /Merge completed/.test(await result()) && git(repo, "log", "-1", "--format=%an|%P") === `Terminal User|${main} ${git(repo, "rev-parse", "topic")}`
    && ipc.filter((name) => name === "confirm_operation_action").length === 2, git(repo, "log", "-1", "--format=%an|%P"));

  // A commit made in a terminal with no operation in progress, then the window gets the focus back.
  await ev("document.querySelector('.operation-result button:last-child').click()");
  git(repo, "commit", "-q", "--allow-empty", "-m", "Made in a terminal"); await refocus(); await sleep(2000);
  const seen = /Made in a terminal/.test(await text(".history-panel"));
  console.log(`INFO focus return after an external commit without operation: history ${seen ? "shows" : "does not show"} it; HEAD shown ${await ev("return document.querySelector('.branch-head')?.innerText.replace(/\\s+/g,' ')")}; HEAD is ${head(repo).slice(0, 7)}`);
}

async function othersGroup() {
  const pick = create("cherry-pick", { "a.txt": "base\n" });
  git(pick, "switch", "-q", "-c", "topic");
  commit(pick, "Pick one", { "a.txt": "topic\n" }); commit(pick, "Pick two", { "b.txt": "b\n" }); commit(pick, "Pick three", { "c.txt": "c\n" });
  git(pick, "switch", "-q", "main"); commit(pick, "Main moved", { "a.txt": "main\n" });
  run(pick, ["cherry-pick", "topic~3..topic"]);
  await openRepository(pick);
  check("cherry-pick: what is left of the sequence", /Cherry-pick in progress/.test(await banner()) && /3 commits left, this one included/.test(await banner()) && /1 file still has conflicts/.test(await banner()), flat(await banner()));
  check("cherry-pick: no ordinary commit, Continue goes through its confirmation", await ev(`return !document.querySelector('#commit-message,.commit-composer')&&!!${id("operation-continue")}`));
  await shot("cherry-pick-banner");
  await openDialog("skip"); await confirm({ acknowledge: await ev(`return !!${id("operation-acknowledge")}`) });
  check("cherry-pick: Skip goes on to the end of the sequence", /Cherry-pick completed/.test(await result()) && git(pick, "log", "-3", "--format=%s") === "Pick three\nPick two\nMain moved");

  const revert = create("revert", { "a.txt": "base\n" });
  const target = commit(revert, "To revert", { "a.txt": "one\n" }); const tip = commit(revert, "Later", { "a.txt": "two\n" });
  run(revert, ["revert", "--no-edit", target]);
  write(revert, "a.txt", "resolved\n"); git(revert, "add", "a.txt");
  await openRepository(revert);
  check("revert: Continue goes through its confirmation, as a cherry-pick", (await text(".operation-banner [role=status]")) === "All conflicts are resolved. Continue the revert."
    && await ev(`return !!${id("operation-continue")}&&!${id("commit-message")}`));
  await shot("revert-banner");
  await openDialog("abort");
  check("revert abort: its staged resolution is a certain loss, the summary warns there is no backup", /Certain loss: changes that will be lost \(1 file\)\./.test(await text(".operation-risks"))
    && /GitMiro does not create a backup/.test(await text(".operation-risks")) && dialogFits(await dialogLayout(), await ev(`return !!${id("operation-acknowledge")}`)), JSON.stringify(await dialogLayout()));
  await confirm({ acknowledge: await ev(`return !!${id("operation-acknowledge")}`) });
  check("revert: Abort", /Revert aborted/.test(await result()) && head(revert) === tip && git(revert, "status", "--porcelain") === "");

  const noticeOnly = async (name, repo, title, commitPanel) => {
    await openRepository(repo);
    check(`${name}: shown without any action`, title.test(await banner()) && !await ev(`return !!document.querySelector('#operation-continue,#operation-skip,#operation-abort')`), (await text(".operation-banner [role=status]")).slice(0, 120));
    check(`${name}: the commit panel is ${commitPanel ? "available" : "off"}`, await ev(`return !!${id("commit-message")}`) === commitPanel);
  };
  const am = create("am", { "a.txt": "base\n" });
  git(am, "switch", "-q", "-c", "topic"); commit(am, "Mailed change", { "a.txt": "topic\n" });
  const patch = join(work, "change.patch"); writeFileSync(patch, `${git(am, "format-patch", "-1", "--stdout")}\n`);
  git(am, "switch", "-q", "main"); commit(am, "Main moved", { "a.txt": "main\n" });
  run(am, ["am", patch]);
  await noticeOnly("git am", am, /Git am session in progress/i, false);
  check("another repository: the result of the previous one is gone", !await ev("return !!document.querySelector('.operation-result')"));
  await shot("am-notice");

  const bisect = create("bisect", { "a.txt": "base\n" });
  commit(bisect, "Two", { "a.txt": "2\n" }); commit(bisect, "Three", { "a.txt": "3\n" });
  git(bisect, "bisect", "start", "HEAD", "HEAD~2");
  await noticeOnly("bisect", bisect, /Bisect in progress/, true);

  const stash = create("stash", { "a.txt": "base\n" });
  write(stash, "a.txt", "stashed\n"); git(stash, "stash"); commit(stash, "Moved", { "a.txt": "moved\n" }); run(stash, ["stash", "pop"]);
  write(stash, "staged.txt", "staged\n"); git(stash, "add", "staged.txt");
  const stashHead = head(stash);
  await noticeOnly("conflicts only", stash, /Conflicts without an operation/, true);
  check("conflicts only: the resolver stays reachable", await ev(`return ${enabled("operation-resolve")}`));
  await ev(`${id("commit-message")}.focus()`); await cdp("Input.insertText", { text: "Not while conflicted" });
  await key("Enter", "Enter", 13, { modifiers: 2 }); await sleep(800);
  check("conflicts only: no commit while a conflict remains, Ctrl+Enter included", await ev("return document.querySelector('.commit-composer .button-primary').disabled")
    && head(stash) === stashHead && /until every conflict is resolved and staged/.test(await text(".commit-composer")));

  const ambiguous = create("ambiguous", { "a.txt": "base\n" });
  git(ambiguous, "switch", "-q", "-c", "topic"); const other = commit(ambiguous, "Topic", { "b.txt": "b\n" });
  git(ambiguous, "switch", "-q", "main"); git(ambiguous, "merge", "-q", "--no-ff", "--no-commit", "topic");
  writeFileSync(join(ambiguous, ".git/CHERRY_PICK_HEAD"), `${other}\n`);
  await noticeOnly("ambiguous", ambiguous, /Multiple Git operations detected/, false);
  check("ambiguous: explained simply, the marker names only in the details", /more than one operation/.test(await text(".operation-banner [role=status]")) && !/MERGE_HEAD/.test(await text(".operation-summary")));
  await shot("ambiguous-notice");
}

const started = Date.now();
try {
  await launch();
  await { merge: mergeGroup, rebase: rebaseGroup, recovery: recoveryGroup, others: othersGroup, layout: layoutGroup, identity: identityGroup }[group]();
} catch (error) {
  check(`the ${group} group runs to its end`, false, String(error.stack ?? error));
} finally {
  ws?.close();
  if (app?.pid) try { execFileSync("taskkill", ["/T", "/F", "/PID", String(app.pid)], { stdio: "ignore" }); } catch { /* already gone */ }
}
console.log(`${results.filter(Boolean).length}/${results.length} passed in ${Math.round((Date.now() - started) / 1000)} s`);
process.exitCode = results.every(Boolean) ? 0 : 1;
