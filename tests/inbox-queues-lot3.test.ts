import test from 'node:test';
import assert from 'node:assert/strict';
import { focusQueue, partitionInboxQueues, projectInboxQueue, readInboxFocus } from '../shared/inbox-queues';
import { hidesRecommendation, newBlockers, queueScope, readInboxFilters, writeInboxFilters } from '../src/lib/attention';
import type { InputRequest } from '../shared/attention';

/* Synthetic, neutral cards only: no real conversation, person or health data. */
const base = { schema: 'board.question/1', format: 'choose', title: 'Sample card', ask: 'Pick a colour for the sample chart?', accepts: { text: true } };
const card = (id: string, doc: object | null, extra: object = {}) => ({
  id, kind: 'question', origin: 'board-tool', text: 'Sample question', context: null, askedAt: '2026-11-24T10:00:00Z',
  closed: null, answer: null, routes: [{ kind: 'tool-response', target: null, available: true, reason: null }], waitingClient: null,
  document: doc === null ? null : { ...base, purpose: 'decision', ...doc }, ...extra,
}) as unknown as InputRequest;

/** Deep-frozen copy: any write to the input throws in strict mode. */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(frozen); Object.freeze(value); }
  return value;
}

test('case 1: explicit blocking true (taste, priority or irreversible) goes to Blocking', () => {
  const taste = projectInboxQueue(card('taste', { kind: 'decision', blocking: true, learning: 'low' }));
  assert.deepEqual(taste, { queue: 'blocking', blocking: true, learning: false, practice: false, legacyProjected: false, reason: 'taste-priority' });
  const waiting = projectInboxQueue(card('send', { kind: 'simple', blocking: true }, { waitingClient: { seenAt: '2026-11-24T10:00:00Z', connected: true } }));
  assert.equal(waiting.queue, 'blocking');
  assert.equal(waiting.reason, 'waiting-agent');
});

test('case 2: explicit blocking false with learning goes to Decide & Learn, learning kept', () => {
  const learn = card('learn', { kind: 'decision', blocking: false, learning: true });
  const state = projectInboxQueue(learn);
  assert.deepEqual(state, { queue: 'async', blocking: false, learning: true, practice: false, legacyProjected: false, reason: 'learning-decision' });
  assert.equal(hidesRecommendation(learn), true, 'a learning decision keeps the recommendation sealed');
  const review = projectInboxQueue(card('review', { kind: 'review', blocking: false, learning: 'low' }));
  assert.equal(review.queue, 'async');
  assert.equal(review.reason, 'async-review');
  assert.equal(hidesRecommendation(card('quick', { blocking: false, learning: false })), false);
  // An explicit false wins over a connected tool call and a legacy blocker field.
  assert.equal(projectInboxQueue(card('explicit', { blocking: false, blocks: true }, { waitingClient: { seenAt: '2026-11-24T10:00:00Z', connected: true } })).queue, 'async');
});

test('case 3: a practice card is always async, never blocking, whatever else it says', () => {
  const expected = { queue: 'async', blocking: false, learning: true, practice: true, legacyProjected: false, reason: 'practice' };
  assert.deepEqual(projectInboxQueue(card('p1', { purpose: 'practice' })), expected);
  assert.deepEqual(projectInboxQueue(card('p2', { kind: 'practice', blocking: true, blocks: true, ticket: { stakes: 'blocker' } })), expected);
});

test('case 4: legacy 8-field cards are projected read-only, never mutated', () => {
  const legacyBlocker = frozen(card('old-blocker', { importance: 'important', learning: 'low', ticket: { stakes: 'blocker', mode: 'design', subject: 'Sample', goal: 'Ship', answerUse: 'Pick' } }));
  const before = JSON.stringify(legacyBlocker);
  const blocker = projectInboxQueue(legacyBlocker);
  assert.deepEqual(blocker, { queue: 'blocking', blocking: true, learning: false, practice: false, legacyProjected: true, reason: 'taste-priority' });
  assert.equal(JSON.stringify(legacyBlocker), before, 'the input is unchanged');

  const legacyLearning = frozen(card('old-learning', { importance: 'not-important', learning: 'high', ticket: { stakes: 'participation', mode: 'understand', subject: 'Sample', goal: 'Learn', answerUse: 'Explain' } }));
  const learning = projectInboxQueue(legacyLearning);
  assert.deepEqual(learning, { queue: 'async', blocking: false, learning: true, practice: false, legacyProjected: true, reason: 'learning-decision' });

  // The other legacy signals.
  assert.equal(projectInboxQueue(card('perm', null, { kind: 'permission' })).reason, 'irreversible');
  assert.equal(projectInboxQueue(card('perm', null, { kind: 'permission' })).queue, 'blocking');
  assert.equal(projectInboxQueue(card('blocks', { kind: 'fact', blocks: true })).queue, 'blocking');
  assert.equal(projectInboxQueue(card('fact', { kind: 'fact' })).queue, 'async', 'a fact without `blocks` never blocks (#492)');
  assert.equal(projectInboxQueue(card('fact-wait', { kind: 'fact' }, { waitingClient: { seenAt: '2026-11-24T10:00:00Z', connected: true } })).queue, 'async');
  assert.equal(projectInboxQueue(card('plain', { })).queue, 'blocking', 'a bare decision document stays a blocker, as its card line says');
  assert.equal(projectInboxQueue(card('coach', { learning: 'low' }, { priority: { learning: 'high' } })).learning, true, 'the Coach override still reads');
});

test('partitionInboxQueues keeps the given order inside each queue', () => {
  const list = [
    card('a', { blocking: true }), card('b', { blocking: false }), card('c', { purpose: 'practice' }),
    card('d', { ticket: { stakes: 'blocker', mode: 'design', subject: 'S', goal: 'G', answerUse: 'U' } }), card('e', { kind: 'fact' }),
  ];
  const { blocking, async } = partitionInboxQueues(list);
  assert.deepEqual(blocking.map(r => r.id), ['a', 'd']);
  assert.deepEqual(async.map(r => r.id), ['b', 'c', 'e']);
  assert.equal(blocking.length + async.length, list.length);
  assert.deepEqual(partitionInboxQueues([]), { blocking: [], async: [] });
});

test('legacy focus params and ?group=practice still map without throwing', () => {
  for (const [query, queue] of [['?focus=blocks', 'blocking'], ['?focus=decisions', 'async'], ['?focus=learning', 'async'],
    ['?focus=blocking', 'blocking'], ['?focus=async', 'async'], ['?focus=nonsense', null], ['', null]] as const) {
    const filters = readInboxFilters(query);
    assert.equal(focusQueue(filters.focus), queue, query);
    assert.equal(readInboxFilters(writeInboxFilters(filters)).focus, filters.focus, `${query} round-trips`);
  }
  assert.equal(readInboxFocus(undefined), 'all');
  const practice = readInboxFilters('?group=practice&focus=blocks');
  assert.equal(practice.group, 'practice');
  const course = card('course', { purpose: 'practice', activityContext: 'study' });
  assert.equal(queueScope(course, true, practice.focus), true, 'the Practice view still lists course practice');
  assert.equal(queueScope(course, false, 'async'), true, 'the main list shows Tutor practice in Decide & Learn');
  assert.equal(queueScope(course, false, 'blocks'), false);
  assert.equal(queueScope(card('x', { blocking: true }), false, 'decisions'), false);
});

test('the bell rings for the Blocking queue only', () => {
  const known = new Set<string>();
  const ring = newBlockers([card('b', { blocking: true }), card('n', { blocking: false }), card('p', { purpose: 'practice' })], known);
  assert.deepEqual(ring.map(r => r.id), ['b']);
});
