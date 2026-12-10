import test from 'node:test';
import assert from 'node:assert/strict';
import { QuestionSchema } from '../server/attention';
import { changedRows, figureLayout, FIGURE } from '../shared/question-preview';

const scene = (value: string) => ({ rows: [{ name: 'Staging', value }, { name: 'Next step', value: 'waits' }] });
const card = (extra = {}) => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Merge?', ask: 'Merge now?', accepts: { text: true },
  options: [{ id: 'merge', label: 'Merge', consequence: 'Staging moves.' }, { id: 'wait', label: 'Wait', consequence: 'Nothing moves.' }, { id: 'later', label: 'Tomorrow', consequence: 'It waits a day.' }],
  ...extra,
});
const drawn = (value: string) => ({ draw: { nodes: [{ id: 'branch', kind: 'code', label: 'Branch' }, { id: 'staging', kind: 'server', label: 'Test server', value }], edges: [{ from: 'branch', to: 'staging', label: 'deploys' }] } });
const whole = { comesFrom: 'You asked at 18:21.', standsNow: 'CI passed.', preview: { today: drawn('v1'), options: { merge: drawn('v2'), wait: drawn('v1'), later: drawn('v1') } } };

 
test('a part keeps its place across today and every option, and parts never overlap', () => {
  const today = { nodes: [{ id: 'a', kind: 'server', label: 'A' }, { id: 'b', kind: 'server', label: 'B' }], edges: [{ from: 'a', to: 'b' }] } as never;
  const option = { nodes: [{ id: 'a', kind: 'server', label: 'A' }, { id: 'b', kind: 'server', label: 'B' }, { id: 'c', kind: 'database', label: 'C' }, { id: 'd', kind: 'file', label: 'D' }], edges: [{ from: 'a', to: 'c' }, { from: 'a', to: 'd' }, { from: 'c', to: 'a' }] } as never;
  const layout = figureLayout([today, option]);
  assert.deepEqual(layout.nodes, ['a', 'b', 'c', 'd']);
  assert.ok(layout.at.a.x < layout.at.b.x, 'what feeds a part stands left of it');
  const spots = Object.values(layout.at);
  for (const [i, one] of spots.entries()) for (const two of spots.slice(i + 1)) assert.ok(Math.abs(one.x - two.x) >= FIGURE.nodeWidth || Math.abs(one.y - two.y) >= FIGURE.nodeHeight);
  assert.ok(Number.isFinite(layout.width) && Number.isFinite(layout.height), 'a loop does not break it');
});

test('the Board highlights only what an option changes', () => {
  assert.deepEqual([...changedRows(scene('v1'), scene('v2'))], ['Staging']);
  assert.deepEqual([...changedRows(scene('v1'), scene('v1'))], []);
  assert.deepEqual([...changedRows(scene('v1'), { rows: [{ name: 'New', value: 'x' }] })], ['New']);
});

test('the schema takes rows, steps or a picture, and refuses an option that does not exist', () => {
  assert.ok(QuestionSchema.safeParse(card(whole)).success);
  assert.ok(QuestionSchema.safeParse(card({ ...whole, preview: { today: { steps: ['One'] }, options: { merge: { html: '<b>x</b>', height: 120 } } } })).success);
  assert.ok(!QuestionSchema.safeParse(card({ ...whole, preview: { today: scene('v1'), options: { other: scene('v2') } } })).success);
  assert.ok(!QuestionSchema.safeParse(card({ ...whole, preview: { today: {}, options: {} } })).success, 'an empty scene shows nothing');
  assert.ok(!QuestionSchema.safeParse(card({ ...whole, preview: { today: { draw: { nodes: [{ id: 'a', kind: 'server', label: 'A' }], edges: [{ from: 'a', to: 'gone' }] } }, options: {} } })).success, 'an arrow to nothing');
});


