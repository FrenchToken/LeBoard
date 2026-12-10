import test from 'node:test';
import assert from 'node:assert/strict';
import { blockFor, linkedItemId, rowTime } from '../src/lib/todayRowTime';
import type { CalendarEvent } from '../shared/calendar';
import type { LeftItem } from '../shared/today-left';
import type { BoardRequest } from '../shared/work-board';

// #478: synthetic data only.
const DAY = '2026-11-19';
const event = (id: string, start: string, link: string | null, over: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, calendarId: 'c', source: 'board', title: `Block ${id}`, start, end: null,
  allDay: false, due: null, type: 'pro', state: 'planned', sourceState: null, provenance: { sourceId: 's', label: 'Board', observedAt: start, conversationId: null, messageId: null, commandId: null },
  link, revision: '1', editableBy: [], editableFields: [], reminders: [], externalLink: null, ...over } as CalendarEvent);
const todo = (id: string, due: string | null): LeftItem => ({ kind: 'todo', id, rank: 2, private: false, project: null,
  row: { id, kind: 'todo', title: `To-do ${id}`, due, doneAt: null, state: 'todo', domain: 'work', thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: '2026-11-10T08:00:00Z' } as BoardRequest });
const nowRow = (taskId: string | null): LeftItem => ({ kind: 'now', id: 'now:a', rank: 3, owner: 'a', goalDue: null, private: false, project: { id: 'a', slug: 'a', title: 'A', private: false },
  now: { text: 'Write the rubric', who: 'You', minutes: 30, taskId, sharedWith: null, taskState: null } });

test('#478: a Board link names a Work item by its path or its ?item= key; anything else names none', () => {
  assert.equal(linkedItemId('/work/item/todo%3A1'), 'todo:1');
  assert.equal(linkedItemId('/work/item/todo-row%3Atodo%3A1'), 'todo:1');
  assert.equal(linkedItemId('/tickets?item=todo-row:todo:1'), 'todo:1');
  assert.equal(linkedItemId('http://127.0.0.1:47831/work/item/todo%3A1'), 'todo:1');
  assert.equal(linkedItemId('https://example.com/work/item/todo%3A1'), null, 'another site');
  assert.equal(linkedItemId('/artifacts/page-1'), null);
  assert.equal(linkedItemId(null), null);
  assert.equal(linkedItemId('/work/item/%E0%A4%A'), null, 'a broken escape');
});

test('#478: a row shows the time of a block linked to it, else its own due time today, else nothing', () => {
  const events = [
    event('b2', '2026-11-19T20:00:00+01:00', '/work/item/todo%3A2'),
    event('b2-early', '2026-11-19T18:30:00+01:00', '/work/item/todo%3A2'),
    event('look-alike', '2026-11-19T09:00:00+01:00', null, { title: 'To-do todo:3' }),
    event('other-day', '2026-11-20T09:00:00+01:00', '/work/item/todo%3A4'),
    event('all-day', DAY, '/work/item/todo%3A5', { allDay: true }),
    event('dropped', '2026-11-19T11:00:00+01:00', '/work/item/todo%3A6', { state: 'dropped' }),
    event('step', '2026-11-19T19:35:00+01:00', '/work/item/todo%3Astep'),
  ];
  assert.deepEqual(rowTime(todo('todo:1', '2026-11-19T16:30:00+01:00'), events, DAY), { at: '2026-11-19T16:30:00+01:00', from: 'due', eventId: null });
  assert.equal(rowTime(todo('todo:1b', '2026-11-20T16:30:00+01:00'), events, DAY), null, 'a time on another day is not today\'s time');
  assert.deepEqual(rowTime(todo('todo:2', DAY), events, DAY), { at: '2026-11-19T18:30:00+01:00', from: 'block', eventId: 'b2-early' }, 'the first linked block');
  assert.equal(rowTime(todo('todo:3', null), events, DAY), null, 'a block whose title resembles the row is not linked');
  assert.equal(rowTime(todo('todo:4', null), events, DAY), null, 'a block of another day');
  assert.equal(rowTime(todo('todo:5', null), events, DAY), null, 'an all-day block has no time');
  assert.equal(rowTime(todo('todo:6', null), events, DAY), null, 'a dropped block');
  assert.deepEqual(rowTime(nowRow('todo:step'), events, DAY), { at: '2026-11-19T19:35:00+01:00', from: 'block', eventId: 'step' }, 'a NOW through its step\'s to-do');
  assert.equal(rowTime(nowRow(null), events, DAY), null, 'a NOW with no to-do yet has no link');
  assert.equal(blockFor(null, events, DAY), null);
  // #477 point 5: a to-do due at 09:30 whose block moved to 20:00 follows the block.
  assert.deepEqual(rowTime(todo('todo:2', '2026-11-19T09:30:00+01:00'), events, DAY), { at: '2026-11-19T18:30:00+01:00', from: 'block', eventId: 'b2-early' }, 'the block wins over the old due time');
});
