import test from 'node:test';
import assert from 'node:assert/strict';
import { degreeOf, degreeName, degreeKey, DEGREE_NAMES, DEGREE_LABELS, mockDecides, type DegreeInput } from '../shared/concept-degree';

/* #497: the mapping from a stored concept state to a degree 0..4. Table-driven: the Tutor changes a row, not the code. */
const base: DegreeInput = { known: true, read: 'never', label: 'never-tried', help: null };
const table: [string, Partial<DegreeInput>, number][] = [
  ['unknown concept', { known: false, label: 'unknown' }, 0],
  ['known, no record', {}, 0],
  ['read unmeasured only', { read: 'unmeasured' }, 0],
  ['unknown label, never read', { label: 'unknown' }, 0],
  ['read seen, no answer', { read: 'seen' }, 1],
  ['read seen, label unknown', { read: 'seen', label: 'unknown' }, 1],
  ['tried, not passed', { label: 'tried', help: 'none' }, 1],
  ['pending', { label: 'pending', help: 'unknown' }, 1],
  ['not graded', { label: 'not-graded', help: 'hint' }, 1],
  ['tried beats seen', { read: 'seen', label: 'tried' }, 1],
  ['night recall (right)', { label: 'recalled', help: 'unknown' }, 2],
  ['night recall on a seen concept', { read: 'seen', label: 'recalled' }, 2],
  ['passed with a hint', { label: 'passed', help: 'hint' }, 2],
  ['passed with docs', { label: 'passed', help: 'docs' }, 2],
  ['passed with the solution', { label: 'passed', help: 'solution' }, 2],
  ['passed, key opened', { label: 'passed', help: 'none', keyRead: 'unknown' }, 2],
  ['passed, no help', { label: 'passed', help: 'none' }, 3],
  ['passed, help not recorded (Inbox card)', { label: 'passed', help: 'unknown' }, 2],
  ['passed alone', { label: 'passed-alone', help: 'none' }, 4],
  ['unknown concept never exceeds 0', { known: false, label: 'passed-alone' }, 0],
];
// #497 phase 2, the Tutor's corrections. Times: the earlier Board answer is at 10:00Z, the mock after it at 14:24Z (the real case shape: same day).
const EARLY = '2026-11-19T10:00:00.000Z', LATE = '2026-11-19T15:24:00.000Z', LATER = '2026-11-20T09:00:00.000Z';
const mock = (result: 'pass' | 'partial' | 'fail', at = LATE) => ({ result, at });
table.push(
  ['correction 1: earlier pass, then a mock fail the same day gives 1', { label: 'passed', help: 'none', answerAt: EARLY, mock: mock('fail') }, 1],
  ['correction 1: earlier passed-alone, then a mock partial gives 1', { label: 'passed-alone', help: 'none', answerAt: EARLY, mock: mock('partial') }, 1],
  ['correction 1: earlier night recall, then a mock fail gives 1', { label: 'recalled', help: 'unknown', answerAt: EARLY, night: 'right', mock: mock('fail') }, 1],
  ['correction 1: a mock fail with no Board record gives 1', { mock: mock('fail') }, 1],
  ['correction 2: a mock pass gives 4 at once', { mock: mock('pass') }, 4],
  ['correction 2: a mock pass over an earlier failed answer gives 4', { label: 'tried', help: 'none', answerAt: EARLY, mock: mock('pass') }, 4],
  ['correction 2: a mock pass on an unknown concept gives 0', { known: false, label: 'unknown', mock: mock('pass') }, 0],
  ['correction 1: a missed night choice after a pass lowers by one (3 to 2)', { label: 'passed', help: 'none', night: 'miss', answerAt: LATE }, 2],
  ['correction 1: a missed night choice after passed-alone lowers by one (4 to 3)', { label: 'passed-alone', help: 'none', night: 'miss', answerAt: LATE }, 3],
  ['correction 1: a missed night choice with no earlier pass stays at 1', { label: 'tried', help: 'unknown', night: 'miss', answerAt: LATE }, 1],
  ['correction 1: a right night choice after a pass does not lower it', { label: 'passed', help: 'none', night: 'right', answerAt: LATE }, 3],
  ['a mock pass, then a missed night choice, gives 3 (one degree)', { label: 'tried', help: 'unknown', night: 'miss', answerAt: LATER, mock: mock('pass') }, 3],
  ['a mock pass, then a failed open answer, gives 1', { label: 'tried', help: 'none', answerAt: LATER, mock: mock('pass') }, 1],
  ['a mock pass, then a night recall (right), stays 4', { label: 'recalled', help: 'unknown', night: 'right', answerAt: LATER, mock: mock('pass') }, 4],
  ['a mock pass, then a pass with help, stays 4 (time and help never lower)', { label: 'passed', help: 'hint', answerAt: LATER, mock: mock('pass') }, 4],
  ['a mock pass, then a pending answer, stays 4', { label: 'pending', help: 'unknown', answerAt: LATER, mock: mock('pass') }, 4],
  ['a mock fail, then a later pass without help, gives 3', { label: 'passed', help: 'none', answerAt: LATER, mock: mock('fail') }, 3],
  ['a mock fail, then a later night recall, gives 2', { label: 'recalled', help: 'unknown', night: 'right', answerAt: LATER, mock: mock('fail') }, 2],
  ['a mock fail, then a later missed night choice, stays 1', { label: 'tried', help: 'unknown', night: 'miss', answerAt: LATER, mock: mock('fail') }, 1],
  ['correction 3: a page opened gives 1, never more', { read: 'seen', label: 'never-tried' }, 1],
  ['correction 3: a page opened after an old mock fail stays 1', { read: 'seen', label: 'never-tried', mock: mock('fail') }, 1],
  ['a Board question alone never gives 4 (no 24 h variant record): a pass without help is 3', { label: 'passed', help: 'none', answerAt: LATER }, 3],
);
const PASS_T1 = '2026-11-19T08:00:00.000Z', MOCK_T2 = '2026-11-19T12:00:00.000Z', NIGHT_T3 = '2026-11-19T22:00:00.000Z';
for (const [night, degree] of [['right', 2], ['miss', 1], ['pending', 1]] as const)
  table.push([`pass (T1), mock fail (T2), night ${night} (T3) gives ${degree}`, { label: night === 'miss' ? 'tried' : night === 'right' ? 'passed' : 'passed', help: 'none', passAt: PASS_T1, answerAt: NIGHT_T3, night, mock: mock('fail', MOCK_T2) }, degree],
    [`pass (T1), mock partial (T2), night ${night} (T3) gives ${degree}`, { label: 'passed', help: 'none', passAt: PASS_T1, answerAt: NIGHT_T3, night, mock: mock('partial', MOCK_T2) }, degree]);
table.push(['pass (T3) after the mock fail (T2), then a night answer on it, still counts: 3', { label: 'passed', help: 'none', passAt: '2026-11-19T13:00:00.000Z', answerAt: NIGHT_T3, night: 'right', mock: mock('fail', MOCK_T2) }, 3]);
for (const [name, change, degree] of table) test(`degreeOf: ${name} gives ${degree}`, () => assert.equal(degreeOf({ ...base, ...change }), degree));

test('a night recall alone never exceeds 2, whatever the read or help', () => {
  for (const read of ['never', 'unmeasured', 'seen'] as const) for (const help of [null, 'unknown', 'none'] as const)
    assert.ok(degreeOf({ ...base, read, label: 'recalled', help }) <= 2);
});

test('time alone never lowers a degree: the same input with a later read time gives the same degree', () => {
  const input = { ...base, label: 'passed' as const, help: 'none' as const, answerAt: EARLY };
  assert.equal(degreeOf(input), degreeOf({ ...input, answerAt: '2020-01-01T00:00:00.000Z' }));
});

test('mockDecides: the mock decides only when it is as new as the last Board answer', () => {
  assert.equal(mockDecides(null, EARLY), false);
  assert.equal(mockDecides(mock('fail', EARLY), EARLY), true);
  assert.equal(mockDecides(mock('fail', LATE), EARLY), true);
  assert.equal(mockDecides(mock('fail', EARLY), LATE), false);
  assert.equal(mockDecides(mock('pass', EARLY), null), true);
  // Offsets compare as instants: 16:24+01:00 is 15:24Z.
  assert.equal(mockDecides({ result: 'pass', at: '2026-11-19T16:24:00+01:00' }, '2026-11-19T15:24:00.000Z'), true);
});

test('the five degree names: stable keys and the names he sees', () => {
  assert.deepEqual([...DEGREE_NAMES], ['not-known', 'seen', 'recalled', 'passed', 'passed-alone']);
  assert.equal(degreeKey(3), 'passed'); assert.equal(degreeKey(9), 'not-known');
  assert.deepEqual([...DEGREE_LABELS], ['Not known', 'Seen, or tried and not passed', 'Passed with help', 'Passed', 'Passed alone']);
  assert.equal(degreeName(2), 'Passed with help'); assert.equal(degreeName(9), 'Not known');
});
