// Issue #125, Windows E2E: a double click on a changed file moves it to the other list, one on a name asks to go there, as in the
// original app. On a real Tauri executable and real Git repositories (harness of GM-112); the clicks are real events inside the page.
// Usage: node docs/issue-125/e2e-double-click.mjs <exe> <out-dir> [files|names]
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, branch, button, cdp, check, click, commit, create, escape, ev, flat, git, has, key, listed, listing, main, openRepository, run, sleep, state, text, wait, withRemote, work, write } from "../gm112/harness.mjs";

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
/** The question of the dialog, once it can be answered. */
async function asked(confirm) {
  await wait(`${button(DIALOG, confirm)}&&!${button(DIALOG, confirm)}.disabled`);
  return flat(await text(`${DIALOG} h2`));
}
const quiet = async () => { await sleep(500); return !await has(DIALOG); };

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
  check("a double click on a branch of the history asks to switch to it", /topic/.test(await asked("Switch")), flat(await text(`${DIALOG} h2`)));
  check("its commit is chosen, as by a click", await pressed(row("On topic")) === "true");
  await escape();
  check("nothing has moved, and the focus is on the row", git(repo, "branch", "--show-current") === "main" && await wait(`document.activeElement===${row("On topic")}`, 3000));
  await doubleClick(chip("topic")); await asked("Switch"); await click(button(DIALOG, "Switch"));
  check("once confirmed, it is the current branch", await wait(`${chip("topic")}?.matches('.ref-current')`) && git(repo, "branch", "--show-current") === "topic");
  await doubleClick(chip("topic"));
  check("one on the current branch asks nothing", await quiet());
  await doubleClick(chip("elsewhere"));
  check("nor does one on a branch that another worktree has", await quiet() && await pressed(row("On elsewhere")) === "true");
  await doubleClick(row("On elsewhere"));
  check("nor one on a commit, beside the names", await quiet());

  await doubleClick(chip("origin/shared"));
  check("one on a remote branch asks to create its local branch", /origin\/shared/.test(await asked("Create")), flat(await text(`${DIALOG} h2`)));
  await escape();
  await doubleClick(chip("v1"));
  check("one on a tag asks to check it out", await wait("document.getElementById('tag-checkout-title')?.textContent==='Check out tag v1?'"));
  await key("Escape", "Escape", 27); await escape(); // the question, then the tag

  await doubleClick(branch("main"));
  check("one in the side panel still asks to switch, and keeps the filter", /main/.test(await asked("Switch")) && await pressed(branch("main")) === "true", flat(await text(`${DIALOG} h2`)));
  await escape();
  check("no error", !/could not|error/i.test(await alerted()), await alerted());
}

await main(fileURLToPath(import.meta.url), { files, names });
