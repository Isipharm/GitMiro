import { useRef, useSyncExternalStore } from "react";
import { type ThemeChoice, type ThemeMode, MAX_THEME_BYTES, THEME_MODES, resolveTheme } from "./theme";

function lightQuery() {
  return window.matchMedia("(prefers-color-scheme: light)");
}

function subscribeToSystemTheme(onChange: () => void) {
  const query = lightQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Whether the OS asks for light colors; follows changes while GitMiro runs. */
export function useSystemLight() {
  return useSyncExternalStore(subscribeToSystemTheme, () => lightQuery().matches);
}

/** The theme in the settings, and the Kotlin GitMiro theme (JSON) of a custom one. */
export function ThemeFields({ theme, text, errors, onMode, onText, onPreview, onErrors }: {
  /** Its `custom_theme` is the last one shown: the saved one, then each valid preview. */
  theme: ThemeChoice;
  text: string;
  errors: string[];
  onMode: (mode: ThemeMode) => void;
  onText: (text: string) => void;
  onPreview: (text: string) => void;
  onErrors: (errors: string[]) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const adjustments = theme.theme === "custom" && theme.custom_theme ? resolveTheme(theme, false).adjustments : [];

  async function loadFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_THEME_BYTES) {
      onErrors([`${file.name} is larger than ${MAX_THEME_BYTES / 1024} KB; a Kotlin GitMiro theme is about 1.5 KB.`]);
      return;
    }
    const content = await file.text();
    onText(content);
    onPreview(content);
  }

  return (
    <>
      <div className="setting">
        <label htmlFor="theme-mode">Theme</label>
        <select id="theme-mode" value={theme.theme} onChange={(event) => onMode(event.target.value as ThemeMode)}>
          {THEME_MODES.map(({ mode, label }) => <option key={mode} value={mode}>{label}</option>)}
        </select>
        <p className="muted">The colors of all that the window shows.</p>
      </div>
      {theme.theme === "custom" && (
        <div className="setting setting-wide">
          <label htmlFor="theme-json">Kotlin GitMiro theme (JSON)</label>
          <p id="theme-json-hint" className="muted">
            28 colors in AARRGGBB, isLight and an optional graphColors list, as in the Kotlin GitMiro README.
          </p>
          <textarea
            id="theme-json"
            value={text}
            spellCheck={false}
            aria-describedby={errors.length ? "theme-json-hint theme-errors" : "theme-json-hint"}
            aria-invalid={errors.length > 0}
            onChange={(event) => onText(event.target.value)}
          />
          <div className="actions">
            <button className="button button-secondary" type="button" onClick={() => onPreview(text)}>
              Preview
            </button>
            <button className="button button-secondary" type="button" onClick={() => fileInputRef.current?.click()}>
              Load file…
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                void loadFile(event.target.files?.[0]);
                event.target.value = ""; // the same file can be chosen again
              }}
            />
          </div>
          {errors.length > 0 && (
            <div id="theme-errors" className="error-message" role="alert">
              <p>The theme cannot be used; the current colors are kept:</p>
              <ul>{errors.map((error) => <li key={error}>{error}</li>)}</ul>
            </div>
          )}
          {adjustments.length > 0 && (
            <div className="muted" role="status">
              <p>Changed for readability:</p>
              <ul>{adjustments.map((adjustment) => <li key={adjustment}>{adjustment}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </>
  );
}
