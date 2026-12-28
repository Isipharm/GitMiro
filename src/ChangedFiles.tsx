// The lists of changed files (issue #65): the local changes, those of a commit or of a stash. All show as a list or as the
// tree of their folders, and each has a filter. What they show is worked out in changed-files.ts.
//
// The tree is a list of buttons that fold and unfold, not an ARIA `tree`: that pattern has no key to reach the button of a
// row (Stage). So both views have the same rows, keys and actions.
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { type Row, arrowKey, fileRows, folderCount, matching } from "./changed-files";
import { Icon } from "./icons";

const TREE_KEY = "gitmiro.changedFilesAsTree";

type ListName = "staged" | "unstaged" | "commit";
/** What the user searches in each list (none: its field is closed), and the folders folded: the two lists of the local
 * changes share theirs. */
type Shown = {
  filters: Partial<Record<ListName, string>>;
  folded: { local: ReadonlySet<string>; commit: ReadonlySet<string> };
};
const EVERYTHING: Shown = { filters: {}, folded: { local: new Set(), commit: new Set() } };

const readTree = () => { try { return localStorage.getItem(TREE_KEY) === "true"; } catch { return false; } };

/** How the lists of a tab show. Kept by its page: the details of a commit are mounted again for each commit. */
export function useFileLists(tabShown: boolean) {
  const [tree, setTree] = useState(readTree);
  const [shown, setShown] = useState(EVERYTHING);
  // The choice may have been made in another tab.
  useLayoutEffect(() => { if (tabShown) setTree(readTree()); }, [tabShown]);
  return {
    tree,
    shown,
    setShown,
    /** One choice for every list, remembered. */
    showTree(tree: boolean) {
      setTree(tree);
      try {
        localStorage.setItem(TREE_KEY, String(tree));
      } catch {
        // Only forgotten at the next start.
      }
    },
  };
}
export type FileLists = ReturnType<typeof useFileLists>;

/** What one of the lists shows of its `files`, and what changes that. */
export function useFileList<T extends { path: string }>({ tree, shown, setShown, showTree }: FileLists, name: ListName, files?: T[]) {
  const place = name === "commit" ? "commit" : "local";
  const filter = shown.filters[name];
  const folded = shown.folded[place];
  const content = useMemo(() => {
    const all = files ?? [];
    const kept = matching(all, filter);
    const rows = fileRows(all, kept, tree, folded);
    return {
      rows,
      /** The files that have a row. */
      visible: rows.flatMap((row) => "file" in row ? [row.file] : []),
      /** How many files the filter keeps, also in folded folders, and how many there are. */
      matches: kept.length,
      total: all.length,
    };
  }, [files, tree, folded, filter]);
  return {
    ...content,
    name,
    tree,
    filter,
    showTree,
    search: (text?: string) => setShown(({ filters, folded }) => ({ folded, filters: { ...filters, [name]: text } })),
    toggle: (folder: string) => setShown(({ filters, folded }) => {
      const next = new Set(folded[place]);
      if (!next.delete(folder)) next.add(folder);
      return { filters, folded: { ...folded, [place]: next } };
    }),
  };
}
type FileListContent<T extends { path: string }> = ReturnType<typeof useFileList<T>>;

/** The buttons in the heading of a list: the other way to show it, and its filter. */
export function FileListButtons({ list }: { list: FileListContent<{ path: string }> }) {
  const other = list.tree ? "Show as a list" : "Show as a tree";
  return (
    <>
      <button className="status-action file-view" type="button" aria-label={other} title={other} onClick={() => list.showTree(!list.tree)}>
        <Icon name={list.tree ? "list" : "tree"} size={18} />
      </button>
      <button
        id={`${list.name}-search`}
        className="status-action"
        type="button"
        aria-label="Search files"
        title="Search files"
        aria-expanded={list.filter !== undefined}
        disabled={!list.total}
        onClick={() => {
          flushSync(() => list.search(list.filter === undefined ? "" : undefined));
          document.getElementById(`${list.name}-filter`)?.focus();
        }}
      >
        <Icon name="search" size={18} />
      </button>
    </>
  );
}

/** What happened to a file: a word to read, which the style sheet shows as its letter. */
export function FileKind({ kind }: { kind: "added" | "modified" | "removed" | "conflicting" | "renamed" }) {
  return <span className={`status-kind status-${kind}`}>{kind}</span>;
}

/** Where there is no room for the whole of it, the folder is cut short before the name. */
export function FilePath({ path }: { path: string }) {
  const end = path.lastIndexOf("/", path.length - 2); // a nested repository is listed with a final slash
  return <code>{end > 0 && <><span>{path.slice(0, end)}</span>/</>}<span>{path.slice(end + 1)}</span></code>;
}

/** Shown only when it says more than how many files there are: those that the filter hides, or that are selected. */
const FolderCount = ({ count }: { count: string }) => <span className={/\D/.test(count) ? "status-count" : "visually-hidden"}>{count}</span>;

/** The filter, when it is open, and the rows: what is in the one of a file comes from `children`, with the name to show. */
export function ChangedFiles<T extends { path: string; kind: string; commit?: string }>({ list, isSelected, onMenu, children }: {
  list: FileListContent<T>;
  /** A folded folder says how many of its files are. */
  isSelected?: (file: T) => boolean;
  onMenu: (event: MouseEvent, row: Row<T>) => void;
  children: (file: T, name: string) => ReactNode;
}) {
  // From the main button of a row to the one of another; the other button of a row is reached with Tab.
  function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
    const button = event.target as Element;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !button.matches(".commit-target-button")) return;
    const items = [...event.currentTarget.children];
    const next = arrowKey(list.rows, items.indexOf(button.closest("li")!), event.key);
    if (next === null) return;
    event.preventDefault(); // the list would scroll as well
    if (typeof next === "string") list.toggle(next);
    else items[next]?.querySelector<HTMLElement>(".commit-target-button")?.focus();
  }

  function closeFilter() {
    document.getElementById(`${list.name}-search`)?.focus();
    list.search(undefined);
  }

  return (
    <>
      {list.filter !== undefined && (
        <div className="file-filter">
          <input
            id={`${list.name}-filter`}
            type="search"
            aria-label="Search files by name or path"
            placeholder="Search files by name or path"
            value={list.filter}
            onChange={(event) => {
              event.target.parentElement?.nextElementSibling?.scrollTo(0, 0); // the first file found shows
              list.search(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation(); // the app would close the diff or the commit as well
              closeFilter();
            }}
          />
          <span className="status-count" role="status">{list.filter.trim() && `${list.matches} of ${list.total}`}</span>
          <button className="status-action" type="button" aria-label="Close the search" title="Close the search" onClick={closeFilter}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {list.rows.length ? (
        <ul className={list.tree ? "file-tree" : undefined} onKeyDown={moveFocus}>
          {list.rows.map((row) => (
            <li
              key={"file" in row ? `${row.file.kind}-${row.file.commit}-${row.file.path}` : `folder-${row.folder}`}
              aria-level={list.tree ? row.depth + 1 : undefined}
              style={{ "--depth": row.depth } as CSSProperties}
              onContextMenu={(event) => onMenu(event, row)}
            >
              {"file" in row ? children(row.file, row.name) : (
                <button className="commit-target-button file-folder" type="button" title={row.folder} aria-expanded={!row.folded} onClick={() => list.toggle(row.folder)}>
                  <Icon name={row.folded ? "folder" : "folder_open"} />
                  <FilePath path={row.name} />
                  <FolderCount count={folderCount(row, isSelected)} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted">No file matches “{list.filter?.trim()}”.</p>}
    </>
  );
}
