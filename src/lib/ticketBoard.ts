import type { Provider, Ticket, TicketProject, WorkspaceSnapshot } from '../../shared/contracts';
import { privateName } from './privateName';
import type { WorkAgent, WorkSnapshot, WorkStatus, WorkTicket } from '../../shared/work';
import { moveKey, projectTicket } from './tickets';
import { STATUS_ORDER } from './work';

/*
 * The combined board and the agent filter, as pure functions. A ticket in two
 * projects is two cards, one per membership, each with that project's own
 * status; nothing is merged, ranked or chosen between memberships. Agents come
 * only from active assignments (`WorkTicket.agents`), identified by sessionId.
 */

/* ───────────── Memberships as cards ───────────── */

/**
 * `project`: a membership of a declared project (movable only there, and only if it was read).
 * `unlisted`: a membership whose project is not among the declared ones: shown, never moved.
 * `none`: a GitHub issue or draft with no membership read. `local`: a local task, with its own status.
 */
export type EntryKind = 'project' | 'unlisted' | 'none' | 'local';

export interface BoardEntry {
  /** Unique per card: the move key of the projection, or the canonical ID. */
  key: string;
  kind: EntryKind;
  /** Projected into `project` for a `project` entry; the canonical ticket otherwise. */
  ticket: Ticket;
  project: TicketProject | null;
  /** Source project ID, also for an `unlisted` membership. */
  projectId: string | null;
  itemId: string | null;
  /** That project's exact status, or the local task's status; '' for `none`. */
  status: string;
}

export function boardEntries(tickets: Ticket[], projects: TicketProject[], unreadReason?: (title: string) => string, snapshot?: WorkspaceSnapshot): BoardEntry[] {
  const byId = new Map(projects.map(project => [project.id, project]));
  return tickets.flatMap((ticket): BoardEntry[] => {
    if (ticket.source === 'local') {
      return [{ key: moveKey(ticket), kind: 'local', ticket, project: null, projectId: null, itemId: null, status: ticket.status }];
    }
    const items = ticket.projects ?? [];
    if (items.length === 0) return [{ key: ticket.id, kind: 'none', ticket, project: null, projectId: null, itemId: null, status: '' }];
    return items.map(item => {
      const project = byId.get(item.projectId);
      const projected = project ? projectTicket(ticket, project, unreadReason, snapshot) : null;
      if (project && projected) {
        return { key: moveKey(projected), kind: 'project', ticket: projected, project, projectId: project.id, itemId: item.itemId, status: item.status };
      }
      // Never moved from here: no projectId on the ticket, so the move store refuses it.
      return {
        key: `${item.projectId}::${ticket.id}`, kind: 'unlisted', ticket: { ...ticket, movable: false },
        project: null, projectId: item.projectId, itemId: item.itemId, status: item.status,
      };
    });
  });
}

/** Cards shown, and distinct canonical tickets behind them. */
export function boardCounts(entries: BoardEntry[]): { cards: number; tickets: number } {
  return { cards: entries.length, tickets: new Set(entries.map(entry => entry.ticket.id)).size };
}

export type CombinedGroupBy = 'project' | 'status';

export interface EntryGroup {
  /** Stable: `p:<projectId>`, `s:<exact status>`, `none` or `unlisted`. */
  id: string;
  kind: 'project' | 'status' | 'none' | 'unlisted';
  project: TicketProject | null;
  /** The exact source label for a status group. */
  status: string | null;
  /** Statuses in board order, for the glyphs. */
  order: string[];
  items: BoardEntry[];
}

/** Every status label in project order, then labels seen only on cards; same text shares one lane. */
export function statusLabels(all: BoardEntry[], projects: TicketProject[]): string[] {
  const names: string[] = [];
  const add = (status: string) => { if (!names.includes(status)) names.push(status); };
  projects.forEach(project => project.statuses.forEach(add));
  all.forEach(entry => { if (entry.kind === 'project') add(entry.status); });
  return names;
}

/**
 * By project: one lane per declared project, its cards in that project's status order.
 * By status: one lane per exact label. Both end with the cards without a known project
 * (GitHub issues without membership and local tasks), then memberships of undeclared projects.
 * Groups come from `all` so a filter never removes a lane; items come from `shown`.
 */
export function groupEntries(all: BoardEntry[], shown: BoardEntry[], projects: TicketProject[], by: CombinedGroupBy): EntryGroup[] {
  const labels = statusLabels(all, projects);
  const rank = (entry: BoardEntry) => {
    const order = entry.project?.statuses ?? [];
    const index = order.indexOf(entry.status);
    return index === -1 ? order.length : index;
  };
  const listed = shown.filter(entry => entry.kind === 'project');
  const groups: EntryGroup[] = by === 'project'
    ? projects.map(project => ({
      id: `p:${project.id}`, kind: 'project', project, status: null, order: project.statuses,
      items: listed.filter(entry => entry.projectId === project.id)
        .map((entry, index) => ({ entry, index }))
        .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
        .map(item => item.entry),
    }))
    : labels.map(status => ({ id: `s:${status}`, kind: 'status', project: null, status, order: labels, items: listed.filter(entry => entry.status === status) }));
  const loose = shown.filter(entry => entry.kind === 'none' || entry.kind === 'local');
  if (all.some(entry => entry.kind === 'none' || entry.kind === 'local')) {
    groups.push({ id: 'none', kind: 'none', project: null, status: null, order: [], items: loose });
  }
  if (all.some(entry => entry.kind === 'unlisted')) {
    groups.push({ id: 'unlisted', kind: 'unlisted', project: null, status: null, order: [], items: shown.filter(entry => entry.kind === 'unlisted') });
  }
  return groups;
}

/* ───────────── Agents: exact assignments only ───────────── */

/** Canonical ticket ID → its work; one lookup per board instead of one scan per card. */
export function workByTicket(work: WorkSnapshot | null): Map<string, WorkTicket> {
  return new Map((work?.tickets ?? []).map(item => [item.ticket.id, item]));
}

/** An exact agent (sessionId) and a work state; both set means the same agent must match both. */
export interface AgentFilter { sessionId: string | null; status: WorkStatus | null }

const rankOf = (status: WorkStatus) => STATUS_ORDER.indexOf(status);

function byUrgency(a: WorkAgent, b: WorkAgent): number {
  return rankOf(a.status) - rankOf(b.status) || a.name.localeCompare(b.name) || a.sessionId.localeCompare(b.sessionId)
    || a.assignmentId.localeCompare(b.assignmentId);
}

const onTicket = (work: WorkTicket | null | undefined): WorkAgent[] => [...work?.agents ?? [], ...work?.returned ?? []];
const agentMatches = (agent: WorkAgent, filter: AgentFilter) =>
  (!filter.sessionId || agent.sessionId === filter.sessionId) && (!filter.status || agent.status === filter.status);

/** Active assignments, and sessions that run again after theirs ended. Other ended agents never qualify. */
export function matchesAgentFilter(work: WorkTicket | null | undefined, filter: AgentFilter): boolean {
  if (!filter.sessionId && !filter.status) return true;
  return onTicket(work).some(agent => agentMatches(agent, filter));
}

/** The agent a row is sorted and described by: the most urgent one that satisfies the filter. */
export function relevantAgent(work: WorkTicket | null | undefined, filter: AgentFilter): WorkAgent | null {
  const agents = onTicket(work).filter(agent => agentMatches(agent, filter));
  return agents.sort(byUrgency)[0] ?? null;
}

/** Agents by state on these tickets: each assignment once, even when its ticket shows as several cards. */
export function agentStatusCounts(ticketIds: Iterable<string>, works: Map<string, WorkTicket>, sessionId: string | null = null): Record<WorkStatus, number> {
  const counts = Object.fromEntries(STATUS_ORDER.map(status => [status, 0])) as Record<WorkStatus, number>;
  const seen = new Set<string>();
  for (const id of new Set(ticketIds)) {
    for (const agent of onTicket(works.get(id))) {
      if (seen.has(agent.assignmentId) || (sessionId && agent.sessionId !== sessionId)) continue;
      seen.add(agent.assignmentId);
      counts[agent.status] += 1;
    }
  }
  return counts;
}

export interface AgentOption {
  sessionId: string;
  name: string;
  provider: Provider;
  /** Distinct tickets this agent is actively assigned to among the given ones. */
  tickets: number;
  /** Several agents share this name: show the app and `shortId` beside it. */
  ambiguous: boolean;
  /** The native ID after its provider, abbreviated only as far as it stays unique among agents of the same name. */
  shortId: string;
}

/** Every agent actively assigned to one of these tickets, by name then sessionId. */
export function agentOptions(ticketIds: Iterable<string>, works: Map<string, WorkTicket>): AgentOption[] {
  const found = new Map<string, AgentOption>();
  const counted = new Set<string>();
  for (const id of new Set(ticketIds)) {
    for (const agent of onTicket(works.get(id))) {
      const option = found.get(agent.sessionId) ?? { sessionId: agent.sessionId, name: privateName(agent.name, 'agent'), provider: agent.provider, tickets: 0, ambiguous: false, shortId: shortSessionId(agent.sessionId) };
      found.set(agent.sessionId, option);
      const pair = `${agent.sessionId}\u0000${id}`;
      if (!counted.has(pair)) { counted.add(pair); option.tickets += 1; }
    }
  }
  const options = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.sessionId.localeCompare(b.sessionId));
  for (const option of options) {
    const peers = options.filter(other => other.name === option.name).map(other => other.sessionId);
    option.ambiguous = peers.length > 1;
    option.shortId = uniqueShortId(option.sessionId, peers);
  }
  return options;
}

/** The native ID after its `provider:` prefix; the whole ID when there is none. */
export const nativeSessionId = (sessionId: string) => {
  const colon = sessionId.indexOf(':');
  return colon === -1 ? sessionId : sessionId.slice(colon + 1);
};

export const shortSessionId = (sessionId: string, length = 8) => nativeSessionId(sessionId).slice(0, length);

/** At least 8 native characters, more until no peer shares the prefix; the full native ID if none suffices. */
export function uniqueShortId(sessionId: string, peers: string[]): string {
  const native = nativeSessionId(sessionId);
  const others = peers.filter(peer => peer !== sessionId).map(nativeSessionId);
  for (let length = 8; length < native.length; length += 4) {
    const prefix = native.slice(0, length);
    if (!others.some(other => other.startsWith(prefix))) return prefix;
  }
  return native;
}

/**
 * `board`: the source order, unchanged. `updated`: latest update first.
 * `agent`: by the relevant agent's name, then its urgency. `urgency`: by the relevant agent's state (STATUS_ORDER).
 * Unassigned rows come last for both agent sorts; ties keep the input order.
 */
export const TICKET_SORTS = ['board', 'updated', 'agent', 'urgency'] as const;
export type TicketSort = (typeof TICKET_SORTS)[number];

const byUpdate = (a: Ticket, b: Ticket) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');

export function sortTickets<T>(items: T[], mode: TicketSort, ticketOf: (item: T) => Ticket, works: Map<string, WorkTicket>, filter: AgentFilter): T[] {
  if (mode === 'board') return items;
  const rows = items.map((item, index) => {
    const ticket = ticketOf(item);
    return { item, index, ticket, agent: mode === 'updated' ? null : relevantAgent(works.get(ticket.id), filter) };
  });
  rows.sort((a, b) => {
    if (mode === 'updated') return byUpdate(a.ticket, b.ticket) || a.index - b.index;
    if (!a.agent || !b.agent) return Number(!a.agent) - Number(!b.agent) || byUpdate(a.ticket, b.ticket) || a.index - b.index;
    const agent = mode === 'agent'
      ? a.agent.name.localeCompare(b.agent.name) || a.agent.sessionId.localeCompare(b.agent.sessionId) || byUrgency(a.agent, b.agent)
      : byUrgency(a.agent, b.agent);
    return agent || byUpdate(a.ticket, b.ticket) || a.index - b.index;
  });
  return rows.map(row => row.item);
}
