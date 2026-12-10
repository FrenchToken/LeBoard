import { useEffect, useState } from 'react';
import { api } from '../api';
import { NOUVEAU_EVENT, type NouveauItem, type NouveauSeenInput, type NouveauSnapshot } from '../../shared/nouveau';
import { subscribeStream } from './sharedStream';
import { isObserver } from './uiTelemetry';

/*
 * #443 « Nouveau »: one store for the bell and the Inbox tab, so both show the same list and the same seen marks.
 * The server sends the `nouveau` event on `/api/live` when the list changes (within 3 s of a new item); the store then
 * reads it again. A 30 s read is the fallback when the stream is down.
 */
type State = { data: NouveauSnapshot | null; failed: boolean; at: number; listeners: Set<() => void>; inflight: Promise<void> | null; stop: (() => void) | null };
const state: State = { data: null, failed: false, at: 0, listeners: new Set(), inflight: null, stop: null };
const FALLBACK_MS = 30_000;
const emit = () => state.listeners.forEach(fn => fn());

export function readNouveau(force = false): Promise<void> {
  if (state.inflight) return state.inflight;
  if (!force && Date.now() - state.at < 5_000) return Promise.resolve();
  state.inflight = api.nouveau().then(data => { state.data = data; state.failed = false; state.at = Date.now(); }, () => { state.failed = true; })
    .finally(() => { state.inflight = null; emit(); });
  return state.inflight;
}

/**
 * Marks rows seen. The count and the lists change at once; the write follows, then a fresh read. The rows stay where
 * they are on screen (the views keep them, greyed): nothing moves under his cursor.
 */
export function markNouveauSeen(input: NouveauSeenInput) {
  const data = state.data;
  if (!data || isObserver()) return;
  const at = new Date().toISOString(), hit = (item: NouveauItem) => 'all' in input || input.ids.includes(item.id);
  // A row whose action is still open stays (seen, so the Unseen view hides it); the others leave the list.
  const open = (item: NouveauItem) => item.forYou && item.action !== null;
  const moved = data.items.filter(item => hit(item) && !item.seenAt).map(item => ({ ...item, seenAt: at }));
  const items = data.items.flatMap(item => !hit(item) ? [item] : open(item) ? [{ ...item, seenAt: item.seenAt ?? at }] : []);
  // The GET carries at most 300 rows; the counts are of all unseen rows. The bell counts only what is for him (#508).
  const all = 'all' in input;
  state.data = { ...data, items, unseen: all ? 0 : Math.max(0, data.unseen - moved.filter(item => item.relevance === 'you').length),
    unseenAll: all ? 0 : Math.max(0, data.unseenAll - moved.length), forYou: all ? 0 : Math.max(0, data.forYou - moved.filter(item => item.forYou).length),
    seen: [...moved.filter(item => !open(item)), ...data.seen].slice(0, 30),
    ...('all' in input ? { through: at } : {}) };
  emit();
  void api.nouveauSeen(input).then(() => readNouveau(true), () => readNouveau(true));
}

/**
 * The list and whether its last read failed. One subscription for every user (the bell on a wide screen, the bell in
 * the phone bar, the Inbox tab): the first user opens the live stream and the one 30 s fallback read (only while the tab
 * is visible); the last one closes both.
 */
export function useNouveau(): { data: NouveauSnapshot | null; failed: boolean } {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick(value => value + 1);
    state.listeners.add(fn);
    if (!state.stop) {
      const off = subscribeStream('/api/live', event => { if (event.type === NOUVEAU_EVENT) void readNouveau(true); }, [NOUVEAU_EVENT]);
      const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void readNouveau(true); }, FALLBACK_MS);
      state.stop = () => { off(); window.clearInterval(timer); };
    }
    void readNouveau();
    return () => {
      state.listeners.delete(fn);
      if (!state.listeners.size && state.stop) { state.stop(); state.stop = null; }
    };
  }, []);
  return { data: state.data, failed: state.failed };
}

/** #508 the two switches, remembered per browser. Storage can throw (private window): the default holds then. */
export type NouveauScope = 'unseen' | 'all';
export type NouveauOrder = 'time' | 'project';
const SCOPE_KEY = 'mb.nouveau.scope', ORDER_KEY = 'mb.nouveau.order';
export function readNouveauPrefs(): { scope: NouveauScope; order: NouveauOrder } {
  let scope: NouveauScope = 'unseen', order: NouveauOrder = 'time';
  try {
    if (localStorage.getItem(SCOPE_KEY) === 'all') scope = 'all';
    if (localStorage.getItem(ORDER_KEY) === 'project') order = 'project';
  } catch { /* storage blocked: the defaults */ }
  return { scope, order };
}
export function saveNouveauPref(key: 'scope' | 'order', value: string) {
  try { localStorage.setItem(key === 'scope' ? SCOPE_KEY : ORDER_KEY, value); } catch { /* storage blocked: kept for this visit only */ }
}

export type NouveauSection = 'todo' | 'validate' | 'news';
export interface NouveauGroup { key: string; label: string | null; unseen: number; sections: { section: NouveauSection; items: NouveauItem[] }[] }
export interface NouveauView {
  /** Rows for him, then rows to read (newest first inside each); with « All », seen rows follow the unseen ones. */
  rows: NouveauItem[];
  /** The same rows grouped by project, each group in three sections (empty ones left out). */
  groups: NouveauGroup[];
  activity: NouveauItem[];
  /** Rows the privacy gate hid, counted only. */
  hidden: number;
}
const rank = (item: NouveauItem) => item.relevance === 'you' ? 0 : 1;
export const sectionOf = (item: NouveauItem): NouveauSection =>
  item.relevance === 'read' || (item.action === null && (item.kind === 'page' || item.kind === 'page-updated' || item.kind === 'document'))
    ? 'news'
    : item.kind === 'delivery'
      ? 'validate'
      : 'todo';

/**
 * #508 what the panel shows. `rows` are every row the lists may hold: the live items, the seen ones, and the rows he marked
 * while the panel is open (`kept`: they stay in place, dimmed). A kept row keeps the slot of an unseen row, so a click on
 * « seen » never moves it. `scope` `unseen` leaves out the seen ones; `all` adds them after the unseen ones.
 */
export function arrangeNouveau(rows: NouveauItem[], kept: ReadonlySet<string>, scope: NouveauScope, masked: (item: NouveauItem) => boolean): NouveauView {
  const slot = (item: NouveauItem) => !item.seenAt || kept.has(item.id);
  const byId = new Map<string, NouveauItem>();
  for (const item of rows) byId.set(item.id, item);
  let hidden = 0;
  const shown: NouveauItem[] = [];
  for (const item of byId.values()) {
    if (scope === 'unseen' && !slot(item)) continue;
    if (masked(item)) { hidden++; continue; }
    shown.push(item);
  }
  const order = (a: NouveauItem, b: NouveauItem) => Number(!slot(a)) - Number(!slot(b)) || rank(a) - rank(b) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id);
  const main = shown.filter(item => item.relevance !== 'activity').sort(order);
  const activity = shown.filter(item => item.relevance === 'activity').sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const projects = new Map<string, NouveauGroup>();
  for (const item of main) {
    const key = item.project?.key ?? '';
    const group = projects.get(key) ?? { key, label: item.project?.label ?? null, unseen: 0, sections: [] };
    if (!item.seenAt && item.relevance === 'you') group.unseen++;
    const name = sectionOf(item);
    (group.sections.find(part => part.section === name) ?? (group.sections.push({ section: name, items: [] }), group.sections[group.sections.length - 1])).items.push(item);
    projects.set(key, group);
  }
  const order3: NouveauSection[] = ['todo', 'validate', 'news'];
  const hasYou = (group: NouveauGroup) => group.sections.some(part => part.items.some(item => item.relevance === 'you' && slot(item)));
  const newest = (group: NouveauGroup) => group.sections.flatMap(part => part.items).reduce((max, item) => item.at > max ? item.at : max, '');
  const groups = [...projects.values()].map(group => ({ ...group, sections: [...group.sections].sort((a, b) => order3.indexOf(a.section) - order3.indexOf(b.section)) }))
    .sort((a, b) => Number(!hasYou(a)) - Number(!hasYou(b)) || Number(!a.key) - Number(!b.key) || newest(b).localeCompare(newest(a)) || a.key.localeCompare(b.key));
  return { rows: main, groups, activity, hidden };
}
