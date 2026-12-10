import assert from 'node:assert/strict';
import { test } from 'node:test';
import { continueRow, courseRow, courseTarget, nextSection } from '../src/lib/learnCourses';
import { parseRoute, paths } from '../src/router';

// Synthetic courses only (#526): the rules that turn what the Board knows into the Courses tab's rows.
const section = (id: string, title: string, artifactIds: string[]) => ({ id, title, summary: '', conceptIds: [], artifactIds });
const course = (over: Record<string, unknown> = {}) => ({
  id: 'course-a', title: 'Synthetic course A', next: [] as { artifactId: string; questionId: string; reason: 'unanswered' }[],
  sections: [section('s1', 'Lecture 1', ['doc-1']), section('s2', 'Lecture 2', ['doc-2']), section('s3', 'Lecture 3', ['doc-3'])], ...over,
});
const next = (artifactId: string) => [{ artifactId, questionId: 'q1', reason: 'unanswered' as const }];

test('a course shows its title and its number of sections, and no progress', () => {
  const row = courseRow(course());
  assert.deepEqual(row, { id: 'course-a', title: 'Synthetic course A', sections: 3, next: null, nextArtifactId: null });
  assert.equal('progress' in row, false);
});

test('the next section shows only when the course names a next question and one section holds its page', () => {
  assert.equal(nextSection(course({ next: next('doc-2') })), 'Lecture 2');
  assert.equal(nextSection(course()), null, 'no next question: nothing');
  assert.equal(nextSection(course({ next: next('unknown-doc') })), null, 'no section holds the page: nothing');
  assert.equal(nextSection(course({ next: next('doc-1'), sections: [section('a', 'A', ['doc-1']), section('b', 'B', ['doc-1'])] })), null, 'two sections hold it: not proven');
});

test('the current step is the Learning NOW; a finished or empty one is no current step', () => {
  const now = { text: 'Read lecture 3', who: 'You', minutes: 25, note: 'one page', link: '/artifacts/p', taskState: 'in-progress' as const };
  assert.deepEqual(continueRow(now), { text: 'Read lecture 3', who: 'You', minutes: 25, note: 'one page', inProgress: true, link: '/artifacts/p' });
  assert.equal(continueRow({ ...now, taskState: null })!.inProgress, false);
  assert.equal(continueRow({ ...now, link: null })!.link, null, 'no link: no button');
  assert.equal(continueRow({ ...now, taskState: 'done' }), null);
  assert.equal(continueRow({ ...now, text: '  ' }), null);
  assert.equal(continueRow(null), null);
});

test('the tab has its own French address; no deeper address; /cours keeps landing on the course', () => {
  assert.deepEqual(parseRoute('/apprendre/cours'), { view: 'apprendre', tab: 'cours', id: null, sub: null, query: '' });
  assert.equal(parseRoute('/apprendre/cours/x').view, 'missing');
  assert.equal(paths.courseList(), '/apprendre/cours');
  assert.deepEqual(parseRoute('/cours/course-a'), { view: 'courses', id: 'course-a' });
  assert.equal(paths.courses('course-a'), '/cours/course-a');
});

test('a row opens its course view; with none, the page of its proven next section; with neither, nowhere', () => {
  const views = new Set(['course-a']);
  assert.deepEqual(courseTarget(courseRow(course()), views), { kind: 'course', id: 'course-a' });
  const noView = courseRow(course({ id: 'course-b', next: next('doc-2') }));
  assert.deepEqual(noView.nextArtifactId, 'doc-2');
  assert.deepEqual(courseTarget(noView, views), { kind: 'page', id: 'doc-2' });
  assert.equal(courseTarget(courseRow(course({ id: 'course-c' })), views), null);
  assert.equal(courseTarget(courseRow(course({ id: 'course-d', next: next('unknown-doc') })), views), null, 'a next page no section holds: not proven, plain');
});
