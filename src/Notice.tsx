// Issue #112: what a page says it is doing or has done, over the bottom of the window as in the Kotlin app.
import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

/** `quiet`: only for who hears it, as the page shows it by itself. */
export type Words = string | { quiet: string };
/** `turn` counts what was said: the same words twice show twice. */
type Activity = { text: string; quiet: boolean; turn: number };
export const SILENCE: Activity = { text: "", quiet: true, turn: 0 };

/** A reducer. A function changes what was said last, or leaves it as it is. */
export function nextActivity(last: Activity, next: Words | ((text: string) => string)): Activity {
  const words = typeof next === "function" ? next(last.text) : next;
  if (words === last.text && (!words || typeof next === "function")) return last;
  const said = typeof words === "string" ? { text: words, quiet: !words } : { text: words.quiet, quiet: true };
  return { ...said, turn: last.turn + 1 };
}

/** What ends with « … » shows for as long as it is said, the rest for the time to read it. The words then stay for who hears them. */
export function Notice({ activity: { text, quiet, turn }, place }: { activity: Activity; place: HTMLElement | null }) {
  const [over, setOver] = useState(0);
  const running = text.endsWith("…");
  return place && createPortal(
    <span
      key={turn}
      className={quiet || over === turn ? "visually-hidden" : running ? "running" : undefined}
      style={running ? undefined : { animationDuration: `${Math.max(2, text.length / 16)}s` }}
      onAnimationEnd={() => running || setOver(turn)}
    >
      <Icon name={running ? "sync" : "info"} size={running ? 20 : 24} />{text}
    </span>,
    place,
  );
}
