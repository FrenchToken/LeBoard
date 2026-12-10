import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { WorkAgent, WorkDelivery, WorkSnapshot, WorkTicket } from '../shared/work';
import { doneItems, linkLabel, ticketMark, unreadCount, workLane } from '../src/lib/inboxDone';
import { InboxDoneReads } from '../server/inbox-done';

const NOW = Date.parse('2026-11-15T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

function agent(sessionId: string, assignmentId: string, endedAt: string, summary: string, extra: Partial<{ prs: string[]; proof: string[]; delivered: boolean }> = {}): WorkAgent {
  return {
    sessionId, assignmentId, name: `Sample ${sessionId}`, provider: 'claude',
    assignment: { id: assignmentId, endedAt, updatedAt: endedAt, result: { summary, prs: extra.prs ?? [], proof: extra.proof, delivered: extra.delivered ?? false } },
  } as unknown as WorkAgent;
}
function ticket(id: string, status: string, ended: WorkAgent[], projects?: { status: string }[]): WorkTicket {
  return {
    ticket: { id, title: `Sample ticket ${id}`, number: Number(id.replace(/\D/g, '')) || null, repository: 'sample/board', url: `https://example.test/${id}`, status,
      projects: projects?.map((p, i) => ({ projectId: `p${i}`, itemId: `i${i}`, status: p.status })), aliases: [] },
    agents: [], endedAgents: ended, requests: [], related: [], artifacts: [], courses: [],
  } as unknown as WorkTicket;
}
const snapshot = (tickets: WorkTicket[]) => ({ tickets }) as unknown as WorkSnapshot;

test('groups finished tickets by lane: To validate first, Done split at 14 days, others left out', () => {
  const work = snapshot([
    ticket('t1', 'Open', [agent('a', 'as1', day(1), 'Built the sample. **Ready**.', { delivered: true, prs: ['https://example.test/pull/7'], proof: ['/artifacts/sample'] })], [{ status: 'To validate' }]),
    ticket('t2', 'Closed', [agent('b', 'as2', day(3), 'Fixed the sample.')], [{ status: 'Done' }]),
    ticket('t3', 'Closed', [agent('c', 'as3', day(20), 'Old sample work.')], [{ status: 'Done' }]),
    ticket('t4', 'Open', [agent('d', 'as4', day(2), 'Reviewed, changes needed.')], [{ status: 'In progress' }]),
    ticket('t5', 'Closed', [], [{ status: 'Done' }]),
  ]);
  const items = doneItems(work, null, () => null, NOW);
  assert.deepEqual(items.map(item => [item.ticketId, item.group]), [['t1', 'validate'], ['t2', 'recent'], ['t3', 'older']]);
  assert.equal(items[0].last.summary, 'Built the sample. **Ready**.');
  assert.deepEqual(items[0].last.prs, ['https://example.test/pull/7']);
  assert.deepEqual(items[0].last.proof, ['/artifacts/sample']);
  // Every row is unread before a read mark; the count leaves Older out.
  assert.equal(unreadCount(items), 2);
});

test('the workspace lane wins over the work snapshot status', () => {
  const work = snapshot([ticket('t1', 'Closed', [agent('a', 'as1', day(1), 'Done.')], [{ status: 'Done' }])]);
  assert.equal(doneItems(work, null, () => 'active', NOW).length, 0, 'sent back to In progress: not listed');
  assert.equal(doneItems(work, null, () => 'review', NOW)[0].group, 'validate');
});

test('the thread keeps every end message and explicit delivery in order, without a duplicate', () => {
  const ended = [agent('a', 'as1', day(4), 'First pass.'), agent('b', 'as2', day(2), 'Review: approved.'), agent('c', 'as3', day(1), 'Delivered.', { delivered: true })];
  const deliveries: WorkDelivery[] = [
    // The `end` with delivered=true also writes this record: not shown twice.
    { requestId: 'r1', ticketId: 't1', assignmentId: 'as3', sessionId: 'c', actor: { kind: 'agent', sessionId: 'c', ref: 'x' }, at: day(1), summary: 'Delivered.', prs: [] },
    // A separate `deliver` call with its own text is its own message.
    { requestId: 'r2', ticketId: 't1', assignmentId: 'as2', sessionId: 'b', actor: { kind: 'agent', sessionId: 'b', ref: 'x' }, at: day(0.5), summary: 'Final hand-off.', prs: ['https://example.test/pull/9'] },
    { requestId: 'r3', ticketId: 'other', assignmentId: 'z', sessionId: 'z', actor: { kind: 'agent', sessionId: 'z', ref: 'x' }, at: day(0.2), summary: 'Elsewhere.', prs: [] },
  ];
  const [item] = doneItems(snapshot([ticket('t1', 'Open', ended, [{ status: 'To validate' }])]), { deliveries, reads: {} }, () => null, NOW);
  assert.deepEqual(item.thread.map(message => message.summary), ['First pass.', 'Review: approved.', 'Delivered.', 'Final hand-off.']);
  assert.equal(item.last.kind, 'delivery');
  assert.equal(item.last.name, 'Sample b');
  assert.equal(item.finishedAt, day(0.5));
});

test('a read mark covers messages up to its time; a newer message is unread again', () => {
  const work = snapshot([ticket('t1', 'Closed', [agent('a', 'as1', day(2), 'Done.')], [{ status: 'Done' }])]);
  assert.equal(doneItems(work, { deliveries: [], reads: { t1: day(2) } }, () => null, NOW)[0].unread, false);
  assert.equal(doneItems(work, { deliveries: [], reads: { t1: day(3) } }, () => null, NOW)[0].unread, true);
});

test('lane, ticket mark and link labels', () => {
  assert.equal(workLane({ status: 'Fermé', projects: [] } as never), 'done');
  assert.equal(workLane({ status: 'Unknown' } as never), null);
  assert.equal(workLane({ status: 'Open', projects: [{ status: 'À valider' }] } as never), 'review');
  assert.equal(ticketMark({ number: 220, repository: 'sample/board' }, 'sample/board'), '#220');
  assert.equal(ticketMark({ number: 5, repository: 'sample/other' }, 'sample/board'), 'other#5');
  assert.equal(ticketMark({ number: null, repository: null }, null), null);
  assert.equal(linkLabel('https://github.com/sample/board/pull/198'), 'PR 198');
  assert.equal(linkLabel('/artifacts/project-home-before-and-after'), 'project home before and after');
});

test('server read marks only move forward and survive a restart', () => {
  const db = new DatabaseSync(':memory:');
  const reads = new InboxDoneReads(db, () => []);
  assert.deepEqual(reads.snapshot(), { deliveries: [], reads: {} });
  reads.mark({ ticketId: 't1', through: day(1) });
  reads.mark({ ticketId: 't1', through: day(3) });
  assert.equal(reads.reads().t1, day(1));
  reads.mark({ ticketId: 't1', through: day(0) });
  assert.equal(new InboxDoneReads(db, () => []).reads().t1, day(0));
  assert.throws(() => reads.mark({ ticketId: 't1', through: 'yesterday' }));
});
