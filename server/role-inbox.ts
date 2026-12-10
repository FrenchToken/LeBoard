import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { PersonalRole } from '../shared/personal-agents';
import { enqueuePersonalEventInTransaction, PersonalAgentError } from './personal-agent-runtime';

/*
 * Two pieces of fix 1 and fix 7 (ten fixes, 31/10):
 * - A role that Claude Desktop holds (mode `manual`) reads its own queued
 *   events and marks them done, through board_role_inbox. One decider: the
 *   same conversation that Owner talks to; the Board never runs a twin.
 * - An answer to a figure's prediction on an Artifacts page becomes one
 *   `evidence` event for the Tutor, keyed by page, version, figure and
 *   question, so a repeat never creates a second one.
 */

export const PracticeSchema = z.object({
  version: z.number().int().positive(),
  figure: z.string().min(1).max(80),
  questionHash: z.string().regex(/^[a-z0-9]{1,16}$/),
  question: z.string().max(500),
  options: z.array(z.string().max(200)).max(8),
  /** Option indices in the order he chose them; -1 when he asked to see the answer. */
  chosen: z.array(z.number().int().min(-1).max(7)).max(8),
  correct: z.boolean(),
  hints: z.number().int().min(0).max(4),
  revealed: z.boolean(),
  why: z.string().max(500).optional(),
}).strict();

export const RoleInboxSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('waiting'), limit: z.number().int().min(1).max(50).optional() }).strict(),
  z.object({ action: z.literal('done'), ids: z.array(z.string().uuid()).min(1).max(50) }).strict(),
]);

type EventRow = { id: string; type: string; source: string; dedupe_key: string; created_at: string; payload: string };

/** How long an event read here stays with the Desktop conversation; reading again renews it. After that, the role's background lane may take it. */
export const ROLE_INBOX_LEASE_MS = 2 * 60 * 60 * 1000;

export class RoleInbox {
  constructor(private db: DatabaseSync, private now: () => string = () => new Date().toISOString()) {
    db.exec('CREATE TABLE IF NOT EXISTS personal_event_leases(event_id TEXT PRIMARY KEY,until_ms INTEGER NOT NULL)');
  }
  private mode(role: PersonalRole): string {
    const row = this.db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(role) as { payload: string } | undefined;
    if (!row) throw new PersonalAgentError('PERSONAL_ROLE_NOT_FOUND', 404);
    return JSON.parse(row.payload).mode;
  }
  /** Only while Desktop holds the role: when the Board runs it, the Board processes its queue. */
  private requireHeld(role: PersonalRole) {
    if (this.mode(role) !== 'manual') throw new PersonalAgentError('ROLE_INBOX_BOARD_RUNS_IT', 409);
  }
  handle(role: PersonalRole, raw: unknown) {
    const input = RoleInboxSchema.parse(raw);
    this.requireHeld(role);
    const at = Date.parse(this.now());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = input.action === 'waiting' ? this.take(role, input.limit ?? 20, at) : this.finish(role, input.ids);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** Reading is taking: in one transaction, the events returned become this conversation's, so the lane cannot also run them. */
  private take(role: PersonalRole, limit: number, at: number) {
    this.db.prepare('DELETE FROM personal_event_leases WHERE until_ms<=?').run(at);
    const rows = this.db.prepare("SELECT id,type,source,dedupe_key,created_at,payload FROM personal_agent_events WHERE role=? AND state='queued' AND run_id IS NULL ORDER BY rowid LIMIT ?")
      .all(role, limit) as EventRow[];
    const total = Number((this.db.prepare("SELECT COUNT(*) n FROM personal_agent_events WHERE role=? AND state='queued' AND run_id IS NULL").get(role) as { n: number }).n);
    const lease = this.db.prepare('INSERT OR REPLACE INTO personal_event_leases VALUES (?,?)'), until = at + ROLE_INBOX_LEASE_MS;
    for (const row of rows) lease.run(row.id, until);
    return { role, total, leaseUntil: new Date(until).toISOString(), events: rows.map(row => ({ id: row.id, type: row.type, source: row.source, key: row.dedupe_key, createdAt: row.created_at, payload: JSON.parse(row.payload).payload })) };
  }
  /** `lost`: events another consumer took after a lease ended. Their result must not be applied twice. */
  private finish(role: PersonalRole, ids: string[]) {
    const update = this.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE role=? AND id=? AND state='queued' AND run_id IS NULL");
    const release = this.db.prepare('DELETE FROM personal_event_leases WHERE event_id=?');
    let done = 0;
    const lost: string[] = [];
    for (const id of new Set(ids)) {
      const changed = Number(update.run(role, id).changes);
      done += changed;
      if (changed) release.run(id); else lost.push(id);
    }
    return { role, done, lost, at: this.now() };
  }
  /** One evidence event per answered prediction; the first answer counts, a later different one is reported, not stored. */
  recordPractice(pageId: string, raw: unknown): { recorded: boolean; reason?: string; eventId?: string } {
    const input = PracticeSchema.parse(raw);
    const key = `${pageId}@${input.version}:${input.figure}:${input.questionHash}`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const event = enqueuePersonalEventInTransaction(this.db, 'tutor', { type: 'evidence', source: 'page-practice', key: key.slice(0, 200),
        payload: { pageId, ...input } });
      this.db.exec('COMMIT');
      return { recorded: true, eventId: event.id };
    } catch (error) {
      this.db.exec('ROLLBACK');
      if (error instanceof PersonalAgentError && error.code === 'PERSONAL_EVENT_CONFLICT') return { recorded: false, reason: 'ALREADY_ANSWERED' };
      throw error;
    }
  }
}
