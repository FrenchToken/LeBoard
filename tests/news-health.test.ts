import test from 'node:test';
import assert from 'node:assert/strict';
import { newsJobOutcome } from '../server/news-health';

const sources = (read: number, partial: number, failed: number, personal = 4) => [
  ...Array(read).fill({ state: 'read' }), ...Array(partial).fill({ state: 'partial' }), ...Array(failed).fill({ state: 'failed' }), ...Array(personal).fill({ state: 'not-qualified' }),
];
const brief = { stories: [{}] };

test('the edition of 2 Nov is a working job: 22 read, 6 with limits, 4 feeds not connected', () => {
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(22, 6, 0) }), 'complete');
});
test('most sources not read stays partial, so the alarm still rings', () => {
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(10, 2, 16) }), 'partial');
});
test('no story is never a working job', () => {
  assert.equal(newsJobOutcome({ status: 'partial', brief: { stories: [] }, coverage: sources(28, 0, 0) }), 'partial');
  assert.equal(newsJobOutcome({ status: 'partial', brief: null, coverage: sources(28, 0, 0) }), 'partial');
});
test('other statuses pass through', () => {
  for (const status of ['complete', 'failed', 'running']) assert.equal(newsJobOutcome({ status, brief, coverage: [] }), status);
});
test('only personal feeds leaves nothing read: partial', () => {
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(0, 0, 0) }), 'partial');
});
test('one reader that crashed keeps the alarm, even with 20 sources read', () => {
  const runs = [{ outcome: 'complete' }, { outcome: 'failed' }];
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(20, 0, 5), runs }), 'partial');
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(20, 0, 5), runs: [{ outcome: 'interrupted' }] }), 'partial');
  assert.equal(newsJobOutcome({ status: 'partial', brief, coverage: sources(22, 6, 0), runs: [{ outcome: 'partial' }, { outcome: 'complete' }] }), 'complete', 'a reader with limits is not a crash');
});
