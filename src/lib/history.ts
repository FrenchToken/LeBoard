import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentSession, SessionDetail, TranscriptMessage } from '../../shared/contracts';
import { ApiFailure, api, isAbort, toFailure } from '../api';

/*
 * One conversation, read page by page. The latest page is re-read on demand;
 * older pages are fetched with the opaque cursor of the oldest page already
 * held. Pages are merged by stable message ID, so polling never drops what the
 * reader has already scrolled back to. A full read follows the same cursor to
 * the start, only when asked, and never outlives this view.
 */

export type HistoryLimitation = NonNullable<SessionDetail['history']>['limitation'];

/** Codes after which a cursor can no longer be followed: only a fresh read helps. */
const STALE_CODES = new Set(['HISTORY_CHANGED', 'INVALID_HISTORY_CURSOR']);
export const isStaleHistory = (failure: ApiFailure | null) => failure !== null && STALE_CODES.has(failure.code);

/** Consecutive empty older pages fetched for one request before handing back to the reader. */
const EMPTY_PAGE_STREAK = 3;

interface HistoryState {
  key: string;
  session: AgentSession | null;
  messages: TranscriptMessage[];
  /** Cursor of the oldest page held; null once the start, or a source limit, is reached. */
  cursor: string | null;
  hasMore: boolean;
  limitation: HistoryLimitation;
  /** False when the source answers without `history`: only the legacy `truncated` flag applies. */
  paged: boolean;
  truncated: boolean;
  loadedAt: number | null;
  /** A latest page that shares nothing with what is held: applied when the reader returns to the bottom. */
  pending: SessionDetail | null;
  /** The last older request reached a stretch with no readable message. */
  emptyStretch: boolean;
  /**
   * The native revision of the latest page shown: what a send here is written against. Set only by a latest
   * page that is actually displayed; older pages and a pending page never move it.
   */
  nativeRevision: string | null;
}

const blank = (key: string): HistoryState => ({
  key, session: null, messages: [], cursor: null, hasMore: false, limitation: null, paged: false,
  truncated: false, loadedAt: null, pending: null, emptyStretch: false, nativeRevision: null,
});

/*
 * What was last shown of a few conversations, in memory only (never stored): a chat opened again, in the side
 * panel or on its page, shows what it showed at once while its latest page is read again. Only a displayed read is
 * kept, with its own revision; a page waiting to be applied is not.
 */
const CACHE_LIMIT = 12;
const shown = new Map<string, HistoryState>();
function remember(state: HistoryState) {
  if (state.loadedAt === null) return;
  shown.delete(state.key);
  shown.set(state.key, { ...state, pending: null, emptyStretch: false });
  while (shown.size > CACHE_LIMIT) shown.delete(shown.keys().next().value as string);
}
const startOf = (key: string) => shown.get(key) ?? blank(key);

/** A latest-page read that has not answered by then is said to be slow, then given up as a timeout (retried by you). */
const SLOW_MS = 6_000;
const TIMEOUT_MS = 15_000;
const timeoutFailure = () => new ApiFailure('History read timed out.', 'TIMEOUT', 0);

function fromPage(key: string, page: SessionDetail): HistoryState {
  return {
    key,
    session: page.session,
    messages: page.messages,
    cursor: page.history?.before ?? null,
    hasMore: page.history ? page.history.hasMore && page.history.before !== null : false,
    limitation: page.history?.limitation ?? null,
    paged: page.history !== undefined,
    truncated: page.truncated,
    loadedAt: Date.now(),
    pending: null,
    emptyStretch: false,
    nativeRevision: page.history?.revision ?? null,
  };
}

/** Folds a newly read latest page into what is held. `gap`: nothing in common, so continuity is unknown. */
export function mergeLatest(held: TranscriptMessage[], page: TranscriptMessage[]): { messages: TranscriptMessage[]; head: number; gap: boolean } {
  if (!held.length) return { messages: page, head: 0, gap: false };
  if (!page.length) return { messages: held, head: held.length, gap: true };
  const ids = new Set(page.map(message => message.id));
  const first = held.findIndex(message => ids.has(message.id));
  if (first === -1) return { messages: held, head: held.length, gap: true };
  // The page is authoritative from its first known message onward.
  const head = held.slice(0, first);
  return { messages: [...head, ...page], head: head.length, gap: false };
}

export function mergeOlder(held: TranscriptMessage[], page: TranscriptMessage[]): TranscriptMessage[] {
  if (!page.length) return held;
  const ids = new Set(held.map(message => message.id));
  return [...page.filter(message => !ids.has(message.id)), ...held];
}

export interface OlderRead {
  loading: boolean;
  error: ApiFailure | null;
  /** The read in flight is a full one (`loadAll`). */
  all: boolean;
  /** Messages read by full reads in this view, carried across a stop and a continue. */
  read: number;
}

const idleOlder: OlderRead = { loading: false, error: null, all: false, read: 0 };

export interface SessionHistory {
  session: AgentSession | null;
  messages: TranscriptMessage[];
  hasMore: boolean;
  limitation: HistoryLimitation;
  paged: boolean;
  truncated: boolean;
  loadedAt: number | null;
  /** First read in progress, nothing to show yet. */
  loading: boolean;
  /** A latest-page read is in flight, data may already be shown. */
  reading: boolean;
  /** The read in flight has taken longer than usual; it ends as a timeout if it still has no answer. */
  slow: boolean;
  error: ApiFailure | null;
  older: OlderRead & { emptyStretch: boolean };
  /** Newer messages are waiting because they could not be stitched to the held ones. */
  pending: boolean;
  /** The native revision of the latest page displayed (null until one with a revision is shown): a send's baseline. */
  nativeRevision: string | null;
  /** Re-reads the latest page, aborting one in flight. Older pages are kept. */
  reload: () => void;
  /** Background read of the latest page; skipped while one is in flight. */
  refresh: () => void;
  loadOlder: () => void;
  /**
   * Reads every older page, one after another, from the oldest cursor held.
   * Only on request; skipped while another older read runs. Pages stay in
   * memory for this view only.
   */
  loadAll: () => void;
  /** Stops the older read in flight. What it read is kept; `loadAll` continues from there. */
  stopOlder: () => void;
  applyPending: () => void;
  /** Drops every page and starts again from the latest one. */
  restart: () => void;
}

/** Reads one page: the latest without `before`, else the page before that cursor. */
export type HistoryReader = (signal: AbortSignal, before?: string) => Promise<SessionDetail>;

/**
 * `id` names what is read: a new one starts from nothing. `read`, when given, reads its pages instead of
 * `api.session(id)` (a main role's history across its conversations). It is taken at each request, so it need not
 * be memoized; the cursors it returns are its own, and only `id` resets them.
 */
export function useSessionHistory(id: string, read?: HistoryReader): SessionHistory {
  const reader = useRef(read);
  useLayoutEffect(() => { reader.current = read; });
  const readPage = useCallback((signal: AbortSignal, before?: string) => (reader.current ? reader.current(signal, before) : api.session(id, signal, before)), [id]);
  const [state, setState] = useState<HistoryState>(() => startOf(id));
  const [latest, setLatest] = useState<{ loading: boolean; error: ApiFailure | null; slow: boolean }>({ loading: true, error: null, slow: false });
  const [older, setOlder] = useState<OlderRead>(idleOlder);
  const [nonce, setNonce] = useState(0);
  const inflight = useRef(false);
  const olderController = useRef<AbortController | null>(null);
  const restartNext = useRef(false);
  const current = useRef(state);
  useLayoutEffect(() => { current.current = state; });
  useLayoutEffect(() => { remember(state); }, [state]);
  const shownId = useRef(id);

  // A different conversation starts from what was last shown of it, or from nothing.
  useEffect(() => {
    if (shownId.current === id) return;
    shownId.current = id;
    olderController.current?.abort();
    olderController.current = null;
    setState(startOf(id));
    setLatest({ loading: true, error: null, slow: false });
    setOlder(idleOlder);
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    const restart = restartNext.current;
    restartNext.current = false;
    inflight.current = true;
    setLatest(previous => ({ ...previous, loading: true, slow: false }));
    /*
     * Every latest read ends: with a page, a failure, or a timeout said as one. Leaving the view (or a newer read)
     * aborts it silently; only the timer's own abort is reported as a timeout.
     */
    let settled = false;
    const slowTimer = window.setTimeout(() => { if (!settled) setLatest(previous => ({ ...previous, slow: true })); }, SLOW_MS);
    const timeoutTimer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      window.clearTimeout(slowTimer);
      inflight.current = false;
      setLatest({ loading: false, error: timeoutFailure(), slow: false });
      controller.abort();
    }, TIMEOUT_MS);
    const settle = () => {
      if (settled) return false;
      settled = true;
      window.clearTimeout(slowTimer);
      window.clearTimeout(timeoutTimer);
      return true;
    };
    readPage(controller.signal).then(
      page => {
        if (controller.signal.aborted || !settle()) return;
        inflight.current = false;
        setLatest({ loading: false, error: null, slow: false });
        setState(previous => {
          if (previous.key !== id || restart || previous.loadedAt === null) return fromPage(id, page);
          const merged = mergeLatest(previous.messages, page.messages);
          // Not shown yet: the baseline stays the one on screen until this page is adopted (`applyPending`).
          if (merged.gap) return { ...previous, session: page.session, loadedAt: Date.now(), pending: page };
          // Nothing held beyond this page: its cursor is now the oldest one.
          const adopt = merged.head === 0;
          return {
            ...previous,
            session: page.session,
            messages: merged.messages,
            cursor: adopt ? page.history?.before ?? null : previous.cursor,
            hasMore: adopt ? (page.history ? page.history.hasMore && page.history.before !== null : false) : previous.hasMore,
            limitation: adopt ? page.history?.limitation ?? null : previous.limitation ?? page.history?.limitation ?? null,
            paged: page.history !== undefined,
            truncated: page.truncated,
            loadedAt: Date.now(),
            pending: null,
            nativeRevision: page.history?.revision ?? null,
          };
        });
      },
      error => {
        if (controller.signal.aborted || isAbort(error) || !settle()) return;
        inflight.current = false;
        setLatest({ loading: false, error: toFailure(error), slow: false });
      },
    );
    return () => {
      settled = true;
      window.clearTimeout(slowTimer);
      window.clearTimeout(timeoutTimer);
      controller.abort();
      inflight.current = false;
    };
  }, [id, nonce, readPage]);

  useEffect(() => () => olderController.current?.abort(), []);

  const reload = useCallback(() => setNonce(value => value + 1), []);
  const refresh = useCallback(() => { if (!inflight.current) setNonce(value => value + 1); }, []);

  /*
   * One older read at a time, single or full. A single read stops at the first
   * page with a message (or after a short empty stretch); a full read goes on
   * until the source has nothing older, crossing empty stretches.
   */
  const readOlder = useCallback((all: boolean) => {
    const start = current.current;
    if (olderController.current || !start.hasMore || !start.cursor || start.pending) return;
    const controller = new AbortController();
    olderController.current = controller;
    setOlder(previous => ({ ...previous, loading: true, error: null, all }));
    void (async () => {
      let cursor: string | null = start.cursor;
      const followed = new Set<string>();
      try {
        for (let empty = 0; cursor && !followed.has(cursor);) {
          followed.add(cursor);
          const page = await readPage(controller.signal, cursor);
          if (controller.signal.aborted) return;
          const history = page.history;
          const next = history && history.hasMore ? history.before : null;
          const found = page.messages.length > 0;
          setState(previous => previous.key !== id ? previous : {
            ...previous,
            messages: mergeOlder(previous.messages, page.messages),
            cursor: next,
            hasMore: next !== null,
            limitation: history?.limitation ?? previous.limitation,
            emptyStretch: !all && !found && next !== null,
          });
          if (all) setOlder(previous => ({ ...previous, read: previous.read + page.messages.length }));
          if (found) { if (!all) break; empty = 0; } else if (!all && (empty += 1) >= EMPTY_PAGE_STREAK) break;
          cursor = next;
        }
        setOlder(previous => ({ ...previous, loading: false, error: null, all: false }));
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) return;
        setOlder(previous => ({ ...previous, loading: false, error: toFailure(error), all: false }));
      } finally {
        if (olderController.current === controller) olderController.current = null;
      }
    })();
  }, [id, readPage]);

  const loadOlder = useCallback(() => readOlder(false), [readOlder]);
  const loadAll = useCallback(() => readOlder(true), [readOlder]);

  const stopOlder = useCallback(() => {
    olderController.current?.abort();
    olderController.current = null;
    setOlder(previous => ({ ...previous, loading: false, all: false }));
  }, []);

  const applyPending = useCallback(() => {
    olderController.current?.abort();
    olderController.current = null;
    setOlder(idleOlder);
    setState(previous => previous.pending ? fromPage(previous.key, previous.pending) : previous);
  }, []);

  const restart = useCallback(() => {
    olderController.current?.abort();
    olderController.current = null;
    setOlder(idleOlder);
    restartNext.current = true;
    setNonce(value => value + 1);
  }, []);

  const fresh = state.key === id;
  const own = fresh ? state : startOf(id);
  return {
    session: own.session,
    messages: own.messages,
    hasMore: own.hasMore,
    limitation: own.limitation,
    paged: own.paged,
    truncated: own.truncated,
    loadedAt: own.loadedAt,
    loading: own.loadedAt === null && (!fresh || latest.loading),
    reading: !fresh || latest.loading,
    slow: fresh && latest.loading && latest.slow,
    error: fresh ? latest.error : null,
    older: fresh ? { ...older, emptyStretch: own.emptyStretch } : { ...idleOlder, emptyStretch: false },
    pending: own.pending !== null,
    nativeRevision: own.nativeRevision,
    reload,
    refresh,
    loadOlder,
    loadAll,
    stopOlder,
    applyPending,
    restart,
  };
}
