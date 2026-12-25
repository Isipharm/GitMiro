import assert from "node:assert/strict";
import test from "node:test";
import { isWebViewShortcut, shortcutOf, shortcutText } from "../src/shortcuts.ts";

/** "Ctrl+Shift+S", as the keyboard gives it: Meta is Cmd, or the Windows key. */
function press(keys) {
  const parts = keys.split("+"), key = parts.pop();
  const has = (name) => parts.includes(name);
  return { keyCode: key === "F5" ? 116 : key.charCodeAt(0), ctrlKey: has("Ctrl"), metaKey: has("Meta"), altKey: has("Alt"), shiftKey: has("Shift") };
}

test("a shortcut is found by its key and exactly its modifiers", () => {
  const found = (keys) => shortcutOf(press(keys), false);
  assert.deepEqual(["F5", "Ctrl+R", "Ctrl+U", "Ctrl+P", "Ctrl+B", "Ctrl+S", "Ctrl+Shift+S", "Ctrl+O", "Ctrl+Alt+S"].map(found),
    ["refresh", "refresh", "pull", "push", "branch", "stash", "popStash", "open", "settings"]);
  for (const keys of ["S", "Shift+S", "Alt+S", "Meta+S", "Ctrl+Meta+S", "Ctrl+Alt+Shift+S", "Ctrl+Shift+P", "Ctrl+F5", "Ctrl+T"]) assert.equal(found(keys), undefined, keys);
});

test("on macOS Cmd takes the place of Ctrl", () => {
  const found = (keys) => shortcutOf(press(keys), true);
  assert.deepEqual(["F5", "Meta+R", "Meta+Shift+S", "Meta+Alt+S"].map(found), ["refresh", "refresh", "popStash", "settings"]);
  for (const keys of ["Ctrl+R", "Ctrl+S", "Ctrl+Meta+S"]) assert.equal(found(keys), undefined, keys);
  assert.deepEqual([shortcutText("popStash", true), shortcutText("popStash", false), shortcutText("refresh", true)], ["⌘+Shift+S", "Ctrl+Shift+S", "F5"]);
});

test("the WebView never reloads, prints or saves the page, nor shows its source, whatever comes with the key", () => {
  for (const keys of ["F5", "Shift+F5", "Ctrl+F5", "Ctrl+R", "Ctrl+Shift+R", "Ctrl+P", "Ctrl+Shift+P", "Ctrl+U", "Ctrl+S"]) assert.ok(isWebViewShortcut(press(keys), false), keys);
  for (const keys of ["Meta+R", "Meta+Shift+R", "Meta+P", "Meta+S"]) assert.ok(isWebViewShortcut(press(keys), true), keys);
  for (const keys of ["R", "Shift+P", "Ctrl+C", "Ctrl+V", "Ctrl+A", "Ctrl+Z", "Ctrl+F", "Meta+S"]) assert.ok(!isWebViewShortcut(press(keys), false), keys);
});
