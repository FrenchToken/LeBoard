import { useEffect, useSyncExternalStore } from 'react';
import type { InputRequest, PartInput, PartsDraft } from '../../shared/attention';
import { api } from '../api';
import { onReaderChange, readerChanged } from './readerChanges';
import { isObserver } from './uiTelemetry';

interface State { draft: PartsDraft | null; loading: boolean; saving: number; failed: boolean }
interface Entry { state: State; edits: Map<string, { version: number; part: PartInput }>; version: number; chain: Promise<unknown>; key: string }
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function entry(r: InputRequest): Entry {
  const key = `${r.revision}:${r.contentHash}`;
  const old = entries.get(r.id);
  if (old?.key === key) return old;
  const next = { state: { draft: null, loading: true, saving: 0, failed: false }, edits: new Map(), version: 0, chain: Promise.resolve(), key };
  entries.set(r.id, next); return next;
}
function accept(e: Entry, draft: PartsDraft) {
  const parts = { ...draft.parts };
  for (const { part } of e.edits.values()) { const { id, ...value } = part; parts[id] = value; }
  e.state = { ...e.state, draft: { ...draft, parts }, loading: false }; emit();
}
/** One edit of a part: shown at once, saved in order. Observer mode is read-only: never a draft write. */
function save(e: Entry, r: InputRequest, part: PartInput) {
  if (!e.state.draft || isObserver()) return;
  const version = ++e.version;
  e.edits.set(part.id, { version, part });
  e.state = { ...e.state, saving: e.state.saving + 1, failed: false };
  accept(e, e.state.draft!);
  // Preserve edit order, even when two controls change before the first reply.
  e.chain = e.chain.catch(() => {}).then(async () => {
    try {
      const saved = await api.savePartsDraft(r.id, { revision: r.revision, contentHash: r.contentHash, part });
      if (e.edits.get(part.id)?.version === version) e.edits.delete(part.id);
      accept(e, saved);
      readerChanged('parts', r.id);
    } catch { e.state = { ...e.state, failed: true }; }
    finally { e.state = { ...e.state, saving: e.state.saving - 1, failed: e.state.saving === 1 && e.edits.size > 0 }; emit(); }
  });
}

/** An edit from outside the form (the page's own answer control in the card's page pane): the same path as the form's. */
export function updatePartsDraft(r: InputRequest, part: PartInput) { save(entry(r), r, part); }

export function usePartsDraft(r: InputRequest) {
  const e = entry(r);
  const state = useSyncExternalStore(subscribe, () => e.state, () => e.state);
  async function reload() {
    try { accept(e, await api.partsDraft(r.id)); e.state = { ...e.state, failed: false }; emit(); }
    catch { e.state = { ...e.state, loading: false, failed: true }; emit(); }
  }
  useEffect(() => { void reload(); }, [r.id, r.revision, r.contentHash]);
  useEffect(() => onReaderChange('parts', r.id, () => { void reload(); }), [r.id, r.revision, r.contentHash]);
  function update(part: PartInput) { save(e, r, part); }
  function retry() { for (const { part } of [...e.edits.values()]) update(part); if (!e.edits.size) void reload(); }
  return { ...state, update, retry };
}

/** The same draft, read only: for a view beside the form (the deck), without a second load. */
export function usePartsDraftView(r: InputRequest) {
  const e = entry(r);
  return useSyncExternalStore(subscribe, () => e.state, () => e.state);
}
