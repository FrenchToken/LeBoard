import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';

/*
 * #418: installs and jobs meet in ONE store, the Board's SQLite database, under its write lock (BEGIN IMMEDIATE).
 * - install_hold: at most one row, the install or restart in progress. Taken and released in a transaction; the release
 *   deletes only its own token, so an install never removes another's hold.
 * - slot_admissions: a worker (brief, recall, course) records its start in the same transaction that checks the hold,
 *   one row per routine and slot (primary key). The installer's last check reads these rows, so a job is either seen
 *   running or sees the hold. A start refused by the hold writes nothing: its slot stays untaken, and the scheduler's
 *   one rule (server/workflow-schedule.ts) runs an untaken slot once while it is inside its window. No process waits.
 * A holder is a process: its pid, its start (seconds since 1970, read with LC_ALL=C TZ=UTC) and its host. Free means
 * proven gone (no such pid, or the pid started at another time). An identity that cannot be read holds; after 15 minutes
 * the Board shows it, and `service:install -- --force` clears it after naming it. A confirmed live holder is never cleared.
 */
export const HOLD_UNKNOWN_ALERT_MS = 15 * 60_000;

export interface InstallHoldRow { token: string; pid: number; started: number | null; host: string; action: string; since: string }
export type ProcessStart = (pid: number) => number | null | undefined;
export type HoldIdentity = 'confirmed' | 'unknown' | 'gone';
export class InstallHeldError extends Error { readonly code = 'INSTALL_IN_PROGRESS'; constructor() { super('INSTALL_IN_PROGRESS'); } }

export function ensureInstallTables(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS install_hold(id INTEGER PRIMARY KEY CHECK(id=1),token TEXT NOT NULL,pid INTEGER NOT NULL,started INTEGER,host TEXT NOT NULL,action TEXT NOT NULL,since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slot_admissions(routine TEXT NOT NULL,slot TEXT NOT NULL,pid INTEGER NOT NULL,started INTEGER,at TEXT NOT NULL,finished_at TEXT,PRIMARY KEY(routine,slot));
    CREATE TABLE IF NOT EXISTS slot_backfill_pending(routine TEXT PRIMARY KEY,since TEXT NOT NULL,reason TEXT NOT NULL);`);
}

/** Seconds since 1970 when the process started; null: no such process; undefined: it cannot be read. Same in any locale or zone. */
export function processStart(pid: number): number | null | undefined {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return null; }
  const result = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: 'UTC' } });
  if (result.error || result.status === null) return undefined;
  const text = result.stdout.trim();
  if (!text) return result.status === 1 ? null : undefined;
  const at = Date.parse(`${text} UTC`);
  return Number.isFinite(at) ? Math.round(at / 1000) : undefined;
}

/** Whether a recorded process still runs: proven gone, confirmed the same, or unknown. Another host is unknown. */
export function identityOf(pid: number, started: number | null, host: string, start: ProcessStart = processStart): HoldIdentity {
  if (host !== hostname()) return 'unknown';
  const current = start(pid);
  if (current === null) return 'gone';
  if (current === undefined || started === null) return 'unknown';
  return Math.abs(current - started) <= 1 ? 'confirmed' : 'gone';
}

const table = (db: DatabaseSync, name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
export function readHold(db: DatabaseSync): InstallHoldRow | null {
  if (!table(db, 'install_hold')) return null;
  return (db.prepare('SELECT token,pid,started,host,action,since FROM install_hold WHERE id=1').get() as InstallHoldRow | undefined) ?? null;
}
/** The hold that blocks jobs now (a gone holder blocks nothing), with its identity. */
export function activeHold(db: DatabaseSync, start: ProcessStart = processStart): (InstallHoldRow & { identity: HoldIdentity }) | null {
  const hold = readHold(db); if (!hold) return null;
  const identity = identityOf(hold.pid, hold.started, hold.host, start);
  return identity === 'gone' ? null : { ...hold, identity };
}
/** For the screens: a hold whose holder cannot be confirmed for more than 15 minutes (#418). */
export function blockedHold(db: DatabaseSync, now = Date.now(), start: ProcessStart = processStart) {
  const hold = activeHold(db, start);
  return hold && hold.identity === 'unknown' && now - Date.parse(hold.since) > HOLD_UNKNOWN_ALERT_MS ? { pid: hold.pid, host: hold.host, action: hold.action, since: hold.since } : null;
}

const tx = <T,>(db: DatabaseSync, fn: () => T): T => { db.exec('BEGIN IMMEDIATE'); try { const value = fn(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; } };

export type AcquireResult = { ok: true; token: string; cleared: InstallHoldRow | null } | { ok: false; holder: InstallHoldRow & { identity: HoldIdentity }; reason: 'live' | 'unknown' };
/**
 * Takes the hold for this installer, in one transaction. A gone holder is replaced. A confirmed live holder refuses,
 * even with force. An unknown holder refuses, and with force is cleared (the result names it).
 */
export function acquireHold(db: DatabaseSync, { pid, action, force = false, start = processStart, now = Date.now }: { pid: number; action: string; force?: boolean; start?: ProcessStart; now?: () => number }): AcquireResult {
  ensureInstallTables(db);
  return tx(db, (): AcquireResult => {
    const held = readHold(db);
    let cleared: InstallHoldRow | null = null;
    if (held) {
      const identity = identityOf(held.pid, held.started, held.host, start);
      if (identity === 'confirmed') return { ok: false, holder: { ...held, identity }, reason: 'live' };
      if (identity === 'unknown' && !force) return { ok: false, holder: { ...held, identity }, reason: 'unknown' };
      db.prepare('DELETE FROM install_hold WHERE id=1 AND token=?').run(held.token); cleared = held;
    }
    const token = randomUUID();
    db.prepare('INSERT INTO install_hold VALUES(1,?,?,?,?,?,?)').run(token, pid, start(pid) ?? null, hostname(), action, new Date(now()).toISOString());
    return { ok: true, token, cleared };
  });
}
/** Releases only this install's hold (compare-and-delete). False when it was not ours any more. */
export function releaseHold(db: DatabaseSync, token: string): boolean {
  ensureInstallTables(db);
  return tx(db, () => Number(db.prepare('DELETE FROM install_hold WHERE id=1 AND token=?').run(token).changes) > 0);
}

/** The calendar day of `at` in a zone, YYYY-MM-DD (Intl, so any offset, UTC+14 included, and any clock change). */
export function localDay(at: number, timezone: string): string { return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at); }

export type WorkerAdmission = 'admitted' | 'held' | 'taken' | 'expired';
/**
 * A worker's start (brief, recall, course), in ONE transaction with the hold check. Its first act, before any other work.
 * - held: an install holds, or (a scheduled start) the Board's first-install back-fill of this routine is still pending
 *   (slot_backfill_pending, server/worker-slots.ts): nothing is written, the slot stays untaken, the Board runs it later.
 * - expired: a scheduled start whose day is no longer today in the Board's zone (it never runs as the next day's edition).
 * - taken: this routine's slot of that day was already admitted (the primary key), by Codex's run or the Board's catch-up.
 * - admitted: the row is written; the installer's check sees it running until the process exits.
 * A scheduled start's slot is its day. A run asked by hand (`explicit`) never takes the day's slot: its key is its own.
 */
export function admitWorker(db: DatabaseSync, { routine, day, explicit = false, timezone, pid = process.pid, start = processStart, now = Date.now }: {
  routine: string; day: string; explicit?: boolean; timezone: string; pid?: number; start?: ProcessStart; now?: () => number }): WorkerAdmission {
  ensureInstallTables(db);
  const at = now(), slot = explicit ? `explicit:${new Date(at).toISOString()}:${pid}` : day, started = start(pid) ?? null;
  const result = tx(db, (): WorkerAdmission => {
    if (activeHold(db, start)) return 'held';
    if (!explicit && db.prepare('SELECT 1 FROM slot_backfill_pending WHERE routine=?').get(routine)) return 'held';
    if (!explicit && day !== localDay(now(), timezone)) return 'expired';
    const added = db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at) VALUES(?,?,?,?,?) ON CONFLICT(routine,slot) DO NOTHING')
      .run(routine, slot, pid, started, new Date(at).toISOString());
    return Number(added.changes) ? 'admitted' : 'taken';
  });
  if (result === 'admitted') { admitted.push({ db, routine, slot, pid }); process.once('exit', () => finishWorker(db)); }
  return result;
}
const admitted: { db: DatabaseSync; routine: string; slot: string; pid: number }[] = [];
/**
 * Marks this process's admissions finished. A worker calls it before it closes the database; the exit handler is the
 * fallback for an exit that never reaches that line. A row whose process died without it is « stale » for the check.
 * An admitted run keeps its slot whatever happens, failed or not: no automatic retry, no model call twice. The page's
 * own catch-up (brief, recall) and a manual run stay available.
 */
export function finishWorker(db: DatabaseSync) {
  for (const row of admitted.filter(item => item.db === db)) {
    try { db.prepare('UPDATE slot_admissions SET finished_at=? WHERE routine=? AND slot=? AND pid=? AND finished_at IS NULL').run(new Date().toISOString(), row.routine, row.slot, row.pid); } catch { /* Closed: stale. */ }
    admitted.splice(admitted.indexOf(row), 1);
  }
}
/** Whether a scheduled worker slot (routine, day) was admitted. */
export function workerSlotTaken(db: DatabaseSync, routine: string, day: string): boolean {
  return table(db, 'slot_admissions') && Boolean(db.prepare('SELECT 1 FROM slot_admissions WHERE routine=? AND slot=?').get(routine, day));
}
