import { displayPreferences } from './displayPreferences';
import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react';
import { ApiFailure, isAbort, onApiMutation, toFailure } from '../api';

/* A shared clock so relative times stay fresh without one timer per row. */
let now = Date.now();
let ticker: number | undefined;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void) {
  if (!clockListeners.size) {
    now = Date.now();
    ticker = window.setInterval(() => {
      now = Date.now();
      clockListeners.forEach(notify => notify());
    }, 20_000);
  }
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
    if (!clockListeners.size) window.clearInterval(ticker);
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribeClock, () => now, () => now);
}

export interface Resource<T> {
  data: T | null;
  error: ApiFailure | null;
  loading: boolean;
  /** Client time of the last successful read. */
  loadedAt: number | null;
  /** Restarts the read, aborting one in flight. */
  reload: () => void;
  /** Background read: skipped while another read is in flight, so requests never overlap. */
  refresh: () => void;
}

interface ResourceState<T> { key: string | null; data: T | null; error: ApiFailure | null; loading: boolean; loadedAt: number | null }

interface CachedResource { data: unknown; loadedAt: number; freshUntil: number }

const MAX_RESOURCE_CACHE = 150;
/** Resources read within this window paint immediately without firing a duplicate HTTP round-trip on tab switches. */
const RESOURCE_FRESH_MS = 25_000;
const resourceCache = new Map<string, CachedResource>();
const inflightResources = new Map<string, Promise<unknown>>();

function readResourceCache<T>(key: string | null): CachedResource & { data: T } | null {
  if (key === null) return null;
  const hit = resourceCache.get(key);
  if (!hit) return null;
  // Touch LRU order.
  resourceCache.delete(key);
  resourceCache.set(key, hit);
  return hit as CachedResource & { data: T };
}

function writeResourceCache(key: string, data: unknown, loadedAt = Date.now()) {
  if (resourceCache.has(key)) resourceCache.delete(key);
  resourceCache.set(key, { data, loadedAt, freshUntil: loadedAt + RESOURCE_FRESH_MS });
  if (resourceCache.size > MAX_RESOURCE_CACHE) {
    const oldest = resourceCache.keys().next().value;
    if (oldest !== undefined) resourceCache.delete(oldest);
  }
}

/** Marks cached resources stale while keeping their last known data so views paint immediately and revalidate silently. */
export function invalidateResourceCache(prefix?: string) {
  for (const [key, entry] of resourceCache) {
    if (!prefix || key.startsWith(prefix)) entry.freshUntil = 0;
  }
}

/** Drops all cached client resources (used in tests). */
export function clearResourceCache() {
  resourceCache.clear();
  inflightResources.clear();
}

onApiMutation(() => invalidateResourceCache());

/** Warms a keyed resource ahead of navigation (on hover/focus) and deduplicates concurrent reads. */
export function prefetchResource<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  const cached = resourceCache.get(key);
  if (cached && cached.freshUntil > Date.now()) return Promise.resolve(cached.data as T);
  const existing = inflightResources.get(key);
  if (existing) return existing as Promise<T | null>;
  const controller = new AbortController();
  const promise = load(controller.signal).then(
    data => {
      writeResourceCache(key, data);
      return data;
    },
    () => null,
  ).finally(() => {
    if (inflightResources.get(key) === promise) inflightResources.delete(key);
  });
  inflightResources.set(key, promise);
  return promise;
}

/** Loads a keyed resource with SWR caching: paints cached data on frame 0 and revalidates in the background when stale. */
export function useResource<T>(key: string | null, load: (key: string, signal: AbortSignal) => Promise<T>): Resource<T> {
  const [state, setState] = useState<ResourceState<T>>(() => {
    const cached = readResourceCache<T>(key);
    if (cached) return { key, data: cached.data, error: null, loading: false, loadedAt: cached.loadedAt };
    return { key, data: null, error: null, loading: key !== null, loadedAt: null };
  });
  const [nonce, setNonce] = useState(0);
  const inflight = useRef(false);
  const lastNonce = useRef(0);
  const run = useEffectEvent((target: string, signal: AbortSignal) => load(target, signal));

  useEffect(() => {
    const forced = nonce !== lastNonce.current;
    lastNonce.current = nonce;
    if (key === null) {
      setState({ key, data: null, error: null, loading: false, loadedAt: null });
      return;
    }
    const cached = readResourceCache<T>(key);
    const now = Date.now();
    if (cached && !forced && cached.freshUntil > now) {
      inflight.current = false;
      setState({ key, data: cached.data, error: null, loading: false, loadedAt: cached.loadedAt });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    inflight.current = true;
    setState(previous => {
      if (cached) return { key, data: cached.data, error: null, loading: false, loadedAt: cached.loadedAt };
      return previous.key === key
        ? { ...previous, error: null, loading: true }
        : { key, data: null, error: null, loading: true, loadedAt: null };
    });

    // Join an in-flight prefetch when available instead of firing a duplicate HTTP request.
    const existing = !forced ? inflightResources.get(key) as Promise<T | null> | undefined : undefined;
    const work: Promise<T> = existing
      ? existing.then(data => (data !== null ? data : run(key, controller.signal)))
      : (() => {
          const promise = run(key, controller.signal);
          if (!forced) {
            const tracked = promise.catch(() => null);
            inflightResources.set(key, tracked);
            void tracked.finally(() => {
              if (inflightResources.get(key) === tracked) inflightResources.delete(key);
            });
          }
          return promise;
        })();

    work.then(
      data => {
        const at = Date.now();
        writeResourceCache(key, data, at);
        if (cancelled || controller.signal.aborted) return;
        inflight.current = false;
        setState({ key, data, error: null, loading: false, loadedAt: at });
      },
      error => {
        if (cancelled || controller.signal.aborted || isAbort(error)) return;
        inflight.current = false;
        setState(previous => previous.key === key
          ? { ...previous, error: toFailure(error), loading: false }
          : { key, data: null, error: toFailure(error), loading: false, loadedAt: null });
      },
    );
    return () => {
      cancelled = true;
      if (!existing) controller.abort();
      inflight.current = false;
    };
  }, [key, nonce]);

  const reload = useCallback(() => setNonce(value => value + 1), []);
  const refresh = useCallback(() => { if (!inflight.current) setNonce(value => value + 1); }, []);
  if (state.key !== key) {
    const cached = readResourceCache<T>(key);
    if (cached) return { data: cached.data, error: null, loading: false, loadedAt: cached.loadedAt, reload, refresh };
    return { data: null, error: null, loading: key !== null, loadedAt: null, reload, refresh };
  }
  return { data: state.data, error: state.error, loading: state.loading, loadedAt: state.loadedAt, reload, refresh };
}

/** Runs `tick` every `ms` while the tab is visible; nothing runs in a hidden tab. */
export function useVisibleInterval(tick: () => void, ms: number, enabled = true) {
  const onTick = useEffectEvent(tick);
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const arm = () => {
      window.clearInterval(timer);
      if (document.visibilityState === 'visible') timer = window.setInterval(() => onTick(), ms);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [ms, enabled]);
}

export function useStoredChoice<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = displayPreferences.getItem(key);
      return allowed.find(option => option === stored) ?? fallback;
    } catch { return fallback; }
  });
  const update = useCallback((next: T) => {
    try { displayPreferences.setItem(key, next); } catch { /* In-memory only. */ }
    setValue(next);
  }, [key]);
  return [value, update];
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
