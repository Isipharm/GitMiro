// Issue #129, Windows E2E: a click on a file or on a commit leaves the page as it was until what it opens has been read, then all of
// it changes at once, as in the original app. What each frame draws is looked at from the click on. On a real Tauri executable and
// real Git repositories (harness of GM-112); to see a long reading, its answer is held on the way to the page.
// Usage: node docs/issue-129/e2e-no-visible-loading.mjs <exe> <out-dir> [local|commits|versions|whole|conflicts|slow]
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, alerted, check, chooseOn, commit, create, ev, git, has, key, main, openRepository, run, sleep, text, wait, write } from "../gm112/harness.mjs";

/** How long a reading lasts before it shows (`.diff-loading`, in diff.css). */
const LATE = 270; // 300 ms, less what a frame takes
const COMMIT = "[aria-label='Files changed']";
const lines = (count, changed = {}) => Array.from({ length: count }, (_, index) => `${changed[index + 1] ?? `line ${index + 1}`}\n`).join("");
const row = (list, path) => `document.querySelector(${JSON.stringify(`${list} [aria-label='View diff for ${path}']`)})`;
const subject = (text) => `[...document.querySelectorAll('.commit-list .commit-subject')].find((e)=>e.textContent===${JSON.stringify(text)})`;
const version = (text) => `[...document.querySelectorAll('.version-list .commit-subject')].find((e)=>e.textContent===${JSON.stringify(text)})`;

/** What is in the middle of the page, with the places of the panes: the history, or a file and how many lines of it. */
const MIDDLE = `(()=>{
  const panel=document.querySelector('.history-panel'),view=panel.querySelector('.file-diff-view');
  const places=[...document.querySelector('.repository-layout').classList].slice(1).join('+');
  const shown=view?view.querySelector('h2')?.textContent+' '+view.querySelectorAll('.diff-line,.conflict-line').length:panel.querySelector('.history-view')?.checkVisibility()?'history':'steps';
  return (places&&places+' ')+shown})()`;
/** What is in the right column: the local changes, or a commit and how many files of it. */
const COLUMN = "(()=>{const column=document.querySelector('.status-column');return (column.querySelector('h2')?.textContent??'nothing')+' '+column.querySelectorAll('.commit-target-button').length})()";

/** Clicks on `target`, then follows `view` until it is `last`, and half a second more. Its states as the frames drew them, whether the
 * row was chosen before they changed, and when the loading bar came, if it did. */
const follow = (target, view, last) => ev(`
  const target=${target},start=performance.now(),seen=[],shown=()=>${view};let bar=null,atOnce=null,end=null;
  const look=()=>{
    if(shown()!==seen.at(-1))seen.push(shown());
    const loading=document.querySelector('.diff-loading');
    if(bar===null&&loading&&Number(getComputedStyle(loading).opacity)>0)bar=performance.now()-start;
  };
  look();target.focus();target.click();
  return new Promise((resolve)=>{const step=()=>{
    look();atOnce??=target.getAttribute('aria-pressed')!=='false'&&seen.length===1; // a row of the card about the conflicts has no such state
    if(end===null&&shown()===${JSON.stringify(last)})end=performance.now();
    if(performance.now()-(end??start)>(end===null?20000:500))return resolve({seen:seen.join(' > '),bar,atOnce});
    requestAnimationFrame(step)};requestAnimationFrame(step)})`);
/** The page went from `first` to `last` in one go, and no bar came for a short reading. */
async function inOneGo(name, target, view, first, last) {
  await wait(target);
  const { seen, bar, atOnce } = await follow(target, view, last);
  check(name, seen === `${first} > ${last}` && atOnce && (bar === null || bar >= LATE), `${seen}${atOnce ? "" : ", not chosen at once"}${bar === null ? "" : `, bar after ${Math.round(bar)} ms`}`);
}
const noError = async () => check("no error", !/could not|error/i.test(await alerted()), await alerted());

async function local() {
  const repo = create("local", { "a.txt": lines(400), "b.txt": lines(30), "c.txt": lines(30) });
  write(repo, "a.txt", lines(400, { 3: "one", 200: "two", 390: "three" })); write(repo, "b.txt", lines(30, { 3: "one" }));
  write(repo, "c.txt", lines(30, { 20: "staged" })); git(repo, "add", "c.txt"); write(repo, "new.txt", lines(12));
  await openRepository(repo); await wait(row(UNSTAGED, "new.txt"));
  await inOneGo("a file takes the place of the history", row(UNSTAGED, "a.txt"), MIDDLE, "history", "a.txt 23");
  await ev("document.querySelector('.diff-hunks').scrollTop=300");
  await inOneGo("another one that of the first", row(UNSTAGED, "b.txt"), MIDDLE, "a.txt 23", "b.txt 7");
  check("from its top", await ev("return document.querySelector('.diff-hunks').scrollTop") === 0);
  await inOneGo("a new file", row(UNSTAGED, "new.txt"), MIDDLE, "b.txt 7", "new.txt 12");
  await inOneGo("a staged one", row(STAGED, "c.txt"), MIDDLE, "new.txt 12", "c.txt 8");

  // The diff follows what is staged: the reader keeps their place in it.
  await inOneGo("back to the first one", row(UNSTAGED, "a.txt"), MIDDLE, "c.txt 8", "a.txt 23");
  const { seen } = await follow("document.querySelectorAll('.diff-hunk-action')[1]", MIDDLE, "a.txt 15");
  check("to stage a hunk of it", seen === "a.txt 23 > a.txt 15", seen);
  check("the focus goes to the next one", await wait("document.activeElement===document.querySelectorAll('.diff-hunk-action')[1]", 5000));
  await key("Escape", "Escape", 27);
  check("Escape goes back to the history, on the row of the file", await ev(`return ${MIDDLE}`) === "history" && await wait(`document.activeElement===${row(UNSTAGED, "a.txt")}`, 5000));
  await noError();
}

async function commits() {
  const repo = create("commits", { "a.txt": lines(30), "b.txt": lines(30), "logo.png": "not an image" });
  commit(repo, "Change both", { "a.txt": lines(30, { 3: "one" }), "b.txt": lines(30, { 3: "one", 20: "two" }) });
  commit(repo, "Change one", { "a.txt": lines(30, { 3: "one", 12: "two" }) });
  write(repo, "kept.txt", "kept\n"); git(repo, "stash", "push", "-uqm", "Later");
  write(repo, "local.txt", "local\n");
  await openRepository(repo); await wait(row(UNSTAGED, "local.txt"));
  await inOneGo("a commit takes the place of the local changes", subject("Change both"), COLUMN, "Staged 0 1", "Change both 2");
  await inOneGo("another one that of the first", subject("Change one"), COLUMN, "Change both 2", "Change one 1");
  await inOneGo("a stash, with its new file", subject("On main: Later"), COLUMN, "Change one 1", "On main: Later 1");
  await inOneGo("and back", subject("Change both"), COLUMN, "On main: Later 1", "Change both 2");
  await inOneGo("a file of it takes the place of the history", row(COMMIT, "a.txt"), MIDDLE, "history", "a.txt 7");
  await inOneGo("the next one that of the first", row(COMMIT, "b.txt"), MIDDLE, "a.txt 7", "b.txt 15");
  await key("Escape", "Escape", 27); await wait(`${MIDDLE}==='history'`);
  await inOneGo("the same one again", row(COMMIT, "b.txt"), MIDDLE, "history", "b.txt 15");
  await noError();
}

async function versions() {
  const repo = create("versions", { "a.txt": lines(30) });
  commit(repo, "Second", { "a.txt": lines(30, { 3: "one" }) }); commit(repo, "Third", { "a.txt": lines(30, { 3: "one", 20: "two" }) });
  write(repo, "a.txt", lines(30, { 3: "local", 20: "two" }));
  await openRepository(repo); await chooseOn(row(UNSTAGED, "a.txt"), "File history");
  await wait("document.querySelectorAll('.file-history .diff-line').length===8");
  const view = "document.querySelector('.version-list + *').querySelector('.visually-hidden').textContent.split(' ')[0]+' '+document.querySelectorAll('.file-history .diff-line').length";
  await inOneGo("an older version of a file", version("Second"), view, "Commit 8", "Commit 7");
  await inOneGo("its first one, which is all new", version("Base"), view, "Commit 7", "Commit 30");
  await noError();
}

async function whole() {
  const repo = create("whole", { "a.txt": lines(400), "b.txt": lines(60) });
  commit(repo, "Change both", { "a.txt": lines(400, { 200: "one" }), "b.txt": lines(60, { 30: "one" }) });
  write(repo, "a.txt", lines(400, { 200: "local" })); write(repo, "b.txt", lines(60, { 30: "local" }));
  await ev("localStorage.setItem('gitmiro.diffLayout',JSON.stringify({split:false,whole:true}))");
  await openRepository(repo); await wait(row(UNSTAGED, "b.txt"));
  await inOneGo("the whole file comes with its changes", row(UNSTAGED, "b.txt"), MIDDLE, "history", "b.txt 61");
  const change = "return Math.round(document.querySelector('.diff-hunk').getBoundingClientRect().top-document.querySelector('.diff-hunks').getBoundingClientRect().top)";
  await follow(row(UNSTAGED, "a.txt"), "document.querySelector('.file-diff-view h2').textContent", "a.txt");
  check("a long one opens on its first change", Math.abs(await ev(change)) < 40, String(await ev(change)));
  await ev(`${subject("Change both")}?.click()`); await key("Escape", "Escape", 27); await ev(`${subject("Change both")}.click()`);
  await inOneGo("for a file of a commit too", row(COMMIT, "b.txt"), MIDDLE, "history", "b.txt 61");
  await ev("localStorage.removeItem('gitmiro.diffLayout')");
  await noError();
}

async function conflicts() {
  const repo = create("conflicts", { "a.txt": lines(9), "b.txt": lines(9), "c.txt": lines(9) });
  git(repo, "switch", "-qc", "topic"); commit(repo, "On topic", { "a.txt": lines(9, { 5: "topic" }), "b.txt": lines(9, { 5: "topic" }) });
  git(repo, "switch", "-q", "main"); commit(repo, "On main", { "a.txt": lines(9, { 5: "main" }), "b.txt": lines(9, { 5: "main" }) });
  git(repo, "switch", "-q", "topic"); run(repo, ["rebase", "main"]);
  await openRepository(repo); await wait("document.querySelector('.attention-card')");
  const count = 'document.querySelectorAll(".conflict-line").length';
  await inOneGo("the panes give their place to a conflict with it", row(UNSTAGED, "a.txt"), MIDDLE.replace("view.querySelectorAll('.diff-line,.conflict-line').length", `(${count}>0)`), "operation-stopped+operation-steps steps", "operation-resolving a.txt true");
  await ev(`document.querySelector('.conflict-side-current .conflict-whole').click()`);
  const next = "[...document.querySelectorAll('.conflicted-files .commit-target-button')].find((e)=>e.textContent.includes('b.txt'))";
  const state = "document.querySelector('.conflict-view h2').textContent+' '+document.querySelector('.conflict-state').textContent";
  await inOneGo("another conflict takes the place of the first", next, state, "a.txt Resolved", "b.txt 1 conflict");
  await noError();
}

/** The answers of `command` come `ms` later than they do, from now on. */
const hold = (command, ms) => ev(`window.sent??=window.fetch;window.fetch=async(...request)=>{
  const answer=await window.sent(...request);
  if(String(request[0]).endsWith('/'+${JSON.stringify(command)}))await new Promise((done)=>setTimeout(done,${ms}));
  return answer}`);

async function slow() {
  const repo = create("slow", { "a.txt": lines(30), "b.txt": lines(30) });
  commit(repo, "Change both", { "a.txt": lines(30, { 3: "one" }), "b.txt": lines(30, { 3: "one", 20: "two" }) });
  write(repo, "a.txt", lines(30, { 3: "local" })); write(repo, "b.txt", lines(30, { 3: "local" }));
  await openRepository(repo); await wait(row(UNSTAGED, "b.txt"));
  const late = async (name, target, view, first, last) => {
    const { seen, bar, atOnce } = await follow(target, view, last);
    check(name, seen === `${first} > ${last}` && atOnce && bar >= LATE && bar < LATE + 400, `${seen}, bar after ${Math.round(bar)} ms`);
  };
  await hold("get_file_diff", 1200);
  await late("a long reading shows a bar, over what was there", row(UNSTAGED, "a.txt"), MIDDLE, "history", "a.txt 7");
  await ev(`${row(UNSTAGED, "b.txt")}.click()`); await sleep(500);
  check("what was there cannot be used any more", await ev("return !!document.querySelector('.file-diff-view').closest('[inert]')&&!document.querySelector('.status-column').closest('[inert]')"));
  check("the bar says what it is", await text(".diff-loading") === "Loading diff…" && await ev("return document.querySelector('.diff-loading').getAttribute('role')") === "status");
  await key("Escape", "Escape", 27);
  check("Escape goes back to the history", await ev(`return ${MIDDLE}`) === "history" && !await has(".diff-loading"));
  await sleep(1500);
  check("where the answer opens nothing", await ev(`return ${MIDDLE}`) === "history");
  await ev(`${row(UNSTAGED, "a.txt")}.focus();${row(UNSTAGED, "a.txt")}.click()`); await sleep(200); await key("Escape", "Escape", 27); await sleep(1500);
  check("nor does it when Escape came before the bar", await ev(`return ${MIDDLE}`) === "history");

  await hold("get_commit_details", 1200);
  await ev(`${subject("Change both")}.click()`); await sleep(200); await key("Escape", "Escape", 27); await sleep(1500);
  check("Escape does not let a commit open either", await ev(`return ${COLUMN}`) === "Staged 0 2" && await wait(`document.activeElement.closest('[id^=history-commit]')`, 3000), await ev(`return ${COLUMN}`));
  await late("so does a commit", subject("Change both"), COLUMN, "Staged 0 2", "Change both 2");
  await hold("get_commit_file_diff", 1200);
  await late("and a file of it", row(COMMIT, "a.txt"), MIDDLE, "history", "a.txt 7");
  await ev(`${row(COMMIT, "b.txt")}.click()`); await sleep(500); await key("Escape", "Escape", 27); await sleep(1500);
  check("Escape goes back to the history of the commit", await ev(`return ${MIDDLE}`) === "history" && await ev(`return ${COLUMN}`) === "Change both 2");
  // The last click wins, whatever comes first.
  await ev(`${row(COMMIT, "a.txt")}.click()`); await sleep(100); await ev(`${row(COMMIT, "b.txt")}.click()`);
  const { seen } = await follow(row(COMMIT, "b.txt"), MIDDLE, "b.txt 15");
  check("of two files, the last one opens", seen === "history > b.txt 15", seen);
  await noError();
}

await main(fileURLToPath(import.meta.url), { local, commits, versions, whole, conflicts, slow });
