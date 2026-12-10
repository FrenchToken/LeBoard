import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';
import { isObserver } from './uiTelemetry';
import { RAIL_GROUP_PREFIX, railGroupKey, type RailHiddenItem } from '../../shared/agents-layout';

/*
 * What the owner hid from the Agents rail (#278), saved per Board. One store for the page: a hide shows at once,
 * then the Board's answer replaces it; a failed save puts the rail back. Observers read it and never change it.
 */
type State = { items: RailHiddenItem[] | null; failed: boolean };
let state: State = { items: null, failed: false };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
function set(next: State) { state = next; for (const listener of listeners) listener(); }

function load() {
  loading ??= api.railHidden().then(value => set({ items: value.items, failed: false }), () => set({ ...state, items: state.items ?? [], failed: true })).finally(() => { loading = null; });
  return loading;
}

async function change(key: string, kind: RailHiddenItem['kind'], hidden: boolean, label: string | null = null): Promise<boolean> {
  if (isObserver()) return false;
  const before = state.items ?? [];
  const optimistic = hidden ? [...before.filter(item => item.key !== key), { key, kind, label, hiddenAt: new Date().toISOString() }] : before.filter(item => item.key !== key);
  set({ ...state, items: optimistic });
  try { set({ items: (await api.setRailHidden({ key, kind, label, hidden })).items, failed: false }); return true; }
  catch { set({ items: before, failed: true }); return false; }
}

export const railHidden = {
  get: () => state,
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  hideConversation: (id: string) => change(id, 'conversation', true),
  hideGroup: (projectKey: string, label: string | null) => change(railGroupKey(projectKey), 'group', true, label),
  show: (item: Pick<RailHiddenItem, 'key' | 'kind'>) => change(item.key, item.kind, false),
  /** Tests and a Board switch. */
  reset() { set({ items: null, failed: false }); },
};

export function useRailHidden() {
  const value = useSyncExternalStore(railHidden.subscribe, railHidden.get, railHidden.get);
  useEffect(() => { void load(); }, []);
  const items = value.items ?? [];
  return { items, loaded: value.items !== null, failed: value.failed, ...railHidden };
}

/* ───────────── Pure: what the rail shows ───────────── */

/** The project key a group item hides, or null for a conversation. */
export const hiddenGroupKey = (item: Pick<RailHiddenItem, 'key' | 'kind'>) => item.kind === 'group' && item.key.startsWith(RAIL_GROUP_PREFIX) ? item.key.slice(RAIL_GROUP_PREFIX.length) : null;

interface Tree<T> { session: { id: string }; children: T[] }
const size = <T extends Tree<T>>(node: T): number => 1 + node.children.reduce((sum, child) => sum + size(child), 0);

/**
 * Leaves hidden conversations out of a list, at any depth: a hidden conversation takes its sub-agents with it.
 * Returns the rows to show, the hidden rows found (each with its sub-agents) and how many conversations they hold.
 */
export function withoutHidden<T extends Tree<T>>(nodes: readonly T[], hidden: ReadonlySet<string>): { nodes: T[]; removed: T[]; count: number } {
  const removed: T[] = [];
  const walk = (list: readonly T[]): T[] => list.flatMap(node => {
    if (hidden.has(node.session.id)) { removed.push(node); return []; }
    const children = walk(node.children);
    return [children.length === node.children.length && children.every((child, i) => child === node.children[i]) ? node : { ...node, children }];
  });
  const kept = walk(nodes);
  return { nodes: kept, removed, count: removed.reduce((sum, node) => sum + size(node), 0) };
}

export interface RailGroup { key: string; nodes: Tree<any>[]; count: number }

/**
 * The rail after hiding: hidden groups leave whole, hidden conversations leave their group (a group left empty
 * leaves too). `hiddenGroups` and `hiddenRows` feed the "Hidden" fold; `hiddenCount` is the conversations they hold.
 */
export function applyRailHidden<G extends RailGroup>(groups: readonly G[], items: readonly RailHiddenItem[]): {
  groups: G[]; hiddenGroups: G[]; hiddenRows: G['nodes'][number][]; hiddenCount: number;
} {
  type T = G['nodes'][number];
  const groupKeys = new Set(items.map(hiddenGroupKey).filter((key): key is string => key !== null));
  const ids = new Set(items.filter(item => item.kind === 'conversation').map(item => item.key));
  const shown: G[] = [], hiddenGroups: G[] = [], hiddenRows: T[] = [];
  let hiddenCount = 0;
  for (const group of groups) {
    if (groupKeys.has(group.key)) { hiddenGroups.push(group); hiddenCount += group.count; continue; }
    const result = withoutHidden<T>(group.nodes, ids);
    hiddenRows.push(...result.removed); hiddenCount += result.count;
    if (!result.removed.length) shown.push(group);
    else if (result.nodes.length) shown.push({ ...group, nodes: result.nodes, count: group.count - result.count });
  }
  return { groups: shown, hiddenGroups, hiddenRows, hiddenCount };
}
