import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { demoSnapshot } from '../server/demo';
import { knownParam, mergeSections } from '../shared/sections';
import { Hono } from 'hono';
import { PayloadCache, PAYLOAD_MAX_AGE_MS } from '../server/payload-cache';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { WorkspaceView } from '../server/workspace-view';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'mb-payload-test-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 1, config: { sessionRoots: [] } }, store);
  // Route tests below replace the object builders. Those synthetic objects have no upstream expiry.
  service.workspaceView.freshUntil=()=>Infinity;service.workView.freshUntil=()=>Infinity;
  return { service, store, app: createApi(service), close() { store.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('concurrent workspace reads share serialization, compression and section hashes', async () => {
  const f = fixture(); let serializations = 0, builds = 0;
  const value = demoSnapshot();
  value.tickets = [{ ...value.tickets[0], toJSON() { serializations++; return { ...value.tickets[0], toJSON: undefined }; } } as any];
  f.service.workspaceView.get = async () => { builds++; return value; };
  try {
    const responses = await Promise.all(Array.from({ length: 6 }, () => f.app.request('/api/workspace', { headers: { 'accept-encoding': 'gzip' } })));
    const bodies = await Promise.all(responses.map(r => r.arrayBuffer()));
    const first = JSON.parse(gunzipSync(Buffer.from(bodies[0])).toString());
    assert.equal(builds, 1); assert.equal(serializations, 1);
    for (const response of responses) assert.equal(response.headers.get('content-encoding'), 'gzip');
    for (const body of bodies) assert.deepEqual(body, bodies[0]);
    const delta = await (await f.app.request(`/api/workspace?known=${encodeURIComponent(knownParam(first.sectionHashes))}`)).json();
    assert.equal('tickets' in delta, false); assert.equal(serializations, 1);
    assert.deepEqual(mergeSections(value, delta), value);
    const etag = responses[0].headers.get('etag'); assert.ok(etag);
    const unchanged = await f.app.request('/api/workspace', { headers: { 'if-none-match': `"other", ${etag}` } });
    assert.equal(unchanged.status, 304); assert.equal(await unchanged.text(), '');
  } finally { f.close(); }
});

test('work reads share a build, and SQLite and browser writes invalidate cached bodies', async () => {
  const f = fixture(); let builds = 0;
  f.service.workSnapshot = async () => ({ observedAt: String(++builds), sessions: [], tickets: [] } as any);
  try {
    const read = () => f.app.request('/api/work');
    const first = await Promise.all([read(), read(), read()]);
    assert.equal(builds, 1);
    const etag = first[0].headers.get('etag');
    f.store.db.exec('CREATE TABLE synthetic_change(n); INSERT INTO synthetic_change VALUES(1)');
    const changed = await read(); assert.equal(builds, 2); assert.notEqual(changed.headers.get('etag'), etag);
    const mutation = await f.app.request('/api/tasks', { method: 'POST', headers: { origin: 'http://127.0.0.1:5176',
      'content-type': 'application/json', 'x-master-board-action': 'local' }, body: JSON.stringify({ title: 'Synthetic task' }) });
    assert.equal(mutation.status, 201); await read(); assert.equal(builds, 3);
  } finally { f.close(); }
});

test('failed payloads are retried, explicit refresh bypasses reuse, and gzip refusal is respected', async () => {
  const f = fixture(); let attempts = 0;
  const value = demoSnapshot();
  f.service.workspaceView.get = async () => { if (++attempts === 1) throw Error('Synthetic source failure'); return value; };
  try {
    assert.equal((await f.app.request('/api/workspace')).status, 502);
    const success = await f.app.request('/api/workspace', { headers: { 'accept-encoding': 'gzip;q=0, identity' } });
    assert.equal(success.status, 200); assert.equal(success.headers.get('content-encoding'), null); await success.json();
    await f.app.request('/api/workspace?refresh=1'); assert.equal(attempts, 3);
  } finally { f.close(); }
});

test('cached bodies expire within one second and a pre-mutation build cannot replace a newer body', async () => {
  let now=0,builds=0,finish!:(value:object)=>void;
  const cache=new PayloadCache(()=>'',()=>now),app=new Hono();
  const read=async()=>{if(++builds===2)return new Promise<object>(resolve=>{finish=resolve;});return {build:builds};};
  app.get('/',c=>cache.respond(c,'fixture',read));
  assert.equal((await (await app.request('/')).json()).build,1);
  now=PAYLOAD_MAX_AGE_MS;
  const old=app.request('/');
  while(!finish)await new Promise(resolve=>setImmediate(resolve));
  cache.invalidate();
  assert.equal((await (await app.request('/')).json()).build,3);
  finish({build:2});assert.equal((await (await old).json()).build,2);
  assert.equal((await (await app.request('/')).json()).build,3);assert.equal(builds,3);
});

test('commits from another SQLite connection invalidate the response cache immediately', async () => {
  const f=fixture(),path=join(f.service.runtime.home,'shared.sqlite'),first=new DatabaseSync(path),second=new DatabaseSync(path);
  first.exec('CREATE TABLE synthetic_value(n); INSERT INTO synthetic_value VALUES(1)');
  let builds=0;
  f.service.viewVersion=()=>String(first.prepare('PRAGMA data_version').get()!.data_version);
  f.service.workSnapshot=async()=>({build:++builds,n:first.prepare('SELECT n FROM synthetic_value').get()!.n} as any);
  try{
    assert.equal((await (await f.app.request('/api/work')).json()).n,1);
    second.exec('UPDATE synthetic_value SET n=2');
    assert.equal((await (await f.app.request('/api/work')).json()).n,2);assert.equal(builds,2);
  }finally{first.close();second.close();f.close();}
});

test('native render and history versions invalidate bodies without waiting for the cache timer', async () => {
  const f=fixture(),id=`claude:${randomUUID()}`;
  let source='before',revision=0,nativeBuilds=0,historyBuilds=0;
  f.service.native.versionForView=async()=>source;
  f.service.nativeChat.viewRevision=()=>revision;
  f.service.nativeChat.snapshot=async()=>({build:++nativeBuilds} as any);
  f.service.roleHistoryVersion=async()=>source;
  f.service.roleHistory=async()=>({build:++historyBuilds} as any);
  try{
    const read=()=>f.app.request(`/api/sessions/${id}/native`);
    await read();await read();assert.equal(nativeBuilds,1);
    revision++;await read();assert.equal(nativeBuilds,2,'a streamed update has no SQLite write yet');
    const history=()=>f.app.request('/api/personal-agents/tutor/history');
    await history();await history();assert.equal(historyBuilds,1);
    source='after';await read();await history();assert.equal(nativeBuilds,3);assert.equal(historyBuilds,2);
  }finally{f.close();}
});

test('work and serialized caches cannot extend the source object freshness window', async () => {
  let now=0,builds=0;
  const source=new WorkspaceView(async()=>({build:++builds}),()=>'',()=>now);
  const work=new WorkspaceView(()=>source.get(),()=>'',()=>now,source.freshUntil);
  const cache=new PayloadCache(()=>'',()=>now),app=new Hono();
  app.get('/',c=>cache.respond(c,'work',()=>work.get(),{freshUntil:work.freshUntil}));
  await source.get();now=900;
  assert.equal((await (await app.request('/')).json()).build,1);
  now=1000;
  assert.equal((await (await app.request('/')).json()).build,2);
});

test('a workspace refresh cannot extend the deadline of work still built from the previous snapshot', async t => {
  let now = 0, builds = 0, fileReads = 0;
  t.mock.method(Date, 'now', () => now);
  const home = mkdtempSync(join(tmpdir(), 'mb-work-deadline-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 1, config: { sessionRoots: [] } }, store);
  const snapshots = ['A', 'B'].map(title => {
    const snapshot = demoSnapshot();
    snapshot.tickets = [{ ...snapshot.tickets[0], title }];
    snapshot.inputRequests = [];
    return snapshot;
  });
  service.snapshot = async () => snapshots[builds++];
  let release!: () => void, started!: () => void;
  const files = new Promise<void>(resolve => { release = resolve; });
  const readingFiles = new Promise<void>(resolve => { started = resolve; });
  service.artifacts.listForView = async () => {
    if (++fileReads === 1) { started(); await files; }
    return [];
  };
  service.artifacts.coursesForWork = async () => [];
  service.artifacts.workTextSourcesForView = async () => [];
  const app = createApi(service);
  try {
    const first = app.request('/api/work');
    await readingFiles;
    now = 1100;
    const workspace = await (await app.request('/api/workspace')).json();
    assert.equal(workspace.tickets[0].title, 'B');
    now = 1500;
    release();
    assert.equal((await (await first).json()).tickets[0].ticket.title, 'A');
    const current = await (await app.request('/api/work')).json();
    assert.equal(current.tickets[0].ticket.title, 'B');
    assert.equal(builds, 2);
  } finally {
    release();
    service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop();
    store.close(); rmSync(home, { recursive: true, force: true });
  }
});

test('serialization uses the deadline of the returned object after its source cache is replaced', async () => {
  let now = 0, builds = 0, reads = 0, release!: () => void, started!: () => void;
  const source = new WorkspaceView(async () => ({ build: ++builds }), () => '', () => now);
  const files = new Promise<void>(resolve => { release = resolve; });
  const readingFiles = new Promise<void>(resolve => { started = resolve; });
  const cache = new PayloadCache(() => '', () => now), app = new Hono();
  app.get('/', c => cache.respond(c, 'fixture', async () => {
    const value = await source.get();
    if (++reads === 1) { started(); await files; }
    return value;
  }, { freshUntil: source.freshUntil }));
  const first = app.request('/');
  await readingFiles;
  now = 1100;
  assert.equal((await source.get()).build, 2);
  now = 1500;
  release();
  assert.equal((await (await first).json()).build, 1);
  assert.equal((await (await app.request('/')).json()).build, 2);
  assert.equal(builds, 2);
});

test('health bypasses compression even when the caller accepts gzip', async () => {
  const f=fixture();
  try{
    const response=await f.app.request('/api/health',{headers:{'accept-encoding':'gzip'}});
    assert.equal(response.headers.get('content-encoding'),null);
    assert.deepEqual(await response.json(),{ok:true,version:'0.1.0'});
  }finally{f.close();}
});
