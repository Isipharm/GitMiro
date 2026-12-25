import assert from "node:assert/strict";
import test from "node:test";
import { gravatarUrl } from "../src/gravatar.ts";
import { SCALES, findProblem, toSave } from "../src/settings.ts";

const settings = {
  date_format_use_default: true, date_format_custom_format: "dd MMM yyyy",
  use_proxy: false, proxy_host_name: "", proxy_port_number: 80,
};
const problem = (change) => findProblem({ ...settings, ...change })?.setting;

test("a problem names the setting to change", () => {
  assert.equal(problem({}), undefined);
  assert.equal(problem({ date_format_custom_format: "nope" }), undefined, "it is not used");
  assert.equal(problem({ date_format_custom_format: "nope", date_format_use_default: false }), "date_format_custom_format");
  const proxy = { use_proxy: true, proxy_host_name: "proxy.example" };
  for (const host of ["proxy", "proxy.example", "192.0.2.7", "[2001:db8::7]", "my_proxy", "près.example"]) assert.equal(problem({ ...proxy, proxy_host_name: host }), undefined, host);
  for (const host of ["", " ", "http://proxy.example", "proxy.example:8080", "me@proxy", "proxy/x", "a b", "[::"]) assert.equal(problem({ ...proxy, proxy_host_name: host }), "proxy_host_name", host);
  for (const port of [NaN, 0, -1, 1.5, 65536]) assert.equal(problem({ ...proxy, proxy_port_number: port }), "proxy_port_number", String(port));
  assert.equal(problem({ ...proxy, proxy_port_number: 65535 }), undefined);
});

test("a proxy that is not used does not prevent a save", () => {
  const saved = { ...settings, proxy_host_name: "old", proxy_port_number: 3128 };
  const draft = (change) => ({ ...saved, terminal_path: "wt", ...change });
  for (const half of [{ proxy_host_name: "http://" }, { proxy_port_number: NaN }]) assert.deepEqual(toSave(draft(half), saved), draft({}));
  assert.deepEqual(toSave(draft({ proxy_host_name: "new" }), saved), draft({ proxy_host_name: "new" }));
  assert.deepEqual(toSave(draft({ proxy_host_name: "" }), saved), draft({ proxy_host_name: "" }));
  const used = draft({ use_proxy: true, proxy_host_name: "http://new" });
  assert.equal(findProblem(toSave(used, { ...saved, use_proxy: true }))?.setting, "proxy_host_name", "the former one does not take its place");
});

test("the scales are those that Rust takes", () => {
  assert.deepEqual([SCALES[0], SCALES[1], SCALES.at(-1), SCALES.length], [75, 100, 300, 10]);
});

test("Gravatar is told a hash of the address, as it asks for it", async () => {
  const url = await gravatarUrl(" Ada@Example.invalid ");
  assert.equal(url, await gravatarUrl("ada@example.invalid"));
  assert.match(url, /^https:\/\/www\.gravatar\.com\/avatar\/[0-9a-f]{64}\?s=60&d=404$/);
  assert.doesNotMatch(url, /ada|example/i);
});
