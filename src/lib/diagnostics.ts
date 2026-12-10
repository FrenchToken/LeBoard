import type { UsageDiagnosticDay } from '../../shared/contracts';
import { AVERAGE_DAYS, groupKeyOf, type Grouping, type Point } from './usage';

/*
 * Runtime observations read from session journals: turn ends, reported error
 * and retry events, turn durations, output rate between observations. They
 * describe what the runtime recorded, not the quality of the work, and they
 * cannot reveal which model actually served a request.
 */

export const DIAG_METRICS = ['errors', 'retries', 'interruptions', 'turns', 'durationP50', 'durationP90', 'rateP50', 'firstTokenP50', 'firstTokenP90'] as const;
export type DiagMetric = (typeof DIAG_METRICS)[number];
export const isDiagMetric = (value: string): value is DiagMetric => (DIAG_METRICS as readonly string[]).includes(value);

export const COUNTERS = ['errors', 'retries', 'interruptions', 'turns'] as const;
type Counter = (typeof COUNTERS)[number];
const isCounter = (metric: DiagMetric): metric is Counter => (COUNTERS as readonly string[]).includes(metric);

export const ERROR_CATEGORIES = ['rateLimit', 'authentication', 'network', 'provider', 'other'] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/** Below these sample counts a percentile is not drawn: it would describe a handful of turns. */
export const MIN_SAMPLES: Record<'durationP50' | 'durationP90' | 'rateP50' | 'firstTokenP50' | 'firstTokenP90', number> = { durationP50: 5, durationP90: 20, rateP50: 5, firstTokenP50:5,firstTokenP90:20 };

/** Pooled samples are compressed above this size; percentiles stay weighted by the full counts. */
const MAX_POOL = 2048;

interface Weighted { value: number; weight: number }

/**
 * Real samples, sorted. Each row keeps at most `sampleCap` values out of
 * `durationSamples` (or `intervalSamples`); each kept value then stands for
 * total ÷ kept observations of its row, so a capped busy session is not
 * outweighed by a short one. `total` is the real number of observations.
 */
export interface Samples { items: Weighted[]; total: number; covered: number; capped: boolean }

const emptySamples = (): Samples => ({ items: [], total: 0, covered: 0, capped: false });

function compress(items: Weighted[]): Weighted[] {
  if (items.length <= MAX_POOL) return items;
  const size = Math.ceil(items.length / MAX_POOL);
  const out: Weighted[] = [];
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size);
    const weight = chunk.reduce((acc, item) => acc + item.weight, 0);
    // The chunk is sorted: its weighted middle value keeps quantiles within the chunk's range.
    let acc = 0, value = chunk[chunk.length - 1].value;
    for (const item of chunk) { acc += item.weight; if (acc >= weight / 2) { value = item.value; break; } }
    out.push({ value, weight });
  }
  return out;
}

function addSamples(target: Samples, values: number[], count: number) {
  const finite = values.filter(value => Number.isFinite(value) && value >= 0);
  const total = Math.max(count, finite.length);
  target.total += total;
  if (!finite.length) return;
  const weight = total / finite.length;
  target.covered += total;
  if (total > finite.length) target.capped = true;
  for (const value of finite) target.items.push({ value, weight });
}

function mergeSamples(list: Samples[]): Samples {
  const items = list.flatMap(item => item.items).sort((a, b) => a.value - b.value);
  return {
    items: compress(items),
    total: list.reduce((acc, item) => acc + item.total, 0),
    covered: list.reduce((acc, item) => acc + item.covered, 0),
    capped: list.some(item => item.capped) || items.length > MAX_POOL,
  };
}

/** Lower weighted quantile of sorted samples. */
export function weightedQuantile(items: Weighted[], q: number): number | null {
  const total = items.reduce((acc, item) => acc + item.weight, 0);
  if (!items.length || total <= 0) return null;
  const target = q * total;
  let acc = 0;
  for (const item of items) {
    acc += item.weight;
    if (acc >= target) return item.value;
  }
  return items[items.length - 1].value;
}

export interface DiagCell {
  rows: number;
  turns: number; errors: number; retries: number; interruptions: number;
  categories: Record<ErrorCategory, number>;
  durations: Samples; rates: Samples; firstTokens:Samples;
  sessions: Set<string>;
}

const emptyCell = (): DiagCell => ({
  rows: 0, turns: 0, errors: 0, retries: 0, interruptions: 0,
  categories: { rateLimit: 0, authentication: 0, network: 0, provider: 0, other: 0 },
  durations: emptySamples(), rates: emptySamples(), firstTokens:emptySamples(), sessions: new Set(),
});

const count = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

export type DiagGrid = Map<string, Map<string, DiagCell>>;

/** Same group keys as the token grid. A null model stays its own "undeclared" group, never the previous model. */
export function buildDiagGrid(rows: UsageDiagnosticDay[], grouping: Grouping | 'all', canon: (id: string) => string): DiagGrid {
  const grid: DiagGrid = new Map();
  for (const row of rows) {
    const key = groupKeyOf(row, grouping);
    const byDate = grid.get(key) ?? new Map<string, DiagCell>();
    grid.set(key, byDate);
    const cell = byDate.get(row.date) ?? emptyCell();
    byDate.set(row.date, cell);
    addRow(cell, row, canon);
  }
  for (const byDate of grid.values()) {
    for (const cell of byDate.values()) {
      cell.firstTokens.items.sort((a,b)=>a.value-b.value);
      cell.firstTokens.capped ||= cell.firstTokens.items.length>MAX_POOL;
      cell.firstTokens.items=compress(cell.firstTokens.items);
      cell.durations.items.sort((a, b) => a.value - b.value);
      cell.durations.capped ||= cell.durations.items.length > MAX_POOL;
      cell.durations.items = compress(cell.durations.items);
      cell.rates.items.sort((a, b) => a.value - b.value);
      cell.rates.capped ||= cell.rates.items.length > MAX_POOL;
      cell.rates.items = compress(cell.rates.items);
    }
  }
  return grid;
}

function addRow(cell: DiagCell, row: UsageDiagnosticDay, canon: (id: string) => string) {
  cell.rows += 1;
  cell.turns += count(row.finishedTurns);
  cell.errors += count(row.reportedErrors);
  cell.retries += count(row.retries);
  cell.interruptions += count(row.interruptions);
  for (const category of Object.keys(cell.categories) as ErrorCategory[]) cell.categories[category] += count(row.errorCategories?.[category] ?? 0);
  addSamples(cell.durations, row.turnDurationsMs ?? [], row.durationSamples ?? 0);
  addSamples(cell.rates, row.intervalRates ?? [], row.intervalSamples ?? 0);
  addSamples(cell.firstTokens,row.firstTokenMs ?? [],row.firstTokenSamples ?? 0);
  cell.sessions.add(canon(row.sessionId));
}

/** Rows are gathered per (group, day); summing them, or pooling their samples, is exact. */
export function mergeDiagCells(cells: (DiagCell | undefined)[]): DiagCell | undefined {
  const present = cells.filter((item): item is DiagCell => item !== undefined);
  if (!present.length) return undefined;
  if (present.length === 1) return present[0];
  const merged = emptyCell();
  for (const cell of present) {
    merged.rows += cell.rows;
    merged.turns += cell.turns;
    merged.errors += cell.errors;
    merged.retries += cell.retries;
    merged.interruptions += cell.interruptions;
    for (const category of Object.keys(merged.categories) as ErrorCategory[]) merged.categories[category] += cell.categories[category];
    cell.sessions.forEach(id => merged.sessions.add(id));
  }
  merged.durations = mergeSamples(present.map(cell => cell.durations));
  merged.rates = mergeSamples(present.map(cell => cell.rates));
  merged.firstTokens=mergeSamples(present.map(cell=>cell.firstTokens));
  return merged;
}

/** A percentile and what it rests on. `few`: there are samples, but too few to draw. */
export interface Percentile { value: number | null; n: number; capped: boolean; incomplete: boolean; few: boolean }

export function percentile(cell: DiagCell | undefined, metric: 'durationP50' | 'durationP90' | 'rateP50' | 'firstTokenP50' | 'firstTokenP90'): Percentile {
  const samples = metric === 'rateP50' ? cell?.rates : metric.startsWith('firstToken') ? cell?.firstTokens : cell?.durations;
  if (!samples || samples.total === 0) return { value: null, n: 0, capped: false, incomplete: false, few: false };
  const few = samples.total < MIN_SAMPLES[metric];
  return {
    value: !few && samples.items.length > 0 ? weightedQuantile(samples.items, metric === 'durationP90' || metric === 'firstTokenP90' ? 0.9 : 0.5) : null,
    n: samples.total,
    capped: samples.capped,
    // Some rows counted observations without keeping any value: the pool does not cover them.
    incomplete: samples.covered < samples.total,
    few,
  };
}

/**
 * Counters: the sum over the rows of that day (0 is a real zero, since a row
 * exists). No row: null, a gap. Percentiles: pooled weighted samples, with
 * `n` the real number of observations. `n` of a counter is the number of
 * finished turns, given as volume context.
 */
export function diagValue(cell: DiagCell | undefined, metric: DiagMetric): Point | null {
  if (!cell || cell.rows === 0) return null;
  if (isCounter(metric)) return { value: cell[metric], partial: false, n: cell.turns };
  const result = percentile(cell, metric);
  return result.value === null ? null : { value: result.value, partial: result.incomplete, n: result.n, sampled: result.capped };
}

/**
 * Raw: one point per day. 7-day mode: counters are the mean of the measured
 * days (gaps skipped, never 0); percentiles pool the samples of the window,
 * never averaging daily percentiles.
 */
export function diagSeries(byDate: Map<string, DiagCell> | undefined, dates: string[], metric: DiagMetric, mode: 'raw' | 'avg'): (Point | null)[] {
  return dates.map((date, index) => {
    if (mode === 'raw') return diagValue(byDate?.get(date), metric);
    if (index < AVERAGE_DAYS - 1) return null;
    const window = dates.slice(index - AVERAGE_DAYS + 1, index + 1).map(day => byDate?.get(day)).filter((cell): cell is DiagCell => cell !== undefined && cell.rows > 0);
    if (!window.length) return null;
    if (isCounter(metric)) {
      return {
        value: window.reduce((acc, cell) => acc + cell[metric], 0) / window.length,
        partial: false, observed: window.length, n: window.reduce((acc, cell) => acc + cell.turns, 0),
      };
    }
    const point = diagValue(mergeDiagCells(window), metric);
    return point ? { ...point, observed: window.filter(cell => (metric === 'rateP50' ? cell.rates : metric.startsWith('firstToken') ? cell.firstTokens : cell.durations).total > 0).length } : null;
  });
}

/** Why a day has no percentile point, for tables and tooltips. */
export function diagGap(cell: DiagCell | undefined, metric: DiagMetric): { n: number; few: boolean } | null {
  if (!cell || isCounter(metric)) return null;
  const result = percentile(cell, metric);
  return result.value === null && result.n > 0 ? { n: result.n, few: result.few } : null;
}
