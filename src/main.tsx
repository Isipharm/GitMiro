import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { type LoadedSettings, DEFAULT_SETTINGS, applyTheme, resolveTheme } from "./theme";
import "./index.css";

// A page that is loaded again drops the answers it waits for. Tauri takes that for a failure of its protocol, and would send the
// same commands another way: they would run twice (issue #92).
let leaving = false;
window.addEventListener("pagehide", () => { leaving = true; });
const send = window.fetch;
window.fetch = (...request) => send(...request).catch((error) => leaving ? new Promise<never>(() => {}) : Promise.reject(error));

// The saved theme is applied before the first render, so the window never starts in the wrong colors.
void invoke<LoadedSettings>("load_settings")
  .catch((error): LoadedSettings => ({ settings: DEFAULT_SETTINGS, notice: String(error) }))
  .then((loaded) => {
    applyTheme(resolveTheme(loaded.settings, window.matchMedia("(prefers-color-scheme: light)").matches));
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <App initialSettings={loaded} />
      </React.StrictMode>,
    );
  });
