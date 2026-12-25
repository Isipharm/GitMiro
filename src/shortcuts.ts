// Issue #73: the shortcuts, those of the original app. The keys of a field, a list or a dialog are with them (Ctrl+Enter, the
// arrows, Escape), those of the tabs and of the panes in App.tsx.

const SHORTCUTS = {
  refresh: ["F5", "Ctrl+R"],
  pull: ["Ctrl+U"],
  push: ["Ctrl+P"],
  branch: ["Ctrl+B"],
  stash: ["Ctrl+S"],
  popStash: ["Ctrl+Shift+S"],
  /** On the welcome page. */
  open: ["Ctrl+O"],
  settings: ["Ctrl+Alt+S"],
};
export type Shortcut = keyof typeof SHORTCUTS;

/** Cmd is there what Ctrl is elsewhere. */
const MAC = navigator.platform.startsWith("Mac");
type Pressed = Pick<KeyboardEvent, "keyCode" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** `keyCode`, as for the shortcuts of the WebView: the key is the same one in every alphabet. */
const keyOf = ({ keyCode }: Pressed) => keyCode === 116 ? "F5" : String.fromCharCode(keyCode);

export function shortcutOf(event: Pressed, mac = MAC): Shortcut | undefined {
  const { ctrlKey, metaKey, altKey, shiftKey } = event;
  if (mac ? ctrlKey : metaKey) return;
  const keys = [(mac ? metaKey : ctrlKey) && "Ctrl", altKey && "Alt", shiftKey && "Shift", keyOf(event)].filter(Boolean).join("+");
  return (Object.keys(SHORTCUTS) as Shortcut[]).find((name) => SHORTCUTS[name].includes(keys));
}

/** Whether the WebView has its own use for it: to reload, print or save the page, or to show its source. */
export function isWebViewShortcut(event: Pressed, mac = MAC) {
  return keyOf(event) === "F5" || (mac ? event.metaKey : event.ctrlKey) && !event.altKey && ["R", "P", "S", "U"].includes(keyOf(event));
}

export const shortcutText = (name: Shortcut, mac = MAC) => SHORTCUTS[name][0].replace("Ctrl", mac ? "⌘" : "Ctrl");

/** The tooltip of a button, with the shortcut that does the same if there is one. */
export const withShortcut = (title: string, name: string) => name in SHORTCUTS ? `${title} (${shortcutText(name as Shortcut)})` : title;
