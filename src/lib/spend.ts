// #555 slice 3: pure helpers of the Spend block on /usage. No fetch, no React.
import type { Provider } from '../../shared/contracts';
import type { SpendModelRow, SpendPoint, SpendView } from '../../shared/usage-spend';
import type { Locale } from '../i18n/locale';
import { numberFormat } from '../i18n/locale';

/** Dollars at list price: no cents from $10 up, two decimals below; a positive amount under a cent shows as "< $0.01". */
export function formatUsd(value: number, locale: Locale): string {
  if (value > 0 && value < 0.005) return `< ${numberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2 }).format(0.01)}`;
  const digits = Math.abs(value) >= 10 || value === 0 ? 0 : 2;
  return numberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/** True when the view carries dollar values the screen may show. */
export const hasDollars = (view: SpendView | null | undefined): view is SpendView & { totals: NonNullable<SpendView['totals']> } =>
  Boolean(view && (view.state === 'ok' || view.state === 'stale') && view.totals);

export type SpendNotice =
  | { kind: 'calculating' }
  | { kind: 'stale'; readAt: string | null }
  | { kind: 'skipped'; count: number }
  | { kind: 'unpriced'; count: number };

/** The warnings shown above the numbers, most important first. A skipped bucket is never a silent $0. */
export function spendNotices(view: SpendView): SpendNotice[] {
  if (!hasDollars(view)) return [];
  const notices: SpendNotice[] = [];
  if (view.state === 'stale') notices.push({ kind: 'stale', readAt: view.readAt });
  if (view.refreshing) notices.push({ kind: 'calculating' });
  if (view.skippedBuckets > 0) notices.push({ kind: 'skipped', count: view.skippedBuckets });
  if (view.totals.unpricedRecords > 0) notices.push({ kind: 'unpriced', count: view.totals.unpricedRecords });
  return notices;
}

/**
 * What the headline shows. Never a false $0: every record unpriced is « Unknown »; a provisional answer with no
 * bucket yet is « Calculating ».
 */
export function spendHeadline(view: SpendView): 'amount' | 'unknown' | 'calculating' {
  if (!hasDollars(view)) return 'unknown';
  if (view.totals.records > 0 && view.totals.unpricedRecords >= view.totals.records) return 'unknown';
  if (view.refreshing && view.totals.records === 0) return 'calculating';
  return 'amount';
}

/** Re-read once when T3 answered from an old scan while a new one runs. */
export const shouldReread = (view: SpendView | null | undefined, rereads: number) => Boolean(view && view.refreshing && rereads < 1);

export interface SpendBar { key: string; label: string; longLabel: string; costUsd: number; byProvider: Record<Provider, number> }

const zero = (): Record<Provider, number> => ({ claude: 0, codex: 0, gemini: 0, other: 0 });

function addDays(day: string, n: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/**
 * One bar per day of the window (a day without usage is a $0 bar, not a missing one), or one bar per hour from the
 * first to the last hour T3 sent, with the hours between filled at $0.
 */
export function spendBars(view: SpendView, labels: { day: (day: string) => string; longDay: (day: string) => string; hour: (at: string) => string; longHour: (at: string) => string }): SpendBar[] {
  const toBar = (key: string, label: string, longLabel: string, point: SpendPoint | undefined): SpendBar => ({
    key, label, longLabel, costUsd: point?.costUsd ?? 0,
    byProvider: point ? { claude: point.byProvider.claude.costUsd, codex: point.byProvider.codex.costUsd, gemini: point.byProvider.gemini?.costUsd ?? 0, other: point.byProvider.other.costUsd } : zero(),
  });
  if (view.window.resolution === 'day') {
    const byDay = new Map(view.series.map(point => [point.day, point]));
    const bars: SpendBar[] = [];
    for (let day = view.window.sinceDay; day <= view.window.untilDay && bars.length < 400; day = addDays(day, 1)) {
      bars.push(toBar(day, labels.day(day), labels.longDay(day), byDay.get(day)));
    }
    return bars;
  }
  const points = view.series.filter(point => point.hourStart && Number.isFinite(Date.parse(point.hourStart)));
  if (!points.length) return [];
  const byHour = new Map(points.map(point => [Date.parse(point.hourStart!), point]));
  const times = [...byHour.keys()];
  const first = Math.min(...times), last = Math.max(...times);
  const bars: SpendBar[] = [];
  for (let at = first; at <= last && bars.length < 400; at += 3_600_000) {
    const iso = new Date(at).toISOString();
    bars.push(toBar(iso, labels.hour(iso), labels.longHour(iso), byHour.get(at)));
  }
  return bars;
}

/** Cost share per tool, in the order Claude Code, Codex, other; tools with no cost are left out. */
export function providerShares(view: SpendView): { provider: Provider; costUsd: number; share: number }[] {
  const sums = zero();
  for (const row of view.providers) sums[row.provider] += row.costUsd;
  const total = sums.claude + sums.codex + sums.other;
  return (['claude', 'codex', 'other'] as const)
    .filter(provider => sums[provider] > 0)
    .map(provider => ({ provider, costUsd: sums[provider], share: total > 0 ? sums[provider] / total : 0 }));
}

/** The T3 row of a Board model row: same provider and the same model name. Never guessed from a near name. */
export function spendRowFor(view: SpendView | null | undefined, provider: Provider, model: string | null): SpendModelRow | null {
  if (!hasDollars(view) || model === null) return null;
  const rows = view.models.filter(row => row.provider === provider && row.model === model);
  if (rows.length <= 1) return rows[0] ?? null;
  // Two T3 providers folded into `other` with the same model name: add them.
  return rows.reduce((acc, row) => ({
    ...acc,
    costUsd: acc.costUsd + row.costUsd,
    costKnown: acc.costKnown || row.costKnown,
    costSource: acc.costSource === row.costSource ? acc.costSource : 'modelPriced',
    records: acc.records + row.records,
    unpricedRecords: acc.unpricedRecords + row.unpricedRecords,
    unpricedTokens: acc.unpricedTokens + row.unpricedTokens,
  }));
}
