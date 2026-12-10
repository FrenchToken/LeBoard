import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceView, WORKSPACE_VIEW_TTL_MS } from '../server/workspace-view';
import { demoSnapshot } from '../server/demo';

test('workspace rendering shares concurrent reads, caches briefly, and refreshes on input changes or explicit refresh', async () => {
  let at = 0, key = 'a', reads = 0;
  const values = [demoSnapshot(), demoSnapshot(), demoSnapshot(), demoSnapshot()];
  const cache = new WorkspaceView(async () => values[reads++], () => key, () => at);
  const [a, b] = await Promise.all([cache.get(), cache.get()]);
  assert.equal(reads, 1); assert.equal(a, b);
  assert.equal(await cache.get(), a);
  key = 'b'; assert.equal(await cache.get(), values[1]); assert.equal(reads, 2);
  at += WORKSPACE_VIEW_TTL_MS;
  assert.equal(await cache.get(), values[2]); assert.equal(reads, 3);
  assert.equal(await cache.get(true), values[3]); assert.equal(reads, 4);
});

test('a failed workspace read is retried, and a pre-mutation response cannot replace the post-mutation cache', async () => {
  let resolve!: (value: ReturnType<typeof demoSnapshot>) => void, reads = 0;
  const before = demoSnapshot(), after = demoSnapshot();
  const cache = new WorkspaceView(async () => { reads++; if (reads === 1) throw Error('Synthetic source failure'); if (reads === 2) return new Promise<typeof before>(done => { resolve = done; }); return after; }, () => 'input');
  await assert.rejects(cache.get(), /Synthetic source failure/);
  const stale = cache.get();
  cache.invalidate();
  assert.equal(await cache.get(), after);
  resolve(before); assert.equal(await stale, before);
  assert.equal(await cache.get(), after); assert.equal(reads, 3);
});

test('inputs changed during a workspace read never label its old response as current', async () => {
  let key = 'before', reads = 0, resolve!: (value: ReturnType<typeof demoSnapshot>) => void;
  const before = demoSnapshot(), after = demoSnapshot();
  const cache = new WorkspaceView(async () => { if (++reads === 1) return new Promise<typeof before>(done => { resolve = done; }); return after; }, () => key);
  const old = cache.get();
  key = 'after'; resolve(before); await old;
  assert.equal(await cache.get(), after);
  assert.equal(reads, 2);
});

test('each workspace object keeps its own deadline after a newer object replaces it', async () => {
  let now = 0, reads = 0;
  const cache = new WorkspaceView(async () => ({ build: ++reads }), () => 'input', () => now);
  const first = await cache.get();
  now = 1100;
  const second = await cache.get();
  assert.equal(cache.freshUntil(first), 1000);
  assert.equal(cache.freshUntil(second), 2100);
  cache.invalidate();
  assert.equal(cache.freshUntil(first), now);
});
