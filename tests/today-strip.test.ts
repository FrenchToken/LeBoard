import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { agentLane, stripTarget, stripTodos } from '../src/lib/todayStrip';
import { agentWorkToday } from '../server/today';
import { WorkStore } from '../server/work-store';
import { todayRequests, type BoardRequest } from '../shared/work-board';
import type { Ticket } from '../shared/contracts';
import type { WorkActor } from '../shared/work';

// Synthetic rows only. 18:00 in Paris on 15 November 2026 (UTC+1).
const NOW = '2026-11-15T17:00:00.000Z', DAY = '2026-11-15', ZONE = 'Europe/Paris';
const row = (id: string, due: string | null, over: Partial<BoardRequest> = {}): BoardRequest => ({
  id, kind: 'todo', title: `Synthetic ${id}`, due, doneAt: null, state: 'todo', domain: 'Work', thread: null, ticket: null,
  owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: '2026-11-01T08:00:00.000Z', ...over,
});

test('a due time on today’s local date is on the strip at that minute, even late in the evening', () => {
  const board = todayRequests([
    row('evening', '2026-11-15T23:59:00+01:00'),
    row('morning', '2026-11-15T09:30:00+01:00'),
    row('date-only', '2026-11-15'),
    row('yesterday', '2026-11-14'),
    row('tomorrow', '2026-11-16T08:00:00+01:00'),
  ], NOW);
  const { timed, anytime } = stripTodos(board, DAY, NOW, ZONE);
  assert.deepEqual(timed.map(item => [item.row.id, item.minute, item.late]), [['morning', 570, true], ['evening', 1439, false]]);
  assert.deepEqual(anytime.map(item => item.id), ['date-only'], 'a date alone is "Anytime today"; late days and tomorrow stay off');
});

test('a timed to-do done today keeps its place, ticked; a done date-only to-do leaves Anytime', () => {
  const board = todayRequests([
    row('done-timed', '2026-11-15T11:00:00+01:00', { state: 'done', doneAt: '2026-11-15T10:50:00.000Z' }),
    row('done-date', '2026-11-15', { state: 'done', doneAt: '2026-11-15T10:00:00.000Z' }),
    row('open-date', '2026-11-15', { state: 'in-progress' }),
  ], NOW);
  const { timed, anytime } = stripTodos(board, DAY, NOW, ZONE);
  assert.deepEqual(timed.map(item => [item.row.id, item.minute, item.done, item.late]), [['done-timed', 660, true, false]]);
  assert.deepEqual(anytime.map(item => item.id), ['open-date']);
  assert.deepEqual(stripTodos(undefined, DAY, NOW, ZONE), { timed: [], anytime: [] });
});

test('a strip item opens its ticket, task, card or note; a plain to-do opens in place', () => {
  const paths = { tickets: (id: string) => `/tickets/${id}`, notes: (id: string) => `/notes/${id}`, inbox: (id: string) => `/inbox/${id}` };
  assert.equal(stripTarget(row('todo:1', null), paths), null);
  assert.equal(stripTarget(row('local:7', null, { taskStatus: 'To do' }), paths), '/tickets/local:7');
  assert.equal(stripTarget(row('todo:2', null, { ticket: { id: 'issue:4', number: 4, title: 'Synthetic', url: null, slot: 1 } }), paths), '/tickets/issue:4');
  assert.equal(stripTarget(row('card:q1', null, { kind: 'agent' }), paths), '/inbox/q1');
  assert.equal(stripTarget(row('todo:3', null, { noteLine: { noteId: 'n1', line: 2, text: '- [ ] x' } }), paths), '/notes/n1');
});

const ticket = (number: number): Ticket => ({ id: `issue:${number}`, title: `Synthetic ticket ${number}`, number, externalId: null, body: '',
  status: 'To do', source: 'github', repository: 'example/board', url: null, labels: [], assignees: [], updatedAt: NOW, threadIds: [], issueState: 'open' });

test('the agent lane reads declared working periods from assignment revisions, clipped to today and now', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const clock = { now: '2026-11-14T22:00:00.000Z' };
  const work = new WorkStore(db, () => clock.now);
  const actor = (session: string): WorkActor => ({ kind: 'agent', sessionId: session, ref: 'Synthetic' });
  const one = `claude:${randomUUID()}`, two = `claude:${randomUUID()}`, three = `claude:${randomUUID()}`;
  // Started yesterday at 23:00 Paris, still working: clipped at 00:00 local; blocked 10:00–11:00; ended at 12:00.
  let a = work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: 'issue:1' }, actor(one), ticket(1)).assignment;
  clock.now = '2026-11-15T09:00:00.000Z';
  a = work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: a.revision, state: 'blocked', reason: 'Synthetic wait' }, actor(one)).assignment;
  clock.now = '2026-11-15T10:00:00.000Z';
  a = work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: a.revision, state: 'working' }, actor(one)).assignment;
  clock.now = '2026-11-15T11:00:00.000Z';
  work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: a.id, expectedRevision: a.revision }, actor(one));
  // A second agent on the same ticket 10:30–11:30 merges into one period with the first.
  clock.now = '2026-11-15T09:30:00.000Z';
  const b = work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: 'issue:1' }, actor(two), ticket(1)).assignment;
  clock.now = '2026-11-15T10:30:00.000Z';
  work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: b.id, expectedRevision: b.revision }, actor(two));
  // A third agent, still active from 16:00, observed idle since 16:45.
  clock.now = '2026-11-15T15:00:00.000Z';
  const c = work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: 'issue:2' }, actor(three), ticket(2)).assignment;
  const from = '2026-11-14T23:00:00.000Z';
  const result = agentWorkToday(work.eventsSince(from), [{ assignmentId: c.id, sessionId: three, state: 'idle', since: '2026-11-15T15:45:00.000Z', observedAt: NOW, evidence: null, alertId: null }],
    from, NOW, id => id === 'issue:2');
  assert.deepEqual(result, [
    { ticketId: 'issue:1', title: 'Synthetic ticket 1', number: 1, private: false, periods: [
      { from: '2026-11-14T23:00:00.000Z', to: '2026-11-15T09:00:00.000Z' }, { from: '2026-11-15T09:30:00.000Z', to: '2026-11-15T11:00:00.000Z' }] },
    { ticketId: 'issue:2', title: 'Synthetic ticket 2', number: 2, private: true, periods: [{ from: '2026-11-15T15:00:00.000Z', to: '2026-11-15T15:45:00.000Z' }] },
  ]);
  const lane = agentLane(result, DAY, ZONE);
  assert.deepEqual(lane.segments.map(s => [s.ticketId, s.start, s.end]), [['issue:1', 0, 600], ['issue:1', 630, 720], ['issue:2', 960, 1005]]);
  assert.equal(lane.totalMs, (600 + 90 + 45) * 60_000);
  assert.deepEqual(agentWorkToday([], [], from, NOW), []);
});
