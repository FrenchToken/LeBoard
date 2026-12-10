import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { parseWorkCapture, moveTarget, laneMove, workIsIdle, UNREAD_PROJECT_STATUS, boardItems, todoColumn, todoMove } from '../src/lib/workPage';
import { requestInArea } from '../src/lib/workAreas';
import type { AreaId } from '../shared/work-areas';
import type { BoardRequest } from '../shared/work-board';
import { workColumn } from '../shared/work-projects';
import { boardEntries } from '../src/lib/ticketBoard';
import type { Ticket, TicketProject } from '../shared/contracts';

test('local projects, task membership, dates and visibility survive a database restart without changing legacy tasks', () => {
  const directory = mkdtempSync(join(tmpdir(), 'work-project-test-')),
    path = join(directory, 'board.sqlite');
  let store = new BoardStore(path);
  try {
    const legacy = store.createTask('Legacy sample');
    const project = store.workProjects.create('Sample garden');
    const task = store.createTask('Call the sample nursery', '', { localProjectId: project.id, due: '2026-11-08' });
    assert.equal(task.status, 'To do');
    assert.equal(task.revision, 1);
    store.workProjects.visibility(project.id, true);
    store.workProjects.visibility('github:sample', true);
    store.close();
    store = new BoardStore(path);
    assert.deepEqual(store.workProjects.snapshot().projects, [project]);
    assert.deepEqual(store.workProjects.snapshot().hiddenIds, [project.id, 'github:sample']);
    assert.equal(store.tasks().find((t) => t.id === legacy.id)!.status, 'Backlog');
    assert.equal(store.tasks().find((t) => t.id === legacy.id)!.due, undefined);
    assert.equal(store.tasks().find((t) => t.id === task.id)!.due, '2026-11-08');
    assert.equal(store.compareStatus(task.id, 'To do', 'In progress'), true);
    assert.equal(store.compareStatus(task.id, 'To do', 'Done'), false);
    assert.equal(store.tasks().find((t) => t.id === task.id)!.revision, 2);
    store.workProjects.visibility(project.id, false);
    assert.deepEqual(store.workProjects.snapshot().hiddenIds, ['github:sample']);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('capture resolves dates in the Board time zone and leaves unknown owners unchanged', () => {
  const now = '2026-11-08T23:30:00-05:00';
  assert.deepEqual(parseWorkCapture('Read the sample tomorrow at 09:30', now), {
    title: 'Read the sample',
    due: '2026-11-10T08:30:00.000Z',
    owner: null,
    invalid: false,
  });
  assert.equal(parseWorkCapture('Read the sample demain', now).due, '2026-11-10');
  assert.equal(parseWorkCapture('Read the sample next week', now).due, '2026-11-16');
  assert.equal(parseWorkCapture('Read the sample Monday', now).due, '2026-11-16');
  assert.equal(parseWorkCapture('Read the sample : unknown', now).title, 'Read the sample : unknown');
  assert.equal(parseWorkCapture('Read the sample 2026-03-29 at 02:30', now).invalid, true);
});

test('presentation columns preserve exact source labels and ambiguous moves require an explicit choice', () => {
  const ticket: Ticket = {
    id: 'github:sample',
    number: 1,
    title: 'Sample',
    body: '',
    status: 'OPEN',
    source: 'github',
    externalId: null,
    url: null,
    repository: 'example/sample',
    labels: [],
    assignees: [],
    updatedAt: null,
    threadIds: [],
    projects: [{ projectId: 'sample', itemId: 'item', status: 'En cours' }],
  };
  const project: TicketProject = {
    id: 'sample',
    title: 'Sample',
    number: 1,
    url: '',
    statuses: ['Backlog', 'À faire', 'En cours', 'À valider', 'Terminé'],
    available: true,
  };
  const [entry] = boardEntries([ticket], [project]);
  assert.equal(workColumn(entry.status), 'active');
  assert.equal(moveTarget(entry, 'todo'), 'À faire');
  assert.deepEqual(laneMove(entry, 'todo'), { target: 'À faire', reason: null });
  assert.equal(laneMove({ ...entry, project: { ...project, statuses: ['In progress'] } }, 'todo').reason, 'missingStatus');
  assert.equal(laneMove({ ...entry, project: { ...project, statuses: ['To do', 'Ready'] } }, 'todo').reason, 'ambiguousStatus');
  assert.equal(laneMove({ ...entry, ticket: { ...entry.ticket, movable: false } }, 'done').reason, 'unavailable');
  assert.equal(laneMove(boardEntries([{ ...ticket, projects: [] }], [project])[0], 'todo').reason, 'noProject');
  assert.equal(laneMove({ ...boardEntries([{ ...ticket, projects: [] }], [project])[0], status: UNREAD_PROJECT_STATUS }, 'todo').reason, 'unavailable');
  assert.equal(moveTarget({ ...entry, project: { ...project, statuses: ['To do', 'Ready'] } }, 'todo'), null);
  assert.equal(moveTarget({ ...entry, ticket: { ...entry.ticket, movable: false } }, 'done'), null);
  assert.equal(workColumn('Awaiting sample'), 'other:Awaiting sample');
  assert.equal(moveTarget(boardEntries([{ ...ticket, projects: [] }], [project])[0], 'todo'), null);
});

test('local to-do edits keep a durable receipt and reject stale revisions', () => {
  const store = new BoardStore(':memory:');
  try {
    const task = store.createTask('Sample reminder', '', { due: '2026-11-08' });
    const input = {
      action: 'update' as const,
      requestId: crypto.randomUUID(),
      id: task.id,
      expectedRevision: 1,
      state: 'done' as const,
    };
    const saved = store.writeTaskRequest(input);
    assert.ok('row' in saved);
    assert.equal(saved.row.revision, 2);
    assert.deepEqual(store.writeTaskRequest(input), saved);
    assert.deepEqual(store.writeTaskRequest({ ...input, state: 'todo' }), { error: 'WORK_BOARD_REQUEST_CONFLICT' });
    assert.deepEqual(store.writeTaskRequest({ ...input, requestId: crypto.randomUUID() }), {
      error: 'WORK_BOARD_STALE',
    });
    assert.equal(store.tasks()[0].revision, 2);
  } finally {
    store.close();
  }
});

test('a local task due today joins the existing Today request projection', async () => {
  const { WorkBoardStore } = await import('../server/work-board');
  const { demoSnapshot } = await import('../server/demo');
  const { projectWork } = await import('../server/work-projection');
  const store = new BoardStore(':memory:');
  try {
    const task = store.createTask('Read the sample plan', '', { due: '2026-11-08' });
    const snapshot = { ...demoSnapshot(), tickets: [task] };
    const board = new WorkBoardStore(store.db, () => new Date('2026-11-08T12:00:00Z'));
    const result = board.snapshot({
      tickets: [task],
      work: projectWork(snapshot, [], [], '2026-11-08T12:00:00Z'),
      cards: [],
      assignments: [],
    });
    assert.equal(result.counts.yoursToday, 1);
    assert.deepEqual(result.groups.find((g) => g.name === 'Today')!.ids, [task.id]);
  } finally {
    store.close();
  }
});

test('Undo restores the exact local workflow status behind a request state', () => {
  const store = new BoardStore(':memory:');
  try {
    for (const status of ['Backlog', 'To validate']) {
      const task = store.createTask('Sample workflow', '', { due: null });
      store.updateTask(task.id, { status });
      const before = store.tasks().find((t) => t.id === task.id)!;
      const saved = store.writeTaskRequest({
        action: 'update',
        requestId: crypto.randomUUID(),
        id: task.id,
        expectedRevision: before.revision!,
        state: 'done',
      });
      assert.ok('row' in saved);
      const restored = store.writeTaskRequest({
        action: 'update',
        requestId: crypto.randomUUID(),
        id: task.id,
        expectedRevision: saved.row.revision,
        state: status === 'Backlog' ? 'todo' : 'in-progress',
        taskStatus: status,
      });
      assert.ok('row' in restored);
      assert.equal(restored.row.taskStatus, status);
      assert.equal(store.tasks().find((t) => t.id === task.id)!.status, status);
    }
  } finally {
    store.close();
  }
});

test('idle marks use the last agent event, not the polling observation', async () => {
  const { boardFixture } = await import('./ticket-board-fixture');
  const fixture = boardFixture(),
    entry = boardEntries(fixture.tickets, fixture.projects).find((e) => e.ticket.id === fixture.b.id)!;
  const work = fixture.work.tickets.find((w) => w.ticket.id === entry.ticket.id)!;
  const now = Date.parse('2026-11-08T12:00:00Z');
  work.agents[0].status = 'idle';
  work.agents[0].assignment.updatedAt = new Date(now - 86401_000).toISOString();
  work.agents[0].lastObservationAt = new Date(now).toISOString();
  assert.equal(workIsIdle(entry, work, now), true);
  work.agents[0].status = 'working';
  assert.equal(workIsIdle(entry, work, now), false);
  work.agents[0].status = 'unknown';
  work.agents[0].assignment.updatedAt = new Date(now - 3600_000).toISOString();
  assert.equal(workIsIdle(entry, work, now), false);
});

test('an unread project membership stays unknown instead of becoming an unsorted backlog item', async () => {
  const { boardFixture } = await import('./ticket-board-fixture');
  const { workEntries, UNREAD_PROJECT_STATUS } = await import('../src/lib/workPage');
  const { snapshot, c } = boardFixture();
  snapshot.repositoryCoverage = { complete: true, projectsComplete: false, total: 1, warning: null };
  const entry = workEntries(snapshot).find((e) => e.ticket.id === c.id)!;
  assert.equal(entry.status, UNREAD_PROJECT_STATUS);
  assert.equal(moveTarget(entry, 'todo'), null);
});

test('the Work Board gives every counted to-do a tile: area Business with 7 to-dos and no status shows 7 tiles', () => {
  // The live shape of 15 Nov: own to-dos in local projects, no `status`, the area comes from the project.
  const sources = { saved: { 'board:client': 'business', 'board:legal': 'business', 'board:home': 'personal' } as Record<string, AreaId | null>, config: [] };
  const todo = (n: number, projectId: string | null, state: BoardRequest['state'] = 'todo'): BoardRequest => ({
    id: `todo:${n}`, kind: 'todo', title: `Sample to-do ${n}`, due: null, doneAt: null, state, domain: 'Personnel', area: projectId ? undefined : 'personal',
    thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: '2026-11-12T08:00:00Z', projectId,
  });
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => todo(i, 'board:client')),
    ...Array.from({ length: 2 }, (_, i) => todo(10 + i, 'board:legal')),
    ...Array.from({ length: 9 }, (_, i) => todo(20 + i, 'board:home')),
    todo(40, null), todo(41, null),
  ];
  const business = rows.filter((row) => requestInArea(row, 'business', sources));
  const chip = business.filter((row) => row.state !== 'done').length;
  assert.equal(chip, 7);
  const items = boardItems([], business);
  const open = items.filter((item) => item.column !== 'done');
  assert.equal(open.length, chip, 'the chip count and the open tiles agree');
  assert.ok(open.every((item) => item.kind === 'todo' && item.column === 'backlog'), 'a to-do without a status waits in Backlog');
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
  // The state picks the column, and a drop writes the matching state.
  assert.equal(todoColumn({ state: 'in-progress' }), 'active');
  assert.equal(todoColumn({ state: 'done' }), 'done');
  assert.deepEqual(todoMove(rows[0], 'active'), { state: 'in-progress', reason: null });
  assert.deepEqual(todoMove(rows[0], 'done'), { state: 'done', reason: null });
  assert.deepEqual(todoMove(rows[0], 'backlog'), { state: 'todo', reason: null });
  assert.deepEqual(todoMove(rows[0], 'review'), { state: null, reason: 'todoStep' });
});

// Work Board and List redesign (15 Nov 2026): filters, due marks, agent marks and the `?item=` hook.
test('Work filters: values of one key combine with or, keys combine with and, an empty key keeps everything', async () => {
  const { matchesFilters, toggleFilter, withoutFilter, filterCount } = await import('../src/lib/workPage');
  const facts = { project: 'p1', area: 'work', agents: ['Coach'], state: 'working' as const, source: 'local' as const, due: 'late' as const, threads: [] };
  assert.equal(matchesFilters(facts, {}), true);
  assert.equal(matchesFilters(facts, { agent: ['Board manager', 'Coach'] }), true);
  assert.equal(matchesFilters(facts, { agent: ['Coach'], source: ['github'] }), false);
  assert.equal(matchesFilters({ ...facts, agents: [] }, { agent: ['none'] }), true, 'No agent matches an item without one');
  assert.equal(matchesFilters(facts, { thread: ['none'] }), true, 'No thread matches an item without one');
  let filters = toggleFilter({}, 'agent', 'Coach');
  filters = toggleFilter(filters, 'due', 'late');
  assert.equal(filterCount(filters), 2);
  assert.deepEqual(toggleFilter(filters, 'agent', 'Coach'), { due: ['late'] }, 'the last value removes the key');
  assert.deepEqual(withoutFilter(filters, 'due'), { agent: ['Coach'] });
});

test('Work due marks: late, today, this week, later, none; a finished item is never late', async () => {
  const { dueMark } = await import('../src/lib/workPage');
  const now = new Date('2026-11-15T10:00:00Z');
  assert.equal(dueMark('2026-11-12', now), 'late');
  assert.equal(dueMark('2026-11-12', now, true), 'week');
  assert.equal(dueMark('2026-11-15', now), 'today');
  assert.equal(dueMark('2026-11-20', now), 'week');
  assert.equal(dueMark('2026-12-20', now), 'later');
  assert.equal(dueMark(null, now), 'none');
});

test('Work agent marks: an open question is "waiting", the last ended agent is "finished", unknown stays unknown', async () => {
  const { agentMark } = await import('../src/lib/workPage');
  const agent = (sessionId: string, status: string, updatedAt = '2026-11-15T10:00:00Z') =>
    ({ sessionId, status, parent: null, assignment: { updatedAt } }) as never;
  const work = (agents: unknown[], ended: unknown[] = [], open = false) =>
    ({ agents, endedAgents: ended, returned: [], requests: open ? [{ status: 'open' }] : [] }) as never;
  assert.equal(agentMark(undefined).mark, 'none');
  assert.equal(agentMark(work([agent('a', 'working')])).mark, 'working');
  assert.equal(agentMark(work([agent('a', 'working')], [], true)).mark, 'waiting');
  assert.equal(agentMark(work([agent('a', 'idle')])).mark, 'ready');
  assert.equal(agentMark(work([agent('a', 'unknown')])).mark, 'unknown');
  const finished = agentMark(work([], [agent('old', 'idle', '2026-11-10T10:00:00Z'), agent('new', 'idle', '2026-11-14T10:00:00Z')]));
  assert.equal(finished.mark, 'finished');
  assert.equal((finished.lead as { sessionId: string }).sessionId, 'new');
});

test('Work item hook: ?item=<key> is added, replaced and removed without touching other parameters', async () => {
  const { withItem, itemParam, quickAddStatus } = await import('../src/lib/workPage');
  const href = withItem('/tickets/local%3A1?vue=board&membership=p', 'todo-row:9');
  assert.equal(itemParam(href.slice(href.indexOf('?'))), 'todo-row:9');
  assert.match(href, /vue=board/);
  assert.equal(withItem(href, null), '/tickets/local%3A1?vue=board&membership=p');
  assert.equal(quickAddStatus('active'), 'In progress');
  assert.equal(quickAddStatus('done'), null);
});
