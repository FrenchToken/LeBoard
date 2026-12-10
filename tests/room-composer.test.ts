import test from 'node:test';
import assert from 'node:assert/strict';
import { insertRoomMention, roomMention, roomWakeLabel } from '../src/lib/rooms';

test('mention completion uses the cursor and preserves the text after it', () => {
  const text = 'Please ask @al about this.', cursor = text.indexOf(' about');
  const query = roomMention(text, cursor)!;
  assert.equal(query.query, 'al');
  const result = insertRoomMention(text, query, 'alpha');
  assert.equal(result.text, 'Please ask @alpha  about this.');
  assert.equal(result.text.slice(0, result.cursor), 'Please ask @alpha ');
  assert.equal(roomMention('mail@example.org', 8), null);
  assert.equal(roomMention('@beta done', 10), null);
  assert.equal(roomMention('A new line\n@', 12)?.query, '');
});
test('queue delivery never uses the read label, and unreachable sessions use plain words', () => {
  assert.equal(roomWakeLabel('queued'), 'Mention queued');
  assert.equal(roomWakeLabel('read'), 'Read by the tool');
  assert.equal(roomWakeLabel('unreachable'), "Can't be reached");
});
