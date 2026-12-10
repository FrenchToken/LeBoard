import type { CalendarEvent } from '../../shared/calendar';
import { boardTimezone } from '../../shared/board-settings';

export interface RoutineNight { id: string; day: string; start: string; end: string; events: CalendarEvent[] }
/** A night starts at noon. A 03:00 run belongs to the previous evening, even across a DST change. */
export function routineNightDay(start: string, timeZone = boardTimezone()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(start));
  const part = (key: string) => parts.find(p => p.type === key)!.value;
  const day = `${part('year')}-${part('month')}-${part('day')}`;
  if (Number(part('hour')) >= 12) return day;
  const previous = new Date(`${day}T12:00:00Z`); previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}
export function routineNights(events: CalendarEvent[], timeZone = boardTimezone()): RoutineNight[] {
  const groups = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    if (!event.routine) continue;
    const day = routineNightDay(event.start, timeZone);
    groups.set(day, [...(groups.get(day) ?? []), event]);
  }
  return [...groups].map(([day, rows]) => {
    rows.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const last = Math.max(...rows.map(row => Date.parse(row.end ?? row.start) + (row.end ? 0 : 30 * 60_000)));
    return { id: `routine-night:${day}`, day, start: rows[0].start, end: new Date(last).toISOString(), events: rows };
  });
}

export interface RoutineDayGroup { id: string; day: string; name: string; events: CalendarEvent[] }
/** Natural-height rail rows, one per routine and civil day. Input events and exact run identities stay intact. */
export function routineDayGroups(events: CalendarEvent[], timeZone = boardTimezone()): RoutineDayGroup[] {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone });
  const groups = new Map<string, RoutineDayGroup>();
  for (const event of events) {
    if (!event.routine) continue;
    const day = date.format(new Date(event.start)), id = `routine-day:${day}:${event.routine.routineId}`;
    const group = groups.get(id) ?? { id, day, name: event.routine.name, events: [] };
    group.events.push(event); groups.set(id, group);
  }
  return [...groups.values()].map(group => ({ ...group, events: [...group.events].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) }))
    .sort((a, b) => a.day.localeCompare(b.day) || Date.parse(a.events[0].start) - Date.parse(b.events[0].start) || a.id.localeCompare(b.id));
}

/** A scheduled placeholder has no run receipt. It never inflates today's recorded run count. */
export function recordedRoutineEvents(events: CalendarEvent[]): CalendarEvent[] {
  return events.filter(event => event.routine && (event.routine.startedAt || event.routine.finishedAt || !['scheduled', 'unknown'].includes(event.routine.outcome)));
}
