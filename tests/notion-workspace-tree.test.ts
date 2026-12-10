import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WORKSPACE_TEMPLATES,
  WORKSPACE_TEMPLATE_IDS,
  buildSidebarProjectGroups,
  buildTemplateDocument,
  buildWorkspacePageTree,
  canReparentPage,
  compareWorkspaceSiblings,
  computeSiblingOrder,
  normalizeWorkspaceIcon,
  type SidebarLocalProjectInput,
} from '../shared/workspace-templates';
import { DisplayValuesSchema } from '../shared/display-preferences';
import type { CatalogueEntry } from '../shared/catalogue';
import { CatalogueFacts } from '../server/catalogue-facts';
import { Catalogue, RefileError, buildEntries } from '../server/catalogue';
import { DisplayPreferences } from '../server/display-preferences';
import { createApi } from '../server/app';
import { OBSERVER_GET_ROUTES } from '../server/observer-filter';
import type { BoardService } from '../server/service';
import {
  DEFAULT_WORKSPACE_SIDEBAR,
  WORKSPACE_SIDEBAR_KEY,
  WorkspaceSidebarStore,
  parseWorkspaceSidebarPreferences,
  serializeWorkspaceSidebarPreferences,
} from '../src/lib/workspaceSidebar';
import { SidebarPreferenceStore, SIDEBAR_KEY } from '../src/lib/sidebarPreferences';

class MemoryStorage {
  items = new Map<string, string>();
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, value); }
  removeItem(key: string) { this.items.delete(key); }
}

function stubEntry(partial: Partial<CatalogueEntry> & { key: string; id: string; title: string }): CatalogueEntry {
  return {
    store: 'artifact',
    summary: '',
    at: '2026-12-01T10:00:00Z',
    createdAt: '2026-12-01T10:00:00Z',
    read: false,
    hasVideo: false,
    space: 'work',
    subject: { id: 'sub', title: 'Sub', ticketRef: null },
    tier: 'main',
    kind: 'explanation',
    purpose: 'explain',
    origin: 'work',
    lead: null,
    reason: 'explanation',
    line: partial.title,
    startHere: false,
    lenses: ['work'],
    domains: [],
    topics: [],
    project: 'master-board',
    shelfProject: 'master-board',
    private: false,
    ticket: null,
    subjectTicket: null,
    otherTicketRefs: [],
    openCards: [],
    replacedBy: null,
    order: null,
    answered: 0,
    isLesson: false,
    pullRequests: [],
    fresh: 'new',
    opens: 0,
    lastOpenedAt: null,
    rating: null,
    url: `/bibliotheque/${partial.id}?read=1`,
    creator: null,
    opensInLearn: false,
    localProjects: [],
    folderPath: null,
    parentKey: null,
    icon: null,
    sortOrder: null,
    ...partial,
  };
}

/* ───────────── 1. Starter templates & icon normalization ───────────── */

test('optional starter templates cover blank, spec, audit, project-home and work-tracker in FR and EN', () => {
  assert.deepEqual([...WORKSPACE_TEMPLATE_IDS], ['blank', 'spec', 'audit', 'project-home', 'work-tracker']);
  assert.equal(WORKSPACE_TEMPLATES.length, 5);

  for (const id of WORKSPACE_TEMPLATE_IDS) {
    const frDoc = buildTemplateDocument(id, 'Architecture V2', 'fr');
    const enDoc = buildTemplateDocument(id, 'Architecture V2', 'en');
    assert.ok(frDoc.blocks.length >= 1, `fr template ${id} has blocks`);
    assert.ok(enDoc.blocks.length >= 1, `en template ${id} has blocks`);
    if (id !== 'blank') {
      assert.ok(frDoc.blocks.some(b => b.type === 'heading'), `template ${id} includes section headings`);
      assert.ok(enDoc.blocks.some(b => b.type === 'heading'), `EN template ${id} includes section headings`);
    }
  }

  // Explicit custom markdown overrides starter boilerplate without imposing cages
  const custom = buildTemplateDocument('spec', 'Freeform', 'fr', 'My lead', '# Custom body\nFree text');
  assert.equal(custom.blocks.length, 1);
  assert.equal(custom.blocks[0].type, 'text');
  assert.equal(custom.lead, 'My lead');
});

test('normalizeWorkspaceIcon keeps emojis and strips unsafe characters and control bytes', () => {
  assert.equal(normalizeWorkspaceIcon('🚀'), '🚀');
  assert.equal(normalizeWorkspaceIcon('  🧠  '), '🧠');
  assert.equal(normalizeWorkspaceIcon('<script>alert(1)</script>'), 'script');
  assert.equal(normalizeWorkspaceIcon('   \u0000\u001f  '), null);
  assert.equal(normalizeWorkspaceIcon(null), null);
});

/* ───────────── 2. Recursive Notion tree, sibling ordering, cycle safety & privacy ───────────── */

test('buildWorkspacePageTree builds arbitrary nesting, respects sortOrder, breaks cycles, and masks private entries', () => {
  const rootB = stubEntry({ key: 'artifact:b', id: 'b', title: 'Roadmap', sortOrder: 20, icon: '🗺️' });
  const rootA = stubEntry({ key: 'artifact:a', id: 'a', title: 'Home', sortOrder: 10, icon: '🏠' });
  const child1 = stubEntry({ key: 'artifact:a-1', id: 'a-1', title: 'Spec', parentKey: 'artifact:a', sortOrder: 10 });
  const grandChild = stubEntry({ key: 'artifact:a-1-1', id: 'a-1-1', title: 'Details', parentKey: 'artifact:a-1' });
  const child2 = stubEntry({ key: 'artifact:a-2', id: 'a-2', title: 'Audit', parentKey: 'artifact:a', sortOrder: 20 });
  const cycle1 = stubEntry({ key: 'artifact:c1', id: 'c1', title: 'Cycle 1', parentKey: 'artifact:c2', sortOrder: 30 });
  const cycle2 = stubEntry({ key: 'artifact:c2', id: 'c2', title: 'Cycle 2', parentKey: 'artifact:c1', sortOrder: 40 });
  const secret = stubEntry({ key: 'artifact:secret', id: 'secret', title: 'Private Notes', private: true, space: 'private' });
  const archived = stubEntry({ key: 'artifact:old', id: 'old', title: 'Old Page', archivedAt: '2026-11-01T00:00:00Z' });
  const course = stubEntry({ key: 'course:ml', id: 'ml', store: 'course', title: 'Course' });

  const tree = buildWorkspacePageTree([rootB, rootA, child2, grandChild, child1, cycle1, cycle2, secret, archived, course]);
  const rootKeys = tree.map(n => n.entry.key);
  assert.equal(rootKeys[0], 'artifact:a', 'sortOrder 10 comes before 20');
  assert.equal(rootKeys[1], 'artifact:b');
  assert.ok(!rootKeys.includes('artifact:secret'), 'private entry is excluded from workspace tree');
  assert.ok(!rootKeys.includes('artifact:old'), 'archived entry is excluded');
  assert.ok(!rootKeys.includes('course:ml'), 'course entry is excluded');

  // Deep nesting preserved
  const homeNode = tree[0];
  assert.deepEqual(homeNode.children.map(c => c.entry.key), ['artifact:a-1', 'artifact:a-2']);
  assert.deepEqual(homeNode.children[0].children.map(c => c.entry.key), ['artifact:a-1-1']);
  assert.equal(homeNode.children[0].children[0].depth, 2);

  // Cycles are safely broken and both nodes survive without infinite recursion
  const flattened: string[] = [];
  const walk = (nodes: typeof tree) => {
    for (const n of nodes) {
      flattened.push(n.entry.key);
      walk(n.children);
    }
  };
  walk(tree);
  assert.ok(flattened.includes('artifact:c1'));
  assert.ok(flattened.includes('artifact:c2'));
  assert.equal(new Set(flattened).size, flattened.length, 'every page appears exactly once');
});

test('canReparentPage prevents self-parenting and ancestor cycles, and computeSiblingOrder computes exact order', () => {
  const entries = [
    { key: 'artifact:root', parentKey: null },
    { key: 'artifact:child', parentKey: 'artifact:root' },
    { key: 'artifact:grand', parentKey: 'artifact:child' },
    { key: 'artifact:other', parentKey: null },
  ];
  assert.equal(canReparentPage(entries, 'artifact:root', 'artifact:root'), false);
  assert.equal(canReparentPage(entries, 'artifact:root', 'artifact:grand'), false);
  assert.equal(canReparentPage(entries, 'artifact:grand', 'artifact:other'), true);
  assert.equal(canReparentPage(entries, 'artifact:grand', null), true);

  assert.deepEqual(
    computeSiblingOrder(['artifact:a', 'artifact:b', 'artifact:c'], 'artifact:c', 'artifact:a', 'before'),
    ['artifact:c', 'artifact:a', 'artifact:b'],
  );
  assert.deepEqual(
    computeSiblingOrder(['artifact:a', 'artifact:b', 'artifact:c'], 'artifact:a', 'artifact:b', 'after'),
    ['artifact:b', 'artifact:a', 'artifact:c'],
  );
  // Moving an item in from another parent
  assert.deepEqual(
    computeSiblingOrder(['artifact:a', 'artifact:b'], 'artifact:x', 'artifact:b', 'before'),
    ['artifact:a', 'artifact:x', 'artifact:b'],
  );
});

/* ───────────── 3. Server CatalogueFacts + CatalogueService organize & reorderSiblings ───────────── */

test('CatalogueFacts & CatalogueService persist customTitle, icon, sortOrder, nesting and reject cycles/private targets', async () => {
  const db = new DatabaseSync(':memory:');
  const facts = new CatalogueFacts(db);

  const artifacts = [
    {
      id: 'home', title: 'Original Home', summary: 'Home', kind: 'doc', purpose: 'explain', project: 'master-board',
      origin: { kind: 'work' as const }, links: [], conceptIds: [], registeredAt: '2026-12-01T10:00:00Z',
      createdAt: '2026-12-01T10:00:00Z', readAt: null, revision: 'r1', boardDocument: true, stored: true,
      externalUrl: null, creator: null, warnings: [], position: null, questionCount: 0,
    },
    {
      id: 'child', title: 'Child Spec', summary: 'Spec', kind: 'doc', purpose: 'explain', project: 'master-board',
      origin: { kind: 'work' as const }, links: [], conceptIds: [], registeredAt: '2026-12-01T11:00:00Z',
      createdAt: '2026-12-01T11:00:00Z', readAt: null, revision: 'r1', boardDocument: true, stored: true,
      externalUrl: null, creator: null, warnings: [], position: null, questionCount: 0,
    },
    {
      id: 'sibling', title: 'Sibling Page', summary: 'Sib', kind: 'doc', purpose: 'explain', project: 'master-board',
      origin: { kind: 'work' as const }, links: [], conceptIds: [], registeredAt: '2026-12-01T12:00:00Z',
      createdAt: '2026-12-01T12:00:00Z', readAt: null, revision: 'r1', boardDocument: true, stored: true,
      externalUrl: null, creator: null, warnings: [], position: null, questionCount: 0,
    },
    {
      id: 'secret', title: "zephyr Plan", summary: 'Private', kind: 'doc', purpose: 'explain', project: 'career',
      origin: { kind: 'work' as const }, links: [], conceptIds: [], registeredAt: '2026-12-01T12:00:00Z',
      createdAt: '2026-12-01T12:00:00Z', readAt: null, revision: 'r1', boardDocument: true, stored: true,
      externalUrl: null, creator: null, warnings: [], position: null, questionCount: 0,
    },
  ];

  const service = new Catalogue(
    {
      pages: () => [],
      artifacts: () => artifacts as never,
      paths: () => [],
      requests: () => [],
      tickets: async () => [],
      names: async () => new Map(),
      pageHtml: () => '',
      documentText: () => ({ fields: [], hasVideo: false, html: null }),
      origin: () => 'http://127.0.0.1:47831',
    },
    facts,
  );

  // Rename + set emoji icon
  const renamed = await service.organize('artifact:home', { customTitle: 'Workspace HQ', icon: '🚀' });
  assert.equal(renamed.title, 'Workspace HQ');
  assert.equal(renamed.icon, '🚀');
  assert.equal(renamed.line, 'Workspace HQ');

  // Nest child under home
  const nested = await service.organize('artifact:child', { parentKey: 'artifact:home', icon: '📐' });
  assert.equal(nested.parentKey, 'artifact:home');
  assert.equal(nested.icon, '📐');

  // Reject cycle: moving home under its child must fail with 409 CATALOGUE_PARENT_CYCLE
  await assert.rejects(
    () => service.organize('artifact:home', { parentKey: 'artifact:child' }),
    (err: unknown) => err instanceof RefileError && err.code === 'CATALOGUE_PARENT_CYCLE' && err.status === 409,
  );

  // Reject mutating a private entry (403)
  await assert.rejects(
    () => service.organize('artifact:secret', { customTitle: 'Hacked' }),
    (err: unknown) => err instanceof RefileError && err.code === 'CATALOGUE_ENTRY_PRIVATE' && err.status === 403,
  );

  // Batch reorder siblings under artifact:home (moves sibling under home and puts it BEFORE child)
  const reordered = await service.reorderSiblings('artifact:home', ['artifact:sibling', 'artifact:child']);
  assert.deepEqual(reordered.map(e => [e.key, e.parentKey, e.sortOrder]), [
    ['artifact:sibling', 'artifact:home', 10],
    ['artifact:child', 'artifact:home', 20],
  ]);

  // Verify buildEntries reflects sortOrder and compareWorkspaceSiblings respects it
  const built = buildEntries({
    pages: [],
    artifacts: artifacts as never,
    paths: [],
    requests: [],
    tickets: [],
    facts: facts.list(),
  });
  const kids = built.filter(e => e.parentKey === 'artifact:home').sort(compareWorkspaceSiblings);
  assert.deepEqual(kids.map(e => e.key), ['artifact:sibling', 'artifact:child']);
});

/* ───────────── 4. Full Sidebar Customization Store & Persistence Schema ───────────── */

test('WorkspaceSidebarStore supports pinning, reordering, section visibility/reordering, presets and persistence', () => {
  const storage = new MemoryStorage();
  const events = new EventTarget();
  const store = new WorkspaceSidebarStore(() => storage, () => events);

  assert.deepEqual(store.getSnapshot(), DEFAULT_WORKSPACE_SIDEBAR);

  // Pin & reorder pages
  store.pinPage('artifact:home');
  store.pinPage('artifact:spec');
  store.pinPage('page:audit-1');
  assert.deepEqual(store.getSnapshot().pinnedPages, ['artifact:home', 'artifact:spec', 'page:audit-1']);

  store.reorderPinnedPages('page:audit-1', 'artifact:home', 'before');
  assert.deepEqual(store.getSnapshot().pinnedPages, ['page:audit-1', 'artifact:home', 'artifact:spec']);

  store.unpinPage('artifact:home');
  assert.deepEqual(store.getSnapshot().pinnedPages, ['page:audit-1', 'artifact:spec']);

  // Invalid keys ignored
  store.pinPage('invalid-key');
  assert.equal(store.getSnapshot().pinnedPages.length, 2);

  // Toggle & reorder sections (nav stays always visible; others freely hidden/reordered)
  store.setSectionVisible('nav', false);
  assert.equal(store.getSnapshot().sections.find(s => s.id === 'nav')?.visible, true);

  store.setSectionVisible('more', false);
  assert.equal(store.getSnapshot().sections.find(s => s.id === 'more')?.visible, false);

  store.moveSection('workspace', 'favorites', 'before');
  const order = store.getSnapshot().sections.map(s => s.id);
  assert.ok(order.indexOf('workspace') < order.indexOf('favorites'));

  // Collapse section & expand nested page + project + drawers
  store.toggleSectionCollapsed('workspace');
  assert.equal(store.getSnapshot().sections.find(s => s.id === 'workspace')?.collapsed, true);
  store.togglePageExpanded('artifact:spec', true);
  assert.deepEqual(store.getSnapshot().expandedPages, ['artifact:spec']);
  store.toggleProjectExpanded('local:board:proj-1', true);
  assert.deepEqual(store.getSnapshot().expandedProjects, ['local:board:proj-1']);
  store.setShowSystemProjects(true);
  store.setShowUnfiledPages(true);
  assert.equal(store.getSnapshot().showSystemProjects, true);
  assert.equal(store.getSnapshot().showUnfiledPages, true);

  // Serialized payload strictly passes server DisplayValuesSchema!
  const serialized = serializeWorkspaceSidebarPreferences(store.getSnapshot());
  assert.equal(
    DisplayValuesSchema.safeParse({ [WORKSPACE_SIDEBAR_KEY]: serialized }).success,
    true,
    'serialized workspace sidebar passes server DisplayValuesSchema',
  );

  // Reloading from storage restores exact state
  const reloaded = new WorkspaceSidebarStore(() => storage, () => events);
  assert.deepEqual(reloaded.getSnapshot(), store.getSnapshot());

  // Preset: calm resets drawers collapsed by default; notion-fluid makes Work optional; classic restores all 9
  store.applyPreset('calm', false);
  assert.equal(store.getSnapshot().showSystemProjects, false);
  assert.equal(store.getSnapshot().showUnfiledPages, false);

  store.applyPreset('notion-fluid', false);
  assert.equal(store.getSnapshot().workAsWorkspaceView, true);
  assert.equal(store.getSnapshot().sections.find(s => s.id === 'workspace')?.visible, true);
  assert.equal(store.getSnapshot().sections.find(s => s.id === 'more')?.visible, false);

  store.applyPreset('classic', false);
  assert.equal(store.getSnapshot().workAsWorkspaceView, false);

  // Reset restores defaults
  store.reset();
  assert.deepEqual(store.getSnapshot(), DEFAULT_WORKSPACE_SIDEBAR);
  assert.equal(storage.getItem(WORKSPACE_SIDEBAR_KEY), null);
});

test('Work (tickets), Notes, and Calendar can all be hidden/reordered freely while keeping Today & Inbox core', () => {
  const storage = new MemoryStorage();
  const navStore = new SidebarPreferenceStore(() => storage, () => null);
  navStore.set('tickets', 'hidden');
  navStore.set('notes', 'hidden');
  navStore.set('calendar', 'more');
  navStore.set('agents', 'main');
  assert.equal(navStore.getSnapshot().tickets, 'hidden');
  assert.equal(navStore.getSnapshot().notes, 'hidden');
  assert.equal(navStore.getSnapshot().calendar, 'more');
  assert.equal(navStore.getSnapshot().agents, 'main');
  assert.equal(navStore.getSnapshot().inbox, 'main');
  assert.equal(navStore.getSnapshot().today, 'main');

  const raw = storage.getItem(SIDEBAR_KEY);
  assert.ok(raw);
});

test('parseWorkspaceSidebarPreferences safely rejects corrupted or oversized payloads', () => {
  for (const bad of [null, '', 'not-json', '{}', '{"version":2}', 'x'.repeat(9000)]) {
    assert.deepEqual(parseWorkspaceSidebarPreferences(bad), DEFAULT_WORKSPACE_SIDEBAR);
  }
});

/* ───────────── 5. Server HTTP routes + Observer Safety ───────────── */

test('GET /api/library/templates is declared in OBSERVER_GET_ROUTES and POST /api/library/reorder refuses observers', async t => {
  assert.equal(OBSERVER_GET_ROUTES['/api/library/templates'], 'filtered');

  const home = mkdtempSync(join(tmpdir(), 'mb-ws-api-'));
  const db = new DatabaseSync(join(home, 'board.sqlite'));
  const displayPreferences = new DisplayPreferences(db);
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

  let reorderCalled = false;
  const app = createApi({
    runtime: { port: 47912, config: { projects: [] } },
    displayPreferences,
    catalogue: {
      reorderSiblings: async () => { reorderCalled = true; return []; },
    },
    payloads: { invalidate: () => {} },
  } as unknown as BoardService);

  // GET /api/library/templates works for owner and observer
  const tplRes = await app.request('http://127.0.0.1:47912/api/library/templates');
  assert.equal(tplRes.status, 200);
  const tplJson = await tplRes.json() as { templates: { id: string }[] };
  assert.deepEqual(tplJson.templates.map(x => x.id), [...WORKSPACE_TEMPLATE_IDS]);

  // POST /api/library/reorder rejects observer with 403 and never mutates
  const obsReorder = await app.request('http://127.0.0.1:47912/api/library/reorder?observer=1', {
    method: 'POST',
    headers: {
      origin: 'http://127.0.0.1:47912',
      'content-type': 'application/json',
      'x-master-board-action': 'local',
    },
    body: JSON.stringify({ parentKey: null, orderedKeys: ['artifact:a', 'artifact:b'] }),
  });
  assert.equal(obsReorder.status, 403);
  assert.equal(reorderCalled, false);

  // POST /api/library/reorder works for local owner
  const ownerReorder = await app.request('http://127.0.0.1:47912/api/library/reorder', {
    method: 'POST',
    headers: {
      origin: 'http://127.0.0.1:47912',
      'content-type': 'application/json',
      'x-master-board-action': 'local',
    },
    body: JSON.stringify({ parentKey: null, orderedKeys: ['artifact:a', 'artifact:b'] }),
  });
  assert.equal(ownerReorder.status, 200);
  assert.equal(reorderCalled, true);

  // Server display preferences accepts workspace-sidebar:v1 payload cleanly
  const wsPayload = serializeWorkspaceSidebarPreferences({
    ...DEFAULT_WORKSPACE_SIDEBAR,
    pinnedPages: ['artifact:home'],
    workAsWorkspaceView: true,
  });
  const prefRes = await app.request('http://127.0.0.1:47912/api/display-preferences', {
    method: 'POST',
    headers: {
      origin: 'http://127.0.0.1:47912',
      'content-type': 'application/json',
      'x-master-board-action': 'local',
    },
    body: JSON.stringify({ values: { [WORKSPACE_SIDEBAR_KEY]: wsPayload } }),
  });
  assert.equal(prefRes.status, 200);
  assert.equal(displayPreferences.read().values?.[WORKSPACE_SIDEBAR_KEY], wsPayload);
});

test('POST /api/library/pages creates templated pages with icons and POST /api/catalogue/facts renames & sets icons while blocking observers', async t => {
  const home = mkdtempSync(join(tmpdir(), 'mb-ws-pages-'));
  const db = new DatabaseSync(join(home, 'board.sqlite'));
  const facts = new CatalogueFacts(db);
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

  const publishedDocs: Array<{ id: string; title: string; document: { blocks: unknown[]; lead?: string } }> = [];
  const artifactsList: Array<Record<string, unknown>> = [];

  const catalogue = new Catalogue(
    {
      pages: () => [],
      artifacts: () => artifactsList as never,
      paths: () => [],
      requests: () => [],
      tickets: async () => [],
      names: async () => new Map(),
      pageHtml: () => '',
      documentText: () => ({ fields: [], hasVideo: false, html: null }),
      origin: () => 'http://127.0.0.1:47913',
    },
    facts,
  );

  const app = createApi({
    runtime: { port: 47913, config: { projects: [] } },
    artifacts: { list: () => artifactsList },
    catalogue,
    catalogueFacts: facts,
    nativeDocuments: {
      handle: (input: { id: string; title: string; summary: string; purpose: string; document: { blocks: unknown[]; lead?: string } }) => {
        publishedDocs.push({ id: input.id, title: input.title, document: input.document });
        artifactsList.push({
          id: input.id,
          title: input.title,
          summary: input.summary,
          kind: 'doc',
          purpose: input.purpose,
          project: null,
          origin: { kind: 'work' },
          links: [],
          conceptIds: [],
          registeredAt: '2026-12-06T12:00:00Z',
          createdAt: '2026-12-06T12:00:00Z',
          readAt: null,
          revision: 'rev-1',
          boardDocument: true,
          stored: true,
          externalUrl: null,
          creator: null,
          warnings: [],
          position: null,
          questionCount: 0,
        });
        return { revision: 'rev-1' };
      },
    },
    store: { workProjects: { resolve: () => { throw new Error('none'); }, addLink: () => {} } },
    payloads: { invalidate: () => {} },
    library: { tree: () => ({ tree: null, revision: null }) },
  } as unknown as BoardService);

  const headers = {
    origin: 'http://127.0.0.1:47913',
    'content-type': 'application/json',
    'x-master-board-action': 'local',
  };

  // Observer cannot create pages
  const obsCreate = await app.request('http://127.0.0.1:47913/api/library/pages?observer=1', {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'Blocked Page', template: 'work-tracker' }),
  });
  assert.equal(obsCreate.status, 403);
  assert.equal(publishedDocs.length, 0);

  // Owner creates a Work Tracker page using the optional starter template
  const createRes = await app.request('http://127.0.0.1:47913/api/library/pages', {
    method: 'POST',
    headers,
    body: JSON.stringify({ title: 'Sprint Q4', template: 'work-tracker', lang: 'fr' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json() as { key: string; icon: string; template: string; entry: CatalogueEntry };
  assert.equal(created.key, 'artifact:sprint-q4');
  assert.equal(created.template, 'work-tracker');
  assert.equal(created.icon, '📋');
  assert.equal(created.entry.icon, '📋');
  assert.ok(publishedDocs[0].document.blocks.length >= 4, 'template generated structured headings & sections');

  // Owner renames and updates icon via POST /api/catalogue/facts
  const patchRes = await app.request('http://127.0.0.1:47913/api/catalogue/facts', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: 'artifact:sprint-q4', customTitle: 'Sprint Q4 — Fluid', icon: '⚡' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json() as { entry: CatalogueEntry };
  assert.equal(patched.entry.title, 'Sprint Q4 — Fluid');
  assert.equal(patched.entry.icon, '⚡');

  // Observer cannot mutate catalogue facts
  const obsPatch = await app.request('http://127.0.0.1:47913/api/catalogue/facts?observer=1', {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: 'artifact:sprint-q4', customTitle: 'Tampered' }),
  });
  assert.equal(obsPatch.status, 403);
});

/* ───────────── 6. Project-Grouped Sidebar Model (buildSidebarProjectGroups) ───────────── */

test('buildSidebarProjectGroups nests local projects via parentId, buckets repos/system and unfiled, and filters private data', () => {
  const projects: SidebarLocalProjectInput[] = [
    { id: 'board:health', title: 'ChatGPT Health', slug: 'chatgpt-health', parentId: null, private: false, createdAt: '2026-11-15T10:00:00Z', updatedAt: '2026-12-05T10:00:00Z' },
    { id: 'board:bench', title: 'HealthBench', slug: 'healthbench', parentId: 'board:health', private: false, createdAt: '2026-11-16T10:00:00Z' },
    { id: 'board:defense', title: 'Défense', slug: 'defense', parentId: null, private: false, createdAt: '2026-11-11T10:00:00Z' },
    { id: 'board:secret', title: "Secret zephyr", slug: 'secret', parentId: null, private: true, createdAt: '2026-12-06T10:00:00Z' },
    { id: 'board:obs-masked', title: '[Private content]', slug: 'private:abc123', parentId: null, private: false, createdAt: '2026-12-06T10:00:00Z' },
    { id: 'board:hidden', title: 'Hidden Proj', slug: 'hidden', parentId: null, private: false, createdAt: '2026-12-06T10:00:00Z' },
  ];

  const entries: CatalogueEntry[] = [
    // Local project page + nested child page that inherits localProject via parentKey
    stubEntry({
      key: 'artifact:health-home', id: 'health-home', title: 'Health Overview', at: '2026-12-06T09:00:00Z',
      project: null, shelfProject: null,
      localProjects: [{ id: 'board:health', slug: 'chatgpt-health', title: 'ChatGPT Health', private: false }],
    }),
    stubEntry({
      key: 'artifact:health-sub', id: 'health-sub', title: 'Bench Notes', at: '2026-12-06T09:30:00Z',
      parentKey: 'artifact:health-home', project: null, shelfProject: null, localProjects: [],
    }),
    // Sub-project page
    stubEntry({
      key: 'artifact:bench-eval', id: 'bench-eval', title: 'Eval Report', at: '2026-12-06T08:00:00Z',
      project: null, shelfProject: null,
      localProjects: [{ id: 'board:bench', slug: 'healthbench', title: 'HealthBench', private: false }],
    }),
    // System/repo project pages
    stubEntry({ key: 'artifact:mb-1', id: 'mb-1', title: 'Sidebar Spec', at: '2026-12-06T11:00:00Z', project: 'master-board', shelfProject: 'master-board' }),
    stubEntry({ key: 'artifact:infra-1', id: 'infra-1', title: 'Infra Runbook', at: '2026-12-05T11:00:00Z', project: 'infra-repo', shelfProject: 'infra-repo' }),
    stubEntry({ key: 'artifact:learn-1', id: 'learn-1', title: 'Transformers', at: '2026-12-04T11:00:00Z', project: null, shelfProject: 'learning' }),
    // Unfiled standalone page + nested child
    stubEntry({ key: 'artifact:unfiled-1', id: 'unfiled-1', title: 'Scratchpad', at: '2026-12-03T11:00:00Z', project: null, shelfProject: null }),
    stubEntry({ key: 'artifact:unfiled-2', id: 'unfiled-2', title: 'Scratch Child', at: '2026-12-03T12:00:00Z', parentKey: 'artifact:unfiled-1', project: null, shelfProject: null }),
    // Private entry (must never leak)
    stubEntry({ key: 'artifact:priv', id: 'priv', title: 'Salary Prep', private: true, space: 'private', project: null, shelfProject: null }),
  ];

  const groups = buildSidebarProjectGroups(entries, projects, { hiddenProjectIds: ['board:hidden'] });

  // Local projects: hidden, private, and observer-masked excluded; HealthBench nested under ChatGPT Health
  assert.deepEqual(groups.localProjects.map(p => p.id), ['board:health', 'board:defense']);
  const health = groups.localProjects[0];
  assert.equal(health.children.length, 1);
  assert.equal(health.children[0].id, 'board:bench');
  assert.equal(health.children[0].depth, 1);
  assert.equal(health.directPages, 2, 'sub-page inherits parent local project');
  assert.equal(health.totalPages, 3, 'includes child project page');
  assert.equal(health.pages.length, 1, 'sub-page is nested under health-home');
  assert.equal(health.pages[0].children[0].entry.key, 'artifact:health-sub');

  // System/repo projects separated from local projects
  assert.deepEqual(groups.systemProjects.map(r => r.id), ['master-board', 'infra-repo', 'learning']);
  assert.equal(groups.systemPageCount, 3);

  // Unfiled preserves parentKey nesting
  assert.equal(groups.unfiledCount, 2);
  assert.equal(groups.unfiled.length, 1);
  assert.equal(groups.unfiled[0].entry.key, 'artifact:unfiled-1');
  assert.equal(groups.unfiled[0].children[0].entry.key, 'artifact:unfiled-2');

  // Private data completely absent
  const json = JSON.stringify(groups);
  assert.ok(!json.includes('Salary Prep'));
  assert.ok(!json.includes("Secret zephyr"));
  assert.ok(!json.includes('[Private content]'));
  assert.ok(!json.includes('Hidden Proj'));
});
