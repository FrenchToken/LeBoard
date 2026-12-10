import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LibraryTopic, LibraryTree } from '../shared/library';
import type { LearningSkill } from '../shared/personal';
import { projectAxes } from '../src/lib/learningAxes';
import { treeAxisConfig } from '../src/lib/libraryTree';
import { addDays, improveNext, levelCounts, shortAxisName, weekActivity, type OverviewAttempt, type OverviewDocument } from '../src/lib/learnOverview';

// Synthetic data only (#264): eight areas shaped like the owner's, no real titles.
const skill = (id: string, level: number | null, assessment: LearningSkill['assessment'] = 'estimated'): LearningSkill =>
  ({ id, label: id, category: 'core', level, assessment, sourceId: 'registry', evidenceIds: [], note: null });
const topic = (id: string, axis: string, home: string | null, extra: Partial<LibraryTopic> = {}): LibraryTopic =>
  ({ id, kind: 'topic', title: `Topic ${id}`, axis, parent: null, homeArtifactId: home, homeKind: 'savoir', aliases: [], learning: null, ...extra });
const doc = (id: string, readAt: string | null, questionCount = 4, extra: Partial<OverviewDocument> = {}): OverviewDocument =>
  ({ id, title: `Page ${id}`, readAt, questionCount, conceptIds: [], courseIds: ['course'], ...extra });
const attempt = (id: string, artifactId: string, questionId: string, createdAt: string): OverviewAttempt =>
  ({ id, artifactId, questionId, createdAt, assistance: 'unknown', reviews: [] });

const tree: LibraryTree = {
  schema: 'board.library-tree/1',
  axes: [
    { id: 'a', label: { en: 'Area A', fr: 'Domaine A' }, competences: ['s:a'] },
    { id: 'b', label: { en: 'Area B', fr: 'Domaine B' }, competences: ['s:b'] },
    { id: 'c', label: { en: 'Area C: with a subtitle', fr: 'Domaine C' }, competences: ['s:c'] },
    { id: 'd', label: { en: 'Area D', fr: 'Domaine D' }, competences: [] },
    { id: 'e', label: { en: 'Area E', fr: 'Domaine E' }, competences: ['s:e'] },
    { id: 'f', label: { en: 'Area F', fr: 'Domaine F' }, competences: ['s:f1', 's:f2'] },
  ],
  topics: [
    topic('c-unread', 'c', 'page-c1'),
    topic('c-read-answered', 'c', 'page-c2', { learning: { since: '2026-11-01', goals: [], prerequisites: [] } }),
    topic('c-read-open', 'c', 'page-c3'),
    topic('c-learning-read', 'c', 'page-c4', { learning: { since: '2026-11-01', goals: [], prerequisites: [] } }),
    topic('e-one', 'e', 'shared'),
    topic('e-two', 'e', 'shared'),
    topic('f-one', 'f', 'shared'),
  ],
};
const skills = [skill('s:a', 2), skill('s:b', 2), skill('s:c', 0.3), skill('s:e', 1), skill('s:f1', 1), skill('s:f2', 1, 'assessed')];
const axes = projectAxes(skills, treeAxisConfig(tree)).axes;
const documents = [
  doc('page-c1', null), doc('page-c2', '2026-11-03T10:00:00Z'), doc('page-c3', '2026-11-04T10:00:00Z'), doc('page-c4', '2026-11-05T10:00:00Z'),
  doc('shared', null, 11),
];
const attempts = [attempt('x1', 'page-c2', 'q1', '2026-10-27T20:00:00Z')];

test('improve next ranks the three lowest valued areas; equal values keep the radar order; an area with no value is never ranked', () => {
  const items = improveNext({ axes, tree, documents, attempts });
  assert.deepEqual(items.map(item => [item.rank, item.axis.id]), [[1, 'c'], [2, 'e'], [3, 'f']]);
  assert.ok(!items.some(item => item.axis.id === 'd'), 'the area with no skill is not ranked');
});

test('the step answers a read page with no answer first, learning topics first, else reads the first unopened page', () => {
  const [c, e, f] = improveNext({ axes, tree, documents, attempts });
  assert.equal(c.step?.kind, 'answer');
  // The learning topic comes before tree order; the answered page is skipped.
  assert.equal(c.step?.topic.id, 'c-learning-read');
  assert.equal(c.step?.kind === 'answer' && c.step.readAt, '2026-11-05T10:00:00Z');
  assert.equal(c.step?.questions, 4);
  assert.equal(e.step?.kind, 'read');
  assert.equal(e.step?.topic.id, 'e-one');
  assert.equal(e.step?.questions, 11);
  // The same page for two areas is said once: the later step points to the earlier one.
  assert.equal(f.step?.document.id, 'shared');
  assert.equal(f.step?.sameAs, 2);
  assert.equal(e.step?.sameAs, null);
});

test('a page outside a course, or a shared page with no question map, never claims "no answer yet"', () => {
  const outside = documents.map(item => (item.id === 'page-c4' || item.id === 'page-c3' ? { ...item, courseIds: [] } : item));
  const [c] = improveNext({ axes, tree, documents: outside, attempts });
  assert.equal(c.step?.kind, 'read', 'falls back to the unopened page');
  assert.equal(c.step?.topic.id, 'c-unread');
  const sharedRead = documents.map(item => (item.id === 'shared' ? { ...item, readAt: '2026-11-01T09:00:00Z' } : item));
  const [, e] = improveNext({ axes, tree, documents: sharedRead, attempts });
  assert.equal(e.step, null, 'a shared page with no map gives no answer step, and it is read');
  assert.equal(e.topics, 2);
});

test('a question map picks the topic\'s first open question on its page', () => {
  const mapped: LibraryTree = { ...tree, topics: tree.topics.map(item => (item.id === 'c-learning-read' ? { ...item, questionIds: ['page-c4:q3', 'page-c4:q4'] } : item)) };
  const [c] = improveNext({ axes, tree: mapped, documents, attempts });
  assert.equal(c.step?.kind === 'answer' && c.step.questionId, 'q3');
  assert.equal(c.step?.questions, 2);
  const answered = improveNext({ axes, tree: mapped, documents, attempts: [...attempts, attempt('x2', 'page-c4', 'q4', '2026-11-06T09:00:00Z')] })[0];
  assert.notEqual(answered.step?.topic.id, 'c-learning-read', 'an answered mapped question takes the topic out');
});

test('the week counts pages, answers, attempts and concepts by Paris day, seven days ending today', () => {
  const week = weekActivity({
    today: '2026-11-15',
    documents: [
      doc('r1', '2026-11-14T22:30:00Z', 4, { conceptIds: ['old-id', 'kv'] }), // 23:30 in Paris: the 14th
      doc('r2', '2026-11-14T23:30:00Z', 4, { conceptIds: ['kv'] }), // 00:30 in Paris: the 15th
      doc('r3', '2026-11-02T10:00:00Z'),
      doc('r4', '2026-11-08T10:00:00Z'),
      doc('never', null),
    ],
    attempts: [attempt('a1', 'r1', 'q1', '2026-11-11T08:00:00Z'), attempt('a1', 'r1', 'q1', '2026-11-11T08:00:00Z'), attempt('a2', 'r3', 'q2', '2026-10-01T08:00:00Z')],
    daily: [{ date: '2026-11-11', attempts: 2, independentAttempts: 1, skillIds: [] }, { date: '2026-10-29', attempts: 5, independentAttempts: 0, skillIds: [] }],
    concept: id => (id === 'old-id' ? 'kv' : id),
  });
  assert.deepEqual(week.days.map(day => day.day), ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
  const byDay = Object.fromEntries(week.days.map(day => [day.day, day]));
  assert.deepEqual(byDay['2026-11-14'].pages.map(page => page.id), ['r1']);
  assert.deepEqual(byDay['2026-11-15'].pages.map(page => page.id), ['r2']);
  assert.equal(byDay['2026-11-11'].answers, 1, 'an attempt listed by two courses counts once');
  assert.equal(byDay['2026-11-11'].attempts, 2);
  assert.deepEqual(byDay['2026-11-14'].concepts, ['kv'], 'an old concept name counts as its topic, once');
  assert.deepEqual(byDay['2026-11-11'].concepts, ['kv'], 'an answered page names its concepts too');
  assert.deepEqual(week.totals, { pages: 2, answers: 1, attempts: 2, concepts: 1 });
  assert.deepEqual(week.windows, [
    { from: '2026-10-26', to: '2026-11-01', pages: 0 },
    { from: '2026-11-02', to: '2026-11-08', pages: 2 },
    { from: '2026-11-09', to: '2026-11-15', pages: 2 },
  ]);
});

test('levels, days and names', () => {
  assert.deepEqual(levelCounts([...skills, skill('s:none', null, 'unassessed')]), { measured: 1, estimated: 5, none: 1 });
  assert.equal(addDays('2026-10-25', 1), '2026-10-26', 'the clock change does not shift a day');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(shortAxisName('ML systems: GPUs, parallelism and inference'), 'ML systems');
  assert.equal(shortAxisName('Post-training'), 'Post-training');
});
