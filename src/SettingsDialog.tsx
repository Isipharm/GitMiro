// Issue #70: the settings of the window. A theme shows at once; all the rest waits for Save, and Cancel (or Escape) drops it.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Fragment, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { formatDate, formatPattern } from "./dates";
import { showAndGiveBack } from "./dialog";
import { type IconName, Icon } from "./icons";
import { SCALES, type Settings, findProblem, toSave } from "./settings";
import { useWindowSettings } from "./SettingsProvider";
import { shortcutText } from "./shortcuts";
import { parseKotlinTheme } from "./theme";
import { ThemeFields } from "./ThemeSettings";

/** The settings whose value is a `T`. */
type Of<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];
/** The sections, and in each its pages. */
const SECTIONS = {
  "User interface": { Appearance: "palette", Layout: "layout", "Date/Time": "schedule" },
  Git: { Environment: "folder", Branches: "branch", "Remote actions": "cloud" },
  Network: { Proxy: "network", Authentication: "password", Security: "security" },
  Tools: { Terminal: "terminal", Logs: "info" },
} as const;
type Page = { [S in keyof typeof SECTIONS]: keyof (typeof SECTIONS)[S] }[keyof typeof SECTIONS];

/** The button that opens them. */
export function SettingsButton({ onSaved }: { onSaved: () => void }) {
  const [opened, setOpened] = useState(false);
  return <>
    <button id="open-settings" type="button" title={shortcutText("settings")} onClick={() => setOpened(true)}><Icon name="settings" size={18} />Settings</button>
    {opened && <SettingsDialog onSaved={onSaved} onClose={() => setOpened(false)} />}
  </>;
}

function SettingsDialog({ onSaved, onClose }: { onSaved: () => void; onClose: () => void }) {
  const { settings: saved, notice, preview: showTheme, follow } = useWindowSettings();
  const [page, setPage] = useState<Page>("Appearance");
  const [draft, setDraft] = useState(saved);
  const [savedTheme] = useState(() => saved.custom_theme ? JSON.stringify(saved.custom_theme, null, 2) : "");
  const [themeText, setThemeText] = useState(savedTheme);
  const [themeErrors, setThemeErrors] = useState<string[]>([]);
  const [problem, setProblem] = useState<ReturnType<typeof findProblem>>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved) || draft.theme === "custom" && themeText !== savedTheme;

  function change(settings: Partial<Settings>) {
    const next = { ...draft, ...settings };
    setDraft(next);
    setProblem(null);
    setError(null);
    if ("theme" in settings || "custom_theme" in settings) {
      setThemeErrors([]);
      if (next.theme !== "custom" || next.custom_theme) showTheme(next);
    }
  }

  /** Shows the pasted theme, or why it cannot be used; an invalid one leaves the current colors alone. */
  function preview(json: string) {
    const result = parseKotlinTheme(json);
    if ("errors" in result) {
      setThemeErrors(result.errors);
      return null;
    }
    change({ theme: "custom", custom_theme: result.theme });
    return result.theme;
  }

  function goTo(page: Page, id: string) {
    flushSync(() => setPage(page));
    document.getElementById(id)?.focus();
  }

  async function save() {
    let settings = toSave(draft, saved);
    if (draft.theme === "custom") {
      const theme = preview(themeText);
      if (!theme) return goTo("Appearance", "theme-json");
      settings = { ...settings, custom_theme: theme };
    }
    const problem = findProblem(settings);
    setProblem(problem);
    if (problem) return goTo(problem.setting.startsWith("proxy") ? "Proxy" : "Date/Time", problem.setting);
    setSaving(true);
    setError(null);
    try {
      await invoke("save_settings", { settings });
      follow(settings);
      onSaved();
      onClose();
    } catch (error) {
      setError(String(error));
      setSaving(false);
    }
  }

  function cancel() {
    showTheme(null);
    onClose();
  }

  async function browse(name: "clone_default_directory" | "terminal_path") {
    try {
      const path = await open({ directory: name === "clone_default_directory", multiple: false });
      if (path) change({ [name]: path });
    } catch (error) {
      setError(String(error));
    }
  }

  async function showLogs() {
    setError(null);
    try {
      await invoke("show_logs");
    } catch (error) {
      setError(`Could not show the logs: ${error}`);
    }
  }

  /** What the control of a setting is, and says. */
  const field = (name: keyof Settings, disabled = false) => ({
    id: name,
    disabled,
    "aria-describedby": problem?.setting === name ? `${name}-problem ${name}-hint` : `${name}-hint`,
    "aria-invalid": problem?.setting === name || undefined,
  });
  const about = (name: keyof Settings, hint: ReactNode) => <>
    {problem?.setting === name && <p id={`${name}-problem`} className="error-message" role="alert">{problem.message}</p>}
    <p id={`${name}-hint`} className="muted">{hint}</p>
  </>;
  const flag = (name: Of<boolean>, label: string, hint: ReactNode, disabled?: boolean) => (
    <div className="setting">
      <label htmlFor={name}>{label}</label>
      <input type="checkbox" {...field(name, disabled)} checked={draft[name]} onChange={({ target }) => change({ [name]: target.checked })} />
      {about(name, hint)}
    </div>
  );
  const either = (name: Of<string>, label: string, choices: Array<[string, string]>, hint: ReactNode, disabled?: boolean) => (
    <div className="setting">
      <span id={`${name}-label`}>{label}</span>
      <div className="diff-choice" role="radiogroup" aria-labelledby={`${name}-label`} aria-describedby={`${name}-hint`}>
        {choices.map(([value, text]) => (
          <label key={value}>
            <input type="radio" name={name} value={value} checked={draft[name] === value} disabled={disabled} onChange={() => change({ [name]: value })} />
            {text}
          </label>
        ))}
      </div>
      {about(name, hint)}
    </div>
  );
  const line = (name: Of<string>, label: string, hint: ReactNode, disabled?: boolean, onBrowse?: () => void) => (
    <div className="setting">
      <label htmlFor={name}>{label}</label>
      <div className={onBrowse && "field-button"}>
        <input {...field(name, disabled)} value={draft[name]} maxLength={1000} spellCheck={false} autoComplete="off" onChange={({ target }) => change({ [name]: target.value })} />
        {onBrowse && <button type="button" aria-label={`Browse for the ${label.toLowerCase()}`} title="Browse…" onClick={onBrowse}><Icon name="search" /></button>}
      </div>
      {about(name, hint)}
    </div>
  );

  const now = new Date();
  const custom = draft.date_format_use_default ? undefined : formatPattern(draft.date_format_custom_format, now);
  const pages: Record<Page, ReactNode> = {
    Appearance: <>
      <ThemeFields
        theme={draft}
        text={themeText}
        errors={themeErrors}
        onMode={(theme) => change({ theme })}
        onText={(text) => {
          setThemeText(text);
          setThemeErrors([]);
        }}
        onPreview={preview}
        onErrors={setThemeErrors}
      />
      {either("lines_height", "Spacing of the lists", [["spaced", "Spaced"], ["compact", "Compact"]], "Compact shows more commits, branches and files at once.")}
      <div className="setting">
        <label htmlFor="scale_ui">Scale</label>
        <select {...field("scale_ui")} value={draft.scale_ui} onChange={({ target }) => change({ scale_ui: Number(target.value) })}>
          {SCALES.map((scale) => <option key={scale} value={scale}>{scale} %</option>)}
        </select>
        {about("scale_ui", "The size of all that the window shows.")}
      </div>
      {either("avatar_provider", "Avatars", [["none", "None"], ["gravatar", "Gravatar"]], draft.avatar_provider === "gravatar"
        ? "The pictures come from gravatar.com, which gets a hash (SHA-256) of the address of each author shown, and nothing else about them."
        : "The first letter of the name. No server is asked for anything.")}
    </>,
    Layout: <>
      {flag("swap_status_panes", "Show the unstaged changes above the staged ones", "In the column of the local changes.")}
      {flag("merge_tracked_branches_in_log", "One label for a branch and the remote one that it follows", "In the history, when they have the same name and are on the same commit.")}
    </>,
    "Date/Time": <>
      {flag("date_format_use_default", "Use the format of the system", `Such as ${formatDate(now, { ...draft, date_format_use_default: true }, "full")}`)}
      {line("date_format_custom_format", "Custom format", `${custom ? `Such as ${custom}. ` : custom === null && !problem ? "This is not a date format. " : ""
        }d is the day, M the month, y the year and E the day of the week, as in EEE dd MMM yyyy. Other words go between quotes.`, draft.date_format_use_default)}
      {flag("date_format_is_24h", "24-hour time", "17:30 rather than 05:30 PM, with a custom format.", draft.date_format_use_default)}
      {flag("date_format_use_relative", "Say Today and Yesterday", "Instead of the date.")}
    </>,
    Environment: line("clone_default_directory", "Default clone folder", "Where the Clone dialog proposes to put a repository.", false, () => void browse("clone_default_directory")),
    Branches: <>
      <p className="muted">What the dialogs propose first. You can change it each time.</p>
      {flag("fast_forward_merge", "Fast-forward when possible", "For a merge: no merge commit if the current branch has no commit of its own.")}
      {flag("auto_stash_on_merge", "Put the local changes aside (autostash)", "For a merge, a rebase or a pull: they come back when it is done or aborted.")}
    </>,
    "Remote actions": <>
      {flag("pull_with_rebase", "Pull with rebase", "No merge commit: the current branch goes on top of the other.")}
      {either("push_mode", "Push", [["normal", "Normal push"], ["force_with_lease", "Force-with-lease"]],
        "Force-with-lease rewrites the remote branch, unless somebody changed it since you looked. A branch that is not on the remote yet starts with a normal push.")}
    </>,
    Proxy: <>
      {flag("use_proxy", "Use a proxy", "For the remotes reached over HTTP or HTTPS, not over SSH. Without it, the configuration of Git decides.")}
      {either("proxy_type", "Type", [["http", "HTTP"], ["socks", "SOCKS 5"]], "What the proxy itself speaks, whatever the address of the remote.", !draft.use_proxy)}
      {line("proxy_host_name", "Host name", "Its name or its address, such as proxy.example", !draft.use_proxy)}
      <div className="setting">
        <label htmlFor="proxy_port_number">Port</label>
        <input
          type="number"
          {...field("proxy_port_number", !draft.use_proxy)}
          value={Number.isNaN(draft.proxy_port_number) ? "" : draft.proxy_port_number}
          onChange={({ target }) => change({ proxy_port_number: target.valueAsNumber })}
        />
        {about("proxy_port_number", "Often 8080 or 3128, and 1080 for SOCKS.")}
      </div>
      {flag("proxy_use_auth", "It asks for a user name and a password", "The password is not kept here: GitMiro asks for it when Git needs it. Git LFS never asks for one: such a proxy refuses its files.", !draft.use_proxy)}
      {line("proxy_host_user", "User name", "Asked for with the password if it is empty.", !draft.use_proxy || !draft.proxy_use_auth)}
    </>,
    Authentication: flag("cache_credentials_in_memory", "Remember the passwords and passphrases until GitMiro closes", "In memory only. Otherwise, GitMiro asks for them each time."),
    Security: flag("verify_ssl", "Verify the certificates of the servers (SSL)", "Without it, anyone on the way can read your passwords and change what you receive. With it, the configuration of Git decides."),
    Terminal: line("terminal_path", "Terminal", "What the Terminal button of a repository opens: a whole path, or the name of a program of the PATH such as wt. Empty, it is Windows PowerShell, or the usual one of macOS and Linux.", false, () => void browse("terminal_path")),
    Logs: <div className="setting">
      <span>Logs</span>
      <button className="button button-primary" type="button" aria-describedby="logs-hint" onClick={() => void showLogs()}>Open the logs folder</button>
      <p id="logs-hint" className="muted">What failed, when and in which repository, without what the hooks print. It stays on this computer.</p>
    </div>,
  };

  return (
    // Escape presses Cancel (App's key handler).
    <dialog className="dialog settings-dialog" aria-labelledby="settings-title" ref={showAndGiveBack}>
      <form
        className="settings-body"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !saving) void save();
        }}
      >
        <nav aria-label="Settings">
          <h2 id="settings-title">Settings</h2>
          {Object.entries(SECTIONS).map(([section, entries]) => <Fragment key={section}>
            <h3>{section}</h3>
            {(Object.entries(entries) as Array<[Page, IconName]>).map(([name, icon]) => (
              <button type="button" data-first aria-current={name === page ? "page" : undefined} onClick={() => setPage(name)} key={name}>
                <Icon name={icon} />{name}
              </button>
            ))}
          </Fragment>)}
        </nav>
        <header>
          <h3>{page}</h3>
          <button type="button" aria-label="Close settings" title="Close without saving" disabled={saving} onClick={cancel}><Icon name="close" size={14} /></button>
        </header>
        <section className="settings-pane" aria-label={page} key={page}>
          {notice && <p className="muted">{notice}</p>}
          {pages[page]}
        </section>
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <p className={changed ? undefined : "muted"} role="status">{changed ? "Unsaved changes" : "No changes"}</p>
          <button className="button button-secondary" type="button" data-cancel disabled={saving} onClick={cancel}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={saving || !changed}>{saving ? "Saving…" : "Save"}</button>
        </footer>
      </form>
    </dialog>
  );
}
