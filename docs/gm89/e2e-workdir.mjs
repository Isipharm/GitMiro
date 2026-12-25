// GM-89 E2E working directory: always a new, unique directory under the OS temp folder, created by this run.
// Nothing here takes a path from the caller, so a mistyped argument can never become a deletion target.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WORK_PREFIX = "gitmiro-gm89-";

/** Creates the run's directory with its empty Git config and the WebView2 profile path inside it. The application keeps its
 * settings and its log there too, not in the folders of the user: a debug build does so for this variable (issues #70, #71). */
export function createWorkDir() {
  const work = mkdtempSync(join(tmpdir(), WORK_PREFIX));
  const gitConfig = join(work, "empty-gitconfig");
  writeFileSync(gitConfig, "");
  process.env.GITMIRO_DATA_DIR = join(work, "app-data");
  return {
    work,
    gitConfig,
    webviewData: join(work, "webview-data"),
    /** Removes this run's directory only; it takes no argument. Retries while WebView2 releases its files. */
    cleanup: () => rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }),
  };
}
