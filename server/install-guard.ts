import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RoutineId } from '../shared/workflow-details';
import type { WorkflowSchedule } from '../shared/workflow-settings';
import { nextScheduledAt, scheduleDecision } from './workflow-schedule';
import { identityOf } from './install-hold';
import { WORKER_ROUTINES, pendingWorkerSlot, type WorkerRoutine } from './worker-slots';
import { hostname } from 'node:os';

/*
 * #418: what an install (or a restart) must not cut, read at each job's own source, never from the Workflows list:
 * - running: a reader pass row, a Coach or Tutor run row, and the brief, recall and course worker locks, each only
 *   while its process lives. Whether the routine is enabled does not matter: a disabled routine can still finish a pass.
 * - due: a reader or Coach slot the scheduler would start now (untaken, inside its window: its own rule), or one that
 *   starts within 10 minutes; a worker slot (brief, weekly review, recall, course) that the Board's own catch-up rule
 *   (worker-slots.ts pendingWorkerSlot) will start within 10 minutes: never admitted today, its time 10 minutes ahead
 *   or earlier. With the Board stopped, only until 5 minutes after its time (Codex's own start).
 * - stale: a row or a lock whose process is gone. It never holds an install; it is named so it can be cleaned.
 * The teaching review (Codex), the memory consolidation and the watch (launchd) run outside the Board: not read here.
 * Any error reading a source throws: the caller refuses the install (a failed check is never a pass).
 */
export const INSTALL_DUE_WINDOW_MS = 10 * 60_000;
/** With the Board stopped, a worker slot is due only while Codex may still start it: up to 5 minutes after its time. */
const CODEX_START_MS = 5 * 60_000;
const TITLES: Record<string, string> = { 'newsroom-weekly': 'Weekly news review', reader: 'Reader', coach: 'Coach', tutor: 'Tutor', editor: 'Skills editor', 'morning-brief': 'Morning brief', 'work-recall': 'Work recall', 'evening-course': 'Evening course' };

export interface InstallJob { id: RoutineId; title: string; since: string | null; at: string | null; source: string }
export interface InstallCheck { observedAt: string; running: InstallJob[]; due: InstallJob[]; stale: InstallJob[] }
/** `boardRunning`: false when the service is stopped. A stopped Board takes no slot, so its slots hold nothing. */
/** `busyMs`: how long the check waits for the database's write lock; past it, the check throws and the install refuses. */
export interface InstallSources { dataDir: string; home: string; now?: number; alive?: (pid: number) => boolean; boardRunning?: boolean; busyMs?: number }

const processAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; } };
/** `routine`: the worker's own name when it differs from its Board routine (the weekly review is part of the brief). */
const job = (id: RoutineId, source: string, since: string | null = null, at: string | null = null, routine: string = id): InstallJob => ({ id, title: TITLES[routine] ?? TITLES[id] ?? id, since, at, source });

export function installCheckAtSource({ dataDir, home, now = Date.now(), alive = processAlive, boardRunning = true, busyMs = 15_000 }: InstallSources): InstallCheck {
  const running: InstallJob[] = [], due: InstallJob[] = [], stale: InstallJob[] = [];
  const path = join(dataDir, 'board.sqlite'), workerDue: { routine: WorkerRoutine; at: number }[] = [];
  if (existsSync(path)) {
    // The same write lock every job takes to start (BEGIN IMMEDIATE), taken after the install hold: a start either
    // committed before this read (and is seen) or runs after it (and sees the hold: refused, its slot stays untaken). No write:
    // the slot rows back-filled from a routine's own record (worker-slots.ts backfillWorkerSlot) are rolled back below.
    const db = new DatabaseSync(path);
    try {
      db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(busyMs))}`);
      db.exec('BEGIN IMMEDIATE');
      const has = (table: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
      if (has('personal_reader_jobs')) for (const row of db.prepare("SELECT id,owner_pid,payload FROM personal_reader_jobs WHERE status='running'").all() as { id: string; owner_pid: number; payload: string }[]) {
        const since = JSON.parse(row.payload).startedAt ?? null;
        (alive(row.owner_pid) ? running : stale).push(job('reader', `personal_reader_jobs ${row.id}`, since));
      }
      // Workers admitted in one transaction with the install hold (server/install-hold.ts), whatever their lock files say.
      if (has('slot_admissions')) for (const row of db.prepare('SELECT routine,slot,pid,started,at FROM slot_admissions WHERE finished_at IS NULL').all() as { routine: string; slot: string; pid: number; started: number | null; at: string }[]) {
        const id = (row.routine.startsWith('newsroom-') ? 'morning-brief' : row.routine) as RoutineId;
        (alive(row.pid) && identityOf(row.pid, row.started, hostname()) !== 'gone' ? running : stale).push(job(id, `slot_admissions ${row.routine}@${row.slot}`, row.at, null, row.routine));
      }
      // The worker slots, by the Board's own rule (worker-slots.ts pendingWorkerSlot), within the next 10 minutes. A running
      // Board (re)starts an untaken slot by itself; a stopped one does not, so then only Codex's own start counts.
      for (const routine of Object.keys(WORKER_ROUTINES) as WorkerRoutine[]) {
        const at = pendingWorkerSlot(db, { home, dataDir, routine, now, until: now + INSTALL_DUE_WINDOW_MS, from: boardRunning ? -Infinity : now - CODEX_START_MS, backfill: true });
        if (at !== null) workerDue.push({ routine, at });
      }
      if (has('personal_agent_runs')) for (const row of db.prepare("SELECT id,role,payload FROM personal_agent_runs WHERE status='running'").all() as { id: string; role: string; payload: string }[]) {
        const run = JSON.parse(row.payload) as { ownerPid?: number; startedAt?: string };
        (Number.isSafeInteger(run.ownerPid) && alive(run.ownerPid!) ? running : stale).push(job(row.role as RoutineId, `personal_agent_runs ${row.id}`, run.startedAt ?? null));
      }
      const settings = (id: string) => has('workflow_settings_changes') ? (db.prepare('SELECT payload FROM workflow_settings_changes WHERE workflow_id=? ORDER BY version DESC LIMIT 1').get(id) as { payload: string } | undefined) : undefined;
      const prior = (id: string) => has('workflow_schedule_state') ? db.prepare('SELECT last_slot FROM workflow_schedule_state WHERE id=?').get(id) as { last_slot: string } | undefined : undefined;
      for (const id of boardRunning ? ['reader', 'coach'] as const : []) {
        const row = settings(id); if (!row) continue;
        const after = JSON.parse(row.payload).after as { enabled?: boolean; schedule?: WorkflowSchedule } | undefined;
        if (!after?.enabled || !after.schedule || after.schedule.kind === 'manual') continue;
        // The scheduler's own rule (server/workflow-schedule.ts) at its next tick: an untaken slot inside its window starts
        // (the 03:00 slot at 03:00:05, or held by an install). Once its start took it, or the clock skipped it, it is not due.
        const last = prior(id);
        if (scheduleDecision(last, after.schedule, now).run) { due.push(job(id, `workflow_schedule_state ${id}`, null, new Date(now).toISOString())); continue; }
        // The next slot within the check's own horizon, 10 minutes, for every schedule. A routine every 10 minutes or less
        // always has one: it holds every install (refused, or waited for with --after-jobs; --force cuts it).
        const window = INSTALL_DUE_WINDOW_MS;
        const next = nextScheduledAt(after.schedule, now);
        if (next && Date.parse(next) - now <= window && scheduleDecision({ last_slot: last?.last_slot ?? '' }, after.schedule, Date.parse(next)).run) due.push(job(id, `workflow_settings ${id}`, null, next));
      }
    } finally { try { db.exec('ROLLBACK'); } catch { /* Not started. */ } db.close(); }
  }
  for (const routine of Object.keys(WORKER_ROUTINES) as WorkerRoutine[]) {
    const parts = [...WORKER_ROUTINES[routine].lock], file = join(dataDir, ...parts), id = (routine === 'newsroom-weekly' ? 'morning-brief' : routine) as RoutineId;
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    let lock: { pid?: number; startedAt?: string };
    // Unknown ownership is never permission to cut a worker. Known limit: a reused pid reads as running, so the check
    // refuses (the safe side); it never reads a running owner as free.
    try { lock = JSON.parse(raw); } catch { running.push(job(id, `${parts.join('/')} (unreadable)`, new Date(statSync(file).mtimeMs).toISOString(), null, routine)); continue; }
    const since = typeof lock.startedAt === 'string' ? lock.startedAt : new Date(statSync(file).mtimeMs).toISOString();
    (Number.isSafeInteger(lock.pid) && alive(lock.pid!) ? running : stale).push(job(id, parts.join('/'), since, null, routine));
  }
  for (const { routine, at } of workerDue) {
    const id = (routine === 'newsroom-weekly' ? 'morning-brief' : routine) as RoutineId;
    if (!running.some(item => item.title === (TITLES[routine] ?? TITLES[id]))) due.push(job(id, `automation ${WORKER_ROUTINES[routine].automation ?? 'weekly news review'}`, null, new Date(at).toISOString(), routine));
  }
  // One line per job: a worker seen by its lock file and by its admission row is one job.
  const once = (list: InstallJob[]) => list.filter((item, at) => list.findIndex(other => other.id === item.id && other.title === item.title) === at);
  return { observedAt: new Date(now).toISOString(), running: once(running), due: once(due).filter(item => !running.some(other => other.id === item.id && other.title === item.title)), stale };
}
