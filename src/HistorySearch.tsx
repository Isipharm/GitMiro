// The search in the commit history (issue #64), as in the Kotlin app: by message, author or committer name, or id. Git
// searches the whole history, not only the commits that are loaded.
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Found, type Search, type SearchResults, answered, countText, shownResult } from "./history-search";
import { startReading } from "./reading";
import type { Stash } from "./StashActions";

type Repository = { path: string; history_refs: { tips: string[]; stashes: Stash[] } };

/** The search of a history, where `selected` is the commit selected, and `branch` the one the history is filtered by. A
 * result is shown by `onShow`. */
export function useHistorySearch(repository: Repository | null, branch: { id: string; name: string } | undefined, selected: string | null, onShow: (commit: Found) => void) {
  // Absent: the field is closed.
  const [text, setText] = useState<string>();
  const [search, setSearch] = useState<Search | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const query = text?.trim() ? JSON.stringify([text, branch?.name]) : null;
  const refs = repository?.history_refs;
  // The same after a reading of the repository that found nothing new.
  const history = useMemo(() => refs && JSON.stringify([refs.tips, refs.stashes.map(({ id }) => id)]), [refs]);
  const shownRef = useRef<Search | null>(null);
  shownRef.current = search;
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    setError(null);
    setSearching(!!query);
    if (!query || !repository) return setSearch(null);
    let stop = () => {};
    const typed = window.setTimeout(() => {
      stop = startReading<SearchResults>("search_history", { path: repository.path, historyRefs: refs, text, tip: branch?.id ?? null }, (found) => {
        const before = shownRef.current;
        const next = answered(before, query, found);
        setSearch(next);
        setSearching(false);
        if (before?.query !== query && found.results.length) onShow(found.results[0]);
      }, (error) => {
        setSearch(null);
        setSearching(false);
        setError(error);
      });
    }, 200);
    return () => {
      window.clearTimeout(typed);
      stop();
    };
  }, [repository?.path, history, query, branch?.id]);
  useEffect(() => setSearch((search) => search && shownResult(search, selected)), [selected]);

  const found = useMemo(() => search && new Set(search.results.map(({ id }) => id)), [search?.results]);
  return {
    text,
    setText,
    open() {
      opener.current = document.activeElement;
      flushSync(() => setText(""));
      document.getElementById("history-search")?.focus();
    },
    /** Gives the focus back to what had it, or to the button when it is gone. */
    close() {
      flushSync(() => setText(undefined));
      const back = opener.current !== document.body && opener.current?.isConnected ? opener.current : document.getElementById("history-search-open");
      (back as HTMLElement | null)?.focus();
    },
    search,
    searching,
    error,
    branch: branch?.name,
    /** The class of the row of a commit: the results stand out. */
    mark: (id: string) => !found ? "" : !found.has(id) ? "commit-dimmed"
      : id === search?.results[search.current].id ? "commit-found commit-found-shown" : "commit-found",
    /** Goes to the next result (`1`) or to the previous one (`-1`), without going round. */
    step(by: 1 | -1) {
      const next = !searching && search?.results[search.current + by];
      if (!next) return;
      setSearch({ ...search, current: search.current + by });
      onShow(next);
    },
  };
}

/** The button of the heading of the history, or the field once it is open. `subject` is the one of the result shown. */
export function HistorySearch({ search: { text, setText, open, close, search, searching, error, branch, step }, subject }: { search: ReturnType<typeof useHistorySearch>; subject?: string }) {
  if (text === undefined) {
    return (
      <button id="history-search-open" className="status-action" type="button" aria-label="Search commits" title="Search commits (Ctrl+F)" onClick={open}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
        </svg>
      </button>
    );
  }
  return (
    <div className="file-filter history-search" role="search" aria-label="Commits">
      <input
        id="history-search"
        type="search"
        aria-label="Search by message, author name or commit ID"
        placeholder="Message, author name or commit ID"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") step(event.shiftKey ? -1 : 1);
          else if (event.key === "ArrowDown") {
            const row = search && document.querySelector<HTMLElement>(`#history-commit-${search.results[search.current]?.id} button`);
            if (!row) return;
            event.preventDefault();
            row.focus();
          }
        }}
      />
      {error ? <span className="error-message" role="alert">{error}</span> : (
        <span className="status-count" role="status" title={search?.incomplete ? "The oldest commits were not searched" : undefined}>
          {searching ? "Searching…" : search && countText(search, branch)}
          {!searching && subject && <span className="visually-hidden">: {subject}</span>}
        </span>
      )}
      {([["Previous result", -1, "M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z"], ["Next result", 1, "M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z"]] as const).map(([label, by, path]) => (
        // Not disabled at either end: the button would lose the focus.
        <button
          className="status-action"
          type="button"
          aria-label={label}
          title={`${label} (${by > 0 ? "Enter" : "Shift+Enter"})`}
          aria-disabled={searching || !search?.results[search.current + by]}
          onClick={() => step(by)}
          key={label}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d={path} /></svg>
        </button>
      ))}
      <button id="history-search-close" className="status-action" type="button" aria-label="Close search" title="Close search (Escape)" onClick={close}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
        </svg>
      </button>
    </div>
  );
}
