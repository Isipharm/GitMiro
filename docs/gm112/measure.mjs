// GM-112: what a status refresh costs in the Release application, and how many Git processes it starts. Each round trip is
// timed in the page around Tauri's own IPC, so it includes everything the page waits for; the Git processes are counted from
// Git's trace2 files in a second, untimed pass. Two executables are measured alternately on the same repositories.
// Usage: node docs/gm112/measure.mjs <release-exe> <out-dir> [samples]   (one executable per call; label = out-dir)
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as h from "./harness.mjs";
import { banner, commit, create, ev, git, ipc, openRepository, refocus, run, sleep, wait, work } from "./harness.mjs";

const [exe, out, samples = "40"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
h.target.exe = exe; h.target.out = out;
const trace = join(work, "trace"); mkdirSync(trace);

const many = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`src/dir-${index % 20}/file-${index}.txt`, `${index}\n`]));
function fixture(name) {
  const repo = create(name, { "a.txt": "base\n", ...many });
  git(repo, "switch", "-q", "-c", "topic"); commit(repo, "Topic changes a", { "a.txt": "topic\n" }); commit(repo, "Topic adds y", { "y.txt": "y\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Main changes a", { "a.txt": "main\n" });
  return repo;
}
const clean = fixture("measure-clean"), merge = fixture("measure-merge"), rebase = fixture("measure-rebase");
run(merge, ["merge", "topic"]);
git(rebase, "switch", "-q", "topic"); run(rebase, ["rebase", "main"]);

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
const stats = (values) => { const sorted = values.toSorted((a, b) => a - b); return { n: sorted.length, median: Math.round(quantile(sorted, 0.5)), p95: Math.round(quantile(sorted, 0.95)), min: Math.round(sorted[0]), max: Math.round(sorted.at(-1)) }; };
/** Round trips of `command`, one after the other, the first two left out. */
const timed = async (command, repo, count) => stats((await ev(`const out=[];for(let i=0;i<${count + 2};i++){const t=performance.now();await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},{path:${JSON.stringify(repo)}});out.push(performance.now()-t)}return out`)).slice(2));

const report = { exe: exe.split(/[\\/]/).pop(), git: git(work, "--version"), rows: [] };
await h.launch();
try {
  for (const [state, repo] of [["no operation", clean], ["merge", merge], ["rebase", rebase]]) {
    await openRepository(repo);
    const path = await ev("return document.querySelector('.repository-path').innerText");
    report.rows.push({ state, command: "refresh_repository_status", ...await timed("refresh_repository_status", path, Number(samples)) });
    report.rows.push({ state, command: "open_repository", ...await timed("open_repository", path, 10) });
  }
  // The focus itself, with nothing new and after a commit made in a terminal.
  await openRepository(clean);
  const focus = [];
  for (let i = 0; i < 6; i++) { ipc.length = 0; refocus(); await wait("true"); for (const end = Date.now() + 5000; !ipc.some((call) => call.end) && Date.now() < end; await sleep(10)); await sleep(700); focus.push(ipc.map((call) => call.name)); }
  report.focusUnchanged = focus;
  // From the status the focus asks for to the history that shows a commit made in a terminal (never, before GM-112).
  const shown = [];
  for (let i = 0; i < 8; i++) {
    commit(clean, `Terminal ${i}.`, { "a.txt": `${i}\n` }); ipc.length = 0; refocus();
    if (await wait(`document.querySelector('.history-panel').innerText.includes('Terminal ${i}.')`, 6000)) shown.push(Date.now() - ipc[0].start); else break;
    await sleep(500);
  }
  report.focusAfterCommit = shown.length ? stats(shown) : "never shown";
} finally { h.app.kill(); }
await sleep(1500);

// Second pass: the same calls with Git's trace on, one file per Git process.
h.env.GIT_TRACE2_EVENT = trace;
await h.launch();
const processes = () => readdirSync(trace).map((name) => JSON.parse(readFileSync(join(trace, name), "utf8").split("\n").find((line) => line.includes('"event":"start"'))).argv.filter((arg) => !/^(-c|core\.|log\.)/.test(arg)).slice(1).join(" ").replace(/^-C \S+ /, ""));
try {
  for (const [state, repo] of [["no operation", clean], ["merge", merge], ["rebase", rebase]]) {
    await openRepository(repo); await sleep(1500);
    const path = await ev("return document.querySelector('.repository-path').innerText");
    for (const command of ["refresh_repository_status", "open_repository"]) {
      for (const name of readdirSync(trace)) rmSync(join(trace, name));
      await ev(`await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},{path:${JSON.stringify(path)}})`);
      const started = processes();
      Object.assign(report.rows.find((row) => row.state === state && row.command === command), { processes: started.length, calls: started });
    }
  }
} finally { h.app.kill(); }
writeFileSync(join(out, "measures.json"), `${JSON.stringify(report, null, 1)}\n`);
for (const { state, command, n, median, p95, min, max, processes, calls } of report.rows) console.log(`${report.exe}\t${state}\t${command}\tn=${n}\tmedian ${median} ms\tp95 ${p95} ms\tmin ${min}\tmax ${max}\t${processes} Git processes`), command === "refresh_repository_status" && console.log(`   ${calls.map((call) => call.slice(0, 110)).join("\n   ")}`);
console.log(`focus after a commit in a terminal, until the history shows it: ${JSON.stringify(report.focusAfterCommit)}`);
console.log(`focus, nothing new: ${JSON.stringify(report.focusUnchanged.map((names) => names.join("+")))}`);
await sleep(1500);
process.exit(0);
