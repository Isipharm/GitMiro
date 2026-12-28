// The filters of the history, as in the Kotlin app: by branch, by author and by date. They only look at the commits that are
// loaded, and dim those they leave out.

type Filtered = { id: string; parents: string[]; author: string; date: string };
/** `tip`: the last commit of a branch. `days`: how old a commit may be. Each one is optional. */
export type HistoryFilter = { tip?: string; author?: string; days?: number };

export const PERIODS = [
  { label: "Any date", days: undefined },
  { label: "Last 24 hours", days: 1 },
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
];

export function reachableCommitIds(commits: Array<Pick<Filtered, "id" | "parents">>, tip: string): Set<string> {
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  const reachable = new Set<string>();
  const pending = [tip];

  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || reachable.has(id)) continue;
    reachable.add(id);
    pending.push(...(byId.get(id)?.parents ?? []));
  }

  return reachable;
}

/** The commits that every filter keeps; null without any. */
export function keptCommits(commits: Filtered[], { tip, author, days }: HistoryFilter, now = Date.now()): Set<string> | null {
  if (!tip && !author && !days) return null;
  const reachable = tip && reachableCommitIds(commits, tip);
  return new Set(commits.filter((commit) => (!reachable || reachable.has(commit.id))
    && (!author || commit.author === author)
    && (!days || Date.parse(commit.date) >= now - days * 86_400_000)).map(({ id }) => id));
}
