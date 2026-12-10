import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { UiEvents } from '../server/ui-events';
import { observerOf } from '../server/app';
import { sectionOf } from '../shared/ui-usage';

test('views, reading time and clicks add up per section; Owner and simulated users stay apart', () => {
  const store = new UiEvents(new DatabaseSync(':memory:'), () => new Date('2026-10-31T20:00:00Z'));
  const at = '2026-10-31T19:00:00.000Z';
  store.add({ events: [
    { kind: 'view', route: '/artifacts/master-board-ten-fixes', at },
    { kind: 'dwell', route: '/artifacts/master-board-ten-fixes', ms: 95_000, at },
    { kind: 'click', route: '/artifacts/master-board-ten-fixes', target: 'Notes on this page › Reply', at },
    { kind: 'view', route: '/inbox?tab=owe', at },
    { kind: 'dwell', route: '/inbox', ms: 5_000, at },
  ] }, 'owner');
  store.add({ events: [{ kind: 'view', route: '/tickets', at }] }, 'tester');
  const mine = store.report(7, 'owner');
  assert.deepEqual(mine.sections.map(s => [s.section, s.views, s.ms, s.clicks]), [['artifacts', 1, 95_000, 1], ['inbox', 1, 5_000, 0]]);
  assert.deepEqual(mine.pages.map(p => [p.route, p.ms]), [['/artifacts/master-board-ten-fixes', 95_000]]);
  assert.ok(mine.unused.includes('tickets'), 'the tester view is not counted as Owner using Tickets');
  assert.equal(store.report(7, 'tester').sections[0].section, 'tickets');
  assert.throws(() => store.add({ events: [{ kind: 'type', route: '/x', at }] }, 'owner'), 'only view, click and dwell are recorded');
});

test('sections come from the first path segment; the observer cookie is exact', () => {
  assert.equal(sectionOf('/'), 'today');
  assert.equal(sectionOf('/artifacts/abc/2?x=1'), 'artifacts');
  assert.equal(observerOf('theme=dark; mb_observer=1'), true);
  assert.equal(observerOf('mb_observer=10'), false);
  assert.equal(observerOf(undefined), false);
});
