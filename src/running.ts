// Issue #131: what runs in a tab. As in the original app, what is soon over does not show: nothing is disabled, then enabled again. It
// shows once it lasts, or once something is asked for that has to wait for it.
import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** In milliseconds: many actions take about one second here, and the controls would only flash. The words come after one second
 * (`.activity`), where the original app waits 0.3: it does by itself what takes several Git processes here. */
const SOON = 2000;

export const isBlocked = (control: Element) => control.matches(":disabled, [aria-disabled='true']");

/** Clicks on `control`, unless it has gone meanwhile or cannot be used now. */
function press(control: HTMLElement) {
  if (!control.isConnected || isBlocked(control) || control.closest("[inert]") || (document.querySelector("dialog[open]") && !control.closest("dialog"))) return;
  const { activeElement } = document;
  if (!activeElement || activeElement === document.body || isBlocked(activeElement)) control.focus(); // else the user is elsewhere now
  control.click();
}

/** `runs` tells at once whether something does. `shown`: the page of the tab is the one in the window. */
export function useRunning(runs: () => boolean, shown: boolean) {
  const [shows, setShows] = useState(false);
  const [ends, countEnd] = useReducer((ends: number) => ends + 1, 0);
  const showsRef = useRef(shows);
  showsRef.current = shows;
  const timer = useRef(0);
  const started = useRef<HTMLElement | null>(null);
  // What was asked for last: it is told whether its turn has come.
  const waiting = useRef<((goes: boolean) => void) | null>(null);
  function answer(goes: boolean, next: typeof waiting.current = null) {
    const waited = waiting.current;
    waiting.current = next;
    waited?.(goes);
  }

  // A click on what has to wait is not lost: it is made at the end.
  useEffect(() => {
    if (!shown) return;
    function hold(event: MouseEvent) {
      const control = (event.target as Element).closest<HTMLElement>("button, input");
      if (!control || showsRef.current) return; // what is blocked no longer takes any click
      if (!runs()) {
        started.current = control;
        return;
      }
      flushSync(() => setShows(true));
      if (!isBlocked(control)) return flushSync(() => setShows(false));
      event.preventDefault();
      event.stopImmediatePropagation();
      if (control !== started.current) answer(false, (goes) => goes && press(control)); // else it is what runs already
    }
    document.addEventListener("click", hold, true);
    return () => document.removeEventListener("click", hold, true);
  }, [shown]);

  useEffect(() => answer(true), [ends]);

  return {
    /** What runs is to be seen. */
    shows,
    /** How many things have ended. */
    ends,
    began() {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setShows(true), SOON);
    },
    /** `done`: as it was asked for. After anything else, which the user reads first, nothing goes on by itself. */
    ended(done: boolean) {
      window.clearTimeout(timer.current);
      started.current = null; // a shortcut may start the next one: a click on this control is then to be done
      if (!done) answer(false);
      setShows(false);
      countEnd();
    },
    /** For what is asked for otherwise than by a click, while something runs: whether to do it, once that is over. */
    turn() {
      setShows(true);
      return new Promise<boolean>((resolve) => answer(false, resolve));
    },
  };
}
