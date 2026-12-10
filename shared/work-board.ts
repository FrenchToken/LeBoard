import { wallTimeInstants } from './zoned-time';
import { boardTimezone } from './board-settings';
export type RequestState = 'todo' | 'in-progress' | 'done';
export type RequestGroup = 'Today' | 'This week' | 'Later' | 'Done';
export interface RequestTicket { id: string; number: number | null; title: string; url: string | null; slot: number | null }
export interface BoardRequest {
  id: string; kind: 'todo' | 'agent'; title: string; due: string | null; doneAt: string | null;
  state: RequestState;
  /** The old free-text domain. Kept as stored; the area replaces it in the Work page (#209). */
  domain: string;
  /** #209: the explicit area of a to-do without a project. Null is "To sort". Absent on derived rows. */
  area?: import('./work-areas').AreaId | null;
  thread: string | null; ticket: RequestTicket | null;
  threadIds?: string[];
  owner: { id: string; name: string } | null; eta: string | null; proof: string[];
  noteLine: { noteId: string; line: number; text: string } | null;
  revision: number; createdAt: string;
  /** Exact local task status, kept for a lossless Undo of a to-do action. */
  taskStatus?: string;
  /** Explicit project scope for a captured request, including Unsorted (null). */
  projectId?: string | null;
  /**
   * #287: an agent marked this project to-do obsolete. The row leaves every open, late and Today list
   * (`WorkBoardStore.list()` drops it); the project page folds it under "Obsolete" until he restores it.
   */
  obsolete?: TodoObsolete;
  /**
   * #336: each time he postponed this to-do from its row menu, oldest first. The last entry whose `to` is the current
   * due date is the one in effect; the row shows "Postponed · <reason>". Agents read it through `board_project get`.
   */
  postponed?: TodoPostpone[];
  /** #336: he closed it as not needed. Like `obsolete`, the row leaves every open list until he restores it. */
  closed?: TodoClosed;
  /** #336: he deleted it from the row menu. Kept for his Undo; never shown, never counted, never given to agents. */
  deleted?: TodoDeleted;
  /** #337: one word from the configured set (`todoLabels`). Absent or null: no label. */
  label?: string | null;
  /** #337: someday, not soon. An open backlog to-do is in the Backlog fold, never in Today, Upcoming, Anytime or Late. */
  backlog?: boolean;
  /** #337: the agent that recorded it with `board_project add_task` (its Board session id and its name then). */
  createdBy?: TodoRecorder;
  runMode?: 'direct' | 'subagent';
  /*
   * #365: the task's four parts. Who acts is the row itself: `kind: 'todo'` with no `owner` is his (he ticks it);
   * `kind: 'agent'` with `owner` is that agent's (it starts, finishes or drops it with `board_project task_state`).
   */
  /** Why this task exists, in one line. Absent or null on an old row: shown as « à préciser ». */
  why?: string | null;
  /** Who asked, when, and his exact words when he asked. */
  origin?: TaskOrigin | null;
  /** One testable line: when the task is finished. */
  doneWhen?: string | null;
  /** What was done, in one line, written when it is finished. */
  result?: string | null;
  /** Paths or links the task produced or needs. */
  files?: string[];
  /** #365: an agent task the agent started. */
  startedAt?: string | null;
  /** #365: an agent recorded that he did this task himself, outside the Board, with a proof. */
  doneBy?: TaskDoneBy;
}
/** #365: where a task comes from. `by`: "Owner" or an agent's name; `at`: a date or a date-time; `quote`: his words. */
export interface TaskOrigin { by: string; at: string; quote?: string | null }
/** #365: an agent noted that he did his task outside the Board (`task_state done_by_Owner`). */
export interface TaskDoneBy { by: string; name: string; at: string; quote: string | null }
/** #365: the longest why, done-when, result or reason line, in characters. */
export const TASK_LINE_MAX = 300;
/** #365: a task row of the task store (`todo:<uuid>`) that an agent owns. */
export const isAgentTask = (row: Pick<BoardRequest, 'id' | 'kind' | 'owner'>) => row.kind === 'agent' && !!row.owner && row.id.startsWith('todo:');
/** #365: one of his open tasks: his to tick, not someday, not shelved. */
export const isHisOpenTask = (row: Pick<BoardRequest, 'kind' | 'owner' | 'state' | 'backlog' | 'obsolete' | 'closed' | 'deleted'>) =>
  row.kind === 'todo' && !row.owner && row.state !== 'done' && !inBacklog(row) && !isShelved(row);
/** #365: his group shows at most this many open rows; the rest fold under « + n autres ». */
export const FOCUS_CAP = 5;
/**
 * #365: his open tasks in focus order: late first, then the dated ones by due, then the ones with no date, by title.
 * `shown` holds at most FOCUS_CAP rows; `more` the rest, in the same order.
 */
export function focusOrder<T extends Pick<BoardRequest, 'due' | 'title'>>(rows: T[], now: string | Date, cap = FOCUS_CAP): { shown: T[]; more: T[] } {
  const rank = (row: T) => !row.due ? 2 : isLate(row.due, now) ? 0 : 1;
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b) || (a.due ?? '').localeCompare(b.due ?? '') || a.title.localeCompare(b.title));
  return { shown: sorted.slice(0, cap), more: sorted.slice(cap) };
}
/** #337: who recorded a to-do for him. `sessionId` is the caller's Board id (`claude:<uuid>`). */
export interface TodoRecorder {
  sessionId: string; name: string;
  /** #464: every session of the role this caller holds now (from the Board's role binding). Set on task_state only, never stored. */
  roleSessionIds?: string[];
  /** #464: sessions of another role. A session that left its role keeps none of the role's tasks. */
  releasedSessionIds?: string[];
}
/** #337: an open to-do in the backlog. A done to-do is done, whatever its bucket. */
export const inBacklog = (row: Pick<BoardRequest, 'backlog' | 'state'>) => !!row.backlog && row.state !== 'done';
/** #337: the state the Asked view shows. Closed covers closed as not needed, obsolete, and a ticket cancelled. */
export type AskedState = 'open' | 'in-progress' | 'done' | 'closed';
/**
 * #337: one task he gave an agent, in the Work › Asked view: a to-do an agent recorded with `board_project add_task`,
 * or a ticket an agent started with `board_work`. The page resolves `projectId` (to-dos) or `ticketId` (tickets) to a
 * project through its own name gate.
 */
export interface AskedRow {
  id: string;
  kind: 'todo' | 'ticket';
  title: string;
  label: string | null;
  backlog: boolean;
  state: AskedState;
  /** A to-do: its Board project id (null: no project). A ticket: null. */
  projectId: string | null;
  /** A ticket: its id. A to-do: the ticket it is linked to, if any. */
  ticketId: string | null;
  ticket: RequestTicket | null;
  agent: { id: string; name: string } | null;
  askedAt: string;
  due: string | null;
  /** A to-do: the revision his row menu writes with. A ticket: null. */
  revision: number | null;
  /** A to-do's postpones, for its quiet line. */
  postponed?: TodoPostpone[];
  /** #365: the agent that owns the task; null or absent: his. His row menu never acts on an agent's task. */
  owner?: { id: string; name: string } | null;
  /** #376: a to-do's why and done-when, when they exist (absent on a ticket). */
  why?: string | null;
  doneWhen?: string | null;
  /** #376: when an agent started and finished it (a task's own state, or a ticket's board_work start and end), and the result and proof. */
  startedAt?: string | null;
  doneAt?: string | null;
  result?: string | null;
  proof?: string[];
}
export interface AskedSnapshot { rows: AskedRow[]; labels: string[]; generatedAt: string }
/** #336: one postpone. `from` is the due date before it (null: no date); `by` is `owner` for the Board page. */
export interface TodoPostpone { from: string | null; to: string; reason: string | null; at: string; by: string }
/** #336: why and when he closed a to-do as not needed. `reason` is optional (null). */
export interface TodoClosed { reason: string | null; at: string; by: string }
export interface TodoDeleted { at: string; by: string; reason?: string | null }
/** #336: the longest reason he can give for a postpone or a close, in characters. */
export const TODO_REASON_MAX = 300;
/** #336: the postpone in effect: the last one, while the due date is still the date it set. */
export function currentPostpone(row: Pick<BoardRequest, 'postponed' | 'due' | 'state'>): TodoPostpone | null {
  const last = row.postponed?.at(-1);
  return last && row.state !== 'done' && last.to === row.due ? last : null;
}
/** #336: a stored to-do that is not in his open lists (obsolete, closed or deleted). */
export const isShelved = (row: Pick<BoardRequest, 'obsolete' | 'closed' | 'deleted'>) => !!(row.obsolete || row.closed || row.deleted);
/** #287: why and by whom a to-do no longer applies. `by` is the caller's board id; `name` its label at that time. */
export interface TodoObsolete { reason: string; by: string; name: string; at: string }
/** #287: the longest obsolete reason, in characters. */
export const OBSOLETE_REASON_MAX = 300;
export interface AgentPostIt { id: string; owner: string; text: string; at: string; ticket: RequestTicket | null }
export interface WorkBoardFilters { domain?: string; agent?: string; thread?: string; group?: 'date' | 'state' }
export interface WorkBoardSnapshot {
  rows: BoardRequest[]; notes: AgentPostIt[];
  /** #336: his to-dos closed as not needed, newest first. Not in `rows`, groups or counts. */
  closed?: BoardRequest[];
  groups: { name: string; ids: string[] }[];
  counts: { todo: number; inProgress: number; doneToday: number; late: number; yoursToday: number };
  filters: { domains: string[]; agents: { id: string; name: string }[]; threads: { id:string;name:string }[] };
  generatedAt: string;
}
export type TodoWrite = { requestId: string } & (
  | { action: 'create'; title: string; due?: string | null; domain?: string; area?: import('./work-areas').AreaId | null; thread?: string | null; ticket?: string | null; assignee?: 'coach' | 'tutor'; projectId?: string | null;
    /** #337 */ label?: string | null; backlog?: boolean }
  | { action: 'update'; id: string; expectedRevision: number; title?: string; due?: string | null; state?: RequestState; taskStatus?: string; area?: import('./work-areas').AreaId | null;
    /** #337: retag (null: no label) and Move to backlog / out of the backlog. */ label?: string | null; backlog?: boolean }
  | { action: 'note-line'; noteId: string; expectedRevision: number; line: number }
  /** #287: his Restore on an obsolete to-do: it goes back to his open lists. */
  | { action: 'restore'; id: string; expectedRevision: number }
  /** #336: his row menu. Postpone moves the due date and records why; `unpostpone` is its Undo. */
  | { action: 'postpone'; id: string; expectedRevision: number; to: string; reason?: string | null }
  | { action: 'unpostpone'; id: string; expectedRevision: number }
  /** #336: Close as not needed, with an optional reason. `restore` reopens it. */
  | { action: 'close'; id: string; expectedRevision: number; reason?: string | null }
  /** #336: Delete keeps the row hidden for Undo (`restore`). */
  | { action: 'delete'; id: string; expectedRevision: number }
);
const parisDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() });
const clock = () => new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekday = () => new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), weekday: 'short' });
const fullDay = () => new Intl.DateTimeFormat('en-GB', { timeZone: boardTimezone(), weekday: 'short', day: 'numeric', month: 'short' });
export const parisDayOf = (at: string | Date): string => typeof at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : parisDate().format(new Date(at));
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400_000);
export function lateDays(due: string | null, now: string | Date): number {
  return due ? Math.max(0, daysBetween(parisDayOf(due), parisDayOf(now))) : 0;
}
export function isLate(due: string | null, now: string | Date): boolean {
  return !!due && (lateDays(due, now) > 0 || due.length > 10 && Date.parse(due) < new Date(now).getTime());
}
export function dueWords(due: string | null, now: string | Date): string {
  if (!due) return 'No date';
  const distance = daysBetween(parisDayOf(now), parisDayOf(due)), date = new Date(`${parisDayOf(due)}T12:00:00Z`);
  if (distance < 0) return `Due ${fullDay().format(date)} · ${-distance} ${distance === -1 ? 'day' : 'days'} late`;
  const label = distance === 0 ? 'Today' : distance === 1 ? 'Tomorrow' : distance < 7 ? weekday().format(date) : fullDay().format(date);
  const minutes = due.length > 10 ? Math.floor((new Date(now).getTime() - Date.parse(due)) / 60_000) : 0;
  const late = distance === 0 && minutes > 0 ? ` · ${minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`} late` : '';
  return `${label}${due.length > 10 ? ` ${clock().format(new Date(due))}` : ''}${late}`;
}
export const doneWords = (at: string) => `Done ${clock().format(new Date(at))}`;
export const parisDateTimeInput = (at: string) => `${parisDayOf(at)}T${clock().format(new Date(at))}`;
/** A Paris wall time has no browser-time-zone dependency. Skipped spring times are refused. */
export function parisDateTime(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  return wallTimeInstants(value.slice(0,10),value.slice(11),boardTimezone())[0] ?? null;
}
export function etaWords(row: BoardRequest, now: string | Date): string {
  return row.eta ? `${row.owner?.name ?? 'Agent'} says: ${dueWords(row.eta, now).replace(/^Today/, 'today')}` : 'no ETA given';
}
export function requestGroup(row: BoardRequest, now: string | Date): RequestGroup {
  if (row.state === 'done') return 'Done';
  // #337: someday is never Today or This week.
  if (!row.due || inBacklog(row)) return 'Later';
  const today = parisDayOf(now), day = parisDayOf(row.due);
  if (day <= today) return 'Today';
  return daysBetween(today, day) <= 6 ? 'This week' : 'Later';
}
/**
 * The To-dos date group of one of his to-dos. A due date or a due time on today's Board date is Today, and so is
 * anything late (before now); a due time later today is Today, not late (15/11: `2026-11-15T23:59:00+01:00`).
 */
export function todoDateGroup(row: Pick<BoardRequest, 'state' | 'due' | 'backlog'>, now: string | Date): 'today' | 'upcoming' | 'anytime' | 'backlog' | 'done' {
  if (row.state === 'done') return 'done';
  // #337: the Backlog fold wins over a date: someday is never Today.
  if (inBacklog(row)) return 'backlog';
  if (!row.due) return 'anytime';
  return parisDayOf(row.due) <= parisDayOf(now) ? 'today' : 'upcoming';
}
export function todayRequests(rows: BoardRequest[], now: string | Date) {
  const today = parisDayOf(now), own = rows.filter(row => row.kind === 'todo');
  // #337: a backlog to-do is never due or late on Today.
  const late = own.filter(row => row.state !== 'done' && !inBacklog(row) && isLate(row.due, now));
  return {
    // #365: an agent's task (task store) is never in his due or late lists. His deadline on an agent's ticket still shows.
    due: rows.filter(row => row.state !== 'done' && !inBacklog(row) && !isAgentTask(row) && row.due && parisDayOf(row.due) === today && !isLate(row.due, now)),
    late: late.filter(row => lateDays(row.due, now) < 7), older: late.filter(row => lateDays(row.due, now) >= 7),
    done: own.filter(row => row.doneAt && parisDayOf(row.doneAt) === today),
  };
}
export function noteGesture(line: string): { title: string; agent: string | null } | null {
  const match = /^\s*- \[ \]\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  const agent = /\s+:\s*([\w-]+)\s*$/.exec(match[1]);
  const title = (agent ? match[1].slice(0, agent.index) : match[1]).trim();
  return title ? { title, agent: agent?.[1].toLowerCase() ?? null } : null;
}
