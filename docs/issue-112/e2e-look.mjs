// Issue #112, Windows E2E: what the look of the original app brings to the dialogs, the menus, the lists and the messages, on a
// real Tauri executable and real Git repositories (harness of GM-112). What they do is in the scripts of their issues.
// Usage: node docs/issue-112/e2e-look.mjs <exe> <out-dir> [menus|dialogs|lists|clone|messages]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, branch, button, box, cdp, check, choose, click, clickOn, closed, commit, content, create, env, escape, ev, flat, focusOn, gainFocus, git, head, id, key, listed, main, openMenu, openRepository, said, shot, sleep, STAGED, text, type, wait, withRemote, work, write } from "../gm112/harness.mjs";

const NOTICE = "document.querySelector('.activity span')", MENU = "document.querySelector('.context-menu [role=menu]')";
const size = (width, height, deviceScaleFactor = 1) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
/** The entries of the open menu; those with an icon have a star. */
const entries = () => ev(`return [...${MENU}.querySelectorAll('button')].map((entry)=>(entry.querySelector('.icon')?'*':'')+entry.textContent).join(', ')`);
const drawn = `getComputedStyle(${NOTICE}).clipPath==='none'&&getComputedStyle(${NOTICE}).opacity==='1'`, over = `${NOTICE}.matches('.visually-hidden')`;
/** All of the notification is in the window, over the bottom bar, with its whole text. */
const whole = `(()=>{const box=${NOTICE},{left,top,right,bottom}=box.getBoundingClientRect();return left>=0&&top>=0&&right<=innerWidth&&bottom<=document.querySelector('.bottom-bar').getBoundingClientRect().top&&box.scrollWidth<=box.clientWidth&&box.scrollHeight<=box.clientHeight})()`;

async function menusGroup() {
  const { repo, push } = withRemote({ "f.txt": "1\n" });
  git(repo, "branch", "topic"); push("Theirs", { "theirs.txt": "1\n" }, "theirs"); git(repo, "fetch", "-q");
  const base = head(repo); commit(repo, "Next", { "f.txt": "2\n" });
  await openRepository(repo);
  await openMenu(`document.querySelector('#history-commit-${base} button')`);
  const ofCommit = await entries();
  check("the entries for a commit have the icons of the original app", ofCommit === "*Checkout commit, *New branch from here…, *New tag…, Interactive rebase…, *Revert, Cherry-pick, *Reset to it…, *Copy hash", ofCommit);
  check("they are aligned, with an icon or not", await ev(`const lefts=[...${MENU}.querySelectorAll('button')].map((entry)=>{const range=document.createRange();range.selectNodeContents(entry.lastChild);return Math.round(range.getBoundingClientRect().left)});return new Set(lefts).size`) === 1);
  await shot("menu"); await key("Escape", "Escape", 27); await closed();
  await openMenu(branch("topic")); const ofBranch = await entries(); await key("Escape", "Escape", 27); await closed();
  check("so do those for a branch", ofBranch === "*Checkout branch, *New branch from here…, Merge into current, Rebase current onto it, *Rename…, Set upstream…, *Delete, *Copy branch name", ofBranch);
}

async function dialogsGroup() {
  const { repo } = withRemote({ "f.txt": "1\n" });
  git(repo, "branch", "topic"); commit(repo, "Next", { "f.txt": "2\n" });
  await openRepository(repo);
  await size(800, 560);
  const named = () => ev(`const dialog=document.querySelector('${DIALOG}'),by=(name)=>document.getElementById(dialog.getAttribute(name));return [dialog.querySelectorAll('.dialog-header > .icon, .dialog-header > * > .icon').length,by('aria-labelledby')?.tagName,!!by('aria-describedby')?.innerText.trim(),dialog.scrollWidth<=dialog.clientWidth,dialog.getBoundingClientRect().height<=innerHeight].join()`);
  const last = `document.querySelector('#history-commit-${head(repo)} button')`;
  for (const [on, action, title] of [[branch("topic"), "Rename…", "Rename"], [branch("topic"), "Set upstream…", "Upstream"], [last, "New tag…", "Tag"], [last, "Reset to it…", "Reset"], [branch("origin/main"), "Delete remote branch…", "Delete"]]) {
    await openMenu(on); await choose(action);
    await wait(`document.querySelector('${DIALOG} h2')&&!/Reading/.test(document.querySelector('${DIALOG}').innerText)`);
    const found = await named();
    check(`${title}: an icon, a title and an explanation that a reader reads, in a small window`, found === "1,H2,true,true,true", `${found} ${await text(`${DIALOG} h2`)}`);
    if (title === "Delete") {
      const red = await ev(`const probe=document.createElement('i');probe.style.color='var(--error)';document.body.append(probe);const red=getComputedStyle(probe).color;probe.remove();return getComputedStyle([...document.querySelectorAll('${DIALOG} footer button')].at(-1)).backgroundColor===red`);
      check("what deletes is red, and the focus is on Cancel", red && await focusOn("branch-cancel"));
      await shot("delete-branch");
    }
    await escape();
  }
  await cdp("Emulation.clearDeviceMetricsOverride");
}

/** The drop-down lists are drawn as the menus are: the keyboard does as in those. */
async function listsGroup() {
  await openRepository(create("project", { "f.txt": "1\n" }));
  await clickOn("document.getElementById('open-settings')"); await wait("document.getElementById('theme-mode')");
  const select = "document.getElementById('theme-mode')", open = `${select}.matches(':open')`, value = () => ev(`return ${select}.value`);
  await ev(`${select}.focus()`); const before = await value();
  await key("ArrowDown", "ArrowDown", 40);
  check("an arrow opens a list, and changes nothing yet", await wait(open, 3000) && await value() === before);
  await shot("list");
  await key("ArrowDown", "ArrowDown", 40); await key("Escape", "Escape", 27);
  check("Escape closes the list alone", await wait(`!${open}`, 3000) && await ev(`return !!document.querySelector('.settings-dialog[open]')`) && await value() === before && await focusOn("theme-mode"));
  await key("Enter", "Enter", 13, { text: "\r" }); await wait(open, 3000); await key("End", "End", 35); await key("Enter", "Enter", 13, { text: "\r" });
  check("Enter opens it, then chooses", await wait(`!${open}&&${select}.value===${select}.options[${select}.options.length-1].value`, 3000), await value());
  await escape();
  check("the next Escape closes the settings, which keep nothing", await focusOn("open-settings") && !existsSync(join(env.GITMIRO_DATA_DIR, "settings.json")));
}

async function cloneGroup() {
  const { repo, bare } = withRemote({ "f.txt": "1\n" }), FILE = join(env.GITMIRO_DATA_DIR, "settings.json"), CLONE = button("#clone-dialog footer", "Clone");
  const stored = () => existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")).clone_default_directory : undefined;
  await openRepository(repo);
  /** Opens the dialog as the quick actions do, on a tab of its own, and gives the folder that it proposes. */
  const ask = async () => { await clickOn("document.querySelector('.bottom-bar-page button:last-child')"); await clickOn("[...document.querySelectorAll('.quick-actions li')].find((entry)=>/Clone/.test(entry.textContent))"); await wait("document.getElementById('clone-source')"); return ev("return document.getElementById('clone-parent').value"); };
  const into = async (folder) => {
    await type("clone-source", bare); await type("clone-parent", work); await type("clone-folder", folder);
    await click(CLONE); return await closed() && content(join(work, folder), "f.txt") === "1\n";
  };
  check("no folder is proposed at first, and the first field has the focus", await ask() === "" && await focusOn("clone-source"));
  await shot("clone");
  check("a folder is not kept unless it is asked", await into("first") && !stored(), String(stored()));
  check("so it is not proposed", await ask() === "");
  await type("clone-source", `${bare}-missing`); await type("clone-parent", work); await click(box("Save as default")); await click(CLONE);
  check("nor when nothing could be cloned there", await wait("document.getElementById('clone-error')") && !stored(), String(stored()));
  check("with « Save as default » it is kept, once the clone is there", await ev(`return ${box("Save as default")}.checked`) && await into("second") && stored() === work, String(stored()));
  check("and proposed the next time, without the box", await ask() === work && !await ev(`return ${box("Save as default")}.checked`));
  await escape();
}

async function messagesGroup() {
  const long = `feat/${"a-name-that-goes-on-".repeat(5)}end`;
  const repo = create("project", { "f.txt": "1\n" }); git(repo, "branch", "topic"); git(repo, "branch", long);
  await openRepository(repo);
  const switchTo = async (name) => { await openMenu(branch(name)); await choose("Checkout branch"); };
  await switchTo("topic");
  check("an operation that ends says so over the page", await said("Switched to topic") && await wait(drawn, 1500) && await ev(`return ${whole}`));
  check("without taking a click nor the focus", await ev(`const {left,top,width,height}=${NOTICE}.getBoundingClientRect();return !document.elementFromPoint(left+width/2,top+height/2).closest('.activity')&&!document.activeElement.closest('.activity')`));
  await ev(`${NOTICE}.getAnimations({subtree:true}).forEach((one)=>one.pause())`); await shot("done"); await ev(`${NOTICE}.getAnimations({subtree:true}).forEach((one)=>one.play())`);
  check("then it goes, and the words stay for who hears them", await wait(over, 4000) && await said("Switched to topic"));

  const copy = async () => { await openMenu("document.querySelector('.commit-list li button')"); await choose("Copy hash"); return await wait(`/copied to clipboard$/.test(${NOTICE}.innerText)&&${drawn}`, 3000); };
  check("the same words twice show twice", await copy() && await wait(over, 8000) && await copy());

  await clickOn("document.querySelector('.tab-new')"); await wait("document.querySelector('.welcome-panel')");
  await wait(`!${NOTICE}?.innerText`); await clickOn("document.querySelector('.tab-bar [role=tab]')"); await wait("document.querySelector('.commit-list')");
  check("a message that was not over shows again when its tab does", await wait(`/copied/.test(${NOTICE}.innerText)&&${drawn}`, 3000) && await wait(over, 8000));
  await clickOn("document.querySelector('.tab-new')"); await wait(`!${NOTICE}?.innerText`); await clickOn("document.querySelector('.tab-bar [role=tab]')"); await wait(`/copied/.test(${NOTICE}.innerText)`);
  check("one that was does not", await ev(`return ${over}`));

  write(repo, "f.txt", "2\n"); await gainFocus(); await click(button("[aria-label='Unstaged changes']", "Stage all"));
  check("what the page shows by itself, as a file that is staged, is only for who hears it", await said("Staged f.txt") && await ev(`return ${over}`) && await listed(STAGED) === "Modified f.txt");

  write(repo, ".git/hooks/pre-commit", "#!/bin/sh\nsleep 3\n");
  await type("commit-message", "Slow"); await click(button(".commit-composer", "Commit"));
  const running = await ev(`const {animationDelay,animationName}=getComputedStyle(${NOTICE});return [${NOTICE}.innerText,animationName,animationDelay].join()`);
  check("what runs shows after a moment, not at once", running === "Committing…,appear,0.3s", running);
  check("then until it ends", await wait(drawn, 1500) && (await sleep(1200), await ev(`return ${drawn}&&${whole}`)) && await said("Committing…"));
  await shot("running");
  check("its end is seen in the history, and said", await wait(`/^Committed [0-9a-f]{7} on topic$/.test(${NOTICE}.innerText)&&${over}`, 15000), await text(".activity"));

  await size(400, 280, 2); await sleep(200); await switchTo(long);
  check("in a small window a long message is read whole, and stays longer", await said(`Switched to ${long}`) && await wait(drawn, 1500) && await ev(`return ${whole}&&parseFloat(getComputedStyle(${NOTICE}).animationDuration)>5`), flat(await ev(`return JSON.stringify(${NOTICE}.getBoundingClientRect())`)));
  await ev(`${NOTICE}.getAnimations({subtree:true}).forEach((one)=>one.pause())`); await shot("small"); await cdp("Emulation.clearDeviceMetricsOverride");
}

await main(fileURLToPath(import.meta.url), { menus: menusGroup, dialogs: dialogsGroup, lists: listsGroup, clone: cloneGroup, messages: messagesGroup });
