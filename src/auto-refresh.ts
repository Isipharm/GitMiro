// Issue #66: when the page reads the repository again because it changed on disk, and how what the user looks at stays where
// it is. Rust says that something changed (watch.rs), no more: what did is found by the usual commands.

/** How long to wait before another try, while the user is in the middle of something. */
export const LOOK_AGAIN = 500;
/** How many times a change is read when it fails, each time a little later: Git may stumble on a file that another one holds. */
const TRIES = 5;

/**
 * `refresh` reads the repository again and shows it; false when it failed or something came in between. `blocked`: the user
 * is in the middle of something. `seen`: the last change that what is shown covers, whoever asked for it.
 */
export function createAutoRefresh({ refresh, blocked, seen }: {
  refresh: () => Promise<boolean>;
  blocked: () => boolean;
  seen: () => number;
}) {
  let last = 0;
  let tries = 0;
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const plan = (delay: number) => {
    if (!running && !stopped) timer ??= setTimeout(run, delay);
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
    tries = settled ? 0 : tries + 1;
    // Shown, or left to the next change and to the user who comes back to the window.
    if (last === change && (settled || tries >= TRIES)) last = 0;
    // It changed again meanwhile, maybe all the time: a repository that is slow to read rests as long as it took.
    if (last > seen()) plan(settled ? Date.now() - start : LOOK_AGAIN * tries);
  }

  return {
    /** Something changed on disk: `change` is its number, which only grows. */
    changed(change: number) {
      last = Math.max(last, change);
      plan(0);
    },
    stop() {
      clearTimeout(timer);
      stopped = true;
    },
  };
}

/** Whether a button of the mouse is held on the page. */
export function trackHold(page: EventTarget): () => boolean {
  let held = false;
  // Every event of the pointer tells: none says that the button was released on a scroll bar or out of the window.
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
    page.addEventListener(type, (event) => { held = (event as PointerEvent).buttons > 0; }, true);
  }
  page.addEventListener("blur", () => { held = false; });
  return () => held;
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
