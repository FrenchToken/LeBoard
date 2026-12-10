// #555: model spend in USD, read from T3 Code's usage summary (slice 1: the server read).
// The answer of `GET /api/usage/spend`. Prices come from T3; the Board never prices a token itself.

import type { Provider } from './contracts';
import type { T3EngineState } from './t3-chat';

/** Where a dollar value comes from (T3 `UsageCostSource`). */
export type SpendCostSource = 'providerReported' | 'modelPriced' | 'unpriced';

export type SpendResolution = 'day' | 'hour';

/**
 * - `ok`: a fresh answer from T3.
 * - `stale`: T3 failed now; the last good answer for the same window is shown with its `readAt`.
 * - `not-connected`: no token, T3 closed or refused; no dollar value, the Board's own tokens in `fallback`.
 * - `contract-unsupported`: T3 answered with a usage contract the Board cannot read (older than 4); no dollar value.
 */
export type SpendState = 'ok' | 'stale' | 'not-connected' | 'contract-unsupported';

/** The usage contract T3 answered with, against the one this Board was written for (6). */
export interface SpendContract {
  version: number | null;
  expected: number;
  /** `current` = expected; `older-compatible` = 4 or 5 (read, flagged); `newer` = above expected (read, flagged); `too-old` = below 4. */
  status: 'current' | 'older-compatible' | 'newer' | 'too-old' | 'unknown';
}

export interface SpendTokens {
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  /** Includes reasoning. */
  output: number;
  /** A subset of `output`, never added again. */
  reasoningIncludedInOutput: number;
  total: number;
}

/** Records per price source. `modelPriced` holds the records of mixed buckets that are not unpriced. */
export interface SpendCostSources {
  providerReportedRecords: number;
  modelPricedRecords: number;
  unpricedRecords: number;
  /** Shares of all records, 0 to 1; all 0 when there is no record. */
  providerReportedShare: number;
  modelPricedShare: number;
  unpricedShare: number;
}

/** T3's model price table (`UsagePricing`). */
export interface SpendRates {
  status: 'fresh' | 'cached' | 'unavailable';
  source: string;
  fetchedAt: string | null;
  knownModels: number;
}

export interface SpendProviderRow {
  provider: Provider;
  /** T3's own provider name (claude, codex, grok, ...); `provider` folds the ones the Board does not show into `other`. */
  t3Provider: string;
  costUsd: number;
  tokens: number;
  records: number;
  unpricedRecords: number;
}

export interface SpendModelRow {
  provider: Provider;
  t3Provider: string;
  model: string;
  /** 0 when `costKnown` is false: never show it as a dollar value then. */
  costUsd: number;
  /** False when every record of the model is unpriced (T3 `isModelCostUnknown`). */
  costKnown: boolean;
  costSource: SpendCostSource;
  tokens: SpendTokens;
  records: number;
  unpricedRecords: number;
  unpricedTokens: number;
}

/** One day, or one hour when the resolution is `hour`. */
export interface SpendPoint {
  day: string;
  /** Set at `hour` resolution: T3's `hourStart`. */
  hourStart: string | null;
  costUsd: number;
  tokens: number;
  byProvider: Record<Provider, { costUsd: number; tokens: number }>;
}

/** The Board's own token counts (`usage_events`), sent when no dollar value can be shown. */
export interface SpendFallback {
  sinceDay: string;
  byProvider: { provider: Provider; tokens: number }[];
  byModel: { provider: Provider; model: string | null; tokens: number }[];
}

export interface SpendView {
  state: SpendState;
  engine: T3EngineState;
  contract: SpendContract;
  window: { days: number; resolution: SpendResolution; sinceDay: string; untilDay: string; timeZone: string };
  /** When T3 built the summary; null without an answer. */
  readAt: string | null;
  /** T3 answered from its last scan while a new scan runs. */
  refreshing: boolean;
  /** Null when no dollar value can be shown. */
  totals: { costUsd: number; cacheSavingsUsd: number; tokens: SpendTokens; records: number; unpricedRecords: number; unpricedTokens: number } | null;
  costSources: SpendCostSources | null;
  rates: SpendRates | null;
  providers: SpendProviderRow[];
  models: SpendModelRow[];
  series: SpendPoint[];
  /** Buckets T3 sent that the Board could not read (skipped, never guessed). */
  skippedBuckets: number;
  /** Set when `state` is not `ok` or `stale`. */
  fallback: SpendFallback | null;
}
