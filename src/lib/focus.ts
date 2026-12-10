import { boardTimezone } from '../../shared/board-settings';
import type { FocusProjectView, FocusSlot } from '../../shared/projects';
import { addDays, parisDayOf } from '../../shared/projects';
import type { Messages, Locale } from '../i18n';

/*
 * Words of the Focus band (#156), in Paris time like the rest of the Board: "This weekend · Sat 7 – Sun 8 Nov",
 * "Today 20:00–20:10", "in 2 h 07".
 */

const TAG: Record<Locale, string> = { en: 'en-GB', fr: 'fr-FR' };
interface Formats { clock: Intl.DateTimeFormat; day: Intl.DateTimeFormat; calendarDay: Intl.DateTimeFormat; calendarDayMonth: Intl.DateTimeFormat }
const cache = new Map<Locale, Formats>();
function formats(locale: Locale): Formats {
  let found = cache.get(locale);
  if (!found) {
    const tag = TAG[locale] ?? 'en-GB';
    found = {
      clock: new Intl.DateTimeFormat(tag, { timeZone: boardTimezone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
      day: new Intl.DateTimeFormat(tag, { timeZone: boardTimezone(), weekday: 'short', day: 'numeric', month: 'short' }),
      // A YYYY-MM-DD day read at noon UTC is that same day everywhere.
      calendarDay: new Intl.DateTimeFormat(tag, { timeZone: 'UTC', weekday: 'short', day: 'numeric' }),
      calendarDayMonth: new Intl.DateTimeFormat(tag, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }),
    };
    cache.set(locale, found);
  }
  return found;
}
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const clean = (text: string) => text.replace(/\./g, '').replace(/\s+/g, ' ').trim();

export const clock = (at: string, locale: Locale) => formats(locale).clock.format(new Date(at));

/** "Today", "Tomorrow", "Yesterday", or "Sat 7 Nov". */
export function dayWord(at: string, now: number, locale: Locale, m: Messages): string {
  const day = parisDayOf(new Date(at)), today = parisDayOf(now);
  if (day === today) return m.focus.today;
  if (day === addDays(today, 1)) return m.focus.tomorrow;
  if (day === addDays(today, -1)) return m.focus.yesterday;
  return clean(formats(locale).day.format(new Date(at)));
}

/** "Today 20:00–20:10", or across days "Today 22:00 – Tomorrow 08:00". */
export function slotWords(slot: FocusSlot | null, now: number, locale: Locale, m: Messages): string {
  if (!slot) return '';
  const startDay = dayWord(slot.start, now, locale, m), endDay = dayWord(slot.end, now, locale, m);
  return parisDayOf(new Date(slot.start)) === parisDayOf(new Date(slot.end))
    ? `${startDay} ${clock(slot.start, locale)}–${clock(slot.end, locale)}`
    : `${startDay} ${clock(slot.start, locale)} – ${endDay} ${clock(slot.end, locale)}`;
}

/** 45 min → "45 min", 127 min → "2 h 07", 120 → "2 h". */
export function durationWords(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} h ${String(rest).padStart(2, '0')}` : `${hours} h`;
}

/** "in 2 h 07" while it is within a day, "now" during the slot, nothing further ahead. */
export function untilWords(slot: FocusSlot | null, now: number, m: Messages): string {
  if (!slot) return '';
  const start = Date.parse(slot.start), end = Date.parse(slot.end);
  if (start <= now && now <= end) return m.focus.nowOn;
  if (start > now && start - now < 24 * 3_600_000) return m.focus.inTime(durationWords(start - now));
  return '';
}

/** "Sat 7 – Sun 8 Nov", or "Sat 31 Oct – Sun 1 Nov" across months. */
export function periodDays(project: Pick<FocusProjectView, 'start' | 'end'>, locale: Locale): string {
  const f = formats(locale), sameMonth = project.start.slice(0, 7) === project.end.slice(0, 7);
  const end = clean(f.calendarDayMonth.format(noon(project.end)));
  if (project.start === project.end) return end;
  return `${clean((sameMonth ? f.calendarDay : f.calendarDayMonth).format(noon(project.start)))} – ${end}`;
}

/** "This weekend · Sat 7 – Sun 8 Nov" for a current project, "Weekend · Sat 31 Oct – Sun 1 Nov" for a past one. */
export function periodWords(project: Pick<FocusProjectView, 'start' | 'end' | 'horizon' | 'current'>, locale: Locale, m: Messages): string {
  return `${(project.current ? m.focus.current : m.focus.past)[project.horizon]} · ${periodDays(project, locale)}`;
}

/** The short name of a project in the one-line view: the words before its first colon. */
export const shortTitle = (title: string) => { const head = title.split(':')[0].trim(); return head.length >= 3 ? head : title; };
