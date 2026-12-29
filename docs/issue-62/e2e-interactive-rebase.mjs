// Issue #62, Windows E2E: the commits after one of the history, made again in another order and way, on a real Tauri executable
// and real Git repositories (harness of GM-112). The mouse is the one of the WebView's DevTools, never that of the desktop.
// Usage: node docs/issue-62/e2e-interactive-rebase.mjs <exe> <out-dir> [steps|stops]
import { fileURLToPath } from "node:url";
import { DIALOG, UNSTAGED, UP_TO_DATE, act, alerted, banner, box, button, cdp, check, choose as pick, clickOn as click, closed, commit, content, create, escape, ev, flat, focusOn, git, has, head, id, key, listed, main, menu, openMore, openRepository, refusal, said, shot, state, subjects, text, type, wait, write } from "../gm112/harness.mjs";

const ACTIONS = ".commit-actions", LIST = `${DIALOG} .rebase-steps`, ACTION = "Interactive rebase…", CONFIRM = button(DIALOG, "Rebase commits");
const short = (id) => id.slice(0, 7);
const named = (label) => `[...document.querySelectorAll('${LIST} [aria-label]')].find((e)=>e.getAttribute('aria-label').startsWith(${JSON.stringify(label)}))`;
const handle = (subject) => named(`Move “${subject}”`), choice = (subject) => named(`What becomes of “${subject}”`);
const select = async (id) => { await click(`document.querySelector('#history-commit-${id} button')`); await wait(`${UP_TO_DATE}&&${button(ACTIONS, "Checkout")}`); };
/** Opens the dialog on the commits after `id`, once it has read them. */
const ask = async (id) => { if (!await ev(`return document.querySelector('#history-commit-${id} button')?.getAttribute('aria-pressed')==='true'`)) await select(id); await openMore(ACTIONS); await pick(ACTION); await wait(`document.querySelector('${LIST}')`); };
const confirm = async () => { await click(CONFIRM); await closed(); };
/** What the dialog shows for each commit, like `pick One`. */
const steps = () => ev(`return [...document.querySelectorAll('${LIST} li')].map((li)=>li.querySelector('select').value+' '+(li.querySelector('textarea')?.value??li.querySelector('span').textContent)).join()`);
const choose = async (subject, action) => { await ev(`const e=${choice(subject)};e.focus();e.value='${action}';e.dispatchEvent(new Event('change',{bubbles:true}))`); await wait(`${choice(subject)}.value==='${action}'`); };
const retype = async (subject, message) => { await ev(`const e=${choice(subject)}.closest('li').querySelector('textarea');e.focus();e.select()`); await cdp("Input.insertText", { text: message }); };
const middle = (subject) => ev(`const r=${handle(subject)}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}`);
/** Drags a commit until the pointer is `offset` pixels away from the middle of another. */
async function drag(subject, other, offset) {
  const from = await middle(subject), to = await middle(other), mouse = (kind, y, buttons) => cdp("Input.dispatchMouseEvent", { type: kind, x: from.x, y, button: "left", buttons, clickCount: kind === "mouseMoved" ? 0 : 1 });
  await mouse("mousePressed", from.y, 1);
  for (let step = 1; step <= 8; step++) await mouse("mouseMoved", from.y + (to.y + offset - from.y) * step / 8, 1);
  const during = await ev(`return document.querySelector('${LIST} .rebase-dragged')?.innerText??''`);
  await mouse("mouseReleased", to.y + offset, 0);
  return await wait(`!document.querySelector('${LIST} .rebase-dragged')`) && during;
}
const messages = (repo, base) => git(repo, "log", "--reverse", "--format=%B%x00", `${base}..HEAD`).split("\0").map((message) => message.trim()).filter(Boolean).join(" | ");

function project() {
  const repo = create("project", { "f.txt": "base\n" }), base = head(repo);
  for (const name of ["One", "Two", "Three"]) commit(repo, `${name}\n\nWhy ${name.toLowerCase()}`, { [`${name.toLowerCase()}.txt`]: `${name}\n` });
  commit(repo, "#4 Four", { "f.txt": "four\n" });
  return { repo, base };
}

async function stepsGroup() {
  const { repo, base } = project(), before = head(repo);
  await openRepository(repo);
  await select(before);
  await openMore(ACTIONS); const last = await menu(); await escape();
  check("nothing comes after HEAD: the last commit does not offer it", last.includes("Revert…") && !last.includes(ACTION), last);

  await ask(base);
  const asked = flat(await text(`${DIALOG} h2`) + " " + await text(`${DIALOG} #branch-body`));
  check("the dialog says what is made again, and where", asked === `Rebase the commits after ${short(base)} Reorder the commits by dragging, and pick what happens to each one. They are made again on top of “${short(base)} Base”, the first of the list first, without the merge commits. At a commit to edit, or if one conflicts, the rebase stops: change the commit or resolve the conflicts here, then continue it, skip the commit, or abort it. The commits get new ids: those that were already pushed then need a force push. Refused, with nothing changed, if the repository changes before you confirm.`, asked);
  check("it lists the commits, the oldest first, all picked", await steps() === "pick One,pick Two,pick Three,pick #4 Four", await steps());
  check("it opens on Cancel, and their whole message is there to read", await focusOn("branch-cancel") && await ev(`return document.querySelector('${LIST} span').title`) === "One\n\nWhy one\n");
  await escape();
  check("Escape changes nothing and gives the focus back", head(repo) === before && await focusOn("More actions"));

  await ask(base); await confirm();
  check("all picked, nothing changes, and it says so", await said("Nothing to rebase: the commits are the same") && head(repo) === before, await text(".activity"));

  await ask(base);
  const during = await drag("#4 Four", "One", -4);
  check("a commit is dragged to the top", await steps() === "pick #4 Four,pick One,pick Two,pick Three" && /#4 Four/.test(during), `${await steps()} / ${flat(during)}`);
  await drag("#4 Four", "Two", 4);
  check("then down again", await steps() === "pick One,pick Two,pick #4 Four,pick Three", await steps());
  await ev(`${handle("Two")}.focus()`); await key("ArrowUp", "ArrowUp", 38);
  check("the arrow keys move it too, and its handle keeps the focus", await steps() === "pick Two,pick One,pick #4 Four,pick Three" && await focusOn("Move “Two”, 1 of 4"), await steps());
  await key("ArrowUp", "ArrowUp", 38); await key("ArrowDown", "ArrowDown", 40); await key("ArrowUp", "ArrowUp", 38);
  check("it stops at the ends of the list", await steps() === "pick Two,pick One,pick #4 Four,pick Three" && await focusOn("Move “Two”, 1 of 4"), await steps());

  const off = (subject) => ev(`return [...${choice(subject)}.options].filter((o)=>o.disabled).map((o)=>o.value).join()`);
  check("the first commit has none to go into", await off("Two") === "squash,fixup" && await off("One") === "", await off("Two"));
  await choose("One", "squash"); await choose("Two", "drop");
  check("nor has the next one once the first is dropped: it cannot be confirmed", await ev(`return ${CONFIRM}.disabled`) && /No commit above “One” stays for it to go into\./.test(await text(DIALOG)), await text(`${DIALOG} [role=status].error-message`));
  await choose("Two", "reword"); await retype("Two", "");
  check("nor a commit without a message", await ev(`return ${CONFIRM}.disabled`) && /“Two” needs a message\./.test(await text(DIALOG)));
  await retype("Two", "#2 Second\n\n# Why\nBecause"); await choose("#4 Four", "squash"); await choose("Three", "drop");
  check("the new message is typed in place", await steps() === "reword #2 Second\n\n# Why\nBecause,squash One,squash #4 Four,drop Three" && await ev(`return !${CONFIRM}.disabled`), await steps());
  await shot("dialog"); await confirm();
  check("the commits are made again as chosen", await said(`Rebased main onto ${short(base)}`) && messages(repo, base) === "#2 Second\n\n# Why\nBecause\n\nOne\n\nWhy one\n\n#4 Four", messages(repo, base));
  check("the files and the history follow", content(repo, "f.txt") === "four\n" && content(repo, "one.txt") === "One\n" && content(repo, "three.txt") === null && state(repo) === "" && await subjects() === "#2 Second,Base", await subjects());
  await shot("done");

  commit(repo, "Five", { "five.txt": "five\n" }); commit(repo, "Six", { "six.txt": "six\n" }); write(repo, "f.txt", "mine\n");
  await openRepository(repo); await ask(base);
  check("with local changes, they are put aside unless one says otherwise", await ev(`return ${box("Put the local changes aside during the rebase (autostash)")}.checked`), flat(await text(DIALOG)));
  await choose("Five", "drop"); await ev(`${handle("Six")}.focus()`); await key("ArrowUp", "ArrowUp", 38);
  write(repo, "six.txt", "changed since\n"); await click(CONFIRM);
  const stale = await refusal();
  check("a repository changed since is refused", /changed since/.test(stale) && messages(repo, base).endsWith("| Five | Six"), stale);
  await click(button(DIALOG, "Reload")); await wait(`document.querySelector('${LIST}')&&!document.querySelector('${DIALOG} [role=alert]')`);
  check("read again, the choices about the same commits stay", await steps() === "pick #2 Second,pick Six,drop Five", await steps());
  await confirm();
  check("the local changes are back", await said(`Rebased main onto ${short(base)}`) && await subjects() === "Six,#2 Second,Base" && state(repo) === " M f.txt, M six.txt" && content(repo, "f.txt") === "mine\n", `${await subjects()} / ${state(repo)}`);

  git(repo, "checkout", "-q", "."); await openRepository(repo);
  await ask(base); await choose("#2 Second", "drop"); await choose("Six", "drop"); await confirm();
  check("every commit can be dropped", await said(`Rebased main onto ${short(base)}`) && head(repo) === base && await subjects() === "Base", await subjects());
}

async function stopsGroup() {
  const { repo, base } = project(), before = head(repo);
  await openRepository(repo);
  await ask(base); await choose("One", "edit"); await choose("Two", "squash"); await choose("Three", "reword"); await retype("Three", "Third");
  await shot("edit-dialog"); await confirm();
  check("it stops to edit a commit, which is no error", await said("The rebase stopped to edit a commit: amend it if needed, then continue or abort it") && /^Rebase in progress/.test(await banner()) && await alerted() === "" && !await has("#commit-back"), `${await text(".activity")} / ${flat(await banner())}`);
  await shot("edit-stop");
  write(repo, "one.txt", "changed\n"); git(repo, "add", "one.txt");
  await type("commit-message", "One, changed"); await click(button(".commit-composer", "Amend commit")); await wait("/HEAD moved|HEAD has moved/.test(document.body.innerText)");
  const continued = await act("continue");
  check("amended and continued, the next ones go into it as it is now", messages(repo, base) === "One, changed\n\nTwo\n\nWhy two | Third | #4 Four" && content(repo, "one.txt") === "changed\n" && state(repo) === "", `${messages(repo, base)} / ${continued}`);
  check("the history shows it", await wait(`[...document.querySelectorAll('.commit-list .commit-subject')].map((e)=>e.textContent).join()==='#4 Four,Third,One, changed,Base'`), await subjects());

  git(repo, "reset", "-q", "--hard", before); commit(repo, "Five", { "f.txt": "five\n" });
  const start = head(repo), conflicting = async () => {
    await openRepository(repo); await ask(base);
    for (let at = 0; at < 4; at++) { await ev(`${handle("Five")}.focus()`); await key("ArrowUp", "ArrowUp", 38); }
    await choose("One", "fixup"); await choose("Three", "drop"); await choose("#4 Four", "drop"); await confirm();
    return said("The rebase stopped on conflicts: resolve them, then continue or abort it");
  };
  check("a commit that conflicts stops it", await conflicting() && await listed(UNSTAGED) === "Conflicting f.txt" && await alerted() === "", await listed(UNSTAGED));
  await shot("conflict");
  await click(id("operation-resolve")); await wait("document.querySelector('.conflict-blocks')");
  await click(button("[aria-label='Incoming side']", "Keep incoming")); await wait(`document.querySelector('${DIALOG}')`); await click(button(`${DIALOG} footer`, "Keep incoming")); await closed();
  const resolved = await act("continue");
  check("resolved and continued, the rest follows", messages(repo, base) === "Five | Two\n\nWhy two" && content(repo, "f.txt") === "five\n" && content(repo, "one.txt") === "One\n" && content(repo, "three.txt") === null, `${messages(repo, base)} / ${resolved}`);

  git(repo, "reset", "-q", "--hard", start); await conflicting();
  const aborted = await act("abort");
  check("aborted, the branch is as before", head(repo) === start && state(repo) === "", aborted);
}

await main(fileURLToPath(import.meta.url), { steps: stepsGroup, stops: stopsGroup });
