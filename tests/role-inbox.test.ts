import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RoleInbox, ROLE_INBOX_LEASE_MS } from '../server/role-inbox';
import { kitBundle } from '../shared/page-kits';

function board(mode: 'manual' | 'managed') {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE personal_agents(role TEXT PRIMARY KEY,native_id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE personal_agent_events(id TEXT PRIMARY KEY,role TEXT NOT NULL,type TEXT NOT NULL,source TEXT NOT NULL,dedupe_key TEXT NOT NULL,input_hash TEXT NOT NULL,state TEXT NOT NULL,run_id TEXT,created_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(role,source,dedupe_key));`);
  for (const role of ['coach', 'tutor']) db.prepare('INSERT INTO personal_agents VALUES (?,?,?)').run(role, randomUUID(), JSON.stringify({ role, mode }));
  return { db, inbox: new RoleInbox(db) };
}
const answer = (over: Record<string, unknown> = {}) => ({ version: 5, figure: 'fig-race', questionHash: 'k3x9', question: 'Which sandbox starts first?',
  options: ['A', 'B', 'Neither'], chosen: [0, 1], correct: true, hints: 1, revealed: false, why: 'B holds the lease', ...over });

test('one answered prediction is one Tutor evidence event; a repeat adds nothing; a different later answer is refused', () => {
  const { inbox } = board('manual');
  const first = inbox.recordPractice('sandbox-capacity-wait-pilot', answer());
  assert.equal(first.recorded, true);
  assert.equal(inbox.recordPractice('sandbox-capacity-wait-pilot', answer()).eventId, first.eventId, 'the same answer again is the same event');
  assert.deepEqual(inbox.recordPractice('sandbox-capacity-wait-pilot', answer({ chosen: [1], hints: 0 })), { recorded: false, reason: 'ALREADY_ANSWERED' });
  assert.equal(inbox.recordPractice('sandbox-capacity-wait-pilot', answer({ version: 6 })).recorded, true, 'a new page version asks again');
  assert.throws(() => inbox.recordPractice('p', answer({ chosen: [9] })), 'an option index outside the question is refused');
});

test('a role held by Desktop reads its own queue and closes what it handled; a role the Board runs is refused', () => {
  const { inbox } = board('manual');
  inbox.recordPractice('page-a', answer());
  inbox.recordPractice('page-b', answer({ figure: 'fig-wait' }));
  const waiting = inbox.handle('tutor', { action: 'waiting' }) as { total: number; events: { id: string; type: string; payload: { pageId: string } }[] };
  assert.equal(waiting.total, 2);
  assert.deepEqual(waiting.events.map(e => [e.type, e.payload.pageId]), [['evidence', 'page-a'], ['evidence', 'page-b']]);
  assert.equal((inbox.handle('tutor', { action: 'done', ids: [waiting.events[0].id, waiting.events[0].id] }) as { done: number }).done, 1);
  assert.equal((inbox.handle('tutor', { action: 'waiting' }) as { total: number }).total, 1);
  assert.equal((inbox.handle('coach', { action: 'waiting' }) as { total: number }).total, 0, 'the Coach never sees the Tutor queue');
  assert.throws(() => board('managed').inbox.handle('tutor', { action: 'waiting' }), /ROLE_INBOX_BOARD_RUNS_IT/);
});

test('figure@2 is a separate kit with hints and practice events; figure@1 is unchanged', () => {
  const two = kitBundle('figure@2')!;
  assert.match(two.html, /master-board:practice/);
  assert.match(two.html, /data-after-answer/);
  assert.notEqual(two.sha256, kitBundle('figure@1')!.sha256);
});

test('an event read through the inbox is leased: the second consumer cannot take it, and an ended lease frees it', () => {
  let at = Date.parse('2026-11-01T12:00:00.000Z');
  const { db } = board('manual');
  const inbox = new RoleInbox(db, () => new Date(at).toISOString());
  inbox.recordPractice('page-a', answer());
  const taken = inbox.handle('tutor', { action: 'waiting' }) as { events: { id: string }[]; leaseUntil: string };
  const leased = () => (db.prepare("SELECT id FROM personal_agent_events WHERE state='queued' AND run_id IS NULL AND id NOT IN (SELECT event_id FROM personal_event_leases WHERE until_ms>?)").all(at) as { id: string }[]).map(row => row.id);
  assert.deepEqual(leased(), [], 'the lane query sees nothing while the conversation holds it');
  assert.equal(taken.leaseUntil, new Date(at + ROLE_INBOX_LEASE_MS).toISOString());
  at += ROLE_INBOX_LEASE_MS - 1000;
  inbox.handle('tutor', { action: 'waiting' });
  at += 2000;
  assert.deepEqual(leased(), [], 'reading again renews the lease');
  at += ROLE_INBOX_LEASE_MS;
  assert.deepEqual(leased(), [taken.events[0].id], 'an ended lease frees the event');
  db.prepare("UPDATE personal_agent_events SET run_id='lane-run',state='running' WHERE id=?").run(taken.events[0].id);
  assert.deepEqual(inbox.handle('tutor', { action: 'done', ids: [taken.events[0].id] }), { role: 'tutor', done: 0, lost: [taken.events[0].id], at: new Date(at).toISOString() }, 'the slow consumer is told it lost the event');
  assert.equal((inbox.handle('tutor', { action: 'waiting' }) as { events: unknown[] }).events.length, 0, 'an event the lane took is never offered');
});
