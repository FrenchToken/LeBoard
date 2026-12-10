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
import { WorkReconciler } from '../server/work-reconciler';
import { WorkBoardStore } from '../server/work-board';
import { projectWork } from '../server/work-projection';
import { WORK_STALE_ACTIVE_MS } from '../server/work-reconcile-rules';
import { FakeGithub } from './fake-github';
import { reconcileFixture } from './work-reconcile-fixture';
import type { Ticket, TicketMove } from '../shared/contracts';
import type { TicketPrFacts } from '../shared/work-reconcile';

async function ghSyncFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'board-gh-reconcile-'));
  const gh = new FakeGithub();
  const project = gh.project();
  const runtime = { home: dir, dataDir: dir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository, project: project.number } } };
  const source = new GithubSource(runtime, gh.run);
  const db = new DatabaseSync(':memory:');
  const board = new BoardTicketStatus(db);
  const sync = new GithubProjectSync(db, () => gh.run, () => ({ owner: gh.owner, number: project.number }), () => board.rows(), id => board.forgetLocal(id));
  const pass = async () => sync.pass(await source.get(true));
  return { gh, project, source, db, board, sync, pass, close: async () => { db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); } };
}

test('GithubProjectSync reconciles closed GitHub issues stuck in In progress on first sight, simultaneous change, or drifted seen-state', async () => {
  const f = await ghSyncFixture();
  try {
    // Case 1: Already closed on GitHub while stuck in In progress on first pass (!before)
    const firstSight = f.gh.issue(101, 'closed');
    f.gh.member(f.project, firstSight, 'In progress');
    // Case 2: Open in Backlog on pass 1, then BOTH moved to In progress AND closed on GitHub before pass 2
    const simultaneous = f.gh.issue(102, 'open');
    f.gh.member(f.project, simultaneous, 'Backlog');
    // Case 3: Previously drifted row already stored in github_project_seen as (closed, To validate)
    const drifted = f.gh.issue(103, 'closed');
    f.gh.member(f.project, drifted, 'To validate');
    f.db.prepare('INSERT INTO github_project_seen VALUES(?,?,?,?)').run(`github:${drifted.nodeId}`, 'closed', 'To validate', '2026-11-18T00:00:00.000Z');

    const pass1 = await f.pass();
    assert.equal(pass1.statuses, 2, 'firstSight and drifted reconcile to Done immediately');
    assert.equal(f.gh.status(f.project, firstSight), 'Done');
    assert.equal(f.gh.status(f.project, drifted), 'Done');
    assert.equal(f.gh.status(f.project, simultaneous), 'Backlog');

    // Now move simultaneous to In progress AND close it before the next sync pass
    f.gh.setStatusOnGithub(f.project, simultaneous, 'In progress');
    simultaneous.state = 'closed';
    const pass2 = await f.pass();
    assert.equal(pass2.statuses, 1);
    assert.equal(f.gh.status(f.project, simultaneous), 'Done');
  } finally {
    await f.close();
  }
});

test('WorkReconciler retires stale active assignments on closed GitHub issues and unblocks merge catch-up', async () => {
  const f = reconcileFixture();
  f.snapshot.inputSources = [];
  f.snapshot.projects = [{ id: 'PVT_one', title: 'La Régie', number: 4, url: 'https://github.com/users/example/projects/4', statuses: ['Backlog', 'To do', 'In progress', 'To validate', 'Done'], available: true }];
  f.ticket.projects![0].status = 'In progress';
  const writes: string[] = [];
  const a = f.start();
  assert.equal(f.work.get(a.id).lifecycle, 'active');

  // Ticket closes on GitHub while assignment was left active
  f.ticket.issueState = 'closed';
  const reconciler = new WorkReconciler(f.work, f.attention, {
    observe: async () => ({ snapshot: f.snapshot, work: projectWork({ ...f.snapshot, inputRequests: f.attention.list() }, f.work.list(), [], f.now()) }),
    prs: async () => f.facts(),
    move: async (_id, input, guard): Promise<TicketMove> => {
      if (!guard(f.ticket)) return { ticket: f.ticket, outcome: 'conflict-before-write', observedStatus: 'In progress', writtenAt: null, readAt: f.now(), message: 'Blocked' };
      writes.push(input.to);
      f.ticket.projects![0].status = input.to;
      return { ticket: f.ticket, outcome: 'confirmed', observedStatus: input.to, writtenAt: f.now(), readAt: f.now(), message: 'Confirmed' };
    },
    project: { owner: 'example', number: 4 },
    changed: () => {},
  }, f.now);

  try {
    await reconciler.sync();
    assert.equal(f.work.get(a.id).lifecycle, 'ended', 'closed GitHub issue retires zombie active assignment');
    assert.equal(f.work.get(a.id).endReason, 'completed');
    assert.deepEqual(writes, ['To validate'], 'retiring the zombie assignment unblocks merge catch-up');
  } finally {
    f.db.close();
  }
});

test('WorkReconciler demotes stale finished In progress tickets with 0 active agents to To do, while preserving tickets with open PRs', async () => {
  const f = reconcileFixture();
  f.snapshot.inputSources = [];
  f.snapshot.projects = [{ id: 'PVT_one', title: 'La Régie', number: 4, url: 'https://github.com/users/example/projects/4', statuses: ['Backlog', 'To do', 'In progress', 'To validate', 'Done'], available: true }];
  f.ticket.projects![0].status = 'In progress';
  f.ticket.issueState = 'open';
  const a = f.start();
  f.end(a, 'completed', []);

  let prFacts: TicketPrFacts = { complete: true, checkedAt: f.now(), prs: [{ url: 'https://github.com/example/repo/pull/99', state: 'open', mergedAt: null, closingEvidence: null }] };
  const writes: string[] = [];
  const reconciler = new WorkReconciler(f.work, f.attention, {
    observe: async () => ({ snapshot: f.snapshot, work: projectWork({ ...f.snapshot, inputRequests: f.attention.list() }, f.work.list(), [], f.now()) }),
    prs: async () => ({ ...prFacts, checkedAt: f.now() }),
    move: async (_id, input, guard): Promise<TicketMove> => {
      if (!guard(f.ticket)) return { ticket: f.ticket, outcome: 'conflict-before-write', observedStatus: 'In progress', writtenAt: null, readAt: f.now(), message: 'Blocked' };
      writes.push(input.to);
      f.ticket.projects![0].status = input.to;
      return { ticket: f.ticket, outcome: 'confirmed', observedStatus: input.to, writtenAt: f.now(), readAt: f.now(), message: 'Confirmed' };
    },
    project: { owner: 'example', number: 4 },
    changed: () => {},
  }, f.now);

  try {
    // Advance > 24h after assignment ended, but PR is still OPEN -> must NOT demote!
    f.advance(WORK_STALE_ACTIVE_MS + 60_000);
    await reconciler.sync();
    assert.deepEqual(writes, [], 'open PR keeps ticket in In progress');
    assert.equal(f.ticket.projects![0].status, 'In progress');

    // Now PR is closed (not open, not merged) -> demotes cleanly to To do!
    prFacts = { complete: true, checkedAt: f.now(), prs: [] };
    await reconciler.sync();
    assert.deepEqual(writes, ['To do']);
    assert.equal(f.ticket.projects![0].status, 'To do');
    assert.equal(reconciler.staleDemotions().length, 1);

    // If owner manually moves ticket back to In progress without a new ended run, reconciler does NOT fight them
    f.ticket.projects![0].status = 'In progress';
    await reconciler.sync();
    assert.deepEqual(writes, ['To do'], 'idempotent per lastEndedAt; manual move back is respected');
  } finally {
    f.db.close();
  }
});

test('WorkBoardStore marks closed GitHub tickets as done even if an assignment was left active', () => {
  const f = reconcileFixture();
  try {
    const board = new WorkBoardStore(f.db, () => new Date(f.now()));
    const sessionId = `claude:${randomUUID()}`;
    const a = f.work.mutate(
      { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, sessionId, ticket: f.ticket.id },
      { kind: 'agent', sessionId, ref: 'native' },
      f.ticket,
    ).assignment;
    // Closed on GitHub while assignment is still lifecycle='active'
    const closedTicket: Ticket = { ...f.ticket, issueState: 'closed', status: 'Fermé' };
    const work = projectWork({ ...f.snapshot, tickets: [closedTicket] }, [a], [], f.now());
    const snap = board.snapshot({ work, tickets: [closedTicket], cards: [], assignments: [a] });
    const row = snap.rows.find(r => r.id === `assignment:${a.id}`);
    assert.ok(row);
    assert.equal(row.state, 'done', 'closed GitHub ticket never shows as in-progress on /api/work-board');
    const asked = board.asked({ work, tickets: [closedTicket], cards: [], assignments: [a] });
    const askedRow = asked.find(r => r.id === closedTicket.id);
    assert.ok(askedRow);
    assert.equal(askedRow.state, 'done', 'closed GitHub ticket shows as done in Work -> Asked');
  } finally {
    f.db.close();
  }
});
