// Issue #114, Windows E2E: how the diff and the blame of a file are used now that they have the look of the original app, on
// a real Tauri executable and a real Git repository (harness of GM-112). Clicks and keys are events inside the page.
// Usage: node docs/issue-114/e2e-diff-look.mjs <exe> <out-dir> [diff|blame]
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, UP_TO_DATE, button, cdp, check, choose, clickOn, closed, commit, content, create, escape, ev, flat, has, head, key, listed, main, menu, openMenu, openRepository, said, shot, sleep, text, wait, write } from "../gm112/harness.mjs";

const named = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
const changedLine = (label) => `[...document.querySelectorAll('.diff-line input')].find((e)=>e.getAttribute('aria-label').startsWith(${JSON.stringify(label)}))`;
const loaded = (path) => wait(`${UP_TO_DATE}&&document.querySelector('.file-diff-heading h2')?.textContent===${JSON.stringify(path)}&&document.querySelector('.diff-hunk')`);
const heading = async () => flat(await text(".file-diff-heading"));
const holdsFocus = (expression) => wait(`document.activeElement===${expression}`, 3000);
const tab = () => key("Tab", "Tab", 9);
/** Whether the sign that selects a line shows. */
const signed = (label) => ev(`return getComputedStyle(${changedLine(label)},'::before').content!=='none'`);
async function pointAt(expression) {
  const at = await ev(`const r=${expression}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
}

async function diff() {
  const before = ["package shop", "", "val name = \"a customer\"", "val count = 1", ...Array.from({ length: 20 }, (_, index) => `// ${index}`), "end"];
  const after = [...before.slice(0, 2), "val name = \"the customer\"", "val count = 1", "val added = true", ...before.slice(4)];
  const repo = create("project", { "src/shop/Order.kt": `${before.join("\n")}\n`, "gone.txt": "gone\n" });
  write(repo, "src/shop/Order.kt", `${after.join("\n")}\n`); write(repo, "new.txt", "new\n");
  await openRepository(repo);
  await clickOn(named("View diff for src/shop/Order.kt")); await loaded("src/shop/Order.kt");

  const parts = "['#diff-back','h2','.diff-count-added','.diff-count-removed','.diff-choice','.diff-choice + .diff-choice','#diff-stage-file'].map((e)=>document.querySelector('.file-diff-heading '+e).getBoundingClientRect())";
  check("in the window that GitMiro opens with, how to show the diff and the file to stage are on a line of their own", await ev(`const [back,,,,...tools]=${parts};return tools.every((e,index)=>e.top>=back.bottom&&(!index||(e.left>=tools[index-1].right&&e.top<tools[0].bottom)))`));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  check("in a larger one, a single line: back, the file, what it gains and loses, how to show it, the file to stage", await ev(`const parts=${parts};return parts.every((e,index)=>!index||(e.left>=parts[index-1].right&&e.top<parts[0].bottom))`) && /\+2 -1/.test(await heading()), await heading());
  await cdp("Emulation.clearDeviceMetricsOverride");
  check("the name of the file stands out from its folders", await ev("const h=document.querySelector('.file-diff-heading h2'),s=h.querySelector('small');return s.textContent==='src/shop/'&&getComputedStyle(s).color!==getComputedStyle(h).color"));
  const marked = await ev("return [...document.querySelectorAll('.syntax-changed')].map((e)=>e.textContent).join()");
  check("in a line that changed, only the words that did are marked", marked === "a,the", marked);
  check("a hunk has its two buttons in its heading: discard, then stage", await ev(`return ${named("Discard hunk 1 of 1")}.getBoundingClientRect().right<=${named("Stage hunk 1 of 1")}.getBoundingClientRect().left`));

  // The sign of a line, with the mouse, then with the keyboard.
  await pointAt("document.querySelector('.file-diff-heading h2')");
  check("the sign that selects a line is not there by itself, nor is the bar of the selection", !await signed("Added line 5") && !await ev("return document.querySelector('.diff-toolbar').checkVisibility()"));
  await pointAt(`${changedLine("Added line 5")}.parentElement.querySelector('.diff-text')`);
  check("it shows on the line that is pointed at, and there only", await signed("Added line 5") && !await signed("Added line 3"));
  await pointAt("document.querySelector('.file-diff-heading h2')");
  await ev(`${named("Stage hunk 1 of 1")}.focus()`); await tab();
  check("and on the line that has the focus", await holdsFocus(changedLine("Removed line 3")) && await signed("Removed line 3") && !await signed("Added line 5"));
  await shot("sign-focus");
  await key(" ", "Space", 32);
  check("a line selected keeps it, and brings the bar", await wait("document.querySelector('.diff-toolbar').checkVisibility()") && /Stage selected lines \(1\)/.test(await text(".diff-toolbar")) && await signed("Removed line 3"));
  await clickOn(button(".diff-toolbar", "Clear selection"));
  check("the bar goes with the selection", await wait("!document.querySelector('.diff-toolbar').checkVisibility()"));

  // The menu of a line.
  await openMenu(changedLine("Added line 5"));
  check("a line is discarded from its menu too", await menu() === "Discard line", await menu());
  await choose("Discard line");
  check("what is lost is confirmed first", await wait("/^Discard 1 line/.test(document.querySelector('dialog[open] #discard-title')?.innerText)"), await text("dialog[open]"));
  await escape(); await closed();
  check("Escape gives the focus back to the line", content(repo, "src/shop/Order.kt") === `${after.join("\n")}\n` && await holdsFocus(changedLine("Added line 5")));
  await openMenu(changedLine("Added line 5")); await choose("Discard line"); await clickOn(button("dialog[open] footer", "Discard")); await closed();
  check("then this line alone goes", await said("Discarded 1 line of src/shop/Order.kt") && content(repo, "src/shop/Order.kt") === `${after.filter((line) => line !== "val added = true").join("\n")}\n`);

  // The whole file.
  await loaded("src/shop/Order.kt"); await clickOn("document.getElementById('diff-stage-file')");
  check("the whole file is staged from its header, and its diff follows", await said("Staged src/shop/Order.kt") && await listed(STAGED) === "Modified src/shop/Order.kt" && await wait("/^Unstage file$/.test(document.getElementById('diff-stage-file')?.textContent)") && await holdsFocus("document.getElementById('diff-stage-file')"), await heading());
  await loaded("src/shop/Order.kt");
  await ev(`${changedLine("Added line 3")}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))`); await sleep(300);
  check("a staged line has nothing to discard: no menu opens on it", !await has("[role=menu]"));
  await key("Enter", "Enter", 13, { text: "\r" });
  check("the same button, which kept the focus, takes it back", await said("Unstaged src/shop/Order.kt") && await listed(STAGED) === "" && await wait("/^Stage file$/.test(document.getElementById('diff-stage-file')?.textContent)") && await holdsFocus("document.getElementById('diff-stage-file')"), await heading());
  await clickOn(named("View diff for new.txt")); await loaded("new.txt");
  check("a new file is staged whole: its only hunk has no button", !await has(".diff-hunk-action") && await ev("return document.getElementById('diff-stage-file').textContent") === "Stage file");
}

async function blame() {
  const repo = create("project", { "a.txt": "one\ntwo\nthree\n" });
  const base = head(repo), later = commit(repo, "Later", { "a.txt": "one\ntwo\nTHREE\nfour\n" });
  write(repo, "a.txt", "one\ntwo\nTHREE\nfour\nfive\n");
  await openRepository(repo);
  await openMenu(named("View diff for a.txt")); await choose("Blame file"); await wait("document.querySelector('.blame-block')");
  const said_ = await ev("return [...document.querySelectorAll('.blame-view .diff-line')].map((e)=>e.querySelector('.blame-commit').innerText.replace(/\\s+/g,' ').trim())");
  check("every line says who changed it, and in what", said_.join() === "GM-112 Base,GM-112 Base,GM-112 Later,GM-112 Later,Uncommitted change", said_.join());
  await ev("document.getElementById('blame-close').focus()");
  await tab(); const first = await ev("return document.activeElement.dataset.commit"); await tab(); const second = await ev("return document.activeElement.dataset.commit");
  check("the keyboard goes from a commit to the next, not from line to line", first === base && second === later, `${first} ${second}`);
  await shot("blame");
  await clickOn("document.querySelectorAll('.blame-view .diff-line')[1].querySelector('.blame-commit')");
  check("a click on any of its lines leads to the commit", await wait(`document.activeElement===document.querySelector('#history-commit-${base} button')`), await ev("return document.activeElement.outerHTML.slice(0,200)"));
  check("the bar that is left says of what", flat(await text(".blame-bar")) === "Minimized file blame a.txt Show Close blame", flat(await text(".blame-bar")));
}

await main(fileURLToPath(import.meta.url), { diff, blame });
