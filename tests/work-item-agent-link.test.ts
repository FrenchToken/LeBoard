import assert from 'node:assert/strict';
import test from 'node:test';
import { agentChatTarget } from '../src/lib/workItemAgents';
import { workNavigation } from '../server/work-projection';

// #374: every agent name on a work item opens that agent's own Board page.
const parent = 'claude:11111111-2222-4333-8444-555555555555';
test('a main conversation, a sub-agent and an unknown identity resolve to the page their name opens', () => {
  assert.equal(agentChatTarget({ sessionId: parent, navigation: workNavigation(parent) }), parent);
  const child = `${parent}:agent:a1b2c3d4e5f6`;
  // A sub-agent opens its own transcript view, never its parent's chat.
  assert.equal(workNavigation(child).kind, 'parent-only');
  assert.equal(agentChatTarget({ sessionId: child, navigation: workNavigation(child) }), child);
  const codex = 'codex:11111111-2222-4333-8444-555555555556';
  assert.equal(agentChatTarget({ sessionId: codex, navigation: workNavigation(codex) }), codex);
  // An identity the Board cannot show has no page, unless a holding conversation is known.
  assert.equal(agentChatTarget({ sessionId: 'role:sample', navigation: workNavigation('role:sample') }), null);
  assert.equal(agentChatTarget({ sessionId: 'role:sample', navigation: { ...workNavigation('role:sample'), parentSessionId: parent } }), parent);
});
