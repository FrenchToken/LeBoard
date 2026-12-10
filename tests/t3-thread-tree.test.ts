import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import type { T3ThreadPref, T3ThreadSummary } from '../shared/t3-chat';
import {
  buildProjectDispatcherPrompt,
  buildT3ThreadTree,
  collectT3AncestorIds,
  formatShortModel,
} from '../src/lib/t3ThreadTree';
import { parseT3Shell } from '../server/t3-client';
import { createT3ThreadPrefsStore, t3ThreadPrefsApi } from '../server/t3-thread-prefs';
import { BoardStore } from '../server/store';

function makeThread(id: string, overrides: Partial<T3ThreadSummary> = {}): T3ThreadSummary {
  return {
    id,
    title: overrides.title ?? `Thread ${id}`,
    projectId: overrides.projectId !== undefined ? overrides.projectId : 'proj:alpha',
    projectName: overrides.projectName !== undefined ? overrides.projectName : 'Alpha Workspace',
    provider: overrides.provider !== undefined ? overrides.provider : 'claude',
    providerInstanceId: overrides.providerInstanceId ?? 'claudeAgent',
    model: overrides.model !== undefined ? overrides.model : 'claude-opus-5-5',
    status: overrides.status ?? 'idle',
    working: overrides.working ?? false,
    waitingForApproval: overrides.waitingForApproval ?? false,
    activeRunId: overrides.activeRunId ?? null,
    updatedAt: overrides.updatedAt ?? '2026-12-01T10:00:00Z',
    createdAt: overrides.createdAt ?? '2026-12-01T09:00:00Z',
    archived: overrides.archived ?? false,
    parentThreadId: overrides.parentThreadId ?? null,
    rootThreadId: overrides.rootThreadId ?? null,
    relationshipToParent: overrides.relationshipToParent ?? null,
    branch: overrides.branch ?? null,
    interactionMode: overrides.interactionMode ?? null,
    t3PinnedAt: overrides.t3PinnedAt ?? null,
  };
}

function makePref(threadId: string, overrides: Partial<T3ThreadPref> = {}): T3ThreadPref {
  return {
    threadId,
    pinned: overrides.pinned ?? false,
    pinnedAt: overrides.pinnedAt ?? null,
    projectMode: overrides.projectMode ?? false,
    customTitle: overrides.customTitle ?? null,
    archived: overrides.archived ?? false,
    parentOverride: overrides.parentOverride ?? null,
    updatedAt: overrides.updatedAt ?? '2026-12-01T10:00:00Z',
  };
}

test('buildT3ThreadTree builds recursive hierarchies and tracks descendant activity', () => {
  const threads = [
    makeThread('root', { title: 'Release Orchestrator', updatedAt: '2026-12-01T10:00:00Z' }),
    makeThread('sub1', { title: 'API Worker', parentThreadId: 'root', provider: 'codex', model: 'gpt-6.2-astra' }),
    makeThread('sub2', { title: 'UI Worker', parentThreadId: 'sub1', provider: 'gemini', model: 'gemini-4-neon-high', working: true, status: 'working' }),
    makeThread('sub3', { title: 'Approval Check', parentThreadId: 'sub2', working: true, waitingForApproval: true, status: 'waiting' }),
  ];

  const tree = buildT3ThreadTree(threads, {});
  assert.equal(tree.projectGroups.length, 1);
  const root = tree.projectGroups[0]!.nodes[0]!;
  assert.equal(root.thread.id, 'root');
  assert.equal(root.depth, 0);
  assert.equal(root.totalDescendants, 3);
  assert.equal(root.hasActiveDescendant, true);
  assert.equal(root.hasWaitingDescendant, true);
  assert.equal(root.children[0]!.thread.id, 'sub1');
  assert.equal(root.children[0]!.depth, 1);
  assert.equal(root.children[0]!.children[0]!.thread.id, 'sub2');
  assert.equal(root.children[0]!.children[0]!.depth, 2);
  assert.equal(root.children[0]!.children[0]!.children[0]!.thread.id, 'sub3');
  assert.equal(root.children[0]!.children[0]!.children[0]!.depth, 3);

  const ancestors = collectT3AncestorIds(tree.parentById, 'sub3');
  assert.deepEqual([...ancestors].sort(), ['root', 'sub1', 'sub2']);
});

test('buildT3ThreadTree breaks parent cycles safely without dropping threads', () => {
  const threads = [
    makeThread('a', { parentThreadId: 'b' }),
    makeThread('b', { parentThreadId: 'c' }),
    makeThread('c', { parentThreadId: 'a' }),
    makeThread('self', { parentThreadId: 'self' }),
  ];

  const tree = buildT3ThreadTree(threads, {});
  assert.equal(tree.nodeById.size, 4);
  assert.equal(tree.totalVisibleCount, 4);
  assert.equal(tree.parentById.has('self'), false);
});

test('buildT3ThreadTree separates pinnedProjects, pinnedThreads, and projectGroups with overrides', () => {
  const threads = [
    makeThread('disp', { title: 'Raw Dispatcher', projectId: 'proj:alpha', projectName: 'Alpha' }),
    makeThread('disp-child', { title: 'Codex Sub-agent', projectId: 'proj:alpha', projectName: 'Alpha', provider: 'codex', working: true }),
    makeThread('pin-one', { title: 'Pinned Review', projectId: 'proj:beta', projectName: 'Beta' }),
    makeThread('plain-idle', { title: 'Old Idle', projectId: 'proj:beta', projectName: 'Beta', updatedAt: '2026-12-01T08:00:00Z' }),
    makeThread('plain-active', { title: 'Live Task', projectId: 'proj:alpha', projectName: 'Alpha', working: true, updatedAt: '2026-12-01T09:00:00Z' }),
    makeThread('hidden-one', { title: 'Locally Archived', projectId: 'proj:alpha', projectName: 'Alpha' }),
  ];

  const prefs: Record<string, T3ThreadPref> = {
    disp: makePref('disp', { pinned: true, projectMode: true, pinnedAt: '2026-12-01T08:00:00Z', customTitle: 'Alpha Dispatcher' }),
    'disp-child': makePref('disp-child', { parentOverride: 'disp' }),
    'pin-one': makePref('pin-one', { pinned: true, pinnedAt: '2026-12-01T09:00:00Z' }),
    'hidden-one': makePref('hidden-one', { archived: true }),
  };

  const tree = buildT3ThreadTree(threads, prefs);
  assert.equal(tree.nodeById.has('hidden-one'), false);
  assert.equal(tree.pinnedProjects.length, 1);
  assert.equal(tree.pinnedProjects[0]!.effectiveTitle, 'Alpha Dispatcher');
  assert.equal(tree.pinnedProjects[0]!.children.length, 1);
  assert.equal(tree.pinnedProjects[0]!.children[0]!.thread.id, 'disp-child');
  assert.equal(tree.pinnedProjects[0]!.hasActiveDescendant, true);

  assert.equal(tree.pinnedThreads.length, 1);
  assert.equal(tree.pinnedThreads[0]!.thread.id, 'pin-one');

  // Active project Alpha comes before idle project Beta; pinned roots are not duplicated in projectGroups
  assert.equal(tree.projectGroups.length, 2);
  assert.equal(tree.projectGroups[0]!.projectId, 'proj:alpha');
  assert.deepEqual(tree.projectGroups[0]!.nodes.map(n => n.thread.id), ['plain-active']);
  assert.equal(tree.projectGroups[1]!.projectId, 'proj:beta');
  assert.deepEqual(tree.projectGroups[1]!.nodes.map(n => n.thread.id), ['plain-idle']);
});

test('buildT3ThreadTree preserves ancestor chain when a deep sub-agent matches filter, and supports flat mode', () => {
  const threads = [
    makeThread('parent', { title: 'Orchestrator', provider: 'claude', model: 'claude-opus-5-5' }),
    makeThread('mid', { title: 'Middle Layer', parentThreadId: 'parent', provider: 'claude' }),
    makeThread('leaf', { title: 'Special Nebula Check', parentThreadId: 'mid', provider: 'gemini', model: 'gemini-4-neon-high', working: true }),
    makeThread('other', { title: 'Unrelated Thread', provider: 'codex' }),
  ];

  const nestedMatch = buildT3ThreadTree(threads, {}, { query: 'nebula', nested: true });
  assert.equal(nestedMatch.projectGroups.length, 1);
  const root = nestedMatch.projectGroups[0]!.nodes[0]!;
  assert.equal(root.thread.id, 'parent');
  assert.equal(root.children[0]!.thread.id, 'mid');
  assert.equal(root.children[0]!.children[0]!.thread.id, 'leaf');

  const providerMatch = buildT3ThreadTree(threads, {}, { providerFilter: 'gemini', nested: true });
  assert.equal(providerMatch.projectGroups[0]!.nodes[0]!.thread.id, 'parent');
  assert.equal(providerMatch.projectGroups[0]!.nodes[0]!.children[0]!.children[0]!.thread.id, 'leaf');

  const flatMatch = buildT3ThreadTree(threads, {}, { providerFilter: 'gemini', nested: false });
  assert.deepEqual(flatMatch.projectGroups[0]!.nodes.map(n => n.thread.id), ['leaf']);
  assert.equal(flatMatch.projectGroups[0]!.nodes[0]!.children.length, 0);
});

test('parseT3Shell extracts lineage, branch, interactionMode, and t3PinnedAt', () => {
  const shell = parseT3Shell({
    projects: [{ id: 'p1', title: 'Synthetic Project' }],
    threads: [
      {
        id: 'thread:child-1',
        title: 'Child Task',
        projectId: 'p1',
        lineage: {
          parentThreadId: 'thread:root-1',
          rootThreadId: 'thread:root-1',
          relationshipToParent: 'subagent',
        },
        branch: 'feat/demo-branch',
        interactionMode: 'plan',
        pinnedAt: '2026-12-01T11:00:00Z',
        modelSelection: { provider: 'claudeAgent', model: 'claude-opus-5-5' },
      },
    ],
  });
  assert.equal(shell.threads.length, 1);
  const t = shell.threads[0]!;
  assert.equal(t.parentThreadId, 'thread:root-1');
  assert.equal(t.rootThreadId, 'thread:root-1');
  assert.equal(t.relationshipToParent, 'subagent');
  assert.equal(t.branch, 'feat/demo-branch');
  assert.equal(t.interactionMode, 'plan');
  assert.equal(t.t3PinnedAt, '2026-12-01T11:00:00Z');
});

test('buildProjectDispatcherPrompt and formatShortModel format clearly in FR and EN', () => {
  const frPrompt = buildProjectDispatcherPrompt('Refondre le module de recherche', true);
  assert.match(frPrompt, /MODE PROJET/i);
  assert.match(frPrompt, /sous-agents/i);
  assert.match(frPrompt, /Refondre le module de recherche/);

  const enPrompt = buildProjectDispatcherPrompt('Refactor search module', false);
  assert.match(enPrompt, /PROJECT MODE/i);
  assert.match(enPrompt, /sub-agents/i);
  assert.match(enPrompt, /Refactor search module/);

  assert.equal(formatShortModel('anthropic/claude-opus-5-5', 'claude'), 'claude-opus-5-5');
  assert.equal(formatShortModel(null, 'codex'), 'Codex');
});

test('t3ThreadPrefsApi enforces pinning/projectMode invariants and observer read-only rules', async () => {
  const store = new BoardStore(':memory:');
  try {
    const prefsStore = createT3ThreadPrefsStore({ store } as never);
    const app = new Hono();
    t3ThreadPrefsApi(app, prefsStore);

    const headers = { 'content-type': 'application/json', 'x-master-board-action': 'local' };

    // Setting projectMode: true automatically pins and assigns pinnedAt
    const r1 = await app.request('/api/t3/prefs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ threadId: 'thread:proj-1', projectMode: true, customTitle: 'Main Dispatcher' }),
    });
    assert.equal(r1.status, 200);
    const b1 = (await r1.json()) as { pref: T3ThreadPref; prefs: Record<string, T3ThreadPref> };
    assert.equal(b1.pref.projectMode, true);
    assert.equal(b1.pref.pinned, true);
    assert.ok(b1.pref.pinnedAt);
    assert.equal(b1.pref.customTitle, 'Main Dispatcher');

    // Setting pinned: false automatically clears projectMode and pinnedAt
    const r2 = await app.request('/api/t3/prefs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ threadId: 'thread:proj-1', pinned: false }),
    });
    assert.equal(r2.status, 200);
    const b2 = (await r2.json()) as { pref: T3ThreadPref };
    assert.equal(b2.pref.pinned, false);
    assert.equal(b2.pref.projectMode, false);
    assert.equal(b2.pref.pinnedAt, null);
    assert.equal(b2.pref.customTitle, 'Main Dispatcher');

    // Observer GET succeeds with 200, Observer POST fails with 403
    const obsGet = await app.request('/api/t3/prefs?observer=1');
    assert.equal(obsGet.status, 200);
    const obsPost = await app.request('/api/t3/prefs?observer=1', {
      method: 'POST',
      headers,
      body: JSON.stringify({ threadId: 'thread:proj-1', pinned: true }),
    });
    assert.equal(obsPost.status, 403);
  } finally {
    store.close();
  }
});
