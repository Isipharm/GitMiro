// Issue #57, Windows E2E: merge a local or remote-tracking branch into the current one, with or without a merge commit,
// through conflicts, and with local changes, on a real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-57/e2e-merge.mjs <exe> <out-dir> [merge|conflicts|changes]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, banner, button, check, click as clickOnly, closed, commit, create, escape, ev, git, gitConfig, head, main, openRepository, run, shot, text, wait, write } from "../gm112/harness.mjs";

const STAGED = "[aria-label='Staged changes']", UNSTAGED = "[aria-label='Unstaged changes']", DIALOG = "dialog[open]";
const flat = (string) => string.replace(/\s+/g, " ").trim();
const listed = (list) => ev(`return [...document.querySelectorAll(${JSON.stringify(`${list} li`)})].map((li)=>li.innerText.replace(/\\s+/g,' ').replace(/ (Stage|Unstage)( resolution)?$/,'')).join()`);
const said = (activity) => wait(`document.querySelector('.activity').innerText===${JSON.stringify(activity)}`);
const focusOn = (label) => wait(`(document.activeElement?.getAttribute('aria-label')||document.activeElement?.id||document.activeElement?.textContent)===${JSON.stringify(label)}`, 3000);
const alerted = () => ev("return [...document.querySelectorAll('[role=alert]')].map((e)=>e.innerText).join()");
const content = (repo, path) => existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : null;
const state = (repo) => run(repo, ["-c", "core.quotePath=false", "status", "--porcelain", "-uall"]).stdout.trimEnd().split("\n").join();
/** The last commit: its message, then those of its parents. */
const last = (repo) => [git(repo, "log", "-1", "--format=%s"), ...git(repo, "log", "-1", "--format=%P").split(" ").filter(Boolean).map((id) => git(repo, "log", "-1", "--format=%s", id))].join(" < ");
const subjects = () => ev("return [...document.querySelectorAll('.commit-list .commit-subject')].map((e)=>e.textContent).join()");
/** With the focus, as a real click gives it. */
async function click(expression) { await wait(expression); await ev(`${expression}.focus()`); await clickOnly(expression); }
const branch = (name) => `[...document.querySelectorAll('.reference-item')].find((item)=>item.querySelector('.reference-name').textContent===${JSON.stringify(name)})`;
const MERGE = button(".branch-details", "Merge into current…");
const box = (label) => `[...document.querySelectorAll('${DIALOG} label')].find((e)=>e.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;
const FAST = box("Fast-forward"), ASIDE = box("autostash");
/** Opens the dialog of a branch, once it has read the repository. */
async function ask(name) {
  if (!await ev(`return ${branch(name)}?.getAttribute('aria-pressed')==='true'`)) await click(branch(name));
  await click(MERGE);
  await wait(`${button(DIALOG, "Merge branch")}&&!${button(DIALOG, "Merge branch")}.disabled`);
}
const confirm = () => click(button(DIALOG, "Merge branch"));
const refusal = async () => { await wait(`document.querySelector('${DIALOG} [role=alert]')`); return flat(await text(`${DIALOG} [role=alert]`)); };

async function mergeGroup() {
  const repo = create("project", { "f.txt": "base\n", "keep.txt": "base\n" });
  const on = (name, message, files) => { git(repo, "switch", "-qc", name); commit(repo, message, files); git(repo, "switch", "-q", "main"); };
  on("topic", "Topic work", { "f.txt": "topic\n" });
  on("second", "Second work", { "second.txt": "second\n" });
  on("feature/x", "Remote work", { "remote.txt": "remote\n" });
  git(repo, "remote", "add", "origin", "https://example.invalid/project.git");
  git(repo, "update-ref", "refs/remotes/origin/feature/x", "feature/x"); git(repo, "branch", "-qD", "feature/x");
  const base = head(repo), topic = git(repo, "rev-parse", "--short=7", "topic");
  await openRepository(repo);

  await click(branch("main"));
  check("the current branch is not merged into itself", await ev(`const b=${MERGE};return b.disabled&&b.title`) === "main is the current branch.");
  await ask("topic");
  const asked = flat(await text(DIALOG));
  check("the dialog says what is merged into what", asked === `Merge topic into the current branch? topic (${topic}) is merged into main (${base.slice(0, 7)}). If they conflict, the merge stops: resolve the conflicts here, then continue it, or abort it. Refused, with nothing changed, if the repository changes before you confirm. Fast-forward when possible: no merge commit if the current branch has no commit of its own Cancel Merge branch`, asked);
  check("it opens on Cancel, with the fast-forward chosen, and nothing about local changes: there are none", await focusOn("branch-cancel") && await ev(`return ${FAST}.checked&&!${ASIDE}`));
  await escape();
  check("Escape changes nothing and gives the focus back", head(repo) === base && await focusOn("Merge into current…"));
  await ask("topic"); await shot("merge-dialog"); await confirm(); await closed();
  check("a branch only behind moves, without a merge commit", await said("Merged topic into main") && last(repo) === "Topic work < Base" && content(repo, "f.txt") === "topic\n" && state(repo) === "", last(repo));
  await ask("topic"); await confirm(); await closed();
  check("merging it again says that there is nothing to merge", await said("Nothing to merge: every commit is already there") && last(repo) === "Topic work < Base", await text(".activity"));

  // A stash that the page does not know of yet is not taken for local changes that the merge could not put back.
  write(repo, "keep.txt", "terminal\n"); git(repo, "stash", "push", "-qm", "In a terminal");
  await ask("second"); await confirm(); await closed();
  check("both sides have commits: a merge commit", await said("Merged second into main") && last(repo) === "Merge branch 'second' into main < Topic work < Second work" && content(repo, "second.txt") === "second\n", last(repo));
  check("a stash made in a terminal meanwhile is listed, and is no error", /In a terminal/.test(await text("[aria-label='Stashes']")) && await alerted() === "", await alerted());
  check("the history shows it", (await subjects()).startsWith("Merge branch 'second' into main,"), await subjects());
  await ask("origin/feature/x"); await click(FAST); await confirm(); await closed();
  check("a remote branch too", await said("Merged origin/feature/x into main") && last(repo) === "Merge branch 'origin/feature/x' into main < Merge branch 'second' into main < Remote work", last(repo));
  await shot("merge-done");
  git(repo, "switch", "-q", "topic"); await openRepository(repo);
  await ask("main"); await click(FAST); await confirm(); await closed();
  check("without the fast-forward, a merge commit even when the branch could just move", await said("Merged main into topic") && last(repo).startsWith("Merge branch 'main' into topic < Topic work < "), last(repo));
}

async function conflictsGroup() {
  const repo = create("project", { "f.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic work", { "f.txt": "topic\n" }); git(repo, "switch", "-q", "main"); commit(repo, "Main work", { "f.txt": "main\n" });
  const before = head(repo);
  await openRepository(repo);
  await ask("topic"); await confirm(); await closed();
  check("a conflict leads to the screen of the merge in progress", await wait("/^Merge in progress/.test(document.querySelector('.operation-banner')?.innerText)") && /1 conflict/.test(await banner()) && existsSync(join(repo, ".git", "MERGE_HEAD")), flat(await banner()));
  check("it is said, and it is no error", await said("The merge stopped on conflicts: resolve them, then continue or abort it") && await alerted() === "", await alerted());
  await shot("merge-conflict");
  const aborted = await act("abort");
  check("aborted, everything is as before", head(repo) === before && state(repo) === "" && !existsSync(join(repo, ".git", "MERGE_HEAD")), aborted);

  await ask("topic"); await confirm(); await closed();
  await click(button(".operation-banner", "Resolve conflicts")); await wait("document.querySelector('.conflict-blocks')");
  await click(button("[aria-label='Incoming side']", "Keep incoming")); await wait(`document.querySelector('${DIALOG}')`); await click(button(`${DIALOG} footer`, "Keep incoming")); await closed();
  const continued = await act("continue");
  check("resolved then continued, the merge commit is there", await wait("/Merge branch 'topic' into main/.test(document.querySelector('.commit-list')?.innerText)") && last(repo) === "Merge branch 'topic' into main < Main work < Topic work" && content(repo, "f.txt") === "topic\n", `${last(repo)} / ${continued}`);

  git(repo, "switch", "-qc", "hooked", before); commit(repo, "Hooked work", { "hooked.txt": "hooked\n" }); git(repo, "switch", "-q", "main");
  writeFileSync(join(repo, ".git", "hooks", "pre-merge-commit"), "#!/bin/sh\necho 'Refused by the hook' >&2\nexit 1\n", { mode: 0o755 });
  await openRepository(repo);
  await ask("hooked"); await confirm();
  const hooked = await refusal();
  check("a hook refuses the commit: the dialog says why, and that the merge is in progress", /^Refused by the hook .* The merge is in progress, without its commit: continue or abort it$/.test(hooked) && /^Merge in progress main/.test(flat(await banner())), hooked);
  await shot("merge-hook");
  await escape();
  check("it can be aborted", /Merge aborted/.test(await act("abort")) && state(repo) === "" && last(repo) === "Merge branch 'topic' into main < Main work < Topic work");
}

async function changesGroup() {
  const repo = create("project", { ".gitignore": "*.log\n", "f.txt": "base\n", "mine.txt": "base\n", "other.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic work", { "f.txt": "topic\n" });
  git(repo, "switch", "-qc", "with-log"); write(repo, "new.log", "topic\n"); git(repo, "add", "-f", "new.log"); git(repo, "commit", "-qm", "Log work");
  git(repo, "switch", "-q", "main"); commit(repo, "Main work", { "other.txt": "main\n" });
  write(repo, "mine.txt", "mine\n"); git(repo, "add", "mine.txt"); write(repo, "new.txt", "new\n");
  const before = state(repo), start = head(repo);
  await openRepository(repo);

  await ask("topic");
  check("with local changes, the dialog offers to put them aside, as chosen", await ev(`return ${ASIDE}.checked`) && /They come back when it is done or aborted, unstaged for most\. If they conflict with it, they stay in the stash\./.test(flat(await text(DIALOG))), flat(await text(DIALOG)));
  await shot("merge-changes");
  await click(ASIDE);
  check("left in place, the dialog says what Git does then", /They stay in place\. Git refuses the merge if it touches one of them, or if some are staged\./.test(flat(await text(DIALOG))), flat(await text(DIALOG)));
  await confirm();
  const refused = await refusal();
  check("Git refuses, and nothing changed", /mine\.txt/.test(refused) && head(repo) === start && state(repo) === before, refused);
  await click(button(DIALOG, "Reload")); await wait(`!${button(DIALOG, "Merge branch")}.disabled`);
  await click(ASIDE); await confirm(); await closed();
  check("put aside, they come back after the merge", await said("Merged topic into main") && last(repo) === "Merge branch 'topic' into main < Main work < Topic work" && content(repo, "mine.txt") === "mine\n" && content(repo, "f.txt") === "topic\n" && await listed(UNSTAGED) === "Modified mine.txt,Added new.txt" && await listed(STAGED) === "", `${last(repo)} / ${await listed(UNSTAGED)}`);
  check("nothing is left in the stash", git(repo, "stash", "list") === "" && /No stash\./.test(await text("[aria-label='Stashes']")));

  write(repo, "new.log", "precious\n");
  await ask("with-log"); await confirm();
  const lost = await refusal();
  check("an ignored file in the way is never overwritten", lost === "The merge would overwrite new.log. Commit, move or discard what is there first. Nothing was changed" && content(repo, "new.log") === "precious\n", lost);
  await shot("merge-refused");
  await escape();

  git(repo, "switch", "-qc", "clash", "topic"); commit(repo, "Clash", { "mine.txt": "clash\n" });
  git(repo, "switch", "-q", "main"); write(repo, "mine.txt", "mine\n"); await openRepository(repo);
  // Without an identity, Git stops once the changes are aside, and leaves them there.
  const identity = readFileSync(gitConfig, "utf8"), dirty = state(repo);
  writeFileSync(gitConfig, identity.replace(/\[user\][^[]*/, "[user]\n\tuseConfigOnly = true\n"));
  await ask("clash"); await confirm();
  const unknown = await refusal();
  writeFileSync(gitConfig, identity);
  check("when Git stops halfway, the changes are back", /Please tell me who you are/.test(unknown) && !/stash/.test(unknown) && state(repo) === dirty && content(repo, "mine.txt") === "mine\n" && git(repo, "stash", "list") === "" && !existsSync(join(repo, ".git", "MERGE_AUTOSTASH")), unknown);
  await click(button(DIALOG, "Reload")); await wait(`!${button(DIALOG, "Merge branch")}.disabled`);
  await confirm(); await closed();
  check("a change that conflicts with the merge stays in the stash, and the page says so", await said("Merged clash into main") && await wait("/^Your local changes could not be put back as they were: they stay in the stash\\. Resolve and stage the conflicts\\.$/.test(document.querySelector('.status-column [role=alert]')?.innerText)") && last(repo).startsWith("Merge branch 'clash' into main <") && git(repo, "show", "stash@{0}:mine.txt") === "mine" && /autostash/.test(await text("[aria-label='Stashes']")), `${await alerted()} / ${last(repo)} / ${await text("[aria-label='Stashes']")}`);
  check("the conflict is there to resolve", /^Conflicts without an operation main 1 conflict/.test(flat(await banner())), flat(await banner()));
  await shot("merge-kept");
}

await main(fileURLToPath(import.meta.url), { merge: mergeGroup, conflicts: conflictsGroup, changes: changesGroup });
