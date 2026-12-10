import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * #418: an install (or a restart) never cuts a job that runs.
 * 1. It takes the install hold, a row in the Board's database (scripts/install-hold-cli.ts → server/install-hold.ts),
 *    in one transaction. A second install or restart is refused while the first one's process lives. While the hold is
 *    there, no job starts: each job's start checks it in the same transaction. A refused start writes nothing: its slot
 *    stays untaken, and the scheduler runs it once after the restart, while it is inside its window. No process waits.
 *    A database busy beyond its timeout refuses the install (the hold is never skipped).
 * 2. With the hold taken, it reads every job at its source (scripts/install-check.ts): running passes and workers,
 *    slots the scheduler would start now, and slots due within 10 minutes. A row whose process is gone holds nothing.
 * 3. Nothing running or due: it goes on, holding the hold, until the new Board answers; the release deletes only its own
 *    hold. Something: it releases and refuses, naming each job and since when. The check failing (a busy database
 *    included) is a refusal too, also with --force: an install never stops the Board without the job inventory.
 *    `--after-jobs`: it releases, waits 30 s (never holding the hold while it waits), and checks again (3 hours at most).
 *    `--force`: with the inventory read, it goes on and writes what it cuts to the install log. It also clears a hold
 *    whose holder cannot be confirmed (naming it); a confirmed live holder is never cleared.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const clock = iso => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const minutes = (iso, now) => Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));

export function describe(check, now = Date.now()) {
  return [
    ...check.running.map(job => job.since ? `${job.title} is running since ${clock(job.since)} (${minutes(job.since, now)} min)` : `${job.title} is running`),
    ...check.due.map(job => Date.parse(job.at) <= now ? `${job.title} is due now` : `${job.title} starts at ${clock(job.at)}`),
  ];
}

/** One call to the hold command; any failure throws (an install never goes on without its hold). */
function holdCommand(args, { run = spawnSync, node = process.execPath } = {}) {
  const result = run(node, ['--import', 'tsx', join(root, 'scripts/install-hold-cli.ts'), ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.error || result.status !== 0) throw new Error(`Not installed: the install hold could not be taken (${(result.stderr || result.error?.message || `exit ${result.status}`).trim().split('\n').at(-1)}). Nothing was stopped.`);
  return JSON.parse(result.stdout);
}

/**
 * Takes the install hold for this process, or throws the refusal. Returns the release, which removes only this hold.
 * `say` names a hold that --force cleared.
 */
export function acquireInstallLock(dataDir, action, { pid = process.pid, force = false, say = console.log, run } = {}) {
  const result = holdCommand(['acquire', '--data', dataDir, '--pid', String(pid), '--action', action, ...(force ? ['--force'] : [])], { run });
  if (!result.ok) {
    const who = `process ${result.holder.pid}${result.holder.host ? ` on ${result.holder.host}` : ''}, since ${clock(result.holder.since)}`;
    if (result.reason === 'live') throw new Error(`Not installed: another ${result.holder.action} is running (${who}). Nothing was stopped.`);
    throw new Error(`Not installed: an install hold cannot be confirmed (${who}): its process may be gone. If no install or restart runs, pass --force to clear it. Nothing was stopped.`);
  }
  if (result.cleared) say(`Cleared the install hold of process ${result.cleared.pid} (${result.cleared.action}, since ${clock(result.cleared.since)}): its identity could not be confirmed.`);
  let released = false;
  return () => { if (released) return; released = true; try { holdCommand(['release', '--data', dataDir, '--token', result.token], { run }); } catch { /* A hold left behind holds nothing once this process is gone. */ } };
}

/** The check at the source, with this checkout's code. Any failure throws (and so refuses). */
export function runCheck({ root, dataDir, home, boardRunning = true, run = spawnSync, node = process.execPath }) {
  const result = run(node, ['--import', 'tsx', join(root, 'scripts/install-check.ts'), '--data', dataDir, '--home', home, ...(boardRunning ? [] : ['--board-stopped'])], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  if (result.error || result.status !== 0) throw new Error((result.stderr || result.error?.message || `exit ${result.status}`).trim().split('\n').at(-1));
  const check = JSON.parse(result.stdout);
  if (!Array.isArray(check?.running) || !Array.isArray(check?.due) || !Array.isArray(check?.stale)) throw new Error('INSTALL_CHECK_INVALID');
  return check;
}

/**
 * Resolves with the lock's release when the install may go on (the caller releases it once the new Board answers);
 * throws the refusal otherwise, with the lock released.
 */
export async function guardJobs({ args, check, lock, log = () => {}, say = console.log, pause = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), everyMs = 30_000, limitMs = 3 * 60 * 60_000 }) {
  const until = now() + limitMs;
  for (;;) {
    const release = lock();
    let result = null, failure = null;
    try { result = check(); } catch (error) { failure = error instanceof Error ? error.message : String(error); }
    const names = failure ? [`the job check failed (${failure})`] : describe(result, now());
    if (result?.stale.length) say(`Not holding the install (process gone): ${result.stale.map(job => `${job.title} (${job.source})`).join('; ')}.`);
    if (!failure && !names.length) return { cut: [], release };
    if (!failure && args.includes('--force')) {
      log(`${new Date(now()).toISOString()} --force: installed while ${names.join('; ')}`);
      say(`Installing with --force. Cut: ${names.join('; ')}.`);
      return { cut: names, release };
    }
    release();
    if (!args.includes('--after-jobs')) throw new Error(failure
      ? `Not installed: ${names.join('; ')}. Nothing was stopped. Without the job list, --force stops nothing either; try again, or pass --after-jobs to wait.`
      : `Not installed: ${names.join('; ')}. Nothing was stopped. Install after it ends, or pass --after-jobs to wait (--force cuts it).`);
    if (now() > until) throw new Error(`Not installed: still waiting after 3 hours: ${names.join('; ')}. Nothing was stopped.`);
    say(`Waiting: ${names.join('; ')}.`);
    await pause(everyMs);
  }
}
