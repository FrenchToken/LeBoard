import type { DatabaseSync } from 'node:sqlite';
import { DisplayUpdateSchema, DisplayValuesSchema, type DisplaySnapshot } from '../shared/display-preferences';

export class DisplayPreferences {
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS display_preferences (id INTEGER PRIMARY KEY CHECK(id=1), values_json TEXT NOT NULL)');
  }
  read(): DisplaySnapshot {
    const row = this.db.prepare('SELECT values_json FROM display_preferences WHERE id=1').get() as { values_json: string } | undefined;
    return { values: row ? DisplayValuesSchema.parse(JSON.parse(row.values_json)) : null };
  }
  write(raw: unknown): DisplaySnapshot {
    const { values, initialize } = DisplayUpdateSchema.parse(raw);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.read();
      if (!initialize || current.values === null) {
        // Field-level patches preserve unrelated choices saved by another browser.
        const next = initialize ? values : { ...current.values, ...values };
        this.db.prepare('INSERT INTO display_preferences VALUES(1,?) ON CONFLICT(id) DO UPDATE SET values_json=excluded.values_json').run(JSON.stringify(next));
      }
      const snapshot = this.read();
      this.db.exec('COMMIT');
      return snapshot;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
