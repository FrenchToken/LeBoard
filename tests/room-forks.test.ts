import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { AgentRooms, ROOM_FORK_RESOLVE_MS, type RoomTransport } from '../server/rooms';
import { NativeChat } from '../server/native-chat';
import { NativeApps } from '../server/native-apps';
import { nativeRoomTransport } from '../server/room-native';
import { codexForkParams, conclusionText, createRoomConclusions, createRoomForks, type CodexForkRpc, type ForkParent } from '../server/room-forks';
import type { NativeDriver } from '../server/native-chat-drivers';
import type { AgentSession } from '../shared/contracts';

// Synthetic data only ("Launch review"). No real SDK, codex process, home folder or Keychain is touched.
const idle: RoomTransport = { wake: async () => 'queued', status: () => 'missing', withdraw: () => undefined, turn: () => null };
const CLAUDE_MAIN = `claude:${randomUUID()}`, CODEX_MAIN = `codex:${randomUUID()}`;
const parents = new Map<string, ForkParent>([
  [CLAUDE_MAIN, { provider: 'claude', nativeId: CLAUDE_MAIN.slice(7), directory: '/synthetic/launch' }],
  [CODEX_MAIN, { provider: 'codex', nativeId: CODEX_MAIN.slice(6), directory: '/synthetic/checks' }],
]);
function fakeCodex(answer: (method: string, params: any) => any = (method, params) => method === 'thread/fork' ? { thread: { id: randomUUID(), ephemeral: false, forkedFromId: params.threadId } } : {}) {
  const calls: { cwd: string; method: string; params?: unknown }[] = [];
  const factory = (cwd: string): CodexForkRpc => ({
    initialize: async () => { calls.push({ cwd, method: 'initialize' }); },
    request: async (method, params) => { calls.push({ cwd, method, params }); return answer(method, params); },
    close: async () => { calls.push({ cwd, method: 'close' }); },
  });
  return { calls, factory };
}
function forks(options: { claude?: (id: string, o: { dir?: string; title: string }) => Promise<{ sessionId: string }>; codex?: ReturnType<typeof fakeCodex>; known?: (id: string) => boolean } = {}) {
  const claudeCalls: { nativeId: string; options: { dir?: string; title: string } }[] = [];
  const codex = options.codex ?? fakeCodex();
  const factory = createRoomForks({
    parent: async id => parents.get(id) ?? null,
    resolve: async id => options.known?.(id) ?? true,
    claudeFork: async (nativeId, o) => { claudeCalls.push({ nativeId, options: o }); return options.claude ? options.claude(nativeId, o) : { sessionId: randomUUID() }; },
    codexRpc: codex.factory,
  });
  return { factory, claudeCalls, codex };
}

test('each fork member gets its own new session; Claude uses forkSession with the group title (#194)', async () => {
  const db = new DatabaseSync(':memory:'), f = forks();
  const rooms = new AgentRooms(db, idle, Date.now, { forks: f.factory });
  try {
    const room = rooms.create({ mode: 'free', title: 'Launch review', goal: 'Choose the launch plan', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }, { sessionId: CODEX_MAIN, join: 'fork' }], requestId: randomUUID() },
      new Map([[CLAUDE_MAIN, 'Claude'], [CODEX_MAIN, 'Sol']]));
    await rooms.forksSettled();
    const members = rooms.detail(room.id).members;
    assert.deepEqual(members.map(m => [m.handle, m.joinState, m.joinError, m.mainSessionId]), [['claude', 'ready', null, CLAUDE_MAIN], ['sol', 'ready', null, CODEX_MAIN]]);
    assert.match(members[0].sessionId, /^claude:[0-9a-f-]{36}$/); assert.match(members[1].sessionId, /^codex:[0-9a-f-]{36}$/);
    assert.notEqual(members[0].sessionId, CLAUDE_MAIN); assert.notEqual(members[1].sessionId, CODEX_MAIN);
    assert.deepEqual(f.claudeCalls, [{ nativeId: CLAUDE_MAIN.slice(7), options: { dir: '/synthetic/launch', title: 'Launch review · group' } }]);
    // A second group from the same main session gets another fork.
    const again = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }], requestId: randomUUID() }, new Map([[CLAUDE_MAIN, 'Claude']]));
    await rooms.forksSettled();
    assert.notEqual(rooms.detail(again.id).members[0].sessionId, members[0].sessionId);
  } finally { await rooms.stop(); db.close(); }
});

test('the Codex fork sends the exact codex-cli 0.167 thread/fork request, names the fork and closes the app-server (#194)', async () => {
  const forkId = randomUUID(), codex = fakeCodex((method, params) => method === 'thread/fork' ? { thread: { id: forkId, ephemeral: false, forkedFromId: params.threadId }, cwd: params.cwd } : {});
  const f = forks({ codex });
  assert.deepEqual(await f.factory.fork(CODEX_MAIN, 'Launch review'), { sessionId: `codex:${forkId}` });
  assert.deepEqual(codex.calls, [
    { cwd: '/synthetic/checks', method: 'initialize' },
    { cwd: '/synthetic/checks', method: 'thread/fork', params: { threadId: CODEX_MAIN.slice(6), cwd: '/synthetic/checks', ephemeral: false, excludeTurns: true } },
    { cwd: '/synthetic/checks', method: 'thread/name/set', params: { threadId: forkId, name: 'Launch review · group' } },
    { cwd: '/synthetic/checks', method: 'close' },
  ]);
  assert.deepEqual(codexForkParams('t', '/x'), { threadId: 't', cwd: '/x', ephemeral: false, excludeTurns: true });
  // A refused name does not undo a saved fork.
  const named = fakeCodex((method, params) => { if (method === 'thread/name/set') throw Error('refused'); return { thread: { id: forkId, ephemeral: false, forkedFromId: params.threadId } }; });
  assert.deepEqual(await forks({ codex: named }).factory.fork(CODEX_MAIN, 'Launch review'), { sessionId: `codex:${forkId}` });
  // An ephemeral or an unchanged thread is refused, and the app-server is still closed.
  const ephemeral = fakeCodex(method => method === 'thread/fork' ? { thread: { id: forkId, ephemeral: true } } : {});
  await assert.rejects(forks({ codex: ephemeral }).factory.fork(CODEX_MAIN, 'Launch review'), { code: 'ROOM_FORK_EPHEMERAL' });
  assert.equal(ephemeral.calls.at(-1)?.method, 'close');
  const same = fakeCodex((method, params) => method === 'thread/fork' ? { thread: { id: params.threadId, ephemeral: false } } : {});
  await assert.rejects(forks({ codex: same }).factory.fork(CODEX_MAIN, 'Launch review'), { code: 'ROOM_FORK_INVALID' });
});

test('a fork failure leaves the member failed with a short reason; nothing retries it (#194)', async () => {
  const db = new DatabaseSync(':memory:');
  let claudeTries = 0;
  const failing = forks({ claude: async () => { claudeTries++; throw Error('session file not found'); },
    codex: fakeCodex(method => { if (method === 'thread/fork') throw Object.assign(Error('no rollout'), { code: 'NATIVE_RPC_REFUSED' }); return {}; }) });
  const rooms = new AgentRooms(db, idle, Date.now, { forks: failing.factory });
  try {
    const unknown = `claude:${randomUUID()}`;
    const room = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }, { sessionId: CODEX_MAIN, join: 'fork' }, { sessionId: unknown, join: 'fork' }], requestId: randomUUID() },
      new Map([[CLAUDE_MAIN, 'Claude'], [CODEX_MAIN, 'Sol'], [unknown, 'Other']]));
    await rooms.forksSettled();
    assert.deepEqual(rooms.detail(room.id).members.map(m => [m.handle, m.joinState, m.joinError]),
      [['claude', 'failed', 'ROOM_FORK_FAILED'], ['sol', 'failed', 'ROOM_FORK_FAILED'], ['other', 'failed', 'ROOM_FORK_PARENT_UNKNOWN']]);
    rooms.start(); await rooms.forksSettled(); await rooms.drain();
    assert.equal(claudeTries, 1, 'a failed fork is never retried');
  } finally { await rooms.stop(); db.close(); }
  await assert.rejects(forks().factory.fork('managed:alpha', 'Launch review'), { code: 'ROOM_FORK_SESSION_INVALID' });
});

test('close queues exactly one conclusion per main session, idempotent on requestId (#194)', async () => {
  const db = new DatabaseSync(':memory:'), queued = new Map<string, { sessionId: string; text: string }>();
  let accepts = 0;
  const conclusions = createRoomConclusions({
    accept: async (sessionId, input) => { accepts++; if (!queued.has(input.requestId)) queued.set(input.requestId, { sessionId, text: input.text }); },
    knows: (_sessionId, requestId) => queued.has(requestId), base: 'http://127.0.0.1:47999',
  });
  const direct = `codex:${randomUUID()}`;
  const rooms = new AgentRooms(db, idle, Date.now, { forks: forks().factory, conclusions });
  try {
    const room = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }, { sessionId: CODEX_MAIN, join: 'fork' }, { sessionId: direct, join: 'direct' }], requestId: randomUUID() },
      new Map([[CLAUDE_MAIN, 'Claude'], [CODEX_MAIN, 'Sol'], [direct, 'Checks']]));
    await rooms.forksSettled();
    rooms.setDecisions(room.id, { decisions: ['Ship option 1 on Monday'], revision: 0 });
    const close = { conclusion: 'Option 1, with the release checks first.', requestId: randomUUID() };
    rooms.close(room.id, close); await rooms.sendConclusions();
    rooms.close(room.id, close); await rooms.sendConclusions(); await rooms.sendConclusions();
    assert.equal(accepts, 3);
    assert.deepEqual([...queued.values()].map(q => q.sessionId).sort(), [CLAUDE_MAIN, CODEX_MAIN, direct].sort(), 'the main sessions, never the forks');
    assert.equal([...queued.values()][0].text, `Group "Launch review" closed.\nConclusion: Option 1, with the release checks first.\nDecisions:\n- Ship option 1 on Monday\nOpen the group: http://127.0.0.1:47999/agents/rooms?room=${room.id}`);
    assert.deepEqual(rooms.detail(room.id).members.map(m => m.conclusion), ['sent', 'sent', 'sent']);
    // The sender itself is idempotent: the same requestId again is 'sent' without a second message.
    const [requestId, first] = [...queued.entries()][0];
    assert.equal(await conclusions.send({ roomId: room.id, title: 'Launch review', mainSessionId: first.sessionId, requestId, conclusion: 'x', decisions: [], link: '/x' }), 'sent');
    assert.equal(accepts, 3);
  } finally { await rooms.stop(); db.close(); }
  assert.equal(conclusionText({ title: 'Launch review', conclusion: 'None yet.', decisions: [], link: '/l' }), 'Group "Launch review" closed.\nConclusion: None yet.\nDecisions:\n- (none)\nOpen the group: /l');
});

test('a conclusion goes through the NativeChat queue; a refused managed role is not-delivered and not retried (#194)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'room-conclusion-')), store = new BoardStore(':memory:');
  const runtime = { config: { sessionRoots: [] }, dataDir: root, home: root, demo: false, port: 47999 };
  const open = { nativeId: randomUUID() }, role = { nativeId: randomUUID() };
  const refs = new Map<string, { path: string; session: AgentSession }>();
  for (const s of [open, role]) {
    const path = join(root, `${s.nativeId}.jsonl`); await writeFile(path, '{"type":"user","text":"Synthetic context"}\n');
    refs.set(`claude:${s.nativeId}`, { path, session: { id: `claude:${s.nativeId}`, nativeId: s.nativeId, provider: 'claude', directory: root, title: 'Launch plan draft', spawnedBy: null } as AgentSession });
  }
  const texts: string[] = []; let yields = 0;
  const driver: NativeDriver = async input => { texts.push(input.text); return { status: 'completed' }; };
  const chat = new NativeChat(store.db, runtime, new NativeApps(root), {
    reference: async id => refs.get(id) ?? null, settings: async () => ({ sandbox: 'read-only', claudePermission: 'default' }),
    owner: async () => ({ owner: 'none', reason: null, pids: [] }), yieldRole: async () => { yields++; },
    // The managed role refuses this queue (as service.ts blocked() does for a role managed elsewhere).
    blocked: (_provider, id) => id === role.nativeId, retained: () => {}, openTerminal: async () => { throw Error('No terminal may open'); },
  }, driver);
  const conclusions = createRoomConclusions({ accept: (id, input) => chat.acceptRoom(id, input), knows: (id, requestId) => chat.knows(id, requestId) });
  const rooms = new AgentRooms(store.db, nativeRoomTransport(chat), Date.now, { conclusions });
  try {
    const a = `claude:${open.nativeId}`, b = `claude:${role.nativeId}`;
    const room = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: a, join: 'direct' }, { sessionId: b, join: 'direct' }], requestId: randomUUID() }, new Map([[a, 'Claude'], [b, 'Coach']]));
    rooms.close(room.id, { conclusion: 'Option 1.', requestId: randomUUID() });
    await rooms.sendConclusions();
    for (let i = 0; i < 200 && !texts.length; i++) await new Promise(done => setTimeout(done, 5));
    assert.deepEqual(rooms.detail(room.id).members.map(m => [m.sessionId, m.conclusion]), [[a, 'sent'], [b, 'not-delivered']]);
    assert.equal(texts.length, 1); assert.match(texts[0], /^Group "Launch review" closed\.\nConclusion: Option 1\.\n/);
    assert.equal((await chat.snapshot(a)).turn?.origin, 'room', 'agent mail: no human hand-off');
    assert.equal(yields, 0, 'a conclusion never interrupts a role');
    rooms.start(); await rooms.sendConclusions();
    assert.equal(chat.knows(b, (store.db.prepare('SELECT request_id FROM room_conclusions WHERE main_session_id=?').get(b) as { request_id: string }).request_id), false, 'not retried');
  } finally { await rooms.stop(); await chat.shutdown(); store.close(); await rm(root, { recursive: true, force: true }); }
});

test('a fork the Board finds late (at 4 s) becomes ready, also across a restart, with exactly one provider fork call (#194)', async () => {
  const db = new DatabaseSync(':memory:'), start = Date.parse('2026-11-11T19:00:00Z');
  let now = start;
  const f = forks({ known: () => now >= start + 4000 }), clock = () => now;
  let rooms = new AgentRooms(db, idle, clock, { forks: f.factory });
  try {
    const room = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }], requestId: randomUUID() }, new Map([[CLAUDE_MAIN, 'Claude']]));
    await rooms.forksSettled();
    const recorded = rooms.detail(room.id).members[0];
    assert.equal(recorded.joinState, 'preparing'); assert.match(recorded.sessionId, /^claude:[0-9a-f-]{36}$/, 'the fork id is saved before the Board finds it');
    now = start + 3750; await rooms.resolveForks(); await rooms.forksSettled();
    assert.equal(rooms.detail(room.id).members[0].joinState, 'preparing');
    // The Board stops before it finds the fork, and starts again after the file exists.
    await rooms.stop(); now = start + 5250;
    rooms = new AgentRooms(db, idle, clock, { forks: f.factory });
    rooms.start(); await rooms.forksSettled();
    assert.deepEqual(rooms.detail(room.id).members.map(m => [m.sessionId, m.joinState, m.joinError]), [[recorded.sessionId, 'ready', null]]);
    assert.equal(f.claudeCalls.length, 1, 'the provider is called once');
    // Without a restart, the next tick finds it too.
    const again = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CODEX_MAIN, join: 'fork' }], requestId: randomUUID() }, new Map([[CODEX_MAIN, 'Sol']]));
    await rooms.forksSettled();
    assert.equal(rooms.detail(again.id).members[0].joinState, 'ready');
  } finally { await rooms.stop(); db.close(); }
});

test('a saved fork the Board never finds fails after the bounded time, without a second fork (#194)', async () => {
  const db = new DatabaseSync(':memory:'), start = Date.parse('2026-11-11T19:00:00Z');
  let now = start;
  const f = forks({ known: () => false }), rooms = new AgentRooms(db, idle, () => now, { forks: f.factory });
  try {
    const room = rooms.create({ mode: 'free', title: 'Launch review', members: [{ sessionId: CLAUDE_MAIN, join: 'fork' }], requestId: randomUUID() }, new Map([[CLAUDE_MAIN, 'Claude']]));
    await rooms.forksSettled();
    now = start + ROOM_FORK_RESOLVE_MS - 1; await rooms.resolveForks();
    assert.equal(rooms.detail(room.id).members[0].joinState, 'preparing');
    now = start + ROOM_FORK_RESOLVE_MS; await rooms.resolveForks();
    assert.deepEqual(rooms.detail(room.id).members.map(m => [m.joinState, m.joinError]), [['failed', 'ROOM_FORK_UNRESOLVED']]);
    assert.equal(f.claudeCalls.length, 1);
  } finally { await rooms.stop(); db.close(); }
});
