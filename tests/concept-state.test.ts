import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { LibraryTree } from '../shared/library';
import { boardTools } from '../scripts/board-tools.mjs';

/*
 * #409 (F2), part D: the read model per concept (server/concept-state.ts, GET /api/concepts/state). Synthetic tree,
 * pages, documents, answers and courses only; no real data dir, no native session. The fixture is part C's
 * (tests/concept-views.test.ts), with helpers that write the old records and the answers the read model reads.
 */
const TREE: LibraryTree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'evals', label: { en: 'Evals', fr: 'Évaluations' }, competences: ['core:evals'] }], topics: [
  { id: 'rubric', kind: 'topic', title: 'Grille de notation', axis: 'evals', parent: null, homeArtifactId: 'home-rubric', homeKind: 'savoir', aliases: ['grille'], learning: null },
  { id: 'rubric-score', kind: 'topic', title: 'Score d’une grille', axis: 'evals', parent: null, homeArtifactId: 'home-score', homeKind: 'transitional', aliases: [],
    learning: { since: '2026-11-18', goals: ['Turn a rubric into a score.'], prerequisites: ['rubric'] } },
] };
const PAGE = `<!doctype html><html><body><h1>Évaluer un modèle</h1>
<section data-mb-step="grille" data-mb-teaches="grille"><h2>Ce qu’est une grille</h2><p>Une grille liste des critères.</p></section>
<section data-mb-step="score" data-mb-teaches="rubric-score"><h2>Comment une grille devient un score</h2><p>On additionne les points.</p></section>
<section data-mb-step="notes"><p>Sans enseignement.</p></section></body></html>`;
const BROWSER = { origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
  'user-agent': 'Synthetic browser', referer: 'http://127.0.0.1:47831/inbox/x' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'concept-state-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  /** A registered document; another `text` or other concept ids make a new revision of the same id. */
  const register = (id: string, options: { questions?: Record<string, unknown>[]; conceptIds?: string[]; text?: string } = {}) => {
    const bundle = join(root, `${id}-${randomUUID().slice(0, 8)}`); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: options.text ?? 'Synthétique.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [],
      conceptIds: options.conceptIds ?? [], questions: options.questions ?? [] } as never, bundle);
  };
  for (const id of ['home-rubric', 'home-score', 'cs336-home'])
    register(id, { questions: id === 'cs336-home' ? ['e01', 'e02'].map(q => ({ id: q, title: q, prompt: 'Combien ?', purpose: 'practice', intent: 'understanding', taskId: `t-${q}`, revealPolicy: 'review-only' })) : [] });
  const importTree = (tree: LibraryTree) => {
    const text = JSON.stringify(tree, null, 1) + '\n'; writeFileSync(join(learning, 'tutor/library/tree.json'), text);
    service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' }, { command: 'import-tree', requestId: randomUUID(),
      expectedRevision: service.library.tree().revision, reason: 'Import the synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
  };
  importTree(TREE);
  const app = createApi(service);
  const tool = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const agent = randomUUID();
  const publish = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent, path: null }, input: { title: input.id, project: 'none', origin: 'work', reason: 'course', purpose: 'consolidate', topics: ['evals'], ...input } }) });
  const document = (input: Record<string, unknown>) => app.request('http://127.0.0.1:47831/artifact-api/document', { method: 'POST', headers: tool,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: agent }, input }) });
  const seen = (body: Record<string, unknown>, headers: Record<string, string> = BROWSER, query = '') => app.request(`http://127.0.0.1:47831/api/concepts/seen${query}`, { method: 'POST', headers,
    body: JSON.stringify({ eventId: randomUUID(), webdriver: false, ...body }) });
  const credits = async (id: string, revision: string) => Object.keys((await (await app.request(`http://127.0.0.1:47831/api/concepts/document-credits?id=${id}&revision=${revision}`)).json()).credits);
  /** A tree that changes some topics of TREE (or adds them); the others stay as they are. */
  const withTopics = (changes: (Partial<LibraryTree['topics'][number]> & { id: string })[]) => importTree({ ...TREE, topics: [
    ...TREE.topics.map(topic => ({ ...topic, ...changes.find(change => change.id === topic.id) })),
    ...changes.filter(change => !TREE.topics.some(topic => topic.id === change.id)).map(change => ({ kind: 'topic' as const, title: change.id, axis: 'evals', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null, ...change })) ] });
  /** An answer on a document question, in the shape stored today (no kind field). */
  const attempt = (artifactId: string, questionId: string, payload: { id?: string; assistance: string; reviews: { id?: string; status: string; result: string }[]; createdAt: string }) => {
    const id = payload.id ?? randomUUID();
    service.store.db.prepare('INSERT INTO artifact_attempts VALUES(?,?,?)').run(id, artifactId, JSON.stringify({ id, artifactId, revision: 'r1', questionId, taskId: `${artifactId}:${questionId}`,
      questionRevision: 'q1', text: 'Réponse.', assistance: payload.assistance, createdAt: payload.createdAt, recorded: null, reviews: [] }));
    // Reviews live in their own table, as the review flow stores them.
    for (const review of payload.reviews) {
      const reviewId = review.id ?? randomUUID();
      service.store.db.prepare('INSERT INTO artifact_reviews VALUES(?,?,?)').run(reviewId, artifactId, JSON.stringify({ id: reviewId, attemptId: id, provider: 'claude', nativeId: null,
        conversationId: `c-${reviewId}`, turnId: 't', status: review.status, feedback: '', result: review.result, basis: '', createdAt: payload.createdAt, finishedAt: payload.createdAt, error: null }));
    }
  };
  /** A registered course file whose concepts carry prerequisiteIds. */
  const course = (concepts: { id: string; prerequisiteIds: string[] }[], id = `course-${randomUUID().slice(0, 8)}`) => {
    mkdirSync(join(learning, 'courses'), { recursive: true });
    const all = [...new Set(concepts.flatMap(concept => [concept.id, ...concept.prerequisiteIds]))];
    writeFileSync(join(learning, 'courses', `${id}.json`), JSON.stringify({ schema: 'master-board.course/1', id, title: 'Cours', goal: 'But.', summary: 'Résumé.', artifactIds: [], sections: [], consolidation: null,
      concepts: all.map(conceptId => ({ id: conceptId, title: conceptId, summary: 'Concept.', parentId: null, relatedIds: [], artifactIds: [], prerequisiteIds: concepts.find(c => c.id === conceptId)?.prerequisiteIds ?? [] })) }));
  };
  /** An answered Inbox practice card that assesses one concept (its resolution pinned at post time, as part A stores it). */
  const practiceAnswer = (assesses: string, kind: 'new' | 'reprise' | 'variant', at: string) => {
    const id = randomUUID();
    service.store.db.prepare('INSERT INTO input_requests VALUES(?,?,?,?)').run(id, 'claude:x', 'h', JSON.stringify({ id, asker: { sessionId: 'claude:x' }, text: 'Exercice', askedAt: at,
      document: { practice: { kind, assesses } }, conceptTopics: { [assesses]: { topic: assesses, tree: null } }, answer: { savedAt: at } }));
    return id;
  };
  const state = (id: string, evidence = true) => service.conceptStates.states([id], { evidence })[id];
  const get = async (path: string, headers: Record<string, string>) => { const r = await app.request(`http://127.0.0.1:47831${path}`, { headers }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
  return { service, app, publish, document, seen, credits, importTree, withTopics, attempt, course, practiceAnswer, register, state, get, tool, close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const send = async (response: Response | Promise<Response>, status: number, code?: string) => {
  const r = await response, text = await r.text();
  assert.equal(r.status, status, text);
  if (code) assert.equal(JSON.parse(text).code, code, text);
  return JSON.parse(text);
};

test('#409 D (acceptance 3): only a view of what teaches the concept sets the read state; touching it gives « lecture antérieure » only', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'billet', html: '<!doctype html><p>Billet.</p>', teaches: ['rubric'] }), 200);
    await send(f.publish({ id: 'source', html: '<!doctype html><p>Source.</p>', topics: ['rubric'] }), 200);
    assert.deepEqual([f.state('rubric').read, f.state('rubric').earlier], [{ state: 'never', at: null }, false]);
    // The Board's own read mark and a page record on the source page: old records only.
    f.service.pages.markRead('source', 1); f.service.pageRecords.opened({ key: 'page:source', version: '1' });
    assert.deepEqual(f.state('rubric').read, { state: 'never', at: null }, 'touching it never sets the read state');
    assert.equal(f.state('rubric').earlier, true, 'an old record gives « lecture antérieure »');
    assert.equal(typeof f.state('rubric').earlier, 'boolean', 'a flag: no date, never a recall date');
    const view = await send(f.seen({ store: 'page', id: 'billet', version: 1 }), 200);
    assert.deepEqual(f.state('rubric').read, { state: 'seen', at: view.at, store: 'page', page: 'billet', step: null, title: 'billet', heading: null });
    // The home document's read mark is an old record too.
    assert.equal(f.state('rubric-score').earlier, false);
    f.service.artifacts.preferences('home-score', { read: true } as never);
    assert.equal(f.state('rubric-score').earlier, true);
  } finally { f.close(); }
});

test('#409 D: seen, else unmeasured with its page and region, else never', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'dense', html: '<!doctype html><section data-mb-step="a" data-mb-teaches="rubric"><h2>Le mécanisme</h2>A</section><section data-mb-step="b" data-mb-teaches="rubric-score">B</section>' }), 200);
    const unmeasured = await send(f.seen({ store: 'page', id: 'dense', version: 1, step: 'a', outcome: 'unmeasured' }), 200);
    // Round 3: the page and its region are named in words: the page title and the region's first heading.
    assert.deepEqual(f.state('rubric').read, { state: 'unmeasured', at: unmeasured.at, store: 'page', page: 'dense', step: 'a', title: 'dense', heading: 'Le mécanisme' });
    assert.equal(f.state('rubric-score').read.state, 'never', 'the other region: never, not unmeasured');
    await send(f.seen({ store: 'page', id: 'dense', version: 1, step: 'a' }), 200);
    assert.equal(f.state('rubric').read.state, 'seen', 'a later view wins');
    // An alias asks for the same topic.
    assert.deepEqual([f.state('grille').topic, f.state('grille').read.state], ['rubric', 'seen']);
  } finally { f.close(); }
});

test('#409 D (acceptance 2): an answer changes only the concept its question maps to (CS336 regression)', async () => {
  const f = fixture();
  try {
    f.withTopics([{ id: 'matmul-flops', homeArtifactId: 'cs336-home', homeKind: 'transitional', questionIds: ['cs336-home:e01'] },
      { id: 'training-memory', homeArtifactId: 'cs336-home', homeKind: 'transitional', questionIds: ['cs336-home:e02'] }]);
    f.attempt('cs336-home', 'e01', { assistance: 'none', reviews: [{ status: 'completed', result: 'pass' }], createdAt: '2026-11-10T10:00:00.000Z' });
    assert.equal(f.state('matmul-flops').result.label, 'passed', 'no recorded kind: passed, never passed-alone');
    assert.equal(f.state('training-memory').result.label, 'never-tried');
    // A shared home with no question map gives no evidence: unknown, as the Library's rule did.
    f.withTopics([{ id: 'matmul-flops', homeArtifactId: 'cs336-home', homeKind: 'transitional' }, { id: 'training-memory', homeArtifactId: 'cs336-home', homeKind: 'transitional' }]);
    assert.deepEqual([f.state('matmul-flops').result.label, f.state('training-memory').result.label], ['unknown', 'unknown']);
  } finally { f.close(); }
});

test('#409 D (acceptance 5, Inbox part): labels are recomputed from answers, never copied; the last answer decides', async () => {
  const f = fixture();
  try {
    const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    assert.equal(f.state('rubric').result.label, 'never-tried');
    f.attempt('home-rubric', 'q1', { assistance: 'none', reviews: [], createdAt: at(1) });
    assert.equal(f.state('rubric').result.label, 'pending', 'an unreviewed answer');
    f.attempt('home-rubric', 'q1', { assistance: 'hint', reviews: [{ status: 'completed', result: 'ungraded' }], createdAt: at(2) });
    assert.deepEqual([f.state('rubric').result.label, f.state('rubric').result.help], ['not-graded', 'hint'], 'kept apart from pending');
    f.attempt('home-rubric', 'q1', { assistance: 'none', reviews: [{ status: 'completed', result: 'fail' }], createdAt: at(3) });
    assert.deepEqual([f.state('rubric').result.label, f.state('rubric').result.verdict, f.state('rubric').result.at], ['tried', 'fail', at(3)]);
    // An Inbox practice answer records no help and its kind.
    f.practiceAnswer('rubric-score', 'variant', at(4));
    assert.deepEqual(pick(f.state('rubric-score').result, ['label', 'help', 'kind', 'at']), { label: 'pending', help: 'unknown', kind: 'variant', at: at(4) });
    // A later Inbox answer on rubric becomes the last answer.
    f.practiceAnswer('rubric', 'reprise', at(5));
    assert.deepEqual(pick(f.state('rubric').result, ['label', 'kind']), { label: 'pending', kind: 'reprise' });
    // The key opened on an answered question: read, date unknown.
    assert.equal(f.state('rubric').keyRead, null);
    f.service.store.db.prepare('INSERT INTO artifact_aids VALUES(?,?,?,?,?)').run('home-rubric', 'q1', 'q1', 'home-rubric:q1', JSON.stringify({ questionId: 'q1', questionRevision: 'q1', stage: 'solution', version: 3 }));
    assert.equal(f.state('rubric').keyRead, 'unknown');
  } finally { f.close(); }
});

test('#409 D (acceptance 6): the read state and the result keep their own dates', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'billet', html: '<!doctype html><p>Billet.</p>', teaches: ['rubric'] }), 200);
    await send(f.seen({ store: 'page', id: 'billet', version: 1 }), 200);
    f.service.store.db.exec("UPDATE concept_view_events SET at='2026-11-09T09:00:00.000Z'; UPDATE concept_view_credits SET at='2026-11-09T09:00:00.000Z'");
    f.attempt('home-rubric', 'q1', { assistance: 'none', reviews: [{ status: 'completed', result: 'pass' }], createdAt: '2026-11-10T09:00:00.000Z' });
    const later = await send(f.seen({ store: 'page', id: 'billet', version: 1 }), 200);
    assert.deepEqual([f.state('rubric').read.at, f.state('rubric').result.at], [later.at, '2026-11-10T09:00:00.000Z']);
  } finally { f.close(); }
});

test('#409 D (Tutor 05:46, Board manager 06:54): prerequisites from the tree when the topic stores its own field, even []; else from the courses', async () => {
  const f = fixture();
  try {
    f.course([{ id: 'rubric-score', prerequisiteIds: ['evals-basics'] }, { id: 'k8s-pods', prerequisiteIds: ['k8s-nodes'] }]);
    // No topic-level field yet: rubric-score falls back to the course list.
    assert.deepEqual(f.state('rubric-score').prerequisites, { ids: ['evals-basics'], source: 'course' });
    f.withTopics([{ id: 'rubric-score', prerequisites: ['rubric'] }]);
    assert.deepEqual(f.state('rubric-score').prerequisites, { ids: ['rubric'], source: 'tree' }, 'the tree wins; the course list is no longer read for it');
    // k8s-pods has no topic (the 25 Kubernetes concepts): the course list is still read.
    assert.deepEqual([f.state('k8s-pods').topic, f.state('k8s-pods').prerequisites], [null, { ids: ['k8s-nodes'], source: 'course' }]);
    // A topic whose stored field is []: none, from the tree, even when a course lists some.
    f.course([{ id: 'rubric', prerequisiteIds: ['evals-basics'] }]);
    assert.deepEqual(f.state('rubric').prerequisites, { ids: ['evals-basics'], source: 'course' }, 'no stored field: the course');
    f.withTopics([{ id: 'rubric', prerequisites: [] }, { id: 'rubric-score', prerequisites: ['rubric'] }]);
    assert.deepEqual(f.state('rubric').prerequisites, { ids: [], source: 'tree' });
    // Nothing anywhere: none.
    assert.deepEqual(f.state('nothing-known').prerequisites, { ids: [], source: 'none' });
    assert.deepEqual(pick(f.state('nothing-known'), ['topic', 'read', 'earlier', 'keyRead']), { topic: null, read: { state: 'never', at: null }, earlier: false, keyRead: null });
    assert.equal(f.state('nothing-known').result.label, 'unknown');
  } finally { f.close(); }
});

test('#409 D (acceptance 11, reads; round 2 item 4): evidence ids for the owner\'s Board app only (its marker included); observer, curl, an unmarked request and a tool token get labels and dates', async () => {
  const f = fixture();
  try {
    f.attempt('home-rubric', 'q1', { id: 'att-1', assistance: 'none', reviews: [{ id: 'rev-1', status: 'completed', result: 'pass' }], createdAt: '2026-11-10T09:00:00.000Z' });
    const owner = await f.get('/api/concepts/state?ids=rubric', BROWSER);
    assert.deepEqual(owner.states.rubric.result.evidence, ['att-1', 'rev-1']);
    const { 'sec-fetch-site': _s, 'sec-fetch-mode': _m, ...curl } = BROWSER;
    const { 'x-master-board-action': _marker, ...unmarked } = BROWSER;
    for (const [label, headers, query] of [['observer (?observer=1)', BROWSER, '&observer=1'], ['observer (cookie)', { ...BROWSER, cookie: 'mb_observer=1' }, ''],
      ['curl, no Sec-Fetch-Site', curl, ''], ['cross-site', { ...BROWSER, 'sec-fetch-site': 'cross-site' }, ''], ['another Origin', { ...BROWSER, origin: 'http://evil.test' }, ''],
      ['tool token', { ...BROWSER, ...f.tool }, ''], ['same-origin, no Board marker (X-Master-Board-Action)', unmarked, '']] as const) {
      const other = await f.get(`/api/concepts/state?ids=rubric${query}`, headers as Record<string, string>);
      assert.deepEqual([other.states.rubric.result.label, other.states.rubric.result.at], ['passed', '2026-11-10T09:00:00.000Z'], `${label}: the label and the date`);
      assert.equal(other.states.rubric.result.evidence, undefined, `${label}: no evidence ids`);
    }
    // Too many ids, or none: refused with the rule and an example.
    const none = await f.app.request('http://127.0.0.1:47831/api/concepts/state?ids=');
    assert.equal(none.status, 400);
    assert.match(await none.text(), /CONCEPT_STATE_IDS: ids: give 1 to 60 concept ids/);
  } finally { f.close(); }
});

const pause = () => new Promise(resolve => setTimeout(resolve, 5));

test('#409 D (round 2 item 1, round 4 item 1): an old reading names only its version; a republish never makes it name a new concept', async () => {
  const f = fixture();
  try {
    const extra = { homeArtifactId: 'cs336-home', homeKind: 'transitional' as const };
    f.withTopics([{ id: 'grille-avancee', ...extra }, { id: 'doc-topic', ...extra }, { id: 'meta-topic', ...extra }]);
    // (a) V2 alone teaches rubric-score; he then opens V1 (read mark and page record of version 1).
    await send(f.publish({ id: 'notes', html: '<!doctype html><p>V1.</p>', topics: ['rubric'] }), 200);
    await send(f.publish({ id: 'notes', html: '<!doctype html><p>V2.</p>', teaches: ['rubric-score'] }), 200);
    f.service.pages.markRead('notes', 1); f.service.pageRecords.opened({ key: 'page:notes', version: '1' });
    assert.deepEqual([f.state('rubric').earlier, f.state('rubric-score').earlier], [true, false], '(a) opening V1 never names what only V2 teaches');
    f.service.pages.markRead('notes', 2);
    assert.equal(f.state('rubric-score').earlier, true, '(a) reading V2 does');
    // (b) A document: V2 names doc-topic; he marks V1 read, with its revision.
    f.register('doc-x'); const v1 = f.service.artifacts.revision('doc-x').revision;
    f.register('doc-x', { conceptIds: ['doc-topic'], text: 'Révision 2.' });
    f.service.artifacts.preferences('doc-x', { read: true, revision: v1 } as never);
    assert.equal(f.state('doc-topic').earlier, false, '(b) a Read mark on V1 keeps V1');
    f.service.artifacts.preferences('doc-x', { read: true } as never);
    assert.equal(f.state('doc-topic').earlier, true, '(b) a Read mark on V2 names it');
    // (c) A republish in the same millisecond as the reading: versions decide, never the time.
    await send(f.publish({ id: 'fast', html: '<!doctype html><p>V1.</p>' }), 200);
    f.service.pages.markRead('fast', 1); f.service.pageRecords.opened({ key: 'page:fast', version: '1' });
    await send(f.publish({ id: 'fast', html: '<!doctype html><p>V2.</p>', topics: ['grille-avancee'] }), 200);
    assert.equal(f.state('grille-avancee').earlier, false, '(c) a topic added with V2 is not named by a reading of V1');
    f.service.pages.markRead('fast', 2);
    assert.equal(f.state('grille-avancee').earlier, true, '(c) a reading of V2 names it');
    // A metadata-only republish (same HTML and teaches) after he read V2: the topic joins V2, after the reading.
    await send(f.publish({ id: 'fast', html: '<!doctype html><p>V2.</p>', topics: ['meta-topic'] }), 200);
    assert.equal(f.state('meta-topic').earlier, false, 'a metadata-only join after the reading of V2');
    await pause();
    f.service.pageRecords.opened({ key: 'page:fast', version: '2' });
    assert.equal(f.state('meta-topic').earlier, true, 'a later opening of V2 names it');
  } finally { f.close(); }
});

test('#409 D (round 4, item 2): topics-since.json is written only by an accepted republish, never by a retag or a refused publish', async () => {
  const f = fixture();
  try {
    const file = join((f.service.pages as unknown as { dir: string }).dir, 'topics-since.json');
    await send(f.publish({ id: 'tags', html: '<!doctype html><p>V1.</p>', topics: ['rubric'] }), 200);
    assert.equal(existsSync(file), false, 'a new page: no entry (its topics join at its first version)');
    // A retag is not a publish.
    f.service.pages.retag({ id: 'tags', project: 'none', purpose: 'consolidate', origin: 'work', topics: ['rubric', 'rubric-score'] } as never);
    assert.equal(existsSync(file), false, 'a retag leaves the file absent');
    // A publish refused for an unreadable local-only marker file writes nothing.
    writeFileSync(join((f.service.pages as unknown as { dir: string }).dir, 'local-only.json'), '{not json');
    await send(f.publish({ id: 'tags', html: '<!doctype html><p>V2.</p>', topics: ['grille'], localOnly: true }), 409, 'PAGE_LOCAL_ONLY_UNREADABLE');
    assert.equal(existsSync(file), false, 'a refused publish leaves the file absent');
    rmSync(join((f.service.pages as unknown as { dir: string }).dir, 'local-only.json'));
    // An accepted republish records the new topic's join.
    await send(f.publish({ id: 'tags', html: '<!doctype html><p>V2.</p>', topics: ['evals-new'] }), 200);
    const joins = JSON.parse(readFileSync(file, 'utf8')).tags;
    assert.deepEqual(Object.keys(joins), ['evals-new']);
    assert.deepEqual(pick(joins['evals-new'], ['version', 'withVersion']), { version: 2, withVersion: true });
    // A retag after that leaves the file as it was.
    const before = readFileSync(file, 'utf8');
    f.service.pages.retag({ id: 'tags', project: 'none', purpose: 'consolidate', origin: 'work', topics: ['rubric', 'other-topic'] } as never);
    assert.equal(readFileSync(file, 'utf8'), before, 'a retag leaves the file intact');
  } finally { f.close(); }
});

test('#409 D (round 2, item 2): a shared home with no map hides its document answers, never the Inbox answers', async () => {
  const f = fixture();
  try {
    f.withTopics([{ id: 'matmul-flops', homeArtifactId: 'cs336-home', homeKind: 'transitional' }, { id: 'training-memory', homeArtifactId: 'cs336-home', homeKind: 'transitional' }]);
    f.attempt('cs336-home', 'e01', { assistance: 'none', reviews: [{ status: 'completed', result: 'pass' }], createdAt: '2026-11-10T10:00:00.000Z' });
    f.practiceAnswer('training-memory', 'new', '2026-11-12T08:00:00.000Z');
    assert.deepEqual(pick(f.state('training-memory').result, ['label', 'at', 'help', 'where']), { label: 'pending', at: '2026-11-12T08:00:00.000Z', help: 'unknown', where: { store: 'inbox' } });
    assert.equal(f.state('matmul-flops').result.label, 'unknown', 'A: still no source can tell');
  } finally { f.close(); }
});

test('#409 D (round 2, item 3): GET /api/concepts/state writes nothing, and a received verdict reads at once', async () => {
  const f = fixture();
  try {
    f.register('drill', { questions: [{ id: 'd1', title: 'd1', prompt: 'Combien ?', purpose: 'practice', intent: 'understanding', taskId: 't-d1', revealPolicy: 'review-only', reference: 'Douze.' }] });
    f.withTopics([{ id: 'rubric', questionIds: ['drill:d1'] }]);
    const db = f.service.store.db, revision = f.service.artifacts.revision('drill').revision;
    db.prepare('INSERT INTO artifact_attempts VALUES(?,?,?)').run('att-9', 'drill', JSON.stringify({ id: 'att-9', artifactId: 'drill', revision, questionId: 'd1', taskId: 't-d1',
      questionRevision: 'q1', text: 'Douze.', assistance: 'none', createdAt: '2026-11-15T10:00:00.000Z', recorded: null, reviews: [] }));
    // A delivery in `sending` whose writer is gone: a reconcile would move it to `uncertain`.
    db.prepare('INSERT INTO artifact_answer_deliveries VALUES(?,?,?,?)').run('att-9', 'drill', JSON.stringify({ attemptId: 'att-9', requestId: 'req-9', state: 'sending', route: { target: null },
      code: null, updatedAt: '2026-11-15T10:00:00.000Z' }), null);
    // A review still `running` whose native turn completed with a valid verdict.
    db.prepare('INSERT INTO artifact_reviews VALUES(?,?,?)').run('rev-9', 'drill', JSON.stringify({ id: 'rev-9', attemptId: 'att-9', provider: 'claude', nativeId: null, conversationId: 'c-9',
      turnId: 'turn-9', status: 'running', feedback: '', result: 'ungraded', basis: '', createdAt: '2026-11-15T10:00:00.000Z', finishedAt: null, error: null }));
    db.prepare('INSERT INTO companion_turns VALUES(?,?,?,?,?,?)').run('turn-9', 'req-turn-9', 'c-9', 'h', JSON.stringify({ id: 'turn-9', status: 'completed', nativeId: 'n-9',
      reply: JSON.stringify({ feedback: 'Juste.', result: 'pass' }), completedAt: '2026-11-15T10:05:00.000Z' }), null);
    const snapshot = () => Object.fromEntries((db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all().map(row => JSON.stringify(row)).sort()]));
    const before = snapshot();
    const owner = await f.get('/api/concepts/state?ids=rubric', BROWSER);
    assert.deepEqual(pick(owner.states.rubric.result, ['label', 'verdict', 'evidence']), { label: 'passed', verdict: 'pass', evidence: ['att-9', 'rev-9'] }, 'the received verdict, before any page opens');
    await f.get('/api/concepts/state?ids=rubric&observer=1', BROWSER);
    const after = snapshot();
    for (const table of Object.keys(before)) assert.deepEqual(after[table], before[table], `${table}: unchanged (${before[table].length} rows)`);
    assert.equal(JSON.parse((db.prepare('SELECT payload FROM artifact_answer_deliveries').get() as { payload: string }).payload).state, 'sending');
    assert.equal(JSON.parse((db.prepare('SELECT payload FROM artifact_reviews WHERE id=?').get('rev-9') as { payload: string }).payload).status, 'running');
    // Opening the document reconciles as before; the label does not move.
    f.service.artifacts.detail('drill');
    assert.equal(JSON.parse((db.prepare('SELECT payload FROM artifact_reviews WHERE id=?').get('rev-9') as { payload: string }).payload).result, 'pass');
    assert.equal(f.state('rubric').result.label, 'passed');
  } finally { f.close(); }
});

const pick = (o: object, keys: string[]) => Object.fromEntries(keys.map(k => [k, (o as Record<string, unknown>)[k]]));

test('#497: the agent read: degrees, name lookup, unknown concept with near topics, prerequisites with their own degree, night recall capped at 2', async () => {
  const f = fixture();
  try {
    const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    for (const home of ['home-big-o', 'home-sorting', 'home-binary-search']) f.register(home);
    f.withTopics([
      { id: 'big-o', title: 'Big O notation', homeArtifactId: 'home-big-o', homeKind: 'savoir' },
      { id: 'sorting', title: 'Sorting', aliases: ['Sort-Algorithms'], prerequisites: ['big-o'], homeArtifactId: 'home-sorting', homeKind: 'savoir' },
      { id: 'binary-search', title: 'Binary search', prerequisites: ['sorting', 'big-o'], homeArtifactId: 'home-binary-search', homeKind: 'savoir' },
    ]);
    const read = (names: string[]) => f.service.conceptStates.degrees(names);
    // No record: degree 0 for the three nodes, prerequisites listed with their own degree.
    assert.deepEqual(read(['binary-search'])[0], { id: 'binary-search', name: 'Binary search', known: true, degree: 0, degreeName: 'Not known', decidedBy: 'none', evidence: null, earlier: false, ownerClaim: null,
      prerequisites: [{ id: 'sorting', name: 'Sorting', degree: 0 }, { id: 'big-o', name: 'Big O notation', degree: 0 }] });
    // A failed (pending) Inbox answer on sorting: degree 1 with its evidence; the prerequisite of binary-search follows.
    f.practiceAnswer('sorting', 'new', at(3));
    const sorting = read(['sorting'])[0];
    assert.deepEqual([sorting.degree, sorting.boardLabel, sorting.evidence], [1, 'pending', { kind: 'new', at: at(3), link: '/inbox' }]);
    assert.deepEqual(read(['binary-search'])[0].prerequisites.map(p => [p.id, p.degree]), [['sorting', 1], ['big-o', 0]]);
    // Name lookup: title and alias without case; same concept, same id.
    assert.deepEqual(read(['SORTING', 'sort-algorithms', 'sorting']).map(c => c.id), ['sorting'], 'three spellings, one concept, one entry');
    // A night recall alone never exceeds 2.
    (f.service.nightBlocks as unknown as { attempts: () => unknown }).attempts = () => [{ blockId: 'b1', itemId: 'i1', day: '2026-11-19', concept: 'big-o', topic: 'big-o', result: 'correct', at: at(5) }];
    const bigO = read(['big-o'])[0];
    assert.deepEqual([bigO.degree, bigO.degreeName, bigO.decidedBy, bigO.boardLabel, bigO.evidence?.kind], [2, 'Passed with help', 'night-recall', undefined, 'night']);
    // Unknown concept: known false, degree 0, up to three near topics, never an error.
    const unknown = read(['quick sorting of lists'])[0];
    assert.deepEqual([unknown.known, unknown.degree, unknown.evidence, unknown.prerequisites], [false, 0, null, []]);
    assert.deepEqual(unknown.near!.map(n => n.id), ['sorting']);
    assert.deepEqual(read(['zzz'])[0].near, []);
  } finally { f.close(); }
});

test('#497: board_library action state over the input API: shape, limits, no page text', async () => {
  const f = fixture();
  try {
    f.register('home-sorting');
    f.withTopics([{ id: 'sorting', title: 'Sorting', homeArtifactId: 'home-sorting', homeKind: 'savoir' }]);
    f.practiceAnswer('sorting', 'new', '2026-11-19T10:00:00.000Z');
    const call = (input: unknown) => f.app.request('http://127.0.0.1:47831/input-api/library/read', { method: 'POST', headers: f.tool,
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 'toolu_1' }, input }) });
    const ok = await send(call({ action: 'state', concepts: ['sorting', 'binary search'] }), 200);
    assert.deepEqual(ok.concepts.map((c: { id: string; degree: number; known: boolean }) => [c.id, c.degree, c.known]), [['sorting', 1, true], ['binary search', 0, false]]);
    assert.ok(!JSON.stringify(ok).includes('Réponse'), 'no answer text');
    await send(call({ action: 'state', concepts: [] }), 400);
    await send(call({ action: 'state', concepts: Array.from({ length: 21 }, (_, i) => `c${i}`) }), 400);
    const libraryTool = boardTools().find((tool: { name: string }) => tool.name === 'board_library');
    assert.match(libraryTool!.description, /state: what Owner knows about each concept, as a degree 0 to 4 with its last evidence and the degree of each prerequisite\. Call it before you explain a concept\. No record means degree 0: explain from the prerequisites\./);
  } finally { f.close(); }
});

test('#497: decidedBy agrees with evidence, degree and degreeName on every row; no label, never-tried beside a degree above 0', () => {
  const f = fixture();
  try {
    const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`;
    f.register('home-a'); f.register('home-b'); f.register('home-c'); f.register('home-d');
    f.withTopics([
      { id: 'a-none', title: 'None', homeArtifactId: 'home-a', homeKind: 'savoir' },
      { id: 'b-answer', title: 'Answer', homeArtifactId: 'home-b', homeKind: 'savoir' },
      { id: 'c-night', title: 'Night', homeArtifactId: 'home-c', homeKind: 'savoir' },
    ]);
    f.practiceAnswer('b-answer', 'new', at(3));
    (f.service.nightBlocks as unknown as { attempts: () => unknown }).attempts = () => [{ blockId: 'b1', itemId: 'i1', day: '2026-11-19', concept: 'c-night', topic: 'c-night', result: 'correct', at: at(5) }];
    const rows = f.service.conceptStates.degrees(['a-none', 'b-answer', 'c-night', 'not-a-topic']);
    const expected: Record<string, [string, string | null]> = { 'a-none': ['none', null], 'b-answer': ['board-answer', 'new'], 'c-night': ['night-recall', 'night'], 'not-a-topic': ['none', null] };
    for (const row of rows as unknown as Record<string, unknown>[]) {
      const [decidedBy, kind] = expected[row.id as string];
      assert.equal(row.decidedBy, decidedBy, String(row.id));
      assert.equal((row.evidence as { kind: string } | null)?.kind ?? null, kind, String(row.id));
      assert.equal('label' in row, false, 'no label key');
      assert.equal('boardLabel' in row, decidedBy === 'board-answer', 'boardLabel only with board-answer');
      assert.equal(row.degreeName, ['Not known', 'Seen, or tried and not passed', 'Passed with help', 'Passed', 'Passed alone'][row.degree as number]);
      if ((row.degree as number) > 0) assert.notEqual(row.decidedBy, 'none', 'a degree above 0 has a deciding record');
      if (row.decidedBy === 'none') assert.equal(row.degree, 0);
    }
  } finally { f.close(); }
});

test('#497: the degrees route after only a page read gives decidedBy read, and with no record none with evidence null; never a label', async () => {
  const f = fixture();
  try {
    await send(f.publish({ id: 'billet', html: '<!doctype html><p>Billet.</p>', teaches: ['rubric'] }), 200);
    const route = async () => (await f.get('/api/concepts/degrees?ids=rubric', BROWSER)).concepts[0];
    const none = await route();
    assert.deepEqual([none.degree, none.decidedBy, none.evidence, 'label' in none, 'boardLabel' in none], [0, 'none', null, false, false]);
    await send(f.seen({ store: 'page', id: 'billet', version: 1 }), 200);
    const read = await route();
    assert.deepEqual([read.degree, read.degreeName, read.decidedBy, read.evidence.kind, 'label' in read, 'boardLabel' in read], [1, 'Seen, or tried and not passed', 'read', 'read', false, false]);
  } finally { f.close(); }
});
