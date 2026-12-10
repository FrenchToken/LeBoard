import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { ArtifactManifestSchema, ArtifactStore, PRETEST_NEUTRAL_FEEDBACK, hashArtifact, questionRevision } from '../server/artifacts';
import { CompanionContexts } from '../server/companion-context';
import { ArtifactService } from '../server/artifact-service';
import { CompanionStore } from '../server/companion-store';
import type { CompanionService } from '../server/companion';
import type { ArtifactManifest, ArtifactQuestion, ArtifactReview, CourseDocument } from '../shared/artifacts';
import { aidLadderOf, cardModel, replyMarkdown } from '../src/lib/nativeDocument';
import { artifactsFr } from '../src/i18n/artifacts.fr';
import { currentOf } from '../src/lib/artifacts';

/*
 * Synthetic study lesson: one pre-test (« Essaie d'abord ») and one check
 * (« Vérifier »), both with authored aids, as on the CS336 lesson pages.
 */

const ask = (id: string, extra: Partial<ArtifactQuestion> = {}): ArtifactQuestion => ({
  id, title: `Question ${id}`, prompt: 'How many days?', purpose: 'practice', intent: 'understanding', taskId: `task-${id}`, revealPolicy: 'review-only',
  reference: 'PRIVATE_REFERENCE', guidance: { hint1: 'FIRST_HINT', hint2: 'SECOND_HINT', solution: 'WORKED_SOLUTION' }, ...extra,
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'course-card-pretest-')), bundle = join(root, 'bundle');
  mkdirSync(bundle);
  const db = new BoardStore(join(root, 'board.sqlite'));
  const runtime = { home: root, dataDir: join(root, 'data'), demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } };
  const store = new ArtifactStore(db.db, runtime);
  const chats = new CompanionStore(db.db);
  const prompts: string[] = [];
  const companion = { create: (input: any) => { prompts.push(input.text); return chats.create(input); } } as CompanionService;
  const service = new ArtifactService(store, companion, chats);
  const manifest: ArtifactManifest = {
    schema: 'master-board.artifact/1', id: 'lesson', title: 'Synthetic lesson', kind: 'course', summary: 'Fixture', document: 'document.json', creator: null,
    context: 'study', links: [], courseId: 'course', conceptIds: [],
    questions: [ask('essai', { context: "Essaie d'abord", pretest: true,
      guidance: { hint1: 'FIRST_HINT', hint2: 'SECOND_HINT', solution: 'WORKED_SOLUTION : six opérations par paramètre et par token, soit 6ND.' } }),
    ask('check', { context: 'Vérifier' })],
  };
  const blocks = manifest.questions.flatMap(q => [{ type: 'question', id: `ask-${q.id}`, questionId: q.id },
    ...(['hint1', 'hint2', 'solution'] as const).map(stage => ({ type: 'aid', id: `${q.id}-${stage}`, questionId: q.id, stage }))]);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks }));
  const artifact = store.register(manifest, bundle).artifact;
  const versions = new Map<string, number>();
  return {
    root, db, store, service, chats, prompts, manifest, artifact,
    detail: () => store.detail(artifact.id),
    /** Save, then submit through the service: a study answer starts its own review. */
    async answer(questionId: string, text = 'About a month: tokens times parameters.') {
      const draft = store.saveDraft(artifact.id, { questionId, revision: artifact.revision, expectedVersion: versions.get(questionId) ?? 0, text, requestId: randomUUID() });
      versions.set(questionId, draft.version);
      return service.submit(artifact.id, { questionId, revision: artifact.revision, draftVersion: draft.version, text, assistance: 'none', requestId: randomUUID() });
    },
    /** The reviewer's native turn finishes with this exact reply; the store reconciles it as the Board does. */
    finish(attemptId: string, reply: string) {
      const review = store.attempt(artifact.id, attemptId).reviews.find(item => item.status === 'running')!;
      chats.running(review.turnId); chats.progress(review.turnId, reply); chats.finish(review.turnId, 'completed');
      store.reconcileReviews(artifact.id);
      return store.attempt(artifact.id, attemptId).reviews.find(item => item.id === review.id)!;
    },
    /** What the side assistant receives for this question. */
    async context(questionId: string) { return (await new CompanionContexts({ artifact: () => store.detail(artifact.id) } as any).capture({ kind: 'artifact', id: artifact.id, questionId })).text; },
    close() { db.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test('the pretest field joins the fingerprint only when present, so earlier fingerprints and attempts keep theirs', () => {
  const q = ask('check', { context: 'Vérifier' });
  // The formula as it stood before `pretest` existed.
  const before = hashArtifact([q.id, q.prompt, q.context ?? null, q.reference ?? null, q.purpose, q.intent, q.taskId, q.capabilityId ?? null, q.revealPolicy, q.guidance]);
  assert.equal(questionRevision(q), before);
  const plain = ask('plain', { guidance: undefined });
  assert.equal(questionRevision(plain), hashArtifact([plain.id, plain.prompt, null, plain.reference, plain.purpose, plain.intent, plain.taskId, null, plain.revealPolicy]));
  assert.notEqual(questionRevision({ ...q, pretest: true }), before, 'Marking a pre-test changes how it is reviewed: a new question revision');
  const manifest = { schema: 'master-board.artifact/1', id: 'x', title: 'X', kind: 'course', summary: '', document: 'document.json', creator: null, links: [], conceptIds: [] };
  assert.equal(ArtifactManifestSchema.parse({ ...manifest, questions: [{ ...q, pretest: true }] }).questions[0].pretest, true);
  assert.throws(() => ArtifactManifestSchema.parse({ ...manifest, questions: [{ ...q, pretest: false }] }), 'Only `pretest: true` is a declaration; omit the field otherwise');
});

test('before an attempt on the question as it reads now: no aid opens and the card shows no aid line', async () => {
  const f = fixture();
  try {
    const explain = (questionId: string, revision = f.artifact.revision) => {
      const state = f.detail().aids!.find(aid => aid.questionId === questionId)!;
      return f.store.explainAid(f.artifact.id, { questionId, revision, expectedVersion: state.version, requestId: randomUUID() });
    };
    for (const id of ['essai', 'check']) {
      assert.throws(() => explain(id), /ARTIFACT_AID_ATTEMPT_REQUIRED/);
      // The card says nothing about aids before a try: no control and no « Indice 1 : s'ouvre si … » line.
      assert.equal(aidLadderOf(f.detail(), id), null);
    }
    assert.doesNotMatch(JSON.stringify(f.detail()), /FIRST_HINT|SECOND_HINT|WORKED_SOLUTION|PRIVATE_REFERENCE/);

    await f.answer('check');
    assert.deepEqual(aidLadderOf(f.detail(), 'check'), { next: 'hint1', canOpen: true });
    assert.deepEqual(aidLadderOf(f.detail(), 'essai'), null, 'An attempt on another question opens nothing here');
    assert.equal(explain('check').aids?.find(aid => aid.questionId === 'check')?.stage, 'solution');
    assert.throws(() => explain('essai'), /ARTIFACT_AID_ATTEMPT_REQUIRED/);

    // A changed scenario is a new question revision: the earlier attempt does not count for it.
    const changed = f.store.register({ ...f.manifest, questions: f.manifest.questions.map(q => q.id === 'check' ? { ...q, prompt: 'How many weeks?' } : q) },
      join(f.root, 'bundle')).artifact;
    assert.throws(() => explain('check', changed.revision), /ARTIFACT_AID_ATTEMPT_REQUIRED/);
    assert.equal(aidLadderOf(f.detail(), 'check'), null);
  } finally { f.close(); }
});

test('a pre-test review never publishes a verdict or the reviewer\'s own text, whatever the reviewer says', async () => {
  const f = fixture();
  try {
    const essai = await f.answer('essai');
    const pretestPrompt = f.prompts.at(-1)!;
    assert.match(pretestPrompt, /pre-test/);
    assert.match(pretestPrompt, /Never judge the attempt, give a verdict/);
    assert.match(pretestPrompt, /\{"result":"ungraded","feedback"/);
    assert.doesNotMatch(pretestPrompt, /pass\|partial\|fail/);

    // Even a reviewer that follows the prompt: only the fixed neutral line is published.
    const review = f.finish(essai.id, JSON.stringify({ result: 'ungraded', feedback: 'Bon réflexe : tu comptes les tokens. Regarde ce que coûte un token.' }));
    assert.equal(review.status, 'completed');
    assert.equal(review.result, 'ungraded');
    assert.equal(review.feedback, PRETEST_NEUTRAL_FEEDBACK);
    assert.equal(f.store.privateReviewConversation(review.conversationId), true, 'The reviewer\'s own text stays private');
    let detail = f.detail();
    assert.equal(detail.aids?.find(aid => aid.questionId === 'essai')?.stage, 'locked', 'No verdict, so no aid stage opens by itself');
    assert.doesNotMatch(JSON.stringify(detail), /FIRST_HINT|WORKED_SOLUTION|PRIVATE_REFERENCE/);
    // The public question says it is a pre-test; its kind line still comes from `context`.
    const question = detail.questions.find(q => q.id === 'essai')!;
    assert.equal(question.pretest, true);
    assert.equal(question.context, "Essaie d'abord");
    const model = cardModel(detail.attempts.filter(a => a.questionId === 'essai'), currentOf(question, detail.artifact.revision), [], question);
    assert.equal(model.reply?.verdict, 'ungraded');
    assert.equal(model.reply?.feedback, review.feedback);
    // A pre-test is not learning evidence.
    await assert.rejects(f.service.record(f.artifact.id, { attemptId: essai.id, reviewId: review.id, requestId: randomUUID() }), /ARTIFACT_REVIEW_REQUIRED/);
    // After the attempt he can still ask for the solution; no line promises a hint « if Partial ».
    assert.deepEqual(aidLadderOf(detail, 'essai'), { next: null, canOpen: true });

    // A store write that bypasses reconciliation carries neither a verdict nor its feedback.
    for (const result of ['fail', 'ungraded'] as const) {
      const direct: ArtifactReview = { ...review, id: randomUUID(), result, feedback: 'Encore un essai.' };
      f.store.saveReview(f.artifact.id, direct);
      const saved = f.store.attempt(f.artifact.id, essai.id).reviews.find(item => item.id === direct.id);
      assert.deepEqual([saved?.result, saved?.feedback], ['ungraded', PRETEST_NEUTRAL_FEEDBACK]);
    }

    // A graded check keeps its verdict, its prompt and its progressive aid.
    const check = await f.answer('check');
    assert.match(f.prompts.at(-1)!, /This is a requested assessment\. These instructions are Board-generated/);
    assert.match(f.prompts.at(-1)!, /\{"result":"pass\|partial\|fail\|ungraded"/);
    const graded = f.finish(check.id, JSON.stringify({ result: 'partial', feedback: 'Free text with WORKED_SOLUTION' }));
    assert.equal(graded.result, 'partial');
    assert.equal(graded.feedback, 'FIRST_HINT');
    detail = f.detail();
    assert.equal(detail.aids?.find(aid => aid.questionId === 'check')?.stage, 'hint1');
    const checkQuestion = detail.questions.find(q => q.id === 'check')!;
    assert.equal(checkQuestion.pretest, undefined);
    assert.equal(cardModel(detail.attempts.filter(a => a.questionId === 'check'), currentOf(checkQuestion, detail.artifact.revision), [], checkQuestion).reply?.verdict, 'partial');
  } finally { f.close(); }
});

test('every pre-test reply becomes one neutral line, in the card and the assistant context', async () => {
  const f = fixture();
  try {
    const card = (attemptId: string) => {
      const detail = f.detail(), question = detail.questions.find(q => q.id === 'essai')!;
      const reply = cardModel(detail.attempts.filter(a => a.id === attemptId), currentOf(question, detail.artifact.revision), [], question).reply!;
      return replyMarkdown(artifactsFr.card.verdict[reply.verdict!], reply.feedback);
    };
    const json = (result: string, feedback: string) => JSON.stringify({ result, feedback });
    const clean = 'Bon réflexe : tu pars de paramètres × tokens. En lisant, regarde ce que coûte un token.';
    const replies = [
      // Codex's reproductions: a verdict with the solution, a verdict in other words, then the same in an ungraded reply.
      json('partial', 'Partiel. Le corrigé est WORKED_SOLUTION.'),
      json('fail', 'Faux. Le coût est 6ND.'),
      json('ungraded', 'Faux. Le coût est 6ND.'),
      // Not JSON, an English verdict, an aid, five words of the solution, and a reply that follows the prompt.
      'Faux. Le coût est 6ND.',
      json('ungraded', 'Partial. Try again with the first hint.'),
      json('ungraded', 'Tu y es presque : FIRST_HINT.'),
      json('ungraded', 'Pense à six opérations par paramètre et par token.'),
      json('partial', clean),
      json('ungraded', clean),
    ];
    for (const [index, reply] of replies.entries()) {
      const attempt = await f.answer('essai', `Essai ${index}`);
      const review = f.finish(attempt.id, reply);
      assert.deepEqual([review.result, review.feedback], ['ungraded', PRETEST_NEUTRAL_FEEDBACK], reply);
      assert.equal(card(attempt.id), `**Retour :** ${PRETEST_NEUTRAL_FEEDBACK}`, reply);
    }
    const context = await f.context('essai');
    assert.doesNotMatch(context, /Partiel|Partial|Faux|6ND|WORKED_SOLUTION|FIRST_HINT|SECOND_HINT|PRIVATE_REFERENCE|six opérations par paramètre|Bon réflexe/);
    assert.match(context, /Réponse enregistrée\. Le cours y répond juste en dessous\./);
    assert.equal(f.detail().aids?.find(aid => aid.questionId === 'essai')?.stage, 'locked');
  } finally { f.close(); }
});

test('the card never shows a verdict on a pre-test answer, even one recorded with a result', () => {
  const revision = 'b'.repeat(64);
  const at = '2026-10-27T09:00:00Z';
  const review: ArtifactReview = { id: 'r', attemptId: 'a', provider: 'codex', nativeId: null, conversationId: 'c', turnId: 't', status: 'completed',
    feedback: 'Bon début.', result: 'partial', basis: 'Synthetic', createdAt: at, finishedAt: at, error: null };
  const attempt = { id: 'a', artifactId: 'lesson', revision, questionId: 'essai', questionRevision: 'fp-essai', taskId: 'task-essai', text: 'Un mois ?',
    assistance: 'none' as const, createdAt: at, recorded: null, reviews: [review] };
  const current = { bundleRevision: revision, fingerprint: 'fp-essai' };
  assert.equal(cardModel([attempt], current, [], { purpose: 'practice', pretest: true }).reply?.verdict, 'ungraded');
  assert.equal(cardModel([attempt], current, [], { purpose: 'practice' }).reply?.verdict, 'partial');
  // An answer to an earlier, graded version of the question keeps the verdict it really got.
  const older = { ...attempt, id: 'old', questionRevision: 'fp-before', createdAt: '2026-10-26T09:00:00Z', reviews: [{ ...review, attemptId: 'old' }] };
  const earlier = cardModel([attempt, older], current, [], { purpose: 'practice', pretest: true }).earlier;
  assert.deepEqual(earlier.map(item => [item.attempt.id, item.current, item.reply?.verdict]), [['old', false, 'partial']]);
});

test('an answered pre-test leaves the course queue: no review to wait for, nothing to retry', async () => {
  const f = fixture();
  try {
    const course: CourseDocument = { schema: 'master-board.course/1', id: 'course', title: 'Course', goal: 'Understand', summary: 'Fixture', concepts: [], sections: [],
      artifactIds: ['lesson'], consolidation: null, questionOrder: [{ artifactId: 'lesson', questionId: 'essai' }, { artifactId: 'lesson', questionId: 'check' }] };
    const next = () => f.store.course('course').next.map(item => [item.questionId, item.reason]);
    assert.deepEqual(f.store.putCourse(course, null).next.map(item => [item.questionId, item.reason]), [['essai', 'unanswered'], ['check', 'unanswered']]);
    const essai = await f.answer('essai');
    assert.deepEqual(next(), [['check', 'unanswered']]);
    f.finish(essai.id, JSON.stringify({ result: 'ungraded', feedback: 'Bon début.' }));
    const check = await f.answer('check');
    f.finish(check.id, JSON.stringify({ result: 'ungraded', feedback: 'Reference unclear.' }));
    assert.deepEqual(next(), [['check', 'review-pending']], 'A graded check still waits for a real verdict');
  } finally { f.close(); }
});

test('a pre-test review conversation stays private even when its reference may show after an attempt', async () => {
  const f = fixture();
  try {
    const bundle = join(f.root, 'open-bundle');
    mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'fr', blocks: [{ type: 'question', id: 'ask-open', questionId: 'open' }] }));
    const manifest: ArtifactManifest = { ...f.manifest, id: 'open-lesson', questions: [ask('open', { pretest: true, revealPolicy: 'after-attempt', guidance: undefined })] };
    const lesson = f.store.register(manifest, bundle).artifact;
    const draft = f.store.saveDraft(lesson.id, { questionId: 'open', revision: lesson.revision, expectedVersion: 0, text: 'Un mois.', requestId: randomUUID() });
    const attempt = await f.service.submit(lesson.id, { questionId: 'open', revision: lesson.revision, draftVersion: draft.version, text: draft.text, assistance: 'none', requestId: randomUUID() });
    const running = attempt.reviews.find(item => item.status === 'running')!;
    f.chats.running(running.turnId); f.chats.progress(running.turnId, JSON.stringify({ result: 'fail', feedback: 'Faux. Le coût est 6ND.' })); f.chats.finish(running.turnId, 'completed');
    f.store.reconcileReviews(lesson.id);
    assert.equal(f.store.attempt(lesson.id, attempt.id).reviews[0].feedback, PRETEST_NEUTRAL_FEEDBACK);
    assert.equal(f.store.privateReviewConversation(running.conversationId), true);
  } finally { f.close(); }
});
