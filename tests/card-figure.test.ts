import test from 'node:test';
import assert from 'node:assert/strict';
import { QuestionSchema } from '../server/attention';
import { figureScene } from '../src/components/ContextBlocks';
import type { FigureBlock } from '../shared/attention';

// #384: the `figure` context block, from the card scene kit. Synthetic only.
const card = (context: unknown) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Sample', ask: 'Two sample questions.',
  comesFrom: 'Goal.', standsNow: 'Part.', accepts: { text: true }, parts: [{ id: 'entry', ask: 'Keep your words?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], context }, { id: 'two', ask: 'Two?' }] });

test('a figure is a scene of the card kit, with an optional when', () => {
  assert.ok(QuestionSchema.safeParse(card([{ type: 'figure', caption: 'Today.', html: '<b>entry</b>' }, { type: 'figure', when: 'entry=yes', html: '<b>entry</b><i>words</i>' }])).success);
  assert.ok(QuestionSchema.safeParse(card([{ type: 'figure', rows: [{ name: 'Free', value: '20 GB' }] }])).success);
  assert.ok(QuestionSchema.safeParse(card([{ type: 'figure', draw: { nodes: [{ id: 'a', kind: 'file', label: 'Entry' }] } }])).success);
  assert.match(JSON.stringify(QuestionSchema.safeParse(card([{ type: 'figure', caption: 'Only words.' }])).error?.issues), /A figure needs a drawing, html, steps or rows/);
  assert.equal(QuestionSchema.safeParse(card([{ type: 'figure', html: '<b>x</b>', when: 'a=b=c' }])).success, false, 'when is "<part>=<option>" or "<option>"');
  assert.equal(QuestionSchema.safeParse(card([{ type: 'figure', html: '<b>x</b>', script: 'x' }])).success, false, 'no other field');
});

test('the figures of one context are one figure: today, then one state per option', () => {
  const today: FigureBlock = { type: 'figure', caption: 'Today.', html: '<b>entry</b>' };
  const yes: FigureBlock = { type: 'figure', when: 'entry=yes', html: '<b>entry</b><i>words</i>' };
  const no: FigureBlock = { type: 'figure', when: 'entry=no', html: '<b>entry</b>' };
  assert.deepEqual(figureScene([today, yes, no], 'entry'), { part: 'entry', preview: { today: { caption: 'Today.', html: '<b>entry</b>' }, options: { yes: { html: '<b>entry</b><i>words</i>' }, no: { html: '<b>entry</b>' } } } });
  assert.equal(figureScene([today, { ...yes, when: 'yes' }], 'entry').preview.options.yes?.html, '<b>entry</b><i>words</i>', '"<option>" names an option of the part the context belongs to');
  assert.deepEqual(figureScene([today, { ...yes, when: 'yes' }], null).part, null, 'on a card without parts, the card\'s own options');
  assert.deepEqual(figureScene([yes, no], 'entry').preview.today, { html: '<b>entry</b><i>words</i>' }, 'with no figure for today, the first state stands in');
});
