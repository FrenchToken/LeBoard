import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { observerReadGuard } from '../server/observer-filter';
import type { T3Transport } from '../server/t3-client';
import { keychainT3ChatToken, keychainT3UsageToken, T3_CHAT_KEYCHAIN_ACCOUNT, T3_CHAT_KEYCHAIN_SERVICE, T3_USAGE_KEYCHAIN_ACCOUNT, T3_USAGE_KEYCHAIN_SERVICE, type SecurityRunner } from '../server/t3-keychain-token';
import { SPEND_AUTH_REFUSED, T3UsageReader, t3UsageApi } from '../server/t3-usage';
import type { UsageSnapshot } from '../shared/contracts';
import type { SpendView } from '../shared/usage-spend';

/* #555 slice 2: the spend reader's read-only token from the Keychain. `security` is always a fake runner:
 * no test reads the real Keychain, and T3 is a fake transport. The token below is synthetic. */

const TOKEN = 'synthetic-keychain-token-not-real-7f3a';
const NOW = new Date('2030-01-10T10:00:00Z');

/** A fake `security`: records each call, answers with `answer`. */
function fakeSecurity(answer: (call: number) => Promise<string>) {
  const calls: { file: string; args: readonly string[]; timeout: number }[] = [];
  const run: SecurityRunner = (file, args, options) => {
    calls.push({ file, args, timeout: options.timeout });
    return answer(calls.length);
  };
  return { run, calls };
}

const missing = () => Promise.reject(Object.assign(new Error('T3_KEYCHAIN_READ_FAILED'), { code: 44 }));

const summary = () => ({
  contractVersion: 6, readAt: '2030-01-10T09:59:00.000Z', timeZone: 'UTC', sinceDay: '2030-01-08', untilDay: '2030-01-10',
  buckets: [{ day: '2030-01-09', provider: 'claude', model: 'model-alpha',
    totals: { uncachedInputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 10, reasoningTokens: 0 },
    costUsd: 1.5, cacheSavingsUsd: 0, costSource: 'modelPriced', records: 1, unpricedRecords: 0, sessions: 1 }],
  sources: [], pricing: { status: 'cached', source: 'synthetic', fetchedAt: '2030-01-09T00:00:00.000Z', knownModels: 1 }, scanDurationMs: 1,
});

/** A fake T3: the ticket call answers `ticketStatus`, the socket answers each RPC with a summary. */
function fakeT3(ticketStatus: () => number) {
  const headers: string[] = [];
  const transport: T3Transport = {
    async request(_url, init) {
      headers.push(String((init.headers as Record<string, string> | undefined)?.authorization ?? ''));
      return { status: ticketStatus(), json: async () => ({ ticket: 'ws-ticket' }) };
    },
    openSocket(_url, handlers) {
      queueMicrotask(() => handlers.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame._tag !== 'Request') return;
          queueMicrotask(() => handlers.onMessage(JSON.stringify({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: summary() } })));
        },
        close() { queueMicrotask(() => handlers.onClose(1000)); },
      };
    },
  };
  return { transport, headers };
}

function boardUsage(): UsageSnapshot {
  return {
    generatedAt: NOW.toISOString(), timezone: 'UTC', coverage: [], agents: [], limits: [], limitHistory: [],
    rhythm: { windowSeconds: 900, from: NOW.toISOString(), to: NOW.toISOString(), tokens: { inputUncached: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoningIncludedInOutput: null }, outputPerSecond: null },
    days: [],
  };
}

function spendApp(source: ReturnType<typeof keychainT3UsageToken>, transport: T3Transport) {
  const reader = new T3UsageReader({ token: source.token, onAuthRefused: source.invalidate, transport, boardUsage: async () => boardUsage(), timeZone: () => 'UTC', now: () => NOW });
  const api = new Hono();
  api.use('/api/*', observerReadGuard(() => []));
  t3UsageApi(api, () => reader);
  return api;
}

async function get(api: Hono, query = '?days=3') {
  const response = await api.request(`/api/usage/spend${query}`);
  const text = await response.text();
  return { status: response.status, text, view: JSON.parse(text) as SpendView };
}

/** Captures every console line and every stdout/stderr write while `body` runs. */
async function captureLogs(body: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = methods.map((m) => console[m]);
  const out = process.stdout.write, err = process.stderr.write;
  methods.forEach((m) => { console[m] = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); }; });
  process.stdout.write = ((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try { await body(); } finally {
    methods.forEach((m, i) => { console[m] = saved[i]; });
    process.stdout.write = out; process.stderr.write = err;
  }
  return lines.join('\n');
}

test('found: reads the item with execFile arguments, a short limit, and caches it for a few minutes', async () => {
  let clock = 0;
  const security = fakeSecurity(async () => `${TOKEN}\n`);
  const source = keychainT3UsageToken({ run: security.run, now: () => clock });
  assert.equal(await source.token(), TOKEN);
  assert.equal(security.calls.length, 1);
  assert.equal(security.calls[0].file, '/usr/bin/security');
  assert.deepEqual(security.calls[0].args, ['find-generic-password', '-a', T3_USAGE_KEYCHAIN_ACCOUNT, '-s', T3_USAGE_KEYCHAIN_SERVICE, '-w']);
  assert.deepEqual([T3_USAGE_KEYCHAIN_SERVICE, T3_USAGE_KEYCHAIN_ACCOUNT], ['master-board-t3-diagnostics', 'master-board']);
  assert.ok(security.calls[0].timeout > 0 && security.calls[0].timeout <= 10_000);
  // Inside the cache time: no new Keychain read. Concurrent first reads share one call.
  clock = 4 * 60_000;
  assert.equal(await source.token(), TOKEN);
  assert.equal(security.calls.length, 1);
  clock = 6 * 60_000;
  assert.equal(await source.token(), TOKEN);
  assert.equal(security.calls.length, 2);
  const fresh = fakeSecurity(async () => TOKEN);
  const shared = keychainT3UsageToken({ run: fresh.run });
  await Promise.all([shared.token(), shared.token(), shared.token()]);
  assert.equal(fresh.calls.length, 1);
});

test('missing item: no token, the miss is cached, the route answers no-token and T3 is never called', async () => {
  const security = fakeSecurity(missing);
  const source = keychainT3UsageToken({ run: security.run });
  assert.equal(await source.token(), undefined);
  assert.equal(await source.token(), undefined);
  assert.equal(security.calls.length, 1);
  const t3 = fakeT3(() => 200);
  const { status, view } = await get(spendApp(source, t3.transport));
  assert.equal(status, 200);
  assert.equal(view.state, 'not-connected');
  assert.equal(view.engine.state === 'not-connected' && view.engine.reason, 'no-token');
  assert.equal(t3.headers.length, 0);
});

test('timeout: a Keychain that does not answer gives no token, and the next read after 60 s tries again', async () => {
  // The real runner passes `timeout` to execFile, which kills `security`; the fake fails the same way.
  const security = fakeSecurity((call) => call === 1
    ? Promise.reject(Object.assign(new Error('T3_KEYCHAIN_READ_FAILED'), { code: null, killed: true }))
    : Promise.resolve(TOKEN));
  let clock = 0;
  const source = keychainT3UsageToken({ run: security.run, waitMs: 50, now: () => clock });
  assert.equal(await source.token(), undefined);
  assert.equal(security.calls[0].timeout, 50);
  clock = 61_000;
  assert.equal(await source.token(), TOKEN);
  assert.equal(security.calls.length, 2);
});

test('refused: T3 answers 401 or 403, the state is auth-refused with words to issue a new read-only token, and the cache is dropped', async () => {
  for (const code of [401, 403]) {
    const security = fakeSecurity(async () => TOKEN);
    const source = keychainT3UsageToken({ run: security.run });
    const { status, view, text } = await get(spendApp(source, fakeT3(() => code).transport));
    assert.equal(status, 200);
    assert.equal(view.state, 'not-connected');
    assert.ok(view.engine.state === 'not-connected');
    assert.equal(view.engine.reason, 'auth-refused');
    assert.equal(view.engine.message, SPEND_AUTH_REFUSED);
    assert.match(view.engine.message, /new read-only token/);
    assert.match(view.engine.message, /diagnostics:read/);
    assert.ok(!text.includes(TOKEN));
    // The cache is gone: the next read asks the Keychain again.
    assert.equal(security.calls.length, 1);
    await source.token();
    assert.equal(security.calls.length, 2, String(code));
  }
});

test('the token never appears in a route answer or a log line: found, refused, missing and timeout', async () => {
  let ticket = 200;
  const t3 = fakeT3(() => ticket);
  const security = fakeSecurity(async () => TOKEN);
  const source = keychainT3UsageToken({ run: security.run });
  const api = spendApp(source, t3.transport);
  const answers: string[] = [];
  const logs = await captureLogs(async () => {
    for (const query of ['?days=3', '?days=3&observer=1', '?days=2&resolution=hour']) answers.push((await get(api, query)).text);
    assert.equal(JSON.parse(answers[0]).state, 'ok');
    ticket = 401;
    answers.push((await get(api, '?days=5')).text);
    answers.push((await get(api, '?days=3')).text); // stale after refusal
    for (const failing of [missing, () => Promise.reject(Object.assign(new Error('T3_KEYCHAIN_READ_FAILED'), { killed: true }))]) {
      answers.push((await get(spendApp(keychainT3UsageToken({ run: fakeSecurity(failing).run }), t3.transport))).text);
    }
  });
  // The token did reach T3, as a bearer header: the only place it may go.
  assert.ok(t3.headers.some((h) => h === `Bearer ${TOKEN}`));
  for (const answer of answers) assert.ok(!answer.includes(TOKEN), answer.slice(0, 120));
  assert.ok(!logs.includes(TOKEN));
  assert.ok(!logs.includes('synthetic-keychain-token'));
});

test('the Board app: the spend route asks only the usage token, the chat route asks only the chat token', async () => {
  const root = mkdtempSync(join(tmpdir(), 't3-keychain-api-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home: root, dataDir: root, demo: true, port: 47831, config: { sessionRoots: [] } }, store);
  const asked = { usage: 0, chat: 0 };
  // The injected sources return no token, so no T3 call is made; the counts prove which source each route asked.
  const api = createApi(service, {
    t3UsageToken: { token: () => { asked.usage += 1; return undefined; }, invalidate: () => {} },
    t3ChatToken: { token: () => { asked.chat += 1; return undefined; }, invalidate: () => {} },
  });
  try {
    const spend = await api.request('http://127.0.0.1:47831/api/usage/spend?days=14');
    assert.equal(spend.status, 200);
    assert.deepEqual(asked, { usage: 1, chat: 0 });
    const chat = await api.request(`http://127.0.0.1:47831/api/t3/threads/${encodeURIComponent('thread:project:a:b')}`);
    assert.equal(chat.status, 200);
    const view = (await chat.json()) as { engine: { state: string; reason?: string } };
    assert.equal(view.engine.reason, 'no-token');
    assert.deepEqual(asked, { usage: 1, chat: 1 });
  } finally {
    await Promise.all([service.personalAgents.shutdown(), service.personalReaderJobs.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the chat provider reads only `master-board-t3-chat`, the usage provider only `master-board-t3-diagnostics`; each keeps its own cache', async () => {
  let clock = 0;
  const security = fakeSecurity(async () => TOKEN);
  const usage = keychainT3UsageToken({ run: security.run, now: () => clock });
  const chat = keychainT3ChatToken({ run: security.run, now: () => clock });
  assert.equal(await chat.token(), TOKEN);
  assert.deepEqual(security.calls.map(call => call.args), [['find-generic-password', '-a', T3_CHAT_KEYCHAIN_ACCOUNT, '-s', T3_CHAT_KEYCHAIN_SERVICE, '-w']]);
  assert.equal(T3_CHAT_KEYCHAIN_SERVICE, 'master-board-t3-chat');
  assert.equal(T3_CHAT_KEYCHAIN_ACCOUNT, 'master-board');
  // The chat value in cache does not serve the usage provider: it asks its own item.
  assert.equal(await usage.token(), TOKEN);
  assert.deepEqual(security.calls.at(-1)!.args, ['find-generic-password', '-a', T3_USAGE_KEYCHAIN_ACCOUNT, '-s', T3_USAGE_KEYCHAIN_SERVICE, '-w']);
  assert.equal(security.calls.length, 2);
  // Dropping one cache leaves the other: the same miss cache and 5 s limit zephyr both.
  chat.invalidate();
  await usage.token();
  assert.equal(security.calls.length, 2, 'usage still cached');
  await chat.token();
  assert.equal(security.calls.length, 3);
  assert.ok(security.calls.every(call => call.timeout === 5_000 && call.file === '/usr/bin/security'));
  const missing2 = fakeSecurity(missing);
  const chatMiss = keychainT3ChatToken({ run: missing2.run, now: () => clock });
  assert.equal(await chatMiss.token(), undefined);
  clock += 59_000;
  assert.equal(await chatMiss.token(), undefined);
  assert.equal(missing2.calls.length, 1, 'a chat miss is cached for 60 s too');
});

test('a Keychain miss is cached for 60 s, then the next read asks again; invalidate clears it', async () => {
  let clock = 0;
  let found = false;
  const security = fakeSecurity(() => (found ? Promise.resolve(TOKEN) : missing()));
  const source = keychainT3UsageToken({ run: security.run, now: () => clock });
  assert.equal(await source.token(), undefined);
  clock = 59_000;
  assert.equal(await source.token(), undefined);
  assert.equal(security.calls.length, 1, 'inside 60 s: no new Keychain call');
  found = true;
  clock = 61_000;
  assert.equal(await source.token(), TOKEN);
  assert.equal(security.calls.length, 2);
  // invalidate drops a cached miss too.
  const again = fakeSecurity(missing);
  const other = keychainT3UsageToken({ run: again.run, now: () => clock });
  await other.token();
  other.invalidate();
  await other.token();
  assert.equal(again.calls.length, 2);
});

test('after a 401 the spend reader keeps answering auth-refused for 60 s without a Keychain read or a T3 call', async () => {
  let clock = NOW.getTime();
  const security = fakeSecurity(async () => TOKEN);
  const source = keychainT3UsageToken({ run: security.run, now: () => clock });
  const t3 = fakeT3(() => 401);
  const spend = new T3UsageReader({ token: source.token, onAuthRefused: source.invalidate, transport: t3.transport, boardUsage: async () => boardUsage(), timeZone: () => 'UTC', now: () => new Date(clock) });
  const api = new Hono();
  t3UsageApi(api, () => spend);
  const first = await get(api);
  assert.equal(first.view.engine.state === 'not-connected' && first.view.engine.reason, 'auth-refused');
  assert.deepEqual([security.calls.length, t3.headers.length], [1, 1]);
  clock += 59_000;
  const second = await get(api, '?days=5');
  assert.equal(second.view.engine.state === 'not-connected' && second.view.engine.reason, 'auth-refused');
  assert.equal(second.view.engine.state === 'not-connected' && second.view.engine.message, SPEND_AUTH_REFUSED);
  assert.deepEqual([security.calls.length, t3.headers.length], [1, 1], 'inside 60 s: nothing is read or called');
  clock += 2_000;
  await get(api);
  assert.deepEqual([security.calls.length, t3.headers.length], [2, 2], 'after 60 s: one new try');
});
