// Issue #70: the settings of the window. Rust keeps them, checks them and knows their defaults (`src-tauri/src/settings.rs`).
import { formatPattern } from "./dates.ts";
import type { ThemeChoice } from "./theme.ts";

export type Settings = ThemeChoice & {
  /** In percent. */
  scale_ui: number;
  lines_height: "spaced" | "compact";
  avatar_provider: "gravatar" | "none";
  swap_status_panes: boolean;
  merge_tracked_branches_in_log: boolean;
  /** The format of the system, not the one of the next two. */
  date_format_use_default: boolean;
  /** A Java date pattern, as in the Kotlin app. */
  date_format_custom_format: string;
  date_format_is_24h: boolean;
  /** Today and Yesterday. */
  date_format_use_relative: boolean;
  clone_default_directory: string;
  // How the merges, the rebases, the pulls and the pushes are done.
  fast_forward_merge: boolean;
  auto_stash_on_merge: boolean;
  pull_with_rebase: boolean;
  /** For a forced push. */
  push_with_lease: boolean;
  use_proxy: boolean;
  proxy_type: "http" | "socks";
  proxy_host_name: string;
  proxy_port_number: number;
  proxy_use_auth: boolean;
  proxy_host_user: string;
  verify_ssl: boolean;
  cache_credentials_in_memory: boolean;
  terminal_path: string;
};
/** `region`: the language and region whose formats the system uses, when the WebView may not know them. */
export type LoadedSettings = { settings: Settings; notice: string | null; region: string | null };

export const SCALES = Array.from({ length: 10 }, (_, step) => 75 + step * 25);

/** The name or the address of a server, and nothing else of a URL. */
const isHost = (host: string) => /^[\p{L}\p{N}\-._:[\]]+$/u.test(host) && URL.canParse(`http://${host}:1`);

/** Why these settings cannot be saved, and the setting to change. Rust checks them again. */
export function findProblem(settings: Settings): { setting: keyof Settings; message: string } | null {
  if (!settings.date_format_use_default && formatPattern(settings.date_format_custom_format, new Date()) === null) {
    return { setting: "date_format_custom_format", message: "This is not a date format: correct it, or use that of the system." };
  }
  if (!settings.use_proxy) return null;
  if (!isHost(settings.proxy_host_name)) {
    return { setting: "proxy_host_name", message: "Give the name or the address of the proxy alone, such as proxy.example: no http:// and no port." };
  }
  const port = settings.proxy_port_number;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { setting: "proxy_port_number", message: "The port of the proxy is a number from 1 to 65535." };
  }
  return null;
}

/** What is saved: a proxy that is not used may be half written, and stays as it was then. */
export function toSave(draft: Settings, saved: Settings): Settings {
  if (draft.use_proxy) return draft;
  const used = { ...draft, date_format_use_default: true, use_proxy: true, proxy_host_name: draft.proxy_host_name || "none" };
  return findProblem(used) ? { ...draft, proxy_host_name: saved.proxy_host_name, proxy_port_number: saved.proxy_port_number } : draft;
}
