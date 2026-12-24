// Issue #77, Windows E2E: a file opened while the window gets the focus back, on a real Tauri executable and a real Git
// repository (harness of GM-112). The page's own focus listener is called, as Tauri does: the desktop keeps its focus.
// Usage: node docs/issue-77/e2e-conflict-focus.mjs <exe> <out-dir>
import { fileURLToPath } from "node:url";
import { button, cdp, check, click, commit, create, ev, git, ipc, main, openRepository, run, shot, sleep, text, wait, write } from "../gm112/harness.mjs";

const file = (path) => `document.querySelector(${JSON.stringify(`[aria-label="View diff for ${path}"]`)})`;
const RESOLVER = "document.querySelector('.conflict-blocks')";
const answered = async (name, from) => { for (let i = 0; i < 200 && !ipc.slice(from).some((call) => call.name === name && call.end); i++) await sleep(50); };
/** The window gets the focus: the page reads the status, then the open diff. */
async function focusWindow() {
  const from = ipc.length;
  await ev("const id=window.focusListener,event={event:'tauri://focus',id:0,payload:null},tauri=window.__TAURI_INTERNALS__;if(tauri.runCallback)tauri.runCallback(id,event);else window['_'+id](event)");
  await answered("refresh_repository_status", from);
  await answered("get_file_diff", from);
  await sleep(500);
}
/** Opens a file whose diff is only answered once the window got the focus back, after `change`. */
async function openDuringFocus(path, change = () => {}) {
  await ev(`const real=window.fetch;let held=false;const released=new Promise((resolve)=>window.release=resolve);
    window.fetch=async(url,...rest)=>{const answer=await real(url,...rest);if(!held&&String(url).endsWith('/get_file_diff')){held=window.holding=true;await released}return answer}`);
  await click(file(path));
  await wait("window.holding");
  change();
  await focusWindow();
  await ev("window.release();window.holding=false");
  await sleep(500);
}

async function conflict() {
  const repo = create("merge", { "conflict.txt": "base\n", "local.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", { "conflict.txt": "theirs\n" });
  git(repo, "switch", "-q", "main"); write(repo, "conflict.txt", "ours\n");
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(()=>{const real=window.fetch;window.fetch=(url,options)=>{if(/event(%7C|\\|)listen$/.test(String(url))){const {event,handler}=JSON.parse(options.body);if(event==='tauri://focus')window.focusListener=handler}return real(url,options)}})()" });
  await openRepository(repo);

  await click(file("conflict.txt"));
  await wait("document.querySelector('.diff-line')");
  commit(repo, "Ours", { "conflict.txt": "ours\n" }); run(repo, ["merge", "topic"]);
  await focusWindow();
  check("an open diff that became a conflict outside the application shows its blocks", await wait(RESOLVER, 3000));

  await click("document.querySelector('#diff-back')");
  await openDuringFocus("conflict.txt");
  check("a conflict opened while the window gets the focus shows its blocks", await wait(RESOLVER, 3000), (await text(".conflict-view")).replace(/\s+/g, " ").slice(0, 120));
  await shot("conflict-opened-with-focus");

  if (await ev(`return !${RESOLVER}`)) { await click("document.querySelector('#diff-back')"); await click(file("conflict.txt")); await wait(RESOLVER); }
  await click(button(".conflict-block-actions", "Current"));
  const chosen = await text(".conflict-blocks");
  await ev(`${RESOLVER}.dataset.kept="yes"`);
  await focusWindow();
  check("a resolver already open is left alone, with its choices", await ev(`return ${RESOLVER}?.dataset.kept`) === "yes" && await text(".conflict-blocks") === chosen);

  await click("document.querySelector('#diff-back')");
  write(repo, "local.txt", "first\n");
  await focusWindow();
  await openDuringFocus("local.txt", () => write(repo, "local.txt", "second\n"));
  const diff = await text(".file-diff-view");
  check("a file without conflict shows its diff as it is now", /second/.test(diff) && !/first|Loading/.test(diff), diff.replace(/\s+/g, " ").slice(0, 160));
}
await main(fileURLToPath(import.meta.url), { conflict });
