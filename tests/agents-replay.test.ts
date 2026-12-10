import test from 'node:test';
import assert from 'node:assert/strict';
import { recordedDuration, replayFrame } from '../src/lib/agentsReplay';
import type { AgentsReplay, TeamNode } from '../shared/agents-team';
const time = (minute: number) => new Date(Date.UTC(2026, 10, 14, 12, minute)).toISOString();
const node = { sessionId: 'helper', mainId: null, presence: { state: 'working' } } as TeamNode;
const replay: AgentsReplay = { from: time(0), to: time(60), waits: [], coverage: [], truncated: false,
  spans: [
    { id: 'one', sessionId: 'helper', kind: 'turn', startedAt: time(10), endedAt: time(20), label: 'Turn', source: 'Board' },
    { id: 'overlap', sessionId: 'helper', kind: 'turn', startedAt: time(15), endedAt: time(30), label: 'Turn', source: 'Provider' },
    { id: 'assignment', sessionId: 'helper', kind: 'declared', startedAt: time(5), endedAt: time(45), label: 'Task', source: 'Assignment' },
  ], events: [
    { id: 'failure', sessionId: 'helper', kind: 'failure', at: time(31), label: 'Error', source: 'Provider' },
    { id: 'card', sessionId: 'helper', kind: 'card', cardId: 'question', at: time(32), label: 'Card', source: 'Card' },
    { id: 'answer', sessionId: 'helper', kind: 'answer', cardId: 'question', at: time(33), label: 'Answer saved', source: 'Card' },
    { id: 'done', sessionId: 'helper', kind: 'finish', at: time(45), label: 'Task completed', source: 'Assignment' },
  ] };
test('replay unions turn durations without counting assignment time', () => {
  assert.equal(recordedDuration(replay, 'helper', Date.parse(time(60))), 20 * 60_000);
  assert.equal(recordedDuration(replay, 'helper', Date.parse(time(17))), 7 * 60_000);
});
test('scrubbing changes appearance, failure, cards and completed shelf from recorded facts', () => {
  const at = (minute: number) => replayFrame([node], replay, Date.parse(time(minute)), false)[0];
  assert.equal(at(0).visible, false); assert.equal(at(6).visible, true);
  assert.equal(at(12).state, 'working'); assert.equal(at(31).state, 'failed');
  assert.equal(at(32).state, 'waiting'); assert.equal(at(32).cards, 1); assert.equal(at(34).cards, 0);
  assert.equal(at(46).state, 'finished');
});
test('undated helpers remain visible and latest uses current evidence, not historical completion', () => {
  assert.equal(replayFrame([{ ...node, sessionId: 'undated' }], replay, Date.parse(time(1)), false)[0].visible, true);
  assert.equal(replayFrame([{ ...node, cardIds: [] }], replay, Date.parse(time(60)), true)[0].state, 'working');
});
