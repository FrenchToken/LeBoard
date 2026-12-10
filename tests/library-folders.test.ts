import test from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueEntry } from '../shared/catalogue';
import { foldersOf, libraryFolders, treeKindOf } from '../src/lib/libraryFolders';

// #443: the Library tree. Synthetic rows only.
const now = Date.parse('2026-11-18T12:00:00Z');
const hours = (n: number) => new Date(now - n * 3_600_000).toISOString();
const row = (key: string, patch: Partial<CatalogueEntry> = {}): CatalogueEntry => ({ key, title: key, at: hours(1), tier: 'main', replacedBy: null, archivedAt: null,
  project: null, localProjects: [], kind: 'explanation', reason: 'explanation', pullRequests: [], openCards: [], ...patch } as CatalogueEntry);

test('kinds: PR explainers explain, work notes are records, resources are sources', () => {
  assert.equal(treeKindOf(row('a', { pullRequests: [{}] as never })), 'explanation');
  assert.equal(treeKindOf(row('b', { reason: 'work-notes' })), 'record');
  assert.equal(treeKindOf(row('c', { kind: 'resource' })), 'source');
  assert.equal(treeKindOf(row('d', { kind: 'decision', reason: 'decide' })), 'decision');
});

test('projects: local project first, then the published project, then No project; newest activity first', () => {
  const rows = [
    row('page:local', { at: hours(5), project: 'atlas', localProjects: [{ id: 'p1', title: 'Launch', private: false }] as never }),
    row('page:atlas-old', { at: hours(50), project: 'atlas' }),
    row('page:atlas-new', { at: hours(2), project: 'atlas', kind: 'decision', reason: 'decide' }),
    row('page:loose', { at: hours(1) }),
    row('page:replaced', { at: hours(1), project: 'atlas', replacedBy: 'page:atlas-new' }),
    row('page:quiet', { at: hours(1), project: 'atlas', tier: 'quiet' }),
    row('page:secret', { at: hours(3), localProjects: [{ id: 'p2', title: 'Hidden', private: true }] as never }),
  ];
  const folders = libraryFolders(rows, now);
  assert.deepEqual(folders.projects.map(project => project.key), ['project:atlas', 'local:p1', 'none', 'private']);
  const atlas = folders.projects[0];
  assert.deepEqual(atlas.entries.map(entry => entry.key), ['page:atlas-new', 'page:atlas-old'], 'replaced and quiet pages stay out');
  assert.deepEqual(atlas.kinds.map(group => group.kind), ['decision', 'explanation'], 'kinds in the fixed order, empty ones left out');
  assert.equal(folders.projects.find(project => project.key === 'private')?.label, null, 'a private project carries no name');
  assert.deepEqual(foldersOf(folders, 'page:atlas-old'), ['project:atlas', 'project:atlas/explanation']);
});

test('a page published under a config project (learning) is filed there, by its display name; No project only when none', () => {
  const rows = [
    row('page:learn', { at: hours(1), project: null, shelfProject: 'learning' }),
    row('page:board', { at: hours(2), project: 'master-board', shelfProject: 'master-board' }),
    row('page:local', { at: hours(3), project: null, shelfProject: 'learning', localProjects: [{ id: 'p1', title: 'Launch', private: false }] as never }),
    row('page:loose', { at: hours(4), project: null, shelfProject: null }),
  ];
  const folders = libraryFolders(rows, now);
  assert.deepEqual(folders.projects.map(project => [project.key, project.entries.map(entry => entry.key)]),
    [['project:learning', ['page:learn']], ['project:master-board', ['page:board']], ['local:p1', ['page:local']], ['none', ['page:loose']]]);
});

test('a replaced, archived or quiet page with an open card stays in the tree while the card is open', () => {
  const card = [{ id: 'open' }] as never;
  const rows = [row('page:replaced', { replacedBy: 'page:x', openCards: card }), row('page:archived', { archivedAt: hours(1), openCards: card }),
    row('page:quiet', { tier: 'quiet', openCards: card }), row('page:gone', { tier: 'quiet' })];
  assert.deepEqual(libraryFolders(rows, now).projects[0].entries.map(entry => entry.key).sort(), ['page:archived', 'page:quiet', 'page:replaced']);
});

test('Recent: the last seven days, newest first, never fewer than ten pages', () => {
  const week = Array.from({ length: 12 }, (_, i) => row(`page:w${i}`, { at: hours(i * 10) }));
  const older = Array.from({ length: 3 }, (_, i) => row(`page:x${i}`, { at: hours(200 + i) }));
  assert.deepEqual(libraryFolders([...older, ...week], now).recent.map(entry => entry.key), week.map(entry => entry.key));
  const old = Array.from({ length: 12 }, (_, i) => row(`page:o${i}`, { at: hours(400 + i) }));
  assert.equal(libraryFolders(old, now).recent.length, 10);
});

test('the catalogue keeps a learning page out of the Work lens, and files it under learning for the tree', async () => {
  const { buildEntries } = await import('../server/catalogue');
  const page = (id: string, project: string) => ({ id, title: id, purpose: 'explain', reason: null, project, kind: null, origin: 'work', topics: [], summary: null,
    updatedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), read: false, latest: { source: { provider: 'cli', sessionId: null } } });
  const rows = buildEntries({ pages: [page('learn', 'learning'), page('loose', 'none')] as never, artifacts: [], paths: [], requests: [], tickets: [], facts: new Map() });
  const learn = rows.find(entry => entry.id === 'learn')!, loose = rows.find(entry => entry.id === 'loose')!;
  assert.equal(learn.project, null); assert.equal(learn.shelfProject, 'learning'); assert.ok(!learn.lenses.includes('work'));
  assert.equal(loose.shelfProject, null);
});

test('a config project folder shows a name, never its raw id', async () => {
  const { configProjectName } = await import('../src/lib/libraryFolders');
  const none = () => null;
  assert.equal(configProjectName('learning', 'fr', none), 'Apprentissage');
  assert.equal(configProjectName('learning', 'en', none), 'Learning');
  assert.equal(configProjectName('master-board', 'fr', none), 'LeBoard');
  assert.equal(configProjectName('atlas', 'en', none), 'atlas', 'a one-word id reads as that word');
  assert.equal(configProjectName('sample-notes', 'en', none), 'sample notes', 'an unknown id reads as words, never a slug');
  assert.equal(configProjectName('learning', 'fr', () => 'Learning system'), 'Learning system', 'the Board settings name wins');
  const folders = libraryFolders([row('page:learn', { project: null, shelfProject: 'learning' })], now);
  assert.equal(folders.projects[0].configId, 'learning');
  assert.notEqual(folders.projects[0].label, 'learning');
});
