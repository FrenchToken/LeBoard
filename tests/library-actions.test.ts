import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { CatalogueFacts } from '../server/catalogue-facts';
import { createApi } from '../server/app';
import { librarySection } from '../src/lib/libraryDisplay';
import { ArtifactManifestSchema } from '../server/artifacts';
import { PagePublishSchema } from '../server/page-store';

const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'library-actions-')); mkdirSync(join(root, 'learning'));
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: '', stale: false }) as never;
  for (const [id, purpose] of [['decision', 'decide'], ['reference', 'explain']] as const) service.pages.publish({ id, title: `Synthetic ${id}`, html: '<html><body><h1>Synthetic page</h1></body></html>', project: 'master-board', purpose, origin: 'work', topics: [] }, { provider: 'import', sessionId: null, path: null });
  const app = createApi(service), facts = new CatalogueFacts(store.db);
  const post = (path: string, body: unknown, extra = {}) => app.request(`http://127.0.0.1:47831/api/catalogue/${path}`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  return { root, service, facts, store, post, close: () => { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('bulk Archive and Keep persist without changing versions, reading state, placement or page dates; Undo restores exact facts', async () => {
  const f = fixture();
  try {
    const keys = ['page:decision', 'page:reference'], before = readFileSync(join(f.root, 'pages/index.json'));
    const archived = await f.post('actions', { requestId: randomUUID(), keys, action: 'archive' }); assert.equal(archived.status, 200);
    const receipt = await archived.json(); assert.ok(receipt.entries.every((entry: any) => librarySection(entry, Date.now()) === 'archived'));
    const kept = await f.post('actions', { requestId: randomUUID(), keys, action: 'keep' }); assert.equal(kept.status, 200);
    const keptReceipt = await kept.json(); assert.ok(keptReceipt.entries.every((entry: any) => entry.kept && librarySection(entry, Date.now()) === 'archived'));
    assert.equal((await f.post('actions/undo', { undoId: keptReceipt.undoId })).status, 200);
    assert.equal((await f.post('actions/undo', { undoId: receipt.undoId })).status, 200);
    assert.ok(keys.every(key => f.facts.get(key) === null));
    const result = await (await f.post('actions', { requestId: randomUUID(), keys: ['page:decision'], action: 'keep' })).json();
    assert.equal(librarySection({ ...result.entries[0], at: '2020-01-01' }, Date.now()), 'active');
    assert.deepEqual(readFileSync(join(f.root, 'pages/index.json')), before);
  } finally { f.close(); }
});

test('legacy manual archives stay archived until explicit Restore; Undo preserves that original archive', async () => {
  const f = fixture();
  try {
    f.facts.merge('page:decision', { tier: 'quiet', source: 'owner' });
    const archived = await f.service.catalogue.entry('page:decision'); assert.equal(archived?.reason, 'fact');
    for (const leave of ['week', 'manual', 'answered'] as const) assert.equal(librarySection(archived!, Date.now(), leave), 'archived');
    const response = await f.post('actions', { requestId: randomUUID(), keys: ['page:decision'], action: 'restore' });
    const restored = await response.json(); assert.equal(librarySection(restored.entries[0], Date.now()), 'active');
    await f.post('actions/undo', { undoId: restored.undoId });
    assert.equal(librarySection((await f.service.catalogue.entry('page:decision'))!, Date.now()), 'archived');
  } finally { f.close(); }
});

test('batch permissions and validation reject private, missing, duplicate and observer requests atomically', async () => {
  const f = fixture();
  try {
    f.facts.merge('page:reference', { private: true, source: 'owner' });
    const input = { requestId: randomUUID(), keys: ['page:decision', 'page:reference'], action: 'archive' };
    assert.equal((await f.post('actions', input)).status, 403); assert.equal(f.facts.get('page:decision'), null);
    assert.equal((await f.post('actions', { ...input, keys: ['page:decision', 'page:missing'] })).status, 404);
    assert.equal((await f.post('actions', { ...input, keys: ['page:decision', 'page:decision'] })).status, 400);
    assert.equal((await f.post('actions', { ...input, keys: ['page:decision'] }, { cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await f.post('actions', { ...input, keys: ['page:decision'] }, { Origin: 'https://example.com' })).status, 403);
    assert.equal(f.facts.get('page:decision'), null);
  } finally { f.close(); }
});

test('action retries are idempotent; Undo refuses later edits and rolls back no part of a conflicting batch', async () => {
  const f = fixture();
  try {
    const input = { requestId: randomUUID(), keys: ['page:decision', 'page:reference'], action: 'archive' };
    const first = await (await f.post('actions', input)).json(); const original = f.facts.get('page:decision');
    assert.equal((await f.post('actions', input)).status, 200); assert.deepEqual(f.facts.get('page:decision'), original);
    assert.equal((await f.post('actions', { ...input, action: 'keep' })).status, 409);
    f.facts.merge('page:reference', { topics: ['sandbox'], source: 'owner' });
    assert.equal((await f.post('actions/undo', { undoId: first.undoId })).status, 409);
    assert.deepEqual(f.facts.get('page:decision'), original); assert.deepEqual(f.facts.get('page:reference')?.topics, ['sandbox']);
  } finally { f.close(); }
});

test('Asked/Pushed classification survives republishing; unknown legacy origin is never guessed from work/external placement', async () => {
  const f = fixture();
  try {
    assert.equal((await f.service.catalogue.entry('page:reference'))?.initiative, null);
    const response = await f.post('actions', { requestId: randomUUID(), keys: ['page:reference'], action: 'pushed' });
    const receipt = await response.json(); assert.equal(receipt.entries[0].initiative, 'pushed'); assert.equal(receipt.entries[0].origin, 'work');
    f.service.pages.publish({ id: 'reference', title: 'Synthetic revised reference', html: '<html>New synthetic version</html>', project: 'master-board', purpose: 'explain', origin: 'work', initiative: 'asked' }, { provider: 'import', sessionId: null, path: null });
    assert.equal(f.service.pages.get('reference').initiative, 'asked');
    assert.equal((await f.service.catalogue.entry('page:reference'))?.initiative, 'pushed');
    await f.post('actions/undo', { undoId: receipt.undoId });
    assert.equal((await f.service.catalogue.entry('page:reference'))?.initiative, 'asked');
    assert.equal(PagePublishSchema.parse({ title: 'Sample', html: 'Sample', project: 'master-board', purpose: 'explain', origin: 'work', initiative: 'pushed' }).initiative, 'pushed');
    assert.equal(ArtifactManifestSchema.parse({ schema: 'master-board.artifact/1', id: 'sample', title: 'Sample', kind: 'explanation', summary: '', creator: null, externalUrl: 'https://example.com', links: [], conceptIds: [], questions: [], initiative: 'asked' }).initiative, 'asked');
    f.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'sample-document', title: 'Synthetic external document', kind: 'explanation', summary: '', creator: null, externalUrl: 'https://example.com', links: [], conceptIds: [], questions: [], initiative: 'asked' }, f.root);
    assert.equal((await f.service.catalogue.entry('artifact:sample-document'))?.initiative, 'asked');
  } finally { f.close(); }
});

test('Undo receipts survive reopening SQLite and remain idempotent after undo', () => {
  const root = mkdtempSync(join(tmpdir(), 'library-receipt-')), path = join(root, 'facts.sqlite'), id = randomUUID();
  let db = new DatabaseSync(path);
  try {
    new CatalogueFacts(db).libraryAction(id, ['page:sample'], 'keep'); db.close(); db = new DatabaseSync(path);
    const facts = new CatalogueFacts(db); assert.equal(facts.get('page:sample')?.kept, true);
    facts.undoLibraryAction(id); facts.undoLibraryAction(id); assert.equal(facts.get('page:sample'), null);
    facts.libraryAction(id, ['page:sample'], 'keep'); assert.equal(facts.get('page:sample'), null);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
test('equal-value actions in the same millisecond still invalidate an older Undo', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-08T12:00:00Z') });
  const db = new DatabaseSync(':memory:'), facts = new CatalogueFacts(db), first = randomUUID(), second = randomUUID();
  try {
    facts.libraryAction(first, ['page:sample'], 'keep'); facts.libraryAction(second, ['page:sample'], 'keep');
    assert.throws(() => facts.undoLibraryAction(first), /LIBRARY_UNDO_CONFLICT/);
    facts.undoLibraryAction(second); facts.undoLibraryAction(first); assert.equal(facts.get('page:sample'), null);
  } finally { db.close(); }
});
test('a database failure rolls back every page and leaves no action receipt', () => {
  const db = new DatabaseSync(':memory:'), facts = new CatalogueFacts(db), id = randomUUID();
  try {
    db.exec("CREATE TRIGGER fail_second BEFORE INSERT ON catalogue_facts WHEN new.key='page:second' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
    assert.throws(() => facts.libraryAction(id, ['page:first', 'page:second'], 'archive'), /synthetic failure/);
    assert.equal(facts.get('page:first'), null); assert.throws(() => facts.libraryActionKeys(id), /LIBRARY_UNDO_NOT_FOUND/);
  } finally { db.close(); }
});
