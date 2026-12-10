import test from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueEntry } from '../shared/catalogue';
import {
  findTreeTrail,
  foldersOfModel,
  libraryTreeModel,
  TOPIC_SUBFOLDER_MIN_ENTRIES,
} from '../src/lib/libraryFolders';
import { DEFAULT_LIBRARY_DISPLAY, parseLibraryDisplay } from '../src/lib/libraryDisplay';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');

function makeEntry(key: string, overrides: Partial<CatalogueEntry> = {}): CatalogueEntry {
  return {
    key,
    store: 'page',
    id: key.replace(/^[^:]+:/, ''),
    title: `Title ${key}`,
    summary: '',
    project: 'helios',
    shelfProject: 'helios',
    purpose: 'explain',
    legacyKind: null,
    external: false,
    origin: 'work',
    topics: [],
    domains: [],
    lenses: [],
    ticketRefs: [],
    ticketTitles: {},
    ticketLabels: {},
    ticket: null,
    subjectTicket: null,
    otherTicketRefs: [],
    pullRequests: [],
    creator: { provider: 'claude', sessionId: 'claude:main' },
    lead: null,
    openCards: [],
    replacedBy: null,
    order: null,
    answered: 0,
    isLesson: false,
    isSynthesis: false,
    opensInLearn: false,
    at: '2026-11-29T12:00:00.000Z',
    createdAt: '2026-11-29T12:00:00.000Z',
    read: false,
    fresh: null,
    opens: 0,
    space: 'work',
    subject: { id: `sub:${key}`, title: 'General', ticketRef: null },
    tier: 'main',
    kind: 'explanation',
    reason: 'explain',
    private: false,
    archivedAt: null,
    kept: false,
    initiative: null,
    ...overrides,
  } as CatalogueEntry;
}

test('W5 project view keeps small kind buckets flat and auto-nests Notion topic subfolders on large buckets', () => {
  // Small project (4 explanations) stays flat at level 2 -> pages at level 3 (backward compatible with library-tree.ts)
  const smallRows = Array.from({ length: 4 }, (_, i) =>
    makeEntry(`page:small-${i}`, { project: 'atlas', shelfProject: 'atlas', topics: [i % 2 === 0 ? 'evals' : 'sandbox'] }),
  );
  // Large project (9 explanations across 2+ topics) auto-nests into topic subfolders
  const largeRows = [
    ...Array.from({ length: 4 }, (_, i) => makeEntry(`page:helios-evals-${i}`, { project: 'helios', shelfProject: 'helios', topics: ['evals'] })),
    ...Array.from({ length: 3 }, (_, i) => makeEntry(`page:helios-sandbox-${i}`, { project: 'helios', shelfProject: 'helios', topics: ['sandbox'] })),
    ...Array.from({ length: 2 }, (_, i) => makeEntry(`page:helios-misc-${i}`, { project: 'helios', shelfProject: 'helios', topics: [] })),
  ];
  assert.ok(largeRows.length >= TOPIC_SUBFOLDER_MIN_ENTRIES);

  const model = libraryTreeModel([...smallRows, ...largeRows], NOW, 'project');
  const atlas = model.roots.find((r) => r.key === 'project:atlas')!;
  const atlasExp = atlas.children.find((c) => c.kind === 'explanation')!;
  assert.equal(atlasExp.children.length, 0, 'small bucket stays flat');

  const helios = model.roots.find((r) => r.key === 'project:helios')!;
  const heliosExp = helios.children.find((c) => c.kind === 'explanation')!;
  assert.equal(heliosExp.children.length, 3, 'large bucket splits into Evals, Sandbox, and Other topics');
  assert.deepEqual(
    heliosExp.children.map((c) => c.key),
    ['project:helios/explanation/topic:evals', 'project:helios/explanation/topic:sandbox', 'project:helios/explanation/other'],
  );

  // Multi-depth auto-reveal & breadcrumbs
  const path = foldersOfModel(model, 'page:helios-sandbox-1');
  assert.deepEqual(path, ['project:helios', 'project:helios/explanation', 'project:helios/explanation/topic:sandbox']);
  const trail = findTreeTrail(model.roots, 'project:helios/explanation/topic:sandbox');
  assert.equal(trail.length, 3);
});

test('W5 agent view groups by standing lead and provider, then project', () => {
  const rows = [
    makeEntry('page:coach-1', { project: 'master-board', shelfProject: 'master-board', lead: { provider: 'claude', sessionId: 'claude:coach', label: 'Coach' } }),
    makeEntry('page:coach-2', { project: 'helios', shelfProject: 'helios', lead: { provider: 'claude', sessionId: 'claude:coach', label: 'Coach' } }),
    makeEntry('page:codex-1', { project: 'helios', shelfProject: 'helios', creator: { provider: 'codex', sessionId: 'codex:1' } }),
    makeEntry('page:gemini-1', { project: 'helios', shelfProject: 'helios', creator: { provider: 'gemini', sessionId: 'gemini:1' } }),
    makeEntry('page:unknown-1', { project: 'helios', shelfProject: 'helios', creator: null }),
  ];

  const model = libraryTreeModel(rows, NOW, 'agent');
  const keys = model.roots.map((r) => r.key);
  assert.ok(keys.includes('agent:lead:coach'));
  assert.ok(keys.includes('agent:provider:codex'));
  assert.ok(keys.includes('agent:provider:gemini'));
  assert.ok(keys.includes('agent:unknown'));

  const coach = model.roots.find((r) => r.key === 'agent:lead:coach')!;
  assert.equal(coach.children.length, 2, 'Coach splits into its 2 projects');
});

test('W5 courses and deep-dives views filter cleanly and group by project/domain and topic', () => {
  const rows = [
    makeEntry('course:rl-1', { store: 'course', kind: 'course', purpose: 'teach', project: null, shelfProject: null, domains: ['ml'], topics: ['evals'] }),
    makeEntry('page:lesson-1', { isLesson: true, kind: 'explanation', purpose: 'teach', project: 'helios', shelfProject: 'helios', topics: ['sandbox'] }),
    makeEntry('page:deep-1', { kind: 'explanation', purpose: 'explain', project: 'helios', shelfProject: 'helios', topics: ['sandbox'] }),
    makeEntry('page:deep-2', { kind: 'explanation', purpose: 'consolidate', project: 'helios', shelfProject: 'helios', topics: ['sandbox'] }),
    makeEntry('page:deep-3', { kind: 'explanation', purpose: 'explain', project: 'helios', shelfProject: 'helios', topics: ['evals'] }),
    makeEntry('page:deep-4', { kind: 'explanation', purpose: 'explain', project: 'helios', shelfProject: 'helios', topics: ['evals'] }),
    makeEntry('page:pr-walk', { kind: 'explanation', title: 'PR #646 Ambition 4D', project: 'helios', shelfProject: 'helios' }),
    makeEntry('page:notes-1', { kind: 'explanation', reason: 'work-notes', project: 'helios', shelfProject: 'helios' }),
    makeEntry('page:decision-1', { kind: 'decision', purpose: 'decide', project: 'helios', shelfProject: 'helios' }),
  ];

  const courses = libraryTreeModel(rows, NOW, 'courses');
  assert.equal(courses.total, 2, 'courses view includes course store + isLesson');
  assert.ok(courses.roots.some((r) => r.key === 'courses:domain:ml'));
  assert.ok(courses.roots.some((r) => r.key === 'courses:project:helios'));

  const deepDives = libraryTreeModel(rows, NOW, 'deep-dives');
  assert.equal(deepDives.total, 5, 'deep-dives excludes PR walkthroughs, work-notes, decisions, and courses');
  const heliosDeep = deepDives.roots.find((r) => r.key === 'deep/project:helios')!;
  assert.equal(heliosDeep.children.length, 2, 'deep-dives groups Helios into Sandbox & Evals topic subfolders');

  const byKind = libraryTreeModel(rows, NOW, 'kind');
  assert.deepEqual(byKind.roots.map((r) => r.kind), ['decision', 'explanation', 'course', 'record']);
});

test('W5 privacy: private entries never leak topic, project, or lead names into folder labels when !reveal', () => {
  const rows = [
    ...Array.from({ length: 6 }, (_, i) =>
      makeEntry(`page:pub-${i}`, { project: 'helios', shelfProject: 'helios', topics: [i < 3 ? 'evals' : 'sandbox'] }),
    ),
    makeEntry('page:priv-entry', {
      project: 'helios',
      shelfProject: 'helios',
      private: true,
      topics: ["secret-zephyr-zephyr"],
      subject: { id: 'sub:priv', title: "Secret zephyr Salary", ticketRef: null },
      lead: { provider: 'claude', sessionId: 'claude:priv', label: "Secret zephyr Agent" },
    }),
    makeEntry('page:priv-proj', {
      project: null,
      shelfProject: null,
      localProjects: [{ id: 'p-secret', slug: "secret-zephyr", title: "Secret zephyr", private: true }],
      topics: ['secret-topic'],
    }),
  ];

  for (const view of ['project', 'agent', 'deep-dives', 'kind'] as const) {
    const model = libraryTreeModel(rows, NOW, view, { reveal: false });
    const serialized = JSON.stringify(model.roots.map((r) => ({
      key: r.key,
      label: r.label,
      children: r.children.map((c) => ({
        key: c.key,
        label: c.label,
        children: c.children.map((g) => ({ key: g.key, label: g.label })),
      })),
    })));
    assert.ok(!serialized.includes('Secret'), `${view}: no private label leaked into folder tree`);
    assert.ok(!serialized.includes("secret-zephyr-zephyr"), `${view}: no private topic leaked into folder keys`);
  }
});

test('W5 parseLibraryDisplay persists valid treeView and defaults safely while keeping v=3', () => {
  assert.equal(DEFAULT_LIBRARY_DISPLAY.v, 3);
  assert.equal(DEFAULT_LIBRARY_DISPLAY.treeView, 'project');
  assert.equal(parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'tree', treeView: 'deep-dives' })).treeView, 'deep-dives');
  assert.equal(parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'tree', treeView: 'bogus' })).treeView, 'project');
  assert.equal(parseLibraryDisplay(JSON.stringify({ v: 3, mode: 'table' })).v, 3);
});

test('Astra P1: private words never survive into folder keys (topic/domain/local project) and masked rows never identify their agent', () => {
  const redact = (raw: string) => (/secretcorp/i.test(raw) ? null : raw);
  const entries: CatalogueEntry[] = [
    makeEntry('page:p1', {
      title: "SecretCorp zephyr prep",
      lead: { provider: 'claude', sessionId: 's-u42', label: 'UniqueAgent42' },
      localProjects: [{ id: 'board:secretcorp-1', slug: 'secretcorp', title: 'General Notes', private: false }],
      topics: ['secretcorp-topic'],
      domains: ['secretcorp-domain'],
    }),
    makeEntry('page:p2', {
      title: 'Public architecture notes',
      lead: { provider: 'claude', sessionId: 's-bld', label: 'Builder' },
      localProjects: [{ id: 'board:secretcorp-2', slug: 'secretcorp-2', title: 'Harmless Title', private: false }],
      topics: ['secretcorp-topic'],
      domains: ['secretcorp-domain'],
    }),
  ];

  const isEntryPrivate = (e: CatalogueEntry) => /secretcorp/i.test(e.title);

  // 1. Agent view: masked entry (p1) goes into opaque private bucket, NOT UniqueAgent42!
  const agentModel = libraryTreeModel(entries, NOW, 'agent', { reveal: false, redactLabel: redact, isEntryPrivate });
  const agentKeys = agentModel.roots.map(r => r.key);
  assert.equal(agentKeys.some(k => /uniqueagent42/i.test(k)), false, 'masked row does not create named agent folder');
  assert.ok(agentKeys.includes('private'), 'masked row falls into opaque private bucket');

  // 2. Project view: local project whose raw ID contains private word (even if title is harmless) merges into private bucket
  const projModel = libraryTreeModel(entries, NOW, 'project', { reveal: false, redactLabel: redact, isEntryPrivate });
  const allKeys: string[] = [];
  const collect = (nodes: typeof projModel.roots) => {
    for (const n of nodes) { allKeys.push(n.key); collect(n.children); }
  };
  collect(projModel.roots);
  assert.equal(allKeys.some(k => /secretcorp/i.test(k)), false, 'no folder key contains private word');
  assert.ok(allKeys.includes('private'));

  // 3. Courses view: private domain ID never leaks into key
  const courseEntries: CatalogueEntry[] = [
    makeEntry('course:c1', { store: 'course', title: 'Public ML Course', domains: ['secretcorp-domain'], purpose: 'teach' }),
    makeEntry('page:l1', { isLesson: true, title: 'Lesson 1: Attention', domains: ['ml'], purpose: 'teach' }),
  ];
  const courseModel = libraryTreeModel(courseEntries, NOW, 'courses', { reveal: false, redactLabel: redact, isEntryPrivate });
  const courseKeys = courseModel.roots.map(r => r.key);
  assert.equal(courseKeys.some(k => /secretcorp/i.test(k)), false, 'courses domain key never leaks private word');
  assert.equal(courseModel.total, 2, 'courses view retains both store===course and isLesson entries');
});
