import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { sectionOf, UI_SECTIONS, type UiActor, type UiUsageReport } from '../shared/ui-usage';
import { withoutDomainBump } from './store';

/* Local record of what Owner views and clicks (shared/ui-usage.ts). */

const EventSchema = z.object({
  kind: z.enum(['view', 'click', 'dwell']),
  route: z.string().min(1).max(300),
  target: z.string().max(120).optional(),
  ms: z.number().int().min(0).max(24 * 3_600_000).optional(),
  at: z.string().datetime(),
}).strict();
export const UiEventsSchema = z.object({ events: z.array(EventSchema).max(200) }).strict();

export class UiEvents {
  constructor(private db: DatabaseSync, private now: () => Date = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS ui_events(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,route TEXT NOT NULL,section TEXT NOT NULL,target TEXT,ms INTEGER);
      CREATE INDEX IF NOT EXISTS ui_events_at ON ui_events(actor,at);`);
  }
  add(raw: unknown, actor: UiActor): { stored: number } {
    const { events } = UiEventsSchema.parse(raw);
    withoutDomainBump(this.db, () => {
      const insert = this.db.prepare('INSERT INTO ui_events(at,actor,kind,route,section,target,ms) VALUES (?,?,?,?,?,?,?)');
      this.db.exec('BEGIN');
      try {
        for (const event of events) {
          const route = event.route.split('?')[0];
          insert.run(event.at, actor, event.kind, route, sectionOf(route), event.target ?? null, event.ms ?? null);
        }
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    });
    return { stored: events.length };
  }
  report(days = 7, actor: UiActor = 'owner'): UiUsageReport {
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const rows = (sql: string) => this.db.prepare(sql).all(actor, since) as Record<string, unknown>[];
    const sections = rows(`SELECT section, SUM(kind='view') views, COALESCE(SUM(CASE WHEN kind='dwell' THEN ms END),0) ms, SUM(kind='click') clicks, MAX(at) lastAt
      FROM ui_events WHERE actor=? AND at>=? GROUP BY section ORDER BY ms DESC, views DESC`)
      .map(r => ({ section: String(r.section), views: Number(r.views), ms: Number(r.ms), clicks: Number(r.clicks), lastAt: r.lastAt ? String(r.lastAt) : null }));
    const controls = rows(`SELECT section, target, COUNT(*) clicks, MAX(at) lastAt FROM ui_events WHERE actor=? AND at>=? AND kind='click' AND target IS NOT NULL
      GROUP BY section, target ORDER BY clicks DESC LIMIT 40`)
      .map(r => ({ section: String(r.section), target: String(r.target), clicks: Number(r.clicks), lastAt: String(r.lastAt) }));
    const pages = rows(`SELECT route, SUM(kind='view') views, COALESCE(SUM(CASE WHEN kind='dwell' THEN ms END),0) ms, MAX(at) lastAt FROM ui_events
      WHERE actor=? AND at>=? AND section='artifacts' AND route LIKE '/artifacts/%' GROUP BY route ORDER BY ms DESC LIMIT 40`)
      .map(r => ({ route: String(r.route), views: Number(r.views), ms: Number(r.ms), lastAt: String(r.lastAt) }));
    const events = Number((this.db.prepare('SELECT COUNT(*) n FROM ui_events WHERE actor=? AND at>=?').get(actor, since) as { n: number }).n);
    const seen = new Set(sections.filter(s => s.views > 0).map(s => s.section));
    return { actor, days, since, events, sections, controls, pages, unused: UI_SECTIONS.filter(s => !seen.has(s)) };
  }
}
