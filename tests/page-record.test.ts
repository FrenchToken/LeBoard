import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PageRecords } from '../server/page-record';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { secondsToRate } from '../shared/page-record';
import type { ArtifactManifest } from '../shared/artifacts';
import './private-patterns';

test('open times and ratings stay with their version; optional details keep the original rating time', () => {
  const db = new DatabaseSync(':memory:');
  let time = '2026-11-01T10:00:00.000Z';
  const records = new PageRecords(db, () => time);
  const key = 'page:synthetic';
  try {
    records.opened({ key, version: '1' });
    time = '2026-11-01T10:00:03.000Z';
    const first = records.rate({ key, version: '1', value: 'understood' });
    assert.equal(first.line, null, 'a sentence is optional');
    assert.equal(first.evidence, 'provisional');
    assert.equal(secondsToRate(first), 3);
    time = '2026-11-01T10:02:00.000Z';
    records.opened({ key, version: '1' });
    const detail = records.rate({ key, version: '1', value: 'understood', line: '  The row remains saved.  ' });
    assert.equal(detail.ratedAt, first.ratedAt);
    assert.equal(detail.openedAt, first.openedAt, 'reopening does not rewrite the earlier rating');
    assert.equal(detail.line, 'The row remains saved.');
    time = '2026-11-01T10:03:00.000Z';
    const changed = records.rate({ key, version: '1', value: 'not-understood' });
    assert.equal(changed.openedAt, '2026-11-01T10:02:00.000Z');
    assert.equal(changed.ratedAt, time);
    assert.equal(changed.line, null, 'a changed choice does not inherit the earlier explanation');
    records.opened({ key, version: '2' });
    time = '2026-11-01T10:04:00.000Z';
    const second = records.rate({ key, version: '2', value: 'understood' });
    const record = records.record(key);
    assert.equal(record.opens.count, 3);
    assert.deepEqual(record.opens.versions.map(v => [v.version, v.count]), [['2', 1], ['1', 2]]);
    assert.deepEqual(record.ratings.map(r => r.version), ['2', '1']);
    assert.equal(record.events.filter(e => e.kind === 'rating').length, 3);
    const summary = records.summaries(() => '3').get(key)!;
    assert.equal(summary.current, false);
    assert.equal(summary.ratedAt, second.ratedAt);
    assert.equal('line' in summary, false);
    assert.equal('where' in summary, false);
    assert.equal(records.summaries(() => '2').get(key)?.current, true);
    assert.equal(secondsToRate({ openedAt: null, ratedAt: time }), null);
  } finally { db.close(); }
});

test('a passage and read choices persist; the record bounds its event history', () => {
  const db = new DatabaseSync(':memory:');
  const records = new PageRecords(db);
  const key = 'artifact:synthetic', version = 'revision-one';
  try {
    const where = { block: 'b-save', text: 'A row survives a restart.', selector: null };
    records.rate({ key, version, value: 'not-understood', where });
    assert.deepEqual(records.record(key).ratings[0].where, where);
    records.rate({ key, version, value: 'not-understood', where: null, line: '' });
    assert.equal(records.record(key).ratings[0].where, null);
    records.read({ key, version, read: true });
    assert.equal(records.record(key).read?.version, version);
    records.read({ key, version, read: false });
    assert.equal(records.record(key).read, null);
    for (let n = 0; n < 55; n++) records.opened({ key, version });
    assert.equal(records.record(key).events.length, 50);
    assert.equal(records.record(key).opens.count, 55);
    assert.throws(() => records.rate({ key, version, value: 'mastered' }));
    assert.throws(() => records.rate({ key, version, value: 'understood', evidence: 'verified' }));
    assert.throws(() => records.opened({ key: '../other', version }));
    assert.throws(() => records.rate({ key, version, value: 'not-understood', where: { selector: { exact: '' } } }));
  } finally { db.close(); }
});

test('comments survive reopening; a repeated request is safe before and after Send', () => {
  const root = mkdtempSync(join(tmpdir(), 'page-record-'));
  const path = join(root, 'records.sqlite');
  let db = new DatabaseSync(path);
  let records = new PageRecords(db);
  const input = { key: 'artifact:synthetic', version: 'v1', requestId: randomUUID(), text: 'Synthetic final comment.', send: false };
  try {
    const kept = records.addComment(input);
    assert.equal(records.addComment(input).id, kept.id);
    assert.throws(() => records.addComment({ ...input, text: 'Changed text' }), /REQUEST_CONFLICT/);
    assert.throws(() => records.addComment({ ...input, key: 'page:synthetic' }), /DOCUMENT_ONLY/);
    assert.throws(() => records.addComment({ ...input, text: '   ' }), /TEXT_REQUIRED/);
    assert.equal(records.sendLater(kept.id).send, true);
    assert.equal(records.addComment(input).send, true, 'a retry does not undo Send');
    assert.equal(records.undelivered().length, 1);
    records.setDelivery(kept.id, { to: 'claude:synthetic', state: 'queued', code: null });
    assert.equal(records.undelivered().length, 0);
    db.close();
    db = new DatabaseSync(path); records = new PageRecords(db);
    assert.equal(records.record(input.key).comments[0].delivery?.state, 'queued');
    assert.equal(records.record(input.key).comments[0].text, input.text);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a failed event write leaves no partial rating or comment', () => {
  const db = new DatabaseSync(':memory:');
  const records = new PageRecords(db);
  try {
    db.exec("CREATE TRIGGER reject_event BEFORE INSERT ON page_record_events BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    assert.throws(() => records.rate({ key: 'page:synthetic', version: '1', value: 'understood' }), /synthetic failure/);
    assert.equal(records.record('page:synthetic').ratings.length, 0);
    assert.throws(() => records.addComment({ key: 'artifact:synthetic', version: '1', requestId: randomUUID(), text: 'Synthetic.', send: false }), /synthetic failure/);
    assert.equal(records.record('artifact:synthetic').comments.length, 0);
  } finally { db.close(); }
});

function board() {
  const root = mkdtempSync(join(tmpdir(), 'page-record-api-'));
  mkdirSync(join(root, 'learning')); mkdirSync(join(root, 'bundle'));
  writeFileSync(join(root, 'bundle', 'index.html'), '<h1>Synthetic document</h1>');
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: {
    sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } },
  } }, store);
  service.github.forView = async () => ({ tickets: [], project: null, statuses: [], fetchedAt: null, stale: false }) as never;
  const source = { provider: 'cli' as const, sessionId: null, path: null };
  const page = service.pages.publish({ title: 'Synthetic page', html: '<p id="row">Synthetic row.</p>', project: 'master-board', purpose: 'explain', origin: 'work' }, source);
  const manifest: ArtifactManifest = { schema: 'master-board.artifact/1', id: 'synthetic-doc', title: 'Synthetic document', kind: 'explanation', summary: '', entry: 'index.html',
    creator: { provider: 'claude', nativeId: '11111111-1111-4111-8111-111111111111' }, links: [], conceptIds: [], questions: [] };
  const artifact = service.artifacts.register(manifest, join(root, 'bundle')).artifact;
  const app = createApi(service);
  const post = (path: string, input: unknown, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:47831/api/page-record${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local', ...headers }, body: JSON.stringify(input),
  });
  return { root, store, service, app, page, artifact, manifest, post, close() {
    service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop(); store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('routes validate versions, reject observer and foreign writes, and expose word-free catalogue summaries', async () => {
  const f = board();
  const key = `page:${f.page.id}`, version = String(f.page.version);
  try {
    assert.equal((await f.post('/opened', { key, version })).status, 200);
    assert.equal((await f.post('/opened', { key, version }, { cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await f.post('/opened', { key, version }, { origin: 'null' })).status, 403);
    assert.equal((await f.post('/opened', { key: 'page:missing', version })).status, 404);
    assert.equal((await f.post('/rating', { key, version: '999', value: 'understood' })).status, 404);
    assert.equal((await f.post('/rating', { key, version, value: 'understood', line: 'Synthetic explanation.' })).status, 200);
    assert.equal((await f.post('/read', { key, version, read: true })).status, 200);
    const response = await f.app.request(`http://127.0.0.1:47831/api/page-record?key=${encodeURIComponent(key)}`);
    assert.equal(response.status, 200);
    const record = await response.json();
    assert.equal(record.opens.count, 1);
    assert.equal(record.evidence, 'provisional');
    assert.equal(record.ratings[0].line, 'Synthetic explanation.');
    assert.equal(record.read.version, version);
    const privatePage = f.service.pages.publish({ title: 'Synthetic private entry', html: '<p>Synthetic.</p>', project: 'career', purpose: 'explain', origin: 'work' }, { provider: 'cli', sessionId: null, path: null });
    f.service.pageRecords.rate({ key: `page:${privatePage.id}`, version: '1', value: 'not-understood', line: 'Synthetic private line.' });
    const catalogue = await f.service.catalogue.read();
    const summary = catalogue.entries.find(entry => entry.key === key)!.rating!;
    assert.equal(summary.current, true); assert.equal('line' in summary, false);
    assert.equal(catalogue.entries.find(entry => entry.id === privatePage.id)!.rating, null);
    f.service.pages.publish({ id: f.page.id, title: 'Synthetic page', html: '<p>New version.</p>', project: 'master-board', purpose: 'explain', origin: 'work' }, { provider: 'cli', sessionId: null, path: null });
    assert.equal((await f.service.catalogue.read()).entries.find(entry => entry.key === key)!.rating!.current, false);
  } finally { f.close(); }
});

test('document sends use a stub delivery, join concurrent requests, and retain unknown delivery after restart', async () => {
  const f = board();
  const key = `artifact:${f.artifact.id}`, version = f.artifact.revision;
  let calls = 0;
  let release!: (value: { state: 'queued'; code: null }) => void;
  const delivered = new Promise<{ state: 'queued'; code: null }>(resolve => { release = resolve; });
  const target = f.service as unknown as { sendQuestionAnswer: (to: string, text: string, id: string, humanAt: string) => Promise<{ state: 'queued'; code: null }> };
  target.sendQuestionAnswer = async (to, text, _id, humanAt) => {
    calls++; assert.equal(to, 'claude:11111111-1111-4111-8111-111111111111'); assert.ok(text.includes(version));
    assert.ok(Date.parse(humanAt) > Date.now() - 30_000, 'Send uses the current action time, including for an old comment');
    return delivered;
  };
  try {
    assert.equal((await f.post('/comments', { key, version: 'f'.repeat(64), requestId: randomUUID(), text: 'Synthetic.', send: false })).status, 404);
    const input = { key, version, requestId: randomUUID(), text: 'Synthetic end comment.', send: false };
    const response = await f.post('/comments', input);
    assert.equal(response.status, 200);
    const kept = await response.json();
    f.store.db.prepare('UPDATE page_end_comments SET created_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', kept.id);
    assert.equal(calls, 0, 'Keep here does not dispatch');
    const first = f.service.sendEndComment(kept.id), second = f.service.sendEndComment(kept.id);
    // The privacy read comes first; wait for the one dispatch, then check that the second request joined it.
    for (let i = 0; i < 100 && calls === 0; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(calls, 1);
    release({ state: 'queued', code: null });
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a, b);
    await f.service.sendEndComment(kept.id);
    assert.equal(calls, 1, 'a later retry does not dispatch twice');
    const interrupted = f.service.pageRecords.addComment({ ...input, requestId: randomUUID(), send: true });
    f.service.resumeEndComments();
    assert.equal(f.service.pageRecords.getComment(interrupted.id).delivery?.state, 'uncertain');
    assert.equal(calls, 1, 'restart does not repeat a send with an unknown outcome');
    const ownerless = f.service.artifacts.register({ ...f.manifest, id: 'synthetic-ownerless', creator: null }, join(f.root, 'bundle')).artifact;
    const blocked = await f.service.addEndComment({ key: `artifact:${ownerless.id}`, version: ownerless.revision, requestId: randomUUID(), text: 'Synthetic.', send: true });
    assert.equal(blocked.delivery?.state, 'blocked');
    assert.equal(calls, 1);
    const words = "My synthetic zephyr stays zephyr.";
    const now = await f.service.addEndComment({ key, version, requestId: randomUUID(), text: words, send: true });
    assert.equal(now.delivery?.state, 'blocked'); assert.equal(now.delivery?.code, 'END_COMMENT_PRIVATE');
    const later = await f.service.addEndComment({ key, version, requestId: randomUUID(), text: words, send: false });
    assert.equal((await f.service.sendEndComment(later.id)).delivery?.code, 'END_COMMENT_PRIVATE');
    assert.equal(calls, 1, 'private words never reach the creator of a public document, now or later');
    // Re-filed as zephyr by another creator: a comment on the old public version goes to the new owner only, without the new title.
    const other = 'claude:22222222-2222-4222-8222-222222222222';
    const refiled = f.service.artifacts.register({ ...f.manifest, title: 'Synthetic private title', project: 'career', creator: { provider: 'claude', nativeId: other.slice(7) } }, join(f.root, 'bundle')).artifact;
    assert.notEqual(refiled.revision, version);
    const seen: { to: string; text: string }[] = [];
    target.sendQuestionAnswer = async (to, text) => { seen.push({ to, text }); return { state: 'queued', code: null }; };
    await f.service.addEndComment({ key, version, requestId: randomUUID(), text: words, send: true });
    assert.deepEqual(seen.map(s => s.to), [other], 'only the current owner of the re-filed document');
    assert.ok(!seen[0].text.includes('Synthetic private title'), 'the private title of the newer version is not sent');
  } finally { release({ state: 'queued', code: null }); f.close(); }
});
