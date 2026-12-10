import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import { isObserver } from './uiTelemetry';
import type { AgentPin } from '../../shared/agents-layout';

/**
 * Main agents pinned at the top of the Agents home, saved per Board. One store for the page: a pin set from a tile,
 * the agent page header or a pinned card shows everywhere at once, then the Board's answer replaces it.
 * Conversations are pinned with their own preference (`useChatActions().togglePin`).
 */
type State = { pins: AgentPin[] | null; failed: boolean };
let state: State = { pins: null, failed: false };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
function set(next: State) { state = next; for (const listener of listeners) listener(); }

function load() {
  loading ??= api.agentPins().then(value => set({ pins: value.agents, failed: false }), () => set({ ...state, failed: true })).finally(() => { loading = null; });
  return loading;
}

export const agentPins = {
  get: () => state,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  async toggle(mainId: string): Promise<boolean> {
    if (isObserver()) return false;
    const before = state.pins ?? [];
    const pinned = !before.some(pin => pin.mainId === mainId);
    set({ ...state, pins: pinned ? [...before, { mainId, pinnedAt: new Date().toISOString() }] : before.filter(pin => pin.mainId !== mainId) });
    try { set({ pins: (await api.pinAgent({ mainId, pinned })).agents, failed: false }); return true; }
    catch { set({ pins: before, failed: true }); return false; }
  },
  /** Tests and a Board switch. */
  reset() { set({ pins: null, failed: false }); },
};

export function useAgentPins() {
  const value = useSyncExternalStore(agentPins.subscribe, agentPins.get, agentPins.get);
  useEffect(() => { void load(); }, []);
  const pins = value.pins ?? [];
  return { pins, loaded: value.pins !== null, failed: value.failed, isPinned: (mainId: string | null | undefined) => Boolean(mainId && pins.some(pin => pin.mainId === mainId)), toggle: agentPins.toggle };
}
