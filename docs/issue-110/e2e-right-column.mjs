// Issue #110, Windows E2E: the right column as in the original app: the staged files, the unstaged ones, then the message; or a
// commit, its files and what can be done with it. On a real Tauri executable and real Git repositories (harness of GM-112).
// Clicks, moves and keys are real events inside the page. The clipboard is the user's: only the text given to it is checked.
// Usage: node docs/issue-110/e2e-right-column.mjs <exe> <out-dir> [changes|commit]
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, button, cdp, check, choose, clickOn as click, closed, commit, content, create, escape, ev, flat, focusOn, git, has, key, listed, main, menu, openMore, openRepository, run, said, shot, sleep, state, text, type, wait, write } from "../gm112/harness.mjs";

const COLUMN = ".status-column";
const labelled = (scope, label) => `document.querySelector(${JSON.stringify(`${scope} [aria-label=${JSON.stringify(label)}]`)})`;
const file = (list, path) => labelled(list, `View diff for ${path}`);
const enter = () => key("Enter", "Enter", 13, { text: "\r" });
const size = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
const place = (expression) => ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+r.width/3,y:r.top+r.height/2}`);
const hover = async (expression) => cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...expression ? await place(expression) : { x: 5, y: 5 } });
/** A click with Shift held: every file from the last one clicked on. */
async function extendTo(expression) {
  const at = await place(expression);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, modifiers: 8 });
}
const opacity = (expression) => ev(`return getComputedStyle(${expression}).opacity`);
/** The parts of the column from top to bottom: each starts where the one above it ends, the last one ends with the column. */
const stacked = (...parts) => ev(`const column=document.querySelector('${COLUMN}').getBoundingClientRect(),parts=${JSON.stringify(parts)}.map((part)=>document.querySelector(part).getBoundingClientRect());
  return parts.every((part,index)=>Math.abs(part.top-(index?parts[index-1].bottom:column.top))<=1&&part.height>40)&&Math.abs(parts.at(-1).bottom-column.bottom)<=1`);
/** What a user could not read or reach: a button cut by its text or by the side of the window, or that no scrolling brings in view. */
const cut = () => ev(`const found=[];for(const e of document.querySelectorAll('${COLUMN} button,${COLUMN} textarea,${COLUMN} input')){
  if(!e.checkVisibility()||e.matches('.commit-target-button'))continue;
  e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect(),at=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
  if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight||e.scrollWidth>e.clientWidth+1||!(at===e||e.contains(at)||at?.matches('.commit-target-button')))found.push(e.getAttribute('aria-label')||e.textContent||e.id)}
  document.querySelector('${COLUMN}').scrollTop=0;
  if(document.documentElement.scrollWidth>innerWidth)found.push('the page');return found.join()`);

const LONG = "src/a folder with a long name/another folder with a long name/still another one/the name of the file.ts";

async function changes() {
  const repo = create("project", { "src/state/reader.ts": "1\n", "src/gone.ts": "1\n", "top.ts": "1\n", [LONG]: "1\n" });
  write(repo, "src/state/reader.ts", "2\n"); write(repo, "src/new.ts", "new\n"); git(repo, "add", "-A");
  write(repo, "top.ts", "2\n"); write(repo, LONG, "2\n"); write(repo, "src/other.ts", "new\n"); rmSync(join(repo, "src/gone.ts"));
  await openRepository(repo); await size(1280, 720);

  check("the staged files, the unstaged ones, then the message, down to the bottom", await stacked(STAGED, UNSTAGED, ".commit-composer") && await listed(STAGED) === "Added src/new.ts,Modified src/state/reader.ts" && await listed(UNSTAGED) === `Modified ${LONG},Removed src/gone.ts,Added src/other.ts,Modified top.ts`, await listed(UNSTAGED));
  const letters = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} .status-kind`)})].map((e)=>getComputedStyle(e,'::after').content[1]).join('')`);
  check("a letter shows for the state of a file", await letters(STAGED) === "AM" && await letters(UNSTAGED) === "MDAM", `${await letters(STAGED)} ${await letters(UNSTAGED)}`);
  const cutPath = await ev(`const [folder,name]=${file(UNSTAGED, LONG)}.querySelectorAll('code span');return folder.scrollWidth>folder.clientWidth&&name.scrollWidth<=name.clientWidth&&name.getBoundingClientRect().right<=innerWidth`);
  check("where there is no room for a long path, its folder is cut short, not its name", cutPath);

  // The button of a row.
  const stage = labelled(UNSTAGED, "Stage src/other.ts");
  await hover(); const away = await opacity(stage); await hover(file(UNSTAGED, "src/other.ts"));
  check("the button of a row comes when the row is pointed at, and goes", away === "0" && await opacity(stage) === "1" && (await hover(), await opacity(stage)) === "0");
  await hover(file(UNSTAGED, "src/other.ts")); await shot("changes"); await hover();
  await ev(`${file(UNSTAGED, "src/other.ts")}.focus()`); await key("ArrowUp", "ArrowUp", 38); await key("ArrowDown", "ArrowDown", 40);
  const seen = await opacity(stage); await key("Tab", "Tab", 9);
  check("it also shows while its row has the focus, and Tab goes to it", seen === "1" && await focusOn("Stage src/other.ts"));
  await enter();
  check("Enter there stages the file", await said("Staged src/other.ts") && /^A {2}src\/other\.ts$/m.test(state(repo).replaceAll(",", "\n")), state(repo));

  // The "…" of the two headings, with the keyboard.
  const more = labelled(UNSTAGED, "More actions");
  await openMore(STAGED);
  check("the staged files can all be discarded", await menu() === "Discard all changes…", await menu()); await escape();
  await ev(`${more}.focus()`); await enter(); await wait("document.querySelector('.context-menu')");
  check("the unstaged ones too, and every change stashed", await menu() === "Stash all changes, Stash with message… | Discard all changes…", await menu());
  await shot("changes-menu"); await escape();
  check("Escape gives the focus back to the button", await ev(`return document.activeElement===${more}`));
  const before = state(repo);
  await enter(); await wait("document.querySelector('.context-menu')"); await key("ArrowDown", "ArrowDown", 40); await enter();
  check("a message is asked for the stash, ready to type", await wait(`document.activeElement===document.querySelector('${DIALOG} #stash-message')`, 5000)); await escape();
  check("closed, the focus is on the button that led there", await ev(`return document.activeElement===${more}`) && state(repo) === before);
  await openMore(UNSTAGED); await choose("Stash with message…"); await wait(`document.querySelector('${DIALOG} #stash-message')`);
  await cdp("Input.insertText", { text: "Put aside" }); await click(button(`${DIALOG} footer`, "Stash")); await closed();
  check("with it, every change is put aside", await said("Stashed all changes") && state(repo) === "" && git(repo, "stash", "list", "--format=%gs") === "On main: Put aside", state(repo));
  check("two empty lists say so, and have nothing more to offer", /^Staged 0 Unstage all Nothing staged Unstaged 0 Stage all No changes$/.test(flat(await text(".status-panels"))) && !await has(`${COLUMN} [aria-label="More actions"]`), flat(await text(".status-panels")));
  git(repo, "stash", "pop", "-q", "--index"); await openRepository(repo);

  // The search.
  await click(labelled(UNSTAGED, "Search files")); await cdp("Input.insertText", { text: "top" });
  await wait(`document.querySelectorAll(${JSON.stringify(`${UNSTAGED} li`)}).length===1`); await shot("changes-search");
  await click(labelled(UNSTAGED, "Close the search"));
  check("the cross of the search closes it, and its button has the focus", !await has(`${UNSTAGED} .file-filter`) && await ev("return document.activeElement.id") === "unstaged-search" && await listed(UNSTAGED) === `Modified ${LONG},Removed src/gone.ts,Modified top.ts`);

  // The message.
  const box = () => ev("const e=document.getElementById('commit-message');return {height:e.offsetHeight,whole:e.scrollHeight<=e.clientHeight+1}");
  const short = await box(); await type("commit-message", "Subject\n\nA line\nAnother line\nOne more line\nThe last line"); const grown = await box();
  check("the box of the message grows with it", short.height === 88 && grown.height > short.height && grown.whole, `${short.height}, then ${grown.height}`);
  await type("commit-message", "A line\n".repeat(60)); const most = await box();
  check("up to a point: the two lists keep their room", most.height <= 720 * 0.3 + 1 && await stacked(STAGED, UNSTAGED, ".commit-composer") && await ev("return [...document.querySelectorAll('.status-pane')].every((e)=>e.offsetHeight>=113)"), String(most.height));
  await type("commit-message", "Read it again");
  check("one button commits what is staged", flat(await text(".commit-composer .button")) === "Commit staged changes");
  await click("document.querySelector('.amend-option input')");
  check("or amends the last commit", flat(await text(".commit-composer .button")) === "Amend commit"); await click("document.querySelector('.amend-option input')");

  for (const [width, height, name] of [[1280, 560, "low"], [800, 560, "small"], [533, 373, "small-150"]]) {
    await size(width, height); await sleep(200); await shot(`changes-${name}`);
    check(`in a window of ${width} x ${height} nothing is cut`, await cut() === "", await cut());
  }
  await size(1280, 720);
  await click(button(".commit-composer", "Commit")); await wait("document.getElementById('commit-message').value===''");
  check("committed", git(repo, "log", "-1", "--format=%s") === "Read it again" && content(repo, "top.ts") === "2\n" && await alerted() === "", await alerted());

  // Many files selected.
  for (let index = 0; index < 120; index += 1) write(repo, `many/file-${index}.txt`, "new\n");
  await openRepository(repo);
  const heading = () => ev(`const e=document.querySelector(${JSON.stringify(`${UNSTAGED} .status-heading`)}),title=e.querySelector('h2 > span'),all=e.querySelector('.status-all');return [all.innerText,e.offsetHeight,all.offsetHeight,title.scrollWidth<=title.clientWidth].join()`);
  const one = await heading();
  await click(file(UNSTAGED, "many/file-0.txt")); await extendTo(file(UNSTAGED, "many/file-99.txt"));
  await wait(`/files$/.test(document.querySelector(${JSON.stringify(`${UNSTAGED} .status-all`)}).innerText)`);
  check("the button tells how many files are selected, and cuts nothing of the heading", one === "Stage all,49,28,true" && await heading() === "Stage 120 files,49,28,true", `${one}, then ${await heading()}`);
}

async function commitGroup() {
  const repo = create("project", { "f.txt": "1\n" });
  const long = commit(repo, `Say why\n\n${"A line of the message.\n".repeat(40)}`, { "src/state/reader.ts": "1\n", "f.txt": "2\n" });
  git(repo, "branch", "topic"); git(repo, "branch", "other/HEAD");
  const tip = commit(repo, "Last", { "f.txt": "3\n" });
  git(repo, "update-ref", "refs/remotes/origin/main", tip);
  write(repo, "f.txt", "aside\n"); git(repo, "stash", "push", "-q", "-m", "Aside");
  await openRepository(repo); await size(1280, 720);
  await ev("window.copied=[];navigator.clipboard.writeText=async(value)=>{window.copied.push(value)}");
  const select = async (id, subject) => { await click(`document.querySelector('#history-commit-${id} button')`); await wait(`document.querySelector('.commit-details h2')?.textContent===${JSON.stringify(subject)}`); };
  const hash = async () => flat(await text(".commit-hash"));

  await select(tip, "Last");
  check("the hash of a commit, and the branch that ends there: the local one", await hash() === `Copy hash ${tip.slice(0, 7)} on main`, await hash());
  await click(button(".commit-hash", "Copy hash"));
  check("a click copies the whole of it", await hash() === `Copy hash ${tip.slice(0, 7)} Copied!` && await ev("return copied.join()") === tip, await hash());
  check("which is said for a while", await wait("/on main$/.test(document.querySelector('.commit-hash').innerText.trim())", 4000));

  await select(long, "Say why");
  check("the message, the author, the files, then what can be done, down to the bottom", await stacked(".commit-details", "[aria-label='Files changed']", ".commit-actions")
    && await ev("const top=(selector)=>document.querySelector(selector).getBoundingClientRect().top;return top('.commit-hash')<top('.commit-message')&&top('.commit-message')<top('.commit-author')"));
  check("no branch is named after HEAD", /^Copy hash \w{7} on (topic|other\/HEAD)$/.test(await hash()), await hash());
  await ev("document.querySelector('.commit-message').focus()"); await key("End", "End", 35);
  check("a long message scrolls in its place, with the keyboard too", await wait("(()=>{const e=document.querySelector('.commit-message');return document.activeElement===e&&e.offsetHeight<=180&&e.scrollTop>100})()", 3000));
  await shot("commit");
  check("the button that leads back is in the corner, and says what it does", await ev("const e=document.getElementById('commit-back'),r=e.getBoundingClientRect(),column=document.querySelector('.status-column').getBoundingClientRect();return e.title==='Back to local changes'&&e.innerText.trim()===e.title&&r.width===28&&column.right-r.right===12&&r.top-column.top===12"));

  // What can be done with it.
  const more = labelled(".commit-actions", "More actions");
  await ev(`${more}.focus()`); await enter(); await wait("document.querySelector('.context-menu')");
  check("its other actions are under the \"…\"", await menu() === "New branch from here…, New tag… | Interactive rebase…, Revert…, Reset to it… | Copy hash", await menu());
  await shot("commit-menu"); await choose("New tag…"); await wait(`document.querySelector('${DIALOG} #tag-create-title')`);
  check("a tag starts there", (await text(DIALOG)).includes(long) || await ev(`return [...document.querySelectorAll('${DIALOG} input')].some((e)=>e.value===${JSON.stringify(long)})`), flat(await text(DIALOG))); await escape();
  check("and the focus comes back to it", await ev(`return document.activeElement===${more}`));

  for (const [width, height, name] of [[1280, 560, "low"], [800, 560, "small"], [533, 373, "small-150"]]) {
    await size(width, height); await sleep(200); await shot(`commit-${name}`);
    check(`in a window of ${width} x ${height} nothing is cut`, await cut() === "", await cut());
  }
  await size(1280, 720);

  await click("document.querySelector('[aria-label=Stashes] .reference-item')"); await wait("document.querySelector('.commit-details h2')?.textContent==='On main: Aside'");
  check("a stash is applied or popped, and deleted from the menu", await ev("return [...document.querySelectorAll('.commit-actions button')].map((e)=>e.textContent).join()") === "Apply stash,Pop stash," && await (async () => { await openMore(".commit-actions"); const found = await menu(); await escape(); return found; })() === "Copy hash, Delete…");
  await shot("stash");
  await click(button(".commit-actions", "Pop stash"));
  check("popped, the local changes show", await said("Applied the stash, then deleted it") && await listed(UNSTAGED) === "Modified f.txt" && run(repo, ["stash", "list"]).stdout === "", await alerted());
}

await main(fileURLToPath(import.meta.url), { changes, commit: commitGroup });
