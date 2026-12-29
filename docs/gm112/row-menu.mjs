// The menu of a row of the side panel or of the history, opened from the keyboard: for the shared harness, and for the older
// scripts that have a driver of their own. `send` runs a DevTools command, `ev` some code in the page, `wait` waits for a condition.
export function rowMenu(send, ev, wait) {
  const entry = (label) => `[...document.querySelectorAll('.context-menu [role=menuitem]')].find((e)=>e.textContent===${JSON.stringify(label)})`;
  const key = async (event) => { for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, ...event }); };
  /** Shift+F10 on the row. */
  async function openRowMenu(row) {
    if (!await wait(row)) throw Error(`no row: ${row}`);
    await ev(`${row}.focus()`);
    await key({ key: "F10", code: "F10", windowsVirtualKeyCode: 121, modifiers: 8 });
    if (!await wait("document.querySelector('.context-menu')")) throw Error(`no menu on ${row}`);
  }
  async function closeRowMenu() {
    await key({ key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await wait("!document.querySelector('.context-menu')");
  }
  /** Why the menu of a row does not let one choose an entry now: "" when it does, null when the entry is not there at all. */
  async function whyNot(row, label) {
    await openRowMenu(row);
    const why = await ev(`const e=${entry(label)};return !e?null:e.getAttribute('aria-disabled')==='true'?e.title||'busy':''`);
    await closeRowMenu();
    return why;
  }
  /** Chooses it, once GitMiro is no longer busy: what a menu offers does not change while it is open. */
  async function chooseOn(row, label) {
    for (const end = Date.now() + 40000; await whyNot(row, label) !== "";) if (Date.now() > end) throw Error(`cannot choose ${label} on ${row}`);
    await openRowMenu(row);
    await ev(`${entry(label)}.click()`);
  }
  return { entry, openRowMenu, closeRowMenu, whyNot, chooseOn };
}
