import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptMessage } from '../shared/contracts';
import { DisplayValuesSchema, TOOL_CALLS_KEY } from '../shared/display-preferences';
import { foldsLiveWork, visibleRows, type VisibleRow } from '../src/lib/toolCalls';

/* #471: what each « Tool calls » mode shows, on one synthetic conversation. */

const at = '2026-01-01T00:00:00Z';
const msg = (id: string, role: 'user' | 'assistant'): VisibleRow => ({ kind: 'message', key: id, message: { id, role, text: `${role} ${id}`, createdAt: at } });
const tool = (id: string, status?: string): TranscriptMessage => ({ id, role: 'system', text: '', createdAt: at, activity: { type: 'tool', title: `Read ${id}`, ...(status ? { status } : {}) } });
const task = (id: string, status: string): TranscriptMessage => ({ id, role: 'system', text: '', createdAt: at, activity: { type: 'task', title: `Task ${id}`, status } });
const run = (key: string, events: TranscriptMessage[], running = false): VisibleRow => ({ kind: 'activity', key, events, work: { startedAt: at, finishedAt: running ? null : at } });

// Turn 1: two agent messages with work around them. Turn 2: a failed task in its work. Then a compaction, and turn 3 runs.
const rows: VisibleRow[] = [
  msg('u1', 'user'), run('r1', [tool('t1'), tool('t2'), tool('t3')]), msg('a1', 'assistant'), run('r2', [tool('t4')]), msg('a2', 'assistant'),
  msg('u2', 'user'), run('r3', [tool('t5'), task('k1', 'failed')]), msg('a3', 'assistant'),
  { kind: 'activity', key: 'c1', events: [{ id: 'c1', role: 'system', text: 'summary', createdAt: at, activity: { type: 'system', title: 'Conversation compacted', compaction: true } }] },
  msg('u3', 'user'), run('r4', [tool('t6')], true),
];
const shape = (mode: Parameters<typeof visibleRows>[1]) => visibleRows(rows, mode).map(row => row.kind === 'folded' ? `[${row.rows.map(inner => inner.key).join(',')}:${row.tools}t${row.messages}m${row.other}o:${row.state}]` : row.key);

test('Show all keeps every row as it is', () => {
  assert.equal(visibleRows(rows, 'showAll'), rows);
});

test('Hide successful folds runs that all succeeded; a failure or a running run stays', () => {
  assert.deepEqual(shape('hideSuccessful'), ['u1', '[r1:3t0m0o:ok]', 'a1', '[r2:1t0m0o:ok]', 'a2', 'u2', 'r3', 'a3', 'c1', 'u3', 'r4']);
});

test('Hide all folds every run of tool calls, with its state', () => {
  assert.deepEqual(shape('hideAll'), ['u1', '[r1:3t0m0o:ok]', 'a1', '[r2:1t0m0o:ok]', 'a2', 'u2', '[r3:1t0m1o:failed]', 'a3', 'c1', 'u3', '[r4:1t0m0o:running]']);
});

test('Zen shows your messages and the final answer of each turn; the rest folds to one line per stretch', () => {
  assert.deepEqual(shape('zen'), ['u1', '[r1,a1,r2:4t1m0o:ok]', 'a2', 'u2', '[r3:1t0m1o:failed]', 'a3', 'c1', 'u3', '[r4:1t0m0o:running]']);
});

test('a folded stretch keeps the key of its first row while it grows', () => {
  const first = visibleRows(rows.slice(0, 2), 'zen').find(row => row.kind === 'folded');
  const later = visibleRows(rows, 'zen').find(row => row.kind === 'folded');
  assert.equal(first?.key, later?.key);
  assert.equal(first?.key, 'folded:r1');
});

test('live work folds only once its turn has ended', () => {
  assert.equal(foldsLiveWork('hideAll', 'ok', 3, true), false);
  assert.equal(foldsLiveWork('hideAll', 'failed', 3, false), true);
  assert.equal(foldsLiveWork('hideSuccessful', 'failed', 3, false), false);
  assert.equal(foldsLiveWork('hideSuccessful', 'ok', 3, false), true);
  assert.equal(foldsLiveWork('zen', 'ok', 0, false), true);
  assert.equal(foldsLiveWork('showAll', 'ok', 3, false), false);
});

test('the choice is a saved display preference with four values', () => {
  for (const value of ['showAll', 'hideSuccessful', 'hideAll', 'zen']) assert.ok(DisplayValuesSchema.safeParse({ [TOOL_CALLS_KEY]: value }).success, value);
  assert.equal(DisplayValuesSchema.safeParse({ [TOOL_CALLS_KEY]: 'hidden' }).success, false);
});
