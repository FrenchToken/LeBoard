import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MockRoundRow } from '../shared/mock-rounds';
import { INLINE_CONCEPTS, boardRef, countsLine, filledSegments, roundCell } from '../src/lib/mockRounds';
import { parseRoute, paths } from '../src/router';

// Synthetic rounds only (#526): the rules that turn a row of GET /api/mock-rounds into the table's cells.
const row = (over: Partial<MockRoundRow> = {}): MockRoundRow => ({
  mock: 'mock-2026-01-01-a', round: 'Design screen', at: '2026-01-01T10:00:00+01:00', summary: true,
  scores: [{ name: 'Correctness', score: 1 }, { name: 'Autonomy', score: 4 }], gaps: ['Does not quantify the memory of the cache.'],
  secondGrader: { agreed: true }, ref: '/artifacts/synthetic-debrief#step', questions: { posed: 9, pass: 2, partial: 3, fail: 4 }, notPassed: ['cache'], ...over,
});
const words = { colon: ': ', questions: (n: number) => (n === 1 ? '1 question' : `${n} questions`), passed: () => 'passed', partial: () => 'partial', failed: () => 'failed' };

test('a round with a summary keeps its scores in the order given, never averaged', () => {
  const cell = roundCell(row());
  assert.deepEqual(cell.scores.map(s => [s.name, s.score]), [['Correctness', 1], ['Autonomy', 4]]);
  assert.equal(cell.hasSummary, true);
  assert.equal(cell.name, 'Design screen');
  assert.equal(cell.ref, '/artifacts/synthetic-debrief#step');
  assert.equal(cell.secondAgreed, true);
});

test('a round with records only has no summary: no scores, no second grader', () => {
  const cell = roundCell(row({ summary: false, scores: null, gaps: [], secondGrader: null }));
  assert.equal(cell.hasSummary, false);
  assert.deepEqual(cell.scores, []);
  assert.equal(cell.secondAgreed, null);
});

test('a masked round keeps its time and counts only', () => {
  const cell = roundCell(row({ masked: true, mock: null, round: null, scores: null, gaps: [], secondGrader: null, ref: null, notPassed: [], summary: true }));
  assert.equal(cell.masked, true);
  assert.equal(cell.name, null);
  assert.equal(cell.hasSummary, false);
  assert.deepEqual([cell.scores, cell.gaps, cell.notPassed, cell.ref, cell.secondAgreed], [[], [], [], null, null]);
  assert.equal(cell.at, '2026-01-01T10:00:00+01:00');
  assert.equal(cell.counts.posed, 9);
});

test('no ref: no link', () => assert.equal(roundCell(row({ ref: null })).ref, null));

test('the counts line shows only the parts that are not zero, and nothing when no question was posed', () => {
  assert.equal(countsLine({ posed: 9, pass: 2, partial: 3, fail: 4 }, words), '9 questions: 2 passed, 3 partial, 4 failed');
  assert.equal(countsLine({ posed: 5, pass: 5, partial: 0, fail: 0 }, words), '5 questions: 5 passed');
  assert.equal(countsLine({ posed: 3, pass: 0, partial: 1, fail: 2 }, words), '3 questions: 1 partial, 2 failed');
  assert.equal(countsLine({ posed: 1, pass: 0, partial: 0, fail: 1 }, words), '1 question: 1 failed');
  assert.equal(countsLine({ posed: 0, pass: 0, partial: 0, fail: 0 }, words), null);
});

test('a bar has four segments and never more than the score', () => {
  assert.deepEqual([0, 1, 3, 4, 5, -1].map(filledSegments), [0, 1, 3, 4, 4, 0]);
});

test('the tab has its own French address; no deeper address', () => {
  assert.deepEqual(parseRoute('/apprendre/tests-blancs'), { view: 'apprendre', tab: 'tests-blancs', id: null, sub: null, query: '' });
  assert.equal(parseRoute('/apprendre/tests-blancs/x').view, 'missing');
  assert.equal(paths.mockRounds(), '/apprendre/tests-blancs');
});

test('a debrief path opens only while it is a Board path; a privacy mask (a label) never becomes a link', () => {
  assert.equal(boardRef('/artifacts/p#q1'), '/artifacts/p#q1');
  assert.equal(boardRef('…'), null);
  assert.equal(boardRef('//evil.example'), null);
  assert.equal(boardRef('https://example.com'), null);
  assert.equal(boardRef(null), null);
});

test('one or two concepts not passed show inline; more fold behind their count', () => assert.equal(INLINE_CONCEPTS, 2));
