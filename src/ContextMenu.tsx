// Issue #73: every menu of the app: the one that a right click, the menu key or Shift+F10 opens on a row, and those of the toolbar. It
// is a modal <dialog>: nothing behind it answers, and the browser gives the focus back when it closes. What it offers: menus.ts.
import { type KeyboardEvent, type SyntheticEvent, Fragment, useEffect } from "react";
import { flushSync } from "react-dom";
import { Icon } from "./icons";
import type { MenuGroups, MenuItem } from "./menus";

/** `x`, `y`: the corner it opens at, in the window. */
export type Menu = { label: string; groups: MenuGroups; x: number; y: number };

/** Kept inside the window. Stable, so React calls it only when the menu mounts. */
function show(dialog: HTMLDialogElement) {
  dialog.showModal();
  const { left, top, width, height } = dialog.getBoundingClientRect();
  dialog.style.left = `${Math.max(0, Math.min(left, window.innerWidth - width))}px`;
  dialog.style.top = `${Math.max(0, Math.min(top, window.innerHeight - height))}px`;
  return () => dialog.close();
}

export function ContextMenu({ label, groups, x, y, onClose }: Menu & { onClose: () => void }) {
  useEffect(() => {
    window.addEventListener("resize", onClose);
    return () => window.removeEventListener("resize", onClose);
  }, []);

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation(); // Escape would look for the Cancel button of a dialog
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: Math.max(at, 0) - 1, Home: 0, End: -1 }[event.key];
    if (next !== undefined) items[(next + items.length) % items.length]?.focus();
    else if (event.key === "Escape" || event.key === "Tab") onClose();
    else return;
    event.preventDefault();
  }

  /** The dialog has no room of its own: an event on itself is one outside the menu. */
  const closeOutside = (event: SyntheticEvent) => event.target === event.currentTarget && onClose();

  function choose({ blocked, run }: MenuItem) {
    if (blocked) return;
    flushSync(onClose); // first, so that the focus is back on the opener
    run(document.activeElement as HTMLElement);
  }

  return (
    <dialog className="context-menu" aria-label={label} style={{ left: x, top: y }} ref={show} onKeyDown={handleKey} onPointerDown={closeOutside} onWheel={closeOutside}>
      <div role="menu" aria-label={label}>
        {groups.map((group) => group.filter((item) => !!item)).filter((items) => items.length).map((items, index) => (
          <Fragment key={index}>
            {index > 0 && <hr />}
            {items.map((item) => (
              <button
                key={item.label}
                className={item.danger ? "context-menu-danger" : undefined}
                type="button"
                role="menuitem"
                aria-disabled={!!item.blocked}
                title={typeof item.blocked === "string" ? item.blocked : undefined}
                onClick={() => choose(item)}
              >
                {item.icon && <Icon name={item.icon} />}
                {item.label}
              </button>
            ))}
          </Fragment>
        ))}
      </div>
    </dialog>
  );
}
