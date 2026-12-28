// Issue #108: the title bar is that of the page on Windows, as in the original app (`run` in lib.rs takes that of the system away).
// The WebView moves and maximizes the window from it by itself (`app-region` in shell.css); its three buttons are here.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

/** For the mouse: the keyboard has those of Windows, as everywhere (Alt+Space, Alt+F4, Win and the arrows). */
export function WindowButtons() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const look = () => void getCurrentWindow().isMaximized().then(setMaximized);
    look();
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  }, []);
  // The signs of the font that Windows draws its own with.
  const button = (label: string, sign: string, run: () => Promise<void>) => (
    <button type="button" aria-label={label} title={label} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={() => void run()}>{sign}</button>
  );
  return (
    <div className="window-buttons">
      {button("Minimize", "\uE921", () => getCurrentWindow().minimize())}
      {button(maximized ? "Restore" : "Maximize", maximized ? "\uE923" : "\uE922", () => getCurrentWindow().toggleMaximize())}
      {button("Close", "\uE8BB", () => getCurrentWindow().close())}
    </div>
  );
}
