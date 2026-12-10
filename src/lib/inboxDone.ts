import type { Provider } from '../../shared/contracts';
import type { InboxDoneSnapshot } from '../../shared/inbox-done';
import type { WorkAgent, WorkSnapshot, WorkTicket } from '../../shared/work';
import { workColumn } from '../../shared/work-projects';

/*
 * Inbox → Done. One row per ticket that an agent finished: the tickets waiting for his validation first,
 * then the tickets in Done. The row reads the agents' own end messages (board_work `end` result) and
 * explicit deliveries (`deliver`), never a summary the Board writes itself.
 */

export const RECENT_DAYS = 14;
export type DoneGroup = 'validate' | 'recent' | 'older';

export interface DoneMessage {
  /** Assignment id for an end message, request id for a delivery. */
  id: string;
  kind: 'end' | 'delivery';
  at: string;
  sessionId: string;
  /** The work snapshot's name for that session; the view prefers the live session name. */
  name: string;
  provider: Provider;
  summary: string;
  prs: string[];
  proof: string[];
  delivered: boolean;
}

export interface DoneItem {
  ticketId: string;
  title: string;
  number: number | null;
  repository: string | null;
  url: string | null;
  group: DoneGroup;
  /** The time of the last agent message: when the work finished, as far as the agents said. */
  finishedAt: string;
  /** Every end message and delivery on the ticket, oldest first. The last one is the row's message. */
  thread: DoneMessage[];
  last: DoneMessage;
  unread: boolean;
  /** #508 B: what he must look at (a delivery for him), and an agent's verdict on a delivery marked `agent`. */
  look: string | null;
  agentVerdict: 'pass' | 'fail' | null;
}

/** A ticket's Board lane as a presentation bucket ('review', 'done', 'active', …), or null when no status is known. */
export type LaneOf = (ticket: WorkTicket['ticket']) => string | null;

/** Lane from the work snapshot alone: a project status first, then the issue status. Used when the workspace has no entry. */
export function workLane(ticket: WorkTicket['ticket']): string | null {
  const columns = (ticket.projects ?? []).map(item => workColumn(item.status));
  if (columns.includes('review')) return 'review';
  if (columns.length) return columns.every(column => column === 'done') ? 'done' : columns[0];
  const status = ticket.status?.trim();
  if (!status || /^unknown$/i.test(status)) return null;
  return workColumn(status);
}

function agentsOf(row: WorkTicket): WorkAgent[] {
  return [...row.endedAgents, ...row.agents, ...(row.returned ?? [])];
}

function messagesOf(row: WorkTicket, deliveries: InboxDoneSnapshot['deliveries']): DoneMessage[] {
  const agents = agentsOf(row);
  const out: DoneMessage[] = [];
  for (const agent of row.endedAgents) {
    const result = agent.assignment.result;
    const at = agent.assignment.endedAt ?? agent.assignment.updatedAt;
    if (!result?.summary?.trim() || !at) continue;
    out.push({ id: agent.assignment.id, kind: 'end', at, sessionId: agent.sessionId, name: agent.name, provider: agent.provider,
      summary: result.summary, prs: [...new Set(result.prs ?? [])], proof: [...new Set(result.proof ?? [])], delivered: result.delivered === true });
  }
  for (const delivery of deliveries) {
    if (delivery.ticketId !== row.ticket.id && !(row.ticket.aliases ?? []).includes(delivery.ticketId)) continue;
    // An end with `delivered` also writes a delivery record: the end message already says it.
    if (out.some(message => message.kind === 'end' && message.id === delivery.assignmentId && message.summary.trim() === delivery.summary.trim())) continue;
    const agent = agents.find(item => item.assignmentId === delivery.assignmentId) ?? agents.find(item => item.sessionId === delivery.sessionId);
    out.push({ id: delivery.requestId, kind: 'delivery', at: delivery.at, sessionId: delivery.sessionId, name: agent?.name ?? '', provider: agent?.provider ?? providerOf(delivery.sessionId),
      summary: delivery.summary, prs: [...new Set(delivery.prs)], proof: [], delivered: true });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}

const providerOf = (sessionId: string): Provider => sessionId.startsWith('claude:') ? 'claude' : sessionId.startsWith('codex:') ? 'codex' : 'other';

/**
 * To validate: the ticket's lane is the review lane ('To validate', 'À valider'). Done: its lane is done, split at 14 days.
 * A ticket in any other lane is still being worked on, even with an earlier end message, so it is not listed.
 */
export function doneItems(work: WorkSnapshot | null, done: InboxDoneSnapshot | null, laneOf: LaneOf, now: number): DoneItem[] {
  if (!work) return [];
  const deliveries = done?.deliveries ?? [];
  const reads = done?.reads ?? {};
  const items: DoneItem[] = [];
  for (const row of work.tickets) {
    const lane = laneOf(row.ticket) ?? workLane(row.ticket);
    if (lane !== 'review' && lane !== 'done') continue;
    const thread = messagesOf(row, deliveries);
    const last = thread.at(-1);
    if (!last) continue;
    const age = now - Date.parse(last.at);
    const group: DoneGroup = lane === 'review' ? 'validate' : age <= RECENT_DAYS * 86_400_000 ? 'recent' : 'older';
    const read = reads[row.ticket.id];
    const latest = deliveries.filter(delivery => delivery.ticketId === row.ticket.id || (row.ticket.aliases ?? []).includes(delivery.ticketId)).at(-1);
    const agentVerdict = latest?.validation?.by === 'agent' ? latest.verdict?.verdict ?? null : null;
    // An `agent` delivery that nobody judged yet never sits in To validate for him; one an agent returned is not his either.
    if (latest?.validation?.by === 'agent' && lane === 'review' && agentVerdict !== 'pass') continue;
    items.push({
      look: latest?.validation?.by === 'owner' ? latest.validation.look ?? null : null, agentVerdict,
      ticketId: row.ticket.id, title: row.ticket.title, number: row.ticket.number ?? null, repository: row.ticket.repository ?? null, url: row.ticket.url ?? null,
      group, finishedAt: last.at, thread, last, unread: !read || Date.parse(read) < Date.parse(last.at),
    });
  }
  return items.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
}

/** The tab count: unread rows he has reason to read now (To validate and the last 14 days). Older rows never count. */
export function unreadCount(items: DoneItem[]): number {
  return items.filter(item => item.unread && item.group !== 'older').length;
}

/** "#220" for a numbered ticket of the main repository; "repo#220" elsewhere; null without a number. */
export function ticketMark(item: Pick<DoneItem, 'number' | 'repository'>, home: string | null): string | null {
  if (item.number === null) return null;
  const repo = item.repository && item.repository !== home ? item.repository.split('/').pop() : '';
  return `${repo}#${item.number}`;
}

/** A link chip label: "PR 198" for a pull request, the last path part for anything else. */
export function linkLabel(url: string): string {
  const pr = /\/pull\/(\d+)/.exec(url);
  if (pr) return `PR ${pr[1]}`;
  const clean = url.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const tail = clean.split('/').pop() || clean;
  return tail.replace(/[-_]+/g, ' ');
}
