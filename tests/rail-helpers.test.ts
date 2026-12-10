import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TeamNode } from '../shared/agents-team';
import { groupHelpers } from '../src/lib/railHelpers';

const node = (sessionId: string, parentId: string, state: TeamNode['presence']['state'], since = '2026-11-15T10:00:00Z'): TeamNode => ({
  sessionId, name: sessionId, task: null, mainId: null, parentId, ownerId: 'main', depth: 2, createdAt: since,
  presence: { state, evidence: null, observedAt: since, since, location: null, detail: null },
  appearance: { colour: 'oat', accessory: 'none' }, cardIds: [], familyCardIds: [], taskOnly: false, background: false,
});

test('the rail rows are direct helpers only; deeper helpers fold under their parent', () => {
  const helpers = [node('a', 'main', 'ready'), node('a1', 'a', 'ready'), node('a1x', 'a1', 'ready'), node('b', 'main', 'working'), node('orphan', 'gone', 'ready')];
  const { active, earlier } = groupHelpers(helpers, 'main');
  assert.deepEqual(active.map(group => group.node.sessionId), ['b']);
  assert.deepEqual(earlier.map(group => group.node.sessionId).sort(), ['a', 'orphan']);
  assert.deepEqual(earlier.find(group => group.node.sessionId === 'a')!.below.map(n => n.sessionId), ['a1', 'a1x']);
});

test('a helper with active work below it counts as active, and active groups sort working first, then recent', () => {
  const helpers = [
    node('waits', 'main', 'waiting', '2026-11-15T12:00:00Z'), node('old', 'main', 'working', '2026-11-15T08:00:00Z'),
    node('new', 'main', 'working', '2026-11-15T11:00:00Z'), node('quiet', 'main', 'finished'), node('quiet-child', 'quiet', 'working', '2026-11-15T09:00:00Z'),
  ];
  const { active, earlier } = groupHelpers(helpers, 'main');
  assert.deepEqual(active.map(group => group.node.sessionId), ['new', 'quiet', 'old', 'waits']);
  assert.equal(earlier.length, 0);
});
