// Issue #67, Windows E2E: the passwords and passphrases that Git, OpenSSH and gpg need, asked for in GitMiro, on a real Tauri
// executable with the real Git, Git LFS, gpg and ssh-keygen (harness of GM-112). The servers, the keys and the home folder are
// made for the run: no account, key, agent or credential helper of the user. Only the SSH connection is played, by a script that
// asks what OpenSSH asks.
// Usage: node docs/issue-67/e2e-credentials.mjs <exe> <out-dir> [http|lfs|push|ssh|gpg|gpg-more|together]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startGitServer } from "../gm112/git-server.mjs";
import { DIALOG, UNFOLD, askBranch, button, cdp, check, clickOn as click, commit, content, create, env, ev, flat, focusOn, git, gitConfig, head, id, key, main, openDialog, openRepository, press, quit, refusal, run, said, shot, sleep, state, text, type, wait, work, write } from "../gm112/harness.mjs";

const WRONG = "wrong-7c2e", RIGHT = "right-4b1d é", NEWER = "newer-9f3a";
const slashed = (path) => path.replaceAll("\\", "/");
const home = join(work, "home"), posixHome = slashed(home).replace(/^(.):/, (_, drive) => `/${drive.toLowerCase()}`);
mkdirSync(home);
Object.assign(env, { HOME: home, GNUPGHOME: posixHome }); // not USERPROFILE: WebView2 does not start without it
for (const name of ["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "SSH_AUTH_SOCK", "GIT_SSH", "GIT_SSH_COMMAND"]) delete env[name];
if (process.argv[4]) {
  // A path with a space, as in Program Files. In the folder of the run, it also tells its processes from the others.
  const own = join(work, "Git Miro", "gitmiro.exe"), exe = readFileSync(process.argv[2]);
  exe.writeUInt16LE(2, exe.readUInt32LE(0x3c) + 92); // without a console, as a release: Git must get the answers all the same
  mkdirSync(join(work, "Git Miro")); writeFileSync(own, exe); process.argv[2] = own;
}

const ASK = "dialog[aria-labelledby=credential-title]", NAME = "document.getElementById('credential-name')", SECRET = "document.getElementById('credential-secret')";
/** The next question, once it is on screen. */
async function question() {
  if (!await wait(`document.querySelector('${ASK}:not([data-seen])')`)) throw Error(`no question; ${await text("dialog[open]") || await text(".repository-layout")}`);
  return flat(await ev(`const dialog=document.querySelector('${ASK}');dialog.dataset.seen='';return dialog.innerText`));
}
const none = () => ev(`return !document.querySelector('${ASK}')`);
/** Types each text where the focus is, then Enter. */
async function say(...texts) {
  for (const value of texts) { await cdp("Input.insertText", { text: value }); await key("Enter", "Enter", 13, { text: "\r" }); }
}
const FETCH = button(".remotes-group > .branch-actions", "Fetch all…"), SUMMARY = "document.getElementById('fetch-summary')";
const fetchAll = async () => { await ev(UNFOLD); await click(FETCH); await click(button(DIALOG, "Fetch")); await wait(`!${SUMMARY}`); };
const fetched = async () => { await wait(SUMMARY); return flat(await text(".fetch-panel")); };
const sign = async (message) => { await type("commit-message", message); await click(button(".commit-composer", "Commit staged changes")); };
const signed = async () => { await wait("document.getElementById('commit-message')?.value===''&&!document.getElementById('commit-message').disabled"); };
/** Of the last commit: its message, and what Git says of its signature. */
const last = (repo) => git(repo, "log", "-1", "--format=%s %G?");
const stage = (repo, path) => { write(repo, path, `${path}\n`); git(repo, "add", path); };

const answered = () => wait("!document.querySelector('dialog[open]')");

/** What still runs of this run, by name. The agent of gpg stays, as it does for any program that signs. */
const running = () => execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${basename(work)}*' -and $_.ProcessId -ne $PID } | ForEach-Object Name`], { encoding: "utf8" }).split(/\s+/).filter((name) => name && !/^(gpg-agent|scdaemon)/.test(name));
/** Once the window is closed: nothing of what was typed is in a file, the profile of the WebView included. */
async function leaves() {
  await quit();
  let left; for (let i = 0; i < 20 && (left = running()).length; i++) await sleep(500);
  check("the window closed, no process is left", !left.length, left.join());
  writeFileSync(join(work, "control"), RIGHT);
  const forms = [WRONG, RIGHT, NEWER].flatMap((secret) => [Buffer.from(secret), Buffer.from(secret, "utf16le"), Buffer.from(Buffer.from(`tester:${secret}`).toString("base64"))]);
  const holding = readdirSync(work, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.endsWith(".exe"))
    .map((entry) => join(entry.parentPath, entry.name)).filter((path) => { const bytes = readFileSync(path); return forms.some((form) => bytes.includes(form)); });
  check("no file holds what was typed, but the one this script writes to check itself", holding.map((path) => basename(path)).join() === "control", holding.join());
}

const digest = (secret) => createHash("sha256").update(secret).digest("hex");
const basic = (password) => `Basic ${Buffer.from(`tester:${password}`).toString("base64")}`;
/** Git's own server, which lets tester in with the password `door.password`, and a repository there. */
async function served() {
  const door = { password: RIGHT }, root = join(work, "server");
  mkdirSync(root);
  const server = await startGitServer(root, env, ({ headers }) => headers.authorization === basic(door.password));
  const url = server.url("project.git"), bare = join(root, "project.git"), seed = create("seed", { "f.txt": "one\n" });
  git(work, "clone", "-q", "--bare", seed, bare); git(bare, "config", "http.receivepack", "true");
  const push = (message, files) => { commit(seed, message, files); git(seed, "push", "-q", bare, "main"); };
  return { door, url, bare, push, host: new URL(url).origin };
}
const asks = (host, more = "") => `Sign in to the server This server asks for a user name and a password: ${host} ${more}User name Password Cancel Continue`;
const REFUSED = "The server refused this user name or password. Try again. ";

async function httpGroup() {
  const { door, url, push, host } = await served(), repo = join(work, "cloned");
  await click(button("main", "Clone"));
  await type("clone-source", url); await type("clone-parent", work); await type("clone-folder", "cloned");
  await click(button("#clone-dialog footer", "Clone"));
  const first = await question();
  check("a clone that needs a password asks for it, and says for which server", first === asks(host), first);
  check("the user name comes first", await focusOn("credential-name"));
  await shot("http");
  await say("tester");
  check("Enter leads to the password", await focusOn("credential-secret"));
  await cdp("Input.insertText", { text: WRONG });
  check("which is hidden", await ev(`return ${SECRET}.type`) === "password");
  await click(`document.querySelector(${JSON.stringify(`${ASK} [aria-label='Show the password']`)})`);
  check("until asked otherwise, the focus back in the field", await ev(`return ${SECRET}.type+${SECRET}.value`) === `text${WRONG}` && await focusOn("credential-secret"));
  await shot("http-shown"); await say("");
  const again = await question();
  check("refused, it is asked for again", again === asks(host, REFUSED), again);
  check("with the same user name, and nothing of the password", await ev(`return ${NAME}.value+${SECRET}.value+${SECRET}.type`) === "testerpassword" && await focusOn("credential-secret"));
  await shot("http-refused");
  await cdp("Input.insertText", { text: "r" });
  check("the message goes once something is typed", flat(await text(ASK)) === asks(host));
  await say(RIGHT.slice(1));
  check("the right one ends the clone", await wait("document.querySelector('.repository-heading h1')?.innerText==='cloned'") && content(repo, "f.txt") === "one\n");
  check("the page keeps nothing of it", !await ev(`return document.documentElement.outerHTML.includes(${JSON.stringify(RIGHT)})||JSON.stringify([localStorage,sessionStorage]).includes(${JSON.stringify(RIGHT)})`));

  push("Two", { "f.txt": "two\n" }); await fetchAll();
  const quiet = await fetched();
  check("the next command uses it without a question", git(repo, "rev-parse", "origin/main") !== head(repo), quiet);

  door.password = NEWER; await fetchAll();
  const changed = await question();
  check("until the server refuses it", changed === asks(host, REFUSED), changed);
  await key("Escape", "Escape", 27);
  const cancelled = await fetched();
  check("Escape cancels the fetch", await none() && /cancelled/i.test(cancelled) && !/authentication/i.test(cancelled), cancelled);
  await shot("http-cancelled");

  push("Three", { "f.txt": "three\n" });
  await click(button(".sync-group", "Pull…")); await click(button(DIALOG, "Pull branch"));
  const pulled = await question();
  check("the refused one is forgotten: a pull asks as the first time", pulled === asks(host), pulled);
  await say("tester", NEWER); await answered();
  check("and goes on with the answer", content(repo, "f.txt") === "three\n", await text(".activity"));
  await leaves();
}

/** The large files are on another server, with another password. */
async function lfsGroup() {
  const { url, push, host } = await served(), repo = join(work, "cloned"), large = "what a pointer stands for\n", objects = new Map();
  const pointer = (bytes) => { objects.set(`/${digest(bytes)}`, bytes); return `version https://git-lfs.github.com/spec/v1\noid sha256:${digest(bytes)}\nsize ${bytes.length}\n`; };
  let password = NEWER;
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== basic(password)) return response.writeHead(401, { "WWW-Authenticate": 'Basic realm="LFS"' }).end();
    if (request.method === "GET") return response.end(objects.get(request.url));
    const asked = JSON.parse(Buffer.concat(await request.toArray())).objects;
    response.writeHead(200, { "Content-Type": "application/vnd.git-lfs+json" }).end(JSON.stringify({ objects: asked.map((object) => ({ ...object, actions: { download: { href: `${store}/${object.oid}` } } })) }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); server.unref();
  const store = `http://127.0.0.1:${server.address().port}`;
  // Two GIF images of one point, that differ by its color.
  const [before, after] = ["000000", "0000ff"].map((color) => pointer(Buffer.from(`47494638396101000100800000${color}ffffff21f90401000000002c000000000100010000020144003b`, "hex")));
  push("Small", { ".lfsconfig": `[lfs]\n\turl = ${store}\n`, ".gitattributes": "*.bin filter=lfs -text\n*.gif filter=lfs -text\n", "a.gif": before });
  push("Large", { "a.gif": after, "a.bin": pointer(large) });
  appendFileSync(gitConfig, '[filter "lfs"]\n\tprocess = git-lfs filter-process\n\tsmudge = git-lfs smudge -- %f\n\tclean = git-lfs clean -- %f\n\trequired = true\n');
  await click(button("main", "Clone"));
  await type("clone-source", url); await type("clone-parent", work); await type("clone-folder", "cloned");
  await click(button("#clone-dialog footer", "Clone"));
  check("the server of Git asks first", await question() === asks(host)); await say("tester", RIGHT);
  const first = await question();
  check("then that of Git LFS, which has another password", first === asks(store), first); await say("tester", WRONG);
  const again = await question();
  check("again when it is refused", again === asks(store, REFUSED), again);
  check("with the same user name", await ev(`return ${NAME}.value`) === "tester" && await focusOn("credential-secret")); await say(NEWER);
  check("and the clone has the large file", await wait("document.querySelector('.repository-heading h1')?.innerText==='cloned'") && content(repo, "a.bin") === large, content(repo, "a.bin"));

  const DOWNLOAD = `document.querySelector('[aria-label="Download the old version"]')`, images = "[...document.querySelectorAll('.diff-images img')].filter((image)=>image.naturalWidth===1).length";
  await click(`document.querySelector('#history-commit-${head(repo)} button')`); await click(`document.querySelector('[aria-label="View diff for a.gif"]')`);
  password = RIGHT; await click(DOWNLOAD);
  const older = await question();
  check("so does the older version of an image, downloaded on demand", older === asks(store, REFUSED), older);
  await key("Escape", "Escape", 27); await wait(DOWNLOAD);
  const refusal = flat(await text(".diff-images"));
  check("Escape stops it, and it can be asked for again", await none() && refusal.includes("The download was cancelled") && await ev(`return ${images}`) === 1, refusal);
  await shot("lfs-cancelled"); await click(DOWNLOAD); await question(); await say("tester", RIGHT);
  check("then it shows", await wait(`${images}===2`), flat(await text(".diff-images")));
  await leaves();
}

async function pushGroup() {
  const { door, url, bare, host } = await served(), repo = create("project", { "mine.txt": "mine\n" });
  git(repo, "remote", "add", "origin", url); git(repo, "pull", "-q", "--no-rebase", "--allow-unrelated-histories", bare, "main");
  git(repo, "update-ref", "refs/remotes/origin/main", git(bare, "rev-parse", "main")); git(repo, "branch", "-qu", "origin/main");
  git(repo, "tag", "v1");
  // What Git LFS does in this hook: it asks Git for a password, here told by its digest.
  write(repo, ".git/hooks/pre-push", `#!/bin/sh\ncat > /dev/null\nprintf 'protocol=http\\nhost=${new URL(url).host}\\n\\n' | git credential fill | sed -n 's/^password=//p' | sha256sum > "$(git rev-parse --absolute-git-dir)/lfs"\n`);
  await openRepository(repo);
  await click(button(".sync-group", "Push…")); await click(button(DIALOG, "Prepare preview")); await click(button(DIALOG, "Observe remote…"));
  const observed = await question();
  check("reading the remote before a push asks", observed === asks(host), observed);
  await shot("push"); await say("tester", RIGHT);
  await click(button(DIALOG, "Validate confirmation"));
  door.password = NEWER;
  await click(button(DIALOG, "Confirm push"));
  const pushed = await question();
  check("so does the push, when the password has changed since", pushed === asks(host, REFUSED), pushed);
  await say(NEWER);
  check("the push is done", await wait(button(DIALOG, "Done")) && git(bare, "rev-parse", "main") === head(repo), flat(await text(DIALOG)));
  check("its hook gets the password too, without a question", content(repo, ".git/lfs")?.startsWith(digest(`${NEWER}\n`)), content(repo, ".git/lfs"));
  await openRepository(repo); door.password = RIGHT;
  await click("[...document.querySelectorAll('.tag-group .reference-item')].find((e)=>e.textContent.includes('v1'))"); await click(id("tag-publish"));
  await wait("document.querySelector('#tag-publish-remote option:nth-child(2)')");
  await ev("const s=document.getElementById('tag-publish-remote');s.value='origin';s.dispatchEvent(new Event('change',{bubbles:true}))");
  await click(id("tag-publish-prepare")); await click(id("tag-publish-observe"));
  check("the publication of a tag asks", await question() === asks(host, REFUSED));
  await say(RIGHT); await click(id("tag-publish-validate")); await click(id("tag-publish-confirm"));
  check("and is done", await wait("/Close/.test(document.getElementById('tag-publish-cancel')?.textContent)") && git(bare, "rev-parse", "v1") === head(repo), flat(await text(".tag-publish-review")));

  git(bare, "branch", "old", "main"); git(repo, "update-ref", "refs/remotes/origin/old", "HEAD"); await openRepository(repo); door.password = NEWER;
  const erase = async () => { await click(`document.querySelector('${DIALOG} footer [type=submit]')`); return question(); };
  await askBranch("origin/old", button(".branch-details", "Delete remote branch…"), "Delete remote branch");
  const erased = await erase();
  check("the deletion of a remote branch asks", erased === asks(host, REFUSED), erased); await key("Escape", "Escape", 27);
  const kept = await refusal();
  check("Escape: it says that nothing was deleted", kept === "Cancelled. Nothing was deleted" && git(bare, "rev-parse", "old") === head(repo), kept);
  await shot("delete-cancelled"); await click(id("branch-reload")); await erase(); await say("tester", NEWER);
  check("and is done", await said("Deleted origin/old on its remote") && git(bare, "branch", "--list", "old") === "");
  await leaves();
}

/** A key that `ssh-keygen` made, protected by `RIGHT`. */
function sshKey(name) {
  const file = slashed(join(home, name));
  git(work, "-c", `alias.key=!ssh-keygen -q -t ed25519 -C e2e -N '${RIGHT}' -f '${file}'`, "key");
  return file;
}
/** Commits of `repo` are signed with it from now on. */
function signWithSsh(repo, file) {
  const allowed = slashed(join(home, "allowed"));
  writeFileSync(allowed, `gm112@example.invalid ${readFileSync(`${file}.pub`, "utf8")}`);
  for (const [name, value] of [["gpg.format", "ssh"], ["user.signingKey", file], ["gpg.ssh.allowedSignersFile", allowed], ["commit.gpgSign", "true"]]) git(repo, "config", name, value);
}

async function sshGroup() {
  const file = sshKey("id_e2e"), seed = create("seed", { "f.txt": "one\n" }), bare = slashed(join(work, "project.git")), ssh = slashed(join(work, "ssh.sh"));
  git(work, "clone", "-q", "--bare", seed, bare);
  const HOST = "The authenticity of host 'git.example (192.0.2.7)' can't be established.\nED25519 key fingerprint is: SHA256:kq3NOW2IvDxLoEoTzB1uVjV0Zb6mD7cCwXyZ0123456\nThis key is not known by any other names.";
  // What OpenSSH asks, in its words and its order.
  writeFileSync(ssh, `#!/bin/sh
cd '${slashed(home)}'
if [ ! -f known ]; then
  [ "$("$SSH_ASKPASS" "${HOST}
Are you sure you want to continue connecting (yes/no/[fingerprint])? ")" = yes ] || { echo 'Host key verification failed.' >&2; exit 255; }
  touch known
fi
for attempt in 1 2 3; do
  given=$("$SSH_ASKPASS" "Enter passphrase for key '${file}': ")
  if [ "$(printf %s "$given" | sha256sum)" = '${digest(RIGHT)} *-' ]; then
    [ ! -f code ] || "$SSH_ASKPASS" '(git@git.example) Verification code: ' > given-code
    exec git upload-pack '${bare}'
  fi
done
echo 'git@git.example: Permission denied (publickey).' >&2
exit 255
`);
  appendFileSync(gitConfig, `[core]\n\tsshCommand = sh '${ssh}'\n[ssh]\n\tvariant = ssh\n`);
  const repo = join(work, "project"); git(work, "clone", "-q", bare, repo); git(repo, "remote", "set-url", "origin", "ssh://git@git.example/project.git");
  commit(seed, "Two", { "f.txt": "two\n" }); git(seed, "push", "-q", bare, "main");
  await openRepository(repo);

  await fetchAll();
  const host = await question();
  check("an unknown SSH server is shown with its fingerprint", host === flat(`Trust this SSH server? Continue only if this is the fingerprint of the server: ${HOST} Cancel Continue`), host);
  check("on Cancel", await focusOn("Cancel"));
  await shot("ssh-host"); await click(button(ASK, "Continue"));
  const asked = await question(), KEY = `Unlock the SSH key A passphrase protects this key: ${file} `;
  check("the passphrase of the key is asked for, and says for which key", asked === `${KEY}Passphrase Cancel Continue` && await focusOn("credential-secret"), asked);
  await shot("ssh-key"); await say(WRONG);
  const again = await question();
  check("again when it is wrong", again === `${KEY}Wrong passphrase. Try again. Passphrase Cancel Continue`, again);
  await say(RIGHT);
  const report = await fetched();
  check("the fetch is done", git(repo, "rev-parse", "origin/main") === head(seed), report);
  await fetchAll(); const quiet = await fetched();
  check("the next one asks nothing", await none() && !/fail/i.test(quiet), quiet);

  writeFileSync(join(home, "code"), ""); await fetchAll();
  const code = await question();
  check("what a server asks is shown as it is", code === "OpenSSH needs an answer It asks: (git@git.example) Verification code: Answer Cancel Continue", code);
  await shot("ssh-other"); await key("Escape", "Escape", 27);
  const cancelled = await fetched();
  check("Escape cancels", await none() && /cancelled/i.test(cancelled) && content(home, "given-code") !== "\n", cancelled);

  signWithSsh(repo, file); stage(repo, "signed.txt"); await openRepository(repo);
  const before = head(repo); await sign("Signed");
  const signing = await question(), SIGN = `Unlock the signing key A passphrase protects the key that signs: ${file} `;
  check("the key that signs has its own question: a hook must not get the passphrase of a connection", signing === `${SIGN}Passphrase Cancel Continue`, signing);
  await say(WRONG); check("asked again as well", await question() === `${SIGN}Wrong passphrase. Try again. Passphrase Cancel Continue`);
  await key("Escape", "Escape", 27); await wait("document.querySelector('.commit-composer [role=alert]')");
  check("Escape: no commit, and nothing lost", head(repo) === before && state(repo) === "A  signed.txt" && await ev("return document.getElementById('commit-message').value") === "Signed", flat(await text(".commit-composer [role=alert]")));
  await click(button(".commit-composer", "Commit staged changes")); await question(); await say(RIGHT); await signed();
  check("the commit is signed", last(repo) === "Signed G", last(repo));
  await leaves();
}

/** A key of GnuPG, protected by `RIGHT`, that signs the commits of `project`. */
async function gpgProject() {
  const bin = join(git(work, "--exec-path"), "../../../usr/bin"), gnupg = (name, args, input) => execFileSync(join(bin, `${name}.exe`), args, { env, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  // Whatever happens, its own window cannot open.
  writeFileSync(join(home, "gpg-agent.conf"), "pinentry-program /usr/bin/false\n");
  process.once("exit", () => { try { gnupg("gpgconf", ["--kill", "all"]); } catch { /* it has not started */ } });
  gnupg("gpg", ["--batch", "--pinentry-mode", "loopback", "--generate-key"], `Key-Type: eddsa\nKey-Curve: ed25519\nKey-Usage: sign\nName-Real: E2E\nName-Email: e2e@example.invalid\nExpire-Date: 0\nPassphrase: ${RIGHT}\n%commit\n`);
  const keyId = gnupg("gpg", ["--list-keys", "--with-colons"]).match(/^fpr:+(\w+):/m)[1], forget = () => gnupg("gpgconf", ["--reload", "gpg-agent"]);
  const repo = create("project", { "f.txt": "base\n" });
  git(repo, "switch", "-qc", "topic"); commit(repo, "Theirs", { "f.txt": "theirs\n" }); git(repo, "switch", "-qc", "other", "main"); commit(repo, "Other", { "other.txt": "other\n" });
  git(repo, "switch", "-q", "main"); commit(repo, "Mine", { "f.txt": "mine\n" });
  git(repo, "config", "user.signingKey", keyId); git(repo, "config", "commit.gpgSign", "true"); forget();
  const SIGN = `Unlock the signing key A passphrase protects the key that signs: ${keyId} `;
  return { repo, forget, SIGN, asks: `${SIGN}Passphrase Cancel Continue` };
}

async function gpgGroup() {
  const { repo, forget, SIGN, asks } = await gpgProject();
  stage(repo, "one.txt"); await openRepository(repo); await sign("One");
  const asked = await question();
  check("the passphrase of a GPG key is asked for, and says for which key", asked === asks, asked);
  await shot("gpg"); await say(WRONG);
  const again = await question();
  check("again when it is wrong", again === `${SIGN}Wrong passphrase. Try again. Passphrase Cancel Continue`, again);
  await say(RIGHT); await signed();
  check("the commit is signed", last(repo) === "One G", last(repo));
  stage(repo, "two.txt"); await openRepository(repo); await sign("Two"); await signed();
  check("gpg remembers it for the next one", last(repo) === "Two G", last(repo));

  forget(); stage(repo, "three.txt"); await openRepository(repo); await sign("Three"); await question(); await key("Escape", "Escape", 27);
  await wait("document.querySelector('.commit-composer [role=alert]')");
  const refusal = flat(await text(".commit-composer [role=alert]"));
  check("Escape: no commit, and it says why", last(repo) === "Two G" && state(repo) === "A  three.txt" && /Cancelled: no passphrase was given/.test(refusal), refusal);
  await shot("gpg-cancelled"); await ev("document.querySelector('.commit-composer input[type=checkbox]').click()"); await type("commit-message", "Amended"); await click(button(".commit-composer", "Amend commit"));
  check("an amend asks", await question() === asks); await say(RIGHT); await signed();
  check("and is signed", last(repo) === "Amended G", last(repo));
  await leaves();
}

async function gpgMoreGroup() {
  const { repo, forget, asks } = await gpgProject();
  await openRepository(repo); await askBranch("other", button(".branch-details", "Merge into current…"), "Merge"); await click(button(DIALOG, "Merge"));
  check("a merge asks", await question() === asks); await say(RIGHT); await answered();
  check("and is signed", last(repo) === "Merge branch 'other' into main G", last(repo));

  run(repo, ["merge", "topic"]); write(repo, "f.txt", "both\n"); git(repo, "add", "f.txt"); forget(); await openRepository(repo);
  await openDialog("continue"); await shot("continue");
  if (await ev("return !!document.getElementById('operation-acknowledge')")) await ev("document.getElementById('operation-acknowledge').click()");
  await press("operation-confirm");
  check("so does the end of a merge that stopped", await question() === asks); await shot("continue-asked"); await say(RIGHT);
  await wait("document.querySelector('.operation-result')");
  check("which is signed", last(repo) === "Merge branch 'topic' G", last(repo));

  forget(); await click(button(".tag-group", "New tag")); await wait(`document.querySelector('${DIALOG} #tag-create-title')`);
  await ev("document.querySelector('dialog[open] input[required]').focus()"); await cdp("Input.insertText", { text: "v1" });
  await ev(`const s=document.querySelector('${DIALOG} select');s.value='annotated';s.dispatchEvent(new Event('change',{bubbles:true}))`);
  await wait(`document.querySelector('${DIALOG} textarea')`); await ev(`document.querySelector('${DIALOG} textarea').focus()`); await cdp("Input.insertText", { text: "First" });
  await click(`document.querySelector('${DIALOG} input[type=checkbox]')`); await click(button(DIALOG, "Review creation")); await click(button(DIALOG, "Confirm creation"));
  check("a signed tag asks", await question() === asks); await say(RIGHT); await answered();
  check("and is signed", /^gpg: Good signature/m.test(run(repo, ["verify-tag", "v1"]).stderr), run(repo, ["verify-tag", "v1"]).stderr);
  await leaves();
}

async function togetherGroup() {
  const { url, push, host } = await served(), repo = join(work, "project"), file = sshKey("id_sign");
  git(work, "clone", "-q", join(work, "server", "project.git"), repo); git(repo, "remote", "set-url", "origin", url); push("Two", { "f.txt": "two\n" });
  signWithSsh(repo, file); stage(repo, "one.txt"); await openRepository(repo);
  await type("commit-message", "One"); await click(FETCH); await wait(`${button(DIALOG, "Fetch")}&&!${button(DIALOG, "Fetch")}.disabled`);
  await ev(`${button(DIALOG, "Fetch")}.click();setTimeout(()=>${button(".commit-composer", "Commit staged changes")}.click(),100)`);
  const two = [];
  for (let i = 0; i < 2; i++) { const asked = await question(); two.push(asked === asks(host) ? "http" : asked.includes(file) ? "sign" : asked); await sleep(1500); await say(...two[i] === "http" ? ["tester", RIGHT] : [RIGHT]); }
  await signed(); const report = await fetched();
  check("two commands that ask at the same time are answered one after the other", two.sort().join() === "http,sign" && last(repo) === "One G" && git(repo, "rev-parse", "origin/main") !== git(repo, "rev-parse", "HEAD~"), `${two} ${last(repo)} ${report}`);

  stage(repo, "two.txt"); await openRepository(repo); const before = head(repo); await sign("Two"); await question();
  await cdp("Page.reload"); await sleep(500);
  // From the page that goes away, Tauri sends the command that ran once more (#92): this one asks in the new page.
  if (await wait(`document.querySelector('${ASK}')`, 8000)) await key("Escape", "Escape", 27);
  let still; for (let i = 0; i < 20 && (still = running().filter((name) => /^(git|sh|ssh-keygen)\.exe$/.test(name))).length; i++) await sleep(500);
  check("a page that is loaded again refuses what was asked before", await none() && !still.length && head(repo) === before, still.join());
  await openRepository(repo); await sign("Two"); await question();
  check("and can ask again", !await none());
  await leaves();
  check("a window closed on a question makes nothing", head(repo) === before && state(repo) === "A  two.txt", state(repo));
}

await main(fileURLToPath(import.meta.url), { http: httpGroup, lfs: lfsGroup, push: pushGroup, ssh: sshGroup, gpg: gpgGroup, "gpg-more": gpgMoreGroup, together: togetherGroup });
