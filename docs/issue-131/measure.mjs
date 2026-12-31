// Issue #131: how long each everyday action takes, from the click to its result on the screen, then until the page is free for the
// next one, and how many times it starts Git. On a real Tauri executable and a real Git repository (harness of GM-112), of the size
// of a project: 2,000 files, 3,000 commits, 40 branches. Nothing is checked here: it is for two versions of GitMiro to be compared,
// one after the other, on the same computer.
// Usage: node docs/issue-131/measure.mjs <exe> <out-dir> <time|count> (RUNS=5 by default)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, branch, button, cdp, click, clickOn, entry, env, escape, ev, git, ipc, main, sleep, text, type, wait, work, write } from "../gm112/harness.mjs";

const RUNS = Number(process.env.RUNS ?? 5);
const COMMITS = 3000, BRANCHES = 40;
const path = (n) => `folder ${n % 50}/part ${n % 7}/file ${n}.txt`;

/** Written in one go: thousands of `git commit` would take minutes. */
function project(name, FILES) {
  const repo = join(work, name);
  mkdirSync(repo);
  git(repo, "init", "-q");
  const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const body = (n, turn) => Array.from({ length: 40 }, (_, line) => `Line ${line} of ${n}${line === turn % 40 ? `, changed ${turn} times` : ""}\n`).join("");
  const lines = [];
  for (let n = 0; n < COMMITS; n++) {
    const files = n ? [n % FILES] : Array.from({ length: FILES }, (_, file) => file);
    lines.push(`commit refs/heads/main\ncommitter Someone <someone@example.invalid> ${1700000000 + n * 600} +0100\n${data(`Change number ${n}\n\nWhat it is for, in a few words.\n`)}`);
    for (const file of files) lines.push(`M 100644 inline "${path(file)}"\n${data(body(file, n))}`);
  }
  execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { input: lines.join(""), env, maxBuffer: 2 ** 26 });
  git(repo, "reset", "-q", "--hard", "main");
  execFileSync("git", ["-C", repo, "update-ref", "--stdin"], { input: Array.from({ length: BRANCHES }, (_, n) => `create refs/heads/topic/${n} main~${n * 50 + 1}\n`).join(""), env });
  return repo.replaceAll("\\", "/");
}

/** Clicks on `target`, then looks at each frame: when `done` is true, then when the page takes the next click. */
const FREE = "![...document.querySelectorAll('.status-column [data-group],#commit-message')].some((control)=>control.disabled)&&!document.querySelector('[inert]')";
const timed = (target, done) => ev(`
  const is=(look)=>{try{return !!look()}catch{return false}},done=()=>is(()=>${done}),free=()=>is(()=>${FREE});
  const target=${target};if(!target||target.disabled)throw Error("cannot click");
  const start=performance.now();let shown=null;target.focus();target.click();
  return new Promise((resolve,reject)=>{const look=()=>{
    const now=performance.now()-start;
    if(shown===null&&done())shown=now;
    if(shown!==null&&free())return resolve([shown,now]);
    if(now>60000)return reject(Error("no result"));
    requestAnimationFrame(look)};look()})`);
/** Nothing is asked to Rust any more, not even by the page itself. */
async function quiet() {
  for (let still = 0, last = -1; still < 5; await sleep(100)) {
    still = ipc.length === last && ipc.every((call) => call.end) ? still + 1 : 0;
    last = ipc.length;
  }
}

const trace = join(work, "trace");
// Which slows each of them. Not GIT_TRACE2_EVENT, which GitMiro sets for some.
if (process.argv[4] === "count") { mkdirSync(trace); Object.assign(env, { GIT_TRACE2_PERF: trace, GIT_TRACE2_PERF_BRIEF: "1" }); }
/** The Git commands that GitMiro started, at the depth `d0`: those that Git starts itself are deeper. */
const seen = new Map();
function started() {
  for (const name of readdirSync(trace)) {
    if (seen.has(name)) continue;
    const line = readFileSync(join(trace, name), "utf8").split("\n").find((line) => / \| start +\|/.test(line));
    if (!line) continue;
    const argv = line.split("|").slice(7).join("|").match(/'[^']*'|\S+/g);
    const words = argv.slice(1).filter((word, at, all) => !["-c", "-C"].includes(all[at - 1]) && !word.startsWith("-"));
    seen.set(name, { app: line.startsWith("d0") && argv.includes("core.fsmonitor=false"), words: words[0] });
  }
  return [...seen.values()];
}

const rows = [];
async function measure(name, counting, step) {
  for (let run = 0; run < (counting ? 1 : RUNS); run++) {
    const [target, done, justBefore] = await step(run);
    await quiet();
    const before = counting && started().length;
    justBefore?.();
    const [shown, free] = await timed(target, done);
    await quiet();
    if (counting) {
      const all = started().slice(before), own = all.filter(({ app }) => app);
      rows.push({ name, own: own.length, inside: all.length - own.length, words: own.map(({ words }) => words).join(" ") });
    } else rows.push({ name, shown, free });
    await escape();
  }
}

const row = (list, verb, n) => `document.querySelector(${JSON.stringify(`${list} [aria-label='${verb} ${path(n)}']`)})`;
const none = (list) => `!document.querySelector(${JSON.stringify(`${list} [data-group]`)})`;
const all = (list) => `document.querySelector(${JSON.stringify(`${list} .status-all`)})`;
const choice = async (row, label) => {
  await clickOn(row);
  await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "F10", code: "F10", windowsVirtualKeyCode: 121, modifiers: 8 });
  await wait(`${entry(label)}?.getAttribute('aria-disabled')==='false'`);
  return entry(label);
};
const tab = (name) => `[...document.querySelectorAll('.tab-bar [role=tab]')].find((tab)=>tab.textContent===${JSON.stringify(name)})`;
const recent = (repo) => `[...document.querySelectorAll('.recent-repository')].find((item)=>item.querySelector('span').textContent===${JSON.stringify(repo)})`;
const title = (name) => `document.querySelector('.repository-heading h1')?.textContent===${JSON.stringify(name)}`;
const READ = "document.querySelector('.commit-list .commit-subject')&&document.querySelector('.reference-item')";
const control = (letter) => cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: 2 });

async function actions(counting) {
  const repo = project("project", 2000), other = project("other", 200), current = () => git(repo, "branch", "--show-current");
  for (let n = 0; n < 12; n++) write(repo, path(n * 3), `Changed ${n}\n`);
  for (let n = 0; n < 5; n++) write(other, path(n), `Changed ${n}\n`);
  await ev(`localStorage.setItem('gitmiro.recentRepositories',${JSON.stringify(JSON.stringify([repo, other]))});localStorage.removeItem('gitmiro.tabs')`);
  await cdp("Page.reload"); await sleep(200); await wait(recent(other));

  // Each time in a new tab, closed before the next one. What Git kept of the files in memory is the same for each version.
  await measure("open a repository", counting, async (run) => {
    if (run) { await control("w"); await wait(recent(other)); }
    return [recent(other), `${title("other")}&&${READ}`];
  });
  await control("t"); await click(recent(repo)); await wait(`${title("project")}&&${READ}`);
  await measure("go to another tab", counting, async (run) => [tab(run % 2 ? "project" : "other"), title(run % 2 ? "project" : "other")]);
  await click(tab("project")); await wait(title("project"));

  await measure("stage a file", counting, async (run) => [row(UNSTAGED, "Stage", run * 3), `${row(STAGED, "Unstage", run * 3)}&&!${row(UNSTAGED, "Stage", run * 3)}`]);
  await measure("unstage a file", counting, async (run) => [row(STAGED, "Unstage", run * 3), `${row(UNSTAGED, "Stage", run * 3)}&&!${row(STAGED, "Unstage", run * 3)}`]);
  await measure("stage all", counting, async (run) => {
    if (run) { await click(all(STAGED)); await wait(none(STAGED)); }
    return [all(UNSTAGED), `${none(UNSTAGED)}&&!${none(STAGED)}`];
  });
  await click(all(STAGED)); await wait(none(STAGED));
  await measure("commit", counting, async (run) => {
    await clickOn(row(UNSTAGED, "Stage", 33 - run * 3)); await wait(row(STAGED, "Unstage", 33 - run * 3)); await type("commit-message", `Commit ${run}`);
    return [button(".commit-composer", "Commit"), `document.querySelector('.commit-list .commit-subject').textContent==='Commit ${run}'&&${none(STAGED)}`];
  });
  await measure("create a branch", counting, async (run) => {
    await wait("!document.querySelector('dialog[open]')");
    await control("b"); await wait("document.getElementById('branch-name')"); await type("branch-name", `new-${run}`);
    return [button("dialog[open]", "Create"), `document.querySelector('.branch-label').innerText==='new-${run}'&&!document.querySelector('dialog[open]')`];
  });
  await measure("switch branches", counting, async () => {
    const to = current() === "main" ? "new-0" : "main";
    return [await choice(branch(to), "Checkout branch"), `document.querySelector('.branch-label').innerText==='${to}'`];
  });
  await measure("stash everything", counting, async (run) => {
    if (run) { await click(await choice("document.querySelector(\"[aria-label='Stashes'] .reference-item\")", "Pop")); await wait(`!${none(UNSTAGED)}`); }
    return ["document.querySelector('[aria-label=\"Stash all changes\"]')", `${none(UNSTAGED)}&&document.querySelector("[aria-label='Stashes'] .reference-item")`];
  });
  await measure("pop a stash", counting, async (run) => {
    if (run) { await click("document.querySelector('[aria-label=\"Stash all changes\"]')"); await wait(none(UNSTAGED)); }
    return [await choice("document.querySelector(\"[aria-label='Stashes'] .reference-item\")", "Pop"), `!${none(UNSTAGED)}&&!document.querySelector("[aria-label='Stashes'] .reference-item")`];
  });
  await measure("refresh", counting, async (run) => {
    await ev("window.refresher??=Object.assign(document.createElement('button'),{onclick:()=>document.dispatchEvent(new KeyboardEvent('keydown',{keyCode:116,key:'F5',bubbles:true}))})");
    // The page finds it by itself after a while.
    return ["window.refresher", `document.querySelector('.commit-list .commit-subject').textContent==='Elsewhere ${run}'`, () => git(repo, "commit", "-q", "--allow-empty", "-m", `Elsewhere ${run}`)];
  });
  if (await ev("return !!document.querySelector('.repository-error')")) console.log(`ERROR ${await text(".repository-error")}`);
}

const median = (numbers) => numbers.sort((a, b) => a - b)[numbers.length >> 1];
await main(fileURLToPath(import.meta.url), {
  time: async () => {
    await actions(false);
    for (const name of new Set(rows.map((row) => row.name))) {
      const of = rows.filter((row) => row.name === name), shown = of.map((row) => row.shown), free = of.map((row) => row.free);
      console.log(`${name.padEnd(20)}\tshown after ${String(Math.round(median(shown))).padStart(5)} ms\tfree after ${String(Math.round(median(free))).padStart(5)} ms\t(${of.map((row) => Math.round(row.shown)).join(", ")})`);
    }
  },
  count: async () => {
    await actions(true);
    for (const { name, own, inside, words } of rows) console.log(`${name.padEnd(20)}\t${String(own).padStart(3)} Git started, ${inside} by Git itself\t${words}`);
  },
});
