import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { NativeDocumentTool } from '../server/native-document-tool';
import { WikiFolder, indexOrder, parseFrontMatter, readEntry } from '../server/wiki-folder';
import { configuredWikiRoot } from '../server/config';

// Everything here is synthetic: a temporary wiki folder, never the real learning repository.
const figure = '<!doctype html><html><body><input type="range"><script>document.title="x"</script></body></html>';
const entry = (extra = '') => `---
id: sample-eval
title: Sample eval
topics: [evals, loop]
summary: What a sample eval measures.
sources:
  - id: sample-source
    title: A synthetic source
---
# Sample eval

An eval is a fixed set of tasks and a scoring rule.

## What it measures

The score is a number.

![A bar chart](figures/bars.svg)

[pass@k against k](figures/k.html)

### A detail

#### A deeper line
${extra}`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'wiki-folder-'));
  const wiki = join(root, 'wiki');
  mkdirSync(join(wiki, 'figures'), { recursive: true });
  writeFileSync(join(wiki, 'sample-eval.md'), entry());
  writeFileSync(join(wiki, 'figures', 'k.html'), figure);
  writeFileSync(join(wiki, 'figures', 'bars.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect width="10" height="10"/></svg>');
  writeFileSync(join(wiki, 'index.md'), '# Index\n\n- [Second](second.md)\n- [Sample eval](sample-eval.md)\n');
  writeFileSync(join(wiki, 'second.md'), '---\nid: second\ntitle: Second entry\n---\nOne paragraph.\n');
  writeFileSync(join(wiki, 'log.md'), '# Log\n');
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } } as never);
  const tool = new NativeDocumentTool(store);
  const topics: Record<string, string[]> = {};
  const folder = new WikiFolder({ root: () => wiki, store, tool, project: () => 'learning', topics: (id, list) => { topics[id] = list; } });
  return { root, wiki, store, tool, folder, topics, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('front matter maps to title, topics and sources; headings and figures become native blocks', () => {
  const read = readEntry('/nowhere', 'a.md', entry());
  assert.ok(!('problem' in read));
  if ('problem' in read) return;
  assert.deepEqual([read.id, read.title, read.topics], ['sample-eval', 'Sample eval', ['evals', 'loop']]);
  assert.deepEqual(read.sources, ['A synthetic source']);
  const types = read.document.blocks.map(block => block.type);
  assert.ok(types.includes('heading') && types.includes('text'));
  assert.equal(read.document.blocks.some(block => block.type === 'heading' && block.text === 'Sample eval'), false, 'the h1 is the title, not a section');
  assert.ok(read.warnings.some(w => w.includes('figures/k.html')), 'a missing figure is reported, not fatal');
  assert.deepEqual(parseFrontMatter('---\na: b\nlist:\n  - x\n  - y\n---\nbody').data, { a: 'b', list: ['x', 'y'] });
});

test('index.md gives the order; index and log are not entries', () => {
  assert.deepEqual(indexOrder('- [B](b.md)\n- [[a]]\n', [{ id: 'a', file: 'a.md' }, { id: 'b', file: 'b.md' }, { id: 'c', file: 'c.md' }]), ['b', 'a', 'c']);
  const f = fixture();
  try {
    const snapshot = f.folder.sync();
    assert.deepEqual(snapshot.entries.map(e => e.id), ['second', 'sample-eval']);
    assert.equal(f.store.list().length, 2);
  } finally { f.close(); }
});

test('an entry shows in the registry with its title, topics and a live figure, read from the file', () => {
  const f = fixture();
  try {
    const snapshot = f.folder.sync();
    assert.deepEqual(snapshot.problems, []);
    const summary = f.store.summary('sample-eval');
    assert.deepEqual([summary.title, summary.project, summary.purpose, summary.format], ['Sample eval', 'learning', 'consolidate', 'document']);
    assert.deepEqual(f.topics['sample-eval'], ['evals', 'loop']);
    const doc = f.tool.get('sample-eval').document;
    const interactive = doc.blocks.find(block => block.type === 'interactive');
    const image = doc.blocks.find(block => block.type === 'image');
    assert.equal(interactive?.type === 'interactive' && interactive.entry, 'figures/k.html');
    assert.deepEqual(image?.type === 'image' && [image.width, image.height], [400, 200]);
    assert.ok(f.store.content('sample-eval', f.store.revision('sample-eval').revision, 'figures/k.html').bytes.toString().includes('range'));
    assert.deepEqual(snapshot.entries.find(e => e.id === 'sample-eval')!.warnings, []);
  } finally { f.close(); }
});

test('an unchanged file is not registered again; an edit is a new revision of the same document with the old one kept', () => {
  const f = fixture();
  try {
    f.folder.sync();
    const first = f.store.revision('sample-eval').revision;
    assert.equal(f.folder.sync().entries.length, 2);
    assert.equal(f.store.revision('sample-eval').revision, first);
    f.store.preferences('sample-eval', { read: true });
    const readAt = f.store.summary('sample-eval').readAt;
    assert.ok(readAt);
    writeFileSync(join(f.wiki, 'sample-eval.md'), entry('\nA new paragraph.\n'));
    f.folder.sync();
    const second = f.store.revision('sample-eval').revision;
    assert.notEqual(second, first);
    assert.equal(f.store.detail('sample-eval').revisions!.length, 2);
    assert.ok(f.tool.documentAt('sample-eval', first), 'the version he read is still readable');
    // His reading mark stays on the document and names the revision he read, so the Board can show what is new since.
    assert.equal(f.store.summary('sample-eval').readAt, readAt);
    assert.equal(f.store.readMark('sample-eval')?.revision, first);
  } finally { f.close(); }
});

test('a figure that loads something remote is not shown; a bad entry is reported and the others still register', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.wiki, 'figures', 'k.html'), '<html><script src="https://example.test/x.js"></script></html>');
    writeFileSync(join(f.wiki, 'bad.md'), '---\nid: bad id!\n---\ntext');
    writeFileSync(join(f.wiki, 'empty.md'), '---\nid: empty\n---\n');
    const snapshot = f.folder.sync();
    assert.ok(snapshot.entries.find(e => e.id === 'sample-eval')!.warnings.some(w => w.includes('remote')));
    assert.deepEqual(snapshot.problems.map(p => p.file).sort(), ['bad.md', 'empty.md']);
    assert.equal(f.tool.get('sample-eval').document.blocks.some(block => block.type === 'interactive'), false);
  } finally { f.close(); }
});

test('a figure or image outside the folder, or through a link, is never read', () => {
  const f = fixture();
  try {
    mkdirSync(join(f.root, 'secret'));
    writeFileSync(join(f.root, 'secret', 'x.html'), figure);
    symlinkSync(join(f.root, 'secret', 'x.html'), join(f.wiki, 'figures', 'link.html'));
    writeFileSync(join(f.wiki, 'out.md'), '---\nid: out\n---\n## Part\n\n[a](../secret/x.html)\n\n[b](figures/link.html)\n\n[c](/etc/hosts.html)\n');
    f.folder.sync();
    assert.equal(f.tool.get('out').document.blocks.some(block => block.type === 'interactive'), false);
  } finally { f.close(); }
});

test('the folder path is configuration; a missing folder is not an error', () => {
  const base = { home: '/h', config: { sessionRoots: [] } } as never;
  assert.equal(configuredWikiRoot(base), '/h/Regie/learning/knowledge/wiki');
  assert.equal(configuredWikiRoot({ home: '/h', config: { sessionRoots: [], personal: { learningRoot: '/l' } } } as never), '/l/knowledge/wiki');
  assert.equal(configuredWikiRoot({ home: '/h', config: { sessionRoots: [], personal: { wikiRoot: '/w' } } } as never), '/w');
  const f = fixture();
  try {
    const none = new WikiFolder({ root: () => join(f.root, 'absent'), store: f.store, tool: f.tool, project: () => 'none', topics: () => {} });
    assert.deepEqual(none.sync(), { present: false, entries: [], problems: [], checkedAt: none.snapshot().checkedAt });
  } finally { f.close(); }
});

test('service: the wiki folder is read at start; the Library catalogue lists its entries; the API reports and syncs', async () => {
  const { BoardService } = await import('../server/service');
  const { createApi } = await import('../server/app');
  const home = mkdtempSync(join(tmpdir(), 'wiki-service-')), wiki = join(home, 'notes-wiki');
  mkdirSync(wiki);
  writeFileSync(join(wiki, 'sample-eval.md'), entry());
  const db = new BoardStore(join(home, 'board.sqlite'));
  const service = new BoardService({ home, dataDir: join(home, 'data'), demo: true, port: 47831,
    config: { sessionRoots: [], personal: { learningRoot: join(home, 'learning'), wikiRoot: wiki, memoryRoot: join(home, 'memory'), agentsEnabled: false, liveRoles: [] } } } as never, db);
  try {
    const app = createApi(service), origin = 'http://127.0.0.1:47831';
    const local = { 'Content-Type': 'application/json', Origin: origin, 'X-Master-Board-Action': 'local' };
    const before = await (await app.request(`${origin}/api/wiki`)).json() as { present: boolean; entries: { id: string; title: string }[] };
    assert.equal(before.present, true);
    assert.deepEqual(before.entries.map(e => [e.id, e.title]), [['sample-eval', 'Sample eval']]);
    const entries = (await service.catalogue.read(undefined, { warm: false })).entries;
    const row = entries.find(e => e.id === 'sample-eval');
    assert.ok(row, 'the Library lists the entry');
    assert.deepEqual([row!.title, row!.topics.includes('evals'), row!.lenses.includes('learning')], ['Sample eval', true, true]);
    writeFileSync(join(wiki, 'later.md'), '---\nid: later\ntitle: Later entry\n---\nText.\n');
    const synced = await (await app.request(`${origin}/api/wiki/sync`, { method: 'POST', headers: local, body: '{}' })).json() as { entries: { id: string }[] };
    assert.deepEqual(synced.entries.map(e => e.id).sort(), ['later', 'sample-eval']);
    const seen = await (await app.request(`${origin}/api/wiki`, { headers: { Cookie: 'mb_observer=1' } })).json() as { present: boolean; entries: unknown[]; problems: unknown[] };
    assert.deepEqual([seen.present, seen.entries, seen.problems], [false, [], []]);
    const observer = await app.request(`${origin}/api/wiki/sync`, { method: 'POST', headers: { ...local, Cookie: 'mb_observer=1' }, body: '{}' });
    assert.equal(observer.status, 403);
  } finally { db.close(); rmSync(home, { recursive: true, force: true }); }
});

test('a file never takes over an existing document that is not a wiki entry', () => {
  const f = fixture();
  try {
    f.tool.handle({ action: 'publish', id: 'second', title: 'Not a wiki page', project: 'learning', document: { schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'text', id: 'a', markdown: 'Own text.' }] } }, { provider: 'cli', sessionId: null });
    const snapshot = f.folder.sync();
    assert.ok(snapshot.problems.some(p => p.file === 'second.md' && p.problem === 'id already used by an existing document'));
    assert.equal(f.store.summary('second').title, 'Not a wiki page');
    assert.ok(snapshot.entries.some(e => e.id === 'sample-eval' && !e.problem));
  } finally { f.close(); }
});

test('a link with a bad percent escape does not stop the sync', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.wiki, 'pct.md'), '---\nid: pct\n---\n## Part\n\n[x](100%)\n\n[y](figures/%E0%A4%A.html)\n');
    const snapshot = f.folder.sync();
    assert.deepEqual(snapshot.problems, []);
    assert.ok(snapshot.entries.some(e => e.id === 'pct'));
    assert.ok(snapshot.entries.some(e => e.id === 'sample-eval'));
  } finally { f.close(); }
});
