// Issue #131, Windows E2E: what is asked for shows at once, as in the original app. A file changes lists at the click, while Git still
// works; what is soon over disables nothing and says nothing; what is asked for meanwhile is done at the end; the dialogs go at the
// click, and come back when it fails. On a real Tauri executable and real Git repositories (harness of GM-112), which hooks slow down.
// Usage: node docs/issue-131/e2e-at-once.mjs <exe> <out-dir> [staging|presses|waiting|turns|dialogs]
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, alerted, branch, button, cdp, check, chooseOn, click, clickOn, create, entry, escape, ev, focusOn, git, has, idle, ipc, key, last, listed, main, openMenu, openRepository, said, sleep, state, text, type, wait, withRemote, write } from "../gm112/harness.mjs";

const CTRL = 2;
const row = (list, verb, path) => `document.querySelector(${JSON.stringify(`${list} [data-group][aria-label='${verb} ${path}']`)})`;
const names = (list) => `[...document.querySelectorAll(${JSON.stringify(`${list} li code`)})].map((e)=>e.textContent).join(' ')`;
const COMMIT = "document.getElementById('commit-button')", FILE = "document.getElementById('diff-stage-file')";
const hook = (repo, script, name = "pre-commit") => writeFileSync(join(repo, ".git/hooks", name), `#!/bin/sh\n${script}\n`);
/** Follows the expression `look` at each frame from now on. Then what it was, each time that it changed, and after how many ms. */
const follow = (look) => ev(`cancelAnimationFrame(window.filming);const film=window.film=[],start=performance.now();(function frame(){
  let value=null;try{value=${look}}catch{}
  if(!film.length||film.at(-1).value!==value)film.push({value,at:Math.round(performance.now()-start)});window.filming=requestAnimationFrame(frame)})()`);
const film = () => ev("return window.film");
/** Clicks at once, one after the other, and gives what `look` is at the next frame. */
const clicks = (targets, look) => ev(`for(const target of [${targets.map((target) => `()=>${target}`).join()}]){const e=target();if(!e)throw Error('nothing to click');e.focus();e.click();await new Promise(requestAnimationFrame)}return ${look}`);
const running = (name) => ipc.some((call) => call.name === name && call.end === null);
/** Real clicks at the same place, `apart` ms one after the other: a double click when they are close. */
async function mouse(target, { count = 1, apart = 50, modifiers = 0 } = {}) {
  const at = await ev(`const r=${target}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    if (clickCount > 1) await sleep(apart);
    for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount, modifiers });
  }
}

async function staging() {
  const paths = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name) => `${name}.txt`);
  const repo = create("project", Object.fromEntries(paths.map((path) => [path, "1\n"])));
  for (const path of paths) write(repo, path, "2\n");
  hook(repo, "sleep 0.7", "post-index-change");
  await openRepository(repo);
  await ev("window.free=[...document.querySelectorAll('button:enabled,input:enabled,textarea:enabled')]");
  await follow(names(STAGED));
  check("a file changes lists at the click", await clicks([row(UNSTAGED, "Stage", "a.txt")], names(STAGED)) === "a.txt" && running("stage_status_entries"));
  check("the focus goes to the next one", await focusOn("Stage b.txt"));
  check("so do others clicked meanwhile, and one that comes back",
    await clicks([row(UNSTAGED, "Stage", "b.txt"), row(UNSTAGED, "Stage", "c.txt"), row(UNSTAGED, "Stage", "d.txt"), row(STAGED, "Unstage", "c.txt")], names(STAGED)) === "a.txt b.txt d.txt" && running("stage_status_entries"));
  const disabled = await ev("return window.free.filter((control)=>control.isConnected&&control.disabled).map((control)=>control.innerText||control.ariaLabel).join()");
  check("nothing is disabled for it", disabled === "", disabled);
  await idle();
  check("Git has done each of them", state(repo) === "M  a.txt,M  b.txt, M c.txt,M  d.txt, M e.txt, M f.txt, M g.txt, M h.txt", state(repo));
  check("no file has come and gone in the lists", (await film()).map(({ value }) => value).join("|") === "|a.txt|a.txt b.txt|a.txt b.txt c.txt|a.txt b.txt c.txt d.txt|a.txt b.txt d.txt", (await film()).map(({ value }) => value).join("|"));

  await click("document.querySelector(\"[aria-label='View diff for e.txt']\")"); await wait(FILE); await idle();
  await ev("window.view=document.querySelector('.file-diff-view')");
  const header = "document.querySelector('.file-diff-heading').innerText+' '+document.getElementById('diff-stage-file').innerText+' '+document.querySelectorAll('.diff-text').length+' '+(window.view===document.querySelector('.file-diff-view'))";
  const before = await ev(`return ${header}`), after = await clicks([FILE], header);
  check("the open file follows, and its text stays", /Unstaged changes[^]* Stage file [1-9]\d* true/.test(before) && after === before.replace("Unstaged", "Staged").replaceAll("Stage file", "Unstage file"), after.replace(/\s+/g, " "));
  check("the button keeps the focus", await focusOn("diff-stage-file"));
  await idle();
  check("and stays once Git has done it", await ev(`return ${header}`) === after && /^M {2}e\.txt/m.test(state(repo).replaceAll(",", "\n")), state(repo));
  await mouse(FILE, { count: 2 }); await idle();
  check("a double click on it is one click", / M e\.txt/.test(state(repo)) && await ev(`return ${FILE}.innerText`) === "Stage file", state(repo));
  await clicks([row(UNSTAGED, "Stage", "c.txt"), "document.querySelector(\"[aria-label='View diff for f.txt']\")"], "0");
  let opened = ""; for (let i = 0; i < 40 && !opened.includes("f.txt"); i++) { await sleep(50); opened = await ev("return document.querySelector('.file-diff-view .diff-text')?document.querySelector('.file-diff-heading').innerText:''"); }
  check("another file opens meanwhile, without waiting for Git to be done", opened.includes("f.txt") && running("stage_status_entries"), opened.replace(/\s+/g, " "));
  await click("document.getElementById('diff-back')"); await idle();

  writeFileSync(join(repo, ".git/index.lock"), "");
  await follow(names(STAGED));
  check("one that Git refuses moves too", (await clicks([row(UNSTAGED, "Stage", "f.txt")], names(STAGED))).includes("f.txt"));
  check("then comes back, and the page says why", await wait(`!${names(STAGED)}.includes('f.txt')&&/index\\.lock/.test(document.querySelector('.status-column [role=alert]')?.innerText)`), await alerted());
  rmSync(join(repo, ".git/index.lock"));

  await idle(); await type("commit-message", "With g");
  await clicks([row(UNSTAGED, "Stage", "g.txt"), COMMIT], "0");
  check("a commit asked for meanwhile waits for it", running("stage_status_entries") && !running("commit_repository") && await ev(`return ${COMMIT}.disabled`));
  check("then it is made, with the file", await wait(`${names(STAGED)}===''`) && git(repo, "show", "--format=%s", "--name-only").includes("g.txt") && git(repo, "log", "-1", "--format=%s") === "With g", git(repo, "show", "--format=%s", "--name-only"));
  await idle(); await type("commit-message", "With h");
  await clicks([row(UNSTAGED, "Stage", "h.txt")], "0"); await ev("document.getElementById('commit-message').focus()"); await key("Enter", "Enter", 13, { modifiers: CTRL });
  check("Ctrl+Enter waits as well", await wait(`${names(STAGED)}===''&&document.querySelector('.commit-list .commit-subject').textContent==='With h'`) && git(repo, "show", "--format=", "--name-only") === "h.txt", git(repo, "show", "--format=%s", "--name-only"));
  await idle();
  for (const path of ["i.txt", "j.txt", "k.txt"]) write(repo, path, "1\n");
  await wait(row(UNSTAGED, "Stage", "i.txt")); await ev(`${row(UNSTAGED, "Stage", "i.txt")}.focus()`);
  for (const autoRepeat of [false, true, true, true]) await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", autoRepeat });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await idle();
  check("Enter that is held stages one file", await ev(`return ${names(STAGED)}`) === "i.txt", await listed(STAGED));
  check("no error is left", !await has(".repository-error"), await alerted());
}

/** The mouse on the buttons of the lists, whose files move under it; then a Git that says nothing any more. */
async function presses() {
  const paths = ["a", "b", "c", "d", "e", "f", "g"].map((name) => `${name}.txt`);
  const repo = create("project", Object.fromEntries(paths.map((path) => [path, "1\n"])));
  for (const path of paths) write(repo, path, "2\n");
  await openRepository(repo);
  await mouse(row(UNSTAGED, "Stage", "a.txt"), { count: 2 }); await idle();
  check("a double click on the button of a file stages this one alone", await ev(`return ${names(STAGED)}`) === "a.txt", await listed(STAGED));
  await mouse(row(UNSTAGED, "Stage", "b.txt"), { count: 2, apart: 350 }); await idle();
  check("two clicks there stage two files", await ev(`return ${names(STAGED)}`) === "a.txt b.txt c.txt", await listed(STAGED));
  for (const path of ["d.txt", "e.txt"]) await mouse(`document.querySelector("[aria-label='View diff for ${path}']")`, { modifiers: CTRL });
  await mouse(button(UNSTAGED, "Stage 2 files"), { count: 2 }); await idle();
  check("a double click on the button of the files selected takes no other", await ev(`return ${names(STAGED)}`) === "a.txt b.txt c.txt d.txt e.txt", await listed(STAGED));

  const config = join(repo, ".git/config"), before = readFileSync(config);
  appendFileSync(config, "[bad\n"); await sleep(500);
  await clicks([row(UNSTAGED, "Stage", "f.txt")], "0");
  check("when Git can no longer read anything, the lists are as before, with its error", await wait(`/bad config/.test(document.querySelector('.status-column [role=alert]')?.innerText)&&${names(UNSTAGED)}==='f.txt g.txt'&&${names(STAGED)}==='a.txt b.txt c.txt d.txt e.txt'`, 10000), `${await listed(STAGED)} / ${await listed(UNSTAGED)} / ${await alerted()}`);
  writeFileSync(config, before); await idle();
  await clicks([row(UNSTAGED, "Stage", "f.txt")], "0"); await idle();
  check("and it goes on once it can", state(repo).endsWith("M  f.txt, M g.txt") && !await alerted(), `${state(repo)} / ${await alerted()}`);
}

/** What is disabled, and what the page says that it does. */
const LOOK = "[...document.querySelectorAll('.repository-view :disabled')].length+' '+[...document.querySelectorAll('.activity .running')].filter((e)=>getComputedStyle(e).opacity>0).map((e)=>e.innerText).join()+' '+document.getElementById('commit-button').innerText";
const NEW_BRANCH = button(".branches-group", "New branch…");

async function waiting() {
  const repo = create("project", { "a.txt": "1\n", "b.txt": "1\n" });
  const change = async (path) => { write(repo, path, `${Date.now()}\n`); await clickOn(row(UNSTAGED, "Stage", path)); await wait(row(STAGED, "Unstage", path)); await idle(); };
  await openRepository(repo);

  await change("a.txt"); await type("commit-message", "Short"); await wait(`!${COMMIT}.disabled`);
  await follow(LOOK); await clicks([COMMIT], "0");
  check("a commit is made", await wait("document.querySelector('.commit-list .commit-subject').textContent==='Short'"));
  const frames = await film();
  check("nothing shows of it for a second", frames.every(({ value, at }) => value === frames[0].value || at > 950 || /^\d+ {2}Commit/.test(value)), JSON.stringify(frames));

  hook(repo, "sleep 3");
  await change("b.txt"); await type("commit-message", "Long"); await wait(`!${COMMIT}.disabled`);
  await clicks([COMMIT], "0"); await sleep(300);
  check("nor of a longer one at first", await ev(`return !${COMMIT}.disabled&&!${NEW_BRANCH}.disabled&&getComputedStyle(document.querySelector('.activity .running')).opacity==='0'`));
  check("then the page says it, and still disables nothing", await wait(`getComputedStyle(document.querySelector('.activity .running')).opacity==='1'&&!${COMMIT}.disabled&&!${NEW_BRANCH}.disabled`, 1500), await ev(`return ${LOOK}`));
  check("then it does", await wait(`${COMMIT}.disabled&&${COMMIT}.innerText==='Committing…'&&${NEW_BRANCH}.disabled`, 2500), await ev(`return ${LOOK}`));
  await type("commit-message", "The next one");
  await wait("document.querySelector('.commit-list .commit-subject').textContent==='Long'");
  check("the message of the next one can be typed meanwhile", await ev("return document.getElementById('commit-message').value") === "The next one");

  hook(repo, "sleep 1");
  await change("a.txt"); await type("commit-message", "Twice"); await wait(`!${COMMIT}.disabled`);
  await clicks([COMMIT, COMMIT], "0");
  check("a second click on it shows that it runs", await ev(`return ${COMMIT}.disabled`));
  await wait("document.querySelector('.commit-list .commit-subject').textContent==='Twice'"); await sleep(700);
  check("and is no second commit", git(repo, "log", "-3", "--format=%s") === "Twice\nLong\nShort" && !await alerted(), `${git(repo, "log", "-3", "--format=%s")} ${await alerted()}`);

  await change("b.txt"); await type("commit-message", "Before a branch"); await wait(`!${COMMIT}.disabled`);
  await clicks([COMMIT, NEW_BRANCH], "0");
  check("a click on something else waits for it", await ev(`return ${NEW_BRANCH}.disabled&&!document.querySelector('${DIALOG}')`));
  check("then is made", await wait(`document.querySelector('${DIALOG} #branch-name')`) && last(repo).startsWith("Before a branch"), last(repo));
  await escape();

  hook(repo, "sleep 1; echo refused by the hook >&2; exit 1");
  await change("a.txt"); await type("commit-message", "Refused"); await wait(`!${COMMIT}.disabled`);
  await clicks([COMMIT, NEW_BRANCH], "0");
  check("not when what it waited for fails: the error comes first", await wait("/refused by the hook/.test(document.querySelector('.commit-composer [role=alert]')?.innerText)") && (await sleep(700), !await has(DIALOG)) && last(repo).startsWith("Before a branch"), await alerted());
  check("the page is free again", await ev(`return !${NEW_BRANCH}.disabled&&!${COMMIT}.disabled&&document.getElementById('commit-message').value==='Refused'`));

  hook(repo, "sleep 1");
  await ev("document.querySelector('.amend-option input').click()"); await type("commit-message", "Amended"); await clicks([COMMIT], "0"); await type("commit-message", "After the amend");
  await wait("document.querySelector('.commit-list .commit-subject').textContent==='Amended'"); await sleep(1500); await idle();
  check("the page is free after each of them", await ev(`return !${NEW_BRANCH}.disabled&&!document.querySelector('.amend-option input').checked`));
  await openRepository(repo);
  check("what is typed while a commit is amended is kept, for the next one", await ev("return document.getElementById('commit-message').value") === "After the amend" && last(repo) === "Amended < Twice", `${last(repo)} / ${await ev("return document.getElementById('commit-message').value")}`);
}

/** What a menu or a shortcut asks for while something runs. */
async function turns() {
  const { repo, push } = withRemote({ "a.txt": "1\n" });
  git(repo, "branch", "topic"); git(repo, "push", "-q", "-u", "origin", "topic");
  push("On main", { "b.txt": "1\n" }); push("On topic", { "c.txt": "1\n" }, "topic"); git(repo, "fetch", "-q");
  write(repo, "a.txt", "2\n"); git(repo, "add", "."); hook(repo, "sleep 1.5"); hook(repo, "sleep 1.5", "post-checkout");
  await openRepository(repo);
  const checkout = async (name) => { await openMenu(branch(name)); return clicks([entry("Checkout branch")], `${NEW_BRANCH}.disabled`); };

  await type("commit-message", "Mine"); await wait(`!${COMMIT}.disabled`); await clicks([COMMIT], "0");
  check("what a menu asks for waits, and the page shows why", await checkout("topic") && running("commit_repository") && !running("checkout_branch"));
  check("then it is done", await said("Switched to topic") && git(repo, "branch", "--show-current") === "topic" && git(repo, "log", "-1", "--format=%s", "main") === "Mine", `${await text(".activity")} / ${await alerted()}`);

  await idle(); await checkout("main"); await said("Switched to main"); await idle();
  const shown = await checkout("topic"); await key("u", "KeyU", 85, { modifiers: CTRL });
  check("so does what a shortcut asks for", !shown && running("checkout_branch") && !running("pull_branch") && await ev(`return ${NEW_BRANCH}.disabled`));
  check("which is then done on the new branch", await said("Pulled origin/topic into topic") && last(repo) === "On topic < On main" && git(repo, "log", "-1", "--format=%s", "main") === "Mine", `${await text(".activity")} / ${last(repo)} / ${await alerted()}`);
}

async function dialogs() {
  const repo = create("project", { "a.txt": "1\n" });
  git(repo, "branch", "taken"); git(repo, "tag", "v1");
  await openRepository(repo);
  const OPEN = `!!document.querySelector('${DIALOG}')`, subject = "document.querySelector('.commit-list .commit-subject')";

  await click(NEW_BRANCH); await wait("document.getElementById('branch-name')"); await type("branch-name", "topic");
  check("the dialog of a branch goes at the click", await clicks([button(DIALOG, "Create")], OPEN) === false && git(repo, "branch", "--show-current") === "main");
  check("and the branch is there", await said("Created topic and switched to it") && git(repo, "branch", "--show-current") === "topic", await text(".activity"));
  await click(NEW_BRANCH); await wait("document.getElementById('branch-name')"); await type("branch-name", "taken");
  await clicks([button(DIALOG, "Create")], OPEN);
  check("it comes back with the error and what was typed", await wait(`document.querySelector('${DIALOG} [role=alert]')`) && await ev("return document.getElementById('branch-name').value") === "taken" && await focusOn("branch-name"), await alerted());
  await escape();
  // The answer of Git comes just as the page has shown that it runs, a while after the click: what that disabled still is.
  await ev(`const real=window.fetch,opener=${NEW_BRANCH};window.fetch=async(url,options)=>{const answer=await real(url,options);if(!/create_branch$/.test(String(url)))return answer;
    const body=await answer.text();window.fetch=real;if(!opener.disabled)await new Promise((go)=>new MutationObserver(go).observe(opener,{attributes:true}));
    return {headers:answer.headers,json:async()=>JSON.parse(body)}}`);
  await clickOn(NEW_BRANCH); await wait("document.getElementById('branch-name')"); await type("branch-name", "second"); await clicks([button(DIALOG, "Create")], OPEN);
  check("the focus comes back to the button, even when it ends as it was to show", await said("Created second and switched to it") && await wait(`document.activeElement===${NEW_BRANCH}`, 3000), await ev("return document.activeElement.outerHTML.slice(0,120)"));

  await chooseOn(subject, "New tag…"); await wait("document.getElementById('tag-name')"); await type("tag-name", "v1"); await type("tag-message", "Why");
  check("so does that of a tag", await clicks([button(DIALOG, "Create")], OPEN) === false);
  check("with its message", await wait(`document.querySelector('${DIALOG} [role=alert]')`) && await ev("return document.getElementById('tag-name').value+' '+document.getElementById('tag-message').value") === "v1 Why", await alerted());
  await type("tag-name", "v2"); await clicks([button(DIALOG, "Create")], OPEN);
  check("the tag is made once corrected", await said("Created the tag v2") && git(repo, "tag", "-l", "--format=%(contents:subject)", "v2") === "Why" && !await has(DIALOG), await text(".activity"));

  await click("document.getElementById('remote-add')"); await wait("document.getElementById('remote-name')"); await type("remote-name", "a b"); await type("remote-url", "https://example.invalid/x.git");
  check("so does that of a remote", await clicks([button(DIALOG, "Add")], OPEN) === false);
  check("with its URL", await wait(`document.querySelector('${DIALOG} [role=alert]')`) && await ev("return document.getElementById('remote-name').value+' '+document.getElementById('remote-url').value") === "a b https://example.invalid/x.git", await alerted());
  await type("remote-name", "origin"); await clicks([button(DIALOG, "Add")], OPEN);
  check("the remote is there once corrected", await wait(`${branch("origin")}`) && git(repo, "remote", "get-url", "origin") === "https://example.invalid/x.git" && !await has(DIALOG), await alerted());
}

await main(fileURLToPath(import.meta.url), { staging, presses, waiting, turns, dialogs });
