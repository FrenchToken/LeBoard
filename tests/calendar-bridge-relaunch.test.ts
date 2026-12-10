import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CalendarStore } from '../server/calendar-store';
import { CalendarEventKit, RELAUNCH_INTERVAL_MS } from '../server/calendar-eventkit';

// #322: a fake launcher and a fake clock. The real bridge app is never opened here.
function fixture(options: { demo?: boolean; fail?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'calendar-relaunch-'));
  let now = Date.parse('2026-11-17T09:00:00Z');
  const store = new CalendarStore(new DatabaseSync(':memory:'), () => new Date(now));
  const launches: string[] = [];
  const bridge = new CalendarEventKit(store, { home: root, dataDir: root, demo: options.demo ?? false, port: 47831, config: { sessionRoots: [] } },
    async (_app, config) => { launches.push(config); if (options.fail) throw Error('app missing'); });
  const connected = (heartbeat: string | null) => {
    store.setMeta('eventkit-connection', JSON.stringify({ state: 'connected', from: null, to: null, lastSyncedAt: '2026-11-04T22:59:00Z', error: null }));
    if (heartbeat) store.setMeta('eventkit-heartbeat', heartbeat);
  };
  return { root, store, bridge, launches, connected, advance: (ms: number) => { now += ms; }, at: () => new Date(now).toISOString(),
    close: () => rmSync(root, { recursive: true, force: true }) };
}

test('#322: connected state with a stale heartbeat relaunches the bridge once, and not again within 10 minutes', async () => {
  const f = fixture();
  try {
    f.connected('2026-11-04T22:59:00Z');
    assert.equal(f.bridge.connection().error, 'EVENTKIT_BRIDGE_OFFLINE');
    assert.equal(await f.bridge.relaunchIfStale(), true);
    assert.deepEqual(f.launches, [f.bridge.configPath], 'the launch path gets the bridge config');
    assert.equal(f.bridge.connection().state, 'unavailable', 'the saved state is not rewritten: offline until the app sends a snapshot');
    f.advance(9 * 60_000);
    assert.equal(await f.bridge.relaunchIfStale(), false);
    assert.equal(f.launches.length, 1, 'no second launch within 10 minutes');
    f.advance(RELAUNCH_INTERVAL_MS - 9 * 60_000);
    assert.equal(await f.bridge.relaunchIfStale(), true);
    assert.equal(f.launches.length, 2, 'one more launch after 10 minutes');
  } finally { f.close(); }
});

test('#322: the rate limit survives a Board restart', async () => {
  const f = fixture();
  try {
    f.connected('2026-11-04T22:59:00Z');
    await f.bridge.relaunchIfStale();
    const restarted = new CalendarEventKit(f.store, f.bridge.runtime, async () => { f.launches.push('restarted'); });
    f.advance(60_000);
    assert.equal(await restarted.relaunchIfStale(), false);
    assert.equal(f.launches.length, 1);
  } finally { f.close(); }
});

test('#322: concurrent ticks share one launch', async () => {
  const f = fixture();
  try {
    f.connected(null);
    const [a, b] = await Promise.all([f.bridge.relaunchIfStale(), f.bridge.relaunchIfStale()]);
    assert.equal(a, true); assert.equal(b, true);
    assert.equal(f.launches.length, 1);
  } finally { f.close(); }
});

test('#322: no relaunch for a fresh heartbeat, a never-connected bridge, a denied access, or demo mode', async () => {
  const fresh = fixture();
  try {
    fresh.connected(fresh.at());
    fresh.advance(60_000);
    assert.equal(await fresh.bridge.relaunchIfStale(), false, 'heartbeat 60 s old is not stale');
    fresh.advance(31_000);
    assert.equal(await fresh.bridge.relaunchIfStale(), true, 'heartbeat 91 s old is stale');
  } finally { fresh.close(); }
  const never = fixture();
  try {
    assert.equal(await never.bridge.relaunchIfStale(), false);
    never.store.setMeta('eventkit-connection', JSON.stringify({ state: 'denied', from: null, to: null, lastSyncedAt: null, error: 'EVENTKIT_ACCESS_DENIED' }));
    assert.equal(await never.bridge.relaunchIfStale(), false);
    assert.equal(never.launches.length, 0);
  } finally { never.close(); }
  const demo = fixture({ demo: true });
  try {
    demo.connected('2026-11-04T22:59:00Z');
    assert.equal(await demo.bridge.relaunchIfStale(), false);
    assert.equal(demo.launches.length, 0, 'demo mode never opens the app');
  } finally { demo.close(); }
});

test('#322: a failed relaunch keeps the saved connected state and waits 10 minutes', async () => {
  const f = fixture({ fail: true });
  try {
    f.connected('2026-11-04T22:59:00Z');
    assert.equal(await f.bridge.relaunchIfStale(), false);
    assert.equal(f.bridge.connection().error, 'EVENTKIT_BRIDGE_OFFLINE', 'still reported as offline, still eligible later');
    f.advance(60_000);
    await f.bridge.relaunchIfStale();
    assert.equal(f.launches.length, 1);
    f.advance(RELAUNCH_INTERVAL_MS);
    await f.bridge.relaunchIfStale();
    assert.equal(f.launches.length, 2);
  } finally { f.close(); }
});
