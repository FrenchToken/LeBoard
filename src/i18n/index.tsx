import { systemText } from './system';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiFailure } from '../api';
import { clockTime, fullDateTime, longDate, relativeTime, shortTime } from '../lib/format';
import {
  clockSeconds, formatDuration, formatExact, formatLimitWindow, formatRate, formatShare, formatTokens, formatWindow,
  longDay, parseLimitWindow, shortDay, untilText,
} from '../lib/usage';
import type { Messages } from './en';
import { fallbackEn } from './sync-fallback';
import { applyLocale, dateFormat, numberFormat, readLocale, storeLocale, type Locale } from './locale';

export type { Messages } from './en';
export type { Locale } from './locale';

const loadedMessages: Partial<Record<Locale, Messages>> = fallbackEn ? { en: fallbackEn } : {};
const inflightMessages = new Map<Locale, Promise<Messages>>();

/** Loads only the requested language dictionary and caches it for synchronous reads. */
export function loadLocaleMessages(locale: Locale): Promise<Messages> {
  const ready = loadedMessages[locale];
  if (ready) return Promise.resolve(ready);
  const existing = inflightMessages.get(locale);
  if (existing) return existing;
  const load = (locale === 'fr'
    ? import('./fr').then(module => module.fr)
    : import('./en').then(module => module.en)
  ).then(messages => {
    loadedMessages[locale] = messages;
    return messages;
  }).finally(() => {
    inflightMessages.delete(locale);
  });
  inflightMessages.set(locale, load);
  return load;
}

/** Text resolved at render time, so a stored toast or form error follows a language switch. */
export type Localized = (t: Messages) => string;
export type Text = string | Localized;

/** Formatters bound to one language. Built once per language, never per render. */
export interface Format {
  number: (value: number) => string;
  decimal: (value: number) => string;
  relativeTime: (value: string | null | undefined, now: number) => string;
  shortTime: (value: string | null | undefined, now: number) => string;
  clockTime: (value: string | null | undefined) => string;
  fullDateTime: (value: string | null | undefined) => string;
  longDate: (value: Date | string | null | undefined) => string;
  tokens: (value: number | null) => string;
  exact: (value: number | null) => string;
  rate: (value: number | null) => string;
  share: (value: number | null) => string;
  window: (seconds: number | null) => string;
  duration: (ms: number | null) => string;
  shortDay: (date: string) => string;
  longDay: (date: string) => string;
  clockSeconds: (at: string | null) => string;
  until: (at: string | null, now: number) => string | null;
  limitWindow: (window: string) => string;
  parseLimitWindow: (window: string) => { duration: string | null; bucket: string | null };
  axisHour: Intl.DateTimeFormat;
  axisDay: Intl.DateTimeFormat;
  axisTip: Intl.DateTimeFormat;
}

const formats = new Map<Locale, Format>();

export function formatFor(locale: Locale): Format {
  const cached = formats.get(locale);
  if (cached) return cached;
  const integer = numberFormat(locale);
  const decimal = numberFormat(locale, { maximumFractionDigits: 1 });
  const format: Format = {
    number: value => integer.format(value),
    decimal: value => decimal.format(value),
    relativeTime: (value, now) => relativeTime(value, now, locale),
    shortTime: (value, now) => shortTime(value, now, locale),
    clockTime: value => clockTime(value, locale),
    fullDateTime: value => fullDateTime(value, locale),
    longDate: value => longDate(value, locale),
    tokens: value => formatTokens(value, locale),
    exact: value => formatExact(value, locale),
    rate: value => formatRate(value, locale),
    share: value => formatShare(value, locale),
    window: seconds => formatWindow(seconds, locale),
    duration: ms => formatDuration(ms, locale),
    shortDay: date => shortDay(date, locale),
    longDay: date => longDay(date, locale),
    clockSeconds: at => clockSeconds(at, locale),
    until: (at, now) => untilText(at, now, locale),
    limitWindow: window => formatLimitWindow(window, locale),
    parseLimitWindow: window => parseLimitWindow(window, locale),
    axisHour: dateFormat(locale, { hour: '2-digit', minute: '2-digit' }),
    axisDay: dateFormat(locale, { day: 'numeric', month: 'short' }),
    axisTip: dateFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  };
  formats.set(locale, format);
  return format;
}

/**
 * System messages from the local server are still written in French. Errors
 * the client builds itself are always translated; a server message is
 * replaced by the dictionary entry of its code when the interface is not in
 * French, and kept as written when no code is known.
 */
export function failureText(failure: ApiFailure, t: Messages): string {
  if (!failure.fromServer) {
    switch (failure.code) {
      case 'TIMEOUT': return t.errors.timeout;
      case 'INVALID_RESPONSE': return t.errors.invalid;
      case 'NETWORK': return t.errors.network;
      default: return failure.status > 0 ? t.errors.http(failure.status) : t.errors.network;
    }
  }
  if (t.locale === 'fr') return failure.message;
  return t.errors.server[failure.code] ?? systemText(failure.message, t.locale);
}

/** A server sentence that comes with a known outcome: the outcome's own wording outside French. */
export function serverSentence(original: string | null | undefined, translated: string, t: Messages): string {
  return t.locale === 'fr' && original ? original : translated;
}

export const say = (text: Text, t: Messages) => (typeof text === 'function' ? text(t) : text);

interface I18n { locale: Locale; setLocale: (locale: Locale) => void; t: Messages; f: Format }

const I18nContext = createContext<I18n | null>(null);

/**
 * Holds the language only. Switching re-renders consumers in place: no
 * provider, draft, filter or focus is remounted.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setState] = useState<Locale>(readLocale);
  const [messages, setMessages] = useState<Messages | null>(() => loadedMessages[locale] ?? fallbackEn ?? null);
  useEffect(() => { applyLocale(locale); }, [locale]);
  useEffect(() => {
    const cached = loadedMessages[locale];
    if (cached) {
      setMessages(cached);
      return;
    }
    let cancelled = false;
    void loadLocaleMessages(locale).then(loaded => {
      if (!cancelled) setMessages(loaded);
    });
    return () => { cancelled = true; };
  }, [locale]);
  const setLocale = useCallback((next: Locale) => {
    storeLocale(next);
    const cached = loadedMessages[next];
    if (cached) {
      setMessages(cached);
      setState(next);
      return;
    }
    void loadLocaleMessages(next).then(loaded => {
      setMessages(loaded);
      setState(next);
    });
  }, []);
  const value = useMemo<I18n | null>(
    () => (messages ? { locale, setLocale, t: messages, f: formatFor(locale) } : null),
    [locale, messages, setLocale],
  );
  if (!value) return null;
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The locale where a provider may be missing (a component also rendered alone, in a test): English by default. */
export function useLocaleOrEnglish(): 'en' | 'fr' {
  return useContext(I18nContext)?.t.locale === 'fr' ? 'fr' : 'en';
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider.');
  return value;
}
