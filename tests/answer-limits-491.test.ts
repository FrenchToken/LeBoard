import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANSWER_LIMITS, ANSWER_MAX_BYTES, bytesOver, charsOver, renderPlainAnswer, renderPartAnswers, utf8Bytes } from '../shared/answer-limits';
import { NightBlockAnswerSchema } from '../server/night-block';
import { AnswerSchema } from '../server/attention';
import { PartInputSchema, PartsDraftInputSchema } from '../server/question-parts';
import { NativeChatAnswerSchema } from '../server/native-chat';
import { RatingInputSchema } from '../server/page-record';
import { LINE_MAX } from '../shared/page-record';
import { inputHistory } from '../server/input-history';
import type { InputRequest } from '../shared/attention';

/* #491: the box and the server use one number per answer kind. Synthetic text only. */
const uuid = () => crypto.randomUUID();
const text = (n: number) => 'a'.repeat(n);

test('the night-block server takes exactly the limit the box shows', () => {
  const body = (n: number) => ({ requestId: uuid(), itemId: 'q1', answer: { text: text(n) } });
  assert.equal(NightBlockAnswerSchema.safeParse(body(ANSWER_LIMITS.night)).success, true);
  assert.equal(NightBlockAnswerSchema.safeParse(body(ANSWER_LIMITS.night + 1)).success, false);
});

test('the card answer and the part text take exactly the card limit', () => {
  assert.equal(PartInputSchema.safeParse({ id: 'p', text: text(ANSWER_LIMITS.card) }).success, true);
  assert.equal(PartInputSchema.safeParse({ id: 'p', text: text(ANSWER_LIMITS.card + 1) }).success, false);
  const answer = (n: number) => ({ requestId: uuid(), revision: 1, contentHash: 'a'.repeat(64), route: 'tool-response', text: text(n) });
  assert.equal(AnswerSchema.safeParse(answer(ANSWER_LIMITS.card)).success, true);
  assert.equal(AnswerSchema.safeParse(answer(ANSWER_LIMITS.card + 1)).success, false);
});

test('the chat « other » answer takes exactly the chat limit', () => {
  const body = (n: number) => ({ requestId: uuid(), turnId: uuid(), promptId: uuid(), answers: { q1: [text(n)] } });
  assert.equal(NativeChatAnswerSchema.safeParse(body(ANSWER_LIMITS.chat)).success, true);
  assert.equal(NativeChatAnswerSchema.safeParse(body(ANSWER_LIMITS.chat + 1)).success, false);
});

test('the page line limit is the shared one, and the box refuses what storage would cut', () => {
  assert.equal(LINE_MAX, ANSWER_LIMITS.pageLine);
  assert.equal(ANSWER_LIMITS.pageLine, 280, 'the stored limit did not change');
  const stored = RatingInputSchema.parse({ key: 'page:x', version: '1', value: 'understood', line: text(ANSWER_LIMITS.pageLine + 40) });
  assert.equal(stored.line!.length, ANSWER_LIMITS.pageLine, 'storage cuts at the limit: that is why the box must say so');
});

test('the box side: no maxLength attribute stops a paste, and the over-limit message counts the excess', () => {
  assert.equal(charsOver(text(8000), 8000), 0);
  assert.equal(charsOver(text(8123), 8000), 123);
  assert.equal(charsOver(null, 8000), 0);
  for (const file of ['src/components/NightReview.tsx', 'src/components/PartsForm.tsx', 'src/components/NativeChat.tsx', 'src/components/PageEnd.tsx']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /maxLength=\{(8000|8001|4000|280)\}(?! disabled)/, `${file}: a silent cut`);
  }
});

test('the history list keeps 500 characters and says how long the whole answer is', () => {
  const whole = text(1200);
  const request = { id: 'r1', asker: { sessionId: 's' }, origin: 'agent', askedAt: '2026-11-07T10:00:00.000Z', text: 'Synthetic question', answer: { text: whole, savedAt: '2026-11-07T10:05:00.000Z' } } as unknown as InputRequest;
  const row = inputHistory([request]).rows[0];
  assert.equal(row.answerText!.length, 500); assert.equal(row.answerLength, 1200);
  const none = inputHistory([{ ...request, answer: undefined } as unknown as InputRequest]).rows[0];
  assert.equal(none.answerText, null); assert.equal(none.answerLength, 0);
});

test('a draft keeps a paste over the answer limit, up to the draft cap; Send alone is blocked', () => {
  const draft = (n: number) => ({ revision: 1, contentHash: 'a'.repeat(64), part: { id: 'p', text: text(n) } });
  assert.equal(PartsDraftInputSchema.safeParse(draft(9000)).success, true);
  assert.equal(PartsDraftInputSchema.safeParse(draft(ANSWER_LIMITS.draft)).success, true);
  assert.equal(PartsDraftInputSchema.safeParse(draft(ANSWER_LIMITS.draft + 1)).success, false);
  assert.ok(ANSWER_LIMITS.draft > ANSWER_LIMITS.card);
});

test('the whole-answer byte cap counts UTF-8 bytes, with multibyte text, as the server does', () => {
  assert.equal(ANSWER_MAX_BYTES, 24_576);
  const euro = '€'.repeat(8000); // 3 bytes each: 8000 characters, 24,000 bytes
  assert.equal(utf8Bytes(euro), 24_000);
  assert.equal(bytesOver(euro), 0);
  const rendered = renderPartAnswers([{ id: 'one', ask: 'Q1?', choice: null, label: null, text: euro, skipped: false }, { id: 'two', ask: 'Q2?', choice: 'a', label: 'Yes', text: euro, skipped: false }]);
  assert.equal(bytesOver(rendered), Buffer.byteLength(rendered) - ANSWER_MAX_BYTES, 'same count as the server');
  assert.ok(bytesOver(rendered) > 0);
  const plain = renderPlainAnswer({ choiceLabel: 'Yes', text: euro, code: euro });
  assert.equal(utf8Bytes(plain), Buffer.byteLength(plain));
  assert.equal(PartInputSchema.safeParse({ id: 'p', text: euro }).success, true, 'a part within the character limit but over the byte cap passes the schema: the byte cap is the second check');
});
