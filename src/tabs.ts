// Issue #68: the tabs of the window. A tab holds one repository, and a repository has one tab.

/** `path`: the root of its repository, or where to open it; null while its page asks which one.
 * `seen`: it was selected at least once. Its page is only made then: the tabs that are found again at start read nothing. */
export type Tab = { id: number; path: string | null; seen: boolean };
/** There is always one tab at least. `selected`: the id of the one that shows. */
export type Tabs = { list: Tab[]; selected: number };

const TABS_KEY = "gitmiro.tabs";
let lastId = 0;
const made = (path: string | null): Tab => ({ id: ++lastId, path, seen: false });

/** What a tab is called: the folder of its repository. */
export const nameOf = (path: string | null) => path === null ? "New tab" : path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export const selectTab = (tabs: Tabs, id: number): Tabs => tabs.list.some((tab) => tab.id === id)
  ? { list: tabs.list.map((tab) => tab.id === id ? { ...tab, seen: true } : tab), selected: id } : tabs;

/** Shows the tab of the repository at `path`, else a new one, the last. Without a path, an empty one. */
export function openTab({ list }: Tabs, path: string | null = null): Tabs {
  const tab = list.find((tab) => path !== null && tab.path === path) ?? made(path);
  return selectTab({ list: list.includes(tab) ? list : [...list, tab], selected: tab.id }, tab.id);
}

/** The repository that the tab `id` has opened. If another tab has it, that one shows in place of this one, which goes. */
export function holdRepository(tabs: Tabs, id: number, path: string): Tabs {
  const other = tabs.list.find((tab) => tab.path === path && tab.id !== id);
  if (!other) return { ...tabs, list: tabs.list.map((tab) => tab.id === id ? { ...tab, path } : tab) };
  const list = tabs.list.filter((tab) => tab.id !== id);
  return tabs.selected === id ? selectTab({ ...tabs, list }, other.id) : { ...tabs, list };
}

/** The one before the tab `id` shows in its place, else the next one, else an empty one. */
export function closeTab(tabs: Tabs, id: number): Tabs {
  const index = tabs.list.findIndex((tab) => tab.id === id);
  const list = tabs.list.filter((tab) => tab.id !== id);
  if (!list.length) return openTab({ ...tabs, list });
  return tabs.selected === id ? selectTab({ ...tabs, list }, list[Math.max(index - 1, 0)].id) : { ...tabs, list };
}

/** Shows the tab `by` places further. Nothing comes after the last one, nor before the first. */
export function stepTab(tabs: Tabs, by: number): Tabs {
  const next = tabs.list[tabs.list.findIndex(({ id }) => id === tabs.selected) + by];
  return next ? selectTab(tabs, next.id) : tabs;
}

/** The repositories that were open the last time, as `kept` wrote them; the one at `folder` shows if it is given. */
export function restored(text: string | null, folder: string | null = null): Tabs {
  let found: { paths?: unknown; selected?: unknown } | null = null;
  try {
    found = JSON.parse(text ?? "null");
  } catch {
    // Not written by GitMiro: it starts with an empty tab.
  }
  const paths = [...Array.isArray(found?.paths) ? found.paths : [], folder].filter((path): path is string => typeof path === "string" && path !== "");
  const list = [...new Set(paths)].map(made);
  const tab = list.find(({ path }) => path === folder) ?? list[Number(found?.selected)] ?? list[0];
  return tab ? selectTab({ list, selected: tab.id }, tab.id) : openTab({ list, selected: 0 });
}

export function kept({ list, selected }: Tabs): string {
  const repositories = list.filter(({ path }) => path !== null);
  return JSON.stringify({ paths: repositories.map(({ path }) => path), selected: repositories.findIndex(({ id }) => id === selected) });
}

export function readTabs(folder: string | null): Tabs {
  try {
    return restored(localStorage.getItem(TABS_KEY), folder);
  } catch {
    return restored(null, folder);
  }
}

export function keepTabs(tabs: Tabs) {
  try {
    localStorage.setItem(TABS_KEY, kept(tabs));
  } catch {
    // Storage is full or refused: the tabs last as long as the window.
  }
}
