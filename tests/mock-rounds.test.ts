import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { DatabaseSync } from 'node:sqlite';
import { ConceptEvidenceStore } from '../server/concept-evidence';
import { EvidenceInputSchema, MockRoundStore, maskedRound } from '../server/mock-rounds';

/* #526: the Tutor's summary per mock round and the read that lists the rounds. Temp folders and synthetic names only. */
const round = (over: Record<string, unknown> = {}) => ({ interview: 'mock-2026-01-01-a', round: 'round-1', at: '2026-01-01T10:00:00+01:00', ref: '/artifacts/synthetic-debrief',
  scores: [{ name: 'correctness', score: 3 }, { name: 'autonomy', score: 2 }], gaps: ['Missed the retry bound'], secondGrader: { agreed: true }, ...over });
const record = (over: Record<string, unknown> = {}) => ({ kind: 'mock' as const, at: '2026-01-01T09:30:00+01:00', interview: 'mock-2026-01-01-a', round: 'round-1', question: 'Q1', concept: 'retry', result: 'pass' as const,
  help: 'none' as const, graders: ['tutor'], agreed: true, ref: '/artifacts/synthetic-debrief#q1', ...over });
const parse = (rounds: unknown[]) => EvidenceInputSchema.safeParse({ action: 'evidence', rounds });

function stores() {
  const db = new DatabaseSync(':memory:');
  const evidence = new ConceptEvidenceStore(db), rounds = new MockRoundStore(db);
  return { db, evidence, rounds };
}

test('write, then the same round again: replaced with its previous scores; the same values change nothing', () => {
  const { rounds } = stores();
  const first = parse([round()]); assert.ok(first.success);
  assert.deepEqual(rounds.write(first.data.rounds!), { rounds: [{ interview: 'mock-2026-01-01-a', round: 'round-1', outcome: 'inserted' }] });
  assert.deepEqual(rounds.write(first.data.rounds!).rounds[0].outcome, 'unchanged');
  const again = parse([round({ scores: [{ name: 'correctness', score: 4 }] })]); assert.ok(again.success);
  assert.deepEqual(rounds.write(again.data.rounds!), { rounds: [{ interview: 'mock-2026-01-01-a', round: 'round-1', outcome: 'updated', replaced: true,
    previousScores: [{ name: 'correctness', score: 3 }, { name: 'autonomy', score: 2 }] }] });
  assert.deepEqual(rounds.rounds()[0].scores, [{ name: 'correctness', score: 4 }]);
});

test('an invalid item refuses the whole input: score 5, nine scores, a 161-character gap, a text path, no records and no rounds', () => {
  assert.equal(parse([round()]).success, true);
  assert.equal(parse([round(), round({ round: 'round-2', scores: [{ name: 'x', score: 5 }] })]).success, false, 'score 5');
  assert.equal(parse([round({ scores: [{ name: 'x', score: 1.5 }] })]).success, false, 'a fraction');
  assert.equal(parse([round({ scores: Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, score: 1 })) })]).success, false, 'nine scores');
  assert.equal(parse([round({ scores: [] })]).success, false, 'no score');
  assert.equal(parse([round({ scores: [{ name: 'correctness', score: 1 }, { name: 'correctness', score: 2 }] })]).success, false, 'the same name twice');
  assert.equal(parse([round({ gaps: ['g'.repeat(161)] })]).success, false, '161 characters');
  assert.equal(parse([round({ gaps: ['g'.repeat(160)] })]).success, true, '160 characters');
  assert.equal(parse([round({ gaps: Array.from({ length: 9 }, () => 'g') })]).success, false, 'nine gaps');
  assert.equal(parse([round({ ref: 'https://x.test/a' })]).success, false, 'a url as ref');
  assert.equal(parse([round({ answer: 'text' })]).success, false, 'an unknown field');
  assert.equal(parse(Array.from({ length: 11 }, (_, i) => round({ round: `r${i}` }))).success, false, 'eleven rounds');
  assert.equal(EvidenceInputSchema.safeParse({ action: 'evidence' }).success, false, 'neither records nor rounds');
  assert.equal(EvidenceInputSchema.safeParse({ action: 'evidence', records: [record()] }).success, true, 'records alone still work');
  assert.equal(EvidenceInputSchema.safeParse({ action: 'evidence', records: [record()], rounds: [round()] }).success, true, 'both');
  assert.equal(parse([round({ gaps: undefined })]).success, true, 'gaps are optional on the wire');
});

test('the read: a round with records and no summary; counts by the worst result; notPassed; newest first', () => {
  const { evidence, rounds } = stores();
  const topics = new Set(['retry', 'idempotency', 'backoff']);
  // Q1 tests two concepts: a pass on one, a fail on the other. It counts once, as a fail.
  evidence.write([record({ question: 'Q1', concept: 'retry', result: 'pass' }), record({ question: 'Q1', concept: 'idempotency', result: 'fail' }),
    record({ question: 'Q2', concept: 'backoff', result: 'partial', at: '2026-01-01T09:45:00+01:00', ref: '/artifacts/other' }),
    record({ question: 'Q3', concept: 'retry', result: 'pass', at: '2026-01-01T09:40:00+01:00' })], topics);
  const [row, ...rest] = rounds.rounds();
  assert.equal(rest.length, 0);
  assert.deepEqual(row, { mock: 'mock-2026-01-01-a', round: 'round-1', at: '2026-01-01T09:45:00+01:00', summary: false, scores: null, gaps: [], secondGrader: null,
    ref: '/artifacts/synthetic-debrief#q1', questions: { posed: 3, pass: 1, partial: 1, fail: 1 }, notPassed: ['backoff', 'idempotency'] });
  // A summary for the same round replaces `at` and `ref`; a summary alone makes a row too; the newest comes first.
  const input = parse([round(), round({ round: 'round-2', at: '2026-01-02T10:00:00+01:00' })]); assert.ok(input.success);
  rounds.write(input.data.rounds!);
  const list = rounds.rounds();
  assert.deepEqual(list.map(r => [r.round, r.summary, r.at]), [['round-2', true, '2026-01-02T10:00:00+01:00'], ['round-1', true, '2026-01-01T10:00:00+01:00']]);
  assert.deepEqual(list[0].questions, { posed: 0, pass: 0, partial: 0, fail: 0 });
  assert.deepEqual([list[1].ref, list[1].secondGrader, list[1].questions.posed], ['/artifacts/synthetic-debrief', { agreed: true }, 3]);
});

test('a masked row keeps its time and counts, nothing else', () => {
  const { evidence, rounds } = stores();
  evidence.write([record({ result: 'fail' })], new Set(['retry']));
  const masked = maskedRound(rounds.rounds()[0]);
  assert.deepEqual(masked, { mock: null, round: null, at: '2026-01-01T09:30:00+01:00', summary: false, scores: null, gaps: [], secondGrader: null, ref: null,
    questions: { posed: 1, pass: 0, partial: 0, fail: 1 }, notPassed: [], masked: true });
});

// The route and the observer rule, on a real Board in a temp folder.
const HOST = 'http://127.0.0.1:47831';
const BROWSER = { origin: HOST, 'x-master-board-action': 'local', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'user-agent': 'Synthetic browser' };
const ts = '2026-01-01T09:30:00.000Z';
test('GET /api/mock-rounds: the owner sees every round; an observer sees a visible page\'s round and a masked row for a private or unknown one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mock-rounds-'));
  mkdirSync(join(root, 'learning/tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: HOST, token }));
  const app = createApi(service);
  try {
    const tool = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const agent = '00000000-0000-4000-8000-0000000000aa';
    for (const [id, project] of [['open-debrief', 'none'], ["zephyr-debrief", 'career']]) {
      const r = await app.request(`${HOST}/artifact-api/publish`, { method: 'POST', headers: tool, body: JSON.stringify({ source: { provider: 'claude', sessionId: agent, path: null },
        input: { title: id, id, project, origin: 'work', reason: 'course', purpose: 'consolidate', topics: ['maths'], html: '<!doctype html><p>Synthetic.</p>' } }) });
      assert.equal(r.status, 200, await r.text());
    }
    const put = (interview: string, ref: string) => service.mockRounds.write([{ interview, round: 'r1', at: ts, ref, scores: [{ name: 'correctness', score: 3 }], gaps: ['Synthetic gap'] }]);
    put('mock-open', '/artifacts/open-debrief'); put("mock-zephyr", "/artifacts/zephyr-debrief"); put('mock-unknown', '/artifacts/not-a-page'); put('mock-inbox', '/inbox');
    const get = async (query = '') => (await (await app.request(`${HOST}/api/mock-rounds${query}`, { headers: BROWSER })).json()) as { rounds: Record<string, unknown>[] };
    const owner = (await get()).rounds;
    assert.deepEqual(owner.map(r => r.mock).sort(), ["mock-zephyr", 'mock-inbox', 'mock-open', 'mock-unknown'].sort());
    assert.ok(owner.every(r => Array.isArray(r.scores) && !r.masked));
    const observed = (await get('?observer=1')).rounds;
    const visible = observed.filter(r => !r.masked), hidden = observed.filter(r => r.masked);
    assert.deepEqual(visible.map(r => [r.mock, r.ref, r.scores, r.gaps]), [['mock-open', '/artifacts/open-debrief', [{ name: 'correctness', score: 3 }], ['Synthetic gap']]]);
    assert.equal(hidden.length, 3, 'a private page, an unknown page and a non-page path are masked');
    for (const r of hidden) assert.deepEqual([r.mock, r.round, r.scores, r.gaps, r.secondGrader, r.ref, r.notPassed, r.at, r.masked], [null, null, null, [], null, null, [], ts, true]);
    assert.doesNotMatch(JSON.stringify(hidden), /mock-zephyr|zephyr-debrief|Synthetic gap/);
  } finally { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
