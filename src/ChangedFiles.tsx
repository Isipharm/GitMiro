// The lists of changed files (issue #65): the local changes, those of a commit or of a stash. All show as a list or as the
// tree of their folders, and each has a filter. What they show is worked out in changed-files.ts.
//
// The tree is a list of buttons that fold and unfold, not an ARIA `tree`: that pattern has no key to reach the buttons of a
// row (Stage, Show in file explorer). So both views have the same rows, keys and actions.
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { type FolderRow, type Row, arrowKey, fileRows, folderCount, matching } from "./changed-files";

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
        <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
          <path d={list.tree ? "M3 7h2v2H3zm4 0h14v2H7zm-4 4h2v2H3zm4 0h14v2H7zm-4 4h2v2H3zm4 0h14v2H7z"
            : "M15 21v-3h-4V8H9v3H2V3h7v3h6V3h7v8h-7V8h-2v8h2v-3h7v8zM4 5v4zm13 10v4zm0-10v4zm0 4h3V5h-3zm0 10h3v-4h-3zM4 9h3V5H4z"} />
        </svg>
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
        <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
          <path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
        </svg>
      </button>
    </>
  );
}

const LETTERS = { added: "A", modified: "M", removed: "D", conflicting: "U", renamed: "R" };

/** What happened to a file: a word in the list; in the tree a letter, which leaves the room to the name. */
export function FileKind({ kind, tree }: { kind: keyof typeof LETTERS; tree: boolean }) {
  return tree
    ? <span className={`status-kind status-${kind}`} role="img" aria-label={kind} title={kind}>{LETTERS[kind]}</span>
    : <span className={`status-kind status-${kind}`}>{kind}</span>;
}

export function RevealButton({ path, onReveal }: { path: string; onReveal: () => void }) {
  return (
    <button className="status-action" type="button" aria-label={`Show ${path} in file explorer`} title="Show in file explorer" onClick={onReveal}>
      {/* A folder icon: a text label would leave the path almost no room in the column. */}
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path d="M1.5 3h4.5l1.5 1.5h7v8.5h-13z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** For a folder of the local changes: `files` are those under it that can be staged or unstaged, all at once. */
export function FolderButtons<T>({ folder, files, verb, truncated, busy, onChange, onReveal }: {
  folder: FolderRow<T>;
  files: T[];
  verb: string;
  /** The folder may hold changes that the list leaves out: they are staged or unstaged as well. */
  truncated: boolean;
  busy: boolean;
  onChange: (files: T[]) => void;
  onReveal: () => void;
}) {
  const filtered = folder.shown < folder.files.length;
  const label = [
    `${verb} ${truncated ? "every change" : files.length === 1 ? "the change" : `the ${files.length} changes`} in ${folder.folder}`,
    filtered && "hidden ones included",
    files.length < folder.files.length && "not its conflicts nor its nested repositories",
  ].filter(Boolean).join(", ");
  return (
    <span className="status-actions">
      <RevealButton path={folder.folder} onReveal={onReveal} />
      <button className="status-action" type="button" aria-label={label} title={label} disabled={busy || !(files.length || truncated)} onClick={() => onChange(files)}>
        {verb}{filtered && !truncated ? ` all ${files.length}` : ""}
      </button>
    </span>
  );
}

/** The filter, when it is open, and the rows: what is in the one of a file comes from `children`, with the name to show. */
export function ChangedFiles<T extends { path: string; kind: string; commit?: string }>({ list, isSelected, folderActions, onMenu, children }: {
  list: FileListContent<T>;
  /** A folded folder says how many of its files are. */
  isSelected?: (file: T) => boolean;
  folderActions?: (folder: FolderRow<T>) => ReactNode;
  onMenu: (event: MouseEvent, row: Row<T>) => void;
  children: (file: T, name: string) => ReactNode;
}) {
  // From the main button of a row to the one of another; the other buttons of a row are reached with Tab, as before.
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
              document.getElementById(`${list.name}-search`)?.focus();
              list.search(undefined);
            }}
          />
          <span className="status-count" role="status">{list.filter.trim() && `${list.matches} of ${list.total}`}</span>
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
                <>
                  <button className="commit-target-button file-folder" type="button" title={row.folder} aria-expanded={!row.folded} onClick={() => list.toggle(row.folder)}>
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
                      <path d={row.folded ? "M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" : "M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z"} />
                    </svg>
                    <code>{row.name}</code>
                    <span className="status-count">{folderCount(row, isSelected)}</span>
                  </button>
                  {folderActions?.(row)}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted">No file matches “{list.filter?.trim()}”.</p>}
    </>
  );
}
