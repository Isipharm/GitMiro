// Issue #70: gives the settings to all that follows them, and draws the window in their theme. They belong to the window, not to
// a repository.
import { type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { type DateStyle, formatDate } from "./dates";
import type { LoadedSettings, Settings } from "./settings";
import { type ResolvedTheme, type ThemeChoice, applyTheme, resolveTheme } from "./theme";
import { useSystemLight } from "./ThemeSettings";

type WindowSettings = {
  settings: Settings;
  /** Why they are not those of the file. */
  notice: string | null;
  theme: ResolvedTheme;
  /** Shows a theme that is not saved; null shows the saved one again. */
  preview: (theme: ThemeChoice | null) => void;
  /** Rust has saved these. */
  follow: (settings: Settings) => void;
};
const Context = createContext<WindowSettings | null>(null);

export function SettingsProvider({ loaded: { settings: first, notice }, children }: { loaded: LoadedSettings; children: ReactNode }) {
  const [settings, setSettings] = useState(first);
  const [shown, preview] = useState<ThemeChoice | null>(null);
  const systemLight = useSystemLight();
  const theme = useMemo(() => resolveTheme(shown ?? settings, systemLight), [shown, settings, systemLight]);
  // Before paint, so a theme change never shows a frame of the old colors.
  useLayoutEffect(() => applyTheme(theme), [theme]);
  // What says Today is written again the day after.
  const [today, setToday] = useState(() => new Date().toDateString());
  useEffect(() => {
    const timer = setInterval(() => setToday(new Date().toDateString()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const value = useMemo(() => ({
    settings,
    notice,
    theme,
    preview,
    follow: (saved: Settings) => {
      setSettings(saved);
      preview(null);
    },
  }), [settings, theme, today]);
  return <Context value={value}>{children}</Context>;
}

export function useWindowSettings() {
  const value = useContext(Context);
  if (!value) throw new Error("There are no settings here");
  return value;
}

export const useSettings = () => useWindowSettings().settings;

/** Writes a date as the settings ask. */
export function useDates() {
  const settings = useSettings();
  return (date: string | number, style: DateStyle) => formatDate(new Date(date), settings, style);
}

/** The day, in a row that a button covers (`commit-target-button`): it is above, to say the whole date, and presses it. */
export function RowDay({ date, onPress }: { date: string; onPress: () => void }) {
  const write = useDates();
  return <span className="row-tip" title={write(date, "full")} onClick={onPress}>{write(date, "day")}</span>;
}
