import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ArtifactError } from '../server/artifacts';
import { PageStore } from '../server/page-store';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { pageTeaches } from '../server/page-outline';
import { headingTeaches, PAGE_REGION_IN_PATH, teachesProblem, teachesTree, TEACHES_OUTSIDE_STEP, TEACHES_STEP_DUPLICATE, TEACHES_TOO_MANY, TEACHES_UNKNOWN } from '../server/concept-teaches';
import { LibraryPathSchema } from '../server/library-schema';
import { artifactRefs } from '../shared/library';
import type { LibraryPath, LibraryTree } from '../shared/library';

// #409 (F2), part B: what a page, a page region and a document heading teach; a path step may ref a Board page.
// Synthetic tree, pages and documents only; no real data dir, no native session.
const TREE: LibraryTree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'evals', label: { en: 'Evals', fr: 'Évaluations' }, competences: ['core:evals'] }], topics: [
  { id: 'evals-group', kind: 'group', title: 'Evaluation', axis: 'evals', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null },
  { id: 'rubric', kind: 'topic', title: 'Grille de notation', axis: 'evals', parent: 'evals-group', homeArtifactId: 'home-rubric', homeKind: 'transitional', aliases: ['grille'], learning: null },
  { id: 'rubric-score', kind: 'topic', title: 'Score d’une grille', axis: 'evals', parent: 'evals-group', homeArtifactId: 'home-score', homeKind: 'transitional', aliases: [],
    learning: { since: '2026-11-18', goals: ['Turn a rubric into a score.'], prerequisites: ['rubric'] } },
] };
const topicOf = (id: string) => { const t = TREE.topics.find(topic => topic.id === id || topic.aliases.includes(id)); return t ? { id: t.id, kind: t.kind } : null; };
const PAGE = (score = 'rubric-score', extra = '') => `<!doctype html><html><body><h1>Évaluer un modèle</h1>
<section data-mb-step="grille" data-mb-teaches="rubric"><h2>Ce qu’est une grille</h2><p>Une grille liste des critères.</p></section>
<section data-mb-step="score" data-mb-teaches="${score}"><h2>Comment une grille devient un score</h2><p>On additionne les points.</p></section>${extra}</body></html>`;

test('#409 B: data-mb-teaches is read per step region; one outside a region is named', () => {
  assert.deepEqual(pageTeaches(PAGE()), { steps: { grille: ['rubric'], score: ['rubric-score'] }, outside: [], duplicates: [] });
  assert.deepEqual(pageTeaches('<section data-mb-step="a" data-mb-teaches=" rubric  grille "></section><div data-mb-teaches="rubric"></div>'),
    { steps: { a: ['rubric', 'grille'] }, outside: ['div'], duplicates: [] });
  assert.deepEqual(pageTeaches('<p>No teaches.</p>'), { steps: {}, outside: [], duplicates: [] });
  assert.deepEqual(headingTeaches([{ type: 'heading', id: 'score', teaches: ['rubric-score'] }, { type: 'text', id: 't', teaches: ['x'] }, { type: 'heading', id: 'plain' }]),
    [{ where: 'heading "score"', ids: ['rubric-score'] }]);
});

const ctx = (loaded = true) => teachesTree({ revision: loaded ? 'r1' : null, tree: loaded ? TREE : null, aliases: loaded ? Object.fromEntries(TREE.topics.flatMap(t => t.aliases.map(a => [a, t.id]))) : {} });
/** The corrected value the hint gives for one place: its « Example: <place>: <value> » line. */
const exampleFor = (error: string, place: string) => {
  const line = error.split('\n').find(l => l.startsWith(`Example: ${place}: `));
  assert.ok(line, `the hint shows a corrected ${place}: ${error}`);
  return line.slice(`Example: ${place}: `.length);
};
const regionIds = (error: string, step: string) => /^data-mb-teaches="([^"]*)"$/.exec(exampleFor(error, `region "${step}"`))![1];

test('#409 B: teaches ids are tree topics; the refusals give the fix and one example', () => {
  assert.equal(teachesProblem([{ where: 'teaches', ids: ['rubric', 'grille'] }], [], ctx()), null, 'a topic and an alias');
  const unknown = teachesProblem([{ where: 'region "score"', ids: ['scores'] }], [], ctx())!;
  assert.equal(unknown.code, TEACHES_UNKNOWN);
  assert.match(unknown.error, /region "score": "scores" is not in the Library tree/);
  assert.match(unknown.error, /board_library\(\{action: "read", target: "tree"\}\)/);
  assert.equal(regionIds(unknown.error, 'score'), 'rubric', 'the corrected region names a topic of the tree');
  assert.doesNotMatch(unknown.error, /Example: teaches:/, 'only the wrong place gets an example');
  assert.match(teachesProblem([{ where: 'teaches', ids: ['evals-group'] }], [], ctx())!.error, /"evals-group" is a group, not a concept/);
  const outside = teachesProblem([], ['div'], ctx())!;
  assert.equal(outside.code, TEACHES_OUTSIDE_STEP);
  assert.match(outside.error, /<div> without data-mb-step/);
  const noTree = teachesProblem([{ where: 'teaches', ids: ['rubric'] }], [], ctx(false))!;
  assert.match(noTree.error, /no Library tree yet .* publish without teaches, data-mb-teaches and heading teaches/);
  assert.doesNotMatch(noTree.error, /Example/);
});

test('#409 B: a path step may ref a Board page at a region', () => {
  const path = (refs: unknown[]) => ({ schema: 'board.path/1', id: 'p', title: 'P', steps: [{ id: 's1', title: 'S1', estMinutes: 5, kind: 'read', refs }], next: 's1' });
  assert.ok(LibraryPathSchema.safeParse(path([{ pageId: 'eval-page', step: 'score' }, { artifactId: 'home-rubric' }])).success);
  assert.equal(LibraryPathSchema.safeParse(path([{ pageId: 'eval-page', artifactId: 'x' }])).success, false, 'a ref is one kind or the other');
  assert.deepEqual(artifactRefs([{ pageId: 'eval-page' }, { artifactId: 'home-rubric', questionId: 'q' }]), [{ artifactId: 'home-rubric', questionId: 'q' }]);
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'concept-teaches-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library/paths'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  for (const id of ['home-rubric', 'home-score']) {
    const bundle = join(root, id); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
  }
  const actor = { role: 'tutor' as const, agentName: 'Tutor', provider: 'claude' as const, nativeSessionId: '10000000-0000-4000-8000-000000000001' };
  const file = (relative: string, value: unknown) => { const text = JSON.stringify(value, null, 1) + '\n'; writeFileSync(join(learning, relative), text); return createHash('sha256').update(text).digest('hex'); };
  const importTree = (tree: LibraryTree = TREE) => service.library.write(actor, { command: 'import-tree', requestId: randomUUID(), expectedRevision: service.library.tree().revision, reason: 'Import the synthetic tree.', sha256: file('tutor/library/tree.json', tree) });
  const importPath = (value: LibraryPath) => service.library.write(actor, { command: 'import-path', requestId: randomUUID(), id: value.id,
    expectedRevision: service.knowledge.get({ kind: 'path', id: value.id })?.revision ?? null, reason: 'Import the synthetic path.', sha256: file(`tutor/library/paths/${value.id}.json`, value) });
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const agent = randomUUID();
  const publish = (input: Record<string, unknown>, path: string | null = null) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent, path }, input: { title: 'Évaluer un modèle', project: 'none', origin: 'work', reason: 'course', purpose: 'consolidate', topics: ['evals'], ...input } }) });
  const document = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/document', { method: 'POST', headers,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent }, input }) });
  return { root, service, importTree, importPath, publish, document, close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const send = async (response: Response | Promise<Response>, status: number, code?: string) => {
  const r = await response, text = await r.text();
  assert.equal(r.status, status, text);
  if (code) assert.equal(JSON.parse(text).code, code, text);
  return JSON.parse(text);
};

test('#409 B: a page publish keeps what each version teaches, and refuses ids the tree lacks', async () => {
  const f = fixture();
  try {
    // Before the tree: a page that declares teaches is refused with the right hint; a page without stays allowed.
    assert.match((await send(f.publish({ id: 'eval-page', html: PAGE() }), 400, TEACHES_UNKNOWN)).error, /no Library tree yet/);
    await send(f.publish({ id: 'plain-page', html: '<!doctype html><p>Nothing taught.</p>' }), 200);
    assert.equal('teaches' in f.service.pages.get('plain-page').latest, false, 'a page that teaches nothing stores nothing');
    f.importTree();
    await send(f.publish({ id: 'eval-page', html: PAGE() }), 200);
    assert.deepEqual(f.service.pages.get('eval-page').latest.teaches, { page: [], steps: { grille: ['rubric'], score: ['rubric-score'] } });
    // The same HTML adds no version; the same HTML with another whole-page teaches does, and later publishes keep it.
    assert.equal((await send(f.publish({ id: 'eval-page', html: PAGE() }), 200)).changed, false);
    const v2 = await send(f.publish({ id: 'eval-page', html: PAGE(), teaches: ['grille'] }), 200);
    assert.equal(v2.changed, true);
    assert.equal(f.service.pages.get('eval-page').latest.version, 2);
    assert.deepEqual(f.service.pages.get('eval-page').latest.teaches?.page, ['grille']);
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score rubric') }), 200);
    assert.deepEqual(f.service.pages.get('eval-page').latest.teaches, { page: ['grille'], steps: { grille: ['rubric'], score: ['rubric-score', 'rubric'] } }, 'version 3 keeps the page-level list');
    assert.deepEqual(f.service.pages.get('eval-page').versions.find(v => v.version === 1)?.teaches?.steps.score, ['rubric-score'], 'version 1 keeps its own');
    // Refusals.
    const unknown = await send(f.publish({ id: 'eval-page', html: PAGE('scores') }), 400, TEACHES_UNKNOWN);
    assert.match(unknown.error, /region "score": "scores" is not in the Library tree/);
    await send(f.publish({ id: 'eval-page', html: PAGE(), teaches: ['evals-group'] }), 400, TEACHES_UNKNOWN);
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score', '<aside data-mb-teaches="rubric">An aside.</aside>') }), 400, TEACHES_OUTSIDE_STEP);
    assert.equal(f.service.pages.get('eval-page').latest.version, 3, 'a refused publish adds no version');
  } finally { f.close(); }
});

test('#409 B: a native heading teaches; a path step refs a page region; stored pages keep loading', async () => {
  const f = fixture();
  try {
    f.importTree();
    const doc = (teaches?: unknown) => ({ schema: 'master-board.document/1', lang: 'fr', blocks: [
      { type: 'heading', id: 'score', level: 2, text: 'Comment une grille devient un score', ...(teaches ? { teaches } : {}) }, { type: 'text', id: 'how', markdown: 'On additionne les points.' }] });
    await send(f.document({ action: 'publish', id: 'eval-doc', title: 'Évaluer un modèle', project: 'none', document: doc(['rubric-score']) }), 200);
    const got = await send(f.document({ action: 'get', id: 'eval-doc' }), 200);
    assert.deepEqual(f.service.nativeDocuments.get('eval-doc').document.blocks[0], { type: 'heading', id: 'score', level: 2, text: 'Comment une grille devient un score', teaches: ['rubric-score'],
      teachesTopics: { 'rubric-score': { topic: 'rubric-score', tree: f.service.library.tree().revision } } }, JSON.stringify(got).slice(0, 200));
    await send(f.document({ action: 'publish', id: 'eval-doc-2', title: 'Autre', project: 'none', document: doc(['nowhere']) }), 400, TEACHES_UNKNOWN);
    await send(f.document({ action: 'section', id: 'eval-doc', sectionId: 'score', expectedRevision: got.revision,
      blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score', teaches: ['evals-group'] }] }), 400, TEACHES_UNKNOWN);

    // A path step may ref the page at a region; a missing region or page is refused at import.
    await send(f.publish({ id: 'eval-page', html: PAGE() }), 200);
    const path = (refs: LibraryPath['steps'][number]['refs']): LibraryPath => ({ schema: 'board.path/1', id: 'healthbench', title: 'HealthBench', steps: [
      { id: 'step-1', title: 'Ce qu’est une grille', estMinutes: 10, kind: 'read', refs: [{ pageId: 'eval-page', step: 'grille' }] },
      { id: 'step-2', title: 'Une grille devient un score', estMinutes: 10, kind: 'verify', refs }], next: 'step-1' });
    f.importPath(path([{ pageId: 'eval-page', step: 'score' }, { artifactId: 'home-score' }]));
    assert.deepEqual(f.service.library.path('healthbench').path.steps[1].refs, [{ pageId: 'eval-page', step: 'score' }, { artifactId: 'home-score' }]);
    assert.throws(() => f.importPath(path([{ pageId: 'eval-page', step: 'missing' }])), (e: any) => e.code === 'LIBRARY_REFERENCE_NOT_FOUND' && e.issues[0].step === 'missing');
    assert.throws(() => f.importPath(path([{ pageId: 'no-page' }])), (e: any) => e.code === 'LIBRARY_REFERENCE_NOT_FOUND' && e.issues[0].pageId === 'no-page');
    // Course memberships read only the artifact refs of a path that also refs pages.
    assert.ok(f.service.artifacts.list().some(a => a.id === 'home-score'));

    // A page stored before #409 (its version has no teaches) loads and is served.
    const old = f.service.pages.publish({ id: 'old-page', title: 'Old', project: 'none', purpose: 'explain', origin: 'work', html: '<!doctype html><section data-mb-step="a"><p>Old.</p></section>' } as never,
      { provider: 'claude', sessionId: 'synthetic', path: null });
    assert.equal(f.service.pages.get(old.id).latest.teaches, undefined);
    assert.match(f.service.pages.served(old.id, 1), /Old\./);
  } finally { f.close(); }
});

test('#409 B: each teaches hint, followed on the refused publish, gives a publish the Board accepts', async () => {
  const f = fixture();
  try {
    const noTree = await send(f.publish({ id: 'eval-page', html: PAGE(), teaches: ['rubric'] }), 400, TEACHES_UNKNOWN);
    assert.match(noTree.error, /publish without teaches, data-mb-teaches and heading teaches/);
    await send(f.publish({ id: 'eval-page', html: PAGE().replaceAll(/ data-mb-teaches="[^"]*"/g, '') }), 200);
    f.importTree();
    const unknown = await send(f.publish({ id: 'eval-page', html: PAGE('scores') }), 400, TEACHES_UNKNOWN);
    await send(f.publish({ id: 'eval-page', html: PAGE(regionIds(unknown.error, 'score')) }), 200);
    const group = await send(f.publish({ id: 'eval-page', html: PAGE(), teaches: ['evals-group'] }), 400, TEACHES_UNKNOWN);
    await send(f.publish({ id: 'eval-page', html: PAGE(), teaches: JSON.parse(exampleFor(group.error, 'teaches')) }), 200);
    // Outside a region: move it onto the step region, or remove it and give the whole page teaches.
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score', '<aside data-mb-teaches="rubric">An aside.</aside>') }), 400, TEACHES_OUTSIDE_STEP);
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score rubric', '<aside>An aside.</aside>') }), 200);
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score', '<aside>An aside.</aside>'), teaches: ['rubric'] }), 200);
    const heading = (teaches: string[]) => ({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score', teaches }, { type: 'text', id: 'how', markdown: 'On additionne.' }] });
    const badHeading = await send(f.document({ action: 'publish', id: 'eval-doc', title: 'Évaluer', project: 'none', document: heading(['nowhere']) }), 400, TEACHES_UNKNOWN);
    await send(f.document({ action: 'publish', id: 'eval-doc', title: 'Évaluer', project: 'none', document: heading(JSON.parse(exampleFor(badHeading.error, 'heading "score"').replace(/^"teaches": /, ''))) }), 200);
    // Two wrong places: one example each; applying both passes.
    const both = await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score lost'), teaches: ['gone'] }), 400, TEACHES_UNKNOWN);
    await send(f.publish({ id: 'eval-page', html: PAGE(regionIds(both.error, 'score')), teaches: JSON.parse(exampleFor(both.error, 'teaches')) }), 200);
  } finally { f.close(); }
});

/** The tree after `grille` moves from rubric to rubric-score: a valid import. */
const MOVED: LibraryTree = { ...TREE, topics: TREE.topics.map(t => t.id === 'rubric' ? { ...t, aliases: [] } : t.id === 'rubric-score' ? { ...t, aliases: ['grille'] } : t) };
const heading = (teaches: string[], text = 'Score') => ({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'heading', id: 'score', level: 2, text, teaches }, { type: 'text', id: 'how', markdown: 'On additionne.' }] });
const headingTopics = (f: ReturnType<typeof fixture>, id: string) => (f.service.nativeDocuments.get(id).document.blocks[0] as { teachesTopics?: Record<string, { topic: string | null }> }).teachesTopics;

test('#409 B: every path that writes a version keeps what an unchanged declaration named', async () => {
  const f = fixture();
  try {
    f.importTree();
    const treeOne = f.service.library.tree().revision;
    // 1. A page by id, 2. a page by its file path (no id), 3. a document found by its title, 4. the owner's text edit.
    await send(f.publish({ id: 'by-id', html: PAGE('grille') }), 200);
    const byPath = await send(f.publish({ title: 'Page par chemin', html: PAGE('grille') }, '/synthetic/eval.html'), 200) as unknown as { id: string };
    const doc = await send(f.document({ action: 'publish', title: 'Document par titre', project: 'none', document: heading(['grille']) }), 200) as unknown as { id: string; revision: string };
    assert.deepEqual(f.service.pages.get('by-id').latest.teachesTopics?.grille, { topic: 'rubric', tree: treeOne });
    f.importTree(MOVED);
    assert.equal(f.service.library.topic('grille')?.id, 'rubric-score', 'the alias now names another topic');
    await send(f.publish({ id: 'by-id', html: PAGE('grille', '<p>v2</p>') }), 200);
    await send(f.publish({ title: 'Page par chemin', html: PAGE('grille', '<p>v2</p>') }, '/synthetic/eval.html'), 200);
    assert.equal(f.service.pages.get(byPath.id).latest.version, 2, 'the file path found the same page');
    const v2 = await send(f.document({ action: 'publish', title: 'Document par titre', project: 'none', expectedRevision: doc.revision, document: heading(['grille'], 'Score v2') }), 200) as unknown as { revision: string };
    const edited = f.service.nativeDocuments.ownerSection(doc.id, 'score', { markdown: 'Texte du propriétaire.', expectedRevision: v2.revision });
    await send(f.document({ action: 'section', id: doc.id, sectionId: 'score', expectedRevision: edited.revision, blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score v4', teaches: ['grille'] }] }), 200);
    for (const id of ['by-id', byPath.id]) assert.equal(f.service.pages.get(id).latest.teachesTopics?.grille.topic, 'rubric', `page ${id} keeps rubric`);
    assert.equal(headingTopics(f, doc.id)?.grille.topic, 'rubric', 'the document keeps rubric after the owner edit and the next section');
    // A new declaration of the same alias, on a new page, names what the alias names now.
    await send(f.publish({ id: 'new-page', html: PAGE('grille') }), 200);
    assert.equal(f.service.pages.get('new-page').latest.teachesTopics?.grille.topic, 'rubric-score');
    // What an agent sends in teachesTopics is replaced: only the Board writes it.
    const sent = await send(f.document({ action: 'publish', id: 'forged', title: 'Forgé', project: 'none', document: { ...heading(['rubric']),
      blocks: [{ ...heading(['rubric']).blocks[0], teachesTopics: { rubric: { topic: 'rubric-score', tree: 'x' } } }, heading(['rubric']).blocks[1]] } }), 200) as unknown as { id: string };
    assert.equal(headingTopics(f, sent.id)?.rubric.topic, 'rubric');
  } finally { f.close(); }
});

test('#409 B: a publish that fails after its version is written never changes what that version names', async () => {
  const f = fixture();
  try {
    f.importTree();
    const service = f.service as unknown as { publishCatalogueNeed: (...args: unknown[]) => unknown };
    const real = service.publishCatalogueNeed.bind(f.service);
    service.publishCatalogueNeed = () => { throw new Error('simulated failure after the version'); };
    const failed = await f.publish({ id: 'eval-page', html: PAGE('grille') });
    assert.equal(failed.status, 502, 'the publish answers an error');
    assert.equal(f.service.pages.get('eval-page').latest.teachesTopics?.grille.topic, 'rubric', 'the version and what it names were written together');
    service.publishCatalogueNeed = real;
    f.importTree(MOVED);
    const retry = await send(f.publish({ id: 'eval-page', html: PAGE('grille') }), 200) as unknown as { changed: boolean };
    assert.equal(retry.changed, false);
    assert.equal(f.service.pages.get('eval-page').latest.version, 1);
    assert.equal(f.service.pages.get('eval-page').latest.teachesTopics?.grille.topic, 'rubric', 'the retry reuses what version 1 named');
  } finally { f.close(); }
});

test('#409 B: a region id is exact and unique; a republish never breaks a programme step', async () => {
  const f = fixture();
  try {
    f.importTree();
    // Two regions with one id, one of them teaching: refused, and the hint, followed, passes.
    const twice = `<!doctype html><section data-mb-step="one" data-mb-teaches="rubric"><p>A.</p></section><section data-mb-step="one"><p>B.</p></section>`;
    const dup = await send(f.publish({ id: 'twice', html: twice }), 400, TEACHES_STEP_DUPLICATE);
    assert.match(dup.error, /data-mb-step="one-2"/);
    await send(f.publish({ id: 'twice', html: twice.replace('<section data-mb-step="one"><p>B.', '<section data-mb-step="one-2"><p>B.') }), 200);
    // A path step refs a region by its exact id, found once.
    await send(f.publish({ id: 'eval-page', html: PAGE() }), 200);
    const path = (step: string): LibraryPath => ({ schema: 'board.path/1', id: 'healthbench', title: 'HealthBench', steps: [{ id: 's2', title: 'Score', estMinutes: 10, kind: 'read', refs: [{ pageId: 'eval-page', step }] }], next: 's2' });
    assert.throws(() => f.importPath(path('SCORE')), (e: any) => e.code === 'LIBRARY_REFERENCE_NOT_FOUND', 'the case must match');
    await send(f.publish({ id: 'plain-twice', html: '<!doctype html><section data-mb-step="a"></section><section data-mb-step="a"></section>' }), 200);
    assert.throws(() => f.importPath({ ...path('a'), steps: [{ ...path('a').steps[0], refs: [{ pageId: 'plain-twice', step: 'a' }] }] }), (e: any) => e.code === 'LIBRARY_REFERENCE_NOT_FOUND', 'a region found twice is ambiguous');
    f.importPath(path('score'));
    // A republish that removes the region, or repeats it, is refused with the path named; the path stays importable.
    const removed = await send(f.publish({ id: 'eval-page', html: '<!doctype html><section data-mb-step="grille" data-mb-teaches="rubric"><p>Seule.</p></section>' }), 400, PAGE_REGION_IN_PATH);
    assert.match(removed.error, /path "healthbench", step "s2" refs region "score", which this version removes/);
    assert.match(removed.error, /Fix: keep exactly one data-mb-step="score" region/);
    const repeated = await send(f.publish({ id: 'eval-page', html: PAGE().replace(' data-mb-teaches="rubric-score"', '') + '<section data-mb-step="score"><p>Encore.</p></section>' }), 400, PAGE_REGION_IN_PATH);
    assert.match(repeated.error, /refs region "score", which this version holds more than once/);
    await send(f.publish({ id: 'eval-page', html: PAGE('rubric-score', '<p>Gardée.</p>') }), 200, undefined);
    f.importPath({ ...path('score'), title: 'HealthBench, réimporté' });
    assert.equal(f.service.library.path('healthbench').path.title, 'HealthBench, réimporté');
  } finally { f.close(); }
});

test('#409 B: the import script goes through the same checks; a bare store refuses what it cannot check', async () => {
  const f = fixture();
  try {
    f.importTree();
    // Version 1 from a file, a programme step on its region "score".
    const file = join(f.root, 'eval.html'); writeFileSync(file, PAGE());
    const v1 = await send(f.publish({ title: 'Évaluer un modèle', html: PAGE() }, realpathSync(file)), 200) as unknown as { id: string };
    f.importPath({ schema: 'board.path/1', id: 'healthbench', title: 'HealthBench', steps: [{ id: 's2', title: 'Score', estMinutes: 10, kind: 'read', refs: [{ pageId: v1.id, step: 'score' }] }], next: 's2' });
    // The importer, on the same file without the region: refused, version 1 stays, the programme can be re-imported.
    writeFileSync(file, '<!doctype html><section data-mb-step="grille" data-mb-teaches="rubric"><p>Sans le score.</p></section>');
    const spec = join(f.root, 'spec.json');
    writeFileSync(spec, JSON.stringify([{ file, title: 'Évaluer un modèle', project: 'none', purpose: 'explain', origin: 'work' }]));
    const run = () => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/import-pages.ts', spec], { cwd: process.cwd(), encoding: 'utf8',
      env: { HOME: f.root, MASTER_BOARD_DATA_DIR: f.root, PATH: process.env.PATH ?? '/usr/bin:/bin', TZ: 'Europe/Paris' } });
    const refused = run();
    assert.notEqual(refused.status, 0, refused.stdout);
    assert.match(refused.stderr, /PAGE_REGION_IN_PATH: path "healthbench", step "s2" refs region "score", which this version removes/);
    assert.equal(f.service.pages.get(v1.id).latest.version, 1, 'version 1 is still the current version');
    f.importPath({ schema: 'board.path/1', id: 'healthbench', title: 'HealthBench, réimporté', steps: [{ id: 's2', title: 'Score', estMinutes: 10, kind: 'read', refs: [{ pageId: v1.id, step: 'score' }] }], next: 's2' });
    // The same importer on a file that keeps the region: version 2, with what its ids name.
    writeFileSync(file, PAGE('rubric-score grille', '<p>v2</p>'));
    const ok = run();
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(f.service.pages.get(v1.id).latest.version, 2);
    assert.equal(f.service.pages.get(v1.id).latest.teachesTopics?.grille.topic, 'rubric');
    // A store with no guard, and a registration outside board_document, refuse a declaration they cannot check.
    const bare = new PageStore(join(f.root, 'bare'));
    assert.throws(() => bare.publish({ title: 'Bare', project: 'none', purpose: 'explain', origin: 'work', html: PAGE() } as never, { provider: 'cli', sessionId: null, path: null }),
      (e: any) => e.code === 'PAGE_TEACHES_UNCHECKED');
    assert.equal(bare.publish({ title: 'Bare', project: 'none', purpose: 'explain', origin: 'work', html: '<p>Nothing taught.</p>' } as never, { provider: 'cli', sessionId: null, path: null }).version, 1);
    const bundle = join(f.root, 'cli-doc'); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'heading', id: 'score', level: 2, text: 'Score', teaches: ['rubric'] }, { type: 'text', id: 't', markdown: 'Texte.' }] }));
    assert.throws(() => f.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'cli-doc', title: 'CLI', kind: 'explanation', summary: 'S.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle),
      (e: any) => e instanceof ArtifactError && e.code === 'ARTIFACT_TEACHES_UNCHECKED');
  } finally { f.close(); }
});

/** A page whose regions r1…rN each teach one concept, alternately `rubric` and `rubric-score`. */
const regionsPage = (n: number) => `<!doctype html><html><body>${Array.from({ length: n }, (_, i) =>
  `<section data-mb-step="r${i + 1}" data-mb-teaches="${i % 2 ? 'rubric-score' : 'rubric'}"><h2>Partie ${i + 1}</h2><p>Texte.</p></section>`).join('')}</body></html>`;
/** The TEACHES_TOO_MANY example, applied to the HTML as an author would: the merged ids on one region, none on the others. */
const followMerge = (html: string, error: string) => {
  const line = error.split('\n').find(l => l.startsWith('Example: '));
  assert.ok(line, `the hint shows an example: ${error}`);
  const [, into, ids, rest] = /^Example: region "([^"]+)": data-mb-teaches="([^"]*)"; remove data-mb-teaches from (.*)\.$/.exec(line)!;
  let out = html.replace(new RegExp(`data-mb-step="${into}" data-mb-teaches="[^"]*"`), `data-mb-step="${into}" data-mb-teaches="${ids}"`);
  for (const [, step] of rest.matchAll(/region "([^"]+)"/g)) out = out.replace(new RegExp(`(data-mb-step="${step}") data-mb-teaches="[^"]*"`), '$1');
  return out;
};

test('#409: at most 6 places teach on a page or a document; the refusal names them, and its hint, followed, passes', async () => {
  const f = fixture();
  try {
    f.importTree();
    // Six regions: accepted. Seven: refused, with every region named in page order and the cap.
    await send(f.publish({ id: 'six', html: regionsPage(6) }), 200);
    const seven = await send(f.publish({ id: 'seven', html: regionsPage(7) }), 400, TEACHES_TOO_MANY);
    assert.match(seven.error, /^TEACHES_TOO_MANY: this page declares 7 places that teach: region "r1", region "r2", region "r3", region "r4", region "r5", region "r6", region "r7"\. The cap is 6 per page\./);
    assert.match(seven.error, /Fix: merge regions that teach close concepts into one \(their content and their data-mb-teaches\), or split the page into several steps/);
    assert.match(seven.error, /^Example: region "r6": data-mb-teaches="rubric-score rubric"; remove data-mb-teaches from region "r7"\.$/m);
    const followed = followMerge(regionsPage(7), seven.error);
    assert.deepEqual(pageTeaches(followed).steps, { r1: ['rubric'], r2: ['rubric-score'], r3: ['rubric'], r4: ['rubric-score'], r5: ['rubric'], r6: ['rubric-score', 'rubric'] });
    await send(f.publish({ id: 'seven', html: followed }), 200);
    // Teaching as a whole counts as one: alone, accepted; with six regions, seven places, refused; its hint passes too.
    await send(f.publish({ id: 'whole', html: '<!doctype html><p>Une page entière.</p>', teaches: ['rubric'] }), 200);
    const wholeSix = await send(f.publish({ id: 'whole-six', html: regionsPage(6), teaches: ['rubric'] }), 400, TEACHES_TOO_MANY);
    assert.match(wholeSix.error, /declares 7 places that teach: region "r1", .*region "r6", and the whole page \(it counts as one\)\./);
    await send(f.publish({ id: 'whole-six', html: followMerge(regionsPage(6), wholeSix.error), teaches: ['rubric'] }), 200);
    // A page stored before the cap with nine regions keeps loading; its republish is refused the same way.
    const guard = f.service.pages.teachesGuard;
    f.service.pages.teachesGuard = () => null;
    await send(f.publish({ id: 'old-nine', html: regionsPage(9) }), 200);
    f.service.pages.teachesGuard = guard;
    assert.ok(f.service.pages.get('old-nine'), 'the stored page keeps loading');
    const nine = await send(f.publish({ id: 'old-nine', html: regionsPage(9) + '<!-- edit -->' }), 400, TEACHES_TOO_MANY);
    assert.match(nine.error, /^Example: region "r6": data-mb-teaches="rubric-score rubric"; remove data-mb-teaches from region "r7", region "r8", region "r9"\.$/m);
    await send(f.publish({ id: 'old-nine', html: followMerge(regionsPage(9), nine.error) }), 200);
    // A native document: seven headings that teach, refused with every heading in order and the cap, and no example
    // (Board manager, 18/11: a document's example cannot be fully checked). Merged by hand, it passes.
    const headings = (n: number, teaches: (i: number) => string[] | undefined = i => [i % 2 ? 'rubric-score' : 'rubric']) => ({ schema: 'master-board.document/1', lang: 'fr', blocks: Array.from({ length: n }, (_, i) => [
      { type: 'heading', id: `h${i + 1}`, level: 2, text: `Partie ${i + 1}`, ...(teaches(i) ? { teaches: teaches(i) } : {}) }, { type: 'text', id: `t${i + 1}`, markdown: 'Texte.' }]).flat() });
    const doc = await send(f.document({ action: 'publish', id: 'seven-doc', title: 'Sept', project: 'none', document: headings(7) }), 400, TEACHES_TOO_MANY);
    assert.match(doc.error, /^TEACHES_TOO_MANY: this document declares 7 places that teach: heading "h1", .*heading "h7"\. The cap is 6 per document\./);
    assert.match(doc.error, /^Fix: merge sections that teach close concepts into one \(their content and their teaches\), or split the document into several steps, one document each\.$/m);
    assert.doesNotMatch(doc.error, /^Example:/m, 'no example for a document');
    await send(f.document({ action: 'publish', id: 'seven-doc', title: 'Sept', project: 'none', document: headings(7, i => i < 5 ? [i % 2 ? 'rubric-score' : 'rubric'] : i === 5 ? ['rubric', 'rubric-score'] : undefined) }), 200);
  } finally { f.close(); }
});

/** Seven topics of their own, so that a heading or region can carry many distinct ids. */
const WIDE: LibraryTree = { ...TREE, topics: [...TREE.topics, ...Array.from({ length: 7 }, (_, i) => ({ id: `c${i + 1}`, kind: 'topic' as const, title: `Concept ${i + 1}`, axis: 'evals',
  parent: 'evals-group', homeArtifactId: 'home-rubric', homeKind: 'transitional' as const, aliases: [], learning: null }))] };

test('#409 cap: a republish that omits teaches counts the page-level teaches it keeps (API and import)', async () => {
  const f = fixture();
  try {
    f.importTree();
    // Five regions and the whole page: six places, accepted.
    await send(f.publish({ id: 'kept', html: regionsPage(5), teaches: ['rubric'] }), 200);
    // Six regions, teaches omitted: the store keeps the page-level teaches, so seven places would be stored. Refused.
    const refused = await send(f.publish({ id: 'kept', html: regionsPage(6) }), 400, TEACHES_TOO_MANY);
    assert.match(refused.error, /declares 7 places that teach: .*region "r6", and the whole page \(it counts as one\)/);
    assert.equal(f.service.pages.get('kept').latest.version, 1, 'nothing stored');
    // The import script on a file with six regions and no teaches in its spec: refused the same way.
    const file = join(f.root, 'kept.html'); writeFileSync(file, regionsPage(5));
    const v1 = await send(f.publish({ title: 'Importée', html: regionsPage(5), teaches: ['rubric'] }, realpathSync(file)), 200) as unknown as { id: string };
    writeFileSync(file, regionsPage(6));
    const spec = join(f.root, 'spec.json');
    writeFileSync(spec, JSON.stringify([{ file, title: 'Importée', project: 'none', purpose: 'explain', origin: 'work' }]));
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/import-pages.ts', spec], { cwd: process.cwd(), encoding: 'utf8',
      env: { HOME: f.root, MASTER_BOARD_DATA_DIR: f.root, PATH: process.env.PATH ?? '/usr/bin:/bin', TZ: 'Europe/Paris' } });
    assert.notEqual(run.status, 0, run.stdout);
    assert.match(run.stderr, /TEACHES_TOO_MANY: this page declares 7 places/);
    assert.equal(f.service.pages.get(v1.id).latest.version, 1);
  } finally { f.close(); }
});

test('#409 cap: the refusal keeps the HTML order of the regions, numeric ids too', async () => {
  const f = fixture();
  try {
    f.importTree();
    const order = ['7', '1', '6', '2', '5', '3', '4'];
    const html = `<!doctype html>${order.map((step, i) => `<section data-mb-step="${step}" data-mb-teaches="${i % 2 ? 'rubric-score' : 'rubric'}"><p>${step}</p></section>`).join('')}`;
    const refused = await send(f.publish({ id: 'numeric', html }), 400, TEACHES_TOO_MANY);
    assert.match(refused.error, /declares 7 places that teach: region "7", region "1", region "6", region "2", region "5", region "3", region "4"\./);
    assert.match(refused.error, /^Example: region "3": data-mb-teaches="[^"]*"; remove data-mb-teaches from region "4"\.$/m);
  } finally { f.close(); }
});

test('#409 cap: a document gets no example, whatever the edit: the refusal names every heading in order and the cap', async () => {
  const f = fixture();
  try {
    f.importTree(WIDE);
    const heading = (i: number, teaches?: string[]) => [{ type: 'heading', id: `h${i}`, level: 2, text: `Partie ${i}`, ...(teaches ? { teaches } : {}) }, { type: 'text', id: `t${i}`, markdown: 'Texte.' }];
    const rule = (error: string, names: string) => {
      assert.match(error, new RegExp(`^TEACHES_TOO_MANY: this document declares 7 places that teach: ${names}\\. The cap is 6 per document\\.$`, 'm'));
      assert.match(error, /^Fix: merge sections that teach close concepts into one/m);
      assert.doesNotMatch(error, /^Example:/m, `no example: ${error}`);
    };
    // A section edit that adds a seventh teaching heading inside one section: the refusal names all seven, no example
    // (an example could target headings outside the section the edit may change).
    const six = await send(f.document({ action: 'publish', id: 'section-doc', title: 'Sections', project: 'none', document: { schema: 'master-board.document/1', lang: 'fr',
      blocks: [1, 2, 3, 4, 5, 6].flatMap(i => heading(i, [`c${i}`])) } }), 200);
    const section = await send(f.document({ action: 'section', id: 'section-doc', sectionId: 'h3', expectedRevision: six.revision,
      blocks: [...heading(3, ['c3']), ...heading(9, ['c7'])] }), 400, TEACHES_TOO_MANY);
    rule(section.error, 'heading "h1", heading "h2", heading "h3", heading "h9", heading "h4", heading "h5", heading "h6"');
    // Six ids on the sixth heading and one more on the seventh (a merge would exceed the schema's 6 ids per heading), and
    // an image whose asset is missing (a corrected version would fail DOCUMENT_ASSET): no example either.
    const blocks = [...[1, 2, 3, 4, 5].flatMap(i => heading(i, ['rubric'])), ...heading(6, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']), ...heading(7, ['c7']),
      { type: 'image', id: 'img', src: 'absent.png', width: 100, height: 100, alt: 'Absente' }];
    const wide = await send(f.document({ action: 'publish', id: 'wide-doc', title: 'Large', project: 'none', document: { schema: 'master-board.document/1', lang: 'fr', blocks } }), 400, TEACHES_TOO_MANY);
    rule(wide.error, 'heading "h1", heading "h2", heading "h3", heading "h4", heading "h5", heading "h6", heading "h7"');
  } finally { f.close(); }
});

test('#409 cap: a page that also removes a region a path refs gets no example (applying it would still be refused)', async () => {
  const f = fixture();
  try {
    f.importTree();
    const v1 = await send(f.publish({ id: 'pathed', html: regionsPage(6) }), 200) as unknown as { id: string };
    f.importPath({ schema: 'board.path/1', id: 'parcours', title: 'Parcours', steps: [{ id: 's1', title: 'R1', estMinutes: 5, kind: 'read', refs: [{ pageId: v1.id, step: 'r1' }] }], next: 's1' });
    const withoutR1 = regionsPage(8).replace(/<section data-mb-step="r1"[^]*?<\/section>/, '');
    const page = await send(f.publish({ id: 'pathed', html: withoutR1 }), 400, TEACHES_TOO_MANY);
    assert.doesNotMatch(page.error, /^Example:/m, `no example that would still be refused: ${page.error}`);
  } finally { f.close(); }
});
