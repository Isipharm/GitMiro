// Issue #65, Windows E2E: the changed files as a tree, the filter of each list, and a whole folder staged or unstaged, on a
// real Tauri executable and real Git repositories (harness of GM-112). Clicks and keys are real events inside the page.
// Usage: node docs/issue-65/e2e-changed-files.mjs <exe> <out-dir> [local|commit|merge|many]
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, button, cdp, check, choose, click, clickOn, closed, commit, content, create, env, escape, ev, flat, focusOn, git, has, key, main, menu, openMenu, openMore, openRepository, run, said, shot, state, text, wait, write } from "../gm112/harness.mjs";

const [CTRL, SHIFT] = [2, 8], COMMIT = "[aria-label='Files changed']";
const ARROWS = { Up: 38, Down: 40, Left: 37, Right: 39 };
/** What opens a file, or folds a folder: its title is the whole path. */
const target = (list, path) => `document.querySelector(${JSON.stringify(`${list} .commit-target-button[title=${JSON.stringify(path)}]`)})`;
const labelled = (list, label) => `document.querySelector(${JSON.stringify(`${list} [aria-label=${JSON.stringify(label)}]`)})`;
/** The button of the row of a file that stages or unstages it. */
const action = (list, path) => `${target(list, path)}.closest('li').querySelector('[data-group]')`;
/** The menu of a folder does it for all that is under it. */
const WHOLE = "changes in the directory";
const offered = async (list, path) => { await openMenu(target(list, path)); const found = await menu(); await key("Escape", "Escape", 27); return found; };
const wholeFolder = async (list, path, verb = "Stage") => { await openMenu(target(list, path)); await choose(`${verb} ${WHOLE}`); };
/** The rows as they show, one a line, two spaces a level: `- src 3` for a folder, `+ src 3` once folded, `M a.txt`: a letter is
 * drawn for what happened to a file, its word is what a list gives here. */
const rows = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>{
  const row=li.querySelector('.commit-target-button'),open=row.getAttribute('aria-expanded'),level=li.getAttribute('aria-level'),kind=li.querySelector('.status-kind'),count=row.querySelector('code~span');
  const drawn=kind&&getComputedStyle(kind,'::after').content[1];
  return '  '.repeat((level??1)-1)+(open?(open==='true'?'-':'+'):level?drawn:kind.innerText)+' '+row.querySelector('code').textContent+(count?' '+count.innerText:'')}).join('\\n')`);
const shows = async (name, list, expected) => { const found = await rows(list); check(name, found === expected.join("\n"), found === expected.join("\n") ? "" : `\n${found}`); };
const marked = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} [aria-pressed="true"]`)})].map((e)=>e.title).join()`);
const heading = (list) => text(`${list} .status-heading`).then(flat);
/** Its words are whole, and its buttons inside. */
const oneLine = (list) => ev(`const h=document.querySelector(${JSON.stringify(`${list} .status-heading`)}),{left,right,top,bottom}=h.getBoundingClientRect(),word=h.querySelector('h2 span');
  return word.scrollWidth<=word.clientWidth&&[...h.querySelectorAll('button')].filter((e)=>e.checkVisibility()).every((e)=>{const r=e.getBoundingClientRect();return r.left>=left&&r.right<=right&&r.top>=top&&r.bottom<=bottom&&e.scrollWidth<=e.clientWidth})`);
/** What the filter says it found. */
const found = (list) => text(`${list} .file-filter .status-count`);
const focused = () => ev("return document.activeElement.title||document.activeElement.id");
const press = (name) => key(`Arrow${name}`, `Arrow${name}`, ARROWS[name]);
const index = (repo) => git(repo, "-c", "core.quotePath=false", "diff", "--cached", "--name-only").split("\n").join();
const type = (value) => cdp("Input.insertText", { text: value });
/** A mouse click inside the page, on the left of a control. */
async function mouse(expression, modifiers = 0) {
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+6,y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, modifiers });
}
/** Space with Ctrl or Shift held until it is released, which is when a button acts. */
async function space(modifiers) {
  for (const type of ["rawKeyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, modifiers });
}
async function search(list, value) {
  if (!await has(`${list} .file-filter`)) await clickOn(labelled(list, "Search files"));
  await ev(`document.querySelector(${JSON.stringify(`${list} .file-filter input`)}).select()`);
  await type(value);
}

async function local() {
  const names = ["app-old/z.txt", "app.txt", "app/src/main/B.kt", "app/src/main/a.kt", "app/src/main/gone.kt", "app/src/test.kt", "docs/été & co/[1].md", "zeta.txt"];
  const repo = create("project", Object.fromEntries(names.map((name) => [name, "base\n"])));
  for (const name of names) write(repo, name, "changed\n");
  rmSync(join(repo, "app/src/main/gone.kt"));
  write(repo, "app/src/new file.kt", "new\n");
  git(repo, "add", "app/src/test.kt");
  await openRepository(repo);
  await shows("a list by default, of whole paths", UNSTAGED, ["Modified app-old/z.txt", "Modified app.txt", "Modified app/src/main/B.kt", "Modified app/src/main/a.kt", "Removed app/src/main/gone.kt", "Added app/src/new file.kt", "Modified docs/été & co/[1].md", "Modified zeta.txt"]);
  await shot("list");

  await mouse(labelled(UNSTAGED, "Show as a tree"));
  await wait(labelled(UNSTAGED, "Show as a list"));
  const whole = ["- app 4", "  - src 4", "    - main 3", "      M B.kt", "      M a.kt", "      D gone.kt", "    A new file.kt", "- app-old 1", "  M z.txt", "M app.txt", "- docs 1", "  - été & co 1", "    M [1].md", "M zeta.txt"];
  await shows("the tree: a row for each level, names sorted together, a letter for what happened", UNSTAGED, whole);
  await shows("one button for both lists", STAGED, ["- app 1", "  - src 1", "    M test.kt"]);
  check("a letter is read as a word, a file by its whole path", await ev(`return ${target(UNSTAGED, "app/src/main/gone.kt")}.closest('li').querySelector('.status-kind').innerText`) === "Removed" && await has(`${UNSTAGED} [aria-label="View diff for app/src/main/gone.kt"]`));

  // Folding, with the mouse then the keyboard.
  await mouse(target(UNSTAGED, "app/src/main"));
  await shows("a click on a folder folds it; it says how many files it holds", UNSTAGED, [...whole.slice(0, 2), "    + main 3", ...whole.slice(6)]);
  await mouse(target(STAGED, "app/src"), CTRL);
  await shows("both lists of local changes fold the same folders", UNSTAGED, ["- app 4", "  + src 4", ...whole.slice(7)]);
  await mouse(target(STAGED, "app/src"));
  await shows("unfolded, it shows the folder in it as it was left", UNSTAGED, [...whole.slice(0, 2), "    + main 3", ...whole.slice(6)]);
  await ev(`${target(UNSTAGED, "app")}.focus()`);
  const walk = [];
  for (const name of ["Down", "Down", "Right", "Right", "Down", "Left", "Left", "Up", "Down"]) { await press(name); walk.push(await focused()); }
  check("arrows: down, down, unfold, in, down, out to the folder, fold, up, down", walk.join() === ["app/src", "app/src/main", "app/src/main", "app/src/main/B.kt", "app/src/main/a.kt", "app/src/main", "app/src/main", "app/src", "app/src/main"].join(), walk.join());
  check("the arrow to the left folded the folder", (await rows(UNSTAGED)).includes("+ main 3"));
  await key("Enter", "Enter", 13, { text: "\r" });
  check("Enter unfolds it, and the focus stays", (await rows(UNSTAGED)).includes("- main 3") && await focused() === "app/src/main");
  for (const [name, modifiers] of [["Down", CTRL], ["Down", SHIFT]]) { await press(name); await space(modifiers); }
  check("Ctrl+Space and Shift+Space select files", await marked(UNSTAGED) === "app/src/main/B.kt,app/src/main/a.kt" && await heading(UNSTAGED) === "Unstaged 8 Stage 2 files", await marked(UNSTAGED));
  await escape();

  // Several files, in the order of the tree.
  await mouse(target(UNSTAGED, "app/src/main/B.kt"));
  check("a click on a file opens its diff", await wait("document.querySelectorAll('.diff-line').length") && await marked(UNSTAGED) === "app/src/main/B.kt" && await ev("return document.querySelector('.file-diff-heading h2').textContent") === "app/src/main/B.kt");
  await mouse(target(UNSTAGED, "app-old/z.txt"), SHIFT);
  check("Shift takes the files in between, as they show", await marked(UNSTAGED) === "app/src/main/B.kt,app/src/main/a.kt,app/src/main/gone.kt,app/src/new file.kt,app-old/z.txt" && await heading(UNSTAGED) === "Unstaged 8 Stage 5 files", `${await marked(UNSTAGED)} / ${await heading(UNSTAGED)}`);
  await shot("tree");
  await mouse(target(UNSTAGED, "app/src/main"));
  check("a folded folder says how many selected files it hides; the button takes them too, and says so", (await rows(UNSTAGED)).includes("+ main 3, 3 selected") && await heading(UNSTAGED) === "Unstaged 8 Stage 5 files" && await ev(`return ${button(UNSTAGED, "Stage 5 files")}.title`) === "Stage the selected files, hidden ones included" && await has("#diff-back"), await heading(UNSTAGED));
  await escape();
  check("with a folded folder, the button for all says how many files it takes", await heading(UNSTAGED) === "Unstaged 8 Stage all 8", await heading(UNSTAGED));
  for (const name of ["app-old/z.txt", "app/src/new file.kt"]) { await search(UNSTAGED, name); await mouse(target(UNSTAGED, name), CTRL); }
  check("two searches make one selection", await marked(UNSTAGED) === "app/src/new file.kt" && await heading(UNSTAGED) === "Unstaged 8 Stage 2 files", await heading(UNSTAGED));
  await ev("document.getElementById('unstaged-filter').focus()"); await key("Escape", "Escape", 27);
  check("which shows once the filter is closed", await marked(UNSTAGED) === "app/src/new file.kt,app-old/z.txt" && await ev(`return ${button(UNSTAGED, "Stage 2 files")}.title`) === "Stage the selected files", await marked(UNSTAGED));
  await mouse(button(UNSTAGED, "Stage 2 files"));
  check("Stage selected stages these two", await said("Staged 2 files") && index(repo) === "app-old/z.txt,app/src/new file.kt,app/src/test.kt", index(repo));
  await wait("document.activeElement.id==='commit-message'");

  // A whole folder, with the diff of one of its files open.
  await mouse(target(UNSTAGED, "app/src/main")); await mouse(target(UNSTAGED, "app/src/main/B.kt"));
  await wait("document.querySelectorAll('.diff-line').length");
  await mouse(target(UNSTAGED, "app/src/main"));
  const whatever = `Stage ${WHOLE}, Show in file explorer | Discard changes…`;
  check("the menu of a folded folder says what it does", await offered(UNSTAGED, "app/src/main") === whatever, await offered(UNSTAGED, "app/src/main"));
  await wholeFolder(UNSTAGED, "app/src/main");
  check("it stages all that is under it, removed file included, and nothing else", await said("Staged 3 files of app/src/main") && index(repo) === "app-old/z.txt,app/src/main/B.kt,app/src/main/a.kt,app/src/main/gone.kt,app/src/new file.kt,app/src/test.kt", index(repo));
  check("the open diff follows its file, the message box takes the focus", await wait("/Staged changes/.test(document.querySelector('.file-diff-heading')?.innerText)&&document.activeElement.id==='commit-message'"), await focused());
  await escape();
  await wholeFolder(STAGED, "app", "Unstage");
  check("a folder is unstaged the same way; the one that only starts like it is not", await said("Unstaged 5 files of app") && index(repo) === "app-old/z.txt", index(repo));
  await mouse(target(UNSTAGED, "app/src/main"));
  await mouse(action(UNSTAGED, "app/src/main/a.kt"));
  check("the button of a file acts on it alone, then the focus goes to the next row", await said("Staged app/src/main/a.kt") && index(repo) === "app-old/z.txt,app/src/main/a.kt" && await focusOn("Stage app/src/main/gone.kt"), await ev("return document.activeElement.getAttribute('aria-label')"));
  await ev("const real=window.fetch;window.fetch=(url,options)=>/reveal_in_file_manager/.test(url)?(window.revealed=options.body,Promise.resolve(new Response('\"selected\"',{headers:{'Tauri-Response':'ok','content-type':'application/json'}}))):real(url,options)"); // the Explorer would take the focus of the desktop
  await openMenu(target(UNSTAGED, "docs/été & co")); await choose("Show in file explorer");
  check("a folder can be shown in the file explorer", await said("Showing docs/été & co in the file explorer") && Buffer.from(JSON.parse(await ev("return window.revealed")).pathBytes).toString() === "docs/été & co", await text(".activity"));

  // The filter.
  await mouse(target(UNSTAGED, "zeta.txt"));
  await wait("document.querySelectorAll('.diff-line').length");
  await mouse(labelled(UNSTAGED, "Search files"));
  check("the search button opens a field, which takes the focus", await wait("document.activeElement.id==='unstaged-filter'") && await ev(`return ${labelled(UNSTAGED, "Search files")}.getAttribute('aria-expanded')`) === "true");
  await type(" MAIN/ ");
  check("the list was scrolled down: the first file found shows", await wait(`document.querySelector(${JSON.stringify(`${UNSTAGED} ul`)}).scrollTop===0`, 2000));
  await shows("the filter looks in the whole path, whatever the case", UNSTAGED, ["- app 2 of 4", "  - src 2 of 4", "    - main 2", "      M B.kt", "      D gone.kt"]);
  check("it says how many it found, and the button for all how many it acts on", await found(UNSTAGED) === "2 of 7" && await heading(UNSTAGED) === "Unstaged 7 Stage all 7" && await ev(`return ${button(UNSTAGED, "Stage all 7")}.title`) === "Stage all changes, hidden ones included", `${await found(UNSTAGED)} / ${await heading(UNSTAGED)}`);
  check("so does a folder with files that the filter hides", (await offered(UNSTAGED, "app")).startsWith(`Stage ${WHOLE}, hidden ones included, `) && await offered(UNSTAGED, "app/src/main") === whatever, await offered(UNSTAGED, "app"));
  check("the other list is not filtered, the diff stays", await heading(STAGED) === "Staged 2 Unstage all" && await has("#diff-back"), await heading(STAGED));
  await shot("filter");
  await mouse(target(UNSTAGED, "app/src/main"));
  await shows("a folder folded stays folded, and says what it hides", UNSTAGED, ["- app 2 of 4", "  - src 2 of 4", "    + main 2"]);
  await mouse(target(UNSTAGED, "app/src/main"));
  await search(UNSTAGED, "ÉTÉ");
  await shows("accents, capital letters", UNSTAGED, ["- docs 1", "  - été & co 1", "    M [1].md"]);
  await search(UNSTAGED, "nothing like it");
  check("no match: a message, and nothing to stage at once", /No file matches “nothing like it”\./.test(await text(UNSTAGED)) && await ev(`return ${button(UNSTAGED, "Stage all")}.disabled`) && await found(UNSTAGED) === "0 of 7", await text(UNSTAGED));
  await shot("no-match");
  await key("Escape", "Escape", 27);
  check("Escape empties the filter and closes it, not the diff; its button has the focus", !await has(`${UNSTAGED} .file-filter`) && await heading(UNSTAGED) === "Unstaged 7 Stage all" && await has("#diff-back") && await focused() === "Search files", `${await heading(UNSTAGED)} / ${await focused()}`);
  await escape();
  check("the next Escape closes the diff", !await has("#diff-back"));

  await search(UNSTAGED, "main");
  await mouse(target(UNSTAGED, "app/src/main/B.kt"), CTRL);
  await mouse(target(UNSTAGED, "app/src/main/gone.kt"), CTRL);
  await search(UNSTAGED, "gone");
  check("a selected file that the filter hides is acted on too, and the button says so", await marked(UNSTAGED) === "app/src/main/gone.kt" && await heading(UNSTAGED) === "Unstaged 7 Stage 2 files" && await ev(`return ${button(UNSTAGED, "Stage 2 files")}.title`) === "Stage the selected files, hidden ones included", await heading(UNSTAGED));

  // Discarding, from the tree.
  await openMenu(target(UNSTAGED, "app/src/main/gone.kt")); await choose("Discard 2 files…");
  await wait(`document.querySelector('${DIALOG}')`);
  check("the discard of two files names them", flat(await text(`${DIALOG} .discard-files`)) === "Reverted app/src/main/B.kt Restored app/src/main/gone.kt", flat(await text(`${DIALOG} .discard-files`)));
  await click(button(DIALOG, "Discard")); await closed();
  check("and puts them back", await said("Discarded the changes of 2 files") && content(repo, "app/src/main/B.kt") === "base\n" && content(repo, "app/src/main/gone.kt") === "base\n", state(repo));
  await search(UNSTAGED, "zeta");
  await openMore(UNSTAGED); await choose("Discard all changes, hidden ones included…");
  await wait(`document.querySelector('${DIALOG}')`);
  check("the discard of all, under a filter, lists every file", await ev(`return document.querySelectorAll('${DIALOG} .discard-files li').length`) === 5 && /5 files/.test(await text(DIALOG)), flat(await text(DIALOG)));
  await escape();

  await mouse(button(UNSTAGED, "Stage all 5"));
  check("Stage all, under a filter, stages every file", await said("Staged 5 files") && state(repo).split(",").every((line) => line[1] === " " && line[0] !== "?"), state(repo));
  check("nothing left: nothing to search either", /No changes$/.test((await text(UNSTAGED)).trim()) && await ev(`return ${labelled(UNSTAGED, "Search files")}.disabled`));

  await openRepository(repo);
  await shows("the tree is remembered; the filter and the folded folders are not", STAGED, ["- app 3", "  - src 3", "    - main 1", "      M a.kt", "    A new file.kt", "    M test.kt", "- app-old 1", "  M z.txt", "M app.txt", "- docs 1", "  - été & co 1", "    M [1].md", "M zeta.txt"]);
  await mouse(labelled(STAGED, "Show as a list"));
  await wait(labelled(STAGED, "Show as a tree"));
  await search(STAGED, ".kt");
  await shows("the filter of a list keeps whole paths", STAGED, ["Modified app/src/main/a.kt", "Added app/src/new file.kt", "Modified app/src/test.kt"]);
  await ev(`${target(STAGED, "app/src/main/a.kt")}.focus()`);
  await press("Down"); const next = await focused(); await press("Right"); await press("Up"); await press("Up");
  check("in the list, the arrows go from file to file", next === "app/src/new file.kt" && await focused() === "app/src/main/a.kt", `${next}, ${await focused()}`);

  await mouse(labelled(STAGED, "Show as a tree"));
  await ev("document.getElementById('staged-filter').focus()"); await key("Escape", "Escape", 27);
  await wholeFolder(STAGED, "app/src", "Unstage"); await said("Unstaged 3 files of app/src");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  const top = () => ev(`return document.querySelector(${JSON.stringify(`${UNSTAGED} ul`)}).getBoundingClientRect().top`);
  const before = await top();
  await mouse(target(UNSTAGED, "app/src/main/a.kt"), CTRL); await mouse(target(UNSTAGED, "app/src/test.kt"), CTRL);
  await shot("narrow");
  check("narrow window: nothing out of it", await ev("return document.documentElement.scrollWidth<=innerWidth"));
  check("each heading stays on one line, and the rows in place when files are selected", await heading(UNSTAGED) === "Unstaged 3 Stage 2 files" && await oneLine(STAGED) && await oneLine(UNSTAGED) && await top() === before, `${await heading(UNSTAGED)}, ${before} then ${await top()}`);
}

/** The files of a commit and of a stash. */
async function commitGroup() {
  const repo = create("project", { "docs/gone.md": "gone\n", "readme.md": "base\n", "src/old.ts": "one\ntwo\nthree\nfour\n", "src/ui/App.tsx": "base\n" });
  rmSync(join(repo, "docs/gone.md"));
  git(repo, "mv", "src/old.ts", "src/moved.ts");
  commit(repo, "Many", { "readme.md": "changed\n", "src/ui/App.tsx": "changed\n", "src/ui/lib/New.tsx": "new\n" });
  commit(repo, "Few", { "src/ui/App.tsx": "again\n", "other.txt": "other\n" });
  write(repo, "src/ui/App.tsx", "stashed\n"); write(repo, "src/new.ts", "new\n");
  git(repo, "stash", "push", "-q", "-u", "-m", "A stash");
  write(repo, "src/ui/App.tsx", "local\n");
  await openRepository(repo);
  const show = async (subject) => {
    await mouse(`[...document.querySelectorAll('.commit-subject')].find((e)=>e.textContent.includes(${JSON.stringify(subject)}))`);
    await wait(`document.querySelector(${JSON.stringify(COMMIT)})&&document.querySelector('.commit-details h2').innerText.includes(${JSON.stringify(subject)})`);
  };
  await show("Many");
  await shows("a commit: the same list as before", COMMIT, ["Removed docs/gone.md", "Modified readme.md", "Renamed src/moved.ts", "Modified src/ui/App.tsx", "Added src/ui/lib/New.tsx"]);
  await mouse(labelled(COMMIT, "Show as a tree"));
  await wait(labelled(COMMIT, "Show as a list"));
  const whole = ["- docs 1", "  D gone.md", "M readme.md", "- src 3", "  R moved.ts", "  - ui 2", "    M App.tsx", "    - lib 1", "      A New.tsx"];
  await shows("its tree", COMMIT, whole);
  check("nothing to do on a folder of a commit but to fold it", !await has(`${COMMIT} li .status-action`) && await ev(`${target(COMMIT, "src")}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));return !document.querySelector('.context-menu')`));
  await shot("commit");
  await mouse(target(COMMIT, "src/ui"));
  await ev(`${target(COMMIT, "src")}.focus()`);
  await press("Down"); await press("Down"); await press("Right"); await press("Down");
  await key("Enter", "Enter", 13, { text: "\r" });
  check("the arrows and Enter open a diff", await wait("document.querySelector('.file-diff-heading h2')?.textContent==='src/ui/App.tsx'") && await marked(COMMIT) === "src/ui/App.tsx" && await wait("document.querySelectorAll('.diff-line').length"), await focused());

  await search(COMMIT, "ui/");
  await shows("the filter", COMMIT, ["- src 2 of 3", "  - ui 2", "    M App.tsx", "    - lib 1", "      A New.tsx"]);
  check("it says how many it found; the heading stays", await found(COMMIT) === "2 of 5" && /^5 files \+\d+ −\d+$/.test(await heading(COMMIT)), `${await found(COMMIT)} / ${await heading(COMMIT)}`);
  await mouse(target(COMMIT, "src/ui/lib"));
  await search(COMMIT, "gone");
  await clickOn("document.getElementById('diff-back')");
  check("a diff closed while the filter hides its file: the focus goes to the first button of the commit", !await has("#diff-back") && await focusOn("commit-back"), await focused());
  await search(COMMIT, "ui/");
  await mouse(target(COMMIT, "src/ui/App.tsx"));
  await wait("document.querySelector('#diff-back')");
  await escape();
  check("Escape closes the diff first", !await has("#diff-back") && await has("#commit-back"));
  await show("Few");
  await shows("the next commit keeps the filter", COMMIT, ["- src 1", "  - ui 1", "    M App.tsx"]);
  check("the filter does not take the focus from the history", await ev("return document.activeElement.className").then((name) => /commit-subject/.test(name)));
  await show("Many");
  check("a folder folded in a commit stays folded", (await rows(COMMIT)).endsWith("    + lib 1"), await rows(COMMIT));
  await ev("document.getElementById('commit-filter').focus()");
  await key("Escape", "Escape", 27);
  check("Escape in the filter leaves the commit open", !await has(`${COMMIT} .file-filter`) && await has("#commit-back") && await focused() === "Search files", await focused());
  await escape();
  await shows("back to the local changes: a tree as well, with its own folders", UNSTAGED, ["- src 1", "  - ui 1", "    M App.tsx"]);
  await show("A stash");
  await shows("a stash, with its new files", COMMIT, ["- src 2", "  A new.ts", "  - ui 1", "    M App.tsx"]);
}

/** A conflict, a nested repository and a submodule in a folder. */
async function merge() {
  const both = (value) => ({ "src/conflict.txt": value });
  const repo = create("merge", { ...both("base\n"), "src/local.txt": "base\n", "src/deep/other.txt": "base\n" });
  const module = create("module", { "file.txt": "base\n" });
  git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", module, "src/sub"); commit(repo, "Submodule", {});
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", both("theirs\n"));
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", both("ours\n"));
  run(repo, ["merge", "topic"]);
  write(repo, "src/local.txt", "changed\n"); write(repo, "src/deep/other.txt", "changed\n");
  commit(join(repo, "src/sub"), "Moved", { "file.txt": "changed\n" });
  mkdirSync(join(repo, "src/nested")); git(join(repo, "src/nested"), "init", "-q");
  const unmerged = () => git(repo, "ls-files", "--unmerged") + content(repo, "src/conflict.txt");
  const before = unmerged();
  await openRepository(repo);
  await mouse(labelled(UNSTAGED, "Show as a tree"));
  await wait(labelled(UNSTAGED, "Show as a list"));
  await shows("a conflict, a nested repository and a submodule are rows of their folder", UNSTAGED, ["- src 5", "  U conflict.txt", "  - deep 1", "    M other.txt", "  M local.txt", "  A nested/", "  M sub"]);
  const but = `${WHOLE}, not its conflicts nor its nested repositories`;
  check("the menu of the folder says what it leaves", (await offered(UNSTAGED, "src")).startsWith(`Stage ${but}, `), await offered(UNSTAGED, "src"));
  await mouse(target(UNSTAGED, "src/local.txt"), CTRL); await mouse(target(UNSTAGED, "src/conflict.txt"), CTRL); await mouse(target(UNSTAGED, "src/nested/"), CTRL); await mouse(target(UNSTAGED, "src/deep/other.txt"), CTRL);
  check("neither is selected with other files", await marked(UNSTAGED) === "src/deep/other.txt,src/local.txt" && / Stage 2 files$/.test(await heading(UNSTAGED)), await marked(UNSTAGED));
  await shot("conflict");
  await openMenu(target(UNSTAGED, "src")); await choose(`Stage ${but}`);
  check("the folder is staged but the conflict and the nested repository", await said("Staged 3 files of src") && index(repo) === "src/conflict.txt,src/deep/other.txt,src/local.txt,src/sub", index(repo));
  await shows("which stay in the list", UNSTAGED, ["- src 2", "  U conflict.txt", "  A nested/"]);
  check("the conflict and the merge are as they were; nothing left to stage in the folder", unmerged() === before && !!git(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD") && (await offered(UNSTAGED, "src")).startsWith(`Stage ${but} (), `) && !await has(".status-column [role=alert]"));
  await mouse(target(UNSTAGED, "src/conflict.txt"));
  check("the conflict opens from the tree", await wait("document.querySelector('.conflict-blocks')"));
  write(repo, "src/conflict.txt", "settled\n");
  await click(action(UNSTAGED, "src/conflict.txt"));
  check("and its resolution is staged from its row", await said("Staged src/conflict.txt") && git(repo, "diff", "--name-only", "--diff-filter=U") === "", git(repo, "status", "--short"));
}

/** Thousands of files: how long the page takes, then a folder that a cut list does not show whole. */
async function many() {
  const count = 5000, repo = create("many", { "readme.md": "base\n" });
  const path = (number) => `src/m${number % 10}/p${number % 50}/file-${number}.txt`;
  for (let number = 0; number < 50; number++) mkdirSync(join(repo, `src/m${number % 10}/p${number}`), { recursive: true });
  for (let number = 0; number < count; number++) writeFileSync(join(repo, path(number)), "new\n");
  await openRepository(repo);
  check("5,000 files are listed", await heading(UNSTAGED) === "Unstaged 5000 Stage all" && await ev(`return document.querySelectorAll(${JSON.stringify(`${UNSTAGED} li`)}).length`) === count, await heading(UNSTAGED));
  /** How long an action takes until the page has painted it, the slowest of three. */
  const paint = (code, undo = "") => ev(`let slowest=0;const paint=()=>new Promise((ok)=>requestAnimationFrame(()=>setTimeout(ok)));
    for(let turn=0;turn<3;turn++){await paint();const start=performance.now();${code};await paint();slowest=Math.max(slowest,performance.now()-start);${undo}}return Math.round(slowest)`);
  const typed = (value) => `{const field=document.querySelector(${JSON.stringify(`${UNSTAGED} .file-filter input`)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)}+turn);field.dispatchEvent(new Event('input',{bubbles:true}))}`;
  const pick = (path) => `${target(UNSTAGED, path)}.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))`;
  const times = { "list, Ctrl click": await paint(pick("src/m0/p0/file-0.txt")) };
  times["list to tree"] = await paint(`${labelled(UNSTAGED, "Show as a tree")}?.click()`, `${labelled(UNSTAGED, "Show as a list")}?.click()`);
  await click(labelled(UNSTAGED, "Show as a tree"));
  times["tree, Ctrl click"] = await paint(pick("src/m0/p0/file-0.txt"));
  times["tree, fold"] = await paint(`${target(UNSTAGED, "src/m0")}.click()`);
  await clickOn(labelled(UNSTAGED, "Search files"));
  times["tree, type a letter that all match"] = await paint(typed("p"));
  times["tree, type a rare text"] = await paint(typed("file-499"));
  console.log(Object.entries(times).map(([name, time]) => `  ${name}: ${time} ms`).join("\n"));
  check("each takes less than two seconds", Object.values(times).every((time) => time < 2000));
  await key("Escape", "Escape", 27);

  const started = Date.now();
  await wholeFolder(UNSTAGED, "src/m1");
  check("a folder of 500 files is staged at once", await said("Staged 500 files of src/m1") && git(repo, "diff", "--cached", "--name-only", "--", "src/m1").split("\n").length === 500 && git(repo, "diff", "--cached", "--name-only").split("\n").length === 500, `${Date.now() - started} ms`);

  // A list cut short: Git lists the files of the index first (these are nowhere else), then the conflicts, then the new files.
  const empty = git(repo, "hash-object", "-w", "--stdin"), long = "a long name ".repeat(12).trim();
  execFileSync("git", ["-C", repo, "update-index", "--index-info"], { env, input: Array.from({ length: 1400 }, (_, number) => `100644 ${empty}\tlong/${long}/${number}.txt\n`).join("")
    + [1, 2, 3].map((side) => `100644 ${empty} ${side}\tzone/conflict.txt\n`).join("") });
  write(repo, "zone/new.txt", "new\n");
  await openRepository(repo);
  check("cut short, the list can show nothing of a folder but a conflict", /truncated at 512 KiB/.test(await text(".status-column")) && (await rows(UNSTAGED)).endsWith("- zone 1\n  U conflict.txt"));
  await openMenu(target(UNSTAGED, "zone")); await choose(`Stage ${WHOLE}, not its conflicts nor its nested repositories`);
  const done = await said("Staged all files of zone"), zone = git(repo, "ls-files", "--stage", "zone").replace(/^\d+ \w+ /gm, "").split("\n").join();
  check("what the list leaves out of the folder is staged all the same, and not the conflict", done && zone === "1\tzone/conflict.txt,2\tzone/conflict.txt,3\tzone/conflict.txt,0\tzone/new.txt", zone);
}

await main(fileURLToPath(import.meta.url), { local, commit: commitGroup, merge, many });
