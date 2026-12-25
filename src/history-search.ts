// The commits found in the history (issue #64), and the one that is shown.

/** A commit, and how many ones the history lists before it: those that are not loaded yet are reached by their place. */
export type Found = { id: string; position: number };
/** An answer of `search_history`; `incomplete`: the oldest commits were not searched. */
export type SearchResults = { results: Found[]; incomplete: boolean };
/** The answer to `query`, which is the text and the branch searched, and the place in it of the result shown. */
export type Search = SearchResults & { query: string; current: number };

/** A new search starts at its first result. The same one, made again because the history changed, stays on its own. */
export function answered(before: Search | null, query: string, found: SearchResults): Search {
  const shown = before?.query === query ? before.results[before.current]?.id : undefined;
  return { ...found, query, current: Math.max(0, found.results.findIndex(({ id }) => id === shown)) };
}

/** The search on the commit `id`, or as it was when it did not find that one. */
export function shownResult(search: Search, id: string | null): Search {
  const current = search.results.findIndex((found) => found.id === id);
  return current < 0 || current === search.current ? search : { ...search, current };
}

export function countText({ results, incomplete, current }: Search, branch?: string): string {
  if (!results.length) return branch ? `No commit found in ${branch}` : "No commit found";
  return `${current + 1} of ${results.length}${incomplete ? "+" : ""}`;
}
