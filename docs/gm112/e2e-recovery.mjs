// GM-112 Windows E2E: the recovery scenarios the GM-111 driver (docs/gm111/e2e-operations.mjs) does not cover, on a real
// Tauri Release executable and real Git repositories. HEAD moved in a terminal, restart in the middle of a conflict, both
// rebase backends, sequences, refusals, partial results, a real timeout, and what US5.1 does during an operation.
// Every refusal is checked against a full snapshot of the Git state (harness.mjs, `snapshot`).
// Usage: node docs/gm112/e2e-recovery.mjs <release-exe> <out-dir> [head|commits|forged|forged-sequences|owners|late|answers|merge|rebase|rebase-stops|sequences|states|keyboard|timeout|sync]
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGitServer } from "./git-server.mjs";
import * as h from "./harness.mjs";
import { act, actions, banner, button, cdp, changed, check, click, closed, commit, create, enabled, escape, ev, git, gitPath, has, head, id, ipc, openDialog,
  openRepository, press, refocus, run, shot, sleep, snapshot, text, type, wait, work, write } from "./harness.mjs";

const flat = (value) => value.replace(/\s+/g, " ").trim();
const dialog = () => text(".operation-dialog").then(flat);
const history = () => text(".history-panel");
const called = (name) => ipc.filter((call) => call.name === name).length;
const labelled = (name) => `document.querySelector(${JSON.stringify(`[aria-label="${name}"]`)})`;
const composerButton = "document.querySelector('.commit-composer .button-primary')";
const amendBox = "document.querySelector('.commit-composer [type=checkbox]')";
const onBranch = (name) => wait(`document.querySelector('.branch-label')?.innerText===${JSON.stringify(name)}`);
const headLine = () => text(".branch-head p");

/** topic: adds x, changes a, changes c, adds y. main: changes a and c, adds z. Two conflicts when one meets the other. */
function fixture(name) {
  const repo = create(name, { "a.txt": "base\n", "b.txt": "base\n", "c.txt": "base\n", ".gitignore": "*.log\n" });
  git(repo, "branch", "side");
  git(repo, "switch", "-q", "-c", "topic");
  commit(repo, "Topic adds x", { "x.txt": "x\n" }); commit(repo, "Topic changes a", { "a.txt": "topic\n" });
  commit(repo, "Topic changes c", { "c.txt": "topic\n" }); commit(repo, "Topic adds y", { "y.txt": "y\n" });
  git(repo, "switch", "-q", "main");
  commit(repo, "Main changes a and c", { "a.txt": "main\n", "c.txt": "main\n" }); commit(repo, "Main adds z", { "z.txt": "z\n" });
  write(repo, "build.log", "ignored\n");
  return repo;
}
const resolve = (repo, path) => { write(repo, path, "resolved\n"); git(repo, "add", path); };
/** Opens an action Rust refuses: its reason, nothing to confirm, and not one byte of Git state changed. */
async function refused(name, repo, action, reason) {
  const before = snapshot(repo);
  await openDialog(action);
  const said = await dialog();
  check(`${name}: ${action} is refused with its reason, nothing to confirm`, reason.test(said) && !await has("#operation-confirm"), said.slice(0, 220));
  check(`${name}: the refusal changed nothing in Git`, changed(before, snapshot(repo)) === "", changed(before, snapshot(repo)));
  await escape();
}

// ---------------------------------------------------------------------------------------------------------------------

/** The GM-111 defect: HEAD moved in a terminal without any operation. */
async function headGroup() {
  const repo = create("head", { "a.txt": "base\n", "file.txt": "base\n" });
  git(repo, "branch", "same");
  await openRepository(repo);
  await type("commit-message", "My draft");
  const draft = () => ev(`return ${id("commit-message")}?.value`);

  const made = commit(repo, "Made in a terminal", { "a.txt": "one\n" });
  ipc.length = 0; refocus();
  check("commit in a terminal: the history shows it when the window gets the focus back", await wait("/Made in a terminal/.test(document.querySelector('.history-panel').innerText)", 8000));
  check("commit in a terminal: HEAD of the sidebar follows", await wait(`document.querySelector('.branch-head p')?.innerText.includes(${JSON.stringify(made.slice(0, 7))})`), flat(await headLine()));
  await sleep(500);
  check("commit in a terminal: read again once", called("read_repository") === 1 && called("list_branches") === 1, `read_repository ${called("read_repository")}, list_branches ${called("list_branches")}`);
  check("commit in a terminal: the message being typed is kept", await draft() === "My draft");

  ipc.length = 0; refocus(); await sleep(2000);
  check("focus with nothing new: one status, no reload", called("refresh_repository_status") >= 1 && called("read_repository") === 0 && called("list_branches") === 0, JSON.stringify(ipc.map((call) => call.name)));

  git(repo, "branch", "-f", "same"); git(repo, "switch", "-q", "same"); refocus();
  check("another branch on the same commit is noticed", await onBranch("same") && await wait("/On same/.test(document.querySelector('.branch-head p')?.innerText)"), flat(await headLine()));
  git(repo, "switch", "-q", "--detach"); refocus();
  check("HEAD detached on the same commit is noticed", await onBranch("Detached HEAD") && await wait("/[Dd]etached/.test(document.querySelector('.branch-head p')?.innerText)"), flat(await headLine()));
  git(repo, "switch", "-q", "--orphan", "empty"); refocus();
  check("a branch without commit is noticed, its history is empty", await onBranch("empty") && await wait("/no commit yet/.test(document.querySelector('.branch-head p')?.innerText)") && !/Made in a terminal[^]*Base/.test(await text(".branch-head")), flat(await headLine()));
  git(repo, "switch", "-q", "main"); refocus();
  check("back on main", await onBranch("main") && await wait("/Made in a terminal/.test(document.querySelector('.history-panel').innerText)"));
  check("the message is kept through every move", await draft() === "My draft");
  await shot("head-followed");

  // Amend and commit, clicked before the page could notice.
  await wait(`${amendBox}&&!${amendBox}.disabled`);
  await ev(`${amendBox}.click()`);
  write(repo, "file.txt", "staged\n"); git(repo, "add", "file.txt");
  const terminal = git(repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Second one from a terminal");
  git(repo, "update-ref", "refs/heads/main", terminal);
  await ev(`${composerButton}.click()`);
  check("amend: refused once a terminal moved HEAD, and says so", await wait("/HEAD moved/.test(document.querySelector('.commit-composer [role=alert]')?.innerText)"), flat(await text(".commit-composer [role=alert]")));
  check("amend: the commit made in the terminal is untouched", head(repo) === terminal);
  check("amend: the page then shows that commit, with Amend off and the message kept", await wait(`/Second one from a terminal/.test(document.querySelector('.history-panel').innerText)&&${amendBox}?.checked===false`) && await draft() === "My draft");
  await shot("head-amend-refused");
  git(repo, "switch", "-q", "-c", "elsewhere");
  await wait(`${composerButton}&&!${composerButton}.disabled`);
  await ev(`${composerButton}.click()`);
  check("commit: refused on another branch of the same commit", await onBranch("elsewhere") && head(repo) === terminal, flat(await text(".commit-composer")));
  await wait(`${composerButton}&&!${composerButton}.disabled`);
  await ev(`${composerButton}.click()`);
  check("commit: goes through once the page shows the branch it lands on", await wait("/My draft/.test(document.querySelector('.history-panel').innerText)")
    && git(repo, "log", "-1", "--format=%s", "elsewhere") === "My draft" && git(repo, "rev-parse", "main") === terminal && await draft() === "");
  await ev(`${amendBox}.click()`);
  const copied = await draft();
  commit(repo, "Third one from a terminal", { "a.txt": "three\n" }); refocus();
  check("amend ticked, then HEAD moved: unticked, and the message copied from the old commit goes", await wait("/Third one from a terminal/.test(document.querySelector('.history-panel').innerText)")
    && copied.trim() === "My draft" && await ev(`return ${amendBox}.checked`) === false && await draft() === "", `${JSON.stringify(copied)} then ${JSON.stringify(await draft())}`);

  // A HEAD Git cannot read is an error, never an empty repository.
  const ref = join(repo, ".git/refs/heads/elsewhere"); const good = readFileSync(ref, "utf8");
  writeFileSync(ref, "garbage\n"); refocus();
  check("unreadable HEAD: an error is shown, not an empty repository", await wait("[...document.querySelectorAll('[role=alert]')].some((e)=>/status|HEAD|elsewhere/i.test(e.innerText))", 8000)
    && !/no commit yet/.test(await text(".branch-head")) && /Third one/.test(await history()), flat(await ev("return [...document.querySelectorAll('[role=alert]')].map((e)=>e.innerText).join(' | ')")).slice(0, 200));
  await shot("head-unreadable");
  writeFileSync(ref, good); refocus();
  check("unreadable HEAD: readable again, the error goes", await wait("![...document.querySelectorAll('[role=alert]')].length", 8000));

  // A merge started in a terminal between the Amend box and its button: Git refuses the amend, the merge keeps its message.
  git(repo, "switch", "-q", "-c", "merged", "HEAD~1"); commit(repo, "Other side", { "a.txt": "other side\n" }); git(repo, "switch", "-q", "elsewhere"); refocus();
  await onBranch("elsewhere"); await sleep(1500);
  await type("commit-message", "Amended text"); await ev(`${amendBox}.click()`);
  const beforeMerge = head(repo);
  run(repo, ["merge", "merged"]); const message = readFileSync(join(repo, ".git/MERGE_MSG"), "utf8");
  await ev(`${composerButton}.click()`);
  check("amend during a merge the page had not seen: refused, the merge keeps the message Git gave it", await wait("/Merge in progress/.test(document.querySelector('.operation-banner')?.innerText)") && head(repo) === beforeMerge && readFileSync(join(repo, ".git/MERGE_MSG"), "utf8") === message);
  git(repo, "merge", "--abort"); refocus();
  await wait(`!document.querySelector('.operation-banner')&&${amendBox}`);

  // The author dialog of an amend, open while a terminal commits.
  const globals = readFileSync(h.gitConfig, "utf8"); writeFileSync(h.gitConfig, globals.replace(/\[user\][^[]*/, "[user]\n\tuseConfigOnly = true\n"));
  await openRepository(repo); await type("commit-message", "Amend with an author"); await ev(`${amendBox}.click()`);
  await ev(`${composerButton}.click()`); const asked = await wait(id("author-name"));
  const behind = commit(repo, "Behind the author dialog", { "a.txt": "six\n" }); refocus();
  check("author asked for an amend, then HEAD moved: the dialog closes, nothing is committed, the message stays", asked && await wait(`!${id("author-name")}`) && await wait("/Behind the author dialog/.test(document.querySelector('.history-panel').innerText)")
    && head(repo) === behind && await ev(`return ${amendBox}.checked`) === false && await draft() === "Amend with an author");
  writeFileSync(h.gitConfig, globals);

  // Linked worktrees: each one has its own HEAD.
  const linked = join(work, "head-linked"); git(repo, "worktree", "add", "-q", "-b", "linked", linked);
  await openRepository(linked);
  commit(repo, "In the main worktree", { "a.txt": "four\n" }); ipc.length = 0; refocus(); await sleep(1500);
  check("linked worktree: a commit in the main one does not move its HEAD", called("refresh_repository_status") >= 1 && called("read_repository") === 0 && await text(".branch-label") === "linked");
  commit(linked, "In the linked worktree", { "a.txt": "five\n" }); refocus();
  check("linked worktree: its own commit is noticed", await wait("/In the linked worktree/.test(document.querySelector('.history-panel').innerText)"));
}

/** Everything a refused commit must leave alone: the Git state, the global configuration and the draft on disk. */
const files = (repo) => [snapshot(repo), readFileSync(h.gitConfig, "utf8"), existsSync(gitPath(repo, "COMMIT_EDITMSG")) && readFileSync(gitPath(repo, "COMMIT_EDITMSG"), "utf8")];
const same = (before, repo) => JSON.stringify(before) === JSON.stringify(files(repo));
const composerAlert = () => text(".commit-composer [role=alert]").then(flat);
const canCommit = `${composerButton}&&!${composerButton}.disabled`;

/** An ordinary commit never stands in for Continue: the page has not seen the operation, or claims something else. */
async function commitsGroup() {

  // HEAD does not move: what the page shows staged is replaced by a merge ready to be committed.
  const repo = fixture("commits"); const base = head(repo);
  write(repo, "b.txt", "staged\n"); git(repo, "add", "b.txt");
  await openRepository(repo); await type("commit-message", "Prepared before the merge"); await sleep(1300); await wait(canCommit);
  git(repo, "reset", "-q", "--hard"); git(repo, "switch", "-q", "-c", "other", "side"); commit(repo, "Other adds o", { "o.txt": "o\n" }); git(repo, "switch", "-q", "main");
  git(repo, "merge", "-q", "--no-ff", "--no-commit", "other");
  const ready = files(repo);
  await ev(`${composerButton}.click()`);
  check("commit prepared, then a merge started in a terminal on the same HEAD: refused, with its reason", await wait("/merge is in progress/i.test(document.querySelector('.commit-composer')?.innerText)") && head(repo) === base, await composerAlert());
  check("that refusal changed nothing: HEAD, refs, reflog, index, files, markers, messages, configuration", same(ready, repo), changed(ready[0], snapshot(repo)));
  check("the page then shows the merge and its Continue", await wait("/Merge in progress/.test(document.querySelector('.operation-banner')?.innerText)") && await wait(enabled("composer-continue")));
  await shot("commit-refused-merge-unseen");
  check("Continue still makes the merge commit", /Merge completed/.test(await act("continue")) && git(repo, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length === 3);

  // The configuration is written once the commit is made, never when a hook refuses it.
  const globals = readFileSync(h.gitConfig, "utf8"); writeFileSync(h.gitConfig, globals.replace(/\[user\][^[]*/, "[user]\n\tuseConfigOnly = true\n"));
  const anonymous = readFileSync(h.gitConfig, "utf8");
  const author = create("author", { "a.txt": "one\n" }); write(author, "a.txt", "two\n"); git(author, "add", "a.txt");
  writeFileSync(join(author, ".git/hooks/pre-commit"), "#!/bin/sh\necho refused by a hook >&2\nexit 1\n");
  await openRepository(author); await type("commit-message", "With an author"); await ev(`${composerButton}.click()`); await wait(id("author-name"));
  await type("author-name", "Saved Author"); await type("author-email", "saved@example.invalid");
  await ev("document.querySelector('dialog[open] [type=checkbox]').click()"); await ev("document.querySelector('dialog[open] [type=submit]').click()");
  check("identity to save, commit refused by a hook: the global configuration is untouched", await wait("/refused by a hook/.test(document.querySelector('dialog[open]')?.innerText)") && readFileSync(h.gitConfig, "utf8") === anonymous);
  rmSync(join(author, ".git/hooks/pre-commit")); await ev("document.querySelector('dialog[open] [type=submit]').click()");
  check("identity to save, commit made: saved", await wait("/With an author/.test(document.querySelector('.history-panel').innerText)") && /Saved Author/.test(readFileSync(h.gitConfig, "utf8")) && git(author, "log", "-1", "--format=%an") === "Saved Author");
  writeFileSync(h.gitConfig, globals);
}

/** The commit command called with arguments the page would never send. */
async function forgedGroup() {
  const edit = fixture("forged-edit"); git(edit, "switch", "-q", "topic"); run(edit, ["rebase", "-i", "side"], { GIT_SEQUENCE_EDITOR: "sed -i 1s/pick/edit/" });
  await openRepository(edit);
  const before = files(edit);
  const plain = await ev(`const call=window.__TAURI_INTERNALS__.invoke,path=${JSON.stringify(edit)};const {head,operation}=await call('refresh_repository_status',{path});
    return call('commit_repository',{path,message:'plain',amend:false,identity:null,persistIdentity:false,head,operation}).then(()=>'COMMITTED',String)`);
  check("edit stop: an ordinary commit is refused, only the amend is taken", /only be amended/.test(plain) && same(before, edit), plain);
  await forgeAll(FORGED.slice(0, 4));
}
const FORGED = [
  ["merge resolved", ["merge", "topic"], ["a.txt", "c.txt"], /merge is in progress/i],
  ["pick resolved", ["cherry-pick", "topic~2"], ["a.txt"], /cherry-pick or a revert/],
  ["pick in conflict", ["cherry-pick", "topic~2"], [], /cherry-pick or a revert/],
  ["single revert --no-commit", ["revert", "--no-commit", "HEAD"], [], /cherry-pick or a revert/],
  ["pick sequence", ["cherry-pick", "main..topic"], ["a.txt"], /cherry-pick or a revert/],
  ["revert sequence", ["revert", "--no-edit", "HEAD~2", "HEAD~1"], ["a.txt"], /cherry-pick or a revert/],
  ["--no-commit sequence", ["cherry-pick", "-n", "main..topic"], ["a.txt"], /cherry-pick or a revert/],
  ["rebase conflict resolved", ["rebase", "main", "topic"], ["a.txt"], /rebase is in progress/],
  ["conflicts without an operation", ["cherry-pick", "-n", "topic~2"], [], /every conflict/],
];
async function forgeAll(cases) {
  // The command called with forged arguments: every claim about HEAD and the operation, a new author to save globally.
  const forge = async (name, path, reason) => {
    const before = files(path);
    const said = await ev(`const call=window.__TAURI_INTERNALS__.invoke,path=${JSON.stringify(path)};const {head,operation}=await call('refresh_repository_status',{path});
      const none={kind:'none',markers:[],bisect:false,index_locked:false,conflicts:[],notice_only:null};const said=[];
      for(const amend of [false,true])for(const claim of [operation,none,{...operation,skip_checks:true,force:true},null])
        said.push(await call('commit_repository',{path,message:'forged',amend,identity:{name:'Forged',email:'forged@example.invalid'},persistIdentity:true,head,operation:claim,force:true,mutates:false}).then(()=>'COMMITTED',String));
      return said`);
    check(`${name}: forged commits and amends are all refused, nothing changed`, said.length === 8 && said.every((line) => reason.test(line)) && same(before, path), [...new Set(said)].join(" | "));
  };
  for (const [index, [name, command, paths, reason]] of cases.entries()) {
    const path = fixture(`forged-${index}`);
    if (name === "revert sequence") commit(path, "Main changes a again", { "a.txt": "again\n" }); // its first revert stops
    run(path, command); for (const file of paths) resolve(path, file);
    await openRepository(path); await forge(name, path, reason);
  }
}

/** What belongs to one commit or branch stays with it: an amend prepared at an edit stop, its message, a misleading branch name. */
async function ownersGroup() {
  // An edit stop left without moving HEAD: the amend prepared on it would stay on a detached HEAD.
  const edit = fixture("commits-edit"); git(edit, "switch", "-q", "topic"); run(edit, ["rebase", "-i", "side"], { GIT_SEQUENCE_EDITOR: "sed -i 1s/pick/edit/" });
  await openRepository(edit);
  const stopped = head(edit); await type("commit-message", "Amended for the rebase"); await sleep(1300);
  ipc.length = 0; git(edit, "rebase", "--quit"); const left = files(edit);
  const unseen = !called("refresh_repository_status"); // a focus given back by another window would show it before the click
  await ev(`${composerButton}.click()`);
  check("edit stop shown, rebase left in a terminal on the same HEAD: the amend is refused", await wait("/operation in progress changed/.test(document.querySelector('.commit-composer')?.innerText)") && head(edit) === stopped && same(left, edit), unseen ? await composerAlert() : "the page read the status before the click: run this group with no other window opening or closing");
  check("the page then shows that no rebase runs any more", await wait("!document.querySelector('.operation-banner')"));
  git(edit, "switch", "-q", "topic"); run(edit, ["rebase", "-i", "side"], { GIT_SEQUENCE_EDITOR: "sed -i 1s/pick/edit/" });
  await openRepository(edit);
  check("edit stop on the same commit again: the message typed for it is given back", await ev(`return ${id("commit-message")}.value`) === "Amended for the rebase");
  await ev(`${composerButton}.click()`);
  check("edit stop: the amend goes through", await wait("/Amended for the rebase/.test(document.querySelector('.history-panel').innerText)") && git(edit, "log", "-1", "--format=%s") === "Amended for the rebase" && git(edit, "rev-parse", "HEAD~1") === git(edit, "rev-parse", "side"));

  // The message of an amend belongs to its commit; the draft another tool left stays.
  const drafts = create("drafts", { "a.txt": "one\n" }); const first = head(drafts); const editmsg = join(drafts, ".git/COMMIT_EDITMSG");
  await openRepository(drafts); await wait(amendBox); await ev(`${amendBox}.click()`); await type("commit-message", "Reworded for the first commit"); await sleep(1300);
  writeFileSync(editmsg, "Left by another tool\n");
  const second = git(drafts, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Second from a terminal"); git(drafts, "update-ref", "refs/heads/main", second);
  await ev(`${composerButton}.click()`);
  check("amend refused after HEAD moved: the draft of another tool is untouched", await wait("/HEAD moved/.test(document.querySelector('.commit-composer')?.innerText)") && head(drafts) === second && readFileSync(editmsg, "utf8") === "Left by another tool\n");
  await openRepository(drafts); const box = () => ev(`return ${id("commit-message")}.value`);
  check("reopened: the other tool's draft is offered, not the message of the refused amend", await box() === "Left by another tool\n", JSON.stringify(await box()));
  await type("commit-message", ""); await h.key("Delete", "Delete", 46); await ev(`${amendBox}.click()`);
  check("Amend on the new commit starts from its own message", (await box()).trim() === "Second from a terminal", JSON.stringify(await box()));
  git(drafts, "update-ref", "refs/heads/main", first); rmSync(editmsg, { force: true });
  await openRepository(drafts); await wait(amendBox); const unticked = await box(); await ev(`${amendBox}.click()`);
  check("back on the first commit: its message is given back once Amend is ticked, not before", unticked === "" && await box() === "Reworded for the first commit", JSON.stringify([unticked, await box()]));

  // A branch whose name is what Git prints for a detached HEAD.
  const named = fixture("named"); git(named, "switch", "-q", "-c", "(detached)"); run(named, ["merge", "topic"]); resolve(named, "a.txt"); resolve(named, "c.txt");
  await openRepository(named);
  check("a branch named (detached) is shown as a branch", await onBranch("(detached)") && /On \(detached\)/.test(flat(await headLine())), flat(await headLine()));
  const merged = await act("continue");
  check("a branch named (detached): Continue is confirmed and moves it", /Merge completed/.test(merged) && git(named, "symbolic-ref", "HEAD") === "refs/heads/(detached)" && git(named, "rev-list", "--parents", "-n", "1", "(detached)").split(" ").length === 3, merged.slice(0, 160));
  run(named, ["reset", "-q", "--hard", "HEAD~1"]); run(named, ["merge", "topic"]); refocus(); await wait("document.querySelector('.operation-banner')");
  const dropped = await act("abort");
  check("a branch named (detached): Abort works", /Merge aborted/.test(dropped) && !existsSync(gitPath(named, "MERGE_HEAD")), dropped.slice(0, 160));
  git(named, "switch", "-q", "--detach"); refocus();
  check("really detached on the same commit: told apart", await onBranch("Detached HEAD"));
}

/** Answers held in the WebView: the order is fixed, nothing waits for a lucky millisecond. */
async function lateGroup() {
  // Review M3: HEAD is found moved, the full read that follows is still on its way, and a staging fails meanwhile. The driver
  // wraps the page's own `fetch`, which Tauri calls for each command, and keeps the answers of read_repository until released.
  const late = create("late", { "a.txt": "one\n", "b.txt": "one\n" }); write(late, "b.txt", "changed\n");
  await openRepository(late); await type("commit-message", "After the failure");
  await ev(`const real = window.fetch; window.heldReads = 0; const released = new Promise((resolve) => window.releaseReads = resolve);
    window.fetch = async (url, ...rest) => { const answer = await real(url, ...rest); if (String(url).endsWith("/read_repository")) { window.heldReads++; await released; } return answer; };`);
  commit(late, "Moved from a terminal", { "a.txt": "two\n" }); write(late, "b.txt", "changed again\n");
  // `commit` stages everything: b.txt is changed again above, so that there is something to stage.
  refocus();
  const reading = await wait("window.heldReads===1") && !/Moved from a terminal/.test(await history());
  writeFileSync(join(late, ".git/index.lock"), "");
  await click(button(".status-column", "Stage"));
  const failed = await wait("/index.lock/.test(document.querySelector('.status-column')?.innerText)");
  const again = await wait("window.heldReads===2");
  check("HEAD found moved, then a staging that fails while the read is on its way: read again after the failure", reading && failed && again, `first read held ${reading}, reads ${await ev("return window.heldReads")}, failure shown ${failed}`);
  rmSync(join(late, ".git/index.lock")); await ev("window.releaseReads()");
  check("the page ends on the terminal's commit, without another focus", await wait("/Moved from a terminal/.test(document.querySelector('.history-panel').innerText)"));
  await click(button(".status-column", "Stage")); await wait(canCommit); await ev(`${composerButton}.click()`);
  check("Commit works again", await wait("/After the failure/.test(document.querySelector('.history-panel').innerText)") && git(late, "log", "-1", "--format=%s") === "After the failure");
}

/** Answers that come late, and a preparation made on another HEAD. */
async function answersGroup() {
  const merge = fixture("stale"); run(merge, ["merge", "topic"]); resolve(merge, "a.txt"); resolve(merge, "c.txt");
  await openRepository(merge);
  await openDialog("continue");
  await type("operation-message", "A message of mine");
  git(merge, "branch", "twin"); git(merge, "symbolic-ref", "HEAD", "refs/heads/twin");
  const moved = snapshot(merge); refocus();
  check("HEAD on another branch of the same commit: the open confirmation is dropped", await wait("document.querySelector('.operation-dialog [role=alert]')") && /The repository has changed/.test(await dialog()) && !await has("#operation-confirm"));
  check("HEAD on another branch: nothing ran", changed(moved, snapshot(merge)) === "");
  await press("operation-reload"); await wait(enabled("operation-confirm"));
  check("HEAD on another branch: Check again names it and keeps the message typed", /HEAD twin at/.test(await dialog()) && await ev(`return ${id("operation-message")}.value`) === "A message of mine", (await dialog()).slice(0, 160));
  const back = snapshot(merge); // before HEAD moves back: the click follows at once, ahead of any focus refresh
  git(merge, "symbolic-ref", "HEAD", "refs/heads/main"); await press("operation-confirm");
  check("HEAD moved between the preview and the confirmation: Rust refuses, nothing ran", await wait("document.querySelector('.operation-dialog [role=alert]')") && /did not apply this action/.test(await dialog()) && changed(back, snapshot(merge)) === "headRef reflog", `only the symbolic-ref of this test: ${changed(back, snapshot(merge))}`);
  await escape();

  // A status that takes seconds, answered once another repository is on screen.
  const slow = create("slow", { "slow.txt": "slow\n", ".gitattributes": "slow.txt filter=slow\n" });
  git(slow, "config", "filter.slow.clean", "sleep 5; cat");
  const other = create("other", { "other.txt": "other\n" });
  await openRepository(slow);
  write(slow, "slow.txt", "slOw\n"); write(slow, "only-in-slow.txt", "x\n");
  ipc.length = 0; refocus();
  for (const end = Date.now() + 5000; !called("refresh_repository_status") && Date.now() < end; await sleep(20));
  await click("document.querySelector('.tab-new')"); await click(button(".welcome-panel", "Clone"));
  await type("clone-source", other); await type("clone-parent", work); await type("clone-folder", "other-clone");
  await click(button("#clone-dialog footer", "Clone"));
  const shown = await wait("document.querySelector('.repository-heading h1')?.innerText==='other-clone'", 30000);
  const answered = ipc.find((call) => call.name === "refresh_repository_status")?.end;
  const openedAt = Date.now();
  await sleep(6000);
  const late = ipc.filter((call) => call.name === "refresh_repository_status")[0];
  check("late status answer: the other repository stays on screen, with its own status", shown && !answered && (!late?.end || late.end > openedAt) && await text(".repository-heading h1") === "other-clone" && !/only-in-slow/.test(await text(".status-column"))
    && /Base/.test(await history()) && !await has(".error-message"), `status asked before the switch, answered ${answered ? "before" : late?.end ? `${late.end - openedAt} ms after` : "never (dropped)"} the other repository was shown`);
}

async function mergeGroup() {
  const repo = fixture("merge-restart");
  write(repo, "b.txt", "local edit\n"); write(repo, "notes.txt", "untracked\n");
  run(repo, ["merge", "topic"]);
  await openRepository(repo);
  check("merge started in a terminal: recognised", /Merge in progress/.test(await banner()) && /2 conflicts/.test(await banner()));
  const before = snapshot(repo);
  await h.quit(); await h.launch();
  await wait("document.querySelector('.recent-repository')"); await ev("document.querySelector('.recent-repository').click()");
  check("restart during the conflict: the same operation, conflicts and actions", await wait("document.querySelector('.operation-banner')") && /Merge in progress/.test(await banner()) && /2 conflicts/.test(await banner()) && await actions() === "abort", `${flat(await banner()).slice(0, 120)}; actions: ${await actions()}`);
  check("restart: opening and reopening changed nothing in Git", changed(before, snapshot(repo)) === "", changed(before, snapshot(repo)));

  await ev(`${labelled("Resolve a.txt")}?.click()??document.getElementById('operation-resolve').click()`);
  await wait("document.querySelector('.conflict-block-actions button')");
  await click(button(".conflict-block-actions", "Incoming"));
  await click(button(".conflict-result", "Apply resolution"));
  await click(button("dialog[open]", "Write and stage"));
  check("ConflictResolver: the file is written and staged, the count follows, HEAD stays", await wait("/1 conflict\\b/.test(document.querySelector('.operation-banner').innerText)")
    && readFileSync(join(repo, "a.txt"), "utf8") === "topic\n" && git(repo, "diff", "--name-only", "--diff-filter=U") === "c.txt" && head(repo) === before.head);
  write(repo, "c.txt", "resolved in an editor\n"); refocus();
  await click(labelled("Stage resolution for c.txt"));
  check("file resolved in an editor, staged in GitMiro: Continue becomes available", await wait(enabled("operation-continue")));

  // Signature refusal.
  const gpg = join(repo, ".git/fake-gpg"); writeFileSync(gpg, "#!/bin/sh\nexit 2\n");
  git(repo, "config", "gpg.program", gpg.replaceAll("\\", "/")); git(repo, "config", "commit.gpgsign", "true");
  const unsigned = snapshot(repo);
  await openDialog("continue");
  check("signature: the dialog says the commit will be signed", /will be signed/.test(await dialog()));
  await escape();
  const failed = await act("continue");
  check("signature: the refusal is told as such, no success", /Merge could not continue/.test(failed) && /could not be signed/.test(failed) && !/completed/.test(failed), failed.slice(0, 200));
  check("signature: HEAD, index, files, stash and operation are untouched", changed(unsigned, snapshot(repo)) === "", changed(unsigned, snapshot(repo)));
  await shot("merge-signature-refused");
  git(repo, "config", "commit.gpgsign", "false");

  const ready = snapshot(repo);
  await openDialog("continue"); await type("operation-message", "Merge topic by hand\n\n# a comment line\nWith a body");
  await press("operation-confirm");
  await wait("/Merge completed/.test(document.querySelector('.operation-result')?.innerText)", 30000);
  check("Continue: the merge commit has the message typed, both parents", git(repo, "log", "-1", "--format=%B") === "Merge topic by hand\n\nWith a body" && git(repo, "log", "-1", "--format=%P") === `${before.head} ${git(repo, "rev-parse", "topic")}`, flat(git(repo, "log", "-1", "--format=%B|%P")));
  check("Continue: only HEAD's branch, the reflog and the operation's files changed; the local edit, untracked and ignored files stay", changed(ready, snapshot(repo)) === "head refs reflog markers", changed(ready, snapshot(repo)));

  // Abort with local work at risk.
  const risky = fixture("merge-risky"); write(risky, "b.txt", "local edit\n"); write(risky, "notes.txt", "untracked\n");
  const start = snapshot(risky);
  run(risky, ["merge", "topic"]); write(risky, "new.txt", "staged during the merge\n"); git(risky, "add", "new.txt");
  await openRepository(risky);
  const during = snapshot(risky);
  await openDialog("abort");
  const said = await dialog();
  check("risky Abort: the staged file is a certain loss, the conflicted ones possible losses", /Certain loss: changes that will be lost \(\d+ files?\)/.test(said) && /new\.txt/.test(said) && /Possible loss: conflicted files \(2 files\)/.test(said) && await ev(`return ${id("operation-confirm")}.disabled`), said.slice(0, 260));
  check("risky Abort: an unstaged edit Git keeps is not announced as lost", !/b\.txt/.test(said));
  await escape();
  check("risky Abort: cancelled, nothing changed", changed(during, snapshot(risky)) === "");
  const aborted = await act("abort");
  const end = snapshot(risky);
  check("risky Abort: HEAD, refs, index and files are those of before the merge, the unstaged edit and the untracked file included", /Merge aborted/.test(aborted) && /^(origHead)?( ?reflog)?$/.test(changed(start, end)), `${aborted.slice(0, 80)} changed: ${changed(start, end)}`);

  const both = fixture("merge-both"); run(both, ["merge", "topic"]);
  write(both, "new.txt", "staged\n"); git(both, "add", "new.txt"); write(both, "new.txt", "changed again\n");
  await openRepository(both);
  await refused("staged and changed again", both, "abort", /new\.txt/);
}

/** Both backends, to the end, and back. */
async function rebaseGroup() {
  for (const backend of ["merge", "apply"]) {
    const repo = fixture(`rebase-${backend}`); git(repo, "switch", "-q", "topic");
    const start = snapshot(repo);
    const go = () => run(repo, ["rebase", `--${backend}`, "main"]);
    go(); await openRepository(repo);
    const first = flat(await banner());
    check(`${backend} backend: progress, commit and one conflict`, /Rebase in progress topic Step 2 of 4 1 conflict/.test(first) && /Topic changes a/.test(first) && await actions() === "skip abort", `${first.slice(0, 150)}; actions: ${await actions()}`);
    if (backend === "apply") await shot("rebase-apply");
    resolve(repo, "a.txt"); refocus(); await wait(enabled("operation-continue"));
    const stopped = await act("continue");
    check(`${backend} backend: Continue reaches the next conflict and says so`, /conflicts detected/.test(stopped) && /Step 3 of 4/.test(await banner()) && /Topic changes c/.test(await banner()), stopped.slice(0, 160));
    check(`${backend} backend: the branch has not moved yet`, git(repo, "rev-parse", "topic") === start.head);
    const skipped = await act("skip");
    check(`${backend} backend: Skip leaves that commit out and ends the rebase`, /Rebase completed/.test(skipped) && git(repo, "log", "--format=%s", "main..topic") === "Topic adds y\nTopic changes a\nTopic adds x" && readFileSync(join(repo, "c.txt"), "utf8") === "main\n", skipped.slice(0, 120));
    check(`${backend} backend: the page shows the rewritten branch without any refresh`, await onBranch("topic") && await wait(`document.querySelector('.branch-head p')?.innerText.includes(${JSON.stringify(head(repo).slice(0, 7))})`));

    git(repo, "reset", "-q", "--hard", start.head); go(); resolve(repo, "a.txt"); run(repo, ["-c", "core.editor=true", "rebase", "--continue"]); refocus();
    await wait("/Step 3 of 4/.test(document.querySelector('.operation-banner')?.innerText)");
    const aborted = await act("abort"); const end = snapshot(repo);
    check(`${backend} backend: Abort after a replayed step puts back the branch, index and files`, /Rebase aborted/.test(aborted) && /^(origHead)?( ?reflog)?$/.test(changed(start, end)) && end.headRef === "refs/heads/topic", `changed: ${changed(start, end)}`);
  }
}

/** The stops a terminal rebase can leave. */
async function stopsGroup() {
  const editor = { GIT_SEQUENCE_EDITOR: "sed -i 1s/pick/edit/" };
  // An edit stop whose HEAD moved.
  const edit = fixture("edit"); git(edit, "switch", "-q", "topic");
  await openRepository(edit); await type("commit-message", "A draft typed before the rebase");
  run(edit, ["rebase", "-i", "side"], editor); refocus();
  const stopped = await wait(`${id("commit-message")}?.value.trim()==='Topic adds x'`);
  git(edit, "rebase", "--abort"); refocus();
  check("edit stop: the draft typed before the rebase comes back once the stop is over", stopped && await wait(`${id("commit-message")}?.value==='A draft typed before the rebase'`), await ev(`return ${id("commit-message")}?.value`));
  await type("commit-message", ""); await h.key("Delete", "Delete", 46); await sleep(1300);
  run(edit, ["rebase", "-i", "side"], editor);
  await openRepository(edit);
  check("edit stop: Amend is offered", await ev(`return ${composerButton}.innerText`) === "Amend commit" && /edit this commit/.test(await banner()));
  await type("commit-message", "Amended too late");
  const own = commit(edit, "Committed at the edit stop", { "extra.txt": "x\n" });
  await ev(`${composerButton}.click()`);
  check("edit stop: an amend clicked after a terminal commit is refused, that commit stays", await wait("/HEAD moved/.test(document.querySelector('.commit-composer').innerText)") && head(edit) === own, flat(await text(".commit-composer")).slice(0, 200));
  refocus(); await wait("/HEAD has moved since/.test(document.querySelector('.operation-banner').innerText)");
  check("edit stop: no commit is offered once HEAD moved", !await has("#commit-message") && /HEAD moved since the rebase stopped/.test(await text(".commit-composer")));
  await shot("edit-head-moved");
  write(edit, "extra.txt", "staged\n"); git(edit, "add", "extra.txt"); refocus(); await sleep(1500);
  await refused("edit stop, HEAD moved, staged changes", edit, "continue", /HEAD moved|staged/i);
  git(edit, "reset", "-q", "--hard"); refocus(); await sleep(1500);
  const went = await act("continue");
  check("edit stop: with nothing staged, Continue keeps the commit made by hand", /Rebase completed/.test(went) && git(edit, "log", "--format=%s", "side..topic").split("\n").includes("Committed at the edit stop"), went.slice(0, 120));

  // A resolution typed by hand, not applied, then the step skipped in a terminal: the next conflict on the same file is new,
  // also when the page read that conflict first (Reload conflict does not read the operation), or when a second focus drops
  // the read the first one started. A skip leaves HEAD where it is: only the operation tells.
  for (const [name, reload, again] of [["", false, false], [", even read before the operation", true, false], [", even with a second focus during the read", false, true]]) {
    const twice = create(`same-file-${reload}-${again}`, { "a.txt": "base\n" });
    git(twice, "switch", "-q", "-c", "topic"); commit(twice, "First", { "a.txt": "first\n" }); commit(twice, "Second", { "a.txt": "second\n" });
    git(twice, "switch", "-q", "main"); commit(twice, "Main", { "a.txt": "main\n" }); git(twice, "switch", "-q", "topic"); run(twice, ["rebase", "main"]);
    await openRepository(twice); await press("operation-resolve"); await wait("document.querySelector('.conflict-block-actions button')");
    await click(button(".conflict-block-actions", "Incoming")); await click(button(".conflict-result", "Edit result"));
    await ev("document.querySelector('.conflict-result textarea').focus()"); await cdp("Input.insertText", { text: "typed for the first step" });
    const typed = await wait("/Edited by hand/.test(document.querySelector('.conflict-result').innerText)");
    run(twice, ["rebase", "--skip"]);
    const second = "/second/.test(document.querySelector('.conflict-chunks')?.innerText)";
    if (reload) { await press("conflict-reload"); await wait(second); }
    refocus(); await wait("/Step 2 of 2/.test(document.querySelector('.operation-banner')?.innerText)");
    if (again) refocus();
    check(`a hand-edited resolution is not carried to the next step on the same file${name}`,
      typed && await wait(`${second}&&!/Edited by hand|typed for the first step/.test(document.querySelector('.conflict-view').innerText)`), flat(await text(".conflict-result")).slice(0, 120));
  }

  // A resolution equal to HEAD: the commit becomes empty.
  const empty = fixture("empty"); git(empty, "switch", "-q", "topic"); run(empty, ["rebase", "main"]);
  write(empty, "a.txt", "main\n"); git(empty, "add", "a.txt");
  await openRepository(empty); await openDialog("continue");
  check("empty commit: the dialog says it may disappear and asks for an acknowledgement", /Topic changes a\) may disappear/.test(await dialog()) && await has("#operation-acknowledge"), (await dialog()).slice(0, 220));
  await escape(); await act("continue");
  check("empty commit: Git dropped it, as announced", !git(empty, "log", "--format=%s", "main..HEAD").includes("Topic changes a") && /Step 3 of 4/.test(await banner()));

  // exec instructions are never run by GitMiro.
  const exec = fixture("exec"); git(exec, "switch", "-q", "topic");
  const beforeExec = snapshot(exec); run(exec, ["rebase", "--exec", "echo ran >> .git/exec-log; false", "side"]);
  await openRepository(exec);
  const ran = readFileSync(join(exec, ".git/exec-log"), "utf8");
  check("exec: the failed command is a stop between two steps", /failed command/.test(await banner()), flat(await banner()).slice(0, 200));
  await refused("exec", exec, "continue", /exec/i);
  check("exec: no Skip is offered, with the reason", !await has("#operation-skip") && /Skip unavailable/.test(await banner()));
  const undone = await act("abort");
  check("exec: Abort works and ran no command", /Rebase aborted/.test(undone) && readFileSync(join(exec, ".git/exec-log"), "utf8") === ran && /^(origHead)?( ?reflog)?$/.test(changed(beforeExec, snapshot(exec))), changed(beforeExec, snapshot(exec)));

  // rebase -r stopped on a merge.
  const merges = create("rebase-merges", { "a.txt": "base\n" });
  git(merges, "switch", "-q", "-c", "r"); commit(merges, "R", { "a.txt": "r\n" });
  git(merges, "switch", "-q", "-c", "f", "main"); commit(merges, "F", { "a.txt": "f\n" });
  git(merges, "switch", "-q", "r"); run(merges, ["merge", "f"]); resolve(merges, "a.txt"); git(merges, "commit", "-q", "--no-edit");
  git(merges, "switch", "-q", "main"); commit(merges, "Main", { "z.txt": "z\n" }); git(merges, "switch", "-q", "r");
  run(merges, ["rebase", "-r", "main"]);
  await openRepository(merges);
  check("rebase -r stopped on a merge: explained, no action, the resolver stays", /stopped on a merge commit \(rebase -r\)/.test(await banner()) && await actions() === "" && await ev(`return ${enabled("operation-resolve")}`), flat(await banner()).slice(0, 200));

  // An autostash that cannot be applied again.
  const stash = fixture("autostash"); git(stash, "switch", "-q", "topic"); write(stash, "n.txt", "set aside\n"); git(stash, "add", "n.txt");
  run(stash, ["rebase", "--autostash", "main"]); write(stash, "n.txt", "untracked in the way\n");
  await openRepository(stash);
  const kept = await act("abort");
  check("autostash: a restore that fails is told, with the stash entry", /Your local changes \(autostash\) could not be applied again/.test(kept) && kept.includes(git(stash, "rev-parse", "refs/stash").slice(0, 7)), kept.slice(0, 260));
  check("autostash: nothing popped nor dropped, the file in the way untouched", git(stash, "stash", "list").split("\n").length === 1 && git(stash, "show", "stash@{0}:n.txt") === "set aside" && readFileSync(join(stash, "n.txt"), "utf8") === "untracked in the way\n");
  await shot("autostash-kept");

  // A Continue that does one step, then fails on the next.
  const part = fixture("partial"); git(part, "switch", "-q", "topic"); run(part, ["rebase", "main"]); resolve(part, "a.txt");
  write(part, ".git/hooks/prepare-commit-msg", "#!/bin/sh\ngrep -q '^Topic adds y' \"$1\" && { echo 'no y today' >&2; exit 1; }\nexit 0\n");
  await openRepository(part);
  await act("continue"); write(part, "c.txt", "resolved\n"); git(part, "add", "c.txt"); refocus(); await wait(enabled("operation-continue"));
  const beforePart = head(part); const half = await act("continue");
  check("partial result: said as such, with what changed and no rollback claimed", /did not end as expected\. Part of the action may be done/.test(half) && /prepare-commit-msg hook failed/.test(half) && /Nothing was rolled back/.test(half) && /HEAD moved from/.test(half), half.slice(0, 320));
  check("partial result: HEAD is one step further, the banner shows the stop", head(part) !== beforePart && git(part, "log", "-1", "--format=%s") === "Topic changes c" && /Rebase in progress/.test(await banner()), flat(await banner()).slice(0, 160));
  await shot("partial-result");
}

async function sequencesGroup() {
  const single = fixture("pick-single"); const tip = head(single);
  run(single, ["cherry-pick", "topic~2"]); await openRepository(single);
  check("single pick: no sequence is invented", /Cherry-pick in progress/.test(await banner()) && !/left, this one/.test(await banner()) && await actions() === "skip abort");
  resolve(single, "a.txt"); refocus(); await wait(enabled("operation-continue"));
  await openDialog("continue"); await type("operation-message", "Picked with my words"); await press("operation-confirm");
  await wait("/Cherry-pick completed/.test(document.querySelector('.operation-result')?.innerText)");
  check("single pick: Continue commits once with the message typed", git(single, "log", "-1", "--format=%s|%P") === `Picked with my words|${tip}`);

  const seq = fixture("pick-sequence"); const start = snapshot(seq);
  const go = () => run(seq, ["cherry-pick", "main..topic"]);
  go(); await openRepository(seq);
  check("sequence: 3 commits left at the first conflict", /3 commits left, this one included/.test(await banner()), flat(await banner()).slice(0, 160));
  const aborted = await act("abort");
  check("sequence: Abort takes back the commit already picked", /Cherry-pick aborted/.test(aborted) && /^(origHead)?( ?reflog)?$/.test(changed(start, snapshot(seq))), changed(start, snapshot(seq)));
  go(); resolve(seq, "a.txt"); refocus(); await wait(enabled("operation-continue"));
  const next = await act("continue");
  check("sequence: Continue goes on to the next conflict", /conflicts detected/.test(next) && /2 commits left/.test(await banner()) && /Topic changes c/.test(await banner()), next.slice(0, 160));
  resolve(seq, "c.txt"); git(seq, "commit", "-q", "-m", "Committed by hand"); refocus();
  check("manual commit in the sequence: Continue only, Abort refused with its reason", await wait("/committed by hand/.test(document.querySelector('.operation-banner')?.innerText)") && await actions() === "continue" && /Abort unavailable: a commit was made by hand/.test(flat(await banner())), flat(await banner()).slice(0, 300));
  await shot("sequence-manual-commit");
  const last = await act("continue");
  check("manual commit in the sequence: Continue does the rest", /Cherry-pick completed/.test(last) && git(seq, "log", "-4", "--format=%s") === "Topic adds y\nCommitted by hand\nTopic changes a\nTopic adds x");

  const revert = create("revert-sequence", { "a.txt": "base\n" });
  const one = commit(revert, "One", { "a.txt": "one\n" }); const two = commit(revert, "Two", { "b.txt": "two\n" }); commit(revert, "Later", { "a.txt": "later\n" });
  const reverted = snapshot(revert);
  run(revert, ["revert", "--no-edit", one, two]); await openRepository(revert);
  check("revert sequence: Continue exists", /Revert in progress/.test(await banner()) && /2 commits left/.test(await banner()) && await has("#operation-continue"));
  resolve(revert, "a.txt"); refocus(); await wait(enabled("operation-continue"));
  const done = await act("continue");
  check("revert sequence: Continue commits and goes on to its end", /Revert completed/.test(done) && git(revert, "log", "-2", "--format=%s") === 'Revert "Two"\nRevert "One"', flat(git(revert, "log", "-2", "--format=%s")));
  git(revert, "reset", "-q", "--hard", reverted.head); run(revert, ["revert", "--no-edit", one]); refocus();
  await wait("/GitMiro cannot determine|Resolve and stage/.test(document.querySelector('.operation-banner')?.innerText)");
  const skipped = await act("skip");
  check("single revert: Skip leaves it out, HEAD does not move", /Revert completed/.test(skipped) && head(revert) === reverted.head && git(revert, "status", "--porcelain") === "", skipped.slice(0, 120));

  const picks = fixture("pick-no-commit"); run(picks, ["cherry-pick", "-n", "main..topic"]);
  const reverts = create("revert-no-commit", { "a.txt": "base\n" });
  const r1 = commit(reverts, "One", { "a.txt": "one\n" }); const r2 = commit(reverts, "Two", { "b.txt": "two\n" }); commit(reverts, "Later", { "a.txt": "later\n" });
  run(reverts, ["revert", "-n", r1, r2]);
  for (const repo of [picks, reverts]) {
    await openRepository(repo);
    check(`--no-commit ${repo === picks ? "cherry-pick" : "revert"} sequence: explained, no action, no commit`, /started with --no-commit/.test(await banner()) && await actions() === "" && !await has("#commit-message") && !await has("#composer-continue"), flat(await banner()).slice(0, 200));
  }
}

/** States GitMiro must read right, or refuse to guess. */
async function statesGroup() {
  const locked = fixture("index-lock"); run(locked, ["merge", "topic"]); writeFileSync(join(locked, ".git/index.lock"), "");
  await openRepository(locked);
  check("index.lock: the banner names it and says GitMiro leaves it", /index\.lock exists/.test(await banner()) && /never removes it/.test(await banner()));
  await refused("index.lock", locked, "abort", /index\.lock/);
  check("index.lock: still there", existsSync(join(locked, ".git/index.lock")));
  rmSync(join(locked, ".git/index.lock"));

  // A file edited between the preview and the confirmation.
  refocus(); await wait("!/index\\.lock/.test(document.querySelector('.operation-banner').innerText)");
  await openDialog("abort"); await ev(`${id("operation-acknowledge")}.click()`);
  write(locked, "a.txt", "an hour of work in an editor\n"); const edited = snapshot(locked);
  await press("operation-confirm");
  check("file edited after the preview: Abort refused, the edit is safe", await wait("document.querySelector('.operation-dialog [role=alert]')") && /The repository has changed/.test(await dialog()) && changed(edited, snapshot(locked)) === "", (await dialog()).slice(0, 160));
  await escape();

  const main = fixture("worktrees"); const linked = join(work, "worktrees-linked"); git(main, "worktree", "add", "-q", linked, "topic");
  run(linked, ["rebase", "main"]);
  await openRepository(main);
  check("linked worktree: its rebase does not show in the main one", !await has(".operation-banner") && await has("#commit-message"));
  const mainBefore = snapshot(main);
  await openRepository(linked);
  check("linked worktree: its rebase shows there", /Rebase in progress/.test(await banner()) && /topic/.test(await banner()) && await actions() === "skip abort");
  const aborted = await act("abort"); const mainAfter = snapshot(main);
  check("linked worktree: Abort there leaves HEAD, index and files of the main one alone", /Rebase aborted/.test(aborted) && git(linked, "branch", "--show-current") === "topic" && changed(mainBefore, mainAfter) === "worktrees", `changed: ${changed(mainBefore, mainAfter)} (the list of worktrees now shows topic instead of a detached HEAD)`);

  const broken = fixture("unknown"); git(broken, "switch", "-q", "topic"); run(broken, ["rebase", "main"]); rmSync(join(broken, ".git/rebase-merge/head-name"));
  const before = snapshot(broken); await openRepository(broken);
  check("unreadable operation files: said as such, no action, no commit", /cannot be identified/.test(await banner()) && await actions() === "" && !await has("#commit-message") && changed(before, snapshot(broken)) === "", flat(await banner()).slice(0, 200));
  await shot("unknown-state");

  // Started and ended outside while the page is open: am, bisect, conflicts from a stash.
  const am = fixture("am"); const patch = join(work, "topic.patch"); writeFileSync(patch, `${git(am, "format-patch", "-1", "--stdout", "topic~2")}\n`);
  await openRepository(am);
  run(am, ["am", patch]); refocus();
  check("git am started in a terminal: noticed on focus, no action", await wait("/[Gg]it am session in progress/.test(document.querySelector('.operation-banner')?.innerText)") && await actions() === "" && !await has("#commit-message"));
  git(am, "am", "--abort"); git(am, "bisect", "start", "HEAD", "HEAD~1"); refocus();
  check("then a bisect: noticed on focus, commits stay possible", await wait("/Bisect in progress/.test(document.querySelector('.operation-banner')?.innerText)") && await actions() === "" && await has("#commit-message"));
  git(am, "bisect", "reset"); write(am, "a.txt", "stashed\n"); git(am, "stash"); commit(am, "Moved", { "a.txt": "moved\n" }); run(am, ["stash", "pop"]); refocus();
  check("then conflicts of a stash pop: resolution only", await wait("/Conflicts without an operation/.test(document.querySelector('.operation-banner')?.innerText)") && await actions() === "" && git(am, "stash", "list") !== "");
}

/** What the WebView gives to assistive technologies, and an Abort done without the mouse. Automated: the accessibility tree and
 * real key events. No screen reader is run: what it would speak is not checked here. */
async function keyboardGroup() {
  const repo = fixture("keyboard"); run(repo, ["merge", "topic"]); write(repo, "new.txt", "staged\n"); git(repo, "add", "new.txt");
  await openRepository(repo); await cdp("Accessibility.enable");
  const tree = async () => {
    const { result } = await cdp("Accessibility.getFullAXTree"); const property = (node, name) => node.properties?.find((entry) => entry.name === name)?.value.value;
    return result.nodes.filter((node) => !node.ignored).map((node) => ({ role: node.role?.value, name: node.name?.value ?? "", description: node.description?.value ?? "", disabled: !!property(node, "disabled"), live: property(node, "live"), modal: !!property(node, "modal"), checked: property(node, "checked") }));
  };
  const find = (nodes, role, name) => nodes.find((node) => node.role === role && name.test(node.name));
  const tab = (back = false) => h.key("Tab", "Tab", 9, back ? { modifiers: 8 } : {});
  const at = () => ev("const e=document.activeElement;return !e||e===document.body?'the document itself':e.id||e.innerText");

  let nodes = await tree();
  check("accessibility: the banner is a named region, its instruction a live status", !!find(nodes, "region", /^Merge in progress$/) && nodes.some((node) => node.role === "status" && node.live === "polite"));
  const waiting = find(nodes, "button", /^Continue…$/);
  check("accessibility: the disabled Continue is exposed with its reason", waiting?.disabled && /2 conflicts left to resolve and stage/.test(waiting.description), JSON.stringify(waiting));

  await ev(`${id("operation-resolve")}.focus()`);
  for (let i = 0; i < 4 && await at() !== "operation-abort"; i++) await tab();
  check("keyboard: Tab goes from Resolve to Abort, past the disabled Continue", await at() === "operation-abort", await at());
  await h.key("Enter", "Enter", 13, { text: "\r" }); await wait(enabled("operation-acknowledge")); await wait("document.activeElement?.id==='operation-cancel'");
  nodes = await tree();
  const dialogNode = find(nodes, "dialog", /^Abort the merge\?$/);
  check("accessibility: the dialog has its title as name and what the action does as description, and is modal", !!dialogNode && /HEAD stays where it is/.test(dialogNode.description) && dialogNode.modal, JSON.stringify(dialogNode));
  check("accessibility: the risk lists are lists named with their count", !!find(nodes, "list", /^Changes that will be lost, 1$/) && !!find(nodes, "list", /^Conflicted files, 2$/), nodes.filter((node) => node.role === "list").map((node) => node.name).filter(Boolean).join(" | "));
  check("accessibility: the no-backup warning and the counts are text the tree exposes", nodes.some((node) => /does not create a backup/.test(node.name)) && nodes.some((node) => /Certain loss: changes that will be lost \(1 file\)/.test(node.name)));
  check("accessibility: the acknowledgement is a named checkbox, not ticked; the confirmation is disabled", find(nodes, "checkbox", /I have read what this action affects/)?.checked === "false" && find(nodes, "button", /^Abort merge$/)?.disabled);

  await tab(true); const box = await at();
  await h.key(" ", "Space", 32, { text: " " }); await wait(enabled("operation-confirm"));
  await tab(); await tab();
  check("keyboard: Shift+Tab reaches the acknowledgement, Space ticks it, Tab reaches the confirmation", box === "operation-acknowledge" && await at() === "operation-confirm", `${box}, ${await at()}`);
  await tab();
  check("keyboard: Tab never leaves the open dialog for the page behind it", await ev("return document.activeElement===document.body||!!document.activeElement.closest('dialog')"), await at());
  await ev(`${id("operation-confirm")}.focus()`); await h.key("Enter", "Enter", 13, { text: "\r" });
  check("keyboard: Enter confirms, the focus goes to the result", await wait("document.activeElement?.id==='operation-result-title'", 30000) && /Merge aborted/.test(await h.result()) && git(repo, "status", "--porcelain") === "", await at());

  run(repo, ["merge", "topic"]); write(repo, ".git/index.lock", ""); refocus(); await wait(enabled("operation-abort"));
  await openDialog("abort"); nodes = await tree();
  check("accessibility: a refusal is an alert, and Close has the focus", nodes.some((node) => node.role === "alert" && node.live === "assertive") && await at() === "operation-cancel" && /^Close$/.test(await text("#operation-cancel")));
  await h.key("Escape", "Escape", 27);
  check("keyboard: Escape closes the refusal and gives the focus back to Abort", await closed() && await wait("document.activeElement?.id==='operation-abort'"), await at());
  rmSync(join(repo, ".git/index.lock"));
}

/** A15 in the Release application: 120 s for a Skip. The only group that lasts longer than a minute or so, since the limit
 * is a constant of the product and no test setting may shorten it. */
async function timeoutGroup() {
  const repo = fixture("timeout");
  run(repo, ["cherry-pick", "main..topic"]);
  write(repo, ".git/hooks/prepare-commit-msg", "#!/bin/sh\nsleep 300\n");
  await openRepository(repo);
  const before = snapshot(repo); ipc.length = 0;
  await act("skip"); // "Topic changes c" conflicts: a normal stop, no hook run
  check("timeout: set up on the last conflict, a commit left to pick after it", /2 commits left/.test(await banner()), flat(await banner()).slice(0, 120));
  await openDialog("skip"); if (await has("#operation-acknowledge")) await ev(`${id("operation-acknowledge")}.click()`);
  const started = Date.now(); await press("operation-confirm"); await sleep(3000);
  check("timeout: while Git runs, the dialog says it cannot be cancelled and Escape does not close it", /cannot be cancelled/.test(await dialog()) && await ev(`return ${id("operation-cancel")}.disabled`));
  await h.key("Escape", "Escape", 27); await sleep(300);
  check("timeout: Escape during the run closes nothing", await has(".operation-dialog"));
  const told = await wait("!document.querySelector('.operation-dialog')&&document.querySelector('.operation-result')", 150000);
  const said = flat(await h.result()); const seconds = Math.round((Date.now() - started) / 1000);
  check("timeout: after 120 s the result is unknown, never a success", told && /The result of the skip is unknown/.test(said) && /Git was stopped before it finished/.test(said) && !/completed/.test(said) && seconds >= 119 && seconds < 140, `${seconds} s; ${said.slice(0, 260)}`);
  check("timeout: it was run once and the page shows what is really there", called("confirm_operation_action") === 2 && /Cherry-pick in progress/.test(await banner()) && before.refs === snapshot(repo).refs, flat(await banner()).slice(0, 160));
  await shot("timeout-unknown");
  rmSync(join(repo, ".git/hooks/prepare-commit-msg"));
  console.log(`INFO timeout: index.lock left by the stopped Git: ${existsSync(join(repo, ".git/index.lock"))}`);
}

/** US5.1 during and after an operation: push, branches, checkout. */
async function syncGroup() {
  const server = await startGitServer(work, h.env);
  try {
    const seed = fixture("seed"); git(work, "clone", "-q", "--bare", seed, join(work, "remote.git")); git(join(work, "remote.git"), "config", "http.receivepack", "true");
    const repo = join(work, "pushed"); git(work, "clone", "-q", join(work, "remote.git"), repo);
    git(repo, "remote", "set-url", "origin", server.url("remote.git"));
    git(repo, "switch", "-q", "topic"); commit(repo, "Not pushed yet", { "local.txt": "x\n" });
    const remote = () => git(join(work, "remote.git"), "for-each-ref", "--format=%(refname) %(objectname)"); const published = remote();
    await openRepository(repo);
    const push = ".sync-dialog";
    const preparePush = async () => {
      await click(button(".sync-group", "Push…")); await click(button(push, "Prepare preview")); await click(button(push, "Observe remote…"));
      await click(button(push, "Validate confirmation")); await wait(`${button(push, "Confirm push")}`);
    };
    await preparePush();
    run(repo, ["rebase", "main"]);
    check("push prepared before a rebase: the rebase is stopped on its conflict", existsSync(gitPath(repo, "rebase-merge")));
    const during = snapshot(repo);
    await click(button(push, "Confirm push"));
    check("push prepared before a rebase: refused, the remote is untouched", await wait(`/rewriting this branch|stale|changed/i.test(document.querySelector('${push}')?.innerText)`) && remote() === published, flat(await text(`${push}`)).slice(-420));
    check("push prepared before a rebase: the rebase is untouched", changed(during, snapshot(repo)) === "", changed(during, snapshot(repo)));
    await shot("push-refused-during-rebase");
    await escape(); refocus(); await wait("document.querySelector('.operation-banner')");
    check("during a rebase: HEAD is detached, no push of the rebased branch is offered", await ev(`const b=${button(".sync-group", "Push…")};return !b||b.disabled`), flat(await text(".sync-group")).slice(0, 200));

    // A checkout during the rebase.
    await click(`[...document.querySelectorAll('.reference-item')].find((b)=>b.innerText.startsWith('main'))`);
    await click(button(".branch-details", "Switch"));
    const confirmIt = `[...document.querySelectorAll('dialog[open] footer button')].find((b)=>b.textContent.trim()==='Switch branch')`;
    await click(confirmIt);
    await wait("document.querySelector('dialog[open] [role=alert], dialog[open] .error-message')");
    check("checkout during a rebase: refused with its reason, nothing changed", /rebase/i.test(await text("dialog[open]")) && changed(during, snapshot(repo)) === "", flat(await text("dialog[open]")).slice(-260));
    await shot("checkout-refused-during-rebase");
    await escape();

    const aborted = await act("abort");
    check("after Abort: the branch is back", /Rebase aborted/.test(aborted) && git(repo, "rev-parse", "topic") === during.refs.match(/refs\/heads\/topic (\S+)/)[1]);
    await preparePush(); await click(button(push, "Confirm push"));
    check("after Abort: a normal push works again", await wait(`/fast_forwarded/.test(document.querySelector('${push}')?.innerText)`, 30000) && remote().includes(`refs/heads/topic ${head(repo)}`));
    await click(button(push, "Done")); await closed(); // main is still the branch selected in the sidebar
    await click(button(".branch-details", "Switch")); await click(confirmIt);
    check("after recovery: a checkout works again", await onBranch("main") && git(repo, "branch", "--show-current") === "main");
  } finally { server.close(); }
}

await h.main(fileURLToPath(import.meta.url), { head: headGroup, commits: commitsGroup, forged: forgedGroup, "forged-sequences": () => forgeAll(FORGED.slice(4)), owners: ownersGroup, late: lateGroup, answers: answersGroup, merge: mergeGroup, rebase: rebaseGroup, "rebase-stops": stopsGroup, sequences: sequencesGroup, states: statesGroup, keyboard: keyboardGroup, timeout: timeoutGroup, sync: syncGroup });
