import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { createApi } from '../server/app';
import { roomSessionId } from '../src/lib/rooms';

const human = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
function fixture() {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 }, store);
  const app = createApi(service);
  return { store, service, app, close: async () => { await service.rooms.stop(); store.close(); } };
}
test('room browser routes retain local origin, observer and schema guards; room creation retries are idempotent', async () => {
  const f = fixture();
  try {
    const sessions = (await f.service.sessions()).slice(0, 2), input = { title: 'Synthetic room', members: sessions.map(s => ({ sessionId: s.id, join: 'direct' as const })), requestId: randomUUID() };
    const make = (headers: Record<string, string>, body = input) => f.app.request('/api/rooms', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await make({ 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await make({ ...human, Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await make({ ...human, Cookie: 'mb_observer=1' })).status, 403);
    const first = await make(human); assert.equal(first.status, 201); const room = await first.json() as any;
    assert.equal((await (await make(human)).json() as any).id, room.id);
    assert.equal((await make(human, { ...input, title: 'Different room' })).status, 409);
    assert.equal((await make(human, { ...input, requestId: randomUUID(), members: [{ sessionId: 'unknown', join: 'direct' as const }] })).status, 404);
    assert.deepEqual(new Set(room.members.map((m: any) => m.sessionId)), new Set(sessions.map(roomSessionId)));
    const list = await (await f.app.request('/api/rooms')).json() as any; assert.equal(list.rooms.length, 1);
    const post = await f.app.request(`/api/rooms/${room.id}/messages`, { method: 'POST', headers: human, body: JSON.stringify({ text: 'Stored context only.', requestId: randomUUID() }) });
    assert.equal(post.status, 201); assert.equal((await post.json() as any).from.kind, 'owner');
    const before = await (await f.app.request(`/api/rooms/${room.id}`)).json() as any;
    assert.deepEqual(f.service.rooms.readBy(before.messages[0].id), []);
    assert.equal((await f.app.request('/agent-api/rooms/read', { method: 'POST', headers: human, body: JSON.stringify({ roomId: room.id }) })).status, 403);
    assert.equal((await f.app.request(`/api/rooms/${room.id}/continue`, { method: 'POST', headers: human, body: JSON.stringify({ approvedByAgent: true }) })).status, 400);
    assert.equal((await f.app.request(`/api/rooms/${room.id}/continue`, { method: 'POST', headers: human, body: '{}' })).status, 200);
    const removed = await f.app.request(`/api/rooms/${room.id}/members/${encodeURIComponent(room.members[0].sessionId)}`, { method: 'DELETE', headers: human });
    assert.equal(removed.status, 200); assert.equal((await removed.json() as any).members.length, 1);
    const added = await f.app.request(`/api/rooms/${room.id}/members`, { method: 'POST', headers: human, body: JSON.stringify({ sessionId: sessions[0].id }) });
    assert.equal(added.status, 200); assert.equal((await added.json() as any).members.length, 2);
  } finally { await f.close(); }
});

test('native room tools keep mailbox scope intact and attest reads only for the authenticated member', async () => {
  const f = fixture();
  try {
    const nativeA = randomUUID(), nativeB = randomUUID(), actorA = 'managed:alpha', actorB = 'managed:beta';
    const a = `claude:${nativeA}`, b = `codex:${nativeB}`;
    const token = f.service.channel.enrollNative(actorA, 'Alpha', 'claude', 'original-team');
    f.service.channel.bindNative(actorA, nativeA);
    f.service.channel.enrollNative(actorB, 'Beta', 'codex', 'other-team'); f.service.channel.bindNative(actorB, nativeB);
    const room = f.service.rooms.create({ mode: 'free', title: 'Synthetic room', members: [{ sessionId: a, join: 'direct' as const }, { sessionId: b, join: 'direct' as const }], requestId: randomUUID() }, new Map([[a, 'Alpha'], [b, 'Beta']]));
    const other = f.service.rooms.create({ mode: 'free', title: 'Another synthetic room', members: [{ sessionId: a, join: 'direct' as const }], requestId: randomUUID() }, new Map([[a, 'Alpha']]));
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Master-Board-Native-Id': nativeA };
    const tool = (name: string, body: unknown, headers: Record<string,string> = auth) => f.app.request(`/agent-api/rooms/${name}`, { method: 'POST', headers, body: JSON.stringify(body) });
    f.service.rooms.post(room.id, { text: 'Stored human message.', requestId: randomUUID() });
    assert.equal((await tool('read', { roomId: room.id }, { ...auth, Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await tool('read', { roomId: room.id }, { ...auth, 'X-Master-Board-Native-Id': nativeB })).status, 403);
    assert.equal((await tool('post', { roomId: room.id, text: 'Before reading', requestId: randomUUID() })).status, 409);
    assert.deepEqual(f.service.rooms.readBy(f.service.rooms.detail(room.id).messages[0].id), []);
    const read = await tool('read', { roomId: room.id }); assert.equal(read.status, 200);
    assert.deepEqual(f.service.rooms.readBy((await read.json() as any).messages[0].id), [a]);
    assert.equal((await tool('read', { roomId: other.id })).status, 200, 'the same mailbox can read both rooms');
    const input = { roomId: room.id, text: '@beta one reply.', requestId: randomUUID() };
    const reply = await tool('post', input); assert.equal(reply.status, 201);
    const saved = await reply.json() as any;
    assert.deepEqual(saved.from, { kind: 'session', sessionId: a }); assert.deepEqual(saved.mentions, [b]);
    assert.equal((await tool('post', input)).status, 201);
    assert.equal((await tool('post', { ...input, from: { kind: 'owner' }, requestId: randomUUID() })).status, 400);
    assert.equal((await tool('../rooms/continue', { roomId: room.id })).status, 404);
    assert.deepEqual(f.service.channel.nativeMailboxes().map(m => m.scope_id), ['original-team', 'other-team']);
    await f.service.rooms.drain();
    assert.equal(f.service.rooms.detail(room.id).members.find(m => m.sessionId === b)!.wake, 'unreachable');
    f.service.rooms.removeMember(room.id, a);
    assert.equal((await tool('read', { roomId: room.id })).status, 403);
    assert.equal((await tool('post', input)).status, 403);
  } finally { await f.close(); }
});

test('an explicitly selected legacy bridge credential reads its canonical room identity without enrolling another team',async()=>{
  const f=fixture();
  try{
    const nativeId=randomUUID(),actor='happier:synthetic',canonical=`claude:${nativeId}`,token='a'.repeat(64);
    f.store.db.prepare('INSERT INTO agent_connections VALUES(?,?,?,?,0,?)').run(actor,'Alpha',nativeId,new Date().toISOString(),createHash('sha256').update(token).digest('hex'));
    const sample=(await f.service.sessions())[0];
    f.service.sessions=async()=>[{...sample,id:actor,nativeId,provider:'claude',title:'Alpha',nativeName:'Alpha',preferences:undefined,identity:{nativeId,nativeIdSource:'bridge-metadata',bridgeId:'synthetic',aliases:[canonical]}}];
    const room=await f.service.createRoom({mode:'free',title:'Synthetic bridge room',members:[{sessionId:actor,join:'direct' as const}],requestId:randomUUID()});
    assert.deepEqual(room.members.map(m=>m.sessionId),[canonical]);
    f.service.rooms.post(room.id,{text:'Stored context.',requestId:randomUUID()});
    const response=await f.app.request('/agent-api/rooms/read',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({roomId:room.id})});
    assert.equal(response.status,200);assert.deepEqual(f.service.rooms.readBy((await response.json() as any).messages[0].id),[canonical]);
    assert.deepEqual(f.service.channel.nativeMailboxes(),[]);
    f.store.db.prepare('UPDATE agent_connections SET native_id=? WHERE id=?').run(randomUUID(),actor);
    assert.equal(f.service.channel.roomActor(actor),actor,'a changed native identity revokes the old alias proof');
  }finally{await f.close();}
});

test('group routes: fork members fail without a fork factory; after, goal, decisions, close; observers cannot create, post or close (#194)', async () => {
  const f = fixture();
  try {
    const sessions = (await f.service.sessions()).slice(0, 2);
    const body = { title: 'Launch review', goal: 'Choose the launch plan', members: sessions.map(s => ({ sessionId: s.id, join: 'fork' })), requestId: randomUUID() };
    const send = (path: string, method: string, value: unknown, headers: Record<string, string> = human) => f.app.request(path, { method, headers, body: JSON.stringify(value) });
    const observer = { ...human, Cookie: 'mb_observer=1' };
    assert.equal((await send('/api/rooms', 'POST', body, observer)).status, 403);
    const created = await send('/api/rooms', 'POST', body); assert.equal(created.status, 201);
    const room = await created.json() as any;
    assert.equal(room.goal, 'Choose the launch plan'); assert.equal(room.status, 'open');
    await f.service.rooms.forksSettled();
    const members = (await (await f.app.request(`/api/rooms/${room.id}`)).json() as any).members;
    assert.deepEqual(members.map((m: any) => [m.joinMode, m.joinState, m.joinError]), [['fork', 'failed', 'ROOM_FORK_UNAVAILABLE'], ['fork', 'failed', 'ROOM_FORK_UNAVAILABLE']]);
    assert.equal((await send(`/api/rooms/${room.id}/messages`, 'POST', { text: 'First.', requestId: randomUUID() }, observer)).status, 403);
    for (const text of ['First.', 'Second.', 'Third.']) assert.equal((await send(`/api/rooms/${room.id}/messages`, 'POST', { text, requestId: randomUUID() })).status, 201);
    const after = await (await f.app.request(`/api/rooms/${room.id}?after=1`)).json() as any;
    assert.deepEqual(after.messages.map((m: any) => [m.seq, m.text, m.kind]), [[2, 'Second.', 'chat'], [3, 'Third.', 'chat']]);
    assert.equal((await f.app.request(`/api/rooms/${room.id}?after=-1`)).status, 400);
    assert.equal((await (await send(`/api/rooms/${room.id}/goal`, 'PUT', { goal: 'Pick one plan' })).json() as any).goal, 'Pick one plan');
    assert.equal((await send(`/api/rooms/${room.id}/decisions`, 'PUT', { decisions: ['Ship option 1 on Monday'], revision: 0 })).status, 200);
    const stale = await send(`/api/rooms/${room.id}/decisions`, 'PUT', { decisions: [], revision: 0 });
    assert.equal(stale.status, 409); assert.equal((await stale.json() as any).code, 'ROOM_DECISIONS_STALE');
    const close = { conclusion: 'Ship option 1 on Monday.', requestId: randomUUID() };
    assert.equal((await send(`/api/rooms/${room.id}/close`, 'POST', close, observer)).status, 403);
    const closed = await send(`/api/rooms/${room.id}/close`, 'POST', close); assert.equal(closed.status, 200);
    assert.equal((await closed.json() as any).status, 'closed');
    assert.equal((await send(`/api/rooms/${room.id}/close`, 'POST', close)).status, 200, 'the same request returns the same close');
    assert.equal((await send(`/api/rooms/${room.id}/messages`, 'POST', { text: 'Late.', requestId: randomUUID() })).status, 409);
  } finally { await f.close(); }
});

test('an observer reads a member lastPrompt through GET /api/rooms/:id (#194)', async () => {
  const f = fixture();
  try {
    const nativeId = randomUUID(), fork = `claude:${nativeId}`;
    f.service.rooms.useForks({ fork: async () => ({ sessionId: fork }) });
    const room = f.service.rooms.create({ mode: 'free', title: 'Launch review', requestId: randomUUID(), members: [{ sessionId: 'claude:main', join: 'fork' }] }, new Map([['claude:main', 'Claude · Launch plan draft']]));
    await f.service.rooms.forksSettled();
    f.service.rooms.post(room.id, { text: '@claude hello', requestId: randomUUID() }); await f.service.rooms.drain();
    const seen = await (await f.app.request(`/api/rooms/${room.id}`, { headers: { Cookie: 'mb_observer=1' } })).json() as any;
    assert.equal(seen.members[0].handle, 'claude');
    assert.match(seen.members[0].lastPrompt, /^\[Group "Launch review"\] You are @claude\.\n[\s\S]*#1 Owner \(human\): @claude hello/);
  } finally { await f.close(); }
});
