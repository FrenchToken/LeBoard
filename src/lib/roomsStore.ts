// Shared external store for La Régie agent groups so UnifiedAgentsRail and
// T3SideChannelPicker stay in sync with a single lightweight poll.

import { useEffect, useSyncExternalStore } from 'react';
import type { RoomSummary } from '../../shared/rooms';
import { api } from '../api';

interface RoomsSnapshot {
  rooms: RoomSummary[];
  loading: boolean;
  error: string | null;
}

const POLL_MS = 4_000;
let state: RoomsSnapshot = { rooms: [], loading: true, error: null };
const listeners = new Set<() => void>();
let subscribers = 0;
let timer: number | null = null;
let inflight: Promise<void> | null = null;

function emit() {
  for (const fn of listeners) fn();
}

export async function refreshRoomsList(): Promise<void> {
  if (inflight) return inflight;
  inflight = api
    .rooms()
    .then(res => {
      state = { rooms: res.rooms ?? [], loading: false, error: null };
      emit();
    })
    .catch(err => {
      state = {
        ...state,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load groups',
      };
      emit();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function upsertRoomSummary(room: RoomSummary): void {
  const exists = state.rooms.some(r => r.id === room.id);
  const next = exists
    ? state.rooms.map(r => (r.id === room.id ? room : r))
    : [room, ...state.rooms];
  state = { ...state, rooms: next, loading: false };
  emit();
}

function startPolling() {
  if (typeof window === 'undefined') return;
  void refreshRoomsList();
  if (timer !== null) return;
  timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    void refreshRoomsList();
  }, POLL_MS);
}

function stopPolling() {
  if (timer !== null && typeof window !== 'undefined') {
    window.clearInterval(timer);
    timer = null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRoomsList(): RoomsSnapshot & { refresh: () => Promise<void> } {
  const snap = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    subscribers += 1;
    if (subscribers === 1) startPolling();
    return () => {
      subscribers = Math.max(0, subscribers - 1);
      if (subscribers === 0) stopPolling();
    };
  }, []);
  return { ...snap, refresh: refreshRoomsList };
}
