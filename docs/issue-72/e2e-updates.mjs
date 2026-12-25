// Issue #72, Windows E2E: what comes from the Kotlin GitMiro at the first start, and a newer version offered, downloaded and
// started, on a real Tauri debug executable (harness of GM-112). The preferences, the server and the installer are made for the
// run: nothing of the user is read, nothing is asked outside, and nothing is installed.
// Usage: node docs/issue-72/e2e-updates.mjs <exe> <out-dir> [takeover|update]
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIALOG, app, button, cdp, check, clickOn as click, closed, create, env, escape, ev, flat, focusOn, git, key, launch, main, quit, shot, sleep, text, type, wait, webviewData, work, write } from "../gm112/harness.mjs";

const DATA = env.GITMIRO_DATA_DIR, KOTLIN = join(DATA, "kotlin.preferences_pb");
const TABS = "[...document.querySelectorAll('.tab-bar [role=tab]')].map((tab)=>tab.getAttribute('aria-selected')==='true'?`[${tab.textContent}]`:tab.textContent).join(' ')";
const tabs = () => ev(`return ${TABS}`), shows = (expected) => wait(`${TABS}===${JSON.stringify(expected)}`, 15000);
const title = (name) => wait(`document.querySelector('.repository-heading h1')?.textContent===${JSON.stringify(name)}`);
const invoke = (command, args = {}) => ev(`return window.__TAURI_INTERNALS__.invoke('${command}',${JSON.stringify(args)})`);
const reg = (...args) => execFileSync("reg", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

// A `PreferenceMap` of the DataStore library: protobuf.
const varint = (number) => number > 127 ? [number % 128 | 128, ...varint(Math.floor(number / 128))] : [number];
const field = (number, bytes) => Buffer.from([number << 3 | 2, ...varint(bytes.length), ...bytes]);
const preference = ([name, value]) => field(1, Buffer.concat([field(1, Buffer.from(name)), field(2,
  typeof value === "boolean" ? [1 << 3, +value] : typeof value === "number" ? [3 << 3, ...varint(value)] : field(5, Buffer.from(value)))]));
const kotlin = (settings) => writeFileSync(KOTLIN, Buffer.concat(Object.entries(settings).map(preference)));
/** As Java writes a preference in the registry. */
const java = (text) => text.replace(/[\\A-Z]|[^\0-\x7f]/g, (letter) => letter === "\\" ? "//" : letter > "\x7f" ? `/u${letter.charCodeAt(0).toString(16).padStart(4, "0")}` : `/${letter}`);

async function takeoverGroup() {
  const one = create("one", { "src/f.txt": "1\n" }), two = create("two é", { "g.txt": "1\n" }), gone = join(work, "Gone");
  write(one, "src/f.txt", "2\n"); git(one, "worktree", "add", "-q", join(work, "linked"));
  const key = `Software\\GitMiro-e2e-${process.pid}`, stored = () => readFileSync(KOTLIN, "base64") + reg("query", `HKCU\\${key}`);
  const store = (name, value) => reg("add", `HKCU\\${key}`, "/v", name, "/t", "REG_SZ", "/d", java(value), "/f");
  env.GITMIRO_KOTLIN_KEY = key;
  await quit(); rmSync(webviewData, { recursive: true, force: true, maxRetries: 40 }); mkdirSync(DATA, { recursive: true });
  try {
    kotlin({ swap_status_panes: true, proxy_port_number: 8080, proxy_host_password: "gm72-secret", diff_text_view: "split", diff_display_full_file: true, show_changes_as_tree: true, unknown: "x" });
    store("last/Opened/Repositories/List", JSON.stringify([two, gone, one])); store("latest/Repositories/Tabs/Opened", JSON.stringify([one, `${two}\\.git`, `${one}\\.git\\worktrees\\linked`])); store("latest/Repository/Tab/Selected", "1");
    const before = stored();
    await launch();
    check("at the first start, the tabs of the Kotlin GitMiro are there, on the one it showed", await shows("one [two é] linked") && await title("two é"), await tabs());
    const { settings, notice } = await invoke("load_settings");
    check("so are its settings, and its theme, which it does not write when it is the dark one", settings.theme === "dark" && settings.swap_status_panes === true && settings.proxy_port_number === 8080 && notice === null && await ev("return document.documentElement.dataset.theme") === "dark", JSON.stringify([settings.theme, settings.swap_status_panes, settings.proxy_port_number, notice]));
    const page = await ev("return JSON.stringify(localStorage)");
    check("and its views", JSON.parse(page)["gitmiro.diffLayout"] === '{"split":true,"whole":true}' && JSON.parse(page)["gitmiro.changedFilesAsTree"] === "true", page);
    check("the password of its proxy is left where it is", !(page + JSON.stringify(settings)).includes("gm72-secret") && readdirSync(DATA, { recursive: true }).every((name) => name === "kotlin.preferences_pb" || !/\.(json|log)$/.test(name) || !readFileSync(join(DATA, name), "utf8").includes("gm72-secret")));
    await click("document.querySelector('.tab-new')"); await wait("document.querySelector('.recent-repository')");
    const recent = await ev("return [...document.querySelectorAll('.recent-repository span')].map((name)=>name.textContent).join()");
    check("its recent repositories are those of a new tab", recent.toLowerCase().includes("two é") && await ev("return document.querySelectorAll('.recent-repository').length") === 3, recent);
    check("nothing of it was changed", stored() === before);

    // From now on, this one has its own.
    await click(`[...document.querySelectorAll('.tab-bar [role=tab]')][0]`); await title("one"); await sleep(500);
    await invoke("save_settings", { settings: { ...settings, theme: "light" } });
    await quit(); kotlin({ theme: "dark_blue" }); store("latest/Repositories/Tabs/Opened", "[]"); await launch();
    check("at the next start, it goes on with its own", await shows("[one] two é linked") && (await invoke("load_settings")).settings.theme === "light", await tabs());
  } finally { reg("delete", `HKCU\\${key}`, "/f"); }
}

const UPDATES = ".updates", CHECK = "document.querySelector('.updates-check')", OFFER = button(UPDATES, "Update");
const said = (expected) => wait(`document.querySelector('${UPDATES} [role=status]').textContent===${JSON.stringify(expected)}`, 15000);

async function updateGroup() {
  const running = readFileSync(new URL("../../src-tauri/Cargo.toml", import.meta.url), "utf8").match(/^version = "(.+)"/m)[1];
  // The installer: it says how it was started.
  writeFileSync(join(work, "setup.rs"), 'fn main(){let me=std::env::current_exe().unwrap();let args:Vec<String>=std::env::args().skip(1).collect();std::fs::write(me.with_file_name("started.txt"),format!("{} in {}",args.join(" "),std::env::current_dir().unwrap().display())).unwrap();}');
  execFileSync("rustc", ["-o", join(work, "setup.exe"), join(work, "setup.rs")], { stdio: "ignore" });
  const installer = readFileSync(join(work, "setup.exe"));
  const release = (version, body) => ({ tag_name: `v${version}`, body, draft: false, prerelease: false, assets: [] });
  const releases = [
    release("99.1.0", "## What's Changed\r\n* feat(app): something new by @someone in https://github.com/Isipharm/GitMiro/pull/12\r\n\r\n**Full Changelog**: https://example.invalid"),
    release("99.0.0-rc1", "A trial"), release("99.0.0", null), release(running, "The one that runs"), release("2.0.5", "The Kotlin one"),
  ];
  let latest = running, works = true, held = null; const asked = [];
  const server = createServer((request, response) => {
    asked.push(`${request.url} ${JSON.stringify(request.headers)}`);
    const json = (value) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!works) response.writeHead(503).end();
    else if (request.url === "/public-ressources/GitMiro/latest.json") json({ appVersion: latest, appCode: 1, downloadUrl: "https://example.invalid" });
    else if (request.url === "/repos/Isipharm/GitMiro/releases?per_page=30") json(releases);
    else if (request.url === "/Isipharm/GitMiro/releases/download/v99.1.0/GitMiro_Windows_Installer_99.1.0.exe" && held) void held.then(() => response.writeHead(200).end(installer));
    else response.writeHead(404).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  env.GITMIRO_UPDATE_SERVER = `http://127.0.0.1:${server.address().port}`;
  env.TEMP = env.TMP = work; // where the installer goes
  const uninstaller = join(dirname(process.argv[2]), "unins000.exe"); rmSync(uninstaller, { force: true });
  const downloads = () => readdirSync(work).filter((name) => name.startsWith("gitmiro-update-"));
  const repo = create("repo", { "f.txt": "1\n" });
  await quit(); await launch();

  check("the version shows, and nothing is offered", await wait(`document.querySelector('${UPDATES}').innerText.includes(${JSON.stringify(`v${running}`)})`) && !await ev(`return !!${OFFER}`), await text(UPDATES));
  await click(CHECK); check("it is up to date, and the focus is still on the button", await said("Up to date") && await ev(`return document.activeElement===${CHECK}`), await text(UPDATES));
  works = false; await click(CHECK);
  check("a check that fails says why", await said("Check failed") && /503/.test(await ev(`return document.querySelector('${UPDATES} [role=status]').title`)), await ev(`return document.querySelector('${UPDATES} [role=status]').title`));
  works = true; latest = "2.0.5"; await click(CHECK); check("an older one is not offered", await said("Up to date"), await text(UPDATES));
  latest = "99.1.0/../../evil"; await click(CHECK); check("nor what is no version", await said("Up to date"), await text(UPDATES));
  latest = "99.1.0"; await click(CHECK);
  check("a newer one is offered at once", await wait(`document.querySelector('${DIALOG}')`, 15000) && await focusOn("Later"), flat(await text(DIALOG)));
  await escape(); await closed();

  await quit(); await launch();
  check("then by itself, at the start", await wait(OFFER) && (await text(UPDATES)).includes("Update 99.1.0 available") && !await ev(`return !!document.querySelector('${DIALOG}')`), await text(UPDATES));
  check("in the bar at the bottom, which does not make the window scroll", await ev("const bar=document.querySelector('.bottom-bar').getBoundingClientRect(),offer=document.querySelector('.updates button').getBoundingClientRect();return bar.bottom===innerHeight&&offer.top>=bar.top&&offer.bottom<=bar.bottom&&document.documentElement.scrollHeight===innerHeight"));
  await click(OFFER); await wait(`!/Loading/.test(document.querySelector('${DIALOG}').innerText)`);
  const offered = flat(await text(DIALOG));
  check("the changes since this one are listed", offered === `Version 99.1.0 is available You are on ${running}. Here is what changed since then. v99.1.0 • feat(app): something new (#12) v99.0.0 No details. Open on GitHub Later Download and install`, offered);
  await shot("update");
  const refused = (why) => wait(`${why}.test(document.querySelector('${DIALOG} [role=alert]')?.textContent)`, 15000);
  await click(button(`${DIALOG} footer`, "Download"));
  check("a copy that was not installed is not replaced", await refused(/was not installed/) && !downloads().length, await text(`${DIALOG} [role=alert]`));
  writeFileSync(uninstaller, ""); // as if the installer had put this one there
  await click(button(`${DIALOG} footer`, "Download"));
  check("a release without an installer says so, and GitMiro goes on", await refused(/404/) && await wait(`!${button(`${DIALOG} footer`, "Download")}.disabled`) && !downloads().length, await text(`${DIALOG} [role=alert]`));
  await escape(); await closed();

  // Not while Git works.
  await ev(`localStorage.setItem('gitmiro.recentRepositories',${JSON.stringify(JSON.stringify([repo]))})`); await cdp("Page.reload"); await sleep(300);
  await wait("document.querySelector('.recent-repository')"); await click("document.querySelector('.recent-repository')"); await title("repo");
  writeFileSync(join(repo, ".git", "hooks", "pre-commit"), "#!/bin/sh\nwhile [ ! -e ../go ]; do sleep 0.2; done\n");
  write(repo, "f.txt", "2\n"); git(repo, "add", "f.txt"); await wait(`document.querySelector("[aria-label='Unstage f.txt']")`); await type("commit-message", "Slow");
  await click(button(".commit-composer", "Commit")); await wait("document.querySelector('.activity').innerText==='Committing…'");
  let send; held = new Promise((resolve) => { send = resolve; });
  await wait(OFFER); await shot("bar"); await click(OFFER); await wait(`${button(`${DIALOG} footer`, "Download")}`); await click(button(`${DIALOG} footer`, "Download"));
  check("nothing is installed while Git works", await refused(/still working/) && !downloads().length, await text(`${DIALOG} [role=alert]`));
  writeFileSync(join(work, "go"), ""); await wait("/^Committed/.test(document.querySelector('.activity').innerText)", 20000);

  await click(button(`${DIALOG} footer`, "Download"));
  check("the download shows, and Escape does not hide it", await wait(`${button(`${DIALOG} footer`, "Downloading…")}?.disabled`) && (await key("Escape", "Escape", 27), await sleep(300), await ev(`return !!document.querySelector('${DIALOG}')`)), flat(await text(DIALOG)));
  send(); for (const end = Date.now() + 30000; app.exitCode === null && Date.now() < end;) await sleep(100);
  const [folder] = downloads(), started = () => folder && existsSync(join(work, folder, "started.txt")) && readFileSync(join(work, folder, "started.txt"), "utf8");
  for (const end = Date.now() + 10000; !started() && Date.now() < end;) await sleep(100);
  check("then GitMiro closes, and the installer starts", app.exitCode === 0 && started() === `/SILENT /SP- in ${join(work, folder)}`, app.exitCode === null ? await text(DIALOG) : started());
  check("nothing of the user was asked with", asked.every((request) => !request.includes("repo\"") && !request.includes(work) && /"user-agent":"curl\/[\d.]+"/.test(request) && !/cookie|authorization|referer/i.test(request)), asked[0]);
  server.closeAllConnections(); server.close(); rmSync(uninstaller);
}

await main(fileURLToPath(import.meta.url), { takeover: takeoverGroup, update: updateGroup });
