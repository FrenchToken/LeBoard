import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeLatest, mergeOlder } from '../src/lib/history';
import type { TranscriptMessage } from '../shared/contracts';
const m = (id: string, text = id): TranscriptMessage => ({ id, text, role: 'assistant', createdAt: null });
test('polling updates stable messages while retaining older pages and does not duplicate overlaps', () => {
  const held = ['a','b','c','d'].map(id => m(id));
  const fresh = mergeLatest(held, [m('c','updated'),m('d'),m('e')]);
  assert.deepEqual(fresh.messages.map(x => x.id), ['a','b','c','d','e']);
  assert.equal(fresh.messages[2].text, 'updated'); assert.equal(fresh.gap, false);
  assert.deepEqual(mergeOlder(fresh.messages, [m('z'),m('a')]).map(x => x.id), ['z','a','b','c','d','e']);
  const gap = mergeLatest(held, [m('q'),m('r')]);
  assert.equal(gap.gap, true); assert.deepEqual(gap.messages, held);
  assert.equal(mergeLatest(held, []).gap, true);
});
