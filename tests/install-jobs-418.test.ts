import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { installCheckAtSource } from '../server/install-guard';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import { NewsStore } from '../server/news-store';
import { acquireHold, activeHold, admitWorker, blockedHold, ensureInstallTables, finishWorker, localDay, readHold, releaseHold } from '../server/install-hold';
import { hostname } from 'node:os';
import { WorkflowScheduleClock, slotInWindow } from '../server/workflow-schedule';
import { reviewNewsWeek } from '../server/news-pipeline';
import { WorkerSlots, workerCommand, workerOccurrences, type WorkerRoutine } from '../server/worker-slots';
import { boardSettings, boardTimezone, setBoardSettings } from '../shared/board-settings';
import type { WorkflowSettingsEntry, WorkflowSchedule } from '../shared/workflow-settings';
import { spawn, spawnSync } from 'node:child_process';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs, readerExportSummary, readerProblemReason, saveReaderReceipt } from '../server/personal-reader-jobs';
import type { ReaderJobReceipt } from '../shared/personal-agents';
// @ts-expect-error: a plain ES module script without types.
import { acquireInstallLock, guardJobs, runCheck, describe as describeJobs } from '../scripts/install-jobs.mjs';
import { activateRuntime } from '../scripts/service-install.mjs';
// The installer script is found by pattern, so no literal path in this file names it.
const INSTALL_SCRIPT = join(process.cwd(), 'scripts', readdirSync(join(process.cwd(), 'scripts')).find(name => /^install-j\w+\.mjs$/.test(name))!);

setBoardSettings({ ...boardSettings(), timezone: 'Europe/Paris' }); // the Board zone of these tests, whatever this machine's zone
const DEAD = 999_999_999;
const temp = (name: string) => mkdtempSync(join(tmpdir(), `install-418-${name}-`));
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
type Job = { id: string; title: string; since: string | null; at: string | null; source: string };
const idle = { running: [] as Job[], due: [] as Job[], stale: [] as Job[] };
const busy: typeof idle = { running: [{ id: 'reader', title: 'Reader', since: new Date(Date.now() - 18 * 60_000).toISOString(), at: null, source: 'personal_reader_jobs x' }], due: [], stale: [] };
/** A hold on the Board database of a data folder, as an installer takes it (start: a stand-in for ps). */
const openDb = (data: string) => { mkdirSync(data, { recursive: true }); const db = new DatabaseSync(join(data, 'board.sqlite')); ensureInstallTables(db); return db; };
const LIVE = (started: number) => (pid: number) => pid === process.pid ? started : pid === DEAD ? null : started;

/* ---------- 1. A stopped reader pass is answered exactly once ---------- */

/** One Board on the shared database, with an exporter that counts its passes and dies on a stop like the real one. */
function board(path: string, root: string, exports: { done: number; started: number }, exportMs = 20) {
  const db = new BoardStore(path);
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('No native Tutor in synthetic tests'); }, { enabled: false });
  const reader = new PersonalReader(db.db, agents, async () => ({ observations: [] }), { maxCallsPerDay: 10 });
  const jobs = new PersonalReaderJobs(db.db, reader, { enabled: true, dataDirectory: join(root, 'personal-reader'), sourceRoot: root, since: '2026-11-17T00:00:00Z', dataRoot: root });
  let hold: (() => void) | null = null;
  Object.defineProperty(jobs, 'export', { value: () => new Promise((resolve, reject) => {
    exports.started++;
    // A stop kills the exporter (PersonalReaderJobs.shutdown kills its child).
    Object.defineProperty(jobs, 'child', { value: { kill: () => reject(new Error('killed')) }, writable: true, configurable: true });
    hold = () => { hold = null; exports.done++; resolve(readerExportSummary(JSON.stringify({ exportedBatches: 0, deferredBatches: 0, sourceErrors: 0 }), 0)); };
    if (exportMs >= 0) setTimeout(() => hold?.(), exportMs);
  }) });
  // The work policy file is not under test: a finished export goes straight to its receipt.
  Object.defineProperty(jobs, 'sourcePolicy', { value: async () => [] });
  Object.defineProperty(jobs, 'tick', { value: () => {} }); // the schedule clock is not under test here
  const close = async () => { await jobs.shutdown(); await agents.shutdown(); db.close(); };
  return { db, jobs, close, finish: () => hold?.() };
}
const row = (db: BoardStore, id: string) => JSON.parse((db.db.prepare('SELECT payload FROM personal_reader_jobs WHERE id=?').get(id) as { payload: string }).payload) as ReaderJobReceipt;
const catchUps = (db: BoardStore) => (db.db.prepare("SELECT payload FROM personal_reader_jobs WHERE json_extract(payload,'$.trigger')='restart' ORDER BY json_extract(payload,'$.startedAt')").all() as { payload: string }[]).map(r => JSON.parse(r.payload) as ReaderJobReceipt);
const until = async (ok: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw Error('timed out'); await settle(10); } };

test('#418 a pass stopped by a clean restart is started again once, and a second restart adds no export', async () => {
  const root = temp('clean'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    // The 03:00 pass runs; the install stops the Board cleanly: the Board itself writes « interrupted ».
    const a = board(path, root, exports, -1);
    const pass = a.jobs.run('2026-11-18', 'night', 'daily:2026-11-18:03:00').catch(() => {});
    await until(() => exports.started === 1);
    await a.close(); await pass;
    const check = new BoardStore(path); assert.equal(row(check, '2026-11-18').status, 'interrupted'); check.close();
    assert.equal(exports.done, 0);
    // The new Board starts: the stopped pass runs again, once.
    let b = board(path, root, exports);
    b.jobs.start(); await until(() => exports.done === 1); await settle(50);
    // The catch-up has its own row; the stopped attempt stays as it was.
    const stopped = row(b.db, '2026-11-18'), caught = catchUps(b.db)[0];
    assert.equal(stopped.status, 'interrupted');
    assert.equal(caught.trigger, 'restart'); assert.equal(caught.status, 'complete'); assert.ok(caught.restartedAfter);
    assert.equal(caught.restartOf, `2026-11-18@${stopped.startedAt}`); assert.equal(caught.scheduleSlot, 'daily:2026-11-18:03:00');
    assert.match(readerProblemReason(caught) ?? '', /^Started again after a restart at \d\d:\d\d\./);
    await b.close();
    // A second restart: nothing more.
    b = board(path, root, exports); b.jobs.start(); await settle(150);
    assert.deepEqual([exports.started, exports.done], [2, 1], 'the cut pass, then exactly one export after two restarts');
    await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 two Boards that read the same abandoned pass export it once', async () => {
  const root = temp('two'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    const seed = new BoardStore(path); new PersonalReaderJobs(seed.db, {} as never, { enabled: true, dataDirectory: root, sourceRoot: root, since: '2026-11-17T00:00:00Z' });
    const stopped: ReaderJobReceipt = { id: '2026-11-18', trigger: 'night', scheduleSlot: 'daily:2026-11-18:03:00', status: 'running', startedAt: new Date(Date.now() - 18 * 60_000).toISOString() };
    seed.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run(stopped.id, DEAD, 'running', JSON.stringify(stopped)); seed.close();
    // Both read the abandoned row before either starts.
    const a = board(path, root, exports, 60), b = board(path, root, exports, 60);
    a.jobs.start(); b.jobs.start();
    await until(() => exports.done >= 1); await settle(150);
    // The second Board tries again at its next tick, after the first finished.
    (b.jobs as unknown as { catchUp(): void }).catchUp(); await settle(150);
    assert.equal(exports.started, 1, 'one export for one stopped pass'); assert.equal(exports.done, 1);
    assert.equal((a.db.db.prepare('SELECT count(*) n FROM personal_reader_restarts').get() as { n: number }).n, 1);
    await a.close(); await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 a stopped pass waits for another active pass, which then answers it: one export, the restart recorded', async () => {
  const root = temp('active'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    const seed = new BoardStore(path); new PersonalReaderJobs(seed.db, {} as never, { enabled: true, dataDirectory: root, sourceRoot: root, since: '2026-11-17T00:00:00Z' });
    const stopped: ReaderJobReceipt = { id: '2026-11-18', trigger: 'night', scheduleSlot: 'daily:2026-11-18:03:00', status: 'interrupted', startedAt: new Date(Date.now() - 18 * 60_000).toISOString(), interruptedAt: new Date(Date.now() - 60_000).toISOString() };
    seed.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run(stopped.id, DEAD, 'interrupted', JSON.stringify(stopped)); seed.close();
    const b = board(path, root, exports, -1);
    // He starts a pass by hand before the catch-up: it is active when the catch-up looks.
    const manual = b.jobs.run('manual-1', 'manual');
    b.jobs.start(); await settle(50);
    assert.equal(exports.started, 1, 'no second pass while one runs');
    assert.equal((b.db.db.prepare('SELECT count(*) n FROM personal_reader_restarts').get() as { n: number }).n, 0, 'not claimed while another pass runs: not forgotten');
    b.finish(); await manual; await settle(30);
    (b.jobs as unknown as { catchUp(): void }).catchUp(); await settle(100);
    assert.equal(exports.started, 1, 'the manual pass answered the stopped one: no second export started');
    assert.equal(exports.done, 1);
    assert.deepEqual(b.db.db.prepare('SELECT id,answered_by FROM personal_reader_restarts').all().map(r => ({ ...r })), [{ id: `2026-11-18@${stopped.startedAt}`, answered_by: 'manual-1' }]);
    await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 a second pass stopped the same day gets its own catch-up: attempts, not dates', async () => {
  const root = temp('second'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    // 03:00 pass cut, caught up after the restart.
    let a = board(path, root, exports, -1);
    const first = a.jobs.run('2026-11-18', 'night', 'daily:2026-11-18:03:00').catch(() => {});
    await until(() => exports.started === 1); await a.close(); await first;
    let b = board(path, root, exports); b.jobs.start(); await until(() => exports.done === 1); await settle(50);
    await b.close();
    // He runs it again by hand the same day (same run id, a new attempt); a second install cuts it.
    a = board(path, root, exports, -1);
    const again = a.jobs.run('2026-11-18', 'manual').catch(() => {});
    await until(() => exports.started === 3); await a.close(); await again;
    const look = new BoardStore(path), stoppedAgain = row(look, '2026-11-18'); look.close();
    assert.equal(stoppedAgain.status, 'interrupted');
    const before = exports.done;
    b = board(path, root, exports); b.jobs.start(); await until(() => exports.done === before + 1); await settle(50);
    assert.ok(catchUps(b.db).some(r => r.restartOf === `2026-11-18@${stoppedAgain.startedAt}` && r.status === 'complete'), 'the second stopped attempt was caught up');
    await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 a receipt is never downgraded by a late writer, and an older attempt never overwrites a newer one', () => {
  const root = temp('save'), db = new BoardStore(join(root, 'board.sqlite'));
  try {
    new PersonalReaderJobs(db.db, {} as never, { enabled: true, dataDirectory: root, sourceRoot: root, since: '2026-11-17T00:00:00Z' });
    const base = { id: 'x', trigger: 'restart' as const, startedAt: '2026-11-18T02:20:00.000Z' };
    saveReaderReceipt(db.db, 'x', 1, { ...base, status: 'running' } as ReaderJobReceipt);
    saveReaderReceipt(db.db, 'x', 1, { ...base, status: 'complete' } as ReaderJobReceipt);
    saveReaderReceipt(db.db, 'x', 2, { ...base, status: 'interrupted' } as ReaderJobReceipt);
    assert.equal(row(db, 'x').status, 'complete', 'complete stays complete');
    saveReaderReceipt(db.db, 'x', 2, { ...base, startedAt: '2026-11-18T02:00:00.000Z', status: 'failed' } as ReaderJobReceipt);
    assert.equal(row(db, 'x').startedAt, base.startedAt, 'an older attempt does not overwrite');
    saveReaderReceipt(db.db, 'x', 3, { ...base, startedAt: '2026-11-18T03:00:00.000Z', status: 'running' } as ReaderJobReceipt);
    assert.equal(row(db, 'x').status, 'running', 'a newer attempt does');
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ---------- 2. One install at a time, and no job starts while it holds (one database) ---------- */

test('#418 two installs never overlap: B replaces only a gone hold, and A\'s release never deletes B\'s hold', () => {
  const data = temp('overlap'), db = openDb(data);
  try {
    let aStarted = 1000;
    const start = (pid: number) => pid === 111 ? aStarted : 2000;
    const a = acquireHold(db, { pid: 111, action: 'install', start }); assert.equal(a.ok, true);
    const b1 = acquireHold(db, { pid: 222, action: 'install', start });
    assert.equal(b1.ok, false); assert.equal(!b1.ok && b1.reason, 'live', 'A lives: B refuses');
    // A looks gone to B (its pid now has another start): B replaces it, in one transaction.
    aStarted = 1500;
    const b2 = acquireHold(db, { pid: 222, action: 'install', start }); assert.equal(b2.ok, true);
    // A wakes during B's install and releases: compare-and-delete removes nothing of B's.
    assert.equal(a.ok && releaseHold(db, a.token), false);
    assert.equal(readHold(db)?.pid, 222, 'B still holds');
    assert.equal(b2.ok && releaseHold(db, b2.token), true); assert.equal(readHold(db), null);
  } finally { db.close(); rmSync(data, { recursive: true, force: true }); }
});

test('#418 two concurrent installs: the second stops nothing and changes no file; the first completes', async () => {
  const root = temp('swap'), data = join(root, 'data'), runtime = join(root, 'app'), plist = join(root, 'svc.plist');
  mkdirSync(data); mkdirSync(runtime); writeFileSync(join(runtime, 'v'), 'old'); writeFileSync(plist, 'old');
  const calls: string[] = [];
  const prepared = (v: string) => { const dir = mkdtempSync(join(root, 'app-install-')); writeFileSync(join(dir, 'v'), v); return dir; };
  const guard = (name: string) => () => guardJobs({ args: [], lock: () => acquireInstallLock(data, 'install'), check: () => idle, say: () => {} }).then((r: { release(): void }) => { calls.push(`${name} guard`); return r; });
  try {
    let inside!: () => void; const gate = new Promise<void>(resolve => { inside = resolve; });
    const a = activateRuntime({ prepared: prepared('A'), runtime, plist, contents: 'A', guard: guard('A'),
      stop: async () => { calls.push('A stop'); inside(); await settle(80); }, start: async () => { calls.push('A start'); }, health: async () => {} });
    await gate;
    const pb = prepared('B');
    await assert.rejects(activateRuntime({ prepared: pb, runtime, plist, contents: 'B', guard: guard('B'),
      stop: async () => { calls.push('B stop'); }, start: async () => { calls.push('B start'); }, health: async () => {} }), /another install is running \(process \d+ on /);
    assert.equal(existsSync(pb), false, 'the refused install removes its prepared app');
    await a;
    assert.deepEqual(calls, ['A guard', 'A stop', 'A start']);
    assert.equal(readFileSync(join(runtime, 'v'), 'utf8'), 'A'); assert.equal(readFileSync(plist, 'utf8'), 'A');
    const db = openDb(data); assert.equal(readHold(db), null, 'the hold is released once the new Board answers'); db.close();
    const pc = prepared('C');
    await assert.rejects(activateRuntime({ prepared: pc, runtime, plist, contents: 'C', stop: async () => { calls.push('C stop'); }, start: async () => {}, health: async () => {} }), /job guard \(#418\) is missing/);
    assert.equal(calls.includes('C stop'), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 a hold that cannot be confirmed holds, shows after 15 minutes, and only --force clears it; a confirmed holder never', () => {
  const data = temp('unknown'), db = openDb(data);
  try {
    // A crash left a hold with no start recorded, and its pid was reused: the identity cannot be confirmed.
    const since = new Date(Date.now() - 20 * 60_000).toISOString();
    db.prepare('INSERT INTO install_hold VALUES(1,?,?,?,?,?,?)').run('t-old', process.pid, null, hostname(), 'install', since);
    assert.equal(activeHold(db)?.identity, 'unknown', 'it holds: no job starts');
    assert.deepEqual(blockedHold(db, Date.parse(since) + 10 * 60_000), null, 'not shown before 15 minutes');
    assert.equal(blockedHold(db)?.pid, process.pid, 'shown after 15 minutes');
    const refused = acquireHold(db, { pid: DEAD - 1, action: 'install' });
    assert.equal(!refused.ok && refused.reason, 'unknown');
    const forced = acquireHold(db, { pid: DEAD - 1, action: 'install', force: true });
    assert.equal(forced.ok && forced.cleared?.token, 't-old', '--force clears it and names it');
    // A confirmed live holder is never cleared, even with --force.
    db.prepare('DELETE FROM install_hold').run();
    const live = acquireHold(db, { pid: process.pid, action: 'install' }); assert.equal(live.ok, true);
    const again = acquireHold(db, { pid: DEAD - 1, action: 'install', force: true });
    assert.equal(!again.ok && again.reason, 'live');
    // Another machine's hold cannot be confirmed from here: it holds.
    db.prepare("UPDATE install_hold SET host='another-mac'").run();
    assert.equal(activeHold(db)?.identity, 'unknown');
  } finally { db.close(); rmSync(data, { recursive: true, force: true }); }
});

test('#418 B refuses A\'s live hold whatever the language or time zone of each; ps reads one start in all of them', async () => {
  const data = temp('zones'); openDb(data).close();
  const probe = join(data, 'start.ts');
  writeFileSync(probe, `import { processStart } from ${JSON.stringify(join(process.cwd(), 'server/install-hold.ts'))};\nconsole.log(JSON.stringify(processStart(Number(process.argv[2]))));\n`);
  const starts = [{ LC_ALL: 'fr_FR.UTF-8', TZ: 'Asia/Tokyo' }, { LC_ALL: 'en_US.UTF-8', TZ: 'America/New_York' }, { LC_ALL: 'C', TZ: 'UTC' }].map(zone =>
    spawnSync(process.execPath, ['--import', 'tsx', probe, String(process.pid)], { env: { ...process.env, ...zone, LANG: zone.LC_ALL }, encoding: 'utf8' }).stdout.trim());
  assert.equal(new Set(starts).size, 1, `one start in fr/Tokyo, en/New York and C/UTC: ${starts.join(' ')}`); assert.match(starts[0], /^\d{10}$/);
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `import { acquireInstallLock } from ${JSON.stringify(INSTALL_SCRIPT)}; acquireInstallLock(${JSON.stringify(data)}, 'install'); console.log('held'); setInterval(() => {}, 1000);`],
    { env: { ...process.env, LC_ALL: 'fr_FR.UTF-8', LANG: 'fr_FR.UTF-8', TZ: 'Asia/Tokyo' }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((resolve, reject) => { holder.stdout.on('data', d => { if (String(d).includes('held')) resolve(); }); holder.on('exit', () => reject(Error('the holder exited'))); });
    for (const zone of [{ LC_ALL: 'en_US.UTF-8', TZ: 'America/New_York' }, { LC_ALL: 'C', TZ: 'UTC' }]) {
      const b = spawnSync(process.execPath, ['--input-type=module', '-e', `import { acquireInstallLock } from ${JSON.stringify(INSTALL_SCRIPT)}; try { acquireInstallLock(${JSON.stringify(data)}, 'install'); console.log('TOOK'); } catch (e) { console.log(e.message); }`],
        { env: { ...process.env, ...zone, LANG: zone.LC_ALL }, encoding: 'utf8' });
      assert.match(b.stdout, /another install is running \(process \d+ on /, `B in ${zone.TZ} refuses A's hold (A in fr_FR, Asia/Tokyo): ${b.stdout}`);
    }
    const db = openDb(data); assert.equal(activeHold(db)?.identity, 'confirmed'); db.close();
  } finally { holder.kill('SIGKILL'); rmSync(data, { recursive: true, force: true }); }
});

test('#418 the last check runs with the hold taken, and the reader starts nothing while it holds', async () => {
  const root = temp('hold'), exports = { done: 0, started: 0 };
  try {
    let heldDuringCheck: unknown = null;
    const { release } = await guardJobs({ args: [], lock: () => acquireInstallLock(root, 'install'), check: () => { const db = openDb(root); heldDuringCheck = activeHold(db); db.close(); return idle; }, say: () => {} });
    assert.ok(heldDuringCheck, 'no job can start between the last check and the stop');
    const b = board(join(root, 'board.sqlite'), root, exports);
    await assert.rejects(b.jobs.run('manual-1', 'manual'), /INSTALL_IN_PROGRESS/);
    assert.equal(exports.started, 0);
    release();
    await b.jobs.run('manual-2', 'manual'); assert.equal(exports.done, 1);
    await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 the reader admits a start inside the write transaction the installer takes: the hold seen there refuses', async () => {
  const root = temp('admit'), exports = { done: 0, started: 0 };
  const b = board(join(root, 'board.sqlite'), root, exports);
  const hold = acquireHold(b.db.db, { pid: process.pid, action: 'install' });
  try {
    await assert.rejects((b.jobs as unknown as { execute(id: string, trigger: string): Promise<unknown> }).execute('late', 'manual'), /INSTALL_IN_PROGRESS/);
    assert.equal(exports.started, 0); assert.equal((b.db.db.prepare("SELECT count(*) n FROM personal_reader_jobs WHERE id='late'").get() as { n: number }).n, 0, 'no start row');
  } finally { if (hold.ok) releaseHold(b.db.db, hold.token); await b.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ---------- 3. A failed check is a refusal; a dead process holds nothing ---------- */

test('#418 a failed check refuses, also with --after-jobs; it never lets an install through', async () => {
  const data = temp('fail'); let released = 0;
  const lock = () => { const release = acquireInstallLock(data, 'install', { pid: process.pid }); return () => { released++; release(); }; };
  try {
    await assert.rejects(guardJobs({ args: [], lock, check: () => { throw new Error('HTTP 503'); }, say: () => {} }), /^Error: Not installed: the job check failed \(HTTP 503\)\. Nothing was stopped\./);
    assert.equal(released, 1); { const db = openDb(data); assert.equal(readHold(db), null); db.close(); }
    // Waiting: « reader active », then one failure, then the reader still active, then free.
    const replies: (typeof busy | Error)[] = [busy, new Error('HTTP 404'), busy, idle]; let waits = 0;
    const result = await guardJobs({ args: ['--after-jobs'], lock, check: () => { const r = replies.shift()!; if (r instanceof Error) throw r; return r; }, pause: async () => { waits++; }, say: () => {} });
    assert.equal(waits, 3, 'the failure was one more wait, never a pass'); result.release();
  } finally { rmSync(data, { recursive: true, force: true }); }
});

test('#418 refusal text, --force log, and a job due now', async () => {
  const data = temp('text'), lock = () => acquireInstallLock(data, 'install', { pid: process.pid });
  try {
    await assert.rejects(guardJobs({ args: [], lock, check: () => busy, say: () => {} }), /^Error: Not installed: Reader is running since \d\d:\d\d \(18 min\)\. Nothing was stopped\. Install after it ends, or pass --after-jobs to wait/);
    const lines: string[] = [];
    const forced = await guardJobs({ args: ['--force'], lock, check: () => busy, log: (line: string) => lines.push(line), say: () => {} });
    assert.equal(forced.cut.length, 1); assert.match(lines[0], /--force: installed while Reader is running since/); forced.release();
    assert.deepEqual(describeJobs({ running: [], due: [{ id: 'reader', title: 'Reader', since: null, at: new Date(Date.now() - 5000).toISOString() }] }), ['Reader is due now']);
  } finally { rmSync(data, { recursive: true, force: true }); }
});

/* ---------- 4. The check reads each job at its source ---------- */

function sources() {
  const data = temp('src'), home = temp('home'), db = new DatabaseSync(join(data, 'board.sqlite'));
  db.exec(`CREATE TABLE personal_reader_jobs(id TEXT PRIMARY KEY,owner_pid INTEGER NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE personal_agent_runs(id TEXT PRIMARY KEY,role TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE workflow_settings_changes(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE workflow_schedule_state(id TEXT PRIMARY KEY,last_slot TEXT,last_tick INTEGER NOT NULL);`);
  const lock = (parts: string[], value: string) => { mkdirSync(join(data, ...parts.slice(0, -1)), { recursive: true }); writeFileSync(join(data, ...parts), value); };
  const done = () => { db.close(); rmSync(data, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); };
  return { data, home, db, lock, done };
}
const reader = (enabled: boolean, times = ['03:00']) => JSON.stringify({ after: { enabled, schedule: { kind: 'daily', times, timezone: 'Europe/Paris', onWake: false } } });

test('#418 a disabled reader still finishing a pass, and workers started by hand with no automation file, hold the install', () => {
  const s = sources();
  try {
    const started = '2026-11-18T02:00:00Z';
    s.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run('r1', 'reader', 1, reader(false));
    s.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('2026-11-18', process.pid, 'running', JSON.stringify({ startedAt: started }));
    s.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('2026-11-17', DEAD, 'running', JSON.stringify({ startedAt: '2026-11-17T02:00:00Z' }));
    s.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run('c1', 'coach', 'running', JSON.stringify({ ownerPid: process.pid, startedAt: started }));
    s.lock(['newsroom', 'daily.lock'], JSON.stringify({ pid: process.pid, startedAt: started }));
    s.lock(['work-brief', 'worker.lock'], JSON.stringify({ pid: process.pid, at: started }));
    s.lock(['artifacts', 'evening', '.run.lock'], '{"pid":');
    const check = installCheckAtSource({ dataDir: s.data, home: s.home, now: Date.parse('2026-11-18T02:18:00Z') });
    assert.deepEqual(check.running.map(job => job.id).sort(), ['coach', 'evening-course', 'morning-brief', 'reader', 'work-recall']);
    assert.match(check.running.find(job => job.id === 'evening-course')!.source, /unreadable/, 'unknown ownership holds');
    assert.deepEqual(check.stale.map(job => [job.id, job.source]), [['reader', 'personal_reader_jobs 2026-11-17']], 'a dead process holds nothing');
  } finally { s.done(); }
});

test('#418 at 03:00:05 the 03:00 slot the scheduler has not taken yet is due now, not tomorrow', () => {
  const s = sources();
  try {
    s.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run('r1', 'reader', 1, reader(true));
    const at = Date.parse('2026-11-18T02:00:05Z'); // 03:00:05 in Paris
    // The running Board's scheduler ticked a minute ago (it ticks every minute).
    s.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?)').run('reader', 'daily:2026-11-17:03:00', at - 60_000);
    assert.deepEqual(installCheckAtSource({ dataDir: s.data, home: s.home, now: at }).due.map(job => [job.id, job.at]), [['reader', new Date(at).toISOString()]]);
    // Once the scheduler took it, the next one is tomorrow: nothing due.
    s.db.prepare("UPDATE workflow_schedule_state SET last_slot='daily:2026-11-18:03:00'").run();
    assert.deepEqual(installCheckAtSource({ dataDir: s.data, home: s.home, now: at }).due, []);
    // Eight minutes before the next slot: due at 03:00.
    assert.deepEqual(installCheckAtSource({ dataDir: s.data, home: s.home, now: Date.parse('2026-11-19T01:52:00Z') }).due.map(job => job.at), ['2026-11-19T02:00:00.000Z']);
  } finally { s.done(); }
});

test('#418 an automation slot from minutes ago whose worker has not started yet is due', () => {
  const s = sources();
  try {
    const dir = join(s.home, '.codex', 'automations', 'morning-work-recall'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'automation.toml'), 'id = "morning-work-recall"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=8;BYMINUTE=0"\n');
    const due = (iso: string) => installCheckAtSource({ dataDir: s.data, home: s.home, now: Date.parse(iso) }).due.map(job => job.id);
    assert.deepEqual(due('2026-11-18T07:02:00Z'), ['work-recall'], '08:02 Paris: started 2 min ago, no worker yet');
    assert.deepEqual(due('2026-11-18T06:55:00Z'), ['work-recall'], '07:55: due in 5 min');
    // #418: an untaken slot stays due while the Board runs: its catch-up (re)starts it (worker-slots.ts pendingWorkerSlot).
    assert.deepEqual(due('2026-11-18T07:20:00Z'), ['work-recall'], '08:20: never admitted, the Board will start it');
    assert.deepEqual(installCheckAtSource({ dataDir: s.data, home: s.home, now: Date.parse('2026-11-18T07:20:00Z'), boardRunning: false }).due.map(job => job.id), [], '08:20 with the Board stopped: nobody starts it now');
    ensureInstallTables(s.db);
    s.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', '2026-11-18', DEAD, null, '2026-11-18T07:00:30Z', '2026-11-18T07:01:00Z');
    assert.deepEqual(due('2026-11-18T07:02:00Z'), [], 'its slot was admitted (and ended): taken, not due');
    s.db.prepare('DELETE FROM slot_admissions').run();
    s.lock(['work-brief', 'worker.lock'], JSON.stringify({ pid: process.pid }));
    assert.deepEqual(due('2026-11-18T07:02:00Z'), [], 'its worker runs: it is running, not due');
  } finally { s.done(); }
});

test('#418 the scheduler decides: no slot recorded yet, a stopped Board, and interval schedules within the check\'s 10-minute horizon', () => {
  const s = sources();
  try {
    const at = Date.parse('2026-11-18T02:00:05Z'); // 03:00:05 in Paris
    const check = (boardRunning = true, now = at) => installCheckAtSource({ dataDir: s.data, home: s.home, now, boardRunning }).due.map(job => job.id);
    // No earlier slot recorded: the scheduler starts it only when the routine catches up on wake (its own rule).
    s.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run('r1', 'reader', 1, JSON.stringify({ after: { enabled: true, schedule: { kind: 'daily', times: ['03:00'], timezone: 'Europe/Paris', onWake: true } } }));
    assert.deepEqual(check(), ['reader'], 'onWake: the scheduler takes the 03:00 pass, so it is due');
    s.db.prepare("UPDATE workflow_settings_changes SET payload=? WHERE id='r1'").run(reader(true));
    assert.deepEqual(check(), [], 'no onWake: the scheduler records and skips it, so nothing waits');
    // Yesterday's slot recorded and the Board stopped: no scheduler will take it; nothing to wait for.
    s.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?)').run('reader', 'daily:2026-11-17:03:00', at - 60_000);
    assert.deepEqual(check(true), ['reader']);
    assert.deepEqual(check(false), [], 'a stopped Board takes no slot');
    // The check's horizon is 10 minutes for every schedule. Every ten minutes: a slot is always due, so the install waits.
    const interval = (minutes: number) => s.db.prepare("UPDATE workflow_settings_changes SET payload=? WHERE id='r1'").run(JSON.stringify({ after: { enabled: true, schedule: { kind: 'interval', minutes, timezone: 'Europe/Paris', onWake: false } } }));
    const t0 = Date.parse('2026-11-18T02:00:00Z');
    interval(10);
    s.db.prepare("UPDATE workflow_schedule_state SET last_slot=?,last_tick=?").run(`interval:10:${Math.floor((t0 + 30_000) / 600_000)}`, t0 + 30_000);
    const tenMinutes = Array.from({ length: 19 }, (_, i) => check(true, t0 + 30_000 + i * 30_000).length);
    assert.ok(tenMinutes.every(n => n === 1), `every 10 minutes: always due within the horizon: ${tenMinutes.join('')}`);
    // Every hour: due only in the 10 minutes before each slot.
    interval(60);
    s.db.prepare("UPDATE workflow_schedule_state SET last_slot=?,last_tick=?").run(`interval:60:${Math.floor((t0 + 30_000) / 3_600_000)}`, t0 + 30_000);
    assert.deepEqual([check(true, t0 + 30 * 60_000), check(true, t0 + 49 * 60_000), check(true, t0 + 51 * 60_000)], [[], [], ['reader']], 'free until 10 minutes before 03:00Z, then due');
  } finally { s.done(); }
});

/* ---------- 6. Restored: a second restart that cuts the catch-up; the routines outside the Board ---------- */

test('#418 a second restart that cuts the catch-up does not start a third pass', async () => {
  const root = temp('cut-catch-up'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    const a = board(path, root, exports, -1);
    const pass = a.jobs.run('2026-11-18', 'night', 'daily:2026-11-18:03:00').catch(() => {});
    await until(() => exports.started === 1); await a.close(); await pass;
    // The first restart starts the catch-up; a second restart cuts it.
    const b = board(path, root, exports, -1);
    b.jobs.start(); await until(() => exports.started === 2); await b.close();
    const look = new BoardStore(path);
    const cut = catchUps(look); look.close();
    assert.deepEqual(cut.map(r => r.status), ['interrupted'], 'the catch-up itself was cut');
    // The third Board: no catch-up of a catch-up, and the first stopped pass is already answered.
    const c = board(path, root, exports); c.jobs.start(); await settle(200);
    assert.equal(exports.started, 2, 'no third pass'); assert.equal(exports.done, 0);
    await c.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#418 the routines outside the Board (teaching review, memory consolidation, watch) never hold an install', () => {
  const s = sources();
  try {
    const at = Date.parse('2026-11-18T07:58:00Z');
    const dir = join(s.home, '.codex', 'automations', 'learning-revue-p-dagogique'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'automation.toml'), 'id = "learning-revue-p-dagogique"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=9;BYMINUTE=0"\n');
    const agents = join(s.home, 'Library', 'LaunchAgents'); mkdirSync(agents, { recursive: true });
    for (const label of ['com.owner.veille', 'com.owner.memory-consolidate']) writeFileSync(join(agents, `${label}.plist`), '<plist><dict><key>Label</key><string>' + label + '</string></dict></plist>');
    const check = installCheckAtSource({ dataDir: s.data, home: s.home, now: at });
    const ids = [...check.running, ...check.due].map(item => item.id);
    for (const outside of ['teaching-review', 'memory-consolidation', 'watch']) assert.equal(ids.includes(outside as never), false, `${outside} does not hold an install`);
  } finally { s.done(); }
});

/* ---------- 7. Exit test 1: the 03:00 slot is never lost (one rule: a slot is taken only by its admission) ---------- */

/** A Board with the real scheduler: the Reader's settings (also where the installer's check reads them) and its real tick. */
function scheduled(path: string, root: string, exports: { done: number; started: number }, schedule: WorkflowSchedule) {
  const db = new BoardStore(path);
  db.db.exec('CREATE TABLE IF NOT EXISTS workflow_settings_changes(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL,UNIQUE(workflow_id,version))');
  db.db.prepare('INSERT OR REPLACE INTO workflow_settings_changes VALUES(?,?,?,?)').run('reader-1', 'reader', 1, JSON.stringify({ after: { enabled: true, schedule } }));
  const entry = { version: 1, settings: { enabled: true, schedule } } as unknown as WorkflowSettingsEntry;
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('No native Tutor in synthetic tests'); }, { enabled: false });
  const reader = new PersonalReader(db.db, agents, async () => ({ observations: [] }), { maxCallsPerDay: 10 });
  const jobs = new PersonalReaderJobs(db.db, reader, { enabled: true, dataDirectory: join(root, 'personal-reader'), sourceRoot: root, since: '2026-11-17T00:00:00Z', dataRoot: root }, () => entry);
  Object.defineProperty(jobs, 'export', { value: () => { exports.started++; return new Promise(resolve => setTimeout(() => { exports.done++; resolve(readerExportSummary(JSON.stringify({ exportedBatches: 0, deferredBatches: 0, sourceErrors: 0 }), 0)); }, 5)); } });
  Object.defineProperty(jobs, 'sourcePolicy', { value: async () => [] });
  const quiet = () => until(() => !(jobs as unknown as { active: unknown }).active);
  const close = async () => { await jobs.shutdown(); await agents.shutdown(); db.close(); };
  return { db, jobs, quiet, close };
}
const DAILY_0300 = { kind: 'daily', times: ['03:00'], timezone: 'Europe/Paris', onWake: false } as WorkflowSchedule;
const AT_0300_05 = Date.parse('2026-11-18T02:00:05Z'); // 03:00:05 in Paris
const passes = (db: BoardStore) => (db.db.prepare("SELECT payload FROM personal_reader_jobs WHERE json_extract(payload,'$.trigger') IN ('night','wake')").all() as { payload: string }[]).map(r => JSON.parse(r.payload) as ReaderJobReceipt);

test('#418 exit 1: a stop after the clock validates the 03:00 slot and before the reader\'s transaction: the real check refuses, one pass at the next start', async () => {
  const root = temp('stop'), home = temp('stop-home'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  try {
    const a = scheduled(path, root, exports, DAILY_0300);
    for (let t = AT_0300_05 - 5 * 60_000; t < AT_0300_05; t += 60_000) a.jobs.tick(t); // 02:55 → 02:59: nothing due
    // 03:00:05: the clock validates the slot; the Board stops before the reader's write transaction.
    assert.equal((a.jobs as unknown as { schedules: WorkflowScheduleClock }).schedules.decide('reader', DAILY_0300, AT_0300_05), 'daily:2026-11-18:03:00');
    await a.close();
    // The installer's real check at that moment (scripts/install-check.ts runs this function): the slot is due now.
    const check = (now: number) => installCheckAtSource({ dataDir: root, home, now });
    await assert.rejects(guardJobs({ args: [], lock: () => acquireInstallLock(root, 'install'), check: () => check(AT_0300_05 + 1000), say: () => {} }), /^Error: Not installed: Reader is due now\. Nothing was stopped\./);
    // The Board starts again at 03:06 with onWake off: the untaken slot runs once, at its first tick, and never again.
    const b = scheduled(path, root, exports, DAILY_0300);
    for (let t = AT_0300_05 + 6 * 60_000; t <= AT_0300_05 + 40 * 60_000; t += 60_000) { b.jobs.tick(t); await b.quiet(); }
    assert.equal(exports.started, 1, 'exactly one pass for the slot');
    assert.deepEqual(passes(b.db).map(p => [p.scheduleSlot, p.status]), [['daily:2026-11-18:03:00', 'complete']]);
    assert.deepEqual(check(AT_0300_05 + 41 * 60_000).due, [], 'taken: nothing due any more');
    await b.close();
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('#418 exit 1: SQLite contention at 03:00:05 refuses the start, the check and --force; the slot runs once at the next tick', async () => {
  const root = temp('busy'), home = temp('busy-home'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  const a = scheduled(path, root, exports, DAILY_0300);
  const other = new DatabaseSync(path);
  try {
    a.jobs.tick(AT_0300_05 - 60_000);
    a.db.db.exec('PRAGMA busy_timeout=50');
    other.exec('BEGIN IMMEDIATE'); // a long write elsewhere holds the database at 03:00:05
    a.jobs.tick(AT_0300_05); await settle(80); await a.quiet();
    assert.equal(exports.started, 0, 'the start could not get the database: nothing ran, nothing was taken');
    // The installer at that moment: no hold (busy), and no job list (busy), so no stop, even with --force.
    const probe = new DatabaseSync(path); probe.exec('PRAGMA busy_timeout=50');
    assert.throws(() => acquireHold(probe, { pid: process.pid, action: 'install' }), /locked/); probe.close();
    let released = 0;
    await assert.rejects(guardJobs({ args: ['--force'], lock: () => () => { released++; }, check: () => installCheckAtSource({ dataDir: root, home, now: AT_0300_05, busyMs: 50 }), say: () => {} }),
      /^Error: Not installed: the job check failed \(.*locked.*\)\. Nothing was stopped\./);
    assert.equal(released, 1);
    other.exec('ROLLBACK');
    for (let t = AT_0300_05 + 60_000; t <= AT_0300_05 + 20 * 60_000; t += 60_000) { a.jobs.tick(t); await a.quiet(); }
    assert.equal(exports.started, 1, 'exactly one pass after the contention');
    assert.equal(passes(a.db)[0].trigger, 'night');
  } finally { other.close(); await a.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('#418 exit 1: an install hold covering 02:57 → 03:04 keeps the 03:00 slot untaken (onWake off); one pass after the release', async () => {
  const root = temp('hold7'), home = temp('hold7-home'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  const a = scheduled(path, root, exports, DAILY_0300);
  try {
    let hold: ReturnType<typeof acquireHold> | null = null;
    for (let t = Date.parse('2026-11-18T01:50:05Z'); t <= Date.parse('2026-11-18T02:20:05Z'); t += 60_000) {
      if (t === Date.parse('2026-11-18T01:57:05Z')) hold = acquireHold(a.db.db, { pid: process.pid, action: 'install' });
      if (t === Date.parse('2026-11-18T02:04:05Z') && hold?.ok) releaseHold(a.db.db, hold.token);
      a.jobs.tick(t); await a.quiet();
      if (t === AT_0300_05) {
        assert.equal(exports.started, 0, 'held: nothing starts');
        assert.deepEqual(installCheckAtSource({ dataDir: root, home, now: t }).due.map(j => j.id), ['reader'], 'the real check: the untaken slot is due now');
      }
    }
    assert.equal(exports.started, 1, 'exactly one pass');
    assert.deepEqual(passes(a.db).map(p => [p.scheduleSlot, p.trigger]), [['daily:2026-11-18:03:00', 'night']], 'the 03:00 slot, as a night pass (no wake skip)');
  } finally { await a.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('#418 exit 1: an interval schedule: a held slot runs once after the release, and a newer slot replaces a missed one, never both', async () => {
  const root = temp('interval'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  const hourly = { kind: 'interval', minutes: 60, onWake: false } as WorkflowSchedule;
  const a = scheduled(path, root, exports, hourly);
  try {
    let hold: ReturnType<typeof acquireHold> | null = null;
    for (let t = Date.parse('2026-11-18T03:30:05Z'); t <= Date.parse('2026-11-18T06:40:05Z'); t += 60_000) {
      if (t === Date.parse('2026-11-18T03:55:05Z') || t === Date.parse('2026-11-18T05:58:05Z')) hold = acquireHold(a.db.db, { pid: process.pid, action: 'install' });
      // The first hold covers 04:00 and 05:00; the second covers 06:00 for 7 minutes.
      if ((t === Date.parse('2026-11-18T05:10:05Z') || t === Date.parse('2026-11-18T06:05:05Z')) && hold?.ok) releaseHold(a.db.db, hold.token);
      a.jobs.tick(t); await a.quiet();
    }
    const hour = (iso: string) => `interval:60:${Math.floor(Date.parse(iso) / 3_600_000)}`;
    const run = (a.db.db.prepare('SELECT payload FROM personal_reader_job_attempts').all() as { payload: string }[]).map(r => (JSON.parse(r.payload) as ReaderJobReceipt).scheduleSlot);
    const all = [...run, ...passes(a.db).map(p => p.scheduleSlot)];
    assert.deepEqual(all, [hour('2026-11-18T05:00:00Z'), hour('2026-11-18T06:00:00Z')], '04:00 was replaced by 05:00, run once after the release; 06:00 ran once after its hold');
    assert.equal(exports.started, 2);
  } finally { await a.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ---------- 8. Exit test 4: midnight and UTC+14 ---------- */

test('#418 exit 4: a slot is admitted only on its own day: midnight in Paris and in UTC+14 (Kiritimati)', async () => {
  const data = temp('midnight'), db = openDb(data);
  const root = temp('midnight-reader'), exports = { done: 0, started: 0 };
  const b = scheduled(join(root, 'board.sqlite'), root, exports, DAILY_0300);
  try {
    const kiri = 'Pacific/Kiritimati';
    assert.equal(localDay(Date.parse('2026-11-18T09:59:00Z'), kiri), '2026-11-18'); // 23:59 there
    assert.equal(admitWorker(db, { routine: 'evening-course', day: '2026-11-18', timezone: kiri, now: () => Date.parse('2026-11-18T09:59:00Z') }), 'admitted');
    assert.equal(admitWorker(db, { routine: 'work-recall', day: '2026-11-18', timezone: kiri, now: () => Date.parse('2026-11-18T10:00:30Z') }), 'expired', '00:00:30 the next day there');
    const k = { kind: 'daily', times: ['03:00'], timezone: kiri, onWake: false } as WorkflowSchedule;
    assert.equal(slotInWindow(k, 'daily:2026-11-19:03:00', Date.parse('2026-11-18T13:00:30Z')), true, '03:00:30 there');
    assert.equal(slotInWindow(k, 'daily:2026-11-19:03:00', Date.parse('2026-11-19T10:00:30Z')), false, 'after its midnight there');
    // The reader: a slot the tick chose at 23:59:59 in Paris, admitted at 00:00:01: expired, no pass, not taken.
    const result = await b.jobs.run('2026-11-18', 'night', 'daily:2026-11-18:03:00', undefined, undefined, Date.parse('2026-11-18T23:00:01Z'));
    assert.deepEqual(result, { status: 'expired' }); assert.equal(exports.started, 0);
  } finally { db.close(); await b.close(); rmSync(data, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
});

/*
 * A fixed clock for these tests and their child processes (tests/test-clock.mjs), so they never depend on the hour they
 * run at: Wednesday 18 Nov 2026, 10:00 in Paris (the Board zone here), 23:00 in Kiritimati, 22:00 the day before in Pago Pago.
 */
const T0 = Date.parse('2026-11-18T09:00:00Z'), realStart = Date.now();
const testNow = () => T0 + (Date.now() - realStart);
const CLOCK = join(process.cwd(), 'tests', 'test-clock.mjs');
/** A child process on the test clock: `at` (default: the test clock now), and an optional jump once a file exists. */
const clocked = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }, clock: { at?: number; then?: { when: string; at: number } } = {}) =>
  spawnSync(command, ['--import', CLOCK, ...args], { ...options, encoding: 'utf8', timeout: 60_000, env: { ...options.env,
    MASTER_BOARD_TEST_CLOCK: JSON.stringify({ at: new Date(clock.at ?? testNow()).toISOString(), ...(clock.then ? { then: { when: clock.then.when, at: new Date(clock.then.at).toISOString() } } : {}) }) } });

/* ---------- 9. Exit tests 2, 3 and 4 on the real worker commands: admissions counted in the database ---------- */

const WORKERS: [WorkerRoutine, string[]][] = [
  ['morning-brief', ['scripts/newsroom.ts', 'daily']], ['work-recall', ['scripts/work-brief.ts', 'daily']], ['evening-course', ['scripts/course-evening.ts']],
];
/**
 * A data folder and a HOME whose Codex automations start the workers `minutesAgo` before now (negative: later), in the
 * Board's zone. `zone`: the Board's zone, written to the data folder's config.json; `macZone`: the TZ of every child.
 */
function workerHome(minutesAgo: number, { zone = 'Europe/Paris', macZone, weekly = false }: { zone?: string; macZone?: string; weekly?: boolean } = {}) {
  const data = temp('workers'), home = temp('workers-home');
  writeFileSync(join(data, 'config.json'), JSON.stringify({ defaultsProfile: 'new-user', timezone: zone }));
  const store = new BoardStore(join(data, 'board.sqlite')), boardZone = zone;
  // Paused: an admitted worker records its admission, then stops before any model or network call.
  new WorkBriefStore(store.db).settingsUpdate({ enabled: false }); new NewsStore(store.db).updatePreferences({ enabled: false });
  if (weekly) new NewsStore(store.db).setSchedule({ weeklyAutomationId: 'news-weekly-review' });
  ensureInstallTables(store.db);
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: boardZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(testNow() - minutesAgo * 60_000);
  const [hour, minute] = ['hour', 'minute'].map(type => Number(at.find(p => p.type === type)!.value));
  const automation = (name: string, text = `id = "${name}"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}"\n`) => {
    const dir = join(home, '.codex', 'automations', name); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'automation.toml'), text);
  };
  for (const name of ['morning-intelligence-daily-edition', 'morning-work-recall', 'master-board-cours-du-soir', ...(weekly ? ['news-weekly-review'] : [])]) automation(name);
  const env = { ...process.env, HOME: home, MASTER_BOARD_DATA_DIR: data, MASTER_BOARD_DEMO: '0', ...(macZone ? { TZ: macZone } : {}) };
  const today = () => localDay(testNow(), boardZone);
  /** One real worker run: Codex's scheduled command, or the Board's catch-up (`board`), as a child process. */
  const run = (routine: WorkerRoutine, how: 'codex' | 'board', day = today()) => {
    const command = routine === 'newsroom-weekly' ? ['scripts/newsroom.ts', 'weekly'] : WORKERS.find(w => w[0] === routine)![1];
    const args = how === 'board' ? workerCommand(routine, day) : ['--import', 'tsx', join(process.cwd(), command[0]), ...command.slice(1)];
    const child = clocked(process.execPath, args, { cwd: process.cwd(), env });
    assert.equal(child.status, 0, child.stderr); return child.stdout;
  };
  const admissions = (routine: string) => (store.db.prepare('SELECT count(*) n FROM slot_admissions WHERE routine=?').get(routine) as { n: number }).n;
  const done = () => { store.close(); rmSync(data, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); };
  return { data, home, store, env, run, admissions, done, automation, today, boardZone };
}
test('#418 exits 2 and 3: a worker refused by the hold leaves its slot untaken; the Board starts it once; Codex\'s run and the catch-up, in either order, admit once', async () => {
  const w = workerHome(20);
  try {
    const hold = acquireHold(w.store.db, { pid: process.pid, action: 'install' }); assert.equal(hold.ok, true);
    const launched: string[] = [];
    const real = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => { launched.push(args.join(' ')); const c = clocked(command, args, options); assert.equal(c.status, 0, c.stderr); };
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, exec: real, env: w.env });
    for (const [routine] of WORKERS) {
      assert.match(w.run(routine, 'codex'), /"status":"held-by-install"/, `${routine}: refused under the hold`);
      assert.equal(w.admissions(routine), 0, `${routine}: nothing written, the slot stays untaken`);
    }
    assert.deepEqual(board.tick(testNow()), [], 'the Board starts nothing while the hold is there');
    if (hold.ok) releaseHold(w.store.db, hold.token);
    // Codex's own run comes first for the brief: then the Board's catch-up finds the slot taken.
    assert.doesNotMatch(w.run('morning-brief', 'codex'), /slot-already-taken|held-by-install/);
    const day = localDay(testNow(), boardTimezone());
    assert.deepEqual(board.tick(testNow()).sort(), [`evening-course@${day}`, `work-recall@${day}`], 'the Board catches up the untaken slots, 15 minutes after their time');
    assert.deepEqual(board.tick(testNow() + 11 * 60_000), [], 'taken: never twice');
    for (const [routine] of WORKERS) {
      assert.match(w.run(routine, 'board'), /"status":"slot-already-taken"/, `${routine}: the catch-up after an admission is refused`);
      assert.match(w.run(routine, 'codex'), /"status":"slot-already-taken"/, `${routine}: Codex's run after an admission is refused`);
      assert.equal(w.admissions(routine), 1, `${routine}: exactly one admission for the slot`);
    }
    assert.equal(launched.length, 2);
    assert.deepEqual(installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }).stale, [], 'normal exits are recorded as finished, never stale');
  } finally { w.done(); }
});

test('#418 exit 2: no job is stuck: a worker killed after its admission holds nothing and is not run again; a launch that died before it runs once', async () => {
  const w = workerHome(20), day = localDay(testNow(), boardTimezone());
  const probe = join(w.data, 'admit.ts');
  writeFileSync(probe, `import { DatabaseSync } from 'node:sqlite';\nimport { admitWorker } from ${JSON.stringify(join(process.cwd(), 'server/install-hold.ts'))};\nconst db = new DatabaseSync(process.argv[2]);\nconsole.log(admitWorker(db, { routine: 'work-recall', day: process.argv[3], timezone: process.argv[4] }));\nsetInterval(() => {}, 1000);\n`);
  const child = spawn(process.execPath, ['--import', CLOCK, '--import', 'tsx', probe, join(w.data, 'board.sqlite'), day, boardTimezone()], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, MASTER_BOARD_TEST_CLOCK: JSON.stringify({ at: new Date(testNow()).toISOString() }) } });
  try {
    await new Promise<void>((resolve, reject) => { child.stdout.on('data', d => { if (String(d).includes('admitted')) resolve(); }); child.on('exit', () => reject(Error('the worker exited'))); });
    assert.deepEqual(installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }).running.map(j => j.id), ['work-recall'], 'admitted and alive: it holds the install');
    child.kill('SIGKILL'); await new Promise(resolve => child.on('exit', resolve));
    const after = installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() });
    assert.deepEqual(after.running, [], 'killed: it holds nothing'); assert.deepEqual(after.stale.map(j => j.source), [`slot_admissions work-recall@${day}`]);
    // The Board: the killed worker's slot is taken (it started), so it is not run again. The other two are untaken.
    const launches: string[] = [];
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: (_c, args) => { launches.push(args.join(' ')); } });
    assert.deepEqual(board.tick(testNow()).sort(), [`evening-course@${day}`, `morning-brief@${day}`]);
    // Those launches died before their admission: nothing is stuck; the Board tries again after 10 minutes, once.
    assert.deepEqual(board.tick(testNow() + 60_000), [], 'not every minute');
    const real = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => { launches.push(args.join(' ')); assert.equal(clocked(command, args, options).status, 0); };
    const again = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: real });
    assert.deepEqual(again.tick(testNow()).sort(), [`evening-course@${day}`, `morning-brief@${day}`], 'a Board started again tries the untaken slots');
    assert.deepEqual(again.tick(testNow() + 11 * 60_000), [], 'admitted now: never again');
    assert.deepEqual([w.admissions('morning-brief'), w.admissions('evening-course'), w.admissions('work-recall')], [1, 1, 1]);
  } finally { child.kill('SIGKILL'); w.done(); }
});

test('#418 exit 4: a worker started for yesterday\'s slot (a catch-up decided before midnight) is never admitted as today\'s edition', async () => {
  const w = workerHome(20);
  try {
    const yesterday = localDay(testNow() - 86_400_000, boardTimezone());
    for (const [routine] of WORKERS) {
      assert.match(w.run(routine, 'board', yesterday), /"status":"slot-expired"/, routine);
      assert.equal(w.admissions(routine), 0, `${routine}: zero admission`);
    }
    assert.equal((w.store.db.prepare('SELECT count(*) n FROM news_editions').get() as { n: number }).n, 0, 'no edition of any day');
  } finally { w.done(); }
});

/* ---------- 10. The Coach: its slot is taken with its heartbeat, in one transaction; the hold stops the claim ---------- */

test('#418 the Coach: a slot held by an install is queued, not skipped, and runs once after the release; contention or a crash between the writes leaves it untaken', async () => {
  const root = temp('coach'), path = join(root, 'board.sqlite'), db = new BoardStore(path);
  let at = Date.parse('2026-11-18T07:28:00Z'), held = false, calls = 0;
  const schedule = { kind: 'interval', minutes: 120, onWake: false } as WorkflowSchedule;
  const turn = { maxBudgetUsd: 1, maxTurns: 20, maxTimeMs: 180000 };
  const entry = { version: 1, settings: { enabled: true, provider: 'claude', model: 'claude-opus-5-5', effort: null, schedule, limits: { kind: 'claude', human: turn, automatic: turn, maxBudgetPerDay: null } } } as unknown as WorkflowSettingsEntry;
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'coach', directory: root }], async input => { calls++; return { nativeId: input.nativeId, text: 'Done' }; },
    { enabled: true, autoPump: false, assertUnowned: async () => {}, now: () => at, held: () => held, settings: () => entry });
  const beats = () => agents.snapshot('coach').events.filter(e => e.type === 'heartbeat').length;
  const other = new DatabaseSync(path);
  try {
    agents.tick(); // first tick ever: the current slot (06:00Z) is recorded, not run (onWake off)
    // A hold from 07:56Z to 08:10Z covers the 08:00Z slot. Ticks every 4 minutes: the Board is awake.
    for (at += 4 * 60_000; at <= Date.parse('2026-11-18T08:24:00Z'); at += 4 * 60_000) {
      held = at >= Date.parse('2026-11-18T07:56:00Z') && at < Date.parse('2026-11-18T08:10:00Z');
      agents.tick(); await agents.pump('coach');
      if (at === Date.parse('2026-11-18T08:04:00Z')) assert.deepEqual([beats(), calls], [1, 0], 'held: the heartbeat is queued (the slot is taken with it), and no run is claimed');
    }
    assert.deepEqual([beats(), calls], [1, 1], 'exactly one run for the slot, after the release');
    // The 10:00Z slot under contention: nothing is written, so the slot stays untaken; the next tick queues it once.
    for (; at < Date.parse('2026-11-18T10:00:00Z'); at += 4 * 60_000) agents.tick();
    db.db.exec('PRAGMA busy_timeout=50'); other.exec('BEGIN IMMEDIATE');
    agents.tick();
    other.exec('ROLLBACK');
    assert.equal(beats(), 1, 'contention: no heartbeat, no slot taken');
    at += 4 * 60_000; agents.tick(); at += 4 * 60_000; agents.tick();
    assert.equal(beats(), 2, 'the next tick queues it, once');
    // The 12:00Z slot: the heartbeat's write fails after the clock's write (a crash between the two): both roll back.
    for (; at < Date.parse('2026-11-18T12:00:00Z'); at += 4 * 60_000) agents.tick();
    const write = agents.enqueueInTransaction.bind(agents);
    Object.defineProperty(agents, 'enqueueInTransaction', { value: () => { throw Error('crash between the clock and the heartbeat'); }, configurable: true });
    agents.tick();
    Object.defineProperty(agents, 'enqueueInTransaction', { value: write, configurable: true });
    assert.equal(beats(), 2, 'no heartbeat');
    at += 4 * 60_000; agents.tick(); at += 4 * 60_000; agents.tick();
    assert.equal(beats(), 3, 'the slot was not taken without its heartbeat: the next tick queues it, once');
  } finally { other.close(); await agents.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ---------- 11. Third read (b4d091d): a refusal then a wake, zones, the weekly review, one bad file ---------- */

test('#418 a slot refused under the hold, then a gap before the next tick: it still runs (onWake off); a slot that began during a sleep does not', async () => {
  const root = temp('refused-wake'), path = join(root, 'board.sqlite'), exports = { done: 0, started: 0 };
  const a = scheduled(path, root, exports, DAILY_0300);
  try {
    for (let t = AT_0300_05 - 5 * 60_000; t < AT_0300_05; t += 60_000) a.jobs.tick(t);
    const hold = acquireHold(a.db.db, { pid: process.pid, action: 'install' });
    a.jobs.tick(AT_0300_05); await a.quiet(); // 03:00:05: refused
    if (hold.ok) releaseHold(a.db.db, hold.token);
    assert.equal(exports.started, 0);
    a.jobs.tick(AT_0300_05 + 6 * 60_000); await a.quiet(); // 03:06:05, six minutes later: a gap, but this slot was seen
    assert.equal(exports.started, 1, 'one pass at 03:06');
  } finally { await a.close(); rmSync(root, { recursive: true, force: true }); }
  // The old meaning stays: the process slept from 02:59 to 03:06, so the 03:00 slot began during the sleep: skipped.
  const root2 = temp('slept'), exports2 = { done: 0, started: 0 }, b = scheduled(join(root2, 'board.sqlite'), root2, exports2, DAILY_0300);
  try {
    for (let t = AT_0300_05 - 5 * 60_000; t < AT_0300_05; t += 60_000) b.jobs.tick(t);
    b.jobs.tick(AT_0300_05 + 6 * 60_000); await b.quiet();
    assert.equal(exports2.started, 0, 'onWake off: a slot missed while asleep is not run');
  } finally { await b.close(); rmSync(root2, { recursive: true, force: true }); }
});

test('#418 one zone: Mac at UTC−11 (Pago Pago), Board at UTC+14 (Kiritimati): the check sees the recall due in 4 minutes, and its normal command is admitted', () => {
  // These two zones are 25 hours apart: their calendar days always differ, so a check or a worker on the Mac's zone fails.
  const zone = 'Pacific/Kiritimati', mac = 'Pacific/Pago_Pago';
  const w = workerHome(-4, { zone, macZone: mac });
  try {
    const check = clocked(process.execPath, ['--import', 'tsx', join(process.cwd(), 'scripts/install-check.ts'), '--data', w.data, '--home', w.home], { cwd: process.cwd(), env: w.env });
    assert.equal(check.status, 0, check.stderr);
    const seen = JSON.parse(check.stdout) as { due: Job[] };
    assert.deepEqual(seen.due.map(j => j.id).sort(), ['evening-course', 'morning-brief', 'work-recall'], 'the real check, run on the Mac, sees the slots in the Board zone');
    assert.doesNotMatch(w.run('work-recall', 'codex'), /slot-expired|held-by-install|slot-already-taken/);
    assert.deepEqual(w.store.db.prepare('SELECT routine,slot FROM slot_admissions').all().map(r => ({ ...r })), [{ routine: 'work-recall', slot: localDay(testNow(), zone) }], 'admitted for the Board-zone day');
  } finally { w.done(); }
});

test('#418 the weekly news review held by an install runs once after the release, for its slot', () => {
  const w = workerHome(20, { weekly: true });
  try {
    const hold = acquireHold(w.store.db, { pid: process.pid, action: 'install' }); assert.equal(hold.ok, true);
    assert.match(w.run('newsroom-weekly', 'codex'), /"status":"held-by-install"/);
    assert.equal(w.admissions('newsroom-weekly'), 0);
    if (hold.ok) releaseHold(w.store.db, hold.token);
    const real = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => { assert.equal(clocked(command, args, options).status, 0); };
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, exec: real, env: w.env });
    assert.ok(board.tick(testNow()).includes(`newsroom-weekly@${w.today()}`), 'the Board starts the weekly slot');
    assert.deepEqual(board.tick(testNow() + 11 * 60_000), [], 'once');
    assert.match(w.run('newsroom-weekly', 'codex'), /"status":"slot-already-taken"/);
    assert.equal(w.admissions('newsroom-weekly'), 1, 'one start of the review for the weekly slot');
  } finally { w.done(); }
});

test('#418 one unreadable automation file (the brief\'s) is logged; the recall and the course still start once each', () => {
  const w = workerHome(20);
  try {
    w.automation('morning-intelligence-daily-edition', 'id = "morning-intelligence-daily-edition"\nstatus = ACTIVE ][\n');
    const logs: string[] = [], launched: string[] = [];
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, log: line => logs.push(line),
      exec: (command, args, options) => { launched.push(args.join(' ')); assert.equal(clocked(command, args, options).status, 0); } });
    assert.deepEqual(board.tick(testNow()).sort(), [`evening-course@${w.today()}`, `work-recall@${w.today()}`]);
    assert.match(logs.join("\n"), /morning-brief (skipped|pending)/);
    assert.deepEqual(board.tick(testNow() + 11 * 60_000), []);
    assert.deepEqual([w.admissions('work-recall'), w.admissions('evening-course'), w.admissions('morning-brief')], [1, 1, 0]);
  } finally { w.done(); }
});

/* ---------- 12. Fourth read (3302e23): an unreadable automation folder; the weekly review across midnight ---------- */

test('#418 an automation folder that cannot be read (mode 000) fails the check: the install refuses, never « nothing due »', () => {
  const w = workerHome(-4, { weekly: true }), folder = join(w.home, '.codex', 'automations', 'news-weekly-review');
  try {
    assert.ok(installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }).due.some(j => j.title === 'Weekly news review'), 'readable: the weekly review is due in 4 minutes');
    chmodSync(folder, 0o000);
    assert.throws(() => installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }), /EACCES/);
    const check = clocked(process.execPath, ['--import', 'tsx', join(process.cwd(), 'scripts/install-check.ts'), '--data', w.data, '--home', w.home], { cwd: process.cwd(), env: w.env });
    assert.equal(check.status, 1, 'the real check exits non-zero'); assert.match(check.stderr, /INSTALL_CHECK_FAILED: .*EACCES/);
    assert.throws(() => runCheck({ root: process.cwd(), dataDir: w.data, home: w.home, run: (cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }) => clocked(cmd, args, { cwd: opts.cwd, env: w.env }) }), /EACCES/, 'the installer turns it into a refusal');
  } finally { try { chmodSync(folder, 0o700); } catch { /* gone */ } w.done(); }
});

test('#418 the weekly review admitted at Sunday 23:59:50 and run after midnight reviews Sunday\'s week, never Monday\'s', () => {
  const w = workerHome(20, { weekly: true });
  try {
    new NewsStore(w.store.db).updatePreferences({ enabled: true });
    // Sunday's week (Monday 16 Nov) already has its review: a run for Sunday's slot answers with it, and calls no model.
    w.store.db.prepare('INSERT INTO news_weekly_reviews VALUES(?,?,?,?)').run('week-of-16-nov', '2026-11-16', '2026-11-22T17:00:00Z', JSON.stringify({ id: 'week-of-16-nov', weekOf: '2026-11-16', createdAt: '2026-11-22T17:00:00Z', changes: [] }));
    const args = ['--import', 'tsx', join(process.cwd(), 'scripts/newsroom.ts'), 'weekly', '--slot', '2026-11-22'];
    // The clock: Sunday 23:59:50 in Paris at the start (the admission); Monday 00:00:01 once the weekly lock exists.
    // No model can run: PATH holds only node's folder.
    const run = clocked(process.execPath, args, { cwd: process.cwd(), env: { ...w.env, PATH: dirname(process.execPath) } },
      { at: Date.parse('2026-11-22T22:59:50Z'), then: { when: join(w.data, 'newsroom', 'weekly.lock'), at: Date.parse('2026-11-22T23:00:01Z') } });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    assert.match(run.stdout, /"review":"week-of-16-nov"/, 'Sunday\'s week, from the admitted slot');
    assert.deepEqual(w.store.db.prepare('SELECT routine,slot FROM slot_admissions').all().map(r => ({ ...r })), [{ routine: 'newsroom-weekly', slot: '2026-11-22' }]);
  } finally { w.done(); }
});

/* ---------- 13. Fifth read (14b0792): the weekly write across midnight ---------- */

/** Runs `fn` with this process's clock at `at` (moving on from there), then restores it. */
async function atClock<T>(at: number, fn: () => Promise<T>): Promise<T> {
  const Real = Date, start = Real.now();
  class TestDate extends Real { constructor(...args: []) { if (args.length === 0) super(at + (Real.now() - start)); else super(...(args as [])); } static now() { return at + (Real.now() - start); } }
  globalThis.Date = TestDate as DateConstructor;
  try { return await fn(); } finally { globalThis.Date = Real; }
}

test('#418 the first weekly review of Sunday\'s slot, answered after midnight, is written for Sunday\'s week (16 Nov), with an empty table', async () => {
  const root = temp('weekly-write'), data = join(root, 'data'); mkdirSync(data);
  const store = new BoardStore(join(data, 'board.sqlite')), news = new NewsStore(store.db);
  try {
    news.updatePreferences({ enabled: true });
    assert.equal((store.db.prepare('SELECT count(*) n FROM news_weekly_reviews').get() as { n: number }).n, 0);
    const runtime = { home: root, dataDir: data, demo: true, port: 47831, config: { sessionRoots: [] } } as unknown as Parameters<typeof reviewNewsWeek>[0];
    // Admitted for Sunday 22 Nov; the model's valid answer comes back at Monday 00:00:05 in Paris.
    const review = await atClock(Date.parse('2026-11-22T23:00:05Z'), () => reviewNewsWeek(runtime, news, async () => ({ value: { summary: { en: 'A quiet synthetic week.', fr: 'Une semaine calme.' }, changes: [] }, nativeSessionId: 'synthetic', receipts: new Set<string>(), inputTokens: 1, outputTokens: 1, observedAt: new Date().toISOString(), reused: false }), '2026-11-22'));
    assert.equal(review?.weekOf, '2026-11-16');
    assert.ok(review!.createdAt.startsWith('2026-11-22T23:00'), 'written after midnight in Paris');
    assert.deepEqual(store.db.prepare('SELECT week_of FROM news_weekly_reviews').all().map(r => ({ ...r })), [{ week_of: '2026-11-16' }], 'the review is written for the week of 16 Nov');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

/* ---------- 14. Seventh read (3540000): the install check and the catch-up share one rule ---------- */

test('#418 a slot whose catch-up launch died before its admission is due in the check until the Board starts it again', () => {
  const w = workerHome(18), O = testNow() - 18 * 60_000, day = w.today();
  try {
    const launches: string[] = [];
    let real = false;
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: (command, args, options) => { launches.push(args.join(' ')); if (real) assert.equal(clocked(command, args, options).status, 0); } });
    // O + 15: the Board launches the three untaken slots; those launches die before their admission.
    assert.equal(board.tick(O + 15 * 60_000).length, 3);
    // O + 18 (now): nothing was admitted; the Board will start them again at O + 25. The check says so.
    assert.deepEqual(installCheckAtSource({ dataDir: w.data, home: w.home, now: O + 18 * 60_000 }).due.map(j => j.id).sort(), ['evening-course', 'morning-brief', 'work-recall']);
    real = true;
    assert.deepEqual(board.tick(O + 25 * 60_000).sort(), [`evening-course@${day}`, `morning-brief@${day}`, `work-recall@${day}`], 'O + 25: started again, admitted this time');
    assert.deepEqual(installCheckAtSource({ dataDir: w.data, home: w.home, now: O + 26 * 60_000 }).due, [], 'admitted: no longer due');
  } finally { w.done(); }
});

test('#418 the Board\'s catch-up starts nothing over a worker lock its owner still holds', () => {
  const w = workerHome(20), lock = join(w.data, 'work-brief', 'worker.lock');
  try {
    mkdirSync(dirname(lock), { recursive: true }); writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    assert.deepEqual(board.tick(testNow()).sort(), [`evening-course@${w.today()}`, `morning-brief@${w.today()}`], 'the recall\'s lock is held: not started');
  } finally { w.done(); }
});

/* ---------- 15. Eighth read (4fcff23): midnight in the check's window; an unreadable lock on both sides ---------- */

test('#418 at 23:55 the check sees the recall that Codex starts at 00:03 the next day (Board running or stopped)', () => {
  const w = workerHome(20);
  try {
    w.automation('morning-work-recall', 'id = "morning-work-recall"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=0;BYMINUTE=3"\n');
    // Today's 00:03 slot ran (admitted). With the Board stopped, nobody else would start anything today anyway.
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', '2026-11-18', DEAD, null, '2026-11-17T23:03:10Z', '2026-11-17T23:04:00Z');
    const at2355 = Date.parse('2026-11-18T22:55:00Z'); // 23:55 in Paris
    for (const boardRunning of [true, false]) {
      if (!boardRunning) w.store.db.prepare("DELETE FROM slot_admissions WHERE slot='2026-11-18'").run(); // stopped: an untaken old slot must not hide the next one
      const due = installCheckAtSource({ dataDir: w.data, home: w.home, now: at2355, boardRunning }).due.filter(j => j.id === 'work-recall');
      assert.deepEqual(due.map(j => j.at), ['2026-11-18T23:03:00.000Z'], `due at 00:03 the next day (Board ${boardRunning ? 'running' : 'stopped'})`);
    }
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', '2026-11-18', DEAD, null, '2026-11-17T23:03:10Z', '2026-11-17T23:04:00Z');
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', '2026-11-19', DEAD, null, '2026-11-18T23:03:10Z', '2026-11-18T23:04:00Z');
    assert.equal(installCheckAtSource({ dataDir: w.data, home: w.home, now: at2355 }).due.some(j => j.id === 'work-recall'), false, 'the next day\'s slot already admitted: not due');
    // The Board's catch-up never looks back to yesterday: at 00:10, yesterday's slots are out of its window.
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    assert.deepEqual(board.tick(Date.parse('2026-11-18T23:10:00Z')).filter(k => k.endsWith('@2026-11-18')), []);
  } finally { w.done(); }
});

test('#418 a worker lock that cannot be read (EACCES) holds on both sides: the check refuses and the catch-up starts nothing', () => {
  const w = workerHome(20), lock = join(w.data, 'work-brief', 'worker.lock');
  try {
    mkdirSync(dirname(lock), { recursive: true }); writeFileSync(lock, JSON.stringify({ pid: DEAD })); chmodSync(lock, 0o000);
    assert.throws(() => installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }), /EACCES/, 'the check refuses');
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    assert.equal(board.tick(testNow()).includes(`work-recall@${w.today()}`), false, 'the catch-up starts nothing over it');
  } finally { try { chmodSync(lock, 0o600); } catch { /* gone */ } w.done(); }
});

/* ---------- 16. First install over a Board that wrote no slot_admissions (18 Nov 2026, 14:41) ---------- */

/**
 * Old-style records of a run, as the Board before #418 wrote them and with no slot_admissions row: the brief's edition
 * and attempt, the recall's edition and attempt, the course's receipt, a weekly review. `startedAt` in ms.
 */
function oldRecords(w: ReturnType<typeof workerHome>, day: string, startedAt: number, which: WorkerRoutine[] = ['morning-brief', 'work-recall', 'evening-course', 'newsroom-weekly']) {
  const start = new Date(startedAt).toISOString(), end = new Date(startedAt + 5 * 60_000).toISOString(), db = w.store.db;
  if (which.includes('morning-brief')) {
    const edition = { id: `news:${day}`, date: day, status: 'partial', trigger: 'catch-up', attempt: 1, startedAt: start, finishedAt: end };
    db.prepare('INSERT OR REPLACE INTO news_editions(id,date,payload) VALUES(?,?,?)').run(edition.id, day, JSON.stringify(edition));
    db.prepare('INSERT OR REPLACE INTO news_edition_attempts(edition_id,attempt,payload) VALUES(?,?,?)').run(edition.id, 1, JSON.stringify(edition));
  }
  if (which.includes('work-recall')) {
    const edition = { id: `work:${day}`, date: day, status: 'partial', startedAt: start, finishedAt: end };
    db.prepare('INSERT OR REPLACE INTO work_brief_editions(date,payload) VALUES(?,?)').run(day, JSON.stringify(edition));
    db.prepare('INSERT OR REPLACE INTO work_brief_attempts(date,started_at,payload) VALUES(?,?,?)').run(day, start, JSON.stringify(edition));
  }
  if (which.includes('evening-course')) {
    mkdirSync(join(w.data, 'artifacts', 'evening'), { recursive: true });
    writeFileSync(join(w.data, 'artifacts', 'evening', `${day}.json`), JSON.stringify({ kind: 'course-consolidation', date: day, status: 'complete', startedAt: start, finishedAt: end }));
  }
  if (which.includes('newsroom-weekly')) {
    new NewsStore(db); // its tables
    db.prepare('INSERT INTO news_weekly_reviews(id,week_of,created_at,payload) VALUES(?,?,?,?)').run(`review-${day}`, day, end, JSON.stringify({ id: `review-${day}`, weekOf: day, createdAt: end, run: { role: 'weekly', startedAt: start, finishedAt: end, outcome: 'complete' } }));
  }
}

test('#418 first install: today\'s runs recorded only by the old Board take their slots: the check sees nothing due, the catch-up launches nothing', () => {
  // Today at 14:41: the brief and the recall ran at 14:01 (the page's catch-up), long after their slots, and the old Board
  // wrote no slot_admissions row. Here the slots are 20 minutes ago and the runs started 10 minutes after them.
  const w = workerHome(20, { weekly: true }), slot = testNow() - 20 * 60_000, day = w.today();
  try {
    oldRecords(w, day, slot + 10 * 60_000);
    assert.equal(w.admissions('morning-brief') + w.admissions('work-recall') + w.admissions('evening-course') + w.admissions('newsroom-weekly'), 0, 'no admission row: the old Board wrote none');
    assert.deepEqual(installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }).due, [], 'the check: nothing due, --after-jobs installs at once');
    assert.equal(w.admissions('morning-brief') + w.admissions('work-recall'), 0, 'the check writes nothing (its transaction is rolled back)');
    const launched: string[] = [];
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: (_command, args) => { launched.push(args.join(' ')); } });
    board.start(testNow()); board.stop(); // the Board's start: its one back-fill, then its first tick
    assert.deepEqual(launched, [], 'the new Board\'s start relaunches nothing');
    assert.deepEqual(board.tick(testNow() + 11 * 60_000), [], 'nor later');
    assert.deepEqual(launched, []);
    // The Board back-filled one finished row per slot (pid 0), from the run's own record.
    const rows = w.store.db.prepare('SELECT routine,slot,pid,at,finished_at FROM slot_admissions ORDER BY routine').all() as { routine: string; slot: string; pid: number; at: string; finished_at: string }[];
    assert.deepEqual(rows.map(r => [r.routine, r.slot, r.pid]), [['evening-course', day, 0], ['morning-brief', day, 0], ['newsroom-weekly', day, 0], ['work-recall', day, 0]]);
    assert.ok(rows.every(r => r.finished_at), 'back-filled rows are finished: never « running » or « stale »');
    const after = installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() });
    assert.deepEqual([after.running, after.due, after.stale], [[], [], []], 'with the rows written: nothing running, due or stale');
    // Codex's own start of the same slot after the install: taken, no second run.
    for (const [routine] of WORKERS) assert.match(w.run(routine, 'codex'), /"status":"slot-already-taken"/, `${routine}: no second run today`);
  } finally { w.done(); }
});

test('#418 first install: a slot day with no run of its own, a run of another day, or a run by hand before the slot\'s time stays due (the original rule)', () => {
  const w = workerHome(20), slot = testNow() - 20 * 60_000, day = w.today();
  try {
    const due = () => installCheckAtSource({ dataDir: w.data, home: w.home, now: testNow() }).due.map(j => j.id).sort();
    const ALL = ['evening-course', 'morning-brief', 'work-recall'];
    assert.deepEqual(due(), ALL, 'no record at all: due');
    oldRecords(w, '2026-11-17', slot - 24 * 3600_000 + 60_000, ['morning-brief', 'work-recall', 'evening-course']);
    assert.deepEqual(due(), ALL, 'yesterday\'s runs: today still due');
    oldRecords(w, day, slot - 2 * 3600_000, ['morning-brief', 'work-recall', 'evening-course']);
    assert.deepEqual(due(), ALL, 'a run by hand two hours before the slot: the slot is still due');
    const launched: string[] = [];
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: (_command, args) => { launched.push(args.join(' ')); } });
    assert.deepEqual(board.tick(testNow()).sort(), ALL.map(r => `${r}@${day}`), 'the Board catches them up, as before');
    assert.equal(w.admissions('morning-brief') + w.admissions('work-recall') + w.admissions('evening-course'), 0, 'nothing back-filled');
    // Round 3: no early tolerance. A run 2 minutes before the slot leaves it due; a run at the slot's time takes it.
    oldRecords(w, day, slot - 2 * 60_000, ['work-recall']);
    assert.deepEqual(due(), ALL, 'a run 2 minutes early: still due');
    oldRecords(w, day, slot, ['work-recall']);
    assert.deepEqual(due(), ['evening-course', 'morning-brief']);
  } finally { w.done(); }
});

test('#418 first install: the reader\'s and the Coach\'s slots, recorded by the old Board\'s clock, are not due', () => {
  const s = sources(), now = Date.parse('2026-11-18T13:41:00Z'); // 14:41 in Paris
  try {
    const coach = JSON.stringify({ after: { enabled: true, schedule: { kind: 'interval', minutes: 360, onWake: true } } });
    const readerOn = JSON.stringify({ after: { enabled: true, schedule: { kind: 'daily', times: ['03:00'], timezone: 'Europe/Paris', onWake: true } } });
    s.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run('r1', 'reader', 1, readerOn);
    s.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run('c1', 'coach', 1, coach);
    const due = () => installCheckAtSource({ dataDir: s.data, home: s.home, now }).due.map(j => j.id).sort();
    assert.deepEqual(due(), ['coach', 'reader'], 'no clock row: the first slot catches up on wake (onWake), so both are due');
    // The old Board's clock wrote the current slot at every tick (real rows of 18 Nov), and the reader's day row exists.
    s.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?)').run('reader', 'daily:2026-11-18:03:00', 1795009356158);
    s.db.prepare('INSERT INTO workflow_schedule_state VALUES(?,?,?)').run('coach', 'interval:360:83102', 1795009353340);
    s.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('2026-11-18', DEAD, 'complete', JSON.stringify({ startedAt: '2026-11-18T02:00:05Z', finishedAt: '2026-11-18T02:40:00Z' }));
    assert.deepEqual(due(), [], 'taken by the old clock: not due, nothing running, nothing stale');
    assert.deepEqual(installCheckAtSource({ dataDir: s.data, home: s.home, now }).stale, []);
  } finally { s.done(); }
});

/* ---------- 17. First install, round 2 (review of PR 440): only a started, scheduled run of the slot's own day, by its start ---------- */

/** One brief record (edition and attempt) of `day`, as a Board before #418 wrote it. */
function briefRecord(w: ReturnType<typeof workerHome>, day: string, startedAt: number, fields: Record<string, unknown>) {
  const edition = { id: `news:${day}`, date: day, status: 'failed', attempt: 1, startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(startedAt + 60_000).toISOString(), runs: [], error: null, ...fields };
  w.store.db.prepare('INSERT OR REPLACE INTO news_editions(id,date,payload) VALUES(?,?,?)').run(edition.id, day, JSON.stringify(edition));
  w.store.db.prepare('INSERT OR REPLACE INTO news_edition_attempts(edition_id,attempt,payload) VALUES(?,?,?)').run(edition.id, 1, JSON.stringify(edition));
}
const dueIds = (w: ReturnType<typeof workerHome>, now = testNow()) => installCheckAtSource({ dataDir: w.data, home: w.home, now }).due.map(j => j.title === 'Weekly news review' ? 'newsroom-weekly' : j.id).sort();

test('#418 round 2, case 1: a brief whose worker never started (NEWS_WORKER_START_FAILED) or that was run by hand never takes the slot', () => {
  const w = workerHome(20), slot = testNow() - 20 * 60_000, day = w.today();
  try {
    // The page's catch-up could not spawn its worker: news-zephyr writes a failed edition with NEWS_WORKER_START_FAILED.
    briefRecord(w, day, slot + 5 * 60_000, { trigger: 'catch-up', error: 'NEWS_WORKER_START_FAILED' });
    assert.ok(dueIds(w).includes('morning-brief'), 'a worker that never started: the slot stays due');
    briefRecord(w, day, slot + 5 * 60_000, { trigger: 'manual', status: 'complete' });
    assert.ok(dueIds(w).includes('morning-brief'), 'a brief started by hand: the slot stays due');
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    board.start(testNow()); board.stop();
    assert.equal(w.admissions('morning-brief'), 0, 'the Board\'s back-fill writes nothing for them');
    // A scheduled worker that started, then failed: it was admitted in its day, so it takes the slot.
    briefRecord(w, day, slot + 5 * 60_000, { trigger: 'schedule', error: 'NEWS_JOB_FAILED' });
    assert.equal(dueIds(w).includes('morning-brief'), false, 'a scheduled run that started takes the slot, failed or not');
  } finally { w.done(); }
});

test('#418 round 2, case 2: a run by hand never takes the scheduled slot: an explicit admission, a page launch by hand, a run for the next day at 23:59', () => {
  const w = workerHome(20), slot = testNow() - 20 * 60_000, day = w.today();
  try {
    // The new Board: a recall by hand after the slot writes its own `explicit:` admission, then its edition of the day.
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', `explicit:${new Date(slot + 4 * 60_000).toISOString()}:4242`, 4242, null, new Date(slot + 4 * 60_000).toISOString(), new Date(slot + 9 * 60_000).toISOString());
    oldRecords(w, day, slot + 5 * 60_000, ['work-recall']);
    assert.ok(dueIds(w).includes('work-recall'), 'after an explicit admission: still due');
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    board.start(testNow()); board.stop();
    assert.equal(w.admissions('work-recall'), 1, 'only the explicit row: nothing back-filled for the day');
    // The old Board: the same record, and the page's launch by hand of that day (work_brief_launch_requests).
    w.store.db.prepare('DELETE FROM slot_admissions').run();
    assert.equal(dueIds(w).includes('work-recall'), false, 'control: the record alone takes the slot');
    w.store.db.exec('CREATE TABLE IF NOT EXISTS work_brief_launch_requests(id TEXT PRIMARY KEY,trigger TEXT NOT NULL,receipt TEXT NOT NULL)');
    w.store.db.prepare('INSERT INTO work_brief_launch_requests VALUES(?,?,?)').run('req-1', 'manual', JSON.stringify({ date: day, accepted: true, reason: 'started' }));
    assert.ok(dueIds(w).includes('work-recall'), 'a launch by hand that day: its record cannot be told apart, the slot stays due');
  } finally { w.done(); }
});

test('#418 round 2, case 2: at 23:59 Paris a recall by hand for the next day never hides the next day\'s 00:03 slot', () => {
  const w = workerHome(20);
  try {
    w.automation('morning-work-recall', 'id = "morning-work-recall"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=0;BYMINUTE=3"\n');
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,0,NULL,?,?)').run('work-recall', '2026-11-18', '2026-11-17T23:03:10Z', '2026-11-17T23:04:00Z');
    // `work-brief.ts daily 2026-11-19` at 23:59 Paris on the 18th: an edition dated the 19th that started on the 18th.
    const edition = { id: 'work:2026-11-19', date: '2026-11-19', status: 'complete', startedAt: '2026-11-18T22:59:00.000Z', finishedAt: '2026-11-18T23:02:00.000Z' };
    w.store.db.prepare('INSERT INTO work_brief_editions(date,payload) VALUES(?,?)').run(edition.date, JSON.stringify(edition));
    // The explicit row's pid 777 is a stale one by design: `alive: () => false` keeps the test off the machine's live process table
    // (on a Mac pid 777 can be a live system process, which makes the row a running recall and hides the due slot).
    const at = Date.parse('2026-11-18T22:59:30Z'), recall = () => installCheckAtSource({ dataDir: w.data, home: w.home, now: at, alive: () => false }).due.filter(j => j.id === 'work-recall').map(j => j.at);
    assert.deepEqual(recall(), ['2026-11-18T23:03:00.000Z'], 'old Board (no admission): the 00:03 slot of the 19th is still due');
    w.store.db.prepare('INSERT INTO slot_admissions(routine,slot,pid,started,at,finished_at) VALUES(?,?,?,?,?,?)').run('work-recall', 'explicit:2026-11-18T22:58:59.000Z:777', 777, null, '2026-11-18T22:58:59.000Z', null);
    assert.deepEqual(recall(), ['2026-11-18T23:03:00.000Z'], 'new Board (explicit admission): still due');
  } finally { w.done(); }
});

test('#418 round 2, case 3: the weekly review counts by its START: a review started Sunday 23:59 never takes Monday\'s slot; a review that failed after starting does', () => {
  const w = workerHome(20, { weekly: true });
  try {
    // Slot at 00:03 Paris (2026-11-17T23:03Z), the day being 2026-11-18 in Paris.
    w.automation('news-weekly-review', 'id = "news-weekly-review"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=0;BYMINUTE=3"\n');
    new NewsStore(w.store.db);
    const review = { id: 'r-late', weekOf: '2026-11-16', createdAt: '2026-11-17T23:04:00.000Z', run: { role: 'weekly', startedAt: '2026-11-17T22:59:00.000Z', finishedAt: '2026-11-17T23:04:00.000Z', outcome: 'complete' } };
    w.store.db.prepare('INSERT INTO news_weekly_reviews(id,week_of,created_at,payload) VALUES(?,?,?,?)').run(review.id, review.weekOf, review.createdAt, JSON.stringify(review));
    assert.ok(dueIds(w).includes('newsroom-weekly'), 'started the day before (23:59), ended after midnight: today\'s slot stays due');
    // A review of today's slot that started at 00:03:30 and failed: only its failure receipt records it.
    mkdirSync(join(w.data, 'newsroom', 'weekly'), { recursive: true });
    writeFileSync(join(w.data, 'newsroom', 'weekly', 'last-failure.json'), JSON.stringify({ role: 'weekly', startedAt: '2026-11-17T23:03:30.000Z', finishedAt: '2026-11-17T23:06:00.000Z', outcome: 'failed', error: 'NEWS_WEEKLY_FAILED' }));
    assert.equal(dueIds(w).includes('newsroom-weekly'), false, 'a review that failed after starting takes its slot');
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: () => {} });
    board.start(testNow()); board.stop();
    assert.deepEqual(w.store.db.prepare("SELECT slot,pid,at FROM slot_admissions WHERE routine='newsroom-weekly'").all().map(r => ({ ...r })), [{ slot: w.today(), pid: 0, at: '2026-11-17T23:03:30.000Z' }], 'back-filled from the failure receipt, at its start');
  } finally { w.done(); }
});

test('#418 round 2, case 4: the back-fill runs at the Board\'s start, under the hold: after the release Codex\'s brief is refused, never a second try', () => {
  const w = workerHome(40), slot = testNow() - 40 * 60_000, day = w.today();
  try {
    // The old Board's scheduled brief started at the slot and failed 39 minutes ago: past the 15-minute retry delay.
    briefRecord(w, day, slot, { trigger: 'schedule', error: 'NEWS_JOB_FAILED' });
    const hold = acquireHold(w.store.db, { pid: process.pid, action: 'install' }); assert.equal(hold.ok, true);
    const launched: string[] = [];
    const board = new WorkerSlots(w.store.db, { home: w.home, dataDir: w.data, env: w.env, exec: (_c, args) => { launched.push(args.join(' ')); } });
    board.start(testNow()); // synchronous: the new Board's start, before it listens and before the installer releases
    try {
      assert.equal(w.admissions('morning-brief'), 1, 'back-filled under the hold, before start() returns');
      assert.deepEqual(launched, [], 'nothing started under the hold');
      if (hold.ok) releaseHold(w.store.db, hold.token);
      assert.match(w.run('morning-brief', 'codex'), /"status":"slot-already-taken"/, 'Codex\'s start right after the release: refused');
      assert.equal(board.tick(testNow()).includes(`morning-brief@${day}`), false, 'the Board\'s next tick starts no brief');
      assert.equal(w.admissions('morning-brief'), 1);
    } finally { board.stop(); }
    // server/index.ts starts the worker slots before `serve`: the back-fill is done before the Board answers health.
    const index = readFileSync(join(process.cwd(), 'server', 'index.ts'), 'utf8');
    assert.ok(index.indexOf('new WorkerSlots(') > 0 && index.indexOf('new WorkerSlots(') < index.indexOf('serve({'), 'WorkerSlots.start() runs before the server listens');
  } finally { w.done(); }
});

/* ---------- 18. First install, round 3 (Sol's second review of 81b191d): exit tests ported from his reproduction ---------- */

const R3_ZONE = 'Europe/Paris', R3_NOW = Date.parse('2026-11-18T09:00:00Z'), R3_DAY = localDay(R3_NOW, R3_ZONE);
const r3iso = (value: string) => new Date(Date.parse(value)).toISOString();
const fakeStart = () => 1000;
/** Sol's fixture: one Board database, one Codex automation at `hour:minute` Paris, a WorkerSlots whose launches and logs are recorded. */
function r3Fixture(automationId = 'morning-intelligence-daily-edition', hour = 9, minute = 0) {
  const base = mkdtempSync(join(tmpdir(), 'install-418-r3-')), dataDir = join(base, 'data'), home = join(base, 'home');
  const automation = join(home, '.codex', 'automations', automationId), path = join(dataDir, 'board.sqlite');
  mkdirSync(automation, { recursive: true }); mkdirSync(dataDir);
  writeFileSync(join(automation, 'automation.toml'), `id = "${automationId}"\nstatus = "ACTIVE"\nrrule = "FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}"\n`);
  const store = new BoardStore(path), news = new NewsStore(store.db);
  ensureInstallTables(store.db);
  news.updatePreferences({ enabled: true, includeConversations: false });
  if (automationId === 'news-weekly-review') news.setSchedule({ weeklyAutomationId: automationId });
  const launches: string[] = [], logs: string[] = [];
  const board = new WorkerSlots(store.db, { home, dataDir, timezone: () => R3_ZONE, exec: (_c, args) => launches.push(args.join(' ')), log: line => logs.push(line) });
  const row = (routine = 'morning-brief', slot = R3_DAY) => store.db.prepare('SELECT pid,at FROM slot_admissions WHERE routine=? AND slot=?').get(routine, slot) as { pid: number; at: string } | undefined;
  const check = (when = R3_NOW) => installCheckAtSource({ home, dataDir, now: when });
  const dispose = () => { board.stop(); store.close(); rmSync(base, { recursive: true, force: true }); };
  return { automationId, home, dataDir, path, store, news, board, launches, logs, row, check, dispose };
}
/** The old Board's scheduled (or catch-up) brief that started at `startedAt` and failed a minute later. */
function legacyFailed(f: ReturnType<typeof r3Fixture>, day: string, startedAt: string, trigger: 'schedule' | 'catch-up' = 'schedule') {
  const { edition, receipt } = f.news.begin(day, trigger, r3iso(startedAt));
  assert.equal(receipt.accepted, true); assert.ok(edition);
  edition.status = 'failed'; edition.finishedAt = new Date(Date.parse(startedAt) + 60_000).toISOString(); edition.error = 'NEWS_JOB_FAILED';
  f.news.saveEdition(edition);
}
const settled = async (promise: Promise<unknown>) => { let done = false; promise.then(() => { done = true; }, () => { done = true; }); await settle(20); return done; };

test('#418 round 3, exit 1: a start failure is one transaction; an old `running` brief with no worker never proves a start', () => {
  const f = r3Fixture();
  try {
    // The old Board's spawn-error handler: its first committed write is a `running` attempt; a stop before its second write.
    const begin = f.news.begin(R3_DAY, 'catch-up', r3iso('2026-11-18T08:05:00Z'));
    assert.equal(begin.receipt.accepted, true); assert.deepEqual(begin.edition?.runs, []);
    void f.board.start(R3_NOW);
    assert.equal(f.row(), undefined, 'no back-filled admission without a proof of start');
    // The new handler (server/news-zephyr begin with startFailure writes the failed attempt at once, never `running`.
    const g = r3Fixture();
    try {
      const failed = g.news.begin(R3_DAY, 'catch-up', r3iso('2026-11-18T08:05:00Z'), undefined, 'NEWS_WORKER_START_FAILED');
      assert.deepEqual([failed.edition?.status, failed.edition?.error], ['failed', 'NEWS_WORKER_START_FAILED']);
      assert.deepEqual([g.news.edition(R3_DAY)?.status, g.news.edition(R3_DAY)?.error], ['failed', 'NEWS_WORKER_START_FAILED'], 'stored failed in one write');
      assert.ok(g.check().due.some(j => j.id === 'morning-brief'), 'the slot stays due');
    } finally { g.dispose(); }
  } finally { f.dispose(); }
});

test('#418 round 3, exit 2a: a start four minutes before the slot leaves it due; a start at the slot takes it', () => {
  const early = r3Fixture(), onTime = r3Fixture();
  try {
    legacyFailed(early, R3_DAY, '2026-11-18T07:56:00Z');
    legacyFailed(onTime, R3_DAY, '2026-11-18T08:00:00Z');
    assert.deepEqual([early, onTime].map(f => f.check().due.some(j => j.id === 'morning-brief')), [true, false], '09:00 Paris slot: 08:56 leaves it due, 09:00 takes it');
  } finally { early.dispose(); onTime.dispose(); }
});

test('#418 round 3, exit 2b: an explicit admission of the recall does not hide the old Board\'s scheduled brief (cutoff per routine)', () => {
  const f = r3Fixture();
  try {
    assert.equal(admitWorker(f.store.db, { routine: 'work-recall', day: R3_DAY, explicit: true, timezone: R3_ZONE, now: () => Date.parse('2026-11-18T08:01:00Z'), start: fakeStart }), 'admitted');
    finishWorker(f.store.db);
    legacyFailed(f, R3_DAY, '2026-11-18T08:05:00Z');
    void f.board.start(R3_NOW);
    assert.deepEqual(f.launches, [], 'the 09:00 brief already started on the old Board');
    assert.equal(f.row()?.pid, 0);
  } finally { f.dispose(); }
});

test('#418 round 3, exit 3: a weekly review by hand that failed never takes the slot; a scheduled one does (its trigger is recorded)', async () => {
  const RealDate = Date, when = Date.parse('2026-11-18T08:05:00Z');
  for (const trigger of [undefined, 'manual', 'schedule'] as const) {
    const f = r3Fixture('news-weekly-review');
    try {
      class FixedDate extends RealDate { constructor(...args: []) { if (args.length) super(...args); else super(when); } static now() { return when; } }
      globalThis.Date = FixedDate as DateConstructor;
      // The same entry point as scripts/newsroom.ts `weekly`, with a model call that fails.
      await assert.rejects(reviewNewsWeek({ home: f.home, dataDir: f.dataDir, config: {} } as Parameters<typeof reviewNewsWeek>[0], f.news, async () => { throw new Error('NEWS_WEEKLY_FAILED'); }, R3_DAY, trigger));
      globalThis.Date = RealDate;
      const receipt = JSON.parse(readFileSync(join(f.dataDir, 'newsroom', 'weekly', 'last-failure.json'), 'utf8'));
      assert.deepEqual([receipt.role, receipt.startedAt, receipt.trigger], ['weekly', new Date(when).toISOString(), trigger ?? 'manual']);
      assert.equal(f.check().due.some(j => j.title === 'Weekly news review'), trigger !== 'schedule', `${trigger ?? 'no trigger (manual)'}: ${trigger === 'schedule' ? 'taken' : 'still due'}`);
    } finally { globalThis.Date = RealDate; f.dispose(); }
  }
  // An older receipt with no trigger (before round 3) counts: the accepted limit, as for the recall and the course.
  const f = r3Fixture('news-weekly-review');
  try {
    mkdirSync(join(f.dataDir, 'newsroom', 'weekly'), { recursive: true });
    writeFileSync(join(f.dataDir, 'newsroom', 'weekly', 'last-failure.json'), JSON.stringify({ role: 'weekly', outcome: 'failed', startedAt: '2026-11-18T08:05:00Z' }));
    assert.equal(f.check().due.some(j => j.title === 'Weekly news review'), false);
  } finally { f.dispose(); }
});

test('#418 round 3, exit 4a: SQLite busy at the Board\'s start: start() resolves only once the back-fill COMMITTED, so the hold is released after it', async () => {
  const f = r3Fixture(), installer = new DatabaseSync(f.path), contender = new DatabaseSync(f.path);
  try {
    legacyFailed(f, R3_DAY, '2026-11-18T08:05:00Z');
    const hold = acquireHold(installer, { pid: process.pid, action: 'install', start: fakeStart }); assert.ok(hold.ok);
    assert.deepEqual(f.check().due, []); assert.equal(f.row(), undefined, 'the check rolls its write back');
    f.store.db.exec('PRAGMA busy_timeout=0');
    contender.exec('BEGIN IMMEDIATE');
    const ready = f.board.start(R3_NOW, { retryMs: 10 });
    assert.ok(f.logs.some(line => line.includes('database is locked')), f.logs.join('\n'));
    assert.equal(await settled(ready), false, 'not resolved: server/index.ts awaits it, so the Board does not listen and the installer cannot release');
    contender.exec('ROLLBACK');
    assert.equal(admitWorker(contender, { routine: 'morning-brief', day: R3_DAY, timezone: R3_ZONE, now: () => R3_NOW, start: fakeStart }), 'held');
    await ready;
    assert.equal(f.row()?.pid, 0, 'committed before start() resolved');
    assert.equal(releaseHold(installer, hold.token), true, 'the installer releases only now (on a healthy Board)');
    assert.equal(admitWorker(contender, { routine: 'morning-brief', day: R3_DAY, timezone: R3_ZONE, now: () => R3_NOW + 1, start: fakeStart }), 'taken');
    assert.deepEqual(f.board.tick(R3_NOW + 60_000), []); assert.equal(f.row()?.pid, 0);
    // server/index.ts awaits start() before `serve`.
    const index = readFileSync(join(process.cwd(), 'server', 'index.ts'), 'utf8');
    assert.match(index, /await new WorkerSlots\([^\n]*\)\.start\(\);/); assert.ok(index.indexOf('await new WorkerSlots(') < index.indexOf('serve({'));
  } finally { finishWorker(contender); contender.close(); installer.close(); f.dispose(); }
});

test('#418 round 3, exit 4a: a database busy past the deadline fails the Board\'s start loudly; a tick before the retry back-fills first', async () => {
  const f = r3Fixture(), contender = new DatabaseSync(f.path);
  try {
    legacyFailed(f, R3_DAY, '2026-11-18T08:05:00Z');
    f.store.db.exec('PRAGMA busy_timeout=0');
    contender.exec('BEGIN IMMEDIATE');
    await assert.rejects(f.board.start(R3_NOW, { retryMs: 5, deadlineMs: 40 }), /did not commit in 40 ms: database is locked\. The Board does not start/);
    contender.exec('ROLLBACK');
    assert.equal(f.row(), undefined);
    // Sol's control: the tick takes the lock first: it back-fills before it decides anything, and launches nothing.
    assert.deepEqual(f.board.tick(R3_NOW + 60_000), []); assert.equal(f.row()?.pid, 0);
    assert.equal(admitWorker(contender, { routine: 'morning-brief', day: R3_DAY, timezone: R3_ZONE, now: () => R3_NOW + 60_001, start: fakeStart }), 'taken');
  } finally { finishWorker(contender); contender.close(); f.dispose(); }
});

test('#418 round 3, exit 4b: a receipt unreadable at the start keeps its routine pending: no worker admitted, no launch, back-filled once readable', async () => {
  const f = r3Fixture('news-weekly-review'), receipt = join(f.dataDir, 'newsroom', 'weekly', 'last-failure.json');
  const payload = JSON.stringify({ role: 'weekly', outcome: 'failed', trigger: 'schedule', startedAt: '2026-11-18T08:05:00Z', finishedAt: '2026-11-18T08:06:00Z' });
  try {
    const hold = acquireHold(f.store.db, { pid: process.pid, action: 'install', start: fakeStart }); assert.ok(hold.ok);
    mkdirSync(dirname(receipt), { recursive: true }); writeFileSync(receipt, payload);
    assert.deepEqual(f.check().due, []);
    rmSync(receipt); mkdirSync(receipt); // EISDIR on read
    await f.board.start(R3_NOW);
    assert.ok(f.logs.some(line => /newsroom-weekly pending.*EISDIR/.test(line)), f.logs.join('\n'));
    assert.equal(f.row('newsroom-weekly'), undefined);
    releaseHold(f.store.db, hold.token);
    assert.deepEqual(f.board.tick(R3_NOW + 60_000), [], 'pending: the Board launches nothing for it');
    assert.equal(admitWorker(f.store.db, { routine: 'newsroom-weekly', day: R3_DAY, timezone: R3_ZONE, now: () => R3_NOW + 60_000, start: fakeStart }), 'held', 'pending: Codex\'s scheduled start is refused, its slot untaken');
    rmSync(receipt, { recursive: true }); writeFileSync(receipt, payload);
    assert.deepEqual(f.board.tick(R3_NOW + 120_000), []);
    assert.equal(f.row('newsroom-weekly')?.pid, 0, 'back-filled at the first tick that reads it');
    assert.equal(f.store.db.prepare('SELECT count(*) n FROM slot_backfill_pending').get()!.n, 0);
    assert.equal(admitWorker(f.store.db, { routine: 'newsroom-weekly', day: R3_DAY, timezone: R3_ZONE, now: () => R3_NOW + 120_000, start: fakeStart }), 'taken');
  } finally { f.dispose(); }
});

test('#418 round 3, DST: 02:30 Paris is absent in spring and twice in autumn; one admission', () => {
  const f = r3Fixture('morning-intelligence-daily-edition', 2, 30);
  try {
    const spring = Date.parse('2026-03-29T07:00:00Z');
    assert.deepEqual(workerOccurrences(f.home, f.automationId, spring, R3_ZONE), []);
    assert.deepEqual(f.check(spring).due, []);
    const autumn = Date.parse('2026-10-25T07:00:00Z'), autumnDay = localDay(autumn, R3_ZONE);
    assert.deepEqual(workerOccurrences(f.home, f.automationId, autumn, R3_ZONE), [Date.parse('2026-10-25T00:30:00Z'), Date.parse('2026-10-25T01:30:00Z')]);
    legacyFailed(f, autumnDay, '2026-10-25T01:31:00Z');
    assert.deepEqual(f.check(autumn).due, []); assert.equal(f.row('morning-brief', autumnDay), undefined);
    void f.board.start(autumn);
    assert.deepEqual([f.row('morning-brief', autumnDay)?.pid, f.row('morning-brief', autumnDay)?.at], [0, '2026-10-25T01:31:00.000Z']);
    assert.deepEqual(f.launches, []);
    assert.equal(admitWorker(f.store.db, { routine: 'morning-brief', day: autumnDay, timezone: R3_ZONE, now: () => autumn, start: fakeStart }), 'taken');
  } finally { f.dispose(); }
});
