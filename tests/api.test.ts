import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';

function setup() {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 }, store);
  return { store, service, app: createApi(service) };
}
const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };

test('a native mailbox requires its exact runtime identity and cannot retrieve another recipient or team',async()=>{
 const {app,store,service}=setup();
 try{
  const nativeA=randomUUID(),nativeB=randomUUID(),a='managed:'+randomUUID(),b='managed:'+randomUUID();
  const token=service.channel.enrollNative(a,'A','claude','one');service.channel.enrollNative(b,'B','codex','two');
  service.channel.bindNative(a,nativeA);service.channel.bindNative(b,nativeB);
  const message=service.channel.publish({to:{kind:'agent',sessionId:a},text:'Own request',requestId:randomUUID()});
  const auth={'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Master-Board-Native-Id':nativeA};
  assert.equal((await app.request('/agent-api/receive',{method:'POST',headers:{...auth,'X-Master-Board-Native-Id':nativeB},body:'{}'})).status,403);
  assert.equal(service.channel.get(message.id)?.delivery?.state,'published');
  assert.equal((await app.request('/agent-api/receive',{method:'POST',headers:{...auth,Origin:'https://untrusted.example'},body:'{}'})).status,403);
  const received=await (await app.request('/agent-api/receive',{method:'POST',headers:auth,body:'{}'})).json() as any;
  assert.equal(received.messages.length,1);assert.equal(received.messages[0].delivery.state,'retrieved');
  const peers=await (await app.request('/agent-api/list',{method:'POST',headers:auth,body:'{}'})).json() as any;
  assert.deepEqual(peers.agents.map((x:any)=>x.id),[a]);
  assert.equal((await app.request('/agent-api/send',{method:'POST',headers:auth,body:JSON.stringify({to:{kind:'agent',sessionId:b},text:'Forbidden',requestId:randomUUID()})})).status,403);
  assert.equal((await app.request('/agent-api/start',{method:'POST',headers:auth,body:JSON.stringify({name:'X',provider:'codex',task:'No authority',requestId:randomUUID()})})).status,403);
 }finally{store.close();}
});

test('browser mutations reject foreign origins and missing action intent', async () => {
  const { app, store } = setup();
  try {
    const rejectedHeaders: Record<string, string>[] = [{ 'Content-Type': 'application/json' }, { ...headers, Origin: 'https://example.com' }, { Origin: headers.Origin, 'Content-Type': 'application/json' }];
    for (const requestHeaders of rejectedHeaders) {
      const response = await app.request('/api/tasks', { method: 'POST', headers: requestHeaders, body: JSON.stringify({ title: 'Interdit' }) });
      assert.equal(response.status, 403);
    }
    assert.equal(store.tasks().length, 0);
    const rebound = await app.request('http://evil.example/api/workspace');
    assert.equal(rebound.status, 403);
  } finally { store.close(); }
});
test('personal projections are read-only and terminal actions keep local-origin and schema boundaries',async()=>{
 const {app,store}=setup();try{
  const learning=await app.request('/api/learning');assert.equal(learning.status,200);assert.equal((await learning.json() as any).demo,true);
  const workflows=await app.request('/api/workflows');assert.equal(workflows.status,200);assert.ok((await workflows.json() as any).workflows.length);
  const snapshot=await (await app.request('/api/workspace')).json() as any,id=encodeURIComponent(snapshot.sessions[0].id),requestId=randomUUID();
  assert.equal((await app.request(`/api/sessions/${id}/terminal`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId})})).status,403);
  assert.equal((await app.request(`/api/sessions/${id}/terminal`,{method:'POST',headers,body:JSON.stringify({requestId,command:'arbitrary command'})})).status,400);
  assert.equal((await app.request('/api/terminal/unknown/events',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.equal((await app.request('/api/personal/sources/unknown')).status,404);
  assert.equal((await app.request(`/api/sessions/${id}/terminal`)).status,200);
 }finally{store.close();}
});
test('native actions reject command overrides and keep the same receipt on retry',async()=>{
 const {app,store}=setup();try{
  const snapshot=await (await app.request('/api/workspace')).json();const session=snapshot.sessions.find((s:any)=>s.nativeActions?.fork.enabled);const path=`/api/sessions/${encodeURIComponent(session.id)}/fork`,requestId=randomUUID();
  assert.equal((await app.request(path,{method:'POST',headers:{...headers,Origin:'https://example.com'},body:JSON.stringify({requestId})})).status,403);
  assert.equal((await app.request(path,{method:'POST',headers,body:JSON.stringify({requestId,command:'arbitrary',nativeId:'--last'})})).status,400);
  const first=await (await app.request(path,{method:'POST',headers,body:JSON.stringify({requestId})})).json();
  assert.equal(first.outcome,'simulated');assert.deepEqual(await (await app.request(path,{method:'POST',headers,body:JSON.stringify({requestId})})).json(),first);
 }finally{store.close();}
});

test('a local task can become a durable work thread without launching an agent', async () => {
  const { app, store } = setup();
  try {
    const made = await app.request('/api/tasks', { method: 'POST', headers, body: JSON.stringify({ title: 'Mon travail', body: 'À explorer.' }) });
    assert.equal(made.status, 201);
    const task = await made.json();
    const threadResult = await app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Exploration', ticketIds: [task.id] }) });
    assert.equal(threadResult.status, 201);
    const { thread } = await threadResult.json();
    assert.deepEqual(thread.sessionIds, []);
    const linked = await app.request(`/api/threads/${thread.id}/sessions`, { method: 'POST', headers, body: JSON.stringify({ sessionId: 'demo:codex' }) });
    assert.equal(linked.status, 200);
    const note = await app.request(`/api/threads/${thread.id}/notes`, { method: 'POST', headers, body: JSON.stringify({ text: 'Décision humaine.' }) });
    assert.equal(note.status, 201);
    const snapshot = await (await app.request('/api/workspace')).json();
    assert.ok(snapshot.tickets.find((t: any) => t.id === task.id).threadIds.includes(thread.id));
    assert.ok(snapshot.sessions.find((s: any) => s.id === 'demo:codex').threadIds.includes(thread.id));
  } finally { store.close(); }
});

test('unqualified actions and writes to GitHub sources are refused by the server', async () => {
  const { app, store } = setup();
  try {
    const send = await app.request('/api/sessions/demo%3Acodex/messages', { method: 'POST', headers, body: JSON.stringify({ text: 'Ne rien lancer', requestId: randomUUID() }) });
    assert.equal(send.status, 409);
    const edit = await app.request('/api/tasks/github%3Aexample', { method: 'PATCH', headers, body: JSON.stringify({ status: 'Terminé' }) });
    assert.equal(edit.status, 409);
    const before = store.threads().length;
    const unknown = await app.request('/api/threads', { method: 'POST', headers, body: JSON.stringify({ title: 'Inconnu', ticketIds: ['not-in-source'] }) });
    assert.equal(unknown.status, 404);
    assert.equal(store.threads().length, before);
  } finally { store.close(); }
});

test('input size is bounded even without a supplied content-length', async () => {
  const { app, store } = setup();
  try {
    const response = await app.request('/api/tasks', { method: 'POST', headers, body: JSON.stringify({ title: 'Grand', body: 'x'.repeat(70_000) }) });
    assert.equal(response.status, 413);
    assert.equal(store.tasks().length, 0);
  } finally { store.close(); }
});

test('agent API rejects anonymous clients and browser-origin calls, and move retries preserve identity', async () => {
  const { app, store } = setup();
  try {
    const denied = await app.request('/agent-api/list', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(denied.status,403);
    const browser = await app.request('/agent-api/list', {method:'POST',headers:{...headers,Authorization:'Bearer '+'a'.repeat(64)},body:'{}'});
    assert.equal(browser.status,403);
    const task=store.createTask('CAS task');const requestId=randomUUID();const input={to:'En cours',expectedFrom:'Backlog',requestId};
    const move=()=>app.request(`/api/tickets/${encodeURIComponent(task.id)}/status`,{method:'POST',headers,body:JSON.stringify(input)});
    const first=await (await move()).json();assert.equal(first.outcome,'confirmed');
    assert.deepEqual(await (await move()).json(),first);
    const reused=await app.request(`/api/tickets/${encodeURIComponent(task.id)}/status`,{method:'POST',headers,body:JSON.stringify({...input,to:'Terminé'})});assert.equal(reused.status,409);
    const stale=await app.request(`/api/tickets/${encodeURIComponent(task.id)}/status`,{method:'POST',headers,body:JSON.stringify({...input,to:'Terminé',requestId:randomUUID()})});assert.equal((await stale.json()).outcome,'conflict-before-write');assert.equal(store.tasks()[0].status,'En cours');
  }finally{store.close();}
});

test('demo enrollment and DND use local state without invoking a real runtime',async()=>{
 const {app,store}=setup();
 try {
  let s=await (await app.request('/api/workspace')).json();assert.equal(s.sessions.find((a:any)=>a.id==='demo:available').canConnect,true);
  const connected=await app.request('/api/agents/demo%3Aavailable/connect',{method:'POST',headers,body:'{}'});assert.equal(connected.status,200);
  const r=await connected.json();assert.ok(r.session.registration);assert.equal(r.session.reachability.status,'reachable');
  const paused=await app.request('/api/agents/demo%3Aavailable',{method:'PATCH',headers,body:JSON.stringify({doNotDisturb:true})});
  assert.equal((await paused.json()).registration.doNotDisturb,true);
  await app.request('/api/channel',{method:'PATCH',headers,body:JSON.stringify({paused:true})});
  s=await (await app.request('/api/workspace')).json();const a=s.sessions.find((a:any)=>a.id==='demo:available');assert.equal(a.reachability.status,'paused');assert.equal(a.registration.doNotDisturb,true);
  const msg=await (await app.request('/api/messages',{method:'POST',headers,body:JSON.stringify({to:{kind:'agent',sessionId:'demo:available'},text:'Test local uniquement',requestId:randomUUID()})})).json();assert.equal(msg.delivery.state,'published');
  const chain=await app.request(`/api/messages/${msg.id}/pause`,{method:'POST',headers,body:JSON.stringify({paused:true})});assert.ok((await chain.json()).pausedRootIds.includes(msg.id));
 }finally{store.close();}
});
