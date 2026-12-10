import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectioned } from '../server/sections';
import { knownParam, mergeSections } from '../shared/sections';

const read = (tickets: string[], sessions: string[]) => ({ tickets, sessions, fetchedAt: '2026-10-31T19:00:00Z' });

test('an unchanged section is left out and comes back from the previous read, by reference', () => {
  const first = sectioned(read(['t1', 't2'], ['s1']), ['tickets', 'sessions'], undefined);
  assert.deepEqual(first.unchanged, [], 'a client that holds nothing gets everything');
  const previous = mergeSections<ReturnType<typeof read>>(null, first)!;
  // Same tickets, one session changed: only sessions travel.
  const second = sectioned(read(['t1', 't2'], ['s1', 's2']), ['tickets', 'sessions'], knownParam(first.sectionHashes!));
  assert.equal('tickets' in second, false);
  assert.deepEqual(second.unchanged, ['tickets']);
  const merged = mergeSections(previous, second)!;
  assert.equal(merged.tickets, previous.tickets, 'the kept section is the same object, so views do not recompute');
  assert.deepEqual(merged.sessions, ['s1', 's2']);
  assert.equal('sectionHashes' in merged || 'unchanged' in merged, false);
});

test('a client that lost a section reads everything again', () => {
  const first = sectioned(read(['t1'], ['s1']), ['tickets', 'sessions'], undefined);
  const second = sectioned(read(['t1'], ['s1']), ['tickets', 'sessions'], knownParam(first.sectionHashes!));
  assert.equal(mergeSections({ sessions: ['s1'] } as unknown as ReturnType<typeof read>, second), null);
  assert.equal(mergeSections(null, second), null);
  // A stale or forged hash only costs a full section.
  assert.deepEqual(sectioned(read(['t1'], ['s1']), ['tickets'], 'tickets:nope,other:x').unchanged, []);
});
