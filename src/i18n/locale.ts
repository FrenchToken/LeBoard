import { boardTimezone } from '../../shared/board-settings';
export const LOCALES = ['en', 'fr'] as const;
export type Locale = (typeof LOCALES)[number];

const KEY = 'master-board.locale';

/** Intl tag per interface language. English uses en-GB: 24-hour clock and day-month order, as the board runs in Paris time. */
export const INTL: Record<Locale, string> = { en: 'en-GB', fr: 'fr-FR' };

/**
 * English unless the user explicitly selected another interface language.
 */
export function readLocale(): Locale {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'en' || stored === 'fr') return stored;
    const initial: Locale = 'en';
    localStorage.setItem(KEY, initial);
    return initial;
  } catch {
    return 'en';
  }
}

export function storeLocale(locale: Locale) {
  try { localStorage.setItem(KEY, locale); } catch { /* In-memory only. */ }
}

export function applyLocale(locale: Locale) {
  document.documentElement.lang = locale;
}

/** Cached Intl formatters: one instance per locale and options, never one per render. */
const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

export function numberFormat(locale: Locale, options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const key = `n|${locale}|${JSON.stringify(options)}`;
  let format = cache.get(key) as Intl.NumberFormat | undefined;
  if (!format) { format = new Intl.NumberFormat(INTL[locale], options); cache.set(key, format); }
  return format;
}

export function dateFormat(locale: Locale, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  options = { ...options, timeZone: options.timeZone === 'Europe/Paris' || !options.timeZone ? boardTimezone() : options.timeZone };
  const key = `d|${locale}|${JSON.stringify(options)}`;
  let format = cache.get(key) as Intl.DateTimeFormat | undefined;
  if (!format) { format = new Intl.DateTimeFormat(INTL[locale], options); cache.set(key, format); }
  return format;
}
