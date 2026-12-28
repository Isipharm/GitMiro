// Issue #73: the buttons above the history. What each one does, and why it cannot be done now, comes from the page: the shortcuts
// and the quick actions run the same commands.
import { Icon } from "./icons";
import type { MenuGroups, MenuItem } from "./menus";
import { withShortcut } from "./shortcuts";

export type Command = Pick<MenuItem, "run" | "blocked">;
export type CommandName = "refresh" | "fetch" | "pull" | "pullOther" | "push" | "pushTags" | "forcePush" | "prune" | "branch" | "stash" | "popStash" | "terminal";
export type Commands = Record<CommandName, Command>;

const TOOLS = { fetch: "sync", pull: "download", push: "upload", prune: "cut" } as const;

export function Toolbar({ commands, ahead, rebase, onMenu }: {
  commands: Commands;
  /** How many commits of the current branch its remote branch does not have. */
  ahead: number;
  /** How the current branch is pulled, unless another way is asked for. */
  rebase: boolean;
  onMenu: (button: HTMLElement, label: string, groups: MenuGroups) => void;
}) {
  function tool(name: keyof typeof TOOLS, label: string, title: string, menu: MenuItem[] = []) {
    const { run, blocked } = commands[name];
    return (
      <span className="tool">
        <button type="button" title={typeof blocked === "string" ? blocked : blocked ? title : withShortcut(title, name)} disabled={!!blocked} onClick={(event) => run(event.currentTarget)}>
          <Icon name={TOOLS[name]} size={18} />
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
            <Icon name="expand_more" size={14} />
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
        { label: "Push including tags…", icon: "tag", ...commands.pushTags },
        { label: "Force push…", danger: true, ...commands.forcePush },
      ])}
      {tool("prune", "Prune", "Fetch, then delete the local branches whose remote branch was deleted")}
    </div>
  );
}
