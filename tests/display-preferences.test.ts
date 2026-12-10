import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DisplayPreferences } from '../server/display-preferences';
import { createDisplayPreferences } from '../src/lib/displayPreferences';
import { DisplayValuesSchema, type DisplayValues } from '../shared/display-preferences';
import { createApi } from '../server/app';
import type { BoardService } from '../server/service';

const theme = 'master-board.theme', shape = 'master-board:shape';
function fixture(t: import('node:test').TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'mb-display-'));
  const path = join(home, 'board.sqlite');
  const db = new DatabaseSync(path), server = new DisplayPreferences(db);
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  return { db, server, path };
}
function browser(server: DisplayPreferences, initial: Record<string, string> = {}, observer = false) {
  const items = new Map(Object.entries(initial));
  const storage = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } };
  const posts: { values: DisplayValues; initialize: boolean }[] = [];
  const client = createDisplayPreferences(() => storage, async () => server.read(), async (values, initialize) => {
    posts.push({ values, initialize }); return server.write({ values, initialize });
  }, () => observer);
  return { client, items, posts };
}

test('first browser imports once; another browser uses server values and clears missing cached choices', async t => {
  const { server, path } = fixture(t);
  assert.deepEqual(server.read(), { values: null });
  const a = browser(server, { [theme]: 'light', [shape]: 'soft', 'unrelated-draft': 'synthetic text' });
  await a.client.hydrate();
  assert.deepEqual(server.read().values, { [theme]: 'light', [shape]: 'soft' });
  const b = browser(server, { [theme]: 'dark', [shape]: 'sharp', 'master-board:today:view': 'panes' });
  await b.client.hydrate();
  assert.equal(b.client.getItem(theme), 'light'); assert.equal(b.client.getItem(shape), 'soft');
  assert.equal(b.client.getItem('master-board:today:view'), null);
  assert.equal(b.posts.length, 0); assert.equal(a.items.get('unrelated-draft'), 'synthetic text');
  const reopened = new DatabaseSync(path);
  try { assert.deepEqual(new DisplayPreferences(reopened).read(), server.read()); } finally { reopened.close(); }
});

test('empty initialization is durable and concurrent legacy imports cannot overwrite the first', t => {
  const { server } = fixture(t);
  server.write({ values: {}, initialize: true });
  server.write({ values: { [theme]: 'dark' }, initialize: true });
  assert.deepEqual(server.read().values, {});
  server.write({ values: { [theme]: 'light' } });
  server.write({ values: { [theme]: 'dark' }, initialize: true });
  assert.equal(server.read().values?.[theme], 'light');
});

test('two hydrated browsers patch different fields without reverting another browser; resets also sync', async t => {
  const { server } = fixture(t), a = browser(server), b = browser(server);
  await Promise.all([a.client.hydrate(), b.client.hydrate()]);
  a.client.setItem(theme, 'dark'); b.client.setItem(shape, 'soft');
  assert.deepEqual(await Promise.all([a.client.flush(), b.client.flush()]), [true, true]);
  assert.deepEqual(server.read().values, { [theme]: 'dark', [shape]: 'soft' });
  a.client.removeItem(theme); await a.client.flush(); await b.client.hydrate();
  assert.equal(b.client.getItem(theme), null); assert.equal(b.client.getItem(shape), 'soft');
  assert.equal(a.client.dirty(), false);
});

test('observer reads server choices without imports, saves or changes to its cache', async t => {
  const { server } = fixture(t), empty = browser(server, { [theme]: 'light' }, true);
  await empty.client.hydrate(); empty.client.setItem(theme, 'dark'); await empty.client.flush();
  assert.deepEqual(server.read(), { values: null }); assert.equal(empty.posts.length, 0);
  assert.equal(empty.items.get(theme), 'light');
  server.write({ values: { [theme]: 'dark' } }); await empty.client.hydrate();
  assert.equal(empty.client.getItem(theme), 'dark'); assert.equal(empty.items.get(theme), 'light');
});

test('invalid legacy values and unrelated browser text never enter the import', async t => {
  const { server } = fixture(t);
  const a = browser(server, { [theme]: 'invalid', 'master-board:notes-display': '{', 'master-board:artifacts:library': '{"query":"synthetic text"}' });
  await a.client.hydrate(); assert.deepEqual(server.read().values, {});
  assert.equal(a.items.get('master-board:artifacts:library'), '{"query":"synthetic text"}');
});

test('blocked localStorage still receives and saves server choices in memory', async t => {
  const { server } = fixture(t);
  server.write({ values: { [theme]: 'light' } });
  const client = createDisplayPreferences(() => { throw Error('Blocked'); }, async () => server.read(), async (values, initialize) => server.write({ values, initialize }), () => false);
  await client.hydrate(); assert.equal(client.getItem(theme), 'light');
  client.setItem(theme, 'dark'); assert.equal(await client.flush(), true);
  assert.equal(client.getItem(theme), 'dark'); assert.equal(server.read().values?.[theme], 'dark');
});

test('failed reads keep cached choices; failed saves stay pending and retry without importing stale values', async t => {
  const { server } = fixture(t); server.write({ values: { [theme]: 'light' } });
  let online = false;
  const client = createDisplayPreferences(() => ({ getItem: () => 'dark', setItem: () => {}, removeItem: () => {} }), async () => {
    if (!online) throw Error('Offline'); return server.read();
  }, async (values, initialize) => { if (!online) throw Error('Offline'); return server.write({ values, initialize }); }, () => false);
  await assert.rejects(client.hydrate()); assert.equal(client.getItem(theme), 'dark');
  client.setItem(shape, 'soft'); assert.equal(await client.flush(), false); assert.equal(client.dirty(), true);
  online = true; assert.equal(await client.flush(), true);
  assert.deepEqual(server.read().values, { [theme]: 'light', [shape]: 'soft' });
});

test('a change during an in-flight save is sent again and the latest choice remains pending until acknowledged', async t => {
  const { server } = fixture(t); server.write({ values: {} });
  let release!: () => void, calls = 0;
  const client = createDisplayPreferences(() => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }), async () => server.read(), async (values, initialize) => {
    calls++; if (calls === 1) await new Promise<void>(resolve => { release = resolve; });
    return server.write({ values, initialize });
  }, () => false);
  await client.hydrate(); client.setItem(theme, 'light'); const saved = client.flush();
  client.setItem(theme, 'dark'); release();
  assert.equal(await saved, true); assert.equal(calls, 2); assert.equal(server.read().values?.[theme], 'dark');
});

test('native storage notifications update the cache without echoing a server write', async t => {
  const { server } = fixture(t), a = browser(server);
  await a.client.hydrate(); const posts = a.posts.length;
  a.client.receiveStorage(theme, 'dark'); assert.equal(a.client.getItem(theme), 'dark');
  assert.equal(a.client.dirty(), false); assert.equal(a.posts.length, posts);
});

test('display API validates values and rejects both observer forms and foreign origins without writes', async t => {
  const { server } = fixture(t);
  const app = createApi({ runtime: { port: 47909 }, displayPreferences: server } as unknown as BoardService);
  const url = 'http://127.0.0.1:47909/api/display-preferences';
  const headers = { origin: 'http://127.0.0.1:47909', 'content-type': 'application/json', 'x-master-board-action': 'local' };
  const body = JSON.stringify({ values: { [theme]: 'light' } });
  assert.deepEqual(await (await app.request(url)).json(), { values: null });
  for (const [suffix, extra] of [['', { cookie: 'mb_observer=1' }], ['?observer=1', {}], ['', { origin: 'https://example.invalid' }], ['', { 'x-master-board-action': '' }]] as const) {
    assert.equal((await app.request(url + suffix, { method: 'POST', headers: { ...headers, ...extra }, body })).status, 403);
    assert.equal(server.read().values, null);
  }
  for (const values of [{ unknown: 'value' }, { [theme]: 'blue' }, { 'master-board:notes-display': '{"width":"narrow","text":"synthetic"}' }, { 'master-board:library:display': '{"columns":["unknown"]}' }]) {
    assert.equal((await app.request(url, { method: 'POST', headers, body: JSON.stringify({ values }) })).status, 400);
  }
  const response = await app.request(url, { method: 'POST', headers, body });
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(server.read().values?.[theme], 'light');
});

test('every saved page display has a bounded schema, including sidebar placement and Library columns', () => {
  const values = {
    'master-board:sidebar:v1': JSON.stringify({ version: 1, knowledge: true, placements: { today: 'main', inbox: 'main', agents: 'main' }, order: ['today', 'agents', 'inbox'] }),
    'master-board:today:view': 'panes', 'master-board:inbox-view': 'list', 'master-board.work.density': 'compact',
    'master-board:library:display': JSON.stringify({ columns: ['project', 'origin'], widths: { title: 300 }, dir: 'asc' }),
    'master-board:notes-display': JSON.stringify({ width: 'narrow', list: 'titles' }),
  };
  assert.equal(DisplayValuesSchema.safeParse(values).success, true);
  assert.equal(DisplayValuesSchema.safeParse({ ...values, 'master-board:sidebar:v1': JSON.stringify({ version: 1, placements: { unknown: 'main' } }) }).success, false);
});
