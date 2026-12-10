import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awakeWindow, createSleepReader, readSleepClock, SLEEP_CLOCK_TIMEOUT_MS, type SleepClock } from '../server/workflow-sleep';

const at = (time: string) => Date.parse(`2026-11-13T${time}:00+01:00`);
const MINUTE = 60_000;
function clock() {
  let sample: SleepClock = { wallMs: at('00:28'), continuousMs: 10 * 3_600_000, awakeMs: 8 * 3_600_000, uncertaintyMs: 0 };
  return { now: () => sample.wallMs, read: async () => ({ ...sample }), set: (next: SleepClock) => { sample = next; },
    advance: (minutes: number, awakeMinutes = minutes) => { sample.wallMs += minutes * MINUTE; sample.continuousMs += minutes * MINUTE; sample.awakeMs += awakeMinutes * MINUTE; } };
}

test('one sleep: 03:30 counts 44 awake minutes, and 14:30 counts 4 h 14 min', async () => {
  const c = clock(), read = createSleepReader({ ...c, platform: 'darwin' });
  assert.equal(await read(), null, 'no history before the first checkpoint');
  c.advance(44); await read(); // 01:12, before sleep.
  c.advance(138, 0);
  assert.equal(awakeWindow(at('00:28'), at('03:30'), await read()).awakeMs, 44 * MINUTE);
  c.advance(450, 0); await read(); // 11:00, wake.
  c.advance(210);
  assert.deepEqual(awakeWindow(at('00:28'), at('14:30'), await read()), { wallMs: 842 * MINUTE, sleepMs: 588 * MINUTE, awakeMs: 254 * MINUTE });
});

test('two sleeps retain both intervals and count maintenance awake time', async () => {
  const c = clock(), read = createSleepReader({ ...c, platform: 'darwin' });
  await read(); c.advance(10); await read();
  c.advance(60, 0); await read();
  c.advance(5); await read();
  c.advance(120, 0); await read(); c.advance(20);
  const periods = await read();
  assert.equal(periods?.length, 2);
  assert.equal(awakeWindow(at('00:28'), c.now(), periods).awakeMs, 35 * MINUTE);
});

test('two sleeps between polls are counted together without inventing their exact boundaries', async () => {
  const c = clock(), read = createSleepReader({ ...c, platform: 'darwin' });
  await read(); c.advance(240, 60); // Two sleeps total 180 min; the process observed neither wake.
  const periods = await read();
  assert.equal(awakeWindow(at('00:28'), c.now(), periods).awakeMs, 60 * MINUTE);
  assert.equal(awakeWindow(c.now() - 30 * MINUTE, c.now(), periods).sleepMs, 0, 'the whole short query could have been awake');
});

test('a Board restart during sleep restores the checkpoint and completes the same sleep', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sleep-checkpoint-')), path = join(dir, 'board.sqlite');
  const c = clock(); let db = new DatabaseSync(path), read = createSleepReader({ ...c, platform: 'darwin', db });
  try {
    await read(); c.advance(44); await read();
    c.advance(138, 0); await read(); // Maintenance observation at 03:30.
    await read.stop(); db.close(); // No final clock sample or clean-shutdown write is needed.
    c.advance(450, 0); // Still asleep until 11:00; the Board is restarted on wake.
    db = new DatabaseSync(path); read = createSleepReader({ ...c, platform: 'darwin', db });
    const restored = await read();
    assert.equal(awakeWindow(at('00:28'), at('11:00'), restored).sleepMs, 588 * MINUTE);
    c.advance(210);
    assert.equal(awakeWindow(at('00:28'), at('14:30'), await read()).awakeMs, 254 * MINUTE);
    assert.equal(db.prepare('SELECT count(*) n FROM workflow_sleep_clock').get()?.n, 1);
  } finally { await read.stop(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('startup polling records sleep even when no freshness check reads the tracker', async () => {
  const c = clock(); let tick = () => {}, stopped = false, reads = 0;
  const read = createSleepReader({ ...c, platform: 'darwin', read: async () => { reads++; return c.read(); },
    every: (callback, ms) => { assert.equal(ms, MINUTE); tick = callback; return () => { stopped = true; }; } });
  read.start(); await read(); read.start(); assert.equal(reads, 1);
  c.advance(120, 0); tick();
  assert.equal(awakeWindow(at('00:28'), c.now(), await read()).sleepMs, 120 * MINUTE);
  await read.stop(); assert.equal(stopped, true); c.advance(1); tick(); await read(); assert.equal(reads, 2);
});

test('cache shares concurrent reads and failures; failed reads never extend known sleep', async () => {
  const c = clock(); let reads = 0, fail = false;
  const read = createSleepReader({ ...c, platform: 'darwin', read: async () => { reads++; if (fail) throw Error('unavailable'); return c.read(); } });
  await Promise.all([read(), read(), read()]); assert.equal(reads, 1);
  c.advance(120, 0); await read(); assert.equal(reads, 2);
  c.advance(1); fail = true;
  const old = await read(); await read(); assert.equal(reads, 3);
  c.advance(60, 0); assert.deepEqual(await read(), old);
  assert.equal(awakeWindow(at('00:28'), c.now(), old).sleepMs, 120 * MINUTE);
  fail = false; c.advance(1); assert.equal(awakeWindow(at('00:28'), c.now(), await read()).sleepMs, 180 * MINUTE);
});

test('unavailable readers, corrupt checkpoints and unsupported systems keep the wall-clock fallback', async () => {
  const c = clock(), db = new DatabaseSync(':memory:');
  try {
    createSleepReader({ ...c, platform: 'darwin', db });
    db.prepare('INSERT INTO workflow_sleep_clock VALUES(1,?)').run('{broken');
    const read = createSleepReader({ ...c, platform: 'darwin', db, read: async () => { throw Error('unavailable'); } });
    assert.equal(await read(), null);
    assert.equal(awakeWindow(at('00:28'), at('03:30'), await read()).awakeMs, 182 * MINUTE);
    const unsupported = createSleepReader({ platform: 'linux', read: async () => { throw Error('must not run'); } });
    unsupported.start(); assert.equal(await unsupported(), null); await unsupported.stop();
  } finally { db.close(); }
});

test('reboots and wall-clock jumps reset the gap instead of counting it as sleep', async () => {
  for (const next of [
    { wallMs: at('03:30'), continuousMs: 0, awakeMs: 0, uncertaintyMs: 0 },
    { wallMs: at('03:30'), continuousMs: 10 * 3_600_000 + MINUTE, awakeMs: 8 * 3_600_000 + MINUTE, uncertaintyMs: 0 },
    { wallMs: at('00:00'), continuousMs: 10 * 3_600_000 + MINUTE, awakeMs: 8 * 3_600_000 + MINUTE, uncertaintyMs: 0 },
  ]) {
    const c = clock(), read = createSleepReader({ ...c, platform: 'darwin' });
    await read(); c.set(next); assert.equal(await read(), null);
  }
});

test('sampling uncertainty cannot become sleep, and partial windows use a lower bound', async () => {
  const c = clock(), read = createSleepReader({ ...c, platform: 'darwin' });
  await read(); const previous = await c.read();
  c.set({ ...previous, wallMs: previous.wallMs + MINUTE, continuousMs: previous.continuousMs + MINUTE, awakeMs: previous.awakeMs + MINUTE - 2, uncertaintyMs: 3 });
  assert.equal(await read(), null);
  assert.deepEqual(awakeWindow(20, 80, [{ start: 10, end: 100, sleepMs: 60 }]), { wallMs: 60, sleepMs: 30, awakeMs: 30 });
  assert.equal(awakeWindow(10, 5, [{ start: 0, end: 100 }]).awakeMs, 0);
  assert.deepEqual(awakeWindow(10, 100, [{ start: 0, end: 30 }, { start: 20, end: 50 }, { start: 20, end: 50 },
    { start: 90, end: 120 }, { start: 150, end: 200 }, { start: NaN, end: 80 }]), { wallMs: 90, sleepMs: 50, awakeMs: 40 });
});

test('native clock reader returns usable counters within its deadline', { skip: process.env.MASTER_BOARD_TEST_NATIVE_SLEEP !== '1' || process.platform !== 'darwin' }, async () => {
  const start = performance.now(), sample = await readSleepClock(), elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < SLEEP_CLOCK_TIMEOUT_MS, `${elapsedMs} ms`);
  assert.ok(sample.wallMs > 0 && sample.continuousMs >= sample.awakeMs - sample.uncertaintyMs);
  console.log(`native sleep clock: ${Math.round(elapsedMs)} ms; limit ${SLEEP_CLOCK_TIMEOUT_MS} ms`);
});
