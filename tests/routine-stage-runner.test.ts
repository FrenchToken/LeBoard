import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeLimitResponse, claudePlanLimitReached, claudeStageError, runRoutineStage, routineFallbackNotice } from '../server/routine-stage-runner';
import type { RoutineStageFallback, RoutineStageModel } from '../shared/workflow-details';

const claude: RoutineStageModel = { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' };
const limit = "You've hit your weekly limit · resets 11pm (Europe/Paris)";

test('Claude native plan refusals survive sanitization without retaining account diagnostics', () => {
  for (const failure of [limit, new Error(limit), { is_error: true, result: limit }, { error: { type: 'rate_limit_error' } },
    { errors: ['rate_limit'] }, new Error('HTTP 429: private account detail'), '429 Too Many Requests', 'API Error: 429', 'Request failed with status code 429', Object.assign(new Error('request failed'), { status: 429 }),
    JSON.stringify({ error: { status_code: 429 } }), { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } },
    { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { status: 'rejected' } } } }]) {
    assert.equal(claudePlanLimitReached(failure), true, String(failure));
    assert.equal(claudeStageError('NEWS_MODEL_FAILED', failure).message, 'CLAUDE_PLAN_LIMIT_REACHED');
  }
});

test('auth, timeout, output, budget and ordinary errors never qualify for subscription fallback', () => {
  for (const failure of ['NEWS_MODEL_TIMEOUT', 'COURSE_PROVIDER_UNAVAILABLE', 'COURSE_INVALID_OUTPUT', '401 Unauthorized',
    'insufficient credits', 'max_budget_usd reached', 'ECONNRESET', 'ENOENT /tmp/429/file', 'API Error: 500',
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', utilization: 1 } }, null]) {
    assert.equal(claudePlanLimitReached(failure), false, String(failure));
    assert.equal(claudeStageError('NEWS_MODEL_FAILED', failure).message, 'NEWS_MODEL_FAILED');
  }
  assert.equal(claudeLimitResponse({ is_error: false, result: limit }), true);
  assert.equal(claudeLimitResponse({ is_error: false, result: JSON.stringify({ note: limit }) }), false);
  assert.equal(claudeLimitResponse({ is_error: false, result: 'The article describes HTTP 429 and rate_limit responses.' }), false);
});

test('a Claude limit fails the stage once, with no Codex fallback (15/11)', async () => {
  const selections: RoutineStageModel[] = [];
  await assert.rejects(runRoutineStage(claude, async selection => { selections.push(selection); throw new Error('CLAUDE_PLAN_LIMIT_REACHED'); }), /CLAUDE_PLAN_LIMIT_REACHED/);
  assert.deepEqual(selections, [claude]);
  // A receipt from before 15/11 still reads.
  const old: RoutineStageFallback = { from: claude, reason: 'Claude limit reached' };
  assert.equal(routineFallbackNotice(old), 'ran on Codex: Claude limit reached');
});

test('successful stages and failures never retry', async () => {
  const codex: RoutineStageModel = { provider: 'codex', model: 'gpt-6-luna', effort: 'medium' };
  for (const selection of [claude, codex]) {
    let calls = 0;
    assert.equal(await runRoutineStage(selection, async () => { calls++; return 'done'; }), 'done');
    assert.equal(calls, 1);
    for (const failure of [new Error('NEWS_MODEL_TIMEOUT'), new SyntaxError('invalid JSON'), new Error('401 Unauthorized'), new Error(limit), new Error('CLAUDE_PLAN_LIMIT_REACHED')]) {
      calls = 0;
      await assert.rejects(runRoutineStage(selection, async () => { calls++; throw failure; }), error => error === failure);
      assert.equal(calls, 1);
    }
  }
});
