import test from 'node:test';
import assert from 'node:assert/strict';
import { courseHref, daysLeft, labelRoom, placeLabels, resourceHref, ticketStages, timeline, trainHref, trainRows, usedInFor } from '../src/lib/planPage';
import { splitLink } from '../src/components/ProjectAddBar';
import type { PlanMilestone } from '../shared/project-plan';

/* #275: the pure parts of the six sections and the add bar. */

const m = (id: string, date: string | null, extra: Partial<PlanMilestone> = {}): PlanMilestone => ({ id, date, text: id, state: 'planned', ...extra });

test('timeline: today first, dated points by date and apart, an undated "then" at the end after a dashed stretch', () => {
  const { points, dashedFrom } = timeline([m('then', null), m('gap', '2026-11-27'), m('run', '2026-11-20', { goal: true })], '2026-11-16');
  assert.deepEqual(points.map(p => p.id), ['today', 'run', 'gap', 'then']);
  assert.equal(points[0].left, 0);
  assert.ok(points[0].today);
  assert.ok(points[1].goal);
  assert.equal(dashedFrom, 70);
  assert.equal(points[2].left, 70, 'the last dated point ends the solid rail');
  assert.equal(points[3].left, 100);
  for (let i = 1; i < points.length; i++) assert.ok(points[i].left - points[i - 1].left >= 15, `points ${i - 1} and ${i} are apart`);
});

test('timeline: a week of five days spreads over the rail; a past day is marked; today on a milestone adds no extra point', () => {
  const week = ['16', '17', '18', '19', '20'].map(day => m(day, `2026-11-${day}`));
  const { points, dashedFrom } = timeline(week, '2026-11-17');
  assert.equal(dashedFrom, null);
  assert.deepEqual(points.map(p => p.id), ['16', '17', '18', '19', '20']);
  assert.equal(points[0].left, 0);
  assert.equal(Math.round(points[4].left), 100);
  assert.ok(points[0].past && points[1].today && !points[2].past);
});

test('#450 timeline: today is always on the rail, at its date: between two milestones, or last when all are past', () => {
  const between = timeline([m('a', '2026-11-10', { state: 'done' }), m('b', '2026-11-30'), m('then', null)], '2026-11-18');
  assert.deepEqual(between.points.map(p => p.id), ['a', 'today', 'b', 'then']);
  const [a, now, b] = between.points;
  assert.ok(now.today && !now.text && a.done && a.past && !b.done);
  assert.ok(a.left < now.left && now.left < b.left, 'today sits between its neighbours');
  assert.ok(Math.abs(now.left - (8 / 20) * 70) < 1, 'and on its date (8 of 20 days on the 70 % solid stretch)');
  const after = timeline([m('a', '2026-11-01', { state: 'done' }), m('b', '2026-11-08', { state: 'done' })], '2026-11-18');
  assert.deepEqual(after.points.map(p => p.id), ['a', 'b', 'today']);
  assert.equal(Math.round(after.points[2].left), 100, 'past every milestone, today ends the rail');
  const empty = timeline([], '2026-11-18');
  assert.deepEqual(empty.points.map(p => [p.id, p.left]), [['today', 0]], 'no milestone: today alone');
});

test('#450 ticket stages: a due with a time is its Paris day; a done row sits on the day it was done; no date is "then"', () => {
  const stages = ticketStages([
    { id: 'a', title: 'Timed due', state: 'todo', doneAt: null, due: '2026-11-20T18:00:00+01:00' },
    { id: 'b', title: 'Late evening UTC', state: 'todo', doneAt: null, due: '2026-11-20T23:30:00Z' },
    { id: 'c', title: 'Done', state: 'done', doneAt: '2026-11-18T09:00:00Z', due: '2026-11-25' },
    { id: 'd', title: 'Undated', state: 'todo', doneAt: null, due: null },
  ] as never);
  assert.deepEqual(stages.map(stage => [stage.id, stage.date, stage.state]), [['a', '2026-11-20', 'planned'], ['b', '2026-11-21', 'planned'], ['c', '2026-11-18', 'done'], ['d', null, 'planned']]);
  assert.doesNotThrow(() => timeline(stages, '2026-11-18'), 'the timeline takes them');
});

test('trains: one row per part of the project; each target opens Learn, Topics, a Board course or the course site', () => {
  const rows = trainRows([
    { via: 'Rubric grading', kind: 'skill', ref: 'core:evals', label: 'Evals' },
    { via: 'Rubric grading', kind: 'course', ref: 'https://web.stanford.edu/class/cs277/', label: 'CS 277' },
    { via: 'LoRA', kind: 'skill', ref: 'post-training:fine-tuning', label: 'Fine-tuning' },
  ]);
  assert.deepEqual(rows.map(row => [row.via, row.targets.map(t => t.label)]), [['Rubric grading', ['Evals', 'CS 277']], ['LoRA', ['Fine-tuning']]]);
  assert.deepEqual(trainHref({ kind: 'skill', ref: 'core:evals' }), { href: '/apprendre/progres/core%3Aevals', external: false });
  assert.deepEqual(trainHref({ kind: 'concept', ref: 'rubric' }), { href: '/apprendre/savoir/rubric', external: false });
  assert.deepEqual(trainHref({ kind: 'course', ref: 'cs336-language-modeling' }), { href: '/cours/cs336-language-modeling', external: false });
  assert.equal(trainHref({ kind: 'course', ref: 'https://cs224r.stanford.edu/' }).external, true);
  assert.equal(courseHref({ ref: null }), null);
  assert.equal(resourceHref({ kind: 'file', ref: '/tmp/regie-home/x/plan.md' }), null, 'a local file has no link: it is copied');
  assert.deepEqual(resourceHref({ kind: 'page', ref: 'three-mornings' }), { href: '/artifacts/three-mornings', external: false });
  assert.deepEqual(usedInFor([{ kind: 'skill', ref: 'core:evals', label: 'Evals', projects: [{ id: 'board:a', slug: 'a', title: 'A', private: false }] }], 'skill', 'core:evals').map(p => p.slug), ['a']);
  assert.deepEqual(usedInFor([], 'course', 'x'), []);
});

test('due words: days left from today; add bar: a link and its name', () => {
  assert.equal(daysLeft('2026-11-20', '2026-11-16'), 4);
  assert.equal(daysLeft('2026-11-15', '2026-11-16'), -1);
  assert.deepEqual(splitLink('Quokka model card https://example.org/models/quokka'), { url: 'https://example.org/models/quokka', title: 'Quokka model card' });
  assert.deepEqual(splitLink('https://example.org/'), { url: 'https://example.org/', title: '' });
  assert.equal(splitLink('no address here'), null);
});

test('placeLabels (#349): close points never share a lane; far points stay on one row; labels stay inside the rail', () => {
  const overlap = (a: { left: number; w: number }, b: { left: number; w: number }) => a.left < b.left + b.w && b.left < a.left + a.w;
  // Far apart: one row, each label centred on its point; the first and last ones held inside the rail.
  const far = placeLabels([{ x: 0, w: 120 }, { x: 300, w: 120 }, { x: 600, w: 120 }], 600);
  assert.deepEqual(far.map(l => l.lane), [0, 0, 0]);
  assert.deepEqual(far.map(l => l.align), ['start', 'center', 'end']);
  assert.deepEqual(far.map(l => l.left), [0, 240, 480]);
  // Two points 40 px apart (13 and 15 Dec): the second goes to a second row.
  const items = [{ x: 0, w: 60 }, { x: 160, w: 150 }, { x: 320, w: 150 }, { x: 480, w: 150 }, { x: 520, w: 150 }, { x: 640, w: 60 }];
  const placed = placeLabels(items, 640);
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++)
    if (placed[i].lane === placed[j].lane) assert.ok(!overlap({ left: placed[i].left, w: items[i].w }, { left: placed[j].left, w: items[j].w }), `labels ${i} and ${j} overlap`);
  assert.notEqual(placed[3].lane, placed[4].lane, 'the two close points use two rows');
  for (const [i, label] of placed.entries()) assert.ok(label.left >= 0 && label.left + items[i].w <= 640, `label ${i} inside the rail`);
  // A leader line never runs through a label of a lane above it.
  for (const [i, label] of placed.entries()) for (const [j, other] of placed.entries())
    if (other.lane < label.lane) assert.ok(items[i].x <= other.left - 4 || items[i].x >= other.left + items[j].w + 4, `the line of ${i} crosses label ${j}`);
  // Many points on a narrow rail: still no overlap in any lane.
  const many = Array.from({ length: 9 }, (_, i) => ({ x: i * 40, w: 110 }));
  const dense = placeLabels(many, 320);
  for (let i = 0; i < dense.length; i++) for (let j = i + 1; j < dense.length; j++)
    if (dense[i].lane === dense[j].lane) assert.ok(!overlap({ left: dense[i].left, w: 110 }, { left: dense[j].left, w: 110 }), `dense ${i} and ${j}`);
});

test('labelRoom (#349): a label gets the room between its neighbours, held between 110 and 170 px', () => {
  assert.deepEqual(labelRoom([0, 300, 600], 600), [143, 170, 143]);
  assert.deepEqual(labelRoom([0, 124, 266, 421, 576, 700], 700), [110, 119, 135, 141, 126, 110]);
});
