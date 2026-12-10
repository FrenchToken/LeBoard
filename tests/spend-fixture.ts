// #555: synthetic SpendView answers for the Spend block tests and the bench e2e. Invented amounts, no real data.
import type { SpendModelRow, SpendPoint, SpendView } from '../shared/usage-spend';

const tokens = (total: number) => ({ uncachedInput: Math.round(total * 0.1), cacheRead: Math.round(total * 0.8), cacheWrite: Math.round(total * 0.05), output: Math.round(total * 0.05), reasoningIncludedInOutput: 0, total });

function addDays(day: string, n: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** A two-week day window ending `untilDay`, with a few invented daily amounts per tool. */
export function okSpend(untilDay: string, days = 14, extra: Partial<SpendView> = {}): SpendView {
  const sinceDay = addDays(untilDay, -(days - 1));
  const claude = [210, 140, 95, 30, 160, 175, 40, 45, 80, 110, 400, 420, 260, 70];
  const codex = [60, 250, 15, 10, 70, 60, 50, 85, 15, 0, 5, 190, 10, 0];
  const series: SpendPoint[] = [];
  for (let i = 0; i < days; i++) {
    const c = claude[i % claude.length], x = codex[i % codex.length];
    series.push({ day: addDays(sinceDay, i), hourStart: null, costUsd: c + x, tokens: (c + x) * 100_000,
      byProvider: { claude: { costUsd: c, tokens: c * 100_000 }, codex: { costUsd: x, tokens: x * 100_000 }, gemini: { costUsd: 0, tokens: 0 }, other: { costUsd: 0, tokens: 0 } } });
  }
  const claudeCost = series.reduce((acc, p) => acc + p.byProvider.claude.costUsd, 0);
  const codexCost = series.reduce((acc, p) => acc + p.byProvider.codex.costUsd, 0);
  const model = (provider: 'claude' | 'codex', name: string, costUsd: number, over: Partial<SpendModelRow> = {}): SpendModelRow => ({
    provider, t3Provider: provider, model: name, costUsd, costKnown: true, costSource: 'modelPriced', tokens: tokens(costUsd * 100_000), records: Math.round(costUsd * 3), unpricedRecords: 0, unpricedTokens: 0, ...over,
  });
  const models = [
    model('claude', 'claude-demo', claudeCost * 0.62),
    model('claude', 'claude-demo-small', claudeCost * 0.38, { costSource: 'providerReported' }),
    model('codex', 'gpt-demo', codexCost * 0.7, { unpricedRecords: 0 }),
    model('codex', 'gpt-demo-mini', codexCost * 0.3),
    model('codex', 'gpt-demo-new', 0, { costKnown: false, costSource: 'unpriced', records: 4, unpricedRecords: 4, unpricedTokens: 12_000 }),
  ];
  const records = models.reduce((acc, m) => acc + m.records, 0);
  return {
    state: 'ok', engine: { state: 'connected' },
    contract: { version: 6, expected: 6, status: 'current' },
    window: { days, resolution: 'day', sinceDay, untilDay, timeZone: 'Europe/Paris' },
    readAt: `${untilDay}T12:52:00.000Z`, refreshing: false,
    totals: { costUsd: claudeCost + codexCost, cacheSavingsUsd: 0, tokens: tokens((claudeCost + codexCost) * 100_000), records, unpricedRecords: 4, unpricedTokens: 12_000 },
    costSources: { providerReportedRecords: models[1].records, modelPricedRecords: records - models[1].records - 4, unpricedRecords: 4,
      providerReportedShare: models[1].records / records, modelPricedShare: (records - models[1].records - 4) / records, unpricedShare: 4 / records },
    rates: { status: 'fresh', source: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json', fetchedAt: `${untilDay}T11:52:00.000Z`, knownModels: 1200 },
    providers: [
      { provider: 'claude', t3Provider: 'claude', costUsd: claudeCost, tokens: claudeCost * 100_000, records: models[0].records + models[1].records, unpricedRecords: 0 },
      { provider: 'codex', t3Provider: 'codex', costUsd: codexCost, tokens: codexCost * 100_000, records: records - models[0].records - models[1].records, unpricedRecords: 4 },
    ],
    models, series, skippedBuckets: 0, fallback: null,
    ...extra,
  };
}

export function notConnectedSpend(untilDay: string, days = 14): SpendView {
  return {
    state: 'not-connected', engine: { state: 'not-connected', reason: 'no-token', message: 'No token.' },
    contract: { version: null, expected: 6, status: 'unknown' },
    window: { days, resolution: 'day', sinceDay: addDays(untilDay, -(days - 1)), untilDay, timeZone: 'Europe/Paris' },
    readAt: null, refreshing: false, totals: null, costSources: null, rates: null, providers: [], models: [], series: [], skippedBuckets: 0,
    fallback: { sinceDay: addDays(untilDay, -(days - 1)), byProvider: [], byModel: [] },
  };
}
