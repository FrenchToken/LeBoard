import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { BoardTicketStatus } from '../server/board-ticket-status';
import { laneMove, workEntries } from '../src/lib/workPage';
import type { Ticket, TicketMove, WorkspaceSnapshot } from '../shared/contracts';

const issue = (n: number, projects: Ticket['projects'] = []): Ticket => ({
  id: `github:I_${n}`, externalId: `I_${n}`, number: n, title: `Sample ${n}`, body: '', status: 'Ouvert', source: 'github',
  repository: 'example/sample', url: null, labels: [], assignees: [], updatedAt: null, threadIds: [], issueState: 'open', projects,
  movable: false, moveReason: 'Choisis un projet pour déplacer ce ticket dans ses statuts.',
});
const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
const request = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('#218: an issue outside every GitHub project moves on the Board, with no GitHub write', async () => {
  const board = new BoardTicketStatus(new DatabaseSync(':memory:'));
  const tickets = [issue(77)];
  const decorated = board.decorate(tickets)[0];
  assert.equal(decorated.boardStatus, 'Backlog');
  assert.equal(decorated.movable, true);
  const snapshot = { tickets: [decorated], projects: [], repositoryCoverage: { complete: true, projectsComplete: true, total: 1, warning: null } } as unknown as WorkspaceSnapshot;
  const [entry] = workEntries(snapshot);
  assert.equal(entry.status, 'Backlog');
  assert.deepEqual(laneMove(entry, 'todo'), { target: 'To do', reason: null });
  let writes = 0;
  const { result, followUp } = board.move(tickets, tickets[0].id, { to: 'To do', expectedFrom: 'Backlog', requestId: request(1) },
    async () => { writes++; throw Error('not expected'); }, () => statuses);
  await followUp;
  assert.equal(result.outcome, 'confirmed');
  assert.equal(result.ticket?.boardStatus, 'To do');
  assert.equal(writes, 0);
  assert.equal(board.decorate(tickets)[0].boardStatus, 'To do');
  const stale = board.move(tickets, tickets[0].id, { to: 'Done', expectedFrom: 'Backlog', requestId: request(2) }, async () => { throw Error(); }, () => statuses);
  assert.equal(stale.result.outcome, 'conflict-before-write');
  assert.equal(board.move(tickets, tickets[0].id, { to: 'Nowhere', expectedFrom: 'To do', requestId: request(3) }, async () => { throw Error(); }, () => statuses).result.outcome, 'failed');
});

test('#218: a GitHub project write follows the Board move; a failure keeps the move with a quiet note', async () => {
  const board = new BoardTicketStatus(new DatabaseSync(':memory:'));
  const tickets = [issue(301, [{ projectId: 'p', itemId: 'i', status: 'Backlog' }])];
  let release!: (move: TicketMove) => void;
  const write = new Promise<TicketMove>(done => { release = done; });
  const { result, followUp } = board.move(tickets, tickets[0].id, { to: 'In progress', expectedFrom: 'Backlog', requestId: request(4), projectId: 'p' },
    () => write, () => statuses);
  // Confirmed before GitHub answers.
  assert.equal(result.outcome, 'confirmed');
  assert.equal(result.ticket?.projects?.[0].status, 'In progress');
  assert.equal(result.ticket?.projects?.[0].sync?.state, 'pending');
  release({ outcome: 'failed', ticket: null, observedStatus: 'Backlog', writtenAt: null, readAt: null, message: 'Refused.' });
  await followUp;
  const failed = board.decorate(tickets)[0].projects![0];
  assert.equal(failed.status, 'In progress');
  assert.deepEqual([failed.sync?.state, failed.sync?.message], ['failed', 'Refused.']);
  // Someone moves it on GitHub later: GitHub wins and the Board row is ignored.
  const moved = [issue(301, [{ projectId: 'p', itemId: 'i', status: 'Done' }])];
  assert.equal(board.decorate(moved)[0].projects![0].status, 'Done');
  assert.equal(board.decorate(moved)[0].projects![0].sync, undefined);
});

test('#218: a confirmed GitHub project write clears the Board row', async () => {
  const board = new BoardTicketStatus(new DatabaseSync(':memory:'));
  const tickets = [issue(302, [{ projectId: 'p', itemId: 'i', status: 'Backlog' }])];
  const { followUp } = board.move(tickets, tickets[0].id, { to: 'To do', expectedFrom: 'Backlog', requestId: request(5), projectId: 'p' },
    async () => ({ outcome: 'confirmed', ticket: null, observedStatus: 'To do', writtenAt: null, readAt: null, message: '' }), () => statuses);
  await followUp;
  assert.deepEqual(board.rows(), []);
});
