import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopRoleBindings } from '../server/desktop-role-bindings';
import { PAGE_WAIT_MS, SCAN_FLOOR_MS, brieflyWait, scanGap } from '../server/scan-pace';

test('a scan takes at most a fifth of the time, whatever pages poll', () => {
  assert.equal(scanGap(0), SCAN_FLOOR_MS);
  assert.equal(scanGap(1000), SCAN_FLOOR_MS);
  assert.equal(scanGap(5600), 28_000, 'the 5.6 s scan measured on 1/11');
});

test('a page waits for the first check of the Desktop list, then never again', async () => {
  let reads = 0, release!: () => void, now = 1_000_000;
  const roles = { all: () => [{ role: 'coach', desktopId: 'd', mode: 'managed' }], snapshot: () => ({ role: 'coach', desktopId: 'd', nativeId: 'n' }) };
  const bindings = new DesktopRoleBindings(roles as never, async () => { reads++; await new Promise<void>(done => { release = done; }); return []; }, () => now);
  let first = false;
  const opening = bindings.freshen().then(() => { first = true; });
  await new Promise(done => setTimeout(done, 5));
  assert.equal(first, false, 'the first answer waits');
  release(); await opening;
  now += 5000;
  await bindings.freshen();
  assert.equal(reads, 2, 'the next check started');
  assert.equal(await Promise.race([bindings.freshen().then(() => 'answered'), new Promise(done => setTimeout(() => done('waited'), PAGE_WAIT_MS + 200))]), 'answered', 'a slow check does not hold the page');
  release();
});

// Found by Sol's review on 1/11: a chat that Desktop continued stayed listed under its old id for 60 s, and opening it failed.
test('a quick check ends before the page answers, so the page is exact', async () => {
  let done = false;
  await brieflyWait(new Promise<void>(end => setTimeout(() => { done = true; end(); }, 20)));
  assert.equal(done, true);
  await brieflyWait(Promise.reject(Error('down')));
});
