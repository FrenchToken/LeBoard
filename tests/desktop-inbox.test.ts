import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { AgentRooms, ROOM_PENDING_MAX_MS, type RoomTransport } from '../server/rooms';
import { DESKTOP_QUEUE_HOLD_MS, DesktopInbox, INBOX_START_MS, INBOX_TURN_MAX_MS, inboxRoomTransport, readClaudeInboxes, usableSocketPath, type InboxPresence } from '../server/desktop-inbox';
import { BoardStore } from '../server/store';
import { nativeRoomTransport } from '../server/room-native';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { roomTools, roomToolAction } from '../scripts/room-tools.mjs';
import { notDeliveredReason, orderRowState, roomMemberState } from '../src/lib/rooms';

// #279: a group member held open in Claude Desktop. Synthetic sessions, sockets and homes only: nothing reads or writes
// ~/.claude, ~/.codex, the real Board data or a real Claude process.

const COACH = `claude:${randomUUID()}`, TUTOR = `claude:${randomUUID()}`;
const names = new Map([[COACH, 'Coach · La Régie'], [TUTOR, 'Tutor']]);
function innerTransport() {
  const calls: { sessionId: string; text: string; requestId: string }[] = [], states = new Map<string, ReturnType<RoomTransport['status']>>();
  const holds = new Map<string, string>();
  const transport: RoomTransport = {
    wake: async (sessionId, text, requestId) => { calls.push({ sessionId, text, requestId }); states.set(requestId, 'queued'); return 'queued'; },
    status: (_s, id) => states.get(id) ?? 'missing',
    withdraw: (_s, id) => { states.set(id, 'done'); },
    turn: () => null,
    error: (_s, id) => holds.get(id) ?? null,
    delivery: (_s, id) => holds.has(id) ? { delivered: false, code: holds.get(id)!, via: 'board' } : { delivered: true, code: null, via: 'board' },
  };
  return { calls, states, holds, transport };
}
/** A Desktop-held member: one live process whose presence the test sets, and an inbox that records each line. */
function desktop(clock: () => number) {
  const presence = new Map<string, InboxPresence>(), lines: { socket: string; line: string; at: number }[] = [];
  let socketOk = true;
  const inbox = new DesktopInbox(async () => new Map(presence), async (socket, line) => { lines.push({ socket, line, at: clock() }); }, async () => socketOk, clock);
  const hold = (id: string, patch: Partial<InboxPresence> = {}) => presence.set(id, { pid: 4242, status: 'idle', since: new Date(clock() - 60_000).toISOString(), socket: '/tmp/cc-socks/4242.sock', surface: 'claude-desktop', ...presence.get(id), ...patch });
  return { presence, lines, inbox, hold, release: (id: string) => presence.delete(id), socket: (ok: boolean) => { socketOk = ok; } };
}
function setup(mode: 'free' | 'round' = 'free', firstMessage?: string) {
  let now = Date.parse('2026-11-16T11:00:00Z');
  const clock = () => now, db = new DatabaseSync(':memory:'), inner = innerTransport(), d = desktop(clock);
  const transport = inboxRoomTransport(inner.transport, d.inbox, db, clock, async () => false, true);
  const rooms = new AgentRooms(db, transport, clock);
  d.hold(COACH);
  const room = rooms.create({ mode, title: 'Decide my project', members: [COACH, TUTOR].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID(), ...(firstMessage ? { firstMessage } : {}) }, names);
  return { db, inner, d, transport, rooms, room, tick: (ms: number) => { now += ms; }, clock, close: async () => { transport.close(); await rooms.stop(); db.close(); } };
}
const post = (rooms: AgentRooms, id: string, text: string, actor: string | null = null) => rooms.post(id, { text, requestId: randomUUID() }, actor);
const member = (rooms: AgentRooms, id: string, session: string) => rooms.detail(id).members.find(m => m.sessionId === session)!;
const content = (line: string) => (JSON.parse(line) as { type: string; message: { role: string; content: string } });

test('a group message reaches the open Desktop chat through its inbox at once, and its reply appears as the member', async () => {
  const g = setup();
  try {
    const sent = post(g.rooms, g.room.id, '@coach which project first: work or learning?'); await g.rooms.drain();
    assert.equal(g.d.lines.length, 1, 'one line to the Coach inbox'); assert.equal(g.inner.calls.length, 0, 'no Board turn, no queue');
    assert.equal(g.d.lines[0].socket, '/tmp/cc-socks/4242.sock');
    assert.ok(g.d.lines[0].at - Date.parse(sent.createdAt) < 60_000, 'delivered within a minute');
    const line = content(g.d.lines[0].line);
    assert.equal(line.type, 'user'); assert.equal(line.message.role, 'user');
    const text = line.message.content;
    assert.match(text, /^\[Master Board · group "Decide my project" · you are @coach\] You were mentioned: reply once\./, 'room and handle');
    assert.match(text, new RegExp(`#${sent.seq} Owner: @coach which project first: work or learning\\?`), 'seq, author and text');
    assert.match(text, new RegExp(`board_room_post \\(roomId: ${g.room.id}\\)`), 'how to reply');
    assert.match(text, /never approves anything/);
    assert.equal(member(g.rooms, g.room.id, COACH).turn, 'thinking', 'Working only after the inbox took it');
    assert.equal(member(g.rooms, g.room.id, TUTOR).turn, 'idle', 'the Tutor was not mentioned');
    // The open chat answers with board_room_post: it already has the messages, so no extra read is needed.
    const reply = post(g.rooms, g.room.id, 'Work first: it pays the bills.', COACH);
    assert.deepEqual(reply.from, { kind: 'session', sessionId: COACH });
    assert.equal(g.rooms.detail(g.room.id).messages.at(-1)!.text, 'Work first: it pays the bills.');
    // The chat went busy and idle again after the delivery: the turn ended, the member is free for the next message.
    g.tick(5000); g.d.hold(COACH, { status: 'idle', since: new Date(g.clock()).toISOString() });
    await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).wake, 'done'); assert.equal(member(g.rooms, g.room.id, COACH).turn, 'idle');
    post(g.rooms, g.room.id, '@coach and after that?'); await g.rooms.drain();
    assert.equal(g.d.lines.length, 2, 'the next mention is delivered too');
    assert.doesNotMatch(content(g.d.lines[1].line).message.content, /which project first/, 'only the messages it has not seen');
  } finally { await g.close(); }
});

test('round order is the default for a new group: the first message wakes one member, never both at once', async () => {
  const g = setup('round', 'I need to set up my project and daily routine.');
  try {
    assert.equal(g.room.turnMode, 'round');
    await g.rooms.drain();
    assert.equal(g.d.lines.length, 1, 'only the first member in order (the Coach) is woken');
    assert.equal(g.inner.calls.length, 0, 'the Tutor is not woken');
    let detail = g.rooms.detail(g.room.id);
    assert.equal(detail.speakingSessionId, COACH); assert.equal(detail.nextSessionId, TUTOR);
    assert.match(content(g.d.lines[0].line).message.content, /It is your turn \(round order\)/);
    assert.deepEqual(detail.members.map(m => m.turn), ['thinking', 'idle']);
    post(g.rooms, g.room.id, 'Start with work, then learning.', COACH); await g.rooms.drain();
    assert.deepEqual(g.inner.calls.map(c => c.sessionId), [TUTOR], 'the Tutor speaks after the Coach');
    detail = g.rooms.detail(g.room.id);
    assert.equal(detail.speakingSessionId, TUTOR);
  } finally { await g.close(); }
});

test('free mode: a first message wakes only the members it names; @everyone wakes all', async () => {
  const quiet = setup('free', 'Context only, no mention.');
  try { await quiet.rooms.drain(); assert.equal(quiet.d.lines.length + quiet.inner.calls.length, 0); }
  finally { await quiet.close(); }
  const named = setup('free', '@tutor what should I learn first?');
  try { await named.rooms.drain(); assert.equal(named.d.lines.length, 0); assert.deepEqual(named.inner.calls.map(c => c.sessionId), [TUTOR]); }
  finally { await named.close(); }
  const all = setup('free', '@everyone hello');
  try { await all.rooms.drain(); assert.equal(all.d.lines.length, 1); assert.deepEqual(all.inner.calls.map(c => c.sessionId), [TUTOR]); }
  finally { await all.close(); }
});

test('not delivered: a Desktop chat with no inbox, or a wake held in a queue, never shows Working; Retry sends it once more', async () => {
  const g = setup();
  try {
    g.d.socket(false);
    post(g.rooms, g.room.id, '@coach are you there?'); await g.rooms.drain();
    let coach = member(g.rooms, g.room.id, COACH);
    assert.equal(g.d.lines.length, 0); assert.equal(g.inner.calls.length, 0, 'no queue that waits for a chat he keeps open');
    assert.equal(coach.turn, 'not-delivered'); assert.equal(coach.turnError, 'DESKTOP_NO_INBOX');
    assert.equal(roomMemberState(coach, false).label, 'Not delivered');
    assert.match(roomMemberState(coach, false).detail!, /open in Claude Desktop/);
    assert.equal(orderRowState(coach, g.rooms.detail(g.room.id), false).label, 'Not delivered');
    g.d.socket(true);
    const retried = g.rooms.retry(g.room.id, COACH); await g.rooms.drain();
    assert.equal(retried.messages.at(-1)!.text, 'Sent again to Coach · La Régie');
    assert.equal(g.d.lines.length, 1, 'retry delivers once'); assert.equal(member(g.rooms, g.room.id, COACH).turn, 'thinking');
    assert.throws(() => g.rooms.retry(g.room.id, COACH), /no undelivered message/);
    // A member whose wake waits in the Board's queue (its chat busy elsewhere) shows the hold, not Working.
    post(g.rooms, g.room.id, '@tutor and you?'); await g.rooms.drain();
    g.inner.holds.set(g.inner.calls.at(-1)!.requestId, 'NATIVE_HELD_IN_CLAUDE');
    const tutor = member(g.rooms, g.room.id, TUTOR);
    assert.equal(tutor.turn, 'not-delivered'); assert.equal(tutor.turnError, 'NATIVE_HELD_IN_CLAUDE');
    assert.equal(notDeliveredReason(tutor.turnError), 'Its chat is open in Claude: the message waits.');
  } finally { await g.close(); }
});

test('a delivered message that starts no turn within 90 s becomes Not delivered (DESKTOP_DID_NOT_START)', async () => {
  const g = setup();
  try {
    post(g.rooms, g.room.id, '@coach ping'); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).turn, 'thinking');
    g.tick(INBOX_START_MS + 1000); await g.d.inbox.refresh(true); await g.rooms.drain();
    const coach = member(g.rooms, g.room.id, COACH);
    assert.equal(coach.turn, 'not-delivered'); assert.equal(coach.turnError, 'DESKTOP_DID_NOT_START');
  } finally { await g.close(); }
});

test('a closed Desktop chat (no live process) goes back to a Board turn; a copy never uses the inbox', async () => {
  const g = setup();
  try {
    g.d.release(COACH);
    post(g.rooms, g.room.id, '@coach still there?'); await g.rooms.drain();
    assert.equal(g.d.lines.length, 0); assert.deepEqual(g.inner.calls.map(c => c.sessionId), [COACH]);
    assert.doesNotMatch(g.inner.calls[0].text, /still there/, 'a Board turn never carries room text as a human prompt');
  } finally { await g.close(); }
});

test('socket paths: only an absolute .sock path, no .., short enough', () => {
  assert.equal(usableSocketPath('/tmp/cc-socks/91282.sock'), true);
  assert.equal(usableSocketPath('relative.sock'), false);
  assert.equal(usableSocketPath('/tmp/../etc/x.sock'), false);
  assert.equal(usableSocketPath('/tmp/cc-socks/91282'), false);
  assert.equal(usableSocketPath(`/tmp/${'x'.repeat(120)}.sock`), false);
  assert.equal(usableSocketPath(null), false);
});

test('the La Régie tools list the three group tools, routed to /input-api/rooms', () => {
  assert.deepEqual(roomTools.map(t => t.name), ['board_room_read', 'board_room_post', 'board_room_needs_you']);
  assert.deepEqual(roomTools.map(t => roomToolAction(t.name)), ['rooms/read', 'rooms/post', 'rooms/needs-you']);
});

/*
 * The bench: a real Board service on a temp home, a real Unix socket standing for the Coach's open Desktop chat, and its
 * presence file. The "chat" answers the way Claude would: it calls board_room_post (its tool_use row is in its own
 * transcript, the Board's caller proof), through the Board's HTTP route.
 */
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
function bench() {
  const root = mkdtempSync('/tmp/mb279-');
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  const nativeId = randomUUID(), id = `claude:${nativeId}`, socket = join(root, 'c.sock');
  const sessions = join(root, '.claude', 'sessions'), transcripts = join(root, '.claude', 'projects', 'synthetic-coach');
  mkdirSync(sessions, { recursive: true }); mkdirSync(transcripts, { recursive: true });
  const presence = (status: string, at = Date.now()) => writeFileSync(join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: nativeId, status, statusUpdatedAt: at, entrypoint: 'claude-desktop', messagingSocketPath: socket }));
  const rows: string[] = [];
  const tool = async (name: string, input: Record<string, unknown>) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    rows.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId: nativeId, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${name}`, input }] } }));
    writeFileSync(join(transcripts, `${nativeId}.jsonl`), rows.join('\n') + '\n');
    return app.request(`${ORIGIN}/input-api/rooms/${roomToolAction(name)!.slice(6)}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: nativeId, toolUseId }, input }) });
  };
  return { root, store, service, app, id, nativeId, socket, presence, tool, async close(server?: Server) {
    server?.close(); await service.rooms.stop();
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('bench (inbox opt-in): post in a group → the Desktop-held member gets it in its inbox in under 60 s → its board_room_post reply appears in the group', async () => {
  const b = bench();
  // #335: the service takes Desktop-held members over by default. This test keeps #279's inbox route itself proven.
  const rooms = b.service.rooms as unknown as { transport: RoomTransport };
  rooms.transport = inboxRoomTransport(nativeRoomTransport(b.service.nativeChat), b.service.desktopInbox, b.store.db, Date.now, async () => false, true);
  const received: { at: number; text: string }[] = [];
  let replied: Promise<Response> | null = null;
  const server = createServer(connection => {
    let data = '';
    connection.on('data', chunk => { data += chunk; });
    connection.on('end', () => {
      for (const raw of data.split('\n').filter(Boolean)) {
        const text = (JSON.parse(raw) as { message: { content: string } }).message.content;
        received.push({ at: Date.now(), text });
        // The open chat starts a turn and answers in the group, as itself.
        b.presence('busy');
        const roomId = /roomId: ([0-9a-f-]{36})/.exec(text)![1];
        replied = b.tool('board_room_post', { roomId, text: 'Coach here: start with the work project.', requestId: randomUUID() })
          .finally(() => b.presence('idle', Date.now() + 1));
      }
    });
  });
  await new Promise<void>(done => server.listen(b.socket, done));
  try {
    b.presence('idle', Date.now() - 60_000);
    const room = b.service.rooms.create({ mode: 'free', title: 'Decide my project', members: [{ sessionId: b.id, join: 'direct' }], requestId: randomUUID() }, new Map([[b.id, 'Coach · La Régie']]));
    const started = Date.now();
    const sent = await b.app.request(`${ORIGIN}/api/rooms/${room.id}/messages`, { method: 'POST', headers: browser, body: JSON.stringify({ text: '@coach work or learning first?', requestId: randomUUID() }) });
    assert.equal(sent.status, 201);
    await b.service.rooms.drain();
    for (let i = 0; i < 200 && !replied; i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(replied, 'the inbox received the message');
    assert.ok(received[0].at - started < 60_000, `delivered in ${received[0].at - started} ms`);
    assert.match(received[0].text, /#\d+ Owner: @coach work or learning first\?/);
    const answer = await replied!; assert.equal(answer.status, 201, await answer.clone().text());
    const thread = (await (await b.app.request(`${ORIGIN}/api/rooms/${room.id}`)).json()) as { messages: { from: { kind: string; sessionId?: string }; text: string }[]; members: { turn: string }[] };
    const last = thread.messages.at(-1)!;
    assert.deepEqual(last.from, { kind: 'session', sessionId: b.id }); assert.equal(last.text, 'Coach here: start with the work project.');
    // The member reads older messages with its own tool, proven the same way.
    const read = await b.tool('board_room_read', { roomId: room.id, fromSeq: 0 });
    assert.equal(read.status, 200); assert.ok(((await read.json()) as { messages: unknown[] }).messages.length >= 2);
    // A forged call (no row in its transcript) is refused; the old route without a connection says which tool to use.
    const forged = await b.app.request(`${ORIGIN}/input-api/rooms/post`, { method: 'POST', headers: { authorization: `Bearer ${'0'.repeat(64)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: b.nativeId, toolUseId: 'toolu_forged' }, input: { roomId: room.id, text: 'x', requestId: randomUUID() } }) });
    assert.equal(forged.status, 403);
    const old = await b.app.request(`${ORIGIN}/agent-api/rooms/post`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(old.status, 403); assert.equal(((await old.json()) as { code: string }).code, 'ROOM_TOOLS_REQUIRED');
  } finally { await b.close(server); }
});

test('bench: adding a Desktop-held chat that has no inbox as the real agent is refused, with Join as a copy', async () => {
  const b = bench();
  try {
    writeFileSync(join(b.root, '.claude', 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: b.nativeId, status: 'idle', statusUpdatedAt: Date.now(), entrypoint: 'claude-desktop' }));
    const assertReachable = (b.service as unknown as { assertReachable: (key: string, name: string, sessionId: string) => Promise<void> }).assertReachable.bind(b.service);
    await assert.rejects(assertReachable(b.id, 'Coach', b.id), (error: Error & { code?: string; detail?: Record<string, unknown> }) =>
      error.code === 'ROOM_MEMBER_UNREACHABLE' && /Join as a copy/.test(error.message) && error.detail?.reason === 'DESKTOP_NO_INBOX' && error.detail?.canJoinAsCopy === true && error.detail?.sessionId === b.id);
    await assert.rejects(assertReachable('bridge-session-1', 'Bridge', 'bridge-session-1'), (error: Error & { code?: string; detail?: Record<string, unknown> }) =>
      error.code === 'ROOM_MEMBER_UNREACHABLE' && error.detail?.reason === 'ROOM_SESSION_NOT_NATIVE');
    // With an inbox, or with no live process at all (the Board runs its turn), it joins as itself.
    b.presence('idle');
    await assertReachable(b.id, 'Coach', b.id);
    rmSync(join(b.root, '.claude', 'sessions', `${process.pid}.json`));
    await assertReachable(b.id, 'Coach', b.id);
  } finally { await b.close(); }
});

test('the real inbox reader reads only presence files: pid, state, surface and socket', async () => {
  const root = mkdtempSync('/tmp/mb279r-');
  try {
    const nativeId = randomUUID();
    mkdirSync(join(root, '.claude', 'sessions'), { recursive: true });
    writeFileSync(join(root, '.claude', 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: nativeId, status: 'idle', statusUpdatedAt: 1, entrypoint: 'claude-desktop', messagingSocketPath: '/tmp/cc-socks/1.sock' }));
    const found = await readClaudeInboxes(root)();
    assert.deepEqual(found?.get(`claude:${nativeId}`), { pid: process.pid, status: 'idle', since: new Date(1).toISOString(), socket: '/tmp/cc-socks/1.sock', surface: 'claude-desktop' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('round order: an undelivered member is skipped so the group goes on; Retry waits until the other turn ends', async () => {
  const g = setup('round');
  try {
    g.d.socket(false);
    post(g.rooms, g.room.id, 'Plan my week.'); await g.rooms.drain(); await g.rooms.drain();
    const detail = g.rooms.detail(g.room.id);
    assert.equal(detail.speakingSessionId, TUTOR, 'the round moved on to the Tutor');
    assert.ok(detail.messages.some(m => m.text === 'Coach · La Régie could not be reached and was skipped'));
    assert.equal(member(g.rooms, g.room.id, COACH).turn, 'not-delivered');
    assert.throws(() => g.rooms.retry(g.room.id, COACH), /Tutor has the turn/);
    g.rooms.read(g.room.id, TUTOR); post(g.rooms, g.room.id, 'My week: work first.', TUTOR); await g.rooms.drain();
    g.d.socket(true);
    g.rooms.retry(g.room.id, COACH); await g.rooms.drain();
    assert.equal(g.rooms.detail(g.room.id).speakingSessionId, COACH); assert.equal(g.d.lines.length, 1);
  } finally { await g.close(); }
});

test('a delivered turn ends when its chat went busy then idle, or when it replied; a presence heartbeat alone ends nothing early', async () => {
  const g = setup();
  try {
    post(g.rooms, g.room.id, '@coach first'); await g.rooms.drain();
    g.tick(2000); g.d.hold(COACH, { status: 'idle', since: new Date(g.clock()).toISOString() });
    await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).wake, 'queued', 'an idle heartbeat right after the delivery is not a turn');
    g.d.hold(COACH, { status: 'busy', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).turn, 'thinking');
    g.tick(3000); g.d.hold(COACH, { status: 'idle', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).wake, 'done', 'busy, then idle: the turn ended (it finished without a reply)');
  } finally { await g.close(); }
});

test('a Board background job session (#278 tags) is never woken by a group, by inbox or by a Board turn', async () => {
  let now = Date.parse('2026-11-16T11:00:00Z');
  const clock = () => now, db = new DatabaseSync(':memory:'), inner = innerTransport(), d = desktop(clock);
  const transport = inboxRoomTransport(inner.transport, d.inbox, db, clock, async id => id === COACH, true);
  const rooms = new AgentRooms(db, transport, clock);
  try {
    d.hold(COACH);
    const room = rooms.create({ mode: 'free', title: 'Synthetic', members: [COACH].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
    post(rooms, room.id, '@coach hello'); await rooms.drain();
    assert.equal(d.lines.length + inner.calls.length, 0);
    const coach = member(rooms, room.id, COACH);
    assert.equal(coach.turn, 'not-delivered'); assert.equal(coach.turnError, 'BOARD_JOB_SESSION');
    now += 1;
  } finally { transport.close(); await rooms.stop(); db.close(); }
});

test('bench: a session under a Board job folder is refused as a member, and the page inbox path skips it', async () => {
  const b = bench();
  try {
    b.presence('idle');
    const job = { id: b.id, nativeId: b.nativeId, provider: 'claude', title: 'News reader', directory: join(b.root, 'newsroom', 'runs', '2026-11-16', 'reader-1') };
    b.service.native.reference = async (id: string) => id === b.id ? { session: job, path: join(b.root, 'x.jsonl') } as never : null;
    assert.equal(await b.service.isBoardJob(b.id), true);
    const assertReachable = (b.service as unknown as { assertReachable: (key: string, name: string, sessionId: string) => Promise<void> }).assertReachable.bind(b.service);
    await assert.rejects(assertReachable(b.id, 'News reader', b.id), (error: Error & { detail?: Record<string, unknown> }) => error.detail?.reason === 'BOARD_JOB_SESSION');
    const held = (b.service.nativeChat as unknown as { deps: { desktopInbox: { held: (id: string) => Promise<boolean> } } }).deps.desktopInbox.held;
    assert.equal(await held(b.id), false, 'a page message never goes to a Board job through its inbox');
    b.service.native.reference = async () => null;
    assert.equal(await held(b.id), true, 'the same open chat that is not a job takes it');
  } finally { await b.close(); }
});

// #301, the real case of 16 Nov: the Coach had a wake from 10:51 (group "Decide my project") held in the Board queue with
// NATIVE_HELD_IN_CLAUDE. That wake stayed `queued` forever, so it kept the Coach's one live slot, and the 15:22 message of
// group "test" stayed `pending` ("thinking") forever and never reached the Coach's inbox.
test('#301: a wake held in the Board queue by Claude Desktop frees its member within seconds; the new group message reaches the busy chat', async () => {
  const g = setup();
  try {
    // 10:51: no Claude process held the Coach yet, so the wake went to the Board queue. Then Desktop opened the chat.
    g.d.release(COACH);
    post(g.rooms, g.room.id, '@coach set up my project'); await g.rooms.drain();
    assert.equal(g.inner.calls.length, 1); const stale = g.inner.calls[0].requestId;
    g.inner.holds.set(stale, 'NATIVE_HELD_IN_CLAUDE');
    g.d.hold(COACH, { status: 'busy', since: new Date(g.clock()).toISOString() });
    await g.d.inbox.refresh(true);
    // 15:22: a new round group, first message names the Coach.
    const test = g.rooms.create({ mode: 'round', title: 'test', firstMessage: '@coach test', members: [COACH, TUTOR].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
    await g.rooms.drain(); await g.rooms.drain();
    assert.equal(member(g.rooms, test.id, COACH).wake, 'pending', 'blocked by the held wake, as on the live Board');
    assert.equal(g.d.lines.length, 0);
    // Within DESKTOP_QUEUE_HOLD_MS (plus one 2 s tick) the held wake is withdrawn and the new one goes to the inbox.
    g.tick(DESKTOP_QUEUE_HOLD_MS + 2000); await g.rooms.drain();
    assert.equal(g.inner.states.get(stale), 'done', 'the held entry left the Board queue');
    const old = member(g.rooms, g.room.id, COACH);
    assert.equal(old.wake, 'unreachable'); assert.equal(old.turn, 'not-delivered'); assert.equal(old.turnError, 'DESKTOP_QUEUE_HELD');
    assert.match(notDeliveredReason(old.turnError), /Retry sends it to the open chat/);
    assert.equal(g.d.lines.length, 1, 'the busy chat got the group message in its inbox');
    assert.match(content(g.d.lines[0].line).message.content, /group "test" · you are @coach\] It is your turn/);
    const coach = member(g.rooms, test.id, COACH);
    assert.equal(coach.wake, 'queued'); assert.equal(coach.turn, 'thinking');
    assert.equal(g.rooms.detail(test.id).messages.find(m => m.text === '@coach test')!.wakes[0].state, 'queued');
    assert.equal(g.inner.calls.length, 1, 'nothing new went to the Board queue');
  } finally { await g.close(); }
});

test('#301: a pending wake that stays blocked becomes Not delivered within ROOM_PENDING_MAX_MS, with Retry', async () => {
  const g = setup();
  try {
    g.d.hold(COACH, { status: 'busy', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true);
    post(g.rooms, g.room.id, '@coach first'); await g.rooms.drain();
    assert.equal(g.d.lines.length, 1);
    const other = g.rooms.create({ mode: 'free', title: 'Other', members: [COACH].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
    post(g.rooms, other.id, '@coach second'); await g.rooms.drain(); await g.rooms.drain();
    assert.equal(member(g.rooms, other.id, COACH).wake, 'pending', 'the Coach still has the first group message');
    g.tick(ROOM_PENDING_MAX_MS - 5000); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, other.id, COACH).wake, 'pending', 'still in its bound');
    g.tick(6000); await g.d.inbox.refresh(true); await g.rooms.drain();
    let coach = member(g.rooms, other.id, COACH);
    assert.equal(coach.wake, 'unreachable'); assert.equal(coach.turn, 'not-delivered'); assert.equal(coach.turnError, 'ROOM_MEMBER_BUSY');
    assert.equal(roomMemberState(coach, false).label, 'Not delivered');
    assert.match(notDeliveredReason(coach.turnError), /another group message/);
    // The first turn ends (busy, then idle): Retry sends the second message to the inbox once.
    g.d.hold(COACH, { status: 'idle', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true); await g.rooms.drain();
    g.rooms.retry(other.id, COACH); await g.rooms.drain(); await g.rooms.drain();
    assert.equal(g.d.lines.length, 2); coach = member(g.rooms, other.id, COACH);
    assert.equal(coach.wake, 'queued'); assert.equal(coach.turn, 'thinking');
  } finally { await g.close(); }
});

test('#301: a paused group keeps its wake pending without a clock; it starts counting at resume', async () => {
  const g = setup();
  try {
    g.d.hold(COACH, { status: 'busy', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true);
    post(g.rooms, g.room.id, '@coach first'); await g.rooms.drain();
    const other = g.rooms.create({ mode: 'free', title: 'Other', members: [COACH].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
    post(g.rooms, other.id, '@coach second'); g.rooms.pause(other.id); await g.rooms.drain(); await g.rooms.drain();
    g.tick(ROOM_PENDING_MAX_MS * 3); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, other.id, COACH).wake, 'pending', 'paused on purpose: not expired');
    g.rooms.continue(other.id); await g.rooms.drain(); await g.rooms.drain();
    assert.equal(member(g.rooms, other.id, COACH).wake, 'pending', 'resume starts its bound now');
  } finally { await g.close(); }
});

test('#301: a Desktop chat that stays busy releases its member after INBOX_TURN_MAX_MS', async () => {
  const g = setup();
  try {
    g.d.hold(COACH, { status: 'busy', since: new Date(g.clock()).toISOString() }); await g.d.inbox.refresh(true);
    post(g.rooms, g.room.id, '@coach long task'); await g.rooms.drain();
    g.tick(INBOX_TURN_MAX_MS - 1000); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).wake, 'queued');
    g.tick(2000); await g.d.inbox.refresh(true); await g.rooms.drain();
    assert.equal(member(g.rooms, g.room.id, COACH).wake, 'done');
  } finally { await g.close(); }
});

test('#301: a pending wake to a busy Desktop session is written to its real socket and moves to queued', async () => {
  const root = mkdtempSync('/tmp/mb301-'), socket = join(root, 'c.sock'), received: string[] = [];
  const server = createServer(connection => { let data = ''; connection.on('data', chunk => { data += chunk; }); connection.on('end', () => received.push(data)); });
  await new Promise<void>(done => server.listen(socket, done));
  let now = Date.parse('2026-11-16T15:22:26Z');
  const clock = () => now, db = new DatabaseSync(':memory:'), inner = innerTransport();
  const busy = (): InboxPresence => ({ pid: 91282, status: 'busy', since: new Date(now).toISOString(), socket, surface: 'claude-desktop' });
  const presence = new Map<string, InboxPresence>();
  const inbox = new DesktopInbox(async () => new Map(presence), undefined, undefined, clock);
  const transport = inboxRoomTransport(inner.transport, inbox, db, clock, async () => false, true), rooms = new AgentRooms(db, transport, clock);
  try {
    // A stale wake held in the Board queue, as on the live Board (sent before Desktop held the chat).
    const old = rooms.create({ mode: 'free', title: 'Decide my project', members: [{ sessionId: COACH, join: 'direct' }], requestId: randomUUID() }, names);
    post(rooms, old.id, '@coach set up'); await rooms.drain(); await rooms.drain();
    assert.equal(inner.calls.length, 1);
    inner.holds.set(inner.calls[0].requestId, 'NATIVE_HELD_IN_CLAUDE');
    presence.set(COACH, busy());
    const room = rooms.create({ mode: 'round', title: 'test', firstMessage: 'test', members: [{ sessionId: COACH, join: 'direct' }], requestId: randomUUID() }, names);
    await rooms.drain(); await rooms.drain();
    assert.equal(member(rooms, room.id, COACH).wake, 'pending');
    now += DESKTOP_QUEUE_HOLD_MS + 2000; await rooms.drain();
    for (let i = 0; i < 100 && !received.length; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(received.length, 1, 'one line reached the socket');
    assert.match((JSON.parse(received[0]) as { message: { content: string } }).message.content, /#\d+ Owner: test/);
    assert.equal(member(rooms, room.id, COACH).wake, 'queued');
  } finally { transport.close(); await rooms.stop(); db.close(); server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('#335: by default a group wake to a Desktop-held member is a Board turn (take-over), never an inbox line', async () => {
  let now = Date.parse('2026-11-17T17:00:00Z');
  const clock = () => now, db = new DatabaseSync(':memory:'), inner = innerTransport(), d = desktop(clock);
  const transport = inboxRoomTransport(inner.transport, d.inbox, db, clock);
  const rooms = new AgentRooms(db, transport, clock);
  d.hold(COACH);
  try {
    const room = rooms.create({ mode: 'free', title: 'Take over', members: [COACH, TUTOR].map(sessionId => ({ sessionId, join: 'direct' as const })), requestId: randomUUID() }, names);
    post(rooms, room.id, '@coach which project first?'); await rooms.drain();
    assert.equal(d.lines.length, 0, 'nothing went to the Desktop inbox');
    assert.equal(inner.calls.length, 1, 'the Board runs the turn');
    assert.equal(inner.calls[0].sessionId, COACH);
    now += 1000;
  } finally { transport.close(); await rooms.stop(); db.close(); }
});
