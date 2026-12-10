import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { observerReadGuard, OBSERVER_GET_ROUTES } from '../server/observer-filter';
import { noT3Token, type T3TokenProvider } from '../server/t3-threads';
import type { T3Transport } from '../server/t3-client';
import { T3UsageReader, T3_USAGE_RPC, contractStatus, spendWindow, t3UsageApi } from '../server/t3-usage';
import type { UsageSnapshot } from '../shared/contracts';
import type { SpendView } from '../shared/usage-spend';

/* #555 slice 1: GET /api/usage/spend on a small app with the Board's observer guard. T3 is a fake transport;
 * every number below is synthetic (round values), no model output, no project name. No test reaches T3. */

const TOKEN = 'synthetic-token-not-real-0000';
const SECRET_PATH = '/synthetic/tmp/regie-home/sessions/never-in-the-answer.jsonl';
const NOW = new Date('2030-01-10T10:00:00Z');

const totals = (input: number, cached: number, write: number, output: number, reasoning = 0) =>
  ({ uncachedInputTokens: input, cachedInputTokens: cached, cacheCreationTokens: write, outputTokens: output, reasoningTokens: reasoning });

/** Three buckets, one per price source, plus one T3 sends that the Board cannot read. */
function summary(contractVersion = 6): Record<string, unknown> {
  return {
    contractVersion,
    readAt: '2030-01-10T09:59:00.000Z',
    timeZone: 'UTC',
    sinceDay: '2030-01-08',
    untilDay: '2030-01-10',
    buckets: [
      { day: '2030-01-08', provider: 'claude', model: 'model-alpha', sourcePath: SECRET_PATH, totals: totals(100, 1000, 200, 300, 50),
        costUsd: 1.5, cacheSavingsUsd: 0.25, costSource: 'providerReported', records: 10, unpricedRecords: 0, unpricedTokens: 0, sessions: 2 },
      { day: '2030-01-09', provider: 'codex', model: 'model-beta', totals: totals(400, 0, 0, 100),
        costUsd: 2.25, cacheSavingsUsd: 0, costSource: 'modelPriced', records: 6, unpricedRecords: 2, sessions: 1 },
      { day: '2030-01-09', provider: 'grok', model: 'model-gamma', totals: totals(50, 0, 0, 50),
        costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 4, unpricedRecords: 4, unpricedTokens: 100, sessions: 1 },
      { day: 'not-a-day', provider: 'claude', model: 'model-alpha', totals: totals(1, 1, 1, 1), costUsd: 9, cacheSavingsUsd: 0, costSource: 'modelPriced', records: 1, unpricedRecords: 0, sessions: 1 },
    ],
    sources: [{ status: 'ok', distinctSessions: 4, fingerprint: { resolvedHomePath: SECRET_PATH } }],
    pricing: { status: 'cached', source: 'synthetic-rate-table', fetchedAt: '2030-01-09T00:00:00.000Z', knownModels: 12 },
    scanDurationMs: 40,
  };
}

/** A fake T3: the ticket call answers 200, the socket answers each request with `answer`. Counts every call. */
function fakeT3(answer: () => unknown, options: { ticketStatus?: number; hang?: boolean } = {}) {
  const calls: string[] = [];
  const payloads: unknown[] = [];
  const transport: T3Transport = {
    async request(url, init) {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return { status: options.ticketStatus ?? 200, json: async () => ({ ticket: 'ws-ticket' }) };
    },
    openSocket(url, handlers) {
      calls.push(`WS ${new URL(url).pathname}`);
      queueMicrotask(() => handlers.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          calls.push(`RPC ${String(frame.tag)}`);
          payloads.push(frame.payload);
          if (!options.hang) queueMicrotask(() => handlers.onMessage(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: answer() } })));
        },
        close() {
          queueMicrotask(() => handlers.onClose(1000));
        },
      };
    },
  };
  return { transport, calls, payloads };
}

/** The Board's own token counts: two days in the window, one before it. */
function boardUsage(): UsageSnapshot {
  const tokens = (n: number) => ({ inputUncached: n, cacheRead: n, cacheWrite: 0, output: n, reasoningIncludedInOutput: null });
  return {
    generatedAt: NOW.toISOString(), timezone: 'UTC', coverage: [], agents: [], limits: [], limitHistory: [],
    rhythm: { windowSeconds: 900, from: NOW.toISOString(), to: NOW.toISOString(), tokens: tokens(0), outputPerSecond: null },
    days: [
      { date: '2030-01-09', provider: 'claude', model: 'model-alpha', tokens: tokens(10), discontinuities: 0 },
      { date: '2030-01-10', provider: 'codex', model: 'model-beta', tokens: tokens(20), discontinuities: 0 },
      { date: '2029-12-01', provider: 'claude', model: 'model-alpha', tokens: tokens(1000), discontinuities: 0 },
    ],
  };
}

function reader(token: T3TokenProvider, transport: T3Transport, callTimeoutMs?: number) {
  return new T3UsageReader({ token, transport, boardUsage: async () => boardUsage(), timeZone: () => 'UTC', now: () => NOW, callTimeoutMs });
}

function app(spend: T3UsageReader) {
  const api = new Hono();
  api.use('/api/*', observerReadGuard(() => []));
  t3UsageApi(api, () => spend);
  return api;
}

async function get(spend: T3UsageReader, query = '?days=3') {
  const response = await app(spend).request(`/api/usage/spend${query}`);
  return { status: response.status, text: await response.clone().text(), view: (await response.json()) as SpendView };
}

test('the route is declared for observers as filtered', () => {
  assert.equal(OBSERVER_GET_ROUTES['/api/usage/spend'], 'filtered');
});

test('no token today: 200, state not-connected, the Board tokens as fallback, and T3 is never called', async () => {
  const fake = fakeT3(() => summary());
  const spend = reader(noT3Token, fake.transport);
  for (const query of ['?days=3', '?days=3&observer=1']) {
    const { status, view } = await get(spend, query);
    assert.equal(status, 200, query);
    assert.equal(view.state, 'not-connected');
    assert.deepEqual(view.engine, { state: 'not-connected', reason: 'no-token', message: 'The Board holds no T3 Code token yet.' });
    assert.equal(view.totals, null);
    assert.deepEqual(view.models, []);
    assert.equal(view.fallback?.sinceDay, '2030-01-08');
    // The day before the window is left out: 30 + 60.
    assert.deepEqual(view.fallback?.byProvider, [{ provider: 'codex', tokens: 60 }, { provider: 'claude', tokens: 30 }]);
  }
  assert.deepEqual(fake.calls, []);
});

test('three buckets, one per price source: sums, per-source counts, per-model sources, and the unreadable bucket skipped', async () => {
  const fake = fakeT3(() => summary());
  const { status, view } = await get(reader(() => TOKEN, fake.transport));
  assert.equal(status, 200);
  assert.equal(view.state, 'ok');
  assert.deepEqual(view.contract, { version: 6, expected: 6, status: 'current' });
  assert.equal(view.totals?.costUsd, 3.75);
  assert.equal(view.totals?.cacheSavingsUsd, 0.25);
  assert.equal(view.totals?.records, 20);
  assert.equal(view.totals?.unpricedRecords, 6);
  // Reasoning stays inside output: 1600 + 500 + 100.
  assert.equal(view.totals?.tokens.total, 2200);
  assert.equal(view.totals?.tokens.reasoningIncludedInOutput, 50);
  // beta has no unpricedTokens: estimated from its share, 500 * 2 / 6.
  assert.equal(view.totals?.unpricedTokens, 100 + 167);
  assert.deepEqual(view.costSources, {
    providerReportedRecords: 10, modelPricedRecords: 4, unpricedRecords: 6,
    providerReportedShare: 0.5, modelPricedShare: 0.2, unpricedShare: 0.3,
  });
  assert.equal(view.skippedBuckets, 1);
  assert.deepEqual(view.rates, { status: 'cached', source: 'synthetic-rate-table', fetchedAt: '2030-01-09T00:00:00.000Z', knownModels: 12 });
  assert.deepEqual(view.models.map((m) => [m.model, m.provider, m.costSource, m.costKnown, m.costUsd]), [
    ['model-beta', 'codex', 'modelPriced', true, 2.25],
    ['model-alpha', 'claude', 'providerReported', true, 1.5],
    ['model-gamma', 'other', 'unpriced', false, 0],
  ]);
  assert.deepEqual(view.providers.map((p) => [p.t3Provider, p.provider, p.costUsd]), [['codex', 'codex', 2.25], ['claude', 'claude', 1.5], ['grok', 'other', 0]]);
  assert.deepEqual(view.series.map((p) => [p.day, p.hourStart, p.costUsd, p.byProvider.codex.costUsd, p.byProvider.other.tokens]), [
    ['2030-01-08', null, 1.5, 0, 0],
    ['2030-01-09', null, 2.25, 2.25, 100],
  ]);
  assert.equal(view.fallback, null);
  // One read-only call: ticket, socket, the usage RPC with the window in UTC and an instant answer.
  assert.deepEqual(fake.calls, ['POST /api/auth/websocket-ticket/rpc', 'WS /ws', `RPC ${T3_USAGE_RPC}`]);
  assert.deepEqual(fake.payloads, [{ sinceDay: '2030-01-08', untilDay: '2030-01-10', timeZone: 'UTC', resolution: 'day', provisional: true }]);
});

test('T3 session paths never reach the answer, as owner or observer', async () => {
  const spend = reader(() => TOKEN, fakeT3(() => summary()).transport);
  for (const query of ['?days=3', '?days=3&observer=1']) {
    const { status, text } = await get(spend, query);
    assert.equal(status, 200, query);
    assert.ok(!text.includes(SECRET_PATH), query);
    assert.ok(!text.includes('sourcePath'), query);
    assert.ok(!text.includes(TOKEN), query);
  }
});

test('contract 3: contract-unsupported, no dollar value, the Board tokens as fallback', async () => {
  const { status, view } = await get(reader(() => TOKEN, fakeT3(() => summary(3)).transport));
  assert.equal(status, 200);
  assert.equal(view.state, 'contract-unsupported');
  assert.deepEqual(view.contract, { version: 3, expected: 6, status: 'too-old' });
  assert.equal(view.totals, null);
  assert.equal(view.costSources, null);
  assert.deepEqual(view.models, []);
  assert.ok(view.fallback);
});

test('contracts 4, 5 and 7 are read and flagged', async () => {
  assert.equal(contractStatus(4), 'older-compatible');
  assert.equal(contractStatus(5), 'older-compatible');
  assert.equal(contractStatus(6), 'current');
  assert.equal(contractStatus(7), 'newer');
  const { view } = await get(reader(() => TOKEN, fakeT3(() => summary(7)).transport));
  assert.equal(view.state, 'ok');
  assert.equal(view.contract.status, 'newer');
  assert.equal(view.totals?.costUsd, 3.75);
});

test('T3 refuses the token: not-connected, auth-refused, 200', async () => {
  const { status, view } = await get(reader(() => TOKEN, fakeT3(() => summary(), { ticketStatus: 401 }).transport));
  assert.equal(status, 200);
  assert.equal(view.state, 'not-connected');
  assert.equal(view.engine.state === 'not-connected' && view.engine.reason, 'auth-refused');
});

test('T3 never answers: timeout; after a good answer the last numbers come back marked stale', async () => {
  let hang = false;
  const good = fakeT3(() => summary());
  const silent = fakeT3(() => summary(), { hang: true });
  const transport: T3Transport = { request: (u, i) => (hang ? silent : good).transport.request(u, i), openSocket: (u, h) => (hang ? silent : good).transport.openSocket(u, h) };
  const spend = reader(() => TOKEN, transport, 20);
  assert.equal((await get(spend)).view.state, 'ok');
  hang = true;
  const { status, view } = await get(spend);
  assert.equal(status, 200);
  assert.equal(view.state, 'stale');
  assert.equal(view.engine.state === 'not-connected' && view.engine.reason, 'timeout');
  assert.equal(view.totals?.costUsd, 3.75);
  assert.equal(view.readAt, '2030-01-10T09:59:00.000Z');
  // Another window has no last answer: not-connected.
  const other = await get(spend, '?days=5');
  assert.equal(other.view.state, 'not-connected');
});

test('hour resolution: one point per hourStart; bad queries answer 400', async () => {
  const hourly = () => ({
    ...summary(),
    buckets: [
      { day: '2030-01-09', hourStart: '2030-01-09T08:00:00.000Z', provider: 'claude', model: 'model-alpha', totals: totals(1, 0, 0, 1), costUsd: 0.5, cacheSavingsUsd: 0, costSource: 'modelPriced', records: 1, unpricedRecords: 0, sessions: 1 },
      { day: '2030-01-09', hourStart: '2030-01-09T09:00:00.000Z', provider: 'claude', model: 'model-alpha', totals: totals(1, 0, 0, 1), costUsd: 0.25, cacheSavingsUsd: 0, costSource: 'modelPriced', records: 1, unpricedRecords: 0, sessions: 1 },
    ],
  });
  const fake = fakeT3(hourly);
  const { view } = await get(reader(() => TOKEN, fake.transport), '?days=2&resolution=hour');
  assert.deepEqual(view.series.map((p) => [p.hourStart, p.costUsd]), [['2030-01-09T08:00:00.000Z', 0.5], ['2030-01-09T09:00:00.000Z', 0.25]]);
  assert.equal((fake.payloads[0] as { resolution: string }).resolution, 'hour');
  for (const query of ['?days=0', '?days=91', '?resolution=week', '?days=30&resolution=hour']) {
    assert.equal((await get(reader(noT3Token, fake.transport), query)).status, 400, query);
  }
});

test('the window is counted in the Board time zone', () => {
  assert.deepEqual(spendWindow(14, 'day', 'UTC', NOW), { days: 14, resolution: 'day', sinceDay: '2029-12-28', untilDay: '2030-01-10', timeZone: 'UTC' });
  // 23:30 UTC on the 10th is already the 11th in Paris.
  assert.equal(spendWindow(1, 'day', 'Europe/Paris', new Date('2030-01-10T23:30:00Z')).untilDay, '2030-01-11');
});

test('the Board app serves the route: no token, 200 not-connected with fallback, and /api/usage unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 't3-usage-api-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home: root, dataDir: root, demo: true, port: 47831, config: { sessionRoots: [] } }, store);
  const api = createApi(service);
  try {
    for (const suffix of ['', '&observer=1']) {
      const response = await api.request(`http://127.0.0.1:47831/api/usage/spend?days=14${suffix}`);
      assert.equal(response.status, 200, suffix);
      const view = (await response.json()) as SpendView;
      assert.equal(view.state, 'not-connected');
      assert.equal(view.engine.state === 'not-connected' && view.engine.reason, 'no-token');
      assert.ok(view.fallback, suffix);
    }
    const usage = await api.request('http://127.0.0.1:47831/api/usage');
    assert.equal(usage.status, 200);
    assert.ok(!('spend' in ((await usage.json()) as object)));
  } finally {
    await Promise.all([service.personalAgents.shutdown(), service.personalReaderJobs.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
