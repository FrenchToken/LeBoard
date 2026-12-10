import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AgentRooms, type RoomTransport } from '../server/rooms';

test('one-screen group creation saves the first message once and wakes each ready copy, never its parent', async () => {
  const db = new DatabaseSync(':memory:'), calls: string[] = [], states = new Map<string, 'queued'>();
  const transport: RoomTransport = { wake: async (id, _text, request) => { calls.push(id); states.set(request, 'queued'); return 'queued'; }, status: (_id, request) => states.get(request) ?? 'missing', withdraw: () => {}, turn: () => null };
  const rooms = new AgentRooms(db, transport);
  let resolveFork!: (value: {sessionId:string}) => void;
  const fork = new Promise<{sessionId:string}>(resolve => { resolveFork = resolve; });
  rooms.useForks({ fork: async () => fork });
  const input = { title: 'Launch review', firstMessage: 'Review the launch checklist.', requestId: randomUUID(), members: [{ sessionId: 'original', join: 'fork' }] };
  try {
    const room = rooms.create(input, new Map([['original', 'Reviewer']]));
    rooms.create(input, new Map());
    assert.equal(rooms.detail(room.id).messages.length, 1);
    assert.equal(rooms.detail(room.id).messages[0].text, input.firstMessage);
    await rooms.drain(); assert.deepEqual(calls, []);
    resolveFork({ sessionId: 'copy' }); await rooms.prepareForks(room.id); await new Promise(resolve => setTimeout(resolve, 5)); await rooms.drain();
    assert.deepEqual(calls, ['copy']);
    rooms.create(input, new Map()); await rooms.drain(); assert.equal(calls.length, 1);
    assert.throws(() => rooms.create({ ...input, firstMessage: 'Different message.' }, new Map()), /already used/);
  } finally { await rooms.stop(); db.close(); }
});
