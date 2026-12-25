// Issue #70: the dates, as the settings ask. As in the Kotlin app, a format is that of the system or a Java pattern.
import type { Settings } from "./settings.ts";

/** The day alone, in a list; with the time; the same whatever the day, for a tooltip that says which day Today is. */
export type DateStyle = "day" | "time" | "full";
type DateSettings = Pick<Settings, "date_format_use_default" | "date_format_custom_format" | "date_format_is_24h" | "date_format_use_relative">;

let region: string | undefined;
const formats = new Map<string, Intl.DateTimeFormat>();

/** From now on, the formats are those of this language and region: those of the WebView without one, or if it has no such one. */
export function setRegion(tag: string | null) {
  formats.clear();
  try {
    region = tag ? Intl.getCanonicalLocales(tag)[0] : undefined;
  } catch {
    region = undefined;
  }
}

/** A format takes longer to make than to use, and a history has thousands of dates. */
function format(date: Date, options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify(options);
  const known = formats.get(key) ?? new Intl.DateTimeFormat(region, options);
  formats.set(key, known);
  return known.format(date);
}

const digits = (value: number, length: number) => String(value).padStart(length, "0");
const FIELDS = new Map<string, (date: Date) => string>([
  ["d", (date) => String(date.getDate())],
  ["dd", (date) => digits(date.getDate(), 2)],
  ["M", (date) => String(date.getMonth() + 1)],
  ["MM", (date) => digits(date.getMonth() + 1, 2)],
  ["MMM", (date) => format(date, { month: "short" })],
  ["MMMM", (date) => format(date, { month: "long" })],
  ["y", (date) => String(date.getFullYear())],
  ["yy", (date) => digits(date.getFullYear() % 100, 2)],
  ["yyyy", (date) => digits(date.getFullYear(), 4)],
  ["E", (date) => format(date, { weekday: "short" })],
  ["EE", (date) => format(date, { weekday: "short" })],
  ["EEE", (date) => format(date, { weekday: "short" })],
  ["EEEE", (date) => format(date, { weekday: "long" })],
]);

/** A day written with a Java pattern, or null when this is not one. What is between quotes is written as it is. */
export function formatPattern(pattern: string, date: Date): string | null {
  let text = "";
  for (const [part, letter] of pattern.matchAll(/'(?:[^']|'')*'|([A-Za-z])\1*|[^]/g)) {
    if (letter) {
      const field = FIELDS.get(part);
      if (!field) return null;
      text += field(date);
    } else if (part === "'") return null; // never closed
    else text += part === "''" ? "'" : part.replace(/^'|'$/g, "").replace(/''/g, "'");
  }
  return text.trim() || null;
}

export function formatDate(date: Date, settings: DateSettings, style: DateStyle, now = new Date()): string {
  if (Number.isNaN(date.getTime())) return "Unknown date"; // Git keeps whatever a commit says
  const system = settings.date_format_use_default;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isOn = (day: Date) => day.toDateString() === date.toDateString();
  const relative = style !== "full" && settings.date_format_use_relative && (isOn(now) ? "Today" : isOn(yesterday) && "Yesterday");
  const day = relative || !system && formatPattern(settings.date_format_custom_format, date) || format(date, { dateStyle: "medium" });
  if (style === "day") return day;
  const hours = date.getHours();
  const time = system ? format(date, { timeStyle: "short" })
    : settings.date_format_is_24h ? `${digits(hours, 2)}:${digits(date.getMinutes(), 2)}`
    : `${digits(hours % 12 || 12, 2)}:${digits(date.getMinutes(), 2)} ${hours < 12 ? "AM" : "PM"}`;
  return `${day} ${time}`;
}
