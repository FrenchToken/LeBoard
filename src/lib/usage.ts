import { boardTimezone } from '../../shared/board-settings';
import type { Provider, TokenCounts, UsageAgent, UsageDay, UsageDiagnosticDay, UsageLimit } from '../../shared/contracts';
import { dateFormat, numberFormat, type Locale } from '../i18n/locale';
import { capitalize, toDate } from './format';

/*
 * Labels live in the dictionaries (src/i18n). Formatting functions take the
 * interface language last; the 'fr' default keeps earlier callers unchanged.
 */

/** The four disjoint classes shown in the interface. */
export const CLASSES = ['inputUncached', 'cacheRead', 'cacheWrite', 'output'] as const;
export type TokenClass = (typeof CLASSES)[number];

/**
 * A summed field. `value` is null only when no row reported it; `missing` counts
 * rows that lacked it, or whose own aggregate already lacked it (`counts.missing`).
 * A numeric value with `missing > 0` is an incomplete subtotal.
 */
export interface Sum { value: number | null; missing: number }
/**
 * The four disjoint classes, plus `inputTotal`: the total input as reported
 * (Codex input_tokens, or the complete Claude sum). It is not a fifth class and
 * is never added to the other inputs.
 */
export type Totals = Record<TokenClass | 'inputTotal', Sum>;
const SUMMED = [...CLASSES, 'inputTotal'] as const;

export function emptyTotals(): Totals {
  return {
    inputUncached: { value: null, missing: 0 },
    cacheRead: { value: null, missing: 0 },
    cacheWrite: { value: null, missing: 0 },
    output: { value: null, missing: 0 },
    inputTotal: { value: null, missing: 0 },
  };
}

const INPUTS = ['inputUncached', 'cacheRead', 'cacheWrite'] as const;

/** Older rows without `inputTotal`: the sum of the three inputs only when all are known and complete. */
function rowInputTotal(counts: TokenCounts): number | null {
  if (counts.inputTotal !== undefined) return counts.inputTotal;
  if (INPUTS.some(field => counts[field] === null || counts.missing?.includes(field))) return null;
  return INPUTS.reduce((acc, field) => acc + (counts[field] ?? 0), 0);
}

export function addInto(totals: Totals, counts: TokenCounts): Totals {
  for (const field of SUMMED) {
    const value = field === 'inputTotal' ? rowInputTotal(counts) : counts[field];
    const incomplete = counts.missing?.includes(field) ?? false;
    if (value === null) totals[field].missing += 1;
    else {
      totals[field].value = (totals[field].value ?? 0) + value;
      if (incomplete) totals[field].missing += 1;
    }
  }
  return totals;
}

export function sumCounts(list: TokenCounts[]): Totals {
  return list.reduce(addInto, emptyTotals());
}

/** Total observed = input total + output. The cache classes are already inside the input total. */
export function grandTotal(totals: Totals): number | null {
  const input = totals.inputTotal.value, output = totals.output.value;
  return input === null && output === null ? null : (input ?? 0) + (output ?? 0);
}

/** The total observed is a subtotal: input total or output absent somewhere. */
export const isPartial = (totals: Totals) => (['inputTotal', 'output'] as const).some(field => totals[field].missing > 0 || totals[field].value === null);

/** The four-class breakdown is incomplete: at least one class absent somewhere. */
export const isBreakdownPartial = (totals: Totals) => CLASSES.some(field => totals[field].missing > 0 || totals[field].value === null);

export const formatTokens = (value: number | null, locale: Locale = 'fr') =>
  (value === null ? '—' : numberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value));
export const formatExact = (value: number | null, locale: Locale = 'fr') =>
  (value === null ? (locale === 'fr' ? 'non rapporté' : 'not reported') : `${numberFormat(locale).format(value)} tokens`);
export const formatRate = (value: number | null, locale: Locale = 'fr') =>
  (value === null ? '—' : numberFormat(locale, { maximumFractionDigits: 1 }).format(value));

export function formatWindow(seconds: number | null, locale: Locale = 'fr'): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return locale === 'fr' ? 'fenêtre inconnue' : 'unknown window';
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${numberFormat(locale, { maximumFractionDigits: 1 }).format(seconds / 3600)} h`;
}

/** A duration in milliseconds, at a precision readable on an axis and in a table. */
export function formatDuration(ms: number | null, locale: Locale = 'fr'): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const one = numberFormat(locale, { maximumFractionDigits: 1 });
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${one.format(ms / 1000)} s`;
  if (ms < 3_600_000) return `${one.format(ms / 60_000)} min`;
  return `${one.format(ms / 3_600_000)} h`;
}

const parisDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar date in Paris, as the server buckets days. */
export function parisDate(at: number): string {
  return parisDay().format(new Date(at));
}

/** The `count` Paris dates ending today, oldest first. */
export function lastDates(count: number, now: number): string[] {
  const [year, month, day] = parisDate(now).split('-').map(Number);
  const dates: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(year, month - 1, day - offset));
    dates.push(date.toISOString().slice(0, 10));
  }
  return dates;
}

export const shortDay = (date: string, locale: Locale = 'fr') =>
  dateFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${date}T00:00:00Z`));
export const longDay = (date: string, locale: Locale = 'fr') =>
  capitalize(dateFormat(locale, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${date}T00:00:00Z`)), locale);

export interface UsageFilter { provider: Provider | 'all'; model: string | 'all'; dates: Set<string> }

type Scoped = { date: string; provider: Provider; model: string | null };
const keep = (row: Scoped, filter: UsageFilter) => filter.dates.has(row.date)
  && (filter.provider === 'all' || row.provider === filter.provider)
  && (filter.model === 'all' || (row.model ?? '') === filter.model);

export const keepDay = (day: UsageDay, filter: UsageFilter): boolean => keep(day, filter);
export const keepAgent = (row: UsageAgent, filter: UsageFilter): boolean => keep(row, filter);
export const keepDiagnostic = (row: UsageDiagnosticDay, filter: UsageFilter): boolean => keep(row, filter);

/* ───────────── Limits ───────────── */

/**
 * How much a displayed limit can be trusted right now. `live` only for an
 * account read that succeeded within ~2.5 refresh cycles. A refresh error is
 * never live, whatever the age of the kept value.
 */
export type LimitState = 'live' | 'aging' | 'error' | 'journal' | 'none';

export function limitState(limit: UsageLimit, now: number): LimitState {
  const at = toDate(limit.observedAt);
  if (!at || limit.usedPercent === null) return 'none';
  if (limit.refreshError) return 'error';
  if (limit.source !== 'account') return 'journal';
  return now - at.getTime() <= (limit.refreshEveryMs ?? 60_000) * 2.5 ? 'live' : 'aging';
}

/** Separate by source too: a journal value and an account value must never share a curve. */
export const limitKey = (limit: UsageLimit) => `${limit.provider}|${limit.window}|${limit.source ?? 'journal'}`;

/** `usedPercent` is always the used share; remaining is derived, clamped for display only. */
export function remainingPercent(used: number): number {
  return Math.min(100, Math.max(0, 100 - used));
}

function minutesText(minutes: number, locale: Locale): string {
  if (minutes > 0 && minutes % 1440 === 0) {
    const days = minutes / 1440;
    return locale === 'fr' ? `${days} ${days === 1 ? 'jour' : 'jours'}` : `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

/**
 * "codex · 10080 min" → { duration: "7 days", bucket: "codex" }. Parts are
 * separated by "·"; a part that is a number of minutes is the duration, the
 * others form the provider's bucket, kept as given.
 */
export function parseLimitWindow(window: string, locale: Locale = 'fr'): { duration: string | null; bucket: string | null } {
  let duration: string | null = null;
  const rest: string[] = [];
  for (const part of window.split('·').map(item => item.trim()).filter(Boolean)) {
    const match = /^(\d+)\s*(m|min|mins|minutes)?$/i.exec(part);
    if (match && duration === null) duration = minutesText(Number(match[1]), locale);
    else rest.push(part);
  }
  return { duration, bucket: rest.length ? rest.join(' · ') : null };
}

/** "codex · 10080 min" → "7 days · codex". Unknown formats are shown as given. */
export function formatLimitWindow(window: string, locale: Locale = 'fr'): string {
  const { duration, bucket } = parseLimitWindow(window, locale);
  return duration ? (bucket ? `${duration} · ${bucket}` : duration) : window;
}

/** "in 2 h 10" / "in 3 d 4 h" / "now". */
export function untilText(at: string | null, now: number, locale: Locale = 'fr'): string | null {
  const date = toDate(at);
  if (!date) return null;
  const minutes = Math.round((date.getTime() - now) / 60_000);
  const fr = locale === 'fr';
  if (minutes <= 0) return fr ? 'maintenant' : 'now';
  const lead = fr ? 'dans ' : 'in ';
  if (minutes < 60) return `${lead}${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${lead}${hours} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`;
  return `${lead}${Math.floor(hours / 24)} ${fr ? 'j' : 'd'}${hours % 24 ? ` ${hours % 24} h` : ''}`;
}

export const clockSeconds = (at: string | null, locale: Locale = 'fr') => {
  const date = toDate(at);
  return date ? dateFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date) : '—';
};

/* ───────────── Derived input and cache figures ───────────── */

export function mergeTotals(a: Totals, b: Totals): Totals {
  const next = emptyTotals();
  for (const field of SUMMED) {
    const x = a[field].value, y = b[field].value;
    next[field] = { value: x === null && y === null ? null : (x ?? 0) + (y ?? 0), missing: a[field].missing + b[field].missing };
  }
  return next;
}

const complete = (sum: Sum) => sum.value !== null && sum.missing === 0;

/** The reported input total; `partial` when some row lacked it (the value is then a subtotal). */
export function inputTotal(totals: Totals): { value: number | null; partial: boolean } {
  return { value: totals.inputTotal.value, partial: !complete(totals.inputTotal) };
}

/**
 * The part of a complete input total that the three input classes do not
 * account for (e.g. cache writes Codex did not report). Null when either side
 * is incomplete or the classes already cover it.
 */
export function unsplitInput(totals: Totals): number | null {
  if (!complete(totals.inputTotal)) return null;
  const known = INPUTS.reduce((acc, field) => acc + (totals[field].value ?? 0), 0);
  const rest = (totals.inputTotal.value ?? 0) - known;
  return INPUTS.some(field => !complete(totals[field])) && rest > 0 ? rest : null;
}

/**
 * Share of the input read from the cache: cacheRead / inputTotal. Only when
 * both are complete; a ratio outside [0, 1] means inconsistent counters and is
 * reported as not computable, never displayed.
 */
export function cacheShare(totals: Totals): number | null {
  if (!complete(totals.cacheRead) || !complete(totals.inputTotal)) return null;
  const total = totals.inputTotal.value ?? 0;
  if (total <= 0) return null;
  const share = (totals.cacheRead.value ?? 0) / total;
  return share >= 0 && share <= 1 ? share : null;
}

const GAP: Record<Locale, { none: string; read: string; total: string; zero: string; inconsistent: string }> = {
  fr: {
    none: 'non calculable : aucune donnée d’entrée',
    read: 'non calculable : lecture du cache absente sur certaines lignes',
    total: 'non calculable : entrée totale absente sur certaines lignes',
    zero: 'non calculable : entrée totale nulle',
    inconsistent: 'non calculable : compteurs incohérents (lecture supérieure à l’entrée totale)',
  },
  en: {
    none: 'not computable: no input data',
    read: 'not computable: cache read missing on some rows',
    total: 'not computable: total input missing on some rows',
    zero: 'not computable: total input is zero',
    inconsistent: 'not computable: inconsistent counters (cache read above total input)',
  },
};

/** Why the cache share is unknown, in words. */
export function cacheShareGap(totals: Totals, locale: Locale = 'fr'): string | null {
  if (cacheShare(totals) !== null) return null;
  const words = GAP[locale];
  if (totals.cacheRead.value === null && totals.inputTotal.value === null) return words.none;
  if (!complete(totals.cacheRead)) return words.read;
  if (!complete(totals.inputTotal)) return words.total;
  if ((totals.inputTotal.value ?? 0) <= 0) return words.zero;
  return words.inconsistent;
}

export const formatShare = (value: number | null, locale: Locale = 'fr') =>
  (value === null ? '—' : numberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(value));

/* ───────────── Day × group grid for the curves ───────────── */

export type Grouping = 'provider' | 'model';
export const METRICS = ['output', 'input', 'total', 'uncached', 'cacheShare', 'sessions'] as const;
export type Metric = (typeof METRICS)[number];

/** One (date, group) cell. `dayRows` counts token rows; sessions come from agent rows. */
export interface Cell { totals: Totals; dayRows: number; sessions: Set<string>; agentRows: number; breaks: number }

const emptyCell = (): Cell => ({ totals: emptyTotals(), dayRows: 0, sessions: new Set(), agentRows: 0, breaks: 0 });

export const groupKeyOf = (row: { provider: Provider; model: string | null }, grouping: Grouping | 'all') =>
  grouping === 'all' ? 'all' : grouping === 'provider' ? row.provider : `${row.provider}|${row.model ?? ''}`;

export type Grid = Map<string, Map<string, Cell>>;

/** `canon` maps any session alias to one identity, so a multi-model agent is one session per group. */
export function buildGrid(days: UsageDay[], agents: UsageAgent[], grouping: Grouping | 'all', canon: (id: string) => string): Grid {
  const grid: Grid = new Map();
  const cell = (key: string, date: string) => {
    const byDate = grid.get(key) ?? new Map<string, Cell>();
    grid.set(key, byDate);
    const found = byDate.get(date) ?? emptyCell();
    byDate.set(date, found);
    return found;
  };
  for (const day of days) {
    const target = cell(groupKeyOf(day, grouping), day.date);
    addInto(target.totals, day.tokens);
    target.dayRows += 1;
    target.breaks += day.discontinuities;
  }
  for (const row of agents) {
    const target = cell(groupKeyOf(row, grouping), row.date);
    target.sessions.add(canon(row.sessionId));
    target.agentRows += 1;
  }
  return grid;
}

export function mergeCells(cells: (Cell | undefined)[]): Cell | undefined {
  const present = cells.filter((item): item is Cell => item !== undefined);
  if (!present.length) return undefined;
  return present.reduce((acc, item) => ({
    totals: mergeTotals(acc.totals, item.totals),
    dayRows: acc.dayRows + item.dayRows,
    sessions: new Set([...acc.sessions, ...item.sessions]),
    agentRows: acc.agentRows + item.agentRows,
    breaks: acc.breaks + item.breaks,
  }), emptyCell());
}

/**
 * A drawn value. `observed` is the number of measured days (out of 7) behind a
 * moving average; `n` the number of samples behind a percentile.
 */
export interface Point { value: number; partial: boolean; observed?: number; n?: number; sampled?: boolean }

/** No row for that day and group: null (a gap), never 0. */
export function cellValue(cell: Cell | undefined, metric: Metric | TokenClass): Point | null {
  if (!cell) return null;
  if (metric === 'sessions') return cell.agentRows > 0 ? { value: cell.sessions.size, partial: false } : null;
  if (cell.dayRows === 0) return null;
  const totals = cell.totals;
  if (metric === 'total') { const value = grandTotal(totals); return value === null ? null : { value, partial: isPartial(totals) }; }
  if (metric === 'cacheShare') { const value = cacheShare(totals); return value === null ? null : { value, partial: false }; }
  const field: TokenClass | 'inputTotal' = metric === 'uncached' ? 'inputUncached' : metric === 'input' ? 'inputTotal' : metric;
  const sum = totals[field];
  return sum.value === null ? null : { value: sum.value, partial: sum.missing > 0 };
}

export const AVERAGE_DAYS = 7;

/** Distinct sessions per day are not a simultaneity counter: they are never smoothed. */
export const smoothable = (metric: Metric | TokenClass) => metric !== 'sessions';

/**
 * Raw: one point per day. Moving average: only when the 7 calendar days are all
 * inside the loaded data; it is the mean of the measured days only (gaps are
 * skipped, never counted as 0) and records how many there were (n/7). The cache
 * share is recomputed from the summed terms of the window, not averaged.
 */
export function series(byDate: Map<string, Cell> | undefined, dates: string[], metric: Metric | TokenClass, mode: 'raw' | 'avg'): (Point | null)[] {
  return dates.map((date, index) => {
    if (mode === 'raw' || !smoothable(metric)) return cellValue(byDate?.get(date), metric);
    if (index < AVERAGE_DAYS - 1) return null;
    const window = dates.slice(index - AVERAGE_DAYS + 1, index + 1).map(day => byDate?.get(day));
    if (metric === 'cacheShare') {
      const withRows = window.filter(item => item && item.dayRows > 0);
      const merged = mergeCells(withRows);
      const value = merged ? cacheShare(merged.totals) : null;
      return value === null ? null : { value, partial: false, observed: withRows.length };
    }
    const points = window.map(item => cellValue(item, metric)).filter((item): item is Point => item !== null);
    if (!points.length) return null;
    return { value: points.reduce((sum, item) => sum + item.value, 0) / points.length, partial: points.some(item => item.partial), observed: points.length };
  });
}

export const formatMetric = (metric: Metric | TokenClass, value: number | null, locale: Locale = 'fr') =>
  metric === 'cacheShare' ? formatShare(value, locale)
    : metric === 'sessions' ? (value === null ? '—' : numberFormat(locale, { maximumFractionDigits: 1 }).format(value))
      : formatTokens(value, locale);
