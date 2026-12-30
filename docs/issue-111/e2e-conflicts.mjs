// Issue #111, Windows E2E: a conflict resolved with the boxes of its two sides, then the result edited by hand; and a file
// that one side deleted. Real Tauri executable, real Git repositories (harness of GM-112). The other screens of the issue
// are in `docs/gm111/e2e-operations.mjs`: the banner, the files in conflict, the steps of a rebase, the small windows.
// Usage: node docs/issue-111/e2e-conflicts.mjs <exe> <out-dir> [sides|deleted]
import { fileURLToPath } from "node:url";
import { DIALOG, button, check, click, commit, content, create, ev, flat, focusOn, git, has, id, key, main, openRepository, press, run, shot, sleep, state, text, wait } from "../gm112/harness.mjs";

const BASE = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
const lines = (second, sixth) => BASE.replace("two\n", second).replace("six\n", sixth);
const OURS = lines("two of ours\nand one more\n", "six of ours\n"), THEIRS = lines("two of theirs\n", "six of theirs\n");
const RESULT = "document.querySelector('.conflict-edit')";
const box = (name) => `document.querySelector(${JSON.stringify(`[aria-label^="${name}"]`)})`;
const result = () => ev(`return ${RESULT}?.value??null`);
/** What the page says of a box: `true`, `false` or, when only a part is kept, `some`. */
const boxes = (...names) => ev(`return [${names.map(box)}].map((box)=>box.indeterminate?'some':box.checked).join(' ')`);
const space = () => key(" ", "Space", 32, { text: " " });
const open = async () => { await press("operation-resolve"); await wait("document.querySelector('.conflict-view')"); };

async function sides() {
  const repo = create("sides", { "a.txt": BASE, "b.txt": BASE });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Theirs", { "a.txt": THEIRS, "b.txt": THEIRS });
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", { "a.txt": OURS, "b.txt": OURS });
  run(repo, ["merge", "topic"]);
  await openRepository(repo);
  await open(); await wait("document.querySelector('.conflict-blocks')");
  check("nothing is kept yet: the result says what is left, and cannot be written", await ev(`return !${RESULT}&&document.querySelectorAll('.conflict-undecided').length===2&&${id("conflict-apply")}.disabled`)
    && /^2 of 2 conflicts left$/.test(await text(".conflict-state")), flat(await text(".conflict-result")));

  // With the keyboard alone, from the title that the focus is on.
  await focusOn("conflict-blocks-title");
  for (let presses = 0; presses < 12 && !await ev(`return document.activeElement===${box("Keep the current side of every conflict")}`); presses++) await key("Tab", "Tab", 9);
  await space();
  check("Tab, then Space on the box of a side keep that side in every conflict", await wait(RESULT) && await result() === OURS
    && await boxes("Keep the current side of every", "Keep the current side of conflict 1", "Keep current line 2 of conflict 1", "Keep the incoming side of every") === "true true true false"
    && await text(".conflict-state") === "Resolved", JSON.stringify(await result()));

  await click(box("Keep incoming line 1 of conflict 1")); await click(box("Keep current line 2 of conflict 1"));
  check("a line of each side: the current one first, and the boxes above say that only a part is kept", await wait(`${RESULT}.value===${JSON.stringify(lines("two of ours\ntwo of theirs\n", "six of ours\n"))}`, 5000)
    && await boxes("Keep the current side of every", "Keep the current side of conflict 1", "Keep the incoming side of conflict 1") === "some some true", JSON.stringify(await result()));
  await shot("one-line-of-each-side");

  await ev(`const e=${RESULT};e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,e.value.replace('six of ours','six, by hand'));e.dispatchEvent(new Event('input',{bubbles:true}))`);
  await wait("/Edited by hand/.test(document.querySelector('.conflict-result').innerText)");
  const typed = await result();
  await click(box("Keep the incoming side of conflict 2"));
  check("once the result is edited by hand, the boxes leave it alone and the page says why", await wait("/no longer change it/.test(document.querySelector('.conflict-locked')?.innerText??'')", 5000)
    && await result() === typed && typed.includes("six, by hand"), flat(await text(".conflict-locked")));
  await shot("edited-by-hand");
  await click(button(".conflict-result", "Discard edits"));
  check("Discard edits: the result is again what the boxes keep, and the focus stays in it", await wait(`${RESULT}?.value===${JSON.stringify(lines("two of ours\ntwo of theirs\n", "six of ours\n"))}`, 5000)
    && await ev(`return !document.querySelector('.conflict-locked')&&document.activeElement===${RESULT}`), JSON.stringify(await result()));

  await click(box("Keep the incoming side of conflict 2")); await click(box("Keep the current side of conflict 2"));
  await press("conflict-apply"); await click(button(DIALOG, "Write and stage"));
  const expected = lines("two of ours\ntwo of theirs\n", "six of theirs\n");
  check("Mark as resolved, then Write and stage: the file has the lines kept, and Git counts one conflict less", await wait("document.querySelectorAll('.conflicted-files .conflict-resolved').length===1")
    && content(repo, "a.txt") === expected && git(repo, "show", ":a.txt") === expected.trim() && state(repo) === "M  a.txt,UU b.txt", `${state(repo)} ${JSON.stringify(content(repo, "a.txt"))}`);
  await key("Escape", "Escape", 27);
  check("Escape goes back to the files in conflict", await wait("document.querySelector('.attention-card')&&!document.querySelector('.conflict-view')", 5000), flat(await text(".attention-card")));
}

async function deleted() {
  const repo = create("deleted", { "kept.txt": "base\n", "dropped.txt": "base\n", "button.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); git(repo, "rm", "-q", "kept.txt", "button.txt"); commit(repo, "Theirs", { "dropped.txt": "theirs\n" });
  git(repo, "switch", "-q", "main"); git(repo, "rm", "-q", "dropped.txt"); commit(repo, "Ours", { "kept.txt": "ours\n", "button.txt": "ours\n" });
  run(repo, ["merge", "topic"]);
  const before = state(repo);
  await openRepository(repo);
  const row = (path) => `[...document.querySelectorAll('.attention-card li, .conflicted-files li')].find((li)=>li.textContent.includes('${path}')).querySelector('.commit-target-button')`;
  const asked = () => wait(`document.querySelector('${DIALOG} h2')?.innerText==='File deleted on one side'`);

  await click(row("kept.txt"));
  check("a file that one side deleted asks at once what becomes of it, with the names of both sides", await asked()
    && /“kept\.txt” was deleted in topic, but modified in main\./.test(flat(await text(DIALOG))) && await ev("return document.activeElement.textContent") === "Cancel", flat(await text(DIALOG)));
  await shot("deleted-file");
  await key("Escape", "Escape", 27);
  check("Escape changes nothing, and leaves the two versions to look at", await wait(`!document.querySelector('${DIALOG}')&&/File is deleted on this side/.test(document.querySelector('.conflict-preview')?.innerText??'')`, 5000)
    && state(repo) === before, state(repo));
  await click("document.getElementById('diff-back')"); await click(row("button.txt")); await asked(); await key("Escape", "Escape", 27);
  await click(button(".conflict-side-current", "Keep current"));
  check("the button of a side keeps it at once", await wait("/^Conflict of button.txt resolved with the current side and staged/.test(document.querySelector('.activity').innerText)", 5000) && content(repo, "button.txt") === "ours\n"
    && !/button\.txt/.test(git(repo, "ls-files", "-u")) && !await has(DIALOG), state(repo));
  await click(row("kept.txt")); await asked();
  await click(button(DIALOG, "Keep modified file"));
  check("Keep modified file: the file stays as it was changed, and its conflict is resolved", await wait(`!document.querySelector('${DIALOG}')&&![...document.querySelectorAll('.attention-card li, .conflicted-files li:not(.conflict-resolved)')].some((li)=>li.textContent.includes('kept.txt'))`)
    && content(repo, "kept.txt") === "ours\n" && !/kept\.txt/.test(git(repo, "ls-files", "-u")), state(repo));

  if (!await ev(`return !!document.querySelector('${DIALOG}')`)) await click(row("dropped.txt"));
  await asked(); await sleep(200);
  check("the other way round, the names change places", /“dropped\.txt” was deleted in main, but modified in topic\./.test(flat(await text(DIALOG))), flat(await text(DIALOG)));
  await click(button(DIALOG, "Delete file"));
  check("Delete file: the file is gone from the index and from the folder", await wait(`!document.querySelector('${DIALOG}')&&/No conflict|no conflict|Every conflict|resolved/i.test(document.querySelector('.operation-banner').innerText+document.querySelector('.repository-layout').innerText)`)
    && await wait("!document.getElementById('operation-continue').disabled") && content(repo, "dropped.txt") === null && git(repo, "ls-files", "-s", "--", "dropped.txt") === "", state(repo));
}

await main(fileURLToPath(import.meta.url), { sides, deleted });
