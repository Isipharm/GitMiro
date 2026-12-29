// Issue #109, Windows E2E: the history as in the original app: a first row for what is not committed, its filters, the column of
// the graph, and what a narrow window gives up. On a real Tauri executable and real Git repositories (harness of GM-112).
// Clicks, moves, the wheel and keys are real events inside the page.
// Usage: node docs/issue-109/e2e-history.mjs <exe> <out-dir> [changes|filters|graph|sizes]
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, UNSTAGED, alerted, branch, button, cdp, check, choose, chooseOn, clickOn as click, commit, create, escape, ev, flat, gainFocus, git, has, head, key, main, menu, openMenu, openRepository, run, said, shot, sleep, text, theme, wait, work, write } from "../gm112/harness.mjs";
import { rowMenu } from "../gm112/row-menu.mjs";

const PENDING = "document.querySelector('.pending-row')", LIST = "document.querySelector('.commit-history')";
const li = (subject) => `[...document.querySelectorAll('.commit-list li')].find((li)=>li.querySelector('.commit-subject').textContent===${JSON.stringify(subject)})`;
const row = (subject) => `${li(subject)}.querySelector('.commit-subject')`;
const pill = (title) => `document.querySelector('.history-filter[title=${JSON.stringify(title)}]')`;
const size = async (width, height) => { await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(200); };
const focused = (expression) => wait(`document.activeElement===${expression}`, 3000);
const enter = () => key("Enter", "Enter", 13, { text: "\r" });
const tab = () => key("Tab", "Tab", 9);
const place = (expression) => ev(`const r=${expression}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
const mouse = (type, at, more) => cdp("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1, ...more });
/** A real click, wherever the page has put what is there. */
async function press(expression) { const at = await place(expression); await mouse("mousePressed", at); await mouse("mouseReleased", at); }
/** The lines and the node that the graph draws in a row. */
const lines = (expression) => ev(`return [...${expression}.querySelectorAll('.commit-graph path')].map((e)=>e.getAttribute('d')).join()`);
const lane = (subject) => ev(`const e=${li(subject)}.querySelector('.commit-graph :is(circle,rect)');return e.matches('rect')?+e.getAttribute('x')+5:+e.getAttribute('cx')`);
/** The commits that the filters keep. */
const kept = () => ev("return [...document.querySelectorAll('.commit-list li:not(.commit-dimmed) .commit-subject')].map((e)=>e.textContent).join()");
const filtered = (title, label) => click(pill(title)).then(() => choose(label));

async function changes() {
  const repo = create("project", { "a.txt": "1\n", "b.txt": "1\n", "gone.txt": "1\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "On topic", { "a.txt": "topic\n" }); commit(repo, "Last of topic", { "c.txt": "1\n" });
  git(repo, "switch", "-q", "main");
  await openRepository(repo);
  check("nothing to commit: no row for it, and the last commit of the branch starts its lane", !await has(".pending-row") && await lane("Last of topic") === 18);

  write(repo, "a.txt", "2\n"); write(repo, "b.txt", "2\n"); write(repo, "new.txt", "1\n"); rmSync(join(repo, "gone.txt"));
  await gainFocus(); await wait(PENDING);
  check("the first row says what is not committed, and how many files of each kind", flat(await text(".pending-row")) === "Uncommitted changes Modified 2 Added 1 Removed 1", flat(await text(".pending-row")));
  check("a sign shows for each kind", await ev("return [...document.querySelectorAll('.pending-counts .status-kind')].map((e)=>getComputedStyle(e,'::after').content[1]).join('')") === "MAD", await ev("return [...document.querySelectorAll('.pending-counts .status-kind')].map((e)=>getComputedStyle(e,'::after').content).join('')"));
  check("it is the row chosen while the changes show", await ev(`return ${PENDING}.getAttribute('aria-pressed')`) === "true");
  await wait(`${li("Last of topic")}.querySelector('circle').getAttribute('cx')==='36'`);
  check("its line goes down to the last commit of the branch, beside the commits of others", await lane("On topic") === 36 && /M 18 0 V 40/.test(await lines(li("Last of topic"))) && /M 18 0 V 40/.test(await lines(li("On topic"))) && await lane("Base") === 18, await lines(li("Last of topic")));
  await shot("changes");

  await press(row("On topic")); await wait("document.querySelector('.commit-details h2')?.textContent==='On topic'");
  check("a commit chosen, it is no longer the row chosen", await ev(`return ${PENDING}.getAttribute('aria-pressed')`) === "false");
  await press(PENDING);
  check("a click on it shows the changed files", await wait("!document.querySelector('.commit-details')&&document.getElementById('commit-message')") && await ev(`return ${PENDING}.getAttribute('aria-pressed')`) === "true");
  await click(row("On topic")); await wait("document.querySelector('.commit-details')");
  await ev("document.getElementById('history-search-open').focus()"); await tab();
  check("the keyboard goes to it before the commits", await focused(PENDING));
  await enter();
  check("Enter there shows the changed files too", await wait("!document.querySelector('.commit-details')"));
  await ev(`${PENDING}.focus()`); await tab();
  check("then to the first commit", await focused("document.querySelector('.commit-list .commit-subject')"));

  await openMenu(PENDING);
  check("its menu puts the changes aside", await menu() === "Stash all changes, Stash with message…", await menu());
  await escape(); await wait("!document.querySelector('.context-menu')");
  await chooseOn(PENDING, "Stash with message…");
  check("a message is asked for, ready to type", await wait(`document.activeElement===document.querySelector('${DIALOG} #stash-message')`, 5000));
  await escape();
  check("closed, the focus is on the row that led there", await focused(PENDING));
  await chooseOn(PENDING, "Stash all changes");
  check("put aside, the row goes and the stash is the first one", await wait("!document.querySelector('.pending-row')&&document.querySelector('.commit-list .ref-stash')") && git(repo, "status", "--porcelain") === "" && git(repo, "stash", "list").split("\n").length === 1);

  // Stopped operations: the row stays even when nothing is left to commit.
  commit(repo, "On main", { "a.txt": "main\n" }); run(repo, ["merge", "topic"]); await gainFocus();
  check("a merge that is stopped is said there, with its conflicts", await wait(`${PENDING}?.innerText.startsWith('Pending changes to merge')`) && /Conflict\w* 1/.test(flat(await text(".pending-row"))), flat(await text(".pending-row")));
  git(repo, "merge", "--abort"); git(repo, "switch", "-q", "topic"); run(repo, ["rebase", "main"]); await gainFocus();
  check("so is a rebase", await wait(`${PENDING}?.innerText.startsWith('Pending changes to rebase')`), flat(await text(".pending-row")));
  check("HEAD, which has no branch, is named on its commit", await wait(`${li("On main")}?.querySelector('.ref-current')?.innerText==='HEAD'`));
  git(repo, "checkout", "-q", "--ours", "a.txt"); git(repo, "add", "a.txt"); await gainFocus();
  check("with nothing left to commit it still shows", await wait("document.querySelector('.pending-counts')?.innerText.trim()===''") && await ev(`return ${PENDING}.innerText.trim()`) === "Pending changes to rebase");
  // Its line needs the lane that the graph only keeps for changes.
  git(repo, "rebase", "--abort"); git(repo, "switch", "-qc", "newer", "main"); commit(repo, "Newer", { "d.txt": "1\n" }); git(repo, "switch", "-q", "main");
  run(repo, ["merge", "--no-commit", "--no-ff", "-s", "ours", "topic"]); await gainFocus();
  check("without any change, no line goes to a commit that is not its own", await wait(`${PENDING}?.innerText.trim()==='Pending changes to merge'&&${li("Newer")}`) && await lines(PENDING) === "" && await lane("Newer") === 18, await lines(PENDING));
  check("no error", !/could not|error/i.test(await alerted()), await alerted());
}

/** A commit of so many days ago, by that author. */
function commitAgo(repo, message, days, author) {
  const when = `@${Math.floor(Date.now() / 1000 - days * 86400) - 60} +0000`;
  const done = run(repo, ["commit", "-q", "--allow-empty", "-m", message, `--author=${author} <${author.toLowerCase()}@example.invalid>`, `--date=${when}`], { GIT_COMMITTER_DATE: when });
  if (done.status) throw Error(done.stderr);
}

async function filters() {
  const repo = create("project", { "f.txt": "1\n" });
  commitAgo(repo, "Long ago", 400, "Ann"); git(repo, "branch", "start"); git(repo, "tag", "old");
  commitAgo(repo, "Last month", 20, "Bob"); commitAgo(repo, "This week", 3, "Ann"); git(repo, "branch", "topic"); commitAgo(repo, "Today", 0, "Bob");
  git(repo, "switch", "-q", "topic"); commitAgo(repo, "Today on topic", 0, "Ann"); git(repo, "switch", "-q", "main"); write(repo, "f.txt", "2\n");
  await openRepository(repo);
  const all = await kept();
  check("no filter at first", await ev("return [...document.querySelectorAll('.history-filter')].map((e)=>e.innerText).join()") === "All branches,Author,Date" && all.split(",").length === 6, all);
  await click(pill("Filter by branch"));
  check("the branches", await menu() === "All branches, main, start, topic", await menu());
  await choose("topic");
  check("only the commits of a branch stay bright", await wait(`${li("Today")}.className.includes('commit-dimmed')`) && await kept() === "Today on topic,This week,Last month,Long ago,Base", await kept());
  check("the filter says it, and so does the side panel", await ev(`return ${pill("Filter by branch")}.innerText`) === "topic" && await ev(`return ${branch("topic")}.getAttribute('aria-pressed')`) === "true" && await focused(pill("Filter by branch")));
  await click(branch("start"));
  check("a branch chosen in the side panel is the one of the filter", await wait(`${pill("Filter by branch")}.innerText==='start'`) && await kept() === "Long ago,Base", await kept());
  await filtered("Filter by branch", "All branches");
  check("all the branches again", await kept() === all, await kept());

  await click(pill("Filter by author"));
  check("the authors of the commits, in order", /^Any author, Ann, Bob/.test(await menu()), await menu());
  await choose("Bob");
  check("only the commits of an author", await wait(`${li("This week")}.className.includes('commit-dimmed')`) && await kept() === "Today,Last month", await kept());
  // With the keyboard, over the first one.
  await ev(`${pill("Filter by date")}.focus()`); await enter(); await wait("document.querySelector('.context-menu')");
  check("the periods", await menu() === "Any date, Last 24 hours, Last 7 days, Last 30 days", await menu());
  await key("ArrowDown", "ArrowDown", 40); await key("ArrowDown", "ArrowDown", 40); await enter();
  check("the filters add up, and the keyboard chooses them too", await wait(`${pill("Filter by date")}.innerText==='Last 7 days'`) && await kept() === "Today" && await focused(pill("Filter by date")), await kept());
  await shot("filters");
  await click(`document.querySelector(${JSON.stringify(`${UNSTAGED} [aria-label="View diff for f.txt"]`)})`); await wait("document.querySelector('.diff-line')"); await escape(); await wait(LIST);
  check("they stay when a diff opens then closes", await kept() === "Today" && await ev(`return ${pill("Filter by author")}.innerText`) === "Bob");
  await filtered("Filter by author", "Any author"); await filtered("Filter by date", "Any date");
  check("and go one after the other", await kept() === all, await kept());
  await filtered("Filter by author", "Bob"); await filtered("Filter by date", "Last 7 days");
  await click("document.querySelector('.tag-group .reference-item')"); await click(button(DIALOG, "Show commit in history"));
  check("the commit of a tag shows whatever the filters were", await wait("document.querySelector('.commit-details h2')?.textContent==='Long ago'") && await kept() === all, await kept());
  await filtered("Filter by author", "Ann"); await openRepository(repo);
  check("a repository that is opened again has none", await kept() === all, await kept());
}

async function graph() {
  const repo = create("project", { "f.txt": "1\n" });
  for (let i = 0; i < 9; i++) { git(repo, "switch", "-qc", `lane-${i}`, "main"); commit(repo, `Lane ${i}`, { [`${i}.txt`]: "1\n" }); }
  git(repo, "switch", "-q", "main"); for (let i = 0; i < 40; i++) commit(repo, `Commit ${i}`, { "g.txt": `${i}\n` });
  write(repo, "f.txt", "2\n");
  await openRepository(repo); await size(1280, 720);
  const EDGE = "document.querySelector('.pane-edge-graph')", BAR = "document.querySelector('.graph-scroll')";
  const width = () => ev("return `${Math.round(document.querySelector('.commit-list .commit-graph').getBoundingClientRect().width)} px`");
  const shift = () => ev(`return ${LIST}.style.getPropertyValue('--graph-shift')`);
  /** How far the graph of a row is from the left of its column. */
  const moved = (expression) => ev(`return new DOMMatrix(getComputedStyle(${expression}.querySelector('.commit-graph g')).transform).e`);
  check("the graph has the width of the original app", await width() === "80 px", await width());
  check("wider than its column, it has a bar of its own", await ev(`return ${BAR}.scrollWidth>${BAR}.clientWidth`));
  const at = await place(row("Commit 39"));
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 60, deltaY: 0 });
  await wait(`${BAR}.scrollLeft>=60`, 3000);
  check("the wheel moves it to the side, in every row at once", await shift() === "-60px" && await moved(li("Commit 39")) === -60 && await moved(PENDING) === -60 && await ev(`return ${LIST}.scrollTop`) === 0, await shift());

  const from = await place(EDGE);
  await mouse("mousePressed", from); await mouse("mouseMoved", { x: from.x + 70, y: from.y }, { buttons: 1 }); await mouse("mouseMoved", { x: from.x + 140, y: from.y }, { buttons: 1 }); await mouse("mouseReleased", { x: from.x + 140, y: from.y });
  check("its edge gives it another width", await width() === "220 px", await width());
  check("all of it then shows, without a bar", await wait(`${BAR}.scrollWidth<=${BAR}.clientWidth&&${LIST}.style.getPropertyValue('--graph-shift')==='0px'`, 3000) && await moved(li("Commit 39")) === 0, await shift());
  await shot("graph-wide");
  await ev(`${EDGE}.focus()`); await key("ArrowLeft", "ArrowLeft", 37);
  check("so does the keyboard", await width() === "204 px", await width());
  await openRepository(repo); await size(1280, 720);
  check("the width is kept", await width() === "204 px", await width());
  await press(`${li("Commit 39")}.querySelector('circle')`);
  check("a click on a commit of the graph chooses it", await wait("document.querySelector('.commit-details h2')?.textContent==='Commit 39'"));
  check("its author is in the tooltip", /^\S.* <.+@.+>$/.test(await ev(`return ${li("Commit 39")}.querySelector('circle title').textContent`)));

  check("at the top, nothing leads there", !await has(".history-top"));
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...await place(LIST), deltaX: 0, deltaY: 700 });
  check("further down, a button does", await wait("document.querySelector('.history-top')?.innerText.trim()==='Scroll to top'", 3000));
  await shot("graph-scrolled");
  await press("document.querySelector('.history-top')");
  check("it goes back to the top, and gives the focus to the first row", await wait(`${LIST}.scrollTop===0&&!document.querySelector('.history-top')`, 3000) && await focused(PENDING));
}

/** The lowest contrast of the texts of the history and of the side panel on what is behind them, as the page mixes its colors. A word
 * that is only for the readers of a screen has a sign in its place. */
const contrast = () => ev(`const context=new OffscreenCanvas(1,1).getContext('2d',{willReadFrequently:true});
  const light=(colors)=>{for(const color of colors){context.fillStyle=color;context.fillRect(0,0,1,1)}
    const [r,g,b]=[...context.getImageData(0,0,1,1).data].map((v)=>(v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b};
  let least=[99,''];
  for(const e of document.querySelectorAll('.history-view *,.reference-sidebar *')){
    if(e.getBoundingClientRect().width<3||![...e.childNodes].some((n)=>n.nodeType===3&&n.data.trim()))continue;
    const own=getComputedStyle(e),shown=parseFloat(own.fontSize)?own:['::before','::after'].map((sign)=>getComputedStyle(e,sign)).find(({content})=>content!=='none');
    if(!shown)continue;
    const behind=[];for(let n=e;n;n=n.parentElement)behind.unshift(getComputedStyle(n).backgroundColor);
    const [high,low]=[light(behind),light([...behind,shown.color])].sort((a,b)=>b-a),ratio=(high+.05)/(low+.05);if(ratio<least[0])least=[ratio,e.className+' '+e.textContent]}
  return least`);

async function sizes() {
  const repo = create("project", { "f.txt": "1\n" });
  const LONG = "feature/a-long-name-for-a-branch/that-takes-all-the-room-it-finds/in-the-row-of-its-commit";
  commit(repo, "Followed", { "f.txt": "2\n" }); git(repo, "tag", "v1"); git(repo, "branch", "topic"); git(repo, "update-ref", "refs/remotes/origin/main", head(repo));
  git(repo, "switch", "-qc", LONG); commit(repo, "A message that is long enough to be cut when the window has no room for the whole of it", { "f.txt": "3\n" }); git(repo, "switch", "-q", "main");
  write(repo, "f.txt", "aside\n"); git(repo, "stash", "push", "-q", "-m", "Aside"); write(repo, "f.txt", "4\n");
  await openRepository(repo); await wait("document.querySelector('.commit-list .ref-stash')");
  await ev("document.querySelectorAll('.reference-title[aria-expanded=false]').forEach((title)=>title.click())");

  /** What shows beside the message, in every row. */
  const columns = () => ev(`const wide=(selector)=>[...document.querySelectorAll('.commit-list '+selector)].every((e)=>e.getBoundingClientRect().width>20);
    return [['author','.commit-by'],['date','.commit-meta .row-tip'],['hash','code'],['graph','.commit-graph']].filter(([,selector])=>wide(selector)).map(([name])=>name).join()`);
  /** What is wrong: a message without its room, what one cannot reach, a page that scrolls. */
  const wrong = () => ev(`const found=[];
    for(const e of document.querySelectorAll('.commit-list .commit-subject'))if(e.getBoundingClientRect().width<109)found.push('no room for '+e.textContent);
    for(const e of document.querySelectorAll('.history-view :is(.history-filter,.history-button,.pending-row)')){const r=e.getBoundingClientRect(),view=document.querySelector('.history-panel').getBoundingClientRect();if(r.width<16||r.left<view.left-1||r.right>view.right+1)found.push(e.title||e.innerText)}
    if(document.documentElement.scrollWidth>innerWidth||document.documentElement.scrollHeight>innerHeight||document.documentElement.scrollTop)found.push('the page scrolls');
    return found.join()`);
  for (const [width, height, shown] of [[1720, 960, "author,date,hash,graph"], [1100, 720, "author,date,hash,graph"], [1000, 720, "author,date,graph"], [800, 560, "author,date,hash,graph"], [720, 480, "author,date,graph"], [367, 480, "graph"]]) {
    await size(width, height);
    check(`${width} x ${height}: the message keeps its room, nothing is out of reach`, await wrong() === "", `${await wrong()} history ${await ev("return document.querySelector('.history-panel').offsetWidth")} px`);
    check(`${width} x ${height}: beside the message`, await columns() === shown, await columns());
    await shot(`size-${width}`);
  }

  // The menu of the keyboard is that of the commit, even with the name of a branch in the middle of its row.
  await size(1720, 960);
  const { openRowMenu, closeRowMenu } = rowMenu(cdp, ev, wait), long = "A message that is long enough to be cut when the window has no room for the whole of it";
  const inside = await ev(`const r=${row(long)}.closest('li').getBoundingClientRect();return document.elementsFromPoint(r.left+r.width/2,r.top+r.height/2).some((e)=>e.matches('.ref-chip'))`);
  await openRowMenu(row(long));
  check("a long name in the middle of a row does not take the menu of its commit", inside && /Check out…/.test(await menu()) && !/Switch to…/.test(await menu()), `${inside}, ${await menu()}`);
  await closeRowMenu();
  await openMenu(`${li(long)}.querySelector('.ref-chip')`);
  check("a right click on the name has the menu of the branch", /^Switch to…/.test(await menu()), await menu());
  await escape(); await wait("!document.querySelector('.context-menu')");

  const beside = "feature/beside-the-others";
  git(repo, "branch", beside); git(repo, "worktree", "add", "-q", join(work, "beside"), beside); await gainFocus();
  check("in the side panel, what is said of a branch gives way to its name", await wait(`${branch(beside)}?.textContent.includes('worktree')`)
    && await ev(`const row=${branch(beside)},name=row.querySelector('.reference-name');return name.scrollWidth<=name.clientWidth&&row.scrollWidth<=row.clientWidth`));

  for (const scheme of ["light", "dark"]) {
    await theme(scheme);
    for (const subject of ["On main: Aside", "Followed", long]) {
      await press(row(subject)); await wait("document.querySelector('.commit-details')");
      const [ratio, where] = await contrast();
      check(`${scheme}, "${subject.slice(0, 16)}" chosen: every text can be read`, ratio >= 4.5, `${ratio.toFixed(2)}:1 ${where}`);
    }
    await filtered("Filter by branch", "topic"); await mouse("mouseMoved", await place(row("Followed")), { button: "none" });
    const [ratio, where] = await contrast();
    check(`${scheme}, with a filter and the pointer on a row: every text can be read`, ratio >= 4.5, `${ratio.toFixed(2)}:1 ${where}`);
    await filtered("Filter by branch", "All branches");
  }
}

await main(fileURLToPath(import.meta.url), { changes, filters, graph, sizes });
