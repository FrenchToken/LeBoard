import { useMemo, useSyncExternalStore } from 'react';
import { privateName } from './privateName';
import { usePrivacy, useReveal, usePrivacyRevision } from './privacy';
import type { WorkAgent, WorkNavigation, WorkSnapshot, WorkStatus, WorkTicket } from '../../shared/work';
import type { Provider } from '../../shared/contracts';
import { api, ApiFailure, toFailure } from '../api';
import { nativeChatStore } from './nativeChat';
import { ticketLabel } from '../../shared/ticket-repositories';
import { shownState } from './workCardAgents';

/*
 * Who works on which ticket, read once and shared by every view: the board's
 * cards, the ticket sheet, the Inbox rows. The server computes each status
 * from explicit assignments and fresh signals; nothing here guesses one.
 */

export interface WorkState {
  /** The last successful read, kept as the server sent it through later failures. */
  snapshot: WorkSnapshot | null;
  /** The latest read failed; cleared by the next success only. Never set by an intentional cancel. */
  failure: ApiFailure | null;
  loading: boolean;
  /** Client time of the last successful read. */
  receivedAt: number | null;
  /** When the next automatic retry after a failure is due; null when none is scheduled. */
  retryAt: number | null;
}

export interface WorkStoreOptions {
  fetch?: (signal: AbortSignal) => Promise<WorkSnapshot>;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  visible?: () => boolean;
  /** Attaches the wake (visible, focus, online) and hide handlers; returns the detach. */
  listen?: (wake: () => void, hide: () => void) => () => void;
  /** Settled poll interval. */
  refreshMs?: number;
  /** Poll interval while the server's first native catalogue is still being read. */
  pendingMs?: number;
  /** A GET that takes longer is aborted and reported as a timeout. */
  timeoutMs?: number;
  /** Retry delays after consecutive failures; the last one repeats. */
  backoffMs?: readonly number[];
  /** After the last subscriber leaves, its read is cancelled only if nobody returns within this delay. */
  releaseMs?: number;
}

/** `required`: asked for explicitly (after a mutation); never cancelled when the last view leaves. */
interface Flight { controller: AbortController; promise: Promise<void>; required: boolean }

const INITIAL: WorkState = { snapshot: null, failure: null, loading: false, receivedAt: null, retryAt: null };

/** The server's first native catalogue is not read yet: assignments are real, activity is still unknown. */
export function workDiscoveryPending(snapshot: WorkSnapshot | null): boolean {
  return snapshot?.discoveryPending === true;
}

function domListen(wake: () => void, hide: () => void) {
  const onVisibility = () => (document.visibilityState === 'hidden' ? hide() : wake());
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
  };
}

/**
 * One GET at a time, shared by every subscriber. A read belongs to the store
 * only while it is `request`: cancelling clears that identity before aborting,
 * so a cancelled read can neither report a failure nor clear its successor.
 * Polls are chained timeouts (never an interval), only while subscribed and
 * visible. Exported for behavioural tests; the app uses `workStore`.
 */
export class WorkStore {
  private state: WorkState = INITIAL;
  private listeners = new Set<() => void>();
  private request: Flight | null = null;
  /** A read promised to start after the current one (see `refresh`). */
  private follow: Promise<void> | null = null;
  private timer: unknown = null;
  private releaseTimer: unknown = null;
  private failures = 0;
  private detach: (() => void) | null = null;
  private readonly fetcher: (signal: AbortSignal) => Promise<WorkSnapshot>;
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly visible: () => boolean;
  private readonly listen: (wake: () => void, hide: () => void) => () => void;
  private readonly refreshMs: number;
  private readonly pendingMs: number;
  private readonly timeoutMs: number;
  private readonly backoffMs: readonly number[];
  private readonly releaseMs: number;

  constructor(options: WorkStoreOptions = {}) {
    this.fetcher = options.fetch ?? (signal => api.work(signal));
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((run, ms) => globalThis.setTimeout(run, ms));
    this.clearTimer = options.clearTimer ?? (handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.visible = options.visible ?? (() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
    this.listen = options.listen ?? domListen;
    this.refreshMs = options.refreshMs ?? 15_000;
    this.pendingMs = options.pendingMs ?? 1_000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.backoffMs = options.backoffMs?.length ? options.backoffMs : [1_000, 2_000, 4_000, 8_000, 15_000];
    this.releaseMs = options.releaseMs ?? 1_000;
  }

  getState = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.activate();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.deactivate();
    };
  };

  /** Joins the read in flight, or starts one unless the last success is recent. Never polls by itself. */
  preload(): Promise<void> {
    if (this.request) return this.request.promise;
    if (this.state.snapshot && !this.state.failure && this.age() < this.interval()) return Promise.resolve();
    return this.start();
  }

  /**
   * A read that starts after this call (after a mutation): queued once behind
   * the read in flight. It survives the last view leaving, may settle with no
   * subscriber, and resolves only once that newer read settled.
   */
  refresh(): Promise<void> {
    const flight = this.request;
    if (!flight) return this.start(true);
    if (this.follow) return this.follow;
    const follow: Promise<void> = flight.promise.then(() => {
      if (this.follow !== follow) return;
      this.follow = null;
      return this.start(true);
    });
    this.follow = follow;
    return follow;
  }

  /** Reads now, joining the read in flight: the retry action, or a wake. */
  retry(): Promise<void> {
    return this.request ? this.request.promise : this.start();
  }

  private put(patch: Partial<WorkState>) {
    const changed = (Object.keys(patch) as (keyof WorkState)[]).some(key => patch[key] !== this.state[key]);
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  private age() {
    return this.state.receivedAt === null ? Infinity : this.now() - this.state.receivedAt;
  }

  private interval() {
    return workDiscoveryPending(this.state.snapshot) ? this.pendingMs : this.refreshMs;
  }

  private start(required = false): Promise<void> {
    if (this.request) {
      // Joined by an explicit read: it started after that call, so it now counts as that read.
      if (required) this.request.required = true;
      return this.request.promise;
    }
    this.cancelTimer();
    const controller = new AbortController();
    const flight: Flight = { controller, promise: Promise.resolve(), required };
    this.request = flight;
    let timedOut = false;
    const timeout = this.setTimer(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    this.put({ loading: true });
    // A fetcher that throws synchronously still settles this read.
    flight.promise = new Promise<WorkSnapshot>(resolve => resolve(this.fetcher(controller.signal))).then(
      snapshot => {
        if (this.request !== flight) return;
        this.request = null;
        this.failures = 0;
        this.put({ snapshot, failure: null, loading: false, receivedAt: this.now(), retryAt: null });
        this.schedule();
      },
      error => {
        if (this.request !== flight) return;
        this.request = null;
        if (controller.signal.aborted && !timedOut) {
          // Aborted from outside the store: not a failed read.
          this.put({ loading: false });
        } else {
          this.failures += 1;
          const failure = timedOut ? new ApiFailure('Reading agents took too long.', 'TIMEOUT', 0) : toFailure(error);
          this.put({ failure, loading: false });
        }
        this.schedule();
      },
    ).finally(() => { this.clearTimer(timeout); });
    return flight.promise;
  }

  /**
   * Drops the read in flight: its identity first, then the abort. Never a
   * failure. A queued `follow` is kept: it starts once this read settles.
   */
  private cancel() {
    const flight = this.request;
    if (!flight) return;
    this.request = null;
    flight.controller.abort();
    this.put({ loading: false });
  }

  private cancelTimer() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** The next read: a backoff after a failure, sooner while discovery is pending, else the settled interval. */
  private schedule(delay?: number) {
    this.cancelTimer();
    if (this.listeners.size === 0 || this.request || !this.visible()) {
      this.put({ retryAt: null });
      return;
    }
    const retrying = this.state.failure !== null && this.failures > 0;
    const wait = delay ?? (retrying ? this.backoffMs[Math.min(this.failures, this.backoffMs.length) - 1] ?? this.refreshMs : this.interval());
    this.timer = this.setTimer(() => { this.timer = null; void this.start(); }, Math.max(0, wait));
    this.put({ retryAt: retrying ? this.now() + wait : null });
  }

  private due() {
    return !this.state.snapshot || this.state.failure !== null || this.age() >= this.interval();
  }

  private activate() {
    if (this.releaseTimer !== null) this.clearTimer(this.releaseTimer);
    this.releaseTimer = null;
    this.detach = this.listen(this.onWake, this.onHide);
    if (this.request) return;
    if (this.due()) void this.start();
    else this.schedule(this.interval() - this.age());
  }

  private deactivate() {
    this.cancelTimer();
    this.detach?.();
    this.detach = null;
    this.put({ retryAt: null });
    const flight = this.request;
    if (!flight) return;
    // A quick return (a remount, the next page) joins this read instead of starting another.
    this.releaseTimer = this.setTimer(() => {
      this.releaseTimer = null;
      if (this.listeners.size === 0 && this.request === flight && !flight.required) this.cancel();
    }, this.releaseMs);
  }

  private onWake = () => {
    if (this.listeners.size === 0 || !this.visible() || this.request) return;
    if (this.due()) void this.start();
    else if (this.timer === null) this.schedule(this.interval() - this.age());
  };

  private onHide = () => {
    this.cancelTimer();
    this.put({ retryAt: null });
  };
}

export const workStore = new WorkStore();

export function useWork(): WorkState {
  const state = useSyncExternalStore(workStore.subscribe, workStore.getState, workStore.getState);
  // Every agent name of the work snapshot goes through the name gate once, here (lib/privateName).
  const { reveal, revision } = usePrivacy();
  return useMemo(() => (reveal || !state.snapshot ? state : { ...state, snapshot: maskWorkNames(state.snapshot) }), [state, reveal, revision]);
}

/** The work snapshot as the server sent it: for privacy decisions (names unmasked), never to render. */
export function useWorkRaw(): WorkState {
  return useSyncExternalStore(workStore.subscribe, workStore.getState, workStore.getState);
}

/** Name fields of the work snapshot: an agent, its lineage, its coordinator, what it waits on, a card's author. */
const NAME_KEYS = new Set(['name', 'authorName']);
/** The work snapshot with every name field through the name gate. Titles, ids and reasons are left as they are. */
export function maskWorkNames<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskWorkNames) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    NAME_KEYS.has(key) && typeof item === 'string' ? privateName(item, 'agent') : maskWorkNames(item)])) as T;
}

/** A read that starts after this call; resolves once it settled. Never throws. */
export function refreshWork(): Promise<void> {
  return workStore.refresh();
}

/** Starts (or joins) the work read early, e.g. while the Tickets page waits for the workspace. No polling. */
export function preloadWork(): Promise<void> {
  return workStore.preload();
}

export function retryWork(): Promise<void> {
  return workStore.retry();
}

export function workTicket(snapshot: WorkSnapshot | null, ticketId: string): WorkTicket | null {
  return snapshot?.tickets.find(item => item.ticket.id === ticketId) ?? null;
}

/** The ticket an Inbox request belongs to, by the request's own id. */
export function ticketOfRequest(snapshot: WorkSnapshot | null, requestId: string): WorkTicket | null {
  return snapshot?.tickets.find(item => item.requests.some(request => request.id === requestId)) ?? null;
}

/** Display order: what needs Owner first, then what is stuck, then the rest. Same order as the server's dominance. */
export const STATUS_ORDER: WorkStatus[] = ['needs-owner', 'blocked', 'waiting-agent', 'working', 'idle', 'unknown'];

export function sortAgents(agents: WorkAgent[]): WorkAgent[] {
  return [...agents].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
}

export function ticketRef(ticket: { number: number | null; repository?: string | null; title?: string }, several = false): string {
  return ticketLabel({ ...ticket, repository: ticket.repository ?? null, title: ticket.title ?? '' }, several);
}

/**
 * Opens the agent's own conversation in its app (Claude Desktop or Codex),
 * through the server's desktop open, never a terminal. A task-only child
 * opens through its parent. Returns the attempt's outcome for the caller's notice.
 */
export async function openWorkConversation(navigation: WorkNavigation): Promise<'shown' | 'failed' | 'unavailable'> {
  const target = navigation.kind === 'native-conversation' ? navigation.sessionId
    : navigation.kind === 'parent-only' ? navigation.parentSessionId : null;
  if (!target) return 'unavailable';
  const attempt = await nativeChatStore.open(target, 'desktop', 'now');
  return attempt.phase === 'answered' ? 'shown' : 'failed';
}

export function appName(provider: Provider): string {
  return provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : 'its app';
}

/** The agent that launched this one, and the main agent at the top; filled by the server from native parentage. */
export interface AgentRef { sessionId: string; name: string; provider: Provider }
type WithLineage = { sessionId: string; name: string; provider: Provider; parent?: AgentRef | null; root?: AgentRef | null };

export function rootOf(agent: WithLineage): AgentRef {
  const root = agent.root ?? { sessionId: agent.sessionId, name: agent.name, provider: agent.provider };
  return { ...root, name: privateName(root.name, 'agent') };
}
export function parentOf(agent: WithLineage): AgentRef | null {
  return agent.parent ? { ...agent.parent, name: privateName(agent.parent.name, 'agent') } : null;
}

/** Agent families keep their names and links, with the same neutral ink in every view. */
export function familyColor(_rootSessionId: string): string {
  return 'var(--ink-2)';
}

/* ───────────── Every agent, by what it needs ───────────── */

export type ControlState = 'needs-you' | 'blocked' | 'waiting' | 'working' | 'quiet';
export const CONTROL_ORDER: ControlState[] = ['needs-you', 'blocked', 'waiting', 'working', 'quiet'];
export interface ControlRow {
  sessionId: string; name: string; provider: WorkAgent['provider']; state: ControlState;
  reason: string | null; since: string | null; requestId: string | null; waitingOn: string | null;
  tickets: { id: string; ref: string; title: string }[];
}
const CONTROL_STATE: Record<WorkStatus, ControlState> = { 'needs-owner': 'needs-you', blocked: 'blocked', 'waiting-agent': 'waiting', working: 'working', idle: 'quiet', unknown: 'quiet' };
/** Words from the observation code say nothing to a reader: a quiet row shows how long it has been quiet instead. */
const noReason = (state: ControlState, reason: string | null) => (state === 'quiet' ? null : reason);

/**
 * One row per agent: every agent on a ticket, plus every main conversation that a fresh observation shows running,
 * on a ticket or not. The most urgent state wins. "Quiet" never means finished: only `board_work end` says that.
 */
export function controlRows(snapshot: WorkSnapshot, now: number): ControlRow[] {
  const rows = new Map<string, ControlRow>();
  const several = new Set(snapshot.tickets.flatMap(row => row.ticket.repository ? [row.ticket.repository.toLowerCase()] : [])).size > 1;
  for (const { ticket, agents, returned = [] } of snapshot.tickets) {
    for (const agent of [...agents, ...returned]) {
      // #313: an agent that declared it is blocked is not working, even when a later turn retired the claim on the server.
      const shown = shownState(agent), state = CONTROL_STATE[shown.status];
      // A title's own [System design] [Harness 2.0] tags would fill the chip before the words that say what the work is.
      const entry = { id: ticket.id, ref: ticketRef(ticket, several), title: ticket.title.replace(/^(\s*\[[^\]]*\])+\s*/, '') };
      const held = rows.get(agent.sessionId);
      if (!held) {
        rows.set(agent.sessionId, { sessionId: agent.sessionId, name: privateName(agent.name, 'agent'), provider: agent.provider, state, reason: noReason(state, shown.reason), since: shown.since,
          requestId: agent.status === 'needs-owner' ? agent.openRequestIds[0] ?? null : null, waitingOn: agent.waitingOn?.name ? privateName(agent.waitingOn.name, 'agent') : null, tickets: [entry] });
        continue;
      }
      if (!held.tickets.some(item => item.id === entry.id)) held.tickets.push(entry);
      if (CONTROL_ORDER.indexOf(state) < CONTROL_ORDER.indexOf(held.state)) {
        Object.assign(held, { state, reason: noReason(state, shown.reason), since: shown.since, requestId: agent.status === 'needs-owner' ? agent.openRequestIds[0] ?? null : null, waitingOn: agent.waitingOn?.name ?? null });
      }
    }
  }
  for (const session of snapshot.sessions) {
    const seen = session.runtimeObservation;
    if (seen?.waitingForOwner && Date.parse(seen.expiresAt) > now && !session.parent) {
      const held = rows.get(session.sessionId);
      if (held) { if (CONTROL_ORDER.indexOf('needs-you') < CONTROL_ORDER.indexOf(held.state)) Object.assign(held, { state: 'needs-you', reason: seen.reason, since: seen.since }); }
      else rows.set(session.sessionId, { sessionId: session.sessionId, name: session.name, provider: session.provider, state: 'needs-you', reason: seen.reason, since: seen.since, requestId: null, waitingOn: null, tickets: [] });
      continue;
    }
    if (seen?.state !== 'working' || Date.parse(seen.expiresAt) <= now) continue;
    const held = rows.get(session.sessionId);
    if (held) { if (held.state === 'quiet') Object.assign(held, { state: 'working', since: seen.since, reason: null }); continue; }
    // A child shows under its ticket; alone it would only repeat the agent that started it.
    if (session.parent) continue;
    rows.set(session.sessionId, { sessionId: session.sessionId, name: session.name, provider: session.provider, state: 'working', reason: null, since: seen.since, requestId: null, waitingOn: null, tickets: [] });
  }
  const at = (row: ControlRow) => Date.parse(row.since ?? '') || 0;
  return [...rows.values()].sort((a, b) => CONTROL_ORDER.indexOf(a.state) - CONTROL_ORDER.indexOf(b.state) || at(b) - at(a) || a.name.localeCompare(b.name));
}

/** What each conversation is doing now, by session id: the same truth as the control room, for any list. */
export function useControlStates(now: number): Map<string, ControlState> {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { snapshot } = useWork();
  return useMemo(() => new Map(snapshot ? controlRows(snapshot, now).map(row => [row.sessionId, row.state] as const) : []), [snapshot, now, reveal, privacyRevision]);
}
