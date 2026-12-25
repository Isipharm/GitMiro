import assert from "node:assert/strict";
import test from "node:test";
import { formatDate, formatPattern, setRegion } from "../src/dates.ts";

const system = { date_format_use_default: true, date_format_custom_format: "dd MMM yyyy", date_format_is_24h: true, date_format_use_relative: true };
const custom = { ...system, date_format_use_default: false };
const now = new Date(2026, 2, 1, 8, 0); // the first of March
const at = (day, hours = 17, minutes = 5) => new Date(2026, 2, day, hours, minutes);
// Some spaces of a format do not break.
const written = (date, settings, style) => formatDate(date, settings, style, now).replace(/\s/g, " ");

test("the system gives its format, or that of the region that Rust names", () => {
  for (const [region, day, time] of [["fr-FR", "15 mars 2026", "17:05"], ["en-US", "Mar 15, 2026", "5:05 PM"]]) {
    setRegion(region);
    assert.equal(written(at(15), system, "day"), day);
    assert.equal(written(at(15), system, "time"), `${day} ${time}`);
  }
  // Windows has names that are no language: the WebView decides then.
  setRegion("en-US");
  for (const unknown of ["x", "a_b", "", null]) {
    setRegion(unknown);
    assert.equal(written(at(15), system, "day"), new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(at(15)).replace(/\s/g, " "));
  }
  setRegion("en-US");
});

test("a custom format is a Java pattern", () => {
  const date = new Date(2026, 6, 4);
  for (const [pattern, text] of [
    ["dd MMM yyyy", "04 Jul 2026"], ["d/M/yy", "4/7/26"], ["EEEE d MMMM y", "Saturday 4 July 2026"], ["EEE dd.MM.yyyy", "Sat 04.07.2026"], ["EE", "Sat"],
    ["d 'of' MMMM", "4 of July"], ["d 'o''clock' ''yy", "4 o'clock '26"],
  ]) assert.equal(formatPattern(pattern, date), text);
  for (const invalid of ["", "  ", "dd MMM yyyy HH", "DD", "ddd", "d 'of", "constructor", "Z"]) assert.equal(formatPattern(invalid, date), null, invalid);

  assert.equal(written(at(15), custom, "day"), "15 Mar 2026");
  assert.equal(written(at(15), custom, "time"), "15 Mar 2026 17:05");
  const times = [[0, "12:05 AM"], [9, "09:05 AM"], [12, "12:05 PM"], [17, "05:05 PM"]];
  for (const [hours, time] of times) assert.equal(written(at(15, hours), { ...custom, date_format_is_24h: false }, "time"), `15 Mar 2026 ${time}`);
  // Never without a date, whatever the file of the settings says.
  assert.equal(written(at(15), { ...custom, date_format_custom_format: "?" }, "day"), "?");
  assert.equal(written(at(15), { ...custom, date_format_custom_format: "HH" }, "day"), "Mar 15, 2026");
});

test("Today and Yesterday replace the day, but in a tooltip", () => {
  assert.equal(written(at(1, 0), system, "day"), "Today");
  assert.equal(written(at(1), custom, "time"), "Today 17:05");
  // The day before is in another month.
  assert.equal(written(new Date(2026, 1, 28, 23, 59), system, "day"), "Yesterday");
  assert.equal(written(new Date(2026, 1, 27), system, "day"), "Feb 27, 2026");
  assert.equal(written(new Date(2025, 2, 1), system, "day"), "Mar 1, 2025");
  assert.equal(written(at(1), custom, "full"), "01 Mar 2026 17:05");
  assert.equal(written(at(1), { ...custom, date_format_use_relative: false }, "day"), "01 Mar 2026");
});

test("a commit may have a date that is none", () => {
  for (const style of ["day", "time", "full"]) assert.equal(formatDate(new Date("584554049253-01-01"), system, style), "Unknown date");
});
