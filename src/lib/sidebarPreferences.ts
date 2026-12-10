import { displayPreferences } from './displayPreferences';
import { useSyncExternalStore } from 'react';

export const SIDEBAR_KEY = 'master-board:sidebar:v1';
export const SIDEBAR_PAGES = ['today', 'inbox', 'tickets', 'library', 'agents', 'calendar', 'apprendre', 'workflowGraph', 'notes', 'more', 'workBoard', 'artifacts', 'briefing', 'workBrief', 'threads', 'exchanges', 'usage'] as const;
export type SidebarPage = typeof SIDEBAR_PAGES[number];
export type SidebarPlacement = 'main' | 'more' | 'hidden';
export type SidebarPreferences = Readonly<Record<SidebarPage, SidebarPlacement>> & { readonly order: readonly SidebarPage[] };
export const isCorePage = (page: SidebarPage) => page === 'today' || page === 'inbox';
/**
 * Default main navigation: all 9 primary La Régie spaces stay directly visible in the sidebar.
 * Pages, folders, and project trees live inside Library.
 */
export const DEFAULT_SIDEBAR: SidebarPreferences = Object.freeze({
  today: 'main', inbox: 'main', tickets: 'main', agents: 'main', library: 'main',
  calendar: 'main', apprendre: 'main', workflowGraph: 'main', notes: 'main', more: 'main',
  artifacts: 'more',
  // Legacy/secondary tools stay reachable via Command Palette (⌘K) and Hidden pages, without cluttering the sidebar.
  workBoard: 'hidden', briefing: 'hidden', workBrief: 'hidden', usage: 'hidden',
  threads: 'hidden', exchanges: 'hidden',
  order: Object.freeze([...SIDEBAR_PAGES]),
});

export function parseSidebarPreferences(raw: string | null): SidebarPreferences {
  if (!raw || raw.length > 4096) return DEFAULT_SIDEBAR;
  try {
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !saved.placements || typeof saved.placements !== 'object' || Array.isArray(saved.placements)) return DEFAULT_SIDEBAR;
    const next = { ...DEFAULT_SIDEBAR };
    for (const page of SIDEBAR_PAGES) {
      const place = saved.placements[page];
      if (!isCorePage(page) && (place === 'main' || place === 'more' || place === 'hidden')) next[page] = place;
    }
    // Artifacts joined Knowledge (29/10): once, a choice saved before the merge gives Knowledge the better of the two placements.
    if (saved.knowledge !== true) {
      const rank = { main: 0, more: 1, hidden: 2 } as const;
      if (rank[next.artifacts] < rank[next.library]) next.library = next.artifacts;
    }
    // One-time cleanup: move the four secondary tools out of the sidebar More drawer into hidden; explicit choices saved after persist.
    if (saved.cleanMore !== true) {
      for (const page of ['workBoard', 'briefing', 'workBrief', 'usage'] as const) {
        if (next[page] === 'more') next[page] = 'hidden';
      }
    }
    const requested: SidebarPage[] = Array.isArray(saved.order) ? saved.order.filter((page: unknown): page is SidebarPage => typeof page === 'string' && SIDEBAR_PAGES.includes(page as SidebarPage)) : [];
    const ordered = [...new Set([...requested, ...SIDEBAR_PAGES])];
    return Object.freeze({ ...next, order: Object.freeze(ordered) });
  } catch { return DEFAULT_SIDEBAR; }
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const same = (a: SidebarPreferences, b: SidebarPreferences) => SIDEBAR_PAGES.every(page => a[page] === b[page]) && a.order.every((page, index) => b.order[index] === page);
export const sidebarPagesIn = (preferences: SidebarPreferences, placement: SidebarPlacement) => preferences.order.filter(page => preferences[page] === placement);

/** One shared display preference; storage failures retain the current choice in memory. */
export class SidebarPreferenceStore {
  private value: SidebarPreferences | null = null;
  private listeners = new Set<() => void>();
  private target: EventTarget | null = null;
  private memoryOnly = false;
  constructor(private storage: () => PreferenceStorage | null, private events: () => EventTarget | null) {}
  private read(): SidebarPreferences {
    try { return parseSidebarPreferences(this.storage()?.getItem(SIDEBAR_KEY) ?? null); }
    catch { return DEFAULT_SIDEBAR; }
  }
  getSnapshot = (): SidebarPreferences => this.value ??= this.read();
  private emit() { this.listeners.forEach(listener => listener()); }
  private receive = (event: Event) => {
    const change = event as StorageEvent;
    if (change.key !== null && change.key !== SIDEBAR_KEY) return;
    try { if (change.storageArea && change.storageArea !== (this.storage() === displayPreferences ? window.localStorage : this.storage())) return; } catch { return; }
    const next = change.key === null ? DEFAULT_SIDEBAR : parseSidebarPreferences(change.newValue);
    if (same(this.getSnapshot(), next)) return;
    this.value = next; this.memoryOnly = false; this.emit();
  };
  subscribe = (listener: () => void) => {
    if (this.listeners.size === 0) {
      this.target = this.events();
      this.target?.addEventListener('storage', this.receive);
      if (!this.memoryOnly) this.value = this.read();
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) { this.target?.removeEventListener('storage', this.receive); this.target = null; }
    };
  };
  set = (page: SidebarPage, placement: SidebarPlacement) => {
    if (!SIDEBAR_PAGES.includes(page) || !['main', 'more', 'hidden'].includes(placement)) return;
    if (isCorePage(page) && placement !== 'main') return;
    if (this.getSnapshot()[page] === placement) return;
    this.save(Object.freeze({ ...this.getSnapshot(), [page]: placement }));
  };
  /** Move a page beside a visible neighbour, or append it to the destination section. */
  move = (page: SidebarPage, placement: SidebarPlacement, neighbour?: SidebarPage, edge: 'before' | 'after' = 'before') => {
    if (!SIDEBAR_PAGES.includes(page) || !['main', 'more', 'hidden'].includes(placement) || page === neighbour) return;
    if (isCorePage(page) && placement !== 'main') return;
    const current = this.getSnapshot(), order = current.order.filter(id => id !== page);
    const at = neighbour && current[neighbour] === placement ? order.indexOf(neighbour) : -1;
    order.splice(at < 0 ? order.length : at + Number(edge === 'after'), 0, page);
    const next = Object.freeze({ ...current, [page]: placement, order: Object.freeze(order) });
    if (!same(current, next)) this.save(next);
  };
  applyPlacements = (placements: Partial<Record<SidebarPage, SidebarPlacement>>, order?: readonly SidebarPage[]) => {
    const current = this.getSnapshot();
    const nextRecord: Record<SidebarPage, SidebarPlacement> = { ...current };
    for (const page of SIDEBAR_PAGES) {
      const place = placements[page];
      if (place && (!isCorePage(page) || place === 'main')) nextRecord[page] = place;
    }
    const nextOrder = order ? Object.freeze([...new Set([...order.filter(p => SIDEBAR_PAGES.includes(p)), ...SIDEBAR_PAGES])]) : current.order;
    const next = Object.freeze({ ...nextRecord, order: nextOrder });
    if (!same(current, next)) this.save(next);
  };
  private save(next: SidebarPreferences) {
    this.value = next;
    try {
      const storage = this.storage(); this.memoryOnly = !storage;
      storage?.setItem(SIDEBAR_KEY, JSON.stringify({ version: 1, knowledge: true, cleanMore: true, calmV2: true, placements: Object.fromEntries(SIDEBAR_PAGES.map(page => [page, next[page]])), order: next.order }));
    }
    catch { this.memoryOnly = true; }
    this.emit();
  }
  reset = () => {
    this.value = DEFAULT_SIDEBAR;
    try { const storage = this.storage(); this.memoryOnly = !storage; storage?.removeItem(SIDEBAR_KEY); } catch { this.memoryOnly = true; }
    this.emit();
  };
}

export const sidebarPreferences = new SidebarPreferenceStore(
  () => typeof window === 'undefined' ? null : displayPreferences,
  () => typeof window === 'undefined' ? null : window,
);
export const useSidebarPreferences = () => useSyncExternalStore(sidebarPreferences.subscribe, sidebarPreferences.getSnapshot, () => DEFAULT_SIDEBAR);
