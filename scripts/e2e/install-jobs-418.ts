import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { hostname } from 'node:os';
// @ts-expect-error: a plain ES module script without types.
import { acquireInstallLock, guardJobs, runCheck } from '../install-jobs.mjs';

/*
 * #418 on a throwaway Board: a fake long reader pass runs (a running row owned by this live process).
 * - The Board's read-only endpoint and the install's own check (scripts/install-check.ts, run as a child process on
 *   the bench's data folder) both name it.
 * - The guard takes the install hold (a row in the bench Board's database), refuses with the job's name and start time, and releases it.
 * - While the hold is there, the bench Board's reader starts nothing.
 * - With --after-jobs it waits and goes on once the pass ends, still holding it.
 * No launchd, no real Board, no real job: everything points at the bench's temporary HOME.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/install-jobs-418.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const root = resolve(import.meta.dirname, '../..');
const { Bench } = await import('../chat-bench/server');
const { currentScheduleSlot } = await import('../../server/workflow-schedule');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: true } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831', 'never the real Board');
const dataDir: string = bench.service.runtime.dataDir;
assert.ok(dataDir.startsWith(home), 'the bench data folder is under the bench HOME');
const db = bench.service.store.db;
const checks: string[] = [];
const check = () => runCheck({ root, dataDir, home });
const lock = () => acquireInstallLock(dataDir, 'install');
type Job = { id: string; since: string };
// The bench runs no scheduler: record the reader's current slot as taken, as the Board's scheduler does each minute.
const schedule = bench.service.workflowSettings.get('reader').settings.schedule;
db.prepare('INSERT OR REPLACE INTO workflow_schedule_state VALUES(?,?,?)').run('reader', currentScheduleSlot(schedule, Date.now()), Date.now());
try {
  assert.deepEqual(check().running, []); assert.deepEqual(check().due, []);
  const startedAt = new Date(Date.now() - 18 * 60_000).toISOString();
  db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('bench-pass', process.pid, 'running', JSON.stringify({ id: 'bench-pass', trigger: 'night', status: 'running', startedAt }));
  const seen = await (await fetch(`${bench.base}/api/install/jobs`)).json();
  assert.deepEqual(seen.running.map((job: Job) => [job.id, job.since]), [['reader', startedAt]]);
  assert.deepEqual(check().running.map((job: Job) => [job.id, job.since]), [['reader', startedAt]]);
  checks.push('the Board endpoint and the install check name the running reader pass and its start time');
  await assert.rejects(guardJobs({ args: [], lock, check, say: () => {} }), (error: Error) => { assert.match(error.message, /^Not installed: Reader is running since \d\d:\d\d \(18 min\)\. Nothing was stopped\./); return true; });
  checks.push('the install refuses, naming the job and since when, and releases its hold');
  const release = lock();
  await assert.rejects(bench.service.personalReaderJobs.run('bench-manual', 'manual'), /INSTALL_IN_PROGRESS/);
  release();
  checks.push('while the install hold is there, the Board starts no reader pass');
  let waits = 0;
  const waited = await guardJobs({ args: ['--after-jobs'], lock, check, say: () => {}, everyMs: 200, pause: async (ms: number) => {
    waits++;
    if (waits === 3) db.prepare("UPDATE personal_reader_jobs SET status='complete',payload=? WHERE id='bench-pass'").run(JSON.stringify({ id: 'bench-pass', trigger: 'night', status: 'complete', startedAt, finishedAt: new Date().toISOString() }));
    await new Promise(r => setTimeout(r, ms));
  } });
  assert.deepEqual(waited.cut, []); assert.ok(waits >= 3);
  await assert.rejects(bench.service.personalReaderJobs.run('bench-manual', 'manual'), /INSTALL_IN_PROGRESS/, 'the hold stays until the new Board answers');
  waited.release();
  checks.push('--after-jobs waits until the pass ends, then goes on holding the hold');
  // A hold whose installer cannot be confirmed, 20 minutes old: the Board reports it (Today and Workflows show it in red).
  assert.deepEqual((await (await fetch(`${bench.base}/api/install/hold`)).json()).blocked, null);
  db.prepare('INSERT INTO install_hold VALUES(1,?,?,?,?,?,?)').run('stale', process.pid, null, hostname(), 'install', new Date(Date.now() - 20 * 60_000).toISOString());
  const blocked = (await (await fetch(`${bench.base}/api/install/hold`)).json()).blocked;
  assert.equal(blocked?.pid, process.pid);
  await assert.rejects(Promise.resolve().then(() => lock()), /cannot be confirmed .* pass --force to clear it/);
  db.prepare('DELETE FROM install_hold').run();
  checks.push('a hold that cannot be confirmed is reported after 15 minutes, and refused without --force');
  console.log(JSON.stringify({ checks }, null, 2));
} finally { await bench.stop(); }
