import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { detectSlashTrigger, extractDocumentRefs, folderSegments, isFolderDescendant, normalizeFolderPath, parentFolderPath } from '../shared/library-fs';
import { CatalogueFacts } from '../server/catalogue-facts';
import { WorkProjectsStore, WorkProjectError, linkRef } from '../server/work-projects';
import { libraryTreeModel } from '../src/lib/libraryFolders';
import type { CatalogueEntry } from '../shared/catalogue';

test('normalizeFolderPath strips traversal, slashes, and collapses spaces', () => {
  assert.equal(normalizeFolderPath(' /Architecture // Voice / Realtime/ '), 'Architecture/Voice/Realtime');
  assert.equal(normalizeFolderPath('../secret/./nested'), 'secret/nested');
  assert.equal(normalizeFolderPath('   /  '), null);
  assert.deepEqual(folderSegments('A/B/C'), ['A', 'B', 'C']);
  assert.equal(parentFolderPath('A/B/C'), 'A/B');
  assert.equal(parentFolderPath('A'), null);
  assert.equal(isFolderDescendant('A/B/C', 'A/B'), true);
  assert.equal(isFolderDescendant('A/B2', 'A/B'), false);
});

test('extractDocumentRefs finds Board paths and Obsidian [[wikilinks]]', () => {
  const md = `
    See [Voice Spec](/bibliotheque/voice-spec?read=1) and /artifacts/architecture-v2.
    Also check [[realtime-bridge|Realtime Bridge]] and [[page:old-audit]] and [[System Design]].
    Ignore /bibliotheque/decisions and /bibliotheque/feedback.
  `;
  const refs = extractDocumentRefs(md);
  assert.ok(refs.some(r => r.id === 'voice-spec' && r.store === 'artifact'));
  assert.ok(refs.some(r => r.id === 'architecture-v2' && r.store === 'page'));
  assert.ok(refs.some(r => r.id === 'realtime-bridge'));
  assert.ok(refs.some(r => r.id === 'old-audit' && r.store === 'page'));
  assert.ok(refs.some(r => r.id === 'system-design'));
  assert.ok(!refs.some(r => r.id === 'decisions' || r.id === 'feedback'));
});

test('detectSlashTrigger detects /page and Obsidian [[ triggers', () => {
  assert.deepEqual(detectSlashTrigger('/page Architecture Voix', 23), {
    mode: 'page',
    from: 0,
    to: 23,
    query: 'Architecture Voix',
  });
  assert.deepEqual(detectSlashTrigger('Voir aussi [[voice', 18), {
    mode: 'link',
    from: 11,
    to: 18,
    query: 'voice',
  });
  assert.equal(detectSlashTrigger('Déjà lié [[voice]] ok', 21), null);
  assert.deepEqual(detectSlashTrigger('Note /sous-page', 15), {
    mode: 'page',
    from: 5,
    to: 15,
    query: '',
  });
});

test('CatalogueFacts persists custom nested folders, rename cascades, and safe delete', () => {
  const db = new DatabaseSync(':memory:');
  const facts = new CatalogueFacts(db);
  facts.createFolder('project:master-board', 'Architecture/Voice');
  facts.createFolder('project:master-board', 'Architecture/Voice/Realtime');
  facts.merge('artifact:doc-1', { project: 'master-board', folderPath: 'Architecture/Voice/Realtime', parentKey: null, source: 'owner' });

  assert.equal(facts.listFolders().length, 2);
  const renamed = facts.renameFolder('project:master-board', 'Architecture/Voice', 'Architecture/Audio');
  assert.equal(renamed.updatedEntries, 1);
  assert.equal(facts.get('artifact:doc-1')?.folderPath, 'Architecture/Audio/Realtime');
  assert.ok(facts.listFolders().some(f => f.path === 'Architecture/Audio/Realtime'));

  const deleted = facts.deleteFolder('project:master-board', 'Architecture/Audio');
  assert.equal(deleted.updatedEntries, 1);
  assert.equal(facts.get('artifact:doc-1')?.folderPath, 'Architecture');
});

test('CatalogueFacts scopes renameFolder and deleteFolder strictly to the target project', () => {
  const db = new DatabaseSync(':memory:');
  const projects = new WorkProjectsStore(db);
  const facts = new CatalogueFacts(db);
  const localA = projects.create('Project Alpha');
  const localB = projects.create('Project Beta');

  facts.createFolder('project:master-board', 'Specs/Voice');
  facts.createFolder('project:atlas', 'Specs/Voice');
  facts.createFolder(`local:${localA.id}`, 'Specs/Voice');
  facts.createFolder(`local:${localB.id}`, 'Specs/Voice');

  facts.merge('page:mb-1', { project: 'master-board', folderPath: 'Specs/Voice', source: 'owner' });
  facts.merge('page:atlas-1', { project: 'atlas', folderPath: 'Specs/Voice', source: 'owner' });
  facts.merge('page:unscoped-1', { folderPath: 'Specs/Voice', source: 'owner' });
  facts.merge('page:local-a-1', { folderPath: 'Specs/Voice', source: 'owner' });
  facts.merge('artifact:local-b-1', { folderPath: 'Specs/Voice', source: 'owner' });

  projects.addLink(localA.id, { kind: 'page', ref: 'page:local-a-1' }, 'owner', 'Local A');
  projects.addLink(localB.id, { kind: 'page', ref: 'artifact:local-b-1' }, 'owner', 'Local B');

  // Renaming in project:master-board must ONLY touch page:mb-1
  const mbRename = facts.renameFolder('project:master-board', 'Specs/Voice', 'Specs/Audio');
  assert.equal(mbRename.updatedEntries, 1);
  assert.equal(facts.get('page:mb-1')?.folderPath, 'Specs/Audio');
  assert.equal(facts.get('page:atlas-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('page:unscoped-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('page:local-a-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('artifact:local-b-1')?.folderPath, 'Specs/Voice');

  // Renaming in local:localA must ONLY touch page:local-a-1
  const localRename = facts.renameFolder(`local:${localA.id}`, 'Specs/Voice', 'Specs/Realtime');
  assert.equal(localRename.updatedEntries, 1);
  assert.equal(facts.get('page:local-a-1')?.folderPath, 'Specs/Realtime');
  assert.equal(facts.get('artifact:local-b-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('page:atlas-1')?.folderPath, 'Specs/Voice');

  // Deleting in local:localA must NOT affect local:localB or project:atlas
  const localDelete = facts.deleteFolder(`local:${localA.id}`, 'Specs/Realtime');
  assert.equal(localDelete.updatedEntries, 1);
  assert.equal(facts.get('page:local-a-1')?.folderPath, 'Specs');
  assert.equal(facts.get('artifact:local-b-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('page:atlas-1')?.folderPath, 'Specs/Voice');

  // Deleting in project:atlas must ONLY touch page:atlas-1
  const atlasDelete = facts.deleteFolder('project:atlas', 'Specs/Voice');
  assert.equal(atlasDelete.updatedEntries, 1);
  assert.equal(facts.get('page:atlas-1')?.folderPath, 'Specs');
  assert.equal(facts.get('page:unscoped-1')?.folderPath, 'Specs/Voice');
  assert.equal(facts.get('artifact:local-b-1')?.folderPath, 'Specs/Voice');
});

test('linkRef normalizes page:<id> to bare <id> and removePageLinks cleanly moves pages between local projects', () => {
  assert.equal(linkRef('page', 'page:my-guide-1'), 'my-guide-1');
  assert.equal(linkRef('page', 'my-guide-1'), 'my-guide-1');
  assert.equal(linkRef('page', 'artifact:my-doc-1'), 'artifact:my-doc-1');
  assert.throws(() => linkRef('page', 'page:INVALID SPACE'), WorkProjectError);
  assert.throws(() => linkRef('page', 'page:'), WorkProjectError);

  const db = new DatabaseSync(':memory:');
  const projects = new WorkProjectsStore(db);
  const projectA = projects.create('Space A');
  const projectB = projects.create('Space B');

  const linkA = projects.addLink(projectA.id, { kind: 'page', ref: 'page:alpha-doc' }, 'owner', 'Alpha');
  assert.equal(linkA.ref, 'alpha-doc');
  assert.equal(projects.links(projectA.id).length, 1);

  // Move page from Project A -> Project B: remove stale A link, add B link
  const removed = projects.removePageLinks('page:alpha-doc', projectB.id);
  assert.equal(removed, 1);
  const linkB = projects.addLink(projectB.id, { kind: 'page', ref: 'page:alpha-doc' }, 'owner', 'Alpha');
  assert.equal(linkB.ref, 'alpha-doc');
  assert.equal(projects.links(projectA.id).length, 0);
  assert.equal(projects.links(projectB.id).length, 1);

  // Clear local project membership completely
  assert.equal(projects.removePageLinks('page:alpha-doc'), 1);
  assert.equal(projects.links(projectB.id).length, 0);
});

function stubEntry(partial: Partial<CatalogueEntry> & { key: string; id: string; title: string }): CatalogueEntry {
  return {
    store: 'artifact',
    summary: '',
    at: '2026-11-30T10:00:00Z',
    createdAt: '2026-11-30T10:00:00Z',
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
    ...partial,
  };
}

test('libraryTreeModel nests custom FS folders (even empty) and cycle-safe sub-pages', () => {
  const parent = stubEntry({ key: 'artifact:parent', id: 'parent', title: 'Parent Spec', folderPath: 'Archi/Voice' });
  const child = stubEntry({ key: 'artifact:child', id: 'child', title: 'Child Detail', folderPath: 'Archi/Voice', parentKey: 'artifact:parent' });
  const model = libraryTreeModel([parent, child], Date.parse('2026-11-30T12:00:00Z'), 'project', {
    customFolders: [{ id: 'f1', project: 'project:master-board', path: 'Archi/EmptySub', createdAt: '2026-11-30T10:00:00Z' }],
  });

  const mbRoot = model.roots.find(r => r.key === 'project:master-board');
  assert.ok(mbRoot);
  const archi = mbRoot.children.find(c => c.label === 'Archi' && c.isCustomFolder);
  assert.ok(archi);
  assert.ok(archi.children.some(c => c.label === 'Voice' && c.entries.length === 2));
  assert.ok(archi.children.some(c => c.label === 'EmptySub' && c.entries.length === 0));
  assert.equal(model.childrenByParent.get('artifact:parent')?.[0]?.key, 'artifact:child');
});

test('libraryTreeModel nests local sub-projects by parentId, deduplicates shared entries, and shows direct Notion pages without kind walls', () => {
  const localProjects = [
    { id: 'board:health', title: 'Health Hub', parentId: null, private: false },
    { id: 'board:bench', title: 'HealthBench', parentId: 'board:health', private: false },
    { id: 'board:empty-sub', title: 'Future Sub', parentId: 'board:health', private: false },
    { id: 'board:secret-sub', title: 'Private Sub', parentId: 'board:health', private: true },
  ];
  const makeLocal = (key: string, localIds: string[], kind: 'explanation' | 'course' = 'explanation', parentKey: string | null = null) => ({
    key,
    store: 'artifact',
    id: key.split(':')[1],
    title: key,
    summary: '',
    project: null,
    shelfProject: null,
    localProjects: localIds.map(id => ({ id, title: localProjects.find(p => p.id === id)!.title, slug: id, private: false })),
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
    creator: null,
    lead: null,
    openCards: [],
    replacedBy: null,
    order: null,
    answered: 0,
    isLesson: false,
    isSynthesis: false,
    opensInLearn: false,
    at: '2026-11-30T10:00:00.000Z',
    createdAt: '2026-11-30T10:00:00.000Z',
    read: false,
    fresh: null,
    opens: 0,
    space: 'work',
    subject: { id: `sub:${key}`, title: 'General', ticketRef: null },
    tier: 'main',
    kind,
    reason: 'explain',
    private: false,
    archivedAt: null,
    kept: false,
    initiative: null,
    folderPath: null,
    parentKey,
  } as any);

  const rootDoc = makeLocal('artifact:overview', ['board:health'], 'explanation');
  const childDoc = makeLocal('artifact:sub-doc', ['board:health'], 'course', 'artifact:overview');
  // Linked to BOTH parent and sub-project: should appear in sub-project and NOT duplicate in parent directEntries
  const benchDoc = makeLocal('artifact:bench-1', ['board:health', 'board:bench'], 'explanation');

  const model = libraryTreeModel([rootDoc, childDoc, benchDoc], Date.parse('2026-11-30T12:00:00Z'), 'project', {
    reveal: false,
    localProjects,
  });

  // Only Health Hub at root (HealthBench and Future Sub are nested inside; Private Sub hidden when reveal=false)
  assert.deepEqual(model.roots.map(r => r.key), ['local:board:health']);
  const hub = model.roots[0];
  assert.equal(hub.entries.length, 3, 'parent aggregate includes sub-project entries');
  assert.deepEqual((hub.directEntries ?? []).map(e => e.key).sort(), ['artifact:overview', 'artifact:sub-doc'], 'no Kind wall and no bench duplicate in parent directEntries');
  assert.deepEqual(hub.children.map(c => c.key), ['local:board:bench', 'local:board:empty-sub'], 'sub-projects nested cleanly and private sub-project excluded');
  assert.equal(hub.children[0].isSubproject, true);
  assert.deepEqual((hub.children[0].directEntries ?? []).map(e => e.key), ['artifact:bench-1']);
  assert.deepEqual(model.childrenByParent.get('artifact:overview')?.map(e => e.key), ['artifact:sub-doc'], 'cross-kind sub-page stays attached to parent');
});
