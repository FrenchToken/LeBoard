import { useSyncExternalStore } from 'react';

/** One local choice per column. Old fold keys remain valid. */
export const FOLDABLE = ['sidebar', 'calendar', 'learn', 'agents', 'notes', 'artifacts', 'tickets', 'inbox', 'workflows', 'threads', 'sessions', 'mail', 'reader', 'commentThread', 'library'] as const;
export type FoldableColumn = typeof FOLDABLE[number];
export const CONTENT_MIN = 360;
/**
 * #425: the Inbox card's question column from 1100 px (`.inbox-document--paned`, inbox-page.css). The list beside a card
 * leaves it plus CONTENT_MIN for the page pane, on every card, so the list keeps one width from card to card.
 */
export const INBOX_QUESTION_W = 400;
/** Sent on the window after a page's own column (useColumnResize) commits a new width: a page beside it centres its step again. */
export const COLUMN_RESIZED = 'master-board:column-resized';
export const FOLD_MARGIN = 48;
export const COLUMN_SIZES = {
  sidebar: { min: 228, max: 360, default: 274 },
  calendar: { min: 240, max: 400, default: 240 },
  learn: { min: 240, max: 520, default: 288 },
  // #425: the Agents rail and the Inbox list beside a card keep today's widths by default; a drag and a double-click reset work again.
  agents: { min: 240, max: 520, default: 300 },
  notes: { min: 240, max: 520, default: 300 },
  artifacts: { min: 240, max: 520, default: 350 },
  tickets: { min: 240, max: 520, default: 380 },
  inbox: { min: 240, max: 520, default: 260 },
  workflows: { min: 240, max: 520, default: 300 },
  threads: { min: 240, max: 520, default: 340 },
  sessions: { min: 240, max: 520, default: 380 },
  mail: { min: 240, max: 520, default: 380 },
  reader: { min: 320, max: 640, default: 420 },
  commentThread: { min: 360, max: 800, default: 560 },
  // #443: the Library tree (the approved mock-up draws it at 236 px; names need a little more).
  library: { min: 240, max: 440, default: 288 },
} satisfies Record<FoldableColumn, { min: number; max: number; default: number }>;

const foldKey = (column: FoldableColumn) => `master-board:fold:${column}`;
const widthKey = (column: FoldableColumn) => `master-board:width:${column}`;
const clamp = (column: FoldableColumn, value: number) => Math.round(Math.max(COLUMN_SIZES[column].min, Math.min(COLUMN_SIZES[column].max, value)));
const savedWidth = (column: FoldableColumn, value: string | null) => value && Number.isFinite(Number(value)) && Number(value) > 0 ? clamp(column, Number(value)) : COLUMN_SIZES[column].default;

/** Applied bounds depend on the available space. They never replace the saved width. */
export function columnBounds(column: FoldableColumn, preferred: number, available = Infinity) {
  const { min, max } = COLUMN_SIZES[column];
  const limit = Math.min(max, Math.floor(available - CONTENT_MIN));
  return { width: limit < min ? 0 : Math.min(clamp(column, preferred), limit), min, max: Math.max(min, limit), forced: limit < min };
}

interface ColumnStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
interface StorageChange { key: string | null; newValue: string | null }

/** A factory keeps browser storage and its failure paths testable without a DOM. */
export function createColumnStore(storage: () => ColumnStorage) {
  const memory = new Map<string, string | null>();
  const localOnly = new Set<string>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(listener => listener());
  const read = (key: string) => {
    if (!memory.has(key)) {
      try { memory.set(key, storage().getItem(key)); }
      catch { memory.set(key, null); localOnly.add(key); }
    }
    return memory.get(key) ?? null;
  };
  const write = (key: string, value: string) => {
    if (read(key) === value) return;
    memory.set(key, value);
    try { storage().setItem(key, value); }
    catch { localOnly.add(key); }
    emit();
  };
  const width = (column: FoldableColumn) => savedWidth(column, read(widthKey(column)));
  const folded = (column: FoldableColumn) => read(foldKey(column)) === 'folded';
  const setWidth = (column: FoldableColumn, value: number) => { if (Number.isFinite(value)) write(widthKey(column), String(clamp(column, value))); };
  const setFolded = (column: FoldableColumn, value: boolean) => write(foldKey(column), value ? 'folded' : 'open');
  return {
    width, folded, setWidth, setFolded,
    resetWidth: (column: FoldableColumn) => setWidth(column, COLUMN_SIZES[column].default),
    // Commit once, after capture ends. A fold retains the width from before the drag.
    dragWidth: (column: FoldableColumn, value: number) => {
      if (!Number.isFinite(value)) return;
      if (value <= COLUMN_SIZES[column].min - FOLD_MARGIN) setFolded(column, true);
      else setWidth(column, value);
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    receiveStorage: ({ key, newValue }: StorageChange) => {
      const keys = FOLDABLE.flatMap(column => [foldKey(column), widthKey(column)]);
      if (key !== null && !keys.includes(key)) return;
      let changed = false;
      for (const name of key === null ? keys : [key]) {
        if (localOnly.has(name)) continue;
        if (key === null) memory.delete(name);
        else memory.set(name, newValue);
        changed = true;
      }
      if (changed) emit();
    },
  };
}

export const columnStore = createColumnStore(() => localStorage);
export const setFolded = columnStore.setFolded;
export const toggleFolded = (column: FoldableColumn) => setFolded(column, !columnStore.folded(column));
export const useFolded = (column: FoldableColumn) => useSyncExternalStore(columnStore.subscribe, () => columnStore.folded(column), () => false);
export const useColumnWidth = (column: FoldableColumn) => useSyncExternalStore(columnStore.subscribe, () => columnStore.width(column), () => COLUMN_SIZES[column].default);

/** Called synchronously before React mounts. One storage listener serves every column. */
export function initializeColumns() {
  const apply = () => {
    for (const column of FOLDABLE) document.documentElement.style.setProperty(`--column-${column}-w`, `${columnStore.width(column)}px`);
  };
  apply();
  const unsubscribe = columnStore.subscribe(apply);
  const onStorage = (event: StorageEvent) => {
    // A sessionStorage event must not replace localStorage choices.
    try { if (event.storageArea && event.storageArea !== localStorage) return; } catch { return; }
    columnStore.receiveStorage(event);
  };
  window.addEventListener('storage', onStorage);
  return () => { unsubscribe(); window.removeEventListener('storage', onStorage); };
}
