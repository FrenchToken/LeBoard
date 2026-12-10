import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

 
export const TodayVerdictSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), itemId: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(400),
  verdict: z.enum(['agree', 'disagree']), note: z.string().trim().max(1000).optional(),
}).strict();
export type TodayVerdict = z.infer<typeof TodayVerdictSchema> & { at: string };
/** Runs inside the transaction that saves the verdict. */
export type VerdictNotice = (event: { key: string; payload: Record<string, unknown> }) => void;

export class TodayVerdicts {
  constructor(private db: DatabaseSync, private tell: VerdictNotice, private wake: () => void = () => {}, private now = () => new Date().toISOString()) {
    db.exec('CREATE TABLE IF NOT EXISTS today_verdicts(day TEXT NOT NULL,item_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(day,item_id))');
  }
  list(day: string): TodayVerdict[] {
    return (this.db.prepare('SELECT payload FROM today_verdicts WHERE day=?').all(day) as { payload: string }[]).map(row => JSON.parse(row.payload));
  }
  set(raw: unknown): TodayVerdict {
    const input = TodayVerdictSchema.parse(raw), saved: TodayVerdict = { ...input, at: this.now() };
    const row = this.db.prepare('SELECT payload FROM today_verdicts WHERE day=? AND item_id=?').get(input.day, input.itemId) as { payload: string } | undefined;
    const before = row ? JSON.parse(row.payload) as TodayVerdict : null;
    const changed = before?.verdict !== input.verdict || (before?.note ?? '') !== (input.note ?? '');
    const concernsCoach = changed && (input.verdict === 'disagree' || before?.verdict === 'disagree');
    // One transaction: the verdict and the Coach's event are both kept, or neither. A retry never makes a second event.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (concernsCoach) {
        const turn = createHash('sha256').update(`${saved.at}:${randomUUID()}`).digest('hex').slice(0, 16);
        this.tell({ key: `${input.day}:${input.itemId}:${turn}`.slice(0, 300), payload: { kind: 'plan-verdict', day: input.day, itemId: input.itemId, title: input.title, verdict: input.verdict, note: input.note ?? null } });
      }
      this.db.prepare('INSERT INTO today_verdicts VALUES(?,?,?) ON CONFLICT(day,item_id) DO UPDATE SET payload=excluded.payload').run(input.day, input.itemId, JSON.stringify(saved));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    if (concernsCoach) this.wake();
    return saved;
  }
}
