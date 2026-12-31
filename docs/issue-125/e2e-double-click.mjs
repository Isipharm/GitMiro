// Issue #125, Windows E2E: a double click on a changed file moves it to the other list, one on a name goes there, as in the
// original app. Issue #134: it selects no text but where one copies it, and the names answer to the mouse.
// On a real Tauri executable and real Git repositories (harness of GM-112); the clicks are real events inside the page.
// Usage: node docs/issue-125/e2e-double-click.mjs <exe> <out-dir> [files|names|selection]
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, branch, cdp, check, click, commit, create, ev, git, has, listed, listing, main, openRepository, run, said, sleep, state, text, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

const CTRL = 2;
/** Two real clicks on the same place, whatever the first one has put there. */
async function doubleClick(expression, modifiers = 0) {
  await wait(expression);
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+Math.min(20,r.width/2),y:r.top+r.height/2}`);
  for (const clickCount of [1, 2]) {
    for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount, modifiers });
  }
}
const file = (list, path) => `document.querySelector(${JSON.stringify(`${list} [aria-label='View diff for ${path}']`)})`;
const chosen = (list, path) => wait(`${file(list, path)}?.getAttribute('aria-pressed')==='true'&&document.getElementById('diff-back')`, 5000);
const chip = (name) => `[...document.querySelectorAll('.commit-list [data-reference]')].find((e)=>e.querySelector('.ref-name').textContent===${JSON.stringify(name)})`;
const row = (subject) => `[...document.querySelectorAll('.commit-list .commit-subject')].find((e)=>e.textContent===${JSON.stringify(subject)})`;
const pressed = (expression) => ev(`return ${expression}.getAttribute('aria-pressed')`);
/** Nothing asks, nor has moved. */
const quiet = async (repo, name) => { await sleep(500); return !await has(DIALOG) && git(repo, "branch", "--show-current") === name; };

async function files() {
  const repo = create("project", { "a.txt": "1\n", "b.txt": "1\n" });
  write(repo, "a.txt", "2\n"); write(repo, "b.txt", "2\n");
  await openRepository(repo);
  await doubleClick(file(UNSTAGED, "a.txt"));
  check("a double click stages the file", await wait(`${listing(STAGED)}==='Modified a.txt'`) && state(repo) === "M  a.txt, M b.txt", state(repo));
  check("its diff follows it", await chosen(STAGED, "a.txt"));
  await doubleClick(file(STAGED, "a.txt"));
  check("another one there unstages it", await wait(`${listing(STAGED)}===''`) && state(repo) === " M a.txt, M b.txt", state(repo));
  check("its diff follows it back", await chosen(UNSTAGED, "a.txt"));
  await doubleClick(file(UNSTAGED, "b.txt"), CTRL); await sleep(500);
  check("with Ctrl, which chooses several files, nothing moves", state(repo) === " M a.txt, M b.txt" && await listed(STAGED) === "", state(repo));

  // A conflict that a stash left: only its own button stages the resolution.
  git(repo, "stash", "-q"); commit(repo, "Other", { "a.txt": "3\n" }); run(repo, ["stash", "pop"]);
  await openRepository(repo);
  await doubleClick(file(UNSTAGED, "a.txt")); await chosen(UNSTAGED, "a.txt"); await sleep(500);
  check("a file in conflict opens and stays in conflict", /^UU a\.txt/.test(state(repo)), state(repo));
  check("no error", !/could not|error/i.test(await alerted()), await alerted());
}

async function names() {
  const { repo, push } = withRemote({ "a.txt": "1\n" });
  git(repo, "tag", "v1");
  git(repo, "switch", "-qc", "elsewhere"); commit(repo, "On elsewhere", { "e.txt": "1\n" });
  git(repo, "switch", "-qc", "topic", "main"); commit(repo, "On topic", { "t.txt": "1\n" });
  git(repo, "switch", "-q", "main"); git(repo, "worktree", "add", "-q", join(work, "beside"), "elsewhere");
  push("On shared", { "s.txt": "1\n" }, "shared"); git(repo, "fetch", "-q");
  await openRepository(repo);

  await doubleClick(chip("topic"));
  check("a double click on a branch of the history goes there", await said("Switched to topic") && await quiet(repo, "topic") && await wait(`${chip("topic")}?.matches('.ref-current')`), await text(".activity"));
  check("its commit is chosen, as by a click", await pressed(row("On topic")) === "true");
  await doubleClick(chip("topic"));
  check("one on the current branch only chooses its commit", await quiet(repo, "topic") && /^Showing commit/.test(await text(".activity")), await text(".activity"));
  await doubleClick(chip("elsewhere"));
  check("nor does one on a branch that another worktree has", await quiet(repo, "topic") && await pressed(row("On elsewhere")) === "true");
  await doubleClick(row("On elsewhere"));
  check("nor one on a commit, beside the names", await quiet(repo, "topic"));

  await doubleClick(chip("origin/shared"));
  check("one on a remote branch creates its local branch and goes there", await said("Created shared, tracking origin/shared, and switched to it") && await quiet(repo, "shared"), await text(".activity"));
  await doubleClick(chip("v1"));
  check("one on a tag goes to its commit", await said("Checked out v1") && await quiet(repo, "") && git(repo, "rev-parse", "HEAD") === git(repo, "rev-parse", "v1"), await text(".activity"));
  await doubleClick(branch("main"));
  check("one in the side panel goes there too, and keeps the filter", await said("Switched to main") && await quiet(repo, "main") && await pressed(branch("main")) === "true", await text(".activity"));
  check("no error", !/could not|error/i.test(await alerted()), await alerted());
}

/** The text that a double click on it selects. */
const selects = async (expression) => { await doubleClick(expression); return ev("return getSelection().toString().trim()"); };

async function selection() {
  const repo = create("project", { "a.txt": "word\n" });
  git(repo, "tag", "v1");
  write(repo, "a.txt", "changed\n");
  await openRepository(repo);
  const subject = git(repo, "log", "-1", "--format=%s");
  for (const name of ["main", "v1"]) check(`a double click on the name ${name} selects no text`, await selects(chip(name)) === "", await ev("return getSelection().toString()"));
  await said("Checked out v1");
  for (const [what, element] of [["the date of a commit", "document.querySelector('.commit-meta .row-tip')"], ["a title", "document.querySelector('.status-heading h2')"], ["the name of the repository", "document.querySelector('.repository-heading h1')"]]) {
    check(`nor does one on ${what}`, await selects(element) === "", await ev("return getSelection().toString()"));
  }
  await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: CTRL, commands: ["selectAll"] });
  check("nor does Ctrl+A select the lists", await ev("return !getSelection().toString().includes('a.txt')"), await ev("return getSelection().toString()"));

  await click(row(subject)); await wait("document.querySelector('.commit-message h2')");
  check("one in the message of a commit does", (await selects("document.querySelector('.commit-message h2')")) === subject.split(" ")[0], await ev("return getSelection().toString()"));
  await click("document.getElementById('commit-back')"); await click(file(UNSTAGED, "a.txt")); await wait("document.querySelector('.diff-text')");
  check("so does one in a diff", await selects("[...document.querySelectorAll('.diff-text')].at(-1)") === "changed", await ev("return getSelection().toString()"));
  check("and one on the path of its file", await selects("document.querySelector('.file-diff-heading h2 b')") !== "", await ev("return getSelection().toString()"));
  await type("commit-message", "word"); await doubleClick("document.getElementById('commit-message')");
  check("and one in a field", await ev("const f=document.getElementById('commit-message');return f.value.slice(f.selectionStart,f.selectionEnd)") === "word");

  // The light under the mouse, and the wave of a click.
  await click("document.getElementById('diff-back')"); await wait(chip("v1"));
  const at = await ev(`const r=${chip("v1")}.getBoundingClientRect();return {x:r.left+12,y:r.top+r.height/2}`);
  const mouse = (type, more) => cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, ...more });
  const look = (part, value) => `getComputedStyle(${chip("v1")},'::${part}').${value}`;
  const waves = `return ${chip("v1")}.getAnimations({subtree:true}).filter(({effect,transitionProperty})=>effect.pseudoElement==='::before'&&transitionProperty==='scale').length`;
  check("a name is not lit without the mouse", await ev(`return ${look("after", "opacity")}`) === "0");
  await mouse("mouseMoved", { button: "none" });
  check("it lights up under it", await wait(`${look("after", "opacity")}==='1'`));
  await mouse("mousePressed");
  check("a click starts a wave where the mouse is", await ev(`return ${look("before", "opacity")}`) === "0.2" && Math.abs(parseFloat(await ev(`return ${look("before", "left")}`)) - 12) < 1.5, await ev(`return ${look("before", "left")}`));
  await mouse("mouseReleased");
  check("it goes through the name once released", await ev(waves) === 1);
  check("then nothing is left of it", await wait(`${look("before", "opacity")}==='0'`));
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await mouse("mousePressed"); await mouse("mouseReleased");
  check("no wave when the system asks for less motion", await ev(waves) === 0 && await ev(`return ${look("before", "content")}`) === "none");
  await cdp("Emulation.setEmulatedMedia", { features: [] });
  check("no error", !/could not|error/i.test(await alerted()), await alerted());
}

await main(fileURLToPath(import.meta.url), { files, names, selection });
