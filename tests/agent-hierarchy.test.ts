import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TeamNode } from '../shared/agents-team';
import {
  buildAgentForest,
  collectAncestorIds,
  countNestedBranches,
  filterAgentForest,
  forestHasNestedChildren,
  groupAgentsByProject,
  isActiveNode,
  isScratchProject,
  nodeMatchesQuery,
  resolveProjectTag,
} from '../src/lib/agentHierarchy';

const makeNode = (
  sessionId: string,
  overrides: Partial<TeamNode> = {},
): TeamNode => ({
  sessionId,
  name: overrides.name ?? sessionId,
  task: overrides.task ?? null,
  mainId: overrides.mainId ?? null,
  parentId: overrides.parentId ?? null,
  ownerId: overrides.ownerId ?? null,
  depth: overrides.depth ?? 0,
  createdAt: overrides.createdAt ?? '2026-11-30T10:00:00Z',
  lastActivityAt: overrides.lastActivityAt ?? overrides.createdAt ?? '2026-11-30T10:00:00Z',
  presence: overrides.presence ?? {
    state: 'ready',
    evidence: null,
    observedAt: '2026-11-30T10:00:00Z',
    since: '2026-11-30T10:00:00Z',
    location: null,
    detail: null,
  },
  appearance: { colour: 'oat', accessory: 'none' },
  cardIds: [],
  familyCardIds: [],
  taskOnly: false,
  background: overrides.background ?? false,
  project: overrides.project ?? null,
  assignmentActive: overrides.assignmentActive ?? false,
});

test('buildAgentForest nests sub-agents recursively to arbitrary depth (agent -> sub -> sub-sub -> sub-sub-sub)', () => {
  const nodes = [
    makeNode('root', { name: 'Orchestrator', mainId: 'coach' }),
    makeNode('sub1', { name: 'Sub 1', parentId: 'root', ownerId: 'root', depth: 1 }),
    makeNode('sub2', { name: 'Sub 2', parentId: 'sub1', ownerId: 'root', depth: 2 }),
    makeNode('sub3', {
      name: 'Sub 3 working',
      parentId: 'sub2',
      ownerId: 'root',
      depth: 3,
      presence: { state: 'working', evidence: null, observedAt: '2026-11-30T12:00:00Z', since: '2026-11-30T12:00:00Z', location: 'terminal', detail: null },
    }),
  ];

  const forest = buildAgentForest(nodes, { nested: true });
  assert.equal(forest.length, 1);
  assert.equal(forest[0].node.sessionId, 'root');
  assert.equal(forest[0].totalCount, 4);
  assert.equal(forest[0].activeCount, 1);
  assert.equal(forest[0].children[0].node.sessionId, 'sub1');
  assert.equal(forest[0].children[0].depth, 1);
  assert.equal(forest[0].children[0].children[0].node.sessionId, 'sub2');
  assert.equal(forest[0].children[0].children[0].depth, 2);
  assert.equal(forest[0].children[0].children[0].children[0].node.sessionId, 'sub3');
  assert.equal(forest[0].children[0].children[0].children[0].depth, 3);

  assert.equal(forestHasNestedChildren(forest), true);
  assert.equal(countNestedBranches(forest), 3);

  const ancestors = collectAncestorIds(forest, 'sub3');
  assert.deepEqual([...ancestors].sort(), ['root', 'sub1', 'sub2']);
});

test('buildAgentForest breaks cycles safely without losing nodes', () => {
  const nodes = [
    makeNode('a', { parentId: 'b' }),
    makeNode('b', { parentId: 'a' }),
    makeNode('c', { parentId: 'b' }),
  ];
  const forest = buildAgentForest(nodes, { nested: true });
  const total = forest.reduce((acc, r) => acc + r.totalCount, 0);
  assert.equal(total, 3);
});

test('buildAgentForest flat mode returns all nodes at depth 0', () => {
  const nodes = [
    makeNode('root'),
    makeNode('child', { parentId: 'root' }),
    makeNode('grandchild', { parentId: 'child' }),
  ];
  const flat = buildAgentForest(nodes, { nested: false });
  assert.equal(flat.length, 3);
  assert.ok(flat.every(n => n.depth === 0 && n.children.length === 0));
  assert.equal(forestHasNestedChildren(flat), false);
  assert.equal(countNestedBranches(flat), 0);
});

test('groupAgentsByProject groups by project, nests sub-agents inside each project, folds scratch, and masks private', () => {
  const nodes = [
    makeNode('p1-root', { project: 'board-core', lastActivityAt: '2026-11-30T10:00:00Z' }),
    makeNode('p1-sub', { project: 'board-core', parentId: 'p1-root', lastActivityAt: '2026-11-30T10:05:00Z' }),
    makeNode('p1-sub2', { project: 'board-core', parentId: 'p1-sub', lastActivityAt: '2026-11-30T10:10:00Z' }),
    makeNode('p1-owner-helper', { project: 'board-core', ownerId: 'p1-root', lastActivityAt: '2026-11-30T10:02:00Z' }),
    makeNode('p2-live', {
      project: 'alpha-app',
      lastActivityAt: '2026-11-30T09:00:00Z',
      presence: { state: 'working', evidence: null, observedAt: '2026-11-30T09:00:00Z', since: '2026-11-30T09:00:00Z', location: 'terminal', detail: null },
    }),
    makeNode('scratch-1', { project: 'scratch-2026-11-07-000edf' }),
    makeNode('priv-1', { project: 'private-vault' }),
    makeNode('bg-1', { project: 'board-core', background: true }),
  ];

  const { projects, scratch } = groupAgentsByProject(nodes, {
    nested: true,
    reveal: false,
    isPrivateProject: name => name === 'private-vault',
    privateLabel: 'Projet privé',
    scratchLabel: 'Brouillons & tests',
  });

  // Active project ('alpha-app') comes before idle ('board-core')
  assert.equal(projects[0].label, 'alpha-app');
  assert.equal(projects[0].activeCount, 1);

  const core = projects.find(p => p.label === 'board-core')!;
  assert.equal(core.totalCount, 4, 'background node excluded');
  assert.equal(core.roots.length, 1, 'ownerId helper nests under same-project owner');
  const subBranch = core.roots[0].children.find(c => c.node.sessionId === 'p1-sub')!;
  assert.equal(subBranch.children[0].node.sessionId, 'p1-sub2');

  // Private project masked
  const priv = projects.find(p => p.isPrivate)!;
  assert.equal(priv.label, 'Projet privé');
  assert.equal(priv.rawProject, null);

  // Scratch folded separately
  assert.ok(scratch);
  assert.equal(scratch!.totalCount, 1);
  assert.equal(isScratchProject('scratch-2026-11-07-000edf'), true);
  assert.equal(isScratchProject('board-core'), false);
});

test('filterAgentForest preserves ancestor chain when only a deep child is active', () => {
  const nodes = [
    makeNode('parent'),
    makeNode('child', { parentId: 'parent' }),
    makeNode('grandchild', {
      parentId: 'child',
      presence: { state: 'waiting', evidence: null, observedAt: '2026-11-30T11:00:00Z', since: '2026-11-30T11:00:00Z', location: null, detail: null },
    }),
    makeNode('idle-sibling', { parentId: 'parent' }),
  ];
  const forest = buildAgentForest(nodes, { nested: true });
  const activeOnly = filterAgentForest(forest, isActiveNode);
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0].node.sessionId, 'parent');
  assert.equal(activeOnly[0].children.length, 1);
  assert.equal(activeOnly[0].children[0].node.sessionId, 'child');
  assert.equal(activeOnly[0].children[0].children[0].node.sessionId, 'grandchild');
  assert.equal(activeOnly[0].totalCount, 3);
});

test('resolveProjectTag surfaces cross-project sub-agents, suppresses duplicate parent tags, and masks private projects', () => {
  const opts = {
    reveal: false,
    isPrivateProject: (name: string) => name === 'private-vault',
    privateLabel: 'Projet privé',
    scratchLabel: 'Brouillon',
  };

  // Root node with a project displays its tag
  assert.deepEqual(
    resolveProjectTag(makeNode('r1', { project: 'alpha-app' }), undefined, opts),
    { label: 'alpha-app', isPrivate: false, isScratch: false },
  );

  // Same-project child suppresses duplicate tag
  assert.equal(
    resolveProjectTag(makeNode('c1', { project: 'alpha-app' }), 'alpha-app', opts),
    null,
  );

  // Cross-project sub-agent displays its distinct project tag
  assert.deepEqual(
    resolveProjectTag(makeNode('c2', { project: 'beta-service' }), 'alpha-app', opts),
    { label: 'beta-service', isPrivate: false, isScratch: false },
  );

  // Private project masked when reveal is false, shown when reveal is true
  assert.deepEqual(
    resolveProjectTag(makeNode('c3', { project: 'private-vault' }), 'alpha-app', opts),
    { label: 'Projet privé', isPrivate: true, isScratch: false },
  );
  assert.deepEqual(
    resolveProjectTag(makeNode('c3', { project: 'private-vault' }), 'alpha-app', { ...opts, reveal: true }),
    { label: 'private-vault', isPrivate: false, isScratch: false },
  );

  // Scratch project uses clean label instead of raw run id
  assert.deepEqual(
    resolveProjectTag(makeNode('c4', { project: 'scratch-2026-11-30-abc' }), null, opts),
    { label: 'Brouillon', isPrivate: false, isScratch: true },
  );

  // Unassigned node produces null
  assert.equal(resolveProjectTag(makeNode('c5', { project: null }), null, opts), null);
});

test('nodeMatchesQuery hides private project names when reveal is false', () => {
  const node = makeNode('p1', { name: 'Worker', project: 'private-vault' });
  const isPrivate = (name: string) => name === 'private-vault';

  assert.equal(nodeMatchesQuery(node, 'vault', { reveal: false, isPrivateProject: isPrivate }), false);
  assert.equal(nodeMatchesQuery(node, 'vault', { reveal: true, isPrivateProject: isPrivate }), true);
  assert.equal(nodeMatchesQuery(node, 'worker', { reveal: false, isPrivateProject: isPrivate }), true);
});
