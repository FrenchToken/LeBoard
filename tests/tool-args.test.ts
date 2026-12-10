import test from 'node:test';
import assert from 'node:assert/strict';
import { coerceArgs } from '../scripts/tool-args.mjs';
import { boardToolSchema, boardTools } from '../scripts/board-tools.mjs';
import { repairToolBody } from '../server/tool-input';

/*
 * #296: a session with a stale tool list sends new object fields as JSON strings and numbers as strings. The server
 * repairs them against the current schema, and only them. Synthetic arguments; nothing touches the real Board.
 */

const project = boardToolSchema('board_project');
const now = { text: 'Predict the score', who: 'You', minutes: 5 };

test('plan: a JSON-string now becomes an object, a string revision an integer; fields inside the parsed object are repaired too', () => {
  const stale = { action: 'plan', project: 'health', now: JSON.stringify({ ...now, minutes: '5' }), expectedPlanRevision: '1' };
  assert.deepEqual(coerceArgs(project, stale), { action: 'plan', project: 'health', now, expectedPlanRevision: 1 });
  assert.deepEqual(coerceArgs(project, coerceArgs(project, stale)), coerceArgs(project, stale), 'idempotent');
  const fresh = { action: 'plan', project: 'health', now, expectedPlanRevision: 1 };
  assert.deepEqual(coerceArgs(project, fresh), fresh, 'current arguments pass unchanged');
  assert.deepEqual(coerceArgs(project, { action: 'plan', project: 'p', milestones: '[{"id":"a","date":"2026-11-20","text":"Run","state":"planned","goal":"true"}]', expectedPlanRevision: 0 }).milestones,
    [{ id: 'a', date: '2026-11-20', text: 'Run', state: 'planned', goal: true }], 'an array and a boolean inside it');
});

test('refused cases stay as sent, so the validator refuses them with its usual error', () => {
  const bad = { action: 'plan', project: 'p', now: '{"text": oops', expectedPlanRevision: '1.5' };
  assert.deepEqual(coerceArgs(project, bad), { ...bad, expectedPlanRevision: '1.5' }, 'invalid JSON and a non-integer stay strings');
  assert.equal(coerceArgs(project, { action: 'plan', project: 'p', now: '[1]', expectedPlanRevision: 0 }).now, '[1]', 'an array where an object is expected stays a string');
  for (const literal of [' 1', '1 ', '01', '1e2', '0x1', '', 'NaN', '9007199254740993'])
    assert.equal(coerceArgs(project, { action: 'plan', project: 'p', expectedPlanRevision: literal }).expectedPlanRevision, literal, `"${literal}" is not a clean integer`);
  assert.equal(coerceArgs(project, { action: 'plan', project: 'p', now: 'null', expectedPlanRevision: 0 }).now, 'null', 'only object, array, number and boolean are repaired');
});

test('a field whose schema allows a string stays a string, even when it holds JSON or a number', () => {
  const log = coerceArgs(project, { action: 'log', project: '{"a":1}', text: '42', result: '{"ok":true}', requestId: 'r' });
  assert.deepEqual(log, { action: 'log', project: '{"a":1}', text: '42', result: '{"ok":true}', requestId: 'r' });
  assert.equal(coerceArgs(project, { action: 'plan', project: 'p', now: { ...now, text: '{"a":1}', note: '7' }, expectedPlanRevision: 0 }).now.text, '{"a":1}');
  const item = boardToolSchema('board_work_item');
  assert.equal(coerceArgs(item, { action: 'body', item: 'x', body: '[]', expectedRevision: '0123456789abcdef' }).body, '[]');
  // A variant keyed by its action: `revision` is a string for board_work_item, an integer for board_link_answer.
  assert.equal(coerceArgs(boardToolSchema('board_link_answer'), { questionId: 'q', revision: '3', quote: '12' }).revision, 3);
  assert.equal(coerceArgs(boardToolSchema('board_link_answer'), { questionId: 'q', revision: 3, quote: '12' }).quote, '12');
});

test('every Board tool is known to the repair; unknown fields and unknown tools pass unchanged', () => {
  for (const tool of boardTools({ managed: true })) assert.ok(boardToolSchema(tool.name), tool.name);
  assert.deepEqual(coerceArgs(project, { action: 'plan', project: 'p', extra: '1', expectedPlanRevision: 0 }).extra, '1');
  assert.deepEqual(coerceArgs(null, { a: '1' }), { a: '1' });
  const body = { identity: { provider: 'claude' }, input: { action: 'plan', project: 'p', expectedPlanRevision: '2' } };
  assert.deepEqual(repairToolBody('/input-api/project', body), { ...body, input: { ...body.input, expectedPlanRevision: 2 } });
  const same = { identity: {}, input: { action: 'get', project: 'p' } };
  assert.equal(repairToolBody('/input-api/project', same), same, 'nothing to repair returns the same body');
  assert.equal(repairToolBody('/input-api/answers/fresh', body), body, 'a route without a tool is left alone');
  const ticket = repairToolBody('/input-api/ask', { identity: {}, input: { requestId: 'r', ticket: { decisionSubject: 'ui' } } });
  assert.deepEqual(ticket, { identity: {}, input: { requestId: 'r', ticket: { decisionSubject: 'ui' } } });
});
