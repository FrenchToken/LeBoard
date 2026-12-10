import { useEffect, useSyncExternalStore } from 'react';
import type { CatalogueEntry, CatalogueSnapshot } from '../../shared/catalogue';
import { api, isAbort, onApiMutation, toFailure, type ApiFailure } from '../api';
import { useVisibleInterval } from './hooks';
import { setReferencePages } from './references';

/*
 * The Artifacts catalogue, one read shared by the list and the ticket sheet. It
 * lives apart from any page, so the list keeps its rows while a page opens.
 */

const LIST_MS = 60_000;
const CATALOGUE_FRESH_MS = 25_000;

interface State { data: CatalogueSnapshot | null; failure: ApiFailure | null; loading: boolean }

let state: State = { data: null, failure: null, loading: false };
let loadedAt = 0;
let inflightRead: Promise<void> | null = null;
// #398 (third Sol pass): each standalone page load cancelled two GET /api/catalogue (net::ERR_ABORTED): a newer read,
// or a local change (marking the page read on open), aborted the one in flight. Now a newer read or a change only makes
// the older reply stale (it is ignored when it lands); nothing is cancelled on the wire.
let generation = 0;
onApiMutation(() => { loadedAt = 0; });
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  const before = state.data;
  state = { ...state, ...next };
  // #358: page paths in Markdown show the titles of this same read.
  if (state.data && state.data !== before) setReferencePages(state.data.entries);
  listeners.forEach(listener => listener());
};

async function read(silent = false) {
  if (inflightRead && silent) return inflightRead;
  const mine = ++generation;
  // Keep showing already-loaded rows during background refreshes instead of flashing a loader.
  if (!state.data && !silent) set({ loading: true });
  let pending: Promise<void> | null = null;
  pending = (async () => {
    try {
      const data = await api.catalogue();
      if (mine === generation) {
        loadedAt = Date.now();
        set({ data, failure: null, loading: false });
      }
    } catch (error) {
      if (!isAbort(error) && mine === generation) set({ failure: toFailure(error), loading: false });
    } finally {
      if (inflightRead === pending) inflightRead = null;
    }
  })();
  inflightRead = pending;
  return pending;
}

/** #358: one read for page titles in Markdown, when no list has read the catalogue yet. Never polled from here. */
export function ensureCatalogue() {
  if (!state.data && !inflightRead && !state.failure) void read();
}

/** Reads again now, when something shows the catalogue: a page was opened, or read. */
export function refreshCatalogue() {
  if (listeners.size) void read();
}

/** A local action invalidates an older in-flight snapshot before updating the shared list. */
export function updateCatalogueEntries(entries: CatalogueEntry[]) {
  generation++;
  // Nothing shown yet: read again (the reply in flight predates the change and is now ignored).
  if (!state.data) { if (state.loading) void read(); return; }
  const byKey = new Map(entries.map(entry => [entry.key, entry]));
  set({ data: { ...state.data, entries: state.data.entries.map(entry => byKey.get(entry.key) ?? entry) }, loading: false });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCatalogue() {
  const current = useSyncExternalStore(subscribe, () => state);
  // #398 (third Sol pass): several parts of a page mount this together; each new read aborted the one before
  // (two cancelled GET /api/catalogue per page load). A read already in flight serves them all.
  useEffect(() => {
    if (inflightRead) return;
    if (state.data && Date.now() - loadedAt < CATALOGUE_FRESH_MS) return;
    void read(Boolean(state.data));
  }, []);
  useVisibleInterval(refreshCatalogue, LIST_MS);
  return { ...current, reload: refreshCatalogue };
}
