import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cardOwnerFixture } from './card-owner-fixture';
import { alreadyAnsweredHint } from '../server/service';

process.env.MASTER_BOARD_NO_JOBS = '1';
const partsDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Two synthetic limits', ask: 'Set the two synthetic limits.',
  comesFrom: 'Keep the synthetic upload service available.', standsNow: 'Review its two limits.', accepts: { text: true },
  parts: [1, 2].map(i => ({ id: `q${i}`, ask: `Keep synthetic limit ${i}?`, options: [{ id: 'keep', label: 'Keep it' }, { id: 'remove', label: 'Remove it' }] })) };

test('cancel on an unanswered card still works', async () => {
  const f = cardOwnerFixture(), owner = randomUUID();
  try {
    f.metadata(owner);const card = f.seed(owner);
    const cancelled = await f.request('cancel', owner, { questionId: card.id, reason: 'Synthetic plan is obsolete.' });
    assert.equal(cancelled.status, 200);assert.equal(cancelled.body.closed.by, 'source-cancelled');
  } finally { await f.close(); }
});

test('cancel on a card with a sent answer is refused with the answer text and time; the owner can still dismiss it', async () => {
  const f = cardOwnerFixture(), owner = randomUUID();
  try {
    f.metadata(owner);const card = f.seed(owner);
    await f.service.questionAnswers.shutdown();
    const answered = f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic plan B first.' });
    const refused = await f.request('cancel', owner, { questionId: card.id, reason: 'Synthetic plan is obsolete.' });
    assert.equal(refused.status, 409);assert.equal(refused.body.code, 'QUESTION_ALREADY_ANSWERED');
    assert.match(refused.body.hint, /a sent answer/);assert.match(refused.body.hint, /Synthetic plan B first\./);
    assert.ok(refused.body.hint.includes(answered.answer!.savedAt), 'the error gives the answer time');
    assert.equal(f.service.attention.get(card.id).closed, null, 'the answer is kept');
    // The owner's own Dismiss is a separate route and still closes the card.
    const current = f.service.attention.get(card.id);
    const dismissed = await f.api.request(`http://127.0.0.1:47899/api/requests/${card.id}/close`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47899', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ revision: current.revision, contentHash: current.contentHash }) });
    assert.equal(dismissed.status, 200);assert.equal(f.service.attention.get(card.id).closed?.by, 'user');
  } finally { await f.close(); }
});

test('cancel on a card with a saved draft answer is refused with the draft and its time', async () => {
  const f = cardOwnerFixture(), owner = randomUUID();
  try {
    f.metadata(owner);
    const card = f.service.attention.ask(f.caller(owner), { requestId: randomUUID(), document: partsDocument } as never);
    // An empty draft row (no part filled) holds no answer.
    assert.equal(f.service.attention.heldAnswer(card.id), null);
    const draft = f.service.attention.saveDraft(card.id, { revision: card.revision, contentHash: card.contentHash, part: { id: 'q1', choice: 'remove', text: 'Synthetic reason.' } });
    const refused = await f.request('cancel', owner, { questionId: card.id });
    assert.equal(refused.status, 409);assert.equal(refused.body.code, 'QUESTION_ALREADY_ANSWERED');
    assert.match(refused.body.hint, /a saved draft answer/);assert.match(refused.body.hint, /q1: Remove it: Synthetic reason\./);
    assert.ok(draft.savedAt && refused.body.hint.includes(draft.savedAt));
    assert.equal(f.service.attention.get(card.id).closed, null);
  } finally { await f.close(); }
});

test('the refusal truncates a long answer to 200 characters and says when the time is unknown', () => {
  const hint = alreadyAnsweredHint({ kind: 'draft', text: 'x'.repeat(500), at: null });
  const quoted = /"(x+…)"/.exec(hint)![1];
  assert.equal(quoted.length, 200);assert.match(hint, /time unknown/);
});
