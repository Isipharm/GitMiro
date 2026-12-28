// Issue #116, Windows E2E: the links of the welcome page and what presents GitMiro, on a real Tauri debug executable (harness of
// GM-112). Nothing opens in the browser of the user: the page is answered in place of Rust, which is only asked for what it refuses.
// Usage: node docs/issue-116/e2e-welcome-links.mjs <exe> <out-dir> [links]
import { fileURLToPath } from "node:url";
import { DIALOG, alerted, button, cdp, check, clickOn as click, escape, ev, focusOn, main, shot, sleep, text, wait } from "../gm112/harness.mjs";

const LINKS = ".welcome-links", ABOUT = button(LINKS, "Additional information"), PROJECTS = ".projects button";

async function linksGroup() {
  check("the links are those of the original app", await ev(`return [...document.querySelectorAll('${LINKS} > button')].map((e)=>e.textContent).join()`) === "Settings,Additional information,Report a bug,Source code");
  // Rust opens no other page, whatever it is asked.
  const refused = await ev("const answers=[];for(const name of ['','source code','https://example.invalid','file:///C:/Windows/System32/calc.exe',null])answers.push(await window.__TAURI_INTERNALS__.invoke('show_page',{name}).then(()=>'opened',String));return answers");
  check("only the pages of GitMiro can open", refused.slice(0, 4).every((answer) => answer === "GitMiro does not know this page") && refused[4] !== "opened", refused.join(" / "));

  await ev("window.asked=[];window.why=null;const real=window.fetch;window.fetch=(url,options)=>/show_page$/.test(String(url))?(window.asked.push(JSON.parse(options.body)),Promise.resolve(new Response(JSON.stringify(window.why),{headers:{'Content-Type':'application/json','Tauri-Response':window.why?'error':'ok'}}))):real(url,options)");
  const asked = () => ev("return window.asked.splice(0).map((body)=>JSON.stringify(body)).join()");
  await click(button(LINKS, "Report a bug")); await click(button(LINKS, "Source code"));
  check("the page gives a name, never an address", await asked() === '{"name":"Report a bug"},{"name":"Source code"}');
  check("a link says where it leads", await ev(`return ${button(LINKS, "Source code")}.title`) === "https://github.com/Isipharm/GitMiro");
  await ev("window.why='Could not open https://github.com/Isipharm/GitMiro'"); await click(button(LINKS, "Source code"));
  check("a browser that does not open is told", await wait("document.querySelector('.welcome-panel [role=alert]')?.textContent.startsWith('Could not open')"), await alerted());
  await ev("window.why=null"); await click(button(LINKS, "Report a bug"));
  check("and no longer once another link opens", await wait("!document.querySelector('.welcome-panel [role=alert]')"));
  await ev("window.asked=[]");

  await click(ABOUT);
  check("the window presents GitMiro, ready to be closed", await wait(`document.querySelector('${DIALOG} h2')?.textContent==='GitMiro'`) && await focusOn("Close"));
  await shot("about");
  const names = await ev(`return [...document.querySelectorAll('${PROJECTS}')].map((e)=>{e.click();return e.textContent})`);
  check("each project has its site, and its licenses", names.length > 25 && names.includes("Gitnuro") && names.includes("OFL 1.1") && await ev("return [...document.querySelectorAll('.projects li')].every((row)=>row.querySelector('span button')&&[...row.querySelectorAll('button')].every((link)=>link.title.startsWith('https://')))"), `${names.length} links`);
  check("and all of them can open", await asked() === names.map((name) => JSON.stringify({ name })).join());
  await ev("window.why='Could not open it'"); await click(`document.querySelector('${PROJECTS}')`);
  check("a failure shows in the window", await wait(`document.querySelector('${DIALOG} [role=alert]')?.textContent==='Could not open it'`));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 800, height: 560, deviceScaleFactor: 1, mobile: false }); await sleep(200);
  check("in the smallest window, it can still be closed", await ev(`const {top,bottom}=${button(`${DIALOG} footer`, "Close")}.getBoundingClientRect();return top>=0&&bottom<=innerHeight`)); await shot("about-small");
  await cdp("Emulation.clearDeviceMetricsOverride"); await escape();
  check("Escape closes it, and gives the focus back", await focusOn("Additional information"));
  await cdp("Page.reload"); await sleep(300); await wait(ABOUT); await shot("welcome");
}

await main(fileURLToPath(import.meta.url), { links: linksGroup });
