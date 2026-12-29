// Issue #63, Windows E2E: a diff side by side, with the whole file, its syntax colors, and images before and after, on a real
// Tauri executable and real Git repositories (harness of GM-112). The clicks and keys are events inside the page. No image is
// really opened in another application, which would take the user's screen: the call of the page is caught.
// Usage: node docs/issue-63/e2e-diff-view.mjs <exe> <out-dir> [layouts|large|images]
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { STAGED, UNSTAGED, UP_TO_DATE, button, cdp, check, click, clickOn, closed, commit, content, create, ev, flat, focusOn, gainFocus, git, has, head, key, main, openRepository, run, said, shot, sleep, text, wait, work, write } from "../gm112/harness.mjs";

const named = (label) => `document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)})`;
const file = (list, path) => `document.querySelector(${JSON.stringify(`${list} [aria-label="View diff for ${path}"]`)})`;
/** Nothing is being read, and the lines around the hunks are there: those up to 1000 px from the view come with the next frame. */
const READY = `${UP_TO_DATE}&&!/Loading/.test(document.querySelector('.file-diff-view').innerText)&&![...document.querySelectorAll('.diff-hunks-content > div:empty')].some((e)=>{const r=e.getBoundingClientRect(),v=e.closest('.diff-hunks').getBoundingClientRect();return r.bottom>v.top-1000&&r.top<v.bottom+1000})`;
const loaded = (path) => wait(`document.querySelector('.file-diff-heading h2')?.textContent===${JSON.stringify(path)}&&${READY}`);
async function open(list, path) { await clickOn(file(list, path)); if (!await loaded(path)) throw Error(`no diff of ${path}: ${await text(".history-panel")}`); }
const choice = (label) => `[...document.querySelectorAll('.diff-choice label')].find((e)=>e.innerText.trim()===${JSON.stringify(label)})?.querySelector('input')`;
const chosen = () => ev("return [...document.querySelectorAll('.diff-choice label')].filter((e)=>e.querySelector('input').checked).map((e)=>e.innerText.trim()).join()");
async function choose(label) { await clickOn(choice(label)); await wait(READY); }
/** The lines shown, as `old new sign text`, a line of each side being joined by a bar. */
const LINE = "((e)=>[...e.children].slice(1).map((c)=>c.textContent).join(' '))";
const lines = (selector = ".diff-line") => ev(`return [...document.querySelectorAll(${JSON.stringify(selector)})].map(${LINE})`);
const rows = () => ev(`return [...document.querySelectorAll('.diff-row')].map((row)=>[...row.children].map(${LINE}).join(' | '))`);
const checkbox = (label) => `[...document.querySelectorAll('.diff-line input')].find((e)=>e.getAttribute('aria-label').startsWith(${JSON.stringify(label)}))`;
const inView = (expression) => ev(`const v=document.querySelector('.diff-hunks').getBoundingClientRect(),r=${expression}.getBoundingClientRect();return r.top>=v.top-1&&r.top<v.bottom`);
const diff = (repo, ...args) => run(repo, ["diff", "--unified=0", ...args]).stdout.split("\n").filter((line) => /^[-+](?![-+])/.test(line)).join("\n");

const CODE = `using System;

namespace Shop;

/// <summary>What a customer asked for.</summary>
public class Order
{
    private readonly List<Line> lines = new();

    /* Prices are in cents:
       they are never rounded. */
    [Required]
    public int Total => lines.Sum(line => line.Price * line.Count);

    public void Add(Line line)
    {
        if (line is null) throw new ArgumentNullException(nameof(line));
        lines.Add(line);
    }

${Array.from({ length: 40 }, (_, index) => `    public string Field${index + 1} { get; set; } = "for ${index + 1}"; // field ${index + 1}`).join("\n")}

    public bool IsEmpty()
    {
        return lines.Count == 0;
    }
}
`;

async function layoutsGroup() {
  const repo = create("project", { "src/Order.cs": CODE, "crlf.ts": "let a = 1;\r\nlet b = 2;\r\nlet c = 3;\r\nlet d = 4;\r\nlet e = 5;", "gone.txt": "gone\n", "notes.txt": "one\n" });
  const changed = CODE.replace("private readonly List<Line> lines = new();", "private readonly List<Line> lines = [];\n    private readonly string id;")
    .replace("        lines.Add(line);\n", "").replace("        return lines.Count == 0;", "        var none = lines.Count == 0;\n        return none; // no line");
  write(repo, "src/Order.cs", changed);
  write(repo, "crlf.ts", "let a = 1;\r\nlet b = 2;\r\nlet c = 3;\r\nlet d = 4;\r\nlet e = 6;");
  write(repo, "new.ts", "const fresh = true;\n"); rmSync(join(repo, "gone.txt"));
  await openRepository(repo);

  await open(UNSTAGED, "src/Order.cs");
  check("a diff opens in one column, with its changes only", await chosen() === "Unified,Changes only" && !await has(".diff-row") && await ev("return document.querySelectorAll('.diff-hunk').length") === 3, await chosen());
  const words = (kind) => ev(`return [...new Set([...document.querySelectorAll('.syntax-${kind}')].map((e)=>e.textContent.trim()))]`);
  const keywords = await words("keyword");
  check("the words of the language are colored, not those of a text or a name", ["public", "private", "readonly", "return", "string", "class"].every((word) => keywords.includes(word)) && !keywords.includes("for"), keywords.join());
  check("nor those of what changed in a line, which are marked instead", !keywords.includes("var") && (await words("changed")).includes("var none ="), (await words("changed")).join());
  const comments = await words("comment");
  check("so are the comments, on several lines too", ["/* Prices are in cents:", "they are never rounded. */", "// no line"].every((comment) => comments.includes(comment)), comments.join(" "));
  await shot("unified");

  await choose("Split");
  const pairs = await rows();
  check("side by side: what is removed on the left, what is added on the right, the rest on both", pairs.includes("8 -     private readonly List<Line> lines = new(); | 8 +     private readonly List<Line> lines = [];")
    && pairs.includes(" | 9 +     private readonly string id;") && pairs.includes("18 -         lines.Add(line); | ") && pairs.includes("10       /* Prices are in cents: | 11       /* Prices are in cents:"), pairs.slice(2, 6).join("\n"));
  check("the focus stays on the choice", await ev(`return document.activeElement===${choice("Split")}`));
  await shot("split");

  // The keyboard alone: from the buttons of the first hunk to its first line, then the button below.
  await ev(`${named("Discard hunk 1 of 3")}.focus()`);
  await key("Tab", "Tab", 9); await key("Tab", "Tab", 9);
  check("Tab goes from a hunk to its lines, the left one first", await focusOn("Removed line 8:     private readonly List<Line> lines = new();"));
  await key("Enter", "Enter", 13); await key("Tab", "Tab", 9); await key(" ", "Space", 32);
  check("lines are selected on each side", await ev("return [...document.querySelectorAll('.diff-line-selected')].length") === 2 && await has(".diff-row > .diff-added.diff-line-selected"));
  await click(button(".diff-toolbar", "Stage selected lines (2)"));
  check("only these lines are staged", await said("Staged 2 lines of src/Order.cs") && diff(repo, "--cached") === "-    private readonly List<Line> lines = new();\n+    private readonly List<Line> lines = [];", diff(repo, "--cached"));
  await loaded("src/Order.cs");
  check("the view stays side by side", await chosen() === "Split,Changes only" && await has(".diff-row"));
  await click(checkbox("Added line 9:")); await click(button(".diff-toolbar", "Discard…"));
  await click(button("dialog[open] footer", "Discard")); await closed();
  check("a line is discarded from there too", await wait("/^Discarded 1 line/.test(document.querySelector('.activity').innerText)") && content(repo, "src/Order.cs") === changed.replace("    private readonly string id;\n", ""));

  await loaded("src/Order.cs"); await choose("Whole file");
  const whole = content(repo, "src/Order.cs").split("\n").slice(0, -1);
  const right = async () => (await rows()).map((row) => row.split(" | ")[1]).filter((side) => side).map((side) => side.replace(/^(\d+) [ +] /, "$1:"));
  check("the whole file: every line, with its number", JSON.stringify(await right()) === JSON.stringify(whole.map((line, index) => `${index + 1}:${line}`)), (await right()).length + " of " + whole.length);
  check("the attributes are colored", (await words("annotation")).join() === "[Required]", (await words("annotation")).join());
  check("the change that was read is still in view", await inView("document.querySelector('.diff-hunk')"));
  await shot("split-whole");
  await click(named("Stage hunk 1 of 2"));
  check("a hunk is staged from the whole file, and no other", await said("Staged hunk 1 of src/Order.cs") && diff(repo, "--", "src/Order.cs") === "-        return lines.Count == 0;\n+        var none = lines.Count == 0;\n+        return none; // no line", diff(repo, "--", "src/Order.cs"));
  await loaded("src/Order.cs");
  check("then the next hunk has the focus, in view, in the whole file", await focusOn("Stage hunk 1 of 1") && await wait(`document.querySelectorAll('.diff-row').length===${whole.length}`) && (await right()).length === whole.length && await inView("document.querySelector('.diff-hunk')"));

  // A window that gets the focus reads the repository again: nothing moves when nothing changed.
  await ev("document.querySelector('.diff-hunks').scrollTop=333;document.querySelector('.diff-hunk').marked=true");
  await gainFocus(); await sleep(1500);
  check("the same diff read again keeps its place", await ev("const v=document.querySelector('.diff-hunks');return v.scrollTop===333&&v.querySelector('.diff-hunk').marked===true"));

  // Text selected with the mouse, on the left side.
  await ev("document.querySelector('.diff-hunk').scrollIntoView({block:'center'})");
  const at = (index) => ev(`const r=document.querySelectorAll('.diff-hunk .diff-row')[${index}].firstElementChild.querySelector('.diff-text').getBoundingClientRect();return {x:r.left+2,y:r.top+8}`);
  const from = await at(1), to = await at(3);
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...from, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...to, button: "left", buttons: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 });
  const selected = await ev("return getSelection().toString()");
  check("a selection of text stays on its side", selected.trimEnd() === "    public bool IsEmpty()\n    {", JSON.stringify(selected));

  await open(STAGED, "src/Order.cs");
  await click(checkbox("Removed line 18:")); await click(button(".diff-toolbar", "Unstage selected lines (1)"));
  check("a line is unstaged from the whole file, side by side", await said("Unstaged 1 line of src/Order.cs") && !/lines\.Add/.test(diff(repo, "--cached")), diff(repo, "--cached"));

  await open(UNSTAGED, "new.ts");
  check("a new file has one version: no choice, one column", !await has(".diff-choice") && !await has(".diff-row") && (await lines()).join() === " 1 + const fresh = true;" && await has(".diff-toolbar"), (await lines()).join());
  await open(UNSTAGED, "gone.txt");
  check("so does a deleted one", !await has(".diff-choice") && !await has(".diff-row") && (await lines()).join() === "1  - gone", (await lines()).join());

  await open(UNSTAGED, "crlf.ts"); await wait("document.querySelectorAll('.diff-row').length===5"); // the whole file comes after its changes
  const crlf = await rows();
  check("carriage returns and a missing last newline show on each side", crlf[0] === "1   let a = 1;␍ | 1   let a = 1;␍" && crlf.at(-2) === "5 - let e = 5; | 5 + let e = 6;" && await ev("return [...document.querySelectorAll('.diff-no-newline')].length") === 2, crlf.join("\n"));

  // Kept for the files of a commit and of a stash, and after a restart.
  const base = head(repo);
  git(repo, "stash", "-q"); commit(repo, "Later", { "src/Order.cs": changed, "crlf.ts": "let z;\n" });
  await openRepository(repo);
  await clickOn(`document.querySelector('#history-commit-${head(repo)} button')`); await clickOn(named("View diff for src/Order.cs")); await loaded("src/Order.cs");
  check("the choices are kept, for a commit too, which is only read", await chosen() === "Split,Whole file" && (await right()).length === changed.split("\n").length - 1 && !await has(".diff-line input") && !await has(".diff-toolbar"), await chosen());
  await choose("Unified");
  const numbers = (await lines()).map((line) => line.split(" ").slice(0, 2).map(Number));
  check("in one column, the whole file has the numbers of both versions", numbers.filter(([, added]) => added).every(([, added], index) => added === index + 1) && numbers.filter(([old]) => old).every(([old], index) => old === index + 1) && numbers.length === changed.split("\n").length - 1 + 3, String(numbers.length));
  await shot("commit-whole");
  await clickOn("document.querySelector('.stash-list button, [aria-label=\"Stashes\"] li button')"); await clickOn(named("View diff for crlf.ts")); await loaded("crlf.ts");
  check("and for a stash", await chosen() === "Unified,Whole file" && (await lines()).length === 6 && base.length === 40, (await lines()).join("\n"));

  // The smallest window.
  await choose("Split"); await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  check("in the smallest window, nothing is cut", await ev("const v=document.querySelector('.diff-hunks');return v.scrollWidth<=v.clientWidth&&[...document.querySelectorAll('.diff-choice')].every((e)=>e.getBoundingClientRect().right<=v.getBoundingClientRect().right)"));
  await shot("narrow");
  await cdp("Emulation.clearDeviceMetricsOverride");
}

async function largeGroup() {
  const long = Array.from({ length: 12000 }, (_, index) => `const value${index + 1} = "for ${index + 1}";`);
  const huge = `${"y".repeat(99)}\n`.repeat(6000);
  // Changes far apart, between lines that wrap side by side.
  const far = Array.from({ length: 5000 }, (_, index) => `line ${index + 1}${index % 3 ? "" : ", long enough to wrap when the other version stands next to it"}`);
  const edited = far.flatMap((line, index) => (index % 1000 === 500 ? [`changed ${index + 1}`, "added", "more"] : [line]));
  const repo = create("project", { "Unified.txt": `${far.join("\n")}\n`, "Split.txt": `${far.join("\n")}\n`, "long.ts": `${long.join("\n")}\n`, "huge.txt": huge, "wide.js": `a\n${"var x=1;".repeat(40000)}\nb\n1\n2\n3\n4\n5\n6\n`, "empty.txt": `${"\n".repeat(500000)}end\n` });
  write(repo, "long.ts", `${long.with(5999, "changed").join("\n")}\n`); write(repo, "huge.txt", `${huge}more\n`);
  write(repo, "wide.js", content(repo, "wide.js").replace("6\n", "six\n")); write(repo, "empty.txt", `${"\n".repeat(500000)}END\n`);
  await openRepository(repo);
  await ev("new PerformanceObserver((list)=>{window.longest=Math.max(window.longest||0,...list.getEntries().map((e)=>e.duration))}).observe({type:'longtask'})");
  const longest = async () => { await sleep(300); return Math.round(await ev("const t=window.longest||0;window.longest=0;return t")); };
  await ev("setTimeout(()=>{const end=performance.now()+300;while(performance.now()<end);})"); await sleep(300);
  const seen = await longest(); check("a freeze of the page is measured", seen >= 300, `${seen} ms`);

  for (const layout of ["Unified", "Split"]) {
    await open(UNSTAGED, "long.ts"); await choose("Changes only"); await choose(layout); await longest();
    const start = Date.now(); await choose("Whole file"); const time = Date.now() - start;
    const block = await longest();
    const shown = await ev("return document.querySelectorAll('.diff-line').length");
    check(`${layout}: a file of 12 000 lines shows whole without a freeze`, block < 1000 && shown < 3000 && await inView("document.querySelector('.diff-hunk')"), `${time} ms, longest task ${block} ms, ${shown} lines rendered`);
    await ev("const v=document.querySelector('.diff-hunks');v.scrollTop=v.scrollHeight"); await sleep(500);
    await ev("const v=document.querySelector('.diff-hunks');v.scrollTop=v.scrollHeight"); await sleep(200);
    const last = await ev("return [...document.querySelectorAll('.diff-line')].at(-1).innerText.replace(/\\s+/g,' ').trim()");
    check(`${layout}: its last line is there`, last.startsWith('12000 ') && last.includes("const value12000") && await longest() < 1000, last);
  }
  // What is in the middle of the view: a line, without its numbers, and where it stands.
  const middle = () => ev("const v=document.querySelector('.diff-hunks').getBoundingClientRect(),y=v.top+v.height/2,e=[...document.querySelectorAll('.diff-line')].find((e)=>e.getBoundingClientRect().bottom>y);return [e.querySelector('.diff-text').textContent,Math.round(e.getBoundingClientRect().top-v.top)]");
  const hunks = (count) => wait(`document.querySelectorAll('.diff-hunk').length===${count}&&!/Loading/.test(document.querySelector('.file-diff-view').innerText)`);
  for (const layout of ["Unified", "Split"]) {
    const path = `${layout}.txt`, fourth = "document.querySelectorAll('.diff-hunk')[3]";
    write(repo, path, `${edited.join("\n")}\n`); await gainFocus(); await wait(file(UNSTAGED, path));
    await open(UNSTAGED, path); await choose(layout); await choose("Whole file");
    await ev(`${fourth}.scrollIntoView({block:'center'})`); await sleep(300);
    await click(`${fourth}.querySelector('.diff-added input')`); await click(button(".diff-toolbar", "Stage selected lines (1)"));
    await said(`Staged 1 line of ${path}`); await loaded(path); await hunks(5); await sleep(300);
    check(`${layout}: a line staged in the middle of a long file leaves its hunk in view`, await inView(fourth), (await middle()).join());
    // Two lines more at the start of the file, saved in an editor.
    await ev(`${fourth}.scrollIntoView({block:'center'})`); await sleep(300);
    const [line, at] = await middle();
    write(repo, path, `${["new", "lines", ...edited].join("\n")}\n`); await gainFocus(); await hunks(6); await sleep(300);
    const [after, now] = await middle();
    check(`${layout}: a change saved elsewhere in the file does not move what is read`, after === line && Math.abs(now - at) < 3, `${line} at ${at}, then ${after} at ${now}`);
  }
  for (const path of ["wide.js", "empty.txt"]) {
    await open(UNSTAGED, path);
    const block = await longest();
    check(`${path}: so does ${path === "wide.js" ? "a line of 320 000 characters" : "a file of 500 000 empty lines"}`, block < 1500 && await has(".diff-hunk"), `longest task ${block} ms`);
  }
  await open(UNSTAGED, "huge.txt");
  check("a file over the limit says so, and shows its changes", flat(await text(".diff-note")) === "This file exceeds the 512 KiB preview limit: only its changes are shown." && (await rows()).length === 4, flat(await text(".diff-note")));
  await shot("too-large");
}

/** A PNG of a disk on a transparent background. */
function png(size, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header.set([8, 6], 8);
  const pixels = Array.from({ length: size }, (_, y) => [0, ...Array.from({ length: size }, (_, x) => [r, g, b, Math.hypot(x - size / 2, y - size / 2) < size / 2 ? 255 : 0]).flat()]);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(pixels.flat()))), chunk("IEND", Buffer.alloc(0))]);
}

async function imagesGroup() {
  const [red, green, blue] = [png(120, [200, 40, 40]), png(160, [40, 160, 70]), png(200, [50, 90, 220])];
  // What Git LFS would have committed: pointers. The server is a folder, which needs no network.
  const server = join(work, "server.git"); mkdirSync(server); git(server, "init", "-q", "--bare");
  const repo = create("project", { "art/logo.png": red, "gone.png": red, "damaged.png": Buffer.from("\0no"), "large.bmp": Buffer.from("\0"), "drawing.svg": "<svg/>\n", "data.bin": Buffer.from("\0a") });
  const store = (folder, bytes) => {
    write(work, "object", bytes);
    const pointer = git(work, "lfs", "pointer", `--file=${join(work, "object")}`), id = /oid sha256:(\w{64})/.exec(pointer)[1];
    const at = join(folder, "lfs/objects", id.slice(0, 2), id.slice(2, 4)); mkdirSync(at, { recursive: true }); writeFileSync(join(at, id), bytes);
    return `${pointer}\n`;
  };
  git(repo, "remote", "add", "origin", `file:///${server.replaceAll("\\", "/")}`);
  commit(repo, "Pointers", { "lfs.png": store(server, red) });
  commit(repo, "Second", { "art/logo.png": green, "lfs.png": store(join(repo, ".git"), blue) });
  write(repo, "art/logo.png", blue); write(repo, "art/new.png", green); rmSync(join(repo, "gone.png"));
  write(repo, "damaged.png", Buffer.from("\0not an image")); write(repo, "large.bmp", Buffer.alloc(20 * 1024 * 1024 + 1)); write(repo, "drawing.svg", "<svg><script>1</script></svg>\n"); write(repo, "data.bin", Buffer.from("\0b"));
  await openRepository(repo);
  // Never lets the page open anything.
  await ev("const real=window.fetch;window.opened=[];window.fetch=(url,options)=>/open_image$/.test(String(url))?(window.opened.push(JSON.parse(options.body)),Promise.resolve(new Response('null',{headers:{'Tauri-Response':'ok','Content-Type':'application/json'}}))):real(url,options)");
  /** Each version shown: its title, the size of the image, what is written instead. */
  const versions = () => ev("return [...document.querySelectorAll('.diff-images figure')].map((e)=>[e.querySelector('figcaption').textContent,e.querySelector('img')?.naturalWidth||'',e.querySelector('p')?.textContent||''].join(' ').trim()).join(', ')");
  const shown = async (expected) => { await wait(`[...document.querySelectorAll('.diff-images img')].every((e)=>e.complete)`); for (let i = 0; i < 40 && await versions() !== expected; i++) await sleep(100); return await versions() === expected; };

  await open(UNSTAGED, "art/logo.png");
  check("an image shows before and after", await shown("Old 160, New 200"), await versions());
  await shot("image");
  await clickOn(named("Open the old version in another application")); await clickOn(named("Open the new version in another application"));
  const copied = "A copy was opened: what you change there stays out of the repository.";
  const calls = await ev("return window.opened"), id = git(repo, "rev-parse", "HEAD:art/logo.png");
  check("each version opens in another application, as a copy", calls.length === 2 && calls[0].id === id && calls[1].id === null && Buffer.from(calls[1].pathBytes).toString() === "art/logo.png"
    && flat(await text(".diff-images")).endsWith(copied), JSON.stringify(calls.map((call) => call.id)));
  await ev("document.querySelectorAll('.diff-images img').forEach((e)=>{e.marked=true})");
  await gainFocus(); await sleep(1500);
  check("the same image read again stays", await ev("return [...document.querySelectorAll('.diff-images img')].every((e)=>e.marked)"));
  write(repo, "art/logo.png", red); await gainFocus();
  check("a new one takes its place alone", await shown(`Old 160 ${copied}, New 120`) && await ev("return document.querySelectorAll('.diff-images img')[0].marked===true"), await versions());
  git(repo, "add", "art/logo.png"); await gainFocus(); await open(STAGED, "art/logo.png");
  check("a staged image too", await shown("Old 160, New 120") && /Staged/.test(await text(".file-diff-heading")), await versions());

  await open(UNSTAGED, "art/new.png"); check("a new image is alone", await shown("New 160"), await versions());
  await open(UNSTAGED, "gone.png"); check("so is a deleted one", await shown("Old 120"), await versions());
  await open(UNSTAGED, "damaged.png");
  const damaged = "This version cannot be shown: it is damaged, or not an image.";
  check("what is not an image says so", await shown(`Old  ${damaged}, New  ${damaged}`), await versions());
  await open(UNSTAGED, "large.bmp"); check("so does one over the limit", await wait("/This image exceeds the 20 MiB preview limit/.test(document.querySelector('.diff-images')?.innerText)"), await versions());
  await open(UNSTAGED, "drawing.svg"); check("an SVG is a text", !await has(".diff-images") && /<script>/.test(await text(".diff-added")));
  await open(UNSTAGED, "data.bin"); check("another binary file has no preview", flat(await text(".file-diff-view > .muted")) === "Binary file preview is not available.");

  await clickOn("document.querySelector('#diff-back')");
  await clickOn(`document.querySelector('#history-commit-${head(repo)} button')`); await clickOn(named("View diff for art/logo.png")); await loaded("art/logo.png");
  check("an image of a commit", await shown("Old 120, New 160"), await versions());
  await clickOn(named("View diff for lfs.png")); await loaded("lfs.png");
  check("Git LFS: what is on this computer shows, the rest can be downloaded", await shown("Old  Git LFS has not downloaded this version., New 200"), await versions());
  await shot("image-lfs");
  // The server does not answer the first time.
  renameSync(join(server, "lfs"), join(server, "away"));
  await clickOn(named("Download the old version"));
  check("a download that fails can be asked for again", await wait(`document.activeElement===${named("Download the old version")}`, 60000) && !/has not downloaded|Loading/.test(await text(".diff-images")), flat(await text(".diff-images")));
  await shot("image-lfs-failed");
  rmSync(join(server, "lfs"), { recursive: true, force: true }); renameSync(join(server, "away"), join(server, "lfs"));
  await clickOn(named("Download the old version"));
  check("the download shows the image", await wait("document.querySelectorAll('.diff-images img').length===2", 60000) && await shown("Old 120, New 200"), await versions());
  check("its button takes the focus of the one that went", await focusOn("Open the old version in another application"));
}

await main(fileURLToPath(import.meta.url), { layouts: layoutsGroup, large: largeGroup, images: imagesGroup });
