import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { WorkDelivery } from '../shared/work';
import type { InboxDoneSnapshot } from '../shared/inbox-done';

export const DoneReadSchema = z.object({ ticketId: z.string().min(1).max(400), through: z.string().datetime() }).strict();

/**
 * Inbox → Done: the explicit deliveries the work store keeps, and when the owner last read each ticket's finished work.
 * A read mark only moves forward: an older mark never hides a newer agent message.
 */
export class InboxDoneReads {
  constructor(private db: DatabaseSync, private deliveries: () => WorkDelivery[]) {
    db.exec('CREATE TABLE IF NOT EXISTS inbox_done_reads(ticket_id TEXT PRIMARY KEY,through TEXT NOT NULL)');
  }
  reads(): Record<string, string> {
    const rows = this.db.prepare('SELECT ticket_id,through FROM inbox_done_reads').all() as { ticket_id: string; through: string }[];
    return Object.fromEntries(rows.map(row => [row.ticket_id, row.through]));
  }
  snapshot(): InboxDoneSnapshot {
    return { deliveries: this.deliveries(), reads: this.reads() };
  }
  mark(raw: unknown): { ticketId: string; through: string } {
    const { ticketId, through } = DoneReadSchema.parse(raw);
    const prior = this.reads()[ticketId];
    const kept = prior && Date.parse(prior) >= Date.parse(through) ? prior : through;
    this.db.prepare('INSERT INTO inbox_done_reads VALUES(?,?) ON CONFLICT(ticket_id) DO UPDATE SET through=excluded.through').run(ticketId, kept);
    return { ticketId, through: kept };
  }
}
