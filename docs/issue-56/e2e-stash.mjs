// Issue #56, Windows E2E: stash every change with or without a message, see what a stash holds, apply, pop or delete it, on a
// real Tauri executable and real Git repositories (harness of GM-112). The clicks are real events inside the page.
// Usage: node docs/issue-56/e2e-stash.mjs <exe> <out-dir> [changes|conflicts|history]
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { banner, button, cdp, check, click as clickOnly, closed, commit, create, escape, ev, git, has, head, key, main, openRepository, run, shot, text, wait, work, write } from "../gm112/harness.mjs";

const STAGED = "[aria-label='Staged changes']", UNSTAGED = "[aria-label='Unstaged changes']";
const SIDE = "[aria-label='Stashes']", DETAILS = "[aria-label='Stash details']";
const flat = (string) => string.replace(/\s+/g, " ").trim();
const listed = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>li.innerText.replace(/\\s+/g,' ').replace(/ (Stage|Unstage)( resolution)?$/,'')).join()`);
const said = (activity) => wait(`document.querySelector('.activity').innerText===${JSON.stringify(activity)}`);
const named = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
const STASH = named("Stash all changes");
const items = () => ev(`return [...document.querySelectorAll(${JSON.stringify(`${SIDE} .reference-item`)})].map((item)=>item.innerText.trim()).join()`);
const item = (number) => `document.querySelectorAll(${JSON.stringify(`${SIDE} .reference-item`)})[${number}]`;
/** The details of a stash, once read. */
const details = async () => { await wait(`document.querySelector("${DETAILS} .status-pane")`); return flat(await text(DETAILS)); };
const asked = () => wait("document.querySelector('dialog[open] #stash-title')");
const dialog = async () => { await asked(); return flat(await text("dialog[open]")); };
const focused = () => ev("const e=document.activeElement;return e?.getAttribute('aria-label')||e?.id||e?.textContent");
const focusOn = (label) => wait(`(document.activeElement?.getAttribute('aria-label')||document.activeElement?.id||document.activeElement?.textContent)===${JSON.stringify(label)}`, 3000);
const alerted = () => ev("return [...document.querySelectorAll('[role=alert]')].map((e)=>e.innerText).join()");
const content = (repo, path) => existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : null;
const state = (repo) => run(repo, ["-c", "core.quotePath=false", "status", "--porcelain", "-uall"]).stdout.trimEnd().split("\n").join();
const stashes = (repo) => git(repo, "stash", "list", "--format=%gs").split("\n").filter(Boolean);
/** With the focus, as a real click gives it. */
async function click(expression) { await wait(expression); await ev(`${expression}.focus()`); await clickOnly(expression); }
/** The rows of the history: `<subject>`, with what marks a stash. */
const rows = () => ev("return [...document.querySelectorAll('.commit-list li')].map((li)=>(li.querySelector('.graph-stash')?'o ':'')+(li.querySelector('.ref-stash')?'[stash] ':'')+li.querySelector('.commit-subject').textContent)");

async function changesGroup() {
  const names = ["a.txt", "b.txt", "both.txt", "gone.txt"];
  const repo = create("project", { ...Object.fromEntries(names.map((name) => [name, `${name}\n`])), ".gitignore": "*.log\n" });
  write(repo, "b.txt", "staged\n"); write(repo, "both.txt", "staged\n"); write(repo, "staged new.txt", "new\n"); git(repo, "add", ".");
  write(repo, "a.txt", "changed\nand more\n"); write(repo, "both.txt", "staged, then changed\n"); write(repo, "folder/new é.txt", "one\ntwo\n"); write(repo, "kept.log", "log\n");
  rmSync(join(repo, "gone.txt"));
  const before = state(repo), base = `WIP on main: ${git(repo, "log", "-1", "--format=%h %s")}`;
  await openRepository(repo);
  await ev("const box=document.getElementById('commit-message');box.focus()"); await cdp("Input.insertText", { text: "A draft" });
  check("no stash yet", flat(await text(SIDE)) === "STASHES Stash all… No stash.", flat(await text(SIDE)));

  await click(STASH);
  check("one click puts every change aside, new files too", await said("Stashed all changes") && state(repo) === "" && content(repo, "gone.txt") === "gone.txt\n" && !existsSync(join(repo, "folder")) && await listed(STAGED) === "" && await listed(UNSTAGED) === "", state(repo));
  check("ignored files and the message being written stay", content(repo, "kept.log") === "log\n" && await ev("return document.getElementById('commit-message').value") === "A draft");
  check("the stash is in the side panel, named as Git does", await items() === base && stashes(repo).join() === base, await items());
  check("the focus is not lost, and there is nothing left to stash", await focusOn("commit-message") && !await has('[aria-label="Stash all changes"]') && await ev(`const b=${button(SIDE, "Stash all…")};return b.disabled&&b.title`) === "There is nothing to stash", await focused());
  check("the history shows one row for it, apart from the commits", (await rows()).join() === `o [stash] ${base},Base`, (await rows()).join());

  await click(item(0));
  const seen = await details();
  check("a click shows what it holds: message, changes and new files", seen.includes(`${base} GM-112 <gm112@example.invalid>`) && /Apply Pop Delete… Files changed 6 \+7 −4 Modified a\.txt Modified b\.txt Modified both\.txt Removed gone\.txt Added staged new\.txt Added folder\/new é\.txt$/i.test(seen) && !/Merge commit/.test(seen), seen);
  await shot("stash-details");
  await click(named("View diff for folder/new é.txt"));
  check("a new file has its diff", await wait("document.querySelectorAll('.diff-line').length===2") && /^Stash [0-9a-f]{7}$/.test(await text(".file-diff-heading span")) && /one/.test(await text(".diff-hunk")), await text(".file-diff-heading"));
  await escape();
  check("Escape closes it, back on its row", await has(".commit-list") && await focusOn("View diff for folder/new é.txt"), await focused());
  await click(named("View diff for both.txt"));
  check("a changed file too, with its last version", await wait("/staged, then changed/.test(document.querySelector('.diff-hunk')?.innerText)"), await text(".diff-hunk"));
  await escape(); await escape();
  check("then the local changes again", await has(STAGED) && await ev(`return ${item(0)}.getAttribute('aria-pressed')`) === "false");

  await click(item(0)); await details();
  await click(button(DETAILS, "Apply"));
  check("applied, every change is back as it was, staged or not", await said("Applied the stash, which stays in the list") && state(repo) === before && content(repo, "both.txt") === "staged, then changed\n" && git(repo, "show", ":both.txt") === "staged" && content(repo, "folder/new é.txt") === "one\ntwo\n", state(repo));
  check("the page shows them, and the stash is still there", await listed(STAGED) === "Modified b.txt,Modified both.txt,Added staged new.txt" && await listed(UNSTAGED) === "Modified a.txt,Modified both.txt,Added folder/new é.txt,Removed gone.txt" && await items() === base, `${await listed(STAGED)} / ${await listed(UNSTAGED)}`);

  await click(button(SIDE, "Stash all…"));
  check("with a message: the dialog says what happens, ready to type", await dialog() === "Stash all changes The files go back to the last commit. Staged and unstaged changes and new files are put aside; ignored files stay. MESSAGE (OPTIONAL) Cancel Stash" && await focused() === "stash-message", await dialog());
  await cdp("Input.insertText", { text: "my é \"message\"" });
  await shot("stash-message");
  await escape();
  check("Escape changes nothing and gives the focus back", state(repo) === before && stashes(repo).length === 1 && await focusOn("Stash all…"), await focused());
  await click(button(SIDE, "Stash all…")); await asked();
  await cdp("Input.insertText", { text: "my é \"message\"" });
  await key("Enter", "Enter", 13, { text: "\r" }); await closed();
  check("Enter stashes, with this message", await said("Stashed all changes") && state(repo) === "" && await items() === `On main: my é "message",${base}`, await items());
  check("the last stash comes first in the history too", (await rows()).join() === `o [stash] On main: my é "message",o [stash] ${base},Base`, (await rows()).join());

  await click(item(0)); await details();
  await click(button(DETAILS, "Pop"));
  check("popped, the changes are back and this stash alone is gone", await said("Applied the stash, then deleted it") && state(repo) === before && stashes(repo).join() === base && await items() === base && (await rows()).join() === `o [stash] ${base},Base`, await items());
  check("the local changes take its place", await has(STAGED) && await focusOn("commit-message"), await focused());

  await click(item(0)); await details();
  await click(button(DETAILS, "Delete…"));
  check("delete asks first, on Cancel", await dialog() === `Delete this stash? ${base} Its changes are lost. This cannot be undone. Cancel Delete` && await focused() === "Cancel", await dialog());
  await shot("stash-delete");
  await escape();
  check("Escape keeps it, and gives the focus back", stashes(repo).length === 1 && await focusOn("Delete…"), await focused());
  await click(button(DETAILS, "Delete…")); await asked();
  await key("Tab", "Tab", 9); await key("Enter", "Enter", 13, { text: "\r" }); await closed();
  check("confirmed with the keyboard, it is gone and the local changes stay", await said("Deleted the stash") && !stashes(repo).length && state(repo) === before && /No stash\.$/.test(await text(SIDE)) && await has(STAGED) && (await rows()).join() === "Base", flat(await text(SIDE)));
}

async function conflictsGroup() {
  const repo = create("project", { "conflict.txt": "base\n", "free.txt": "free\n" });
  write(repo, "conflict.txt", "stashed\n"); write(repo, "new.txt", "new\n"); git(repo, "stash", "push", "-q", "-u", "-m", "work"); commit(repo, "Move on", { "conflict.txt": "ours\n" });
  await openRepository(repo);
  await click(item(0)); await details();
  await click(button(DETAILS, "Pop"));
  check("a conflict is reported, and the stash stays", await wait("/The stash conflicts with the current files: resolve and stage them\\. The stash stays in the list\\./.test(document.querySelector('.status-column [role=alert]')?.innerText)") && stashes(repo).join() === "On main: work" && await items() === "On main: work", await alerted());
  check("the conflict is shown as such, the new file is back", /^Conflicts without an operation main 1 conflict/.test(flat(await banner())) && await listed(UNSTAGED) === "Conflicting conflict.txt,Added new.txt" && content(repo, "new.txt") === "new\n", `${flat(await banner())} / ${await listed(UNSTAGED)}`);
  check("nothing can be stashed before it is resolved, and the page says why", await ev(`return ${STASH}.disabled&&${STASH}.title`) === "Resolve and stage the conflicts first" && await ev(`return ${button(SIDE, "Stash all…")}.title`) === "Resolve and stage the conflicts first");
  await shot("stash-conflict");
  await click(named("View diff for conflict.txt"));
  check("both sides are there to choose from", await wait("document.querySelector('.conflict-blocks')") && /ours/.test(await text("[aria-label='Current side']")) && /stashed/.test(await text("[aria-label='Incoming side']")), await text(".conflict-preview"));
  await click(button("[aria-label='Incoming side']", "Keep incoming")); await wait("document.querySelector('dialog[open]')"); await click(button("dialog[open] footer", "Keep incoming")); await closed();
  check("resolved, the changes are those of the stash", await wait(`document.querySelector(${JSON.stringify(`${STAGED} li`)})`) && content(repo, "conflict.txt") === "stashed\n" && await wait(`!${STASH}.disabled`), state(repo));

  // What stands in the way is never overwritten.
  const before = state(repo);
  await click(item(0)); await details();
  await click(button(DETAILS, "Apply"));
  check("a stash that would overwrite changes is refused, with their name", await wait("/^The stash would overwrite conflict\\.txt \\(and 1 more\\)\\. Commit, move or discard what is there first\\. Nothing was changed$/.test(document.querySelector('.repository-error')?.innerText)") && state(repo) === before && stashes(repo).length === 1, await alerted());
  check("the focus is back on the button", await focusOn("Apply"), await focused());
  await shot("stash-refused");

  // The stash goes in a terminal while it is shown.
  git(repo, "stash", "drop", "-q");
  await click(button(DETAILS, "Pop"));
  check("a stash deleted since: the page says so and shows what is there now", await wait("/^This stash is no longer in the list\\. Nothing was changed$/.test(document.querySelector('.repository-error')?.innerText)") && state(repo) === before && /No stash\.$/.test(await text(SIDE)) && await has(STAGED), await alerted());

  // What Git could not give back is not taken.
  git(repo, "rm", "-q", "--cached", "free.txt");
  const untracked = state(repo);
  await click(STASH);
  check("a file that is no longer tracked but still there is not stashed over", await wait("/^Git could not bring back what stands in the place of free\\.txt: stage, move or delete it first\\. Nothing was changed$/.test(document.querySelector('.repository-error')?.innerText)") && state(repo) === untracked && !stashes(repo).length, await alerted());
  git(repo, "add", "free.txt"); write(repo, "conflict.txt", "changed since\n");
  await click(STASH); await said("Stashed all changes");
  write(repo, "free.txt", "mine\n"); git(repo, "add", "free.txt");
  await click(item(0)); await details();
  await click(button(DETAILS, "Pop"));
  check("what was staged cannot come back over other staged files: the stash stays, and the page says so", await wait("/^The changes are back, except what was staged of conflict\\.txt, which only the stash holds: it stays in the list$/.test(document.querySelector('.repository-error')?.innerText)") && state(repo) === " M conflict.txt,M  free.txt,?? new.txt" && content(repo, "conflict.txt") === "changed since\n" && stashes(repo).length === 1, `${await alerted()} / ${state(repo)}`);
  await escape();
  check("the changes are in the lists", await listed(STAGED) === "Modified free.txt" && await listed(UNSTAGED) === "Modified conflict.txt,Added new.txt", `${await listed(STAGED)} / ${await listed(UNSTAGED)}`);
  git(repo, "stash", "drop", "-q");

  // During an operation.
  await click(STASH); await said("Stashed all changes");
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", { "conflict.txt": "topic\n" }); git(repo, "switch", "-q", "main"); commit(repo, "Ours", { "conflict.txt": "ours again\n" });
  run(repo, ["merge", "topic"]);
  await openRepository(repo);
  const why = "Finish or abort the merge first";
  await click(item(0)); await details();
  const reasons = await Promise.all([button(DETAILS, "Apply"), button(DETAILS, "Pop"), button(SIDE, "Stash all…")].map((expression) => ev(`const b=${expression};return b.disabled&&b.title`)));
  check("during a merge nothing is stashed nor applied, and the page says why", reasons.every((reason) => reason === why), reasons.join(" | "));
  await click(button(DETAILS, "Delete…")); await asked(); await click(button("dialog[open] footer", "Delete")); await closed();
  check("a stash can still be deleted", await said("Deleted the stash") && !stashes(repo).length && existsSync(join(repo, ".git", "MERGE_HEAD")), `${await text(".activity")} / ${await alerted()} / ${stashes(repo)}`);

  const empty = join(work, "empty");
  mkdirSync(empty); git(empty, "init", "-q"); write(empty, "new.txt", "new\n");
  await ev(`localStorage.setItem('gitmiro.recentRepositories',JSON.stringify([${JSON.stringify(empty)}]))`);
  await cdp("Page.reload"); await click("document.querySelector('.recent-repository')"); await wait("document.querySelector('.repository-layout')");
  check("before the first commit: no stash, and the page says why", await wait(STASH) && await ev(`return ${STASH}.disabled&&${STASH}.title`) === "There is no commit yet", await ev(`return ${STASH}.title`));
}

const COMMITS = 1100; // three pages of 500
async function historyGroup() {
  const repo = create("long", { "a.txt": "a\n" });
  const old = head(repo);
  let input = "";
  for (let number = 1; number <= COMMITS; number++) input += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1700000000 + number * 60} +0000\ndata ${`Commit ${number}`.length}\nCommit ${number}\n${number === 1 ? `from ${old}\n` : ""}\n`;
  const { spawnSync } = await import("node:child_process");
  if (spawnSync("git", ["-C", repo, "fast-import", "--quiet", "--force"], { input }).status !== 0) throw Error("fast-import");
  const at = (number) => git(repo, "rev-parse", `main~${COMMITS - number}`);
  const stashOn = (number, message, date) => {
    git(repo, "switch", "-q", "--detach", at(number)); write(repo, "a.txt", `${message}\n`); write(repo, `${message}.txt`, "new\n");
    const done = run(repo, ["stash", "push", "-q", "-u", "-m", message], { GIT_COMMITTER_DATE: `${date} +0000`, GIT_AUTHOR_DATE: `${date} +0000` });
    if (done.status !== 0) throw Error(done.stderr);
  };
  stashOn(20, "old", 1700000000 + 20 * 60 + 30);
  stashOn(900, "recent", 1700000000 + 900 * 60 + 30);
  git(repo, "switch", "-q", "main");
  await openRepository(repo);
  const total = 1 + COMMITS + 2;
  const first = await rows(), hollow = first.filter((row) => row.startsWith("o "));
  check("the first page has one row for a stash", first.length === 498 && hollow.join() === "o [stash] On (no branch): recent", `${first.length} rows, ${hollow}`);
  while (await ev(`return !!${button(".history-panel", "Load older commits")}`)) { const count = (await rows()).length; await click(button(".history-panel", "Load older commits")); await wait(`document.querySelectorAll('.commit-list li').length>${count}`); }
  const all = await rows();
  check("every commit is there once, page after page, with both stashes", all.length === total && new Set(all).size === total && all.at(-1) === "Base", `${all.length} rows`);
  check("each stash is just above the commit it was made on", all[all.indexOf("o [stash] On (no branch): old") + 1] === "Commit 20" && all[all.indexOf("o [stash] On (no branch): recent") + 1] === "Commit 900", all.slice(-24, -20).join());
  await ev("[...document.querySelectorAll('.commit-list li')].find((li)=>li.querySelector('.graph-stash')).scrollIntoView({block:'center'})");
  await shot("stash-history");

  await click(item(0)); await details();
  check("a stash chosen in the side panel is the row chosen in the history", await ev("return document.querySelector('.commit-selected .commit-subject').textContent") === "On (no branch): recent");
  await click(button("[aria-label='Tags']", "New tag…")); await wait("document.querySelector('dialog[open] #tag-create-title')");
  check("a new tag never goes on a stash: it starts from HEAD", await ev("return [...document.querySelectorAll('dialog[open] input')][1].value") === head(repo));
  await click(button("dialog[open]", "Cancel")); await closed();
  await click(`${named("Local branches")}.querySelector('.reference-item')`);
  check("the filter of a branch dims it: it is not in that branch", await wait("document.querySelector('.commit-list li:has(.graph-stash)').className.includes('commit-dimmed')"));

  // Every change is not one that Git can stash.
  mkdirSync(join(repo, "nested")); git(join(repo, "nested"), "init", "-q"); write(repo, "nested/n.txt", "n\n");
  await openRepository(repo);
  check("a repository inside the folder is nothing to stash", await listed(UNSTAGED) === "Added nested/" && !await has('[aria-label="Stash all changes"]'), await listed(UNSTAGED));

  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  write(repo, "a.txt", "changed\n");
  await openRepository(repo);
  check("narrow window: the title of the list stays on one line with its buttons", await ev(`const h=document.querySelector(${JSON.stringify(`${UNSTAGED} .status-heading`)});return h.getBoundingClientRect().height<36`), String(await ev(`return document.querySelector(${JSON.stringify(`${UNSTAGED} .status-heading`)}).getBoundingClientRect().height`)));
  await click(item(0)); await details();
  await shot("stash-narrow");
  check("and nothing goes out of it", await ev("const p=document.querySelector('.status-column');return document.documentElement.scrollWidth<=innerWidth&&p.scrollWidth<=p.clientWidth"));
}

await main(fileURLToPath(import.meta.url), { changes: changesGroup, conflicts: conflictsGroup, history: historyGroup });
