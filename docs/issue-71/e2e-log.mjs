// Issue #71, Windows E2E: each operation that fails leaves one line in the log, without what the hooks print nor the secrets of
// the URLs, and the settings show the file. On a real Tauri executable and real Git repositories (harness of GM-112), with a debug
// build: a release one ignores the folder of the run and writes in the log of the user.
// No window of Explorer opens: a program of the same name, next to the executable, takes its place and notes what it was asked.
// Usage: node docs/issue-71/e2e-log.mjs <debug-exe> <out-dir> [failures|folder]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, act, askBranch, banner, button, cdp, check, clickOn as click, commit, create, escape, ev, flat, git, head, key, main, openRepository, said, shot, sleep, text, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

const SECRET = "hunter2", FULL = 1024 * 1024, { version } = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const folder = join(work, "app"), logs = join(work, "app-data", "logs"), log = join(logs, "gitmiro.log"), noted = join(folder, "noted.txt");
if (process.argv[4]) {
  const source = join(folder, "explorer.cs"), exe = join(folder, "gitmiro.exe");
  mkdirSync(folder); mkdirSync(logs, { recursive: true });
  copyFileSync(process.argv[2], exe); process.argv[2] = exe;
  writeFileSync(source, `class Explorer { static void Main() { System.IO.File.WriteAllText(@"${noted}", System.Environment.CommandLine); } }`);
  execFileSync(join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), ["/nologo", "/target:winexe", `/out:${join(folder, "explorer.exe")}`, source]);
  writeFileSync(log, "x".repeat(FULL));
}

/** The files of the log of the user, which no test may touch. */
const ofTheUser = () => { const path = join(process.env.LOCALAPPDATA, "com.isipharm.gitmiro", "logs"); return existsSync(path) ? readdirSync(path).map((name) => { const { size, mtimeMs } = statSync(join(path, name)); return `${name} ${size} ${mtimeMs}`; }).join() : "none"; };
const before = ofTheUser();
const untouched = () => check("the log of the user is as it was", ofTheUser() === before, before);

let read = 0;
/** What the log says since the last call, without the times: `count` lines, or more if something is wrong. */
async function lines(count) {
  const all = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(read, -1) : [];
  for (const end = Date.now() + 15000; all().length < count && Date.now() < end;) await sleep(100);
  await sleep(300);
  const found = all(); read += found.length;
  return found.map((line) => line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ /, "")).join("\n");
}
const slashed = (path) => path.replaceAll("\\", "/"), quoted = (path) => JSON.stringify(path);
const hook = (repo, name, script) => write(repo, `.git/hooks/${name}`, `#!/bin/sh\n${script}\n`);
const LOOK_FOR_SECRETS = `echo "a.txt: password = ${SECRET}"; echo "error: a secret is about to be committed: ${SECRET}" >&2; exit 1`;
const COMMIT = button(".commit-composer", "Commit staged changes"), REFUSED = ".commit-composer [role=alert]";
/** Commits what is staged, and returns why it could not be done. */
async function refusedCommit() { await click(COMMIT); await wait(`document.querySelector('${REFUSED}')&&!${COMMIT}.disabled`); return flat(await text(REFUSED)); }
async function committed() { await click(COMMIT); await wait("document.getElementById('commit-message').value===''"); }

async function failuresGroup() {
  const first = await lines(1);
  check("the log starts with the version, and the full one is put aside", first === `INFO GitMiro ${version} starting` && statSync(join(logs, "gitmiro.old.log")).size === FULL, first);

  const nothing = join(work, "nothing"); mkdirSync(nothing);
  await ev(`localStorage.setItem('gitmiro.recentRepositories',JSON.stringify([${quoted(nothing)}]))`);
  await cdp("Page.reload"); await sleep(200); await click("document.querySelector('.recent-repository')");
  const missing = await lines(1);
  check("a repository that cannot be opened: the operation, the repository and the cause", missing === `ERROR Could not open the repository | ${quoted(nothing)} | "Failed to open repository, could not find a repository in the specified path"`, missing);

  const clone = async (source, name) => {
    await type("clone-source", source); await type("clone-parent", work); await type("clone-folder", name);
    await click(button("#clone-dialog footer", "Clone"));
  };
  await click(button("main", "Clone")); await clone(`http://me:hunt/er2@127.0.0.1:1/r.git?token=${SECRET}`, "cloned");
  await wait("document.getElementById('clone-error')");
  const cloned = await lines(1);
  check("a clone: no password, even one that Git takes for a path and prints", cloned.startsWith(`ERROR Could not clone | ${quoted(join(work, "cloned"))} | "fatal: `) && cloned.includes("'http://***@127.0.0.1:1/r.git?***'") && !/hunt|er2/.test(cloned), cloned);

  let asked = 0;
  const silent = createServer(() => { asked++; }); // never answers
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve)); silent.unref();
  const slow = `http://127.0.0.1:${silent.address().port}/r.git`;
  const reached = async (count) => { for (const end = Date.now() + 60000; asked < count && Date.now() < end;) await sleep(100); return asked >= count; };
  await clone(slow, "cancelled"); const cloning = await reached(1);
  await click(button("#clone-dialog footer", "Cancel")); await wait("/cancelled/i.test(document.getElementById('clone-error')?.innerText)");
  const cancelled = await text("#clone-error");
  check("a cancelled clone is no failure", cloning && /cancelled/i.test(cancelled) && await lines(0) === "", cancelled);

  const { repo, bare } = withRemote({ "a.txt": "base\n" }), here = quoted(slashed(repo));
  git(repo, "switch", "-qc", "topic"); commit(repo, "Theirs", { "a.txt": "theirs\n" }); git(repo, "switch", "-q", "main"); const mine = commit(repo, "Mine", { "a.txt": "mine\n" });
  write(repo, "b.txt", "b\n"); git(repo, "add", "b.txt"); hook(repo, "pre-commit", LOOK_FOR_SECRETS);
  await openRepository(repo); await type("commit-message", "The message of the commit");
  const shown = await refusedCommit(), refused = await lines(1);
  check("a commit that a hook refuses: the page has the words of the hook, not the log", shown.includes(SECRET) && head(repo) === mine && refused === `ERROR Could not create commit | ${here} | "The pre-commit hook failed" (lines of output left out: 2)`, `${shown} / ${refused}`);
  hook(repo, "pre-commit", "exit 0"); await committed();
  check("a commit that is made leaves no line", head(repo) !== mine && await lines(0) === "");

  const ask = (command, args) => ev(`return window.__TAURI_INTERNALS__.invoke('${command}',${JSON.stringify(args)}).then(()=>'done',String)`), operationId = crypto.randomUUID();
  const adding = ask("change_submodule", { path: slashed(repo), action: { add: { url: slow, folder: "slow" } }, operationId }), before = asked;
  const running = await reached(before + 1), overtaken = await ask("open_repository", { path: slashed(repo) });
  await ask("cancel_fetch", { operationId }); const added = await adding;
  check("nor does a reading that an action overtakes, nor this action, cancelled", running && /^A submodule is being changed/.test(overtaken) && /^Cancelled/.test(added) && await lines(0) === "", `${overtaken} / ${added}`);

  write(bare, "hooks/pre-receive", `#!/bin/sh\necho "${SECRET}" >&2; exit 1\n`);
  await click(button(".sync-group", "Push…"));
  for (const label of ["Prepare preview", "Observe remote", "Validate confirmation", "Confirm push", "Done"]) await click(button(`${DIALOG} footer`, label));
  const pushed = await lines(1);
  check("a push that the server refuses, without the words of its hook", pushed.startsWith(`ERROR Could not push | ${here} | "'origin' refs/heads/main: ServerRejected\\n`) && pushed.includes("[remote rejected] (pre-receive hook declined)") && !pushed.includes(SECRET), pushed);

  await askBranch("topic", button(".branch-details", "Merge into current…"), "Merge"); await click(button(DIALOG, "Merge"));
  await wait("document.querySelector('.operation-banner')");
  check("a merge that stops on conflicts is no failure", /conflict/i.test(await banner()) && await lines(0) === "", flat(await banner()));
  write(repo, "a.txt", "both\n"); git(repo, "add", "a.txt"); hook(repo, "pre-commit", LOOK_FOR_SECRETS); await openRepository(repo);
  const stopped = await act("continue"), kept = await lines(1);
  check("its end is one when a hook refuses it", kept === `ERROR Could not continue the operation | ${here} | "The pre-commit hook failed\\ngit merge --continue: Stopped\\nGitRefused" (lines of output left out: 2)`, `${stopped} / ${kept}`);

  for (const name of ["direct", "missing"]) git(repo, "remote", "add", name, name === "direct" ? `http://me:${SECRET}@127.0.0.1:1/r.git?token=${SECRET}` : join(work, "missing.git"));
  await openRepository(repo); await click(button(".remotes-group > .branch-actions", "Fetch all…")); await click(button(DIALOG, "Fetch")); await wait("document.getElementById('fetch-summary')");
  const fetched = await lines(2);
  check("a fetch: one line for each remote that failed", fetched.split("\n").length === 2 && fetched.startsWith(`ERROR Could not fetch | ${here} | "'direct': fatal: unable to access 'http://127.0.0.1:1/r.git?***`) && fetched.includes(`\nERROR Could not fetch | ${here} | "'missing': fatal: `), fetched);

  const whole = readFileSync(log, "utf8");
  check("nothing else in the log, no secret and no message", await lines(0) === "" && whole.split("\n").length === read + 1 && ![SECRET, "hunt", "er2", "The message", "Theirs", "about to be"].some((word) => whole.includes(word)), `${read} lines`);
  silent.close(); untouched();
}

async function folderGroup() {
  const LOGS = button(".settings-dialog", "Open the logs folder"), repo = create("project", { "a.txt": "base\n" });
  const tools = async () => { await click(button(".titlebar", "Settings")); await click(button(".settings-dialog nav", "Tools")); };
  /** What Explorer was asked to show. */
  const shown = async () => {
    for (const end = Date.now() + 15000; !existsSync(noted) && Date.now() < end;) await sleep(100);
    await sleep(300); // it may still be writing
    const line = existsSync(noted) ? readFileSync(noted, "utf8") : ""; rmSync(noted, { force: true });
    return line.replace(/^"?explorer\.exe"? /, "");
  };
  write(repo, "b.txt", "b\n"); git(repo, "add", "b.txt"); hook(repo, "pre-commit", LOOK_FOR_SECRETS);
  await openRepository(repo); await tools(); await click(LOGS);
  const selected = await shown();
  check("the settings show the file in its folder", selected === `/select,"${log}"`, selected);
  await shot("logs");

  rmSync(logs, { recursive: true });
  await ev(`${LOGS}.focus()`); await key("Enter", "Enter", 13, { text: "\r" });
  const opened = await shown();
  check("deleted, the folder is made again, with the keyboard too", existsSync(logs) && opened === `"${logs}"`, opened);
  await escape(); rmSync(logs, { recursive: true }); read = 0; await type("commit-message", "Two");
  check("and so is the file, by the next failure", (await refusedCommit()).includes(SECRET) && /^ERROR Could not create commit \|.*$/.test(await lines(1)));

  rmSync(logs, { recursive: true }); writeFileSync(logs, "");
  const again = await refusedCommit(), first = head(repo);
  hook(repo, "pre-commit", "exit 0"); await committed();
  check("a log that cannot be written prevents nothing", again.includes(SECRET) && head(repo) !== first && readFileSync(logs, "utf8") === "");
  await tools(); await click(LOGS); await wait("document.querySelector('.settings-dialog [role=alert]')");
  const why = await text(".settings-dialog [role=alert]");
  check("the settings then say why", why.startsWith(`Could not show the logs: Could not create ${logs}: `) && !existsSync(noted), why);
  await shot("logs-refused");
  untouched();
}

await main(fileURLToPath(import.meta.url), { failures: failuresGroup, folder: folderGroup });
