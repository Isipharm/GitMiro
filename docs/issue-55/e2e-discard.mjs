// Issue #55, Windows E2E: discard the changes of files, hunks and lines, and delete a file, each after a confirmation, on a
// real Tauri executable and real Git repositories (harness of GM-112). The clicks are real mouse events inside the page.
// Usage: node docs/issue-55/e2e-discard.mjs <exe> <out-dir> [files|lines|operations]
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, button, cdp, check, choose, clickOn as click, closed, commit, content, create, escape, ev, flat, gainFocus, git, has, key, main, menu, openMenu, openMore, openRepository, run, said, shot, state, text, wait, write } from "../gm112/harness.mjs";

const CTRL = 2;
const row = (list, path) => `[...document.querySelectorAll(${JSON.stringify(`${list} li`)})].find((li)=>li.querySelector('code').textContent===${JSON.stringify(path)})`;
const file = (list, path) => `${row(list, path)}.querySelector('.status-file')`;
const listed = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>li.querySelector('code').textContent).join()`);
/** All the files of a list are discarded from the "…" of its heading, those selected from the menu of one of them. */
const ALL = "Discard all changes…";
const discardAll = async (list) => { await openMore(list); await choose(ALL); };
/** An unstaged file is discarded or deleted from the menu of its row. */
const DISCARD = "Discard file changes…", DELETE = "Delete file…";
const fromRow = async (path, label) => { await openMenu(file(UNSTAGED, path)); await choose(label); };
const rowOffers = async (path) => { await openMenu(file(UNSTAGED, path)); const found = await menu(); await escape(); return found; };
const onRow = (path) => focusOn(`View diff for ${path}`);
/** What this "…" says of it: nothing when no file can be discarded. */
const offered = async (list) => {
  if (!await has(`${list} [aria-label="More actions"]`)) return "";
  await openMore(list); const found = (await menu()).match(/Discard.*/)?.[0] ?? "";
  await escape(); return found;
};
const named = (label) => `document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)})`;
const asked = () => wait("document.querySelector('dialog[open] #discard-title')");
const dialog = async () => { await asked(); return flat(await text("dialog[open]")); };
const confirm = async (verb = "Discard") => { await click(button("dialog[open] footer", verb)); await closed(); };
const focused = () => ev("const e=document.activeElement;return e?.getAttribute('aria-label')??e?.textContent");
const focusOn = (label) => wait(`(document.activeElement?.getAttribute('aria-label')??document.activeElement?.textContent)===${JSON.stringify(label)}`, 3000);
const shows = (path) => wait(`document.querySelector('.file-diff-heading h2')?.textContent===${JSON.stringify(path)}&&document.querySelector('.diff-line, .conflict-blocks')`);
/** A mouse click inside the page, on the left of a row, where its state is written. */
async function mouse(expression, modifiers = 0) {
  const at = await ev(`const e=${expression};e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.left+30,y:r.top+r.height/2}`);
  for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, modifiers });
}

async function filesGroup() {
  const names = ["a.txt", "b.txt", "both.txt", "gone.txt", "s.txt", "t.txt"];
  const repo = create("project", { ...Object.fromEntries(names.map((name) => [name, `${name}\n`])), ".gitignore": "*.log\n" });
  for (const name of names) write(repo, name, "changed\n");
  rmSync(join(repo, "gone.txt"));
  write(repo, "folder/new é.txt", "new\n"); write(repo, "staged new.txt", "new\n"); write(repo, "kept.log", "log\n");
  git(repo, "add", "s.txt", "t.txt", "both.txt", "staged new.txt"); write(repo, "both.txt", "changed twice\n");
  const before = state(repo);
  await openRepository(repo);

  await click(file(UNSTAGED, "a.txt")); await shows("a.txt");
  await fromRow("a.txt", DISCARD);
  check("one file: the dialog says what is lost, and opens on Cancel", await dialog() === "Discard unstaged changes? The files go back to what is staged, or to the last commit when nothing is. Staged changes stay. 1 file. This cannot be undone. Reverted a.txt Cancel Discard" && await focused() === "Cancel", await dialog());
  await escape();
  check("Escape changes nothing and gives the focus back", state(repo) === before && content(repo, "a.txt") === "changed\n" && await onRow("a.txt"), await focused());
  await fromRow("a.txt", DISCARD); await asked(); await click(button("dialog[open]", "Cancel")); await closed();
  check("so does Cancel", state(repo) === before && await onRow("a.txt"), await focused());
  await fromRow("a.txt", DISCARD); await asked(); await confirm();
  check("confirmed, the file is back to its version and its diff closes", await said("Discarded the changes of a.txt") && content(repo, "a.txt") === "a.txt\n" && await has(".commit-list") && await listed(UNSTAGED) === "b.txt,both.txt,folder/new é.txt,gone.txt", await listed(UNSTAGED));

  await click(file(UNSTAGED, "both.txt")); await shows("both.txt");
  await fromRow("both.txt", DISCARD); await asked(); await confirm();
  check("a file with staged changes goes back to them, and its diff shows them", await said("Discarded the changes of both.txt") && content(repo, "both.txt") === "changed\n" && await wait("/Staged changes/.test(document.querySelector('.file-diff-heading')?.innerText)") && git(repo, "show", ":both.txt") === "changed");

  await click(file(UNSTAGED, "b.txt")); await shows("b.txt");
  await fromRow("b.txt", DELETE);
  check("a file can be deleted: the dialog says what Git keeps", await dialog() === "Delete this file? Its unstaged changes are lost. Git keeps its staged or committed version. 1 file. This cannot be undone. Deleted b.txt Cancel Delete", await dialog());
  await confirm("Delete");
  check("confirmed, it leaves the folder and shows as removed", await said("Deleted b.txt") && content(repo, "b.txt") === null && / D b\.txt/.test(state(repo)) && await wait(`/^removed/i.test(${row(UNSTAGED, "b.txt")}?.innerText)`), state(repo));
  const removed = await rowOffers("b.txt");
  check("a removed file can come back, and not be deleted again", removed.includes(DISCARD) && !removed.includes(DELETE), removed);

  await click(file(UNSTAGED, "folder/new é.txt")); await shows("folder/new é.txt");
  const fresh = await rowOffers("folder/new é.txt");
  check("a new file has nothing to go back to: it can only be deleted", fresh.includes(DELETE) && !fresh.includes("Discard") && !await has(".diff-hunk-header [aria-label^='Discard']"), fresh);
  await fromRow("folder/new é.txt", DELETE);
  check("and the dialog says that nothing keeps it", /It is not in Git: nothing else keeps its content\./.test(await dialog()), await dialog());
  await escape();
  await escape(); // back to the history

  const top = () => ev(`return ${row(UNSTAGED, "b.txt")}.getBoundingClientRect().top`), still = await top();
  await mouse(row(UNSTAGED, "b.txt"), CTRL); await mouse(row(UNSTAGED, "folder/new é.txt"), CTRL);
  check("the rows do not move when several are selected", await top() === still && / Stage 2 files$/.test((await text(`${UNSTAGED} .status-heading`)).replace(/\s+/g, " ").trim()));
  await openMenu(row(UNSTAGED, "b.txt")); await choose("Discard 2 files…");
  check("several files: the dialog lists what happens to each", await dialog() === "Discard unstaged changes? The files go back to what is staged, or to the last commit when nothing is. Staged changes stay. New files are deleted; ignored files stay. 2 files. This cannot be undone. Restored b.txt Deleted folder/new é.txt Cancel Discard", await dialog());
  await shot("discard-files");
  await confirm();
  check("these files are discarded and no other", await said("Discarded the changes of 2 files") && content(repo, "b.txt") === "b.txt\n" && !existsSync(join(repo, "folder")) && await listed(UNSTAGED) === "gone.txt" && await listed(STAGED) === "both.txt,s.txt,staged new.txt,t.txt", `${await listed(UNSTAGED)} / ${await listed(STAGED)}`);

  await mouse(row(STAGED, "s.txt"), CTRL); await mouse(row(STAGED, "t.txt"), CTRL); write(repo, "t.txt", "not staged\n");
  await openMenu(row(STAGED, "t.txt")); await choose("Discard 2 files…");
  check("staged: the dialog warns about the unstaged changes too", await dialog() === "Discard staged changes? The files go back to the last commit. Their unstaged changes are lost too. 2 files. This cannot be undone. Reverted s.txt Reverted t.txt Cancel Discard", await dialog());
  await confirm();
  check("they go back to the last commit", await said("Discarded the changes of 2 files") && content(repo, "s.txt") === "s.txt\n" && content(repo, "t.txt") === "t.txt\n" && await listed(STAGED) === "both.txt,staged new.txt", await listed(STAGED));

  await discardAll(UNSTAGED); await asked(); await confirm();
  check("all unstaged: the staged changes stay", await said("Discarded the changes of gone.txt") && content(repo, "gone.txt") === "gone.txt\n" && await listed(UNSTAGED) === "" && await listed(STAGED) === "both.txt,staged new.txt" && content(repo, "both.txt") === "changed\n");
  check("nothing left to discard there", await offered(UNSTAGED) === "" && await offered(STAGED) === ALL, await offered(UNSTAGED));
  await discardAll(STAGED); await asked(); await confirm();
  check("all staged: the folder is clean, ignored files stay", await said("Discarded the changes of 2 files") && state(repo) === "" && content(repo, "both.txt") === "both.txt\n" && content(repo, "staged new.txt") === null && content(repo, "kept.log") === "log\n", state(repo));

  // The folder changes in a terminal between the list and the confirmation.
  write(repo, "a.txt", "changed\n"); write(repo, "b.txt", "changed\n");
  await openRepository(repo);
  await discardAll(UNSTAGED); await asked();
  rmSync(join(repo, "a.txt")); write(repo, "a.txt/inside.txt", "precious\n"); write(repo, "later.txt", "written since\n");
  await confirm();
  check("what took the place of a file is kept, the other files are discarded, and the page says so", await wait("/a\\.txt.*a folder has taken its place/s.test(document.querySelector('.status-column [role=alert]')?.innerText)") && content(repo, "a.txt/inside.txt") === "precious\n" && content(repo, "b.txt") === "b.txt\n", await text(".status-column [role=alert]"));
  check("a file written since is kept, and the lists are read again", content(repo, "later.txt") === "written since\n" && await wait(`${row(UNSTAGED, "later.txt")}`) && !await ev(`return !!${row(UNSTAGED, "b.txt")}`), await listed(UNSTAGED));
}

async function linesGroup() {
  const lines = (first, last) => `${first}\n${Array.from({ length: 20 }, (_, number) => `line ${number + 1}`).join("\n")}\n${last}\n`;
  const repo = create("lines", { "a.txt": lines("first", "last"), "b.txt": lines("first", "last") });
  write(repo, "a.txt", lines("one\ntwo", "end")); write(repo, "b.txt", lines("staged", "last")); git(repo, "add", "b.txt");
  await openRepository(repo);
  await click(file(STAGED, "b.txt")); await shows("b.txt");
  check("a staged diff only unstages its lines", !await has(".diff-hunk-header [aria-label^='Discard']") && !await ev(`return !!${button(".diff-toolbar", "Discard…")}`));

  await click(file(UNSTAGED, "a.txt")); await shows("a.txt");
  await click(named("Discard hunk 2 of 2"));
  check("a hunk: the dialog counts what is removed and what comes back", await dialog() === "Discard hunk 2? In the working folder: 1 added line removed, 1 removed line put back. What is staged stays. This cannot be undone. a.txt Cancel Discard" && await focused() === "Cancel", await dialog());
  await escape();
  check("Escape changes nothing and gives the focus back", content(repo, "a.txt") === lines("one\ntwo", "end") && await focusOn("Discard hunk 2 of 2"), await focused());
  await click(named("Discard hunk 2 of 2")); await asked(); await confirm();
  check("confirmed, this hunk alone is undone", await said("Discarded hunk 2 of a.txt") && content(repo, "a.txt") === lines("one\ntwo", "last") && await wait("document.querySelectorAll('.diff-hunk').length===1"));

  await ev("[...document.querySelectorAll('.diff-line')].find((line)=>/two$/.test(line.innerText.trim())).querySelector('input').click()");
  await shot("discard-lines");
  await click(button(".diff-toolbar", "Discard…"));
  check("one line", await dialog() === "Discard 1 line? In the working folder: 1 added line removed. What is staged stays. This cannot be undone. a.txt Cancel Discard", await dialog());
  await confirm();
  check("only this line is undone", await said("Discarded 1 line of a.txt") && content(repo, "a.txt") === lines("one", "last"), JSON.stringify(content(repo, "a.txt")?.slice(0, 20)));

  await click(named("Discard hunk 1 of 1")); await asked();
  write(repo, "a.txt", lines("one", "written since")); // the file moves on under the dialog
  await confirm();
  check("a file changed since is left alone, with Reload diff", await wait("document.querySelector('.file-diff-error button')") && content(repo, "a.txt") === lines("one", "written since"), await text(".file-diff-error"));
  await click(button(".file-diff-error", "Reload diff"));
  await wait("document.querySelectorAll('.diff-hunk').length===2");
  await click(named("Discard hunk 1 of 2")); await asked();
  write(repo, "a.txt", lines("first", "last")); // undone in an editor, then back to the window
  await gainFocus();
  await wait("document.querySelector('.commit-list')");
  await confirm();
  check("a change undone since is not discarded in silence", await wait("/no longer in this change list/.test(document.querySelector('.status-column [role=alert]')?.innerText)"), await text(".status-column [role=alert]"));

  write(repo, "a.txt", lines("one", "end"));
  await gainFocus();
  await click(file(UNSTAGED, "a.txt")); await shows("a.txt");
  for (const hunk of [2, 1]) { await click(named(`Discard hunk ${hunk} of ${hunk}`)); await asked(); await confirm(); await said(`Discarded hunk ${hunk} of a.txt`); }
  check("after its last hunk the file leaves the list and its diff closes", content(repo, "a.txt") === lines("first", "last") && await wait("document.querySelector('.commit-list')") && await listed(UNSTAGED) === "" && await listed(STAGED) === "b.txt", await listed(UNSTAGED));
}

async function operationsGroup() {
  const repo = create("merge", { "conflict.txt": "base\n", "local.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic", { "conflict.txt": "theirs\n", "merged.txt": "merged\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Ours", { "conflict.txt": "ours\n" });
  run(repo, ["merge", "topic"]);
  write(repo, "local.txt", "changed\n");
  const off = (expression) => ev(`const b=${expression};return b.disabled&&b.title`);
  await openRepository(repo);
  const WHY = "Finish or abort the merge before discarding changes", local = await rowOffers("local.txt");
  await click(file(UNSTAGED, "local.txt")); await shows("local.txt"); // in the place of the lists, during a merge
  const reasons = await Promise.all([named("Discard hunk 1 of 1"), button(".diff-toolbar", "Discard…")].map(off));
  check("during a merge every discard is off, and says why", reasons.every((reason) => reason === WHY) && [DISCARD, DELETE].every((label) => local.includes(`${label} (${WHY})`)), `${reasons.join(" | ")} / ${local}`);
  await click("document.getElementById('diff-back')");
  const all = [await offered(STAGED), await offered(UNSTAGED)];
  check("those of a whole list too", all.every((entry) => entry === `${ALL} (${WHY})`), all.join(" | "));
  await shot("discard-merge");
  git(repo, "checkout", "-q", "--", "local.txt"); git(repo, "merge", "--abort");

  git(repo, "switch", "-q", "topic"); run(repo, ["rebase", "main"]);
  write(repo, "local.txt", "changed\n");
  await openRepository(repo);
  check("during a rebase too", await offered(UNSTAGED) === `${ALL} (Finish or abort the rebase before discarding changes)`, await offered(UNSTAGED));
  git(repo, "checkout", "-q", "--", "local.txt"); git(repo, "rebase", "--abort");

  // Conflicts without an operation, as a stash that does not apply leaves them.
  write(repo, "conflict.txt", "stashed\n"); git(repo, "stash", "-q"); commit(repo, "Move on", { "conflict.txt": "moved on\n" });
  run(repo, ["stash", "pop"]);
  write(repo, "local.txt", "changed\n");
  const conflict = () => git(repo, "ls-files", "--unmerged") + content(repo, "conflict.txt");
  const before = conflict();
  await openRepository(repo);
  await discardAll(UNSTAGED);
  check("conflicts left by a stash do not block, and are not in the list", / 1 file\. .* Reverted local\.txt Cancel/.test(await dialog()), await dialog());
  await confirm();
  check("the conflict stays as it was", await said("Discarded the changes of local.txt") && content(repo, "local.txt") === "base\n" && conflict() === before && await listed(UNSTAGED) === "conflict.txt");
  await click(file(UNSTAGED, "conflict.txt")); await shows("conflict.txt");
  const conflicted = await rowOffers("conflict.txt");
  check("a conflict has its own actions: no discard on it", conflicted.includes("Stage resolution") && !/Discard|Delete/.test(conflicted) && await offered(UNSTAGED) === "", conflicted);

  // A submodule and a repository inside the folder.
  const library = create("library", { "lib.txt": "one\n" });
  const outer = create("outer", { "a.txt": "a\n" });
  git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "sub"); git(outer, "commit", "-qm", "Submodule");
  commit(join(outer, "sub"), "Two", { "lib.txt": "two\n" }); git(outer, "add", "sub");
  write(outer, "a.txt", "changed\n"); git(outer, "add", "a.txt");
  mkdirSync(join(outer, "nested")); git(join(outer, "nested"), "init", "-q"); write(outer, "nested/n.txt", "n\n");
  await openRepository(outer);
  check("a nested repository alone: nothing to discard", await listed(UNSTAGED) === "nested/" && await offered(UNSTAGED) === "", await listed(UNSTAGED));
  await discardAll(STAGED);
  check("a submodule is only unstaged, and the dialog says so", /The folders of submodules do not change\. 2 files\. This cannot be undone\. Reverted a\.txt Unstaged sub Cancel/.test(await dialog()), await dialog());
  const inside = git(join(outer, "sub"), "rev-parse", "HEAD");
  await confirm();
  check("its folder keeps its commit and its files", await said("Discarded the changes of 2 files") && git(join(outer, "sub"), "rev-parse", "HEAD") === inside && content(outer, "sub/lib.txt") === "two\n" && content(outer, "a.txt") === "a\n" && await listed(STAGED) === "" && content(outer, "nested/n.txt") === "n\n", await listed(UNSTAGED));
  check("the submodule, now unstaged, is not discardable either", await listed(UNSTAGED) === "nested/,sub" && await offered(UNSTAGED) === "", await listed(UNSTAGED));

  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  write(outer, "a.txt", "changed\n");
  await openRepository(outer);
  await click(file(UNSTAGED, "a.txt")); await shows("a.txt");
  await shot("discard-narrow");
  check("narrow window: nothing out of it", await ev("return document.documentElement.scrollWidth<=innerWidth"));
  await fromRow("a.txt", DISCARD); await asked();
  await key("Tab", "Tab", 9);
  const next = await focused();
  await key("Enter", "Enter", 13, { text: "\r" }); await closed();
  check("with the keyboard: Discard is after Cancel, Enter presses it", next === "Discard" && await said("Discarded the changes of a.txt") && content(outer, "a.txt") === "a\n", next);
}

await main(fileURLToPath(import.meta.url), { files: filesGroup, lines: linesGroup, operations: operationsGroup });
