import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { closeTopics, NightBlockError } from '../server/night-block';
import { parisDay } from '../server/calendar-validation';
import type { LibraryTree } from '../shared/library';
import type { NightBlockItemInput } from '../shared/night-block';
import './private-patterns';

/*
 * #467: a night item names its concept (a Library tree topic) and where it comes from (a Board path); his answer is an
 * attempt on that concept in the #409 read model; Learn lists every block by concept. Synthetic tree, pages and blocks.
 */
const topic = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, kind: 'topic', title, axis: 'llm', parent: null, homeArtifactId: `home-${id}`, homeKind: 'savoir', aliases: [], learning: null, ...over });
const TREE = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'llm', label: { en: 'LLM', fr: 'LLM' }, competences: ['core:llm'] }], topics: [
  topic('kv-cache', 'Cache KV', { aliases: ['cache-kv'], learning: { since: '2026-11-10', goals: ['Synthetic.'], prerequisites: [] } }),
  topic('attention-scores', 'Scores d’attention'),
  topic('rope', 'Position par rotation', { parent: 'inference' }),
  { id: 'inference', kind: 'group', title: 'Inférence', axis: 'llm', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null },
] } as unknown as LibraryTree;
const BROWSER = { origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };

function fixture(withTree = true) {
  const root = mkdtempSync(join(tmpdir(), 'night-learn-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } } as never, store);
  for (const id of ['kv-cache', 'attention-scores', 'rope']) {
    const bundle = join(root, `home-${id}`); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthétique.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id: `home-${id}`, title: `Fiche ${id}`, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
  }
  if (withTree) {
    const text = JSON.stringify(TREE, null, 1) + '\n'; writeFileSync(join(learning, 'tutor/library/tree.json'), text);
    service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' }, { command: 'import-tree', requestId: randomUUID(),
      expectedRevision: null, reason: 'Synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
  }
  const writerId = randomUUID();
  service.pages.publish({ id: 'billet-kv', title: 'Le cache KV, pas à pas', project: 'master-board', purpose: 'explain', origin: 'work',
    html: '<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><section data-mb-step="reuse"><h2>Ce que le cache garde</h2><p>Synthétique.</p></section></body></html>' } as never,
  { provider: 'claude', sessionId: writerId, path: null } as never);
  const app = createApi(service);
  const day = parisDay(new Date());
  const item = (id: string, over: Partial<NightBlockItemInput> = {}): Partial<NightBlockItemInput> => ({ id, ask: `Synthetic ${id}?`, format: 'choice', key: 'b', notion: 'kv cache', source: 'Synthetic page',
    concept: 'kv-cache', ref: '/artifacts/billet-kv#reuse', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], minutes: 2, ...over });
  const write = (items: Partial<NightBlockItemInput>[]) => service.nightBlocks.write({ requestId: randomUUID(), day, items }, { provider: 'claude', sessionId: writerId });
  const refused = (items: Partial<NightBlockItemInput>[]) => { try { write(items); } catch (error) { assert.ok(error instanceof NightBlockError); return error; } throw Error('written'); };
  const answer = (blockId: string, itemId: string, given: Record<string, unknown>, requestId = randomUUID()) => service.nightBlocks.answer(blockId, { requestId, itemId, answer: given });
  const states = async (ids: string) => (await (await app.request(`http://127.0.0.1:47831/api/concepts/state?ids=${ids}`, { headers: BROWSER })).json()).states;
  return { service, app, write, refused, answer, item, states, day, close() { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('#467: an item with an unknown concept is refused at write with the close topics; a group, a missing concept or ref, a foreign or empty path too', () => {
  const f = fixture();
  try {
    const unknown = f.refused([f.item('q1', { concept: 'kv-cach' })]);
    assert.equal(unknown.code, 'NIGHT_BLOCK_CONCEPT_UNKNOWN');
    assert.match(unknown.message, /items\[q1\]\.concept "kv-cach" is not in the Library tree/);
    assert.match(unknown.message, /Close topics: "kv-cache" \(Cache KV\)/);
    assert.match(unknown.message, /Example: "concept": "kv-cache"/);
    assert.equal(f.refused([f.item('q1', { concept: 'inference' })]).code, 'NIGHT_BLOCK_CONCEPT_UNKNOWN', 'a group is not a concept');
    assert.match(f.refused([f.item('q1', { concept: 'inference' })]).message, /is a group, not a concept/);
    assert.equal(f.refused([f.item('q1', { concept: undefined })]).code, 'NIGHT_BLOCK_CONCEPT_REQUIRED');
    assert.equal(f.refused([f.item('q1', { ref: undefined })]).code, 'NIGHT_BLOCK_REF_REQUIRED', 'an item without ref is refused at write');
    assert.equal(f.refused([f.item('q1', { ref: 'https://example.com/page' })]).code, 'NIGHT_BLOCK_REF_INVALID');
    assert.equal(f.refused([f.item('q1', { ref: '/artifacts/../secret' })]).code, 'NIGHT_BLOCK_REF_INVALID');
    assert.equal(f.refused([f.item('q1', { ref: '/artifacts/no-such-page' })]).code, 'NIGHT_BLOCK_REF_UNKNOWN');
    assert.equal(f.refused([f.item('q1', { ref: '/apprendre/savoir/no-such-topic' })]).code, 'NIGHT_BLOCK_REF_UNKNOWN');
    // Nothing was written by a refused call.
    assert.equal(f.service.nightBlocks.history().length, 0);
    // An alias names its topic; a wiki entry (a tree topic) is an origin.
    const { block } = f.write([f.item('q1', { concept: 'cache-kv' }), f.item('q2', { concept: 'rope', ref: '/apprendre/savoir/rope' })]);
    assert.deepEqual(block.items.map(item => item.concept), [{ id: 'cache-kv', topic: 'kv-cache', title: 'Cache KV' }, { id: 'rope', topic: 'rope', title: 'Position par rotation' }]);
    assert.deepEqual(block.items.map(item => item.origin), [{ ref: '/artifacts/billet-kv#reuse', title: 'Le cache KV, pas à pas · Ce que le cache garde' }, { ref: '/apprendre/savoir/rope', title: 'Position par rotation' }]);
  } finally { f.close(); }
});

test('#467: close topics come from shared words, aliases and spelling', () => {
  const topics = TREE.topics.filter(item => item.kind === 'topic').map(item => ({ id: item.id, title: item.title, aliases: item.aliases }));
  assert.deepEqual(closeTopics('kv-caching', topics).map(topic => topic.id)[0], 'kv-cache');
  assert.deepEqual(closeTopics('attention', topics).map(topic => topic.id)[0], 'attention-scores');
  assert.deepEqual(closeTopics('zzzz-qqqq', topics), []);
});

test('#467: each answer is one attempt on its concept in the #409 read model (kind night, result, night, block); never « seul », never twice', async () => {
  const f = fixture();
  try {
    const { block } = f.write([f.item('q1'), f.item('q2', { concept: 'attention-scores' }), f.item('q3', { concept: 'rope', format: 'short', key: 'A model answer.', options: undefined })]);
    const requestId = randomUUID();
    f.answer(block.id, 'q1', { choice: 'b' }, requestId);
    f.answer(block.id, 'q1', { choice: 'b' }, requestId); // a replayed request writes nothing more
    assert.equal(f.service.nightBlocks.attempts().length, 1);
    const [first] = f.service.nightBlocks.attempts();
    assert.deepEqual({ ...first, at: undefined }, { blockId: block.id, itemId: 'q1', day: f.day, concept: 'kv-cache', topic: 'kv-cache', result: 'correct', at: undefined });
    let states = await f.states('kv-cache,attention-scores,rope');
    assert.deepEqual(states['kv-cache'].result.where, { store: 'night', blockId: block.id, itemId: 'q1', day: f.day, result: 'correct' });
    assert.equal(states['kv-cache'].result.kind, 'night');
    assert.equal(states['kv-cache'].result.label, 'recalled', 'a right night answer is recall, never « réussi »');
    assert.equal(states['kv-cache'].result.verdict, null);
    assert.equal(states['kv-cache'].result.help, 'unknown', 'a night answer records no help: never « réussi seul »');
    assert.equal(states['attention-scores'].result.label, 'never-tried');
    f.answer(block.id, 'q2', { choice: 'a' });
    f.answer(block.id, 'q3', { text: 'Synthetic answer.' });
    states = await f.states('kv-cache,attention-scores,rope');
    assert.equal(states['attention-scores'].result.label, 'tried');
    assert.equal(states['attention-scores'].result.verdict, null);
    assert.ok(!Object.values(states).some((state: any) => state.result.label === 'passed' || state.result.label === 'passed-alone'), 'only a non-night answer gives passed');
    assert.equal(states.rope.result.label, 'pending', 'a short answer waits for the Tutor');
    assert.equal(f.service.nightBlocks.attempts().length, 3);
  } finally { f.close(); }
});

test('#467: history lists every block newest first; an observer reads no answer text and nothing is written', async () => {
  const f = fixture();
  try {
    const { block } = f.write([f.item('q1', { format: 'short', key: 'Model.', options: undefined }), f.item('q2')]);
    f.answer(block.id, 'q1', { text: 'Synthetic private answer text.' });
    const owner = await (await f.app.request('http://127.0.0.1:47831/api/night-block/history', { headers: BROWSER })).json();
    assert.deepEqual(owner.blocks[0].items[0].answer.given, { text: 'Synthetic private answer text.' });
    assert.equal(owner.blocks[0].items[1].key, null, 'no key before its answer');
    for (const path of ['/api/night-block/history?observer=1', '/api/night-block/today?observer=1']) {
      const text = await (await f.app.request(`http://127.0.0.1:47831${path}`)).text();
      assert.doesNotMatch(text, /Synthetic private answer text/, `${path}: no answer text for an observer`);
      assert.match(text, /"given":null/);
    }
    const before = f.service.nightBlocks.attempts().length;
    const refused = await f.app.request(`http://127.0.0.1:47831/api/night-block/${block.id}/answer?observer=1`, { method: 'POST', headers: BROWSER, body: JSON.stringify({ requestId: randomUUID(), itemId: 'q2', answer: { choice: 'b' } }) });
    assert.equal(refused.status, 403);
    assert.equal(f.service.nightBlocks.attempts().length, before, 'observer: nothing written');
  } finally { f.close(); }
});

test('#467: an old block without concept or ref still renders and counts on no concept; a Board with no tree keeps the concept unchecked', () => {
  const f = fixture();
  try {
    // A block written before #467: its stored items have neither field.
    const id = randomUUID(), at = new Date().toISOString(), expires = new Date(Date.now() + 86400_000).toISOString();
    f.service.store.db.prepare('INSERT INTO night_blocks VALUES(?,?,?,?,?,?)').run(id, f.day, 1, at, expires, JSON.stringify({ items: [{ id: 'old', ask: 'Old?', format: 'choice', key: 'a', notion: 'n', source: 's',
      options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }] }], writer: { provider: 'claude', sessionId: randomUUID() }, evidenceEventId: null, evidenceError: null }));
    const view = f.service.nightBlocks.publicView(id);
    assert.equal(view.items[0].concept, null);
    assert.equal(view.items[0].origin, null);
    f.service.nightBlocks.answer(id, { requestId: randomUUID(), itemId: 'old', answer: { choice: 'a' } });
    assert.equal(f.service.nightBlocks.attempts().length, 0);
  } finally { f.close(); }
  const bare = fixture(false);
  try {
    const { block } = bare.write([bare.item('q1', { concept: 'anything' })]);
    assert.deepEqual(block.items[0].concept, { id: 'anything', topic: null, title: null });
    bare.answer(block.id, 'q1', { choice: 'b' });
    assert.equal(bare.service.nightBlocks.attempts().length, 0, 'an unchecked concept counts nowhere');
    assert.equal(bare.refused([bare.item('q2', { ref: undefined })]).code, 'NIGHT_BLOCK_REF_REQUIRED', 'ref is still required');
  } finally { bare.close(); }
});

test('#467 round 3: an observer gets no private origin path or title (career word, localOnly); the owner keeps both links', async () => {
  const f = fixture();
  try {
    const source = { provider: 'claude', sessionId: randomUUID(), path: null } as never;
    const html = (body: string) => `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body>${body}</body></html>`;
    f.service.pages.publish({ id: "mock-zephyr-rl", title: "Mock zephyr RL", project: 'master-board', purpose: 'explain', origin: 'work',
      html: html('<section data-mb-step="s1"><h2>Étape</h2><p>Synthétique.</p></section>') } as never, source);
    f.service.pages.publish({ id: 'synthese-xq7', title: 'Plan neutre', project: 'master-board', purpose: 'explain', origin: 'work', localOnly: true,
      html: html('<p>Synthétique.</p>') } as never, source);
    // Private refs are accepted at write: his own material stays reachable for him.
    const { block } = f.write([f.item('q1', { ref: "/artifacts/mock-zephyr-rl#s1" }), f.item('q2', { ref: '/artifacts/synthese-xq7' }), f.item('q3')]);
    for (const path of ['/api/night-block/today?observer=1', '/api/night-block/history?observer=1']) {
      const text = await (await f.app.request(`http://127.0.0.1:47831${path}`)).text();
      for (const secret of ["mock-zephyr-rl", "Mock zephyr", 'synthese-xq7', 'Plan neutre']) assert.ok(!text.includes(secret), `${path}: no « ${secret} » for an observer`);
      const items = (path.includes('history') ? JSON.parse(text).blocks[0] : JSON.parse(text).block).items;
      assert.deepEqual(items.slice(0, 2).map((item: { origin: unknown }) => item.origin), [{ ref: null, title: 'Page privée' }, { ref: null, title: 'Page privée' }]);
      assert.equal(items[2].origin.ref, '/artifacts/billet-kv#reuse', 'a page that is not private keeps its link');
    }
    const owner = await (await f.app.request('http://127.0.0.1:47831/api/night-block/today', { headers: BROWSER })).json();
    assert.deepEqual(owner.block.items.slice(0, 2).map((item: { origin: unknown }) => item.origin),
      [{ ref: "/artifacts/mock-zephyr-rl#s1", title: "Mock zephyr RL · Étape" }, { ref: '/artifacts/synthese-xq7', title: 'Plan neutre' }]);
    assert.equal(block.items.length, 3);
  } finally { f.close(); }
});

test('#467 round 3: a night answer never lowers an earlier pass; the last answer still names the night', async () => {
  const f = fixture();
  try {
    // A pass without help on the topic's home document, the day before.
    const id = randomUUID(), reviewId = randomUUID(), at = new Date(Date.now() - 86400_000).toISOString();
    f.service.store.db.prepare('INSERT INTO artifact_attempts VALUES(?,?,?)').run(id, 'home-kv-cache', JSON.stringify({ id, artifactId: 'home-kv-cache', revision: 'r1', questionId: 'q1',
      taskId: 't1', questionRevision: 'q1', text: 'Réponse.', assistance: 'none', createdAt: at, recorded: null, reviews: [] }));
    f.service.store.db.prepare('INSERT INTO artifact_reviews VALUES(?,?,?)').run(reviewId, 'home-kv-cache', JSON.stringify({ id: reviewId, attemptId: id, provider: 'claude', nativeId: null,
      conversationId: 'c', turnId: 't', status: 'completed', feedback: '', result: 'pass', basis: '', createdAt: at, finishedAt: at, error: null }));
    assert.equal((await f.states('kv-cache'))['kv-cache'].result.label, 'passed');
    const { block } = f.write([f.item('q1')]);
    f.answer(block.id, 'q1', { choice: 'a' }); // wrong
    const state = (await f.states('kv-cache'))['kv-cache'];
    assert.equal(state.result.label, 'passed', 'still « réussi »');
    assert.equal(state.result.help, 'none', '« seul » stays');
    assert.deepEqual(state.result.where, { store: 'night', blockId: block.id, itemId: 'q1', day: f.day, result: 'incorrect' }, 'the last-answer line names the night and its result');
  } finally { f.close(); }
});

test('#467 round 3: the Tutor grades a short night answer; its attempt goes from pending to right or wrong', async () => {
  const f = fixture();
  try {
    const { block } = f.write([f.item('q1', { format: 'short', key: 'Model.', options: undefined }), f.item('q2'),
      f.item('r1', { concept: 'rope', format: 'short', key: 'Model.', options: undefined })]);
    f.answer(block.id, 'q1', { text: 'Synthetic answer.' });
    f.answer(block.id, 'q2', { choice: 'b' });
    assert.equal((await f.states('kv-cache'))['kv-cache'].result.label, 'recalled');
    // The newest kv-cache answer is q2 (right); grade q1 and read it on its own attempt.
    const graded = f.service.nightBlocks.grade({ blockId: block.id, itemId: 'q1', result: 'incorrect' });
    assert.equal(graded.status, 'graded');
    assert.equal(graded.block.items[0].answer?.result, 'incorrect');
    assert.equal(f.service.nightBlocks.attempts().find(a => a.itemId === 'q1')?.result, 'incorrect');
    assert.equal(f.service.nightBlocks.grade({ blockId: block.id, itemId: 'q1', result: 'incorrect' }).status, 'replayed');
    assert.throws(() => f.service.nightBlocks.grade({ blockId: block.id, itemId: 'q1', result: 'correct' }), (e: NightBlockError) => e.code === 'NIGHT_BLOCK_GRADED');
    assert.throws(() => f.service.nightBlocks.grade({ blockId: block.id, itemId: 'q2', result: 'incorrect' }), (e: NightBlockError) => e.code === 'NIGHT_BLOCK_NOT_SHORT');
    // A short answer alone on its concept: pending, then the grade shows.
    f.answer(block.id, 'r1', { text: 'Synthetic.' });
    assert.equal((await f.states('rope')).rope.result.label, 'pending');
    f.service.nightBlocks.grade({ blockId: block.id, itemId: 'r1', result: 'correct' });
    assert.equal((await f.states('rope')).rope.result.label, 'recalled');
    assert.equal((await f.states('rope')).rope.result.where.result, 'correct');
  } finally { f.close(); }
});
