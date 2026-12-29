// Issue #60, Windows E2E: what a commit of the history offers: going to it, a new branch there, its changes made again or
// undone, and moving the current branch to it, on a real Tauri executable and real Git repositories (harness of GM-112).
// Usage: node docs/issue-60/e2e-commit-actions.mjs <exe> <out-dir> [commit|conflicts|reset]
import { fileURLToPath } from "node:url";
import { DIALOG, STAGED, UNSTAGED, UP_TO_DATE, act, alerted, banner, box, branch, button, check, choose, clickOn as click, closed, commit, content, create, escape, ev, flat, focusOn, git, has, head, id, last, listed, main, menu, openMore, openRepository, refusal, said, shot, state, subjects, text, type, wait, write } from "../gm112/harness.mjs";

const DETAILS = ".commit-details", ACTIONS = ".commit-actions";
const GO = ["Checkout", "Check out commit"], NEW = ["New branch from here…", "Create and switch"], PICK = ["Cherry-pick", "Cherry-pick commit"],
  REVERT = ["Revert…", "Revert commit"], RESET = ["Reset to it…", "Reset"];
const short = (id) => id.slice(0, 7);
const row = (id) => `document.querySelector('#history-commit-${id} button')`;
const confirm = ([, verb]) => click(button(DIALOG, verb));
const select = async (id) => {
  if (!await ev(`return ${row(id)}?.getAttribute('aria-pressed')==='true'`)) await click(row(id));
  await wait(`${UP_TO_DATE}&&${button(DETAILS, "Copy hash")}&&document.querySelector('${DETAILS} h2')`);
};
/** Opens the dialog of an action on a commit, which has a button or is under its "…", once it has read the repository. */
const ask = async (id, [action, verb]) => {
  await select(id);
  if ([GO, PICK].some(([label]) => label === action)) await click(button(ACTIONS, action)); else { await openMore(ACTIONS); await choose(action); }
  await wait(`${button(DIALOG, verb)}&&(!${button(DIALOG, verb)}.disabled||document.querySelector('#branch-name:not(:disabled)'))`);
};
/** What the commit or the stash shown offers: its buttons, then the menu of its "…", and why one is off. */
const offered = async () => {
  const buttons = await ev(`return [...document.querySelectorAll('${ACTIONS} button:not([aria-haspopup])')].map((b)=>b.textContent+(b.disabled?' ('+b.title+')':'')).join(', ')`);
  await openMore(ACTIONS); const more = await menu(); await escape();
  return `${buttons} | ${more}`;
};

async function commitGroup() {
  const repo = create("project", { "f.txt": "base\n", "mine.txt": "base\n" }), base = head(repo);
  git(repo, "switch", "-qc", "topic"); const topic = commit(repo, "Topic work", { "f.txt": "topic\n" });
  git(repo, "switch", "-qc", "side", "main"); commit(repo, "Side work", { "side.txt": "side\n" });
  git(repo, "switch", "-q", "main"); git(repo, "merge", "-q", "--no-ff", "-m", "Merge side", "side"); const merge = head(repo);
  write(repo, "mine.txt", "stashed\n"); git(repo, "stash", "push", "-qm", "Aside"); write(repo, "mine.txt", "mine\n");
  await openRepository(repo);

  await select(topic);
  check("a commit offers its actions", await offered() === "Checkout, Cherry-pick | New branch from here…, New tag… | Interactive rebase…, Revert…, Reset to it… | Copy hash", await offered());
  await select(merge);
  const why = " (Only a commit with one parent has changes of its own: not a merge, nor the first commit.)";
  check("a merge cannot be made again nor undone, and nothing comes after the last commit", await offered() === `Checkout, Cherry-pick${why} | New branch from here…, New tag… | Revert…${why}, Reset to it… | Copy hash`, await offered());
  await click("document.querySelector('[aria-label=Stashes] .reference-item')"); await wait(`document.querySelector('[aria-label="Stash details"] h2')`);
  check("a stash offers its own actions only", await offered() === "Apply stash, Pop stash | Copy hash, Delete…", await offered());

  await ask(topic, PICK);
  const asked = flat(await text(DIALOG));
  check("the dialog says what is made again, and where", asked === `Cherry-pick ${short(topic)}? The changes of “${short(topic)} Topic work” are made again on main (${short(merge)}), by a new commit. If they conflict, the cherry-pick stops: resolve the conflicts here, then continue it, or abort it. The local changes stay in place. Git refuses the cherry-pick if it touches one of them, or if some are staged. Refused, with nothing changed, if the repository changes before you confirm. Cancel Cherry-pick commit`, asked);
  check("it opens on Cancel", await focusOn("branch-cancel"));
  await shot("cherry-pick-dialog"); await escape();
  check("Escape changes nothing and gives the focus back", head(repo) === merge && await focusOn("Cherry-pick"));
  await ask(topic, PICK); await confirm(PICK); await closed();
  check("the changes are made again by a new commit", await said(`Cherry-picked ${short(topic)}`) && last(repo) === "Topic work < Merge side" && content(repo, "f.txt") === "topic\n", last(repo));
  check("the local changes stay, and the commit too", state(repo) === " M mine.txt" && await has("#commit-back"), state(repo));
  check("the history shows it", (await subjects()).startsWith("Topic work,"), await subjects());
  const picked = head(repo);
  await ask(topic, PICK); await confirm(PICK); await closed();
  check("again, there is nothing to do", await said("Nothing to cherry-pick: its changes are already there") && head(repo) === picked, await text(".activity"));

  await ask(picked, REVERT);
  check("the dialog says what is undone", flat(await text(DIALOG)).includes(`The changes of “${short(picked)} Topic work” are undone on main (${short(picked)}), by a new commit.`), flat(await text(DIALOG)));
  await confirm(REVERT); await closed();
  check("the changes are undone by a new commit", await said(`Reverted ${short(picked)}`) && last(repo) === "Revert \"Topic work\" < Topic work" && content(repo, "f.txt") === "base\n" && state(repo) === " M mine.txt", last(repo));

  await ask(topic, NEW);
  check("the dialog of a new branch says where it starts", flat(await text(DIALOG)).startsWith(`Create a branch The new branch starts at “${short(topic)} Topic work” and becomes the current branch.`), flat(await text(DIALOG)));
  await type("branch-name", "from-topic"); await confirm(NEW); await closed();
  check("a branch starts there", await said("Created from-topic and switched to it") && git(repo, "symbolic-ref", "--short", "HEAD") === "from-topic" && head(repo) === topic && state(repo) === " M mine.txt" && await wait(branch("from-topic")), state(repo));

  await ask(base, GO);
  check("the dialog says that HEAD is then on no branch", flat(await text(DIALOG)).startsWith(`Check out ${short(base)}? HEAD moves to “${short(base)} Base”, on no branch: create one there before committing.`), flat(await text(DIALOG)));
  await shot("checkout-dialog"); await confirm(GO); await closed();
  check("HEAD goes to the commit", await said(`Checked out ${short(base)}`) && head(repo) === base && !git(repo, "branch", "--show-current") && state(repo) === " M mine.txt" && await wait(`document.body.innerText.includes('Detached HEAD at ${short(base)}')`), state(repo));
  await shot("checkout-done");
}

async function conflictsGroup() {
  const repo = create("project", { "f.txt": "base\n", "other.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); const topic = commit(repo, "Topic work", { "f.txt": "topic\n" });
  git(repo, "switch", "-q", "main"); const first = commit(repo, "First", { "f.txt": "first\n" }); commit(repo, "Second", { "f.txt": "second\n" });
  const before = head(repo);
  await openRepository(repo);
  for (const [name, id, action] of [["Cherry-pick", topic, PICK], ["Revert", first, REVERT]]) {
    await ask(id, action); await confirm(action); await closed();
    check(`a conflict leads to the screen of the ${name.toLowerCase()} in progress`, await wait(`/^${name} in progress/.test(document.querySelector('.operation-banner')?.innerText)`) && /1 conflict/.test(await banner()), flat(await banner()));
    check("it is said, it is no error, and the conflicts are in view", await said(`The ${name.toLowerCase()} stopped on conflicts: resolve them, then continue or abort it`) && await alerted() === "" && !await has("#commit-back") && !await has(".operation-result") && await listed(UNSTAGED) === "Conflicting f.txt", `${await alerted()} ${await listed(UNSTAGED)}`);
    await shot(`${name.toLowerCase()}-conflict`);
    await ask(id, RESET); await confirm(RESET); const other = await refusal(); await escape();
    check("nothing else can be done from a commit meanwhile", other === `A ${name.toLowerCase()} is in progress: finish or abort it before changing branches. Nothing was changed`, other);
    const aborted = await act("abort");
    check("aborted, the branch is as before", head(repo) === before && state(repo) === "", aborted);
  }

  await ask(first, REVERT); await confirm(REVERT); await closed();
  await click(id("operation-resolve")); await wait("document.querySelector('.conflict-blocks')");
  await click(button("[aria-label='Incoming side']", "Keep incoming")); await wait(`document.querySelector('${DIALOG}')`); await click(button(`${DIALOG} footer`, "Keep incoming")); await closed();
  const continued = await act("continue");
  check("resolved then continued, the commit is there", last(repo) === "Revert \"First\" < Second" && content(repo, "f.txt") === "base\n" && state(repo) === "", `${last(repo)} / ${continued}`);

  write(repo, "other.txt", "staged\n"); git(repo, "add", "other.txt"); await openRepository(repo);
  const dirty = state(repo), start = head(repo);
  await ask(first, PICK); await confirm(PICK);
  const refused = await refusal();
  check("with something staged, Git refuses, and nothing changed", /would be overwritten/.test(refused) && head(repo) === start && state(repo) === dirty, refused);
  await escape();
}

async function resetGroup() {
  const repo = create("project", { ".gitignore": "*.log\n", "f.txt": "base\n", "mine.txt": "base\n" }), base = head(repo);
  const one = commit(repo, "One", { "one.txt": "one\n" }), two = commit(repo, "Two", { "two.txt": "two\n" });
  const change = () => { write(repo, "f.txt", "staged\n"); git(repo, "add", "f.txt"); write(repo, "mine.txt", "mine\n"); write(repo, "new.txt", "new\n"); };
  const again = async () => { git(repo, "reset", "-q", "--hard", two); change(); await openRepository(repo); };
  change(); await openRepository(repo);

  await ask(base, RESET);
  const asked = flat(await text(DIALOG));
  check("the dialog says where the branch goes, and which commits it leaves", asked === `Reset to ${short(base)}? main moves from ${short(two)} to “${short(base)} Base”. Refused, with nothing changed, if the repository changes before you confirm. Soft reset Keep the changes in the index (staged) Mixed reset Keep the changes (unstaged) Hard Discard all the changes These 2 commits are on no other branch nor tag: Git only keeps them for a while (reflog). ${short(two)} Two ${short(one)} One Cancel Reset`, asked);
  check("mixed by default, on Cancel", await ev(`return ${box("Mixed")}.checked`) && await focusOn("branch-cancel"));
  await click(box("Hard"));
  check("hard, it lists the files whose changes are lost, and warns", /The local changes of these 2 files are lost\. This cannot be undone\. f\.txt mine\.txt Cancel Reset$/.test(flat(await text(DIALOG))) && await ev(`return ${button(DIALOG, "Reset")}.matches('.button-danger')`), flat(await text(DIALOG)));
  await shot("reset-hard");
  write(repo, "f.txt", "changed since\n"); await confirm(RESET);
  const stale = await refusal();
  check("a file changed since is not lost", /changed since/.test(stale) && head(repo) === two && content(repo, "f.txt") === "changed since\n", stale);
  await click(button(DIALOG, "Reload")); await wait(`${button(DIALOG, "Reset")}&&!${button(DIALOG, "Reset")}.disabled`); await confirm(RESET); await closed();
  check("hard: the branch, the index and the files go there; the new file stays", await said(`Reset to ${short(base)}`) && head(repo) === base && git(repo, "branch", "--show-current") === "main" && state(repo) === "?? new.txt" && content(repo, "f.txt") === "base\n" && await subjects() === "Base", `${state(repo)} / ${await subjects()}`);

  await again(); await ask(one, RESET); await click(box("Soft")); await confirm(RESET); await closed();
  check("soft: the changes of the commits are staged", await said(`Reset to ${short(one)}`) && head(repo) === one && state(repo) === "M  f.txt, M mine.txt,A  two.txt,?? new.txt", state(repo));
  await click("document.getElementById('commit-back')");
  check("and so the page shows them", await listed(STAGED) === "Modified f.txt,Added two.txt" && await listed(UNSTAGED) === "Modified mine.txt,Added new.txt", `${await listed(STAGED)} / ${await listed(UNSTAGED)}`);
  await again(); write(repo, "f.txt", "staged, then changed\n"); await ask(one, RESET);
  check("mixed, it names the file whose staged version is lost", /The staged version of this file is lost: only the one on disk stays\. f\.txt Cancel Reset$/.test(flat(await text(DIALOG))), flat(await text(DIALOG)));
  await shot("reset-mixed"); await confirm(RESET); await closed();
  check("mixed: nothing is staged, and no file changed", await said(`Reset to ${short(one)}`) && head(repo) === one && state(repo) === " M f.txt, M mine.txt,?? new.txt,?? two.txt" && content(repo, "f.txt") === "staged, then changed\n", state(repo));

  await again(); git(repo, "branch", "kept"); git(repo, "stash", "push", "-qu"); await openRepository(repo);
  await ask(base, RESET); await click(box("Hard"));
  check("nothing to lose: the dialog says so", /Hard Discard all the changes There are no local changes to lose\. Cancel Reset$/.test(flat(await text(DIALOG))), flat(await text(DIALOG)));
  await confirm(RESET); await closed(); await said(`Reset to ${short(base)}`);
  write(repo, "two.txt", "precious\n"); await openRepository(repo);
  await ask(two, RESET); await click(box("Hard")); await confirm(RESET);
  const refused = await refusal();
  check("a file that Git does not know is never overwritten", refused === "The reset would overwrite two.txt. Commit, move or discard what is there first. Nothing was changed" && head(repo) === base && content(repo, "two.txt") === "precious\n", refused);
  await shot("reset-refused"); await escape();
}

await main(fileURLToPath(import.meta.url), { commit: commitGroup, conflicts: conflictsGroup, reset: resetGroup });
