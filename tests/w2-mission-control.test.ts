import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHelperTree,
  buildManagerTelemetry,
  formatEvidencedElapsed,
  groupT3ThreadsByProject,
  isTelemetryStale,
} from '../src/lib/missionControl';
import type { TeamNode, TeamPresence } from '../shared/agents-team';
import type { T3OverviewView } from '../shared/t3-chat';

function makeNode(partial: Partial<TeamNode> & { sessionId: string; name: string }): TeamNode {
  return {
    task: null,
    mainId: null,
    parentId: null,
    ownerId: null,
    depth: 0,
    createdAt: null,
    presence: { state: 'ready', evidence: null, observedAt: null, since: null, location: null, detail: null },
    appearance: { colour: 'blue', accessory: 'none' },
    cardIds: [],
    familyCardIds: [],
    taskOnly: false,
    background: false,
    ...partial,
  };
}

test('formatEvidencedElapsed returns null (Not measured) when since is absent or node is not working', () => {
  const now = Date.parse('2026-11-30T12:15:00Z');
  const workingWithSince: TeamPresence = {
    state: 'working', evidence: 'turn', observedAt: '2026-11-30T12:14:50Z', since: '2026-11-30T12:10:00Z', location: 'background', detail: null,
  };
  assert.equal(formatEvidencedElapsed(workingWithSince, now, false), '5m');
  assert.equal(formatEvidencedElapsed(workingWithSince, now, true), '5 min');

  const workingWithoutSince: TeamPresence = { ...workingWithSince, since: null };
  assert.equal(formatEvidencedElapsed(workingWithoutSince, now, false), null);

  const idleWithSince: TeamPresence = { ...workingWithSince, state: 'ready' };
  assert.equal(formatEvidencedElapsed(idleWithSince, now, false), null);
});

test('isTelemetryStale flags working nodes with missing or old observedAt', () => {
  const now = Date.parse('2026-11-30T12:15:00Z');
  assert.equal(isTelemetryStale({ state: 'working', evidence: null, observedAt: '2026-11-30T12:14:00Z', since: null, location: null, detail: null }, now), false);
  assert.equal(isTelemetryStale({ state: 'working', evidence: null, observedAt: '2026-11-30T12:00:00Z', since: null, location: null, detail: null }, now), true);
  assert.equal(isTelemetryStale({ state: 'working', evidence: null, observedAt: null, since: null, location: null, detail: null }, now), true);
  assert.equal(isTelemetryStale({ state: 'ready', evidence: null, observedAt: null, since: null, location: null, detail: null }, now), false);
});

test('buildHelperTree preserves nested helper hierarchy (depth 1 -> depth 2) and active-first ordering', () => {
  const mgr = makeNode({ sessionId: 's-mgr', name: 'Board manager', mainId: 'main:mgr', depth: 0 });
  const h1 = makeNode({
    sessionId: 's-h1', name: 'Worker 1', parentId: 's-mgr', ownerId: 's-mgr', depth: 1,
    presence: { state: 'working', evidence: 'turn', observedAt: '2026-11-30T12:14:55Z', since: '2026-11-30T12:12:00Z', location: 'background', detail: null },
  });
  const h1Child = makeNode({
    sessionId: 's-h1-a', name: 'Sub-worker 1a', parentId: 's-h1', ownerId: 's-mgr', depth: 2,
    presence: { state: 'working', evidence: 'turn', observedAt: '2026-11-30T12:14:55Z', since: '2026-11-30T12:13:00Z', location: 'background', detail: null },
  });
  const h2Done = makeNode({
    sessionId: 's-h2', name: 'Finished worker', parentId: 's-mgr', ownerId: 's-mgr', depth: 1,
    presence: { state: 'finished', evidence: null, observedAt: null, since: null, location: null, detail: null },
  });
  const tree = buildHelperTree([mgr, h2Done, h1Child, h1], 's-mgr');
  assert.deepEqual(tree.map(x => [x.node.sessionId, x.level, x.active]), [
    ['s-h1', 1, true],
    ['s-h1-a', 2, true],
    ['s-h2', 1, false],
  ]);

  const tel = buildManagerTelemetry(mgr, [mgr, h2Done, h1Child, h1], Date.parse('2026-11-30T12:15:00Z'), false);
  assert.equal(tel.activeHelperCount, 2);
  assert.equal(tel.earlierHelperCount, 1);
  assert.equal(tel.elapsed, null);
});

test('groupT3ThreadsByProject groups strictly by projectId, masks private rows, and handles empty observer overview', () => {
  const emptyObserver: T3OverviewView = {
    engine: { state: 'connected' },
    scopes: [],
    canOperate: false,
    projects: [],
    threads: [],
    providers: [],
  };
  assert.deepEqual(groupT3ThreadsByProject(emptyObserver, {
    unassignedLabel: 'Unassigned', maskedLabel: 'Private', isPrivate: () => false,
  }), []);

  const overview: T3OverviewView = {
    engine: { state: 'connected' },
    scopes: ['orchestration:operate'],
    canOperate: true,
    projects: [{ id: 'p1', title: 'La Régie' }, { id: 'p2', title: 'Secret Repo' }],
    providers: [],
    threads: [
      { id: 't1', title: 'Ship W2', projectId: 'p1', projectName: 'La Régie', provider: 'codex', providerInstanceId: 'codex', model: 'gpt-6.2-astra', status: 'working', working: true, waitingForApproval: false, activeRunId: 'r1', updatedAt: null, createdAt: null, archived: false },
      { id: 't2', title: 'Needs Bash', projectId: 'p1', projectName: 'La Régie', provider: 'claude', providerInstanceId: 'claude', model: 'claude-opus-5-5', status: 'waiting', working: true, waitingForApproval: true, activeRunId: 'r2', updatedAt: null, createdAt: null, archived: false },
      { id: 't3', title: 'Secret Task', projectId: 'p2', projectName: 'Secret Repo', provider: 'gemini', providerInstanceId: 'gemini', model: null, status: 'idle', working: false, waitingForApproval: false, activeRunId: null, updatedAt: null, createdAt: null, archived: false },
      { id: 't4', title: 'Archived', projectId: 'p1', projectName: 'La Régie', provider: 'codex', providerInstanceId: null, model: null, status: 'idle', working: false, waitingForApproval: false, activeRunId: null, updatedAt: null, createdAt: null, archived: true },
    ],
  };

  const groups = groupT3ThreadsByProject(overview, {
    unassignedLabel: 'Unassigned',
    maskedLabel: 'Private conversation',
    isPrivate: fields => fields.some(f => Boolean(f && f.includes('Secret'))),
  });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].projectTitle, 'La Régie');
  assert.equal(groups[0].threads.length, 2);
  assert.equal(groups[0].approvalCount, 1);
  assert.equal(groups[1].projectTitle, 'Private conversation');
  assert.equal(groups[1].threads[0].displayTitle, 'Private conversation');
  assert.equal(groups[1].threads[0].masked, true);
});

test('buildHelperTree keeps a finished parent attached to its active child via branchActive', () => {
  const mgr = makeNode({ sessionId: 's-mgr', name: 'Manager', mainId: 'main:mgr', depth: 0 });
  const finishedParent = makeNode({
    sessionId: 's-p1', name: 'Delegator', parentId: 's-mgr', ownerId: 's-mgr', depth: 1,
    presence: { state: 'finished', evidence: null, observedAt: null, since: null, location: null, detail: null },
  });
  const activeChild = makeNode({
    sessionId: 's-c1', name: 'Active Leaf', parentId: 's-p1', ownerId: 's-mgr', depth: 2,
    presence: { state: 'working', evidence: 'turn', observedAt: '2026-11-30T12:14:55Z', since: '2026-11-30T12:12:00Z', location: 'background', detail: null },
  });
  const deadBranch = makeNode({
    sessionId: 's-p2', name: 'Done Branch', parentId: 's-mgr', ownerId: 's-mgr', depth: 1,
    presence: { state: 'finished', evidence: null, observedAt: null, since: null, location: null, detail: null },
  });
  const tree = buildHelperTree([mgr, deadBranch, activeChild, finishedParent], 's-mgr');
  assert.deepEqual(tree.map(x => [x.node.sessionId, x.level, x.active, x.branchActive]), [
    ['s-p1', 1, false, true],
    ['s-c1', 2, true, true],
    ['s-p2', 1, false, false],
  ]);
});
