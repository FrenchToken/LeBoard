/** Cross-tab invalidation carries ids only. Every reader reloads the existing canonical API. */
type ChangeKind = 'request' | 'parts' | 'page-notes' | 'artifact-notes' | 'note-comments' | 'source-notes';
const KEY = 'master-board:reader-change';

export function readerChanged(kind: ChangeKind, id: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ kind, id, nonce: crypto.randomUUID() })); } catch { /* Polling still works when storage is unavailable. */ }
}

export function onReaderChange(kind: ChangeKind, id: string | null, reload: (id: string) => void): () => void {
  const receive = (event: StorageEvent) => {
    if (event.key !== KEY || !event.newValue) return;
    try {
      const change = JSON.parse(event.newValue);
      if (change.kind === kind && typeof change.id === 'string' && change.id.length <= 200 && (id === null || change.id === id)) reload(change.id);
    } catch { /* Ignore malformed storage, without changing a reader. */ }
  };
  window.addEventListener('storage', receive);
  return () => window.removeEventListener('storage', receive);
}
