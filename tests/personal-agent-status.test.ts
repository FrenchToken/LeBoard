import test from 'node:test';
import assert from 'node:assert/strict';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';
import { personalAgentWaitText, personalAgentErrorText } from '../shared/personal-agent-status';
import { roleProblem } from '../src/lib/personalAgents';

test('held and queued roles say what waits, even with a legacy idle status', () => {
  const at = Date.parse('2026-11-03T21:00:00Z');
  const agent = { status: 'held', pendingCount: 8, hold: { owner: 'desktop', since: new Date(at).toISOString(), queuedCount: 8,
    oldestQueuedAt: new Date(at - 27 * 3600_000).toISOString(), oldestAgeMs: 27 * 3600_000 } } as PersonalAgentSnapshot;
  assert.equal(personalAgentWaitText(agent, 'en', at), 'Held in Claude Desktop · 8 events wait, oldest 27 h');
  assert.match(personalAgentWaitText(agent, 'fr', at)!, /Claude Desktop.*8/);
  assert.match(personalAgentWaitText({ ...agent, hold: { ...agent.hold!, owner: 'unknown' } }, 'en', at)!, /^Waiting to verify the conversation owner/);
  assert.equal(roleProblem({ ...agent, runs: [], enabled: true, retry: { runId: 'synthetic', nextAt: null, attempt: 1, maxAttempts: 3 } }), null);
  assert.equal(personalAgentWaitText({ ...agent, hold: null, status: 'idle' }, 'en', at), '8 events wait');
  assert.equal(personalAgentWaitText({ ...agent, hold: null, pendingCount: 0 }, 'en', at), null);
});

test('withdrawn runs do not show a failed-turn warning and errors have plain text', () => {
  const agent = { status: 'idle', enabled: true, mode: 'managed', runs: [], lastRun: {
    status: 'resolved', resolution: 'withdrawn', error: 'PERSONAL_TURN_WITHDRAWN' } } as unknown as PersonalAgentSnapshot;
  assert.equal(roleProblem(agent), null);
  for (const code of ['PERSONAL_TURN_WITHDRAWN', 'PERSONAL_NATIVE_FAILED', 'PERSONAL_RUN_INTERRUPTED', 'UNRECOGNIZED_CODE']) {
    assert.ok(!personalAgentErrorText(code, 'en').includes('_'));
    assert.ok(!personalAgentErrorText(code, 'fr').includes('_'));
  }
});
