// Issue #73: the buttons above the history. What each one does, and why it cannot be done now, comes from the page: the shortcuts
// and the quick actions run the same commands.
import type { MenuGroups, MenuItem } from "./menus";
import { withShortcut } from "./shortcuts";

export type Command = Pick<MenuItem, "run" | "blocked">;
export type CommandName = "refresh" | "fetch" | "pull" | "pullOther" | "push" | "pushTags" | "forcePush" | "prune" | "branch" | "stash" | "stashMessage" | "popStash" | "terminal";
export type Commands = Record<CommandName, Command>;

const ICONS = {
  fetch: <path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z" />,
  pull: <path d="M19 9h-4V3H9v6H5l7 7 7-7zm-8 2V5h2v6h1.17L12 13.17 9.83 11H11zm-6 7h14v2H5z" />,
  push: <path d="M9 16h6v-6h4l-7-7-7 7h4v6zm3-10.17L14.17 8H13v6h-2V8H9.83L12 5.83zM5 18h14v2H5z" />,
  prune: <path d="M9.64 7.64c.23-.5.36-1.05.36-1.64 0-2.21-1.79-4-4-4S2 3.79 2 6s1.79 4 4 4c.59 0 1.14-.13 1.64-.36L10 12l-2.36 2.36C7.14 14.13 6.59 14 6 14c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4c0-.59-.13-1.14-.36-1.64L12 14l7 7h3v-1L9.64 7.64zM6 8c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm0 12c-1.1 0-2-.89-2-2s.9-2 2-2 2 .89 2 2-.9 2-2 2zm6-7.5c-.28 0-.5-.22-.5-.5s.22-.5.5-.5.5.22.5.5-.22.5-.5.5zM19 3l-6 6 2 2 7-7V3z" />,
  branch: (
    <g fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M8 9v7m1.6 1 1.55-1.2c.58-.45 1.25-.77 1.97-.93l1.93-.43A2.5 2.5 0 0 0 17 12" />
      <path d="M11 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm9 3a3 3 0 1 1-6 0 3 3 0 0 1 6 0zm-9 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0z" strokeWidth="1.5" />
    </g>
  ),
  stash: <path d="M19 12v7H5v-7H3v7c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-7h-2zm-6 .67l2.59-2.58L17 11.5l-5 5-5-5 1.41-1.41L11 12.67V3h2z" />,
  terminal: <path d="M20 4H4c-1.11 0-2 .9-2 2v12c0 1.1.89 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.89-2-2-2zm0 14H4V8h16v10zm-2-1h-6v-2h6v2zM7.5 17l-1.41-1.41L8.67 13l-2.59-2.59L7.5 9l4 4-4 4z" />,
};

export function Toolbar({ commands, ahead, rebase, onMenu }: {
  commands: Commands;
  /** How many commits of the current branch its remote branch does not have. */
  ahead: number;
  /** How the current branch is pulled, unless another way is asked for. */
  rebase: boolean;
  onMenu: (button: HTMLElement, label: string, groups: MenuGroups) => void;
}) {
  function tool(name: keyof typeof ICONS, label: string, title: string, menu: MenuItem[] = []) {
    const { run, blocked } = commands[name];
    return (
      <span className="tool">
        <button type="button" title={typeof blocked === "string" ? blocked : blocked ? title : withShortcut(title, name)} disabled={!!blocked} onClick={(event) => run(event.currentTarget)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">{ICONS[name]}</svg>
          <span className="tool-label">{label}</span>
          {name === "push" && ahead > 0 && <span className="tool-count" aria-label={`${ahead} ahead`}>{ahead}</span>}
        </button>
        {menu.length > 0 && (
          <button
            type="button"
            aria-haspopup="menu"
            aria-label={`${label}: other ways`}
            title={`${label}: other ways`}
            disabled={menu.every((item) => item.blocked)}
            onClick={(event) => onMenu(event.currentTarget, label, [menu])}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z" /></svg>
          </button>
        )}
      </span>
    );
  }
  return (
    <div className="toolbar" role="group" aria-label="Repository actions">
      {tool("fetch", "Fetch", "Fetch all the remotes")}
      {tool("pull", "Pull", rebase ? "Pull current branch with rebase" : "Pull current branch", [
        { label: rebase ? "Pull with merge…" : "Pull with rebase…", ...commands.pullOther },
      ])}
      {tool("push", "Push", ahead ? `Push current branch changes: ${ahead} commit${ahead === 1 ? "" : "s"} ahead` : "Push current branch changes", [
        { label: "Push including tags…", ...commands.pushTags },
        { label: "Force push…", danger: true, ...commands.forcePush },
      ])}
      {tool("prune", "Prune", "Fetch, then delete the local branches whose remote branch was deleted")}
      {tool("branch", "Branch", "Create a new branch")}
      {tool("stash", "Stash", "Stash uncommitted changes", [
        { label: "Stash with message…", ...commands.stashMessage },
        { label: "Pop last stash", ...commands.popStash },
      ])}
      {tool("terminal", "Terminal", "Open a terminal in the folder of the repository")}
    </div>
  );
}
