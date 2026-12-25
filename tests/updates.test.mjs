import assert from "node:assert/strict";
import test from "node:test";
import { changesText } from "../src/updates.ts";

test("the notes of a release become a plain list", () => {
  const notes = [
    "## What's Changed",
    "* feat(app): open each repository in its tab by @someone in https://github.com/Isipharm/GitMiro/pull/12",
    "- fix(app): a * star and a # sign stay",
    "",
    "**Full Changelog**: https://github.com/Isipharm/GitMiro/compare/v3.0.0...v3.1.0",
  ].join("\r\n");
  assert.equal(changesText(notes), "• feat(app): open each repository in its tab (#12)\n• fix(app): a * star and a # sign stay");
  for (const empty of [null, "", "## What's Changed\r\n"]) assert.equal(changesText(empty), "No details.");
});
