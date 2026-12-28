import "./styles/components.css";
import "./styles/shell.css";
import "./styles/side-panel.css";
import "./styles/history.css";
import "./styles/changes.css";
import "./styles/diff.css";
import "./styles/operations.css";
import "./styles/dialogs.css";
import { open } from "@tauri-apps/plugin-dialog";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type CSSProperties, type MouseEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { createAutoRefresh, keepInPlace, nextFocus, trackHold } from "./auto-refresh";
import { type FolderRow, type Row, folderBytes, holds } from "./changed-files";
import { ChangedFiles, FileKind, FileListButtons, FilePath, useFileList, useFileLists } from "./ChangedFiles";
import { BlameView } from "./Blame";
import { type Identities, type Identity, type SignOff, AuthorDialog, BottomBar, QuickActions, SignOffDialog } from "./BottomBar";
import { cloneDestination, cloneFolderName } from "./clone";
import type { ConflictBlocks, ConflictDraft, Resolution, Side } from "./conflict-blocks";
import { ConflictResolver } from "./ConflictResolver";
import { Attention, ConflictedFiles, useSeenConflicts } from "./Conflicts";
import { RebaseProgress } from "./RebaseSteps";
import { type Menu, ContextMenu } from "./ContextMenu";
import { type ChangedFile, CommitDetails, changedFileId } from "./CommitDetails";
import { Credentials } from "./CredentialDialog";
import { showModal } from "./dialog";
import { type ConflictVersion, type FileDiff, CommitFileDiff, FileDiffContent } from "./DiffView";
import { type BranchPrompt, BranchDetails, BranchDialog } from "./BranchActions";
import {
  type Branch,
  type BranchAction,
  type Branches,
  type GitReference,
  type Head,
  type Invoke,
  type Mutation,
  actionBlocker,
  branchAt,
  branchBadges,
  branchMutation,
  commitBlocker,
  commitLabels,
  createRequestGuard,
  defaultUpstream,
  headMoved,
  headText,
  pullSource,
  readSnapshot,
  runBranchMutation,
  startedBy,
  trackingName,
} from "./branches";
import { Icon } from "./icons";
import { Commit, OperationBanner, OperationDialog, OperationResult } from "./OperationActions";
import {
  type Action,
  type Conflict,
  type OperationPrompt,
  type OperationState,
  type ResultView,
  composer,
  confirmable,
  dropStale,
  isAboutConflicts,
  isStopped,
  lostResultView,
  matchesStatus,
  newOperationPrompt,
  nextText,
  operationHeading,
  operationKey,
  operationName,
  outcomeView,
  prepareOperation,
  prepared,
  refusalText,
  runOperation,
  sideNames,
  sidesText,
  stopText,
} from "./operations";
import { type RemotePrompt, FETCH_RUNNING, FetchDialog, FetchPanel, NO_REMOTE, RemoteDetails, RemoteDialog, remoteActions } from "./RemoteActions";
import { Chevron, PaneEdge, Section, usePaneWidths } from "./SidePanel";
import { type Stash, type StashAction, StashDialog, StashList } from "./StashActions";
import { SubmoduleActions, useSubmodules } from "./SubmoduleActions";
import { type SyncHandle, SyncActions } from "./SyncActions";
import { TabBar, TabPage, inTabBar } from "./TabBar";
import { type Tabs, closeTab, holdRepository, keepTabs, nameOf, openTab, readTabs, selectTab, stepTab } from "./tabs";
import { type TagHandle, TagActions } from "./TagActions";
import { type Commands, Toolbar } from "./Toolbar";
import { Updates } from "./UpdateCheck";
import { WindowButtons } from "./WindowButtons";
import type { CheckoutPreparation } from "./tag-actions";
import { type MenuGroups, type MenuItem, branchMenu, commitFileMenu, commitMenu, copyPaths, fileMenu, systemPath } from "./menus";
import {
  type FetchPrompt,
  type FetchReport,
  type FetchRun,
  type Listen,
  type Remote,
  type RemoteAction,
  type Remotes,
  applyProgress,
  editFields,
  fetchSummary,
  isRunning,
  newFetchPrompt,
  newOperationId,
  ownsRef,
  readRemoteSnapshot,
  remoteBadges,
  remoteMutation,
  runFetch,
} from "./remotes";
import { planned } from "./rebase-steps";
import { type Revealed, revealMessage } from "./reveal";
import {
  type FileSelection,
  type HunkSelection,
  type LineSelection,
  type StatusEntry,
  type StatusGroup,
  diffGroupAfterChange,
  fileDiscards,
  fileKey,
  isDiscardable,
  isPlainChange,
  keepsShownDiff,
  samePathBytes,
  selectFile,
  selectedKeys,
  selectionBlocker,
  stageBlocker,
  toggleLine,
  unstagesAllOfNewFile,
} from "./diff-selection";
import { DiscardDialog, type DiscardRequest } from "./DiscardDialog";
import { moved } from "./drag";
import { FileHistory } from "./FileHistory";
import { reachableCommitIds } from "./history-filter";
import { HistorySearch, useHistorySearch } from "./HistorySearch";
import type { SearchResults } from "./history-search";
import { startReading } from "./reading";
import { isNearEnd } from "./scroll";
import { SettingsDialog } from "./SettingsDialog";
import { RowDay, useSettings, useWindowSettings } from "./SettingsProvider";
import { shortcutOf, shortcutText } from "./shortcuts";

type GraphState = Record<string, string>;

type RepositorySummary = {
  path: string;
  name: string;
  branch: string;
  history_head: string | null;
  history_refs: { tips: string[]; references: GitReference[]; stashes: Stash[] };
  commit: CommitMetadata;
  commits: Commit[];
  has_more_commits: boolean;
  /** Where the next page starts: some commits of a stash are not shown. */
  next_skip: number;
  graph_state: GraphState;
  status: RepositoryStatus;
  /** The local changes that the action put aside no longer apply as they were: they stay in the stash. */
  autostash_kept: boolean;
};

type CommitMetadata = Identities & {
  draft: string;
  previous_message: string | null;
  /** The message left unfinished while amending this very HEAD. */
  amend_draft: string | null;
};

/** What an amend of HEAD starts from. */
const amendMessage = (commit: CommitMetadata) => commit.amend_draft ?? commit.previous_message ?? "";

/** Who makes the commits: the identity of the repository, else that of all of them. */
function identityInUse({ local_identity: local, global_identity: global }: Identities) {
  return { name: local.name?.trim() || global.name?.trim() || undefined, email: local.email?.trim() || global.email?.trim() || undefined };
}

function hasIdentity(commit: CommitMetadata) {
  const { name, email } = identityInUse(commit);
  return !!(name && email);
}

type RepositoryStatus = {
  staged: StatusEntry[];
  unstaged: StatusEntry[];
  truncated: boolean;
  /** HEAD as this status read it; `branch` and `history_head` of the summary are those the history was read on. */
  head: Head;
  operation: OperationState;
  /** The actions Rust offers for `operation`; their preparation can still refuse them. */
  operation_actions: Action[];
  /** The last change on disk that this status covers (issue #66). */
  seen: number;
  /** Another text once a branch, a tag, a stash or a remote changed, and one for the remotes alone. */
  refs: string;
  remotes: string;
};
/** A Keep current / Keep incoming waiting for its confirmation, with the token of the conflict as it was shown. */
type KeepSide = { path: string; pathBytes: number[]; side: Side; version: ConflictVersion; submodule: boolean; token: string };
type Commit = {
  id: string;
  subject: string;
  author: string;
  date: string;
  parents: string[];
  lane: number;
  passing_lanes: number[];
  merging_lanes: number[];
  forking_off_lanes: number[];
  child_count: number;
  references: GitReference[];
};

type CommitPage = Pick<RepositorySummary, "commits" | "has_more_commits" | "next_skip" | "graph_state">;

const GRAPH_LANE_WIDTH = 18;
const COMMIT_ROW_HEIGHT = { spaced: 50, compact: 40 };
/** To show a commit, all those before it are loaded: up to this many, as in lib.rs. */
const MAX_LISTED_COMMITS = 20_000;
const byName = new Intl.Collator(undefined, { sensitivity: "base" });

function referenceKey(reference: GitReference) {
  return `${reference.kind}:${reference.name}`;
}

function CommitGraph({ commit, stash, colors, height }: { commit: Commit; stash: boolean; colors: string[]; height: number }) {
  const laneX = (lane: number) => GRAPH_LANE_WIDTH * (lane + 1);
  const centerY = height / 2;
  const color = (lane: number) => colors[lane % colors.length];

  return (
    <svg className="commit-graph" aria-hidden="true">
      {commit.child_count > 0 && (
        <line x1={laneX(commit.lane)} y1="0" x2={laneX(commit.lane)} y2={centerY} stroke={color(commit.lane)} />
      )}
      {commit.passing_lanes.map((lane) => (
        <line key={`pass-${lane}`} x1={laneX(lane)} y1="0" x2={laneX(lane)} y2={height} stroke={color(lane)} />
      ))}
      {commit.parents.length > 0 && (
        <line x1={laneX(commit.lane)} y1={centerY} x2={laneX(commit.lane)} y2={height} stroke={color(commit.lane)} />
      )}
      {commit.forking_off_lanes.map((lane) => (
        <path
          key={`fork-${lane}`}
          d={`M ${laneX(commit.lane)} ${centerY} C ${laneX(commit.lane)} ${centerY - 14}, ${laneX(lane)} 14, ${laneX(lane)} 0`}
          stroke={color(lane)}
        />
      ))}
      {commit.merging_lanes.map((lane) => (
        <path
          key={`merge-${lane}`}
          d={`M ${laneX(commit.lane)} ${centerY} C ${laneX(commit.lane)} ${centerY + 14}, ${laneX(lane)} ${height - 14}, ${laneX(lane)} ${height}`}
          stroke={color(lane)}
        />
      ))}
      {commit.parents.length > 1 ? (
        <rect x={laneX(commit.lane) - 5} y={centerY - 5} width="10" height="10" rx="3" fill={color(commit.lane)} />
      ) : stash ? (
        <circle className="graph-stash" cx={laneX(commit.lane)} cy={centerY} r="4" stroke={color(commit.lane)} />
      ) : (
        <circle cx={laneX(commit.lane)} cy={centerY} r="5" fill={color(commit.lane)} />
      )}
    </svg>
  );
}

/** Drawn again only when something in it changes: otherwise each letter typed anywhere draws all the commits loaded. */
const CommitRow = memo(function CommitRow({ commit, className, selected, stash, colors, onSelect }: { commit: Commit; className: string; selected: boolean; stash: boolean; colors: string[]; onSelect: (id: string) => void }) {
  const settings = useSettings();
  return (
    <li id={`history-commit-${commit.id}`} aria-current={selected ? "true" : undefined} className={className || undefined}>
      <CommitGraph commit={commit} stash={stash} colors={colors} height={COMMIT_ROW_HEIGHT[settings.lines_height]} />
      <code>{commit.id.slice(0, 7)}</code>
      <span className="commit-refs">
        {stash && <span className="ref-chip ref-stash">stash</span>}
        {commitLabels(commit.references, settings.merge_tracked_branches_in_log).map((reference) => (
          <span
            className={`ref-chip ref-${reference.kind}${reference.followed ? " row-tip" : ""}`}
            data-reference={referenceKey(reference)}
            title={reference.followed ? `${reference.name} is up to date with ${reference.upstream}` : undefined}
            onClick={reference.followed ? () => onSelect(commit.id) : undefined}
            key={`${reference.kind}-${reference.name}`}
          >
            {reference.name}
            {reference.followed && (
              <svg role="img" aria-label={`and ${reference.upstream}`} viewBox="0 0 24 24" width="11" height="11" fill="currentColor">
                <path d="M19.35 10.04A7.49 7.49 0 0 0 12 4a7.5 7.5 0 0 0-6.65 4.04A6 6 0 0 0 6 20h13a5 5 0 0 0 .35-9.96" />
              </svg>
            )}
          </span>
        ))}
      </span>
      <button type="button" className="commit-subject commit-target-button" aria-pressed={selected} onClick={() => onSelect(commit.id)}>{commit.subject}</button>
      <span className="commit-meta">{commit.author} · <RowDay date={commit.date} onPress={() => onSelect(commit.id)} /></span>
    </li>
  );
});

/** What each action on whole files runs, the list the files come from, the one an open diff follows them to, its words. */
const FILE_ACTIONS = {
  stage: { command: "stage_status_entries", group: "unstaged", next: "staged", words: ["Staging", "Staged"] },
  unstage: { command: "unstage_status_entries", group: "staged", next: "unstaged", words: ["Unstaging", "Unstaged"] },
  staged: { command: "discard_status_entries", group: "staged", next: "unstaged", words: ["Discarding the changes of", "Discarded the changes of"] },
  unstaged: { command: "discard_status_entries", group: "unstaged", next: "staged", words: ["Discarding the changes of", "Discarded the changes of"] },
  delete: { command: "discard_status_entries", group: "unstaged", next: "unstaged", words: ["Deleting", "Deleted"] },
} as const;

/** What a stash action says while it runs, then once done. */
const STASH_WORDS = {
  push: ["Stashing all changes…", "Stashed all changes"],
  apply: ["Applying the stash…", "Applied the stash, which stays in the list"],
  pop: ["Applying the stash…", "Applied the stash, then deleted it"],
  drop: ["Deleting the stash…", "Deleted the stash"],
} as const;

type FileOfCommit = { path: string; pathBytes: number[]; commitId: string | null };

const NO_OPERATION: OperationState = { kind: "none", markers: [], bisect: false, index_locked: false, conflicts: [], notice_only: null };
/** An operation that stopped shows its conflicts apart from the other changes. */
function splitUnstaged(status?: RepositoryStatus): { conflicts: StatusEntry[]; others: StatusEntry[] } {
  const unstaged = status?.unstaged ?? [];
  if (!status || !isStopped(status.operation)) return { conflicts: [], others: unstaged };
  return { conflicts: unstaged.filter(({ kind }) => kind === "conflicting"), others: unstaged.filter(({ kind }) => kind !== "conflicting") };
}
/** Where the focus goes once the remotes have changed: the title of the section when it is folded. */
function remotesButton() {
  return document.querySelector<HTMLElement>("#remote-add") ?? document.querySelector<HTMLElement>(".remotes-group .reference-title");
}

const RECENT_REPOSITORIES_KEY = "gitmiro.recentRepositories";
const held = trackHold(window);

function readRecentRepositories(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_REPOSITORIES_KEY) ?? "[]");
    return Array.isArray(value) && value.every((path) => typeof path === "string") ? value : [];
  } catch {
    return [];
  }
}

/** What the window asks of the page of a tab. */
type Page = {
  /** Saves what is typed, before the tab goes. False when it has to stay, which the page explains. */
  leave: () => Promise<boolean>;
  say: (text: string) => void;
  /** Another page has saved the identity of all the repositories. */
  identify: (global: Identity) => void;
  /** On the page of an empty tab. */
  clone: () => void;
};

/** What the page of a tab asks of the window. */
type TabHost = {
  pages: Map<number, Page>;
  /** The tab `id` has opened the repository at `path`. False when it has to go: another one has that repository. */
  hold: (id: number, path: string) => boolean;
  /** Shows the repository at `path` in a tab of its own. */
  open: (path: string) => void;
  /** Asks what to clone, in a new tab. */
  clone: () => void;
  /** Opens the settings, which are those of the window. */
  settings: () => void;
};

/**
 * The page of a tab: its repository, the same for as long as the tab lasts, or the welcome page until there is one. It opens
 * `start` first. Only the page `shown` is in the document, and has a place in the two bars of the window: `statusLine`, where it
 * says what it does, and `bottomBar`; the others wait.
 */
const RepositoryTab = memo(function RepositoryTab({ id, start, shown, statusLine, bottomBar, recentRepositories, setRecentRepositories, tabs }: {
  id: number;
  start: string | null;
  shown: boolean;
  statusLine: HTMLElement | null;
  bottomBar: HTMLElement | null;
  recentRepositories: string[];
  setRecentRepositories: (change: (paths: string[]) => string[]) => void;
  tabs: TabHost;
}) {
  const { settings, theme } = useWindowSettings();
  const [repository, setRepository] = useState<RepositorySummary | null>(null);
  const [starting, setStarting] = useState(start !== null);
  const [recentFilter, setRecentFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [historyFilter, setHistoryFilter] = useState("");
  // The commit whose details replace the local changes, also the default target of a new tag; then its file being read.
  const [historyTargetCommit, setHistoryTargetCommit] = useState<string | null>(null);
  const [commitFile, setCommitFile] = useState<ChangedFile | null>(null);
  // Issue #64: the file whose blame takes the place of the history or of the diff, and the one whose versions are shown. A
  // `commitId` is the commit it was opened from. Then the commit to bring into view in the history, however old it is; its
  // place there, when it is not known, is asked first.
  const [blamed, setBlamed] = useState<FileOfCommit & { minimized: boolean } | null>(null);
  const [fileHistory, setFileHistory] = useState<FileOfCommit | null>(null);
  const [sought, setSought] = useState<{ id: string; position?: number; focus?: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [selectedDiff, setSelectedDiff] = useState<{ path: string; pathBytes: number[]; group: StatusGroup } | null>(null);
  // Opening a diff selects its file alone; Ctrl and Shift clicks select more files to stage or unstage together.
  const [fileSelection, setFileSelection] = useState<FileSelection | null>(null);
  // Issue #65: a list or a tree, the filter of each list, the folders folded.
  const fileLists = useFileLists(shown);
  const { conflicts, others } = useMemo(() => splitUnstaged(repository?.status), [repository?.status]);
  const localFiles = {
    staged: useFileList(fileLists, "staged", repository?.status.staged),
    unstaged: useFileList(fileLists, "unstaged", others),
  };
  const [fileDiff, setFileDiff] = useState<FileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  // GM-80: the open conflict read by blocks (or why it cannot be), and the last refused write of it.
  const [conflictBlocks, setConflictBlocks] = useState<ConflictBlocks | { status: "error"; reason: string } | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  // Block choices and edits per file (path bytes), kept while the user looks elsewhere or the view reloads.
  const conflictDraftsRef = useRef(new Map<string, ConflictDraft>());
  const conflictCountsRef = useRef(new Map<string, number | null>());
  // Tied to the diff it was made on: a new snapshot (any change to the file's index or worktree side) drops it.
  const [lineSelection, setLineSelection] = useState<LineSelection>({ snapshot: null, keys: new Set() });
  const [commitMessage, setCommitMessage] = useState("");
  const [isAmend, setIsAmend] = useState(false);
  // GM-111: what the commit panel offers during an operation; a box ticked before it began does not count.
  const operation = repository?.status.operation ?? NO_OPERATION;
  const compose = composer(operation, repository?.status.operation_actions ?? []);
  // Issue #111: beside an operation that stopped, the right column says what is left to do. An open file takes its place, and that
  // of the side panel goes to the list of the files in conflict.
  const stopped = isStopped(operation);
  const seenConflicts = useSeenConflicts(JSON.stringify([repository?.path, operationKey(operation)]), stopped ? operation.conflicts : []);
  const attention = stopped && !historyTargetCommit;
  const resolving = attention && !!selectedDiff && seenConflicts.length > 0;
  // The steps of a rebase take the place of the history and of the side panel, unless the user asked for those (`orig_head`).
  const [historyAsked, setHistoryAsked] = useState<string | null>(null);
  const rebaseProgress = operation.kind === "rebase" ? operation.progress : null;
  const stepsShown = attention && !selectedDiff && !!rebaseProgress && operation.kind === "rebase" && historyAsked !== operation.orig_head;
  // At an identified edit stop an amend is the only commit: no box to tick.
  const amending = compose.mode === "amend" || (isAmend && compose.mode === "commit");
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [identityPrompt, setIdentityPrompt] = useState<{ name: string; email: string; save: boolean } | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [clonePrompt, setClonePrompt] = useState<{ source: string; parent: string; folder: string; submodules: boolean } | null>(null);
  // Issue #69: those of the repository, and whether it was just cloned with them.
  const submodules = useSubmodules(repository?.path, repository?.status);
  const [bringSubmodules, setBringSubmodules] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  // What the last operation is doing or did, announced politely; errors use their own role="alert" messages.
  const [activity, setActivity] = useState("");
  const selectedDiffRef = useRef<typeof selectedDiff>(null);
  const openingRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const loadMoreFailedRef = useRef(false);
  const shownRef = useRef(shown);
  const repositoryPathRef = useRef<string | null>(null);
  const repositoryRef = useRef<RepositorySummary | null>(null);
  const soughtRef = useRef(sought);
  // The status of the last full read. A later one may already show another step of the operation, or other references: until
  // a full read shows them too, each focus asks for one, since a second focus can drop the read the first one started.
  const readStatusRef = useRef<RepositoryStatus | null>(null);
  // How many reads of the repository are running.
  const readingRef = useRef(0);
  const fileDiffRef = useRef<FileDiff | null>(null);
  const identityOpenerRef = useRef<HTMLElement | null>(null);
  const [keepSide, setKeepSide] = useState<KeepSide | null>(null);
  const keepSideOpenerRef = useRef<HTMLElement | null>(null);
  const [discardRequest, setDiscardRequest] = useState<DiscardRequest | null>(null);
  const discardOpenerRef = useRef<HTMLElement | null>(null);
  // Issue #56: the open stash dialog: the message of a new stash, or the deletion of this one.
  const [stashPrompt, setStashPrompt] = useState<{ stash?: Stash } | null>(null);
  const stashOpenerRef = useRef<HTMLElement | null>(null);
  const blameOpenerRef = useRef<HTMLElement | null>(null);
  const fileHistoryOpenerRef = useRef<HTMLElement | null>(null);
  const cloneOpenerRef = useRef<HTMLElement | null>(null);
  // Issue #73: the open menu, and what the menus call in the sections that keep their own state.
  const [menu, setMenu] = useState<Menu | null>(null);
  const [refFilter, setRefFilter] = useState("");
  const [foldedRemotes, setFoldedRemotes] = useState<string[]>([]);
  const [paneWidths, setPaneWidths] = usePaneWidths(shown);
  const [barWindow, setBarWindow] = useState<{ identities: Identities } | { signOff: SignOff } | "actions" | null>(null);
  const syncRef = useRef<SyncHandle>(null);
  const commandsRef = useRef<Commands>(null);
  const tagsRef = useRef<TagHandle>(null);
  const cloningRef = useRef(false);
  const focusTargetRef = useRef<(() => HTMLElement | null | undefined) | null>(null);
  const changingStatusRef = useRef(false);
  const committingRef = useRef(false);
  const commitPersistTimerRef = useRef<number | null>(null);
  const diffRequestRef = useRef(0);
  const historyRequestRef = useRef(0);
  const statusRefreshRef = useRef(0);
  const repositoryHeadingRef = useRef<HTMLHeadingElement>(null);
  const recentRepositoryRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // GM-89: the branch list shown in the sidebar (each confirmation reads its own), and the open confirmation.
  const [branches, setBranches] = useState<Branches | null>(null);
  const [branchesError, setBranchesError] = useState<string | null>(null);
  const [branchPrompt, setBranchPrompt] = useState<BranchPrompt | null>(null);
  const branchOpenerRef = useRef<HTMLElement | null>(null);
  // The operation of the pull, or of the deletion of a remote branch, that runs: cancel_fetch names it.
  const branchNetworkRef = useRef<unknown>(null);
  const [branchGuard] = useState(createRequestGuard);
  // GM-94: the remotes shown in the sidebar (each dialog reads its own), the remote whose details are open, the open
  // remote or fetch dialog, and the running or last fetch (one at a time, kept across views until dismissed).
  const [remotes, setRemotes] = useState<Remotes | null>(null);
  const [remotesError, setRemotesError] = useState<string | null>(null);
  const [selectedRemote, setSelectedRemote] = useState<string | null>(null);
  const [remotePrompt, setRemotePrompt] = useState<RemotePrompt | null>(null);
  const [fetchPrompt, setFetchPrompt] = useState<FetchPrompt | null>(null);
  const [fetchRun, setFetchRun] = useState<FetchRun | null>(null);
  const [syncNetworkBusy, setSyncNetworkBusy] = useState(false);
  const remoteOpenerRef = useRef<HTMLElement | null>(null);
  const fetchOpenerRef = useRef<HTMLElement | null>(null);
  const fetchingRef = useRef(false);
  const pendingFetchRefreshRef = useRef<string | null>(null);
  const [remoteGuard] = useState(createRequestGuard);
  const fetching = isRunning(fetchRun);
  // GM-111: the open Continue, Skip or Abort confirmation, and what the last one did (kept through refreshes).
  const [operationPrompt, setOperationPrompt] = useState<OperationPrompt | null>(null);
  const [operationResult, setOperationResult] = useState<ResultView | null>(null);
  const operationOpenerRef = useRef<HTMLElement | null>(null);
  const [operationGuard] = useState(createRequestGuard);

  // GM-111: the commit an edit stop amends, in this repository. Its own message fills the box once; what the user types
  // then is kept through refreshes while this key holds, and never carried to another commit or repository.
  const amendKey = compose.mode === "amend" && repository ? JSON.stringify([repository.path, repository.history_head]) : null;
  const amendKeyRef = useRef<string | null>(null);
  const draftBeforeAmendRef = useRef("");
  shownRef.current = shown;
  repositoryPathRef.current = repository?.path ?? null;
  repositoryRef.current = repository;
  soughtRef.current = sought;
  fileDiffRef.current = fileDiff;

  // Only when a repository is opened: status refreshes replace `repository` and must not move the focus.
  useEffect(() => {
    if (repository && !inTabBar()) repositoryHeadingRef.current?.focus();
  }, [repository?.path]);

  // What changed while another tab was shown; or its repository, as long as it could not be opened.
  useEffect(() => {
    if (!shown) return;
    if (repository) void refreshStatusAndDiff();
    else if (start !== null) void openRepository({ path: start, opener: null });
  }, [shown]);

  // Reaching an edit stop fills the box with the message of the commit it amends; leaving it (HEAD moved, the rebase went
  // on or ended) puts back what the user was writing before, so that message never goes to another commit.
  useEffect(() => {
    if (amendKeyRef.current === amendKey) return;
    if (amendKeyRef.current === null) draftBeforeAmendRef.current = repository && commitMessage === amendMessage(repository.commit) ? "" : commitMessage;
    amendKeyRef.current = amendKey;
    clearPersistTimer();
    setCommitError(null);
    if (amendKey && repository) setCommitMessage(amendMessage(repository.commit));
    else if (draftBeforeAmendRef.current) changeCommitMessage(draftBeforeAmendRef.current);
    else setCommitMessage(""); // not saved: that would delete a draft the user never saw here
  }, [amendKey]);

  // A file that leaves its list leaves the selection too: it must not come back selected. Once none is left, the file of
  // the open diff is selected, in the list it is now shown from.
  useEffect(() => {
    setFileSelection((current) => {
      if (!current || !repository) return null;
      const listed = new Set(repository.status[current.group].map((entry) => fileKey(entry.path_bytes)));
      const keys = [...current.keys].filter((key) => listed.has(key));
      const shown = selectedDiffRef.current;
      return keys.length || !shown
        ? { ...current, keys: new Set(keys) }
        : { group: shown.group, keys: new Set([fileKey(shown.pathBytes)]) };
    });
  }, [repository?.status]);

  // Choices and edits made on a conflict never apply to another step or repository, even for the same path.
  useEffect(() => conflictDraftsRef.current.clear(), [repository?.path, operationKey(operation)]);

  useEffect(() => {
    if (!repository || !shown) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) void refreshStatusAndDiff(setStatusError);
    }).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [repository?.path, shown]);

  // Issue #66: what an editor or a terminal changes shows without coming back to the window. The watch starts again when the
  // index is shown as locked: it only tells the end of a lock that was there when it started.
  useEffect(() => {
    if (!repository) return;
    let active = true;
    const refresh = createAutoRefresh({
      refresh: () => refreshStatusAndDiff(),
      blocked: () => !shownRef.current || readingRef.current > 0 || busy(),
      // Nothing is covered while the history and the lists are still to be read again.
      seen: () => {
        const shown = repositoryRef.current;
        return !shown || outdated(shown, shown.status) ? 0 : shown.status.seen;
      },
    });
    const unwatched = (reason: string) => {
      if (active) setActivity(`${reason}. Changes made elsewhere show when you come back to this window`);
    };
    const onChange = new Channel<number | null>((change) => {
      if (change === null) unwatched("This repository can no longer be watched");
      else refresh.changed(change);
    });
    invoke("watch_repository", { path: repository.path, onChange })
      .catch((error) => unwatched(`This repository cannot be watched (${String(error).replace(/\.$/, "")})`));
    return () => {
      active = false;
      refresh.stop();
    };
  }, [repository?.path, repository?.status.operation.index_locked]);

  // A clone error takes the focus: that announces it (a live region as well would read it twice), and a held Enter
  // cannot resubmit the form from there.
  useEffect(() => {
    if (cloneError) document.getElementById("clone-error")?.focus();
  }, [cloneError]);

  // An action that disables or removes the focused control drops the focus to <body>. Once nothing is busy, move it
  // where that action asked (the message box if that control is gone), unless the user has moved it meanwhile.
  useEffect(() => {
    const target = focusTargetRef.current;
    // A diff reloading after an action has not rendered the controls the target may name yet.
    if (!target || !shown || opening || committing || changingStatus || cloning || diffLoading) return;
    focusTargetRef.current = null;
    // A control disabled or hidden in this very render still holds the focus until Chromium's next frame: it counts as lost.
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches(":disabled") && active.checkVisibility()) return;
    // During an operation there may be no message box: its banner is the next place to act, once no conflict is left. Beside a
    // commit there is none.
    [target(), ...["#commit-message", "#operation-continue", "#operation-resolve", ".conflicted-files li:not(.conflict-resolved) button",
      ".operation-banner button:not(:disabled)", ".commit-list .commit-selected button"].map((place) => document.querySelector<HTMLElement>(place))]
      .find((element) => element?.isConnected && !element.matches(":disabled") && element.checkVisibility())
      ?.focus();
  });

  // Handled on the document so they work wherever the focus is, <body> included. Only refs and setters are used, so
  // the functions captured by the first render stay valid.
  useEffect(() => {
    if (!shown) return;
    function handleKey(event: globalThis.KeyboardEvent) {
      const dialog = document.querySelector("dialog[open]");
      if (event.key === "Escape" && dialog) {
        // Prevented here, Escape never closes the dialog natively: React state alone decides. It presses the dialog's
        // Cancel button, which a dialog disables or unmarks while Escape must not act (a commit or a clone running).
        event.preventDefault();
        dialog.querySelector<HTMLButtonElement>("button[data-cancel]:not(:disabled)")?.click();
      } else if (event.key === "Escape") {
        // Closes the search, the open diff, the blame or the history of a file, else the commit details: their Back or Close
        // button, the first one shown in the document, does it.
        const back = [...document.querySelectorAll<HTMLElement>("#history-search-close, #diff-back, #blame-close, #file-history-close, #commit-back")]
          .find((button) => button.checkVisibility());
        if (!back) return setFileSelection(null);
        event.preventDefault();
        back.click();
      } else if (event.key === "F6" && !dialog) {
        // F6 / Shift+F6 move between the operation banner and the reference, history (or diff) and status panes, as in
        // Windows applications.
        const panes = [...document.querySelectorAll<HTMLElement>(".operation-banner, .conflicted-files, .reference-sidebar, .history-panel, .status-column")];
        if (!panes.length) return;
        event.preventDefault();
        const step = event.shiftKey ? -1 : 1;
        const current = panes.findIndex((pane) => pane.contains(document.activeElement));
        const start = current < 0 ? (event.shiftKey ? 0 : panes.length - 1) : current;
        for (let offset = 1; offset <= panes.length; offset++) {
          const pane = panes[(start + step * offset + panes.length * offset) % panes.length];
          const target = [...pane.querySelectorAll<HTMLElement>(".reference-item-selected, #commit-message:enabled"), ...pane.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)")]
            .find((element) => element.checkVisibility());
          if (target) return target.focus(); // skip a pane with nothing to focus (no references yet)
        }
      } else if (event.key.toLowerCase() === "f" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && !dialog) {
        // Where the history shows; elsewhere the WebView searches in the page.
        const search = [...document.querySelectorAll<HTMLElement>("#history-search, #history-search-open")].find((element) => element.checkVisibility());
        if (!search) return;
        event.preventDefault();
        if (search instanceof HTMLInputElement) {
          search.focus();
          search.select();
        } else search.click();
      } else if (!dialog && !event.repeat) {
        const shortcut = shortcutOf(event);
        if (shortcut === "open") document.getElementById("open-repository")?.click();
        else if (shortcut && shortcut !== "settings") {
          const { blocked, run } = commandsRef.current![shortcut];
          if (!blocked) run(document.activeElement as HTMLElement);
        }
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [shown]);

  // Closes a dialog and gives the focus back to the control that opened it.
  function closeDialog(close: (prompt: null) => void, openerRef: { current: HTMLElement | null }) {
    close(null);
    const opener = openerRef.current;
    focusTargetRef.current = () => opener;
  }

  // A page still loading belongs to the history being replaced, and an earlier page failure no longer applies.
  function resetHistoryPaging() {
    historyRequestRef.current++;
    loadingMoreRef.current = false;
    loadMoreFailedRef.current = false;
    setLoadingMore(false);
    setSought(null);
  }

  function openClonePrompt() {
    cloneOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCloneError(null);
    setClonePrompt({ source: "", parent: settings.clone_default_directory, folder: "", submodules: true });
  }

  async function openTerminal(path: string) {
    setError(null);
    try {
      await invoke("open_terminal", { path });
      setActivity("Opened a terminal");
    } catch (error) {
      setError(String(error));
    }
  }

  async function chooseCloneParent() {
    try {
      const parent = await open({ directory: true, multiple: false });
      if (typeof parent === "string") setClonePrompt((current) => current && { ...current, parent });
    } catch (error) {
      setCloneError(String(error));
    }
  }

  async function cloneRepository() {
    if (!clonePrompt || cloningRef.current) return;
    const source = clonePrompt.source.trim();
    const destination = cloneDestination(clonePrompt.parent, clonePrompt.folder);
    if (!source || !destination) {
      setCloneError(!source ? "Enter a repository URL or path." : !clonePrompt.parent.trim()
        ? "Choose the folder to clone into." : "Enter a single folder name.");
      return;
    }
    cloningRef.current = true;
    setCloning(true);
    setCloneError(null);
    // The inputs are disabled while cloning: the focus waits on the progress message (a held Enter must not reach
    // Cancel), Tab leads to Cancel, and an error takes the focus (see the clone error effect).
    document.getElementById("clone-progress")?.focus();
    focusTargetRef.current = () => document.getElementById("clone-source");
    try {
      await invoke("clone_repository", { source, destination });
    } catch (error) {
      setCloneError(String(error));
      return;
    } finally {
      cloningRef.current = false;
      setCloning(false);
    }
    setClonePrompt(null);
    // The clone is kept even if opening it fails; that error shows like any other open error. It is also kept if one of its
    // submodules fails: they come once it is open.
    if (await openRepository({ path: destination, opener: cloneOpenerRef.current })) setBringSubmodules(clonePrompt.submodules);
  }

  /** Opens the repository at `path`, or the one of the folder that the user chooses, made first for `create`. Tells whether it
   * is open now. */
  async function openRepository({ path, create = false, opener = document.activeElement instanceof HTMLElement ? document.activeElement : null }: {
    path?: string;
    create?: boolean;
    opener?: HTMLElement | null;
  } = {}) {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    focusTargetRef.current = () => opener; // on success the repository title takes the focus instead
    try {
      const chosen = path ?? await open({ directory: true, multiple: false });
      if (!chosen || Array.isArray(chosen)) return;
      // The start of a tab goes without saying: the window may have something to say then.
      if (!starting) setActivity(`Opening ${chosen}…`);
      if (create) await invoke("init_repository", { path: chosen });
      const opened = await invoke<RepositorySummary>("open_repository", { path: chosen });
      if (!tabs.hold(id, opened.path)) return;
      if (!starting) setActivity(`Opened ${opened.name} on ${opened.branch}`);
      // During an operation the draft on disk is a message Git wrote for one of its commits, not the user's.
      const mode = composer(opened.status.operation, []).mode;
      setCommitMessage(mode === "commit" ? opened.commit.draft : mode === "amend" ? amendMessage(opened.commit) : "");
      amendKeyRef.current = mode === "amend" ? JSON.stringify([opened.path, opened.history_head]) : null;
      setRepository(opened);
      readStatusRef.current = opened.status;
      branchGuard.setRepository(opened.path);
      operationGuard.setRepository(opened.path);
      remoteGuard.setRepository(opened.path);
      void loadBranches(opened.path);
      void loadRemotes(opened.path);
      setRecentRepositories((current) => [opened.path, ...current.filter((recent) => recent !== opened.path)]);
      return true;
    } catch (error) {
      setError(String(error));
      if (!starting) setActivity("");
    } finally {
      openingRef.current = false;
      setOpening(false);
      setStarting(false);
    }
  }

  function removeRecentRepository(path: string, index: number) {
    setRecentRepositories((current) => current.filter((recent) => recent !== path));
    focusTargetRef.current = () =>
      recentRepositoryRefs.current[index] ?? recentRepositoryRefs.current[index - 1]
      ?? document.getElementById("recent-filter") ?? document.getElementById("open-repository");
  }

  function clearPersistTimer() {
    if (commitPersistTimerRef.current !== null) window.clearTimeout(commitPersistTimerRef.current);
    commitPersistTimerRef.current = null;
  }

  function changeAmend(amend: boolean) {
    setIsAmend(amend);
    if (amend && repository && !commitMessage) setCommitMessage(amendMessage(repository.commit)); // nothing typed: not saved
  }

  // The commit an amend rewrites: its message is saved for that commit, never as the draft of a new one.
  const amendOf = amending ? repository?.history_head ?? null : null;

  function changeCommitMessage(message: string) {
    setCommitMessage(message);
    setCommitError(null);
    const targetPath = repository?.path;
    if (!targetPath) return;
    clearPersistTimer();
    commitPersistTimerRef.current = window.setTimeout(() => {
      commitPersistTimerRef.current = null;
      void invoke("persist_commit_message", { path: targetPath, message, amendOf }).catch((error) => {
        setCommitError(String(error));
      });
    }, 1000);
  }


  // Git refuses a commit while unmerged entries remain (conflicts without an operation). HEAD moved in a terminal: not
  // before the page shows the branch and commit it moved to.
  const canCommit = commitMessage.length > 0 && !!repository && !repository.status.operation.conflicts.length
    && !headMoved(repository, repository.status.head)
    && (amending || (compose.mode === "commit" && !!repository.status.staged.length));

  async function commitChanges(identity?: { name: string; email: string }, persistIdentity = false) {
    if (!repository || committingRef.current || changingStatusRef.current) return;
    if (!canCommit) return;
    if (amending && !repository.history_head) return;
    if (!identity && !hasIdentity(repository.commit)) {
      identityOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setIdentityError(null);
      setIdentityPrompt({
        name: repository.commit.local_identity.name ?? repository.commit.global_identity.name ?? "",
        email: repository.commit.local_identity.email ?? repository.commit.global_identity.email ?? "",
        save: false,
      });
      return;
    }

    committingRef.current = true;
    setCommitting(true);
    setCommitError(null);
    setIdentityError(null);
    setActivity(amending ? "Amending the last commit…" : "Committing…");
    focusTargetRef.current = () => document.getElementById("commit-message"); // disabled while committing
    const targetPath = repository.path;
    statusRefreshRef.current++; // a status read that started before the commit would show the old index
    clearPersistTimer();
    let failed = false;
    try {
      await invoke("persist_commit_message", { path: targetPath, message: commitMessage, amendOf });
      const updated = await invoke<RepositorySummary>("commit_repository", {
        path: targetPath,
        message: commitMessage,
        amend: amending,
        identity: identity ?? null,
        persistIdentity,
        // Refused if a terminal moved HEAD, or started, ended or changed an operation since.
        head: repository.status.head,
        operation: repository.status.operation,
      });
      // Opening another repository is blocked while committing; still never let a late result replace the visible one.
      if (repositoryPathRef.current !== targetPath) return;
      showSummary(updated);
      setActivity(`${amending ? "Amended" : "Committed"} ${updated.history_head?.slice(0, 7) ?? ""} on ${updated.branch}`);
      setCommitMessage(updated.commit.draft);
      setIdentityPrompt(null);
      void loadBranches(targetPath); // the branch moved: its ahead/behind did too
    } catch (error) {
      failed = true;
      const message = String(error);
      setCommitError(message);
      setActivity("");
      if (identity) {
        setIdentityError(message); // the dialog hides the composer where the error is otherwise shown
        document.getElementById("author-name")?.focus(); // Continue is about to be disabled; keep the focus in the dialog
      }
    } finally {
      committingRef.current = false;
      setCommitting(false);
    }
    // HEAD may have moved, or a hook changed files before it refused: show what is there now.
    if (failed) void refreshStatusAndDiff(setStatusError);
  }

  // Shows a summary read after a commit or a branch action, keeping what the user was doing: the commit draft, the
  // history filter while its reference still exists, and the open diff, which follows its file. `quiet`: nobody asked for
  // it; the errors stay, and the open diff only changes if it is another one.
  function showSummary(updated: RepositorySummary, headMayHaveMoved = true, quiet = false) {
    const shown = repositoryRef.current;
    const read = readStatusRef.current;
    const newStep = !!read && operationKey(read.operation) !== operationKey(updated.status.operation);
    const moved = shown?.path === updated.path && (headMoved(shown, updated.status.head) || newStep);
    setRepository(updated);
    readStatusRef.current = updated.status;
    if (read?.remotes !== updated.status.remotes) void loadRemotes(updated.path);
    // An amend targets the HEAD commit it was ticked on: a branch action or a terminal may have moved HEAD to another one.
    if (headMayHaveMoved || moved) {
      setIsAmend(false);
      // The message Amend copied from that commit goes with it; anything the user typed stays. An edit stop fills its own.
      if (composer(updated.status.operation, []).mode !== "amend") {
        setCommitMessage((message) => shown && message === amendMessage(shown.commit) ? "" : message);
      }
    }
    // The author was asked for a commit or an amend on the former HEAD or operation: Continue would now make another one.
    if (moved && document.getElementById("author-name")) {
      setIdentityPrompt(null);
      focusTargetRef.current ??= () => document.getElementById("commit-message");
    }
    // The history and status were replaced: earlier errors no longer apply either.
    resetHistoryPaging();
    if (!quiet) {
      setError(null);
      setStatusError(updated.autostash_kept
        ? `Your local changes could not be put back as they were: they stay in the stash.${updated.status.operation.conflicts.length ? " Resolve and stage the conflicts." : ""}`
        : null);
    }
    setHistoryFilter((filter) => updated.history_refs.references.some((reference) => referenceKey(reference) === filter) ? filter : "");
    // A stash deleted since is no commit of the history either.
    const listed = (summary: RepositorySummary | null, id: string | null) => summary?.history_refs.stashes.some((stash) => stash.id === id);
    setHistoryTargetCommit((id) => listed(shown, id) && !listed(updated, id) ? null : id);
    const selection = selectedDiffRef.current;
    // A conflict of another step is read in full, with its blocks.
    if (quiet && !(newStep && fileDiffRef.current?.kind === "conflict")) refreshOpenDiff(updated.status);
    else if (selection) {
      const entry = updated.status[selection.group].find((candidate) => samePathBytes(candidate.path_bytes, selection.pathBytes));
      if (entry) void viewFileDiff(entry, selection.group);
      else closeFileDiff();
    }
  }

  // GM-111: opens a Continue, Skip or Abort confirmation. It only reads: the preparation it shows is the only thing that can be
  // confirmed, once.
  function openOperationDialog(action: Action, opener: HTMLElement | null) {
    clearPersistTimer(); // a draft saved now could change the operation's message under the preview
    operationOpenerRef.current = opener;
    void readOperationPrompt(newOperationPrompt(action));
  }

  async function readOperationPrompt(prompt: OperationPrompt) {
    if (!repository) return;
    const path = repository.path;
    const current = operationGuard.begin(path, true);
    setOperationPrompt(prompt);
    // Only while this very read is the dialog's, as for the branches.
    const update = (next: OperationPrompt) => {
      if (current()) setOperationPrompt((shown) => shown === prompt ? next : shown);
    };
    // An identity set in a terminal since the repository was read: the commit metadata comes with a full read only.
    if (prompt.action === "continue" && !hasIdentity(repository.commit)) void reloadRepository(path);
    try {
      const preparation = await prepareOperation(invoke as Invoke, path, prompt.action);
      update(prepared(prompt, preparation));
      // The preview is newer than the page: the banner behind it follows.
      if (current() && repositoryRef.current && !matchesStatus(preparation, repositoryRef.current.status)) void refreshStatusAndDiff(setStatusError);
    } catch (error) {
      update({ ...prompt, error: String(error) });
    }
  }

  // Runs the confirmed action once. Whatever its outcome, the repository and the branches are read again and the outcome
  // is shown apart from the errors a refresh clears. Only a refusal (nothing ran) keeps the dialog, without its
  // preparation.
  async function confirmOperation() {
    const prompt = operationPrompt;
    if (!repository || !prompt || !confirmable(prompt)
      || changingStatusRef.current || committingRef.current || openingRef.current || fetchingRef.current) return;
    const path = repository.path;
    const command = prompt.preparation?.command ?? null;
    const current = operationGuard.begin(path);
    const latestList = branchGuard.begin(path, true);
    changingStatusRef.current = true;
    setChangingStatus(true);
    statusRefreshRef.current++; // a status read begun before the action would show the old state
    clearPersistTimer();
    setOperationResult(null);
    setOperationPrompt({ ...prompt, running: true });
    setActivity(`Running ${command}…`);
    document.getElementById("operation-progress")?.focus(); // every control of the dialog is about to be disabled
    const run = await runOperation<RepositorySummary>(invoke as Invoke, path, prompt);
    changingStatusRef.current = false;
    setChangingStatus(false);
    if (!current()) return;
    if (run.summary) showSummary(run.summary);
    else setError(`Could not read the repository again: ${run.reloadError}. Open it again to see its state.`);
    if (latestList()) {
      if (run.branches) setBranches(run.branches);
      setBranchesError(run.branchesError);
    }
    if (run.outcome?.kind === "refused") {
      setActivity("");
      setOperationPrompt({ ...prompt, preparation: null, acknowledged: false, error: refusalText(run.outcome.refusal) });
      document.getElementById("operation-progress")?.blur(); // it held the focus while Git ran
      focusTargetRef.current = () => document.getElementById("operation-cancel");
      return;
    }
    // The identity as read before the action: a reload does not set one.
    const view = run.outcome ? outcomeView(run.outcome, { noIdentity: !hasIdentity(repository.commit) }) : lostResultView(command, run.error ?? "");
    setOperationPrompt(null);
    setOperationResult(view);
    setActivity(view.title);
    focusTargetRef.current = () => document.getElementById("operation-result-title");
  }

  function openConflict(conflict: Pick<Conflict, "path" | "path_bytes">) {
    // Given up so that the resolver takes the focus once it is loaded: the banner is far from it in the tab order.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    selectCommit(null);
    focusTargetRef.current = () => document.getElementById("conflict-blocks-title") ?? document.getElementById("diff-back");
    void viewFileDiff(conflict, "unstaged");
  }

  // The sidebar's branch list; the last read wins, and none applies to another repository.
  async function loadBranches(path: string) {
    const current = branchGuard.begin(path, true);
    try {
      const list = await invoke<Branches>("list_branches", { path });
      if (!current()) return;
      setBranches(list);
      setBranchesError(null);
    } catch (error) {
      if (current()) setBranchesError(String(error));
    }
  }

  // Opens a confirmation and reads the branches again for it: the dialog shows, and sends back, that read only.
  function openBranchDialog(action: BranchAction, branch: Branch | null, opener: HTMLElement | null, commit?: BranchPrompt["commit"], rebase = settings.pull_with_rebase) {
    branchOpenerRef.current = opener;
    void readBranchPrompt({
      action,
      refname: branch?.refname ?? null,
      shownId: branch?.id ?? null,
      commit,
      snapshot: null,
      readError: null,
      error: null,
      name: action === "rename" && branch ? branch.name : action === "track" && branch ? trackingName(branch) : "",
      target: "",
      fastForward: settings.fast_forward_merge,
      rebase,
      autostash: settings.auto_stash_on_merge,
      reset: "mixed",
      kept: [],
      steps: [],
    });
  }

  async function readBranchPrompt(prompt: BranchPrompt) {
    if (!repository) return;
    const path = repository.path;
    const current = branchGuard.begin(path);
    setBranchPrompt(prompt);
    // Only while this very read is the dialog's: a dialog closed, reopened or reloaded meanwhile is left alone.
    const update = (change: Partial<BranchPrompt>) => {
      if (current()) setBranchPrompt((shown) => shown === prompt ? { ...prompt, ...change } : shown);
    };
    try {
      const snapshot = await readSnapshot(invoke as Invoke, path, prompt);
      update({
        snapshot,
        target: prompt.target || (snapshot.branch && prompt.action === "upstream" ? defaultUpstream(snapshot.branches, snapshot.branch) : ""),
        steps: planned(snapshot.steps ?? [], prompt.steps),
      });
    } catch (error) {
      update({ readError: String(error) });
    }
  }

  // Runs the confirmed action once, with the snapshot the dialog showed. Success or error, the repository and the
  // branches are read again (an error may follow a change that partly happened); an error keeps the dialog open
  // with a Reload, never a retry.
  async function confirmBranchAction() {
    const prompt = branchPrompt;
    if (!repository || !prompt?.snapshot || changingStatusRef.current || committingRef.current || openingRef.current) return;
    let mutation;
    try {
      mutation = branchMutation(prompt.action, prompt.snapshot, prompt);
    } catch (error) {
      setBranchPrompt({ ...prompt, error: String(error) });
      return;
    }
    const path = repository.path;
    const current = branchGuard.begin(path);
    const latestList = branchGuard.begin(path, true);
    changingStatusRef.current = true;
    setChangingStatus(true);
    statusRefreshRef.current++; // a status read begun before the action would show the old status
    setActivity(mutation.running);
    focusTargetRef.current = () => document.getElementById("branch-reload") ?? document.getElementById("branch-cancel");
    branchNetworkRef.current = mutation.args.operationId ?? null;
    const result = await runBranchMutation<RepositorySummary>(invoke as Invoke, path, mutation);
    branchNetworkRef.current = null;
    changingStatusRef.current = false;
    setChangingStatus(false);
    if (!current()) return;
    const renamed = prompt.action === "rename" && prompt.snapshot.branch;
    if (renamed && !result.error) setHistoryFilter((filter) => filter === `local:${renamed.name}` ? `local:${prompt.name}` : filter);
    if (result.summary) showSummary(result.summary);
    else setError(`Could not read the repository again: ${result.reloadError}. Open it again to see its state.`);
    if (latestList()) {
      if (result.branches) setBranches(result.branches);
      setBranchesError(result.branchesError);
    }
    if (result.error) {
      setActivity("");
      setBranchPrompt({ ...prompt, snapshot: null, error: result.error });
      return;
    }
    setOperationResult(null); // that of an operation finished before
    setActivity(mutation.done);
    const way = startedBy(prompt.action, prompt);
    if ((way === "merge" || way === "rebase" || way === "cherry-pick" || way === "revert") && result.summary) {
      const { status, history_head } = result.summary;
      const { head } = prompt.snapshot.branches;
      if (status.operation.kind === way.replace("-", "_")) {
        selectCommit(null); // the conflicts take its place
        const editing = status.operation.kind === "rebase" && status.operation.stop === "edit";
        setActivity(`The ${prompt.action === "pull" ? "pull" : way} stopped ${editing ? "to edit a commit: amend it if needed" : "on conflicts: resolve them"}, then continue or abort it`);
      } else if (head.state !== "unborn" && history_head === head.id) {
        setActivity(prompt.action === "interactive-rebase" ? "Nothing to rebase: the commits are the same" : `Nothing to ${prompt.action}: ${way === "revert" ? "its changes are no longer there" : prompt.commit ? "its changes are already there" : "every commit is already there"}`);
      }
    }
    setBranchPrompt(null);
    const opener = branchOpenerRef.current;
    focusTargetRef.current = () => [opener, document.querySelector<HTMLElement>(".reference-item-selected"), document.querySelector<HTMLElement>(".reference-item")]
      .find((element) => element?.isConnected && !element.matches(":disabled"));
  }

  // They go on until Rust answers: a cancel that comes too late changes nothing.
  function cancelBranchAction() {
    if (!branchNetworkRef.current) return closeDialog(setBranchPrompt, branchOpenerRef);
    setActivity(branchPrompt?.action === "pull" ? "Cancelling the pull, unless its fetch is already over…" : "Cancelling, unless it is already deleted…");
    void invoke("cancel_fetch", { operationId: branchNetworkRef.current });
  }

  // Runs a confirmed action once, like a branch action: success or error, the repository (HEAD, history, status) and the
  // branches are read again; the history filter, draft and open diff stay when they still apply.
  async function runMutation(mutation: Mutation, headMayHaveMoved = true): Promise<{ error: string | null; summary: RepositorySummary | null }> {
    if (!repository || changingStatusRef.current || committingRef.current || openingRef.current) {
      return { error: "Another action is running. Nothing was changed.", summary: null };
    }
    const path = repository.path;
    const current = branchGuard.begin(path);
    const latestList = branchGuard.begin(path, true);
    changingStatusRef.current = true;
    setChangingStatus(true);
    statusRefreshRef.current++; // a status read begun before the action would show the old status
    setActivity(mutation.running);
    const result = await runBranchMutation<RepositorySummary>(invoke as Invoke, path, mutation);
    changingStatusRef.current = false;
    setChangingStatus(false);
    if (!current()) return result;
    if (result.summary) showSummary(result.summary, headMayHaveMoved);
    else setError(`Could not read the repository again: ${result.reloadError}. Open it again to see its state.`);
    if (latestList()) {
      if (result.branches) setBranches(result.branches);
      setBranchesError(result.branchesError);
    }
    setActivity(result.error ? "" : mutation.done);
    return result;
  }

  // GM-103: a confirmed detached tag checkout.
  async function checkoutTag(preparation: CheckoutPreparation) {
    return (await runMutation({
      command: "checkout_tag_confirmed",
      args: { preparation, confirmation: { token: preparation.token } },
      running: `Checking out tag ${preparation.name}…`,
      done: `HEAD is detached at tag ${preparation.name} (${preparation.commit_id})`,
    })).error;
  }

  // Issue #56: stashes every local change, or applies, pops or deletes `stash`; the local changes then take its place.
  async function changeStash(action: StashAction, opener: HTMLElement | null, stash?: Stash, message = "") {
    const [running, done] = STASH_WORDS[action];
    focusTargetRef.current = () => opener;
    const { error, summary } = await runMutation({
      command: "change_stash",
      args: { action: { [action]: stash ? { id: stash.id } : { message } } },
      running,
      done,
    }, false);
    if (error) return setError(error);
    if (stash) selectCommit(null);
    // A stash can be deleted during an operation, which may have conflicts of its own.
    if (action !== "drop" && summary?.status.operation.conflicts.length) {
      setActivity("");
      setStatusError("The stash conflicts with the current files: resolve and stage them. The stash stays in the list.");
    }
  }

  // GM-94: the sidebar's remote list; the last read wins, and none applies to another repository.
  async function loadRemotes(path: string) {
    const current = remoteGuard.begin(path, true);
    try {
      const list = await invoke<Remotes>("list_remotes", { path });
      if (!current()) return;
      setRemotes(list);
      setRemotesError(null);
    } catch (error) {
      if (current()) setRemotesError(String(error));
    }
  }

  // Whether the user, or something they asked for, is in the middle of something: a change nobody asked for waits.
  function busy() {
    return changingStatusRef.current || committingRef.current || openingRef.current || fetchingRef.current
      || loadingMoreRef.current || !!soughtRef.current || held() || !!document.querySelector("dialog[open]");
  }

  // Whether the history and the lists shown are no longer those of `status`: a terminal moved HEAD, changed a branch, a tag,
  // a stash or a remote, or started, moved or ended an operation.
  function outdated(shown: RepositorySummary, status: RepositoryStatus) {
    const read = readStatusRef.current;
    return headMoved(shown, status.head) || !read || operationKey(read.operation) !== operationKey(status.operation) || read.refs !== status.refs;
  }

  // Shows what was read again without an action of the user: the rows in sight and the focus stay where they are.
  function showInPlace(show: () => void) {
    if (!shownRef.current) return show();
    focusTargetRef.current ??= nextFocus();
    keepInPlace(() => flushSync(show));
  }

  // Reads the repository again after a fetch or a remote removal (remote-tracking refs changed) or a change made in a
  // terminal, keeping the draft, filter, diff, and amend unless HEAD may have moved. Skipped while another action runs: that
  // action reads it again itself. False when it is not shown (see `refreshStatusAndDiff`, also for `quiet`).
  async function reloadRepository(path: string, headMayHaveMoved = false, quiet = false) {
    if (changingStatusRef.current || committingRef.current || openingRef.current) return false;
    const refreshId = ++statusRefreshRef.current;
    const current = () => refreshId === statusRefreshRef.current && repositoryPathRef.current === path;
    readingRef.current++;
    try {
      let updated = await invoke<RepositorySummary>("read_repository", { path });
      // As far back as the history shown: the reader keeps their place in it. What fails is left to "Load older commits".
      const listed = repositoryRef.current?.next_skip ?? 0;
      while (current() && updated.has_more_commits && updated.next_skip < listed) {
        const page = await readNextPage(updated, listed - 1).catch(() => null);
        if (!page) break;
        updated = withPage(updated, page);
      }
      if (!current() || (quiet && busy())) return false;
      showInPlace(() => showSummary(updated, headMayHaveMoved, quiet));
      return true;
    } catch (error) {
      if (current() && !quiet) setError(`Could not read the repository again: ${error}. Open it again to see its state.`);
      return false;
    } finally {
      readingRef.current--;
    }
  }

  function openRemoteDialog(action: RemoteAction, name: string | null, opener: HTMLElement | null) {
    remoteOpenerRef.current = opener;
    void readRemotePrompt({ action, target: name, snapshot: null, readError: null, error: null, name: "", url: "", pushUrl: "" });
  }

  // The dialog shows, and sends back, this read only; an edit starts from its redacted URLs.
  async function readRemotePrompt(prompt: RemotePrompt) {
    if (!repository) return;
    const path = repository.path;
    const current = remoteGuard.begin(path);
    setRemotePrompt(prompt);
    const update = (change: Partial<RemotePrompt>) => {
      if (current()) setRemotePrompt((shown) => shown === prompt ? { ...prompt, ...change } : shown);
    };
    try {
      const snapshot = await readRemoteSnapshot(invoke as Invoke, path, prompt.action, prompt.target);
      update({ snapshot, ...(snapshot.remote && prompt.action === "edit" ? editFields(snapshot.remote) : {}) });
    } catch (error) {
      update({ readError: String(error) });
    }
  }

  // Runs the confirmed add, edit or remove once, never retried. Success or error, the remotes are read again; after a
  // remove (refs and branch settings changed) the repository and branches too. An error keeps the dialog with Reload.
  async function confirmRemoteAction() {
    const prompt = remotePrompt;
    if (!repository || !prompt?.snapshot || changingStatusRef.current || committingRef.current || openingRef.current || fetchingRef.current) return;
    let mutation;
    try {
      mutation = remoteMutation(prompt.action, prompt.snapshot, prompt);
    } catch (error) {
      setRemotePrompt({ ...prompt, error: String(error) });
      return;
    }
    const path = repository.path;
    const current = remoteGuard.begin(path);
    changingStatusRef.current = true;
    setChangingStatus(true);
    setActivity(mutation.running);
    focusTargetRef.current = () => document.getElementById("remote-reload") ?? document.getElementById("remote-cancel");
    let error: string | null = null;
    let done: unknown = null;
    try {
      done = await invoke(mutation.command, { path, ...mutation.args });
    } catch (failure) {
      error = String(failure);
    }
    changingStatusRef.current = false;
    setChangingStatus(false);
    if (!current()) return;
    void loadRemotes(path);
    if (prompt.action === "remove") {
      void loadBranches(path);
      void reloadRepository(path);
    }
    if (error) {
      setActivity("");
      setRemotePrompt({ ...prompt, snapshot: null, error });
      return;
    }
    setActivity(typeof done === "string" ? done : mutation.done);
    setRemotePrompt(null);
    if (prompt.action === "add") setSelectedRemote(String(mutation.args.name));
    if (prompt.action === "remove") setSelectedRemote(null);
    const opener = remoteOpenerRef.current;
    focusTargetRef.current = () => [opener, remotesButton()]
      .find((element) => element?.isConnected && !element.matches(":disabled"));
  }

  function openFetchDialog(remote: string | null, opener: HTMLElement | null) {
    fetchOpenerRef.current = opener;
    void readFetchPrompt(newFetchPrompt(remote));
  }

  // Every opening starts with Prune off: it is never remembered.
  async function readFetchPrompt(prompt: FetchPrompt) {
    if (!repository) return;
    const path = repository.path;
    const current = remoteGuard.begin(path);
    setFetchPrompt(prompt);
    const update = (change: Partial<FetchPrompt>) => {
      if (current()) setFetchPrompt((shown) => shown === prompt ? { ...prompt, ...change } : shown);
    };
    try {
      const snapshot = await invoke<Remotes>("list_remotes", { path });
      if (prompt.remote !== null && !snapshot.remotes.some((remote) => remote.name === prompt.remote)) {
        update({ readError: `The remote '${prompt.remote}' no longer exists. Nothing was fetched.` });
      } else update({ snapshot });
    } catch (error) {
      update({ readError: String(error) });
    }
  }

  // As in the Kotlin application: fetches every remote with prune, then offers to delete the local branches whose remote
  // branch is gone, unless the user went on to something else or to another tab meanwhile.
  async function pruneBranches(opener: HTMLElement) {
    if (!repository) return;
    const snapshot = await invoke<Remotes>("list_remotes", { path: repository.path }).catch((error) => setRemotesError(String(error)));
    if (!snapshot || repositoryPathRef.current !== repository.path) return;
    const report = await startFetch({ ...newFetchPrompt(null), snapshot, prune: true });
    if (report?.remotes.some((remote) => remote.outcome === "fetched") && shownRef.current && !document.querySelector("dialog[open]")) {
      openBranchDialog("prune", null, opener);
    }
  }

  // Starts the confirmed fetch with the read the dialog showed. Progress shows in the sidebar, where it can be
  // followed and cancelled from any view; afterwards remotes, branches and history are read again, whatever the end.
  // Returns the report, unless another action still runs.
  async function startFetch(prompt: FetchPrompt | null) {
    if (!repository || !prompt?.snapshot || fetchingRef.current || changingStatusRef.current || committingRef.current) return;
    const path = repository.path;
    const run: FetchRun = {
      operationId: newOperationId(),
      path,
      remote: prompt.remote,
      prune: prompt.prune,
      cancelling: false,
      progress: null,
      report: null,
      error: null,
    };
    fetchingRef.current = true;
    setFetchRun(run);
    setFetchPrompt(null);
    setActivity(prompt.remote === null ? "Fetching every remote…" : `Fetching ${prompt.remote}…`);
    focusTargetRef.current = () => document.getElementById("fetch-cancel");
    const update = (change: (shown: FetchRun) => FetchRun | null) =>
      setFetchRun((shown) => shown?.operationId === run.operationId ? change(shown) : shown);
    let summary = "";
    let report: FetchReport | null = null;
    try {
      report = await runFetch(invoke as Invoke, listen as Listen, run, prompt.snapshot.token,
        (event) => update((shown) => applyProgress(shown, event)));
      update((shown) => ({ ...shown, report }));
      summary = fetchSummary(report).text;
    } catch (error) {
      update((shown) => ({ ...shown, error: String(error) }));
    } finally {
      fetchingRef.current = false;
    }
    // An action still running (staging, commit, branch action) keeps its status line and focus, and the refresh waits
    // for it: a branch list read now could replace the newer one it reads, and staging reads no history refs.
    if (changingStatusRef.current || committingRef.current || openingRef.current) {
      pendingFetchRefreshRef.current = path;
      return;
    }
    setActivity(summary);
    focusTargetRef.current = () => document.getElementById("fetch-summary") ?? document.getElementById("fetch-retry");
    refreshAfterFetch(path);
    return report;
  }

  // Pull, push and tag publication (GM-99/GM-103): the network slot blocks other writers, and the refs are read
  // again once the operation and any action it waited for are done.
  function syncNetwork(busy: boolean) {
    setSyncNetworkBusy(busy);
    changingStatusRef.current = busy;
    setChangingStatus(busy);
  }

  function syncFinished(path: string, message: string) {
    setActivity(message);
    pendingFetchRefreshRef.current = path;
    if (!changingStatusRef.current && !committingRef.current && !openingRef.current) {
      pendingFetchRefreshRef.current = null;
      refreshAfterFetch(path);
    }
  }

  function refreshAfterFetch(path: string) {
    void loadBranches(path);
    void reloadRepository(path);
  }

  // A fetch that ended, or a HEAD found moved, while another action ran: read everything again once that action is done,
  // whether it succeeded or not.
  useEffect(() => {
    if (opening || committing || changingStatus || !repository) return;
    const fetched = pendingFetchRefreshRef.current === repository.path;
    pendingFetchRefreshRef.current = null;
    if (fetched || headMoved(repository, repository.status.head)) refreshAfterFetch(repository.path);
  }, [opening, committing, changingStatus]);

  function cancelFetch() {
    const run = fetchRun;
    if (!run || !isRunning(run) || run.cancelling) return;
    setFetchRun({ ...run, cancelling: true });
    setActivity("Cancelling the fetch…");
    void invoke("cancel_fetch", { operationId: run.operationId }).catch(() => {
      // A cancel that cannot be sent leaves the fetch running: Cancel is offered again.
      setFetchRun((shown) => shown?.operationId === run.operationId ? { ...shown, cancelling: false } : shown);
    });
  }

  const filteredRecentRepositories = recentRepositories.filter((path) =>
    path.toLocaleLowerCase().includes(recentFilter.toLocaleLowerCase()),
  );

  // The listed branch behind a sidebar reference, by the same `kind:name` key (tags have none).
  const branchByKey = useMemo(() => new Map<string, Branch>([
    ...(branches?.local ?? []).map((branch) => [`local:${branch.name}`, branch] as const),
    ...(branches?.remote ?? []).map((branch) => [`remote:${branch.name}`, branch] as const),
  ]), [branches]);
  const branchBusy = opening || changingStatus || committing || syncNetworkBusy;

  const openSubmodule = (path: string) => tabs.open(`${repository?.path}/${path}`);
  /** For the diff of a submodule that is here: in an empty folder, Git would find this repository again. */
  const openSubmoduleButton = (path: string) => submodules.read?.list.some((submodule) => submodule.initialized && submodule.path === path) && (
    <button className="button button-secondary" type="button" title="Show it in another tab" onClick={() => openSubmodule(path)}>
      Open submodule
    </button>
  );

  const localReferences = useMemo(() => {
    const current = branches?.local.find((branch) => branch.current)?.name;
    return (repository?.history_refs.references ?? []).filter(({ kind, name }) => kind === "local" && holds(name, refFilter))
      .sort((one, other) => Number(other.name === current) - Number(one.name === current) || byName.compare(one.name, other.name));
  }, [repository?.history_refs.references, branches, refFilter]);
  // Remote-tracking branches go under the remote whose refs Rust listed them in; the others (no remote listed yet,
  // leftovers of a removed remote) are shown after them.
  const remoteReferences = repository?.history_refs.references.filter((reference) => reference.kind === "remote") ?? [];
  const orphanReferences = remoteReferences.filter((reference) => holds(reference.name, refFilter)
    && !remotes?.remotes.some((remote) => ownsRef(remote, `refs/remotes/${reference.name}`)));
  const branchesOf = (remote: Remote) => remoteReferences
    .filter(({ name }) => ownsRef(remote, `refs/remotes/${name}`) && holds(name.slice(remote.name.length + 1), refFilter));

  // A sidebar reference: a click filters the history, the selected branch shows its details and actions.
  function referenceItem(reference: GitReference) {
    const key = referenceKey(reference);
    const branch = branchByKey.get(key);
    // A double click opens the switch (or create-from-remote) confirmation; a click only filters.
    const quickAction = branch && (branch.refname.startsWith("refs/remotes/") ? "track" : "checkout");
    return (
      <li key={key} onContextMenu={(event) => openMenu(event, reference.name, referenceMenu(reference))}>
        <button
          className={["reference-item", key === historyFilter && "reference-item-selected", branch?.current && "reference-item-current"].filter(Boolean).join(" ")}
          aria-pressed={key === historyFilter}
          onClick={() => setHistoryFilter(historyFilter === key ? "" : key)}
          onDoubleClick={(event) => {
            setHistoryFilter(key);
            if (branches && quickAction && !branchBusy && !actionBlocker(quickAction, branch, branches.head)) {
              openBranchDialog(quickAction, branch, event.currentTarget);
            }
          }}
        >
          <span className="reference-dot" aria-hidden="true" />
          <span className="reference-name">{reference.name}</span>
          {branch && branchBadges(branch).map((badge) => <span className="branch-badge" key={badge}>{badge}</span>)}
        </button>
        {key === historyFilter && branch && branches && (
          <BranchDetails
            branch={branch}
            head={branches.head}
            busy={branchBusy}
            fetching={fetching}
            onAction={(action, event) => openBranchDialog(action, branch, event.currentTarget)}
          />
        )}
      </li>
    );
  }

  /** For the row of a file: its blame, as it is on disk or in the commit `version`, and its history, with the one of the
   * commit `from`; without it when that is undefined. */
  function fileHistoryActions(file: Pick<StatusEntry, "path" | "path_bytes" | "submodule"> & { kind: string }, version: string | null, from: string | null | undefined) {
    const { path, path_bytes: pathBytes } = file;
    return {
      onBlame: file.kind === "removed" || file.submodule ? undefined : (opener: HTMLElement) => {
        blameOpenerRef.current = opener;
        setBlamed({ path, pathBytes, commitId: version, minimized: false });
      },
      onHistory: from === undefined ? undefined : (opener: HTMLElement) => {
        fileHistoryOpenerRef.current = opener;
        setFileHistory({ path, pathBytes, commitId: from });
      },
    };
  }
  /** Nothing for a new file, nor for a nested repository. */
  const localFileHistory = (entry: StatusEntry) => entry.kind === "added" || entry.path.endsWith("/") ? {} : fileHistoryActions(entry, null, null);
  // A stash is no part of the history of a file, and its new files have none.
  const commitFileHistory = (file: ChangedFile) =>
    fileHistoryActions(file, file.commit ?? historyTargetCommit, file.commit ? undefined : selectedStash ? null : historyTargetCommit);

  const branchReference = repository?.history_refs.references.find(
    (reference) => referenceKey(reference) === historyFilter,
  );
  const selectedHistoryCommit = repository?.commits.find((commit) => commit.id === historyTargetCommit) ?? null;
  const reachableCommits = useMemo(() => {
    if (!repository || !historyFilter || !branchReference) return null;
    return reachableCommitIds(repository.commits, branchReference.id);
  }, [repository?.commits, branchReference, historyFilter]);

  // When the commit is selected, when older commits bring its row, and when the history comes back after one of its diffs;
  // not when more commits load below it, which would pull the list back while the user scrolls.
  useEffect(() => {
    if (!historyTargetCommit) return;
    const row = document.getElementById(`history-commit-${historyTargetCommit}`);
    row?.scrollIntoView({ block: "nearest" });
  }, [historyTargetCommit, !!selectedHistoryCommit, commitFile]);

  // Issue #64: a result of the search is brought into view, a commit clicked in the blame is selected as well.
  const search = useHistorySearch(repository, branchReference, historyTargetCommit, (commit) => {
    loadMoreFailedRef.current = false;
    setSought(commit);
  });
  useEffect(() => {
    if (!sought || !repository || loadingMore || !shown) return;
    const row = document.getElementById(`history-commit-${sought.id}`);
    if (!row && sought.position === undefined) {
      return startReading<SearchResults>("search_history", { path: repository.path, historyRefs: repository.history_refs, text: sought.id, tip: null }, ({ results }) => {
        const found = results.find(({ id }) => id === sought.id);
        setSought(found ? { ...found, focus: sought.focus } : null);
        if (!found) setActivity(`Commit ${sought.id.slice(0, 7)} is not in the history shown`);
      }, (error) => {
        setSought(null);
        setError(error);
      });
    }
    if (!row && sought.position! >= MAX_LISTED_COMMITS) {
      // So many rows would slow the page down: the details of the commit are enough, as for one that is not in the history.
      showCommit(sought.id);
      setActivity(`Commit ${sought.id.slice(0, 7)} is too far back to be listed: here are its details`);
      if (sought.focus) focusTargetRef.current = () => document.getElementById("commit-back");
      return;
    }
    if (!row && sought.position! >= repository.next_skip && repository.has_more_commits && !loadMoreFailedRef.current) return void loadMoreCommits(sought.position);
    row?.scrollIntoView({ block: "center" });
    if (sought.focus) focusTargetRef.current = () => row?.querySelector("button");
    setSought(null);
  }, [sought, loadingMore, shown]);

  function showBlamedCommit(id: string) {
    // The commits that Git makes for a stash are not in the history: they lead to it.
    const commitId = stashes.find((stash) => stash.parents.slice(1).includes(id))?.id ?? id;
    showCommit(commitId);
    loadMoreFailedRef.current = false;
    setSought({ id: commitId, focus: true });
  }

  /** What opens next takes the place of the blame, which stays at hand, and of the history of a file. */
  function leaveFileViews() {
    setFileHistory(null);
    setBlamed((blamed) => blamed && { ...blamed, minimized: true });
  }

  const diffKeys = selectedKeys(lineSelection, fileDiff?.snapshot);
  const otherDiffGroup = (["staged", "unstaged"] as const).find((group) => selectedDiff && group !== selectedDiff.group
    && repository?.status[group].some((entry) => samePathBytes(entry.path_bytes, selectedDiff.pathBytes)));
  const shownEntry = selectedDiff && repository?.status[selectedDiff.group].find((entry) => samePathBytes(entry.path_bytes, selectedDiff.pathBytes));
  // Rust refuses it as well: the changes may be the operation's own. Conflicts alone, as a stash leaves them, do not block.
  const discardBlocked = operation.kind === "none" || operation.kind === "conflicts_only" ? undefined
    : `Finish or abort the ${operationName(operation)} before discarding changes`;

  // Issue #56: the selected commit when it is a stash, and why nothing can be stashed nor applied: Rust refuses it as well.
  const stashes = repository?.history_refs.stashes ?? [];
  const stashIds = new Set(stashes.map(({ id }) => id));
  const selectedStash = stashes.find(({ id }) => id === historyTargetCommit);
  const stashBlocked = !repository?.history_head ? "There is no commit yet"
    : !["none", "bisect", "conflicts_only"].includes(operation.kind) ? `Finish or abort the ${operationName(operation)} first`
    : operation.conflicts.length ? "Resolve and stage the conflicts first" : undefined;
  // Submodules and nested repositories stay as they are.
  const stashable = !!repository && (repository.status.truncated
    || [...repository.status.staged, ...repository.status.unstaged].some((entry) => isDiscardable("unstaged", entry)));

  const nothingToStash = stashBlocked ?? (stashable ? undefined : "There is nothing to stash");

  function openStashDialog(opener: HTMLElement, stash?: Stash) {
    stashOpenerRef.current = opener;
    setStashPrompt({ stash });
  }

  /** On a row, which gets the focus: it comes back there, and what is chosen goes on from there. */
  function openMenu(event: MouseEvent, label: string, groups: MenuGroups) {
    event.preventDefault();
    event.stopPropagation(); // the branches of a remote are in its row
    (event.target as Element).closest("li")?.querySelector("button")?.focus({ preventScroll: true });
    if (groups.flat().some(Boolean)) setMenu({ label, groups, x: event.clientX, y: event.clientY });
  }

  function openMenuUnder(button: HTMLElement, label: string, groups: MenuGroups) {
    const { left, bottom } = button.getBoundingClientRect();
    button.focus(); // a click does not do it on macOS
    setMenu({ label, groups, x: left, y: bottom + 2 });
  }

  /** `what`: how the status line calls it, when not by itself. */
  async function copy(text: string, what = `"${text}"`) {
    try {
      await navigator.clipboard.writeText(text);
      setActivity(`${what} copied to clipboard`);
    } catch (error) {
      setError(`Could not copy ${what}: ${error}`);
    }
  }

  function copyFilePaths(files: Array<Pick<StatusEntry, "path_bytes">>, absolute: boolean) {
    if (!repository) return;
    const names = files.map(({ path_bytes }) => new TextDecoder().decode(new Uint8Array(path_bytes))); // `path` is escaped, to be shown
    void copy(names.map((name) => absolute ? systemPath(repository.path, name) : name).join("\n"), names.length > 1 ? `${names.length} paths` : undefined);
  }

  const pathRuns = (file: Pick<StatusEntry, "path" | "path_bytes">) => ({
    onReveal: () => void revealInFileManager(file.path, file.path_bytes),
    onCopy: (absolute: boolean) => copyFilePaths([file], absolute),
  });

  /** On a folder or a file of the local changes, or on one of several files `selected`: it is then for all of them. */
  function localMenu(group: StatusGroup, row: Row<StatusEntry>, selected: StatusEntry[] | null): MenuGroups {
    const [action, verb] = group === "staged" ? ["unstage", "Unstage"] as const : ["stage", "Stage"] as const;
    const busy = changingStatus || committing;
    const discard = (label: string, files: StatusEntry[]) => {
      const entries = files.filter((entry) => isDiscardable(group, entry));
      return { label, danger: true, blocked: discardBlocked ?? (busy || !entries.length), run: () => askDiscard({ action: group, entries, all: false }) };
    };
    if (!("file" in row)) {
      const files = row.files.filter(isPlainChange);
      const label = [`${verb} changes in the directory`, row.shown < row.files.length && "hidden ones included",
        files.length < row.files.length && "not its conflicts nor its nested repositories"].filter(Boolean).join(", ");
      return [
        [
          { label, blocked: busy || !(files.length || repository?.status.truncated), run: () => void changeFiles(action, files, row) },
          { label: "Show in file explorer", run: () => void revealInFileManager(row.folder, folderBytes(row)) },
        ],
        [group === "unstaged" && discard("Discard changes…", row.files)],
      ];
    }
    if (selected) return [
      [
        { label: `${verb} ${selected.length} files`, blocked: busy, run: () => void changeFiles(action, selected) },
        discard(`Discard ${selected.length} files…`, selected),
      ],
      copyPaths(true, (absolute) => copyFilePaths(selected, absolute)),
    ];
    const entry = row.file;
    return fileMenu(entry, group, {
      busy,
      discardBlocked,
      onChange: () => void changeFiles(action, [entry]),
      onKeep: (side, opener) => void openFile(entry, group).then((diff) => diff && askKeepSide({ path: entry.path, pathBytes: entry.path_bytes }, diff, side, opener)),
      onDiscard: (action) => askDiscard({ action, entries: [entry], all: false }),
      ...localFileHistory(entry),
      ...pathRuns(entry),
    });
  }

  const actionsOfRemote = (remote: Remote) =>
    remoteActions(remote, fetching, (action, opener) => openRemoteDialog(action, remote.name, opener), (opener) => openFetchDialog(remote.name, opener));

  function remoteMenu(remote: Remote): MenuGroups {
    const [fetch, edit, remove] = actionsOfRemote(remote).map((action) => ({ ...action, blocked: action.blocked ?? branchBusy }));
    return [[edit, { ...remove, danger: true }], [fetch]];
  }

  const stashMenu = (stash: Stash): MenuGroups => [[
    { label: "Apply", blocked: stashBlocked ?? branchBusy, run: (opener) => void changeStash("apply", opener, stash) },
    { label: "Pop", blocked: stashBlocked ?? branchBusy, run: (opener) => void changeStash("pop", opener, stash) },
    { label: "Delete…", danger: true, blocked: branchBusy, run: (opener) => openStashDialog(opener, stash) },
  ]];

  /** Nothing until the branches or the tags are read. */
  function referenceMenu(reference: GitReference): MenuGroups {
    if (reference.kind === "tag") return tagsRef.current?.menu(reference.name) ?? [];
    const branch = branchByKey.get(referenceKey(reference));
    if (!branch || !branches) return [];
    const remote = remotes?.remotes.find((remote) => ownsRef(remote, branch.refname));
    // The name of a remote may hold a slash too.
    const name = remote ? branch.name.slice(remote.name.length + 1) : reference.kind === "remote" ? trackingName(branch) : branch.name;
    return branchMenu(branch, branches.head, {
      busy: branchBusy,
      fetching: fetching ? FETCH_RUNNING : undefined,
      onAction: (action, opener) => openBranchDialog(action, branch, opener),
      onPush: (opener) => syncRef.current?.push(opener, { mode: "normal", remote: remote?.name ?? "", destination: name }),
      onCopy: () => void copy(name),
    });
  }

  /** Of its row, and of its details, which have a button for some of it (`shown`). */
  function menuOfCommit(commit: Parameters<typeof commitMenu>[0], shown?: BranchAction[]): MenuGroups {
    if (!repository) return [];
    const { head, staged, unstaged } = repository.status;
    return commitMenu(commit, head, {
      busy: branchBusy,
      fetching: fetching ? FETCH_RUNNING : undefined,
      shown,
      onAmend: commit.id === repository.history_head && compose.mode === "commit" && !staged.length && !unstaged.length ? () => {
        // The repository is read again by itself, also while the menu is open.
        if (repositoryRef.current?.history_head !== commit.id) return setActivity("The branch has moved since: this is no longer its last commit");
        flushSync(() => {
          selectCommit(null);
          changeAmend(true);
        });
        document.getElementById("commit-message")?.focus();
      } : undefined,
      onAction: (action, opener) => openBranchDialog(action, null, opener, commit),
      onTag: (opener) => tagsRef.current?.create(commit.id, opener),
      onCopy: () => void copy(commit.id),
    });
  }

  /** The one of the branch or of the tag under the pointer, else that of the stash or of the commit of the row. */
  function openHistoryMenu(event: MouseEvent) {
    const row = (event.target as Element).closest("li");
    const commit = repository?.commits.find(({ id }) => row?.id === `history-commit-${id}`);
    if (!repository || !commit) return;
    // The button of a commit covers its whole row, the names of the branches too.
    const chip = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element.matches("[data-reference]"));
    const reference = commit.references.find((reference) => referenceKey(reference) === chip?.getAttribute("data-reference"));
    const stash = stashes.find(({ id }) => id === commit.id);
    if (reference) openMenu(event, reference.name, referenceMenu(reference));
    else if (stash) openMenu(event, stash.message, stashMenu(stash));
    else openMenu(event, commit.subject, menuOfCommit(commit));
  }

  async function refresh() {
    if (!repository) return;
    const { path } = repository, reading = "Reading the repository again…";
    setError(null);
    setActivity(reading);
    void loadRemotes(path);
    void loadBranches(path);
    const read = await reloadRepository(path);
    setActivity((shown) => read ? "Repository read again" : shown === reading ? "" : shown);
  }

  // Issue #73: what the toolbar, the shortcuts and the quick actions run, each with why it cannot be done now.
  const currentBranch = branches?.local.find((branch) => branch.current);
  const source = branches && pullSource(branches);
  const network = remotes && !remotes.remotes.length ? NO_REMOTE : fetching ? FETCH_RUNNING : branchBusy || !remotes;
  const pull = (rebase = settings.pull_with_rebase) => ({
    blocked: typeof network === "string" ? network : typeof source === "string" ? source : network || !source,
    run: (opener: HTMLElement) => openBranchDialog("pull", source as Branch, opener, undefined, rebase),
  });
  const push = (change?: Parameters<SyncHandle["push"]>[1], refusal?: string | false) => ({
    blocked: typeof network === "string" ? network : branches && !currentBranch ? "No branch is checked out." : network || !branches || refusal,
    run: (opener: HTMLElement) => syncRef.current?.push(opener, change),
  });
  const commands: Commands = {
    refresh: { blocked: branchBusy || fetching, run: () => void refresh() },
    fetch: { blocked: network, run: (opener) => openFetchDialog(null, opener) },
    pull: pull(),
    pullOther: pull(!settings.pull_with_rebase),
    push: push(),
    pushTags: push({ tags: true }),
    // Git has no lease on a branch that the remote does not have.
    forcePush: push({ mode: "force_with_lease" }, (!currentBranch?.upstream || currentBranch.upstream.gone) && "This branch has no upstream to overwrite: push it first"),
    prune: { blocked: network, run: (opener) => void pruneBranches(opener) },
    branch: { blocked: branches ? actionBlocker("create", null, branches.head) ?? branchBusy : true, run: (opener) => openBranchDialog("create", null, opener) },
    stash: { blocked: nothingToStash ?? branchBusy, run: (opener) => void changeStash("push", opener) },
    popStash: { blocked: stashBlocked ?? (stashes.length ? branchBusy : "There is no stash"), run: (opener) => void changeStash("pop", opener, stashes[0]) },
    terminal: { run: () => void openTerminal(repository?.path ?? "") },
  };
  commandsRef.current = commands;
  const quickActions: MenuItem[] = [
    { label: "Open repository in file manager", run: () => void openFolder() },
    { label: "Open repository in terminal", ...commands.terminal },
    { label: "Clone new repository", run: tabs.clone },
    { label: "Refresh repository data", ...commands.refresh },
    { label: "Signoff config", run: () => void openBarWindow("sign-off") },
  ];

  async function openFolder() {
    setError(null);
    try {
      await invoke("open_repository_folder", { path: repository?.path });
      setActivity("Opened the folder of the repository");
    } catch (error) {
      setError(String(error));
    }
  }

  const showIdentities = (identities: Partial<Identities>) =>
    setRepository((current) => current && { ...current, commit: { ...current.commit, ...identities } });

  /** With what Git has now, which a terminal may have changed. */
  async function openBarWindow(name: "author" | "sign-off") {
    const path = repository?.path;
    setError(null);
    try {
      if (name === "sign-off") return setBarWindow({ signOff: await invoke<SignOff>("read_sign_off", { path }) });
      const identities = await invoke<Identities>("read_identities", { path });
      showIdentities(identities);
      setBarWindow({ identities });
    } catch (error) {
      setError(String(error));
    }
  }

  async function saveIdentities(global: Identity, local: Identity) {
    const path = repository?.path;
    const show = (identities: Identities) => {
      showIdentities(identities);
      for (const page of tabs.pages.values()) page.identify(identities.global_identity);
    };
    show(await invoke<Identities>("save_identities", { path, global, local }).catch(async (error) => {
      show(await invoke<Identities>("read_identities", { path })); // one of them may be saved
      throw error;
    }));
    setActivity("Git identity saved");
  }

  async function saveSignOff(signOff: SignOff) {
    await invoke("save_sign_off", { path: repository?.path, signOff });
    setActivity(`Sign-off ${signOff.enabled ? "enabled" : "disabled"} for this repository`);
  }

  const readNextPage = ({ path, history_refs: historyRefs, next_skip: skip, graph_state: graphState }: RepositorySummary, until?: number) =>
    invoke<CommitPage>("load_more_commits", { path, historyRefs, skip, until, graphState });
  const withPage = (summary: RepositorySummary, page: CommitPage): RepositorySummary =>
    ({ ...summary, ...page, commits: [...summary.commits, ...page.commits] });

  /** A page, or all the commits down to the place `until`. */
  async function loadMoreCommits(until?: number) {
    if (!repository || !repository.has_more_commits || loadingMoreRef.current) return;
    const requestId = historyRequestRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError(null);
    setActivity("Loading older commits…");
    try {
      const page = await readNextPage(repository, until);
      if (requestId === historyRequestRef.current) {
        setActivity(`Loaded ${page.commits.length} older commits`);
        setRepository((current) => current?.path === repository.path && current.history_head === repository.history_head
          ? withPage(current, page) : current);
      }
    } catch (error) {
      if (requestId === historyRequestRef.current) {
        loadMoreFailedRef.current = true; // scrolling must not hammer Git; the button retries
        setError(String(error));
        setActivity("");
      }
    } finally {
      if (requestId === historyRequestRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }

  function openFile(entry: StatusEntry, group: StatusGroup) {
    setFileSelection(null);
    leaveFileViews();
    // The column of its row may go: the conflicts take the place of the panes on both sides.
    if (stopped) focusTargetRef.current = () => document.getElementById("diff-back");
    return viewFileDiff(entry, group);
  }

  /** A file of the list of conflicts as the lists of changes have it now: none once it is resolved as the last commit has it. */
  function changeOf({ path_bytes }: Conflict) {
    for (const group of ["unstaged", "staged"] as const) {
      const entry = repository?.status[group].find((entry) => samePathBytes(entry.path_bytes, path_bytes));
      if (entry) return { entry, group };
    }
  }

  /** Resolves to the diff, once it is the one shown. */
  async function viewFileDiff(entry: Pick<StatusEntry, "path" | "path_bytes">, group: StatusGroup) {
    if (!repository) return;
    const targetPath = repository.path;
    const requestId = ++diffRequestRef.current;
    const selection = { path: entry.path, pathBytes: entry.path_bytes, group };
    selectedDiffRef.current = selection;
    setSelectedDiff(selection);
    // This also runs when a diff reloads or follows its file: several files selected meanwhile stay selected.
    setFileSelection((current) => current && current.keys.size > 1 ? current : { group, keys: new Set([fileKey(entry.path_bytes)]) });
    setFileDiff(null);
    setDiffError(null);
    setConflictBlocks(null);
    setConflictError(null);
    setDiffLoading(true);
    try {
      const diff = await invoke<FileDiff>("get_file_diff", {
        path: targetPath,
        pathBytes: entry.path_bytes,
        group,
      });
      // A conflict is also read by blocks; failing that leaves the whole-side choice.
      const blocks = diff.kind === "conflict"
        ? await invoke<ConflictBlocks>("get_conflict_blocks", { path: targetPath, pathBytes: entry.path_bytes })
          .catch((error) => ({ status: "error" as const, reason: String(error) }))
        : null;
      if (requestId === diffRequestRef.current) {
        setFileDiff(diff);
        setConflictBlocks(blocks);
      }
      // Also when a refresh reads it again meanwhile: what a menu asked for on this file goes on.
      const open = selectedDiffRef.current;
      if (open?.group === group && fileKey(open.pathBytes) === fileKey(entry.path_bytes)) return diff;
    } catch (error) {
      if (requestId === diffRequestRef.current) setDiffError(String(error));
    } finally {
      if (requestId === diffRequestRef.current) setDiffLoading(false);
    }
  }

  function closeFileDiff() {
    diffRequestRef.current++;
    selectedDiffRef.current = null;
    setSelectedDiff(null);
    setFileDiff(null);
    setDiffError(null);
    setConflictBlocks(null);
    setConflictError(null);
    setDiffLoading(false);
  }

  // Shows a commit in place of the local changes, or the local changes again.
  function selectCommit(id: string | null) {
    leaveFileViews();
    setSought(null);
    closeFileDiff();
    setFileSelection(null);
    setCommitFile(null);
    setHistoryTargetCommit(id);
  }

  // The same function for every render, for `CommitRow`: `selectCommit` only uses refs and setters.
  const showCommit = useCallback((id: string) => {
    selectCommit(id);
    setActivity(`Showing commit ${id.slice(0, 7)}`);
  }, []);

  function backToHistory() {
    const selection = selectedDiffRef.current;
    closeFileDiff();
    setFileSelection(null);
    // Falls back to the message box when that file is gone (see the focus effect).
    focusTargetRef.current = () =>
      selection && document.getElementById(`diff-${selection.group}-${fileKey(selection.pathBytes)}`);
  }

  // After a line action or a reload: a file can be listed in both groups, so the diff stays on its group while that
  // group still lists the file, else moves to the other one (announced), else closes. Returns the group shown.
  function followFileDiff(status: RepositoryStatus, selection: NonNullable<typeof selectedDiff>) {
    const group = diffGroupAfterChange(status, selection.pathBytes, selection.group);
    if (group) void viewFileDiff({ path: selection.path, path_bytes: selection.pathBytes }, group);
    else closeFileDiff();
    return group;
  }

  // After a refresh that the user did not ask for (window focus, change on disk): an open diff follows its file without
  // flashing, and keeps its selection while its snapshot and hunks are unchanged. Only refs, setters and the
  // repository path are used, so the effects' copies of this function stay valid.
  function refreshOpenDiff(status: RepositoryStatus) {
    const current = selectedDiffRef.current;
    if (!current || !repository) return;
    if (diffGroupAfterChange(status, current.pathBytes, current.group) !== current.group) {
      // A control of the closed diff may have held the focus (else the message box takes it).
      if (document.activeElement !== document.body) focusHunkAction(0);
      followFileDiff(status, current);
      return;
    }
    const requestId = ++diffRequestRef.current;
    // ponytail: re-reads the open diff on every focus (get_file_diff runs its own status scan, about 4 Git processes
    // per focus with the status refresh); limit that scan to the file's path if focus refreshes get slow.
    invoke<FileDiff>("get_file_diff", { path: repository.path, pathBytes: current.pathBytes, group: current.group })
      .then((diff) => {
        if (requestId !== diffRequestRef.current) return;
        // A conflict that is not shown yet (this read replaced its opening, or that one failed) is opened in full, with
        // its blocks. A shown one keeps its resolver.
        if (diff.kind === "conflict" && fileDiffRef.current?.kind !== "conflict") {
          void viewFileDiff({ path: current.path, path_bytes: current.pathBytes }, current.group);
          return;
        }
        // An unchanged diff keeps its selection and its error (a refused line action stays explained); Reload diff
        // clears the error itself.
        if (!keepsShownDiff(fileDiffRef.current, diff)) {
          setFileDiff(diff);
          setDiffError(null);
        }
        setDiffLoading(false);
      })
      .catch((error) => {
        if (requestId !== diffRequestRef.current) return;
        setDiffError(String(error));
        setDiffLoading(false);
      });
  }

  // Focus after a line action or a reload: the same hunk's action (the next one if it went), else Back to history.
  function focusHunkAction(hunk: number) {
    focusTargetRef.current = () => {
      const actions = document.querySelectorAll<HTMLElement>(".diff-hunk-action");
      return actions[Math.min(hunk, actions.length - 1)] ?? document.getElementById("diff-back");
    };
  }

  // Stages (unstaged diff) or unstages (staged diff) lines of the displayed diff, or discards those the user confirmed on
  // `discarded`, the diff displayed when they were asked. Rust checks the snapshot and rebuilds the patch; a stale diff is
  // refused with an error and a Reload diff button, never re-applied nor turned into a whole-file action.
  async function applyLineSelection(selection: HunkSelection[], noun: string, discarded?: { path: string; pathBytes: number[]; snapshot: string }) {
    const current = discarded ? { ...discarded, group: "unstaged" } : selectedDiffRef.current;
    const snapshot = discarded?.snapshot ?? fileDiff?.snapshot;
    if (!repository || !current || !snapshot || !selection.length || changingStatusRef.current || committingRef.current) return;
    const targetPath = repository.path;
    const [action, running, done] = discarded ? ["discard", "Discarding", "Discarded"]
      : current.group === "unstaged" ? ["stage", "Staging", "Staged"] : ["unstage", "Unstaging", "Unstaged"];
    changingStatusRef.current = true;
    setChangingStatus(true);
    const requestId = ++statusRefreshRef.current;
    setStatusError(null);
    setDiffError(null);
    setActivity(`${running} ${noun} of ${current.path}…`);
    focusHunkAction(selection[0].hunk);
    // Opening another diff or going back to history stays possible meanwhile: the result must not reopen this one.
    // The same file's diff opened again (a new selection object, maybe read before the apply) still gets it.
    const shownDiff = () => {
      const shown = selectedDiffRef.current;
      return shown && samePathBytes(shown.pathBytes, current.pathBytes) ? shown : null;
    };
    try {
      const status = await invoke<RepositoryStatus>("apply_diff_selection", {
        path: targetPath,
        pathBytes: current.pathBytes,
        action,
        snapshot,
        selection,
      });
      if (requestId === statusRefreshRef.current) {
        setRepository((repo) => repo?.path === targetPath ? { ...repo, status } : repo);
        const shown = shownDiff();
        const group = shown && followFileDiff(status, shown);
        const moved = shown && group && group !== shown.group ? `. No ${shown.group} changes left; showing its ${group} changes` : "";
        setActivity(`${done} ${noun} of ${current.path}${moved}`);
      }
    } catch (error) {
      if (requestId === statusRefreshRef.current) {
        if (shownDiff()) {
          setDiffError(String(error));
          focusTargetRef.current = () => document.querySelector<HTMLElement>(".file-diff-error button");
        } else {
          setStatusError(String(error)); // the diff it belongs to is gone; the status pane shows it
        }
        setActivity("");
      }
    } finally {
      changingStatusRef.current = false;
      setChangingStatus(false);
    }
  }

  // Re-reads the status, then the open diff: on window focus, from Reload diff after an error, and when something changed on
  // disk. That last one has no `onError`: it is quiet, leaves the errors shown, and gives up when the user has started
  // something meanwhile. False when it failed or gave up: it is to be done again. Only refs, setters and the repository path
  // are used, so the effects' copies of this function stay valid.
  async function refreshStatusAndDiff(onError?: (message: string) => void) {
    if (!repository || changingStatusRef.current || committingRef.current) return false;
    const targetPath = repository.path;
    const refreshId = ++statusRefreshRef.current;
    readingRef.current++;
    try {
      const status = await invoke<RepositoryStatus>("refresh_repository_status", { path: targetPath });
      const shown = repositoryRef.current;
      if (refreshId !== statusRefreshRef.current || shown?.path !== targetPath || (!onError && busy())) return false;
      if (onError) setStatusError(null);
      showInPlace(() => setRepository((repo) => repo?.path === targetPath ? { ...repo, status } : repo));
      setOperationPrompt((prompt) => dropStale(prompt, status));
      if (outdated(shown, status)) {
        void loadBranches(targetPath);
        return await reloadRepository(targetPath, false, !onError);
      }
      refreshOpenDiff(status);
      return true;
    } catch (error) {
      if (refreshId === statusRefreshRef.current) onError?.(String(error));
      return false;
    } finally {
      readingRef.current--;
    }
  }

  // Runs a stage, unstage or resolve command on `files`, then shows the new status; a diff open on one of them
  // follows it into `nextGroup`. `onError` replaces the status pane error.
  async function changeStatus(
    command: string,
    args: Record<string, unknown>,
    files: number[][],
    nextGroup: StatusGroup,
    [running, done]: [string, string],
    focusTarget: () => HTMLElement | null | undefined,
    { onDone, onError }: { onDone?: () => void; onError?: (message: string) => void } = {},
  ) {
    if (!repository || changingStatusRef.current || committingRef.current) return;
    const targetPath = repository.path;
    changingStatusRef.current = true;
    setChangingStatus(true);
    const requestId = ++statusRefreshRef.current;
    setStatusError(null);
    setActivity(running);
    focusTargetRef.current = focusTarget;
    try {
      const status = await invoke<RepositoryStatus>(command, { path: targetPath, ...args });
      if (requestId === statusRefreshRef.current) {
        onDone?.();
        setActivity(done);
        setRepository((current) => current?.path === targetPath ? { ...current, status } : current);
        const shown = selectedDiffRef.current?.pathBytes;
        if (shown && files.some((file) => samePathBytes(file, shown))) {
          const updatedEntry = status[nextGroup].find((candidate) => samePathBytes(candidate.path_bytes, shown));
          if (updatedEntry) void viewFileDiff(updatedEntry, nextGroup);
          else closeFileDiff();
        }
      }
    } catch (error) {
      if (requestId === statusRefreshRef.current) {
        (onError ?? setStatusError)(String(error));
        setActivity("");
      }
    } finally {
      changingStatusRef.current = false;
      setChangingStatus(false);
    }
  }

  // Stages, unstages or discards the file of a row, the files selected in a list or, with `all`, every change, in a folder
  // or not: also the ones that a truncated list leaves out.
  async function changeFiles(action: keyof typeof FILE_ACTIONS, entries: StatusEntry[], all: boolean | FolderRow<StatusEntry> = false) {
    const { command, group, next, words: [running, done] } = FILE_ACTIONS[action];
    const folder = typeof all === "object" && all;
    const truncated = all && repository?.status.truncated;
    const what = entries.length === 1 && !truncated ? entries[0].path
      : `${truncated ? "all" : entries.length} files${folder ? ` of ${folder.folder}` : ""}`;
    const files = entries.map((entry) => entry.path_bytes);
    const rows = [...(group === "unstaged" ? conflicts : []), ...localFiles[group].visible];
    const index = all ? 0 : rows.findIndex((entry) => samePathBytes(entry.path_bytes, files[0]));
    const targetPath = repository?.path;
    let failure = null as string | null;
    await changeStatus(command, { action, files: folder ? { folder: folderBytes(folder) } : all ? "all" : { listed: files } }, files, next, [`${running} ${what}…`, `${done} ${what}`], () => {
      // The entry leaves its list: keep the focus on the same row of that list, which now holds the next entry. After
      // several, the message box takes it: a second Enter must not act on the files that are left.
      if (all || entries.length > 1) return null;
      const buttons = document.querySelectorAll<HTMLElement>(`button[data-group="${group}"]`);
      return buttons[Math.min(index, buttons.length - 1)];
    }, { onError: (message) => { failure = message; } });
    if (failure === null) return;
    // The list was out of date, or some of the files are discarded all the same: it is read again under the error.
    await refreshStatusAndDiff(() => {});
    if (repositoryPathRef.current === targetPath) setStatusError(failure);
  }

  function askDiscard(request: DiscardRequest) {
    discardOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDiscardRequest(request);
  }

  function confirmDiscard(request: DiscardRequest) {
    setDiscardRequest(null);
    if (request.action === "lines") void applyLineSelection(request.selection, request.noun, request);
    else void changeFiles(request.action, request.entries, request.all);
  }

  // Read-only: no status reload, and the focus stays on the button. It has its own error, leaves the status line to a
  // stage or commit in progress, and drops a result for a repository closed since.
  async function revealInFileManager(path: string, pathBytes: number[]) {
    if (!repository) return;
    const targetPath = repository.path;
    const stillOpen = () => repositoryPathRef.current === targetPath;
    const statusLineFree = () => stillOpen() && !changingStatusRef.current && !committingRef.current;
    setRevealError(null);
    try {
      const revealed = await invoke<Revealed>("reveal_in_file_manager", { path: targetPath, pathBytes });
      if (statusLineFree()) setActivity(revealMessage(path, revealed));
    } catch (error) {
      if (!stillOpen()) return;
      setRevealError(`Could not show ${path} in the file explorer: ${error}`);
      if (statusLineFree()) setActivity("");
    }
  }

  /** The preview says why, when a side cannot be kept. */
  function askKeepSide({ path, pathBytes }: Pick<KeepSide, "path" | "pathBytes">, diff: FileDiff, side: Side, opener: HTMLElement) {
    const version = diff[side];
    if (!version || !diff.snapshot) return;
    keepSideOpenerRef.current = opener;
    setKeepSide({ path, pathBytes, side, version, submodule: diff.current?.kind === "submodule" || diff.incoming?.kind === "submodule", token: diff.snapshot });
  }

  // GM-81: keeps the confirmed side. Rust refuses it, changing nothing, when the conflict changed since the diff the
  // dialog was opened on; the error stays on the diff, with Reload diff.
  function resolveConflict({ path, pathBytes, side, token }: KeepSide) {
    setKeepSide(null);
    void changeStatus(
      "resolve_conflict_file",
      { pathBytes, side, token },
      [pathBytes],
      "staged",
      [
        `Keeping the ${side} side of ${path}…`,
        `Conflict of ${path} resolved with the ${side} side and staged. Any previous content is backed up in gitmiro/conflict-backups in the Git folder`,
      ],
      () => document.getElementById("commit-message"), // the Keep buttons are replaced
      {
        onDone: () => conflictDraftsRef.current.delete(pathBytes.join(",")),
        onError: (message) => {
          setDiffError(message);
          focusTargetRef.current = () => document.querySelector<HTMLElement>(".file-diff-error button");
        },
      },
    );
  }

  // GM-80: writes the block or hand-edited resolution the page confirmed. Rust refuses it, writing nothing, when the
  // conflict changed since `token`; the error stays in the resolver, whose choices and edits are kept.
  function applyConflictResolution(resolution: Resolution, stage: boolean) {
    if (!selectedDiff || conflictBlocks?.status !== "ready") return;
    const { path, pathBytes } = selectedDiff;
    setConflictError(null);
    void changeStatus(
      "apply_conflict_blocks",
      { pathBytes, token: conflictBlocks.token, resolution, stage },
      [pathBytes],
      stage ? "staged" : "unstaged",
      [
        `Writing the resolution of ${path}…`,
        `${stage ? `Resolution of ${path} written and staged` : `Resolution written to ${path}; it stays in conflict in the index until staged`}. Its previous content is backed up in gitmiro/conflict-backups in the Git folder`,
      ],
      () => document.getElementById(stage ? "commit-message" : "conflict-blocks-title"),
      {
        onDone: () => conflictDraftsRef.current.delete(pathBytes.join(",")),
        onError: (message) => {
          setConflictError(message);
          focusTargetRef.current = () => document.getElementById("conflict-reload");
        },
      },
    );
  }

  async function leave() {
    // It could no longer be followed nor cancelled.
    if (changingStatusRef.current || committingRef.current || fetchingRef.current) {
      setActivity("Something is still running here: close this tab once it is done");
      return false;
    }
    if (!repository || commitPersistTimerRef.current === null) return true;
    clearPersistTimer();
    try {
      await invoke("persist_commit_message", { path: repository.path, message: commitMessage, amendOf });
      return true;
    } catch (error) {
      setError(String(error));
      return false;
    }
  }

  // At each render: `leave` saves the message as it is now.
  useEffect(() => {
    tabs.pages.set(id, { leave, say: setActivity, identify: (global_identity) => showIdentities({ global_identity }), clone: openClonePrompt });
    return () => void tabs.pages.delete(id);
  });

  const settingsButton = <button id="open-settings" type="button" title={shortcutText("settings")} onClick={tabs.settings}><Icon name="settings" size={18} />Settings</button>;
  // On the welcome page. Not when the user goes from tab to tab, and the repository of this one cannot be opened.
  const takesFocus = start === null || !inTabBar();

  return (
    <>
      {shown && statusLine && createPortal(<span title={activity}>{activity}</span>, statusLine)}
      {shown && bottomBar && repository && createPortal(
        <BottomBar {...identityInUse(repository.commit)} onAuthor={() => void openBarWindow("author")} onActions={() => setBarWindow("actions")} />,
        bottomBar,
      )}
      {repository ? (
        <section className="repository-view">
          <header className="repository-toolbar">
            {/* The tab and the side panel show it: this is for who does not see them. */}
            <div className="repository-heading visually-hidden">
              <h1 ref={repositoryHeadingRef} tabIndex={-1}>{repository.name}</h1>
              <p className="repository-path">{repository.path}</p>
              <span className="branch-label">{repository.branch}</span>
            </div>
            <Toolbar commands={commands} ahead={currentBranch?.upstream?.ahead ?? 0} rebase={settings.pull_with_rebase} onMenu={openMenuUnder} />
            {settingsButton}
          </header>
          {/* A selected commit hides the column where the last three show; so does a conflict. */}
          {[error, ...(historyTargetCommit || resolving ? [commitError, statusError, revealError] : [])].map((message, index) => message && (
            <p className="error-message repository-error" role="alert" key={index}>{message}</p>
          ))}
          {operation.kind !== "none" && (
            <OperationBanner
              state={operation}
              offered={repository.status.operation_actions}
              heading={operationHeading(operation, sideNames(operation, repository.branch, repository.history_refs.references))}
              instruction={stopText(operation, { staged: repository.status.staged.length, unstaged: others.filter(({ kind }) => kind !== "added").length })}
              branch={repository.branch}
              showResolve={!attention || !!fileHistory}
              busy={branchBusy || fetching}
              busyReason={fetching ? FETCH_RUNNING : undefined}
              onAction={(action, event) => openOperationDialog(action, event.currentTarget)}
              onResolve={openConflict}
            />
          )}
          {operationResult && (
            <OperationResult
              view={operationResult}
              busy={branchBusy}
              onRefresh={() => {
                void loadBranches(repository.path);
                void reloadRepository(repository.path, true);
              }}
              onDismiss={() => {
                setOperationResult(null);
                focusTargetRef.current = () => null; // what is left to do, which the effect finds
              }}
            />
          )}
          <div
            className={["repository-layout", fileHistory && "file-history-open", resolving ? "operation-resolving" : attention && "operation-stopped", stepsShown && "operation-steps"].filter(Boolean).join(" ")}
            style={{ "--left": `${paneWidths.left}px`, "--right": `${paneWidths.right}px` } as CSSProperties}
          >
            {resolving && (
              <ConflictedFiles
                repository={repository.path}
                files={seenConflicts}
                left={operation.conflicts}
                shown={selectedDiff.pathBytes}
                blocks={conflictBlocks}
                counts={conflictCountsRef.current}
                onOpen={(file) => {
                  const change = changeOf(file);
                  if (change) void openFile(change.entry, change.group);
                  else setActivity(`${file.path} is as the current side has it: there is no change to show`);
                }}
                onMenu={(event, file) => {
                  const change = changeOf(file);
                  if (change) openMenu(event, file.path, localMenu(change.group, { file: change.entry, name: file.path, depth: 0 }, null));
                }}
              />
            )}
            <aside className="reference-sidebar" aria-label="Repository references">
              <div className="reference-filter">
                <input
                  id="reference-filter"
                  type="search"
                  aria-label="Filter refs"
                  placeholder="Filter refs"
                  value={refFilter}
                  onChange={(event) => setRefFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation(); // the page would close the diff or the commit as well
                    setRefFilter("");
                    event.currentTarget.blur();
                  }}
                />
              </div>
              <section className="reference-group branch-head" aria-label="HEAD">
                <h2>HEAD</h2>
                {branches ? <p>{headText(branches.head)}</p> : !branchesError && <p className="muted">Reading the branches…</p>}
                {branchesError && <>
                  <p className="error-message" role="alert">Could not read the branches: {branchesError}</p>
                  <button className="status-action" type="button" onClick={() => void loadBranches(repository.path)}>Reload branches</button>
                </>}
                {branches && (
                  <button
                    className="status-action"
                    type="button"
                    title={actionBlocker("create", null, branches.head) ?? undefined}
                    disabled={branchBusy || actionBlocker("create", null, branches.head) !== null}
                    onClick={(event) => openBranchDialog("create", null, event.currentTarget)}
                  >
                    New branch…
                  </button>
                )}
              </section>
              <SyncActions
                ref={syncRef}
                path={repository.path}
                branches={branches}
                remotes={remotes}
                networkBusy={fetching || syncNetworkBusy}
                locked={opening || changingStatus || committing || !shown}
                onNetwork={syncNetwork}
                onFinished={syncFinished}
                onPull={(branch, opener) => openBranchDialog("pull", branch, opener)}
              />
              <Section label="Local branches" count={localReferences.length}>
                <ul>{localReferences.map(referenceItem)}</ul>
              </Section>
              <Section
                className="remotes-group"
                label="Remotes"
                // The filter keeps branches, which do not show as long as this is folded.
                count={refFilter.trim() ? orphanReferences.length + (remotes?.remotes ?? []).flatMap(branchesOf).length : remotes?.remotes.length}
                folded
                always={<>
                  {fetchRun?.path === repository.path && (
                    <FetchPanel
                      run={fetchRun}
                      onCancel={cancelFetch}
                      onRetry={(remote) => openFetchDialog(remote, remotesButton())}
                      onClose={() => {
                        setFetchRun(null);
                        focusTargetRef.current = remotesButton;
                      }}
                    />
                  )}
                  {remotesError && <>
                    <p className="error-message" role="alert">Could not read the remotes: {remotesError}</p>
                    <button className="status-action" type="button" onClick={() => void loadRemotes(repository.path)}>Reload remotes</button>
                  </>}
                </>}
              >
                <div className="branch-actions">
                  <button
                    id="remote-add"
                    className="status-action"
                    type="button"
                    title={fetching ? FETCH_RUNNING : undefined}
                    disabled={branchBusy || fetching || !remotes}
                    onClick={(event) => openRemoteDialog("add", null, event.currentTarget)}
                  >
                    Add remote…
                  </button>
                  <button
                    className="status-action"
                    type="button"
                    title={fetching ? FETCH_RUNNING : undefined}
                    disabled={branchBusy || fetching || !remotes?.remotes.length}
                    onClick={(event) => openFetchDialog(null, event.currentTarget)}
                  >
                    Fetch all…
                  </button>
                  <button
                    className="status-action"
                    type="button"
                    title={fetching ? FETCH_RUNNING : "Fetch, then delete the local branches whose remote branch is gone"}
                    disabled={branchBusy || fetching || !remotes?.remotes.length}
                    onClick={(event) => void pruneBranches(event.currentTarget)}
                  >
                    Prune…
                  </button>
                  <button
                    className="status-action"
                    type="button"
                    onClick={() => {
                      void loadRemotes(repository.path);
                      void loadBranches(repository.path);
                    }}
                  >
                    Reload
                  </button>
                </div>
                {!remotes && !remotesError && <p className="muted">Reading the remotes…</p>}
                {remotes && !remotes.remotes.length && <p className="muted">No remote. Add one to fetch from it.</p>}
                <ul>
                  {remotes?.remotes.map((remote) => (
                    <li key={remote.name} onContextMenu={(event) => openMenu(event, remote.name, remoteMenu(remote))}>
                      <div className="reference-row">
                        <button
                          className={remote.name === selectedRemote ? "reference-item reference-item-selected" : "reference-item"}
                          aria-expanded={remote.name === selectedRemote}
                          onClick={() => setSelectedRemote(selectedRemote === remote.name ? null : remote.name)}
                        >
                          <span className="reference-name remote-name">{remote.name}</span>
                          {remoteBadges(remote).map((badge) => <span className="branch-badge" key={badge}>{badge}</span>)}
                        </button>
                        <button
                          className="reference-fold"
                          type="button"
                          aria-label={`Branches of ${remote.name}`}
                          aria-expanded={!foldedRemotes.includes(remote.name)}
                          onClick={() => setFoldedRemotes((folded) => folded.includes(remote.name) ? folded.filter((name) => name !== remote.name) : [...folded, remote.name])}
                        >
                          <Chevron open={!foldedRemotes.includes(remote.name)} />
                        </button>
                      </div>
                      {remote.name === selectedRemote && (
                        <RemoteDetails remote={remote} busy={branchBusy} actions={actionsOfRemote(remote)} />
                      )}
                      {!foldedRemotes.includes(remote.name) && (
                        <ul className="remote-branches">
                          {branchesOf(remote).map(referenceItem)}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
                {orphanReferences.length > 0 && <>
                  {remotes && <p className="muted">Remote-tracking branches of no listed remote:</p>}
                  <ul>{orphanReferences.map(referenceItem)}</ul>
                </>}
              </Section>
              <TagActions
                ref={tagsRef}
                onMenu={openMenu}
                onCopy={(name) => void copy(name)}
                path={repository.path}
                filter={refFilter}
                target={(!selectedStash && historyTargetCommit) || repository.history_head || ""}
                refreshKey={repository.history_refs.references.filter((reference) => reference.kind === "tag").map((reference) => `${reference.name}:${reference.id}`).join("\n")}
                selectedCommit={selectedHistoryCommit}
                busy={branchBusy || fetching}
                onNavigate={(_refname, commitId) => {
                  setHistoryFilter("");
                  selectCommit(commitId);
                  if (repository.commits.some((commit) => commit.id === commitId)) {
                    setActivity(`Showing tag target commit ${commitId}`);
                  } else {
                    setActivity(`Tag target ${commitId} is outside the loaded history; load older commits to find it`);
                  }
                }}
                onChanged={() => { void reloadRepository(repository.path); }}
                onCheckout={checkoutTag}
                remotes={remotes?.remotes.map((remote) => remote.name) ?? []}
                remotesToken={remotes?.token ?? ""}
                onNetwork={syncNetwork}
                onFinished={syncFinished}
              />
              <StashList
                stashes={stashes}
                filter={refFilter}
                selected={selectedStash}
                busy={branchBusy}
                blocked={nothingToStash}
                onSelect={(stash) => {
                  selectCommit(stash?.id ?? null);
                  setActivity(stash ? `Showing stash ${stash.message}` : "");
                }}
                onStash={openStashDialog}
                onMenu={(event, stash) => openMenu(event, stash.message, stashMenu(stash))}
              />
              <SubmoduleActions
                path={repository.path}
                filter={refFilter}
                submodules={submodules}
                changes={repository.status.unstaged}
                busy={branchBusy || fetching}
                bring={bringSubmodules}
                onNetwork={(busy) => {
                  statusRefreshRef.current++; // a read that the action before started would be refused: this one has its own
                  syncNetwork(busy);
                }}
                onStep={setActivity}
                onFinished={syncFinished}
                onFocus={(target) => { focusTargetRef.current = target; }}
                onOpen={openSubmodule}
                onMenu={openMenu}
              />
            </aside>
            <PaneEdge side="left" widths={paneWidths} setWidths={setPaneWidths} />
            <PaneEdge side="right" widths={paneWidths} setWidths={setPaneWidths} />
            <section className={blamed && !blamed.minimized && !fileHistory ? "history-panel blame-open" : "history-panel"} aria-label="Commit history">
              {historyTargetCommit && commitFile ? (
                <CommitFileDiff
                  key={changedFileId(commitFile)}
                  path={repository.path}
                  commitId={historyTargetCommit}
                  source={selectedStash ? "Stash" : "Commit"}
                  file={commitFile}
                  actions={openSubmoduleButton(commitFile.path)}
                  onBack={() => {
                    focusTargetRef.current = () => document.getElementById(changedFileId(commitFile)) ?? document.getElementById("commit-back");
                    setCommitFile(null);
                  }}
                />
              ) : selectedDiff ? (
                <div className="file-diff-view" aria-label="File diff">
                  <header className="file-diff-heading">
                    <button id="diff-back" className="button button-secondary" onClick={backToHistory}>Back to history</button>
                    <div>
                      <h2 title={selectedDiff.path}>{selectedDiff.path}</h2>
                      <span>{selectedDiff.group === "staged" ? "Staged changes" : "Unstaged changes"}</span>
                    </div>
                    {otherDiffGroup && (
                      // The file is listed in both groups: its other side is one click away.
                      <button
                        className="button button-secondary"
                        type="button"
                        disabled={changingStatus || committing}
                        onClick={() => void viewFileDiff({ path: selectedDiff.path, path_bytes: selectedDiff.pathBytes }, otherDiffGroup)}
                      >
                        {otherDiffGroup === "staged" ? "View staged changes" : "View unstaged changes"}
                      </button>
                    )}
                    <button
                      className="button button-secondary"
                      type="button"
                      aria-label={`Show ${selectedDiff.path} in file explorer`}
                      onClick={() => void revealInFileManager(selectedDiff.path, selectedDiff.pathBytes)}
                    >
                      Show in file explorer
                    </button>
                    {openSubmoduleButton(selectedDiff.path)}
                    {shownEntry && fileDiscards(selectedDiff.group, shownEntry).map((action) => (
                      <button
                        key={action}
                        className="button button-danger"
                        type="button"
                        disabled={changingStatus || committing || !!discardBlocked}
                        title={discardBlocked}
                        onClick={() => askDiscard({ action, entries: [shownEntry], all: false })}
                      >
                        {action === "delete" ? "Delete file…" : "Discard changes…"}
                      </button>
                    ))}
                  </header>
                  {diffLoading && <p className="muted" role="status">Loading diff…</p>}
                  {diffError && (
                    <div className="file-diff-error">
                      <p className="error-message" role="alert">{diffError}</p>
                      <button className="button button-secondary" type="button" disabled={changingStatus || committing} onClick={() => {
                        // The button goes with the error; the focus moves to the hunk it is above.
                        focusHunkAction(0);
                        setDiffError(null);
                        void refreshStatusAndDiff(setDiffError);
                      }}>
                        Reload diff
                      </button>
                    </div>
                  )}
                  {fileDiff?.kind === "conflict" ? (
                    <div className="conflict-view">
                      <p className="muted conflict-note" role="status">
                        {conflictBlocks?.status === "ready"
                          ? "Keep a complete side to resolve and stage this file, or resolve it block by block below."
                          : "Keep a complete side to resolve and stage this file."}
                        {` ${sidesText(operation)}`}
                        {!fileDiff.snapshot && " Keep current and Keep incoming are unavailable: the file in the working tree cannot be read."}
                      </p>
                      <p className="muted conflict-note">
                        You can also resolve it in your editor or merge tool, then use Stage resolution in the list of unstaged changes.
                      </p>
                      <div className="conflict-preview">
                        {(["current", "incoming"] as const).map((side) => {
                          const version = fileDiff[side];
                          if (!version) return null;
                          const label = side === "current" ? "Current" : "Incoming";
                          return (
                            <section className="conflict-version" aria-label={`${label} side`} key={side}>
                              <header>
                                <h3>{label}</h3>
                                <button
                                  className="button button-secondary"
                                  type="button"
                                  onClick={(event) => askKeepSide(selectedDiff, fileDiff, side, event.currentTarget)}
                                  disabled={changingStatus || committing || !fileDiff.snapshot}
                                >
                                  {version.kind === "deleted" ? `Keep ${side} (delete)` : `Keep ${side}`}
                                </button>
                              </header>
                              {version.kind === "submodule" ? (
                                <p className="muted" role="status">Submodule commit: {version.content}</p>
                              ) : version.content !== null ? (
                                <pre>{version.content}</pre>
                              ) : (
                                <p className="muted" role="status">
                                  {version.kind === "deleted" ? "File is deleted on this side."
                                    : version.kind === "tooLarge" ? "Side exceeds the 512 KiB preview limit."
                                      : "Binary side preview is unavailable."}
                                </p>
                              )}
                            </section>
                          );
                        })}
                      </div>
                      {conflictBlocks?.status === "ready" ? (
                        <ConflictResolver
                          key={conflictBlocks.token}
                          path={selectedDiff.path}
                          blocks={conflictBlocks}
                          draft={conflictDraftsRef.current.get(selectedDiff.pathBytes.join(","))}
                          busy={changingStatus || committing}
                          error={conflictError}
                          onDraft={(draft) => conflictDraftsRef.current.set(selectedDiff.pathBytes.join(","), draft)}
                          onApply={applyConflictResolution}
                          onReload={() => {
                            focusTargetRef.current = () => document.getElementById("conflict-blocks-title");
                            void viewFileDiff({ path: selectedDiff.path, path_bytes: selectedDiff.pathBytes }, selectedDiff.group);
                          }}
                        />
                      ) : conflictBlocks && (
                        <p
                          className={`${conflictBlocks.status === "error" ? "error-message" : "muted"} conflict-note`}
                          role={conflictBlocks.status === "error" ? "alert" : "status"}
                        >
                          Block resolution is not available: {conflictBlocks.reason}
                        </p>
                      )}
                    </div>
                  ) : fileDiff && (
                    <FileDiffContent
                      file={{ repository: repository.path, path: selectedDiff.path, pathBytes: selectedDiff.pathBytes, onDisk: selectedDiff.group === "unstaged" }}
                      diff={fileDiff}
                      blocker={selectionBlocker(fileDiff)}
                      controls={{
                        group: selectedDiff.group,
                        keys: diffKeys,
                        busy: changingStatus || committing,
                        unstagesAll: (selection) => unstagesAllOfNewFile(fileDiff, selectedDiff.group, selection),
                        onToggle: (key) => setLineSelection((current) => toggleLine(current, fileDiff.snapshot ?? "", key)),
                        onClear: () => {
                          focusTargetRef.current = () => document.querySelector<HTMLElement>(".diff-line input");
                          setLineSelection({ snapshot: null, keys: new Set() });
                        },
                        onApply: (selection, noun) => void applyLineSelection(selection, noun),
                        onDiscard: selectedDiff.group === "staged" || /^new file mode /m.test(fileDiff.snapshot ?? "") ? undefined : (selection, noun) => {
                          const kinds = selection.flatMap(({ hunk, lines }) => lines.map((line) => fileDiff.hunks[hunk].lines[line].kind));
                          const added = kinds.filter((kind) => kind === "added").length;
                          askDiscard({ action: "lines", path: selectedDiff.path, pathBytes: selectedDiff.pathBytes, noun, selection, snapshot: fileDiff.snapshot ?? "", added, removed: kinds.length - added });
                        },
                        discardBlocked,
                      }}
                    />
                  )}
                </div>
              ) : (
                <>
                  {rebaseProgress && operation.kind === "rebase" && (
                    <RebaseProgress progress={rebaseProgress} shown={stepsShown} onShow={(show) => {
                      setHistoryAsked(show ? null : operation.orig_head);
                      if (show) selectCommit(null); // its details are where the steps have what is left to do
                    }} />
                  )}
                  <div className="commit-history-heading">
                    <h2>Commit history</h2>
                    <HistorySearch search={search} subject={repository.commits.find(({ id }) => id === search.search?.results[search.search.current]?.id)?.subject} />
                  </div>
                  {repository.commits.length ? (
                    <div className="commit-history" onScroll={(event) => {
                      // The list scrolls here, not the window. After a failed page the button retries.
                      if (!loadMoreFailedRef.current && isNearEnd(event.currentTarget)) void loadMoreCommits();
                    }} style={{ "--graph-width": `${Math.max(40, repository.commits.reduce((widest, { lane }) => Math.max(widest, lane), 0) * GRAPH_LANE_WIDTH + 36)}px`, "--commit-row": `${COMMIT_ROW_HEIGHT[settings.lines_height]}px` } as CSSProperties}>
                      <ol className="commit-list" onContextMenu={openHistoryMenu}>
                        {repository.commits.map((commit) => (
                          <CommitRow
                            commit={commit}
                            className={[reachableCommits && !reachableCommits.has(commit.id) ? "commit-dimmed" : "", search.mark(commit.id), historyTargetCommit === commit.id ? "commit-selected" : ""].filter(Boolean).join(" ")}
                            selected={historyTargetCommit === commit.id}
                            stash={stashIds.has(commit.id)}
                            colors={theme.graphColors}
                            onSelect={showCommit}
                            key={commit.id}
                          />
                        ))}
                      </ol>
                    </div>
                  ) : <p className="muted">No commits yet.</p>}
                  {repository.has_more_commits && (
                    <button
                      className="button button-secondary load-more"
                      onClick={() => {
                        loadMoreFailedRef.current = false;
                        void loadMoreCommits();
                      }}
                      disabled={loadingMore}
                    >
                      {loadingMore ? "Loading…" : "Load older commits"}
                    </button>
                  )}
                </>
              )}
              {blamed && (
                <BlameView
                  key={`${blamed.commitId} ${fileKey(blamed.pathBytes)}`}
                  repository={repository.path}
                  {...blamed}
                  head={repository.history_head}
                  status={repository.status}
                  onCommit={showBlamedCommit}
                  onShow={() => {
                    focusTargetRef.current = () => document.getElementById("blame-close");
                    setBlamed({ ...blamed, minimized: false });
                  }}
                  onClose={() => closeDialog(setBlamed, blameOpenerRef)}
                />
              )}
              {fileHistory && (
                <FileHistory
                  key={fileKey(fileHistory.pathBytes)}
                  repository={repository.path}
                  path={fileHistory.path}
                  pathBytes={fileHistory.pathBytes}
                  tips={[...new Set([repository.history_head, fileHistory.commitId])].filter((id) => id !== null)}
                  onClose={() => closeDialog(setFileHistory, fileHistoryOpenerRef)}
                />
              )}
            </section>
            {historyTargetCommit ? (
              <CommitDetails
                key={historyTargetCommit}
                path={repository.path}
                commitId={historyTargetCommit}
                branch={branchAt(historyTargetCommit, repository.history_refs.references)}
                stash={selectedStash}
                actions={(commit) => selectedStash ? {
                  buttons: [
                    { label: "Apply stash", title: "The stash stays in the list", blocked: stashBlocked ?? branchBusy, run: (opener) => void changeStash("apply", opener, selectedStash) },
                    { label: "Pop stash", title: "Applies the stash, then deletes it", blocked: stashBlocked ?? branchBusy, run: (opener) => void changeStash("pop", opener, selectedStash) },
                  ],
                  more: [[
                    { label: "Copy hash", run: () => void copy(selectedStash.id) },
                    { label: "Delete…", danger: true, blocked: branchBusy, run: (opener) => openStashDialog(opener, selectedStash) },
                  ]],
                } : commit && {
                  buttons: ([["detach", "Checkout"], ["cherry-pick", "Cherry-pick"]] as const).map(([action, label]) => ({
                    label,
                    blocked: commitBlocker(action, commit, repository.status.head) ?? branchBusy,
                    run: (opener) => openBranchDialog(action, null, opener, commit),
                  })),
                  more: menuOfCommit(commit, ["detach", "cherry-pick"]),
                }}
                onMore={openMenuUnder}
                lists={fileLists}
                openFile={commitFile}
                onOpen={(file) => {
                  leaveFileViews();
                  setCommitFile(file);
                }}
                onMenu={(event, file) => openMenu(event, file.path, commitFileMenu({ ...commitFileHistory(file), ...pathRuns(file) }))}
                onClose={() => {
                  focusTargetRef.current = () => document.querySelector<HTMLElement>(`#history-commit-${historyTargetCommit} button`);
                  selectCommit(null);
                }}
              />
            ) : <aside className="status-column" aria-label="Repository status">
              {repository.status.truncated && (
                <p className="status-truncated" role="status">Change list is truncated at 512 KiB.</p>
              )}
              {statusError && <p className="error-message" role="alert">{statusError}</p>}
              {revealError && <p className="error-message" role="alert">{revealError}</p>}
              <div className="status-panels">
                {(settings.swap_status_panes || attention ? ["unstaged", "staged"] as const : ["staged", "unstaged"] as const).map((group) => {
                  const entries = group === "unstaged" ? others : repository.status[group];
                  const title = group === "staged" ? "Staged" : "Unstaged";
                  const [action, verb] = group === "staged" ? ["unstage", "Unstage"] as const : ["stage", "Stage"] as const;
                  const selectable = entries.filter(isPlainChange);
                  const isSelected = (entry: StatusEntry) => fileSelection?.group === group && fileSelection.keys.has(fileKey(entry.path_bytes));
                  const selected = selectable.filter(isSelected);
                  const several = selected.length > 1;
                  // Files that the filter or a folded folder hides are acted on with the others: the labels say so.
                  const list = localFiles[group];
                  const rows = new Set(list.visible);
                  const hides = (files: StatusEntry[]) => files.some((entry) => !rows.has(entry));
                  const hidden = hides(several ? selected : selectable);
                  const included = ", hidden ones included";
                  const nothingFound = list.total > 0 && !list.matches;
                  const { truncated } = repository.status;
                  const busy = changingStatus || committing;
                  const discardable = selectable.filter((entry) => isDiscardable(group, entry));
                  const canStash = group === "unstaged" && stashable;
                  const stashAll = (opener: HTMLElement) => void changeStash("push", opener);
                  const more: MenuGroups = [
                    [
                      canStash && { label: "Stash all changes", blocked: stashBlocked ?? branchBusy, run: stashAll },
                      canStash && { label: "Stash with message…", blocked: stashBlocked ?? branchBusy, run: (opener) => openStashDialog(opener) },
                    ],
                    [(discardable.length > 0 || truncated) && {
                      label: `Discard all changes${hides(discardable) ? included : ""}…`,
                      danger: true,
                      blocked: discardBlocked ?? (busy || nothingFound),
                      run: () => askDiscard({ action: group, entries: discardable, all: truncated }),
                    }],
                  ];
                  return (
                    <section className={attention && !entries.length ? "status-pane status-pane-empty" : "status-pane"} aria-label={`${title} changes`} key={group}>
                      {group === "unstaged" && attention && isAboutConflicts(operation) && (
                        <Attention
                          files={conflicts}
                          hint={nextText(operation, repository.status.operation_actions, others.length)}
                          resolved={seenConflicts.length - conflicts.length}
                          busy={changingStatus || committing}
                          onOpen={openConflict}
                          onStage={(file) => void changeFiles("stage", [file])}
                          onMenu={(event, file) => openMenu(event, file.path, localMenu("unstaged", { file, name: file.path, depth: 0 }, null))}
                        />
                      )}
                      <div className="status-heading">
                        <h2><span>{attention && group === "unstaged" ? "Changes not staged" : title}</span> <span className="status-count">{entries.length}</span></h2>
                        <span className="status-actions">
                          {canStash && (
                            <button
                              className="status-action"
                              type="button"
                              aria-label="Stash all changes"
                              title={stashBlocked ?? "Stash all changes"}
                              onClick={(event) => stashAll(event.currentTarget)}
                              disabled={branchBusy || !!stashBlocked}
                            >
                              <Icon name="stash" size={18} />
                            </button>
                          )}
                          <FileListButtons list={list} />
                          <button
                            className="status-action status-all"
                            type="button"
                            title={several || hidden ? `${verb} ${several ? "the selected files" : "all changes"}${hidden ? included : ""}` : undefined}
                            onClick={() => void changeFiles(action, several ? selected : selectable, !several)}
                            disabled={busy || !(selectable.length || truncated) || nothingFound}
                          >
                            {several ? <>{verb} {selected.length}<span className="unseen"> files</span></>
                              : hidden && !truncated ? <>{verb}<span className="unseen"> all</span> {selectable.length}</> : `${verb} all`}
                          </button>
                          {more.flat().some(Boolean) && (
                            <button
                              className="status-action"
                              type="button"
                              aria-haspopup="menu"
                              aria-label="More actions"
                              title="More actions"
                              onClick={(event) => openMenuUnder(event.currentTarget, `${title} changes`, more)}
                            >
                              <Icon name="more_vert" size={18} />
                            </button>
                          )}
                        </span>
                      </div>
                      {entries.length ? (
                        <ChangedFiles
                          list={list}
                          isSelected={isSelected}
                          onMenu={(event, row) => openMenu(event, "file" in row ? row.file.path : row.folder, localMenu(group, row, several && "file" in row && isSelected(row.file) ? selected : null))}
                        >
                          {(entry, name) => {
                            const conflict = entry.kind === "conflicting";
                            const blocker = group === "unstaged" ? stageBlocker(entry) : undefined;
                            return (
                              <>
                                <FileKind kind={entry.kind} />
                                <button
                                  id={`diff-${group}-${fileKey(entry.path_bytes)}`}
                                  className="commit-target-button status-file"
                                  type="button"
                                  aria-label={`View diff for ${entry.path}`}
                                  aria-pressed={isSelected(entry)}
                                  title={entry.path}
                                  onClick={({ ctrlKey, metaKey, shiftKey }) => {
                                    if (ctrlKey || metaKey || shiftKey) {
                                      const keys = (files: StatusEntry[]) => files.map(({ path_bytes }) => fileKey(path_bytes));
                                      const shown = keys(list.visible.filter(isPlainChange));
                                      setFileSelection((current) => selectFile(current, group, keys(selectable), fileKey(entry.path_bytes), shiftKey, shown));
                                    } else void openFile(entry, group);
                                  }}
                                >
                                  <FilePath path={name} />
                                </button>
                                <button
                                  data-group={group}
                                  className="status-action"
                                  type="button"
                                  aria-label={`${conflict ? "Stage resolution for" : verb} ${entry.path}`}
                                  title={blocker}
                                  onClick={() => void changeFiles(action, [entry])}
                                  disabled={busy || !!blocker}
                                >
                                  {conflict ? "Stage resolution" : verb}
                                </button>
                              </>
                            );
                          }}
                        </ChangedFiles>
                      ) : <p className="muted">{group === "staged" ? "Nothing staged" : "No changes"}</p>}
                    </section>
                  );
                })}
              </div>
              {/* Nothing is committed here while an operation is stopped, but at a stop to edit a commit. */}
              {(!attention || commitError || (operation.kind === "rebase" && operation.stop === "edit")) && <section className="commit-composer" aria-label="Create commit">
                {compose.mode === "amend" && operation.kind === "rebase" && operation.current && (
                  <p id="composer-amend-target" className="composer-amend">
                    <strong>Amend commit</strong> <Commit commit={operation.current} />
                  </p>
                )}
                {compose.mode !== "operation" && <><label className="visually-hidden" htmlFor="commit-message">Commit message</label>
                <textarea
                  id="commit-message"
                  placeholder="Write your commit message here"
                  value={commitMessage}
                  onChange={(event) => changeCommitMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                      event.preventDefault();
                      void commitChanges();
                    }
                  }}
                  rows={4}
                  disabled={committing}
                /></>}
                {repository.history_head && compose.mode === "commit" && (
                  <label className="amend-option">
                    <input
                      type="checkbox"
                      checked={amending}
                      onChange={(event) => changeAmend(event.target.checked)}
                      disabled={committing}
                    />
                    Amend previous commit
                  </label>
                )}
                {compose.note && <p className="muted composer-note">{compose.note}</p>}
                {compose.mode !== "operation" ? (
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => void commitChanges()}
                    disabled={committing || changingStatus || !canCommit}
                  >
                    {committing ? "Committing…" : amending ? <>Amend<span className="unseen"> commit</span></> : <>Commit<span className="unseen"> staged changes</span></>}
                  </button>
                ) : null}
                {commitError && <p className="error-message" role="alert">{commitError}</p>}
              </section>}
            </aside>}
          </div>
        </section>
      ) : starting ? (
        <section className="welcome-panel">
          <h1>Opening {nameOf(start)}…</h1>
          <p>{start}</p>
        </section>
      ) : (
        <section className="welcome-panel">
          <h1>Open a repository</h1>
          <p>Pick a folder, clone from a URL or reopen a recent repository.</p>
          <div className="actions">
            <button id="open-repository" className="button button-primary" title={shortcutText("open")} onClick={() => void openRepository()} disabled={opening} autoFocus={takesFocus && recentRepositories.length === 0}>
              {opening ? "Opening…" : "Open repository"}
            </button>
            <button className="button button-secondary" onClick={openClonePrompt} disabled={opening}>
              Clone repository
            </button>
            <button className="button button-secondary" title="Make a repository of a folder" onClick={() => void openRepository({ create: true })} disabled={opening}>
              Start a local repository
            </button>
          </div>
          <div className="welcome-links">{settingsButton}</div>
          {error && <p className="error-message" role="alert">{error}</p>}
          {recentRepositories.length === 0 ? <p>No recent repositories</p> : <section className="recent-repositories" aria-label="Recent repositories">
            <input
              id="recent-filter"
              type="search"
              placeholder="Search recent repositories"
              value={recentFilter}
              onChange={(event) => setRecentFilter(event.target.value)}
              autoFocus={takesFocus}
              onKeyDown={(event) => {
                if (filteredRecentRepositories.length === 0) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  recentRepositoryRefs.current[0]?.focus();
                } else if (event.key === "Enter") void openRepository({ path: filteredRecentRepositories[0] });
              }}
            />
            <label htmlFor="recent-filter">Recent</label>
            {/* shortcut: Keep all recent paths rendered; virtualize if measured list sizes slow the welcome screen. */}
            {filteredRecentRepositories.length === 0 ? (
              <p>No matching repositories.</p>
            ) : (
              <ul>
                {filteredRecentRepositories.map((path, index) => (
                    <li key={path}>
                      <button
                        ref={(element) => { recentRepositoryRefs.current[index] = element; }}
                        className="recent-repository"
                        onClick={() => void openRepository({ path })}
                        disabled={opening}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowDown" && index < filteredRecentRepositories.length - 1) {
                            event.preventDefault();
                            recentRepositoryRefs.current[index + 1]?.focus();
                          } else if (event.key === "ArrowUp") {
                            event.preventDefault();
                            if (index === 0) document.getElementById("recent-filter")?.focus();
                            else recentRepositoryRefs.current[index - 1]?.focus();
                          }
                        }}
                      >
                        <strong>{nameOf(path)}</strong>
                        <span title={path}>{path}</span>
                      </button>
                      <button
                        className="recent-remove"
                        aria-label={`Remove ${path} from recent repositories`}
                        disabled={opening}
                        onClick={() => removeRecentRepository(path, index)}
                      >
                        <Icon name="close" />
                      </button>
                    </li>
                ))}
              </ul>
            )}
          </section>}
        </section>
      )}
      {discardRequest && (
        <DiscardDialog
          request={discardRequest}
          busy={changingStatus || committing}
          onCancel={() => closeDialog(setDiscardRequest, discardOpenerRef)}
          onConfirm={() => confirmDiscard(discardRequest)}
        />
      )}
      {stashPrompt && (
        <StashDialog
          stash={stashPrompt.stash}
          busy={branchBusy}
          onCancel={() => closeDialog(setStashPrompt, stashOpenerRef)}
          onConfirm={(message) => {
            setStashPrompt(null);
            void changeStash(stashPrompt.stash ? "drop" : "push", stashOpenerRef.current, stashPrompt.stash, message);
          }}
        />
      )}
      {keepSide && (
        // Modal, opened on Cancel; Escape presses Cancel (key handler above). Nothing is written before the confirmation.
        <dialog className="dialog" aria-labelledby="keep-side-title" aria-describedby="keep-side-body" ref={showModal}>
          <h2 id="keep-side-title">Keep the {keepSide.side} side?</h2>
          <div id="keep-side-body" className="conflict-confirm">
            <p>
              {keepSide.submodule && keepSide.version.kind === "deleted" ? <>The {keepSide.side} side deleted the submodule <code>{keepSide.path}</code>: GitMiro removes it from the index. The submodule's folder is not changed.</>
                : keepSide.version.kind === "deleted" ? <>The {keepSide.side} side deleted <code>{keepSide.path}</code>: GitMiro deletes it from the working tree.</>
                : keepSide.version.kind === "submodule" ? <>GitMiro keeps submodule commit <code>{keepSide.version.content}</code> for <code>{keepSide.path}</code>. The submodule's folder is not changed.</>
                  : <>GitMiro replaces <code>{keepSide.path}</code> in the working tree with its {keepSide.side} version.</>}
            </p>
            <p>The result is then staged: the conflict is resolved in the index, ready to commit.</p>
            <p className="muted">Nothing is changed if the file or its index entries changed since the conflict was loaded.
              {!keepSide.submodule && <> Whatever the working tree holds at this path now, including edits made by hand, is first moved to the Git folder (<code>gitmiro/conflict-backups</code>), where it can be restored.</>}</p>
          </div>
          <footer>
            <button className="button button-secondary" type="button" data-cancel autoFocus onClick={() => closeDialog(setKeepSide, keepSideOpenerRef)}>Cancel</button>
            <button className="button button-primary" type="button" disabled={changingStatus || committing} onClick={() => resolveConflict(keepSide)}>
              {keepSide.version.kind === "deleted" ? "Delete and stage" : `Keep ${keepSide.side} and stage`}
            </button>
          </footer>
        </dialog>
      )}
      {branchPrompt && (
        <BranchDialog
          prompt={branchPrompt}
          busy={changingStatus || committing}
          progress={activity}
          onChange={(change) => setBranchPrompt({ ...branchPrompt, ...change })}
          onCancel={cancelBranchAction}
          onConfirm={() => void confirmBranchAction()}
          onReload={() => {
            focusTargetRef.current = () => document.getElementById("branch-cancel");
            void readBranchPrompt({ ...branchPrompt, snapshot: null, readError: null, error: null });
          }}
        />
      )}
      {operationPrompt && (
        <OperationDialog
          prompt={operationPrompt}
          state={operation}
          noIdentity={!repository || !hasIdentity(repository.commit)}
          onChange={(change) => setOperationPrompt((prompt) => prompt && { ...prompt, ...change })}
          onCancel={() => closeDialog(setOperationPrompt, operationOpenerRef)}
          onConfirm={() => void confirmOperation()}
          onReload={() => {
            document.getElementById("operation-cancel")?.focus(); // Check again is about to go
            void readOperationPrompt({ ...operationPrompt, preparation: null, error: null, acknowledged: false });
          }}
        />
      )}
      {remotePrompt && (
        <RemoteDialog
          prompt={remotePrompt}
          busy={changingStatus || committing}
          progress={activity}
          onChange={(change) => setRemotePrompt({ ...remotePrompt, ...change })}
          onCancel={() => closeDialog(setRemotePrompt, remoteOpenerRef)}
          onConfirm={() => void confirmRemoteAction()}
          onReload={() => {
            focusTargetRef.current = () => document.getElementById("remote-cancel");
            void readRemotePrompt({ ...remotePrompt, snapshot: null, readError: null, error: null });
          }}
        />
      )}
      {fetchPrompt && (
        <FetchDialog
          prompt={fetchPrompt}
          busy={fetching || syncNetworkBusy}
          onPrune={(prune) => setFetchPrompt({ ...fetchPrompt, prune })}
          onCancel={() => closeDialog(setFetchPrompt, fetchOpenerRef)}
          onConfirm={() => void startFetch(fetchPrompt)}
          onReload={() => {
            focusTargetRef.current = () => document.getElementById("fetch-dialog-cancel");
            void readFetchPrompt(newFetchPrompt(fetchPrompt.remote));
          }}
        />
      )}
      {identityPrompt && (
        // A modal <dialog>: the page behind is inert and Tab never reaches it. Escape is handled with the other keys.
        <dialog className="dialog" aria-labelledby="identity-title" ref={showModal}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!identityPrompt.name.trim() || !identityPrompt.email.trim()) {
                setIdentityError("Name and email are required.");
                return;
              }
              void commitChanges(
                { name: identityPrompt.name, email: identityPrompt.email },
                identityPrompt.save,
              );
            }}
          >
            <h2 id="identity-title">Commit author</h2>
            <label htmlFor="author-name">Name</label>
            <input id="author-name" value={identityPrompt.name} onChange={(event) => setIdentityPrompt({ ...identityPrompt, name: event.target.value })} />
            <label htmlFor="author-email">Email</label>
            <input id="author-email" type="email" value={identityPrompt.email} onChange={(event) => setIdentityPrompt({ ...identityPrompt, email: event.target.value })} />
            <label className="amend-option">
              <input type="checkbox" checked={identityPrompt.save} onChange={(event) => setIdentityPrompt({ ...identityPrompt, save: event.target.checked })} />
              Save identity globally
            </label>
            {identityError && <p className="error-message" role="alert">{identityError}</p>}
            <footer>
              <button className="button button-secondary" type="button" data-cancel disabled={committing} onClick={() => closeDialog(setIdentityPrompt, identityOpenerRef)}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={committing}>Continue</button>
            </footer>
          </form>
        </dialog>
      )}
      {clonePrompt && (
        <dialog id="clone-dialog" className="dialog" aria-labelledby="clone-title" ref={showModal}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void cloneRepository();
            }}
          >
            <h2 id="clone-title">Clone a repository</h2>
            <label htmlFor="clone-source">Repository URL or path</label>
            <input
              id="clone-source"
              value={clonePrompt.source}
              placeholder="https://host/owner/repository.git"
              disabled={cloning}
              spellCheck={false}
              onChange={(event) => {
                const source = event.target.value;
                setCloneError(null);
                // The folder follows the source until the user types a name of their own.
                const following = !clonePrompt.folder || clonePrompt.folder === cloneFolderName(clonePrompt.source);
                const folder = following ? cloneFolderName(source) : clonePrompt.folder;
                setClonePrompt({ ...clonePrompt, source, folder });
              }}
            />
            <label htmlFor="clone-parent">Clone into</label>
            <div className="clone-parent">
              <input
                id="clone-parent"
                value={clonePrompt.parent}
                disabled={cloning}
                spellCheck={false}
                onChange={(event) => {
                  setCloneError(null);
                  setClonePrompt({ ...clonePrompt, parent: event.target.value });
                }}
              />
              <button className="button button-secondary" type="button" disabled={cloning} onClick={() => void chooseCloneParent()}>
                Browse…
              </button>
            </div>
            <label htmlFor="clone-folder">Folder name</label>
            <input
              id="clone-folder"
              value={clonePrompt.folder}
              disabled={cloning}
              spellCheck={false}
              onChange={(event) => {
                setCloneError(null);
                setClonePrompt({ ...clonePrompt, folder: event.target.value });
              }}
            />
            <label className="amend-option">
              <input
                type="checkbox"
                checked={clonePrompt.submodules}
                disabled={cloning}
                onChange={(event) => setClonePrompt({ ...clonePrompt, submodules: event.target.checked })}
              />
              Clone submodules recursively
            </label>
            {cloneError && <p id="clone-error" className="error-message" tabIndex={-1}>{cloneError}</p>}
            <footer>
              {/* Inside the dialog, since the titlebar status is inert behind it; always rendered so the change is announced. */}
              <p id="clone-progress" className="clone-progress" role="status" tabIndex={-1}>
                {cloning ? "Cloning, this can take a while…" : ""}
              </p>
              {/* While cloning it stops Git, which removes the partial clone; only a click does that, never Escape. */}
              <button
                className="button button-secondary"
                type="button"
                data-cancel={cloning ? undefined : ""}
                onClick={() => (cloningRef.current ? void invoke("cancel_clone") : closeDialog(setClonePrompt, cloneOpenerRef))}
              >
                Cancel
              </button>
              <button className="button button-primary" type="submit" disabled={cloning}>{cloning ? "Cloning…" : "Clone"}</button>
            </footer>
          </form>
        </dialog>
      )}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {barWindow === "actions" ? <QuickActions actions={quickActions} onClose={() => setBarWindow(null)} />
        : barWindow && "signOff" in barWindow ? <SignOffDialog signOff={barWindow.signOff} onSave={saveSignOff} onClose={() => setBarWindow(null)} />
        : barWindow && <AuthorDialog identities={barWindow.identities} onSave={saveIdentities} onClose={() => setBarWindow(null)} />}
    </>
  );
});

/** The window: its title bar, which holds the tabs, and the page of each. */
function App() {
  const { settings, notice } = useWindowSettings();
  const [recentRepositories, setRecentRepositories] = useState(readRecentRepositories);
  const [statusLine, setStatusLine] = useState<HTMLElement | null>(null);
  const [bottomBar, setBottomBar] = useState<HTMLElement | null>(null);
  const [tabs, setTabs] = useState<Tabs | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // As the last change left them: another one can come before they are drawn.
  const tabsRef = useRef<Tabs | null>(null);
  const [host] = useState<TabHost>(() => ({
    pages: new Map(),
    hold(id, path) {
      change((tabs) => holdRepository(tabs, id, path));
      const list = tabsRef.current?.list ?? [];
      // This tab was closed meanwhile.
      if (!list.some((tab) => tab.path === path)) void invoke("close_repository", { path });
      return list.some((tab) => tab.id === id);
    },
    open: (path) => change((tabs) => openTab(tabs, path)),
    clone() {
      flushSync(() => change((tabs) => openTab(tabs)));
      host.pages.get(tabsRef.current!.selected)?.clone();
    },
    settings: () => setSettingsOpen(true),
  }));
  const title = nameOf(tabs?.list.find(({ id }) => id === tabs.selected)?.path ?? null);

  // Only refs and setters are used, here and in `close`: those of the first render stay valid.
  function change(next: (tabs: Tabs) => Tabs) {
    if (!tabsRef.current) return;
    tabsRef.current = next(tabsRef.current);
    setTabs(tabsRef.current);
    keepTabs(tabsRef.current);
  }

  async function close(id: number) {
    const page = host.pages.get(id); // none before it shows
    const path = tabsRef.current?.list.find((tab) => tab.id === id)?.path;
    let closed = await page?.leave() ?? true;
    try {
      // Whatever its page knows: Rust keeps it open when the window is loaded again.
      if (closed && path) await invoke("close_repository", { path });
    } catch (error) {
      page?.say(String(error));
      closed = false;
    }
    flushSync(() => change((tabs) => closed ? closeTab(tabs, id) : selectTab(tabs, id))); // what keeps it is said on its page
  }

  const say = (text: string) => host.pages.get(tabsRef.current?.selected ?? 0)?.say(text);

  function closeSettings() {
    flushSync(() => setSettingsOpen(false));
    // The button that opened them can be gone: its page showed the repository that it was opening.
    if (document.activeElement === document.body) document.getElementById("open-settings")?.focus();
  }

  useEffect(() => {
    void invoke<string | null>("folder_argument").catch(() => null).then((folder) => {
      if (tabsRef.current) return; // React runs effects twice in development
      tabsRef.current = readTabs(folder);
      change((tabs) => tabs);
    });
    function handleKey(event: globalThis.KeyboardEvent) {
      const { key, ctrlKey, metaKey, shiftKey, altKey, repeat } = event;
      if (shortcutOf(event) === "settings" && !document.querySelector("dialog[open]")) return setSettingsOpen(true);
      const command = (ctrlKey || metaKey) && !shiftKey && !altKey ? key.toLowerCase() : "";
      // Option and an arrow move by a word on macOS.
      const arrows = altKey && !ctrlKey && !metaKey && !shiftKey && !navigator.platform.startsWith("Mac");
      const step = arrows ? { ArrowLeft: -1, ArrowRight: 1 }[key] : key === "Tab" && ctrlKey && !metaKey && !altKey ? (shiftKey ? -1 : 1) : undefined;
      if (command !== "t" && command !== "w" && !step) return;
      // Even when nothing is done here: macOS closes the window for a Cmd+W that is left to it.
      event.preventDefault();
      if (document.querySelector("dialog[open]")) return;
      if (step) change((tabs) => stepTab(tabs, step));
      else if (repeat) return; // one tab for each press
      else if (command === "t") change((tabs) => openTab(tabs));
      else if (tabsRef.current) void close(tabsRef.current.selected);
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => void getCurrentWindow().setTitle(`GitMiro - ${title}`), [title]);

  // Why the settings are not those of the file.
  useEffect(() => {
    if (tabs && notice) say(notice);
  }, [!tabs]);

  useEffect(() => {
    try {
      localStorage.setItem(RECENT_REPOSITORIES_KEY, JSON.stringify(recentRepositories));
    } catch {
      // Recent paths are a convenience; unavailable storage must not block opening a repository.
    }
  }, [recentRepositories]);

  return (
    <main className="app-shell" aria-label="GitMiro" data-lines={settings.lines_height}>
      <header className="titlebar">
        <Icon name="logo_branch" size={22} />
        {tabs && (
          <TabBar
            tabs={tabs}
            onSelect={(id) => change((tabs) => selectTab(tabs, id))}
            onClose={close}
            onMove={(from, to) => change((tabs) => ({ ...tabs, list: moved(tabs.list, from, to) }))}
            onNew={() => change((tabs) => openTab(tabs))}
          />
        )}
        {navigator.platform.startsWith("Win") && <WindowButtons />}
      </header>
      {/* The first dialog of the document: Escape answers the first one that is open, and this one opens above the others. */}
      <Credentials />
      {settingsOpen && <SettingsDialog onSaved={() => say("Settings saved")} onClose={closeSettings} />}
      {/* In the order the tabs were made: a page that moves in the document loses the focus and how far it is scrolled. */}
      {tabs?.list.filter(({ seen }) => seen).sort((one, other) => one.id - other.id).map(({ id, path }) => (
        <TabPage id={id} shown={id === tabs.selected} key={id}>
          <RepositoryTab
            id={id}
            start={path}
            shown={id === tabs.selected}
            statusLine={statusLine}
            bottomBar={bottomBar}
            recentRepositories={recentRepositories}
            setRecentRepositories={setRecentRepositories}
            tabs={host}
          />
        </TabPage>
      ))}
      <footer className="bottom-bar">
        <div className="bottom-bar-page" ref={setBottomBar} />
        <p className="activity" role="status" ref={setStatusLine} />
        <Updates />
      </footer>
    </main>
  );
}

export default App;
