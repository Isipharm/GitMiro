// Issue #66: when the page reads the repository again because it changed on disk, and how what the user looks at stays where
// it is. Rust says that something changed (watch.rs), no more: what did is found by the usual commands.

/** How long to wait before another try, while the user is in the middle of something. */
export const LOOK_AGAIN = 500;

/**
 * `refresh` reads the repository again and shows it; false when something came in between, to try again later. `blocked`:
 * the user is in the middle of something. `seen`: the last change that what is shown covers, whoever asked for it.
 */
export function createAutoRefresh({ refresh, blocked, seen }: {
  refresh: () => Promise<boolean>;
  blocked: () => boolean;
  seen: () => number;
}) {
  let last = 0;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rested = 0;

  const plan = (delay: number) => {
    if (!running) timer ??= setTimeout(run, delay);
  };

  async function run() {
    timer = undefined;
    if (last <= seen()) return;
    if (blocked()) return plan(LOOK_AGAIN);
    const change = last;
    const start = Date.now();
    running = true;
    const settled = await refresh();
    running = false;
    // A repository that is slow to read rests as long as it took.
    rested = 2 * Date.now() - start;
    // A read that failed is not tried again: the next change does it, or the user who comes back to the window.
    if (settled && last === change) last = 0;
    if (last > seen()) plan(Math.max(rested - Date.now(), settled ? 0 : LOOK_AGAIN));
  }

  return {
    /** Something changed on disk: `change` is its number, which only grows. */
    changed(change: number) {
      last = Math.max(last, change);
      plan(Math.max(rested - Date.now(), 0));
    },
    stop() {
      clearTimeout(timer);
      running = true;
    },
  };
}

/** Whether a button of the mouse is held on the page, or something is dragged over it. */
export function trackHold(page: EventTarget): () => boolean {
  let held = false;
  let dragged = false;
  // Every event of the pointer tells: none says that the button was released on a scroll bar or out of the window.
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
    page.addEventListener(type, (event) => { held = (event as PointerEvent).buttons > 0; }, true);
  }
  page.addEventListener("dragstart", () => { dragged = true; }, true);
  page.addEventListener("dragend", () => { dragged = false; }, true);
  page.addEventListener("blur", () => { held = dragged = false; });
  return () => held || dragged;
}

/** Whether two reads of the status show the same thing. */
export function sameStatus<T extends { seen: number }>(shown: T, read: T): boolean {
  return JSON.stringify({ ...shown, seen: 0 }) === JSON.stringify({ ...read, seen: 0 });
}

/** The lists that scroll. */
const LISTS = ".commit-history, .status-pane ul, .reference-sidebar";

/**
 * Runs `show`, which changes the page at once, and leaves the rows in sight where they are when others come or go above
 * them. The WebViews of macOS and Linux do not do it by themselves.
 */
export function keepInPlace(show: () => void) {
  const top = (row: Element, list: Element) => row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const lists = [...document.querySelectorAll(LISTS)].filter((list) => list.scrollTop > 0).map((list) => ({
    list,
    rows: [...list.querySelectorAll("li")].map((row) => ({ row, was: top(row, list) })).filter(({ was }) => was >= 0),
  }));
  show();
  for (const { list, rows } of lists) {
    const mark = rows.find(({ row }) => row.isConnected);
    if (mark) list.scrollTop += top(mark.row, list) - mark.was;
  }
}

/**
 * Where the focus goes if the control that has it goes: to the first button of the next row that stays, else of the previous
 * one. That button opens or selects: a key pressed at that moment must not stage another file. Null without focus.
 */
export function nextFocus(): (() => HTMLElement | null) | null {
  const { activeElement } = document;
  if (!activeElement || activeElement === document.body) return null;
  const row = activeElement.closest("li");
  const rows = [...row?.parentElement?.children ?? []];
  const at = row ? rows.indexOf(row) : 0;
  return () => [...rows.slice(at), ...rows.slice(0, at).reverse()].find((row) => row.isConnected)?.querySelector("button") ?? null;
}
