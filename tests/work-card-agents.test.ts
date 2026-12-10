import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkAgent, WorkTicket } from '../shared/work';
import { cardAgents, modelLabel } from '../src/lib/workCardAgents';

// #291: the agents a Work card shows. Sub-agents first, then the coordinator; each agent once.
const agent = (sessionId: string, status: WorkAgent['status'], extra: Partial<WorkAgent> = {}) =>
  ({ sessionId, name: sessionId, provider: 'claude', role: 'unknown', status, parent: null, root: { sessionId, name: sessionId, provider: 'claude' }, ...extra }) as WorkAgent;
const ticket = (agents: WorkAgent[], returned: WorkAgent[] = []) => ({ agents, returned, endedAgents: [], requests: [] }) as unknown as WorkTicket;
const parent = { sessionId: 'claude:p', name: 'Coordinator', provider: 'claude' as const };

test('implementers first, then the coordinator, each agent once', () => {
  const coordinator = agent('claude:p', 'working', { role: 'coordinator' });
  const a = agent('claude:p:agent:a', 'idle', { role: 'implementer', parent });
  const b = agent('claude:p:agent:b', 'working', { role: 'implementer', parent });
  assert.deepEqual(cardAgents(ticket([coordinator, a, b], [b])).map((x) => x.sessionId), ['claude:p:agent:b', 'claude:p:agent:a', 'claude:p']);
  assert.deepEqual(cardAgents(undefined), []);
  assert.deepEqual(cardAgents(ticket([])), []);
  const reviewer = agent('claude:p:agent:r', 'working', { role: 'reviewer', parent });
  assert.deepEqual(cardAgents(ticket([coordinator, reviewer, a])).map((x) => x.sessionId), ['claude:p:agent:a', 'claude:p:agent:r', 'claude:p']);
});

test('model badges read the model family, else the last word', () => {
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus');
  assert.equal(modelLabel('claude-sonnet-4-6[1m]'), 'Sonnet');
  assert.equal(modelLabel('claude-haiku-5-5'), 'Haiku');
  assert.equal(modelLabel('gpt-6.1-sol'), 'Sol');
  assert.equal(modelLabel(null), null);
  assert.equal(modelLabel(''), null);
});
