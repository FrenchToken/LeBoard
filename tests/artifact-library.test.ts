import { useSyntheticProjects } from './fixtures/project-config';
useSyntheticProjects();
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLibraryDomains, DOMAINS, TOPICS, lensesOf, topicWarnings, topicsOf } from '../shared/artifact-library';
import { CatalogueFacts } from '../server/catalogue-facts';
import { backfillLibrary, configuredCatalogueTags } from '../server/catalogue-migration';
import { leadOf } from '../server/catalogue-lead';
import { PageStore, PagePublishSchema } from '../server/page-store';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { AgentSession } from '../shared/contracts';
import { DEFAULT_LIBRARY_VIEW, forgetSavedLibraryView, LIBRARY_VIEW_KEY, libraryGroups, libraryRows, openLibraryOnTopic, placesOf, switchLens, takeLibraryTopic } from '../src/lib/artifactLibrary';
import { tableRows } from '../src/lib/catalogueList';
import { publishArtifactTool } from '../scripts/page-publish.mjs';
import radar from '../shared/learning-axes.json';

configureLibraryDomains(radar);

const creator = { provider: 'claude' as const, sessionId: 'synthetic-worker', path: null };
const meta = { project: 'atlas' as const, purpose: 'teach' as const, origin: 'work' as const, topics: ['sandbox'], reason: 'asked' as const };
const document = '<!doctype html><html><body><h1>A synthetic page</h1></body></html>';
const tags = { 'page:sample': { topics: ['sandbox', 'k8s'], project: 'atlas', purpose: 'teach' } };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'artifact-library-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  const app = createApi(service);
  return { root, store, service, runtime, app,
    publish: (input: Record<string, unknown>, source = creator) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ source, input: { ...meta, html: document, answers: 'What happens to a synthetic row?', ...input } }) }),
    get: async (query = '') => { const response = await app.request(`http://127.0.0.1:47831/api/catalogue${query}`); assert.equal(response.status, 200); return (await response.json()).entries as Awaited<ReturnType<typeof service.catalogue.read>>['entries']; },
    close: () => { store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('a teaching page built on atlas has two lenses; an external video has Resources alone', () => {
  assert.deepEqual([...lensesOf({ project: 'atlas', purpose: 'teach' })], ['work', 'learning']);
  assert.deepEqual([...lensesOf({ project: 'none', purpose: 'explain', origin: 'external' })], ['resources']);
  assert.deepEqual([...lensesOf({ project: 'learning-system', purpose: 'explain' })], ['work']);
  assert.deepEqual([...lensesOf({ project: null, purpose: 'explain' })], []);
  assert.deepEqual([...lensesOf({ project: 'career', purpose: 'teach', origin: 'external' })], []);
  assert.deepEqual([...lensesOf({ project: 'atlas', purpose: 'teach', private: true })], []);
});

test('the shared list has 23 topics and uses all eight radar axes, including the empty axis', () => {
  assert.equal(TOPICS.length, 23);
  assert.equal(new Set(TOPICS.map(topic => topic.id)).size, 23);
  assert.deepEqual(DOMAINS.map(domain => domain.id), radar.axes.map(axis => axis.id));
  assert.equal(DOMAINS.length, 8);
  assert.equal(DOMAINS.some(domain => domain.id === 'post-training'), true);
  assert.equal(TOPICS.every(topic => topic.domain === null || DOMAINS.some(domain => domain.id === topic.domain)), true);
  assert.deepEqual(topicsOf(['agent-sandbox', 'sandbox', 'systems:kubernetes', 'unknown-synthetic']), ['sandbox', 'k8s']);
});

test('the publisher schema advertises the same list and accepts missing or unknown topics', () => {
  assert.equal(publishArtifactTool.inputSchema.properties.project.type,'string');
  assert.equal(publishArtifactTool.inputSchema.properties.project.enum,undefined,'custom project IDs must reach the configured-project validator');
  assert.ok(!publishArtifactTool.inputSchema.required.includes('topics'));
  for (const topic of TOPICS) assert.ok(publishArtifactTool.inputSchema.properties.topics.description.includes(topic.id));
  assert.deepEqual(PagePublishSchema.parse({ ...meta, title: 'A', html: document, topics: undefined }).topics, []);
  assert.deepEqual(PagePublishSchema.parse({ ...meta, title: 'A', html: document, topics: ['unknown-synthetic'] }).topics, ['unknown-synthetic']);
  assert.equal(topicWarnings(['sandbox']).length, 0);
  assert.deepEqual(topicsOf(['constructor', '__proto__']), []);
  assert.match(topicWarnings([]).join(' '), /No topic yet/);
  assert.match(topicWarnings(['unknown-synthetic']).join(' '), /Unknown topic.*No topic yet/);
});

test('publish warnings keep old agents working and unknown topics stay under No topic yet', async () => {
  const f = fixture();
  try {
    const missing = await f.publish({ id: 'missing-topic', title: 'Missing topic', topics: undefined });
    assert.equal(missing.status, 200);
    assert.match((await missing.json()).warnings.join(' '), /No topic yet/);
    const unknown = await f.publish({ id: 'unknown-topic', title: 'Unknown topic', topics: ['unknown-synthetic'], newTopic: true });
    assert.equal(unknown.status, 200);
    assert.match((await unknown.json()).warnings.join(' '), /Unknown topic/);
    assert.deepEqual((await f.get('?topic=none')).map(entry => entry.id).sort(), ['missing-topic', 'unknown-topic']);
    await f.publish({ id: 'unknown-topic', title: 'Unknown topic', topics: ['sandbox'] });
    assert.deepEqual((await f.get('?topic=sandbox')).map(entry => entry.id), ['unknown-topic']);
    assert.deepEqual((await f.get('?topic=none')).map(entry => entry.id), ['missing-topic']);
  } finally { f.close(); }
});

test('the backfill is transactional and idempotent, changes no page version, and preserves Owner facts', () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-library-migration-'));
  const db = new DatabaseSync(join(root, 'facts.sqlite'));
  try {
    const pages = new PageStore(root), facts = new CatalogueFacts(db);
    pages.publish({ ...meta, id: 'sample', title: 'Synthetic sample', html: document }, creator);
    const before = pages.get('sample');
    const index = readFileSync(join(root, 'pages/index.json'));
    facts.merge('page:sample', { project: 'master-board', source: 'owner' });
    assert.equal(backfillLibrary(db, pages.list(), [], tags), 1);
    assert.equal(facts.get('page:sample')?.project, 'master-board');
    assert.deepEqual(facts.get('page:sample')?.topics, ['sandbox', 'k8s']);
    assert.equal(backfillLibrary(db, pages.list(), [], tags), 0);
    assert.deepEqual(pages.get('sample'), before);
    assert.deepEqual(readFileSync(join(root, 'pages/index.json')), index);
    facts.merge('page:sample', { topics: ['ci'], source: 'owner' });
    assert.equal(backfillLibrary(db, pages.list(), [], tags), 0);
    assert.deepEqual(facts.get('page:sample')?.topics, ['ci']);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a failed migration rolls back facts and its marker so startup can retry', () => {
  const db = new DatabaseSync(':memory:');
  try {
    assert.throws(() => backfillLibrary(db, [{ id: 'sample', project: 'atlas' }, { id: 'bad', project: 'atlas' }], [], { ...tags, 'page:bad': { topics: ['ci'], project: 'atlas', purpose: 'invalid' } }));
    assert.equal(new CatalogueFacts(db).list().size, 0);
    assert.equal(backfillLibrary(db, [{ id: 'sample', project: 'atlas' }], [], tags), 1);
  } finally { db.close(); }
});

test('the reviewed backfill puts learning-system pages in Work and atlas teaching pages in both lenses', () => {
  const db = new DatabaseSync(':memory:');
  try {
    // Inventory classifications belong to each installation's project config.
    // The installation's own tags come from a local file in the data dir (#435); these are invented.
    const pages = [
      { id: 'zephyr-board-overview', project: 'learning' },
      { id: 'quokka-example', project: 'atlas' },
    ];
    const local = { 'page:zephyr-board-overview': { topics: ['board'], project: 'learning-system', purpose: 'explain' } };
    const tags = configuredCatalogueTags([{ id: 'atlas', catalogueTags: { 'page:quokka-example': { topics: ['sandbox', 'k8s'], purpose: 'teach' } } }], local);
    assert.equal(backfillLibrary(db, pages, [], tags), 2);
    const facts = new CatalogueFacts(db);
    assert.deepEqual(facts.get(`page:${pages[0].id}`)?.project, 'learning-system');
    assert.deepEqual(facts.get(`page:${pages[0].id}`)?.purpose, 'explain');
    assert.deepEqual(facts.get(`page:${pages[1].id}`)?.purpose, 'teach');
    assert.equal(facts.get(`page:${pages[1].id}`)?.source, 'migration');
  } finally { db.close(); }
});

const sessions = [
  { id: 'claude:synthetic-lead', spawnedBy: null },
  { id: 'claude:synthetic-child', spawnedBy: { parentSessionId: 'claude:synthetic-lead' } },
  { id: 'claude:synthetic-grandchild', spawnedBy: { parentSessionId: 'claude:synthetic-child' } },
] as AgentSession[];
const bindings = [{ provider: 'claude' as const, sessionId: 'claude:synthetic-lead', label: 'Synthetic lead' }];

test('lead uses the nearest recorded role and safely handles missing parents and cycles', () => {
  const child = { provider: 'claude' as const, sessionId: 'claude:synthetic-grandchild' };
  assert.equal(leadOf(child, sessions, bindings)?.sessionId, 'claude:synthetic-lead');
  assert.equal(leadOf(child, sessions, [...bindings, { provider: 'claude', sessionId: 'claude:synthetic-child', label: 'Nearer role' }])?.label, 'Nearer role');
  assert.deepEqual(leadOf(child, [], bindings), child);
  assert.deepEqual(leadOf(child, [{ id: child.sessionId, spawnedBy: { parentSessionId: child.sessionId } }] as AgentSession[], bindings), child);
  assert.equal(leadOf(null, sessions, bindings), null);
});

test('publish stores the original creator lead, retains it after archive, and includes the team in filters', async () => {
  const f = fixture();
  try {
    f.service.native.list = async () => sessions;
    f.service.mainAgents.snapshot = () => ({ version: 1, entries: bindings as never });
    await f.publish({ id: 'child-page', title: 'A child page' }, { ...creator, sessionId: 'synthetic-grandchild' });
    const stored = f.service.catalogueFacts.get('page:child-page')?.lead;
    assert.equal(stored?.sessionId, 'claude:synthetic-lead');
    f.service.native.list = async () => [];
    f.service.mainAgents.snapshot = () => ({ version: 2, entries: [] });
    await f.publish({ id: 'child-page', title: 'A child page again' });
    assert.deepEqual(f.service.catalogueFacts.get('page:child-page')?.lead, stored);
    assert.equal((await f.get('?lead=claude%3Asynthetic-lead')).length, 1);
    assert.equal((await f.get('?creator=claude%3Asynthetic-grandchild')).length, 1);
    assert.equal((await f.get('?creator=claude%3Asynthetic-worker')).length, 0);
    await f.publish({ id: 'orphan-page', title: 'An orphan page', newTopic: true });
    assert.deepEqual(f.service.catalogueFacts.get('page:orphan-page')?.lead, { provider: 'claude', sessionId: 'claude:synthetic-worker' });
  } finally { f.close(); }
});

test('API facets combine and private entries are excluded from every lens, group and count', async () => {
  const f = fixture();
  try {
    await f.publish({ id: 'shared-page', title: 'A harness lesson' });
    await f.publish({ id: 'resource-page', title: 'An external video', project: 'none', purpose: 'explain', origin: 'external', topics: ['inference'], newTopic: true });
    await f.publish({ id: 'system-page', title: 'A system change', project: 'learning-system', purpose: 'explain', topics: ['learnsys'], newTopic: true });
    await f.publish({ id: 'masked-sample', title: 'Synthetic private page', project: 'career', newTopic: true });
    assert.deepEqual((await f.get('?lens=work&project=atlas&topic=sandbox')).map(entry => entry.id), ['shared-page']);
    assert.deepEqual((await f.get('?lens=learning&domain=harness&topic=sandbox')).map(entry => entry.id), ['shared-page']);
    assert.deepEqual((await f.get('?lens=resources')).map(entry => entry.id), ['resource-page']);
    assert.deepEqual((await f.get('?lens=work&project=learning-system')).map(entry => entry.id), ['system-page']);
    assert.equal((await f.get('?lens=learning&domain=post-training')).length, 0);
    const all = await f.get();
    assert.equal(libraryRows(all, {}).length, 3);
    for (const lens of ['all', 'work', 'learning', 'resources'] as const) {
      assert.equal((await f.get(`?lens=${lens}`)).some(entry => entry.id === 'masked-sample'), false);
      assert.equal(tableRows(all, lens, true, true).some(entry => entry.id === 'masked-sample'), false);
    }
    const hidden = all.find(entry => entry.id === 'masked-sample')!;
    assert.equal(hidden.private, true);
    assert.deepEqual(hidden.lenses, []);
    assert.deepEqual(hidden.topics, []);
    assert.deepEqual(hidden.domains, []);
    assert.equal(hidden.lead, null);
    const shared = all.find(entry => entry.id === 'shared-page')!;
    assert.deepEqual(shared.domains, ['harness']);
    assert.equal(placesOf(shared).some(place => place.label === 'Work › atlas › Sandbox'), true);
    assert.equal(placesOf(shared).some(place => place.label === 'Learning › Harness › Sandbox'), true);
    assert.equal((await f.app.request('http://127.0.0.1:47831/api/catalogue?lens=harness')).status, 400);
  } finally { f.close(); }
});

test('editing topics changes only facts and supports the observer and private guards', async () => {
  const f = fixture();
  try {
    await f.publish({ id: 'sample', title: 'Synthetic sample' });
    await f.publish({ id: 'masked-sample', title: 'Synthetic private page', project: 'career', newTopic: true });
    const before = f.service.pages.get('sample');
    const edit = (key: string, topics: string[], cookie?: string) => f.app.request('http://127.0.0.1:47831/api/catalogue/facts', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ key, topics }) });
    assert.equal((await edit('page:sample', ['ci'])).status, 200);
    assert.deepEqual(f.service.pages.get('sample'), before);
    await f.publish({ id: 'sample', title: 'Synthetic sample', topics: ['sandbox'] });
    assert.deepEqual((await f.get('?topic=ci')).map(entry => entry.id), ['sample']);
    assert.equal((await edit('page:sample', ['unknown-synthetic'])).status, 400);
    assert.equal((await edit('page:sample', ['ci', 'sandbox', 'k8s', 'loop'])).status, 400);
    assert.equal((await edit('page:sample', ['sandbox'], 'mb_observer=1')).status, 403);
    assert.equal((await edit('page:masked-sample', ['ci'])).status, 403);
  } finally { f.close(); }
});

test('saved views tolerate broken storage and lens switches retain the shared topic', async () => {
  const saved = { ...DEFAULT_LIBRARY_VIEW, lens: 'work' as const, project: 'atlas', topic: 'sandbox', lead: 'claude:synthetic-lead' };
  // Owner, 15 Nov 2026: every load shows all. The old saved filter is deleted on load, never restored.
  const items = new Map([[LIBRARY_VIEW_KEY, JSON.stringify(saved)]]);
  forgetSavedLibraryView({ removeItem: key => { items.delete(key); } });
  assert.equal(items.has(LIBRARY_VIEW_KEY), false);
  forgetSavedLibraryView({ removeItem: () => { throw new Error('blocked storage'); } });
  openLibraryOnTopic('sandbox');
  assert.equal(takeLibraryTopic(), 'sandbox', 'a source page opens the Library on its topic once');
  assert.equal(takeLibraryTopic(), undefined, 'the hand-off is used once');
  openLibraryOnTopic('not-a-topic');
  assert.equal(takeLibraryTopic(), undefined);
  const f = fixture();
  try {
    f.service.pages.publish({ ...meta, id: 'sample', title: 'Synthetic sample', html: document }, creator);
    const entries = await f.get();
    const learning = switchLens(saved, 'learning', entries);
    assert.equal(learning.domain, 'harness');
    assert.equal(learning.topic, 'sandbox');
    assert.equal(learning.project, undefined);
    assert.equal(switchLens(learning, 'work', entries).project, 'atlas');
    const shared = entries[0];
    assert.deepEqual(libraryGroups([{ ...shared, needs: 'decide', read: true, openCards: [] }]).map(group => group.label), ['Earlier'], 'only an actual card makes Needs you');
    assert.deepEqual(libraryGroups([{ ...shared, key: 'a', read: false, openCards: [] }, { ...shared, key: 'b', read: true, openCards: [{ id: 'card' }] as never }]).map(group => group.id), ['needs', 'new']);
    const addressed = placesOf(shared).map(place => libraryRows(entries, place.filters)[0].url);
    assert.equal(new Set(addressed).size, 1, 'all places reach one address');
  } finally { f.close(); }
});

test('startup backfills existing rows once, preserves status visibility, and leaves page bytes untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'artifact-library-startup-'));
  const store = new BoardStore(join(root, 'board.sqlite'));
  try {
    mkdirSync(join(root, 'learning'));
    // The installation's inventory tags are a local file in the data dir (#435).
    mkdirSync(join(root, 'seed'));
    writeFileSync(join(root, 'seed/catalogue-tags.json'), JSON.stringify({ 'page:zephyr-board-overview': { topics: ['board'], project: 'learning-system', purpose: 'explain' } }));
    const pages = new PageStore(root);
    pages.publish({ ...meta, id: 'zephyr-board-overview', title: 'Synthetic system design', html: document, project: 'learning', purpose: 'teach' }, creator);
    pages.publish({ ...meta, id: 'quokka-status', title: 'Synthetic old status', html: document, purpose: 'status' }, creator);
    const index = readFileSync(join(root, 'pages/index.json'));
    const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } };
    const service = new BoardService(runtime, store);
    service.github.forView = async () => ({ tickets: [] }) as never;
    const snapshot = await service.catalogue.read();
    assert.deepEqual(snapshot.entries.find(entry => entry.id === 'zephyr-board-overview')?.lenses, ['work']);
    assert.equal(snapshot.entries.find(entry => entry.id === 'quokka-status')?.tier, 'quiet');
    const fact = service.catalogueFacts.get('page:quokka-status');
    const reopened = new BoardService(runtime, store);
    assert.deepEqual(reopened.catalogueFacts.get('page:quokka-status'), fact);
    assert.deepEqual(readFileSync(join(root, 'pages/index.json')), index);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the migration never adds facts to private rows, including a legacy private filing', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const facts = new CatalogueFacts(db);
    facts.merge('page:sample', { private: true, source: 'owner' });
    const before = facts.get('page:sample');
    assert.equal(backfillLibrary(db, [{ id: 'sample', project: 'atlas' }], [], tags), 0);
    assert.deepEqual(facts.get('page:sample'), before);
    assert.equal(facts.get('page:sample')?.topics, undefined);
  } finally { db.close(); }
});

test('PR explainers are selected by Type and a domain alone never creates a learning lens', async () => {
  const f = fixture();
  try {
    await f.publish({ id: 'pr-video-synthetic', title: 'A synthetic PR explainer', purpose: 'explain', topics: ['ci'] });
    assert.deepEqual((await f.get('?type=pr')).map(entry => entry.id), ['pr-video-synthetic']);
    assert.equal((await f.get('?lens=learning&domain=code')).length, 0);
    assert.equal(tableRows(await f.get(), 'work', true, true, { type: 'pr', topic: 'ci' }).length, 1);
  } finally { f.close(); }
});


test('the inventory can match a truncated identifier without storing its wording', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const prefix = 'page:synthetic-prefix';
    const key = `sha256:${createHash('sha256').update(prefix).digest('hex')}`;
    assert.equal(backfillLibrary(db, [{ id: 'synthetic-prefix-longer', project: 'none' }], [], {
      [key]: { prefixLength: prefix.length, topics: ['judgment'], project: 'none', purpose: 'explain' },
    }), 1);
    assert.deepEqual(new CatalogueFacts(db).get('page:synthetic-prefix-longer')?.topics, ['judgment']);
  } finally { db.close(); }
});
