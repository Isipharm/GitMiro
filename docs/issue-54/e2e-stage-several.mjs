// Issue #54, Windows E2E: stage and unstage the files selected with Ctrl and Shift, or all of them, on a real Tauri
// executable and real Git repositories (harness of GM-112). The clicks are real mouse events inside the page.
// Usage: node docs/issue-54/e2e-stage-several.mjs <exe> <out-dir> [files|merge|import]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { button, cdp, check, click, closed, commit, create, escape, ev, git, has, key, main, openRepository, press, run, shot, sleep, text, wait, work, write } from "../gm112/harness.mjs";

const [CTRL, SHIFT] = [2, 8];
const STAGED = "[aria-label='Staged changes']", UNSTAGED = "[aria-label='Unstaged changes']";
const row = (list, path) => `[...document.querySelectorAll(${JSON.stringify(`${list} li`)})].find((li)=>li.querySelector('code').textContent===${JSON.stringify(path)})`;
const file = (list, path) => `${row(list, path)}.querySelector('.status-file')`;
const listed = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>li.querySelector('code').textContent).join()`);
const marked = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].filter((li)=>li.querySelector('[aria-pressed="true"]')).map((li)=>li.querySelector('code').textContent).join()`);
const heading = (list) => text(`${list} .status-heading`).then((value) => value.replace(/\s+/g, " ").trim());
const said = (activity) => wait(`document.querySelector('.activity').innerText===${JSON.stringify(activity)}`, 60000);
const index = (repo) => git(repo, "-c", "core.quotePath=false", "diff", "--cached", "--name-only").split("\n").join();
/** A mouse click inside the page: on the left of a row, where its state is written, or in the middle of a control. */
async function mouse(expression, modifiers = 0, inRow = true) {
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:${inRow ? "r.left+30" : "r.left+r.width/2"},y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, modifiers });
}
/** Space with Ctrl or Shift held until it is released, which is when a button acts. */
async function space(expression, modifiers) {
  await ev(`${expression}.focus()`);
  for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, modifiers });
}

async function filesGroup() {
  const names = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "gone.txt", "s.txt"];
  const twoHunks = (word) => `${word}\n${"line\n".repeat(20)}${word}\n`;
  const repo = create("project", { ...Object.fromEntries(names.map((name) => [name, `${name}\n`])), "b.txt": twoHunks("b.txt") });
  for (const name of names) write(repo, name, `${name}\nchanged\n`);
  write(repo, "b.txt", twoHunks("changed"));
  rmSync(join(repo, "gone.txt"));
  write(repo, "[a].txt", "new\n");
  write(repo, "folder/é & co.txt", "new\n");
  git(repo, "add", "s.txt");
  await openRepository(repo);
  check("each list has one button, for everything", await heading(STAGED) === "Staged changes 1 Unstage all" && await heading(UNSTAGED) === "Unstaged changes 8 Stage all", await heading(UNSTAGED));

  await mouse(row(UNSTAGED, "b.txt"));
  await wait("document.querySelectorAll('.diff-line').length");
  check("a click anywhere on a row opens its diff and marks the file", await marked(UNSTAGED) === "b.txt" && /b\.txt/.test(await text(".file-diff-heading")) && / Stage all$/.test(await heading(UNSTAGED)));
  await mouse(row(UNSTAGED, "gone.txt"), CTRL);
  check("Ctrl adds a file; the diff stays", await marked(UNSTAGED) === "b.txt,gone.txt" && await heading(UNSTAGED) === "Unstaged changes 8 Stage selected (2)" && /b\.txt/.test(await text(".file-diff-heading")), await heading(UNSTAGED));
  await mouse(row(UNSTAGED, "gone.txt"), CTRL);
  check("Ctrl again removes it", await marked(UNSTAGED) === "b.txt" && / Stage all$/.test(await heading(UNSTAGED)));
  await mouse(row(UNSTAGED, "d.txt"), SHIFT);
  await mouse(row(UNSTAGED, "[a].txt"), CTRL);
  check("Shift adds the files in between, and selects no text", await marked(UNSTAGED) === "[a].txt,b.txt,c.txt,d.txt" && await ev("return getSelection().toString()") === "", await marked(UNSTAGED));
  await shot("stage-selected");
  await click("document.querySelector('.diff-hunk-action')");
  check("staging a hunk of the open diff keeps the selection", await said("Staged hunk 1 of b.txt") && await marked(UNSTAGED) === "[a].txt,b.txt,c.txt,d.txt" && / Stage selected \(4\)$/.test(await heading(UNSTAGED)), await heading(UNSTAGED));

  await mouse(button(UNSTAGED, "Stage selected (4)"), 0, false);
  check("Stage selected stages these files and no other", await said("Staged 4 files") && index(repo) === "[a].txt,b.txt,c.txt,d.txt,s.txt" && await listed(UNSTAGED) === "a.txt,e.txt,folder/é & co.txt,gone.txt", index(repo));
  check("the open diff follows its file into the staged list", await wait("/Staged changes/.test(document.querySelector('.file-diff-heading')?.innerText)") && await marked(STAGED) === "b.txt" && await marked(UNSTAGED) === "");
  check("the message box takes the focus", await wait("document.activeElement?.id==='commit-message'"));

  await mouse(row(UNSTAGED, "a.txt"), CTRL);
  check("a selection stays within one list", await marked(STAGED) === "" && await marked(UNSTAGED) === "a.txt");
  await escape();
  check("Escape goes back to the history and selects nothing", await has(".commit-list") && await marked(UNSTAGED) === "");
  await ev(`${file(UNSTAGED, "e.txt")}.focus()`); await key("Enter", "Enter", 13, { text: "\r" });
  const opened = await wait("document.querySelectorAll('.diff-line').length") && await marked(UNSTAGED);
  await escape();
  check("Enter on a file opens its diff, Escape gives it the focus back", opened === "e.txt" && await wait(`document.activeElement===${file(UNSTAGED, "e.txt")}`, 3000));
  await mouse(row(UNSTAGED, "a.txt"), CTRL); await mouse(row(UNSTAGED, "e.txt"), CTRL);
  const both = await marked(UNSTAGED);
  await escape();
  check("without a diff, Escape clears the selection", both === "a.txt,e.txt" && await marked(UNSTAGED) === "" && !await has("#diff-back"));

  // With the keyboard.
  await space(file(STAGED, "[a].txt"), CTRL);
  await space(file(STAGED, "c.txt"), SHIFT);
  check("Ctrl+Space and Shift+Space select too", await marked(STAGED) === "[a].txt,b.txt,c.txt" && await heading(STAGED) === "Staged changes 5 Unstage selected (3)", await heading(STAGED));
  git(repo, "reset", "-q", "--", "b.txt"); // in a terminal: the page still lists it as staged
  await click(button(STAGED, "Unstage selected (3)"));
  check("a file that left the list meanwhile does not stop the others", await said("Unstaged 3 files") && index(repo) === "d.txt,s.txt" && !await has(".status-column [role=alert]"), index(repo));

  await mouse(`${row(UNSTAGED, "e.txt")}.querySelector('[data-group]')`, 0, false);
  check("the button of a row still acts on its file alone", await said("Staged e.txt") && index(repo) === "d.txt,e.txt,s.txt" && !await has("#diff-back"), index(repo));
  check("and the focus goes to the button of the next row", await wait("document.activeElement?.getAttribute('aria-label')==='Stage folder/é & co.txt'", 3000), await ev("return document.activeElement?.getAttribute('aria-label')??document.activeElement?.id"));

  write(repo, "just written.txt", "new\n"); // the page has not seen it yet
  await mouse(button(UNSTAGED, "Stage all"), 0, false);
  await wait(`!document.querySelector(${JSON.stringify(`${UNSTAGED} li`)})`);
  check("Stage all leaves nothing", git(repo, "status", "--porcelain").split("\n").every((line) => line[1] === " " && line[0] !== "?") && /just written\.txt/.test(await listed(STAGED)), git(repo, "status", "--porcelain"));
  check("nothing left to stage: its button is off", await ev(`return ${button(UNSTAGED, "Stage all")}.disabled`) && /No changes\./.test(await text(UNSTAGED)));

  writeFileSync(join(repo, ".git/index.lock"), "");
  await mouse(row(STAGED, "a.txt"), CTRL); await mouse(row(STAGED, "b.txt"), CTRL);
  await click(button(STAGED, "Unstage selected (2)"));
  check("a refusal is shown, and the selection kept to try again", await wait("/index\\.lock/.test(document.querySelector('.status-column [role=alert]')?.innerText)") && await marked(STAGED) === "a.txt,b.txt");
  rmSync(join(repo, ".git/index.lock"));
  await escape();
  await click(button(STAGED, "Unstage all"));
  check("Unstage all empties the staged list and leaves the files alone", await said("Unstaged 10 files") && index(repo) === "" && await listed(STAGED) === "" && readFileSync(join(repo, "a.txt"), "utf8") === "a.txt\nchanged\n", await text(".activity"));

  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  await mouse(row(UNSTAGED, "a.txt"), CTRL); await mouse(row(UNSTAGED, "e.txt"), SHIFT);
  await shot("stage-selected-narrow");
  check("narrow window: nothing out of it", await ev("return document.documentElement.scrollWidth<=innerWidth"));
}

async function mergeGroup() {
  const both = (text) => ({ "conflict.txt": text, "second.txt": text });
  const repo = create("merge", { ...both("base\n"), "local.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", { ...both("theirs\n"), "merged.txt": "merged\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", both("ours\n"));
  run(repo, ["merge", "topic"]);
  write(repo, "local.txt", "changed\n"); write(repo, "new.txt", "new\n");
  mkdirSync(join(repo, "nested")); git(join(repo, "nested"), "init", "-q");
  const conflict = () => git(repo, "ls-files", "--unmerged") + readFileSync(join(repo, "conflict.txt"), "utf8");
  const before = conflict();
  await openRepository(repo);
  await click(file(UNSTAGED, "conflict.txt"));
  // The window taking the focus while the conflict opens loses its blocks, before this Story too: opened again then.
  if (!await wait("document.querySelector('.conflict-blocks')", 5000)) { await press("diff-back"); await click(file(UNSTAGED, "conflict.txt")); }
  await click(button(".conflict-block-actions", "Current"));
  const resolver = await text(".conflict-blocks");
  await mouse(row(UNSTAGED, "local.txt"), CTRL); await mouse(row(UNSTAGED, "conflict.txt"), CTRL); await mouse(row(UNSTAGED, "nested/"), CTRL); await mouse(row(UNSTAGED, "new.txt"), CTRL);
  check("a conflict and a nested repository are not selected with the others", await marked(UNSTAGED) === "local.txt,new.txt" && / Stage selected \(2\)$/.test(await heading(UNSTAGED)), await marked(UNSTAGED));
  await mouse(row(UNSTAGED, "new.txt"), CTRL); await mouse(row(UNSTAGED, "local.txt"), CTRL);
  await click(button(UNSTAGED, "Stage all"));
  check("Stage all leaves the conflict and the nested repository", await said("Staged 2 files") && index(repo) === "conflict.txt,local.txt,merged.txt,new.txt,second.txt" && await listed(STAGED) === "local.txt,merged.txt,new.txt" && await listed(UNSTAGED) === "conflict.txt,nested/,second.txt", `${index(repo)} / ${await listed(UNSTAGED)}`);
  check("the conflict and the merge are as they were", conflict() === before && git(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD") === git(repo, "rev-parse", "topic"));
  check("the resolution being prepared stays open, with its choices", await text(".conflict-blocks") === resolver && resolver.length > 0);
  check("only conflicts left: Stage all is off", await ev(`return ${button(UNSTAGED, "Stage all")}.disabled`));
  await shot("stage-all-merge");
  await click(button(STAGED, "Unstage all"));
  check("Unstage all keeps the conflict and the merge", await said("Unstaged 3 files") && conflict() === before && await listed(STAGED) === "" && git(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD") === git(repo, "rev-parse", "topic"));

  // The other ways to settle a conflict change the status through the same code.
  await click(button(".conflict-result", "Apply resolution")); await click(button("dialog[open]", "Write and stage")); await closed();
  check("the resolution prepared before is written and staged", await wait(`!${row(UNSTAGED, "conflict.txt")}`) && git(repo, "diff", "--name-only", "--diff-filter=U") === "second.txt" && readFileSync(join(repo, "conflict.txt"), "utf8") === "ours\n");
  await click(file(UNSTAGED, "second.txt"));
  await click(button(".file-diff-view", "Keep incoming")); await click(button("dialog[open]", "Keep incoming")); await closed();
  check("Keep incoming too", await wait(`${row(STAGED, "second.txt")}`) && git(repo, "diff", "--name-only", "--diff-filter=U") === "" && readFileSync(join(repo, "second.txt"), "utf8") === "theirs\n");
}

/** The first commit of a project: more new files than the list can show, and a file Git cannot read. */
async function importGroup() {
  const repo = join(work, "import"), folder = `folder/${"with a long path ".repeat(8).trim()}`;
  mkdirSync(join(repo, folder), { recursive: true }); git(repo, "init", "-q"); git(repo, "config", "core.autocrlf", "true");
  const count = 3600;
  for (let number = 0; number < count; number++) writeFileSync(join(repo, folder, `${number}.txt`), "same\n");
  await openEmpty(repo);
  const shown = await ev(`return document.querySelectorAll(${JSON.stringify(`${UNSTAGED} li`)}).length`);
  check("the list is cut", /truncated at 512 KiB/.test(await text(".status-column")) && shown < count, `${shown} of ${count}`);
  const started = Date.now();
  await click(button(UNSTAGED, "Stage all"));
  await wait("!document.querySelector('.activity').innerText.startsWith('Staging')", 120000);
  const staged = git(repo, "ls-files").split("\n").length;
  check("Stage all also stages what the list does not show", staged === count && run(repo, ["ls-files", "--others"]).stdout === "", `${staged} files in ${Math.round((Date.now() - started) / 1000)} s`);
  await click(button(STAGED, "Unstage all"));
  await wait("!document.querySelector('.activity').innerText.startsWith('Unstaging')", 120000);
  check("Unstage all too, before the first commit", git(repo, "ls-files") === "" && run(repo, ["ls-files", "--others"]).stdout.split("\n").length === count + 1);

  commit(repo, "Import", {});
  for (let number = 0; number < count; number++) writeFileSync(join(repo, folder, `${number}.txt`), "changed\n");
  write(repo, "z.txt", "new\n"); git(repo, "add", "z.txt");
  await openRepository(repo);
  check("a staged file can be out of the list", await listed(STAGED) === "" && /truncated at 512 KiB/.test(await text(".status-column")) && index(repo) === "z.txt");
  await click(button(STAGED, "Unstage all"));
  check("Unstage all reaches it", await said("Unstaged all files") && index(repo) === "", await text(".activity"));
}
/** `openRepository` waits for a commit, which this repository does not have yet. */
async function openEmpty(repo) {
  await ev(`localStorage.setItem('gitmiro.recentRepositories',JSON.stringify([${JSON.stringify(repo)}]))`);
  await cdp("Page.reload"); await sleep(200);
  await click("document.querySelector('.recent-repository')");
  if (!await wait(`document.querySelector(${JSON.stringify(`${UNSTAGED} li`)})`, 60000)) throw Error("cannot open the empty repository");
}

await main(fileURLToPath(import.meta.url), { files: filesGroup, merge: mergeGroup, import: importGroup });
