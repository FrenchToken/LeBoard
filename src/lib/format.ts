import { dateFormat, INTL, type Locale } from '../i18n/locale';

/*
 * Every function takes the interface language last. The default stays 'fr'
 * for callers written before the English interface; the UI always passes it.
 */

const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const SHORT_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
const SHORT_DAY_YEAR: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
const WEEKDAY_LONG: Intl.DateTimeFormatOptions = { weekday: 'long' };
const WEEKDAY_SHORT: Intl.DateTimeFormatOptions = { weekday: 'short' };
const LONG_DAY: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long' };
const FULL: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' };

const WORDS: Record<Locale, {
  unknown: string; Unknown: string; justNow: string; minutesAgo: (m: number) => string; hoursAgo: (h: number) => string;
  yesterdayAt: (clock: string) => string; on: (day: string) => string; now: string; yesterday: string;
}> = {
  fr: {
    unknown: 'date inconnue', Unknown: 'Date inconnue', justNow: 'à l’instant',
    minutesAgo: m => `il y a ${m} min`, hoursAgo: h => `il y a ${h} h`,
    yesterdayAt: clock => `hier, ${clock}`, on: day => `le ${day}`, now: 'maintenant', yesterday: 'hier',
  },
  en: {
    unknown: 'unknown date', Unknown: 'Unknown date', justNow: 'just now',
    minutesAgo: m => `${m} min ago`, hoursAgo: h => `${h} h ago`,
    yesterdayAt: clock => `yesterday, ${clock}`, on: day => `on ${day}`, now: 'now', yesterday: 'yesterday',
  },
};

export function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  return Number.isNaN(time) || time <= 0 ? null : date;
}

function startOfDay(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

function daysBetween(now: number, date: Date): number {
  return Math.round((startOfDay(new Date(now)) - startOfDay(date)) / 86_400_000);
}

export function capitalize(value: string, locale: Locale = 'fr'): string {
  return value ? value[0].toLocaleUpperCase(INTL[locale]) + value.slice(1) : value;
}

/** Long relative form used in sentences and detail headers. */
export function relativeTime(value: string | null | undefined, now: number, locale: Locale = 'fr'): string {
  const words = WORDS[locale];
  const date = toDate(value);
  if (!date) return words.unknown;
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 45) return words.justNow;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return words.minutesAgo(minutes);
  const days = daysBetween(now, date);
  if (days === 0) return words.hoursAgo(Math.round(minutes / 60));
  const clock = dateFormat(locale, CLOCK).format(date);
  if (days === 1) return words.yesterdayAt(clock);
  if (days < 7) return `${dateFormat(locale, WEEKDAY_LONG).format(date)}, ${clock}`;
  const sameYear = new Date(now).getFullYear() === date.getFullYear();
  return words.on(dateFormat(locale, sameYear ? SHORT_DAY : SHORT_DAY_YEAR).format(date));
}

/** Compact form for list columns. */
export function shortTime(value: string | null | undefined, now: number, locale: Locale = 'fr'): string {
  const date = toDate(value);
  if (!date) return '—';
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 60) return WORDS[locale].now;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const days = daysBetween(now, date);
  if (days === 0) return dateFormat(locale, CLOCK).format(date);
  if (days === 1) return WORDS[locale].yesterday;
  if (days < 7) return dateFormat(locale, WEEKDAY_SHORT).format(date);
  return dateFormat(locale, new Date(now).getFullYear() === date.getFullYear() ? SHORT_DAY : SHORT_DAY_YEAR).format(date);
}

export function clockTime(value: string | null | undefined, locale: Locale = 'fr'): string {
  const date = toDate(value);
  return date ? dateFormat(locale, CLOCK).format(date) : '';
}

export function fullDateTime(value: string | null | undefined, locale: Locale = 'fr'): string {
  const date = toDate(value);
  return date ? capitalize(dateFormat(locale, FULL).format(date), locale) : WORDS[locale].Unknown;
}

export function longDate(value: Date | string | null | undefined, locale: Locale = 'fr'): string {
  const date = toDate(value ?? null);
  return date ? capitalize(dateFormat(locale, LONG_DAY).format(date), locale) : '';
}

export type DayBucket = 'today' | 'yesterday' | 'week' | 'older' | 'unknown';

export function dayBucket(value: string | null | undefined, now: number): DayBucket {
  const date = toDate(value);
  if (!date) return 'unknown';
  const days = daysBetween(now, date);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return 'week';
  return 'older';
}

/** French uses the singular for zero and one. Interface text uses the dictionaries instead. */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${Math.abs(count) <= 1 ? one : many}`;
}

export function middleTruncate(value: string, max = 22): string {
  if (value.length <= max) return value;
  const head = Math.ceil((max - 1) * 0.6);
  return `${value.slice(0, head)}…${value.slice(value.length - (max - 1 - head))}`;
}

export function basename(path: string | null): string | null {
  if (!path) return null;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? path;
}
