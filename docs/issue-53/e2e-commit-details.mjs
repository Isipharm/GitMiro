// Issue #53, Windows E2E: the details of a commit in place of the local changes, on a real Tauri executable and real Git
// repositories (harness of GM-112). The clipboard is the user's: only the text given to it is checked.
// Usage: node docs/issue-53/e2e-commit-details.mjs <exe> <out-dir> [details|limits]
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { button, cdp, check, click, closed, commit, create, env, ev, git, has, key, main, openRepository, press, run, shot, sleep, text, type, wait, work, write } from "../gm112/harness.mjs";

const flat = (value) => value.replace(/\s+/g, " ").trim();
const row = (id) => `document.querySelector('#history-commit-${id} button')`;
const file = (path) => `document.querySelector('[aria-label="View diff for ${path}"]')`;
const panel = () => text("[aria-label='Commit details']").then(flat);
const center = () => text(".history-panel").then(flat);
const focused = (expression) => wait(`document.activeElement===${expression}`, 3000);
const escape = () => key("Escape", "Escape", 27);
async function select(id) { await click(row(id)); if (!await wait("document.querySelector('.commit-details h2')")) throw Error(`no details: ${await panel()}`); }
async function openFile(path) { await click(file(path)); await wait("document.querySelector('.file-diff-view')&&!/Loading diff/.test(document.querySelector('.file-diff-view').innerText)"); }

async function detailsGroup() {
  const repo = create("project", { "src/old name.txt": "1\n2\n3\n4\n5\n6\n7\n8\n", "kept.txt": "kept\n", "gone.txt": "gone\n", "image.bin": Buffer.from("a\0b") });
  const first = git(repo, "rev-parse", "HEAD");
  git(repo, "branch", "side");
  mkdirSync(join(repo, "src/renamed"), { recursive: true });
  renameSync(join(repo, "src/old name.txt"), join(repo, "src/renamed/new name.txt"));
  rmSync(join(repo, "gone.txt"));
  const changes = commit(repo, `Rework the files\n\n<b>Not HTML</b>\n\n${"A long line of the body, wrapped by the panel. ".repeat(4)}\n${"- item\n".repeat(20)}`, {
    "src/renamed/new name.txt": "1\n2\n3\n4\n5\n6\n7\neight\n", "kept.txt": "kept\nand more\n", "[1].txt": "new\n",
    "image.bin": Buffer.from("a\0c"), "large.txt": "0123456789abcdef\n".repeat(40000),
  });
  git(repo, "switch", "-q", "side"); commit(repo, "Side work", { "side.txt": "side\n" });
  git(repo, "switch", "-q", "main"); git(repo, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
  const merge = git(repo, "rev-parse", "HEAD");
  write(repo, "kept.txt", "kept\nlocal one\nand more\nlocal two\n"); write(repo, "side.txt", "staged\n"); git(repo, "add", "side.txt");
  await openRepository(repo);
  check("the local changes show until a commit is selected", await has("#commit-message") && !await has("#commit-back"));

  // A real click beside the subject, on the author line: the whole row selects the commit.
  const at = await ev(`const r=document.querySelector('#history-commit-${changes} .commit-meta').getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  await wait("document.querySelector('.commit-details h2')");
  const shown = await panel();
  check("a click anywhere on its row shows the commit in place of the local changes",
    shown.includes(changes.slice(0, 7)) && shown.includes("Rework the files") && !await has("#commit-message"), shown.slice(0, 160));
  check("author, mail, date and the body as plain text", /GM-112 <gm112@example\.invalid>/.test(shown) && shown.includes("<b>Not HTML</b>")
    && shown.includes(await ev(`return new Date(${JSON.stringify(git(repo, "log", "-1", "--format=%aI", changes))}).toLocaleString()`)));
  const listed = await ev("return [...document.querySelectorAll('[aria-label=\"Files changed\"] li')].map((li)=>li.innerText.replace(/\\s+/g,' ').trim())");
  check("the changed files, by path, with their state", JSON.stringify(listed.map((line) => line.toLowerCase()))
    === JSON.stringify(["added [1].txt", "removed gone.txt", "modified image.bin", "modified kept.txt", "added large.txt", "renamed src/renamed/new name.txt"]), listed.join(" | "));
  const heading = flat(await text("[aria-label='Files changed'] h2"));
  check("their number and the lines added and removed", heading === "Files changed 6 +40003 −2", heading);
  await shot("commit-details");

  check("the page may write to the clipboard", await ev("return isSecureContext&&typeof navigator.clipboard.writeText==='function'"));
  await ev("window.copied=[];navigator.clipboard.writeText=async(value)=>{window.copied.push(value)}");
  await click(button(".commit-details", "Copy hash"));
  check("Copy hash gives the full hash and says so", await wait("/Copied/.test(document.querySelector('.commit-hash').innerText)") && await ev("return window.copied.join()") === changes);
  await ev("navigator.clipboard.writeText=async()=>{throw Error('denied')}");
  await click(button(".commit-details", "Copy hash"));
  check("a copy that fails is said", await wait("/Could not copy: Error: denied/.test(document.querySelector('.commit-hash').innerText)"));

  await openFile("src/renamed/new name.txt");
  const renamed = await center();
  check("a renamed file: its former path and only the edited lines", renamed.includes("renamed from src/old name.txt") && renamed.includes("eight")
    && await ev("return document.querySelectorAll('.diff-added').length+' '+document.querySelectorAll('.diff-removed').length") === "1 1");
  check("the diff is read-only", !await has(".diff-line input") && !await has(".diff-toolbar") && !await has(".diff-hunk-action"));
  check("the file being read is marked in the list", await ev(`return ${file("src/renamed/new name.txt")}.getAttribute('aria-pressed')`) === "true");
  await shot("commit-file-diff");
  await openFile("image.bin");
  check("a binary file: a message, not an error", /Binary file preview is not available/.test(await center()) && !await has(".history-panel [role=alert]"));
  await openFile("large.txt");
  check("a diff over the limit: a message, not an error", /exceeds the 512 KiB preview limit/.test(await center()) && !await has(".history-panel [role=alert]"));
  await openFile("gone.txt");
  check("a removed file shows its lines", await ev("return document.querySelectorAll('.diff-removed').length") === 1);

  await escape();
  check("Escape closes the diff: history, details and focus on the file", await focused(file("gone.txt")) && await has(".commit-list") && await has("#commit-back"));
  await escape();
  check("Escape again: the local changes, focus on the commit's row", await focused(row(changes)) && await has("#commit-message") && !await has("#commit-back"));

  await select(merge);
  check("a merge: its changes against its first parent", (await panel()).includes(`first parent, ${changes.slice(0, 7)}`) && /Files changed 1 \+1 −0 Added side\.txt/i.test(await panel()), (await panel()).slice(-120));
  await select(first);
  check("the first commit: every file added", /Files changed 4 \+10 −0/.test(await panel()) && !/modified|removed/i.test(await panel()));
  await click(button(".tag-group", "New tag"));
  await wait("document.querySelector('dialog[open]')");
  check("a new tag still starts from the selected commit", (await text("dialog[open]")).includes(first));
  await click(button("dialog[open]", "Cancel")); await closed();
  await openFile("kept.txt");
  await press("commit-back");
  check("Back to local changes, in one click from a diff", await focused(row(first)) && await has("#commit-message") && await has(".commit-list"));

  // The diff of local changes shares its view: its lines can still be staged.
  await click("document.querySelector('#diff-unstaged-107-101-112-116-46-116-120-116')");
  await wait("document.querySelectorAll('.diff-line input').length===2");
  await click("document.querySelector('.diff-line input')");
  await click(button(".diff-toolbar", "Stage selected lines (1)"));
  check("a local diff keeps its line actions", await wait("/Staged 1 line of kept.txt/.test(document.querySelector('.activity').innerText)")
    && git(repo, "show", ":kept.txt") === "kept\nlocal one\nand more", git(repo, "show", ":kept.txt"));
  await escape();
  check("Escape closes it too", await wait("document.querySelector('.commit-list')"));

  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  await select(changes);
  await shot("commit-details-narrow");
  check("narrow window: nothing out of it", await ev("return document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#commit-back').getBoundingClientRect().bottom<=innerHeight"));

  // A hook refuses a commit after the user went on to read another one.
  await press("commit-back");
  write(repo, ".git/hooks/pre-commit", "#!/bin/sh\nsleep 1\necho refused by the hook >&2\nexit 1\n");
  await type("commit-message", "Refused");
  await click(button(".commit-composer", "Commit staged changes"));
  await select(changes);
  check("a commit that fails meanwhile is said beside the details", await wait("/refused by the hook/.test(document.querySelector('.repository-error')?.innerText)") && await has("#commit-back"));
}

/** A history longer than a page, whose first commit adds `count` files. */
function importHistory(name, commits, count) {
  const repo = join(work, name);
  mkdirSync(repo); git(repo, "init", "-q");
  const step = (index, message, body) => `commit refs/heads/main\ncommitter GM-112 <gm112@example.invalid> ${1700000000 + index * 60} +0000\ndata ${message.length}\n${message}\n${body}`;
  const files = Array.from({ length: count }, (_, index) => `M 100644 inline a/folder/with/some/depth/file-${index}.txt\ndata 2\nx\n`).join("");
  execFileSync("git", ["-C", repo, "fast-import", "--quiet"], { env, input: step(0, "Many files", files) + step(1, "None left", "deleteall\n")
    + Array.from({ length: commits }, (_, index) => step(index + 2, `Commit ${index}`, `M 100644 inline counter.txt\ndata ${String(index).length}\n${index}\n`)).join("") });
  git(repo, "reset", "-q", "--hard");
  return repo;
}

async function limitsGroup() {
  const repo = importHistory("long", 700, 9000);
  const ids = git(repo, "log", "--format=%H").split("\n");
  git(repo, "tag", "oldest", ids.at(-1));
  await openRepository(repo);
  await click(button(".tag-group", "oldest"));
  await click(button("dialog[open]", "Show commit in history")); await closed();
  await wait("document.querySelector('.commit-details h2')");
  await click(button(".tag-group", "New tag"));
  await wait("document.querySelector('dialog[open]')");
  check("a commit out of the loaded history: its details, and a new tag starts from it", (await panel()).includes("Many files")
    && !await has(`#history-commit-${ids.at(-1)}`) && await ev("return document.querySelector('dialog[open] input[spellcheck=false]').value") === ids.at(-1));
  await click(button("dialog[open]", "Cancel")); await closed();

  const list = "document.querySelector('.commit-history')";
  await select(ids[1]);
  await ev(`${list}.scrollTop=${list}.scrollHeight`);
  await wait(`document.getElementById('history-commit-${ids[600]}')`);
  await sleep(300);
  check("older commits load without pulling the list back to the selected one", await ev(`return ${list}.scrollTop`) > 5000, String(await ev(`return ${list}.scrollTop`)));
  await select(ids[400]);
  await openFile("counter.txt");
  await escape();
  await wait(list);
  check("after a diff the history comes back on the selected commit", await wait(`(()=>{const r=document.getElementById('history-commit-${ids[400]}').getBoundingClientRect(),l=${list}.getBoundingClientRect();return r.top>=l.top-1&&r.bottom<=l.bottom+1})()`, 3000));

  const started = Date.now();
  await select(ids.at(-1));
  await wait("document.querySelector('.commit-file')");
  const elapsed = Date.now() - started;
  const many = await panel();
  const shown = await ev("return document.querySelectorAll('.commit-file').length");
  check("a commit with too many files: the first ones, and it says so", /the list may be incomplete/.test(many) && shown > 1000 && shown < 9000 && !/\+\d/.test(many), `${shown} files in ${elapsed} ms`);
  await openFile("a/folder/with/some/depth/file-0.txt");
  check("a file of it still opens", /Commit [0-9a-f]{7}/.test(await center()) && await ev("return document.querySelectorAll('.diff-added').length") === 1);

  // A commit is selected when a conflict has to be resolved: its resolver replaces it.
  const conflict = create("conflict", { "a.txt": "base\n" });
  git(conflict, "switch", "-q", "-c", "topic"); commit(conflict, "Topic", { "a.txt": "topic\n" });
  git(conflict, "switch", "-q", "main"); const ours = commit(conflict, "Main", { "a.txt": "main\n" });
  run(conflict, ["merge", "topic"]);
  await openRepository(conflict);
  await select(ours);
  await openFile("a.txt");
  await click("[...document.querySelectorAll('.operation-banner button')].find((b)=>/resolve/i.test(b.getAttribute('aria-label')??b.innerText))");
  check("Resolve leaves the commit for the conflict", await wait("document.querySelector('.conflict-view')") && !await has("#commit-back") && await has("[aria-label='Repository status']"));
}

await main(fileURLToPath(import.meta.url), { details: detailsGroup, limits: limitsGroup });
