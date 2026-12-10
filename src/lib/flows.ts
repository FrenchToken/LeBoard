import type { AgentSession, Ticket, WorkspaceSnapshot, WorkThread } from '../../shared/contracts';
import { ticketLabel } from '../../shared/ticket-repositories';
import type { WorkspaceIndex } from '../state/workspace';

/*
 * A flow is a unit of work the user already declared: a work thread, or a task
 * (ticket) through the threads that link it. It is derived from the workspace
 * snapshot, never from usage. Linking a session attributes its whole history to
 * the flow; that is not proof that each call was about that work.
 */

export type FlowKind = 'thread' | 'task';

export interface Flow {
  /** URL value: `fil:<id>` or `tache:<id>`, like the board's other French paths. */
  key: string;
  kind: FlowKind;
  id: string;
  /** User data, shown as written. */
  title: string;
  /** `#12` for a GitHub issue, null otherwise. */
  ref: string | null;
  threadIds: string[];
  /** Canonical session IDs; a historical ID unknown to the board is kept as given. */
  sessions: Set<string>;
  /** Linked IDs that no loaded session answers to (still matched against usage rows). */
  unknown: string[];
}

const PREFIX: Record<FlowKind, string> = { thread: 'fil', task: 'tache' };

export const flowKey = (kind: FlowKind, id: string) => `${PREFIX[kind]}:${id}`;

export function parseFlowKey(value: string | null): { kind: FlowKind; id: string } | null {
  if (!value) return null;
  const at = value.indexOf(':');
  if (at <= 0) return null;
  const prefix = value.slice(0, at), id = value.slice(at + 1);
  if (!id) return null;
  if (prefix === PREFIX.thread) return { kind: 'thread', id };
  if (prefix === PREFIX.task) return { kind: 'task', id };
  return null;
}

/** Every identifier a session is known by (canonical, native, bridge, aliases) maps to that session. */
export function sessionAliases(sessions: Iterable<AgentSession>): Map<string, AgentSession> {
  const map = new Map<string, AgentSession>();
  for (const session of sessions) {
    const keys = [session.id, session.nativeId, session.bridgeId, session.identity?.nativeId, session.identity?.bridgeId, ...(session.identity?.aliases ?? [])];
    for (const key of keys) if (key && !map.has(key)) map.set(key, session);
  }
  return map;
}

export type Canon = (id: string) => string;

function collect(threads: WorkThread[], canon: Canon, known: Map<string, AgentSession>) {
  const sessions = new Set<string>();
  const unknown = new Set<string>();
  for (const thread of threads) {
    for (const id of thread.sessionIds) {
      sessions.add(canon(id));
      if (!known.has(id)) unknown.add(id);
    }
  }
  return { sessions, unknown: [...unknown] };
}

export function threadFlow(thread: WorkThread, canon: Canon, known: Map<string, AgentSession>): Flow {
  return { key: flowKey('thread', thread.id), kind: 'thread', id: thread.id, title: thread.title, ref: null, threadIds: [thread.id], ...collect([thread], canon, known) };
}

/** Threads that name the ticket, by its own list or by theirs (aliases included). */
export function ticketThreads(ticket: Ticket, snapshot: WorkspaceSnapshot, index: WorkspaceIndex): WorkThread[] {
  const ids = new Set(ticket.threadIds);
  const names = new Set([ticket.id, ...(ticket.aliases ?? [])]);
  for (const thread of snapshot.threads) if (thread.ticketIds.some(id => names.has(id))) ids.add(thread.id);
  return [...ids].flatMap(id => index.threads.get(id) ?? []);
}

export function taskFlow(ticket: Ticket, snapshot: WorkspaceSnapshot, index: WorkspaceIndex, canon: Canon, known: Map<string, AgentSession>): Flow {
  const threads = ticketThreads(ticket, snapshot, index);
  return {
    key: flowKey('task', ticket.id), kind: 'task', id: ticket.id, title: ticket.title,
    ref: ticket.source === 'github' && ticket.number !== null ? ticketLabel(ticket, (snapshot.repositories?.length ?? 0) > 1) : null,
    threadIds: threads.map(thread => thread.id), ...collect(threads, canon, known),
  };
}

const updated = (threads: WorkThread[]) => Math.max(0, ...threads.map(thread => Date.parse(thread.updatedAt) || 0));

/** Keep every task selectable. Linked work comes first; unlinked tasks have an honest empty scope. */
export function listFlows(snapshot: WorkspaceSnapshot, index: WorkspaceIndex, canon: Canon, known: Map<string, AgentSession>): { threads: Flow[]; tasks: Flow[] } {
  const threads = snapshot.threads.map(thread => threadFlow(thread, canon, known));
  const tasks = snapshot.tickets
    .map(ticket => ({ ticket, threads: ticketThreads(ticket, snapshot, index) }))
    .sort((a, b) => Number(b.threads.length > 0) - Number(a.threads.length > 0) || updated(b.threads) - updated(a.threads) || (b.ticket.updatedAt ?? '').localeCompare(a.ticket.updatedAt ?? ''))
    .map(entry => taskFlow(entry.ticket, snapshot, index, canon, known));
  return { threads, tasks };
}

export type FlowResolution =
  | { state: 'all' }
  | { state: 'flow'; flow: Flow }
  /** A task that exists but has no thread yet: an empty flow, not "all work". */
  | { state: 'unthreaded'; ticket: Ticket; flow: Flow }
  | { state: 'missing'; kind: FlowKind | null; id: string };

export function resolveFlow(value: string | null, snapshot: WorkspaceSnapshot, index: WorkspaceIndex, canon: Canon, known: Map<string, AgentSession>): FlowResolution {
  if (!value) return { state: 'all' };
  const parsed = parseFlowKey(value);
  if (!parsed) return { state: 'missing', kind: null, id: value };
  if (parsed.kind === 'thread') {
    const thread = index.threads.get(parsed.id);
    return thread ? { state: 'flow', flow: threadFlow(thread, canon, known) } : { state: 'missing', kind: 'thread', id: parsed.id };
  }
  const ticket = index.tickets.get(parsed.id);
  if (!ticket) return { state: 'missing', kind: 'task', id: parsed.id };
  const flow = taskFlow(ticket, snapshot, index, canon, known);
  return flow.threadIds.length ? { state: 'flow', flow } : { state: 'unthreaded', ticket, flow };
}

/**
 * Sessions of this flow that are also linked to a thread outside it: their
 * usage counts in several flows, so flow totals do not add up.
 */
export function sharedSessions(flow: Flow, snapshot: WorkspaceSnapshot, canon: Canon): number {
  const own = new Set(flow.threadIds);
  let shared = 0;
  for (const id of flow.sessions) {
    const outside = snapshot.threads.some(thread => !own.has(thread.id) && thread.sessionIds.some(other => canon(other) === id));
    const otherTask = flow.kind === 'task' && snapshot.threads.some(thread => thread.sessionIds.some(other => canon(other) === id) && thread.ticketIds.some(ticketId => {
      const ticket = snapshot.tickets.find(t => t.id === ticketId || t.aliases?.includes(ticketId));
      return ticket && ticket.id !== flow.id;
    }));
    if (outside || otherTask) shared += 1;
  }
  return shared;
}
