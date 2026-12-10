import test from 'node:test';
import assert from 'node:assert/strict';
import { workBriefJobOutcome } from '../server/work-brief-health';

test('a partial recall with topics is healthy, including incomplete record coverage', () => {
  assert.equal(workBriefJobOutcome({ status: 'partial', topics: [{ id: 'work' }], error: null, sessions: [{ readState: 'read' }, { readState: 'partial' }] }), 'complete');
  assert.equal(workBriefJobOutcome({ status: 'partial', topics: 11, error: null }), 'complete');
});

test('empty recalls and unfinished or failed jobs keep their outcome', () => {
  assert.equal(workBriefJobOutcome({ status: 'partial', topics: [] }), 'partial');
  assert.equal(workBriefJobOutcome({ status: 'partial', topics: 0 }), 'partial');
  for (const status of ['running', 'failed', 'interrupted']) assert.equal(workBriefJobOutcome({ status, topics: 11 }), status);
});

test('a failed reader or synthesis keeps the alarm even when topics were saved', () => {
  for (const status of ['complete', 'partial']) {
    assert.equal(workBriefJobOutcome({ status, topics: 11, error: 'WORK_MODEL_FAILED' }), 'failed');
    assert.equal(workBriefJobOutcome({ status, topics: 11, sessions: [{ readState: 'read' }, { readState: 'failed' }] }), 'failed');
  }
});
