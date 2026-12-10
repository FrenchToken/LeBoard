import type { DatabaseSync } from 'node:sqlite';
import { withoutDomainBump } from './store';

export interface OpenCount { count: number; lastAt: string }

/**
 * How many times Owner opened each page or document, and when last (the Artifacts table, 05/11: "where I can see
 * clicked already, how many times clicked"). Counting starts on 05/11; an older read shows as read, with no count.
 * An observer never counts: the /api guard refuses its POST.
 */
export class CatalogueOpens {
  constructor(private db: DatabaseSync, private now = () => new Date().toISOString()) {
    db.exec('CREATE TABLE IF NOT EXISTS catalogue_opens(key TEXT PRIMARY KEY, count INTEGER NOT NULL, last_at TEXT NOT NULL)');
  }
  open(key: string): OpenCount {
    withoutDomainBump(this.db, () => this.db.prepare('INSERT INTO catalogue_opens VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1, last_at=excluded.last_at').run(key, this.now()));
    return this.all().get(key)!;
  }
  all(): Map<string, OpenCount> {
    const rows = this.db.prepare('SELECT key, count, last_at FROM catalogue_opens').all() as { key: string; count: number; last_at: string }[];
    return new Map(rows.map(row => [row.key, { count: Number(row.count), lastAt: row.last_at }]));
  }
}
