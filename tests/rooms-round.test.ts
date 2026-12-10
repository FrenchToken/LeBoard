import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AgentRooms, RoomError, nextInRound, type RoomNeedsYouCards, type RoomTransport } from '../server/rooms';

// #220 group controls: round order, Next, mute, pause, needs-you and Stop. Synthetic members only.
function fakeTransport() {
  const calls: { sessionId: string; text: string; requestId: string }[] = [], stopped: string[] = [];
  const states = new Map<string, ReturnType<RoomTransport['status']>>();
  const transport: RoomTransport = {
    wake: async (sessionId, text, requestId) => { calls.push({ sessionId, text, requestId }); states.set(requestId, 'queued'); return 'queued'; },
    status: (_session, id) => states.get(id) ?? 'missing',
    withdraw: () => undefined,
    turn: () => null,
    stop: (_session, id) => { stopped.push(id); states.set(id, 'done'); return true; },
  };
  return { calls, states, stopped, transport };
}
function fakeCards() {
  const asked: { sessionId: string; question: string; requestId: string }[] = [], closed: string[] = [], answered = new Set<string>();
  const cards: RoomNeedsYouCards = {
    ask: input => { asked.push(input); return `input:${input.requestId}`; },
    open: id => !closed.includes(id) && !answered.has(id),
    close: id => { closed.push(id); },
  };
  return { asked, closed, answered, cards };
}
const names = new Map([['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma']]);
function setup() {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), card = fakeCards();
  const rooms = new AgentRooms(db, fake.transport, Date.now, { cards: card.cards });
  const room = rooms.create({ mode: 'free', title: 'Synthetic review', members: ['a', 'b', 'c'].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
  return { db, fake, card, rooms, room };
}
const post = (rooms: AgentRooms, id: string, text: string, actor: string | null = null) => rooms.post(id, { text, requestId: randomUUID() }, actor);
/** A member reads its new messages and replies once, like the board_room_read / board_room_post tools. */
const reply = (rooms: AgentRooms, id: string, actor: string, text = `Reply from ${actor}.`) => { rooms.read(id, actor); return post(rooms, id, text, actor); };
const woken = (fake: ReturnType<typeof fakeTransport>) => fake.calls.map(c => c.sessionId);
const notices = (rooms: AgentRooms, id: string) => rooms.detail(id).messages.filter(m => m.kind === 'notice').map(m => m.text);
const code = (expected: string) => (error: unknown) => error instanceof RoomError && error.code === expected;

test('nextInRound walks the order once from the start, skipping muted members', () => {
  const order = [{ session_id: 'a', muted: 0 }, { session_id: 'b', muted: 1 }, { session_id: 'c', muted: 0 }];
  assert.equal(nextInRound(order, null, null).next?.session_id, 'a');
  const step = nextInRound(order, 'a', 'a');
  assert.equal(step.next?.session_id, 'c'); assert.deepEqual(step.skipped.map(m => m.session_id), ['b']);
  assert.equal(nextInRound(order, 'c', 'a').next, null, 'back at the start: the round ends');
  assert.equal(nextInRound(order, 'a', 'c').next, null, 'Beta is muted and Gamma started: the round ends');
  assert.equal(nextInRound(order, 'c', 'c').next?.session_id, 'a', 'a round started mid-list wraps to the top');
});

test('free mode on request; round order wakes one member at a time and ends after the last', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    assert.equal(room.turnMode, 'free'); assert.equal(room.nextSessionId, null);
    assert.deepEqual(room.members.map(m => [m.sessionId, m.position, m.muted]), [['a', 0, false], ['b', 1, false], ['c', 2, false]]);
    const round = rooms.setMode(room.id, { mode: 'round' });
    assert.equal(round.nextSessionId, 'a', 'idle: the first member starts the next round');
    post(rooms, room.id, '@everyone please review the change in order.'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a'], 'round order: @everyone starts the round, it does not wake everyone');
    assert.match(fake.calls[0].text, /it is your turn \(round order\)/);
    assert.match(fake.calls[0].text, /board_room_needs_you/);
    let detail = rooms.detail(room.id);
    assert.equal(detail.speakingSessionId, 'a'); assert.equal(detail.nextSessionId, 'b');
    assert.throws(() => reply(rooms, room.id, 'b'), code('ROOM_NOT_YOUR_TURN'));
    reply(rooms, room.id, 'a'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'b']);
    detail = rooms.detail(room.id);
    assert.equal(detail.speakingSessionId, 'b'); assert.equal(detail.nextSessionId, 'c'); assert.equal(detail.agentPosts, 1); assert.equal(detail.agentPostLimit, 12);
    assert.ok(detail.members.find(m => m.sessionId === 'a')!.lastReplyAt);
    reply(rooms, room.id, 'b'); await rooms.drain();
    reply(rooms, room.id, 'c'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'b', 'c'], 'each member answers once, then the round ends');
    detail = rooms.detail(room.id);
    assert.equal(detail.speakingSessionId, null); assert.equal(detail.nextSessionId, 'a');
  } finally { await rooms.stop(); db.close(); }
});

test('a mention in round mode starts the round at that member', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, '@beta you start.'); await rooms.drain();
    reply(rooms, room.id, 'b'); await rooms.drain();
    reply(rooms, room.id, 'c'); await rooms.drain();
    reply(rooms, room.id, 'a'); await rooms.drain();
    assert.deepEqual(woken(fake), ['b', 'c', 'a']);
    assert.equal(rooms.detail(room.id).speakingSessionId, null);
  } finally { await rooms.stop(); db.close(); }
});

test('Next stops the current turn, says who was skipped, and wakes the next member', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    assert.throws(() => rooms.next(room.id), code('ROOM_NOT_ROUND'));
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    const live = fake.calls[0].requestId;
    rooms.next(room.id); await rooms.drain(); await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(fake.stopped, [live], 'the running turn of the skipped member is stopped');
    assert.deepEqual(woken(fake), ['a', 'b']);
    assert.deepEqual(notices(rooms, room.id), ['Alpha was skipped']);
    assert.equal(rooms.detail(room.id).speakingSessionId, 'b');
    assert.equal((db.prepare('SELECT state FROM room_wakes WHERE id=?').get(live) as { state: string }).state, 'cancelled');
  } finally { await rooms.stop(); db.close(); }
});

test('a muted member is skipped by the round and by mentions, with one line each time', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    assert.equal(rooms.setMember(room.id, 'b', { muted: true }).members.find(m => m.sessionId === 'b')!.muted, true);
    post(rooms, room.id, '@beta @gamma what do you think?'); await rooms.drain();
    assert.deepEqual(woken(fake), ['c'], 'free mode: the muted mention does not wake');
    assert.deepEqual(notices(rooms, room.id), ['Beta is muted and was skipped']);
    reply(rooms, room.id, 'c'); fake.states.set(fake.calls[0].requestId, 'done'); await rooms.drain();
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Round now.'); await rooms.drain();
    assert.deepEqual(woken(fake), ['c', 'a']);
    reply(rooms, room.id, 'a'); await rooms.drain();
    assert.deepEqual(woken(fake), ['c', 'a', 'c'], 'round: Beta is passed');
    assert.deepEqual(notices(rooms, room.id), ['Beta is muted and was skipped', 'Beta is muted and was skipped']);
    rooms.setMember(room.id, 'b', { muted: false });
    assert.throws(() => rooms.setMember(room.id, 'z', { muted: true }), code('ROOM_MEMBER_NOT_FOUND'));
  } finally { await rooms.stop(); db.close(); }
});

test('Pause holds the next turn and refuses agent posts; Resume starts it', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    rooms.read(room.id, 'a');
    assert.equal(rooms.pause(room.id).pausedReason, 'paused-by-you');
    assert.throws(() => post(rooms, room.id, 'Late reply.', 'a'), (e: unknown) => code('ROOM_PAUSED')(e) && /paused this group/.test((e as Error).message));
    rooms.continue(room.id);
    post(rooms, room.id, 'Reply after resume.', 'a'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'b']);
    rooms.pause(room.id);
    assert.throws(() => reply(rooms, room.id, 'b'), code('ROOM_PAUSED'));
    assert.deepEqual(notices(rooms, room.id), ['You paused the group', 'You paused the group']);
  } finally { await rooms.stop(); db.close(); }
});

test('the agent message limit still pauses a round, and a hand-raise is not cleared by it', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    db.prepare('UPDATE rooms SET agent_posts=11 WHERE id=?').run(room.id);
    post(rooms, room.id, 'Go.'); db.prepare('UPDATE rooms SET agent_posts=11 WHERE id=?').run(room.id); await rooms.drain();
    reply(rooms, room.id, 'a'); await rooms.drain();
    const detail = rooms.detail(room.id);
    assert.equal(detail.pausedReason, 'Paused after 12 agent messages');
    assert.deepEqual(woken(fake), ['a'], 'the next turn waits for Resume');
    assert.equal(detail.speakingSessionId, 'b');
  } finally { await rooms.stop(); db.close(); }
});

test('needs you: the group waits, an Inbox card is made once, and his answer in the group clears it and resumes', async () => {
  const { db, fake, card, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    const input = { roomId: room.id, question: 'Should this become a practice exercise?', requestId: randomUUID() };
    const asked = rooms.needsYou(room.id, input, 'c');
    assert.equal(rooms.needsYou(room.id, input, 'c').id, asked.id, 'same requestId, same hand-raise');
    assert.equal(asked.needsYou, true);
    assert.throws(() => rooms.needsYou(room.id, { ...input, requestId: randomUUID() }, 'b'), code('ROOM_HAND_RAISED'));
    let detail = rooms.detail(room.id);
    assert.equal(detail.pausedReason, 'needs-you:c');
    assert.deepEqual(detail.needsYou && [detail.needsYou.sessionId, detail.needsYou.question, detail.needsYou.messageId], ['c', input.question, asked.id]);
    assert.equal(card.asked.length, 1); assert.equal(card.asked[0].sessionId, 'c');
    assert.equal(detail.needsYou!.cardId, `input:${card.asked[0].requestId}`);
    // The member who has the turn may finish its reply; the next turn waits.
    reply(rooms, room.id, 'a'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a']);
    assert.throws(() => reply(rooms, room.id, 'b'), code('ROOM_PAUSED'));
    post(rooms, room.id, 'Yes, make it an exercise.'); await rooms.drain();
    detail = rooms.detail(room.id);
    assert.equal(detail.needsYou, null); assert.equal(detail.pausedReason, null);
    assert.deepEqual(card.closed, [`input:${card.asked[0].requestId}`], 'the card closes: the answer is in the group');
    assert.deepEqual(woken(fake), ['a', 'b'], 'the round resumes');
  } finally { await rooms.stop(); db.close(); }
});

test('needs you through board_room_post needsHuman, answered in Inbox, resumes the group on the next tick', async () => {
  const { db, card, rooms, room } = setup();
  try {
    post(rooms, room.id, '@alpha please check.'); await rooms.drain();
    rooms.read(room.id, 'a');
    rooms.post(room.id, { text: 'Which branch should I use?', requestId: randomUUID(), needsHuman: true }, 'a');
    assert.equal(rooms.detail(room.id).pausedReason, 'needs-you:a');
    assert.throws(() => rooms.post(room.id, { text: 'x', requestId: randomUUID(), needsHuman: true }), code('ROOM_NEEDS_HUMAN_AGENT_ONLY'));
    card.answered.add(`input:${card.asked[0].requestId}`);
    await rooms.drain();
    const detail = rooms.detail(room.id);
    assert.equal(detail.needsYou, null); assert.equal(detail.pausedReason, null);
    assert.deepEqual(notices(rooms, room.id), ['Answered in Inbox. The group goes on']);
  } finally { await rooms.stop(); db.close(); }
});

test('Stop ends one member\'s live reply with the native stop and a line; the round stays on it until a new message', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    await assert.rejects(rooms.stopMember(room.id, 'a'), code('ROOM_NOT_REPLYING'));
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    const live = fake.calls[0].requestId;
    await rooms.stopMember(room.id, 'a');
    assert.deepEqual(fake.stopped, [live]);
    assert.equal((db.prepare('SELECT state FROM room_wakes WHERE id=?').get(live) as { state: string }).state, 'cancelled');
    assert.deepEqual(notices(rooms, room.id), ["You stopped Alpha's reply"]);
    await rooms.drain();
    assert.equal(rooms.detail(room.id).speakingSessionId, 'a');
    post(rooms, room.id, 'Shorter, please.'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'a'], 'a new message gives the stopped member its turn again');
  } finally { await rooms.stop(); db.close(); }
});

test('a round turn that ends without a reply moves the round on', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    fake.states.set(fake.calls[0].requestId, 'done'); await rooms.drain(); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'b']);
    assert.deepEqual(notices(rooms, room.id), ['Alpha finished without a reply']);
  } finally { await rooms.stop(); db.close(); }
});

test('the speaking order is replaced as a whole and drives the round', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    assert.throws(() => rooms.setOrder(room.id, { sessionIds: ['c', 'a'] }), code('ROOM_ORDER_INVALID'));
    assert.throws(() => rooms.setOrder(room.id, { sessionIds: ['c', 'a', 'a'] }), code('ROOM_ORDER_INVALID'));
    const ordered = rooms.setOrder(room.id, { sessionIds: ['c', 'a', 'b'] });
    assert.deepEqual(ordered.members.map(m => m.sessionId), ['c', 'a', 'b']);
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    reply(rooms, room.id, 'c'); await rooms.drain();
    assert.deepEqual(woken(fake), ['c', 'a']);
    assert.equal(rooms.setMode(room.id, { mode: 'free' }).speakingSessionId, null);
  } finally { await rooms.stop(); db.close(); }
});

test('a member that raises its hand on its turn keeps the turn; the answer wakes it again', async () => {
  const { db, fake, rooms, room } = setup();
  try {
    rooms.setMode(room.id, { mode: 'round' });
    post(rooms, room.id, 'Go.'); await rooms.drain();
    rooms.needsYou(room.id, { roomId: room.id, question: 'Which branch?', requestId: randomUUID() }, 'a');
    fake.states.set(fake.calls[0].requestId, 'done'); await rooms.drain(); await rooms.drain();
    assert.equal(rooms.detail(room.id).speakingSessionId, 'a', 'the turn waits with the hand-raiser');
    post(rooms, room.id, 'Use the main branch.'); await rooms.drain();
    assert.deepEqual(woken(fake), ['a', 'a']);
  } finally { await rooms.stop(); db.close(); }
});
