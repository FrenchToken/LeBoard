import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { GithubSource } from '../server/github';
import { BoardTicketStatus } from '../server/board-ticket-status';
import { GithubProjectSync } from '../server/github-project-sync';
import { applySetup, describeSetup, planSetup, readSetup } from '../server/github-project-setup';
import { FakeGithub } from './fake-github';

async function fixture(withProject = true) {
  const dir = await mkdtemp(join(tmpdir(), 'board-gh-project-'));
  const gh = new FakeGithub();
  const project = withProject ? gh.project() : null;
  const runtime = { home: dir, dataDir: dir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, ...(project ? { project: project.number } : {}) } } };
  const source = new GithubSource(runtime, gh.run);
  const db = new DatabaseSync(':memory:');
  const board = new BoardTicketStatus(db);
  const sync = new GithubProjectSync(db, () => gh.run, () => project ? { owner: gh.owner, number: project.number } : null, () => board.rows(), id => board.forgetLocal(id));
  const read = async () => { const data = await source.get(true); return data; };
  const pass = async () => sync.pass(await read());
  /** The Board move path of the service: Board row, project write, then close or reopen. */
  const move = async (number: number, to: string) => {
    const data = await read();
    const ticket = board.decorate(data.tickets).find(t => t.number === number)!;
    const member = ticket.projects?.find(p => p.projectId === project?.id);
    const { result, followUp } = board.move(data.tickets, ticket.id, { to, expectedFrom: member?.status ?? ticket.boardStatus!, requestId: `${number}-${to}-${Math.random()}`, ...(member ? { projectId: member.projectId } : {}) },
      (id, status, from, projectId) => source.move(id, status, from, projectId), id => data.projects?.find(p => p.id === id)?.statuses ?? null,
      (t, projectId, from, next) => sync.afterBoardMove(t, projectId, from, next));
    await followUp;
    return result;
  };
  const lane = async (number: number) => {
    const t = board.decorate((await read()).tickets).find(x => x.number === number)!;
    return t.projects?.find(p => p.projectId === project?.id)?.status ?? t.boardStatus;
  };
  return { gh, project, source, db, board, sync, pass, move, lane, read, close: async () => { db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); } };
}

test('a sync pass adds new GitHub issues to the work project in their Board lane', async () => {
  const f = await fixture();
  try {
    const open = f.gh.issue(1), closed = f.gh.issue(2, 'closed'), moved = f.gh.issue(3);
    // Issue 3 was moved on the Board before it joined any project.
    const before = await f.read();
    f.board.move(before.tickets, `github:${moved.nodeId}`, { to: 'In progress', expectedFrom: 'Backlog', requestId: 'r1' }, async () => { throw Error('unused'); }, () => null);
    const result = await f.pass();
    assert.equal(result.added, 3);
    assert.equal(f.gh.status(f.project!, open), 'Backlog');
    assert.equal(f.gh.status(f.project!, closed), 'Done');
    assert.equal(f.gh.status(f.project!, moved), 'In progress');
    assert.equal(open.state, 'open'); assert.equal(closed.state, 'closed');
    // The next pass sees members, drops the outside-project row and writes nothing.
    const writes = f.gh.writes().length;
    const again = await f.pass();
    assert.equal(again.added + again.statuses + again.closed + again.reopened, 0);
    assert.equal(f.gh.writes().length, writes);
    assert.equal(f.board.rows().length, 0);
    // A new issue created on GitHub joins on the next pass, in Backlog.
    const fresh = f.gh.issue(4);
    assert.equal((await f.pass()).added, 1);
    assert.equal(f.gh.status(f.project!, fresh), 'Backlog');
  } finally { await f.close(); }
});

test('a Board move writes the project status; Done closes the issue and leaving Done reopens it', async () => {
  const f = await fixture();
  try {
    const issue = f.gh.issue(1);
    await f.pass();
    assert.equal((await f.move(1, 'In progress')).outcome, 'confirmed');
    assert.equal(f.gh.status(f.project!, issue), 'In progress');
    assert.equal(issue.state, 'open');
    await f.move(1, 'Done');
    assert.equal(f.gh.status(f.project!, issue), 'Done');
    assert.equal(issue.state, 'closed');
    assert.ok(f.gh.writes().some(w => w.label === 'issue 1 closed'));
    await f.pass();
    await f.move(1, 'To validate');
    assert.equal(f.gh.status(f.project!, issue), 'To validate');
    assert.equal(issue.state, 'open');
    // The pass that follows sees both sides changed together and leaves them.
    const writes = f.gh.writes().length;
    await f.pass(); await f.pass();
    assert.equal(f.gh.writes().length, writes);
    assert.equal(await f.lane(1), 'To validate');
  } finally { await f.close(); }
});

test('GitHub closing an issue moves it to Done; reopening moves it to Backlog', async () => {
  const f = await fixture();
  try {
    const issue = f.gh.issue(1);
    await f.pass();
    await f.move(1, 'In progress');
    await f.pass();
    issue.state = 'closed';
    assert.equal((await f.pass()).statuses, 1);
    assert.equal(f.gh.status(f.project!, issue), 'Done');
    assert.equal(await f.lane(1), 'Done');
    issue.state = 'open';
    await f.pass();
    assert.equal(f.gh.status(f.project!, issue), 'Backlog');
    assert.equal(await f.lane(1), 'Backlog');
    assert.equal(issue.state, 'open');
  } finally { await f.close(); }
});

test('a status changed on GitHub wins on the next read, and Done on GitHub closes the issue', async () => {
  const f = await fixture();
  try {
    const issue = f.gh.issue(1);
    await f.pass();
    f.gh.setStatusOnGithub(f.project!, issue, 'To do');
    assert.equal(await f.lane(1), 'To do');
    await f.pass();
    f.gh.setStatusOnGithub(f.project!, issue, 'Done');
    assert.equal((await f.pass()).closed, 1);
    assert.equal(issue.state, 'closed');
    f.gh.setStatusOnGithub(f.project!, issue, 'In progress');
    assert.equal((await f.pass()).reopened, 1);
    assert.equal(issue.state, 'open');
    assert.equal(await f.lane(1), 'In progress');
  } finally { await f.close(); }
});

test('a failed GitHub write keeps the Board move with a quiet note and does not close the issue', async () => {
  const f = await fixture();
  try {
    const issue = f.gh.issue(1);
    await f.pass();
    f.gh.failWrites = true;
    const result = await f.move(1, 'Done');
    assert.equal(result.outcome, 'confirmed');
    assert.equal(issue.state, 'open');
    assert.equal(f.gh.status(f.project!, issue), 'Backlog');
    const ticket = f.board.decorate((await f.read()).tickets).find(t => t.number === 1)!;
    const member = ticket.projects!.find(p => p.projectId === f.project!.id)!;
    assert.equal(member.status, 'Done');
    assert.equal(member.sync?.state, 'failed');
    // The pass leaves an item whose Board move has not reached GitHub.
    f.gh.failWrites = false;
    const writes = f.gh.writes().length;
    await f.pass();
    assert.equal(f.gh.writes().length, writes);
    assert.equal(issue.state, 'open');
  } finally { await f.close(); }
});

test('an issue outside every project: Board Done closes it, and nothing syncs without a configured project', async () => {
  const f = await fixture(false);
  try {
    const issue = f.gh.issue(1);
    assert.equal((await f.pass()).skipped, 'No work project is configured.');
    await f.move(1, 'Done');
    assert.equal(issue.state, 'closed');
    await f.move(1, 'In progress');
    assert.equal(issue.state, 'open');
    assert.equal(await f.lane(1), 'In progress');
  } finally { await f.close(); }
});

test('the setup plan reads with queries only, then apply creates and fills the project; a second plan is empty', async () => {
  const gh = new FakeGithub();
  gh.project('Unrelated');
  gh.issue(1); gh.issue(2, 'closed'); const moved = gh.issue(3);
  const rows = new Map([[`github:${moved.nodeId}\n`, 'To validate']]);
  const input = { owner: gh.owner, repositories: [gh.repository] };
  const state = await readSetup(gh.run, input);
  assert.equal(gh.writes().length, 0, 'The read sends no write');
  const steps = planSetup(state, rows, null);
  assert.deepEqual(steps.map(s => s.kind), ['create-project', 'set-options', 'link-repository', 'add-issue', 'add-issue', 'add-issue', 'config']);
  const text = describeSetup(state, steps);
  assert.match(text, /create private project "La Régie"/);
  assert.match(text, /add tester\/board#3 \(open\) -> To validate/);
  assert.match(text, /add issue -> Done: 1/);
  const number = await applySetup(gh.run, state, steps);
  const made = gh.projects.find(p => p.number === number)!;
  assert.equal(made.title, 'La Régie');
  assert.deepEqual(made.options.map(o => o.name), ['Backlog', 'To do', 'In progress', 'To validate', 'Done']);
  assert.deepEqual(made.repositories, [gh.repository]);
  assert.deepEqual(gh.issues.map(i => gh.status(made, i)), ['Backlog', 'Done', 'To validate']);
  const again = planSetup(await readSetup(gh.run, { ...input, projectNumber: number }), rows, number);
  assert.deepEqual(again, []);
});

test('service end to end: a GitHub read runs the sync pass, and a Board move to Done closes the issue', async () => {
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const root = await mkdtemp(join(tmpdir(), 'board-gh-service-'));
  const gh = new FakeGithub(); const project = gh.project(); const issue = gh.issue(7);
  const runtime = { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: project.number } } };
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService(runtime, store);
  (service.github as any).run = gh.run;
  try {
    assert.ok(service.github.afterRead, 'The service hooks the sync pass on each GitHub read');
    // The read starts the pass in the background; this call shares that running pass.
    await service.githubProjectSync.pass(await service.github.get(true));
    assert.equal(gh.status(project, issue), 'Backlog', 'The sync pass added the issue to the work project');
    const data = await service.github.get(true);
    const ticket = data.tickets.find(t => t.number === 7)!;
    const result = await service.boardMoveTicket(ticket.id, { to: 'Done', expectedFrom: 'Backlog', requestId: randomUUID(), projectId: project.id });
    assert.equal(result.outcome, 'confirmed');
    await Promise.all([...service.boardSyncs]);
    assert.equal(gh.status(project, issue), 'Done');
    assert.equal(issue.state, 'closed');
  } finally {
    // Each GitHub read starts a sync pass in the background; wait until none is left before the folder goes (it wrote into it after the test).
    for (let i = 0; i < 50 && (service.githubProjectSync as any).running; i++) await (service.githubProjectSync as any).running.catch(() => undefined);
    await Promise.all([...service.boardSyncs]);
    // Every read also persists its cache to the folder in the background (`diskWrite`); wait for it.
    await (service.github as any).inflight?.catch(() => undefined);
    await (service.github as any).diskWrite?.catch(() => undefined);
    service.calendar.stop(); await service.companion.shutdown(); await service.coordination.shutdown(); store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('#364 Close as not planned: the reason reaches GitHub; Undo reopens; a plain Close is completed; a retried close keeps the reason', async () => {
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const root = await mkdtemp(join(tmpdir(), 'board-gh-not-planned-'));
  const gh = new FakeGithub(); const project = gh.project(); const issue = gh.issue(8); const other = gh.issue(9);
  const runtime = { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: project.number } } };
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService(runtime, store);
  (service.github as any).run = gh.run;
  const moveTo = async (number: number, to: string, closeReason?: 'completed' | 'not_planned') => {
    const data = await service.github.get(true);
    const ticket = data.tickets.find(t => t.number === number)!;
    const from = ticket.projects!.find(p => p.projectId === project.id)!.status;
    const result = await service.boardMoveTicket(ticket.id, { to, expectedFrom: from, requestId: randomUUID(), projectId: project.id, ...(closeReason ? { closeReason } : {}) });
    await Promise.all([...service.boardSyncs]);
    return result;
  };
  try {
    await service.githubProjectSync.pass(await service.github.get(true));
    assert.equal((await moveTo(8, 'Done', 'not_planned')).outcome, 'confirmed');
    assert.equal(gh.status(project, issue), 'Done');
    assert.deepEqual([issue.state, issue.stateReason], ['closed', 'not_planned'], 'closed as not planned on GitHub');
    // Undo: the move back out of Done reopens the issue and forgets the reason.
    await service.githubProjectSync.pass(await service.github.get(true));
    assert.equal((await moveTo(8, 'Backlog')).outcome, 'confirmed');
    assert.equal(issue.state, 'open', 'Undo reopens the issue');
    assert.equal(service.githubProjectSync.closeReason(`github:${issue.nodeId}`), 'completed');
    // A plain Close afterwards is completed.
    await service.githubProjectSync.pass(await service.github.get(true));
    await moveTo(8, 'Done');
    assert.deepEqual([issue.state, issue.stateReason], ['closed', 'completed']);
    // The close write fails after the move: the next sync pass closes it, still as not planned.
    await service.githubProjectSync.pass(await service.github.get(true));
    const failing = gh.run;
    (service.github as any).run = async (command: string, args: string[]) => {
      if (args.some(a => a.startsWith('state='))) throw Error('GitHub write failed');
      return failing(command, args);
    };
    await moveTo(9, 'Done', 'not_planned');
    assert.equal(other.state, 'open', 'the close did not reach GitHub');
    (service.github as any).run = failing;
    const pass = await service.githubProjectSync.pass(await service.github.get(true));
    assert.equal(pass.closed, 1);
    assert.deepEqual([other.state, other.stateReason], ['closed', 'not_planned'], 'the retried close keeps the reason');
  } finally {
    service.calendar.stop(); await service.companion.shutdown(); await service.coordination.shutdown(); store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the route accepts a close reason only from the known two', async () => {
  const { BoardStore } = await import('../server/store');
  const { BoardService } = await import('../server/service');
  const { createApi } = await import('../server/app');
  const root = await mkdtemp(join(tmpdir(), 'board-gh-route-'));
  const runtime = { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [] } };
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService(runtime, store);
  try {
    const app = createApi(service);
    const post = (body: unknown) => app.request('/api/tickets/github%3AI_1/status', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local' }, body: JSON.stringify(body) });
    const bad = await post({ to: 'Done', expectedFrom: 'Backlog', requestId: randomUUID(), closeReason: 'duplicate' });
    assert.equal(bad.status, 400);
  } finally {
    service.calendar.stop(); await service.companion.shutdown(); await service.coordination.shutdown(); store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('agent automations resolve the lane by meaning on the La Régie project: start → In progress, delivery → To validate', async () => {
  const { WorkStore } = await import('../server/work-store');
  const { WorkStatusSync } = await import('../server/work-status');
  const { TicketSync } = await import('../server/work-ticket-sync');
  const { projectWork } = await import('../server/work-projection');
  const { demoSnapshot } = await import('../server/demo');
  const f = await fixture();
  try {
    const issue = f.gh.issue(1);
    await f.pass();
    const at = '2026-11-15T10:00:00.000Z';
    const work = new WorkStore(f.db, () => at);
    const actor = { kind: 'human' as const, sessionId: null, ref: 'Local Board action' };
    const observe = async () => {
      const data = await f.read();
      const snapshot = { ...demoSnapshot(), tickets: data.tickets, projects: data.projects, repositories: data.repositories,
        repositoryCoverage: data.repositoryCoverage, stale: false, sessions: [], inputRequests: [], threads: [] };
      return { snapshot, work: projectWork(snapshot, work.list(), [], at) };
    };
    const move = (id: string, input: { to: string; expectedFrom: string; projectId: string }) => f.source.move(id, input.to, input.expectedFrom, input.projectId);
    const ticket = (await f.read()).tickets.find(t => t.number === 1)!;
    // An agent starts and declares it is working: the ticket moves to the project's "in progress" lane.
    let a = work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, sessionId: `codex:${randomUUID()}`, ticket: ticket.id }, actor, ticket).assignment;
    a = work.mutate({ action: 'declare', requestId: randomUUID(), assignmentId: a.id, expectedRevision: a.revision, state: 'working' }, actor).assignment;
    const status = new WorkStatusSync(f.db, observe, move, id => { try { return work.get(id); } catch { return null; } }, () => at);
    await status.sync();
    assert.equal(f.gh.status(f.project!, issue), 'In progress');
    assert.equal(status.list()[0].to, 'In progress');
    // The agent delivers: the ticket moves to the project's "to validate" lane.
    work.mutate({ action: 'deliver', requestId: randomUUID(), assignmentId: a.id, expectedRevision: work.get(a.id).revision, summary: 'Done.', prs: ['https://github.com/tester/board/pull/9'] }, actor);
    const writes = { statusComment: async () => 1, prComment: async () => 2, prState: async () => ({ state: 'open' as const, mergedAt: null, base: 'main' }), findStatusComment: async () => null };
    const tickets = new TicketSync(f.db, observe, id => work.deliveries(id), move, writes, () => at, { owner: f.gh.owner, number: f.project!.number });
    await tickets.sync();
    assert.equal(f.gh.status(f.project!, issue), 'To validate');
    assert.equal(issue.state, 'open');
  } finally { await f.close(); }
});

test('lanes resolve by meaning: one Status per lane, never a guess', async () => {
  const { laneStatus, inLanes } = await import('../server/work-lanes');
  const lanes = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
  assert.equal(laneStatus(lanes, 'active'), 'In progress');
  assert.equal(laneStatus(lanes, 'review'), 'To validate');
  assert.equal(laneStatus(['Backlog', 'Todo', 'En cours', 'À valider', 'Terminé'], 'review'), 'À valider');
  assert.equal(laneStatus(['In progress', 'Doing'], 'active'), null, 'Two statuses with one meaning: no automatic move');
  assert.equal(inLanes('To do', ['backlog', 'todo']), true);
  assert.equal(inLanes('Sans statut', ['backlog']), false);
});
