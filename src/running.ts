// Issue #131: what runs in a tab. As in the original app, what is soon over does not show: nothing is disabled, then enabled again. It
// shows once it lasts, or once something is asked for that has to wait for it.
import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** In milliseconds. The original app waits 300: it does by itself what takes several Git processes here. */
const SOON = 1000;

export const isBlocked = (control: Element) => control.matches(":disabled, [aria-disabled='true']");

/** `runs` tells at once whether something does. `shown`: the page of the tab is the one in the window. */
export function useRunning(runs: () => boolean, shown: boolean) {
  const [shows, setShows] = useState(false);
  const [ends, countEnd] = useReducer((ends: number) => ends + 1, 0);
  const showsRef = useRef(shows);
  showsRef.current = shows;
  const timer = useRef(0);
  const started = useRef<HTMLElement | null>(null);
  const waiting = useRef<HTMLElement | null>(null);

  // A click on what has to wait is not lost: it is made at the end.
  useEffect(() => {
    if (!shown) return;
    function wait(event: MouseEvent) {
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
      if (control !== started.current) waiting.current = control; // else it is what runs already
    }
    document.addEventListener("click", wait, true);
    return () => document.removeEventListener("click", wait, true);
  }, [shown]);

  useEffect(() => {
    const control = waiting.current;
    waiting.current = null;
    if (!control?.isConnected || isBlocked(control) || control.closest("[inert]") || (document.querySelector("dialog[open]") && !control.closest("dialog"))) return;
    const { activeElement } = document;
    if (!activeElement || activeElement === document.body || isBlocked(activeElement)) control.focus(); // else the user is elsewhere now
    control.click();
  }, [ends]);

  return {
    /** What runs is to be seen. */
    shows,
    /** How many things have ended. */
    ends,
    began() {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setShows(true), SOON);
    },
    /** `done`: as it was asked for. After anything else, which the user reads first, no click is made. */
    ended(done: boolean) {
      window.clearTimeout(timer.current);
      if (!done) waiting.current = null;
      setShows(false);
      countEnd();
    },
    /** For what is asked for without a click, and is not done. */
    showNow: () => setShows(true),
  };
}
