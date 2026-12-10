import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { BoardStore, domainChanges, withoutDomainBump } from '../server/store';
import { ArtifactStatusStore } from '../server/artifact-status';
import { CalendarStore } from '../server/calendar-store';
import { CalendarEventKit } from '../server/calendar-eventkit';
import { createApi } from '../server/app';
import { UiEvents } from '../server/ui-events';
import { PageStore } from '../server/page-store';
import { UsageSource } from '../server/usage';
import { DiagnosticsSource } from '../server/diagnostics';
import { PersonalReader } from '../server/personal-reader';
import { WorkStore } from '../server/work-store';
import { WorkBoardStore } from '../server/work-board';
import { PayloadCache } from '../server/payload-cache';
import { clearApiReadCache, onApiMutation, api } from '../src/api';
import { clearResourceCache, invalidateResourceCache, prefetchResource } from '../src/lib/hooks';
import { loadLocaleMessages } from '../src/i18n';

test('SQLite pragmas and performance indexes are installed on store open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-sqlite-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    new UsageSource(store, {} as never);
    new DiagnosticsSource(store);
    new PersonalReader(store.db, {} as never, {} as never);
    new WorkStore(store.db);

    const cacheSize = (store.db.prepare('PRAGMA cache_size').get() as { cache_size: number }).cache_size;
    const tempStore = (store.db.prepare('PRAGMA temp_store').get() as { temp_store: number }).temp_store;
    assert.equal(cacheSize, -65536, 'cache_size should be 64 MB');
    assert.equal(tempStore, 2, 'temp_store should be MEMORY (2)');

    const indexes = new Set(
      (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map(r => r.name),
    );
    for (const expected of [
      'usage_events_day_at',
      'usage_events_at',
      'usage_limits_at',
      'diagnostic_events_day_at',
      'personal_reader_batches_state',
      'work_events_assignment',
      'work_ticket_deliveries_ticket',
    ]) {
      assert.ok(indexes.has(expected), `missing index ${expected}`);
    }
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PayloadCache honors custom maxAgeMs, ETag 304, and invalidation', async () => {
  let now = 10_000;
  let version = 'v1';
  let reads = 0;
  const cache = new PayloadCache(() => version, () => now);
  const app = new Hono();
  app.get('/items', c => cache.respond(c, 'items', () => ({ count: ++reads }), { maxAgeMs: 15_000 }));

  const first = await app.request('http://127.0.0.1/items');
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  assert.deepEqual(await first.json(), { count: 1 });

  // Within custom 15s maxAgeMs, cached value & 304 work without re-reading.
  now += 10_000;
  const second = await app.request('http://127.0.0.1/items', { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  assert.equal(reads, 1);

  // Explicit invalidation forces fresh read even inside maxAgeMs.
  cache.invalidate();
  const third = await app.request('http://127.0.0.1/items');
  assert.equal(third.status, 200);
  assert.deepEqual(await third.json(), { count: 2 });
  assert.equal(reads, 2);

  // Expiry past maxAgeMs re-reads cleanly.
  now += 16_000;
  const fourth = await app.request('http://127.0.0.1/items');
  assert.equal(fourth.status, 200);
  assert.deepEqual(await fourth.json(), { count: 3 });
});

test('WorkStore batched queries match per-ticket queries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-work-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    const work = new WorkStore(store.db);
    store.db.prepare('INSERT INTO work_ticket_deliveries VALUES(?,?,?)').run('r-1', 't-1', JSON.stringify({ requestId: 'r-1', ticketId: 't-1', assignmentId: 'a-1', sessionId: 'claude:s1', actor: { kind: 'agent', sessionId: 'claude:s1' }, at: '2026-11-30T10:00:00Z', summary: 'PR 1', prs: ['https://github.com/org/repo/pull/1'] }));
    store.db.prepare('INSERT INTO work_ticket_deliveries VALUES(?,?,?)').run('r-2', 't-2', JSON.stringify({ requestId: 'r-2', ticketId: 't-2', assignmentId: 'a-2', sessionId: 'claude:s2', actor: { kind: 'agent', sessionId: 'claude:s2' }, at: '2026-11-30T10:01:00Z', summary: 'Branch', prs: [] }));
    const byTicket = work.deliveriesByTicket();
    assert.deepEqual(byTicket.get('t-1'), work.deliveries('t-1'));
    assert.deepEqual(byTicket.get('t-2'), work.deliveries('t-2'));
    assert.equal(work.allTools('1.0.0').size, 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Client API ETag 304 cache reuses parsed payload and invalidates on write', async () => {
  clearApiReadCache();
  let mutations = 0;
  const off = onApiMutation(() => { mutations += 1; });
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let lastIfNoneMatch: string | null = null;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    lastIfNoneMatch = headers['If-None-Match'] ?? null;
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ rules: { exact: [], prefix: [] }, error: false, path: '/tmp/p' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (lastIfNoneMatch === '"etag-1"') {
      return new Response(null, { status: 304, headers: { ETag: '"etag-1"' } });
    }
    return new Response(JSON.stringify({ rules: { exact: ['secret'], prefix: [] }, error: false, path: '/tmp/p' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: '"etag-1"' },
    });
  }) as typeof fetch;

  try {
    const first = await api.privateWords();
    assert.deepEqual((first.rules as unknown as { exact: string[] }).exact, ['secret']);
    assert.equal(lastIfNoneMatch, null);

    const second = await api.privateWords();
    assert.equal(lastIfNoneMatch, '"etag-1"');
    assert.deepEqual(second, first);

    await api.savePrivateWords({ exact: [], prefix: [] } as never);
    assert.equal(mutations, 1);

    await api.privateWords();
    assert.equal(lastIfNoneMatch, null, 'ETag cache must clear after a write');
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = originalFetch;
    off();
    clearApiReadCache();
  }
});

test('prefetchResource deduplicates concurrent reads and respects invalidation', async () => {
  clearResourceCache();
  let calls = 0;
  const load = async () => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 10));
    return { value: calls };
  };
  const [a, b] = await Promise.all([prefetchResource('k1', load), prefetchResource('k1', load)]);
  assert.deepEqual(a, { value: 1 });
  assert.deepEqual(b, { value: 1 });
  assert.equal(calls, 1);

  // Within fresh window, returns cached value without another call.
  const c = await prefetchResource('k1', load);
  assert.deepEqual(c, { value: 1 });
  assert.equal(calls, 1);

  // After invalidation, fetches fresh data.
  invalidateResourceCache('k1');
  const d = await prefetchResource('k1', load);
  assert.deepEqual(d, { value: 2 });
  assert.equal(calls, 2);
  clearResourceCache();
});

test('Dynamic i18n loader resolves both en and fr dictionaries', async () => {
  const [en, fr] = await Promise.all([loadLocaleMessages('en'), loadLocaleMessages('fr')]);
  assert.equal(en.locale, 'en');
  assert.equal(fr.locale, 'fr');
});

test('WorkBoardStore.snapshot performs zero SQLite writes on repeated reads with closed tickets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-wb-hues-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    const board = new WorkBoardStore(store.db);
    const closedTicket = {
      id: 'gh:org/repo#1', externalId: null, number: 1, title: 'Closed', body: '', status: 'Done', issueState: 'closed' as const,
      source: 'github' as const, url: null, repository: 'org/repo', labels: [], assignees: [], updatedAt: '2026-11-30T10:00:00Z', threadIds: [],
    };
    const openTicket = {
      id: 'gh:org/repo#2', externalId: null, number: 2, title: 'Open', body: '', status: 'In Progress', issueState: 'open' as const,
      source: 'github' as const, url: null, repository: 'org/repo', labels: [], assignees: [], updatedAt: '2026-11-30T10:00:00Z', threadIds: [],
    };
    const sources = {
      work: { observedAt: '2026-11-30T10:00:00Z', discoveryPending: false, tickets: [], agents: [], sessions: [], index: { byTicket: {}, byAgent: {} } } as never,
      tickets: [closedTicket, openTicket], cards: [], assignments: [], threads: [],
      privateTickets: new Set<string>(), privatePages: new Set<string>(), privateSessions: new Set<string>(), privateNotes: new Set<string>(), ownerView: true,
    };
    // First read records open hue; subsequent reads must cause zero SQLite writes (so total_changes stays constant).
    board.snapshot(sources);
    const before = (store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    board.snapshot(sources);
    board.asked(sources);
    const after = (store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    assert.equal(after, before, 'repeated GET snapshots must not mutate SQLite total_changes');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('withoutDomainBump keeps domainChanges stable on telemetry writes while domain writes bump immediately', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-domain-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    const uiEvents = new UiEvents(store.db);
    const before = domainChanges(store.db);
    uiEvents.add({ events: [{ kind: 'view', route: '/today', at: '2026-11-30T10:00:00.000Z' }] }, 'owner');
    assert.equal(domainChanges(store.db), before, 'ui_events insert must not bump domainChanges');
    withoutDomainBump(store.db, () => {
      store.db.prepare('INSERT INTO ui_events(at,actor,kind,route,section,target,ms) VALUES(?,?,?,?,?,?,?)').run('2026-11-30T10:00:01.000Z', 'owner', 'click', '/today', 'today', 'nav', null);
    });
    assert.equal(domainChanges(store.db), before, 'withoutDomainBump must keep domainChanges unchanged');
    store.db.prepare('INSERT INTO local_tasks VALUES(?,?,?,?,?,?)').run('t-1', 'Real task', '', 'open', '2026-11-30T10:00:00Z', '2026-11-30T10:00:00Z');
    assert.ok(domainChanges(store.db) > before, 'real domain write must immediately bump domainChanges');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PayloadCache supports staleWhileRevalidateMs and scoped invalidatePrefix', async () => {
  let now = 10_000;
  const version = 'v1';
  let todayReads = 0;
  let catReads = 0;
  const cache = new PayloadCache(() => version, () => now);
  const app = new Hono();
  app.get('/today', c => cache.respond(c, 'today', () => ({ n: ++todayReads }), { maxAgeMs: 5_000, staleWhileRevalidateMs: 60_000 }));
  app.get('/cat', c => cache.respond(c, 'catalogue:all', () => ({ n: ++catReads }), { maxAgeMs: 30_000 }));

  assert.deepEqual(await (await app.request('http://127.0.0.1/today')).json(), { n: 1 });
  assert.deepEqual(await (await app.request('http://127.0.0.1/cat')).json(), { n: 1 });

  // Past maxAgeMs but within staleWhileRevalidateMs: serves stale immediately while refreshing in background.
  now += 10_000;
  assert.deepEqual(await (await app.request('http://127.0.0.1/today')).json(), { n: 1 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(todayReads, 2, 'background refresh should have completed');
  assert.deepEqual(await (await app.request('http://127.0.0.1/today')).json(), { n: 2 });

  // Scoped prefix invalidation only clears today, keeping catalogue cached.
  cache.invalidatePrefix('today');
  assert.deepEqual(await (await app.request('http://127.0.0.1/today')).json(), { n: 3 });
  assert.deepEqual(await (await app.request('http://127.0.0.1/cat')).json(), { n: 1 });
  assert.equal(catReads, 1);
});

test('PageStore stat-cache reuses parsed index across reads and reflects publish/delete/restore immediately', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-pages-'));
  try {
    const pages = new PageStore(dir);
    assert.deepEqual(pages.list(), []);
    const stamp0 = pages.stamp();
    const published = pages.publish({ title: 'Fast Page', project: 'none', purpose: 'explain', origin: 'work', html: '<main><h1>Fast</h1><p>Body</p></main>', summary: 'One line' }, { provider: 'cli', sessionId: null, path: null });
    assert.notEqual(pages.stamp(), stamp0);
    assert.equal(pages.list().length, 1);
    assert.equal(pages.list()[0]!.id, published.id);
    pages.deletePage(published.id, 'owner', 'cleanup');
    assert.equal(pages.list().length, 0);
    assert.equal(pages.listDeleted().length, 1);
    pages.restorePage(published.id, 'owner', 'keep');
    assert.equal(pages.list().length, 1);
    assert.equal(pages.listDeleted().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Client telemetry POSTs do not wipe ETag cache or trigger mutation invalidation', async () => {
  clearApiReadCache();
  let mutations = 0;
  const off = onApiMutation(() => { mutations += 1; });
  const originalFetch = globalThis.fetch;
  let lastIfNoneMatch: string | null = null;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    lastIfNoneMatch = headers['If-None-Match'] ?? null;
    if (init?.method === 'POST') {
      return new Response(JSON.stringify({ stored: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (lastIfNoneMatch === '"etag-stay"') {
      return new Response(null, { status: 304, headers: { ETag: '"etag-stay"' } });
    }
    return new Response(JSON.stringify({ rules: { exact: [], prefix: [] }, error: false, path: '/tmp/p' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: '"etag-stay"' },
    });
  }) as typeof fetch;

  try {
    await api.privateWords();
    await api.todayVisit('2026-11-30T10:00:00.000Z');
    assert.equal(mutations, 0, 'telemetry POST must not fire mutationListeners');
    await api.privateWords();
    assert.equal(lastIfNoneMatch, '"etag-stay"', 'telemetry POST must not clear ETag cache');
  } finally {
    globalThis.fetch = originalFetch;
    off();
    clearApiReadCache();
  }
});

test('PayloadCache.invalidatePrefix preserves unrelated cached and in-flight entries', async () => {
  let now = 1000;
  const cache = new PayloadCache(() => 'v1', () => now);
  const app = new Hono();
  let todayBuilds = 0;
  let workspaceBuilds = 0;
  let releaseToday!: () => void;
  const todayGate = new Promise<void>(resolve => { releaseToday = resolve; });

  app.get('/today', c => cache.respond(c, 'today', async () => {
    todayBuilds += 1;
    if (todayBuilds === 1) await todayGate;
    return { n: todayBuilds };
  }, { maxAgeMs: 30_000 }));
  app.get('/workspace', c => cache.respond(c, 'workspace', () => ({ n: ++workspaceBuilds }), { maxAgeMs: 30_000 }));

  // Warm workspace, start slow today build, then invalidatePrefix(workspace) while today is in flight.
  assert.equal(((await (await app.request('/workspace')).json()) as { n: number }).n, 1);
  const todayReq = app.request('/today');
  await new Promise(r => setImmediate(r));
  cache.invalidatePrefix('workspace');
  releaseToday();
  assert.equal(((await (await todayReq).json()) as { n: number }).n, 1);
  // Today must now be cached (not discarded by workspace prefix invalidation); workspace must rebuild.
  assert.equal(((await (await app.request('/today')).json()) as { n: number }).n, 1);
  assert.equal(todayBuilds, 1);
  assert.equal(((await (await app.request('/workspace')).json()) as { n: number }).n, 2);
});

test('withoutDomainBump is reentrant and does not double-subtract nested writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-perf-reentrant-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    store.db.exec('CREATE TABLE IF NOT EXISTS scratch(id INTEGER PRIMARY KEY, v TEXT)');
    const base = domainChanges(store.db);
    withoutDomainBump(store.db, () => {
      store.db.prepare('INSERT INTO scratch VALUES(1, ?)').run('outer');
      withoutDomainBump(store.db, () => {
        store.db.prepare('INSERT INTO scratch VALUES(2, ?)').run('inner');
      });
    });
    assert.equal(domainChanges(store.db), base, 'nested withoutDomainBump must not drift domainChanges');
    store.db.prepare('INSERT INTO scratch VALUES(3, ?)').run('real');
    assert.equal(domainChanges(store.db), base + 1, 'real write after nested withoutDomainBump bumps by exactly 1');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ArtifactStatusStore.save and seen do not bump domainChanges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-perf-artstatus-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    const statusStore = new ArtifactStatusStore(store.db);
    const base = domainChanges(store.db);
    statusStore.save('artifact:test', { version: 1, declaration: 'abc', checkedAt: null, attemptedAt: '2026-11-30T12:00:00.000Z', links: [], code: [], news: [], errors: [] });
    statusStore.seen('artifact:test', 1);
    assert.equal(domainChanges(store.db), base, 'background artifact status refresh must not bust domainChanges');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CalendarEventKit.accept skips domain bump on unchanged 15s snapshots and bumps when events change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-perf-eventkit-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    let nowMs = Date.parse('2026-11-30T12:00:00.000Z');
    const calStore = new CalendarStore(store.db, () => new Date(nowMs));
    const runtime = { dataDir: dir, demo: false, config: {} } as never;
    const eventKit = new CalendarEventKit(calStore, runtime);

    const payload = (title?: string) => ({
      settingsVersion: calStore.settings().version,
      state: 'connected' as const,
      from: '2026-11-25T00:00:00.000Z',
      to: '2026-12-20T00:00:00.000Z',
      calendars: [{ id: 'cal1', title: 'Work', account: 'iCloud', color: '#3366ff' }],
      events: title ? [{
        eventIdentifier: 'ev1', calendarId: 'cal1', externalIdentifier: 'ext1',
        occurrenceStart: '2026-11-30T14:00:00.000Z', title,
        start: '2026-11-30T14:00:00.000Z', end: '2026-11-30T15:00:00.000Z',
        allDay: false, modifiedAt: null, cancelled: false,
      }] : [],
    });

    // First accept discovers calendar + stores initial snapshot -> domain bump.
    eventKit.accept(payload());
    assert.equal(eventKit.lastAcceptChanged, true);
    calStore.updateSettings({
      expectedVersion: calStore.settings().version,
      calendars: [{ id: 'eventkit:cal1', enabled: true, agentAccess: 'titles' }],
    });
    eventKit.accept(payload('Standup'));
    assert.equal(eventKit.lastAcceptChanged, true);

    // Second accept 15s later with identical events -> NO domain bump!
    nowMs += 15_000;
    const before = domainChanges(store.db);
    eventKit.accept(payload('Standup'));
    assert.equal(eventKit.lastAcceptChanged, false);
    assert.equal(domainChanges(store.db), before, 'unchanged EventKit heartbeat must not bump domainChanges');

    // Third accept with a modified event title -> MUST bump!
    nowMs += 15_000;
    eventKit.accept(payload('Standup (moved)'));
    assert.equal(eventKit.lastAcceptChanged, true);
    assert.ok(domainChanges(store.db) > before, 'changed EventKit event must bump domainChanges');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('read-only POSTs and unchanged /calendar-bridge/snapshot do not wipe PayloadCache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-perf-readonly-post-'));
  try {
    const store = new BoardStore(join(dir, 'board.sqlite'));
    const calStore = new CalendarStore(store.db, () => new Date('2026-11-30T12:00:00.000Z'));
    const eventKit = new CalendarEventKit(calStore, { dataDir: dir, demo: false, config: {} } as never);
    const payloads = new PayloadCache(() => `v:${domainChanges(store.db)}`);
    let todayBuilds = 0;
    const service = {
      runtime: { demo: false, port: 47831, config: {} },
      payloads,
      today: { snapshot: async () => ({ build: ++todayBuilds, today: { events: [] } }) },
      calendar: { eventKit },
      mail: { list: async () => [] },
      uiEvents: { add: () => ({ stored: 1, dropped: 0 }) },
      library: { tree: () => ({ topics: [] }) },
      store: { workProjects: { snapshot: () => ({ projects: [] }) } },
      catalogue: { read: async () => ({ entries: [] }), invalidateCache: () => {} },
      workflows: { invalidateList: () => {} },
      invalidateViews: () => {},
    } as never;
    const app = createApi(service);

    // Warm /api/today
    const r1 = await app.request('http://127.0.0.1:47831/api/today');
    assert.equal(r1.status, 200);
    assert.equal(todayBuilds, 1);

    // Telemetry POST /api/ui-events (sent on every click/view) must NOT wipe /api/today cache.
    const uiRes = await app.request('http://127.0.0.1:47831/api/ui-events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ events: [{ at: '2026-11-30T12:00:00.000Z', kind: 'view', path: '/' }] }),
    });
    assert.equal(uiRes.status, 200);
    await app.request('http://127.0.0.1:47831/api/today');
    assert.equal(todayBuilds, 1, 'telemetry /api/ui-events must not invalidate /api/today');

    // Read-only POST /api/mail/list must NOT wipe /api/today cache.
    const mailRes = await app.request('http://127.0.0.1:47831/api/mail/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ limit: 10 }),
    });
    assert.equal(mailRes.status, 200);
    await app.request('http://127.0.0.1:47831/api/today');
    assert.equal(todayBuilds, 1, 'read-only /api/mail/list must not invalidate /api/today');

    // First /calendar-bridge/snapshot changes events -> invalidates /api/today.
    const snapBody = () => JSON.stringify({
      settingsVersion: calStore.settings().version,
      state: 'connected',
      from: '2026-11-25T00:00:00.000Z',
      to: '2026-12-20T00:00:00.000Z',
      calendars: [{ id: 'c1', title: 'Cal', account: null, color: '#3366ff' }],
      events: [],
    });
    const authHeaders = {
      Host: '127.0.0.1:47831',
      Authorization: `Bearer ${calStore.meta('bridge-token')!}`,
      'Content-Type': 'application/json',
    };
    const b1 = await app.request('http://127.0.0.1:47831/calendar-bridge/snapshot', { method: 'POST', headers: authHeaders, body: snapBody() });
    assert.equal(b1.status, 200);
    await app.request('http://127.0.0.1:47831/api/today');
    assert.equal(todayBuilds, 2, 'first changed EventKit snapshot invalidates /api/today');

    // Second identical /calendar-bridge/snapshot -> must NOT invalidate /api/today!
    const b2 = await app.request('http://127.0.0.1:47831/calendar-bridge/snapshot', { method: 'POST', headers: authHeaders, body: snapBody() });
    assert.equal(b2.status, 200);
    await app.request('http://127.0.0.1:47831/api/today');
    assert.equal(todayBuilds, 2, 'unchanged EventKit snapshot must not invalidate /api/today');

    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lazyRoute renders synchronously after preload() without triggering Suspense fallback', async () => {
  const { lazyRoute } = await import('../src/lib/lazyRoute');
  const { createElement, Suspense } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const Dummy = ({ label }: { label: string }) => createElement('div', null, label);
  const route = lazyRoute(async () => Dummy);
  await route.preload();
  const html = renderToStaticMarkup(
    createElement(Suspense, { fallback: createElement('span', null, 'Opening the page') },
      createElement(route.Component, { label: 'Instant' })),
  );
  assert.ok(html.includes('Instant'), 'preloaded lazyRoute must render synchronously');
  assert.ok(!html.includes('Opening the page'), 'preloaded lazyRoute must not trigger Suspense fallback');
});
