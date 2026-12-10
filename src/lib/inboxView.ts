import { displayPreferences } from './displayPreferences';
import { useSyncExternalStore } from 'react';
import { morph } from './motion';
export type InboxViewMode = 'card' | 'list';
export const INBOX_VIEW_KEY = 'master-board:inbox-view';
const EVENT = 'master-board:inbox-view';
let fallback: InboxViewMode | null = null;
function read(): InboxViewMode { if (fallback) return fallback; try { return displayPreferences.getItem(INBOX_VIEW_KEY) === 'list' ? 'list' : 'card'; } catch { return 'card'; } }
function subscribe(fn: () => void) { const storage = (e: StorageEvent) => { if (e.key === INBOX_VIEW_KEY || e.key === null) { fallback = null; fn(); } }; window.addEventListener(EVENT, fn); window.addEventListener('storage', storage); return () => { window.removeEventListener(EVENT, fn); window.removeEventListener('storage', storage); }; }
export function useInboxView(): [InboxViewMode, (value: InboxViewMode) => void] {
  const value = useSyncExternalStore(subscribe, read, () => 'card' as const);
  return [value, next => morph(() => { fallback = next; try { displayPreferences.setItem(INBOX_VIEW_KEY, next); } catch {} window.dispatchEvent(new Event(EVENT)); })];
}
