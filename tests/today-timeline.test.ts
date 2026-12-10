import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineMinute } from '../src/lib/todayTimeline';

test('Today clock uses the configured zone, not the UTC date or the browser zone', () => {
  assert.equal(timelineMinute('2026-11-07T23:30:00Z', '2026-11-08', 'Europe/Paris'), 30);
  assert.equal(timelineMinute('2026-11-08T00:30:00Z', '2026-11-08', 'Asia/Kolkata'), 360);
});
test('Today clock clips overnight and multi-day events without inventing a duration', () => {
  assert.equal(timelineMinute('2026-11-07T21:00:00Z', '2026-11-08', 'Europe/Paris'), 0);
  assert.equal(timelineMinute('2026-11-08T23:30:00Z', '2026-11-08', 'Europe/Paris'), 1440);
  assert.equal(timelineMinute('2026-11-08T22:30:00Z', '2026-11-08', 'Europe/Paris'), 1410);
});
test('Today clock retains both occurrences of a repeated clock time on a 25-hour day', () => {
  for (const at of ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) assert.equal(timelineMinute(at, '2026-10-25', 'Europe/Paris'), 150);
});
