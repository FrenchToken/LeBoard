import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { QuestionSchema } from '../server/attention';
import { ASSESSES_INVALID, CONCEPT_DUPLICATE, CONCEPT_UNKNOWN, conceptProblem, conceptTopicsOf, conceptTree, type ConceptContext } from '../server/question-concepts';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import type { LibraryTree } from '../shared/library';

// #409 (F2), part A: a card names Library tree topics. Synthetic tree, pages and cards only; no real data dir, no native session.
const TREE: LibraryTree = { schema: 'board.library-tree/1', writtenBy: 'tutor', builtAt: '2026-11-18', axes: [{ id: 'systems', label: { en: 'Systems', fr: 'Systèmes' }, competences: ['core:evals'] }], topics: [
  { id: 'econ-where-the-money-is', kind: 'group', title: 'Where the money is', axis: 'systems', parent: null, homeArtifactId: null, homeKind: null, aliases: [], learning: null },
  { id: 'matmul-flops', kind: 'topic', title: 'Matmul FLOPs', axis: 'systems', parent: 'econ-where-the-money-is', homeArtifactId: 'home-flops', homeKind: 'transitional', aliases: ['rappels-cs336'], learning: null },
  { id: 'agentic-infrastructure', kind: 'topic', title: 'Agentic infrastructure', axis: 'systems', parent: null, homeArtifactId: 'home-infra', homeKind: 'transitional', aliases: ['ms-e435-agentic-infra'], learning: null },
] };
const view = (tree: LibraryTree | null, revision: string | null = tree ? 'r1' : null) => ({ revision, tree, diagnostics: [],
  aliases: Object.fromEntries((tree?.topics ?? []).flatMap(t => t.aliases.map(a => [a, t.id]))) });
const context = (tree: LibraryTree | null, previous?: ConceptContext['previous']): ConceptContext => ({ ...conceptTree(view(tree)), previous });
const decision = (extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Keep the filter', ask: 'Keep it?',
  accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }], ...extra });
const practice = (extra: Record<string, unknown> = {}) => ({ course: { id: 'HealthBench', lesson: 'From rubric to score', step: 'rubric-to-score' }, kind: 'new',
  sizeOfAnswer: 'a score and one sentence', minutes: 6, capabilityId: 'evals:rubric-to-score', taskId: 'hb-rubric-score-n1', sealed: true, ...extra });
const practiceCard = (p: Record<string, unknown>, concepts?: string[]) => ({ schema: 'board.question/1', format: 'open', purpose: 'practice', learning: 'high', title: 'Score one graded answer',
  ask: 'Which score does this answer get, and why?', comesFrom: 'The HealthBench course, lesson 2: http://127.0.0.1:47831/artifacts/rubric#score', accepts: { text: true },
  practice: practice(p), ...(concepts ? { concepts } : {}) });
const problem = (document: Record<string, unknown>, ctx = context(TREE)) => conceptProblem({ document }, ctx);
/** The value the hint gives for one field: its « Example: <field>: <json> » line. */
const exampleFor = (error: string, field: string) => {
  const line = error.split('\n').find(l => l.startsWith(`Example: ${field}: `));
  assert.ok(line, `the hint shows a corrected ${field}: ${error}`);
  return JSON.parse(line.slice(`Example: ${field}: `.length).replace(/ \(also add it to concepts\)$/, ''));
};
const exampleOf = (error: string) => exampleFor(error, 'concepts') as string[];

test('#409 A: concept ids are tree topics; groups, unknown ids and an alias named twice are refused', () => {
  assert.equal(problem(decision({ concepts: ['matmul-flops'] })), null, 'a topic is accepted');
  assert.equal(problem(decision({ concepts: ['ms-e435-agentic-infra', 'matmul-flops'] })), null, 'an alias resolves to its topic');
  assert.equal(problem(decision()), null, 'a card without concepts is unchanged');
  const unknown = problem(decision({ concepts: ['matmul-flops', 'no-such-topic'] }))!;
  assert.equal(unknown.code, CONCEPT_UNKNOWN);
  assert.match(unknown.error, /concepts\[1\] "no-such-topic" is not in the Library tree/);
  assert.match(unknown.error, /board_library\(\{action: "read", target: "tree"\}\)/);
  assert.deepEqual(exampleOf(unknown.error), ['matmul-flops', 'agentic-infrastructure'], 'the example keeps the good id and replaces the wrong one from the tree');
  const group = problem(decision({ concepts: ['econ-where-the-money-is'] }))!;
  assert.equal(group.code, CONCEPT_UNKNOWN);
  assert.match(group.error, /"econ-where-the-money-is" is a group, not a concept/);
  const twice = problem(decision({ concepts: ['agentic-infrastructure', 'ms-e435-agentic-infra'] }))!;
  assert.equal(twice.code, CONCEPT_DUPLICATE);
  assert.match(twice.error, /both name "agentic-infrastructure"/);
  const noTree = problem(decision({ concepts: ['matmul-flops'] }), context(null))!;
  assert.equal(noTree.code, CONCEPT_UNKNOWN);
  assert.match(noTree.error, /no Library tree yet .* without concepts, practice\.assesses and practice\.recalls\[\]\.concept/);
  assert.doesNotMatch(noTree.error, /Example/, 'no example can pass without a tree');
});

test('#409 A: only a practice question assesses, never a decision or a Design request, and it assesses one of its concepts', () => {
  assert.equal(problem(practiceCard({ assesses: 'matmul-flops' }, ['matmul-flops', 'agentic-infrastructure'])), null);
  assert.equal(problem(practiceCard({ assesses: 'rappels-cs336' }, ['matmul-flops'])), null, 'an alias of a listed concept');
  assert.equal(problem(practiceCard({ assesses: 'agentic-infrastructure' }, ['matmul-flops']))!.code, ASSESSES_INVALID);
  assert.equal(problem(practiceCard({ assesses: 'nowhere' }, ['matmul-flops']))!.code, CONCEPT_UNKNOWN);
  const recall = problem(practiceCard({ recalls: [{ ref: '/artifacts/x#a', label: 'A fact', concept: 'nowhere' }] }, ['matmul-flops']))!;
  assert.equal(recall.code, CONCEPT_UNKNOWN, 'a recall names a tree topic');
  assert.match(recall.error, /practice\.recalls\[0\]\.concept "nowhere" is not in the Library tree/);
  assert.match(recall.error, /Fix: give practice\.recalls\[0\]\.concept a topic id/);
  assert.doesNotMatch(recall.error, /Example: (concepts|practice\.assesses):/, 'the example corrects only the wrong field');
  const onDecision = problem({ ...decision({ concepts: ['matmul-flops'] }), practice: { assesses: 'matmul-flops' } })!;
  assert.equal(onDecision.code, ASSESSES_INVALID);
  assert.match(onDecision.error, /Fix: remove the practice block/);
  const design = ticketDocument({ stakes: 'participation', mode: 'design', subject: 'filters', title: 'Design the filter', goal: 'One visible filter.', answerUse: 'Build it.',
    ask: 'How should the filter work?', learning: 'low', concepts: ['matmul-flops'], practice: practice({ assesses: 'matmul-flops' }) }) as unknown as Record<string, unknown>;
  const onDesign = problem(design)!;
  assert.equal(onDesign.code, ASSESSES_INVALID, 'a Design request informs the work: it is not assessed');
  assert.match(onDesign.error, /Fix: remove practice\.assesses; keep concepts as context/);
});

test('#409 A: on a revision, the ids the card already held stay valid; new and changed ids are checked', () => {
  // The stored card named an alias that the tree has since removed.
  const previous = { document: decision({ concepts: ['old-alias', 'matmul-flops'] }), conceptTopics: { 'old-alias': { topic: 'agentic-infrastructure', tree: 'r1' }, 'matmul-flops': { topic: 'matmul-flops', tree: 'r1' } } };
  const ctx = context(TREE, previous);
  assert.equal(problem(decision({ concepts: ['old-alias', 'matmul-flops'], ask: 'Keep it, now?' }), ctx), null, 'a text correction keeps the old ids');
  const replaced = problem(decision({ concepts: ['never-known', 'matmul-flops'] }), ctx)!;
  assert.equal(replaced.code, CONCEPT_UNKNOWN, 'a new id is checked like on a new card');
  assert.match(replaced.error, /"never-known"/);
  assert.equal(problem(decision({ concepts: ['old-alias', 'agentic-infrastructure'] }), ctx)!.code, CONCEPT_DUPLICATE, 'a kept id keeps the topic it named');
  // What the request stores: the topic each id names now; a kept id keeps its earlier entry.
  const tree = conceptTree(view(TREE, 'r2'));
  assert.deepEqual(conceptTopicsOf(decision({ concepts: ['ms-e435-agentic-infra'] }), tree), { 'ms-e435-agentic-infra': { topic: 'agentic-infrastructure', tree: 'r2' } });
  assert.deepEqual(conceptTopicsOf(decision({ concepts: ['old-alias', 'matmul-flops'] }), tree, previous.conceptTopics), previous.conceptTopics);
  assert.equal(conceptTopicsOf(decision(), tree), null);
});

test('#409 A: the card schema takes 1 to 6 concepts; board_ask_ticket carries them', () => {
  assert.ok(QuestionSchema.safeParse(decision({ concepts: ['matmul-flops'] })).success);
  assert.equal(QuestionSchema.safeParse(decision({ concepts: [] })).success, false);
  assert.equal(QuestionSchema.safeParse(decision({ concepts: Array.from({ length: 7 }, (_, i) => `t${i}`) })).success, false);
  assert.equal(QuestionSchema.safeParse(decision({ concepts: ['not a topic id'] })).success, false);
  const ticket = { stakes: 'participation', mode: 'understand', subject: 'rubric grading', title: 'Score one graded answer', goal: 'Read a rubric score.', answerUse: 'The Tutor records it.',
    ask: 'Which score does this answer get?', competence: 'core:evals' };
  const doc = ticketDocument({ ...ticket, concepts: [' matmul-flops '], practice: practice({ assesses: 'matmul-flops' }) }) as Record<string, any>;
  assert.deepEqual(doc.concepts, ['matmul-flops']);
  assert.equal(doc.practice.assesses, 'matmul-flops');
  assert.ok(QuestionSchema.safeParse(doc).success, JSON.stringify(QuestionSchema.safeParse(doc).error?.issues));
  assert.throws(() => ticketDocument({ ...ticket, concepts: [] }), /`concepts` holds 1 to 6/);
});

// A step page the practice guard accepts (the shape of tests/question-practice.test.ts).
const PAGE = `<!doctype html><html><body><h1>Rubric grading</h1><p>A grader reads each rubric line and gives it points.</p>
<section data-mb-step="score"><svg data-mb-fidelity="drawing" data-mb-why="The eight rubric lines as marks, before any grade" viewBox="0 0 400 200"><rect width="80" height="40"/></svg><p>Which score does this answer get?</p></section></body></html>`;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'question-concepts-'));
  const learning = join(root, 'learning');
  mkdirSync(join(learning, 'tutor/library'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: learning, agentsEnabled: false, reader: { enabled: false } } } };
  const service = new BoardService(runtime as never, store);
  const token = randomBytes(32).toString('hex');
  writeFileSync(service.inputCredential.file, JSON.stringify({ url: 'http://127.0.0.1:47831', token }));
  for (const id of ['home-flops', 'home-infra']) {
    const bundle = join(root, id); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ id: 'intro', type: 'text', markdown: 'Synthetic.' }] }));
    service.artifacts.register({ schema: 'master-board.artifact/1', id, title: id, kind: 'explanation', summary: 'Synthetic.', document: 'document.json', creator: null, links: [], conceptIds: [], questions: [] } as never, bundle);
  }
  // The tree, imported the way the Tutor does it.
  const importTree = (tree: LibraryTree) => {
    const text = JSON.stringify(tree, null, 1) + '\n';
    writeFileSync(join(learning, 'tutor/library/tree.json'), text);
    service.library.write({ role: 'tutor', agentName: 'Tutor', provider: 'claude', nativeSessionId: '10000000-0000-4000-8000-000000000001' }, { command: 'import-tree', requestId: randomUUID(),
      expectedRevision: service.library.tree().revision, reason: 'Import the synthetic tree.', sha256: createHash('sha256').update(text).digest('hex') });
  };
  const app = createApi(service);
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'X-Master-Board-Input-Version': '2' };
  const agent = randomUUID(), tutor = randomUUID();
  service.personalAgents.db.prepare('INSERT INTO personal_agents VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET native_id=excluded.native_id').run('tutor', tutor, '{}');
  const ask = (input: Record<string, unknown>, session = agent) => app.request('http://127.0.0.1:47831/input-api/ask', { method: 'POST', headers,
    body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: session, toolUseId: 'synthetic-call' }, input: { requestId: randomUUID(), ...input } }) });
  const revise = (input: Record<string, unknown>, session = agent) => app.request('http://127.0.0.1:47831/input-api/revise', { method: 'POST', headers,
    body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: session, toolUseId: 'synthetic-call' }, input }) });
  const publish = (id: string, html: string) => app.request('http://127.0.0.1:47831/artifact-api/publish', { method: 'POST', headers,
    body: JSON.stringify({ source: { provider: 'claude', sessionId: tutor, path: null }, input: { id, title: id, html, project: 'learning', origin: 'work', reason: 'question', purpose: 'teach', topics: ['evals'], answers: 'Which score?' } }) });
  return { service, agent, tutor, ask, revise, publish, importTree, close: () => { service.inputDelivery.stop(); store.close(); rmSync(root, { recursive: true, force: true }); } };
}
const send = async (response: Response | Promise<Response>, status: number, code?: string) => {
  const r = await response, text = await r.text();
  assert.equal(r.status, status, text);
  const json = JSON.parse(text) as { error?: string; code?: string; warnings?: string[] };
  if (code) assert.equal(json.code, code, text);
  return json as { error: string; code: string; warnings?: string[] };
};
/** #597: an unknown or duplicate concept is not a refusal and gives no warning; the card is posted. */
const posted = async (response: Response | Promise<Response>) => { const json = await send(response, 200); assert.equal(json.warnings, undefined, JSON.stringify(json)); };

test('#409 A, #597: unknown and duplicate concepts post with no warning; each ASSESSES_INVALID hint, followed, gives a card the Board accepts', async () => {
  const f = fixture();
  try {
    await posted(f.ask({ document: decision({ concepts: ['matmul-flops'] }) }));
    f.importTree(TREE);
    for (const concepts of [['no-such-topic'], ['econ-where-the-money-is'], ['agentic-infrastructure', 'ms-e435-agentic-infra']]) await posted(f.ask({ document: decision({ concepts }) }));
    // assesses on a decision: remove the practice block.
    const { practice: _drop, ...withoutPractice } = { ...decision({ concepts: ['matmul-flops'] }), practice: { assesses: 'matmul-flops' } };
    await send(f.ask({ document: { ...decision({ concepts: ['matmul-flops'] }), practice: { assesses: 'matmul-flops' } } }), 400, ASSESSES_INVALID);
    await send(f.ask({ document: withoutPractice }), 200);
    // Practice cards, from the Tutor, on a step page.
    await send(f.publish('rubric', PAGE), 200);
    const notListed = await send(f.ask({ document: practiceCard({ assesses: 'agentic-infrastructure' }, ['matmul-flops']) }, f.tutor), 400, ASSESSES_INVALID);
    await send(f.ask({ document: practiceCard({ assesses: 'agentic-infrastructure' }, exampleOf(notListed.error)) }, f.tutor), 200);
    // A Design request from the Tutor with assesses: remove practice.assesses, keep the concepts.
    const design = { stakes: 'participation', mode: 'design', subject: 'filters', title: 'Design the filter', goal: 'One visible filter.', answerUse: 'Build it.', ask: 'How should the filter work?',
      learning: 'low', page: 'http://127.0.0.1:47831/artifacts/rubric#score', concepts: ['matmul-flops'] };
    await send(f.ask({ ticket: { ...design, practice: practice({ assesses: 'matmul-flops' }) } }, f.tutor), 400, ASSESSES_INVALID);
    await send(f.ask({ ticket: { ...design, practice: practice() } }, f.tutor), 200);
  } finally { f.close(); }
});

test('#409 A: stored cards keep their meaning after the tree changes; a delivered ask retried gets its receipt', async () => {
  const f = fixture();
  try {
    f.importTree(TREE);
    const treeOne = f.service.library.tree().revision;
    const asker = { sessionId: `claude:${f.agent}`, attribution: 'confirmed-transcript' } as any;
    const input = { requestId: randomUUID(), document: decision({ concepts: ['ms-e435-agentic-infra'] }) };
    const card = f.service.attention.ask(asker, input as never);
    assert.deepEqual(f.service.attention.get(card.id).conceptTopics, { 'ms-e435-agentic-infra': { topic: 'agentic-infrastructure', tree: treeOne } });
    // A valid import moves the alias to another topic: the stored card still says what it named when posted.
    f.importTree({ ...TREE, topics: TREE.topics.map(t => t.id === 'agentic-infrastructure' ? { ...t, aliases: [] } : t.id === 'matmul-flops' ? { ...t, aliases: ['rappels-cs336', 'ms-e435-agentic-infra'] } : t) });
    assert.equal(f.service.library.topic('ms-e435-agentic-infra')?.id, 'matmul-flops');
    assert.equal(f.service.attention.get(card.id).conceptTopics?.['ms-e435-agentic-infra'].topic, 'agentic-infrastructure');
    // A revision that keeps the alias keeps its old topic; a new id gets the current tree's.
    const revised = f.service.attention.revise(card.id, asker, 1, decision({ concepts: ['ms-e435-agentic-infra', 'agentic-infrastructure'], ask: 'Keep it, now?' }));
    assert.deepEqual(revised.conceptTopics, { 'ms-e435-agentic-infra': { topic: 'agentic-infrastructure', tree: treeOne },
      'agentic-infrastructure': { topic: 'agentic-infrastructure', tree: f.service.library.tree().revision } });
    // The same ask, retried after the alias left its topic: the Board returns its receipt, not a refusal.
    f.importTree({ ...TREE, topics: TREE.topics.map(t => t.id === 'agentic-infrastructure' ? { ...t, aliases: [] } : t) });
    const other = { requestId: randomUUID(), document: decision({ concepts: ['ms-e435-agentic-infra'], title: 'Keep the other filter' }) };
    f.service.attention.ask(asker, other as never);
    const retry = f.service.attention.delivered(other);
    assert.equal(retry, true);
    const response = await f.ask(other); const text = await response.text();
    assert.doesNotMatch(text, /QUESTION_CONCEPT_UNKNOWN/, text);
    assert.equal(response.status, 200, text);
    assert.equal(JSON.parse(text).questionId, `input:${other.requestId}`, text);
    // A card stored before #409, and one whose concept left the tree since: both load and are answered.
    for (const document of [decision(), decision({ concepts: ['removed-later'] })]) {
      const old = f.service.attention.ask(asker, { requestId: randomUUID(), document } as never);
      const loaded = f.service.attention.get(old.id);
      const answered = f.service.attention.answer(old.id, { requestId: randomUUID(), revision: loaded.revision, contentHash: loaded.contentHash, route: 'tool-response', choice: 'keep' } as never);
      assert.equal(answered.answer?.choice, 'keep');
    }
  } finally { f.close(); }
});

test('#409 A: an import while the card is verifying never changes what the stored card names or assesses', async () => {
  const f = fixture();
  try {
    f.importTree(TREE);
    await send(f.publish('rubric', PAGE), 200);
    const checked = f.service.library.tree().revision;
    // Valid when checked: the alias names agentic-infrastructure, which the card lists.
    const input = { requestId: randomUUID(), document: practiceCard({ assesses: 'ms-e435-agentic-infra' }, ['agentic-infrastructure']) };
    const pending = await send(f.ask(input, f.tutor), 200) as unknown as { status: string; questionId: string };
    assert.equal(pending.status, 'verifying', 'the card waits for its caller proof');
    assert.throws(() => f.service.attention.get(pending.questionId), 'not stored yet');
    // Meanwhile a valid import moves the alias to another topic.
    f.importTree({ ...TREE, topics: TREE.topics.map(t => t.id === 'agentic-infrastructure' ? { ...t, aliases: [] } : t.id === 'matmul-flops' ? { ...t, aliases: ['rappels-cs336', 'ms-e435-agentic-infra'] } : t) });
    assert.equal(f.service.library.topic('ms-e435-agentic-infra')?.id, 'matmul-flops');
    // The proof arrives: the card stores the resolution that was checked, not one from the new tree.
    const stored = f.service.attention.ask({ sessionId: `claude:${f.tutor}`, attribution: 'confirmed-transcript' } as any, input as never);
    assert.equal(stored.id, pending.questionId);
    assert.deepEqual(stored.document?.concepts, ['agentic-infrastructure']);
    assert.deepEqual(stored.conceptTopics, { 'agentic-infrastructure': { topic: 'agentic-infrastructure', tree: checked },
      'ms-e435-agentic-infra': { topic: 'agentic-infrastructure', tree: checked } }, 'the assessed id keeps the topic it named when checked');
  } finally { f.close(); }
});

test('#409 A: an identical send repeated while the card is verifying reuses the first check and its topics', async () => {
  const f = fixture();
  try {
    f.importTree(TREE);
    await send(f.publish('rubric', PAGE), 200);
    const moved = { ...TREE, topics: TREE.topics.map(t => t.id === 'agentic-infrastructure' ? { ...t, aliases: [] } : t.id === 'matmul-flops' ? { ...t, aliases: ['rappels-cs336', 'ms-e435-agentic-infra'] } : t) };
    const removed = { ...TREE, topics: TREE.topics.map(t => t.id === 'agentic-infrastructure' ? { ...t, aliases: [] } : t) };
    for (const [label, tree] of [['after a reassignment', moved], ['after a removal', removed]] as const) {
      f.importTree(TREE);
      const first = f.service.library.tree().revision;
      const input = { requestId: randomUUID(), document: practiceCard({ assesses: 'ms-e435-agentic-infra' }, ['agentic-infrastructure']) };
      assert.equal((await send(f.ask(input, f.tutor), 200) as unknown as { status: string }).status, 'verifying');
      f.importTree(tree);
      // The same request and content, sent again before the proof: accepted, and not checked against the new tree.
      const again = await send(f.ask(input, f.tutor), 200) as unknown as { questionId: string };
      assert.equal(again.questionId, `input:${input.requestId}`, label);
      const stored = f.service.attention.ask({ sessionId: `claude:${f.tutor}`, attribution: 'confirmed-transcript' } as any, input as never);
      assert.deepEqual(stored.conceptTopics?.['ms-e435-agentic-infra'], { topic: 'agentic-infrastructure', tree: first }, `${label}: the first send's topic is stored`);
    }
  } finally { f.close(); }
});

test('#409 A: the same content sent again from a later revision is checked again against the current tree', async () => {
  const f = fixture();
  try {
    const asker = { sessionId: `claude:${f.agent}`, attribution: 'confirmed-transcript' } as any;
    // A third topic the alias can move to.
    const third: LibraryTree['topics'][number] = { id: 'training-memory', kind: 'topic', title: 'Training memory', axis: 'systems', parent: null, homeArtifactId: 'home-flops', homeKind: 'transitional', aliases: [], learning: null };
    const withThird = (aliasTo: string | null): LibraryTree => ({ ...TREE, topics: [...TREE.topics.map(t => ({ ...t, aliases: t.aliases.filter(a => a !== 'ms-e435-agentic-infra') })), third]
      .map(t => t.id === aliasTo ? { ...t, aliases: [...t.aliases, 'ms-e435-agentic-infra'] } : t) });
    const revise = async (id: string, base: number, document: Record<string, unknown>) => {
      const r = await f.revise({ questionId: id, revision: base, document }); const text = await r.text();
      if (r.status === 400) return JSON.parse(text) as { code: string };
      return f.service.attention.revise(id, asker, base, document);   // the proof arrives
    };
    for (const [label, last] of [['reassigned', 'training-memory'], ['deleted', null]] as const) {
      f.importTree(withThird('agentic-infrastructure'));
      const card = f.service.attention.ask(asker, { requestId: randomUUID(), document: decision({ concepts: ['matmul-flops'] }) } as never);
      const v2 = decision({ concepts: ['matmul-flops', 'ms-e435-agentic-infra'] }), v3 = decision({ concepts: ['matmul-flops'], ask: 'Keep it, still?' });
      assert.equal((await revise(card.id, 1, v2) as any).conceptTopics['ms-e435-agentic-infra'].topic, 'agentic-infrastructure', `${label}: v2 adds the alias`);
      assert.equal((await revise(card.id, 2, v3) as any).revision, 3, `${label}: v3 removes it`);
      f.importTree(withThird(last));
      const v4 = await revise(card.id, 3, v2) as any;
      if (last) assert.equal(v4.conceptTopics['ms-e435-agentic-infra'].topic, 'training-memory', 'v4 restores v2 content: the alias names its current topic');
      else {
        assert.equal(v4.conceptTopics?.['ms-e435-agentic-infra']?.topic, null, 'v4 restores v2 content after the alias was deleted: re-checked against current tree, no stale topic');
        assert.equal(conceptProblem({ document: v2 } as never, { ...conceptTree(f.service.library.tree()), previous: { document: v3 } as never })?.code, CONCEPT_UNKNOWN);
      }
    }
  } finally { f.close(); }
});
