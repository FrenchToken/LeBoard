import type { CalendarDefinition, CalendarEvent } from '../shared/calendar';
import { CalendarError, calendarHash, validCalendarTimes } from './calendar-validation';
import { calendarOccurrenceIdentity } from '../shared/calendar-occurrence';
import { WINDOWS_TIME_ZONES } from './calendar-windows-zones';

type Json = Record<string, any>;
export interface ProviderEventSource { source: 'google' | 'microsoft'; accountId: string; calendarId: string; observedAt: string }

/** Only an exact provider UID and original occurrence establish an EventKit copy. Titles never do. */
export function calendarCopiesForAgent(events: CalendarEvent[], definitions: CalendarDefinition[]) {
  const identity = calendarOccurrenceIdentity;
  const providers = new Map<string, CalendarEvent[]>(), busy = new Set<string>(), hidden = new Set<string>();
  for (const item of events) {
    const key = identity(item);
    if (key && (item.source === 'google' || item.source === 'microsoft')) providers.set(key, [...providers.get(key) ?? [], item]);
  }
  for (const item of events) if (item.source === 'eventkit') {
    const copies = providers.get(identity(item) ?? '');
    if (!copies?.length) {
      // Old bridge caches lack the civil original date. Keep both entries, but never widen their privacy.
      if (item.allDay && !identity(item) && item.externalLink?.externalIdentifier && definitions.find(d => d.id === item.calendarId)?.agentAccess !== 'titles') {
        for (const copy of events) if (copy.allDay && (copy.source === 'google' || copy.source === 'microsoft') && copy.externalLink?.externalIdentifier === item.externalLink.externalIdentifier) busy.add(copy.id);
      }
      continue;
    }
    hidden.add(item.id);
    // Deduplication must never turn a busy-only copy into a title-bearing event.
    if (definitions.find(d => d.id === item.calendarId)?.agentAccess !== 'titles') for (const copy of copies) busy.add(copy.id);
  }
  return { events: events.filter(item => !hidden.has(item.id)), busy };
}

/** Provider times are normalized once. A missing offset never becomes the server's local timezone. */
function stamp(value: unknown): string {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  return new Date(value).toISOString();
}
function civil(value: unknown): string {
  const date = typeof value === 'string' ? value.slice(0, 10) : '';
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  return date;
}
function utc(value: unknown): string {
  if (typeof value !== 'string') throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  return stamp(/(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
}
/** Graph originalStart is UTC even when the occurrence was a local all-day date. */
function originalCivilDate(value: unknown, zone: unknown): string {
  if (typeof zone !== 'string' || !zone) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  const instant = utc(value), timeZone = WINDOWS_TIME_ZONES[zone] ?? zone;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(instant));
    const field = (type: string) => parts.find(part => part.type === type)?.value;
    return civil(`${field('year')}-${field('month')}-${field('day')}`);
  } catch { throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503); }
}
function link(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && ['calendar.google.com', 'www.google.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.live.com'].includes(u.hostname) ? value : null;
  } catch { return null; }
}
function event(source: ProviderEventSource, id: string, title: unknown, start: string, end: string, allDay: boolean, uid: unknown, occurrence: string, web: unknown): CalendarEvent {
  if (!validCalendarTimes({ start, end, allDay })) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  const item: CalendarEvent = {
    id: `${source.source}:event:${calendarHash([source.accountId, source.calendarId, id])}`, calendarId: source.calendarId, source: source.source,
    title: typeof title === 'string' && title ? title.slice(0, 1000) : 'Busy', start, end, allDay, due: null, type: null, state: 'planned', sourceState: null,
    provenance: { sourceId: source.calendarId, label: source.source === 'google' ? 'Google Calendar' : 'Microsoft Calendar', observedAt: source.observedAt, conversationId: null, messageId: null, commandId: null },
    link: link(web), revision: calendarHash([id, title, start, end, allDay]), editableBy: [], editableFields: [], reminders: [],
    externalLink: { eventIdentifier: id, calendarId: source.calendarId, externalIdentifier: typeof uid === 'string' ? uid : null, occurrenceStart: occurrence, ...(allDay ? { occurrenceDate: occurrence } : {}), state: 'linked' },
  };
  return item;
}

export function googleCalendarEvent(raw: Json, source: ProviderEventSource): CalendarEvent | null {
  if (typeof raw.id !== 'string' || !raw.id) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
  if (raw.status === 'cancelled') return null;
  const allDay = typeof raw.start?.date === 'string';
  const start = allDay ? civil(raw.start.date) : stamp(raw.start?.dateTime);
  const end = allDay ? civil(raw.end?.date) : stamp(raw.end?.dateTime);
  const original = raw.originalStartTime;
  const occurrence = original ? (allDay ? civil(original.date) : stamp(original.dateTime)) : start;
  return event(source, raw.id, raw.summary, start, end, allDay, raw.iCalUID, occurrence, raw.htmlLink);
}

/** All-day details are fetched in the event's original zone; UTC conversion must never shift their civil date. */
export function graphCalendarEvent(raw: Json, source: ProviderEventSource, originalAllDay?: Json): CalendarEvent | null {
  if (typeof raw.id !== 'string' || !raw.id) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
  if (raw.isCancelled) return null;
  const allDay = raw.isAllDay === true;
  if (!allDay && [raw.start, raw.end].some(value => !/(Z|[+-]\d\d:\d\d)$/.test(value?.dateTime ?? '') && value?.timeZone !== 'UTC')) throw new CalendarError('CALENDAR_PROVIDER_TIME_INVALID', 503);
  if (allDay && (!originalAllDay?.isAllDay || originalAllDay.id !== raw.id)) throw new CalendarError('CALENDAR_PROVIDER_DATA_INVALID', 503);
  const start = allDay ? civil(originalAllDay?.start?.dateTime) : utc(raw.start?.dateTime);
  const end = allDay ? civil(originalAllDay?.end?.dateTime) : utc(raw.end?.dateTime);
  const occurrence = allDay ? raw.originalStart ? originalCivilDate(raw.originalStart, raw.originalStartTimeZone) : start : raw.originalStart ? utc(raw.originalStart) : start;
  return event(source, raw.id, raw.subject, start, end, allDay, raw.iCalUId, occurrence, raw.webLink);
}
