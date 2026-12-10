// #530, slice 2b: the client side of the read-only T3 Code thread view.
// Pure helpers (which rows show, short durations) and the hook that reads one thread:
// a snapshot from `GET /api/t3/threads/:id`, then each `thread` event of its stream.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api, isAbort } from '../api';
import { isObserver } from './uiTelemetry';
import { formatT3Duration, type T3OverviewView, type T3SyncStatusView, type T3ThreadView, type T3TimelineRow, type T3ToolRow, type T3TurnFold, type T3WorkGroup } from '../../shared/t3-chat';
import type { T3ChatMessages } from '../i18n/t3chat.en';

/** How many tool rows an opened work group shows before « + N more » (T3 Code shows a short list too). */
export const T3_GROUP_VISIBLE_TOOLS = 6;

/**
 * The folds that hold exactly one work group and nothing else, by fold id. Such a fold is one row
 * (« Worked for 2m 54s · Ran 2 commands ») that opens straight to the command rows: its group has no row of its own.
 */
export function singleGroupFolds(rows: readonly T3TimelineRow[]): Map<string, T3WorkGroup> {
  const groups = new Map<string, T3WorkGroup>();
  for (const row of rows) if (row.kind === 'work-group') groups.set(row.id, row);
  const single = new Map<string, T3WorkGroup>();
  for (const row of rows) {
    if (row.kind !== 'turn-fold' || row.rowIds.length !== 1) continue;
    const group = groups.get(row.rowIds[0]!);
    if (group) single.set(row.id, group);
  }
  return single;
}

/**
 * The rows on screen: a closed turn fold hides the rows it lists (`rowIds`); an opened one shows them in place.
 * A fold with one work group only never shows that group as a row: the fold itself opens to its commands.
 * Rows keep the server's order, so opening a fold never moves the rows above it.
 */
export function visibleT3Rows(rows: readonly T3TimelineRow[], openFolds: ReadonlySet<string>): T3TimelineRow[] {
  const hidden = new Set<string>();
  const single = singleGroupFolds(rows);
  for (const row of rows) {
    if (row.kind !== 'turn-fold') continue;
    if (single.has(row.id)) hidden.add(single.get(row.id)!.id);
    else if (!openFolds.has(row.id)) for (const id of row.rowIds) hidden.add(id);
  }
  return rows.filter(row => !hidden.has(row.id));
}

// Words (#530 slice 2c): the server sends row data; these build the titles in the Board's language.
// A row without data (an older server) or a kind this client does not know keeps the server's English text.

export function t3ToolTitle(tool: T3ToolRow, c: T3ChatMessages): string {
  const words = tool.words;
  switch (words?.kind) {
    case 'command': return c.command(words.program, words.status);
    case 'file-change': return c.fileChange(words.name, words.status);
    case 'file-search': return c.fileSearch(words.pattern);
    case 'web-search': return c.webSearch;
    case 'named': return c.named(words.name, words.failed);
    default: return tool.label;
  }
}

export function t3GroupSummary(group: T3WorkGroup, c: T3ChatMessages): string {
  if (!group.counts?.length) return group.summary;
  const clauses = group.counts.map(count => c.count(count));
  return clauses.every((clause): clause is string => clause !== null) ? c.join(clauses) : group.summary;
}

/** The running tool while one runs (« Running npm »), the one call's title, else the counts, as the server does. */
export function t3GroupTitle(group: T3WorkGroup, c: T3ChatMessages): string {
  const running = group.tools.filter(tool => tool.status === 'running');
  if (running.length > 0) return t3ToolTitle(running.at(-1)!, c);
  if (group.tools.length === 1) return t3ToolTitle(group.tools[0]!, c);
  return t3GroupSummary(group, c);
}

export function t3FoldTitle(fold: T3TurnFold, c: T3ChatMessages): string {
  if (fold.durationMs === undefined) return fold.label;
  const duration = fold.durationMs === null ? null : c.duration(formatT3Duration(fold.durationMs));
  return fold.status === 'stopped' ? c.stopped(duration) : c.worked(duration);
}

/** « 3.5s », « 2m 54s », « 1h 4m »: the length of a work group, as T3 Code words it. */
export function shortDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 10_000) return `${Math.max(0.1, Math.round(ms / 100) / 10)}s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export type T3ThreadRead =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  | { status: 'ready'; view: T3ThreadView };

/** A « not connected » page reads the snapshot again this often while it is visible, so a token stored later shows without a reload. */
export const T3_NOT_CONNECTED_POLL_MS = 30_000;

/**
 * Reads one thread and follows it. The stream is not opened in observer mode (the server keeps it silent there) and
 * not when the snapshot says « not connected »: the server would only answer the same state again. Instead, a
 * « not connected » page reads the snapshot again every 30 s while the tab is visible (never in observer mode), and
 * stops once connected or when the page closes.
 */
export function useT3Thread(threadId: string): { read: T3ThreadRead; retry: () => void } {
  const [read, setRead] = useState<T3ThreadRead>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let source: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let reading = false;
    let closed = false;
    const observer = observerSafe();
    setRead({ status: 'loading' });
    const stopPoll = () => { if (poll) clearInterval(poll); poll = null; };
    const follow = () => {
      if (observer || source) return;
      try { source = new EventSource(api.t3ThreadEventsUrl(threadId)); } catch { return; }
      source.addEventListener('thread', event => {
        let next: T3ThreadView | null = null;
        try { next = JSON.parse((event as MessageEvent<string>).data) as T3ThreadView; } catch { return; }
        if (!closed && next?.threadId === threadId) setRead({ status: 'ready', view: next });
      });
    };
    const show = (view: T3ThreadView) => {
      if (closed) return;
      setRead({ status: 'ready', view });
      if (view.engine.state === 'connected') { stopPoll(); follow(); return; }
      if (!observer) poll ??= setInterval(again, T3_NOT_CONNECTED_POLL_MS);
    };
    const again = () => {
      if (closed || reading || document.visibilityState !== 'visible') return;
      reading = true;
      // A failed re-read keeps the « not connected » page as it is; the next tick tries again.
      api.t3Thread(threadId, controller.signal).then(show, () => undefined).finally(() => { reading = false; });
    };
    api.t3Thread(threadId, controller.signal).then(show, (error: unknown) => {
      if (!closed && !isAbort(error)) setRead({ status: 'failed', error });
    });
    return () => { closed = true; stopPoll(); controller.abort(); source?.close(); };
  }, [threadId, attempt]);
  return { read, retry: () => setAttempt(value => value + 1) };
}

const observerSafe = () => { try { return isObserver(); } catch { return false; } };

/** Keychain CLI command for an owner to store a T3 Code token with full Studio + provider control. */
export const T3_OPERATE_TOKEN_CMD =
  'security add-generic-password -U -a master-board -s master-board-t3-chat -w "$(~/.t3/bin/t3 auth session issue --scope orchestration:read --scope orchestration:operate --scope providers:manage --ttl 30d --label board-chat-studio --token-only)"';

export type T3OverviewRead =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  | { status: 'ready'; view: T3OverviewView };

/** Connected studio refreshes the thread list this often while visible so running/waiting badges stay current. */
export const T3_STUDIO_POLL_MS = 15_000;

/**
 * Loads projects, threads, providers and connection state for the T3 Studio view.
 * Refreshes periodically while visible (never in observer mode), and exposes instant `refresh` and `reconnect`.
 */
interface SharedOverviewState {
  read: T3OverviewRead;
  reconnecting: boolean;
}

let sharedOverview: SharedOverviewState = { read: { status: 'loading' }, reconnecting: false };
const overviewListeners = new Set<() => void>();
let overviewPoll: ReturnType<typeof setInterval> | null = null;
let overviewInflight: Promise<void> | null = null;
let overviewController: AbortController | null = null;
let overviewPollMs: number | null = null;

function emitOverview() {
  for (const listener of [...overviewListeners]) listener();
}

function setSharedOverview(patch: Partial<SharedOverviewState>) {
  sharedOverview = { ...sharedOverview, ...patch };
  emitOverview();
}

function stopOverviewPoll() {
  if (overviewPoll) clearInterval(overviewPoll);
  overviewPoll = null;
  overviewPollMs = null;
}

function ensureOverviewPoll(delay: number) {
  if (observerSafe() || overviewListeners.size === 0) return;
  if (overviewPoll && overviewPollMs === delay) return;
  stopOverviewPoll();
  overviewPollMs = delay;
  overviewPoll = setInterval(() => {
    if (overviewListeners.size === 0 || overviewInflight || document.visibilityState !== 'visible') return;
    void fetchSharedOverview(false, true);
  }, delay);
}

function fetchSharedOverview(force: boolean, silentFailure = false): Promise<void> {
  if (overviewInflight && !force) return overviewInflight;
  if (force && overviewController) {
    overviewController.abort();
    overviewController = null;
  }
  const controller = new AbortController();
  overviewController = controller;
  const run = api
    .t3Overview(force, controller.signal)
    .then(
      view => {
        if (overviewController === controller) overviewController = null;
        setSharedOverview({ read: { status: 'ready', view } });
        const delay = view.engine.state === 'connected' ? T3_STUDIO_POLL_MS : T3_NOT_CONNECTED_POLL_MS;
        ensureOverviewPoll(delay);
      },
      (error: unknown) => {
        if (overviewController === controller) overviewController = null;
        if (!isAbort(error) && !silentFailure) setSharedOverview({ read: { status: 'failed', error } });
      },
    )
    .finally(() => {
      if (overviewInflight === run) overviewInflight = null;
    });
  overviewInflight = run;
  return run;
}

function subscribeOverview(listener: () => void) {
  const wasEmpty = overviewListeners.size === 0;
  overviewListeners.add(listener);
  if (wasEmpty) {
    if (sharedOverview.read.status === 'ready') {
      const delay = sharedOverview.read.view.engine.state === 'connected' ? T3_STUDIO_POLL_MS : T3_NOT_CONNECTED_POLL_MS;
      ensureOverviewPoll(delay);
      if (!overviewInflight) void fetchSharedOverview(false, true);
    } else {
      void fetchSharedOverview(false, false);
    }
  }
  return () => {
    overviewListeners.delete(listener);
    if (overviewListeners.size === 0) {
      stopOverviewPoll();
      overviewController?.abort();
      overviewController = null;
    }
  };
}

export function getLatestT3Overview(): T3OverviewView | null {
  return sharedOverview.read.status === 'ready' ? sharedOverview.read.view : null;
}

export function useT3Overview(): {
  read: T3OverviewRead;
  reconnecting: boolean;
  refresh: (force?: boolean) => void;
  reconnect: () => Promise<void>;
} {
  const state = useSyncExternalStore(subscribeOverview, () => sharedOverview, () => sharedOverview);

  const refresh = useCallback((force = true) => {
    void fetchSharedOverview(force, false);
  }, []);

  const reconnect = useCallback(async () => {
    setSharedOverview({ reconnecting: true });
    try {
      const view = await api.t3Reconnect();
      setSharedOverview({ read: { status: 'ready', view }, reconnecting: false });
      const delay = view.engine.state === 'connected' ? T3_STUDIO_POLL_MS : T3_NOT_CONNECTED_POLL_MS;
      ensureOverviewPoll(delay);
    } catch (error) {
      setSharedOverview({ read: { status: 'failed', error }, reconnecting: false });
    }
  }, []);

  return { read: state.read, reconnecting: state.reconnecting, refresh, reconnect };
}

/**
 * Reads the observer-safe T3 Code version & baseline sync status (`GET /api/t3/sync-status`).
 * Never throws or shifts layout on error: returns null until loaded.
 */
export function useT3SyncStatus(): {
  syncStatus: T3SyncStatusView | null;
  refreshSyncStatus: (force?: boolean) => void;
} {
  const [syncStatus, setSyncStatus] = useState<T3SyncStatusView | null>(null);
  const [seq, setSeq] = useState(0);
  const [forceNext, setForceNext] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .t3SyncStatus(forceNext, controller.signal)
      .then(
        view => {
          if (!controller.signal.aborted) setSyncStatus(view);
        },
        () => undefined,
      );
    return () => controller.abort();
  }, [seq, forceNext]);

  const refreshSyncStatus = useCallback((force = true) => {
    setForceNext(force);
    setSeq(value => value + 1);
  }, []);

  return { syncStatus, refreshSyncStatus };
}


// ---------------------------------------------------------------------------
// Persisted Sub-agent update visibility & dismissal (shared across Studio + Side Channel)
// ---------------------------------------------------------------------------

const HIDE_SUBAGENT_KEY = 'mb.t3.hideSubagentUpdates.v2';
const DISMISSED_SUBAGENT_KEY = 'mb.t3.dismissedSubagentIds.v1';

export interface T3SubagentPrefsSnapshot {
  hideAll: boolean;
  dismissedIds: ReadonlySet<string>;
}

function readHideSubagents(): boolean {
  try {
    return window.localStorage.getItem(HIDE_SUBAGENT_KEY) !== '0';
  } catch {
    return true;
  }
}

function readDismissedIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_SUBAGENT_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string').slice(-400)) : new Set();
  } catch {
    return new Set();
  }
}

let subagentPrefs: T3SubagentPrefsSnapshot =
  typeof window === 'undefined'
    ? { hideAll: true, dismissedIds: new Set() }
    : { hideAll: readHideSubagents(), dismissedIds: readDismissedIds() };

const subagentPrefListeners = new Set<() => void>();

function emitSubagentPrefs() {
  for (const fn of [...subagentPrefListeners]) fn();
}

export function setHideSubagentUpdates(hide: boolean): void {
  subagentPrefs = { ...subagentPrefs, hideAll: hide };
  try {
    window.localStorage.setItem(HIDE_SUBAGENT_KEY, hide ? '1' : '0');
  } catch {
    // Best effort
  }
  emitSubagentPrefs();
}

export function dismissSubagentUpdate(rowId: string): void {
  const next = new Set(subagentPrefs.dismissedIds);
  next.add(rowId);
  subagentPrefs = { ...subagentPrefs, dismissedIds: next };
  try {
    window.localStorage.setItem(DISMISSED_SUBAGENT_KEY, JSON.stringify([...next].slice(-400)));
  } catch {
    // Best effort
  }
  emitSubagentPrefs();
}

export function restoreAllSubagentUpdates(rowIds?: readonly string[]): void {
  const next = new Set(subagentPrefs.dismissedIds);
  if (rowIds && rowIds.length > 0) {
    for (const id of rowIds) next.delete(id);
  } else {
    next.clear();
  }
  subagentPrefs = { hideAll: false, dismissedIds: next };
  try {
    window.localStorage.setItem(HIDE_SUBAGENT_KEY, '0');
    window.localStorage.setItem(DISMISSED_SUBAGENT_KEY, JSON.stringify([...next].slice(-400)));
  } catch {
    // Best effort
  }
  emitSubagentPrefs();
}

export function getSubagentUpdatesPrefs(): T3SubagentPrefsSnapshot {
  return subagentPrefs;
}

function subscribeSubagentPrefs(listener: () => void): () => void {
  subagentPrefListeners.add(listener);
  return () => {
    subagentPrefListeners.delete(listener);
  };
}

export function useT3SubagentPrefs(): T3SubagentPrefsSnapshot {
  return useSyncExternalStore(subscribeSubagentPrefs, getSubagentUpdatesPrefs, getSubagentUpdatesPrefs);
}
