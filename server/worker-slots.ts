import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { parse } from 'smol-toml';
import { boardTimezone } from '../shared/board-settings';
import { activeHold, ensureInstallTables, localDay, workerSlotTaken } from './install-hold';
import { boardJobDirectory } from './board-jobs';
import { nextScheduled } from './personal';

/*
 * #418: the scheduler's one rule (server/workflow-schedule.ts) for the three workers that Codex automations start: the
 * morning brief, the weekly news review, the work recall and the evening course. Their slot is their day in the Board's zone. A slot is taken
 * only when its worker is admitted (slot_admissions, server/install-hold.ts). A worker refused by an install hold writes
 * nothing, so its slot stays untaken; the Board then starts it once, 15 minutes after its time (Codex's own run comes
 * first), while it is still the same day. The primary key admits exactly one of Codex's run and the Board's catch-up.
 * The Board retries an untaken slot at most every 10 minutes (a launch that died before its admission).
 */
export const WORKER_CATCH_UP_GRACE_MS = 15 * 60_000;
const RETRY_MS = 10 * 60_000;
const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const WORKER_ROUTINES = {
  'morning-brief': { automation: 'morning-intelligence-daily-edition', command: ['scripts/newsroom.ts', 'daily', 'schedule'], lock: ['newsroom', 'daily.lock'] },
  // The weekly news review: its Codex automation id is the one stored in the news schedule (`newsroom.ts schedule`).
  // Its slot is the day of its occurrence, like the others: a review held by an install runs again the same day only.
  'newsroom-weekly': { automation: null, command: ['scripts/newsroom.ts', 'weekly'], lock: ['newsroom', 'weekly.lock'] },
  'work-recall': { automation: 'morning-work-recall', command: ['scripts/work-brief.ts', 'daily'], lock: ['work-brief', 'worker.lock'] },
  'evening-course': { automation: 'master-board-cours-du-soir', command: ['scripts/course-evening.ts'], lock: ['artifacts', 'evening', '.run.lock'] },
} as const;
export type WorkerRoutine = keyof typeof WORKER_ROUTINES;

/** The Codex automation that starts a worker; for the weekly review, the id the news schedule stores. */
export function workerAutomation(db: DatabaseSync, routine: WorkerRoutine): string | null {
  const fixed = WORKER_ROUTINES[routine].automation; if (fixed) return fixed;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='news_settings'").get()) return null;
  const row = db.prepare("SELECT payload FROM news_settings WHERE name='schedule'").get() as { payload: string } | undefined;
  const id = row ? (JSON.parse(row.payload) as { weeklyAutomationId?: unknown }).weeklyAutomationId : null;
  return typeof id === 'string' && /^[a-z0-9-]{1,200}$/.test(id) ? id : null;
}

const occurrenceCache = new Map<string, number[]>();
/**
 * Today's occurrences (ms) of an ACTIVE Codex automation, in the Board's zone; [] when it is absent (ENOENT) or paused.
 * Any other error (a folder or file that cannot be read, bad TOML) throws: for the install check, a refusal.
 */
export function workerOccurrences(home: string, automation: string | null, now: number, timezone = boardTimezone()): number[] {
  if (!automation) return [];
  let text: string;
  try { text = readFileSync(join(home, '.codex', 'automations', automation, 'automation.toml'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const config = parse(text) as { id?: string; status?: string; rrule?: unknown };
  if (config.id !== automation || config.status !== 'ACTIVE' || typeof config.rrule !== 'string') return [];
  const day = localDay(now, timezone), key = `${config.rrule}|${timezone}|${day}`, cached = occurrenceCache.get(key);
  if (cached) return cached;
  const found: number[] = [];
  for (let from = now - 26 * 3600_000, i = 0; i < 48; i++) {
    const next = nextScheduled(config.rrule, new Date(from), timezone); if (!next) break;
    const at = Date.parse(next); if (at > now + 26 * 3600_000) break;
    if (localDay(at, timezone) === day) found.push(at);
    from = at;
  }
  if (occurrenceCache.size > 64) occurrenceCache.clear();
  occurrenceCache.set(key, found);
  return found;
}

/**
 * A worker's lock that a live (or unknown) process owns: the Board launches nothing over it. As on main: a lock whose
 * owner cannot be read holds; a lock file that cannot be read at all holds too. Known limit: a reused pid also holds (the slot then waits; #334 moves worker locks into
 * the database with the owner's start time).
 */
function lockHeld(dataDir: string, routine: WorkerRoutine): boolean {
  let raw: string;
  // Absent: free. A lock that cannot be read (EACCES…): held, as the install check also refuses on it.
  try { raw = readFileSync(join(dataDir, ...WORKER_ROUTINES[routine].lock), 'utf8'); } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  try { const pid = JSON.parse(raw).pid; if (!Number.isSafeInteger(pid) || pid < 1) return true; process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

type RunRecord = { startedAt: string; finishedAt: string | null };
const iso = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
/** The brief's record written when its worker could not even be spawned (server/news-jobs.ts): no worker started. */
const NOT_STARTED = new Set(['NEWS_WORKER_START_FAILED']);

/**
 * The first admission a worker of THIS routine wrote itself (pid > 0: a scheduled start or a run by hand). From then on
 * every run of the routine is admitted, so its record that started at or after it is never back-filled: a scheduled run
 * of that era already holds its slot, and a run by hand (its `explicit:` row) must never take it. Per routine: another
 * routine's admission (a recall by hand on the new code) says nothing about the brief the old Board still runs.
 * Infinity when there is none.
 */
function firstOwnAdmission(db: DatabaseSync, routine: WorkerRoutine): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slot_admissions'").get()) return Infinity;
  const row = db.prepare('SELECT MIN(at) at FROM slot_admissions WHERE pid>0 AND routine=?').get(routine) as { at: string | null } | undefined;
  return row?.at && Number.isFinite(Date.parse(row.at)) ? Date.parse(row.at) : Infinity;
}

/** A JSON file a worker wrote: null when absent or unreadable as JSON (no proof of a run). Any other error throws (a refusal for the check). */
function receiptFile(path: string): Record<string, unknown> | null {
  try { const value = JSON.parse(readFileSync(path, 'utf8')); return value && typeof value === 'object' ? value : null; }
  catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code && code !== 'ENOENT') throw error; return null; }
}

/**
 * #418 first install: the SCHEDULED run of a routine's slot day as its OWN store records it, written by a Board before
 * slot_admissions existed. The same stores GET /api/workflows reads for lastRun. A record counts only when:
 * - it proves its worker STARTED: the brief's NEWS_WORKER_START_FAILED record (written when the spawn failed) does not,
 *   nor a brief still `running` (the old Board's spawn-error handler wrote `running` first, then the failure, in two
 *   transactions; a stop between them left a `running` edition with no worker. A live brief worker holds its lock);
 * - it is a scheduled run, never a run by hand: the brief's trigger `schedule` or `catch-up` (the old Board's automatic
 *   catch-up of that day's scheduled edition), never `manual`; the recall's records carry no trigger, so a day with a
 *   page launch by hand (work_brief_launch_requests) back-fills nothing; the weekly review's trigger is recorded since
 *   round 3 (`manual` never counts; an older review or failure receipt has none and counts, as the recall and the
 *   course run by hand from a terminal do: an accepted limit); the course has no page run by hand;
 * - its START is on the slot's own day in the Board's zone, at or after the slot's time (no tolerance: nothing shows
 *   that Codex's scheduler starts a run before its time);
 * - it started before this routine's first own admission (firstOwnAdmission).
 * Records: the brief's editions and attempts (news_editions, news_edition_attempts), the recall's (work_brief_editions,
 * work_brief_attempts), the course's receipt (<data>/artifacts/evening/<day>.json), the weekly reviews by their run's
 * start (news_weekly_reviews) and the weekly review's failure receipt (<data>/newsroom/weekly/last-failure.json).
 * The earliest such run, or null.
 */
export function routineRunRecord(db: DatabaseSync, { dataDir, routine, day, slotAt, timezone = boardTimezone() }: {
  dataDir: string; routine: WorkerRoutine; day: string; slotAt: number; timezone?: string }): RunRecord | null {
  const has = (name: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  const payloads = (sql: string, ...args: string[]) => (db.prepare(sql).all(...args) as { payload: string }[])
    .flatMap(row => { try { const value = JSON.parse(row.payload); return value && typeof value === 'object' ? [value as Record<string, unknown>] : []; } catch { return []; } });
  const record = (startedAt: unknown, finishedAt: unknown) => ({ startedAt: iso(startedAt), finishedAt: iso(finishedAt) });
  let records: { startedAt: string | null; finishedAt: string | null }[] = [];
  if (routine === 'morning-brief') {
    const rows = [...has('news_editions') ? payloads('SELECT payload FROM news_editions WHERE date=?', day) : [],
      ...has('news_edition_attempts') && has('news_editions') ? payloads('SELECT a.payload FROM news_edition_attempts a JOIN news_editions e ON e.id=a.edition_id WHERE e.date=?', day) : []];
    records = rows.filter(row => row.date === day && (row.trigger === 'schedule' || row.trigger === 'catch-up') && row.status !== 'running' && !NOT_STARTED.has(String(row.error)))
      .map(row => record(row.startedAt, row.finishedAt));
  } else if (routine === 'work-recall') {
    const byHand = has('work_brief_launch_requests') && (db.prepare("SELECT receipt FROM work_brief_launch_requests WHERE trigger='manual'").all() as { receipt: string }[])
      .some(row => { try { const receipt = JSON.parse(row.receipt); return receipt?.date === day && receipt?.reason === 'started'; } catch { return false; } });
    if (!byHand) records = [...has('work_brief_editions') ? payloads('SELECT payload FROM work_brief_editions WHERE date=?', day) : [],
      ...has('work_brief_attempts') ? payloads('SELECT payload FROM work_brief_attempts WHERE date=?', day) : []]
      .filter(row => row.date === day).map(row => record(row.startedAt, row.finishedAt));
  } else if (routine === 'newsroom-weekly') {
    const runs = has('news_weekly_reviews') ? payloads('SELECT payload FROM news_weekly_reviews').map(review => review.run && typeof review.run === 'object' ? { ...review.run as Record<string, unknown>, trigger: review.trigger } as Record<string, unknown> : undefined) : [];
    const failure = receiptFile(join(dataDir, 'newsroom', 'weekly', 'last-failure.json'));
    records = [...runs, failure?.role === 'weekly' ? failure : undefined].flatMap(run => run && (run.trigger === undefined || run.trigger === 'schedule') ? [record(run.startedAt, run.finishedAt)] : []);
  } else {
    const receipt = receiptFile(boardJobDirectory(dataDir, 'course-evening', `${day}.json`));
    if (receipt?.kind === 'course-consolidation' && receipt.date === day) records = [record(receipt.startedAt, receipt.finishedAt)];
  }
  const before = firstOwnAdmission(db, routine);
  return records.filter((r): r is RunRecord => r.startedAt !== null).filter(r => {
    const at = Date.parse(r.startedAt);
    return localDay(at, timezone) === day && at >= slotAt && at < before;
  }).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0] ?? null;
}

/**
 * #418 first install: back-fills the slot_admissions row of a slot day whose scheduled run the routine's own record
 * shows (routineRunRecord), so the one rule below applies unchanged. The row: pid 0 (no process: back-filled), its run's
 * start, and finished (its end, or its start while it runs: a running worker is seen by its lock). Returns true when the
 * slot is taken this way. The install check calls it inside its transaction, rolled back: there it writes nothing.
 */
export function backfillWorkerSlot(db: DatabaseSync, options: { dataDir: string; routine: WorkerRoutine; day: string; slotAt: number; timezone?: string }): boolean {
  const record = routineRunRecord(db, options); if (!record) return false;
  ensureInstallTables(db);
  db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,0,NULL,?,?) ON CONFLICT(routine,slot) DO NOTHING')
    .run(options.routine, options.day, record.startedAt, record.finishedAt ?? record.startedAt);
  return true;
}

/**
 * #418 first install: the Board's back-fill, in ONE transaction. server/index.ts awaits it (WorkerSlots.start) before it
 * listens, so before the installer sees the Board healthy and releases its hold: no worker (Codex's start, the Board's
 * catch-up) can claim a slot between the release and the back-fill. It runs under the hold on purpose: it starts no job,
 * it only records runs that already happened. The transaction itself failing (SQLite busy) throws: nothing is committed.
 * A routine whose records cannot be read (its automation file, a receipt) is NOT back-filled: it is recorded in
 * slot_backfill_pending in the same transaction, so a scheduled start of it is refused (admitWorker: held) until a later
 * pass back-fills it. `routines`: the ones to (re)try. Returns the routines back-filled and the routines still pending.
 */
export function backfillWorkerSlots(db: DatabaseSync, { home, dataDir, now = Date.now(), timezone = boardTimezone(), log = console.error, routines = Object.keys(WORKER_ROUTINES) as WorkerRoutine[] }: {
  home: string; dataDir: string; now?: number; timezone?: string; log?: (line: string) => void; routines?: WorkerRoutine[] }): { filled: WorkerRoutine[]; pending: WorkerRoutine[] } {
  ensureInstallTables(db);
  const day = localDay(now, timezone), filled: WorkerRoutine[] = [], pending: WorkerRoutine[] = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const routine of routines) {
      try {
        const occurrences = workerOccurrences(home, workerAutomation(db, routine), now, timezone);
        if (occurrences.length && !workerSlotTaken(db, routine, day) && backfillWorkerSlot(db, { dataDir, routine, day, slotAt: Math.min(...occurrences), timezone })) filled.push(routine);
      } catch (error) {
        if ((error as { code?: string }).code === 'ERR_SQLITE_ERROR') throw error; // the database itself: the whole pass fails
        log(`#418 first-install back-fill: ${routine} pending: ${error instanceof Error ? error.message : String(error)}`);
        pending.push(routine);
        db.prepare('INSERT INTO slot_backfill_pending(routine,since,reason) VALUES(?,?,?) ON CONFLICT(routine) DO UPDATE SET reason=excluded.reason')
          .run(routine, new Date(now).toISOString(), error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300));
        continue;
      }
      db.prepare('DELETE FROM slot_backfill_pending WHERE routine=?').run(routine);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { filled, pending };
}

/**
 * The one rule for a worker slot (#418), shared by the Board's catch-up and the install check: today's slot of the routine
 * (its day in the Board's zone) that no run was admitted for, whose lock is not held, and whose time is at or before
 * `until` (and not before `from`). Returns that time, or null. With `backfill` (the install check, whose transaction is
 * rolled back), a slot whose scheduled run the routine's own record shows is taken too (backfillWorkerSlot): the check
 * before the first install, over a Board that wrote no admission, then sees what the new Board's one back-fill at its start
 * will write. The Board's ticks do not back-fill: it ran once, at its start (backfillWorkerSlots).
 * The Board starts a slot when `until` is now − 15 minutes, and again every 10 minutes while it stays untaken; the install
 * check asks with `until` = now + 10 minutes, so a slot the Board will (re)start is due there too.
 */
export function pendingWorkerSlot(db: DatabaseSync, { home, dataDir, routine, now, until, from = -Infinity, timezone = boardTimezone(), backfill = false }: {
  home: string; dataDir: string; routine: WorkerRoutine; now: number; until: number; from?: number; timezone?: string; backfill?: boolean }): number | null {
  if (lockHeld(dataDir, routine)) return null;
  // Today's slot; and when the window reaches past midnight (the check's `until` = now + 10 minutes), the next day's too.
  // Never an earlier day: the Board's `until` is in the past, and yesterday's slot is out of its window.
  const automation = workerAutomation(db, routine);
  for (const at of until > now && localDay(until, timezone) !== localDay(now, timezone) ? [now, until] : [now]) {
    const occurrences = workerOccurrences(home, automation, at, timezone), slot = occurrences.find(t => t >= from && t <= until), day = localDay(at, timezone);
    if (slot === undefined || workerSlotTaken(db, routine, day)) continue;
    if (backfill && backfillWorkerSlot(db, { dataDir, routine, day, slotAt: Math.min(...occurrences), timezone })) continue;
    return slot;
  }
  return null;
}

type Exec = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => void;
const detached: Exec = (command, args, options) => { spawn(command, args, { ...options, detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); };
/** The command the Board starts for an untaken slot: the worker's scheduled command, its day passed as the slot. */
export function workerCommand(routine: WorkerRoutine, day: string): string[] {
  const [script, ...args] = WORKER_ROUTINES[routine].command;
  return ['--import', 'tsx', join(root, script), ...args, '--slot', day];
}

export class WorkerSlots {
  private timer: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private launched = new Map<string, number>();
  /** The back-fill's first transaction committed; `pending`: the routines whose records could not be read yet. */
  private committed = false;
  private pending = new Set<WorkerRoutine>();
  constructor(private db: DatabaseSync, private options: { home: string; dataDir: string; exec?: Exec; env?: NodeJS.ProcessEnv; timezone?: () => string; log?: (line: string) => void }) {}
  /**
   * Resolves once the first-install back-fill has COMMITTED (backfillWorkerSlots), hold or not; server/index.ts awaits it
   * before it listens, so the installer, which releases its hold only on a healthy Board, never releases before it. A busy
   * database is retried every `retryMs`; past `deadlineMs` the promise rejects and the Board's start fails loudly (the
   * installer then restores the previous Board). Then a tick now and every minute.
   */
  start(now?: number, { retryMs = 1000, deadlineMs = 120_000 }: { retryMs?: number; deadlineMs?: number } = {}): Promise<void> {
    if (this.timer) return Promise.resolve();
    const begun = Date.now(), log = this.options.log ?? console.error;
    return new Promise((resolve, reject) => {
      const attempt = () => {
        this.retry = null;
        try { this.backfill(now ?? Date.now()); }
        catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log(`#418 first-install back-fill failed: ${message}`);
          if (Date.now() - begun >= deadlineMs) { reject(new Error(`#418 first-install back-fill did not commit in ${deadlineMs} ms: ${message}. The Board does not start.`)); return; }
          this.retry = setTimeout(attempt, retryMs); return;
        }
        if (this.timer) { resolve(); return; }
        const beat = (at = Date.now()) => { try { this.tick(at); } catch { /* Retried in a minute. */ } };
        beat(now ?? Date.now()); this.timer = setInterval(() => beat(), 60_000).unref();
        resolve();
      };
      attempt();
    });
  }
  /** The back-fill: all routines until one pass commits, then only the pending ones. Throws when the pass cannot commit. */
  private backfill(now: number) {
    if (this.committed && !this.pending.size) return;
    const { pending } = backfillWorkerSlots(this.db, { home: this.options.home, dataDir: this.options.dataDir, now, timezone: this.options.timezone?.() ?? boardTimezone(), log: this.options.log,
      routines: this.committed ? [...this.pending] : undefined });
    this.committed = true; this.pending = new Set(pending);
  }
  stop() { if (this.timer) clearInterval(this.timer); if (this.retry) clearTimeout(this.retry); this.timer = null; this.retry = null; }
  /** Starts each untaken slot of today whose time is 15 minutes past. Returns what it started. Nothing before the back-fill committed, nor for a routine still pending. */
  tick(now = Date.now()): string[] {
    try { this.backfill(now); } catch (error) { (this.options.log ?? console.error)(`#418 first-install back-fill failed: ${error instanceof Error ? error.message : String(error)}`); }
    if (!this.committed || activeHold(this.db)) return [];
    const timezone = this.options.timezone?.() ?? boardTimezone(), day = localDay(now, timezone), started: string[] = [];
    // Each routine on its own: one unreadable automation file never stops the others (the error is logged).
    for (const routine of Object.keys(WORKER_ROUTINES) as WorkerRoutine[]) try {
      if (this.pending.has(routine)) continue;
      if (pendingWorkerSlot(this.db, { home: this.options.home, dataDir: this.options.dataDir, routine, now, until: now - WORKER_CATCH_UP_GRACE_MS, timezone }) === null) continue;
      const key = `${routine}@${day}`, last = this.launched.get(key);
      if (last !== undefined && now - last < RETRY_MS) continue;
      this.launched.set(key, now);
      (this.options.exec ?? detached)(process.execPath, workerCommand(routine, day), { cwd: root, env: { ...(this.options.env ?? process.env), MASTER_BOARD_DATA_DIR: this.options.dataDir, MASTER_BOARD_DEMO: '0' } });
      started.push(key);
    } catch (error) { (this.options.log ?? console.error)(`#418 worker catch-up: ${routine} skipped: ${error instanceof Error ? error.message : String(error)}`); }
    return started;
  }
}
