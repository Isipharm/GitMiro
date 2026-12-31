// Issue #70, Windows E2E: the settings and what follows them, on a real Tauri debug executable with the real Git (harness of
// GM-112). The servers, the proxies and the avatars are made for the run: nothing leaves the machine, and the settings are in a
// folder of the run, never those of the user. No terminal opens: a program without a window takes its place.
// Usage: node docs/issue-70/e2e-settings.mjs <exe> <out-dir> [dialog|interface|avatars|git|network|terminal]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { connect, createServer as createTcpServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGitServer } from "../gm112/git-server.mjs";
import { DIALOG, alerted, branch, button, cdp, check, choose, chooseOn, click, clickOn, closed, commit, content, create, env, escape, ev, failure, flat, focusOn, git, gitConfig, head, id, key, last, launch, main, on, openMenu, openRepository, quit, run, said, shot, sleep, text, theme, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

const DATA = env.GITMIRO_DATA_DIR, FILE = join(DATA, "settings.json");
const stored = () => existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null;
const SETTINGS = "document.getElementById('open-settings')", SAVE = button(".settings-dialog footer", "Save"), STATUS = ".settings-dialog footer [role=status]";
const page = (name) => clickOn(button(".settings-body nav", name));
const shown = () => ev("return document.querySelector('.settings-body [aria-current]')?.textContent");
async function openSettings(name) { await clickOn(SETTINGS); await wait("document.querySelector('.settings-dialog[open]')"); if (name) await page(name); }
async function save() { await clickOn(SAVE); if (!await closed()) throw Error(`not saved: ${flat(await text(DIALOG))}`); }
/** Some settings are a few words side by side: then this presses the one of this value. */
const set = (name, value) => ev(`const e=${id(name)}??document.querySelector('[name=${name}][value=${value}]');if(e.type==='radio')e.click();else if(e.type==='checkbox'){if(e.checked!==${JSON.stringify(value)})e.click()}else{e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}))}`);
const value = (name) => ev(`const e=${id(name)};return e.type==='checkbox'?e.checked:e.value`);
const restart = async () => { await quit(); await sleep(500); await launch(); };
const tab = (modifiers = 0) => key("Tab", "Tab", 9, { modifiers });
/** What is under a point of the window gets a real click. */
async function mouse(expression) {
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
}

async function dialogGroup() {
  check("the first launch writes nothing", !existsSync(FILE) && await ev("return document.querySelector('.activity').innerText") === "");
  const width = await ev("return innerWidth"); await openSettings();
  check("the dialog opens on its first page, without anything to save", await shown() === "Appearance" && await focusOn("Appearance") && await text(STATUS) === "No changes" && await ev(`return ${SAVE}.disabled`));
  for (let step = 0; step < 12; step++) await tab();
  check("the keyboard goes through the pages and the Close button, then to the settings", await focusOn("theme-mode"));
  await shot("appearance");
  for (const name of ["Layout", "Date/Time", "Environment", "Branches", "Remote actions", "Proxy", "Authentication", "Security", "Terminal", "Logs"]) { await page(name); await shot(name.toLowerCase().replace(/\W/, "-")); }
  check("only one page is current", await shown() === "Logs" && await ev("return document.querySelectorAll('.settings-body [aria-current]').length") === 1);

  await theme("dark"); await page("Appearance"); await set("theme-mode", "light");
  check("a theme shows at once", await wait("document.documentElement.dataset.theme==='light'") && await text(STATUS) === "Unsaved changes");
  await set("scale_ui", "150"); await escape();
  check("Escape puts back what was saved, and writes nothing", await wait("document.documentElement.dataset.theme==='dark'") && !existsSync(FILE) && await ev("return innerWidth") === width);
  check("the focus is back on the button", await focusOn("open-settings"));
  await openSettings();
  check("the dialog starts again from what is saved", await value("theme-mode") === "system" && await value("scale_ui") === "100" && await text(STATUS) === "No changes");

  await page("Date/Time"); await set("date_format_use_default", false); await type("date_format_custom_format", "dd MMM HH"); await page("Environment"); await clickOn(SAVE);
  const pattern = flat(await text(".settings-pane [role=alert]"));
  check("a setting that cannot be used is shown, wherever it is", await shown() === "Date/Time" && await focusOn("date_format_custom_format") && /not a date format/.test(pattern) && !existsSync(FILE), pattern);
  await shot("date-problem");
  await type("date_format_custom_format", "EEE d MMMM yyyy");
  check("the message goes once it is changed", !await ev("return !!document.querySelector('.settings-pane [role=alert]')"));
  await page("Proxy"); await set("use_proxy", true); await clickOn(SAVE);
  check("a proxy needs a host name", await focusOn("proxy_host_name") && !existsSync(FILE), flat(await text(".settings-pane [role=alert]")));
  await type("proxy_host_name", "proxy.example:8080"); await key("Enter", "Enter", 13, { text: "\r" });
  check("without its port", await wait("document.querySelector('.settings-pane [role=alert]')") && await value("proxy_host_name") === "proxy.example:8080");
  await shot("proxy-problem");
  await set("use_proxy", false); await page("Terminal"); await type("terminal_path", "wt"); await save();
  const first = stored();
  check("Save writes all of them, a proxy that is not used aside", first?.version === 4 && first.terminal_path === "wt" && first.date_format_custom_format === "EEE d MMMM yyyy" && first.use_proxy === false && first.proxy_host_name === "", JSON.stringify(first));
  check("then gives the focus back and says so", await focusOn("open-settings") && await said("Settings saved"));

  await restart(); await openSettings("Terminal");
  check("they are there after a restart", await value("terminal_path") === "wt" && await text(STATUS) === "No changes");
  await escape();
  writeFileSync(FILE, JSON.stringify({ ...stored(), scale_ui: 42, theme: "light", surprise: "hunter2" })); await restart();
  await wait("document.querySelector('.activity').innerText");
  const notice = await text(".activity");
  check("a value that cannot be used only loses itself", /scale_ui, \[unknown name\]/.test(notice) && !/hunter2|42/.test(notice) && await ev("return document.documentElement.dataset.theme") === "light", notice);
  await openSettings("Terminal"); await shot("notice"); await type("terminal_path", "pwsh"); await save();
  const kept = readdirSync(DATA).find((name) => name.startsWith("settings.invalid-"));
  check("the next save keeps the file aside", !!kept && readFileSync(join(DATA, kept), "utf8").includes("hunter2") && stored().scale_ui === 100 && stored().terminal_path === "pwsh", kept);
  const newer = JSON.stringify({ version: 99, theme: "dark" }); writeFileSync(FILE, newer); await restart();
  await openSettings("Terminal"); await type("terminal_path", "wt"); await clickOn(SAVE); await wait("document.querySelector('.settings-dialog [role=alert]')");
  const refused = flat(await text(".settings-dialog [role=alert]"));
  check("the file of a newer version stays, and the dialog keeps what was typed", /newer GitMiro/.test(refused) && readFileSync(FILE, "utf8") === newer && await value("terminal_path") === "wt", refused);
  check("the messages leave the buttons where they are", await ev("const d=document.querySelector('.settings-dialog');return d.scrollHeight<=d.clientHeight")); await shot("not-saved");
}

/** A commit of that day, by that author. */
function commitOn(repo, message, date, author = "GM-112 <gm112@example.invalid>") {
  const when = `@${Math.floor(date / 1000)} +0000`;
  const done = run(repo, ["commit", "-q", "--allow-empty", "-m", message, `--author=${author}`, `--date=${when}`], { GIT_COMMITTER_DATE: when });
  if (done.status) throw Error(done.stderr);
}
const row = (subject) => `[...document.querySelectorAll('.commit-list li')].find((li)=>li.querySelector('.commit-subject').textContent===${JSON.stringify(subject)})`;
const plain = (written) => written.replace(/\s/g, " ");

async function interfaceGroup() {
  const { repo } = withRemote({ "f.txt": "one\n" }), now = new Date(), old = new Date(2026, 2, 5, 14, 7), yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 30);
  git(repo, "switch", "-qc", "topic"); commitOn(repo, "Old", old); commitOn(repo, "Yesterday's", yesterday); commitOn(repo, "Today's", now); git(repo, "tag", "v1");
  git(repo, "switch", "-q", "main"); git(repo, "merge", "-q", "--ff-only", "topic"); git(repo, "push", "-q", "origin", "main"); write(repo, "f.txt", "two\n");
  await openRepository(repo);
  const region = execFileSync("powershell", ["-NoProfile", "-Command", "(Get-Culture).Name"], { encoding: "utf8" }).trim();
  const system = (date, options) => plain(new Intl.DateTimeFormat(region, options).format(date));
  const day = (subject) => ev(`return ${row(subject)}.querySelector('.commit-meta .row-tip').textContent`).then(plain);
  const tip = (subject) => ev(`return ${row(subject)}.querySelector('.commit-meta .row-tip').title`).then(plain);
  const labels = () => ev(`return [...${row("Today's")}.querySelectorAll('.ref-chip')].map((e)=>e.textContent.trim()+(e.querySelector('[role=img]')?'+'+e.title:'')).join()`);
  check("the history says the days as the system does", await day("Old") === system(old, { dateStyle: "medium" }), await day("Old"));
  check("Today and Yesterday", await day("Today's") === "Today" && await day("Yesterday's") === "Yesterday");
  check("the whole date is a tooltip", await tip("Today's") === `${system(now, { dateStyle: "medium" })} ${system(now, { timeStyle: "short" })}`, await tip("Today's"));
  check("a branch and the remote one that it follows have one label", await labels() === "main+main is up to date with origin/main,topic,v1", await labels());
  await shot("spaced");
  await mouse(`${row("Old")}.querySelector('.commit-meta .row-tip')`);
  check("a click on the date selects the commit", await wait("document.querySelector('.commit-details h2')?.innerText==='Old'"));
  check("the details have the time too", plain(await ev("return document.querySelector('.commit-author p:last-child').innerText")) === `${system(old, { dateStyle: "medium" })} ${system(old, { timeStyle: "short" })}`);
  await mouse(`${row("Today's")}.querySelector('.ref-chip.row-tip')`);
  check("so does a click on the label", await wait("document.querySelector('.commit-details h2')?.innerText===\"Today's\""));
  check("Today comes with the time", plain(await ev("return document.querySelector('.commit-author p:last-child').innerText")) === `Today ${system(now, { timeStyle: "short" })}`);
  check("without a picture, an author has a letter", await ev("return document.querySelector('.commit-author .avatar').innerText") === "G" && !await ev("return !!document.querySelector('.avatar img')"));
  await clickOn(id("commit-back"));

  const height = (selector) => ev(`return Math.round(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().height)`), order = () => ev("return [...document.querySelectorAll('.status-pane')].map((e)=>e.getAttribute('aria-label')).join()");
  const spaced = [await height(".commit-list li"), await height(".commit-graph"), await height(".reference-item"), await height(".status-pane li")];
  check("the staged changes come first", await order() === "Staged changes,Unstaged changes");
  await openSettings("Appearance"); await set("lines_height", "compact"); await page("Layout"); await set("swap_status_panes", true); await set("merge_tracked_branches_in_log", false);
  await page("Date/Time"); await set("date_format_use_default", false); await type("date_format_custom_format", "yyyy-MM-dd"); await set("date_format_is_24h", false); await set("date_format_use_relative", false);
  check("nothing but a theme changes before Save", await height(".commit-graph") === 40 && await day("Today's") === "Today");
  await save();
  const compact = [await height(".commit-list li"), await height(".commit-graph"), await height(".reference-item"), await height(".status-pane li")];
  check("the compact rows are lower, and the graph follows", compact.every((size, index) => size < spaced[index]) && compact[1] === 34 && compact[0] >= 34, `${spaced} -> ${compact}`);
  check("the unstaged changes come first", await order() === "Unstaged changes,Staged changes");
  check("each branch has its label", await labels() === "main,origin/main,topic,v1", await labels());
  check("the dates have the format that was asked for", await day("Old") === "2026-03-05" && await tip("Old") === "2026-03-05 02:07 PM" && /^\d{4}-\d\d-\d\d$/.test(await day("Today's")), await tip("Old"));
  await shot("compact");

  const width = await ev("return innerWidth");
  await openSettings("Appearance"); await set("scale_ui", "150"); await save();
  check("the scale is that of the window", await wait(`Math.abs(innerWidth*1.5-${width})<3`), `${width} -> ${await ev("return innerWidth")}`);
  await restart(); await openRepository(repo);
  check("it stays after a restart", await wait(`Math.abs(innerWidth*1.5-${width})<3`));
  check("the page has its room, and no more", await ev("return document.documentElement.scrollWidth<=innerWidth")); await shot("scale-150");
  await openSettings("Appearance"); await set("scale_ui", "300"); await save(); await wait(`Math.abs(innerWidth*3-${width})<4`);
  const inside = (expression) => ev(`const r=${expression}.getBoundingClientRect();return r.top>=-1&&r.left>=-1&&r.bottom<=innerHeight+1&&r.right<=innerWidth+1`);
  check("the settings are at hand at 300 %", await inside(SETTINGS)); await clickOn(SETTINGS); await wait("document.querySelector('.settings-dialog[open]')"); await shot("scale-300");
  const reach = async (expression) => { await ev(`${expression}.scrollIntoView()`); return inside(expression); };
  check("the dialog can still be used at 300 %", await reach(button(".settings-body nav", "Logs")) && await reach(id("scale_ui")) && await reach(SAVE) && await ev("const d=document.querySelector('.settings-dialog');return d.scrollWidth<=d.clientWidth+1"));
  await set("scale_ui", "100"); await save(); check("and the scale put back", await wait(`innerWidth===${width}`));
}

async function avatarsGroup() {
  const repo = create("project", { "f.txt": "one\n" }), hash = (email) => createHash("sha256").update(email).digest("hex"), now = Date.now();
  // Around the head, it is transparent.
  const picture = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><g fill="#e07a5f"><circle cx="30" cy="22" r="13"/><path d="M6 60a24 20 0 0 1 48 0z"/></g></svg>').toString("base64");
  for (const [message, author] of [["Ada's", "Ada <Ada@Example.invalid>"], ["Zoé's", "zoé <zoe@example.invalid>"]]) { write(repo, "f.txt", `${message}\n`); git(repo, "add", "f.txt"); commitOn(repo, message, now, author); }
  const outside = []; // what the page asks of any server but its own
  on["Network.requestWillBeSent"] = ({ request: { url } }) => { if (!/^(http:\/\/(tauri|ipc)\.localhost\/|data:|blob:|about:)/.test(url)) outside.push(url); };
  const asked = [];
  on["Fetch.requestPaused"] = ({ requestId, request: { url, headers } }) => {
    asked.push({ url, headers });
    const known = url.includes(hash("ada@example.invalid"));
    void cdp("Fetch.fulfillRequest", known ? { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "image/svg+xml" }], body: picture } : { requestId, responseCode: 404 });
  };
  await cdp("Network.setBlockedURLs", { urls: [] }); await cdp("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
  await openRepository(repo);
  check("opening a repository asks nothing of any server", !outside.length, outside.join());
  const AVATAR = "document.querySelector('.commit-author .avatar')", PICTURE = `${AVATAR}.querySelector('img')`;
  await clickOn(`${row("Ada's")}.querySelector('button')`);
  check("the picture of the author comes from Gravatar, in place of the letter", await wait(`${AVATAR}?.innerText===''&&${PICTURE}.naturalWidth===60`) && await ev(`return getComputedStyle(${AVATAR}).backgroundColor`) === "rgba(0, 0, 0, 0)");
  const [first] = asked;
  check("which only gets a hash of the address", asked.length === 1 && first.url === `https://www.gravatar.com/avatar/${hash("ada@example.invalid")}?s=60&d=404`, first?.url);
  check("and nothing of the page nor of the repository", !Object.keys(first.headers).some((name) => /^(referer|cookie|origin)$/i.test(name)) && !/example|project|ada/i.test(JSON.stringify(first.headers)), JSON.stringify(first.headers));
  await shot("avatar");
  await clickOn(`${row("Zoé's")}.querySelector('button')`);
  check("who has none keeps the first letter", await wait("document.querySelector('.commit-details h2')?.innerText===\"Zoé's\"") && await wait(`!${PICTURE}`) && await ev(`return ${AVATAR}.innerText`) === "Z" && asked.length === 2);
  const versions = async () => { await openMenu(`document.querySelector('[aria-label="View diff for f.txt"]')`); await choose("File history"); await wait("document.querySelectorAll('.version-list li').length===3"); };
  await versions();
  check("the versions of a file have them too", await wait("[...document.querySelectorAll('.version-list .avatar')].map((e)=>e.innerText||e.children.length).join()==='Z,1,G'"));
  await shot("file-history"); await clickOn(id("file-history-close"));

  await openSettings("Appearance"); await set("avatar_provider", "none"); await save();
  const before = outside.length; await clickOn(id("commit-back")); await clickOn(`${row("Ada's")}.querySelector('button')`); await wait("document.querySelector('.commit-details h2')?.innerText===\"Ada's\"");
  await versions(); await sleep(500);
  check("without avatars, no server is asked for anything", outside.length === before && await ev("return document.querySelectorAll('.avatar').length>3&&!document.querySelector('.avatar img')"), outside.slice(before).join());
  check("nor is any other server ever", outside.every((url) => url.startsWith("https://www.gravatar.com/avatar/")));
  const blocked = await ev("return new Promise((resolve)=>{document.addEventListener('securitypolicyviolation',(event)=>resolve(event.violatedDirective),{once:true});const image=new Image();image.onload=()=>resolve('loaded');image.src='https://example.invalid/x.png'})");
  check("the page could not ask another one", blocked === "img-src", blocked);
}

async function gitGroup() {
  const lines = (first, last) => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`, MERGE = "Merge into current";
  const { repo, bare } = withRemote({ "f.txt": "one\n", "g.txt": lines("1", "9") }), other = join(work, "elsewhere");
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", { "g.txt": lines("one", "9") });
  git(repo, "switch", "-qc", "later"); commit(repo, "Later", { "g.txt": lines("first", "9") });
  git(repo, "switch", "-q", "main"); write(repo, "g.txt", lines("1", "mine"));
  await openRepository(repo); await chooseOn(branch("topic"), MERGE);
  check("a merge is a fast-forward, with the changes put aside meanwhile", await said("Merged topic into main") && last(repo) === "Topic < Base" && content(repo, "g.txt") === lines("one", "mine"), `${last(repo)} / ${await alerted()}`);

  await openSettings("Environment"); await type("clone_default_directory", work);
  await page("Branches"); await set("fast_forward_merge", false); await set("auto_stash_on_merge", false);
  await page("Remote actions"); await set("pull_with_rebase", true); await set("push_with_lease", false); await save();
  await chooseOn(branch("later"), MERGE);
  const refused = await failure();
  check("without that, a merge over a changed file is refused", /g\.txt/.test(refused) && last(repo) === "Topic < Base" && content(repo, "g.txt") === lines("one", "mine"), refused);
  git(repo, "restore", "g.txt"); await openRepository(repo); await chooseOn(branch("later"), MERGE);
  check("and a merge makes its commit when the settings say so", await said("Merged later into main") && last(repo) === "Merge branch 'later' into main < Topic < Later", last(repo));

  git(repo, "switch", "-qc", "mine", "--track", "origin/main"); commit(repo, "Mine", { "f.txt": "mine\n" });
  git(work, "clone", "-q", bare, other); commit(other, "Theirs", { "t.txt": "t\n" }); git(other, "push", "-q");
  await openRepository(repo); await clickOn(button(".toolbar", "Pull"));
  check("a pull rebases", await said("Pulled origin/main into mine") && last(repo) === "Mine < Theirs", `${last(repo)} / ${await alerted()}`);
  commit(other, "Newer", { "t.txt": "newer\n" }); git(other, "push", "-q");
  await click(`document.querySelector('.toolbar [aria-label="Push: other ways"]')`); await choose("Force push");
  check("without the lease, a forced push takes the place of what was never fetched", await said("Pushed 'mine' to 'origin/main'") && git(bare, "rev-parse", "main") === head(repo), `${await text(".activity")} / ${await alerted()}`);
  await clickOn("document.querySelector('.tab-new')"); await clickOn(button(".welcome-panel", "Clone"));
  check("a clone goes to the folder of the settings", await ev(`return ${id("clone-parent")}.value`) === work); await escape();
}

const WRONG = "wrong-7c2e", RIGHT = "right-4b1d é", basic = (password) => `Basic ${Buffer.from(`me:${password}`).toString("base64")}`;
const NAME = "git.example.invalid"; // only the proxies know where it is
const listen = async (server) => { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); server.unref(); return server.address().port; };
/** Joins two connections. */
const join2 = (one, other) => { for (const end of [one, other]) end.on("error", () => {}); one.pipe(other).pipe(one); };
/** Both proxies let `me` in with `RIGHT`, and note the servers that they were asked for. */
async function httpProxy(ports, passed) {
  const known = ({ headers }) => headers["proxy-authorization"] === basic(RIGHT), refusal = { "Proxy-Authenticate": 'Basic realm="Proxy"' };
  const server = createServer((asked, answer) => {
    if (!known(asked)) return answer.writeHead(407, refusal).end();
    const { hostname, pathname, search } = new URL(asked.url); passed.push(`http ${hostname}`);
    asked.pipe(request({ host: "127.0.0.1", port: ports.http, path: pathname + search, method: asked.method, headers: asked.headers }, (given) => { answer.writeHead(given.statusCode, given.headers); given.pipe(answer); }));
  });
  server.on("connect", (asked, socket) => {
    if (!known(asked)) return socket.end(`HTTP/1.1 407 No\r\nProxy-Authenticate: ${refusal["Proxy-Authenticate"]}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    passed.push(`connect ${asked.url}`);
    const onward = connect(ports.https, "127.0.0.1", () => { join2(socket, onward); socket.write("HTTP/1.1 200 OK\r\n\r\n"); });
  });
  return listen(server);
}
async function socksProxy(ports, passed) { // RFC 1928 and 1929
  return listen(createTcpServer(async (socket) => {
    socket.on("error", () => {});
    let held = Buffer.alloc(0);
    const take = async (count) => { while (held.length < count) held = Buffer.concat([held, (await once(socket, "data"))[0]]); const taken = held.subarray(0, count); held = held.subarray(count); return taken; };
    const [, methods] = await take(2);
    if (!(await take(methods)).includes(2)) return socket.end(Buffer.from([5, 255]));
    socket.write(Buffer.from([5, 2]));
    const [, length] = await take(2), name = String(await take(length)), [size] = await take(1), secret = String(await take(size)), right = name === "me" && secret === RIGHT;
    socket.write(Buffer.from([1, right ? 0 : 1])); if (!right) return socket.end();
    const [, , , kind] = await take(4), [long] = await take(1), host = kind === 3 ? String(await take(long)) : "an address"; await take(2);
    passed.push(`socks ${host}`);
    const onward = connect(ports.http, "127.0.0.1", () => { join2(socket, onward); socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); });
  }));
}

async function networkGroup() {
  const root = join(work, "server"), passed = []; mkdirSync(root);
  const plainServer = await startGitServer(root, env), ports = { http: Number(new URL(plainServer.url("")).port) };
  const openssl = join(git(work, "--exec-path"), "../../bin/openssl.exe"), [certificate, secret] = ["cert.pem", "key.pem"].map((name) => join(work, name));
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", secret, "-out", certificate, "-days", "2", "-subj", `/CN=${NAME}`, "-addext", `subjectAltName=DNS:${NAME}`], { stdio: "ignore" });
  ports.https = await listen(createSecureServer({ key: readFileSync(secret), cert: readFileSync(certificate) }, (asked, answer) => {
    asked.pipe(request({ host: "127.0.0.1", port: ports.http, path: asked.url, method: asked.method, headers: asked.headers }, (given) => { answer.writeHead(given.statusCode, given.headers); given.pipe(answer); }));
  }));
  const [http, socks] = [await httpProxy(ports, passed), await socksProxy(ports, passed)];
  const seed = create("seed", { "f.txt": "one\n" }), bare = join(root, "project.git"), repo = join(work, "project");
  git(work, "clone", "-q", "--bare", seed, bare); git(work, "clone", "-q", bare, repo); git(repo, "remote", "set-url", "origin", `http://${NAME}/project.git`);
  let count = 0; const news = () => { const id = commit(seed, `News ${++count}`, { "f.txt": `${count}\n` }); git(seed, "push", "-q", bare, "main"); return id; };
  const before = [readFileSync(gitConfig, "utf8"), content(repo, ".git/config")].join();

  const ASK = "dialog[aria-labelledby=credential-title]";
  const question = async () => { if (!await wait(`document.querySelector('${ASK}:not([data-seen])')`)) throw Error(`no question; ${await text("dialog[open]") || await text(".repository-error")}`); return flat(await ev(`const dialog=document.querySelector('${ASK}');dialog.dataset.seen='';return dialog.innerText`)); };
  const say = async (value) => { await cdp("Input.insertText", { text: value }); await key("Enter", "Enter", 13, { text: "\r" }); };
  const start = () => clickOn(button(".toolbar", "Fetch"));
  /** What the page says of the fetch once it has ended. */
  const fetched = async () => { await wait("!document.getElementById('network-cancel')"); return flat(await text(".repository-error") || await text(".activity")); };
  const has = (commit) => git(repo, "rev-parse", "origin/main") === commit;
  const asks = (proxy) => `Sign in to the proxy The proxy of the settings asks for a user name and a password: ${proxy} User name Password Cancel Continue`;
  await openRepository(repo);

  await openSettings("Proxy"); await set("use_proxy", true); await type("proxy_host_name", "127.0.0.1"); await type("proxy_port_number", String(http)); await set("proxy_use_auth", true); await type("proxy_host_user", "me");
  await shot("proxy"); await save();
  let commitId = news(); await start();
  const first = await question();
  check("the password of the proxy is asked for when Git needs it", first === asks(`http://127.0.0.1:${http}`), first);
  check("with the user name of the settings", await ev(`return ${id("credential-name")}.value`) === "me" && await focusOn("credential-secret"));
  await shot("proxy-password"); await say(WRONG);
  const refused = await fetched(); // Git asks once for a proxy
  check("its refusal is told", /proxy refused the user name or the password/.test(refused) && !has(commitId), refused);
  await start(); const again = await question();
  check("the wrong one is not used again", again === first, again);
  await say(RIGHT); const done = await fetched();
  check("then the fetch goes through the proxy, which alone knows the server", has(commitId) && passed.length > 0 && passed.every((entry) => entry === `http ${NAME}`), `${done} | ${passed}`);
  commitId = news(); await start(); await fetched();
  check("the next one asks nothing", has(commitId) && !await ev(`return !!document.querySelector('${ASK}')`));

  git(repo, "remote", "set-url", "origin", `https://${NAME}/project.git`); commitId = news(); await openRepository(repo); await start();
  const unknown = await fetched();
  check("a certificate that nobody vouches for is refused", !has(commitId) && /SEC_E_UNTRUSTED_ROOT|certificate/.test(unknown), unknown); // Windows says it in its language
  await openSettings("Security"); await set("verify_ssl", false); await shot("security"); await save(); await start(); const trusted = await fetched();
  check("unless the settings do not verify it", has(commitId) && passed.at(-1) === `connect ${NAME}:443`, trusted);

  await openSettings("Authentication"); await set("cache_credentials_in_memory", false); await save();
  for (const time of ["at once", "and each time"]) {
    commitId = news(); await start(); const asked = await question(); await say(RIGHT); await fetched();
    check(`nothing is remembered when the settings say so: ${time}`, asked === asks(`http://127.0.0.1:${http}`) && has(commitId), asked);
  }

  git(repo, "remote", "set-url", "origin", `http://${NAME}/project.git`); commitId = news(); await openRepository(repo);
  await openSettings("Proxy"); await set("proxy_type", "socks"); await type("proxy_port_number", String(socks)); await page("Authentication"); await set("cache_credentials_in_memory", true); await save(); await start();
  const other = await question(); check("a SOCKS proxy asks as well", other === asks(`socks5h://127.0.0.1:${socks}`), other);
  await say(WRONG); const failed = await fetched();
  check("and its refusal is told", /proxy refused the user name or the password/.test(failed) && !has(commitId), failed); await shot("socks-refused");
  await start(); const retried = await question(); await say(RIGHT); await fetched();
  check("the wrong one is not used again there either, and the right one works", retried === other && has(commitId) && passed.at(-1) === `socks ${NAME}`, retried);

  check("no password is in the settings", ![WRONG, RIGHT].some((password) => readFileSync(FILE, "utf8").includes(password)) && stored().proxy_host_user === "me");
  check("the configuration of Git is as it was, but for the address of the remote", [readFileSync(gitConfig, "utf8"), content(repo, ".git/config")].join() === before);
}

async function terminalGroup() {
  const repo = create("dépôt & co", { "f.txt": "one\n" }), where = join(work, "where");
  const openTerminal = async () => { await clickOn(button(".bottom-bar", "Actions")); await clickOn("document.querySelector('.quick-actions li:nth-child(2)')"); };
  // Node without a console, that runs `probe.cjs` in place of a script.
  const program = join(work, "a terminal.exe"), node = readFileSync(process.execPath); node.writeUInt16LE(2, node.readUInt32LE(0x3c) + 92); writeFileSync(program, node);
  await openRepository(repo); await openSettings("Terminal"); await type("terminal_path", program); await save(); await openTerminal();
  check("the terminal of the settings opens", await said("Opened a terminal"));
  for (let step = 0; step < 100 && !existsSync(where); step++) await sleep(100);
  check("in the folder of the repository", existsSync(where) && readFileSync(where, "utf8") === repo, existsSync(where) && readFileSync(where, "utf8"));
  check("the focus is back on the button of the actions", await focusOn("Actions")); await shot("terminal");
  writeFileSync(join(repo, "planted.exe"), node);
  for (const name of ["planted", ".\\planted.exe", join(work, "nothing.exe")]) {
    await openSettings("Terminal"); await type("terminal_path", name); await save(); await openTerminal();
    await wait("document.querySelector('.repository-error')");
    const error = flat(await text(".repository-error"));
    check("a program that is not found is said, and never looked for in the repository", error === `'${name}' was not found: choose another terminal in the settings`, error);
  }
  await shot("terminal-not-found");
}

if (process.argv[4] === "terminal") {
  writeFileSync(join(work, "probe.cjs"), `const fs = require("fs"); fs.writeFileSync(${JSON.stringify(join(work, "where.part"))}, process.cwd()); fs.renameSync(${JSON.stringify(join(work, "where.part"))}, ${JSON.stringify(join(work, "where"))}); process.exit(0);`);
  env.NODE_OPTIONS = `--require=${join(work, "probe.cjs").replaceAll("\\", "/")}`;
}
await main(fileURLToPath(import.meta.url), { dialog: dialogGroup, interface: interfaceGroup, avatars: avatarsGroup, git: gitGroup, network: networkGroup, terminal: terminalGroup });
