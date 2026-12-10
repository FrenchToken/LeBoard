import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRooms, RoomError, ROOM_PAUSED, type RoomTransport, type RoomTurn } from '../server/rooms';
import './private-patterns';

function fakeTransport() {
  const calls: { sessionId: string; text: string; requestId: string }[] = [];
  const states = new Map<string, ReturnType<RoomTransport['status']>>();
  const turns = new Map<string, RoomTurn>();
  const transport: RoomTransport = {
    wake: async (sessionId, text, requestId) => { calls.push({ sessionId, text, requestId }); states.set(requestId, 'queued'); return 'queued'; },
    status: (_session, id) => states.get(id) ?? 'missing',
    withdraw: (_session, id) => { states.set(id, 'done'); },
    turn: (_session, id) => turns.get(id) ?? null,
  };
  return { calls, states, turns, transport };
}
const names = new Map([['a', 'Alpha'], ['b', 'Beta'], ['c', 'Gamma'], ['d', 'Delta'], ['e', 'Epsilon']]);
const create = (rooms: AgentRooms, sessionIds = ['a', 'b', 'c']) => rooms.create({ mode: 'free', title: 'Synthetic discussion', members: sessionIds.map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
const post = (rooms: AgentRooms, id: string, text: string, actor: string | null = null) => rooms.post(id, { text, requestId: randomUUID() }, actor);
const agentPosts = (db: DatabaseSync, id: string) => (db.prepare('SELECT agent_posts AS n FROM rooms WHERE id=?').get(id) as { n: number }).n;
const code = (expected: string) => (error: unknown) => error instanceof RoomError && error.code === expected;

test('membership in two rooms keeps unmentioned history without waking; mentions wake exactly once', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), rooms = new AgentRooms(db, fake.transport);
  try {
    const one = create(rooms), two = create(rooms);
    const plain = post(rooms, one.id, 'Context for everyone, without a mention.');
    await rooms.drain(); assert.equal(fake.calls.length, 0);
    const input = { text: '@alpha please compare these options.', requestId: randomUUID() };
    const mention = rooms.post(one.id, input); rooms.post(one.id, input);
    await rooms.drain(); await rooms.drain();
    assert.deepEqual(fake.calls.map(call => call.sessionId), ['a']);
    assert.match(fake.calls[0].text, /Read with board_room_read, reply once with board_room_post/);
    assert.ok(!fake.calls[0].text.includes(input.text), 'wake contains no room message disguised as a human request');
    assert.deepEqual(rooms.detail(one.id).messages.map(m => rooms.readBy(m.id)), [[], []], 'queue acknowledgement is not a read');
    const read = rooms.read(one.id, 'a');
    assert.deepEqual(read.messages.map(m => m.id), [plain.id, mention.id]);
    assert.deepEqual(rooms.read(one.id, 'a').messages, []);
    assert.deepEqual(rooms.detail(one.id).messages.map(m => rooms.readBy(m.id)), [['a'], ['a']]);
    assert.deepEqual(rooms.read(two.id, 'a').messages, []);
    assert.equal(rooms.detail(two.id).members.some(m => m.sessionId === 'a'), true);
    assert.throws(() => rooms.read(one.id, 'outside'), code('ROOM_MEMBER_REQUIRED'));
  } finally { await rooms.stop(); db.close(); }
});

test('a reply needs a fresh incoming tool read; one reply can mention only chosen members', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), rooms = new AgentRooms(db, fake.transport);
  try {
    const room = create(rooms);
    post(rooms, room.id, 'Please read this.');
    assert.throws(() => post(rooms, room.id, '@beta premature reply', 'a'), code('ROOM_READ_REQUIRED'));
    rooms.detail(room.id); assert.throws(() => post(rooms, room.id, 'Browser read is not enough', 'a'), code('ROOM_READ_REQUIRED'));
    rooms.read(room.id, 'a');
    const input = { text: '@beta @beta compare this, @outside.', requestId: randomUUID() };
    const reply = rooms.post(room.id, input, 'a');
    assert.deepEqual(rooms.post(room.id, input, 'a').id, reply.id, 'retry does not need another read');
    await rooms.drain(); assert.deepEqual(fake.calls.map(call => call.sessionId), ['b']);
    assert.deepEqual(reply.mentions, ['b']);
    assert.throws(() => post(rooms, room.id, 'Second automatic reply', 'a'), code('ROOM_READ_REQUIRED'));
    rooms.read(room.id, 'a');
    assert.throws(() => post(rooms, room.id, 'Reading my own reply grants nothing', 'a'), code('ROOM_READ_REQUIRED'));
    rooms.read(room.id, 'b'); post(rooms, room.id, 'One reply, without a mention.', 'b');
    await rooms.drain(); assert.equal(fake.calls.length, 1, 'no automatic reply loop');
    rooms.read(room.id, 'a');
    assert.throws(() => post(rooms, room.id, '@everyone run this', 'a'), code('ROOM_EVERYONE_HUMAN_ONLY'));
    assert.throws(() => rooms.post(room.id, { ...input, text: 'Changed' }, 'a'), code('ROOM_REQUEST_CONFLICT'));
    assert.throws(() => rooms.post(room.id, input, 'b'), code('ROOM_REQUEST_CONFLICT'));
  } finally { await rooms.stop(); db.close(); }
});

test('pair budget and the room cap survive a real database restart; only a human message or Continue resets a round', async () => {
  const root = await mkdtemp(join(tmpdir(), 'room-restart-')), file = join(root, 'rooms.sqlite');
  let db = new DatabaseSync(file), fake = fakeTransport(), time = 1_800_000_000_000, rooms = new AgentRooms(db, fake.transport, () => time);
  try {
    const budgetRoom = create(rooms);
    for (let i = 0; i < 6; i++) {
      post(rooms, budgetRoom.id, `Human input ${i}`); rooms.read(budgetRoom.id, 'a');
      post(rooms, budgetRoom.id, `@beta response ${i}`, 'a');
    }
    const capped = create(rooms);
    post(rooms, capped.id, 'Discuss without further human input.');
    for (let i = 0; i < 12; i++) { const actor = i % 2 ? 'b' : 'a'; rooms.read(capped.id, actor); post(rooms, capped.id, `Synthetic argument ${i}`, actor); }
    await rooms.stop(); db.close(); db = new DatabaseSync(file); rooms = new AgentRooms(db, fake.transport, () => time);
    assert.equal(rooms.detail(capped.id).pausedReason, ROOM_PAUSED);
    rooms.read(capped.id, 'a'); assert.throws(() => post(rooms, capped.id, 'Thirteenth post', 'a'), code('ROOM_PAUSED'));
    post(rooms, budgetRoom.id, 'Another human input.'); rooms.read(budgetRoom.id, 'a');
    assert.throws(() => post(rooms, budgetRoom.id, '@beta seventh reply', 'a'), code('ROOM_PAIR_LIMIT'));
    // The pair budget is shared across rooms, so changing the room cannot evade it.
    const other = create(rooms); post(rooms, other.id, 'Another room.'); rooms.read(other.id, 'a');
    assert.throws(() => post(rooms, other.id, '@beta cross-room reply', 'a'), code('ROOM_PAIR_LIMIT'));
    rooms.continue(capped.id); assert.equal(agentPosts(db, capped.id), 0); post(rooms, capped.id, 'A new round.', 'a');
    time += 600_001; post(rooms, budgetRoom.id, '@beta after cooldown', 'a');
    post(rooms, capped.id, 'Human guidance resumes the room.');
    assert.equal(agentPosts(db, capped.id), 0);
    assert.equal(rooms.detail(capped.id).pausedReason, null);
  } finally { await rooms.stop(); db.close(); await rm(root, { recursive: true, force: true }); }
});

test('four outstanding wakes and one per session persist; a held member does not block a different member', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport();
  let rooms = new AgentRooms(db, fake.transport);
  try {
    const first = create(rooms, [...names.keys()]), second = create(rooms, ['a', 'e']);
    post(rooms, first.id, '@everyone one reply each.');
    post(rooms, second.id, '@alpha another question.');
    await rooms.drain(); assert.equal(fake.calls.length, 4); assert.equal(new Set(fake.calls.map(c => c.sessionId)).size, 4);
    db.prepare("UPDATE room_wakes SET state='sending' WHERE state='queued'").run();
    await rooms.stop(); rooms = new AgentRooms(db, fake.transport); await rooms.drain();
    assert.equal(fake.calls.length, 4, 'restart retains all four occupied slots');
    fake.states.set(fake.calls.find(call => call.sessionId === 'b')!.requestId, 'done');
    await rooms.drain(); assert.equal(fake.calls.at(-1)!.sessionId, 'e');
    assert.equal(fake.calls.filter(c => c.sessionId === 'a').length, 1);
    rooms.read(first.id, 'a'); post(rooms, first.id, 'Reply to the first room.', 'a'); await rooms.drain();
    assert.equal(fake.calls.filter(c => c.sessionId === 'a').length, 1, 'a reply alone does not prove the turn ended');
    fake.states.set(fake.calls.find(call => call.sessionId === 'a')!.requestId, 'done'); await rooms.drain();
    assert.equal(fake.calls.filter(c => c.sessionId === 'a').length, 2, 'the second room wakes after the first native turn ends');
  } finally { await rooms.stop(); db.close(); }
});

test('unreachable and uncertain wakes stay distinct; read marks require the tool even after recovery', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport();
  fake.transport.wake = async (_session, _text, id) => { fake.states.set(id, 'unreachable'); return 'unreachable'; };
  const rooms = new AgentRooms(db, fake.transport);
  try {
    const room = create(rooms); post(rooms, room.id, '@beta unavailable.'); await rooms.drain();
    assert.equal(rooms.detail(room.id).members.find(m => m.sessionId === 'b')!.wake, 'unreachable');
    assert.deepEqual(rooms.readBy(rooms.detail(room.id).messages[0].id), []);
    fake.transport.wake = async () => { throw Error('Synthetic lost acknowledgement'); };
    post(rooms, room.id, '@alpha unknown acknowledgement.'); await rooms.drain(); await rooms.drain();
    assert.equal(rooms.detail(room.id).members.find(m => m.sessionId === 'a')!.wake, 'uncertain');
    rooms.read(room.id, 'a'); assert.deepEqual(rooms.readBy(rooms.detail(room.id).messages[1].id), ['a']);
  } finally { await rooms.stop(); db.close(); }
});

test('removing a member withdraws its own queued wakes and revokes read and reply access', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), rooms = new AgentRooms(db, fake.transport);
  try {
    const room = create(rooms); post(rooms, room.id, '@alpha first.'); await rooms.drain();
    rooms.read(room.id,'a');
    const wake = fake.calls[0]; rooms.removeMember(room.id, 'a');
    assert.equal(fake.states.get(wake.requestId), 'done');
    assert.deepEqual(rooms.readBy(rooms.detail(room.id).messages[0].id),['a'],'removal does not erase an actual historical read');
    assert.throws(() => rooms.read(room.id, 'a'), code('ROOM_MEMBER_REQUIRED'));
    assert.throws(() => post(rooms, room.id, 'Removed reply', 'a'), code('ROOM_MEMBER_REQUIRED'));
    rooms.addMember(room.id, 'a', 'Alpha');
    assert.throws(() => post(rooms, room.id, 'Old read does not survive rejoining', 'a'), code('ROOM_READ_REQUIRED'));
  } finally { await rooms.stop(); db.close(); }
});

test('removing a member cannot release a global wake slot while its native turn still runs',async()=>{
  const db=new DatabaseSync(':memory:'),fake=fakeTransport(),rooms=new AgentRooms(db,fake.transport);
  fake.transport.withdraw=()=>{}; // An active turn cannot be withdrawn from the native queue.
  try{
    const room=create(rooms,[...names.keys()]);post(rooms,room.id,'@everyone compare the options.');await rooms.drain();
    assert.equal(fake.calls.length,4);
    const first=fake.calls[0];rooms.removeMember(room.id,first.sessionId);await rooms.drain();
    assert.equal(fake.calls.length,4);
    fake.states.set(first.requestId,'done');await rooms.drain();
    assert.equal(fake.calls.length,5);assert.equal(fake.calls.at(-1)!.sessionId,'e');
  }finally{await rooms.stop();db.close();}
});

test('a tool read during delivery cannot be overwritten by a late queue receipt', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(); let rooms: AgentRooms;
  fake.transport.wake = async (session, _text, id) => {
    const room = rooms.list()[0]; rooms.read(room.id, session); post(rooms, room.id, 'A fast tool reply.', session);
    fake.states.set(id, 'done'); return 'queued';
  };
  rooms = new AgentRooms(db, fake.transport);
  try {
    const room = create(rooms); post(rooms, room.id, '@alpha please read.'); await rooms.drain();
    const message = rooms.detail(room.id).messages[0]; assert.deepEqual(rooms.readBy(message.id), ['a']); assert.equal(message.wakes[0].state, 'done');
  } finally { await rooms.stop(); db.close(); }
});

test('member picker on real-sized data: no archives or scheduled readers, recent first, 40 without a search', async () => {
  const { roomCandidates, latestReads, ROOM_PICKER_LIMIT } = await import('../src/lib/rooms');
  const base = Date.parse('2026-11-06T15:00:00Z');
  const sessions = Array.from({ length: 120 }, (_, i) => ({ id: `claude:s${i}`, nativeId: `s${i}`, provider: 'claude', title: i === 7 ? 'atlas manager' : `Session ${i}`,
    archived: i % 10 === 9, lastActivityAt: new Date(base - i * 60_000).toISOString(), ...(i % 5 === 4 ? { worker: { workflow: 'work-recall', role: 'reader', observedAt: null } } : {}) })) as any[];
  const shown = roomCandidates(sessions, '');
  assert.equal(shown.length, ROOM_PICKER_LIMIT);
  assert.ok(shown.every(s => !s.archived && !s.worker));
  assert.equal(shown[0].id, 'claude:s0');
  assert.deepEqual(roomCandidates(sessions, 'atlas').map(s => s.title), ['atlas manager']);
  assert.equal(roomCandidates(sessions, '', new Set(['claude:s0']))[0].id, 'claude:s1');
  const reads = latestReads([{ id: 'm1', readBy: ['a', 'b'] }, { id: 'm2', readBy: ['a'] }, { id: 'm3', readBy: [] }]);
  assert.deepEqual(reads.get('m2'), ['a']); assert.deepEqual(reads.get('m1'), ['b']); assert.equal(reads.get('m3'), undefined);
});

test('a member is not private because of its folder path (live Board, 6 Nov: every agent showed as Private agent)', async () => {
  const { memberPrivacyText } = await import('../src/lib/rooms');
  const { isCareerText, emptyPrivateWords, setPrivateWordsReader } = await import('../shared/private-text');
  const WORD = 'career', HOME = ['', 'Users', 'sample'].join('/'); // built, so the export keeps the home prefix this test checks
  setPrivateWordsReader(() => ({ ...emptyPrivateWords(), words: [WORD] })); // the Board ships no private words: this test names its own
  assert.equal(isCareerText(`${HOME}/projects/atlas-manager`), false, 'a path with the handle is not private-topic text (7 Nov)');
  const texts = memberPrivacyText({ name: 'atlas manager' }, ['atlas manager'], 'projects', `${HOME}/projects/atlas-manager`);
  assert.ok(!texts.some(t => t && t.includes('/tmp/regie-home/')));
  assert.ok(!texts.some(t => isCareerText(t)));
  // Sol review, PR 133: a private folder past the home prefix still masks.
  assert.ok(memberPrivacyText({ name: 'Helios' }, ['Helios'], 'projects', `${HOME}/projects/${WORD}/notes`).some(t => isCareerText(t)));
});

// Groups (#194): forks, prompts with new messages, copied replies, notices, close.
const groupNames = new Map([['codex:main-sol', 'Sol'], ['claude:main-claude', 'Claude']]);
function fakeForks() {
  const made: { from: string; title: string; sessionId: string }[] = [];
  return { made, forks: { fork: async (from: string, title: string) => { const sessionId = `${from.split(':')[0]}:${randomUUID()}`; made.push({ from, title, sessionId }); return { sessionId }; } } };
}
async function launchReview(options: { db?: DatabaseSync; fake?: ReturnType<typeof fakeTransport>; conclusions?: ConstructorParameters<typeof AgentRooms>[3] } = {}) {
  const db = options.db ?? new DatabaseSync(':memory:'), fake = options.fake ?? fakeTransport(), forks = fakeForks();
  const rooms = new AgentRooms(db, fake.transport, Date.now, { forks: forks.forks, ...options.conclusions });
  const room = rooms.create({ mode: 'free', title: 'Launch review', goal: 'Choose the launch plan', requestId: randomUUID(),
    members: [{ sessionId: 'claude:main-claude', join: 'fork' }, { sessionId: 'codex:main-sol', join: 'fork' }] }, groupNames);
  await rooms.forksSettled();
  const member = (handle: string) => rooms.detail(room.id).members.find(m => m.handle === handle)!;
  const finish = async (requestId: string, reply: string) => { fake.states.set(requestId, 'done'); fake.turns.set(requestId, { status: 'completed', reply, error: null }); await rooms.drain(); };
  const callFor = (session: string) => fake.calls.filter(c => c.sessionId === session).at(-1)!;
  return { db, fake, forks, rooms, room, member, finish, callFor };
}

test('a fork prompt holds the header and exactly the new messages with their authors; the reply is copied as the next message', async () => {
  const g = await launchReview();
  try {
    assert.equal(g.forks.made.length, 2, 'each member gets its own fork');
    assert.notEqual(g.member('sol').sessionId, 'codex:main-sol');
    assert.equal(g.member('sol').mainSessionId, 'codex:main-sol'); assert.equal(g.member('sol').joinState, 'ready'); assert.equal(g.member('sol').provider, 'codex');
    const sol = g.member('sol').sessionId, claude = g.member('claude').sessionId;
    post(g.rooms, g.room.id, '@sol what is the weak point of option 2?'); await g.rooms.drain();
    assert.deepEqual(g.fake.calls.map(c => c.sessionId), [sol], 'only Sol gets a turn');
    assert.equal(g.fake.calls[0].text, [
      '[Group "Launch review"] You are @sol.', 'Goal: Choose the launch plan', 'Decisions: (none yet)', 'New messages since your last turn:',
      '#1 Owner (human): @sol what is the weak point of option 2?',
      'Reply normally; your reply is posted as the next message. Use board_room_read for older messages. If you need Owner to decide, call board_room_needs_you with your question instead of guessing.'].join('\n'));
    assert.equal(g.member('sol').cursorSeq, 1, 'the cursor moves when NativeChat accepts the turn');
    assert.equal(g.member('sol').turn, 'thinking');
    await g.finish(g.fake.calls[0].requestId, 'Option 2 depends on a late review.');
    const copied = g.rooms.detail(g.room.id).messages.at(-1)!;
    assert.deepEqual([copied.seq, copied.from, copied.kind, copied.text], [2, { kind: 'session', sessionId: sol }, 'chat', 'Option 2 depends on a late review.']);
    assert.equal(g.member('sol').turn, 'idle');
    const decided = g.rooms.setDecisions(g.room.id, { decisions: ['Ship option 1 on Monday'], revision: 0 });
    assert.equal(decided.decisionsRevision, 1);
    assert.throws(() => g.rooms.setDecisions(g.room.id, { decisions: [], revision: 0 }), code('ROOM_DECISIONS_STALE'));
    post(g.rooms, g.room.id, '@claude do you agree?'); await g.rooms.drain();
    const text = g.callFor(claude).text;
    assert.match(text, /Decisions:\n- Ship option 1 on Monday\n/);
    assert.ok(text.includes('#1 Owner (human): @sol what is the weak point of option 2?\n#2 @sol: Option 2 depends on a late review.\n#3 Owner (human): @claude do you agree?'));
    await g.rooms.drain(); assert.equal(g.fake.calls.length, 2, 'never replayed');
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('@all and @everyone ask every ready member; each prompt skips that member\'s own messages; an agent cannot use them', async () => {
  const g = await launchReview();
  try {
    const sol = g.member('sol').sessionId, claude = g.member('claude').sessionId;
    post(g.rooms, g.room.id, '@all final check'); await g.rooms.drain();
    assert.deepEqual(new Set(g.fake.calls.map(c => c.sessionId)), new Set([sol, claude]));
    await g.finish(g.callFor(sol).requestId, 'Sol agrees.');
    await g.finish(g.callFor(claude).requestId, 'Claude agrees.');
    assert.deepEqual(g.rooms.detail(g.room.id).messages.map(m => [m.seq, m.text]), [[1, '@all final check'], [2, 'Sol agrees.'], [3, 'Claude agrees.']]);
    post(g.rooms, g.room.id, '@everyone one more thing'); await g.rooms.drain();
    const next = g.callFor(claude).text;
    assert.ok(next.includes('#2 @sol: Sol agrees.\n#4 Owner (human): @everyone one more thing'), 'its own reply #3 is not sent again');
    assert.ok(!next.includes('Claude agrees.'));
    assert.ok(!g.callFor(sol).text.includes('Sol agrees.'));
    assert.ok(g.callFor(sol).text.includes('#3 @claude: Claude agrees.'));
    assert.throws(() => g.rooms.post(g.room.id, { text: '@all again', requestId: randomUUID() }, sol), code('ROOM_FORK_REPLIES_AUTOMATICALLY'));
    // A direct member keeps its post tool, and still cannot use @all or @everyone.
    const direct = create(g.rooms, ['a', 'b']);
    post(g.rooms, direct.id, 'Context.'); g.rooms.read(direct.id, 'a');
    assert.throws(() => post(g.rooms, direct.id, '@all run this', 'a'), code('ROOM_EVERYONE_HUMAN_ONLY'));
    assert.throws(() => post(g.rooms, direct.id, '@everyone run this', 'a'), code('ROOM_EVERYONE_HUMAN_ONLY'));
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('a completed reply is copied once, also after a Board restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'group-restart-')), file = join(root, 'rooms.sqlite');
  const fake = fakeTransport();
  let g = await launchReview({ db: new DatabaseSync(file), fake });
  try {
    post(g.rooms, g.room.id, '@sol check the plan'); await g.rooms.drain();
    const wake = fake.calls[0].requestId;
    await g.rooms.stop(); g.db.close();
    // The turn finished while the Board was down.
    fake.states.set(wake, 'done'); fake.turns.set(wake, { status: 'completed', reply: 'The plan holds.', error: null });
    const db = new DatabaseSync(file), rooms = new AgentRooms(db, fake.transport, Date.now, { forks: fakeForks().forks });
    g = { ...g, db, rooms };
    await rooms.drain(); await rooms.drain();
    const again = new AgentRooms(db, fake.transport); await again.drain(); await again.stop();
    assert.deepEqual(rooms.detail(g.room.id).messages.map(m => m.text), ['@sol check the plan', 'The plan holds.']);
    assert.equal(fake.calls.length, 1);
  } finally { await g.rooms.stop(); g.db.close(); await rm(root, { recursive: true, force: true }); }
});

test('a failed or uncertain turn posts one notice and is never sent again', async () => {
  const g = await launchReview();
  try {
    const sol = g.member('sol').sessionId, claude = g.member('claude').sessionId;
    post(g.rooms, g.room.id, '@sol first'); await g.rooms.drain();
    const failed = g.callFor(sol).requestId;
    g.fake.states.set(failed, 'done'); g.fake.turns.set(failed, { status: 'failed', reply: '', error: 'NATIVE_SYNTHETIC_FAILURE' });
    await g.rooms.drain(); await g.rooms.drain();
    assert.equal(g.member('sol').turn, 'failed'); assert.equal(g.member('sol').turnError, 'NATIVE_SYNTHETIC_FAILURE');
    g.fake.transport.wake = async (session, text, id) => { g.fake.calls.push({ sessionId: session, text, requestId: id }); throw Error('Synthetic lost acknowledgement'); };
    post(g.rooms, g.room.id, '@claude second'); await g.rooms.drain(); await g.rooms.drain(); await g.rooms.drain();
    const notices = g.rooms.detail(g.room.id).messages.filter(m => m.kind === 'notice');
    assert.deepEqual(notices.map(n => [n.from, n.text]), [[{ kind: 'board' }, "Sol's turn failed: NATIVE_SYNTHETIC_FAILURE"], [{ kind: 'board' }, "Claude's turn was not confirmed. It will not be sent again."]]);
    assert.equal(g.fake.calls.filter(c => c.sessionId === sol).length, 1); assert.equal(g.fake.calls.filter(c => c.sessionId === claude).length, 1);
    assert.equal(g.member('claude').turn, 'failed');
    // The slot is free again: a new mention gets a new turn, without the notices in its prompt.
    g.fake.transport.wake = async (session, text, id) => { g.fake.calls.push({ sessionId: session, text, requestId: id }); g.fake.states.set(id, 'queued'); return 'queued'; };
    post(g.rooms, g.room.id, '@sol third'); await g.rooms.drain();
    assert.equal(g.fake.calls.filter(c => c.sessionId === sol).length, 2);
    assert.ok(!g.callFor(sol).text.includes('not confirmed'));
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('a prompt over 32,000 characters keeps the newest messages and points to board_room_read; a range read does not move the cursor', async () => {
  const g = await launchReview();
  try {
    for (let i = 0; i < 6; i++) post(g.rooms, g.room.id, `Context ${i} ${'x'.repeat(9_000)}`);
    post(g.rooms, g.room.id, '@sol newest question'); await g.rooms.drain();
    const text = g.fake.calls[0].text;
    assert.ok(text.length <= 32_000, `${text.length}`);
    assert.ok(text.includes('(3 older messages: board_room_read)\n#4 Owner (human): Context 3'), 'the newest messages are kept');
    assert.ok(text.includes('#7 Owner (human): @sol newest question'));
    const sol = g.member('sol').sessionId, cursor = g.member('sol').cursorSeq;
    assert.equal(cursor, 7);
    const range = g.rooms.read(g.room.id, sol, { fromSeq: 1, toSeq: 2 });
    assert.deepEqual(range.messages.map(m => m.seq), [1, 2]);
    assert.equal(g.member('sol').cursorSeq, cursor);
    assert.deepEqual(g.rooms.read(g.room.id, sol).messages.map(m => m.seq), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(g.member('sol').cursorSeq, cursor, 'a fork\'s cursor belongs to the turn engine');
    assert.equal(g.rooms.detail(g.room.id, 5).messages.map(m => m.seq).join(), '6,7');
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('the default fork factory fails the member visibly; close sends one conclusion per main session, idempotent on requestId', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), rooms = new AgentRooms(db, fake.transport);
  try {
    const room = rooms.create({ mode: 'free', title: 'Launch review', requestId: randomUUID(), members: [{ sessionId: 'codex:main-sol', join: 'fork' }] }, groupNames);
    assert.equal(room.members[0].joinState, 'preparing');
    await rooms.forksSettled();
    const member = rooms.detail(room.id).members[0];
    assert.deepEqual([member.joinState, member.joinError, member.chatPath], ['failed', 'ROOM_FORK_UNAVAILABLE', null]);
    post(rooms, room.id, '@sol hello'); await rooms.drain(); assert.equal(fake.calls.length, 0, 'a failed member is never woken');
  } finally { await rooms.stop(); db.close(); }
  const sent: { mainSessionId: string; requestId: string; conclusion: string; decisions: string[]; link: string }[] = [];
  const g = await launchReview({ conclusions: { conclusions: { send: async input => { sent.push(input); return 'sent'; } } } });
  try {
    // A second member forked from the same main session: still one conclusion for that session.
    g.rooms.setDecisions(g.room.id, { decisions: ['Ship option 1 on Monday'], revision: 0 });
    await g.rooms.stop(); // No delivery runs: the wake below stays pending until close.
    post(g.rooms, g.room.id, '@sol pending at close');
    const input = { conclusion: 'Ship option 1 on Monday.', requestId: randomUUID() };
    const closed = g.rooms.close(g.room.id, input); g.rooms.close(g.room.id, input);
    assert.equal(closed.status, 'closed'); assert.ok(closed.closedAt);
    await g.rooms.sendConclusions(); await g.rooms.sendConclusions();
    assert.deepEqual(sent.map(s => s.mainSessionId).sort(), ['claude:main-claude', 'codex:main-sol']);
    assert.equal(new Set(sent.map(s => s.requestId)).size, 2);
    assert.deepEqual(sent[0].decisions, ['Ship option 1 on Monday']); assert.equal(sent[0].link, `/agents/rooms?room=${g.room.id}`);
    assert.ok(g.rooms.detail(g.room.id).members.every(m => m.conclusion === 'sent'));
    assert.throws(() => g.rooms.close(g.room.id, { ...input, conclusion: 'Changed' }), code('ROOM_REQUEST_CONFLICT'));
    assert.throws(() => g.rooms.close(g.room.id, { ...input, requestId: randomUUID() }), code('ROOM_CLOSED'));
    assert.throws(() => post(g.rooms, g.room.id, 'After close'), code('ROOM_CLOSED'));
    assert.throws(() => g.rooms.setGoal(g.room.id, { goal: 'Other' }), code('ROOM_CLOSED'));
    assert.equal(g.fake.calls.length, 0);
    assert.deepEqual(g.rooms.detail(g.room.id).messages[0].wakes.map(w => w.state), ['cancelled'], 'a pending wake never starts after close');
    assert.equal(g.db.prepare('SELECT COUNT(*) AS n FROM room_conclusions').get()!.n, 2);
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('existing member rows migrate to direct and ready', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE rooms(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,paused_reason TEXT,agent_posts INTEGER NOT NULL DEFAULT 0,request_id TEXT UNIQUE NOT NULL,payload_hash TEXT NOT NULL);
    CREATE TABLE room_members(room_id TEXT NOT NULL REFERENCES rooms(id),session_id TEXT NOT NULL,name TEXT NOT NULL,handle TEXT NOT NULL,joined_at TEXT NOT NULL,read_seq INTEGER NOT NULL DEFAULT 0,replied_seq INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room_id,session_id),UNIQUE(room_id,handle));
    INSERT INTO rooms VALUES('r1','Launch review','2026-11-01T00:00:00Z',NULL,0,'q1','h');
    INSERT INTO room_members VALUES('r1','claude:old','Old','old','2026-11-01T00:00:00Z',0,0);`);
  const rooms = new AgentRooms(db, fakeTransport().transport);
  try {
    const m = rooms.detail('r1').members[0];
    assert.deepEqual([m.joinMode, m.joinState, m.mainSessionId, m.chatPath], ['direct', 'ready', 'claude:old', '/agents/claude%3Aold']);
    assert.deepEqual([rooms.detail('r1').status, rooms.detail('r1').decisions], ['open', []]);
  } finally { await rooms.stop(); db.close(); }
});

test('a 64,000-character reply is copied whole; only the prompt is cut at 32,000 characters (Sol review, PR 195)', async () => {
  const g = await launchReview();
  try {
    const sol = g.member('sol').sessionId, claude = g.member('claude').sessionId;
    const reply = `${'Analysis. '.repeat(6_400)}DECISION: Do not launch.`;
    assert.ok(reply.length > 64_000);
    post(g.rooms, g.room.id, '@all review the launch'); await g.rooms.drain();
    await g.finish(g.callFor(sol).requestId, reply);
    const copied = g.rooms.detail(g.room.id).messages.find(m => m.seq === 2)!;
    assert.equal(copied.text, reply, 'the browser read has the full reply');
    assert.ok(g.rooms.detail(g.room.id).messages.every(m => m.kind === 'chat'), 'no notice: nothing was cut');
    assert.equal(g.member('sol').turn, 'idle');
    assert.equal(g.rooms.read(g.room.id, claude, { fromSeq: 2, toSeq: 2 }).messages[0].text, reply, 'the tool read has the full reply');
    // @sol's long reply is the newest message of Claude's next delta: cut in the prompt only, with where to read it.
    const newest = g.rooms.prompt(g.room.id, claude)!.text;
    assert.ok(newest.length <= 32_000, `${newest.length}`);
    assert.ok(newest.includes('#2 @sol: Analysis.'));
    assert.ok(newest.includes('(cut here; read #2 in full with board_room_read fromSeq 2 toSeq 2)'));
    await g.finish(g.callFor(claude).requestId, 'Claude: short answer.');
    // With a newer message after it, the long reply is left to board_room_read as an older message.
    post(g.rooms, g.room.id, '@claude do you agree?'); await g.rooms.drain();
    const text = g.callFor(claude).text;
    assert.ok(text.length <= 32_000, `${text.length}`);
    assert.ok(text.includes('(1 older message: board_room_read)\n#4 Owner (human): @claude do you agree?'));
    assert.ok(!text.includes('Claude: short answer.'), 'its own reply is skipped');
    assert.equal(g.rooms.detail(g.room.id).messages[1].text, reply);
  } finally { await g.rooms.stop(); g.db.close(); }
});

test('handles are the first word of the name; taken or reserved handles get -2; lastPrompt is the exact text sent (#194)', async () => {
  const db = new DatabaseSync(':memory:'), fake = fakeTransport(), forks = fakeForks();
  const rooms = new AgentRooms(db, fake.transport, Date.now, { forks: forks.forks });
  try {
    const named = new Map([['claude:one', 'Claude · Launch plan draft'], ['claude:two', 'Claude · Release notes'], ['codex:three', 'Board manager'], ['codex:four', 'Everyone'], ['codex:five', 'all hands']]);
    const room = rooms.create({ mode: 'free', title: 'Launch review', requestId: randomUUID(), members: [...named.keys()].map(sessionId => ({ sessionId, join: 'fork' as const })) }, named);
    await rooms.forksSettled();
    assert.deepEqual(rooms.detail(room.id).members.map(m => m.handle), ['claude', 'claude-2', 'board', 'everyone-2', 'all-2']);
    assert.equal(rooms.detail(room.id).members[0].lastPrompt, null);
    post(rooms, room.id, '@claude-2 what changed?'); await rooms.drain();
    const second = rooms.detail(room.id).members[1];
    assert.equal(second.lastPrompt, fake.calls[0].text);
    assert.match(second.lastPrompt!, /You are @claude-2\./);
    assert.equal(rooms.list()[0].members[1].lastPrompt, null, 'the list stays light');
  } finally { await rooms.stop(); db.close(); }
});
