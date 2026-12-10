import test from 'node:test';
import assert from 'node:assert/strict';
import { QuestionSchema } from '../server/attention';
import { ticketDocument } from '../scripts/ticket-question.mjs';

// #384: each part of a card has its own context. Synthetic cards only.
const part = (id: string, context?: unknown) => ({ id, ask: `Sample question ${id}?`, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...(context ? { context } : {}) });
const card = (parts: unknown[], extra: Record<string, unknown> = {}) => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Sample parts',
  ask: 'Two sample questions.', comesFrom: 'Goal: a sample.', standsNow: 'Part: a sample spec.', accepts: { text: true }, parts, ...extra });
const issues = (value: unknown) => { const r = QuestionSchema.safeParse(value); return r.success ? null : JSON.stringify(r.error.issues); };

test('a part carries its own context blocks, of the same kinds as the card\'s', () => {
  assert.equal(issues(card([part('one', [{ type: 'text', md: 'One sample sentence.' }]), part('two', [{ type: 'steps', steps: [{ id: 's1', text: 'First' }] }, { type: 'code', lang: 'ts', source: 'const a = 1;' }])])), null);
  assert.equal(issues(card([part('one'), part('two')], { context: [{ type: 'text', md: 'A card-level sentence.' }] })), null, 'a card-level context stays allowed');
  assert.match(issues(card([part('one', [{ type: 'html', html: '<b>x</b>' }]), part('two')]))!, /Part \\"one\\"/, 'an unknown block names its part');
  assert.match(issues(card([part('one', [{ type: 'steps', steps: [{ id: 's', text: 'A' }] }, { type: 'steps', steps: [{ id: 's', text: 'B' }] }]), part('two')]))!, /Step IDs must be unique/);
  assert.match(issues(card([part('one', Array.from({ length: 9 }, () => ({ type: 'text', md: 'x' }))), part('two')]))!, /Part \\"one\\"/, 'at most eight blocks per part');
});

test('board_ask_ticket passes a part\'s context through', () => {
  const doc = ticketDocument({ stakes: 'blocker', mode: 'design', subject: 'sample', title: 'Sample parts', goal: 'Settle it.', answerUse: 'I build it.', ask: 'Two sample questions?',
    learning: 'none', comesFrom: 'Goal: a sample.', standsNow: 'Part: a sample spec.', decisionSubject: 'other',
    parts: [part('one', [{ type: 'text', md: 'Only for part one.' }]), part('two')] });
  assert.deepEqual(doc.parts?.[0].context, [{ type: 'text', md: 'Only for part one.' }]);
  assert.equal(doc.parts?.[1].context, undefined);
  assert.equal(issues(doc), null);
});
