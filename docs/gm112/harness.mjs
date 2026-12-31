// GM-112: what the Windows E2E drivers of the Story share: an isolated folder of throwaway Git repositories, a real Tauri
// Release executable driven through its WebView2 DevTools port (loopback only), and the checks. Nothing is mocked. Imported,
// never run alone. docs/gm111/e2e-operations.mjs has its own copy of the first helpers.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, parse } from "node:path";
import { createWorkDir } from "../gm89/e2e-workdir.mjs";
import { rowMenu } from "./row-menu.mjs";

/** `<script> <release-exe> <out-dir> [group]`. Without a group, runs each group in its own process, side by side. */
export async function main(script, groups) {
  const [exe, out, group, ...rest] = process.argv.slice(2);
  if (!out || rest.length || (group && !groups[group]) || !existsSync(exe) || !statSync(exe).isFile()) {
    console.error(`usage: node ${script} <release-exe> <out-dir> [${Object.keys(groups).join("|")}]`);
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });
  target.exe = exe; target.out = out;
  if (!group) {
    const codes = await Promise.all(Object.keys(groups).map((name) => new Promise((resolve) => {
      const child = spawn(process.execPath, [script, exe, out, name], { stdio: ["ignore", "pipe", "inherit"] });
      let text = "";
      child.stdout.on("data", (chunk) => { text += chunk; });
      child.on("close", (code) => { console.log(`== ${name}\n${text.trimEnd()}`); resolve(code); });
    })));
    process.exitCode = codes.some(Boolean) ? 1 : 0;
    return;
  }
  const started = Date.now();
  try {
    await launch();
    await groups[group]();
  } catch (error) {
    check(`the ${group} group runs to its end`, false, String(error.stack ?? error));
  } finally {
    ws?.close();
    if (app?.pid) try { execFileSync("taskkill", ["/T", "/F", "/PID", String(app.pid)], { stdio: "ignore" }); } catch { /* already gone */ }
  }
  console.log(`${results.filter(Boolean).length}/${results.length} passed in ${Math.round((Date.now() - started) / 1000)} s`);
  process.exitCode = results.every(Boolean) ? 0 : 1;
}
const target = { exe: "", out: "" };

// Fixture paths show in the captures: a neutral root keeps the Windows user name out of them.
const neutral = join(parse(process.cwd()).root, "gitmiro-e2e");
mkdirSync(neutral, { recursive: true });
process.env.TEMP = process.env.TMP = neutral;
const { work, gitConfig, webviewData, cleanup } = createWorkDir();
process.once("exit", () => { cleanup(); try { rmdirSync(neutral); } catch { /* used by another group */ } });
const IDENTITY = "[user]\n\tname = GM-112\n\temail = gm112@example.invalid\n";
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
  git(repo, "add", "-A"); git(repo, "-c", "user.name=GM-112", "-c", "user.email=gm112@example.invalid", "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};
const create = (name, files) => { const repo = join(work, name); mkdirSync(repo); git(repo, "init", "-q"); commit(repo, "Base", files); return repo; };
/** `project`, on `main` as its remote has it, and `other`, a clone where someone else commits: `push` sends it to a branch. */
function withRemote(files) {
  const repo = create("project", files), bare = join(work, "remote.git"), other = join(work, "other");
  git(work, "init", "-q", "--bare", bare); git(repo, "remote", "add", "origin", bare);
  git(repo, "push", "-q", "-u", "origin", "main"); git(work, "clone", "-q", bare, other);
  const push = (message, files, to = "main") => { const id = commit(other, message, files); git(other, "push", "-q", "origin", `HEAD:${to}`); return id; };
  return { repo, push, bare };
}
const head = (repo) => git(repo, "rev-parse", "HEAD");
/** The path of a Git file in this worktree, wherever it is kept. */
const gitPath = (repo, name) => { const path = git(repo, "rev-parse", "--git-path", name); return /^([a-z]:|\/)/i.test(path) ? path : join(repo, path); };
const files = (dir, base = "") => !existsSync(dir) ? [] : readdirSync(dir).sort().flatMap((name) => {
  const path = join(dir, name);
  return lstatSync(path).isDirectory() ? files(path, `${base}${name}/`) : [[`${base}${name}`, createHash("sha1").update(readFileSync(path)).digest("hex")]];
});
const OPERATION_FILES = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD", "AUTO_MERGE", "BISECT_LOG", "index.lock"];
/** The Git state of a repository, one entry per thing a refusal must leave alone (section 10 of GM-112). */
const snapshot = (repo) => {
  const hashed = (list) => list.split("\0").filter(Boolean).sort().map((path) => [path, existsSync(join(repo, path)) && lstatSync(join(repo, path)).isFile() ? createHash("sha1").update(readFileSync(join(repo, path))).digest("hex") : null]);
  return {
    head: run(repo, ["rev-parse", "HEAD"]).stdout.trim(),
    headRef: run(repo, ["symbolic-ref", "-q", "HEAD"]).stdout.trim() || "detached",
    refs: git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags", "refs/remotes"),
    origHead: run(repo, ["rev-parse", "-q", "--verify", "ORIG_HEAD"]).stdout.trim(),
    reflog: run(repo, ["reflog", "--format=%H %gs"]).stdout,
    index: git(repo, "ls-files", "-s"),
    tracked: hashed(git(repo, "ls-files", "-z")),
    untracked: hashed(git(repo, "ls-files", "-z", "--others", "--exclude-standard")),
    ignored: hashed(git(repo, "ls-files", "-z", "--others", "--ignored", "--exclude-standard")),
    markers: OPERATION_FILES.map((name) => [name, existsSync(gitPath(repo, name)) && readFileSync(gitPath(repo, name), "utf8")]),
    sequencer: ["sequencer", "rebase-merge", "rebase-apply"].map((name) => [name, files(gitPath(repo, name))]),
    stash: run(repo, ["stash", "list", "--format=%H"]).stdout,
    config: files(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir")).filter(([name]) => name === "config" || name.startsWith("hooks/")),
    worktrees: git(repo, "worktree", "list", "--porcelain").split("\n\n").filter((entry) => !entry.startsWith(`worktree ${git(repo, "rev-parse", "--show-toplevel")}\n`)).join("\n\n"),
  };
};
/** The names of what differs between two snapshots, in a fixed order. */
const changed = (before, after) => Object.keys(before).filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name])).join(" ");

const port = await new Promise((resolve) => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let app, ws, seq = 1;
const pending = new Map();
const ipc = []; // the Tauri commands the page called, from the WebView's own network log
const on = {}; // what a script does of the DevTools events, by name
const cdp = (method, params = {}) => new Promise((resolve) => { const id = seq++; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
async function launch(argv = [], cwd = undefined) {
  app = spawn(target.exe, argv, { cwd, env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: webviewData }, stdio: "ignore" });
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
    if (!message.id) on[message.method]?.(message.params);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    else if (message.method === "Network.requestWillBeSent" && message.params.request.method === "POST") {
      const at = message.params.request.url.match(/^http:\/\/ipc\.localhost\/(.+)$/);
      if (at) ipc.push({ name: decodeURIComponent(at[1]), request: message.params.requestId, start: Date.now(), end: null });
    } else if (message.method === "Network.loadingFinished") {
      const call = ipc.find((entry) => entry.request === message.params.requestId);
      if (call) call.end = Date.now();
    }
  };
  for (const domain of ["Runtime", "Page", "Network"]) await cdp(`${domain}.enable`);
  await cdp("Network.setBlockedURLs", { urls: ["https://www.gravatar.com/*"] }); // no avatar is asked for outside
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(url,options)=>{if(/event(%7C|\\|)listen$/.test(String(url))){const {event,handler}=JSON.parse(options.body);if(event==='tauri://focus')window.focusListener=handler}return real(url,options)}})()" });
  await wait("document.querySelector('.titlebar')");
}
const UNFOLD = "document.querySelectorAll('.reference-title[aria-expanded=false]').forEach((title)=>title.click())";
async function ev(code) {
  const { result } = await cdp("Runtime.evaluate", { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
  return result.result.value;
}
/** Until Git has done what the page shows already (issue #131): a script then looks at the repository. */
async function done(commands) { for (const end = Date.now() + 60000; Date.now() < end && ipc.some((call) => !call.end && commands.test(call.name));) await sleep(50); }
/** The page asks for nothing any more, not even by itself. A `git status` run before may keep the index from GitMiro. */
async function idle() {
  for (let still = 0, last = -1; still < 5; await sleep(100)) {
    still = ipc.length === last && ipc.every((call) => call.end) ? still + 1 : 0;
    last = ipc.length;
  }
}
// Long: it costs nothing when all goes well, and a busy machine starts Git ten times slower.
async function wait(expression, timeout = 60000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) {
    try { if (await ev(`return !!(${expression})`)) { await done(/stage_status_entries$/); return true; } } catch { /* reloading */ }
  }
  return false;
}
const id = (name) => `document.getElementById(${JSON.stringify(name)})`;
const text = (selector) => ev(`return document.querySelector(${JSON.stringify(selector)})?.innerText??''`);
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
    writeFileSync(join(target.out, `${name}-${mode}.png`), Buffer.from(result.data, "base64"));
  }
}
/** The sections of the side panel that start folded are opened: the scripts look at what is in them. */
async function openRepository(repo, { unfold = true } = {}) {
  await ev(`localStorage.setItem('gitmiro.recentRepositories',JSON.stringify([${JSON.stringify(repo)}]));localStorage.removeItem('gitmiro.tabs')`);
  await cdp("Page.reload"); await sleep(200);
  await wait("document.querySelector('.recent-repository')");
  await ev("document.querySelector('.recent-repository').click()");
  if (!await wait("document.querySelector('.repository-layout')")) throw Error(`cannot open ${repo}`);
  if (unfold) await ev(UNFOLD);
  await wait("document.querySelector('.commit-target-button')&&!/Reading (the )?(branches|remotes|tags)/.test(document.querySelector('.reference-sidebar').innerText)");
}
/** A real loss and return of the window's focus: it is what makes the page read the repository again. */
function refocus() {
  const script = `$p=Get-Process -Id ${app.pid};Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);';`
    + "[void][N.W]::ShowWindow($p.MainWindowHandle,6);Start-Sleep -Milliseconds 300;[void][N.W]::ShowWindow($p.MainWindowHandle,9);[void][N.W]::SetForegroundWindow($p.MainWindowHandle)";
  execFileSync("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore" });
}
/** Tells a page loaded since the launch, as `openRepository` does, that its window got the focus; the desktop keeps its own. */
async function gainFocus() {
  await ev("const id=window.focusListener,event={event:'tauri://focus',id:0,payload:null},tauri=window.__TAURI_INTERNALS__;if(tauri.runCallback)tauri.runCallback(id,event);else window['_'+id](event)");
}
const banner = () => text(".operation-banner");
/** Runs an action, agreeing to what it loses if it asks, and returns the text of its result, or what the page said of it. */
async function act(action, timeout = 120000) {
  await press(`operation-${action}`);
  if (!await wait(`document.querySelector('#losses-confirm,.operation-result')||${ENDED}`, timeout)) throw Error(`${action}: no result`);
  if (await has("#losses-confirm")) {
    await press("losses-confirm");
    if (!await wait(`!document.querySelector('#losses-confirm')&&(document.querySelector('.operation-result')||${ENDED})`, timeout)) throw Error(`${action}: no result once agreed`);
  }
  return flat(await result() || await text(".activity"));
}
/** What the page said last is no longer that something runs. */
const ENDED = "/[^…]$/.test(document.querySelector('.activity').innerText)";
const result = () => text(".operation-result");
const has = (selector) => ev(`return !!document.querySelector(${JSON.stringify(selector)})`);
/** The actions the banner lets the user start now. */
const actions = () => ev("return ['continue','skip','abort'].filter((name)=>{const b=document.getElementById('operation-'+name);return b&&!b.disabled}).join(' ')");
const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find((b)=>b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
async function click(expression) { if (!await wait(`${expression}&&!${expression}.disabled`, 40000)) throw Error(`cannot click ${expression}`); await ev(`${expression}.click()`); }
async function type(name, value) { await ev(`${id(name)}.focus();${id(name)}.select?.()`); await cdp("Input.insertText", { text: value }); }
/** The dialog has gone, which it does at the click, and what it asked for is done. */
async function closed() {
  const gone = await wait("!document.querySelector('dialog[open]')");
  await done(/^(create_|rename_|set_branch_|interactive_rebase$|commit_action$|(add|update|remove)_remote$)/);
  return gone;
}
async function escape() { await key("Escape", "Escape", 27); await closed(); }
/** Closes the window as a user does and waits for the process: the WebView writes what it keeps. */
async function quit() {
  ws.close();
  const gone = new Promise((resolve) => app.once("exit", resolve));
  execFileSync("taskkill", ["/PID", String(app.pid)], { stdio: "ignore" });
  await gone;
}

// What the scripts of the issues share.
const STAGED = "[aria-label='Staged changes']", UNSTAGED = "[aria-label='Unstaged changes']", DIALOG = "dialog[open]";
const flat = (string) => string.replace(/\s+/g, " ").trim();
/** The files of a list and their states, like `Modified f.txt`, for `wait`. The parts of a path have room of their own: `innerText` breaks the line between them. */
const listing = (list) => `[...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>li.querySelector('.status-kind').innerText+' '+li.querySelector('code').textContent).join()`;
/** The box that keeps a whole side of the first conflict of the open file. */
const keeps = (side) => `document.querySelector('.conflict-side-${side} .conflict-whole')`;
const listed = (list) => ev(`return ${listing(list)}`);
const said = (activity) => wait(`document.querySelector('.activity').innerText===${JSON.stringify(activity)}`);
const focusOn = (label) => wait(`(document.activeElement?.getAttribute('aria-label')||document.activeElement?.id||document.activeElement?.textContent)===${JSON.stringify(label)}`, 3000);
const alerted = () => ev("return [...document.querySelectorAll('[role=alert]')].map((e)=>e.innerText).join()");
const content = (repo, path) => existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : null;
const state = (repo) => run(repo, ["-c", "core.quotePath=false", "status", "--porcelain", "-uall"]).stdout.trimEnd().split("\n").join();
/** The page still shows what it showed before, until it has read what it was asked for: nothing there takes a click (issue #129). */
const UP_TO_DATE = "!document.querySelector('[inert]')";
/** A click that gives the focus, as a real one does. */
async function clickOn(expression) { await wait(`${UP_TO_DATE}&&${expression}`); await ev(`${expression}.focus()`); await click(expression); }
/** The last commit: its message, then those of its parents. */
const last = (repo) => [git(repo, "log", "-1", "--format=%s"), ...git(repo, "log", "-1", "--format=%P").split(" ").filter(Boolean).map((id) => git(repo, "log", "-1", "--format=%s", id))].join(" < ");
const subjects = () => ev("return [...document.querySelectorAll('.commit-list .commit-subject')].map((e)=>e.textContent).join()");
/** A reference of the side panel, and a box of the dialog. */
const branch = (name) => `[...document.querySelectorAll('.reference-item')].find((item)=>item.querySelector('.reference-name').textContent===${JSON.stringify(name)})`;
const box = (label) => `[...document.querySelectorAll('${DIALOG} label')].find((e)=>e.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;
/** Opens the dialog of an action on a branch, from the menu of its row, once it has read what it says. Most have none (issue #130). */
async function askBranch(name, action, confirm) {
  await chooseOn(branch(name), action);
  await wait(`${button(DIALOG, confirm)}&&!${button(DIALOG, confirm)}.disabled`);
}
/** The menu of a row, by a real right click on its left, or the one of the "…" of a heading or of a commit. */
const MENU = "document.querySelector('.context-menu [role=menu]')";
async function openMenu(expression) {
  await wait(expression);
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "right", clickCount: 1 });
  if (!await wait(MENU, 10000)) throw Error(`no menu on ${expression}`);
}
async function openMore(scope) { await clickOn(`document.querySelector(${JSON.stringify(`${scope} [aria-label="More actions"]`)})`); await wait(MENU, 10000); }
/** What the open menu offers: "|" between its groups, and why after what cannot be chosen. */
const menu = () => ev(`return [...${MENU}.children].map((e)=>e.matches('hr')?'|':e.textContent+(e.getAttribute('aria-disabled')==='true'?' ('+e.title+')':'')).join(', ').replaceAll(', |, ',' | ')`);
const { entry, whyNot, chooseOn } = rowMenu(cdp, ev, wait);
async function choose(label) {
  if (!await wait(`${entry(label)}?.getAttribute('aria-disabled')==='false'`, 10000)) throw Error(`cannot choose ${label}: ${await menu()}`);
  await ev(`${entry(label)}.click()`);
}
/** Why the dialog could not do it, and why an action without a dialog could not. */
const refusal = async () => { await wait(`document.querySelector('${DIALOG} [role=alert]')`); return flat(await text(`${DIALOG} [role=alert]`)); };
const failure = async () => { await wait("document.querySelector('.repository-error')"); return flat(await text(".repository-error span")); };
/** Changes some settings, then opens the repository: the page reads them when it loads. */
async function openWith(settings, repo) {
  await ev(`const {invoke}=window.__TAURI_INTERNALS__,loaded=await invoke('load_settings');await invoke('save_settings',{settings:{...loaded.settings,...${JSON.stringify(settings)}}})`);
  await openRepository(repo);
}

export { DIALOG, STAGED, UNFOLD, UNSTAGED, UP_TO_DATE, act, actions, alerted, app, askBranch, banner, box, branch, button, cdp, changed, check, choose, chooseOn, click, clickOn, closed, commit, content, create, enabled, entry, env, escape, ev, failure, flat, focusOn, gainFocus, git, gitConfig, gitPath,
  has, head, id, idle, ipc, keeps, key, last, launch, listed, listing, menu, on, openMenu, openMore, openRepository, openWith, press, quit, refocus, refusal, result, run, said, shot, sleep, snapshot, state, subjects, target, text, theme, type, wait, webviewData, whyNot, withRemote, work, write };
