import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AttentionStore, type Caller } from '../server/attention';
import { BoardStore } from '../server/store';
import { bandCards } from '../server/band';

const parent = '1ad6dc0b-2ab0-45d8-91b5-649bda9c3936';
const asker: Caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_1', attribution: 'confirmed-transcript' };
const base = 'http://127.0.0.1:1';

test('the band lists open cards and drops one as soon as it is answered', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  const first = store.ask(asker, { requestId: randomUUID(), question: 'First?' });
  store.ask(asker, { requestId: randomUUID(), question: 'Second?' });
  const cards = bandCards(store.list(), base);
  assert.deepEqual(cards.map(c => c.title).sort(), ['First?', 'Second?']);
  assert.ok(cards[0].url.startsWith(`${base}/inbox/`));
  store.answer(first.id, { requestId: randomUUID(), revision: first.revision, contentHash: first.contentHash, route: 'tool-response', text: 'Yes' });
  assert.deepEqual(bandCards(store.list(), base).map(c => c.title), ['Second?']);
});
