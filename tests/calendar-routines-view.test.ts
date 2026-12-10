import test from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, RoutineCalendarOutcome } from '../shared/calendar';
import { routineNightDay, routineNights } from '../src/lib/calendarRoutines';

const event = (id: string, start: string, outcome: RoutineCalendarOutcome = 'scheduled', end: string | null = null): CalendarEvent => ({
  id, calendarId: 'routine', source: 'routine', title: id, start, end, allDay: false, due: null, type: null, state: 'planned', sourceState: outcome,
  provenance: { sourceId: id, label: 'Synthetic routine', observedAt: start, conversationId: null, messageId: null, commandId: null },
  link: null, revision: 'synthetic', editableBy: [], editableFields: [], reminders: [], externalLink: null,
  routine: { routineId: id, name: id, scheduledAt: start, outcome, outputUrl: null, startedAt: null, finishedAt: null, cause: null },
});

test('Night groups retain run outcomes and each source record without changing the events', () => {
  const rows = [event('evening', '2026-11-07T22:00:00Z'), event('reader', '2026-11-08T02:00:00Z', 'failed', '2026-11-08T02:12:00Z'),
    event('next-evening', '2026-11-08T22:00:00Z')];
  const original = JSON.stringify(rows);
  const groups = routineNights(rows, 'Europe/Paris');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].day, '2026-11-07');
  assert.deepEqual(groups[0].events.map(row => row.id), ['evening', 'reader']);
  assert.equal(groups[0].events[1].routine!.outcome, 'failed');
  assert.equal(groups[0].end, '2026-11-08T02:12:00.000Z');
  assert.equal(JSON.stringify(rows), original);
});

test('Night boundaries use the Board time zone and calendar dates across DST and year changes', () => {
  assert.equal(routineNightDay('2026-11-08T10:59:00Z', 'Europe/Paris'), '2026-11-07');
  assert.equal(routineNightDay('2026-11-08T11:00:00Z', 'Europe/Paris'), '2026-11-08');
  assert.equal(routineNightDay('2027-01-01T02:00:00Z', 'Europe/Paris'), '2026-12-31');
  for (const at of ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) assert.equal(routineNightDay(at, 'Europe/Paris'), '2026-10-24');
  assert.equal(routineNightDay('2026-11-08T18:00:00Z', 'America/Los_Angeles'), '2026-11-07');
  assert.equal(routineNightDay('2026-11-08T18:00:00Z', 'Asia/Tokyo'), '2026-11-08');
});

test('Night grouping excludes ordinary events and gives an on-demand run a visible duration', () => {
  const ordinary: CalendarEvent = { ...event('call', '2026-11-08T09:00:00Z'), source: 'board', routine: undefined };
  assert.deepEqual(routineNights([ordinary]), []);
  const run = event('on-demand', '2026-11-08T02:00:00Z', 'unknown');
  assert.equal(routineNights([ordinary, run], 'Europe/Paris')[0].end, '2026-11-08T02:30:00.000Z');
});
