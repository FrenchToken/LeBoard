import { useEffect, useState } from 'react';
import type { AgentSession, Provider } from '../../shared/contracts';
import { toDate } from './format';
import { sessionByNativeId } from './native';

/*
 * The agent roster: who is who (exact native name, project, the shortest
 * folder ending that tells same-named folders apart, branch, full ID), when
 * you last interacted, and the explicit lineage the sources report. Spawn and
 * fork are different links; waiting edges are never inferred.
 */

export type ArchiveView = 'active' | 'archived' | 'all';
/** `interaction`: the sourced latest interaction (or the labelled activity fallback), never "your last message". */
export type RosterSort = 'interaction' | 'name' | 'provider' | 'attention';
export type SortDirection = 'asc' | 'desc';
/** `project`: one section per project (the default); `state`: by what the chat needs from you; `none`: one recent list. */
export type RosterGrouping = 'state' | 'project' | 'none';
export type RosterView = 'list' | 'graph';

export interface RosterFilters {
  q: string;
  provider: 'all' | Provider;
  project: string;
  /** Only agents with an explicit open question for you. */
  input: boolean;
  /** `open`: a process holds it; `signal:<value>`: the provider's raw signal; `state:<value>`: a qualified state. */
  live: string;
  archived: ArchiveView;
  sort: RosterSort;
  dir: SortDirection;
  group: RosterGrouping;
  view: RosterView;
  /** Graph: only chats with at least one reported relation. */
  linked: boolean;
  /** Graph: only the selected chat's family. */
  family: boolean;
  /** List: also show projects that hold only workers (subagents and proven background jobs). Display only. */
  workers: boolean;
}

const PROVIDERS: Provider[] = ['claude', 'codex', 'gemini', 'other'];
const SORTS: RosterSort[] = ['interaction', 'name', 'provider', 'attention'];
export const DEFAULT_DIRECTION: Record<RosterSort, SortDirection> = { interaction: 'desc', name: 'asc', provider: 'asc', attention: 'desc' };

/** The ordering you chose last, used when the address does not name one. Per device. */
export interface StoredOrdering { sort: RosterSort; dir: SortDirection; group: RosterGrouping }
const ORDERING_KEY = 'master-board:chats:ordering:v3';

export function readStoredOrdering(): StoredOrdering | null {
  try {
    const value = JSON.parse(localStorage.getItem(ORDERING_KEY) ?? 'null') as Partial<StoredOrdering> | null;
    if (!value) return null;
    const sort = SORTS.find(option => option === value.sort) ?? 'interaction';
    return { sort, dir: value.dir === 'asc' || value.dir === 'desc' ? value.dir : DEFAULT_DIRECTION[sort], group: value.group === 'none' || value.group === 'state' ? value.group : 'project' };
  } catch { return null; }
}

export function storeOrdering(value: StoredOrdering) {
  try { localStorage.setItem(ORDERING_KEY, JSON.stringify(value)); } catch { /* In-memory only. */ }
}

export function readRosterFilters(query: string, stored: StoredOrdering | null = null): RosterFilters {
  const params = new URLSearchParams(query);
  const provider = params.get('provider');
  const archived = params.get('archived');
  const sortParam = params.get('sort');
  const sort = SORTS.find(value => value === sortParam) ?? (sortParam ? 'interaction' : stored?.sort ?? 'interaction');
  const dirParam = params.get('dir');
  const dir: SortDirection = dirParam === 'asc' || dirParam === 'desc' ? dirParam
    : !sortParam && stored?.sort === sort ? stored.dir : DEFAULT_DIRECTION[sort];
  const groupParam = params.get('group');
  return {
    q: params.get('q') ?? '',
    provider: PROVIDERS.find(value => value === provider) ?? 'all',
    project: params.get('project') ?? 'all',
    input: params.get('input') === '1',
    live: params.get('live') ?? 'all',
    archived: archived === 'only' ? 'archived' : archived === 'all' ? 'all' : 'active',
    sort,
    dir,
    group: groupParam === 'none' || groupParam === 'project' || groupParam === 'state' ? groupParam : stored?.group ?? 'project',
    view: params.get('view') === 'graph' ? 'graph' : 'list',
    linked: params.get('linked') !== 'all',
    family: params.get('family') === '1',
    workers: params.get('workers') === 'all',
  };
}

/** Defaults are left out; an address without an ordering falls back to the one this device stored with the last change. */
export function writeRosterFilters(filters: RosterFilters): string {
  const params = new URLSearchParams();
  if (filters.view === 'graph') params.set('view', 'graph');
  if (filters.q.trim()) params.set('q', filters.q);
  if (filters.provider !== 'all') params.set('provider', filters.provider);
  if (filters.project !== 'all') params.set('project', filters.project);
  if (filters.input) params.set('input', '1');
  if (filters.live !== 'all') params.set('live', filters.live);
  if (filters.archived !== 'active') params.set('archived', filters.archived === 'archived' ? 'only' : 'all');
  if (filters.sort !== 'interaction' || filters.dir !== DEFAULT_DIRECTION.interaction) params.set('sort', filters.sort);
  if (filters.dir !== DEFAULT_DIRECTION[filters.sort]) params.set('dir', filters.dir);
  if (filters.group !== 'project') params.set('group', filters.group);
  if (!filters.linked) params.set('linked', 'all');
  if (filters.family) params.set('family', '1');
  if (filters.workers) params.set('workers', 'all');
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** The sourced latest interaction; the latest activity only when the source gives none, and said so. */
export function lastInteraction(session: AgentSession): { at: string | null; source: string | null; fallback: boolean } {
  if (session.lastInteractionAt?.at) return { at: session.lastInteractionAt.at, source: session.lastInteractionAt.source, fallback: false };
  return { at: session.lastActivityAt, source: null, fallback: true };
}

const interactionTime = (session: AgentSession) => toDate(lastInteraction(session).at)?.getTime() ?? 0;
const stableId = (session: AgentSession) => session.nativeId ?? session.bridgeId ?? session.id;

export function byInteraction(a: AgentSession, b: AgentSession): number {
  return interactionTime(b) - interactionTime(a) || stableId(a).localeCompare(stableId(b));
}

export function byName(name: (session: AgentSession) => string) {
  return (a: AgentSession, b: AgentSession) => name(a).localeCompare(name(b), undefined, { sensitivity: 'base' }) || stableId(a).localeCompare(stableId(b));
}

const segments = (path: string) => path.split(/[\\/]/).filter(Boolean);

/**
 * The shortest folder ending that no other listed folder shares:
 * `api` alone when it is unique, `…/atlas/api` next to `…/client/api`.
 */
export function folderTails(directories: (string | null)[]): Map<string, string> {
  const unique = [...new Set(directories.filter((value): value is string => Boolean(value)))];
  const parts = new Map(unique.map(directory => [directory, segments(directory)]));
  const out = new Map<string, string>();
  for (const directory of unique) {
    const mine = parts.get(directory) ?? [];
    if (mine.length === 0) { out.set(directory, directory); continue; }
    let k = 1;
    const tail = (list: string[], n: number) => list.slice(-n).join('/');
    while (k < mine.length && unique.some(other => other !== directory && tail(parts.get(other) ?? [], k) === tail(mine, k))) k += 1;
    out.set(directory, k === 1 ? tail(mine, 1) : k < mine.length ? `…/${tail(mine, k)}` : directory);
  }
  return out;
}

/*
 * Two different facts about a subagent. `spawn`: the source proves which
 * agent launched it (a native depth-1 child, or a correlated Agent call), and
 * `parentSessionId` names that launcher, possibly itself a subagent. Without
 * that proof only the conversation holding it is known. `parentNativeId` is
 * always the owning Claude conversation, never a launcher.
 */
export type ParentRelation = 'spawn' | 'parent-conversation';
export interface ParentLink { session: AgentSession; relation: ParentRelation }

const other = (session: AgentSession, found: AgentSession | null | undefined) => (found && found.id !== session.id ? found : null);

/** The agent that launched this one, only when the source proves it and the board still lists it. Never the root in its place. */
export function launcherOf(session: AgentSession, index: Map<string, AgentSession>): AgentSession | null {
  const link = session.spawnedBy;
  if (!link || link.relation !== 'spawn') return null;
  return other(session, index.get(link.parentSessionId));
}

/** The conversation that holds this subagent, when the board still lists it. */
export function parentConversationOf(session: AgentSession, all: AgentSession[], index: Map<string, AgentSession>): AgentSession | null {
  const link = session.spawnedBy;
  if (!link) return null;
  const owner = link.parentNativeId ? sessionByNativeId(all, link.parentNativeId) : null;
  // Without a proven spawn, the parent session named is the containing conversation itself.
  return other(session, owner ?? (link.relation === 'spawn' ? null : index.get(link.parentSessionId)));
}

/** The proven launcher, or else the containing conversation, labelled as such. Never guessed from names or folders. */
export function parentLink(session: AgentSession, all: AgentSession[], index: Map<string, AgentSession>): ParentLink | null {
  const launcher = launcherOf(session, index);
  if (launcher) return { session: launcher, relation: 'spawn' };
  const conversation = parentConversationOf(session, all, index);
  return conversation ? { session: conversation, relation: 'parent-conversation' } : null;
}

export interface Lineage {
  /** The proven launcher, or the containing conversation, per board ID. */
  parentOf: Map<string, ParentLink>;
  /** Subagents nested under each board ID, either relation. */
  children: Map<string, AgentSession[]>;
}

export function lineageOf(sessions: AgentSession[], index: Map<string, AgentSession>): Lineage {
  const parentOf = new Map<string, ParentLink>();
  for (const session of sessions) {
    const link = parentLink(session, sessions, index);
    if (link) parentOf.set(session.id, link);
  }
  // A loop in reported links would hide every session in it: the link that closes it is dropped.
  for (const session of sessions) {
    const seen = new Set([session.id]);
    for (let link = parentOf.get(session.id); link; link = parentOf.get(link.session.id)) {
      if (link.session.id === session.id) { parentOf.delete(session.id); break; }
      if (seen.has(link.session.id)) break;
      seen.add(link.session.id);
    }
  }
  const children = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const link = parentOf.get(session.id);
    if (link) children.set(link.session.id, [...(children.get(link.session.id) ?? []), session]);
  }
  return { parentOf, children };
}

export const isTaskOnly = (session: AgentSession) => session.spawnedBy?.address === 'task-only';

/**
 * A list order that does not move under the cursor. A new read keeps the
 * order the person is looking at; `changed` says the fresh order differs, and
 * `apply` adopts it. New entries are added at the end until then.
 * Changing `resetKey` (a filter or the sort) adopts the fresh order at once.
 */
export function useStableOrder(ids: string[], resetKey: string): { order: string[]; changed: boolean; apply: () => void } {
  const joined = ids.join('\n');
  const [frozen, setFrozen] = useState<{ key: string; joined: string }>(() => ({ key: resetKey, joined }));
  const current = frozen.key === resetKey && frozen.joined ? frozen.joined.split('\n') : ids;
  const present = new Set(ids);
  const kept = current.filter(id => present.has(id));
  const keptSet = new Set(kept);
  const order = [...kept, ...ids.filter(id => !keptSet.has(id))];
  const changed = order.join('\n') !== joined;
  useEffect(() => {
    // Adopt the fresh order whenever doing so moves nothing: a new filter, a first read, or an identical order.
    if (frozen.key !== resetKey || !frozen.joined || (!changed && frozen.joined !== joined)) setFrozen({ key: resetKey, joined });
  }, [resetKey, frozen.key, frozen.joined, joined, changed]);
  return { order, changed, apply: () => setFrozen({ key: resetKey, joined }) };
}
