// GM-112: Git over HTTP on the loopback, through Git's own git-http-backend, for the push scenarios (as in docs/gm99).
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";

/** Serves the bare repositories of `root`, to the requests that are `allowed`. */
export async function startGitServer(root, env, allowed = () => true) {
  const backend = join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "git-http-backend.exe");
  const server = createServer((req, res) => {
    if (!allowed(req)) return res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitMiro"' }).end();
    const url = new URL(req.url, "http://127.0.0.1");
    const child = spawn(backend, [], { env: { ...env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] ?? "", CONTENT_LENGTH: req.headers["content-length"] ?? "0", REMOTE_ADDR: "127.0.0.1", GATEWAY_INTERFACE: "CGI/1.1",
      HTTP_GIT_PROTOCOL: req.headers["git-protocol"] ?? "" }, stdio: ["pipe", "pipe", "ignore"] });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("close", () => {
      const output = Buffer.concat(chunks), end = output.indexOf("\r\n\r\n");
      const headers = Object.fromEntries(output.subarray(0, end).toString("latin1").split("\r\n").map((line) => line.split(/:\s*/, 2)));
      res.writeHead(Number.parseInt(headers.Status ?? "200", 10), headers); res.end(output.subarray(end + 4));
    });
    req.pipe(child.stdin);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref(); // a script that fails still ends
  return { url: (name) => `http://127.0.0.1:${server.address().port}/${name}`, close: () => server.close() };
}
