// Issue #58, Windows E2E: rebases the current branch onto a local or remote-tracking one, through conflicts, and with local
// changes, on a real Tauri executable and real Git repositories (harness of GM-112). It starts at the click (issue #130).
// Usage: node docs/issue-58/e2e-rebase.mjs <exe> <out-dir> [rebase|conflicts|changes]
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGED, UNSTAGED, act, alerted, banner, branch, check, chooseOn, clickOn as click, commit, content, create, failure, flat, focusOn, git, head, id, last, listed, main, openRepository, openWith, said, shot, state, subjects, text, wait, whyNot, write } from "../gm112/harness.mjs";

const REBASE = "Rebase current onto it";
const rebase = (name) => chooseOn(branch(name), REBASE);
/** The commits of the current branch, the last one first. */
const log = (repo) => git(repo, "log", "--format=%s").split("\n").join();

async function rebaseGroup() {
  const repo = create("project", { "f.txt": "base\n" });
  const on = (name, message, files) => { git(repo, "switch", "-qc", name, "main"); commit(repo, message, files); git(repo, "switch", "-q", "main"); };
  on("topic", "Topic work", { "f.txt": "topic\n" });
  on("side", "Side work", { "side.txt": "side\n" });
  on("feature/x", "Remote work", { "remote.txt": "remote\n" });
  git(repo, "remote", "add", "origin", "https://example.invalid/project.git");
  git(repo, "update-ref", "refs/remotes/origin/feature/x", "feature/x"); git(repo, "branch", "-qD", "feature/x");
  commit(repo, "Main work", { "main.txt": "main\n" }); git(repo, "merge", "-q", "--no-edit", "side");
  const side = git(repo, "rev-parse", "side");
  await openRepository(repo);

  check("the current branch is not rebased onto itself: its menu does not offer it", await whyNot(branch("main"), REBASE) === null);
  await rebase("topic");
  check("the commits are made again on top of the branch, without the merge commit", await said("Rebased main onto topic") && ["Side work,Main work,Topic work,Base", "Main work,Side work,Topic work,Base"].includes(log(repo)) && content(repo, "f.txt") === "topic\n" && state(repo) === "", log(repo));
  check("only the current branch moved", git(repo, "rev-parse", "side") === side && git(repo, "symbolic-ref", "--short", "HEAD") === "main");
  check("the history shows them", (await subjects()).startsWith(log(repo).split(",").slice(0, 2).join()), await subjects());
  check("the focus is back on the branch", await focusOn("topic"));
  await shot("rebase-done");
  const done = head(repo);
  await rebase("topic");
  check("rebasing it again says that there is nothing to rebase", await said("Nothing to rebase: every commit is already there") && head(repo) === done, await text(".activity"));
  await rebase("origin/feature/x");
  check("onto a remote branch too", await said("Rebased main onto origin/feature/x") && log(repo).endsWith("Topic work,Remote work,Base"), log(repo));
}

async function conflictsGroup() {
  const repo = create("project", { "f.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic work", { "f.txt": "topic\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "First", { "f.txt": "main\n" }); commit(repo, "Second", { "second.txt": "second\n" });
  const before = head(repo);
  await openRepository(repo);
  await rebase("topic");
  check("a conflict leads to the screen of the rebase in progress", await wait("/^Rebase in progress/.test(document.querySelector('.operation-banner')?.innerText)") && /1 conflict/.test(await banner()) && existsSync(join(repo, ".git", "rebase-merge")), flat(await banner()));
  check("it is said, and it is no error", await said("The rebase stopped on conflicts: resolve them, then continue or abort it") && await alerted() === "", await alerted());
  await shot("rebase-conflict");
  const aborted = await act("abort");
  check("aborted, everything is as before", head(repo) === before && state(repo) === "" && !existsSync(join(repo, ".git", "rebase-merge")), aborted);

  await rebase("topic");
  const skipped = await act("skip");
  check("the commit can be skipped", log(repo) === "Second,Topic work,Base" && content(repo, "f.txt") === "topic\n" && state(repo) === "", `${log(repo)} / ${skipped}`);

  git(repo, "reset", "-q", "--hard", before); await openRepository(repo);
  await rebase("topic");
  await click(id("operation-resolve")); await wait("document.querySelector('.conflict-blocks')");
  write(repo, "f.txt", "both\n"); git(repo, "add", "f.txt"); await openRepository(repo);
  const continued = await act("continue");
  check("resolved then continued, the rebase ends", log(repo) === "Second,First,Topic work,Base" && content(repo, "f.txt") === "both\n" && state(repo) === "", `${log(repo)} / ${continued}`);
}

async function changesGroup() {
  const repo = create("project", { ".gitignore": "*.log\n", "f.txt": "base\n", "mine.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Topic work", { "f.txt": "topic\n" });
  git(repo, "switch", "-qc", "with-log"); write(repo, "new.log", "topic\n"); git(repo, "add", "-f", "new.log"); git(repo, "commit", "-qm", "Log work");
  git(repo, "switch", "-q", "main"); commit(repo, "Main work", { "other.txt": "main\n" });
  write(repo, "mine.txt", "mine\n"); git(repo, "add", "mine.txt"); write(repo, "new.txt", "new\n");
  const before = state(repo), start = head(repo);
  await openWith({ auto_stash_on_merge: false }, repo);
  await rebase("topic");
  const refused = await failure();
  check("the local changes left in place, Git refuses, and nothing changed", /cannot rebase/.test(refused) && head(repo) === start && state(repo) === before, refused);
  await openWith({ auto_stash_on_merge: true }, repo);
  await rebase("topic");
  check("put aside, they come back after the rebase", await said("Rebased main onto topic") && last(repo) === "Main work < Topic work" && content(repo, "mine.txt") === "mine\n" && await listed(UNSTAGED) === "Modified mine.txt,Added new.txt" && await listed(STAGED) === "" && git(repo, "stash", "list") === "", `${last(repo)} / ${await listed(UNSTAGED)}`);

  write(repo, "new.log", "precious\n");
  await rebase("with-log");
  const lost = await failure();
  check("an ignored file in the way is never overwritten", lost === "The rebase would overwrite new.log. Commit, move or discard what is there first. Nothing was changed" && content(repo, "new.log") === "precious\n", lost);

  git(repo, "switch", "-qc", "clash", "topic"); commit(repo, "Clash", { "mine.txt": "clash\n" });
  git(repo, "switch", "-q", "main"); write(repo, "mine.txt", "mine\n"); await openRepository(repo);
  await rebase("clash");
  check("a change that conflicts with the branch stays in the stash, and the page says so", await said("Rebased main onto clash") && await wait("/^Your local changes could not be put back as they were: they stay in the stash\\. Resolve and stage the conflicts\\.$/.test(document.querySelector('.status-column [role=alert]')?.innerText)") && last(repo) === "Main work < Clash" && git(repo, "show", "stash@{0}:mine.txt") === "mine", `${await alerted()} / ${last(repo)}`);
}

await main(fileURLToPath(import.meta.url), { rebase: rebaseGroup, conflicts: conflictsGroup, changes: changesGroup });
