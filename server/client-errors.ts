import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { redactDiagnostic, type ClientErrorRecord, type PrivateTest } from '../shared/client-errors';
import { PRIVATE_ROUTINE } from './workflow-safe';

export const CLIENT_ERROR_CAP = 100;
/**
 * An error from an older bundle stops counting once the installed build has run this long with no error of the
 * same signature (route + name + message). It is kept as `superseded` for history, never deleted.
 */
export const CLIENT_ERROR_SUPERSEDE_GRACE_MS = 30 * 60_000;
/** The server's private rules beyond the shared career rule: private routines (server/workflow-safe.ts). */
export const serverPrivate: PrivateTest = text => PRIVATE_ROUTINE.test(text);
/** Redact again: the browser's redaction is a courtesy, this one is the guarantee. */
export const redactRecord = <T extends ClientErrorRecord>(record: T): T => redactDiagnostic(record, serverPrivate, serverSourceFile);
/** A dev frame (`/src/…`) is kept only when that file exists in this checkout. An installed Board has no `src`. */
export const serverSourceFile = (path: string) => /^\/src\/[\w/.-]{1,200}$/.test(path) && !path.includes('..') && existsSync(join(process.cwd(), path));

const input = z.object({
  route: z.string().startsWith('/').max(2048),
  name: z.string().max(256).default('Error'),
  message: z.string().min(1).max(16_384),
  stack: z.string().max(32_768),
  buildId: z.string().regex(/^[\w.-]{1,128}$/),
  time: z.iso.datetime(),
}).strict().transform(value => redactDiagnostic(value, serverPrivate, serverSourceFile));

const COLUMNS = 'id, route, name, message, stack, buildId, time, count, firstSeen, lastSeen, superseded';
type Row = Omit<ClientErrorRecord, 'superseded' | 'supersededAt'> & { superseded: string | null };
const record = ({ superseded, ...row }: Row): ClientErrorRecord =>
  redactRecord({ ...row, superseded: superseded !== null, ...(superseded ? { supersededAt: superseded } : {}) });
const signature = (e: Pick<ClientErrorRecord, 'route' | 'name' | 'message'>) => JSON.stringify([e.route, e.name, e.message]);

export interface ClientErrorOptions {
  /** The installed browser bundle (server/client-build.ts). Without it, nothing is ever superseded. */
  buildId?: string;
  graceMs?: number;
}

export class ClientErrors {
  readonly buildId: string | null;
  private graceMs: number;
  constructor(private db: DatabaseSync, private changed: (errors: ClientErrorRecord[]) => void, private now = () => new Date().toISOString(), options: ClientErrorOptions = {}) {
    this.buildId = options.buildId ?? null;
    this.graceMs = options.graceMs ?? CLIENT_ERROR_SUPERSEDE_GRACE_MS;
    db.exec(`CREATE TABLE IF NOT EXISTS client_errors (
      id TEXT PRIMARY KEY, route TEXT NOT NULL, name TEXT NOT NULL DEFAULT 'Error', message TEXT NOT NULL, stack TEXT NOT NULL,
      buildId TEXT NOT NULL, time TEXT NOT NULL, count INTEGER NOT NULL, firstSeen TEXT NOT NULL, lastSeen TEXT NOT NULL
    )`);
    // A table from the first, unredacted draft of this branch: add the column and redact its rows in place.
    const columns = (db.prepare('PRAGMA table_info(client_errors)').all() as { name: string }[]).map(c => c.name);
    if (!columns.includes('name')) {
      db.exec(`ALTER TABLE client_errors ADD COLUMN name TEXT NOT NULL DEFAULT 'Error'`);
      const update = db.prepare('UPDATE client_errors SET route=?, message=?, stack=? WHERE id=?');
      for (const row of db.prepare('SELECT * FROM client_errors').all() as unknown as ClientErrorRecord[]) {
        const clean = redactRecord(row); update.run(clean.route, clean.message, clean.stack, row.id);
      }
    }
    if (!columns.includes('superseded')) db.exec('ALTER TABLE client_errors ADD COLUMN superseded TEXT');
    // When the installed build started running. A restart on the same build keeps its time; a new or rolled-back build restarts it.
    db.exec('CREATE TABLE IF NOT EXISTS client_build_current (id INTEGER PRIMARY KEY CHECK (id = 1), buildId TEXT NOT NULL, since TEXT NOT NULL)');
    if (this.buildId) {
      const current = db.prepare('SELECT buildId FROM client_build_current WHERE id = 1').get() as { buildId: string } | undefined;
      if (current?.buildId !== this.buildId) db.prepare('INSERT OR REPLACE INTO client_build_current (id, buildId, since) VALUES (1, ?, ?)').run(this.buildId, this.now());
    }
  }

  /** The time the installed build started running, when it is known. */
  buildSince(): string | null {
    if (!this.buildId) return null;
    const row = this.db.prepare('SELECT since FROM client_build_current WHERE id = 1 AND buildId = ?').get(this.buildId) as { since: string } | undefined;
    return row?.since ?? null;
  }

  /**
   * Recompute which retained errors are superseded. An error from another build is superseded when the installed build
   * and the error's own last report are both older than the grace period, and no error of the current build has the same
   * signature. A later report of the same signature makes it count again. Depends only on this store and the build.
   */
  sweep() {
    const since = this.buildSince();
    const rows = this.db.prepare('SELECT id, route, name, message, buildId, lastSeen, superseded FROM client_errors').all() as unknown as Row[];
    const current = new Set(rows.filter(r => r.buildId === this.buildId).map(signature));
    const at = this.now(), now = Date.parse(at), update = this.db.prepare('UPDATE client_errors SET superseded = ? WHERE id = ?');
    for (const row of rows) {
      const eligible = since !== null && row.buildId !== this.buildId && !current.has(signature(row))
        && now - Math.max(Date.parse(since), Date.parse(row.lastSeen)) >= this.graceMs;
      const next = eligible ? row.superseded ?? at : null;
      if (next !== row.superseded) update.run(next, row.id);
    }
  }

  /** Errors that still count for the client incident. */
  active(): ClientErrorRecord[] { return this.list().filter(e => !e.superseded); }

  list(): ClientErrorRecord[] {
    this.sweep();
    const rows = this.db.prepare(`SELECT ${COLUMNS}
      FROM client_errors ORDER BY lastSeen DESC, rowid DESC LIMIT ?`).all(CLIENT_ERROR_CAP) as unknown as Row[];
    return rows.map(row => record({ ...row }));
  }

  add(value: unknown): ClientErrorRecord {
    const error = input.parse(value), at = this.now();
    // The top bundle frame is part of the group: unrecognized errors share one message, their code location tells them apart.
    const id = createHash('sha256').update(JSON.stringify([error.name, error.message, error.route, error.buildId, error.stack.split('\n', 1)[0]])).digest('hex');
    this.db.prepare(`INSERT INTO client_errors (id, route, name, message, stack, buildId, time, count, firstSeen, lastSeen)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET count=count+1, lastSeen=excluded.lastSeen, stack=excluded.stack, time=excluded.time, superseded=NULL`)
      .run(id, error.route, error.name, error.message, error.stack, error.buildId, error.time, at, at);
    this.db.prepare(`DELETE FROM client_errors WHERE id NOT IN (
      SELECT id FROM client_errors ORDER BY lastSeen DESC, rowid DESC LIMIT ?
    )`).run(CLIENT_ERROR_CAP);
    const all = this.list();
    this.changed(all.filter(e => !e.superseded));
    return record(this.db.prepare(`SELECT ${COLUMNS} FROM client_errors WHERE id=?`).get(id) as unknown as Row);
  }
}
