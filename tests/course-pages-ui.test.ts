import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactAttempt, ArtifactDetail, ArtifactReview, ArtifactSummary, CourseView } from '../shared/artifacts';
import type { NativeDocument } from '../shared/native-documents';
import { artifactsEn } from '../src/i18n/artifacts.en';
import { artifactsFr } from '../src/i18n/artifacts.fr';
import {
  cardModel, courseDocuments, courseSubtitle, documentOutline, documentSections, lastPlace, openedAids, replyMarkdown, replyOf, shortTitle,
} from '../src/lib/nativeDocument';

/* Synthetic lesson: two sections, three questions, an opened hint and a locked worked part. */

const revision = 'b'.repeat(64);
const question = (id: string) => ({ id, title: `Question ${id}`, prompt: 'Count it.', purpose: 'practice' as const, intent: 'understanding' as const,
  taskId: `task-${id}`, revealPolicy: 'review-only' as const, revision: `fp-${id}` });
const questions = ['q1', 'q2', 'q3'].map(question);
const document: NativeDocument = { schema: 'master-board.document/1', lang: 'fr', blocks: [
  { type: 'heading', id: 'intro', level: 2, text: 'La vidéo' },
  { type: 'text', id: 'intro-text', markdown: 'Ouvre la vidéo.' },
  { type: 'heading', id: 'bloc-1', level: 2, text: 'Bloc 1 · Compter le calcul' },
  { type: 'heading', id: 'bloc-1-check', level: 3, text: 'Vérifie-toi' },
  { type: 'question', id: 'ask-q1', questionId: 'q1' },
  { type: 'text', id: 'q1-hint1', markdown: '**Indice 1** · Commence par une seule case.' },
  { type: 'question', id: 'ask-q2', questionId: 'q2' },
  { type: 'question', id: 'ask-q1-again', questionId: 'q1' },
  { type: 'heading', id: 'worked', level: 2, text: 'Corrigé détaillé', requiresFeedbackFor: ['q3'] },
  { type: 'question', id: 'ask-q3', questionId: 'q3' },
] };

const at = (minute: number) => `2026-10-25T21:${String(minute).padStart(2, '0')}:00Z`;
function review(id: string, result: ArtifactReview['result'], feedback: string, minute: number, status: ArtifactReview['status'] = 'completed'): ArtifactReview {
  return { id, attemptId: 'attempt-1', provider: 'codex', nativeId: '01a174b1-0000-4000-8000-000000000000', conversationId: 'c', turnId: 't', status,
    feedback, result, basis: 'Page CS336 · lesson only. No live code validation.', createdAt: at(minute), finishedAt: status === 'running' ? null : at(minute + 1), error: null };
}
function attempt(reviews: ArtifactReview[], recorded: ArtifactAttempt['recorded'] = null): ArtifactAttempt {
  return { id: 'attempt-1', artifactId: 'lesson', revision, questionId: 'q1', questionRevision: 'fp-q1', taskId: 'task-q1', text: 'mn2k ?', assistance: 'none',
    createdAt: at(5), recorded, aidStageAtSubmit: 'locked', reviews } as ArtifactAttempt;
}
const current = { id: 'q1', bundleRevision: revision, fingerprint: 'fp-q1' } as Parameters<typeof cardModel>[1];

test('the reply says the verdict in words, exactly as the card shows it', () => {
  assert.deepEqual(artifactsFr.card.verdict, { pass: 'Réussi.', partial: 'Partiel.', fail: 'À reprendre.', ungraded: 'Retour :' });
  assert.deepEqual(Object.keys(artifactsEn.card.verdict).sort(), ['fail', 'partial', 'pass', 'ungraded']);
  assert.equal(replyMarkdown(artifactsFr.card.verdict.partial, 'Il manque le cas 2 × 2.'), '**Partiel.** Il manque le cas 2 × 2.');
  assert.equal(replyMarkdown(artifactsFr.card.verdict.pass, null), '**Réussi.**');
  // Feedback that starts as a list stays a list, under the verdict.
  assert.equal(replyMarkdown(artifactsFr.card.verdict.fail, '- un\n- deux'), '**À reprendre.**\n\n- un\n- deux');
  const reply = replyOf(attempt([review('r1', 'pass', 'Juste.', 6)]));
  assert.equal(reply.state, 'completed');
  assert.equal(reply.verdict, 'pass');
  assert.equal(reply.feedback, 'Juste.');
});

test('one reply per answer: the newest completed review, else the one running', () => {
  assert.equal(replyOf(attempt([review('r1', 'ungraded', '', 6, 'running')])).state, 'running');
  const both = replyOf(attempt([review('old', 'fail', 'Non.', 6), review('new', 'partial', 'Presque.', 8)]));
  assert.equal(both.review?.id, 'new');
  assert.equal(both.verdict, 'partial');
  assert.equal(replyOf(attempt([])).state, 'none');
});

test('an opened hint is shown once: a reply that only repeats it adds nothing', () => {
  const hint = '**Indice 1** · Commence par une seule case.';
  const detail = { aids: [{ questionId: 'q1', stage: 'hint1', version: 1 }], attempts: [attempt([review('r1', 'partial', hint, 6)])] } as unknown as Pick<ArtifactDetail, 'aids' | 'attempts'>;
  const aids = openedAids(document, detail);
  assert.deepEqual(aids.get('q1')?.map(aid => [aid.blockId, aid.stage]), [['q1-hint1', 'hint1']]);
  assert.equal(aids.has('q2'), false);
  // Same words with other spacing and emphasis: still the same hint.
  const reply = replyOf(attempt([review('r1', 'partial', 'Indice 1 ·  Commence par une seule case.', 6)]), aids.get('q1'));
  assert.equal(reply.verdict, 'partial');
  assert.equal(reply.feedback, null);
  const model = cardModel([attempt([review('r1', 'partial', hint, 6)])], current, aids.get('q1'));
  assert.equal(model.aids.length, 1);
  assert.equal(model.reply?.feedback, null);
});

test('metadata stays in Details: route, reviewer, basis, record and help are never in the reply', () => {
  const recorded = { evidenceId: 'ev-12', proof: 'learning/evidence/ev-12.md', at: at(9), reviewId: 'r1' };
  const model = cardModel([attempt([review('r1', 'pass', 'Juste.', 6)], recorded)], current);
  assert.equal(model.reply?.feedback, 'Juste.');
  assert.doesNotMatch(model.reply?.feedback ?? '', /Page CS336|ev-12|codex/);
  // An answer saved before routing existed keeps the legacy route: a separate review.
  assert.deepEqual(model.details.map(item => item.kind), ['route', 'review', 'basis', 'recorded', 'assistance']);
  // « Recorded in learning » appears once, in Details only.
  assert.equal(model.details.filter(item => item.kind === 'recorded').length, 1);
  assert.equal(cardModel([], current).details.length, 0);
});

test('a document lists its level-2 sections with the questions placed under each, never locked ones', () => {
  const sections = documentSections(document, questions);
  assert.deepEqual(sections.map(section => [section.id, section.questions]), [['intro', 0], ['bloc-1', 2], ['worked', 1]]);
  // A question placed twice counts once; a level-3 heading belongs to its section.
  assert.equal(sections[1].anchor, 's-bloc-1');
  const hidden = documentSections(document, questions, new Set(['worked', 'ask-q3']));
  assert.deepEqual(hidden.map(section => section.text), ['La vidéo', 'Bloc 1 · Compter le calcul']);
  const outline = documentOutline({ document, questions, attempts: [], artifact: { revision } } as unknown as ArtifactDetail);
  assert.deepEqual(outline.sections.map(section => section.id), ['intro', 'bloc-1']);
  assert.equal(outline.headings.has('worked'), false);
  assert.equal(outline.headings.get('bloc-1-check'), 'Vérifie-toi');
});

/* Synthetic course: two lessons in sections, one revision sheet attached by courseId. */

function summary(id: string, title: string, extra: Partial<ArtifactSummary> = {}): ArtifactSummary {
  return { id, title, kind: 'course', revision, questionCount: 3, position: null, pagePosition: null, ...extra } as ArtifactSummary;
}
function course(artifacts: ArtifactSummary[], next: CourseView['next'] = []): CourseView {
  return { id: 'cs336', title: 'CS336 · Construire un modèle de langage', summary: 'Stanford CS336, printemps 2026 (Percy Liang et Tatsunori Hashimoto). Chaque concept est une capacité.',
    sections: [{ id: 's1', title: 'Cours 1', artifactIds: ['v1'], conceptIds: [] }, { id: 's2', title: 'Cours 2', artifactIds: ['v2'], conceptIds: [] }],
    artifactIds: ['v1', 'v2'], artifacts, attempts: [], next, concepts: [], warnings: [], revision: 'c'.repeat(12), source: 'courses/cs336.json' } as unknown as CourseView;
}

test('the course page reads its line, its documents and their titles from the course only', () => {
  const docs = [summary('v1', 'CS336 cours 1 · Vue d’ensemble'), summary('v2', 'CS336 cours 2 · Le budget du GPU'), summary('f1', 'CS336 cours 1 · fiche de révision')];
  const value = course(docs);
  assert.equal(courseSubtitle(value.summary), 'Stanford CS336, printemps 2026 (Percy Liang et Tatsunori Hashimoto).');
  assert.equal(courseSubtitle(''), null);
  assert.equal(courseSubtitle('x'.repeat(300)), null);
  assert.deepEqual(courseDocuments(value).map(item => item.id), ['v1', 'v2', 'f1']);
  assert.equal(shortTitle('CS336 cours 2 · Le budget du GPU', value.title), 'Cours 2 · Le budget du GPU');
  assert.equal(shortTitle('Une autre leçon', value.title), 'Une autre leçon');
  assert.equal(shortTitle('Calculs de systèmes LLM · Reiner Pope × CS336', 'Calculs de systèmes LLM'), 'Reiner Pope × CS336');
  assert.equal(shortTitle('Calculs rapides', 'Calculs de systèmes LLM'), 'Calculs rapides');
});

test('the last reading place is a stored place, never a guess', () => {
  const placed = course([summary('v1', 'A'), summary('v2', 'B', { pagePosition: 'block:bloc-3' })]);
  assert.deepEqual(lastPlace(placed.artifacts), { artifactId: 'v2', kind: 'section', id: 'bloc-3', at: null });
  // Two stored places with no date: neither is chosen by guessing.
  const twoUndated = course([summary('v1', 'A', { position: 'question:q2' }), summary('v2', 'B', { pagePosition: 'block:bloc-3' })]);
  assert.equal(lastPlace(twoUndated.artifacts), null);
  // The document of your newest answer orders them, when it has a stored place: a dated fact, not a guess.
  const attempts = [{ ...attempt([]), artifactId: 'v2', createdAt: at(30) }, { ...attempt([]), artifactId: 'v1', createdAt: at(10) }];
  assert.deepEqual(lastPlace(twoUndated.artifacts, attempts), { artifactId: 'v2', kind: 'section', id: 'bloc-3', at: null });
  assert.equal(lastPlace(course([summary('v1', 'A')]).artifacts), null);
});
