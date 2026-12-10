import { useEffect } from 'react';
import { api } from '../api';
import { useResource, useVisibleInterval } from './hooks';

export const noteOutboxChanged = () => window.dispatchEvent(new Event('board:note-outbox'));
export function useNoteOutbox() {
  const resource = useResource('note-outbox', (_, signal) => api.noteOutbox(signal));
  useVisibleInterval(resource.refresh, 15_000);
  useEffect(() => {
    const refresh = () => resource.refresh();
    window.addEventListener('board:note-outbox', refresh);
    return () => window.removeEventListener('board:note-outbox', refresh);
  }, [resource.refresh]);
  return resource;
}
