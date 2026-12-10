import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ArtifactAnswerDelivery, ArtifactAttempt, ArtifactResponseRoute, ArtifactReview } from '../shared/artifacts';
import { api } from '../src/api';
import { artifactsEn } from '../src/i18n/artifacts.en';
import { artifactsFr } from '../src/i18n/artifacts.fr';
import {
  activityOf, answerCopyText, answerPending, attemptRoute, canSendToAuthor, destinationOf, learningOffer, legacyRoute, offersTutorHelp, primaryAction, questionRoute,
} from '../src/lib/answerRoute';
import { attemptState, requestAssessment, requestStudyReview, sendToAuthor, submitAnswer, dismissOperation, reviewOpKey, deliverOpKey, answerOpKey } from '../src/lib/artifacts';
import { cardModel } from '../src/lib/nativeDocument';

/* Synthetic routes and receipts only. No real document, conversation or answer. */

const author = { provider: 'claude' as const, nativeId: '11111111-1111-4111-8111-000000000002' };
const route = (patch: Partial<ArtifactResponseRoute> = {}): ArtifactResponseRoute =>
  ({ context: 'work', recipient: 'author', target: author, learningEligible: true, basis: 'authored', ...patch });
const work = route();
const study = route({ context: 'study', recipient: 'review', target: null });
const revision = 'c'.repeat(64);
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function delivery(state: ArtifactAnswerDelivery['state'], patch: Partial<ArtifactAnswerDelivery> & { retryable?: boolean } = {}): ArtifactAnswerDelivery {
  return { requestId: uuid(), route: work, state, transport: state === 'blocked' ? null : 'native-chat', receiptId: null, nativeTurnId: null, reply: null, code: null,
    updatedAt: '2026-10-26T14:00:00Z', ...patch };
}
function review(result: ArtifactReview['result'], status: ArtifactReview['status'] = 'completed', feedback = 'Il manque le cas du redémarrage.'): ArtifactReview {
  return { id: uuid(), attemptId: 'a', provider: 'codex', nativeId: '22222222-2222-4222-8222-000000000001', conversationId: 'c', turnId: 't', status, feedback, result,
    basis: 'Page synthétique. No live code validation.', createdAt: '2026-10-26T14:01:00Z', finishedAt: status === 'running' ? null : '2026-10-26T14:02:00Z', error: null };
}
function attempt(patch: Partial<ArtifactAttempt> = {}): ArtifactAttempt {
  return { id: uuid(), artifactId: 'synthetic-work', revision, questionId: 'q1', questionRevision: 'fp-q1', taskId: 'task-q1', text: 'Le fichier survit.',
    assistance: 'none', createdAt: '2026-10-26T14:00:00Z', reviews: [], recorded: null, responseRoute: work, delivery: null, ...patch };
}
const current = { bundleRevision: revision, fingerprint: 'fp-q1' };

/** Replaces the card's API calls for one test and counts them. Nothing reaches a server. */
function fakeApi(result: { attempt?: ArtifactAttempt } = {}) {
  const calls = { attempts: [] as unknown[], reviews: [] as Record<string, unknown>[], delivers: [] as Record<string, unknown>[] };
  const saved = { attempt: api.artifactAttempt, review: api.artifactReview, deliver: api.artifactDeliver };
  api.artifactAttempt = async (_id, input) => { calls.attempts.push(input); return result.attempt ?? attempt(); };
  api.artifactReview = async (_id, input) => { calls.reviews.push(input as Record<string, unknown>); return review('ungraded', 'running'); };
  api.artifactDeliver = async (_id, input) => { calls.delivers.push(input as Record<string, unknown>); return attempt({ delivery: delivery('queued') }); };
  return { calls, restore: () => { api.artifactAttempt = saved.attempt; api.artifactReview = saved.review; api.artifactDeliver = saved.deliver; } };
}

test('the one button says where the answer goes, from the declared route only', () => {
  assert.equal(primaryAction(work), 'author');
  assert.equal(primaryAction(route({ target: null })), 'save');
  assert.equal(primaryAction(study), 'review');
  assert.equal(primaryAction(route({ context: 'study', recipient: 'none', target: null, learningEligible: false })), 'decision');
  // An explicit recipient overrides the page: a review question on a work page.
  assert.equal(primaryAction(route({ recipient: 'review', target: null })), 'review');
  // No declared route (an older server): the legacy behaviour, never a guess from the course or the title.
  assert.equal(primaryAction(questionRoute({ purpose: 'practice' })), 'review');
  assert.equal(primaryAction(questionRoute({ purpose: 'decision' })), 'decision');
  assert.deepEqual(questionRoute({ purpose: 'practice', responseRoute: work }), work);
  // The Tutor helper is never offered beside « Envoyer à <auteur> ».
  assert.equal(offersTutorHelp(work), false);
  assert.equal(offersTutorHelp(route({ target: null })), false);
  assert.equal(offersTutorHelp(study), true);
  // The labels: honest, and never « Tuteur » for sending.
  const C = artifactsFr.card;
  assert.equal(C.sendTo('Revue des paramètres'), 'Envoyer à Revue des paramètres');
  assert.equal(C.sendTo(C.theAuthor), 'Envoyer à l’auteur');
  assert.equal(C.save, 'Enregistrer');
  assert.equal(C.sendReview, 'Envoyer pour relecture');
  // Before you answer, the kind line says the page's declared activity; an undeclared page stays neutral.
  assert.equal(activityOf(work), 'work');
  assert.equal(activityOf(study), 'study');
  assert.equal(activityOf(route({ recipient: 'review', target: null })), 'work', 'a review question on a work page is still work');
  assert.equal(activityOf(legacyRoute('practice')), null);
  assert.deepEqual(C.activity, { work: 'Travail', study: 'Étude' });
  assert.deepEqual(artifactsEn.card.activity, { work: 'Work', study: 'Study' });
  // The kind line names no recipient: the button does, once.
  for (const title of Object.values(C.activityTitle)) assert.doesNotMatch(title, /Envoy|Relu|Tuteur/);
  for (const label of [C.sendTo('x'), C.save, C.sendReview, C.sendDecision, artifactsEn.card.sendReview, artifactsEn.card.sendTo('x')]) assert.doesNotMatch(label, /Tut(eu|o)r/);
});

test('the destination line follows the server receipt, in words, per state', () => {
  const words = artifactsFr.card.authorState;
  assert.deepEqual(words, { sending: 'envoi…', queued: 'en attente', delivered: 'transmise', replied: 'réponse reçue', failed: 'échec', uncertain: 'incertain' });
  assert.deepEqual(Object.keys(artifactsEn.card.authorState).sort(), Object.keys(words).sort());
  assert.equal(artifactsFr.card.answerTo, 'Réponse à');
  assert.equal(artifactsFr.card.notSent, 'Enregistrée, non transmise.');
  for (const state of ['sending', 'queued', 'delivered', 'replied', 'failed', 'uncertain'] as const) {
    const destination = destinationOf(attempt({ delivery: delivery(state, { reply: 'Bonne piste.' }) }), work);
    assert.equal(destination.to, 'author');
    if (destination.to !== 'author') continue;
    assert.equal(destination.state, state);
    assert.deepEqual(destination.target, author);
    // Only a finished native turn carries the author's reply: queued is not read, delivered is not replied.
    assert.equal(destination.reply, state === 'replied' ? 'Bonne piste.' : null);
  }
  // No receipt at all, or a saved one: saved and not sent.
  assert.equal((destinationOf(attempt({ delivery: null }), work) as { state: string }).state, 'blocked');
  assert.equal((destinationOf(attempt({ delivery: delivery('saved') }), work) as { state: string }).state, 'blocked');
  // A study answer: the review itself names the reviewer; a decision goes nowhere.
  const reviewed = review('pass');
  assert.deepEqual(destinationOf(attempt({ responseRoute: study, reviews: [reviewed] }), study), { to: 'review', review: reviewed });
  assert.deepEqual(destinationOf(attempt({ responseRoute: legacyRoute('decision') }), legacyRoute('decision')), { to: 'none' });
  // The reviewer line names the provider from the review, never « le Tuteur ».
  assert.equal(artifactsFr.card.reviewedBy, 'Relu par');
  assert.doesNotMatch(artifactsFr.card.reviewing('Codex'), /Tuteur/);
  // Pending receipts keep the page reading again; a bridge receipt alone does not.
  assert.equal(answerPending([attempt({ delivery: delivery('queued') })]), true);
  assert.equal(answerPending([attempt({ delivery: delivery('sending') })]), true);
  assert.equal(answerPending([attempt({ delivery: delivery('delivered') })]), false);
  assert.equal(answerPending([attempt({ responseRoute: study, reviews: [review('ungraded', 'running')] })]), true);
});

test('an answer keeps the route it was saved under', () => {
  const saved = attempt({ responseRoute: work, delivery: delivery('queued') });
  // The document became a study page later: this answer still went to its author.
  const model = cardModel([saved], current, [], { purpose: 'practice', responseRoute: study });
  assert.equal(model.route.recipient, 'review');
  assert.equal(model.answer?.route.recipient, 'author');
  assert.equal(model.answer?.destination.to, 'author');
  // An answer saved before routing existed followed the legacy review.
  assert.deepEqual(attemptRoute({ responseRoute: undefined, delivery: undefined }, 'practice'), legacyRoute('practice'));
  assert.equal(model.details[0].kind, 'route');
  assert.equal(model.details[1].kind, 'delivery');
});

test('saving an answer makes one call and never asks for a review', async () => {
  for (const saved of [attempt({ delivery: delivery('queued') }), attempt({ responseRoute: study, reviews: [review('ungraded', 'running')] })]) {
    const fake = fakeApi({ attempt: saved });
    try {
      const input = { questionId: 'q1', revision, draftVersion: 1, text: 'Le fichier survit.', assistance: 'none' as const, requestId: uuid() };
      const result = await submitAnswer('synthetic-work', input);
      assert.equal(result, saved);
      assert.equal(fake.calls.attempts.length, 1);
      assert.equal(fake.calls.reviews.length, 0, 'the server routes the answer; the client asks for no review');
      assert.equal(fake.calls.delivers.length, 0);
    } finally { fake.restore(); dismissOperation(answerOpKey('synthetic-work', revision, 'q1')); }
  }
  // The reviewer opens its own Companion conversation, not an agents route.
  const reviewer = readFileSync(new URL('../src/components/ArtifactAnswer.tsx', import.meta.url), 'utf8');
  const ref = reviewer.slice(reviewer.indexOf('function ReviewerRef('), reviewer.indexOf('/** Why it didn'));
  assert.match(ref, /companionStore\.openChat\(review\.conversationId\)/);
  assert.doesNotMatch(ref, /paths\.agents/);
  // That conversation quotes the private reference: it opens from the card only when the reference may show after an attempt,
  // and never for a pre-test, whose reviewer text the card does not publish.
  assert.match(reviewer, /const reviewOpens = \(question: Question\) => question\.revealPolicy === 'after-attempt' && !question\.pretest;/);
  assert.match(artifactsFr.card.reviewPrivate, /référence privée/);
  // The card itself has no fixed reviewer and no review after a save.
  const source = readFileSync(new URL('../src/components/ArtifactAnswer.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /REVIEWER|provider: 'codex'|artifactReview\(/);
  const start = source.indexOf('function sent()');
  assert.ok(start > 0);
  const sent = source.slice(start, source.indexOf('\n  }\n', start));
  assert.match(sent, /reload\(\)/);
  assert.doesNotMatch(sent, /review|Review|Assessment/);
});

test('a learning assessment is offered on an answer to its author and asked only on your action', async () => {
  const sent = attempt({ delivery: delivery('queued') });
  assert.deepEqual(learningOffer(sent, work, 'practice'), { kind: 'offer' });
  // A question without a capability stays eligible: the server says so on the route.
  assert.deepEqual(learningOffer(sent, route({ learningEligible: true }), 'practice'), { kind: 'offer' });
  assert.equal(learningOffer(sent, route({ learningEligible: false }), 'practice'), null);
  assert.equal(learningOffer(sent, work, 'decision'), null);
  assert.equal(learningOffer(attempt({ responseRoute: study }), study, 'practice'), null, 'a study answer is reviewed already');
  const running = review('ungraded', 'running');
  assert.deepEqual(learningOffer(attempt({ reviews: [running] }), work, 'practice'), { kind: 'review', review: running });
  // It starts an assessment, not a learning record: the record stays a later, separate choice.
  assert.equal(artifactsFr.card.learn, 'Demander une évaluation pour mon apprentissage');
  assert.equal(artifactsEn.card.learn, 'Ask for an assessment for my learning');
  assert.equal(artifactsFr.card.learnedBy, 'Évaluée pour ton apprentissage par');
  assert.match(artifactsFr.card.learnTitle, /Rien n’est encore enregistré/);

  const fake = fakeApi();
  try {
    assert.equal(fake.calls.reviews.length, 0, 'nothing before the click');
    await requestAssessment('synthetic-work', sent.id);
    assert.equal(fake.calls.reviews.length, 1);
    const [call] = fake.calls.reviews;
    assert.equal(call.attemptId, sent.id);
    assert.equal(call.intent, 'assessment');
    assert.equal('provider' in call, false, 'the server default reviewer; the review names it');
    // A study answer whose review never started: an explicit review, no provider, no intent.
    const other = attempt({ responseRoute: study });
    await requestStudyReview('synthetic-work', other.id);
    assert.equal(fake.calls.reviews.length, 2);
    assert.equal('provider' in fake.calls.reviews[1], false);
    assert.equal('intent' in fake.calls.reviews[1], false);
  } finally { fake.restore(); dismissOperation(reviewOpKey(sent.id)); }
});

test('an unknown author: saved, not sent, a copy; no second writer', async () => {
  const orphan = route({ target: null });
  assert.equal(primaryAction(orphan), 'save');
  const missing = destinationOf(attempt({ responseRoute: orphan, delivery: delivery('blocked', { route: orphan, code: 'ARTIFACT_AUTHOR_MISSING' }) }), orphan);
  assert.equal(missing.to === 'author' && missing.state, 'blocked');
  assert.equal(missing.to === 'author' && missing.target, null);
  assert.equal(canSendToAuthor(missing), false);
  assert.match(artifactsFr.card.notSentWhy.ARTIFACT_AUTHOR_MISSING, /ne nomme pas son auteur/);
  assert.equal(artifactsFr.card.copyAnswer, 'Copier ma réponse');
  // A retry is offered only when the server qualifies it (`delivery.retryable`, which it also enforces).
  const elsewhere = (retryable?: boolean) => destinationOf(attempt({ delivery: delivery('blocked', { code: 'NATIVE_OWNED_ELSEWHERE', ...(retryable === undefined ? {} : { retryable }) }) }), work);
  assert.equal(canSendToAuthor(elsewhere(true)), true);
  assert.equal(canSendToAuthor(elsewhere(false)), false);
  assert.equal(canSendToAuthor(elsewhere(undefined)), false, 'a missing field (older server or record) is not retryable');
  // No client list of codes: the server's word decides, whatever the code.
  assert.equal(canSendToAuthor(destinationOf(attempt({ delivery: delivery('blocked', { code: 'ARTIFACT_DEMO', retryable: true }) }), work)), true);
  // No delivery record at all: nothing to retry from the card.
  assert.equal(canSendToAuthor(destinationOf(attempt({ delivery: null }), work)), false);
  // An unknown outcome is never sent again from the card, even if a field said so.
  assert.equal(canSendToAuthor(destinationOf(attempt({ delivery: delivery('uncertain', { code: 'ARTIFACT_DELIVERY_UNCONFIRMED', retryable: true }) }), work)), false);
  // Your explicit send names the answer only: the server keeps the frozen author.
  const fake = fakeApi();
  const held = attempt({ delivery: delivery('blocked', { code: 'NATIVE_OWNED_ELSEWHERE' }) });
  try {
    await sendToAuthor('synthetic-work', held.id);
    assert.equal(fake.calls.delivers.length, 1);
    assert.deepEqual(Object.keys(fake.calls.delivers[0]).sort(), ['attemptId', 'requestId']);
    assert.equal(fake.calls.reviews.length, 0);
  } finally { fake.restore(); dismissOperation(deliverOpKey(held.id)); }
});

test('verdict words come only from a review, never from the author’s reply', () => {
  const replied = attempt({ delivery: delivery('replied', { reply: 'Oui, et pense au WAL.' }) });
  const model = cardModel([replied], current, [], { purpose: 'practice', responseRoute: work });
  assert.equal(model.reply?.state, 'none', 'no review yet: no verdict');
  assert.equal(model.reply?.verdict, null);
  assert.equal(model.answer?.destination.to === 'author' && model.answer.destination.reply, 'Oui, et pense au WAL.');
  // Feedback for the list state, not a grade.
  assert.equal(attemptState(replied), 'feedback');
  // The learning assessment you asked for is the only verdict.
  const assessed = cardModel([{ ...replied, reviews: [review('partial')] }], current, [], { purpose: 'practice', responseRoute: work });
  assert.equal(assessed.reply?.verdict, 'partial');
  assert.equal(assessed.reply?.feedback, 'Il manque le cas du redémarrage.');
  assert.ok(assessed.details.some(item => item.kind === 'review' && item.assessment));
  // A decision sent to its author: no review, no verdict, no learning offer.
  const decision = cardModel([attempt({ responseRoute: route({ learningEligible: false }), delivery: delivery('replied', { reply: 'Gardons ce choix.' }) })], current, [], { purpose: 'decision', responseRoute: route({ learningEligible: false }) });
  assert.equal(decision.reply, null);
  assert.equal(decision.answer?.learning, null);
  // The author's reply is introduced by name, never by a verdict word.
  assert.equal(artifactsFr.card.replyFrom, 'Réponse de');
  assert.ok(!Object.values(artifactsFr.card.verdict).includes(artifactsFr.card.replyFrom));
});

test('no card state shows an expected answer, and the copy holds only the saved answer', () => {
  const reference = 'RÉFÉRENCE-PRIVÉE : seul A survit.';
  const states = [
    attempt({ delivery: delivery('queued') }),
    attempt({ delivery: delivery('replied', { reply: 'Bonne piste.' }) }),
    attempt({ delivery: delivery('blocked', { code: 'NATIVE_OWNED_ELSEWHERE', retryable: true }) }),
    attempt({ delivery: delivery('uncertain') }),
    attempt({ reviews: [review('partial')] }),
    attempt({ responseRoute: study, reviews: [review('pass')] }),
  ];
  for (const saved of states) {
    // The client never receives `reference` or `guidance`; a stray one on the question still reaches no card state.
    const question = { purpose: 'practice' as const, responseRoute: saved.responseRoute, reference, guidance: { hint1: reference, hint2: reference, solution: reference } };
    const model = cardModel([saved], current, [], question);
    const shown = JSON.stringify(model);
    assert.doesNotMatch(shown, /RÉFÉRENCE-PRIVÉE/);
  }
  // The copy carries the saved answer under one naming line: no draft, no reference.
  const copy = answerCopyText(artifactsFr.card.copyHeader('Démo', 'Q1', 'demo · q1'), attempt({ text: 'Le fichier survit.' }));
  assert.equal(copy, 'Ma réponse à la question « Q1 » de « Démo » (demo · q1) :\n\nLe fichier survit.');
  assert.doesNotMatch(copy, /RÉFÉRENCE/);
});
