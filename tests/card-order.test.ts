import test from 'node:test';
import assert from 'node:assert/strict';
import { cardOrder } from '../shared/card-order';

test('options come in an order that says nothing and does not move', () => {
  const options = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  assert.deepEqual(cardOrder('card-1', options), cardOrder('card-1', [...options].reverse()), 'the written order does not matter');
  assert.deepEqual(cardOrder('card-1', options).map(o => o.id).sort(), ['a', 'b', 'c', 'd'], 'none is lost');
  assert.deepEqual(options.map(o => o.id), ['a', 'b', 'c', 'd'], 'the input stays as it was');
  let first = 0;
  for (let i = 0; i < 1000; i++) if (cardOrder(`card-${i}`, options)[0].id === 'a') first++;
  assert.ok(first > 150 && first < 350, `the first written option comes first about one time in four: ${first} of 1000`);
});
