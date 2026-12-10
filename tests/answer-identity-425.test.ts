import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryOf, destinationOf } from '../src/lib/questionCard';
import { cardOwnerFixture } from './card-owner-fixture';

// #425 (Sol review of PR 428): two readable chats claim the same card. The Board sends to neither, and the card says the
// chat identity is not confirmed (with Copy), never that the chat can no longer be read.
function copiedCall(f: ReturnType<typeof cardOwnerFixture>, native: string, card: ReturnType<typeof f.seed>) {
  const row = { type: 'assistant', sessionId: card.asker.sessionId.slice(7), timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: card.evidence.ref, name: 'mcp__master_board__board_ask_human', input: {} }] } };
  appendFileSync(join(f.project, `${native}.jsonl`), JSON.stringify(row) + '\n');
}

test('an answer whose card two readable chats claim is not sent, and the card says identity not confirmed', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), first = randomUUID(), second = randomUUID(), sends: string[] = [];
  try {
    const card = f.seed(old); f.metadata(first); f.metadata(second); copiedCall(f, first, card); copiedCall(f, second, card);
    f.service.native.conversationReferences = async () => [first, second].map(native => ({ path: join(f.project, `${native}.jsonl`), session: { id: `claude:${native}`, provider: 'claude' } as never }));
    (f.service as never as { sendQuestionAnswer: unknown }).sendQuestionAnswer = async (target: string) => { sends.push(target); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }; };
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Keep the synthetic plan.' });
    await f.service.questionAnswers.deliver(card.id);
    assert.deepEqual(sends, [], 'no send to either chat');
    const shown = f.service.decorateAnswer(f.service.attention.get(card.id));
    assert.equal(shown.answer?.delivery?.state, 'blocked');
    assert.equal(shown.answer?.delivery?.code, 'ANSWER_IDENTITY_CHANGED');
    const key = destinationOf(shown, null, false);
    assert.equal(key, 'chatIdentity');
    assert.equal(deliveryOf(key), 'not-delivered');
  } finally { await f.close(); }
});

test('a paste that cannot be tied to the card has its own line, and the toast says saved, not sent', async () => {
  const request = { answer: { collected: null, roleDelivery: null, delivery: { state: 'blocked', code: 'ANSWER_CHAT_AMBIGUOUS', transport: 'native-chat' } }, closed: null } as never;
  assert.equal(destinationOf(request, null, false), 'chatPasteAmbiguous');
  assert.equal(deliveryOf('chatPasteAmbiguous'), 'not-delivered');
  const { attentionEn } = await import('../src/i18n/attention.en');
  const { attentionFr } = await import('../src/i18n/attention.fr');
  assert.equal(attentionEn.quick.sentTo('Coach'), 'Answer saved for Coach');
  assert.equal(attentionFr.quick.sentTo('Coach'), 'Réponse enregistrée pour Coach');
});
