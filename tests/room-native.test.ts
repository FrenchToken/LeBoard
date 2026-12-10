import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { BoardStore } from '../server/store';
import { AgentChannel } from '../server/channel';
import { AgentRooms } from '../server/rooms';
import { NativeChat, NativeChatError } from '../server/native-chat';
import { NativeApps } from '../server/native-apps';
import { nativeRoomTransport, RoomToolConnections, roomCodexConfig, roomMcpServer, roomToolNames, ROOM_TOOLS } from '../server/room-native';
import type { NativeDriver } from '../server/native-chat-drivers';
import type { AgentSession } from '../shared/contracts';
import type { HappierBridge } from '../server/bridge';

const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(done => setTimeout(done, 5)); assert.ok(check()); };
async function fixture(driver: NativeDriver) {
  const root = await mkdtemp(join(tmpdir(), 'room-native-')), path = join(root, 'synthetic.jsonl'), nativeId = randomUUID(), id = `claude:${nativeId}`;
  await writeFile(path, '{"type":"user","text":"Synthetic context"}\n');
  const store = new BoardStore(':memory:'), runtime = { config: { sessionRoots: [] }, dataDir: root, home: root, demo: false, port: 47999 };
  const session = { id, nativeId, provider: 'claude', directory: root, title: 'Alpha', spawnedBy: null } as AgentSession;
  let owner: 'none' | 'desktop' = 'none', yields = 0;
  const channel = new AgentChannel(store, runtime, {} as HappierBridge);
  let tools: RoomToolConnections;
  const chat = new NativeChat(store.db, runtime, new NativeApps(root), {
    roomTools: selected => tools.config(selected), reference: async selected => selected === id ? { path, session } : null,
    settings: async () => ({ sandbox: 'read-only', claudePermission: 'default' }),
    owner: async () => ({ owner, reason: owner === 'none' ? null : 'NATIVE_OWNED_ELSEWHERE', pids: [] }),
    yieldRole: async () => { yields++; }, blocked: () => false, retained: () => {}, openTerminal: async () => { throw Error('No terminal may open'); },
  }, driver);
  const rooms = new AgentRooms(store.db, nativeRoomTransport(chat)); tools = new RoomToolConnections(runtime, channel, rooms);
  return { root, store, channel, chat, rooms, tools, id, nativeId, runtime,
    owner: (value: typeof owner) => { owner = value; }, yields: () => yields,
    close: async () => { await rooms.stop(); await chat.shutdown(); store.close(); await rm(root, { recursive: true, force: true }); } };
}

test('an existing native session gets one room wake through its fake driver, with room tools and no role interruption', async () => {
  const inputs: Parameters<NativeDriver>[0][] = [];
  const f = await fixture(async input => { inputs.push(input); return { status: 'completed' }; });
  try {
    const room = f.rooms.create({ mode: 'free', title: 'Synthetic room', members: [{ sessionId: f.id, join: 'direct' as const }], requestId: randomUUID() }, new Map([[f.id, 'Alpha']]));
    const input = { text: '@alpha please read.', requestId: randomUUID() };
    f.rooms.post(room.id, input); f.rooms.post(room.id, input);
    await f.rooms.drain(); await until(() => inputs.length === 1 && f.chat.roomWakeStatus(f.id, inputs[0].requestId) === 'done');
    assert.equal(inputs[0].nativeId, f.nativeId); assert.equal(f.yields(), 0);
    assert.ok(inputs[0].roomTools); assert.equal((await f.chat.snapshot(f.id)).turn?.origin, 'room');
    const connection = JSON.parse(await readFile(inputs[0].roomTools!, 'utf8'));
    assert.equal(connection.nativeId, f.nativeId); assert.equal(connection.roomsOnly, true);
    assert.equal(f.channel.roomActor(f.channel.authenticate(connection.token)!), f.id);
    assert.deepEqual(f.rooms.readBy(f.rooms.detail(room.id).messages[0].id), []);
    await f.rooms.drain(); assert.equal(inputs.length, 1);
    f.rooms.read(room.id, f.id); assert.deepEqual(f.rooms.readBy(f.rooms.detail(room.id).messages[0].id), [f.id]);
  } finally { await f.close(); }
});

test('#335: a Desktop-held member is taken over for one wake: Desktop busy → it waits; Desktop idle → its process ends, then one Board turn, no role interruption', async () => {
  let started = 0, released = 0, busy = true;
  const f = await fixture(async () => { started++; return { status: 'completed' }; });
  try {
    f.owner('desktop');
    // The release itself is tested in native-release.test.ts; here it ends the holder when Desktop is idle, and refuses while it works.
    (f.chat as unknown as { freeThread: () => Promise<boolean> }).freeThread = async () => {
      if (busy) throw new NativeChatError('NATIVE_TURN_RUNNING');
      released++; f.owner('none'); return true;
    };
    const requestId = randomUUID(), input = { requestId, text: 'Room Synthetic: you were mentioned. Read with board_room_read.' };
    await f.chat.acceptRoom(f.id, input); await f.chat.acceptRoom(f.id, input);
    await until(() => (f.store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(f.id) as {payload:string}).payload.includes('NATIVE_TURN_RUNNING'));
    assert.equal(started, 0); assert.equal(f.yields(), 0); assert.ok((await f.chat.snapshot(f.id)).holdUntil, 'the wait for Desktop is bounded and shown'); assert.equal(f.chat.roomWakeStatus(f.id, requestId), 'queued');
    assert.equal((await f.chat.snapshot(f.id)).queue.length, 1);
    // Desktop's turn ends: the Board takes the conversation over and runs that one queued request.
    busy = false; f.chat.resumeSending(); await until(() => started === 1);
    assert.equal(released, 1, 'the idle Desktop process ended before the turn');
    assert.equal((await f.chat.snapshot(f.id)).turn?.requestId, requestId);
    assert.equal(f.yields(), 0);
  } finally { await f.close(); }
});

test('a missing native session is unreachable and never falls back to a new process', async () => {
  let started = 0;
  const f = await fixture(async () => { started++; return { status: 'completed' }; });
  try {
    const missing = `claude:${randomUUID()}`;
    const room = f.rooms.create({ mode: 'free', title: 'Synthetic unreachable room', members: [{ sessionId: missing, join: 'direct' as const }], requestId: randomUUID() }, new Map([[missing, 'Missing']]));
    f.rooms.post(room.id, { text: '@missing please read.', requestId: randomUUID() }); await f.rooms.drain();
    assert.equal(f.rooms.detail(room.id).members[0].wake, 'unreachable'); assert.equal(started, 0);
    assert.equal(f.chat.retainedIds().length, 0); assert.equal(f.yields(), 0);
  } finally { await f.close(); }
});

test('room tool credentials are stable and private; existing credentials and channel scopes are unchanged', async () => {
  const f = await fixture(async () => ({ status: 'completed' }));
  try {
    const original = f.channel.enrollNative('managed:alpha', 'Alpha', 'claude', 'original-team'); f.channel.bindNative('managed:alpha', f.nativeId);
    const other = `codex:${randomUUID()}`;
    f.channel.enrollNative('managed:other', 'Other', 'codex', 'other-team'); f.channel.bindNative('managed:other', other.split(':')[1]);
    for (let i = 0; i < 2; i++) f.rooms.create({ mode: 'free', title: `Synthetic room ${i}`, members: [{ sessionId: f.id, join: 'direct' as const }], requestId: randomUUID() }, new Map([[f.id, 'Alpha']]));
    const [file, repeated] = await Promise.all([f.tools.config(f.id), f.tools.config(f.id)]); assert.equal(file, repeated);
    const connection = JSON.parse(await readFile(file!, 'utf8'));
    assert.equal(f.channel.authenticate(original), 'managed:alpha'); assert.equal(f.channel.authenticate(connection.token), 'managed:alpha');
    assert.deepEqual(f.channel.nativeMailboxes().map(m => m.scope_id), ['original-team', 'other-team']);
    assert.equal((await stat(file!)).mode & 0o777, 0o600);
    const recovered = new RoomToolConnections(f.runtime, f.channel, f.rooms); assert.equal(await recovered.config(f.id), file);
    assert.equal(JSON.parse(await readFile(file!, 'utf8')).token, connection.token);
    assert.equal(await f.tools.config(other), null);
    const rpc = JSON.parse(execFileSync(process.execPath, [resolve('scripts/agent.mjs'), '--config', file!, 'mcp'], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n', encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: f.root },
    }).trim());
    assert.deepEqual(rpc.result.tools.map((t: {name:string}) => t.name), ROOM_TOOLS);
    const fakeFetch=join(f.root,'fake-room-fetch.mjs');
    await writeFile(fakeFetch,`globalThis.fetch=async(url,init)=>new Response(JSON.stringify({path:new URL(url).pathname,input:JSON.parse(init.body),nativeId:init.headers['X-Master-Board-Native-Id']}),{headers:{'Content-Type':'application/json'}});`);
    const roomId=f.rooms.list()[0].id,requestId=randomUUID();
    const calls=[{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'board_room_read',arguments:{roomId}}},
      {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'board_room_post',arguments:{roomId,text:'A synthetic reply.',requestId}}}];
    const replies=execFileSync(process.execPath,['--import',fakeFetch,resolve('scripts/agent.mjs'),'--config',file!,'mcp'],{
      input:calls.map(call=>JSON.stringify(call)).join('\n')+'\n',encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:f.root},
    }).trim().split('\n').map(line=>JSON.parse(JSON.parse(line).result.content[0].text));
    assert.deepEqual(replies,[{path:'/agent-api/rooms/read',input:{roomId},nativeId:f.nativeId},
      {path:'/agent-api/rooms/post',input:{roomId,text:'A synthetic reply.',requestId},nativeId:f.nativeId}]);
    const parsed = parse(roomCodexConfig(file!)) as any, server = parsed.mcp_servers.master_board_rooms;
    assert.deepEqual(server.enabled_tools, ROOM_TOOLS); assert.equal(server.required, true);
    assert.deepEqual(server.args, roomMcpServer(file!).args); assert.equal(server.tools.board_room_read.approval_mode, 'approve');
  } finally { await f.close(); }
});

test('a wake whose process end is unconfirmed keeps its slot until every child is gone, also read back after a restart (Sol review, PR 132)', async () => {
  const inputs: Parameters<NativeDriver>[0][] = [];
  // The fake driver reports a live pid (this test process) and then fails to confirm the process ended.
  const f = await fixture(async input => { inputs.push(input); input.onPid?.(process.pid); throw Error('NATIVE_RELEASE_UNCONFIRMED'); });
  try {
    const room = f.rooms.create({ mode: 'free', title: 'Synthetic room', members: [{ sessionId: f.id, join: 'direct' as const }], requestId: randomUUID() }, new Map([[f.id, 'Alpha']]));
    f.rooms.post(room.id, { text: '@alpha please read.', requestId: randomUUID() });
    await f.rooms.drain(); await until(() => inputs.length === 1);
    await until(() => { const row = f.store.db.prepare('SELECT payload FROM native_chat_turns WHERE request_id=?').get(inputs[0].requestId) as { payload: string } | undefined; return !!row && JSON.parse(row.payload).status !== 'starting' && JSON.parse(row.payload).status !== 'running'; });
    f.store.db.prepare('UPDATE native_chat_turns SET child_pids=? WHERE request_id=?').run(JSON.stringify([process.pid]), inputs[0].requestId);
    assert.equal(f.chat.roomWakeStatus(f.id, inputs[0].requestId), 'queued', 'a live child holds the slot');
    f.store.db.prepare('UPDATE native_chat_turns SET child_pids=? WHERE request_id=?').run(JSON.stringify([2 ** 22 + 12345]), inputs[0].requestId);
    assert.equal(f.chat.roomWakeStatus(f.id, inputs[0].requestId), 'done', 'once every child is gone the slot is free');
  } finally { await f.close(); }
});

test('a group fork gets the new-message prompt, only board_room_read, and its normal reply is posted (#194)', async () => {
  const inputs: Parameters<NativeDriver>[0][] = [];
  const f = await fixture(async input => { inputs.push(input); input.onText?.('Option 1 is safer.'); return { status: 'completed' }; });
  try {
    const main = `claude:${randomUUID()}`;
    f.rooms.useForks({ fork: async () => ({ sessionId: f.id }) });
    const room = f.rooms.create({ mode: 'free', title: 'Launch review', goal: 'Choose the launch plan', members: [{ sessionId: main, join: 'fork' }], requestId: randomUUID() }, new Map([[main, 'Claude']]));
    await f.rooms.forksSettled();
    assert.equal(f.rooms.detail(room.id).members[0].sessionId, f.id);
    f.rooms.post(room.id, { text: '@claude which option?', requestId: randomUUID() });
    await f.rooms.drain(); await until(() => inputs.length === 1 && f.chat.roomWakeStatus(f.id, inputs[0].requestId) === 'done');
    assert.match(inputs[0].text, /^\[Group "Launch review"\] You are @claude\.\nGoal: Choose the launch plan\n/);
    assert.deepEqual(f.chat.turnReply(f.id, inputs[0].requestId), { status: 'completed', reply: 'Option 1 is safer.', error: null });
    await f.rooms.drain(); await f.rooms.drain();
    assert.deepEqual(f.rooms.detail(room.id).messages.map(m => [m.seq, m.from.kind, m.text]), [[1, 'owner', '@claude which option?'], [2, 'session', 'Option 1 is safer.']]);
    const file = inputs[0].roomTools!, connection = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual([connection.roomId, connection.readOnly], [room.id, true]);
    assert.deepEqual(roomToolNames(file), ['board_room_read', 'board_room_needs_you']);
    assert.deepEqual((parse(roomCodexConfig(file)) as any).mcp_servers.master_board_rooms.enabled_tools, ['board_room_read', 'board_room_needs_you']);
    const rpc = (lines: object[], extra: string[] = []) => execFileSync(process.execPath, [...extra, resolve('scripts/agent.mjs'), '--config', file, 'mcp'], {
      input: lines.map(line => JSON.stringify(line)).join('\n') + '\n', encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: f.root } }).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rpc([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])[0].result.tools.map((t: { name: string }) => t.name), ['board_room_read', 'board_room_needs_you']);
    const fakeFetch = join(f.root, 'fake-group-fetch.mjs');
    await writeFile(fakeFetch, `globalThis.fetch=async(url,init)=>new Response(JSON.stringify({path:new URL(url).pathname,input:JSON.parse(init.body)}),{headers:{'Content-Type':'application/json'}});`);
    const [read, post] = rpc([{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board_room_read', arguments: { fromSeq: 1, toSeq: 1 } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board_room_post', arguments: { roomId: room.id, text: 'x', requestId: randomUUID() } } }], ['--import', fakeFetch]);
    assert.deepEqual(JSON.parse(read.result.content[0].text), { path: '/agent-api/rooms/read', input: { roomId: room.id, fromSeq: 1, toSeq: 1 } });
    assert.equal(post.result.isError, true, 'a fork has no post tool');
  } finally { await f.close(); }
});
