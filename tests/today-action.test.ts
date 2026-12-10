import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PersonalProjection } from '../server/personal';
import { TodayActionError } from '../server/today-action';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

const action = { id: 'application', title: 'Send an application', detail: 'A synthetic reminder.', date: '2026-10-25', due: '2026-10-28T13:00:00Z', state: 'open', link: 'https://example.test/event', source: 'Synthetic source', futureField: 'preserve me' };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'today-action-')), coach = join(root, 'coach'), path = join(coach, 'today.json'), db = new DatabaseSync(':memory:');
  await mkdir(coach); await writeFile(path, JSON.stringify({ v: 1, updatedAt: '2026-10-25T00:00:00Z', futureDocumentField: true, items: [action, { ...action, id: 'other', title: 'Another task' }] }));
  const runtime = { home: root, dataDir: root, config: { sessionRoots: [], personal: { learningRoot: root } }, demo: false, port: 47831 };
  const projection = () => new PersonalProjection(runtime, db);
  return { root, path, db, runtime, projection, close: async () => { db.close(); await rm(root, { recursive: true, force: true }); } };
}

test('explicit done and reopen persist in the canonical plan across restarts without changing learning evidence', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), before = await projection.learning(), selected = before.today[0];
    assert.match(selected.revision!, /^[a-f0-9]{64}$/);
    const result = await projection.setTodayAction(selected.id, { state: 'done', expectedRevision: selected.revision });
    const saved = await readFile(f.path, 'utf8'), raw = JSON.parse(saved);
    assert.equal(result.state, 'done'); assert.equal(raw.items[0].state, 'done'); assert.equal(raw.items[1].state, 'open');
    assert.equal(raw.items[0].futureField, 'preserve me'); assert.equal(raw.futureDocumentField, true);
    assert.equal((await projection.learning()).today[0].state, 'done', 'Mutation invalidates the read cache');
    assert.deepEqual((await projection.learning()).evidence, before.evidence);
    assert.equal((await projection.learning()).trial, before.trial);
    assert.deepEqual(await projection.setTodayAction(selected.id, { state: 'done', expectedRevision: selected.revision }), result);
    assert.equal(await readFile(f.path, 'utf8'), saved, 'A repeated receipt does not rewrite the source');
    const restarted = f.projection(), current = (await restarted.learning()).today[0];
    assert.equal(current.state, 'done');
    await restarted.setTodayAction(current.id, { state: 'open', expectedRevision: current.revision });
    assert.equal((await f.projection().learning()).today[0].state, 'open');
  } finally { await f.close(); }
});

test('stale and concurrent actions cannot overwrite newer Coach edits', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), revision = (await projection.learning()).today[0].revision;
    const original = JSON.parse(await readFile(f.path, 'utf8')); original.items[0].title = 'A revised application'; await writeFile(f.path, JSON.stringify(original));
    await assert.rejects(projection.setTodayAction('application', { state: 'done', expectedRevision: revision }), (error: unknown) => error instanceof TodayActionError && error.code === 'TODAY_ACTION_CONFLICT');
    assert.equal(JSON.parse(await readFile(f.path, 'utf8')).items[0].title, 'A revised application');
    const fresh = (await f.projection().learning()).today[0].revision;
    const results = await Promise.allSettled(['application', 'other'].map(id => f.projection().setTodayAction(id, { state: 'done', expectedRevision: fresh })));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(JSON.parse(await readFile(f.path, 'utf8')).items.filter((item: typeof action) => item.state === 'done').length, 1);
  } finally { await f.close(); }
});

test('missing, dropped, malformed and symlinked sources cannot be changed', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), revision = (await projection.learning()).today[0].revision;
    await assert.rejects(projection.setTodayAction('unknown', { state: 'done', expectedRevision: revision }), /TODAY_ACTION_NOT_FOUND/);
    await assert.rejects(projection.setTodayAction('application', { state: 'dropped', expectedRevision: revision }));
    const doc = JSON.parse(await readFile(f.path, 'utf8')); doc.items[0].state = 'dropped'; await writeFile(f.path, JSON.stringify(doc));
    await assert.rejects(projection.setTodayAction('application', { state: 'done', expectedRevision: revision }), /TODAY_ACTION_CONFLICT/);
    await writeFile(f.path, '{broken'); await assert.rejects(projection.setTodayAction('application', { state: 'done', expectedRevision: revision }), /TODAY_ACTION_UNAVAILABLE/);
    await writeFile(join(f.root, 'outside.json'), JSON.stringify(doc)); await rm(f.path); await symlink(join(f.root, 'outside.json'), f.path);
    await assert.rejects(projection.setTodayAction('other', { state: 'done', expectedRevision: revision }), /TODAY_ACTION_UNAVAILABLE/);
    assert.equal(JSON.parse(await readFile(join(f.root, 'outside.json'), 'utf8')).items[1].state, 'open');
  } finally { await f.close(); }
});

test('only explicit local PATCH requests can complete an action; the next read has the durable state', async () => {
  const f = await fixture(), store = new BoardStore(':memory:'), service = new BoardService(f.runtime, store), app = createApi(service);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' };
  try {
    const learning = await (await app.request('/api/learning')).json() as any;
    const body = JSON.stringify({ state: 'done', expectedRevision: learning.today[0].revision });
    for (const denied of [{}, { ...headers, Origin: 'https://example.test' }]) {
      assert.equal((await app.request('/api/learning/today/application', { method: 'PATCH', headers: denied, body })).status, 403);
    }
    assert.equal((await app.request('/api/learning/today/application', { method: 'PATCH', headers, body: JSON.stringify({ state: 'done' }) })).status, 400);
    const response = await app.request('/api/learning/today/application', { method: 'PATCH', headers, body });
    assert.equal(response.status, 200); assert.equal((await response.json() as any).state, 'done');
    assert.equal((await (await app.request('/api/learning')).json() as any).today[0].state, 'done');
    assert.equal((await app.request('/api/learning/today/unknown', { method: 'PATCH', headers, body })).status, 404);
  } finally { await service.companion.shutdown(); await service.continuations.shutdown(); store.close(); await f.close(); }
});

test('a stale Coach write cannot reopen what Owner marked done; only Owner reopens it', async () => {
  const f = await fixture();
  try {
    const projection = f.projection(), selected = (await projection.learning()).today[0];
    const stale = await readFile(f.path, 'utf8');
    await projection.setTodayAction(selected.id, { state: 'done', expectedRevision: selected.revision });
    // The turn that read the file before his click writes its own change from that old copy.
    const written = JSON.parse(stale); written.items[1].title = 'A change from the stale copy'; await writeFile(f.path, JSON.stringify(written));
    const seen = (await f.projection().learning()).today;
    assert.equal(seen[0].state, 'done', 'his answer is what he sees');
    assert.equal(seen[1].title, 'A change from the stale copy', 'the other change stays');
    const repaired = JSON.parse(await readFile(f.path, 'utf8'));
    assert.equal(repaired.items[0].state, 'done', 'the file itself is repaired, so the Coach reads the truth');
    const again = f.projection(), current = (await again.learning()).today[0];
    await again.setTodayAction(current.id, { state: 'open', expectedRevision: current.revision });
    assert.equal((await f.projection().learning()).today[0].state, 'open', 'his own reopen is not undone');
  } finally { await f.close(); }
});
