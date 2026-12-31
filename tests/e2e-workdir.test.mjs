// GM-89: the end-to-end scripts may only delete the temporary directory they created themselves.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import test from "node:test";
import { WORK_PREFIX, createWorkDir } from "../docs/gm89/e2e-workdir.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
/** What every end-to-end script of the issues runs with. */
const harness = readFileSync(join(repoRoot, "docs", "gm112", "harness.mjs"), "utf8");
const inside = (parent, child) => {
  const path = relative(parent, child);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
};
/** A directory the user owns, with a sentinel file, that nothing may delete. */
const sentinelDir = (prefix = "gm89-sentinel-") => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(dir, "sentinel.txt"), "keep me");
  return dir;
};

test("the work directory is new, empty but for its Git config, and directly in the temp folder", () => {
  const run = createWorkDir();
  try {
    assert.equal(dirname(run.work), resolve(tmpdir()));
    assert.ok(basename(run.work).startsWith(WORK_PREFIX));
    assert.deepEqual(readdirSync(run.work), ["empty-gitconfig"]);
    assert.equal(readFileSync(run.gitConfig, "utf8"), "");
  } finally {
    run.cleanup();
  }
});

test("a pre-existing directory with a sentinel survives setup and cleanup, even with the scripts' own prefix", () => {
  const existing = [sentinelDir(), sentinelDir(WORK_PREFIX)];
  try {
    const run = createWorkDir();
    assert.ok(!existing.includes(run.work));
    run.cleanup();
    for (const dir of existing) assert.equal(readFileSync(join(dir, "sentinel.txt"), "utf8"), "keep me");
  } finally {
    for (const dir of existing) rmSync(dir, { recursive: true });
  }
});

test("two runs get distinct directories, and each cleanup removes its own only", () => {
  const first = createWorkDir();
  const second = createWorkDir();
  assert.notEqual(first.work, second.work);
  assert.notEqual(first.webviewData, second.webviewData);
  first.cleanup();
  assert.ok(!existsSync(first.work));
  assert.ok(existsSync(second.gitConfig));
  second.cleanup();
  assert.ok(!existsSync(second.work));
});

test("no arbitrary path can become a deletion target", () => {
  const run = createWorkDir();
  const sentinel = sentinelDir();
  try {
    // The root, the home folder and the source repository are never the work directory nor inside it.
    for (const path of [parse(repoRoot).root, homedir(), repoRoot, process.cwd()]) {
      assert.notEqual(resolve(path), run.work);
      assert.ok(!inside(run.work, path), path);
    }
    assert.ok(!inside(run.work, repoRoot) && !inside(repoRoot, run.work));
    // cleanup takes no path: an argument is ignored.
    assert.equal(run.cleanup.length, 0);
    run.cleanup(sentinel);
    assert.ok(existsSync(join(sentinel, "sentinel.txt")));
    assert.ok(!existsSync(run.work));
  } finally {
    rmSync(sentinel, { recursive: true });
  }
  // The only recursive deletion of the scripts is the helper's: they remove the folder around it, once empty.
  assert.doesNotMatch(harness, /rmSync|mkdtemp|unlink/);
  assert.deepEqual(harness.match(/rmdirSync\([^)]*\)/g), ["rmdirSync(neutral)"]);
});

test("the WebView2 profile and the test repositories stay inside the run's directory", () => {
  const run = createWorkDir();
  try {
    assert.ok(inside(run.work, run.webviewData));
    assert.ok(inside(run.work, run.gitConfig));
    assert.match(harness, /WEBVIEW2_USER_DATA_FOLDER: webviewData/);
    assert.match(harness, /GIT_CONFIG_GLOBAL: gitConfig/);
    for (const repository of [/repo = join\(work, name\)/, /bare = join\(work, "/, /other = join\(work, "/]) assert.match(harness, repository);
  } finally {
    run.cleanup();
  }
});

test("screenshots are never removed by the fixtures cleanup", () => {
  const shots = sentinelDir("gm89-shots-");
  try {
    writeFileSync(join(shots, "1-branch-list.png"), "png");
    const run = createWorkDir();
    mkdirSync(join(run.work, "branches-repo"));
    writeFileSync(join(run.work, "branches-repo", "notes.txt"), "fixture");
    assert.ok(!inside(run.work, shots) && !inside(shots, run.work));
    run.cleanup();
    assert.deepEqual(readdirSync(shots).sort(), ["1-branch-list.png", "sentinel.txt"]);
  } finally {
    rmSync(shots, { recursive: true });
  }
});
