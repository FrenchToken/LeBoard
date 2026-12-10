import { useSyncExternalStore } from 'react';

/**
 * Docked chats at the bottom of the Agents page: one thread per agent, or one Room.
 * Up to three stay open side by side. A fourth one minimises the oldest into a character chip.
 * Presentation state only: drafts stay in the native chat draft store, keyed by conversation.
 */
export type DockItem = { kind: 'agent'; id: string; focus?: string | null; nonce?: number } | { kind: 'room'; id: string };
export interface DockState { open: DockItem[]; minimised: DockItem[] }
export const DOCK_OPEN_MAX = 3;
export const dockKey = (item: Pick<DockItem, 'kind' | 'id'>) => `${item.kind}:${item.id}`;

/** Pure transition, kept apart for the unit tests. */
export function dockOpen(state: DockState, item: DockItem, max = DOCK_OPEN_MAX): DockState {
  const key = dockKey(item);
  const minimised = state.minimised.filter(other => dockKey(other) !== key);
  const at = state.open.findIndex(other => dockKey(other) === key);
  if (at >= 0) { const open = [...state.open]; open[at] = item; return { open, minimised }; }
  const open = [...state.open, item];
  while (open.length > max) minimised.unshift(open.shift()!);
  return { open, minimised };
}
export const dockClose = (state: DockState, key: string): DockState =>
  ({ open: state.open.filter(item => dockKey(item) !== key), minimised: state.minimised.filter(item => dockKey(item) !== key) });
export function dockMinimise(state: DockState, key: string): DockState {
  const item = state.open.find(other => dockKey(other) === key);
  return item ? { open: state.open.filter(other => other !== item), minimised: [item, ...state.minimised] } : state;
}

let state: DockState = { open: [], minimised: [] };
const listeners = new Set<() => void>();
let nonce = 0;
function set(next: DockState) { state = next; for (const listener of listeners) listener(); }

export const chatDock = {
  /** `focus` is a message ID to scroll to and mark. Opening the same message again scrolls again. */
  openAgent(id: string, focus: string | null = null) { set(dockOpen(state, { kind: 'agent', id, focus, nonce: ++nonce })); },
  openRoom(id: string) { set(dockOpen(state, { kind: 'room', id })); },
  restore(key: string) { const item = state.minimised.find(other => dockKey(other) === key); if (item) set(dockOpen(state, item)); },
  close(key: string) { set(dockClose(state, key)); },
  minimise(key: string) { set(dockMinimise(state, key)); },
  clear() { set({ open: [], minimised: [] }); },
  get: () => state,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};

export const useChatDock = () => useSyncExternalStore(chatDock.subscribe, chatDock.get, chatDock.get);
