import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CalendarStore } from '../server/calendar-store';
import { CalendarEventKit, NO_SNAPSHOT_RESTART_MS, RELAUNCH_INTERVAL_MS, terminateBridge } from '../server/calendar-eventkit';

// #330: a fake launcher, a fake terminator and a fake clock. The real bridge app is never opened or signalled here.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'calendar-stuck-'));
  let now = Date.parse('2026-11-17T15:07:00Z'), nextPid = 4100;
  const store = new CalendarStore(new DatabaseSync(':memory:'), () => new Date(now));
  const steps: string[] = [];
  const running = new Set<number>();
  const bridge = new CalendarEventKit(store, { home: root, dataDir: root, demo: false, port: 47831, config: { sessionRoots: [] } },
    async (_app, config) => {
      // A fake bridge: a new process writes its pid file. A second process for the same config would lose the lock.
      if (running.size) { steps.push('launch-lost-lock'); return; }
      const pid = nextPid++; running.add(pid); writeFileSync(`${config}.pid`, String(pid)); steps.push(`launch:${pid}`);
    },
    async pidPath => {
      const pid = Number(readFileSync(pidPath, 'utf8'));
      if (!running.delete(pid)) return null;
      steps.push(`terminate:${pid}`); return pid;
    });
  const pid = () => Number(readFileSync(`${bridge.configPath}.pid`, 'utf8'));
  const range = () => { const { calendarIds: _ids, blockWords: _idsw, ...rest } = bridge.request(); return rest; };
  const snapshot = (state: 'connected' | 'denied' | 'not-determined') => bridge.accept({ ...range(), state, calendars: [], events: [] });
  return { root, store, bridge, steps, running, pid, snapshot, range, advance: (ms: number) => { now += ms; },
    close: () => rmSync(root, { recursive: true, force: true }) };
}

test('#330: Reconnect with a running bridge stops it and starts a new process (new pid)', async () => {
  const f = fixture();
  try {
    await f.bridge.connect();
    const first = f.pid();
    f.advance(90 * 60_000);
    await f.bridge.connect();
    assert.deepEqual(f.steps, [`launch:${first}`, `terminate:${first}`, `launch:${first + 1}`], 'the old process is stopped before the open');
    assert.notEqual(f.pid(), first, 'a new pid');
    assert.equal(f.running.size, 1, 'one bridge runs');
  } finally { f.close(); }
});

test('#330: a not-determined snapshot is its own state, never "connected" and never an empty calendar', async () => {
  const f = fixture();
  try {
    await f.bridge.connect();
    const state = f.snapshot('not-determined');
    assert.equal(state.state, 'not-determined');
    assert.equal(state.error, 'EVENTKIT_ACCESS_NOT_DETERMINED');
    assert.equal(f.bridge.connection().state, 'not-determined');
    assert.deepEqual(f.bridge.events(), []);
    assert.throws(() => f.bridge.accept({ ...f.range(), state: 'not-determined', calendars: [{ id: 'c', title: 'x', account: null, color: '#012345' }], events: [] }), /EVENTKIT_INVALID_STATE/);
    assert.equal(f.snapshot('denied').error, 'EVENTKIT_ACCESS_DENIED');
    assert.equal(f.snapshot('connected').state, 'connected', 'access granted: the next snapshot connects');
  } finally { f.close(); }
});

test('#330: an opened bridge with no snapshot for 2 min is restarted, at most once per 10 min', async () => {
  const f = fixture();
  try {
    await f.bridge.connect();
    const first = f.pid();
    f.advance(NO_SNAPSHOT_RESTART_MS - 1000);
    assert.equal(f.bridge.staleReason(), null);
    assert.equal(await f.bridge.relaunchIfStale(), false, '1:59 without a snapshot: wait');
    f.advance(2000);
    assert.equal(f.bridge.staleReason(), 'no-snapshot');
    assert.equal(await f.bridge.relaunchIfStale(), true, '2:01 without a snapshot: restart');
    assert.deepEqual(f.steps.slice(1), [`terminate:${first}`, `launch:${first + 1}`]);
    f.advance(NO_SNAPSHOT_RESTART_MS + 1000);
    assert.equal(await f.bridge.relaunchIfStale(), false, 'still silent, but within the 10-min limit of #322');
    f.advance(RELAUNCH_INTERVAL_MS);
    assert.equal(await f.bridge.relaunchIfStale(), true, 'after 10 min, one more restart');
    assert.equal(f.steps.filter(step => step.startsWith('launch:')).length, 3);
  } finally { f.close(); }
});

test('#330: a bridge that posts its state is not restarted while it keeps posting', async () => {
  const f = fixture();
  try {
    await f.bridge.connect();
    f.advance(5000);
    f.snapshot('not-determined');
    for (let i = 0; i < 20; i++) { f.advance(15_000); f.snapshot('not-determined'); }
    assert.equal(await f.bridge.relaunchIfStale(), false, 'waiting on the prompt, but alive');
    // It went quiet after it said "denied" (for example macOS quit it when access changed): open it again.
    f.snapshot('denied');
    f.advance(91_000);
    assert.equal(f.bridge.staleReason(), 'offline');
    assert.equal(await f.bridge.relaunchIfStale(), true);
  } finally { f.close(); }
});

test('#330: a never-launched store is never restarted', async () => {
  const f = fixture();
  try {
    f.advance(RELAUNCH_INTERVAL_MS * 3);
    assert.equal(f.bridge.staleReason(), null);
    assert.equal(await f.bridge.relaunchIfStale(), false);
    assert.equal(f.steps.length, 0);
  } finally { f.close(); }
});

test('#330: terminateBridge never signals a process that is not the bridge app', async () => {
  const root = mkdtempSync(join(tmpdir(), 'calendar-terminate-'));
  const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  try {
    const pidPath = join(root, 'bridge.json.pid');
    assert.equal(await terminateBridge(pidPath), null, 'no pid file');
    writeFileSync(pidPath, 'not a pid');
    assert.equal(await terminateBridge(pidPath), null, 'invalid pid file');
    writeFileSync(pidPath, String(other.pid));
    assert.equal(await terminateBridge(pidPath), null, 'a reused pid of another program');
    assert.equal(other.exitCode, null);
    assert.doesNotThrow(() => process.kill(other.pid!, 0), 'the other process still runs');
  } finally { other.kill(); rmSync(root, { recursive: true, force: true }); }
});
