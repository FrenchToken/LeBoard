import { boardTimezone } from '../shared/board-settings';
import { CALLER_PROVIDERS } from '../shared/contracts';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { CatalogueNeed, CataloguePriority } from '../shared/catalogue';
import type { PagePublishReceipt } from '../shared/pages';
import { FactKeySchema } from './catalogue-facts';
import { IMPORTANCE, LEARNING } from '../shared/attention-matrix';

export const CatalogueRankSchema = z.object({
  key: z.union([FactKeySchema,z.string().regex(/^input:[a-f0-9-]{36}$/)]),
  importance: z.enum(IMPORTANCE).optional(), learning: z.enum(LEARNING).optional(),
  rank: z.number().int().min(1).max(999),
  reason: z.string().trim().min(1).max(240).refine(text => !/[\r\n]/.test(text), 'Use one reason line.'),
}).strict();

const parisDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });
export const DAILY_NEEDS_LIMIT = 3;
const PrioritySchema = CatalogueRankSchema.omit({ key: true }).extend({
  by: z.object({ provider: z.enum(CALLER_PROVIDERS), sessionId: z.string().min(1), role: z.literal('coach') }).strict(),
  at: z.iso.datetime(),
});

/** Coach ordering and a shared publication budget. Neither changes a page version or its filing. */
export class CatalogueNeeds {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS catalogue_priorities (key TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS catalogue_admissions (day TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(day,key));`);
  }

  priorities(): Map<string, CataloguePriority> {
    return new Map((this.db.prepare('SELECT key,payload FROM catalogue_priorities').all() as { key: string; payload: string }[])
      .flatMap(row => {
        try { const value = PrioritySchema.safeParse(JSON.parse(row.payload)); return value.success ? [[row.key, value.data] as const] : []; }
        catch { return []; }
      }));
  }

  get(key: string): CataloguePriority | undefined {
    const row=this.db.prepare('SELECT payload FROM catalogue_priorities WHERE key=?').get(key) as {payload:string}|undefined;
    if (!row) return undefined;
    try { return PrioritySchema.parse(JSON.parse(row.payload)); } catch { return undefined; }
  }

  rank(raw: unknown, by: CataloguePriority['by'], now = new Date()): CataloguePriority {
    const input = CatalogueRankSchema.parse(raw);
    const priority = { ...this.get(input.key), ...('importance' in input ? {importance:input.importance} : {}),
      ...('learning' in input ? {learning:input.learning} : {}), rank: input.rank, reason: input.reason, by, at: now.toISOString() };
    this.db.prepare('INSERT INTO catalogue_priorities VALUES (?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload')
      .run(input.key, JSON.stringify(priority));
    return priority;
  }

  /** One slot for a new action across all publishers. Republishing an active action uses no second slot. */
  admit(key: string, requested: CatalogueNeed, current: CatalogueNeed | null, now = new Date()): NonNullable<PagePublishReceipt['attention']> {
    FactKeySchema.parse(key);
    const day = parisDay().format(now);
    let deferred = false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const held = this.db.prepare('SELECT 1 FROM catalogue_admissions WHERE day=? AND key=?').get(day, key);
      if (requested !== 'nothing' && (!current || current === 'nothing') && !held) {
        const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM catalogue_admissions WHERE day=?').get(day) as { count: number };
        deferred = count >= DAILY_NEEDS_LIMIT;
        if (!deferred) this.db.prepare('INSERT INTO catalogue_admissions VALUES (?,?)').run(day, key);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { status: deferred ? 'deferred' : 'accepted', requested, needs: deferred ? 'nothing' : requested, day, limit: DAILY_NEEDS_LIMIT,
      message: deferred ? 'Published as reference. Three new pages already need Owner today. Ask the Coach to schedule this page later.'
        : requested === 'nothing' ? 'Published as reference.' : 'The page keeps its requested action.' };
  }
}
