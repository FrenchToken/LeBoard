import assert from 'node:assert/strict';
import test from 'node:test';
import { compactScale } from '../src/lib/todayScale';

const at = (h: number, m = 0) => h * 60 + m;

test('the empty morning folds into one « 00–06 » segment and the day fits the width', () => {
  const scale = compactScale({ available: 1000, now: at(14, 3), first: at(7, 5) });
  assert.equal(scale.fold?.label, '00–06');
  assert.ok(Math.abs(scale.x(1440) - 1000) < 0.001);
  assert.equal(scale.x(0), 0);
  assert.ok(scale.x(at(7)) === scale.fold!.width);
});

test('a morning of less than two hours does not fold', () => {
  const scale = compactScale({ available: 800, now: at(1, 30), first: at(1, 10) });
  assert.equal(scale.fold, null);
  assert.ok(Math.abs(scale.x(at(12)) - 400) < 0.001);
});

test('x grows with the minute', () => {
  const scale = compactScale({ available: 600, now: at(10), first: at(9) });
  let last = -1;
  for (let m = 0; m <= 1440; m += 15) { const x = scale.x(m); assert.ok(x >= last); last = x; }
});

test('hour numbers: every hour on a wide line, every third hour on a phone, none under the now time', () => {
  const wide = compactScale({ available: 1200, now: at(14, 3), first: at(7, 5) });
  assert.ok(wide.hours.filter(h => h.label).length >= 12);
  const phone = compactScale({ available: 334, now: at(14, 3), first: at(7, 5) });
  for (const h of phone.hours.filter(h => h.label)) assert.equal(h.hour % 3, 0);
  for (const scale of [wide, phone]) for (const h of scale.hours.filter(h => h.label))
    assert.ok(h.x + 8 <= scale.nowLabel - 6 || h.x - 8 >= scale.nowLabel + 46 + 6, `hour ${h.hour} clears the now time`);
});

test('the now time stays inside the line', () => {
  const scale = compactScale({ available: 300, now: at(23, 59), first: null });
  assert.ok(scale.nowLabel + 46 <= 300 + 0.001);
});
