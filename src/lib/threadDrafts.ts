import { useSyncExternalStore } from 'react';

interface DraftStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const PREFIX = 'master-board:thread-draft:';

/** One exact string per thread. Storage failure never discards the in-memory draft. */
export function createThreadDraftStore(storage: () => DraftStorage) {
  const memory = new Map<string, string>();
  const listeners = new Set<() => void>();
  const read = (key: string) => {
    if (!memory.has(key)) {
      try { memory.set(key, storage().getItem(PREFIX + key) ?? ''); }
      catch { memory.set(key, ''); }
    }
    return memory.get(key) ?? '';
  };
  const write = (key: string, text: string) => {
    memory.set(key, text);
    try { if (text) storage().setItem(PREFIX + key, text); else storage().removeItem(PREFIX + key); }
    catch { /* The draft remains available for this tab. */ }
    listeners.forEach(listener => listener());
  };
  return { read, write, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
}
export const threadDrafts = createThreadDraftStore(() => localStorage);
export const threadDraftKey = (store: string, pageId: string, noteId: string) => `${store}:${pageId}:${noteId}`;
export function useThreadDraft(key: string): [string, (text: string) => void] {
  return [useSyncExternalStore(threadDrafts.subscribe, () => threadDrafts.read(key), () => ''), text => threadDrafts.write(key, text)];
}
