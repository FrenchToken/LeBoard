import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { titleLabel, WorkBoardStore } from '../server/work-board';
import { NotesStore } from '../server/notes';
import { WorkStore } from '../server/work-store';
import { ConfigSchema } from '../server/config';
import { publicBoardSettings } from '../server/board-display-settings';
import { DEFAULT_TODO_LABELS } from '../shared/board-settings';
import { groupHomeTasks } from '../src/lib/projectHome';
import { todayRequests, todoDateGroup, type BoardRequest } from '../shared/work-board';
import type { Ticket } from '../shared/contracts';
import type { WorkActor, WorkSnapshot } from '../shared/work';
import type { ProjectHomeTask } from '../shared/work-projects';

/* #337: to-do labels, the backlog bucket, the recorder and Work › Asked. Generic labels and titles only. */
const NOW = '2026-11-17T10:00:00.000Z';
const LABELS = ['alpha', 'beta', 'école'];
const agent = `claude:${randomUUID()}`;
const recorder = { sessionId: agent, name: 'Sample agent' };
const ticket = (number: number, over: Partial<Ticket> = {}): Ticket => ({ id: `issue:${number}`, title: `Sample ticket ${number}`, number,
  externalId: null, body: '', status: 'To do', source: 'github', repository: 'example/board', url: `https://example.org/issues/${number}`, labels: [], assignees: [],
  updatedAt: NOW, threadIds: [], issueState: 'open', ...over });

function fixture(t: test.TestContext, labels: string[] = LABELS, db = new DatabaseSync(':memory:')) {
  t.after(() => { try { db.close(); } catch { /* closed */ } });
  const time = { now: NOW };
  const board = new WorkBoardStore(db, () => new Date(time.now), () => null, () => undefined, () => labels);
  const notes = new NotesStore(db, () => new Date(time.now), note => { board.syncNote(note); });
  const work = new WorkStore(db, () => time.now);
  const create = (over: Record<string, unknown> = {}, by: typeof recorder | null = null) =>
    board.write({ action: 'create', requestId: randomUUID(), title: 'Sample task', ...over }, notes, [], by);
  const update = (row: BoardRequest, over: Record<string, unknown>) =>
    board.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, ...over }, notes);
  return { db, time, board, notes, work, create, update };
}

test('#337 config: todoLabels are unique lower-case words (accents allowed); absent, the generic default', () => {
  assert.equal(ConfigSchema.safeParse({ todoLabels: ['alpha', 'école', 'x-1'] }).success, true);
  for (const bad of [['Alpha'], ['two words'], ['alpha', 'alpha'], [], ['[alpha]']])
    assert.equal(ConfigSchema.safeParse({ todoLabels: bad }).success, false, JSON.stringify(bad));
  assert.deepEqual(publicBoardSettings({ sessionRoots: [] }).todoLabels, [...DEFAULT_TODO_LABELS]);
  assert.deepEqual(publicBoardSettings(ConfigSchema.parse({ todoLabels: ['alpha', 'beta'] })).todoLabels, ['alpha', 'beta']);
});

test('#337 titleLabel: a leading [word] that is a label; any other word stays in the title', () => {
  assert.deepEqual(titleLabel('[alpha] Write the summary', LABELS), { label: 'alpha', title: 'Write the summary' });
  assert.deepEqual(titleLabel('[Beta]   Call back', LABELS), { label: 'beta', title: 'Call back' });
  assert.deepEqual(titleLabel('[école] Lire le chapitre', LABELS), { label: 'école', title: 'Lire le chapitre' });
  for (const title of ['[gamma] Unknown word', 'Write [alpha] later', '[alpha]', '[alpha]no space', 'Plain title']) assert.equal(titleLabel(title, LABELS), null, title);
});

test('#337 store: create keeps label, backlog and the recorder; an unknown label is refused; the page never sets the recorder', t => {
  const f = fixture(t);
  const row = f.create({ title: 'Plan the sample trip', label: 'beta', backlog: true }, recorder);
  assert.deepEqual([row.label, row.backlog, row.createdBy], ['beta', true, recorder]);
  assert.equal(f.board.all().find(r => r.id === row.id)!.createdBy?.name, 'Sample agent');
  assert.throws(() => f.create({ label: 'gamma' }), { code: 'WORK_BOARD_LABEL_UNKNOWN' });
  assert.equal(f.board.all().length, 1, 'a refused label writes nothing');
  // The browser path parses the same schema: it has no createdBy field.
  assert.throws(() => f.board.write({ action: 'create', requestId: randomUUID(), title: 'Forged', createdBy: recorder }, f.notes));
  // A leading [label] in his own title sets the label; an explicit label wins.
  const typed = f.create({ title: '[Alpha] Book the sample room' });
  assert.deepEqual([typed.title, typed.label], ['Book the sample room', 'alpha']);
  const explicit = f.create({ title: '[alpha] Keep this prefix', label: 'beta' });
  assert.deepEqual([explicit.title, explicit.label], ['[alpha] Keep this prefix', 'beta']);
});

test('#337 store: retag and move to backlog with the revision read; Undo puts both back; an agent row cannot be retagged', t => {
  const f = fixture(t);
  const row = f.create({ title: 'Sample review', due: '2026-11-17' });
  const tagged = f.update(row, { label: 'alpha' });
  assert.equal(tagged.label, 'alpha');
  assert.throws(() => f.update(row, { label: 'beta' }), { code: 'WORK_BOARD_STALE' });
  assert.throws(() => f.update(tagged, { label: 'gamma' }), { code: 'WORK_BOARD_LABEL_UNKNOWN' });
  const shelved = f.update(tagged, { backlog: true });
  assert.deepEqual([shelved.backlog, shelved.due], [true, '2026-11-17'], 'the due date is kept');
  const back = f.update(f.update(shelved, { backlog: false }), { label: null });
  assert.deepEqual([back.backlog, back.label], [false, null]);
  const agentRow = { ...row, id: 'card:sample', kind: 'agent' as const };
  assert.throws(() => f.board.write({ action: 'update', requestId: randomUUID(), id: agentRow.id, expectedRevision: agentRow.revision, label: 'alpha' }, f.notes, [agentRow]), { code: 'WORK_BOARD_OWNER' });
});

test('#337 backlog: an open backlog to-do leaves Today, Late and Anytime and every count; done is done', t => {
  const f = fixture(t);
  const late = f.create({ title: 'Late sample', due: '2026-11-10', backlog: true });
  const today = f.create({ title: 'Today sample', due: '2026-11-17', backlog: true });
  const someday = f.create({ title: 'Someday sample', backlog: true });
  const anytime = f.create({ title: 'Anytime sample' });
  for (const row of [late, today, someday]) assert.equal(todoDateGroup(row, NOW), 'backlog', row.title);
  assert.equal(todoDateGroup(anytime, NOW), 'anytime');
  assert.equal(todoDateGroup({ ...someday, state: 'done' }, NOW), 'done');
  const view = todayRequests(f.board.list(), NOW);
  assert.deepEqual([view.due.length, view.late.length, view.older.length], [0, 0, 0]);
  const snapshot = f.board.snapshot({ work: { sessions: [] } as unknown as WorkSnapshot, tickets: [], cards: [], assignments: [] });
  assert.deepEqual([snapshot.counts.late, snapshot.counts.yoursToday], [0, 0]);
  assert.ok(!snapshot.groups.find(g => g.name === 'Today')!.ids.length, 'not in the Today group');
  const task = (row: BoardRequest): ProjectHomeTask => ({ id: row.id, kind: 'todo', title: row.title, due: row.due, state: row.state, doneAt: null, owner: null, ...(row.backlog ? { backlog: true } : {}) });
  const groups = groupHomeTasks([late, today, someday, anytime].map(task), NOW);
  assert.deepEqual(groups.backlog.map(g => g.title), ['Late sample', 'Someday sample', 'Today sample']);
  assert.deepEqual([groups.late.length, groups.today.length, groups.anytime.length], [0, 0, 1]);
});

test('#337 migration: a leading [label] sets the label and leaves the title, once; unknown words and labelled rows stay', t => {
  const db = new DatabaseSync(':memory:');
  const first = fixture(t, [], db);
  const rows = ['[alpha] First sample', '[Beta] Second sample', '[gamma] Third sample', 'Fourth sample'].map(title => first.create({ title }));
  const labelled = first.create({ title: '[alpha] Already set' });
  db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?').run(JSON.stringify({ ...labelled, title: '[alpha] Already set', label: 'beta' }), labelled.id);
  assert.ok(first.board.all().every(row => !row.label || row.id === labelled.id), 'no label set while the set was empty');
  // The owner adds labels to his config; the next start runs the migration.
  const second = fixture(t, LABELS, db);
  const read = (id: string) => second.board.all().find(row => row.id === id)!;
  assert.deepEqual(rows.map(row => [read(row.id).title, read(row.id).label ?? null]),
    [['First sample', 'alpha'], ['Second sample', 'beta'], ['[gamma] Third sample', null], ['Fourth sample', null]]);
  assert.equal(read(rows[0].id).revision, rows[0].revision + 1, 'a migrated row has a new revision');
  assert.deepEqual([read(labelled.id).title, read(labelled.id).label], ['[alpha] Already set', 'beta'], 'a labelled row is never rewritten');
  const before = JSON.stringify(second.board.all());
  assert.equal(second.board.migrateLabels(), 0, 'idempotent');
  new WorkBoardStore(db, () => new Date(NOW), () => null, () => undefined, () => LABELS);
  assert.equal(JSON.stringify(second.board.all()), before);
});

test('#337 asked: recorded to-dos and tickets an agent started, newest first, with state, label and agent', t => {
  const f = fixture(t);
  const tickets = [ticket(41, { labels: ['Beta'] }), ticket(42), ticket(43)];
  const start = (number: number, at: string, sessionId: string, kind: WorkActor['kind'] = 'agent') => {
    f.time.now = at;
    const by: WorkActor = { kind, sessionId: kind === 'human' ? null : sessionId, ref: 'Synthetic start' };
    return f.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: `issue:${number}`, ...(kind === 'human' ? { sessionId } : {}) },
      by, tickets.find(tk => tk.number === number)!).assignment;
  };
  const second = `claude:${randomUUID()}`, third = `claude:${randomUUID()}`, fourth = `claude:${randomUUID()}`;
  f.time.now = '2026-11-17T08:00:00.000Z';
  const open = f.create({ title: 'Recorded sample', label: 'alpha', projectId: 'board:sample' }, recorder);
  f.time.now = '2026-11-17T08:30:00.000Z';
  const closed = f.create({ title: 'Closed sample' }, recorder);
  f.board.write({ action: 'close', requestId: randomUUID(), id: closed.id, expectedRevision: closed.revision, reason: null }, f.notes);
  const gone = f.create({ title: 'Deleted sample' }, recorder);
  f.board.write({ action: 'delete', requestId: randomUUID(), id: gone.id, expectedRevision: gone.revision }, f.notes);
  f.create({ title: 'His own capture' });
  const a41 = start(41, '2026-11-17T09:00:00.000Z', agent);
  const a42 = start(42, '2026-11-17T09:10:00.000Z', second);
  f.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: a42.id, expectedRevision: a42.revision, endReason: 'completed' }, { kind: 'agent', sessionId: second, ref: 'Synthetic end' }, tickets[1]);
  start(43, '2026-11-17T09:20:00.000Z', third, 'human');
  start(41, '2026-11-17T09:30:00.000Z', fourth);
  const sources = { work: { sessions: [{ sessionId: agent, name: 'Sample worker' }, { sessionId: second, name: 'Second worker' }] } as unknown as WorkSnapshot, tickets, cards: [], assignments: f.work.list() };
  const rows = f.board.asked(sources);
  assert.deepEqual(rows.map(row => [row.title, row.kind, row.state, row.label, row.agent?.name]), [
    ['Sample ticket 42', 'ticket', 'done', null, 'Second worker'],
    ['Sample ticket 41', 'ticket', 'in-progress', 'beta', 'Sample worker'],
    ['Closed sample', 'todo', 'closed', null, 'Sample agent'],
    ['Recorded sample', 'todo', 'open', 'alpha', 'Sample agent'],
  ]);
  assert.equal(rows[1].askedAt, a41.createdAt, 'the first start is the date asked');
  assert.deepEqual([rows[3].projectId, rows[3].revision, rows[3].id], ['board:sample', open.revision, open.id]);
  const hidden = f.board.asked({ ...sources, privateSessions: new Set([agent]) });
  assert.ok(hidden.every(row => row.agent?.id !== agent), 'a private session hides its rows');
  assert.deepEqual(hidden.map(row => row.title), ['Sample ticket 41', 'Sample ticket 42'], 'its to-dos go; the ticket shows its other agent');
  assert.equal(f.board.asked({ ...sources, privateTickets: new Set(['issue:41']) }).some(row => row.id === 'issue:41'), false);
});
