import type { Ticket, WorkspaceSnapshot } from '../../shared/contracts';
import { LOCAL_STATUSES, workColumn } from '../../shared/work-projects';
import { addDays, isLate, parisDayOf, parisDateTime } from '../../shared/work-board';
import { boardEntries, type BoardEntry } from './ticketBoard';
import type { WorkAgent, WorkTicket } from '../../shared/work';
import type { BoardRequest, RequestState } from '../../shared/work-board';
import { projectsKnown } from './tickets';
import { shownState, shownWorking } from './workCardAgents';
export const UNREAD_PROJECT_STATUS = '__unread_project__';
/** #337: `asked` is Work › Asked, every task he gave an agent. */
export const WORK_VIEWS = ['board', 'agents', 'list', 'todos', 'overview', 'asked', 'suggestions'] as const;
export type WorkViewName = (typeof WORK_VIEWS)[number];
export const WORK_COLUMNS = ['backlog', 'todo', 'active', 'review', 'done'] as const;
export function workEntries(snapshot: WorkspaceSnapshot): BoardEntry[] {
  return boardEntries(snapshot.tickets, snapshot.projects ?? [], undefined, snapshot).map((entry) =>
    entry.kind === 'local'
      ? { ...entry, projectId: entry.ticket.localProjectId ?? null }
      : entry.kind === 'none'
        ? !projectsKnown(snapshot, entry.ticket)
          ? { ...entry, status: UNREAD_PROJECT_STATUS }
          : entry.ticket.boardStatus !== undefined
            // #218: the Board owns the column of an issue outside every GitHub project.
            ? { ...entry, ticket: { ...entry.ticket, status: entry.ticket.boardStatus }, status: entry.ticket.boardStatus }
            : { ...entry, status: entry.ticket.issueState === 'closed' ? 'Done' : 'Backlog' }
        : entry,
  );
}
export function workIsIdle(entry: BoardEntry, work: WorkTicket | undefined, now: number): boolean {
  if (
    workColumn(entry.status) !== 'active' ||
    !work ||
    [...work.agents, ...(work.returned ?? [])].some(shownWorking)
  )
    return false;
  const events = [...work.agents, ...work.endedAgents].map((agent) => Date.parse(agent.assignment.updatedAt));
  const last = events.length ? Math.max(...events) : Date.parse(entry.ticket.updatedAt ?? '');
  return Number.isFinite(last) && now - last > 86_400_000;
}
export function moveTarget(entry: BoardEntry, column: string): string | null {
  const result = laneMove(entry, column);
  return result.reason ? null : result.target;
}
/** Exact source status or a reason the lane cannot accept this card. */
export function laneMove(entry: BoardEntry, column: string):
  { target: string; reason: null } | { target: null; reason: 'noProject' | 'unavailable' | 'missingStatus' | 'ambiguousStatus' } {
  const boardOwned = entry.kind === 'none' && entry.status !== UNREAD_PROJECT_STATUS && entry.ticket.boardStatus !== undefined;
  if (entry.kind === 'none' && !boardOwned) return { target: null, reason: entry.status === UNREAD_PROJECT_STATUS ? 'unavailable' : 'noProject' };
  if (entry.ticket.movable === false || (entry.ticket.source === 'github' && !entry.ticket.projectId && !boardOwned))
    return { target: null, reason: 'unavailable' };
  const statuses = entry.project?.statuses ?? LOCAL_STATUSES;
  const candidates = statuses.filter((status) => workColumn(status) === column);
  // Two source labels in one presentation bucket need an explicit menu choice.
  return candidates.length === 1 ? { target: candidates[0], reason: null }
    : { target: null, reason: candidates.length ? 'ambiguousStatus' : 'missingStatus' };
}
/**
 * One tile on the Work Board: a ticket entry, or an own to-do. A to-do has no source status, so its state picks
 * the column: open to-dos wait in Backlog, in-progress ones are In progress, done ones fold into Finished. Every item an
 * area chip counts gets a tile, so the chip and the columns agree.
 */
export type WorkBoardItem =
  | { kind: 'ticket'; key: string; column: string; entry: BoardEntry }
  | { kind: 'todo'; key: string; column: string; row: BoardRequest };
const TODO_COLUMN: Record<RequestState, string> = { todo: 'backlog', 'in-progress': 'active', done: 'done' };
const COLUMN_TODO: Record<string, RequestState> = { backlog: 'todo', active: 'in-progress', done: 'done' };
export const todoColumn = (row: Pick<BoardRequest, 'state'>) => TODO_COLUMN[row.state] ?? 'backlog';
/** The to-do state a drop on this column writes, or why the column refuses a to-do. */
export function todoMove(row: Pick<BoardRequest, 'state'>, column: string):
  { state: RequestState; reason: null } | { state: null; reason: 'todoStep' } {
  const state = COLUMN_TODO[column];
  return state ? { state, reason: null } : { state: null, reason: 'todoStep' };
}
export function boardItems(entries: BoardEntry[], todos: BoardRequest[]): WorkBoardItem[] {
  return [
    ...entries.map((entry) => ({ kind: 'ticket' as const, key: entry.key, column: workColumn(entry.status), entry })),
    ...todos.map((row) => ({ kind: 'todo' as const, key: `todo-row:${row.id}`, column: todoColumn(row), row })),
  ];
}
export const ticketIsClosed = (ticket: Ticket) =>
  ticket.source === 'local' ? workColumn(ticket.status) === 'done' : ticket.issueState === 'closed';
export function parseWorkCapture(raw: string, now: Date | string, agents: string[] = []) {
  let text = ` ${raw.trim()} `,
    due: string | null = null,
    time: string | null = null,
    owner: string | null = null;
  const ownerMatch = /\s:\s*([\p{L}\w-]+)\s*$/u.exec(text);
  if (ownerMatch) {
    owner = agents.find((name) => name.toLowerCase() === ownerMatch[1].toLowerCase()) ?? null;
    if (owner) text = text.slice(0, ownerMatch.index) + ' ';
  }
  const timeMatch = /\s(?:at |à )?([01]?\d|2[0-3])[:h]([0-5]\d)(?=\s)/i.exec(text);
  if (timeMatch) {
    time = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
    text = text.replace(timeMatch[0], ' ');
  }
  const today = parisDayOf(now);
  const phrases: [RegExp, () => string][] = [
    [/\s(today|aujourd[’']hui)(?=\s)/i, () => today],
    [/\s(tomorrow|demain)(?=\s)/i, () => addDays(today, 1)],
    [
      /\s(tonight|ce soir)(?=\s)/i,
      () => {
        time ??= '20:00';
        return today;
      },
    ],
    [
      /\s(next week|semaine prochaine)(?=\s)/i,
      () => addDays(today, (8 - new Date(today + 'T12:00:00Z').getUTCDay()) % 7 || 7),
    ],
  ];
  for (const [pattern, date] of phrases)
    if (pattern.test(text)) {
      due = date();
      text = text.replace(pattern, ' ');
      break;
    }
  if (!due) {
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const fr = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
    const pattern = new RegExp(`\\s(?:on |le )?(${[...days, ...fr].join('|')})(?=\\s)`, 'i'),
      match = pattern.exec(text);
    if (match) {
      const index = Math.max(days.indexOf(match[1].toLowerCase()), fr.indexOf(match[1].toLowerCase()));
      due = addDays(today, (index - new Date(today + 'T12:00:00Z').getUTCDay() + 7) % 7 || 7);
      text = text.replace(match[0], ' ');
    } else {
      const exact = /\s(\d{4}-\d{2}-\d{2})(?=\s)/.exec(text);
      if (
        exact &&
        Number.isFinite(Date.parse(exact[1] + 'T12:00:00Z')) &&
        new Date(exact[1] + 'T12:00:00Z').toISOString().slice(0, 10) === exact[1]
      ) {
        due = exact[1];
        text = text.replace(exact[0], ' ');
      }
    }
  }
  if (time && !due) due = today;
  const instant = due && time ? parisDateTime(`${due}T${time}`) : null;
  return {
    title: text.replace(/\s+/g, ' ').trim(),
    due: due && time ? instant : due,
    owner,
    invalid: !!(due && time && !instant),
  };
}

/* ---------- Work Board and List, 15 Nov 2026 (Linear-like controls) ---------- */

/** The item hook shared with the item peek: `?item=<entry key>` names the open item. */
export const ITEM_PARAM = 'item';
export function withItem(href: string, key: string | null): string {
  const url = new URL(href, 'http://board.local');
  if (key) url.searchParams.set(ITEM_PARAM, key); else url.searchParams.delete(ITEM_PARAM);
  return url.pathname + url.search + url.hash;
}
export function itemParam(search: string): string | null {
  return new URLSearchParams(search).get(ITEM_PARAM);
}

/** A filter key and the values it keeps. An empty or missing list keeps everything. Never persisted. */
/** `label` (#337) filters the Asked view only; the board and the list have no label fact and ignore it. */
export const WORK_FILTER_KEYS = ['project', 'area', 'agent', 'state', 'source', 'due', 'thread', 'label'] as const;
export type WorkFilterKey = (typeof WORK_FILTER_KEYS)[number];
export type WorkFilters = Partial<Record<WorkFilterKey, string[]>>;
/** The agent state a card shows: one plain word. `none` is an item without an agent. */
export const AGENT_MARKS = ['working', 'waiting', 'ready', 'paused', 'blocked', 'unknown', 'finished', 'none'] as const;
export type AgentMark = (typeof AGENT_MARKS)[number];
export const DUE_MARKS = ['late', 'today', 'week', 'later', 'none'] as const;
export type DueMark = (typeof DUE_MARKS)[number];
export type WorkGroup = 'status' | 'project' | 'agent' | 'area';
export const WORK_GROUPS: WorkGroup[] = ['status', 'project', 'agent', 'area'];

/** What a filter reads from one item. The page builds it once per item, so filters, groups and counts agree. */
export interface ItemFacts {
  project: string;
  area: string;
  /** Display names of the agents on the item (lead first). */
  agents: string[];
  state: AgentMark;
  source: 'github' | 'local';
  due: DueMark;
  threads: string[];
}

export function filterCount(filters: WorkFilters): number {
  return WORK_FILTER_KEYS.filter((key) => filters[key]?.length).length;
}
export function matchesFilters(facts: ItemFacts, filters: WorkFilters): boolean {
  const has = (key: WorkFilterKey, values: string[]) => {
    const wanted = filters[key];
    return !wanted?.length || values.some((value) => wanted.includes(value));
  };
  return has('project', [facts.project]) && has('area', [facts.area]) && has('agent', facts.agents.length ? facts.agents : ['none'])
    && has('state', [facts.state]) && has('source', [facts.source]) && has('due', [facts.due]) && has('thread', facts.threads.length ? facts.threads : ['none']);
}
export function toggleFilter(filters: WorkFilters, key: WorkFilterKey, value: string): WorkFilters {
  const current = filters[key] ?? [];
  const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
  const out = { ...filters, [key]: next };
  if (!next.length) delete out[key];
  return out;
}
export function withoutFilter(filters: WorkFilters, key: WorkFilterKey): WorkFilters {
  const out = { ...filters };
  delete out[key];
  return out;
}

/** Late, today, this week (the next 7 days), later or no date. A finished item is never late. */
export function dueMark(due: string | null | undefined, now: Date | string, finished = false): DueMark {
  if (!due) return 'none';
  const today = parisDayOf(now), day = parisDayOf(due);
  if (!finished && isLate(due, now)) return 'late';
  if (day === today) return 'today';
  return day <= addDays(today, 7) ? 'week' : 'later';
}

/**
 * The lead agent of a ticket and its one state word. An open question to the owner is "waiting" whatever the agent
 * declared. Without an active agent, the last finished one shows as "finished". Unknown stays unknown.
 */
export function agentMark(work: WorkTicket | undefined): { lead: WorkAgent | null; helpers: WorkAgent[]; mark: AgentMark } {
  if (!work) return { lead: null, helpers: [], mark: 'none' };
  const order: WorkAgent['status'][] = ['needs-owner', 'blocked', 'waiting-agent', 'working', 'idle', 'unknown'];
  // #313: a declared blocker counts as declared, never as the live turn that retired it on the server.
  const status = (agent: WorkAgent) => shownState(agent).status;
  const active = [...work.agents, ...(work.returned ?? [])].sort((a, b) => order.indexOf(status(a)) - order.indexOf(status(b)));
  const lead = active.find((agent) => !agent.parent) ?? active[0];
  const waiting = work.requests.some((request) => request.status === 'open');
  if (lead) {
    const shown = status(lead);
    const mark: AgentMark = waiting || shown === 'needs-owner' ? 'waiting' : shown === 'working' ? 'working'
      : shown === 'idle' ? 'ready' : shown === 'waiting-agent' ? 'paused' : shown === 'blocked' ? 'blocked' : 'unknown';
    return { lead, helpers: active.filter((agent) => agent !== lead).slice(0, 2), mark };
  }
  const ended = [...work.endedAgents].sort((a, b) => (b.assignment.updatedAt ?? '').localeCompare(a.assignment.updatedAt ?? ''));
  const last = ended.find((agent) => !agent.parent) ?? ended[0];
  return last ? { lead: last, helpers: [], mark: waiting ? 'waiting' : 'finished' } : { lead: null, helpers: [], mark: waiting ? 'waiting' : 'none' };
}

/** A stable identity colour for a project dot, from the character coats (five quiet tones). */
export function projectTone(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return hash % 5;
}

/** Board columns for a status grouping: the four open columns, other source statuses, then Done. */
export function statusColumns(seen: Iterable<string>): string[] {
  const other = [...new Set([...seen].filter((column) => column.startsWith('other:')))];
  return ['backlog', 'todo', 'active', 'review', ...other, 'done'];
}

/** The local task status a quick add writes for a column, or null when the column has no local status. */
export function quickAddStatus(column: string): string | null {
  return ({ backlog: 'Backlog', todo: 'To do', active: 'In progress', review: 'To validate' } as Record<string, string>)[column] ?? null;
}
