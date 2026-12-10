import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { CalendarService, projectRoutines, type RoutineRunRecord } from '../server/calendar';
import { demoLearning } from '../server/personal';
import {
  NightBlockError, NightBlockRoutine, NightBlockStore, hasStubBlock, nightArtifacts, nightObservations, nightRecords, nightSlot, notice, readIngestMeta, sourceSummary,
} from '../server/night-block';
import { parisDay } from '../server/calendar-validation';
import { calendarOutcome } from '../server/workflow-details';
import type { CatalogueEntry } from '../shared/catalogue';
import { ANSWER_LIMITS } from '../shared/answer-limits';
import type { NightBlockEventPayload, NightBlockItemInput } from '../shared/night-block';
import './fixtures/private-routines';

/* Synthetic data only: no real page, conversation or private subject. */

const entry = (id: string, over: Partial<CatalogueEntry> = {}): CatalogueEntry => ({
  private: false, lenses: ['learning'], topics: [], domains: [], project: null, purpose: 'explain', origin: 'external', lead: null,
  key: `page:${id}`, id, store: 'page', title: `Synthetic ${id}`, summary: '', at: '2026-11-07T10:00:00.000Z', read: false, fresh: 'new', createdAt: '2026-11-07T10:00:00.000Z',
  opens: 0, lastOpenedAt: null, rating: null, url: `/artifacts/${id}`, hasVideo: false, ticket: null, subjectTicket: null,
  otherTicketRefs: [], pullRequests: [], creator: null, openCards: [], replacedBy: null, order: null, answered: 0,
  isLesson: false, opensInLearn: false, space: 'learning', subject: { id: 'concepts', title: 'Concepts', ticketRef: null },
  tier: 'main', kind: 'explanation', reason: 'explanation', line: id, startHere: false, needs: null, priority: null, ...over,
});

const item = (id: string, over: Partial<NightBlockItemInput> = {}): NightBlockItemInput => ({
  id, ask: `Synthetic question ${id}?`, format: 'choice', key: 'b', notion: 'kv-cache', source: 'artifact:kv-cache', concept: 'kv-cache', ref: '/artifacts/kv-cache',
  options: [{ id: 'a', text: 'Option A' }, { id: 'b', text: 'Option B' }], minutes: 2, explanation: 'Synthetic explanation.', ...over,
});

function fixture(start = '2026-11-07T21:00:00.000Z') {
  const root = mkdtempSync(join(tmpdir(), 'night-block-'));
  const db = new BoardStore(join(root, 'board.sqlite'));
  let at = Date.parse(start);
  const now = () => at;
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: join(root, 'learning', 'tutor') }],
    async input => ({ nativeId: input.nativeId, text: 'Synthetic receipt.', cost: 0 }), { enabled: true, autoPump: false, now });
  const store = new NightBlockStore(db.db, now);
  const events = (type?: string) => (db.db.prepare('SELECT type,source,dedupe_key,state,payload FROM personal_agent_events WHERE role=? ORDER BY rowid').all('tutor') as { type: string; source: string; dedupe_key: string; state: string; payload: string }[])
    .filter(row => !type || row.type === type).map(row => ({ ...row, payload: JSON.parse(row.payload).payload }));
  return { root, db, agents, store, events, now, set: (value: string) => { at = Date.parse(value); }, advance: (ms: number) => { at += ms; },
    async close() { await agents.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('the slot reviews its own evening, and a morning slot reviews the day before', () => {
  assert.deepEqual(nightSlot('23:00', Date.parse('2026-11-07T22:00:30Z')), { scheduledAt: '2026-11-07T22:00:00.000Z', day: '2026-11-07' });
  assert.deepEqual(nightSlot('23:00', Date.parse('2026-11-07T21:59:00Z')), { scheduledAt: '2026-11-06T22:00:00.000Z', day: '2026-11-06' });
  assert.deepEqual(nightSlot('08:00', Date.parse('2026-11-08T07:10:00Z')), { scheduledAt: '2026-11-08T07:00:00.000Z', day: '2026-11-07' });
  assert.equal(nightSlot('25:00', Date.now()), null);
});

test('at the scheduled time the Board queues exactly one night-block event with the day\'s artifacts; work notes are left out', async () => {
  const f = fixture('2026-11-07T21:59:00.000Z');
  try {
    const entries = [
      entry('kv-cache', { createdAt: '2026-11-07T09:00:00.000Z' }),
      entry('work-notes-2026-11-07', { store: 'artifact', key: 'artifact:work-notes-2026-11-07', title: 'Work notes 7 Nov', reason: 'work-notes', origin: 'work', createdAt: '2026-11-07T11:00:00.000Z' }),
      entry('dated-notes', { title: 'Work notes, evening', reason: 'work-notes', origin: 'work', createdAt: '2026-11-07T12:00:00.000Z' }),
      entry('source-stub', { store: 'artifact', key: 'artifact:source-stub', kind: 'resource', reason: 'external', createdAt: '2026-11-07T13:00:00.000Z' }),
      entry('source-summarised', { store: 'artifact', key: 'artifact:source-summarised', kind: 'resource', reason: 'external', createdAt: '2026-11-07T14:00:00.000Z' }),
      entry('course-lesson', { kind: 'course', reason: 'course', createdAt: '2026-11-07T15:00:00.000Z' }),
      entry('private-page', { private: true, space: 'private', createdAt: '2026-11-07T16:00:00.000Z' }),
      entry('a-status', { kind: 'record', reason: 'status', createdAt: '2026-11-07T16:30:00.000Z' }),
      entry('yesterday', { createdAt: '2026-11-06T10:00:00.000Z' }),
      entry('replaced', { replacedBy: 'page:kv-cache', createdAt: '2026-11-07T17:00:00.000Z' }),
    ];
    const states: Record<string, { hasTutorSummary: boolean }> = { 'source-stub': { hasTutorSummary: false }, 'source-summarised': { hasTutorSummary: true } };
    let inputsRead = 0, notified = 0;
    const routine = new NightBlockRoutine(f.store, { enabled: () => true, now: f.now, notify: () => { notified++; },
      inputs: async day => { inputsRead++; return { artifacts: nightArtifacts(entries, day, id => states[id] ?? null), records: [], observations: [], unavailable: [] }; } });
    assert.equal(await routine.tick(), null, 'nothing before 23:00');
    assert.equal(f.events('night-block').length, 0);
    f.set('2026-11-07T22:00:30.000Z');
    const run = await routine.tick();
    assert.equal(run?.outcome, 'running');
    await Promise.all([routine.tick(), routine.tick()]);
    f.advance(60_000); await routine.tick();
    const queued = f.events('night-block');
    assert.equal(queued.length, 1, 'exactly one event, whatever the number of ticks');
    assert.equal(inputsRead, 1); assert.equal(notified, 1);
    assert.equal(queued[0].source, 'night-block'); assert.equal(queued[0].dedupe_key, 'night-block:2026-11-07');
    const payload = queued[0].payload as NightBlockEventPayload;
    assert.equal(payload.day, '2026-11-07');
    assert.deepEqual(payload.artifacts.map(a => [a.id, a.kind, a.hasTutorSummary]), [
      ['kv-cache', 'explanation', true], ['source-stub', 'source', false], ['source-summarised', 'source', true], ['course-lesson', 'course', true]]);
    assert.ok(!JSON.stringify(payload).includes('work-notes'), 'work notes never reach the Tutor as quiz material');
    assert.ok(!JSON.stringify(payload).includes('private-page'));
    assert.deepEqual(payload.cap, { items: 5, minutes: 15, firstWeek: true });
    assert.match(payload.instruction, /board_night_block/);
    assert.deepEqual(Object.keys(payload).sort(), ['artifacts', 'cap', 'day', 'instruction', 'observations', 'omitted', 'records', 'unavailable']);
    for (const a of payload.artifacts) assert.deepEqual(Object.keys(a).sort(), ['addedAt', 'hasTutorSummary', 'id', 'kind', 'origin', 'title', 'url']);
  } finally { await f.close(); }
});

test('a night the Mac slept through runs on wake within six hours, and not after', async () => {
  const f = fixture('2026-11-08T03:30:00.000Z');
  try {
    const routine = new NightBlockRoutine(f.store, { enabled: () => true, now: f.now, inputs: async () => ({ artifacts: [], records: [], observations: [], unavailable: [] }) });
    assert.equal((await routine.tick())?.day, '2026-11-07', 'woke at 04:30 Paris: the 23:00 night still runs');
    const g = fixture('2026-11-08T05:30:00.000Z');
    try {
      const late = new NightBlockRoutine(g.store, { enabled: () => true, now: g.now, inputs: async () => ({ artifacts: [], records: [], observations: [], unavailable: [] }) });
      assert.equal(await late.tick(), null);
      assert.equal(g.events('night-block').length, 0);
    } finally { await g.close(); }
    assert.equal(f.store.claimRun('2026-11-07', '2026-11-07T22:00:00.000Z'), false, 'a queued night is never claimed again');
    assert.equal(f.store.claimRun('2026-11-01', '2026-11-01T22:00:00.000Z'), true);
    assert.equal(f.store.claimRun('2026-11-01', '2026-11-01T22:00:00.000Z'), false, 'a fresh claim holds');
    f.advance(6 * 60_000);
    assert.equal(f.store.claimRun('2026-11-01', '2026-11-01T22:00:00.000Z'), true, 'a claim that never queued is taken again after five minutes');
    const off = new NightBlockRoutine(f.store, { enabled: () => false, now: f.now, inputs: async () => { throw Error('never read'); } });
    assert.equal(await off.tick(), null);
    assert.equal(off.schedule(), null);
    assert.deepEqual(routine.schedule(), { id: 'night-block', title: 'Tutor night block', activeSince: f.store.calendarSince(), rules: ['FREQ=DAILY;BYHOUR=23;BYMINUTE=0'] });
  } finally { await f.close(); }
});

test('a night whose event cannot reach the Tutor is recorded as failed and Today says so', async () => {
  const root = mkdtempSync(join(tmpdir(), 'night-block-no-tutor-'));
  const db = new BoardStore(join(root, 'board.sqlite'));
  try {
    let at = Date.parse('2026-11-07T22:01:00.000Z');
    const store = new NightBlockStore(db.db, () => at);
    const routine = new NightBlockRoutine(store, { enabled: () => true, now: () => at, inputs: async () => ({ artifacts: [], records: [], observations: [], unavailable: [] }) });
    db.db.exec('CREATE TABLE IF NOT EXISTS personal_agents(role TEXT PRIMARY KEY,native_id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL)');
    const run = await routine.tick();
    assert.equal(run?.outcome, 'failed'); assert.ok(run?.cause);
    at += 60_000;
    const today = store.today();
    assert.equal(today.block, null);
    assert.equal(today.notice, 'Tonight\'s review could not be sent to the Tutor.');
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a failure of an earlier evening is not tonight: Today gets earlier=true and tonight\'s pending 23:00 run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'night-block-earlier-'));
  const db = new BoardStore(join(root, 'board.sqlite'));
  try {
    // The live case of 15/11: the 14th's run failed with NIGHT_BLOCK_NOT_WRITTEN; it is now 20:45 on the 15th.
    let at = Date.parse('2026-11-14T22:01:00.000Z');
    const store = new NightBlockStore(db.db, () => at), routine = new NightBlockRoutine(store, { enabled: () => true, now: () => at, inputs: async () => ({ artifacts: [], records: [], observations: [], unavailable: [] }) });
    assert.equal(store.claimRun('2026-11-14', '2026-11-14T22:00:00.000Z'), true);
    db.db.exec("CREATE TABLE IF NOT EXISTS personal_agent_events(id TEXT PRIMARY KEY,state TEXT,run_id TEXT);CREATE TABLE IF NOT EXISTS personal_agent_runs(id TEXT PRIMARY KEY,status TEXT);INSERT INTO personal_agent_events VALUES('night-event','queued',NULL)");
    store.recordQueued('2026-11-14', 'night-event', []);
    at = Date.parse('2026-11-15T19:45:00.000Z');
    const today = store.today(routine.upcoming());
    assert.equal(today.run?.day, '2026-11-14'); assert.equal(today.run?.outcome, 'failed'); assert.equal(today.run?.cause, 'NIGHT_BLOCK_NOT_WRITTEN');
    assert.equal(today.earlier, true);
    assert.deepEqual(today.next, { scheduledAt: '2026-11-15T22:00:00.000Z' }, 'tonight at 23:00 Paris');
    // The same evening: the run is not earlier, and tonight is no longer pending once it is claimed.
    at = Date.parse('2026-11-15T22:01:00.000Z');
    assert.equal(store.claimRun('2026-11-15', '2026-11-15T22:00:00.000Z'), true);
    const later = store.today(routine.upcoming());
    assert.equal(later.run?.day, '2026-11-15'); assert.equal(later.earlier, false); assert.equal(later.next, null);
    // Off: no next run is announced.
    assert.equal(new NightBlockRoutine(store, { enabled: () => false, now: () => at, inputs: async () => { throw Error('never read'); } }).upcoming(), null);
    assert.equal(store.today().next, null);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the source summary state reads the ingest record first, then the page\'s own stub block', () => {
  const root = mkdtempSync(join(tmpdir(), 'night-ingest-'));
  try {
    const put = (name: string, meta: unknown) => { mkdirSync(join(root, 'knowledge/sources', name), { recursive: true }); writeFileSync(join(root, 'knowledge/sources', name, 'meta.json'), JSON.stringify(meta)); };
    put('stub', { page_artifact: 'source-stub', page_written_by: 'ingest', page_revision: 'a'.repeat(64) });
    put('agent', { page_artifact: 'source-agent', page_written_by: 'agent', page_revision: 'b'.repeat(64) });
    writeFileSync(join(root, 'knowledge/sources/broken.json'), '{');
    const meta = readIngestMeta(root);
    assert.deepEqual(meta.get('source-stub'), { writtenBy: 'ingest', revision: 'a'.repeat(64) });
    const stubDoc = { blocks: [{ type: 'text', id: 'facts' }, { type: 'text', id: 'waiting' }] }, summaryDoc = { blocks: [{ type: 'text', id: 'summary' }] };
    assert.equal(hasStubBlock(stubDoc), true); assert.equal(hasStubBlock(summaryDoc), false); assert.equal(hasStubBlock(null), false);
    assert.equal(sourceSummary({ currentRevision: 'a'.repeat(64), ingest: meta.get('source-stub')!, tutorWrote: false, stubBlock: false }), false, 'the ingest record names this revision as its stub');
    assert.equal(sourceSummary({ currentRevision: 'c'.repeat(64), ingest: meta.get('source-stub')!, tutorWrote: false, stubBlock: false }), true, 'a later revision replaced the stub');
    assert.equal(sourceSummary({ currentRevision: 'c'.repeat(64), ingest: null, tutorWrote: false, stubBlock: true }), false, 'no record: the page still holds the stub block');
    assert.equal(sourceSummary({ currentRevision: 'a'.repeat(64), ingest: meta.get('source-stub')!, tutorWrote: true, stubBlock: true }), true, 'a Tutor run registered this revision');
    assert.equal(sourceSummary({ currentRevision: 'b'.repeat(64), ingest: meta.get('source-agent')!, tutorWrote: false, stubBlock: false }), true);
    assert.equal(readIngestMeta(join(root, 'missing')).size, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('records are the day\'s Board-verified evidence; observations are the general mechanisms of visible batches', async () => {
  const f = fixture('2026-11-07T12:00:00.000Z');
  try {
    f.agents.enqueue('tutor', { type: 'evidence', source: 'page-practice', key: 'page-a@1:fig:q1', payload: { pageId: 'page-a', figure: 'fig', question: 'Synthetic prediction?', correct: true, hints: 0, revealed: false } });
    f.agents.enqueue('tutor', { type: 'evidence', source: 'learning-journal', key: 'journal-1', payload: { evidenceId: 'journal-1' } });
    f.set('2026-11-08T12:00:00.000Z');
    f.agents.enqueue('tutor', { type: 'evidence', source: 'page-practice', key: 'page-a@1:fig:q2', payload: { pageId: 'page-a', figure: 'fig', question: 'Next day', correct: false, hints: 1, revealed: true } });
    const records = nightRecords(f.db.db, '2026-11-07');
    assert.equal(records.length, 1, 'agent-written journal evidence and other days stay out');
    assert.equal(records[0].source, 'page-practice'); assert.equal(records[0].summary.correct, true);
    f.db.db.exec('CREATE TABLE IF NOT EXISTS personal_reader_batches(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL)');
    const batch = (id: string, observedAt: string, observations: unknown[]) => f.db.db.prepare('INSERT INTO personal_reader_batches VALUES(?,?,?,?)').run(id, 'x', 'delivered', JSON.stringify({ observations, observedAt }));
    batch('batch-1', '2026-11-07T10:00:00.000Z', [
      { id: 'o1', nature: 'explanation', scope: 'general-mechanism', text: 'A KV cache keeps keys and values of earlier tokens.' },
      { id: 'o2', nature: 'explanation', scope: 'our-code', text: 'Our worker claims jobs with SKIP LOCKED.' },
      { id: 'o3', nature: 'difficulty', text: 'No scope: an older observation.' }]);
    batch('batch-2', '2026-11-07T11:00:00.000Z', [{ id: 'o4', nature: 'explanation', scope: 'general-mechanism', text: 'A plixmo appointment note.' }]);
    batch('batch-3', '2026-11-06T11:00:00.000Z', [{ id: 'o5', nature: 'explanation', scope: 'general-mechanism', text: 'Another day.' }]);
    assert.deepEqual(nightObservations(f.db.db, '2026-11-07').map(o => o.id), ['o1']);
  } finally { await f.close(); }
});

test('a block with 7 items, too many minutes or a missing key is refused; the first week allows 5', async () => {
  const f = fixture('2026-11-07T22:30:00.000Z');
  const tutor = { provider: 'claude' as const, sessionId: randomUUID() };
  const write = (items: unknown[], day = '2026-11-07', requestId = randomUUID()) => f.store.write({ requestId, day, items }, tutor);
  const refused = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof NightBlockError && e.code === code, code);
  try {
    refused(() => write(Array.from({ length: 7 }, (_, i) => item(`q${i}`))), 'NIGHT_BLOCK_TOO_MANY_ITEMS');
    refused(() => write(Array.from({ length: 6 }, (_, i) => item(`q${i}`))), 'NIGHT_BLOCK_TOO_MANY_ITEMS');
    refused(() => write([item('q1', { key: '' })]), 'NIGHT_BLOCK_KEY_REQUIRED');
    const { key: _key, ...keyless } = item('q1');
    refused(() => write([keyless]), 'NIGHT_BLOCK_KEY_REQUIRED');
    refused(() => write([item('q1', { minutes: 10 }), item('q2', { minutes: 6 })]), 'NIGHT_BLOCK_TOO_LONG');
    refused(() => write([item('q1', { key: 'z' })]), 'NIGHT_BLOCK_ITEM_INVALID');
    refused(() => write([item('q1', { format: 'number', key: 'twelve', options: undefined })]), 'NIGHT_BLOCK_ITEM_INVALID');
    refused(() => write([item('q1')], '2026-11-09'), 'NIGHT_BLOCK_DAY_INVALID');
    const first = write(Array.from({ length: 5 }, (_, i) => item(`q${i}`)));
    assert.equal(first.status, 'written'); assert.equal(first.block.revision, 1); assert.equal(first.cap.items, 5);
    const again = write([item('only', { format: 'short', key: 'A model answer.', options: undefined })]);
    assert.equal(again.status, 'replaced'); assert.equal(again.block.revision, 2); assert.equal(again.block.id, first.block.id, 'one block per day');
    assert.equal(again.block.expiresAt, first.block.expiresAt, 'a revision does not extend the expiry');
    const requestId = randomUUID(), body = [item('r1')];
    assert.equal(write(body, '2026-11-07', requestId).status, 'replaced');
    assert.equal(write(body, '2026-11-07', requestId).status, 'replayed');
    refused(() => write([item('r2')], '2026-11-07', requestId), 'NIGHT_BLOCK_REQUEST_CONFLICT');
    // A week after the first block, the cap is 6.
    f.set('2026-11-14T22:30:00.000Z');
    assert.equal(write(Array.from({ length: 6 }, (_, i) => item(`w${i}`)), '2026-11-14').status, 'written');
    refused(() => write(Array.from({ length: 7 }, (_, i) => item(`w${i}`)), '2026-11-14'), 'NIGHT_BLOCK_TOO_MANY_ITEMS');
  } finally { await f.close(); }
});

test('an answer is graded against its key; the last answer sends one evidence event; a block expires after 24 hours', async () => {
  const f = fixture('2026-11-07T22:30:00.000Z');
  const tutor = { provider: 'claude' as const, sessionId: randomUUID() };
  try {
    const written = f.store.write({ requestId: randomUUID(), day: '2026-11-07', items: [
      item('choice'), item('number', { format: 'number', key: '16', tolerance: 0.5, options: undefined }), item('short', { format: 'short', key: 'Keys and values.', options: undefined })] }, tutor).block;
    const view = f.store.publicView(written.id);
    assert.equal(view.items.every(i => i.key === null && i.explanation === null), true, 'no key before an answer');
    assert.ok(!JSON.stringify(view).includes('Keys and values.'));
    const one = f.store.answer(written.id, { requestId: randomUUID(), itemId: 'choice', answer: { choice: 'a' } });
    assert.equal(one.result, 'incorrect'); assert.equal(one.key, 'b'); assert.equal(one.evidence, null, 'no wake before the block is done');
    assert.equal(one.block.items.find(i => i.id === 'choice')!.key, 'b');
    assert.equal(one.block.items.find(i => i.id === 'short')!.key, null, 'other keys stay hidden');
    assert.throws(() => f.store.answer(written.id, { requestId: randomUUID(), itemId: 'choice', answer: { choice: 'b' } }), (e: unknown) => e instanceof NightBlockError && e.code === 'NIGHT_BLOCK_ITEM_ANSWERED');
    assert.throws(() => f.store.answer(written.id, { requestId: randomUUID(), itemId: 'number', answer: { text: 'sixteen' } }), (e: unknown) => e instanceof NightBlockError && e.code === 'NIGHT_BLOCK_ANSWER_FORMAT');
    assert.throws(() => f.store.answer(written.id, { requestId: randomUUID(), itemId: 'number', answer: { value: 16 }, extra: true }), /Unrecognized key/);
    assert.equal(f.store.answer(written.id, { requestId: randomUUID(), itemId: 'number', answer: { value: 16.4 } }).result, 'correct');
    const lastId = randomUUID();
    const last = f.store.answer(written.id, { requestId: lastId, itemId: 'short', answer: { text: 'It keeps keys and values.' } });
    assert.equal(last.result, 'recorded'); assert.ok(last.evidence?.eventId); assert.equal(last.block.state, 'complete');
    const replay = f.store.answer(written.id, { requestId: lastId, itemId: 'short', answer: { text: 'It keeps keys and values.' } });
    assert.equal(replay.replayed, true); assert.equal(replay.evidence?.eventId, last.evidence?.eventId);
    const evidence = f.events('evidence');
    assert.equal(evidence.length, 1, 'one evidence event for the whole block');
    assert.equal(evidence[0].source, 'night-block');
    assert.deepEqual((evidence[0].payload.items as { itemId: string; result: string }[]).map(i => [i.itemId, i.result]), [['choice', 'incorrect'], ['number', 'correct'], ['short', 'recorded']]);
    assert.equal(evidence[0].payload.complete, true);
    assert.equal(nightRecords(f.db.db, '2026-11-07').at(-1)?.source, 'night-block', 'answers become a verified record of the day');

    // Expiry: a block answered in part sends what he answered, once; then nothing can be answered.
    f.set('2026-11-08T22:10:00.000Z');
    const next = f.store.write({ requestId: randomUUID(), day: '2026-11-08', items: [item('a1'), item('a2')] }, tutor).block;
    f.store.answer(next.id, { requestId: randomUUID(), itemId: 'a1', answer: { skipped: true } });
    assert.equal(f.store.today().block?.id, next.id);
    assert.equal(f.store.flushEvidence(), 0, 'an open block waits');
    f.advance(24 * 3600_000);
    assert.equal(f.store.today().block, null, 'an expired block leaves Today');
    assert.equal(f.store.publicView(next.id).state, 'expired');
    assert.throws(() => f.store.answer(next.id, { requestId: randomUUID(), itemId: 'a2', answer: { choice: 'b' } }), (e: unknown) => e instanceof NightBlockError && e.code === 'NIGHT_BLOCK_EXPIRED');
    assert.throws(() => f.store.write({ requestId: randomUUID(), day: '2026-11-08', items: [item('a3')] }, tutor), (e: unknown) => e instanceof NightBlockError);
    assert.equal(f.store.flushEvidence(), 1); assert.equal(f.store.flushEvidence(), 0);
    const partial = f.events('evidence').at(-1)!;
    assert.equal(partial.payload.complete, false); assert.equal((partial.payload.items as unknown[]).length, 1);
  } finally { await f.close(); }
});

test('a night ends done with a block, failed when the Tutor ran and wrote nothing, and Today says so in one line', async () => {
  const f = fixture('2026-11-07T22:00:10.000Z');
  try {
    const routine = new NightBlockRoutine(f.store, { enabled: () => true, now: f.now, inputs: async () => ({ artifacts: [], records: [], observations: [], unavailable: [] }) });
    const queued = await routine.tick();
    assert.equal(queued?.outcome, 'running'); assert.equal(f.store.today().notice, null);
    f.db.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE id=?").run(queued!.eventId);
    f.advance(30 * 60_000);
    const empty = f.store.run('2026-11-07')!;
    assert.equal(empty.outcome, 'failed'); assert.equal(empty.cause, 'NIGHT_BLOCK_EMPTY');
    assert.equal(f.store.today().notice, 'The Tutor ran tonight but wrote no review block.');
    f.store.write({ requestId: randomUUID(), day: '2026-11-07', items: [item('q1')] }, { provider: 'claude', sessionId: randomUUID() });
    assert.equal(f.store.run('2026-11-07')!.outcome, 'done');
    assert.equal(f.store.today().notice, null); assert.ok(f.store.today().block);
    assert.equal(notice({ day: 'd', scheduledAt: 's', queuedAt: null, outcome: 'failed', cause: 'NIGHT_BLOCK_NOT_WRITTEN', eventId: null, blockId: null }), 'The Tutor did not write the review block.');
  } finally { await f.close(); }
});

test('the Calendar lists each routine occurrence with its outcome and output link, a failed run as failed', () => {
  const schedules = [
    { id: 'night-block', title: 'Tutor night block', rules: ['FREQ=DAILY;BYHOUR=23;BYMINUTE=0'], activeSince: '2026-11-05T00:00:00Z' },
    { id: 'morning-brief', title: 'Brief du matin', rules: ['FREQ=DAILY;BYHOUR=7;BYMINUTE=5'], activeSince: '2026-11-05T00:00:00Z' },
    { id: 'coach', title: 'Coach', rules: ['FREQ=DAILY;BYHOUR=9;BYMINUTE=0'] },
  ];
  const records: RoutineRunRecord[] = [
    { routineId: 'night-block', name: 'Tutor night block', runId: '2026-11-05', startedAt: '2026-11-05T22:00:20.000Z', finishedAt: '2026-11-05T22:20:00.000Z', outcome: 'done', outputUrl: '/#night-block', cause: null, scheduledFor: '2026-11-05T22:00:00.000Z' },
    { routineId: 'night-block', name: 'Tutor night block', runId: '2026-11-06', startedAt: '2026-11-06T22:00:20.000Z', finishedAt: null, outcome: 'failed', outputUrl: null, cause: 'NIGHT_BLOCK_EMPTY', scheduledFor: '2026-11-06T22:00:00.000Z' },
    { routineId: 'morning-brief', name: 'Brief du matin', runId: 'edition-2026-11-06-1', startedAt: '2026-11-06T06:05:30.000Z', finishedAt: '2026-11-06T06:20:00.000Z', outcome: 'partial', outputUrl: '/routines/brief?document=edition-2026-11-06-1', cause: null },
    { routineId: 'morning-brief', name: 'Brief du matin', runId: 'edition-2026-11-06-2', startedAt: '2026-11-06T14:00:00.000Z', finishedAt: '2026-11-06T14:10:00.000Z', outcome: 'done', outputUrl: '/routines/brief?document=edition-2026-11-06-2', cause: null },
    { routineId: 'coach', name: 'Coach', runId: 'turn', startedAt: '2026-11-06T15:00:00.000Z', finishedAt: null, outcome: 'done', outputUrl: null, cause: null, showUnmatched: false },
  ];
  const events = projectRoutines(schedules, records, { from: '2026-11-05T23:00:00.000Z', to: '2026-11-07T23:00:00.000Z' }, new Date('2026-11-07T12:00:00.000Z'));
  const by = (id: string) => events.find(e => e.id === `routine:${id}`);
  const failed = by('night-block:2026-11-06T22:00:00.000Z')!;
  assert.equal(failed.routine?.outcome, 'failed'); assert.equal(failed.sourceState, 'failed'); assert.equal(failed.routine?.cause, 'NIGHT_BLOCK_EMPTY');
  const tonight = by('night-block:2026-11-07T22:00:00.000Z')!;
  assert.equal(tonight.routine?.outcome, 'scheduled'); assert.equal(tonight.state, 'planned'); assert.equal(tonight.routine?.outputUrl, null);
  const brief = by('morning-brief:2026-11-06T06:05:00.000Z')!;
  assert.equal(brief.routine?.outcome, 'partial'); assert.equal(brief.link, '/routines/brief?document=edition-2026-11-06-1');
  assert.equal(brief.end, '2026-11-06T06:20:00.000Z'); assert.equal(brief.routine?.scheduledAt, '2026-11-06T06:05:00.000Z');
  assert.equal(by('morning-brief:2026-11-07T06:05:00.000Z')?.routine?.outcome, 'unknown', 'a past time with no run is not guessed');
  const rerun = by('morning-brief:run:edition-2026-11-06-2')!;
  assert.equal(rerun.routine?.scheduledAt, null); assert.equal(rerun.routine?.outcome, 'done');
  assert.ok(!events.some(e => e.id === 'routine:coach:run:turn'), 'a conversation turn is not a routine run');
  for (const e of events) { assert.equal(e.source, 'routine'); assert.deepEqual(e.editableBy, []); assert.equal(e.createdBy, 'system'); }
  assert.equal(events.filter(e => e.routine?.routineId === 'night-block').length, 2, 'the night of 5 Nov is outside the range');
  assert.deepEqual((['running', 'retrying', 'complete', 'partial', 'failed', 'interrupted', 'superseded', 'unknown'] as const).map(calendarOutcome),
    ['running', 'running', 'done', 'partial', 'failed', 'stopped', 'unknown', 'unknown']);
});

test('the Calendar service shows routine runs only when the Routines calendar is on', async () => {
  const root = mkdtempSync(join(tmpdir(), 'night-calendar-'));
  const db = new BoardStore(join(root, 'board.sqlite'));
  try {
    const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [] } };
    const service = new CalendarService(runtime, db.db, { learning: async () => ({ ...demoLearning(), sources: [], today: [], trial: null }),
      routines: async () => [{ id: 'night-block', title: 'Tutor night block', rules: ['FREQ=DAILY;BYHOUR=23;BYMINUTE=0'] }],
      routineRuns: async () => [{ routineId: 'night-block', name: 'Tutor night block', runId: '2026-11-06', startedAt: '2026-11-06T22:00:20.000Z', finishedAt: null, outcome: 'failed', outputUrl: null, cause: 'NIGHT_BLOCK_EMPTY', scheduledFor: '2026-11-06T22:00:00.000Z' }],
      setTodayAction: async () => { throw Error('unused'); } }, async () => {}, () => new Date('2026-11-07T12:00:00Z'));
    const range = { from: '2026-11-05T23:00:00.000Z', to: '2026-11-07T23:00:00.000Z' };
    assert.equal((await service.snapshot(range, { refresh: false })).events.filter(e => e.source === 'routine').length, 0);
    const settings = service.store.settings();
    service.settings({ expectedVersion: settings.version, calendars: [{ id: 'routine', enabled: true, agentAccess: 'titles' }] });
    const events = (await service.snapshot(range, { refresh: false })).events.filter(e => e.source === 'routine');
    assert.deepEqual(events.map(e => e.routine?.outcome), ['failed', 'scheduled']);
    service.stop();
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

function serviceFixture() {
  const root = mkdtempSync(join(tmpdir(), 'night-api-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  // Demo runtime: the role runtime is off, so a queued event never starts a provider. home is this temp folder.
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } }, store);
  const token = ((service.inputCredential as unknown as { token: Buffer }).token).toString('hex');
  const app = createApi(service);
  const tutorId = service.personalAgents.snapshot('tutor').nativeId, coachId = service.personalAgents.snapshot('coach').nativeId;
  // #467: every item names the Board page it comes from; this synthetic page is that origin.
  service.pages.publish({ id: 'kv-cache', title: 'Synthetic KV cache page', project: 'master-board', purpose: 'explain', origin: 'work',
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>Synthetic.</p></body></html>' } as never, { provider: 'claude', sessionId: tutorId, path: null } as never);
  const browser = { Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
  // The native transcript of a synthetic session: the Board proves a shared-credential call from its own tool_use block.
  const project = join(root, '.claude/projects/synthetic-learning-tutor');
  mkdirSync(project, { recursive: true });
  const rows = new Map<string, string[]>();
  const logCall = (sessionId: string, toolUseId: string, input: unknown, child?: string) => {
    const path = child ? join(project, sessionId, 'subagents', `agent-${child}.jsonl`) : join(project, `${sessionId}.jsonl`);
    mkdirSync(join(path, '..'), { recursive: true });
    const list = rows.get(path) ?? [];
    list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, ...(child ? { agentId: child, isSidechain: true } : {}), timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_night_block', input }] } }));
    rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
  };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:47831${path}`, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  /** A tool call as the helper sends it. `logged`: the call in that session's transcript (default: the same input). */
  const tool = (sessionId: string, input: unknown, { toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`, logged = input as unknown, child, headers }: { toolUseId?: string; logged?: unknown; child?: string; headers?: Record<string, string> } = {}) => {
    if (logged !== null) logCall(sessionId, toolUseId, logged, child);
    return post('/input-api/night-block', { identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }, headers);
  };
  const answer = (id: string, body: unknown, headers: Record<string, string> = {}, query = '') => app.request(`http://127.0.0.1:47831/api/night-block/${id}/answer${query}`, { method: 'POST', headers: { ...browser, ...headers }, body: JSON.stringify(body) });
  const today = async () => (await app.request('http://127.0.0.1:47831/api/night-block/today')).json();
  return { root, service, store, app, token, post, tool, logCall, answer, today, tutorId, coachId, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('board_night_block proves the Tutor: a declared id, a replayed call, an observer, another role and a sub-agent are refused with no key', async () => {
  const f = serviceFixture();
  try {
    const day = parisDay(new Date()), items = [item('q1'), item('q2', { format: 'short', key: 'SECRET-KEY-TWO', options: undefined })];
    const write = { action: 'write', requestId: randomUUID(), day, items };
    const realId = `toolu_${randomUUID().replaceAll('-', '')}`;
    const written = await f.tool(f.tutorId, write, { toolUseId: realId });
    assert.equal(written.status, 200, 'the real Tutor session, proven by its own transcript, writes');
    const { block } = await written.json() as { block: { id: string; items: { key: string | null }[] } };
    assert.equal(block.items[1].key, 'SECRET-KEY-TWO', 'the Tutor reads its own keys');
    const read = await f.tool(f.tutorId, { action: 'read', day });
    assert.equal(read.status, 200); assert.equal((await read.json() as { block: { items: { key: string }[] } }).block.items[1].key, 'SECRET-KEY-TWO');

    const refusals: [string, Response][] = [
      ['a declared Tutor id with the shared token and no native call', await f.tool(f.tutorId, { action: 'read', day }, { logged: null })],
      ['a real Tutor call id replayed with other arguments', await f.tool(f.tutorId, { action: 'read', day }, { toolUseId: realId, logged: null })],
      ['a transcript call whose arguments differ from the request', await f.tool(f.tutorId, { action: 'read', day }, { logged: { action: 'read' } })],
      ['the observer cookie, with an otherwise valid Tutor call', await f.tool(f.tutorId, { action: 'read', day }, { headers: { cookie: 'mb_observer=1' } })],
      ['the observer query', await f.app.request(`http://127.0.0.1:47831/input-api/night-block?observer=1`, { method: 'POST', headers: { authorization: `Bearer ${f.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: f.tutorId, toolUseId: 'toolu_observer' }, input: { action: 'read', day } }) })],
      ['the Coach, proven by its own transcript', await f.tool(f.coachId, { action: 'read', day })],
      ['a sub-agent of the Tutor', await f.tool(f.tutorId, { action: 'read', day }, { child: 'night-helper' })],
      ['an unknown session', await f.tool(randomUUID(), { action: 'read', day })],
    ];
    for (const [why, response] of refusals) {
      const text = await response.text();
      assert.equal(response.status, 403, why);
      assert.ok(!text.includes('SECRET-KEY-TWO') && !text.includes('"key"') && !text.includes('"items"'), `${why}: no block content`);
    }
    assert.match(await (await f.tool(f.coachId, { action: 'read', day })).text(), /NIGHT_BLOCK_TUTOR_ONLY/);
    assert.match(await (await f.tool(f.tutorId, { action: 'read', day }, { logged: null })).text(), /UNCONFIRMED_CALLER/, 'the helper retries this code while a transcript flushes');
    const noCredential = await f.app.request('http://127.0.0.1:47831/input-api/night-block', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: f.tutorId, toolUseId: 'toolu_none' }, input: { action: 'read', day } }) });
    assert.equal(noCredential.status, 403);
    const old = await f.post('/artifact-api/night-block', { source: { provider: 'claude', sessionId: f.tutorId }, input: { action: 'read', day } });
    assert.notEqual(old.status, 200, 'the declared-session route is gone');
    assert.ok(!(await old.text()).includes('SECRET-KEY-TWO'));
    assert.equal((await f.tool(f.coachId, { action: 'write', requestId: randomUUID(), day, items })).status, 403, 'another role cannot replace the block');
    assert.equal(f.service.nightBlocks.tutorRead(day).block?.revision, 1);
  } finally { await f.close(); }
});

test('Today never gets a key before its answer; the answer goes back as evidence; observers cannot answer', async () => {
  const f = serviceFixture();
  try {
    const day = parisDay(new Date()), items = [item('q1'), item('q2', { format: 'short', key: 'SECRET-KEY-TWO', options: undefined })];
    assert.equal((await f.tool(f.tutorId, { action: 'write', requestId: randomUUID(), day, items: Array.from({ length: 7 }, (_, i) => item(`x${i}`)) })).status, 400);
    const { block } = await (await f.tool(f.tutorId, { action: 'write', requestId: randomUUID(), day, items })).json() as { block: { id: string } };

    const shown = await f.today();
    assert.equal(shown.block.id, block.id);
    assert.ok(!JSON.stringify(shown).includes('SECRET-KEY-TWO'), 'no key reaches the browser before an answer');
    assert.equal(shown.block.items[0].key, null);

    for (const response of [
      await f.answer(block.id, { requestId: randomUUID(), itemId: 'q1', answer: { choice: 'b' } }, { cookie: 'mb_observer=1' }),
      await f.answer(block.id, { requestId: randomUUID(), itemId: 'q1', answer: { choice: 'b' } }, {}, '?observer=1'),
    ]) { assert.equal(response.status, 403); assert.ok(!(await response.text()).includes('"key"')); }
    assert.equal((await f.answer(block.id, { requestId: randomUUID(), itemId: 'q1', answer: { choice: 'b' }, grade: 'correct' })).status, 400, 'strict body');
    const first = await f.answer(block.id, { requestId: randomUUID(), itemId: 'q1', answer: { choice: 'b' } });
    assert.equal(first.status, 200);
    const receipt = await first.json() as { result: string; key: string };
    assert.equal(receipt.result, 'correct'); assert.equal(receipt.key, 'b');
    assert.ok(!JSON.stringify(await f.today()).includes('SECRET-KEY-TWO'));
    const second = await (await f.answer(block.id, { requestId: randomUUID(), itemId: 'q2', answer: { text: 'Synthetic short answer.' } })).json() as { key: string; evidence: { eventId: string } | null };
    assert.equal(second.key, 'SECRET-KEY-TWO'); assert.ok(second.evidence?.eventId);
    const event = f.service.personalAgents.snapshot('tutor').events.find(e => e.id === second.evidence!.eventId)!;
    assert.equal(event.type, 'evidence'); assert.equal(event.source, 'night-block'); assert.equal(event.state, 'queued');
    assert.equal((await f.answer(randomUUID(), { requestId: randomUUID(), itemId: 'q1', answer: { choice: 'b' } })).status, 404);
  } finally { await f.close(); }
});

test('real MCP helper: the Tutor session writes its block; the Coach session is refused', { timeout: 30_000 }, async () => {
  const f = serviceFixture();
  const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const config = join(f.root, 'helper.json');
  writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token: f.token }));
  const helpers: ChildProcess[] = [];
  const start = (session: string) => {
    const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', config], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: session }, stdio: ['pipe', 'pipe', 'pipe'] });
    helpers.push(helper);
    const pending = new Map<number, (result: { isError?: boolean; content: { text: string }[] }) => void>();
    createInterface({ input: helper.stdout! }).on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response.result); });
    let sequence = 0;
    return (name: string, args: Record<string, unknown>) => {
      const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
      f.logCall(session, toolUseId, args);
      return new Promise<{ isError?: boolean; content: { text: string }[] }>((done, reject) => {
        const id = ++sequence, timer = setTimeout(() => reject(Error('MCP did not return')), 10_000);
        pending.set(id, result => { clearTimeout(timer); done(result); });
        helper.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId } } }) + '\n');
      });
    };
  };
  try {
    const day = parisDay(new Date()), args = { action: 'write', requestId: randomUUID(), day, items: [item('q1')] };
    const tutor = await start(f.tutorId)('board_night_block', args);
    assert.equal(tutor.isError, undefined, tutor.content[0]?.text);
    assert.equal(JSON.parse(tutor.content[0].text).status, 'written');
    const coach = await start(f.coachId)('board_night_block', { action: 'read', day });
    assert.equal(coach.isError, true); assert.match(coach.content[0].text, /NIGHT_BLOCK_TUTOR_ONLY/);
    assert.ok(!coach.content[0].text.includes('"key"'));
  } finally {
    for (const helper of helpers) helper.kill();
    await new Promise(done => server.close(done));
    await f.close();
  }
});

test('#491: a short answer of 8000 characters is saved whole and reaches the Tutor whole; 8001 is refused', async () => {
  const f = fixture('2026-11-07T22:30:00.000Z');
  const tutor = { provider: 'claude' as const, sessionId: randomUUID() };
  try {
    const written = f.store.write({ requestId: randomUUID(), day: '2026-11-07', items: [item('short', { format: 'short', key: 'Keys and values.', options: undefined })] }, tutor).block;
    const whole = 'Synthetic long answer. '.repeat(400).slice(0, ANSWER_LIMITS.night);
    assert.equal(whole.length, 8000);
    assert.throws(() => f.store.answer(written.id, { requestId: randomUUID(), itemId: 'short', answer: { text: `${whole}x` } }), /too_big|at most 8000|Too big/i);
    const saved = f.store.answer(written.id, { requestId: randomUUID(), itemId: 'short', answer: { text: whole } });
    assert.equal(saved.result, 'recorded');
    const evidence = f.events('evidence');
    assert.equal(evidence.length, 1);
    const given = (evidence[0].payload.items as { given: { text: string } }[])[0].given.text;
    assert.equal(given.length, 8000, 'the Tutor receives the whole answer');
  } finally { await f.close(); }
});
