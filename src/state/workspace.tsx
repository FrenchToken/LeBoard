import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { AgentPreferences, AgentPreferencesPatch, AgentSession, Ticket, WorkspaceSnapshot, WorkThread } from '../../shared/contracts';
import { api, ApiFailure, isAbort } from '../api';
import { knownParam, mergeSections } from '../../shared/sections';
import { setReferenceTickets } from '../lib/references';
import {
  NO_PENDING, NO_PREFERENCES, changeFields, entryKey, overlayPreferences, reducePreferences, sameChat, type PreferenceEvent, type PreferenceState,
} from './preferences';

const POLL_MS = 15_000;

/** Same sections (by reference: unchanged ones are reused) and same small fields. */
function sameSnapshot(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof WorkspaceSnapshot>;
  for (const key of keys) {
    if (a[key] === b[key]) continue;
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) return false;
  }
  return true;
}
const DISCOVERY_POLL_MS = 1_000;

export { NO_PREFERENCES } from './preferences';

export interface WorkspaceState {
  snapshot: WorkspaceSnapshot | null;
  status: 'loading' | 'ready' | 'error';
  error: ApiFailure | null;
  refreshing: boolean;
  receivedAt: number | null;
  /** When the read that produced `snapshot` started: what it shows is at least this recent. */
  readStartedAt?: number | null;
}

/**
 * One snapshot request at a time. The next poll is scheduled only after the
 * previous one settles, and polling pauses while the tab is hidden.
 *
 * `base` is the server's snapshot as read (plus merged tickets); what is shown
 * is `base` with local preference changes laid over it (see ./preferences).
 * Exported for behavioural tests; the app creates it through WorkspaceProvider.
 */
export class WorkspaceStore {
  private state: WorkspaceState = { snapshot: null, status: 'loading', error: null, refreshing: false, receivedAt: null, readStartedAt: null };
  private listeners = new Set<() => void>();
  private inflight: Promise<void> | null = null;
  private queued: { refresh: boolean; promise: Promise<void> } | null = null;
  /** Sequence of the latest snapshot request, and the last one that predates a confirmed mutation. */
  private requestSeq = 0;
  private mutationSeq = 0;
  private controller: AbortController | null = null;
  private timer: number | undefined;
  private generation = 0;
  private started = false;
  private lastWake = 0;
  private base: WorkspaceSnapshot | null = null;
  /** Hashes of the sections in `base`, as the server last sent them; null reads everything. */
  private known: Record<string, string> | null = null;
  private preferences: PreferenceState = NO_PENDING;
  private preferenceSeq = 0;
  /** The last preference request per chat entry: the next one waits for it. */
  private sending = new Map<string, Promise<void>>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = () => this.state;

  private set(patch: Partial<WorkspaceState>) {
    this.state = { ...this.state, ...patch };
    // #358: `#350` in any Markdown shows the title of a ticket this snapshot holds (set before any view reads it).
    if (patch.snapshot?.tickets) setReferenceTickets(patch.snapshot.tickets);
    this.listeners.forEach(listener => listener());
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.lastWake = Date.now();
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('focus', this.onWake);
    window.addEventListener('online', this.onWake);
    void this.load(false);
  }

  stop() {
    this.started = false;
    this.generation += 1;
    window.clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('focus', this.onWake);
    window.removeEventListener('online', this.onWake);
    this.controller?.abort();
    this.controller = null;
    this.inflight = null;
    this.queued = null;
  }

  private onVisibility = () => {
    if (document.visibilityState !== 'visible') {
      window.clearTimeout(this.timer);
      return;
    }
    this.onWake();
  };

  private onWake = () => {
    if (!this.started || document.visibilityState === 'hidden') return;
    // A return from GitHub commonly emits both visibility and focus. Read once,
    // after any older request, rather than receiving the same cached snapshot.
    if (Date.now() - this.lastWake >= 5_000) {
      this.lastWake = Date.now();
      void this.load(true, true);
    } else if (!this.inflight) this.schedule();
  };

  private schedule() {
    window.clearTimeout(this.timer);
    if (!this.started || document.visibilityState === 'hidden') return;
    // Sooner while the server's first native discovery is still running; the usual interval once it is done.
    const delay = this.state.snapshot?.discoveryPending ? DISCOVERY_POLL_MS : POLL_MS;
    this.timer = window.setTimeout(() => { void this.load(false); }, delay);
  }

  /**
   * `fresh` guarantees a read that starts after this call: an in-flight request
   * may predate a mutation, so a follow-up read is queued behind it.
   */
  load(refresh: boolean, fresh = false): Promise<void> {
    if (this.inflight) {
      if (!refresh && !fresh) return this.inflight;
      if (this.queued) {
        this.queued.refresh ||= refresh;
        return this.queued.promise;
      }
      const generation = this.generation;
      const entry: { refresh: boolean; promise: Promise<void> } = { refresh, promise: Promise.resolve() };
      entry.promise = this.inflight.then(() => {
        if (generation !== this.generation) return;
        this.queued = null;
        return this.load(entry.refresh);
      });
      this.queued = entry;
      return entry.promise;
    }
    const generation = this.generation;
    const promise = this.fetch(refresh, generation).finally(() => {
      if (generation !== this.generation) return;
      this.inflight = null;
      this.schedule();
    });
    this.inflight = promise;
    return promise;
  }

  /**
   * Records a mutation the server has confirmed. Any snapshot request that
   * started before this point is older than the mutation and must not replace
   * the confirmed state; a fresh read is requested instead.
   */
  confirmMutation(): Promise<void> {
    this.mutationSeq = this.requestSeq;
    return this.load(false, true);
  }

  private async fetch(refresh: boolean, generation: number) {
    window.clearTimeout(this.timer);
    const seq = ++this.requestSeq;
    const startedAt = Date.now();
    const controller = new AbortController();
    this.controller = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, refresh ? 90_000 : 45_000);
    this.set({ refreshing: true });
    try {
      let response = await api.workspace(refresh, controller.signal, knownParam(this.known));
      let merged = mergeSections<WorkspaceSnapshot>(this.base, response);
      // The server left out a section this store no longer holds: read everything once.
      if (!merged) { response = await api.workspace(refresh, controller.signal); merged = mergeSections<WorkspaceSnapshot>(null, response); }
      if (!merged) throw new Error('Incomplete workspace read.');
      const snapshot = merged;
      if (generation !== this.generation) return;
      if (seq <= this.mutationSeq) {
        // Started before a confirmed mutation: keep the newer local state.
        this.set({ refreshing: false });
        return;
      }
      this.known = response.sectionHashes ?? null;
      // Nothing changed: keep the same objects, so no view recomputes what it shows.
      if (this.base && sameSnapshot(this.base, snapshot)) {
        this.set({ status: 'ready', error: null, refreshing: false, receivedAt: Date.now(), readStartedAt: startedAt });
        return;
      }
      this.base = snapshot;
      this.preferences = reducePreferences(this.preferences, { type: 'snapshot', sessions: snapshot.sessions });
      this.set({ snapshot: overlayPreferences(this.preferences, snapshot), status: 'ready', error: null, refreshing: false, receivedAt: Date.now(), readStartedAt: startedAt });
    } catch (error) {
      if (generation !== this.generation) return;
      const failure = error instanceof ApiFailure
        ? error
        : new ApiFailure(timedOut ? 'The local server takes too long to respond.' : 'The local server is not responding.', timedOut || isAbort(error) ? 'TIMEOUT' : 'NETWORK', 0);
      this.set({ status: this.state.snapshot ? 'ready' : 'error', error: failure, refreshing: false });
    } finally {
      window.clearTimeout(timeout);
      if (this.controller === controller) this.controller = null;
    }
  }

  /** Applies a ticket returned by the server, keeping links the task endpoint does not compute. */
  mergeTicket(ticket: Ticket) {
    const snapshot = this.base;
    if (!snapshot) return;
    // Moves return the canonical repository ticket; an older entry may still sit under one of its aliases.
    const same = (item: Ticket) => item.id === ticket.id || (ticket.aliases ?? []).includes(item.id);
    const existing = snapshot.tickets.find(same);
    const merged = { ...ticket, threadIds: existing?.threadIds ?? ticket.threadIds };
    const tickets = existing ? snapshot.tickets.filter(item => item === existing || !same(item)).map(item => (item === existing ? merged : item)) : [merged, ...snapshot.tickets];
    // GitHub statuses live in each project; only local tasks extend the shared status list.
    const statuses = ticket.source !== 'local' || snapshot.statuses.includes(ticket.status) ? snapshot.statuses : [...snapshot.statuses, ticket.status];
    this.base = { ...snapshot, tickets, statuses };
    // The local merge is not what the server hashed: read tickets in full next time.
    if (this.known) { const { tickets: _tickets, statuses: _statuses, ...rest } = this.known; this.known = rest; }
    this.set({ snapshot: overlayPreferences(this.preferences, this.base) });
    void this.confirmMutation();
  }

  /** Local preference state, for tests and diagnostics. */
  getPreferences = () => this.preferences;

  private dispatch(event: PreferenceEvent) {
    this.preferences = reducePreferences(this.preferences, event);
    if (this.base) this.set({ snapshot: overlayPreferences(this.preferences, this.base) });
  }

  /**
   * Shown at once; sent after any earlier change to the same chat has settled,
   * so the server applies changes in the order you made them. The outcome
   * settles only this change's layer. A refusal is thrown to the caller.
   */
  setPreferences(id: string, change: AgentPreferencesPatch): Promise<AgentPreferences> {
    const shown = this.state.snapshot?.sessions.find(item => sameChat(item, [id]));
    const key = entryKey(this.preferences, id, shown);
    const current: AgentPreferences = { ...NO_PREFERENCES, ...shown?.preferences };
    const seq = ++this.preferenceSeq;
    this.dispatch({ type: 'change', key, id, seq, fields: changeFields(current, change, new Date().toISOString()) });

    const previous = this.sending.get(key) ?? Promise.resolve();
    const outcome = previous.then(() => api.agentPreferences(id, change)).then(
      result => {
        this.dispatch({ type: 'confirm', key, seq, canonicalId: result.canonicalId, preferences: result.preferences });
        void this.confirmMutation();
        return result.preferences;
      },
      error => {
        this.dispatch({ type: 'refuse', key, seq });
        throw error;
      },
    );
    const done: Promise<void> = outcome.then(() => undefined, () => undefined);
    this.sending.set(key, done);
    void done.then(() => { if (this.sending.get(key) === done) this.sending.delete(key); });
    return outcome;
  }
}

export interface WorkspaceIndex {
  tickets: Map<string, Ticket>;
  sessions: Map<string, AgentSession>;
  threads: Map<string, WorkThread>;
}

function buildIndex(snapshot: WorkspaceSnapshot | null): WorkspaceIndex {
  return {
    // Earlier project-item IDs (old links, threads) resolve to the canonical repository ticket.
    // Aliases go first so a real ticket ID always wins over an alias.
    tickets: new Map([
      ...(snapshot?.tickets.flatMap(ticket => (ticket.aliases ?? []).map(alias => [alias, ticket] as const)) ?? []),
      ...(snapshot?.tickets.map(ticket => [ticket.id, ticket] as const) ?? []),
    ]),
    sessions: new Map(snapshot?.sessions.flatMap(session => [[session.id, session] as const, ...(session.identity?.aliases ?? []).map(alias => [alias, session] as const)]) ?? []),
    threads: new Map(snapshot?.threads.map(thread => [thread.id, thread]) ?? []),
  };
}

export interface Workspace extends WorkspaceState {
  index: WorkspaceIndex;
  /** A read that starts after this call. */
  reload: () => Promise<void>;
  /** Call once the server has confirmed a mutation: older snapshots can no longer replace it. */
  afterMutation: () => Promise<void>;
  refreshSources: () => Promise<void>;
  /** Applies a confirmed task response and requests a post-mutation read. */
  mergeTicket: (ticket: Ticket) => void;
  /** Board name, pin or promotion: shown at once, kept over stale reads, undone if refused (the error is thrown). */
  setPreferences: (id: string, change: AgentPreferencesPatch) => Promise<AgentPreferences>;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new WorkspaceStore());
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const index = useMemo(() => buildIndex(state.snapshot), [state.snapshot]);
  const value = useMemo<Workspace>(() => ({
    ...state,
    index,
    reload: () => store.load(false, true),
    afterMutation: () => store.confirmMutation(),
    refreshSources: () => store.load(true, true),
    mergeTicket: ticket => store.mergeTicket(ticket),
    setPreferences: (id, change) => store.setPreferences(id, change),
  }), [state, index, store]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceProvider.');
  return value;
}

export function useWorkspaceOptional(): Workspace | null {
  return useContext(WorkspaceContext);
}
