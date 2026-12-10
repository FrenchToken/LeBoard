import test from 'node:test';
import assert from 'node:assert/strict';
import type { BoardRequest } from '../shared/work-board';
import type { ProjectHomeTask } from '../shared/work-projects';
import {
  fileParts, findLocalProject, groupHomeTasks, homeCounts, homeDue, linkCandidates, overviewColumns, projectChip, projectHomePath,
  scopeState, staleDescription, tickTarget,
} from '../src/lib/projectHome';
import { parseRoute } from '../src/router';
import { workPageEn } from '../src/i18n/workPage.en';
import { workPageFr } from '../src/i18n/workPage.fr';

// Thursday 12 November 2026, 10:00 in Paris.
const NOW = '2026-11-12T09:00:00.000Z';
const task = (id: string, due: string | null, patch: Partial<ProjectHomeTask> = {}): ProjectHomeTask =>
  ({ id, kind: 'todo', title: id, due, state: 'todo', doneAt: null, owner: null, ...patch });
// "Launch review": 1 local task and 9 to-dos, 2 of them done.
const TASKS: ProjectHomeTask[] = [
  task('local-checklist', '2026-11-12', { kind: 'task', title: 'Draft the launch checklist' }),
  task('room', '2026-11-10'), task('deck', '2026-11-12'), task('call', '2026-11-12'),
  task('feedback', '2026-11-14'), task('notes', '2026-11-17'), task('demo', '2026-11-20'), task('tidy', null),
  task('date', '2026-11-06', { state: 'done', doneAt: '2026-11-06T10:00:00Z' }), task('draft', '2026-11-09', { state: 'done', doneAt: '2026-11-09T10:00:00Z' }),
];

test('home tasks: both stores in one list, grouped Late · Today · Upcoming · Anytime · Done', () => {
  const groups = groupHomeTasks(TASKS, NOW);
  assert.deepEqual(groups.late.map(t => t.id), ['room']);
  assert.deepEqual(groups.today.map(t => t.id).sort(), ['call', 'deck', 'local-checklist']);
  assert.deepEqual(groups.upcoming.map(t => t.id), ['feedback', 'notes', 'demo']);
  assert.deepEqual(groups.anytime.map(t => t.id), ['tidy']);
  assert.deepEqual(groups.done.map(t => t.id), ['draft', 'date'], 'newest done first');
  assert.ok(groups.today.some(t => t.kind === 'task') && groups.today.some(t => t.kind === 'todo'), 'a local task and to-dos share a group');
  // A dated time earlier today is late, not today.
  assert.deepEqual(groupHomeTasks([task('early', '2026-11-12T07:00:00+01:00')], NOW).late.map(t => t.id), ['early']);
});

test('meta line counts: 10 tasks · 3 today · 1 late · 2 pages · 2 files, read from both stores', () => {
  const counts = homeCounts({ tasks: TASKS, pages: [{}, {}] as never, files: [{}, {}] as never }, NOW);
  assert.deepEqual(counts, { tasks: 10, open: 8, dueToday: 3, late: 1, pages: 2, files: 2 });
});

test('date column: late says the day and how late; today, tomorrow, a weekday day, nothing for Anytime', () => {
  assert.deepEqual(homeDue('2026-11-10', NOW), { kind: 'late', day: '2026-11-10', days: 2 });
  assert.deepEqual(homeDue('2026-11-12', NOW), { kind: 'today' });
  assert.deepEqual(homeDue('2026-11-13', NOW), { kind: 'tomorrow' });
  assert.deepEqual(homeDue('2026-11-14', NOW), { kind: 'day', day: '2026-11-14' });
  assert.deepEqual(homeDue(null, NOW), { kind: 'none' });
  assert.equal(workPageEn.projectHome.daysLate(2), '2 days late');
  assert.equal(workPageEn.projectHome.workTask('To do'), 'Work task · To do');
});

test('a tick needs the To-dos row and its revision; a row he cannot write has no tick', () => {
  const row = { id: 'deck', kind: 'todo', revision: 4 } as BoardRequest;
  assert.equal(tickTarget(task('deck', null), [row]), row);
  assert.equal(tickTarget(task('deck', null), [{ ...row, kind: 'agent' }]), null, 'an agent request is never ticked here');
  assert.equal(tickTarget(task('gone', null), [row]), null);
  assert.equal(tickTarget(task('deck', null), null), null, 'before the rows load');
});

test('no "not found" before the projects load, and never the raw id as the name', () => {
  assert.equal(scopeState({ scope: 'board:1234', known: false, projectsLoaded: false, projectsFailed: false }), 'loading');
  assert.equal(scopeState({ scope: 'board:1234', known: false, projectsLoaded: true, projectsFailed: false }), 'missing');
  assert.equal(scopeState({ scope: 'board:1234', known: false, projectsLoaded: false, projectsFailed: true }), 'missing');
  assert.equal(scopeState({ scope: 'board:1234', known: true, projectsLoaded: true, projectsFailed: false }), 'found');
  assert.equal(scopeState({ scope: 'all', known: false, projectsLoaded: false, projectsFailed: false }), 'all');
});

test('address: /projects/<slug> (or board:<uuid>) opens Work on Home; the slug and the id find the project', () => {
  assert.deepEqual(parseRoute('/projects/launch-review'), { view: 'tickets', id: null, project: 'launch-review', home: true });
  assert.deepEqual(parseRoute('/projects/board%3Aabc'), { view: 'tickets', id: null, project: 'board:abc', home: true });
  assert.deepEqual(parseRoute('/tickets?projet=board%3Aabc&vue=todos'), { view: 'tickets', id: null, project: 'board:abc' }, 'other tabs keep their address');
  const projects = [{ id: 'board:abc', slug: 'launch-review' }, { id: 'board:def', slug: 'garden-plan' }];
  assert.equal(findLocalProject(projects, 'launch-review')?.id, 'board:abc');
  assert.equal(findLocalProject(projects, 'board:def')?.slug, 'garden-plan');
  assert.equal(findLocalProject(projects, 'nope'), undefined);
  assert.equal(projectHomePath({ id: 'board:abc', slug: 'launch-review' }), '/projects/launch-review');
});

test('stale description: his text stays, the saved text and its revision come beside it', () => {
  assert.deepEqual(staleDescription('mine', { description: 'theirs', revision: 7 }), { kind: 'stale', mine: 'mine', theirs: 'theirs', revision: 7 });
});

test('private project: list chips read "Private project"; a public one shows its name', () => {
  assert.deepEqual(projectChip({ title: 'Launch review', private: true }, workPageEn.projectHome.privateProject), { label: 'Private project', private: true });
  assert.deepEqual(projectChip({ title: 'Launch review', private: false }, 'Private project'), { label: 'Launch review', private: false });
  assert.equal(workPageFr.projectHome.privateProject, 'Projet privé');
});

test('file rows keep a short folder hint without changing the copied path', () => {
  // Join the home path at run time: the public export rewrites literal home paths in fixtures.
  const home = ['', 'Users', 'sam'].join('/');
  assert.deepEqual(fileParts(`${home}/Documents/Launch review/launch-checklist.pdf`), { name: 'launch-checklist.pdf', folder: '…/Documents/Launch review' });
  assert.deepEqual(fileParts(`${['', 'home', 'sam'].join('/')}/plan.png`), { name: 'plan.png', folder: '~' });
  assert.deepEqual(fileParts('/srv/data/plan.png'), { name: 'plan.png', folder: '/srv/data' });
  assert.deepEqual(fileParts('/plan.png'), { name: 'plan.png', folder: '/' });
  const deep = `/srv/archive/${'long-folder-'.repeat(20)}/drafts/checklist.pdf`;
  assert.ok(fileParts(deep).folder.length <= 56);
  assert.equal(fileParts(deep).name, 'checklist.pdf');
  assert.equal(fileParts('/srv/archive/launch/drafts/plan.pdf').folder, '…/launch/drafts');
});

test('"Link a page": title words match, linked pages say so and come last, hits are marked', () => {
  const pages = [
    { id: 'a', title: 'Release notes draft', at: '2026-11-12T08:00:00Z' },
    { id: 'b', title: 'Meeting notes, 5 November', at: '2026-11-05T08:00:00Z' },
    { id: 'c', title: 'Tester feedback summary', at: '2026-11-12T09:00:00Z' },
    { id: 'd', title: 'Notes on testing', at: '2026-11-11T08:00:00Z' },
  ];
  const found = linkCandidates(pages, 'notes', new Set(['d']));
  assert.deepEqual(found.map(p => [p.id, p.linked]), [['a', false], ['b', false], ['d', true]]);
  assert.deepEqual(found[0].parts, [{ text: 'Release ', hit: false }, { text: 'notes', hit: true }, { text: ' draft', hit: false }]);
  assert.equal(linkCandidates(pages, '', new Set()).length, 4);
});

test('Overview card of a local project: the total and the columns count both stores', () => {
  const todos = [
    ...Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, kind: 'todo', state: 'todo' }) as BoardRequest),
    { id: 'd1', kind: 'todo', state: 'done' } as BoardRequest, { id: 'd2', kind: 'todo', state: 'done' } as BoardRequest,
  ];
  // Local task columns: Backlog, To do, In progress, To validate, Done.
  const card = overviewColumns({ localColumns: [0, 1, 0, 0, 0], todos, counts: { tasks: 10, open: 8, dueToday: 3, late: 1, pages: 2, files: 2 } });
  assert.deepEqual(card, { total: 10, columns: [0, 8, 0, 0, 2] });
  assert.equal(workPageEn.projectHome.tasksTotal(10), '10 tasks');
  assert.equal(workPageEn.projectHome.tasksTotal(1), '1 task');
});

test('French has every project-home wording', () => {
  assert.deepEqual(Object.keys(workPageFr.projectHome).sort(), Object.keys(workPageEn.projectHome).sort());
  assert.equal(workPageFr.home, 'Accueil');
});
