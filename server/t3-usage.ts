// #555 slice 1: model spend in USD, read from T3 Code's usage summary.
//
//   GET /api/usage/spend?days=14&resolution=day|hour  ->  SpendView (shared/usage-spend.ts)
//
// The Board calls T3's `server.getUsageSummary` RPC through the T3 client of #530 and maps the answer to a
// SpendView: totals, per provider, per model, per day or hour, records per price source, the rate table status.
// The Board never prices a token itself. Without a token (today) the route answers 200 with the state
// `not-connected` and the Board's own token counts as fallback: never a 500, never a call to T3.
// T3's `sourcePath` (a session file path) is never copied into the view.
// Observer mode: the route is `filtered` (server/observer-filter.ts); it answers aggregates only.
//
// Wire types and the aggregation rules are ported from T3 Code (https://github.com/pingdotgg/t3code),
// commit 80cf4f7945892ebb823a0a843193d9be73501973, under the MIT License:
//   `packages/contracts/src/usage.ts` (UsageSummaryInput, UsageSummary, UsageBucket, UsagePricing, versions),
//   `packages/shared/src/usageMerge.ts` (`mergeUsage` sums, `bucketTokens`, `isModelCostUnknown`, cost shares).
//
//   MIT License
//   Copyright (c) 2026 T3 Tools Inc.
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Provider, UsageSnapshot } from '../shared/contracts';
import type { T3EngineDownReason } from '../shared/t3-chat';
import type {
  SpendContract,
  SpendCostSource,
  SpendFallback,
  SpendModelRow,
  SpendPoint,
  SpendProviderRow,
  SpendRates,
  SpendResolution,
  SpendTokens,
  SpendView,
} from '../shared/usage-spend';
import { T3EngineClient, T3EngineError, type T3Transport } from './t3-client';
import { engineDown, type T3TokenProvider } from './t3-threads';

// ---- T3 wire types (plain TS copies of packages/contracts/src/usage.ts) ----

/** T3 `USAGE_CONTRACT_VERSION`: the contract this file was written for. */
export const T3_USAGE_CONTRACT_VERSION = 6;
/** T3 `USAGE_MERGE_COMPATIBLE_SINCE`: older answers lack fields the sums need. */
export const T3_USAGE_COMPATIBLE_SINCE = 4;
export const T3_USAGE_RPC = 'server.getUsageSummary';

export type T3UsageProviderKind = 'claude' | 'codex' | 'grok' | 'cursor' | 'opencode' | 'antigravity' | 'pi' | 'muse';

export interface T3UsageSummaryInput {
  sinceDay: string;
  untilDay: string;
  /** IANA zone. */
  timeZone: string;
  resolution?: SpendResolution;
  sinceTime?: string;
  untilTime?: string;
  awaitRefresh?: boolean;
  /** Accept an immediate answer from the last scan; its sources are marked refreshing. */
  provisional?: boolean;
}

export interface T3UsageTokenTotals {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  /** Already inside `outputTokens`. */
  reasoningTokens: number;
}

export interface T3UsageBucket {
  day: string;
  hourStart?: string;
  provider: string;
  model: string;
  /** A session file path: read here only to be dropped. */
  sourcePath?: string;
  totals: T3UsageTokenTotals;
  costUsd: number;
  cacheSavingsUsd: number;
  categoryCostUsd?: { input: number; cacheRead: number; cacheWrite: number; output: number };
  fastCostUsd?: number;
  ultrafastCostUsd?: number;
  speedPremiumUsd?: number;
  costSource: SpendCostSource;
  records: number;
  unpricedRecords: number;
  unpricedTokens?: number;
  sessions: number;
}

export interface T3UsageSource {
  status: 'ok' | 'missing' | 'partial' | 'failed';
  distinctSessions: number;
  refreshing?: true;
}

export interface T3UsageSummary {
  contractVersion: number;
  readAt: string;
  timeZone: string;
  sinceDay: string;
  untilDay: string;
  buckets: unknown[];
  sources: unknown[];
  pricing: SpendRates;
  scanDurationMs: number;
}

// ---- Reading T3's answer ----

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COST_SOURCES: ReadonlySet<string> = new Set(['providerReported', 'modelPriced', 'unpriced']);
const RATE_STATUSES: ReadonlySet<string> = new Set(['fresh', 'cached', 'unavailable']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const money = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function contractStatus(version: number | null): SpendContract['status'] {
  if (version === null) return 'unknown';
  if (version < T3_USAGE_COMPATIBLE_SINCE) return 'too-old';
  if (version < T3_USAGE_CONTRACT_VERSION) return 'older-compatible';
  if (version > T3_USAGE_CONTRACT_VERSION) return 'newer';
  return 'current';
}

/** One bucket, or null when a field the sums need is missing or wrong (the array is forward-compatible: skip, never guess). */
export function readBucket(raw: unknown): T3UsageBucket | null {
  if (!isRecord(raw) || !isRecord(raw.totals)) return null;
  const totals = raw.totals;
  if (!text(raw.day) || !DAY.test(raw.day) || !text(raw.provider) || !text(raw.model)) return null;
  if (raw.hourStart !== undefined && !text(raw.hourStart)) return null;
  const tokenKeys = ['uncachedInputTokens', 'cachedInputTokens', 'cacheCreationTokens', 'outputTokens', 'reasoningTokens'] as const;
  if (!tokenKeys.every((key) => count(totals[key]))) return null;
  if (!money(raw.costUsd) || !money(raw.cacheSavingsUsd) || typeof raw.costSource !== 'string' || !COST_SOURCES.has(raw.costSource)) return null;
  if (!count(raw.records) || !count(raw.unpricedRecords) || !count(raw.sessions)) return null;
  if (raw.unpricedTokens !== undefined && !count(raw.unpricedTokens)) return null;
  // Only the fields the view uses are copied; `sourcePath` and every unknown field stay behind.
  return {
    day: raw.day,
    ...(raw.hourStart !== undefined ? { hourStart: raw.hourStart as string } : {}),
    provider: raw.provider,
    model: raw.model.trim(),
    totals: Object.fromEntries(tokenKeys.map((key) => [key, totals[key] as number])) as unknown as T3UsageTokenTotals,
    costUsd: raw.costUsd,
    cacheSavingsUsd: raw.cacheSavingsUsd,
    costSource: raw.costSource as SpendCostSource,
    records: raw.records,
    unpricedRecords: raw.unpricedRecords,
    ...(raw.unpricedTokens !== undefined ? { unpricedTokens: raw.unpricedTokens as number } : {}),
    sessions: raw.sessions,
  };
}

function readRates(raw: unknown): SpendRates | null {
  if (!isRecord(raw) || typeof raw.status !== 'string' || !RATE_STATUSES.has(raw.status) || !text(raw.source) || !count(raw.knownModels)) return null;
  return {
    status: raw.status as SpendRates['status'],
    source: raw.source,
    fetchedAt: typeof raw.fetchedAt === 'string' ? raw.fetchedAt : null,
    knownModels: raw.knownModels,
  };
}

/** T3 provider -> Board provider. T3 knows more agents; the ones the Board does not show fold into `other`. */
export const boardProvider = (t3Provider: string): Provider => (t3Provider === 'claude' || t3Provider === 'codex' ? t3Provider : 'other');

/** T3 `bucketTokens`: reasoning is a subset of output and is not added again. */
const bucketTokens = (totals: T3UsageTokenTotals) =>
  totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;

const emptyTokens = (): SpendTokens => ({ uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoningIncludedInOutput: 0, total: 0 });
function addTokens(into: SpendTokens, totals: T3UsageTokenTotals): void {
  into.uncachedInput += totals.uncachedInputTokens;
  into.cacheRead += totals.cachedInputTokens;
  into.cacheWrite += totals.cacheCreationTokens;
  into.output += totals.outputTokens;
  into.reasoningIncludedInOutput += totals.reasoningTokens;
  into.total += bucketTokens(totals);
}
const emptyByProvider = (): SpendPoint['byProvider'] => ({ claude: { costUsd: 0, tokens: 0 }, codex: { costUsd: 0, tokens: 0 }, gemini: { costUsd: 0, tokens: 0 }, other: { costUsd: 0, tokens: 0 } });

export interface SpendWindow {
  days: number;
  resolution: SpendResolution;
  sinceDay: string;
  untilDay: string;
  timeZone: string;
}

type SpendDollarFields = Pick<SpendView, 'totals' | 'costSources' | 'rates' | 'providers' | 'models' | 'series' | 'skippedBuckets' | 'refreshing'>;

/**
 * T3's answer -> the Board's view, with T3 `mergeUsage` rules for one environment: sums of every bucket, a model's
 * cost is unknown when all its records are unpriced, price-source shares by records (a providerReported bucket counts
 * all its records, the unpriced records are counted where they are, the rest is modelPriced).
 */
export function mapUsageSummary(summary: T3UsageSummary): SpendDollarFields {
  const buckets: T3UsageBucket[] = [];
  let skippedBuckets = 0;
  for (const raw of summary.buckets) {
    const bucket = readBucket(raw);
    if (bucket) buckets.push(bucket);
    else skippedBuckets += 1;
  }
  const tokens = emptyTokens();
  let costUsd = 0, cacheSavingsUsd = 0, records = 0, unpricedRecords = 0, unpricedTokens = 0, providerReportedRecords = 0;
  const providers = new Map<string, SpendProviderRow>();
  const models = new Map<string, SpendModelRow & { reportedRecords: number }>();
  const series = new Map<string, SpendPoint>();
  for (const bucket of buckets) {
    const bucketTotal = bucketTokens(bucket.totals);
    // T3: absent from older servers; estimated from the unpriced record share.
    const bucketUnpricedTokens = bucket.unpricedTokens ?? (bucket.records > 0 ? (bucketTotal * bucket.unpricedRecords) / bucket.records : 0);
    costUsd += bucket.costUsd;
    cacheSavingsUsd += bucket.cacheSavingsUsd;
    addTokens(tokens, bucket.totals);
    records += bucket.records;
    unpricedRecords += bucket.unpricedRecords;
    unpricedTokens += bucketUnpricedTokens;
    if (bucket.costSource === 'providerReported') providerReportedRecords += bucket.records;

    const provider = providers.get(bucket.provider) ?? { provider: boardProvider(bucket.provider), t3Provider: bucket.provider, costUsd: 0, tokens: 0, records: 0, unpricedRecords: 0 };
    provider.costUsd += bucket.costUsd;
    provider.tokens += bucketTotal;
    provider.records += bucket.records;
    provider.unpricedRecords += bucket.unpricedRecords;
    providers.set(bucket.provider, provider);

    const modelKey = `${bucket.provider} ${bucket.model}`;
    const model = models.get(modelKey) ?? {
      provider: boardProvider(bucket.provider), t3Provider: bucket.provider, model: bucket.model, costUsd: 0, costKnown: true,
      costSource: 'modelPriced' as SpendCostSource, tokens: emptyTokens(), records: 0, unpricedRecords: 0, unpricedTokens: 0, reportedRecords: 0,
    };
    model.costUsd += bucket.costUsd;
    addTokens(model.tokens, bucket.totals);
    model.records += bucket.records;
    model.unpricedRecords += bucket.unpricedRecords;
    model.unpricedTokens += bucketUnpricedTokens;
    if (bucket.costSource === 'providerReported') model.reportedRecords += bucket.records;
    models.set(modelKey, model);

    const pointKey = bucket.hourStart ?? bucket.day;
    const point = series.get(pointKey) ?? { day: bucket.day, hourStart: bucket.hourStart ?? null, costUsd: 0, tokens: 0, byProvider: emptyByProvider() };
    point.costUsd += bucket.costUsd;
    point.tokens += bucketTotal;
    const share = point.byProvider[boardProvider(bucket.provider)];
    share.costUsd += bucket.costUsd;
    share.tokens += bucketTotal;
    series.set(pointKey, point);
  }
  const shareOf = (part: number) => (records === 0 ? 0 : part / records);
  const modelPricedRecords = Math.max(0, records - providerReportedRecords - unpricedRecords);
  const sources = (summary.sources ?? []).filter(isRecord) as unknown as T3UsageSource[];
  return {
    totals: { costUsd, cacheSavingsUsd, tokens, records, unpricedRecords, unpricedTokens: Math.round(unpricedTokens) },
    costSources: {
      providerReportedRecords,
      modelPricedRecords,
      unpricedRecords,
      providerReportedShare: shareOf(providerReportedRecords),
      modelPricedShare: shareOf(modelPricedRecords),
      unpricedShare: shareOf(unpricedRecords),
    },
    rates: readRates(summary.pricing),
    providers: [...providers.values()].sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens),
    models: [...models.values()]
      .map(({ reportedRecords, ...model }) => {
        // T3 `isModelCostUnknown`: every record lacks a rate, so the cost is unknown, not zero.
        const unknown = model.records > 0 && model.unpricedRecords >= model.records;
        const costSource: SpendCostSource = unknown ? 'unpriced' : model.records > 0 && reportedRecords >= model.records ? 'providerReported' : 'modelPriced';
        return { ...model, costKnown: !unknown, costUsd: unknown ? 0 : model.costUsd, costSource, unpricedTokens: Math.round(model.unpricedTokens) };
      })
      .sort((a, b) => b.costUsd - a.costUsd || b.tokens.total - a.tokens.total),
    series: [...series.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, point]) => point),
    skippedBuckets,
    refreshing: sources.some((source) => source.refreshing === true),
  };
}

/** The Board's own token counts over the same days, from `/api/usage` (no price). */
export function boardTokenFallback(snapshot: UsageSnapshot, sinceDay: string): SpendFallback {
  const byProvider = new Map<Provider, number>();
  const byModel = new Map<string, { provider: Provider; model: string | null; tokens: number }>();
  for (const day of snapshot.days) {
    if (day.date < sinceDay) continue;
    const t = day.tokens;
    const total = (t.inputUncached ?? 0) + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0) + (t.output ?? 0);
    byProvider.set(day.provider, (byProvider.get(day.provider) ?? 0) + total);
    const key = `${day.provider} ${day.model ?? ''}`;
    const row = byModel.get(key) ?? { provider: day.provider, model: day.model, tokens: 0 };
    row.tokens += total;
    byModel.set(key, row);
  }
  return {
    sinceDay,
    byProvider: [...byProvider.entries()].map(([provider, tokens]) => ({ provider, tokens })).sort((a, b) => b.tokens - a.tokens),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
  };
}

// ---- The reader ----

const NO_DOLLARS: SpendDollarFields = { totals: null, costSources: null, rates: null, providers: [], models: [], series: [], skippedBuckets: 0, refreshing: false };

function reasonOf(error: unknown): T3EngineDownReason {
  switch (error instanceof T3EngineError ? error.code : undefined) {
    case 'T3_NO_TOKEN': return 'no-token';
    case 'T3_AUTH_REFUSED': case 'T3_TICKET_REFUSED': return 'auth-refused';
    case 'T3_UNREACHABLE': case 'T3_SOCKET': return 'unreachable';
    case 'T3_TIMEOUT': return 'timeout';
    default: return 'failed';
  }
}

/** The window's first and last day in `timeZone`: `days` days ending today. */
export function spendWindow(days: number, resolution: SpendResolution, timeZone: string, now = new Date()): SpendWindow {
  const dayOf = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const untilDay = dayOf(now.getTime());
  // Noon UTC of today's date, minus whole days: no daylight-saving edge moves the day.
  const since = new Date(`${untilDay}T12:00:00Z`);
  since.setUTCDate(since.getUTCDate() - (days - 1));
  return { days, resolution, sinceDay: since.toISOString().slice(0, 10), untilDay, timeZone };
}

/** Words for the owner when T3 refuses the spend token. Fixed text: never the token, never T3's raw error. */
export const SPEND_AUTH_REFUSED =
  'T3 Code refused the Board’s read-only token (expired or revoked). Issue a new read-only token (scope diagnostics:read) and store it in the Keychain: see docs/t3-tokens.md.';

/** After T3 refuses the token, the reader neither reads the Keychain nor calls T3 for this long. */
export const SPEND_AUTH_BACKOFF_MS = 60_000;

export interface T3UsageReaderOptions {
  /** The spend reader's own read-only token (#555 slice 2, Keychain). Undefined: the reader answers `no-token` and never calls T3. */
  token: T3TokenProvider;
  /** Called when T3 refuses the token (401/403), so the provider drops its cached value. */
  onAuthRefused?: () => void;
  /** The Board's own token counts for the window, sent as fallback when no dollar value can be shown. */
  boardUsage: (days: number) => Promise<UsageSnapshot>;
  timeZone: () => string;
  baseUrl?: string;
  origin?: string;
  transport?: T3Transport;
  /** Limit for the whole RPC call after the socket is open. Default 30 s. */
  callTimeoutMs?: number;
  now?: () => Date;
}

/**
 * Reads T3's usage summary on demand. One call per window at a time (concurrent reads share it). The last good
 * answer per window stays in memory, so a T3 that closes later still shows its numbers, marked `stale`.
 */
export class T3UsageReader {
  private readonly lastGood = new Map<string, SpendView>();
  private readonly inFlight = new Map<string, Promise<SpendView>>();
  /** Epoch ms until which a 401/403 answer is repeated without any Keychain or T3 call. */
  private refusedUntil = 0;

  constructor(private readonly options: T3UsageReaderOptions) {}

  spend(days: number, resolution: SpendResolution): Promise<SpendView> {
    const key = `${days}|${resolution}`;
    let pending = this.inFlight.get(key);
    if (!pending) {
      pending = this.read(days, resolution, key).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, pending);
    }
    return pending;
  }

  private async read(days: number, resolution: SpendResolution, key: string): Promise<SpendView> {
    const window = spendWindow(days, resolution, this.options.timeZone(), this.options.now?.());
    const base = { window: { ...window }, contract: { version: null, expected: T3_USAGE_CONTRACT_VERSION, status: 'unknown' } as SpendContract, readAt: null };
    const down = async (reason: T3EngineDownReason): Promise<SpendView> => {
      const last = this.lastGood.get(key);
      if (last && reason !== 'no-token') return { ...last, state: 'stale', engine: engineDown(reason) };
      return { ...base, ...NO_DOLLARS, state: 'not-connected', engine: engineDown(reason), fallback: await this.fallback(days, window.sinceDay) };
    };
    const refused = async (): Promise<SpendView> => ({ ...(await down('auth-refused')), engine: { state: 'not-connected', reason: 'auth-refused', message: SPEND_AUTH_REFUSED } });
    // T3 refused the token a moment ago: same answer, no Keychain read, no T3 call.
    if (this.refusedUntil > (this.options.now?.() ?? new Date()).getTime()) return refused();
    // No token: answer at once. No client is built and nothing is sent.
    let token: string | undefined;
    try {
      token = await this.options.token();
    } catch {
      token = undefined;
    }
    if (!token) return down('no-token');

    let summary: unknown;
    try {
      summary = await this.call({ sinceDay: window.sinceDay, untilDay: window.untilDay, timeZone: window.timeZone, resolution, provisional: true }, token);
    } catch (error) {
      const reason = reasonOf(error);
      if (reason === 'auth-refused') {
        this.refusedUntil = (this.options.now?.() ?? new Date()).getTime() + SPEND_AUTH_BACKOFF_MS;
        this.options.onAuthRefused?.();
        return refused();
      }
      return down(reason);
    }
    if (!isRecord(summary) || !Array.isArray(summary.buckets)) return down('failed');
    const version = money(summary.contractVersion) ? summary.contractVersion : null;
    const contract: SpendContract = { version, expected: T3_USAGE_CONTRACT_VERSION, status: contractStatus(version) };
    if (contract.status === 'too-old' || contract.status === 'unknown') {
      return { ...base, ...NO_DOLLARS, contract, state: 'contract-unsupported', engine: { state: 'connected' }, readAt: text(summary.readAt) ? summary.readAt : null, fallback: await this.fallback(days, window.sinceDay) };
    }
    const view: SpendView = {
      ...base,
      ...mapUsageSummary(summary as unknown as T3UsageSummary),
      contract,
      state: 'ok',
      engine: { state: 'connected' },
      readAt: text(summary.readAt) ? summary.readAt : null,
      fallback: null,
    };
    this.lastGood.set(key, view);
    return view;
  }

  private async fallback(days: number, sinceDay: string): Promise<SpendFallback | null> {
    try {
      return boardTokenFallback(await this.options.boardUsage(days), sinceDay);
    } catch {
      return null;
    }
  }

  /** One RPC call on its own connection, closed after the answer or the time limit. */
  private async call(input: T3UsageSummaryInput, token: string): Promise<unknown> {
    const client = new T3EngineClient({ token: () => token, baseUrl: this.options.baseUrl, origin: this.options.origin, transport: this.options.transport });
    const connection = await client.connect();
    const limit = this.options.callTimeoutMs ?? 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        connection.call(T3_USAGE_RPC, input).done,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new T3EngineError('T3_TIMEOUT', `T3 did not send the usage summary within ${limit} ms.`)), limit);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      connection.close();
    }
  }
}

// ---- The route ----

const SpendQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(14),
  resolution: z.enum(['day', 'hour']).default('day'),
});
/** Hour buckets over a long window make T3 scan and send thousands of rows. */
export const SPEND_HOUR_MAX_DAYS = 14;

const badQuery = (c: Context, message: string) => c.json({ error: message, code: 'USAGE_SPEND_QUERY' }, 400);

/** Registers `GET /api/usage/spend`. `reader` is made on first use. */
export function t3UsageApi(app: Hono, reader: () => T3UsageReader): void {
  const spendCache = new Map<string, { at: number; promise: Promise<SpendView> }>();
  app.get('/api/usage/spend', async (c) => {
    const parsed = SpendQuery.safeParse({ days: c.req.query('days'), resolution: c.req.query('resolution') });
    if (!parsed.success) return badQuery(c, 'days is 1 to 90; resolution is day or hour.');
    if (parsed.data.resolution === 'hour' && parsed.data.days > SPEND_HOUR_MAX_DAYS) return badQuery(c, `Hour resolution covers at most ${SPEND_HOUR_MAX_DAYS} days.`);
    c.header('cache-control', 'no-store');
    const key = `${parsed.data.days}:${parsed.data.resolution}`;
    const now = Date.now(), cached = spendCache.get(key);
    if (cached && now - cached.at < 15_000) return c.json(await cached.promise);
    const entry = { at: now, promise: reader().spend(parsed.data.days, parsed.data.resolution) };
    spendCache.set(key, entry);
    entry.promise.then(view => { if (view.engine.state !== 'connected' && spendCache.get(key) === entry) spendCache.delete(key); }, () => { if (spendCache.get(key) === entry) spendCache.delete(key); });
    return c.json(await entry.promise);
  });
}
