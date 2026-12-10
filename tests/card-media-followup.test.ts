import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { AttentionStore, FeedbackSchema, isLocalMediaUrl } from '../server/attention';
import {
  blockFollowUpCount, blockFollowUpInput, cardBlocksOf, feedbackAboutLabel, isBoardLocalMediaUrl, mediaBlocksOf, safeMediaUrl,
  type CardBlock, type CardFeedback, type CardMediaBlock, type QuestionDocument,
} from '../shared/attention';

// Lot 2C: local media in a card and a follow-up on one block. Synthetic, neutral fixtures only.
const LOCAL = ['/api/files/flow.mp4', '/api/artifacts/a/b.webm?v=2', 'http://127.0.0.1:47831/api/files/flow.png', 'http://localhost:47831/api/files/still.png', 'http://127.0.0.1/a.png'];
const REFUSED = ['https://evil.example/a.mp4', 'http://evil.example/a.mp4', '//evil.example/a.mp4', 'http://127.0.0.1@evil.example/a.mp4',
  'http://localhost.evil.example/a.mp4', 'http://127.0.0.1:47831@evil.example/a.mp4', 'javascript:alert(1)', 'JavaScript:alert(1)',
  'data:video/mp4;base64,AAAA', 'data:image/png;base64,AAAA', 'blob:http://127.0.0.1:47831/x', 'file:///tmp/a.png', '/api/../secret',
  '/api/%2e%2e/secret', '/api/%2E%2E/secret', '/static/a.png', 'api/files/a.png', ' /api/files/a.png', '/api/files/a b.png', '/api/files\\a.png', ''];

test('the client draws media only from a Board-local address', () => {
  for (const src of LOCAL) {
    assert.equal(isBoardLocalMediaUrl(src), true, src);
    assert.equal(safeMediaUrl(src), src, src);
    assert.equal(isLocalMediaUrl(src), true, `the server accepts what the client draws: ${src}`);
  }
  for (const src of REFUSED) {
    assert.equal(isBoardLocalMediaUrl(src), false, src);
    assert.equal(safeMediaUrl(src), null, src);
  }
  for (const value of [undefined, null, 42, {}, ['/api/a.png']]) assert.equal(safeMediaUrl(value), null, String(value));
  assert.equal(isBoardLocalMediaUrl(`/api/${'a'.repeat(1000)}`), false, 'too long');
  // The client is stricter than the server on an encoded dot, which a browser resolves as `..`.
  assert.equal(isLocalMediaUrl('/api/%2e%2e/secret'), true);
  assert.equal(isBoardLocalMediaUrl('/api/%2e%2e/secret'), false);
});

test('cardBlocksOf keeps media pieces in order, with their index in content', () => {
  const video: CardMediaBlock = { type: 'media', mediaKind: 'video', src: '/api/files/flow.mp4', poster: '/api/files/flow.png', caption: 'The flow, 12 s' };
  const image: CardMediaBlock = { type: 'media', mediaKind: 'image', src: 'http://127.0.0.1:47831/api/files/still.png', part: 'second' };
  const content: CardBlock[] = [{ type: 'text', text: 'Two pieces: the flow and the still.' }, video, { type: 'table', columns: ['Option', 'Cost'], rows: [['Keep', '0']] }, image];
  const doc = { content } as Pick<QuestionDocument, 'content'>;
  assert.deepEqual(cardBlocksOf(doc).map(block => block.type), ['text', 'media', 'table', 'media']);
  assert.deepEqual(mediaBlocksOf(doc), [video, image]);
  assert.equal(cardBlocksOf(doc).indexOf(image), 3, 'a block is found by identity, so a filtered list keeps its index');
  assert.deepEqual(cardBlocksOf(null), []);
  assert.deepEqual(cardBlocksOf({ content: undefined }), []);
  assert.deepEqual(mediaBlocksOf({ content: [{ type: 'text', text: 'No media.' }] }), []);
});

test('a block follow-up sends the card revision, trimmed words and the block index', () => {
  const operation = randomUUID();
  assert.deepEqual(blockFollowUpInput({ revision: 3 }, operation, '  Why this still?  ', 1), { requestId: operation, revision: 3, text: 'Why this still?', aboutBlockIndex: 1 });
  assert.equal(FeedbackSchema.safeParse(blockFollowUpInput({ revision: 3 }, operation, 'Why?', 0)).success, true, 'the server schema takes it');
  assert.throws(() => blockFollowUpInput({ revision: 1 }, operation, 'Why?', -1), RangeError);
  assert.throws(() => blockFollowUpInput({ revision: 1 }, operation, 'Why?', 1.5), RangeError);

  const feedback: CardFeedback[] = [
    { id: 'a', revision: 1, text: 'Why this flow?', at: '2026-11-24T10:00:00Z', aboutBlockIndex: 1 },
    { id: 'b', revision: 1, text: 'And the end?', at: '2026-11-24T10:01:00Z', aboutBlockIndex: 1 },
    { id: 'c', revision: 1, text: 'Line two?', at: '2026-11-24T10:02:00Z', aboutRef: { kind: 'file', path: '/tmp/synthetic/seed.md', startLine: 2 } },
    { id: 'd', revision: 1, text: 'This card is unclear.', at: '2026-11-24T10:03:00Z' },
  ];
  assert.equal(blockFollowUpCount({ feedback }, 1), 2);
  assert.equal(blockFollowUpCount({ feedback }, 0), 0, 'index 0 is not confused with no index');
  assert.equal(blockFollowUpCount({}, 1), 0);
  assert.deepEqual(feedback.map(item => feedbackAboutLabel(item, false)), ['Piece 2', 'Piece 2', 'File · seed.md:2', null]);
  assert.equal(feedbackAboutLabel(feedback[0], true), 'Pièce 2');
  assert.equal(feedbackAboutLabel({ aboutBlockIndex: 0 }, false), 'Piece 1');
  assert.equal(feedbackAboutLabel({ aboutRef: { kind: 'conversation', sessionId: 's', messageId: 'm' } }, false), 'Conversation');
  assert.equal(feedbackAboutLabel({ aboutRef: { kind: 'artifact', id: 'synthetic-page' } }, true), 'Page');
});

test('a follow-up built on the client lands on the right block of a card with media', () => {
  const root = mkdtempSync(join(tmpdir(), 'card-media-followup-'));
  const store = new BoardStore(join(root, 'board.sqlite'));
  try {
    const attention = new AttentionStore(store.db);
    const caller = { sessionId: 'claude:synthetic-media-followup', attribution: 'confirmed-transcript' } as never;
    const document = { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Keep the filter', ask: 'Keep the filter?',
      accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }],
      content: [{ type: 'text', text: 'Two pieces.' }, { type: 'media', mediaKind: 'video', src: '/api/files/flow.mp4', caption: 'The flow' }] };
    const card = attention.ask(caller, { requestId: randomUUID(), document: document as never });
    const blocks = cardBlocksOf(card.document);
    const index = blocks.findIndex(block => block.type === 'media');
    assert.equal(index, 1);
    const sent = attention.addFeedback(card.id, blockFollowUpInput(card, randomUUID(), 'What happens at the end of the flow?', index));
    assert.equal(sent.feedback?.[0]?.aboutBlockIndex, 1);
    assert.equal(blockFollowUpCount(sent, 1), 1);
    assert.equal(feedbackAboutLabel(sent.feedback![0]!, false), 'Piece 2');
    assert.throws(() => attention.addFeedback(card.id, blockFollowUpInput(card, randomUUID(), 'Which one?', blocks.length)), /FEEDBACK_BLOCK_UNKNOWN/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
