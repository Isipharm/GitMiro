// Issue #92, Windows E2E: the page is loaded again while a command runs, on a real Tauri executable (harness of GM-112).
// Usage: node docs/issue-92/e2e-reload.mjs <exe> <out-dir> [reload]
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { button, cdp, check, click, content, create, ev, git, has, main, openRepository, press, said, type, wait, write } from "../gm112/harness.mjs";

const until = async (condition, timeout = 60000) => { for (const end = Date.now() + timeout; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) if (condition()) return true; return false; };

async function reload() {
  const repo = create("project", { ".gitignore": "*.log\n" }), runs = () => content(repo, "runs.log")?.trim().split("\n").join() ?? "";
  // The hook waits for the script: the commit is still running when the page comes back.
  write(repo, ".git/hooks/pre-commit", "#!/bin/sh\necho start >> runs.log\nwhile [ ! -e go.log ]; do sleep 0.2; done\necho end >> runs.log\nexit 1\n");
  write(repo, "f.txt", "one\n"); git(repo, "add", "f.txt");
  await openRepository(repo);
  await type("commit-message", "Refused"); await click(button(".commit-composer", "Commit staged changes"));
  await until(() => runs() === "start");
  await ev("window.left=true"); await cdp("Page.reload");
  check("the page is loaded again while the hook of a commit runs", await wait("!window.left&&document.querySelector('.repository-layout')") && runs() === "start", runs());
  appendFileSync(join(repo, "go.log"), "");
  await until(() => /end/.test(runs()));
  // Without the fix, the second commit comes as soon as the first one ends.
  check("the hook runs once", !await until(() => runs() !== "start,end", 15000), runs());

  // Tauri must still answer when its protocol is blocked, as it does by `postMessage`.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "const warn=console.warn;console.warn=(...said)=>{if(/^IPC custom protocol failed/.test(said[0]))window.blocked=true;warn(...said)}" });
  await cdp("Network.setBlockedURLs", { urls: ["http://ipc.localhost/*"] });
  await openRepository(repo);
  check("a repository opens when the protocol of Tauri is blocked", await ev("return window.blocked") && await has(".repository-layout"));
}

await main(fileURLToPath(import.meta.url), { reload });
