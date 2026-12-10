import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import { oweGroupOf, countAttention, reconcileRead, restoreAttempt, isGoneAfter, answerRoutes, attemptOf, AWAY_LIMIT_MS, canStartAnswer, checkAndReplay, submitAnswer, visibleRequests, readInboxFilters, writeInboxFilters } from '../src/lib/attention';
import { launcherOf, parentLink, folderTails, readRosterFilters, writeRosterFilters } from '../src/lib/roster';
import { nativeResumeCommand } from '../src/lib/sessions';
import { demoSnapshot } from '../server/demo';

test('Today links keep the undelivered view and the expanded Practice group after a reload', () => {
  const undelivered = readInboxFilters('?tab=undelivered');
  assert.equal(undelivered.tab as string, 'undelivered');
  assert.equal(writeInboxFilters(undelivered), '?tab=undelivered');
  const practice = readInboxFilters('?group=practice');
  assert.equal((practice as typeof practice & { group?: string }).group, 'practice');
  assert.equal(writeInboxFilters(practice), '?group=practice');
  const native = readInboxFilters('?group=requests&where=native');
  assert.equal(native.where, 'native');
  assert.equal(native.group, 'requests');
  assert.equal(writeInboxFilters(native), '?group=requests&where=native');
});

function fixture() {
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  const caller={sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'toolu_synthetic',attribution:'confirmed-transcript' as const};
  const q=store.ask(caller,{requestId:randomUUID(),question:'Choose a sample.'});
  const input={requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response' as const,text:'sample-12'};
  const saved=store.answer(q.id,input),collected=store.collect(q.id,caller,input.requestId);
  return {db,q,saved,collected,input};
}
test('late snapshots cannot undo an answer or its collection receipt',()=>{
  const {db,q,saved,collected}=fixture();
  try{
    const reads=[{request:q,at:300},{request:saved,at:100},{request:collected,at:200}];
    for(const order of [reads,[...reads].reverse(),[reads[1],reads[0],reads[2]]]){
      const final=order.reduce((a,b)=>reconcileRead(a,b));
      assert.equal(final.request.answer?.collected?.evidence,'tool-client');
    }
    assert.equal(isGoneAfter(300,200,100),false);
    assert.equal(isGoneAfter(100,300,200),true);
    assert.deepEqual(countAttention([q,saved]),{owe:1,practice:0,reported:0,answered:1,closed:0,deleted:0});
    assert.deepEqual(answerRoutes({...q,kind:'permission'}),[]);
  }finally{db.close();}
});
test('an interrupted answer restores the same immutable identity, and never resumes as sending',()=>{
  const {db,q,input}=fixture();
  try{
    const restored=restoreAttempt(q.id,JSON.stringify({questionId:q.id,sendId:input.requestId,input}));
    assert.equal(restored?.phase,'uncertain');
    assert.deepEqual(restored?.input,input);
    assert.equal(Object.isFrozen(restored?.input),true);
    assert.equal(restoreAttempt('another-question',JSON.stringify({questionId:q.id,sendId:input.requestId,input})),null);
    assert.equal(restoreAttempt(q.id,JSON.stringify({questionId:q.id,sendId:'other',input})),null);
  }finally{db.close();}
});
/** The browser's fetch, answered by the test. Each call waits until the test replies. */
function fakeFetch(){
  const calls:{url:string;method:string;body:any;reply:(status:number,json:unknown)=>void;init:RequestInit}[]=[];
  const real=globalThis.fetch;
  globalThis.fetch=((url:string,init:RequestInit={})=>new Promise<Response>(resolve=>{
    calls.push({url,method:init.method??'GET',body:init.body?JSON.parse(String(init.body)):null,init,reply:(status,json)=>resolve(new Response(JSON.stringify(json),{status}))});
  })) as typeof fetch;
  return {calls,restore:()=>{globalThis.fetch=real;}};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function openQuestion(){
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  const caller={sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'toolu_synthetic',attribution:'confirmed-transcript' as const};
  return {db,store,q:store.ask(caller,{requestId:randomUUID(),question:'Choose a sample.'})};
}
test('a sent card leaves the lists at once, stays readable, and settles when its answer is saved',async()=>{
  const {db,store,q}=openQuestion(),net=fakeFetch();
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    assert.deepEqual(visibleRequests([q]),[]);
    assert.equal(attemptOf(q.id)?.phase,'sending');
    assert.equal(net.calls[0].init.keepalive,true);
    await turn();
    net.calls[0].reply(200,store.answer(q.id,net.calls[0].body));
    assert.equal((await sending)?.answer?.text,'sample-12');
    assert.equal(attemptOf(q.id),undefined);
    assert.deepEqual(visibleRequests([q]),[q]);
  }finally{net.restore();db.close();}
});
test('a failed send brings the card back, and the retry saves the same identity once',async()=>{
  const {db,store,q}=openQuestion(),net=fakeFetch();
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    await turn();
    net.calls[0].reply(503,{});
    assert.equal(await sending,null);
    assert.equal(attemptOf(q.id)?.phase,'uncertain');
    assert.deepEqual(visibleRequests([q]),[q]);
    // No second answer can start while the first is unknown.
    assert.equal(await submitAnswer(q,{text:'another'},'tool-response',{away:true}),null);
    assert.equal(net.calls.length,1);
    const replay=checkAndReplay(q.id);
    await turn();
    assert.equal(net.calls[1].method,'GET');
    net.calls[1].reply(200,q);
    await turn();await turn();
    assert.equal(net.calls[2].body.requestId,net.calls[0].body.requestId);
    assert.deepEqual(visibleRequests([q]),[q]);
    net.calls[2].reply(200,store.answer(q.id,net.calls[2].body));
    assert.equal((await replay)?.answer?.requestId,net.calls[0].body.requestId);
    assert.equal(attemptOf(q.id),undefined);
    assert.equal((db.db.prepare('SELECT count(*) AS n FROM input_answers WHERE question_id=?').get(q.id) as {n:number}).n,1);
  }finally{net.restore();db.close();}
});
test('a refusal brings the card back, and a new send takes a new identity',async()=>{
  const {db,store,q}=openQuestion(),net=fakeFetch();
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    await turn();
    net.calls[0].reply(400,{error:'INVALID_ANSWER',code:'INVALID_ANSWER'});
    assert.equal(await sending,null);
    assert.equal(attemptOf(q.id)?.phase,'refused');
    assert.deepEqual(visibleRequests([q]),[q]);
    const again=submitAnswer(q,{text:'sample-12'},'tool-response');
    await turn();
    assert.notEqual(net.calls[1].body.requestId,net.calls[0].body.requestId);
    net.calls[1].reply(200,store.answer(q.id,net.calls[1].body));
    await again;
  }finally{net.restore();db.close();}
});
test('a send with no reply brings the card back in time, without cutting the request',async t=>{
  const {db,store,q}=openQuestion(),net=fakeFetch();
  t.mock.timers.enable({apis:['setTimeout']});
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    await Promise.resolve();
    assert.deepEqual(visibleRequests([q]),[]);
    t.mock.timers.tick(AWAY_LIMIT_MS);
    assert.deepEqual(visibleRequests([q]),[q]);
    assert.equal(attemptOf(q.id)?.phase,'sending');
    assert.equal(net.calls[0].init.signal?.aborted??false,false);
    t.mock.timers.reset();
    net.calls[0].reply(200,store.answer(q.id,net.calls[0].body));
    assert.equal((await sending)?.answer?.text,'sample-12');
    assert.equal(attemptOf(q.id),undefined);
  }finally{net.restore();db.close();}
});
/** What a browser does with keepalive: all such requests in flight share 64 KiB, and over it fetch fails at once with nothing sent. `held`: what another request already holds. */
function browserFetch(held=0){
  const calls:{keepalive:boolean;refused:boolean;body:any;reply:(status:number,json:unknown)=>void;lose:()=>void}[]=[];
  const real=globalThis.fetch;
  let inFlight=held;
  globalThis.fetch=((_url:string,init:RequestInit={})=>{
    const keepalive=Boolean(init.keepalive),bytes=new TextEncoder().encode(String(init.body)).length,body=JSON.parse(String(init.body));
    if(keepalive&&inFlight+bytes>64*1024){calls.push({keepalive,refused:true,body,reply(){},lose(){}});return Promise.reject(new TypeError('Failed to fetch'));}
    if(keepalive)inFlight+=bytes;
    return new Promise<Response>((resolve,reject)=>{
      const end=()=>{if(keepalive)inFlight-=bytes;};
      calls.push({keepalive,refused:false,body,
        reply:(status,json)=>{end();resolve(new Response(JSON.stringify(json),{status}));},
        lose:()=>{end();reject(new TypeError('Failed to fetch'));}});
    });
  }) as typeof fetch;
  return {calls,restore:()=>{globalThis.fetch=real;}};
}
const LONG='字'.repeat(7800);
const savedCount=(db:BoardStore,id:string)=>(db.db.prepare('SELECT count(*) AS n FROM input_answers WHERE question_id=?').get(id) as {n:number}).n;
test('three long answers at once: the third goes plain, none fails, and each is saved once',async()=>{
  const {db,store,q}=openQuestion(),net=browserFetch();
  const caller={sessionId:'claude:synthetic',parent:'synthetic',toolUseId:'toolu_synthetic',attribution:'confirmed-transcript' as const};
  try{
    const questions=[q,...[2,3,4].map(n=>store.ask({...caller,toolUseId:`toolu_${n}`},{requestId:randomUUID(),question:`Choose ${n}.`}))];
    const sends=questions.slice(0,3).map(item=>submitAnswer(item,{text:LONG},'tool-response',{away:true}));
    await turn();
    assert.deepEqual(net.calls.map(call=>[call.keepalive,call.refused]),[[true,false],[true,false],[false,false]]);
    assert.deepEqual(visibleRequests(questions.slice(0,3)),[]);
    assert.equal(attemptOf(questions[2].id)?.failure,null);
    net.calls.forEach((call,index)=>call.reply(200,store.answer(questions[index].id,call.body)));
    assert.deepEqual((await Promise.all(sends)).map(done=>done?.answer?.text),[LONG,LONG,LONG]);
    for(const item of questions.slice(0,3)){assert.equal(attemptOf(item.id),undefined);assert.equal(savedCount(db,item.id),1);}
    // The room comes back when they arrive.
    const later=submitAnswer(questions[3],{text:LONG},'tool-response',{away:true});
    await turn();
    assert.equal(net.calls[3].keepalive,true);
    net.calls[3].reply(200,store.answer(questions[3].id,net.calls[3].body));
    await later;
  }finally{net.restore();db.close();}
});
test('when the browser refuses keepalive anyway, the same answer goes plain and no failure shows',async()=>{
  const {db,store,q}=openQuestion(),net=browserFetch(60*1024);
  try{
    const sending=submitAnswer(q,{text:LONG},'tool-response',{away:true});
    await turn();
    assert.deepEqual(net.calls.map(call=>[call.keepalive,call.refused]),[[true,true],[false,false]]);
    assert.equal(net.calls[1].body.requestId,net.calls[0].body.requestId);
    assert.deepEqual(net.calls[1].body,net.calls[0].body);
    assert.equal(attemptOf(q.id)?.phase,'sending');
    assert.equal(attemptOf(q.id)?.failure,null);
    net.calls[1].reply(200,store.answer(q.id,net.calls[1].body));
    assert.equal((await sending)?.answer?.requestId,net.calls[0].body.requestId);
    assert.equal(attemptOf(q.id),undefined);
    assert.equal(savedCount(db,q.id),1);
  }finally{net.restore();db.close();}
});
test('a quota refusal never reads as a dead server: the failure shown is what the plain request met',async()=>{
  const {db,q}=openQuestion(),net=browserFetch(60*1024);
  try{
    const sending=submitAnswer(q,{text:LONG},'tool-response',{away:true});
    await turn();
    net.calls[1].reply(503,{});
    assert.equal(await sending,null);
    assert.equal(attemptOf(q.id)?.phase,'uncertain');
    assert.equal(attemptOf(q.id)?.failure?.code,'HTTP_503');
    assert.equal(attemptOf(q.id)?.failure?.message,'The local server answered 503.');
  }finally{net.restore();db.close();}
});
test('only a request that really fails says the server does not respond',async()=>{
  const {db,q}=openQuestion(),net=browserFetch();
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    await turn();
    net.calls[0].lose();
    await turn();
    assert.deepEqual(net.calls.map(call=>call.keepalive),[true,false]);
    net.calls[1].lose();
    assert.equal(await sending,null);
    assert.equal(attemptOf(q.id)?.phase,'uncertain');
    assert.equal(attemptOf(q.id)?.failure?.code,'NETWORK');
  }finally{net.restore();db.close();}
});
test('a reply lost after the server saved the answer: the plain request finds it, and it is saved once',async()=>{
  const {db,store,q}=openQuestion(),net=browserFetch();
  try{
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    await turn();
    store.answer(q.id,net.calls[0].body);
    net.calls[0].lose();
    await turn();
    net.calls[1].reply(200,store.answer(q.id,net.calls[1].body));
    assert.equal((await sending)?.answer?.requestId,net.calls[0].body.requestId);
    assert.equal(savedCount(db,q.id),1);
  }finally{net.restore();db.close();}
});
test('closing the page asks first only while a plain answer is on its way',async()=>{
  const {db,store,q}=openQuestion(),net=browserFetch(60*1024),listeners=new Set<(event:Event)=>void>();
  const host=globalThis as unknown as Record<string,unknown>;
  host.addEventListener=(type:string,listener:(event:Event)=>void)=>{if(type==='beforeunload')listeners.add(listener);};
  host.removeEventListener=(type:string,listener:(event:Event)=>void)=>{if(type==='beforeunload')listeners.delete(listener);};
  try{
    const sending=submitAnswer(q,{text:LONG},'tool-response',{away:true});
    await turn();
    assert.equal(listeners.size,1);
    const event=new Event('beforeunload',{cancelable:true});
    listeners.forEach(listener=>listener(event));
    assert.equal(event.defaultPrevented,true);
    net.calls[1].reply(200,store.answer(q.id,net.calls[1].body));
    await sending;
    assert.equal(listeners.size,0);
  }finally{delete host.addEventListener;delete host.removeEventListener;net.restore();db.close();}
});
test('a card with an answer on its way or unknown cannot start another; a refused one can',async()=>{
  const {db,q}=openQuestion(),net=fakeFetch();
  try{
    assert.equal(canStartAnswer(q.id),true);
    const sending=submitAnswer(q,{text:'sample-12'},'tool-response',{away:true});
    assert.equal(canStartAnswer(q.id),false);
    await turn();
    net.calls[0].reply(503,{});
    await sending;
    assert.equal(canStartAnswer(q.id),false);
  }finally{net.restore();db.close();}
  const second=openQuestion(),again=fakeFetch();
  try{
    const sending=submitAnswer(second.q,{text:'sample-12'},'tool-response',{away:true});
    await turn();
    again.calls[0].reply(400,{error:'INVALID_ANSWER',code:'INVALID_ANSWER'});
    await sending;
    assert.equal(canStartAnswer(second.q.id),true);
  }finally{again.restore();second.db.close();}
});
test('a missing nested launcher is not replaced by its root, and task IDs cannot become resume commands',()=>{
  const root={...demoSnapshot().sessions[0],id:'claude:root',nativeId:'root',provider:'claude' as const};
  const child={...root,id:'claude:root:agent:child',nativeId:'child',spawnedBy:{parentSessionId:'claude:root:agent:missing',parentNativeId:'root',childRef:'child',address:'task-only' as const,source:'synthetic',relation:'spawn' as const}};
  const all=[root,child],index=new Map(all.map(s=>[s.id,s]));
  assert.equal(launcherOf(child,index),null);
  assert.equal(parentLink(child,all,index)?.relation,'parent-conversation');
  assert.equal(nativeResumeCommand(child),null);
  const filters=readRosterFilters('?provider=claude&project=p&input=1&archived=all&q=review');
  assert.deepEqual(readRosterFilters(writeRosterFilters(filters)),filters);
  const tails=folderTails(['/one/api','/two/api']);
  assert.notEqual(tails.get('/one/api'),tails.get('/two/api'));
});
test('quick filters preserve Gemini and active status in the address', () => {
  const gemini = readRosterFilters('?provider=gemini&live=state%3Aworking');
  assert.equal(gemini.provider, 'gemini');
  assert.equal(gemini.live, 'state:working');
  assert.deepEqual(readRosterFilters(writeRosterFilters(gemini)), gemini);
});
test('after a reload, a chat answer linked by its agent sits in Answered and counts as one answer',async()=>{
  const {tabOf}=await import('../src/lib/attention');
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{
    const caller={sessionId:'claude:synthetic-chat',parent:'synthetic-chat',toolUseId:'toolu_chat',attribution:'confirmed-transcript' as const};
    const q=store.ask(caller,{requestId:randomUUID(),question:'Keep failed uploads 7 or 30 days?'});
    store.linkChatAnswer(q.id,caller,{revision:q.revision,message:{at:new Date(Date.parse(q.askedAt)+1000).toISOString(),text:'7 days',id:'h-7'}});
    const reloaded=JSON.parse(JSON.stringify(store.get(q.id)));
    assert.equal(tabOf(reloaded),'answered');assert.equal(reloaded.chatAnswer.text,'7 days');
    assert.equal(countAttention([reloaded]).answered,1);assert.equal(countAttention([reloaded]).closed,0);
    const native={...reloaded,id:'native:x',origin:'native',chatAnswer:undefined,conversationAnswer:{text:'Tonight',callId:'q1',at:reloaded.askedAt}};
    assert.equal(tabOf(native),'answered');
  }finally{db.close();}
});
test('a stale read never takes a chat answer back out of Answered',async()=>{
  const {tabOf}=await import('../src/lib/attention');
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{
    const caller={sessionId:'claude:synthetic-stale',parent:'synthetic-stale',toolUseId:'toolu_stale',attribution:'confirmed-transcript' as const};
    const q=store.ask(caller,{requestId:randomUUID(),question:'7 or 30 days?'});
    const before=JSON.parse(JSON.stringify({...store.get(q.id),closed:{at:new Date().toISOString(),by:'source-resolved'}}));
    const linked=JSON.parse(JSON.stringify(store.linkChatAnswer(q.id,caller,{revision:q.revision,message:{at:new Date(Date.parse(q.askedAt)+1000).toISOString(),text:'7 days',id:'h-7'}})));
    const kept=reconcileRead({request:linked,at:1},{request:before,at:2}).request;
    assert.equal(kept.chatAnswer?.text,'7 days');assert.equal(tabOf(kept),'answered');
    const native={...before,id:'native:y',origin:'native',conversationAnswer:{text:'Tonight',callId:'q',at:before.askedAt}};
    assert.equal(reconcileRead({request:native,at:1},{request:{...before,id:'native:y',origin:'native'},at:2}).request.conversationAnswer?.text,'Tonight');
  }finally{db.close();}
});

// Found by Sol's review on 2/11: a blocker with purpose practice was folded as optional, and Today said nothing waited.
test('a card that blocks an agent always counts as owed, whatever its purpose', () => {
  const base = { asker: { sessionId: 'claude:x' }, askedAt: '2026-11-02T10:00:00Z' };
  const card = (document: object) => ({ ...base, id: 'c', text: 't', options: [], document: { schema: 'board.question/1', format: 'open', accepts: { text: true }, ...document } }) as never;
  assert.equal(oweGroupOf(card({ purpose: 'practice', ticket: { stakes: 'blocker' }, title: 't', ask: 'a' })), 'requests');
  assert.equal(oweGroupOf(card({ purpose: 'practice', title: 't', ask: 'a' })), 'practice');
});

