import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEntries } from '../server/catalogue';
import { CatalogueNeeds } from '../server/catalogue-needs';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { DEFAULT_SORT, catalogueOpenUrl, needsFirst, needsGroup, needsOf, openQuestions, readingHead, sortRows, tableRows } from '../src/lib/catalogueList';
import type { CatalogueEntry, CataloguePriority, OpenCard } from '../shared/catalogue';
import type { InputRequest } from '../shared/attention';
import type { PagePublishReceipt } from '../shared/pages';

const at = '2026-11-06T10:00:00.000Z';
const question = (id = 'question-one'): OpenCard => ({ id, stakes: 'participation', title: 'Choose the next step.', step: 'choice', askedAt: at });
const priority = (rank: number, reason = 'Choose the order before the next step.'): CataloguePriority => ({
  rank, reason, at, by: { provider: 'claude', sessionId: 'synthetic-coach', role: 'coach' },
});
const entry = (id: string, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  private: over.space === 'private', lenses: over.space === 'learning' ? ['learning'] : over.space === 'other' || over.space === 'private' ? [] : ['work'], topics: [], domains: [], project: 'atlas', purpose: 'explain', origin: 'work', lead: null,
  key: `page:${id}`, id, store: 'page', title: id, summary: '', at, read: false, fresh: 'new', createdAt: at,
  opens: 0, lastOpenedAt: null, rating: null, url: `/artifacts/${id}`, hasVideo: false, ticket: null, subjectTicket: null,
  otherTicketRefs: [], pullRequests: [], creator: null, openCards: [], replacedBy: null, order: null, answered: 0,
  isLesson: false, opensInLearn: false, space: 'work', subject: { id: 'sample', title: 'Sample', ticketRef: null },
  tier: 'main', kind: 'explanation', reason: 'explanation', line: id, startHere: false, needs: null, priority: null, ...over,
});

test('an unresolved question outranks a newer page and Coach ranks stay inside their group', () => {
  const decision = entry('decision', { at: '2026-10-01T10:00:00Z', openCards: [question()], needs: 'decide', priority: priority(8) });
  const read = entry('newer', { needs: 'read', priority: priority(1) });
  const other = entry('other-question', { openCards: [question('other')], priority: priority(2) });
  const rows = sortRows([read, decision, other], DEFAULT_SORT, () => '');
  assert.deepEqual(rows.map(row => row.id), ['other-question', 'decision', 'newer']);
  assert.equal(needsOf(decision), 'decide');
  assert.equal(needsOf({ ...decision, read: true }), 'decide', 'opening a question does not answer it');
  assert.equal(needsOf({ ...decision, read: true, openCards: [], answered: 1 }), 'nothing');
  assert.equal(needsOf({ ...read, read: true }), 'nothing');
});

test('new entries precede updates and quiet material; ties use time then the store key', () => {
  const rows = [entry('reference', { needs: 'nothing' }), entry('wait', { fresh: null, read: true, tier: 'fold' }),
    entry('update', { fresh: 'updated' }), entry('z'), entry('a'), entry('older', { at: '2026-10-01T00:00:00Z' })];
  assert.deepEqual([...rows].sort(needsFirst).map(row => row.id), ['a', 'z', 'older', 'update', 'wait', 'reference']);
  assert.equal(needsGroup(rows[0]), 5, 'an unread reference stays reference');
  assert.deepEqual(rows.map(row => row.id), ['reference', 'wait', 'update', 'z', 'a', 'older'], 'sorts do not mutate source data');
});

test('Today uses the same ranking, takes at most three, and never lists private or reference entries', () => {
  const rows = [entry('reference', { needs: 'nothing' }), entry('private', { space: 'private', openCards: [question()] }),
    entry('c', { needs: 'read', priority: priority(3) }), entry('b', { needs: 'read', priority: priority(2) }),
    entry('a', { needs: 'read', priority: priority(1) }), entry('decision', { needs: 'decide', openCards: [question()] })];
  assert.deepEqual(readingHead(rows).map(row => row.id), ['decision', 'a', 'b']);
  assert.deepEqual(readingHead(rows).map(row => row.key), [...rows].filter(row => row.space !== 'private' && needsGroup(row) < 4).sort(needsFirst).slice(0, 3).map(row => row.key));
});

test('question counts and addresses use canonical records, not repeated page links', () => {
  const row = entry('example', { openCards: [question(), question()] });
  assert.equal(openQuestions(row).length, 1);
  assert.equal(catalogueOpenUrl(row), '/artifacts/example#choice');
  assert.equal(catalogueOpenUrl(entry('document', { store: 'artifact', url: '/bibliotheque/document?read=1', openCards: [question()] })), '/bibliotheque/document?read=1&question=question-one#choice');
  assert.equal(catalogueOpenUrl(entry('example', { openCards: [{ ...question(), step: null }] })), '/artifacts/example#q-question-one');
});

test('Updated and Created include all 134 public catalogue entries, including paths, lessons and old pages', () => {
  const pages = Array.from({ length: 49 }, (_, i) => entry(`page-${i}`, { tier: i === 0 ? 'quiet' : 'main' }));
  const documents = Array.from({ length: 82 }, (_, i) => entry(`doc-${i}`, { store: 'artifact', key: `artifact:doc-${i}`, isLesson: i === 0 }));
  const courses = Array.from({ length: 3 }, (_, i) => entry(`course-${i}`, { store: 'course', key: `course:course-${i}`, at: '', createdAt: '' }));
  const all = tableRows([...pages, ...documents, ...courses, entry('private', { space: 'private' })], 'latest', false, true);
  for (const key of ['updated', 'created'] as const) {
    const rows = sortRows(all, { key, dir: 'desc' }, () => '');
    assert.equal(rows.length, 134);
    assert.equal(new Set(rows.map(row => row.key)).size, 134);
    assert.equal(rows.some(row => row.space === 'private'), false);
  }
});

test('the shared publication budget survives reopening, defers only the action, and resets on the Paris day', () => {
  const db = new DatabaseSync(':memory:');
  try {
    let store = new CatalogueNeeds(db);
    const now = new Date('2026-11-06T22:30:00Z');
    for (const key of ['page:first', 'page:second', 'page:third']) assert.equal(store.admit(key, 'read', null, now).status, 'accepted');
    store = new CatalogueNeeds(db);
    const deferred = store.admit('page:fourth', 'decide', null, now);
    assert.deepEqual([deferred.status, deferred.requested, deferred.needs, deferred.day], ['deferred', 'decide', 'nothing', '2026-11-06']);
    assert.match(deferred.message, /Published as reference/);
    assert.equal(store.admit('page:first', 'answer', 'read', now).status, 'accepted', 'updates do not spend another slot');
    assert.equal(store.admit('page:first', 'read', 'nothing', now).status, 'accepted', 'an idempotent retry spends no slot');
    assert.equal(store.admit('page:reference', 'nothing', null, now).status, 'accepted');
    assert.equal(store.admit('page:fourth', 'decide', 'nothing', new Date('2026-11-06T23:05:00Z')).status, 'accepted', 'Paris midnight, not UTC midnight');
    assert.equal(store.admit('page:after', 'read', null, new Date('2026-11-06T23:05:00Z')).day, '2026-11-07');
  } finally { db.close(); }
});

test('an unreadable Coach rank falls back to the deterministic order', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = new CatalogueNeeds(db);
    store.rank({ key: 'page:good', rank: 1, reason: 'Read this first.' }, { provider: 'claude', sessionId: 'synthetic-coach', role: 'coach' });
    db.prepare('INSERT INTO catalogue_priorities VALUES (?,?)').run('page:bad', '{broken');
    db.prepare('INSERT INTO catalogue_priorities VALUES (?,?)').run('page:incomplete', JSON.stringify({ rank: 0 }));
    assert.deepEqual([...store.priorities().keys()], ['page:good']);
  } finally { db.close(); }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'catalogue-needs-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false,
    config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: at, stale: false }) as never;
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  const source = { provider: 'claude', sessionId: 'synthetic-coach', path: null };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:47831${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const publish = (id: string, extra: Record<string, unknown> = {}, publisher = source) => post('/artifact-api/publish', { source: publisher,
    input: { id, title: `Sample ${id}`, html: '<html><body><h1>Sample page</h1></body></html>', project: 'master-board', purpose: 'explain', origin: 'work', reason: 'asked', ...extra } });
  return { service, store, app, post, publish, source, close() {
    service.workDelivery.stop(); service.inputDelivery.stop(); service.channel.stop(); store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('publish accepts needs, preserves it on update, shares the limit across agents, and keeps the fourth page readable', async () => {
  const f = fixture();
  try {
    for (const [id, needs] of [['one', 'read'], ['two', 'answer'], ['three', 'decide']] as const) {
      const response = await f.publish(id, { needs }, { ...f.source, sessionId: `synthetic-author-${id}` });
      assert.equal(response.status, 200);
      assert.equal((await response.json() as PagePublishReceipt).attention?.status, 'accepted');
    }
    const fourth = await f.publish('four', { needs: 'read' });
    assert.equal(fourth.status, 200);
    assert.equal((await fourth.json() as PagePublishReceipt).attention?.status, 'deferred');
    assert.equal(f.service.catalogueFacts.get('page:four')?.needs, 'nothing');
    assert.match(f.service.pages.html('four', 1).toString(), /Sample page/);
    assert.equal(f.service.pages.list().length, 4, 'nothing hidden or deleted by the budget');
    await f.publish('one', { html: '<html><body>Updated sample</body></html>' });
    assert.equal(f.service.catalogueFacts.get('page:one')?.needs, 'read');
    assert.equal(f.service.pages.get('one').versionCount, 2);
    assert.equal((await f.publish('invalid', { needs: 'urgent' })).status, 400);
    assert.equal(f.service.pages.list().length, 4, 'invalid needs writes no page');
    const row = await f.service.catalogue.entry('page:one');
    assert.equal(row?.needs, 'read');
    assert.equal(row?.tier, 'main', 'needs is independent of filing');
    assert.equal(row?.read, false, 'needs does not invent reading evidence');
    await f.publish('default-reference');
    assert.equal(f.service.catalogueFacts.get('page:default-reference')?.needs, 'nothing', 'omitting needs cannot bypass the daily budget');
  } finally { f.close(); }
});

test('a page published by a Gemini caller keeps needs, answers and replaces, and its lead (#596)', async () => {
  const f = fixture();
  try {
    const gemini = { provider: 'gemini', sessionId: 'synthetic-gemini-coach', path: null };
    assert.equal((await f.publish('old-page')).status, 200);
    const response = await f.publish('gemini-page', { needs: 'read', answers: 'Does a Gemini page keep its fields?', replaces: 'old-page' }, gemini);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json() as PagePublishReceipt).attention?.status, 'accepted');
    assert.equal(f.service.catalogueFacts.get('page:gemini-page')?.needs, 'read');
    assert.equal(f.service.catalogueFacts.get('page:gemini-page')?.answers, 'Does a Gemini page keep its fields?');
    assert.equal(f.service.catalogueFacts.get('page:old-page')?.replacedBy, 'page:gemini-page', 'replaces is recorded');
  } finally { f.close(); }
});

test('the API stores an attributed Coach rank without changing page dates, and refuses other writers', async () => {
  const f = fixture();
  try {
    await f.publish('one', { needs: 'read' });
    const before = f.service.pages.get('one');
    f.service.personalAgents.roleOf = id => id === f.source.sessionId ? 'coach' : id === 'synthetic-tutor' ? 'tutor' : null;
    const source = { provider: 'claude', sessionId: f.source.sessionId };
    const input = { key: 'page:one', rank: 2, reason: 'Read this before choosing the next step.' };
    // Only a running Board turn's own credential ranks. Stub two live turns: the Coach's and the Tutor's.
    const coachRun = 'c'.repeat(64), tutorRun = 'd'.repeat(64);
    const managed = f.service.managedInput as unknown as { knows(t: string): boolean; ownerOf(t: string): string };
    const knows = managed.knows.bind(managed);
    managed.knows = t => t === coachRun || t === tutorRun || knows(t);
    managed.ownerOf = t => { if (t === coachRun) return f.source.sessionId!; if (t === tutorRun) return 'synthetic-tutor'; throw Error('MANAGED_RUN_EXPIRED'); };
    const asCoach = { authorization: `Bearer ${coachRun}` };
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input })).status, 403, 'the shared credential cannot rank, even when it names the Coach');
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input }, { authorization: `Bearer ${tutorRun}` })).status, 403, 'the Tutor turn cannot claim the Coach id');
    assert.equal(f.service.catalogueNeeds.priorities().has(input.key), false, 'refused calls change no rank');
    const response = await f.post('/artifact-api/catalogue/rank', { source, input }, asCoach);
    assert.equal(response.status, 200);
    const { priority } = await response.json() as { priority: CataloguePriority };
    assert.deepEqual(priority.by, { ...source, role: 'coach' });
    assert.equal((await f.service.catalogue.entry(input.key))?.priority?.reason, input.reason);
    assert.deepEqual(f.service.pages.get('one'), before, 'no page version, read mark or timestamp changes');
    assert.deepEqual(new CatalogueNeeds(f.store.db).priorities().get(input.key), priority, 'rank persists across store instances');
    for (const other of [{ provider: 'cli', sessionId: null }, { provider: 'codex', sessionId: source.sessionId },
      { provider: 'claude', sessionId: 'synthetic-tutor' }, { provider: 'claude', sessionId: 'other' }]) {
      assert.equal((await f.post('/artifact-api/catalogue/rank', { source: other, input }, asCoach)).status, 403);
    }
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input }, { authorization: '' })).status, 403);
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input }, { origin: 'https://example.invalid' })).status, 403);
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input }, { cookie: 'mb_observer=1' })).status, 403);
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input: { ...input, reason: 'two\nlines' } }, asCoach)).status, 400);
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input: { ...input, rank: 0 } }, asCoach)).status, 400);
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input: { ...input, key: 'page:missing' } }, asCoach)).status, 404);
    await f.publish('private', { project: 'career' });
    assert.equal((await f.post('/artifact-api/catalogue/rank', { source, input: { ...input, key: 'page:private' } }, asCoach)).status, 403);
    assert.equal(f.service.catalogueNeeds.priorities().has('page:private'), false);
  } finally { f.close(); }
});

test('catalogue question counts change when the canonical request is answered or closed', async () => {
  const f = fixture();
  try {
    await f.publish('one', { needs: 'answer' });
    const owner = { sessionId: 'claude:synthetic-author', parent: randomUUID(), toolUseId: 'synthetic-tool', attribution: 'confirmed-transcript' } as never;
    const asked = f.service.attention.ask(owner, { requestId: randomUUID(), question: 'See /artifacts/one#choice and /artifacts/one#choice.' } as never);
    const row = (await f.service.catalogue.entry('page:one'))!;
    assert.deepEqual(row.openCards.map(card => card.id), [asked.id]);
    assert.equal(catalogueOpenUrl(row), '/artifacts/one#choice');
    const pages = f.service.pages.list();
    const base = { pages, artifacts: [], paths: [], tickets: [], facts: f.service.catalogueFacts.list() };
    assert.equal(buildEntries({ ...base, requests: [asked, asked] })[0].openCards.length, 1);
    const answered = { ...asked, revision: asked.revision + 1, answer: { text: 'Use the first order.', savedAt: at, choice: null } } as unknown as InputRequest;
    const after = buildEntries({ ...base, requests: [asked, answered] })[0];
    assert.equal(after.openCards.length, 0);
    assert.equal(after.answered, 1);
    assert.equal(needsOf(after), 'nothing');
    f.service.attention.close(asked.id, asked.revision, asked.contentHash, 'source-cancelled');
    assert.equal((await f.service.catalogue.entry('page:one'))?.openCards.length, 0);
  } finally { f.close(); }
});

test('only the Coach turn can change matrix values on cards and pages; author updates keep them', async () => {
  const f = fixture();
  try {
    await f.publish('matrix', { importance: 'important', learning: 'high' });
    const caller = { sessionId: 'claude:sample-builder', parent: 'sample-builder', toolUseId: 'sample-call', attribution: 'connection' as const };
    const document = { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Sample setting', ask: 'Describe the sample setting.', accepts: { text: true } };
    const card = f.service.attention.ask(caller, { requestId: randomUUID(), document });
    f.service.personalAgents.roleOf = id => id === f.source.sessionId ? 'coach' : null;
    const coachToken = 'c'.repeat(64), tutorToken = 'd'.repeat(64);
    const managed = f.service.managedInput, knows = managed.knows.bind(managed);
    managed.knows = token => token === coachToken || token === tutorToken || knows(token);
    managed.ownerOf = token => { if (token === coachToken) return f.source.sessionId; if (token === tutorToken) return 'sample-tutor'; throw Error('EXPIRED'); };
    for (const key of [card.id, 'page:matrix']) {
      const input = { key, rank: 3, reason: 'Study the sample later.', importance: 'not-important', learning: 'low' };
      const body = { source: { provider: 'claude', sessionId: f.source.sessionId }, input };
      assert.equal((await f.post('/artifact-api/catalogue/rank', body)).status, 403);
      assert.equal((await f.post('/artifact-api/catalogue/rank', body, { authorization: `Bearer ${tutorToken}` })).status, 403);
      assert.equal((await f.post('/artifact-api/catalogue/rank', body, { authorization: `Bearer ${coachToken}` })).status, 200);
      assert.equal((await f.post('/artifact-api/catalogue/rank', { ...body, input: { ...input, learning: 'medium' } }, { authorization: `Bearer ${coachToken}` })).status, 400);
    }
    const hash = f.service.attention.get(card.id).contentHash;
    assert.equal(hash, card.contentHash);
    const revised = f.service.attention.revise(card.id, caller, 1, { ...document, importance: 'important', learning: 'high' });
    assert.deepEqual([revised.importance, revised.learning], ['not-important', 'low']);
    await f.publish('matrix', { importance: 'important', learning: 'high' });
    const page = await f.service.catalogue.entry('page:matrix');
    assert.deepEqual([page?.importance, page?.learning], ['not-important', 'low']);
  } finally { f.close(); }
});
