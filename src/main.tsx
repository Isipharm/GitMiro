import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { setRegion } from "./dates";
import type { LoadedSettings } from "./settings";
import { SettingsProvider } from "./SettingsProvider";
import "./index.css";

// A page that is loaded again drops the answers it waits for. Tauri takes that for a failure of its protocol, and would send the
// same commands another way: they would run twice (issue #92).
let leaving = false;
window.addEventListener("pagehide", () => { leaving = true; });
const send = window.fetch;
window.fetch = (...request) => send(...request).catch((error) => leaving ? new Promise<never>(() => {}) : Promise.reject(error));

/** At the first start, the repositories and the views that the Kotlin GitMiro kept on this computer (issue #72). */
async function takeOver() {
  try {
    if (localStorage.getItem("gitmiro.recentRepositories") !== null) return;
    for (const [name, value] of Object.entries(await invoke<Record<string, string>>("storage_before"))) localStorage.setItem(name, value);
  } catch {
    // Storage is refused: this window starts as a new one.
  }
}

// Nothing is drawn before the settings are there, so the window never starts in the wrong colors.
void Promise.all([invoke<LoadedSettings>("load_settings"), takeOver()]).then(([loaded]) => {
  setRegion(loaded.region);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <SettingsProvider loaded={loaded}><App /></SettingsProvider>
    </React.StrictMode>,
  );
});
