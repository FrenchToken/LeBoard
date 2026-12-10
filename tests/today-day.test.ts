import test from 'node:test';
import assert from 'node:assert/strict';
import { blockDetail, dayModel, rowMinutes, sameTitle } from '../src/lib/todayDay';
import { readNotToday, writeNotToday } from '../src/lib/notToday';
import type { CalendarEvent } from '../shared/calendar';
import type { LeftItem } from '../shared/today-left';
import type { BoardRequest } from '../shared/work-board';
import './private-patterns';

// #478 part 2 and #477: synthetic data only. The day is 19 Nov 2026 in Paris (UTC+1); now is 15:06.
const DAY = '2026-11-19';
const NOW = '2026-11-19T15:06:00+01:00';
const at = (time: string) => `${DAY}T${time}:00+01:00`;
const event = (id: string, start: string, end: string | null, over: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, calendarId: 'c', source: 'board', title: `Block ${id}`, start, end,
  allDay: false, due: null, type: 'pro', state: 'planned', sourceState: null, provenance: { sourceId: 's', label: 'Board', observedAt: start, conversationId: null, messageId: null, commandId: null },
  link: null, revision: '1', editableBy: [], editableFields: [], reminders: [], externalLink: null, ...over } as CalendarEvent);
const todo = (id: string, due: string | null, over: Partial<BoardRequest> = {}, rank = 2): LeftItem => ({ kind: 'todo', id, rank, private: false, project: null,
  row: { id, kind: 'todo', title: `To-do ${id}`, due, doneAt: null, state: 'todo', domain: 'work', thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: '2026-11-10T08:00:00Z', ...over } as BoardRequest });
const nowItem = (owner: string, taskId: string | null, text = 'Write the rubric'): LeftItem => ({ kind: 'now', id: `now:${owner}`, rank: 3, owner, goalDue: null, private: false,
  project: { id: owner, slug: owner, title: owner, private: false }, now: { text, who: 'You', minutes: 40, taskId, sharedWith: null, taskState: null } as never });
const keys = (rows: { key: string }[]) => rows.map(row => row.key);

test('#478: titles match without accents, case, punctuation or a written time; a short word never matches a long title', () => {
  assert.ok(sameTitle('Synthetic review block (30 min)', 'synthetic Review block'));
  assert.ok(sameTitle('Écrire la règle', 'ecrire la regle'));
  assert.ok(sameTitle('Projet Vibe', 'Projet Vibe, jour 1'), 'one holds the other');
  assert.ok(!sameTitle('Call', 'Call the synthetic caterer'), 'under 6 characters, only an equal title matches');
  assert.ok(!sameTitle('Synthetic review', 'Synthetic standup'));
});

test('#478: one list in time order; a block and the to-do or NOW it serves are one row; a past block alone is under Earlier', () => {
  const events = [
    event('swim', at('08:00'), at('09:00')),
    event('workshop', at('14:35'), at('15:50')),
    event('catering', at('17:45'), at('18:05'), { link: '/work/item/todo%3Acatering' }),
    event('rubric', at('19:35'), at('20:15'), { link: '/work/item/todo%3Astep' }),
    event('routine', at('03:00'), at('03:30'), { source: 'routine' }),
    event('allday', DAY, null, { allDay: true, title: 'Synthetic holiday' }),
  ];
  const model = dayModel({
    items: [todo('todo:catering', DAY), todo('todo:standup', at('16:30')), nowItem('evals', 'todo:step'), todo('todo:untimed', DAY)],
    events, day: DAY, now: NOW,
  });
  assert.deepEqual(keys(model.timed), ['swim', 'workshop', 'todo:standup', 'todo:catering', 'now:evals']);
  assert.deepEqual(model.timed.map(row => row.earlier), [true, false, false, false, false], 'only a past block alone folds; the block across now stays');
  const catering = model.timed.find(row => row.key === 'todo:catering')!;
  assert.equal(catering.event?.id, 'catering');
  assert.equal(catering.from, 'block');
  assert.equal(rowMinutes(catering), 20);
  assert.equal(model.timed.find(row => row.key === 'now:evals')!.event?.id, 'rubric', 'a NOW and its step\'s block: one row');
  assert.deepEqual(keys(model.untimed), ['allday', 'todo:untimed'], 'an all-day block first, then untimed to-dos');
  assert.ok(!model.timed.some(row => row.event?.source === 'routine'), 'a routine is no row');
});

test('#477 point 4: the Coach item and its calendar copy at the same minute with a matching title are one row, with the notes of either', () => {
  const coach = event('coach:review', at('18:45'), at('19:15'), { source: 'coach', title: 'Synthetic review block (30 min)', detail: 'Read two drafts.\nOÙ : /work' });
  const copy = event('ek:review', at('18:45'), at('19:15'), { source: 'eventkit', title: 'Synthetic review block' });
  const other = event('ek:other', at('18:45'), at('19:00'), { source: 'eventkit', title: 'Synthetic standup' });
  const model = dayModel({ items: [], events: [coach, copy, other], day: DAY, now: NOW });
  assert.equal(model.timed.length, 2, 'the copy merges; a different title at the same minute stays');
  const review = model.timed.find(row => row.twins.length)!;
  assert.equal(review.event?.id, 'ek:review', 'the calendar copy leads');
  assert.deepEqual(blockDetail(review), { detail: 'Read two drafts.\nOÙ : /work', link: null });
  // A to-do due at the block's minute with a matching title joins it too.
  const joined = dayModel({ items: [todo('todo:review', at('18:45'), { title: 'Synthetic review block' })], events: [copy], day: DAY, now: NOW });
  assert.deepEqual(keys(joined.timed), ['todo:review']);
  assert.equal(joined.timed[0].event?.id, 'ek:review');
});

test('#477 point 5: a to-do whose block moved follows the block; a late timed to-do stays visible, marked late', () => {
  const model = dayModel({
    items: [todo('todo:invites', at('09:30')), todo('todo:late', at('12:15'))],
    events: [event('moved', at('19:35'), at('20:05'), { link: '/work/item/todo%3Ainvites' })], day: DAY, now: NOW,
  });
  const invites = model.timed.find(row => row.key === 'todo:invites')!;
  assert.equal(invites.at, at('19:35'));
  assert.equal(invites.late, false);
  const late = model.timed.find(row => row.key === 'todo:late')!;
  assert.equal(late.late, true);
  assert.equal(late.earlier, false, 'his open to-do never folds');
});

test('#478: a done to-do keeps its place, struck; one done today with no time stays under Today, no time', () => {
  const done = [todo('todo:badges', at('14:00'), { state: 'done', doneAt: at('14:10') }, 9), todo('todo:form', DAY, { state: 'done', doneAt: at('10:00') }, 9)];
  const model = dayModel({ items: [], done, events: [], day: DAY, now: NOW });
  assert.deepEqual(keys(model.timed), ['todo:badges']);
  assert.equal(model.timed[0].done, true);
  assert.equal(model.timed[0].earlier, false, 'a done row of his does not jump under Earlier');
  assert.deepEqual(keys(model.untimed), ['todo:form']);
});

test('#478: Later counts the other days and no date by day; Today lists none of them; no time keeps #449\'s order; late by 7 days or more folds', () => {
  const items = [todo('todo:tomorrow', '2026-11-20'), todo('todo:sat', '2026-11-21'), todo('todo:sat2', '2026-11-21T10:00:00+01:00'), todo('todo:none', null, {}, 5),
    todo('todo:late', '2026-11-18', {}, 0), todo('todo:old', '2026-11-05', {}, 6), todo('todo:started', null, { state: 'in-progress' }, 1), nowItem('evals', null)];
  const model = dayModel({ items, events: [], day: DAY, now: NOW });
  assert.deepEqual(model.later, { total: 4, groups: [{ day: '2026-11-20', count: 1 }, { day: '2026-11-21', count: 2 }, { day: null, count: 1 }] });
  assert.deepEqual(keys(model.untimed), ['todo:late', 'todo:started', 'now:evals', 'todo:old'], '#449\'s importance order');
  assert.deepEqual(model.untimed.filter(row => row.older).map(row => row.key), ['todo:old']);
});

test('#477 point 3: « Not today » keys hide a row and its block for that day only; Later still counts a moved to-do', () => {
  const events = [event('catering', at('17:45'), at('18:05'), { link: '/work/item/todo%3Acatering' }), event('lunch', at('12:00'), at('13:00'))];
  const model = dayModel({ items: [todo('todo:catering', DAY), nowItem('evals', null), todo('todo:later', '2026-11-22')], events, day: DAY, now: NOW,
    hidden: new Set(['todo:catering', 'catering', 'now:evals', 'todo:later']) });
  assert.deepEqual(keys(model.timed), ['lunch']);
  assert.deepEqual(keys(model.untimed), []);
  assert.equal(model.later.total, 1, 'a to-do moved to another day counts in Later');
  const moved = dayModel({ items: [todo('todo:catering', '2026-11-20')], events, day: DAY, now: NOW, hidden: new Set(['todo:catering', 'catering']) });
  assert.deepEqual(moved.later, { total: 1, groups: [{ day: '2026-11-20', count: 1 }] }, 'moved to tomorrow while its block is today: in Later');
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
  writeNotToday(storage, DAY, new Set(['now:evals', 'catering']));
  assert.deepEqual([...readNotToday(storage, DAY)], ['now:evals', 'catering']);
  assert.deepEqual([...readNotToday(storage, '2026-11-20')], [], 'the next day forgets it');
  assert.deepEqual([...readNotToday({ getItem: () => { throw Error('blocked'); }, setItem: () => undefined }, DAY)], [], 'blocked storage reads as empty');
});

test('#478 part 2: an observer of /api/today gets a private block with its time and no title, notes, link or source words', async () => {
  const { observerTodayEvent } = await import('../server/observer-titles');
  const hidden = observerTodayEvent(event('ek:1', at('21:00'), at('21:30'), { source: 'eventkit', title: "Synthetic zephyr prep call", detail: 'OÙ : /work', link: '/work/item/todo%3A1' }));
  assert.equal(hidden.title, '[Private content]');
  assert.equal(hidden.link, null);
  assert.equal(hidden.detail, undefined);
  assert.equal(hidden.start, at('21:00'));
  assert.ok(!JSON.stringify(hidden).includes("zephyr"));
  const notes = observerTodayEvent(event('coach:2', at('10:00'), null, { source: 'coach', title: 'Synthetic review', detail: "Bring the synthetic zephyr." }));
  assert.equal(notes.title, '[Private content]', 'private notes mask the title too');
  const plain = observerTodayEvent(event('ek:3', at('10:00'), null, { source: 'eventkit', title: 'Synthetic review', detail: 'Two drafts.', link: '/work' }));
  assert.deepEqual([plain.title, plain.link, plain.detail], ['Synthetic review', null, undefined], 'a neutral block keeps its title; notes and a Mac link never reach an observer');
});
