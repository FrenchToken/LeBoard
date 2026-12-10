
// Sol, 2/11: a validation error quoting 'rate_limit' must not fall back; only the classified limit does.
import { runRoutineStage as runStage, CODEX_CHATGPT_LOGIN as chatgptLogin } from '../server/routine-stage-runner';
import { test as t2 } from 'node:test';
import assert2 from 'node:assert/strict';
t2('no stage falls back since 15/11: a Claude limit fails once, and Codex stays forced onto the ChatGPT login', async () => {
  let calls = 0;
  await assert2.rejects(runStage({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never, async () => { calls++; throw new Error('COURSE_INVALID_OUTPUT: unrecognized key "rate_limit"'); }), /COURSE_INVALID_OUTPUT/);
  assert2.equal(calls, 1);
  calls = 0;
  await assert2.rejects(runStage({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never, async () => { calls++; throw new Error('CLAUDE_PLAN_LIMIT_REACHED'); }), /CLAUDE_PLAN_LIMIT_REACHED/);
  assert2.equal(calls, 1, 'the limit is recorded, never retried on Codex');
  calls = 0;
  await assert2.rejects(runStage({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never, async () => { calls++; throw new Error('API Error: 500; unable to parse rate_limit configuration'); }), /500/);
  assert2.equal(calls, 1, 'an ordinary error quoting rate_limit does not fall back');
  assert2.deepEqual([...chatgptLogin], ['-c', 'forced_login_method="chatgpt"']);
});

// Sol, 2/11 evening: three false limits. Structure decides first; quoted words never count.
import { claudePlanLimitReached as limited, claudeLimitResponse as limitResponse, claudeStageError as stageError } from '../server/routine-stage-runner';
t2('a quoted quota line, a 401 that cites 429, or a valid answer never count as the Claude limit', async () => {
  let calls = 0;
  const zod = new Error('COURSE_INVALID_OUTPUT'); (zod as any).issues = [{ message: "You've hit your weekly limit" }];
  await assert2.rejects(runStage({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never, async () => { calls++; throw new Error('ZodError: [{"message":"You\'ve hit your weekly limit"}]'); }), /ZodError/);
  assert2.equal(calls, 1, 'a validation error quoting the quota line does not fall back');
  assert2.equal(limited({ type: 'error', error: { type: 'authentication_error', message: 'proxy said HTTP 429 earlier' }, status: 401 }), false);
  assert2.equal(limited({ error: { type: 'authentication_error', message: 'HTTP 429' } }), false);
  assert2.equal(stageError('NEWS_MODEL_FAILED', [JSON.stringify({ type: 'error', status: 401, error: { type: 'authentication_error', message: 'HTTP 429' } }), '']).message, 'NEWS_MODEL_FAILED');
  assert2.equal(limitResponse({ is_error: false, result: "You've hit your weekly limit, so I kept this short.", structured_output: { stories: [] } }), false);
  // Real limits still count.
  assert2.equal(limitResponse({ is_error: false, result: "You've hit your weekly limit · resets 11pm (Europe/Paris)" }), true);
  assert2.equal(limited(["", "You've hit your weekly limit · resets 11pm"]), true);
  assert2.equal(limited({ type: 'error', error: { type: 'rate_limit_error', message: 'x' } }), true);
  assert2.equal(limited('API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}'), true);
  assert2.equal(limited({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }), true);
  assert2.equal(limited({ status: 429 }), true);
  assert2.equal(limited('something failed; see "You\'ve hit your weekly limit" in the docs'), false);
});

// Sol, 2/11 later: a structured refusal wins over the quota line in result, nested or at the root, and across stdout/stderr.
t2('a 401 refusal keeps the stage failed even when result quotes the quota line', async () => {
  const quota = "You've hit your weekly limit · resets 11pm";
  assert2.equal(limited({ is_error: true, error: { type: 'authentication_error', status: 401 }, result: quota }), false);
  assert2.equal(limitResponse({ is_error: true, status: 401, result: quota }), false);
  assert2.equal(limitResponse({ is_error: true, error: { type: 'authentication_error' }, result: quota }), false);
  assert2.equal(limited([JSON.stringify({ type: 'result', is_error: true, status: 401, result: quota }), quota]), false);
  assert2.equal(limited(['{"type":"system"}\n' + JSON.stringify({ type: 'error', error: { type: 'authentication_error' } }) + '\n' + quota, '']), false);
  assert2.equal(limitResponse({ is_error: true, result: quota }), true);
  assert2.equal(limited(['{"type":"system"}\n' + quota, '']), true);
  let calls = 0;
  await assert2.rejects(runStage({ provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } as never, async () => { calls++; throw stageError('NEWS_MODEL_FAILED', [JSON.stringify({ is_error: true, status: 401, result: quota }), '']); }), /NEWS_MODEL_FAILED/);
  assert2.equal(calls, 1);
});

// Sol, 2/11 later still: flatten every diagnostic first, then one rule decides.
t2('a refusal anywhere in any diagnostic wins; an allowed window says nothing', () => {
  const quota = "You've hit your weekly limit · resets 11pm";
  const stdout = ['{"type":"system","subtype":"init"}', JSON.stringify({ type: 'assistant' }), JSON.stringify({ type: 'result', is_error: true, status: 401, result: 'denied' })].join('\n');
  assert2.equal(limited([stdout, quota]), false);
  assert2.equal(limited([JSON.stringify(JSON.stringify({ error: { type: 'authentication_error' } })), quota]), false);
  assert2.equal(limited([[[{ error: { status: 401 } }]], quota]), false);
  const allowedThenRefused = [JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }), JSON.stringify({ type: 'result', is_error: true, result: quota })].join('\n');
  assert2.equal(limited([allowedThenRefused, '']), true);
  assert2.equal(stageError('NEWS_MODEL_FAILED', [allowedThenRefused, '']).message, 'CLAUDE_PLAN_LIMIT_REACHED');
});

// Sol: a stream line encoded twice is decoded line by line too.
t2('a stream line encoded twice still decides', () => {
  const quota = "You've hit your weekly limit · resets 11pm";
  const twice = (row: unknown) => JSON.stringify(JSON.stringify(row));
  assert2.equal(limited(['{"type":"system"}\n' + twice({ type: 'result', is_error: true, status: 401 }), quota]), false);
  assert2.equal(limited(['{"type":"system"}\n' + twice({ type: 'result', is_error: true, status: 429 }), '']), true);
});
