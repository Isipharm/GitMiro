import assert from "node:assert/strict";
import test from "node:test";
import { highlight } from "../src/syntax.ts";

/** Lines written as in a patch, with their colored parts between marks: [keyword], {annotation}, <comment>. */
function colored(path, ...lines) {
  const kinds = { " ": "context", "+": "added", "-": "removed" };
  const tokens = highlight(lines.map((line) => ({ kind: kinds[line[0]], text: line.slice(1), no_newline: false })), path);
  tokens.forEach((line, index) => assert.equal(line.map(({ text }) => text).join(""), lines[index].slice(1), "no text is lost"));
  const marks = { keyword: "[]", annotation: "{}", comment: "<>" };
  return tokens.map((line) => line.map(({ text, kind }) => (kind ? marks[kind][0] + text + marks[kind][1] : text)).join(""));
}

test("keywords, annotations and comments are colored, by the extension of the file", () => {
  const cases = [
    ["a/b.kt", "@Test fun main() = if (x) null else y // done", "{@Test} [fun] main() = [if] (x) [null] [else] y <// done>"],
    ["b.rs", "#[derive(Debug)] pub fn f<'a>(x: &'a str) {}", "{#[derive(Debug)]} [pub] [fn] f<'a>(x: &'a str) {}"],
    ["c.tsx", "export const a = async () => { return null; }", "[export] [const] a = [async] () => { [return] [null]; }"],
    ["d.py", "@app.get def run(self): # not here", "{@app.get} [def] run(self): <# not here>"],
    ["e.JAVA", "@Override public void run() {}", "{@Override} [public] [void] run() {}"],
    ["f.cs", "[HttpGet(\"{id}\")] public int A(int[] x) => x[0];", "{[HttpGet(\"{id}\")]} [public] [int] A([int][] x) => x[0];"],
    ["g.cpp", "#include <a.h> // x", "[#include] <a.h> <// x>"],
    ["h.php", "#[Pure] function f($class) { # old", "{#[Pure]} [function] f($class) { <# old>"],
    ["i.sql", "select Name from Users -- all", "[select] Name [from] Users <-- all>"],
    ["j.rb", "def x = nil # y", "[def] x = [nil] <# y>"],
    ["k.go", "func f() { defer x() }", "[func] f() { [defer] x() }"],
    ["l.dart", "@override final x = late;", "{@override} [final] x = [late];"],
    ["m.swift", "@objc guard let x else { return }", "{@objc} [guard] [let] x [else] { [return] }"],
    ["n.scala", "object A extends B", "[object] A [extends] B"],
    ["o.lua", "local x = nil -- y", "[local] x = [nil] <-- y>"],
    ["p.m", "@interface A : NSObject", "[@interface] A : [NSObject]"],
    ["q.sh", "if [[ $# -gt 1 ]]; then echo ${x#y}; fi # end", "[if] [[[] $# -gt 1 []]]; [then] echo ${x#y}; [fi] <# end>"],
  ];
  for (const [path, line, expected] of cases) assert.deepEqual(colored(path, ` ${line}`), [expected], path);
});

test("a file of another type keeps its text", () => {
  for (const path of ["notes.txt", "Makefile", "rs", "a.rs/b", "x.constructor", ".gitignore"]) {
    assert.deepEqual(colored(path, " if (x) return // y"), ["if (x) return // y"], path);
  }
});

test("nothing is colored inside a string, and a string keeps a comment mark", () => {
  assert.deepEqual(colored("a.ts",
    " f(\"if // \\\" for\", 'new', `while`) // if",
    " const url = 'https://a.b/c';",
    " `for ${x}",
    " in` in",
  ), [
    "f(\"if // \\\" for\", 'new', `while`) <// if>",
    "[const] url = 'https://a.b/c';",
    "`for ${x}",
    "in` [in]",
  ]);
  assert.deepEqual(colored("a.py", ' """Return if', ' not found."""', " return"), ['"""Return if', 'not found."""', "[return]"]);
});

test("a member, an attribute and a key are not keywords", () => {
  assert.deepEqual(colored("a.tsx", ' <input type="text" /> event.type { type: 1, from?: x } x == null, default: y=null'),
    ['<input type="text" /> event.type { type: 1, from?: x } x == [null], [default]: y=[null]']);
  assert.deepEqual(colored("a.cs", " default: x.is ifs iffy"), ["[default]: x.is ifs iffy"]);
});

test("a comment of several lines is colored to its end, on each side of the change", () => {
  assert.deepEqual(colored("a.rs", " let /* one", " if two", " */ let", "-/* old", "-if", "+if", " if"),
    ["[let] </* one>", "<if two>", "<*/> [let]", "</* old>", "<if>", "[if]", "[if]"]);
  // The hunk starts inside a comment: only its end is there.
  assert.deepEqual(colored("a.java", "  * if", "  */", " if"), ["<* if>".replace("<", "< "), "< */>", "[if]"]);
  // A pattern of files is no end of a comment.
  assert.deepEqual(colored("a.ts", " if", ' const all = "**/*.ts";'), ["[if]", '[const] all = "**/*.ts";']);
  assert.deepEqual(colored("a.lua", " --[[ if", " end ]] end"), ["<--[[ if>", "<end ]]> [end]"]);
});

test("a very long line and a large hunk stay cheap", () => {
  assert.deepEqual(colored("a.js", ` ${"if ".repeat(1000)}`), ["if ".repeat(1000)]);
  const lines = Array.from({ length: 20_000 }, () => ({ kind: "context", text: "if (a) return b; // c", no_newline: false }));
  const start = performance.now();
  assert.equal(highlight(lines, "a.js").length, 20_000);
  assert.ok(performance.now() - start < 2000);
});
