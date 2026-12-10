import type { CalendarEvent } from './calendar';

/** Match the source's original occurrence, never a moved event's displayed start. */
export function calendarOccurrenceIdentity(event: Pick<CalendarEvent, 'allDay' | 'externalLink'>): string | null {
  const link = event.externalLink, uid = link?.externalIdentifier?.trim();
  if (!uid || !link?.occurrenceStart) return null;
  if (event.allDay) {
    const date = link.occurrenceDate ?? link.occurrenceStart;
    const at = Date.parse(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== date) return null;
    return JSON.stringify([uid, `date:${date}`]);
  }
  const instant = Date.parse(link.occurrenceStart);
  return Number.isFinite(instant) ? JSON.stringify([uid, `instant:${instant}`]) : null;
}
