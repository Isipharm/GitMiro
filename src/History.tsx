// The history, with the look of the Kotlin app: its search and its filters, a row for what is not committed, then one for each
// commit, with the graph.
import { type CSSProperties, type MouseEvent, memo, useMemo, useRef, useState } from "react";
import { type GitReference, commitLabels } from "./branches";
import { FileKind } from "./ChangedFiles";
import type { StatusEntry } from "./diff-selection";
import { PERIODS } from "./history-filter";
import { type useHistorySearch, HistorySearch } from "./HistorySearch";
import { Icon } from "./icons";
import type { MenuGroups, MenuItem } from "./menus";
import type { OperationState } from "./operations";
import { isNearEnd } from "./scroll";
import { type Widths, PaneEdge } from "./SidePanel";
import { RowDay, useSettings, useWindowSettings } from "./SettingsProvider";

export type HistoryCommit = {
  id: string;
  subject: string;
  author: string;
  email: string;
  date: string;
  parents: string[];
  lane: number;
  passing_lanes: number[];
  merging_lanes: number[];
  forking_off_lanes: number[];
  child_count: number;
  references: GitReference[];
};

/** What the filters of the history keep: the commits of a branch, those of an author, those of the last days. */
type Filters = { branch?: GitReference; author?: string; days?: number };

const LANE = 18;
const ROW = { spaced: 40, compact: 34 };
const CHIP_ICONS = { local: "branch", remote: "cloud", tag: "tag" } as const;
/** What the first row says while an operation is stopped, even when it leaves nothing to commit. */
const PENDING: Partial<Record<OperationState["kind"], string>> = {
  merge: "Pending changes to merge",
  rebase: "Pending changes to rebase",
  cherry_pick: "Pending changes to cherry-pick",
  revert: "Pending changes to revert",
};
export const byName = new Intl.Collator(undefined, { sensitivity: "base" });

export const referenceKey = (reference: GitReference) => `${reference.kind}:${reference.name}`;

const laneX = (lane: number) => LANE * (lane + 1);

/** `up`: a line comes from the row above. */
function CommitGraph({ commit, stash, up, colors, height, onSelect }: { commit: HistoryCommit; stash: boolean; up: boolean; colors: string[]; height: number; onSelect: () => void }) {
  const { lane, forking_off_lanes: forks, merging_lanes: merges } = commit;
  const color = (lane: number) => colors[lane % colors.length];
  const x = laneX(lane), middle = height / 2;
  // Those that come and those that go leave the commit one above the other.
  const gap = forks.length && merges.length ? 2 : 0;
  const line = (lane: number, from: number, to: number) => <path key={lane} d={`M ${laneX(lane)} ${from} V ${to}`} stroke={color(lane)} />;
  /** To another lane at the top of the row (`-1`) or at its bottom (`1`), with a round corner. */
  const bend = (to: number, way: 1 | -1) => {
    const end = laneX(to), y = middle + way * gap;
    return <path key={to} d={`M ${x} ${y} H ${end - Math.sign(to - lane) * 4.5} Q ${end} ${y} ${end} ${middle + way * (9 + gap) / 2} V ${way > 0 ? height : 0}`} stroke={color(to)} />;
  };
  // Above the button of the row, to have a tooltip; it presses that button.
  const node = { fill: color(lane), onClick: onSelect, children: <title>{`${commit.author} <${commit.email}>`}</title> };
  return (
    <svg className="commit-graph" aria-hidden="true">
      <g>
        {up && line(lane, 0, middle)}
        {forks.map((to) => bend(to, -1))}
        {merges.map((to) => bend(to, 1))}
        {commit.parents.length > 0 && line(lane, middle, height)}
        {commit.passing_lanes.map((lane) => line(lane, 0, height))}
        {commit.parents.length > 1 ? <rect x={x - 5} y={middle - 5} width="10" height="10" rx="3" {...node} />
          : stash ? <circle className="graph-stash" cx={x} cy={middle} r="4" stroke={color(lane)} />
          : <circle cx={x} cy={middle} r="5" {...node} />}
      </g>
    </svg>
  );
}

/** Drawn again only when something in it changes: otherwise each letter typed anywhere draws all the commits loaded. `head`: the
 * name of the current branch, or HEAD without any, on its last commit. */
const CommitRow = memo(function CommitRow({ commit, className, selected, stash, up, head, colors, onSelect }: {
  commit: HistoryCommit;
  className: string;
  selected: boolean;
  stash: boolean;
  up: boolean;
  head: string | undefined;
  colors: string[];
  onSelect: (id: string) => void;
}) {
  const settings = useSettings();
  const select = () => onSelect(commit.id);
  return (
    <li id={`history-commit-${commit.id}`} aria-current={selected ? "true" : undefined} className={className || undefined}>
      <CommitGraph commit={commit} stash={stash} up={up} colors={colors} height={ROW[settings.lines_height]} onSelect={select} />
      <code>{commit.id.slice(0, 7)}</code>
      <span className="commit-refs">
        {stash && <span className="ref-chip ref-stash"><Icon name="stash" size={12} /><span className="ref-name">stash</span></span>}
        {head === "HEAD" && <span className="ref-chip ref-current"><Icon name="branch" size={12} /><span className="ref-name">HEAD</span></span>}
        {commitLabels(commit.references, settings.merge_tracked_branches_in_log).map((reference) => (
          <span
            className={`ref-chip row-tip ref-${reference.kind}${reference.kind === "local" && reference.name === head ? " ref-current" : ""}`}
            data-reference={referenceKey(reference)}
            title={reference.followed ? `${reference.name} is up to date with ${reference.upstream}` : reference.name}
            onPointerDown={({ clientX, currentTarget }) => currentTarget.style.setProperty("--click", `${clientX - currentTarget.getBoundingClientRect().left}px`)}
            onClick={select}
            key={referenceKey(reference)}
          >
            <Icon name={CHIP_ICONS[reference.kind]} size={12} />
            <span className="ref-name">{reference.name}</span>
            {reference.followed && <span className="ref-followed" role="img" aria-label={`and ${reference.upstream}`}><Icon name="cloud" size={14} /></span>}
          </span>
        ))}
      </span>
      <button type="button" className="commit-subject commit-target-button" aria-pressed={selected} onClick={select}>{commit.subject}</button>
      <span className="commit-meta">
        <span className="commit-by">{commit.author}</span> <RowDay date={commit.date} onPress={select} />
      </span>
    </li>
  );
});

type Repository = {
  branch: string;
  history_head: string | null;
  commits: HistoryCommit[];
  has_more_commits: boolean;
  history_refs: { references: GitReference[] };
  status: { staged: StatusEntry[]; unstaged: StatusEntry[]; head: { state: string }; operation: OperationState };
};

/** `kept`: the commits that the filters keep; null without any filter. `selected`: null while the local changes show. */
export function CommitHistory({ repository, selected, stashes, kept, filters, onFilter, search, widths, setWidths, loadingMore, onSelect, onChanges, onMenu, onDoubleClick, onChangesMenu, onMenuUnder, onEnd, onMore }: {
  repository: Repository;
  selected: string | null;
  stashes: Set<string>;
  kept: Set<string> | null;
  filters: Filters;
  onFilter: (change: Filters) => void;
  search: ReturnType<typeof useHistorySearch>;
  widths: Widths;
  setWidths: (widths: Widths) => void;
  loadingMore: boolean;
  onSelect: (id: string) => void;
  onChanges: () => void;
  onMenu: (event: MouseEvent) => void;
  onDoubleClick: (event: MouseEvent) => void;
  onChangesMenu: (event: MouseEvent) => void;
  onMenuUnder: (button: HTMLElement, label: string, groups: MenuGroups) => void;
  /** The end of the list is near. */
  onEnd: () => void;
  onMore: () => void;
}) {
  const { settings, theme: { graphColors: colors } } = useWindowSettings();
  const { commits, history_head: headId, status } = repository;
  const listRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const lanes = useMemo(() => commits.reduce((widest, { lane }) => Math.max(widest, lane), 0) + 2, [commits]);
  const height = ROW[settings.lines_height];
  const head = status.head.state === "detached" ? "HEAD" : repository.branch;
  const changes = [...status.staged, ...status.unstaged];
  const pending = PENDING[status.operation.kind] ?? (changes.length ? "Uncommitted changes" : null);
  // Without any change, the graph has no lane from their row to the last commit of the branch.
  const linked = headId && (changes.length > 0 || commits[0]?.id === headId);
  const shownResult = search.search?.results[search.search.current]?.id;

  const pill = (title: string, all: string, chosen: string | undefined, choices: () => MenuItem[]) => (
    <button
      className={chosen ? "history-filter history-filter-active" : "history-filter"}
      type="button"
      title={title}
      aria-haspopup="menu"
      onClick={({ currentTarget }) => onMenuUnder(currentTarget, title, [choices()])}
    >
      <span>{chosen ?? all}</span>
      <Icon name="dropdown" size={14} />
    </button>
  );
  const choice = (label: string, change: Filters): MenuItem => ({ label, run: () => onFilter(change) });

  return (
    <div className="history-view">
      <HistorySearch search={search} subject={commits.find(({ id }) => id === shownResult)?.subject} />
      <div className="commit-history-heading">
        <h2 className="visually-hidden">Commit history</h2>
        {pill("Filter by branch", "All branches", filters.branch?.name, () => [
          choice("All branches", { branch: undefined }),
          ...repository.history_refs.references.filter(({ kind }) => kind === "local").map((branch) => choice(branch.name, { branch })),
        ])}
        {pill("Filter by author", "Author", filters.author, () => [
          choice("Any author", { author: undefined }),
          ...[...new Set(commits.map(({ author }) => author))].filter(Boolean).sort(byName.compare).map((author) => choice(author, { author })),
        ])}
        {pill("Filter by date", "Date", PERIODS.find(({ days }) => days && days === filters.days)?.label, () => PERIODS.map(({ label, days }) => choice(label, { days })))}
        <button id="history-search-open" className="history-button" type="button" aria-label="Search commits" title="Search commits (Ctrl+F)" onClick={search.open}>
          <Icon name="search" size={16} />
        </button>
      </div>
      <div className="history-list" style={{ "--graph": `${widths.graph}px`, "--commit-row": `${height}px`, "--current-branch": colors[1 % colors.length] } as CSSProperties}>
        {scrolled && (
          <button
            className="history-top"
            type="button"
            onClick={() => {
              listRef.current!.scrollTop = 0;
              listRef.current!.querySelector("button")?.focus({ preventScroll: true }); // this one goes
            }}
          >
            <Icon name="align_top" size={20} />
            Scroll to top
          </button>
        )}
        <div
          className="commit-history"
          ref={listRef}
          onScroll={({ currentTarget }) => {
            setScrolled(currentTarget.scrollTop >= height);
            if (isNearEnd(currentTarget)) onEnd();
          }}
          onWheel={({ deltaX }) => { if (deltaX) graphRef.current!.scrollLeft += deltaX; }}
        >
          {pending && (
            <button className="pending-row" type="button" aria-pressed={!selected} onClick={onChanges} onContextMenu={onChangesMenu}>
              <svg className="commit-graph" aria-hidden="true">
                <g>
                  {linked && <path d={`M ${LANE} ${height / 2 + 5} V ${height}`} stroke={colors[0]} />}
                  <circle className="graph-pending" cx={LANE} cy={height / 2} r="5" stroke={colors[0]} />
                </g>
              </svg>
              <span className="pending-text">{pending}</span>
              <span className="pending-counts">
                {(["modified", "added", "removed", "conflicting"] as const).map((kind) => {
                  const count = changes.filter((entry) => entry.kind === kind).length;
                  return count > 0 && <span key={kind}><FileKind kind={kind} /> {count}</span>;
                })}
              </span>
            </button>
          )}
          <ol className="commit-list" onContextMenu={onMenu} onDoubleClick={onDoubleClick}>
            {commits.map((commit, index) => (
              <CommitRow
                commit={commit}
                className={[
                  kept && !kept.has(commit.id) ? "commit-dimmed" : search.mark(commit.id),
                  commit.id === headId && "commit-head",
                  commit.id === selected && "commit-selected",
                ].filter(Boolean).join(" ")}
                selected={commit.id === selected}
                stash={stashes.has(commit.id)}
                // The first one is under the row of the changes, or under nothing.
                up={index ? commit.child_count > 0 : !!pending && commit.id === headId}
                head={commit.id === headId ? head : undefined}
                colors={colors}
                onSelect={onSelect}
                key={commit.id}
              />
            ))}
          </ol>
          <div className="history-end">
            {!commits.length && <p className="muted">No commits yet.</p>}
            {repository.has_more_commits && (
              <button className="button load-more" type="button" onClick={onMore} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Load older commits"}
              </button>
            )}
          </div>
        </div>
        <PaneEdge side="graph" widths={widths} setWidths={setWidths} />
        {/* Its bar shows when the graph is wider than its column; the rows follow it. */}
        <div
          className="graph-scroll"
          role="group"
          aria-label="Scroll the graph"
          ref={graphRef}
          onScroll={({ currentTarget }) => listRef.current!.style.setProperty("--graph-shift", `${-currentTarget.scrollLeft}px`)}
        >
          <div style={{ width: lanes * LANE, height: 1 }} />
        </div>
      </div>
    </div>
  );
}
