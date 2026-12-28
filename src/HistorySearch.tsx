// The search in the commit history (issue #64), as in the Kotlin app: by message, author or committer name, or id. Git
// searches the whole history, not only the commits that are loaded.
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Found, type Search, type SearchResults, answered, countText, shownResult } from "./history-search";
import { Icon } from "./icons";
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

/** The bar above the history, once it is open. `subject` is the one of the result shown. */
export function HistorySearch({ search: { text, setText, close, search, searching, error, branch, step }, subject }: { search: ReturnType<typeof useHistorySearch>; subject?: string }) {
  if (text === undefined) return null;
  return (
    <div className="history-search" role="search" aria-label="Commits">
      <label className="search-field">
        <Icon name="search" size={14} />
        <input
          id="history-search"
          type="text"
          aria-label="Search by message, author name or commit ID"
          placeholder="Search by message, author name or commit ID"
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
        {error ? <span className="error-message" role="alert" title={error}>{error}</span> : (
          <span className="status-count" role="status" title={search?.incomplete ? "The oldest commits were not searched" : undefined}>
            {searching ? "Searching…" : search && (
              <span className={search.results.length ? "history-place" : undefined} data-place={countText(search).replace(" of ", "/")}>{countText(search, branch)}</span>
            )}
            {!searching && subject && <span className="visually-hidden">: {subject}</span>}
          </span>
        )}
      </label>
      {([["Previous result", -1], ["Next result", 1]] as const).map(([label, by]) => (
        // Not disabled at either end: the button would lose the focus.
        <button
          className="history-button"
          type="button"
          aria-label={label}
          title={`${label} (${by > 0 ? "Enter" : "Shift+Enter"})`}
          aria-disabled={searching || !search?.results[search.current + by]}
          onClick={() => step(by)}
          key={label}
        >
          <Icon name="dropdown" size={16} />
        </button>
      ))}
      <button id="history-search-close" className="history-button" type="button" aria-label="Close search" title="Close search (Escape)" onClick={close}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
