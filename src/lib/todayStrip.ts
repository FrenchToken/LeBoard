import { boardTimezone } from '../../shared/board-settings';
import type { TodaySnapshot } from '../../shared/today';
import { isLate, parisDayOf, type BoardRequest } from '../../shared/work-board';
import { timelineMinute } from './todayTimeline';

/*
 * What the Today strip draws besides calendar events (15/11): to-dos due on the shown day. One rule for "today", the
 * same as the Work board's (shared/work-board parisDayOf): a due date, or a due date and time, on the board's local day.
 * A time puts the to-do on the strip at that minute; a date alone puts it in "Anytime today".
 */

export interface StripTodo { row: BoardRequest; minute: number; late: boolean; done: boolean }

/** A due value with a clock time (ISO date-time), not a bare `YYYY-MM-DD`. */
export const hasDueTime = (due: string | null): due is string => !!due && due.length > 10;

export function stripTodos(board: TodaySnapshot['workBoard'] | undefined, day: string, now: string | number | Date, timeZone = boardTimezone()):
  { timed: StripTodo[]; anytime: BoardRequest[] } {
  if (!board) return { timed: [], anytime: [] };
  const seen = new Set<string>(), rows: BoardRequest[] = [];
  for (const row of [...board.late, ...board.due, ...board.done]) if (!seen.has(row.id)) { seen.add(row.id); rows.push(row); }
  const onDay = rows.filter(row => row.due && parisDayOf(row.due) === day);
  const at = new Date(now);
  const timed = onDay.filter(row => hasDueTime(row.due)).map(row => ({
    row, minute: timelineMinute(row.due!, day, timeZone), done: row.state === 'done', late: row.state !== 'done' && isLate(row.due, at),
  })).sort((a, b) => a.minute - b.minute || a.row.id.localeCompare(b.row.id));
  const anytime = onDay.filter(row => !hasDueTime(row.due) && row.state !== 'done');
  return { timed, anytime };
}

/**
 * Where a to-do opens: its ticket or local task page, its note, its Inbox card. A plain to-do has no page of its own,
 * so it opens in place: its row in Today's list (null here).
 */
export function stripTarget(row: BoardRequest, paths: {
  tickets: (id: string) => string; notes: (id: string) => string; inbox: (id: string) => string;
}): string | null {
  if (row.taskStatus !== undefined) return paths.tickets(row.id);
  if (row.ticket) return paths.tickets(row.ticket.id);
  if (row.id.startsWith('card:')) return paths.inbox(row.id.slice(5));
  if (row.noteLine) return paths.notes(row.noteLine.noteId);
  return null;
}

export interface AgentSegment { ticketId: string; title: string; number: number | null; private: boolean; from: string; to: string; start: number; end: number }

/** The agent lane: one segment per merged working period, on the day's minute scale, and the union of all of them. */
export function agentLane(work: TodaySnapshot['agentWork'], day: string, timeZone = boardTimezone()): { segments: AgentSegment[]; totalMs: number } {
  const segments = (work ?? []).flatMap(ticket => ticket.periods.map(period => ({
    ticketId: ticket.ticketId, title: ticket.title, number: ticket.number, private: ticket.private, from: period.from, to: period.to,
    start: timelineMinute(period.from, day, timeZone), end: timelineMinute(period.to, day, timeZone),
  }))).filter(segment => segment.end >= segment.start).sort((a, b) => a.start - b.start || a.ticketId.localeCompare(b.ticketId));
  let totalMs = 0, edge = -Infinity;
  for (const span of segments.map(s => [Date.parse(s.from), Date.parse(s.to)]).sort((a, b) => a[0] - b[0])) {
    const from = Math.max(span[0], edge);
    if (span[1] > from) totalMs += span[1] - from;
    edge = Math.max(edge, span[1]);
  }
  return { segments, totalMs };
}
