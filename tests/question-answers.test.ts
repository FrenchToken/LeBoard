import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store';
import {AttentionStore} from '../server/attention';
import {QuestionAnswers,type QuestionAnswerDeps} from '../server/question-answers';
import type {InputRequest} from '../shared/attention';
import {queueCodexAnswer} from '../server/codex-answer-queue';
import {NativeRpcError} from '../server/native-rpc';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';

const accepted={state:'queued' as const,transport:'codex-queue' as const,receiptId:'native-receipt',code:null};
const input=(q:InputRequest)=>({requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response' as const,text:'Keep this exact answer.'});
function fixture(send:QuestionAnswerDeps['send']=async()=>accepted,options:{auto?:boolean;managed?:boolean;path?:string;discover?:QuestionAnswerDeps['discover']}={}){
  const db=new BoardStore(options.path??':memory:');let delivery:QuestionAnswers;
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:r=>{if(options.auto!==false)delivery.notify(r);},collectedInTransaction:()=>{}});
  delivery=new QuestionAnswers(db.db,attention,{managed:()=>options.managed??false,send,discover:options.discover});
  const id=randomUUID(),caller={sessionId:`codex:${id}`,parent:id,toolUseId:'synthetic-question',attribution:'confirmed-transcript' as const};
  const ask=()=>attention.ask(caller,{requestId:randomUUID(),question:'Which synthetic setting should be kept?'});
  return {db,attention,delivery,caller,ask,close:async()=>{await delivery.shutdown();db.close();}};
}

for(const code of ['NATIVE_DIRECTORY_MISSING','NATIVE_HISTORY_UNAVAILABLE'])test(`${code} waits for discovery, then retries once with the same send and human action`,async()=>{
  let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(done=>release=done),started=new Promise<void>(done=>entered=done);
  const sends:{target:string;requestId:string;humanAt:string}[]=[];
  let discovered=false,passes=0;
  const f=fixture(async(target,_text,requestId,humanAt)=>{
    sends.push({target,requestId,humanAt});
    if(sends.length===1)return {state:'blocked',transport:null,receiptId:null,code};
    assert.equal(discovered,true);assert.ok(f.delivery.read(q.id)?.discoveryRetryAt);
    return accepted;
  },{auto:false,discover:async()=>{passes++;entered();await gate;discovered=true;}});
  const q=f.ask(),answer=input(q);
  try{
    f.attention.answer(q.id,answer);const pending=f.delivery.deliver(q.id);await started;
    assert.equal(sends.length,1);assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery?.state,'pending');
    f.delivery.start();assert.equal(f.delivery.deliver(q.id),pending);
    release();await pending;
    assert.equal(passes,1);assert.equal(sends.length,2);assert.deepEqual(sends[1],sends[0]);
    assert.equal(sends[0].humanAt,f.attention.get(q.id).answer?.savedAt);
    assert.equal(f.delivery.read(q.id)?.state,'queued');assert.ok(f.delivery.read(q.id)?.discoveryRetryAt);
    f.delivery.start();await f.delivery.deliver(q.id);assert.equal(sends.length,2);
  }finally{release();await f.close();}
});

test('a second metadata failure stays not delivered and its automatic retry is consumed across a restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'answer-discovery-')),path=join(root,'board.sqlite');
  let sends=0,passes=0;
  const send:QuestionAnswerDeps['send']=async()=>{sends++;return {state:'blocked',transport:null,receiptId:null,code:'NATIVE_DIRECTORY_MISSING'};};
  const discover=async()=>{passes++;};
  const first=fixture(send,{path,auto:false,discover}),q=first.ask(),answer=input(q);
  try{
    first.attention.answer(q.id,answer);await first.delivery.deliver(q.id);
    assert.equal(first.delivery.decorate(first.attention.get(q.id)).answer?.delivery?.state,'blocked');
    assert.ok(first.delivery.read(q.id)?.discoveryRetryAt);assert.equal(sends,2);assert.equal(passes,1);
  }finally{await first.close();}
  const next=fixture(send,{path,auto:false,discover});
  try{
    next.delivery.start();await next.delivery.deliver(q.id);
    assert.equal(sends,2);assert.equal(passes,1);assert.equal(next.delivery.read(q.id)?.state,'blocked');
    next.delivery.retry(q.id,answer.requestId);await next.delivery.deliver(q.id);
    assert.equal(sends,3,'an explicit human retry remains possible');assert.equal(passes,1);
  }finally{await next.close();rmSync(root,{recursive:true,force:true});}
});

test('a legacy blocked row gets one discovery recovery after restart, without renewing the human action',async()=>{
  const root=mkdtempSync(join(tmpdir(),'answer-legacy-discovery-')),path=join(root,'board.sqlite');
  const first=fixture(async()=>({state:'blocked',transport:null,receiptId:null,code:'NATIVE_HISTORY_UNAVAILABLE'}),{path,auto:false});
  const q=first.ask(),answer=input(q);let savedAt:string;
  try{first.attention.answer(q.id,answer);savedAt=first.attention.get(q.id).answer!.savedAt;await first.delivery.deliver(q.id);}
  finally{await first.close();}
  let passes=0,sends=0;
  const next=fixture(async(_target,_text,id,humanAt)=>{
    sends++;assert.equal(passes,1);assert.equal(id,answer.requestId);assert.equal(humanAt,savedAt);return accepted;
  },{path,auto:false,discover:async()=>{passes++;}});
  try{
    next.delivery.start();await next.delivery.deliver(q.id);
    assert.equal(sends,1);assert.equal(next.delivery.read(q.id)?.state,'queued');assert.ok(next.delivery.read(q.id)?.discoveryRetryAt);
  }finally{await next.close();rmSync(root,{recursive:true,force:true});}
});

test('shutdown during discovery leaves a pending recovery that sends only once after restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'answer-pending-discovery-')),path=join(root,'board.sqlite');
  let release!:()=>void,entered!:()=>void,sends=0;
  const gate=new Promise<void>(done=>release=done),started=new Promise<void>(done=>entered=done);
  const first=fixture(async()=>{sends++;return {state:'blocked',transport:null,receiptId:null,code:'NATIVE_DIRECTORY_MISSING'};},
    {path,auto:false,discover:async()=>{entered();await gate;}});
  const q=first.ask();first.attention.answer(q.id,input(q));const pending=first.delivery.deliver(q.id);await started;
  const stop=first.delivery.shutdown();release();await Promise.all([stop,pending]);
  assert.equal(first.delivery.read(q.id)?.state,'pending');await first.close();
  const next=fixture(async()=>{sends++;return accepted;},{path,auto:false,discover:async()=>{}});
  try{next.delivery.start();await next.delivery.deliver(q.id);assert.equal(sends,2);assert.ok(next.delivery.read(q.id)?.discoveryRetryAt);}
  finally{await next.close();rmSync(root,{recursive:true,force:true});}
});

test('Desktop holds, ownership refusals and uncertain sends never trigger discovery recovery',async()=>{
  for(const code of ['ANSWER_OPEN_IN_DESKTOP','NATIVE_HELD_IN_CLAUDE','NATIVE_OWNER_UNVERIFIED','NATIVE_MANAGED_ELSEWHERE','ANSWER_SEND_UNCONFIRMED']){
    let sends=0;
    const f=fixture(async()=>{sends++;return {state:code==='ANSWER_SEND_UNCONFIRMED'?'uncertain':'blocked',transport:null,receiptId:null,code};},
      {auto:false,discover:async()=>assert.fail('This is not a transient discovery failure.')});
    try{const q=f.ask();f.attention.answer(q.id,input(q));await f.delivery.deliver(q.id);f.delivery.start();await f.delivery.deliver(q.id);assert.equal(sends,1);}
    finally{await f.close();}
  }
});

test('failed discovery consumes recovery without sending or starting an automatic retry loop',async()=>{
  let sends=0,passes=0;
  const f=fixture(async()=>{sends++;return {state:'blocked',transport:null,receiptId:null,code:'NATIVE_DIRECTORY_MISSING'};},
    {auto:false,discover:async()=>{passes++;throw Error('Synthetic metadata read failure.');}});
  try{
    const q=f.ask();f.attention.answer(q.id,input(q));await f.delivery.deliver(q.id);
    assert.equal(sends,1);assert.equal(passes,1);assert.equal(f.delivery.read(q.id)?.state,'blocked');
    assert.ok(f.delivery.read(q.id)?.discoveryRetryAt);
    f.delivery.start();await f.delivery.deliver(q.id);assert.equal(sends,1);assert.equal(passes,1);
  }finally{await f.close();}
});

test('save commits before immediate delivery to the exact author; duplicate answer requests send once',async()=>{
  let count=0;let release!:()=>void;const waiting=new Promise<void>(r=>release=r);
  const f=fixture(async(target,text,requestId)=>{
    count++;const saved=f.attention.get(q.id);
    assert.equal(saved.answer?.text,'Keep this exact answer.');
    assert.equal(target,f.caller.sessionId);assert.equal(requestId,answer.requestId);
    assert.match(text,/Keep this exact answer\./);assert.ok(text.includes(q.id));
    await waiting;return accepted;
  });
  const q=f.ask(),answer=input(q);
  try{
    f.attention.answer(q.id,answer);const running=f.delivery.deliver(q.id);
    f.attention.answer(q.id,answer);assert.equal(f.delivery.deliver(q.id),running);
    await new Promise(r=>setImmediate(r));assert.equal(count,1);
    assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery?.state,'sending');
    release();await running;
    const delivered=f.delivery.decorate(f.attention.get(q.id));
    assert.equal(delivered.answer?.delivery?.state,'queued');assert.equal(delivered.answer?.collected,null);
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);assert.equal(count,1);
  }finally{release();await f.close();}
});

test('the send carries the time of his act; his retry renews it; a restart does not',async()=>{
  const seen:string[]=[];
  const f=fixture(async(_target,_text,_id,humanAt)=>{seen.push(humanAt);return seen.length===1?{state:'blocked' as const,transport:null,receiptId:null,code:'NATIVE_QUEUE_FULL'}:accepted;},{auto:false});
  const q=f.ask(),answer=input(q);
  try{
    f.attention.answer(q.id,answer);
    await f.delivery.deliver(q.id);
    assert.equal(seen[0],f.attention.get(q.id).answer!.savedAt,'his answer is his act');
    await new Promise(done=>setTimeout(done,5));
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);
    assert.ok(Date.parse(seen[1])>Date.parse(seen[0]),'his click on Send again is a new act');
  }finally{await f.close();}
});

test('an answer that waits in its chat says what holds it; one that started does not',async()=>{
  let hold:string|null='NATIVE_BUSY';
  const db=new BoardStore(':memory:');let delivery:QuestionAnswers;
  db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT,payload TEXT)');
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,collectedInTransaction:()=>undefined});
  delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,send:async(_t,_x,id)=>({state:'queued',transport:'native-chat',receiptId:id,code:null}),waitingCode:()=>hold});
  const id=randomUUID(),q=attention.ask({sessionId:`claude:${id}`,parent:id,toolUseId:'synthetic-question',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Which one?'});
  try{
    attention.answer(q.id,input(q));await delivery.deliver(q.id);
    const shown=delivery.decorate(attention.get(q.id)).answer!.delivery!;
    assert.equal(shown.state,'queued');assert.equal(shown.code,'NATIVE_BUSY');
    hold=null;
    assert.equal(delivery.decorate(attention.get(q.id)).answer!.delivery!.code,null,'nothing holds it any more');
    // Claude Desktop holds it after his minute: said as not delivered (open-session delivery, 2 November 2026).
    hold='NATIVE_HELD_IN_CLAUDE';
    const held=delivery.decorate(attention.get(q.id)).answer!.delivery!;
    assert.equal(held.state,'blocked');assert.equal(held.code,'ANSWER_OPEN_IN_DESKTOP');
  }finally{await delivery.shutdown();db.close();}
});

test('answer and dispatch intent roll back together; stale input never sends',async()=>{
  let count=0;const f=fixture(async()=>{count++;return accepted;});
  try{
    const broken=new AttentionStore(f.db.db,{savedInTransaction:r=>{f.delivery.enqueueInTransaction(r);throw Error('synthetic queue failure');},committed:()=>assert.fail('commit did not happen'),collectedInTransaction:()=>{}});
    const q=f.ask();assert.throws(()=>broken.answer(q.id,input(q)),/synthetic queue failure/);
    assert.equal(f.attention.get(q.id).answer,null);assert.equal(f.db.db.prepare('SELECT count(*) n FROM question_answer_deliveries').get()!.n,0);
    assert.throws(()=>f.attention.answer(q.id,{...input(q),revision:99}),/STALE_QUESTION/);
    await new Promise(r=>setImmediate(r));assert.equal(count,0);
  }finally{await f.close();}
});

test('an unknown send outcome preserves the answer and cannot be replayed',async()=>{
  let count=0;const f=fixture(async()=>{count++;throw Error('connection lost');});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery?.state,'uncertain');
    f.delivery.retry(q.id,answer.requestId);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);assert.equal(count,1);
    assert.equal(f.attention.get(q.id).answer?.rendered,answer.text);
  }finally{await f.close();}
});

test('a confirmed blocked send retries only the saved answer, with the same identity',async()=>{
  const calls:string[]=[];const f=fixture(async(target,text,id)=>{calls.push(JSON.stringify([target,text,id]));return calls.length===1?{state:'blocked',transport:null,receiptId:null,code:'UNAVAILABLE'}:accepted;});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    assert.throws(()=>f.delivery.retry(q.id,randomUUID()),/ANSWER_NOT_FOUND/);
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);
    assert.equal(calls.length,2);assert.equal(calls[0],calls[1]);assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery?.state,'queued');
  }finally{await f.close();}
});

test('managed roles keep their own wakeup path and a collected tool answer avoids another send',async()=>{
  for(const managed of [true,false]){
    let count=0;const f=fixture(async()=>{count++;return accepted;},{auto:false,managed});
    try{
      const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);f.attention.collect(q.id,f.caller,answer.requestId);
      await f.delivery.deliver(q.id);assert.equal(count,0);
      assert.equal(Boolean(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery),!managed);
    }finally{await f.close();}
  }
});

test('restart sends only pending dispatches, never historical answers or interrupted sends',async()=>{
  const root=mkdtempSync(join(tmpdir(),'question-answer-restart-')),path=join(root,'board.sqlite');
  let count=0;const first=fixture(async()=>accepted,{auto:false,path});
  const pending=first.ask(),interrupted=first.ask();
  first.attention.answer(pending.id,input(pending));first.attention.answer(interrupted.id,input(interrupted));
  first.db.db.prepare("UPDATE question_answer_deliveries SET payload=json_set(payload,'$.state','sending'),owner_pid=2147483647 WHERE question_id=?").run(interrupted.id);
  const legacy=new AttentionStore(first.db.db),old=first.ask();legacy.answer(old.id,input(old));
  await first.close();
  const recovered=fixture(async()=>{count++;return accepted;},{auto:false,path});
  try{
    recovered.delivery.start();await recovered.delivery.deliver(pending.id);
    assert.equal(count,1);assert.equal(recovered.delivery.decorate(recovered.attention.get(interrupted.id)).answer?.delivery?.state,'uncertain');
    assert.equal(recovered.delivery.decorate(recovered.attention.get(old.id)).answer?.delivery,undefined);
  }finally{await recovered.close();rmSync(root,{recursive:true,force:true});}
});

test('Codex sends through the native queue without resuming a writer or changing model permissions',async()=>{
  const id=randomUUID(),requestId=randomUUID(),calls:{method:string;params:any}[]=[];
  const result=await queueCodexAnswer('/synthetic',`codex:${id}`,'Exact answer',requestId,()=>({
    initialize:async()=>{},close:async()=>{throw Error('close after receipt');},
    request:async(method,params)=>{calls.push({method,params});return {queuedSubmission:{id:'queued-id',clientUserMessageId:requestId}};},
  }));
  assert.equal(result.state,'queued');assert.equal(result.receiptId,'queued-id');
  assert.deepEqual(calls,[{method:'thread/read',params:{threadId:id}},
    {method:'thread/queue/add',params:{threadId:id,clientUserMessageId:requestId,input:[{type:'text',text:'Exact answer',text_elements:[]}]}}]);
});

test('Codex distinguishes native refusal from ambiguous acceptance and rejects child aliases',async()=>{
  for(const code of ['NATIVE_RPC_REFUSED','NATIVE_RPC_TIMEOUT']){
    const result=await queueCodexAnswer('/synthetic',`codex:${randomUUID()}`,'Answer',randomUUID(),()=>({initialize:async()=>{},close:async()=>{},request:async()=>{throw new NativeRpcError(code);}}));
    assert.equal(result.state,code==='NATIVE_RPC_REFUSED'?'blocked':'uncertain');
  }
  // A refusal that names a missing thread means the conversation is gone; any other refusal stays "unavailable".
  for(const [message,code] of [['thread not found: 019a…','ANSWER_QUEUE_THREAD_GONE'],['Thread does not exist','ANSWER_QUEUE_THREAD_GONE'],['rate limited','ANSWER_QUEUE_UNAVAILABLE']] as const){
    const result=await queueCodexAnswer('/synthetic',`codex:${randomUUID()}`,'Answer',randomUUID(),()=>({initialize:async()=>{},close:async()=>{},request:async()=>{throw new NativeRpcError('NATIVE_RPC_REFUSED',message);}}));
    assert.equal(result.state,'blocked'); assert.equal(result.code,code,message);
  }
  const wrong=await queueCodexAnswer('/synthetic','claude:parent:agent:child','Answer',randomUUID(),()=>{throw Error('must not open');});
  assert.equal(wrong.state,'blocked');
  const mismatch=await queueCodexAnswer('/synthetic',`codex:${randomUUID()}`,'Answer',randomUUID(),()=>({initialize:async()=>{},close:async()=>{},request:async()=>({queuedSubmission:{id:'other',clientUserMessageId:randomUUID()}})}));
  assert.equal(mismatch.state,'uncertain');
});

test('HTTP save returns dispatch state and preserves origin checks and answer idempotency',async()=>{
  const root=mkdtempSync(join(tmpdir(),'question-answer-api-')),db=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db),api=createApi(service);
  const caller={sessionId:`codex:${randomUUID()}`,parent:'synthetic',toolUseId:'test',attribution:'confirmed-transcript' as const};
  try{
    const q=service.attention.ask(caller,{requestId:randomUUID(),question:'Synthetic HTTP answer?'}),answer=input(q),url=`http://127.0.0.1:47831/api/requests/${encodeURIComponent(q.id)}`;
    const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
    const post=()=>api.request(url+'/answer',{method:'POST',headers,body:JSON.stringify(answer)});
    // The reply never waits for the wake: the outbox row exists when it leaves, and delivery starts after.
    const notify=service.questionAnswers.notify.bind(service.questionAnswers);let woken=0;
    service.questionAnswers.notify=request=>{woken++;notify(request);};
    const saved=await post();assert.equal(saved.status,200);assert.ok((await saved.json()).answer.delivery);
    assert.equal(woken,0);
    await new Promise(resolve=>setTimeout(resolve,100));assert.equal(woken,1);
    await service.questionAnswers.deliver(q.id);assert.equal((await post()).status,200);
    const latest=await (await api.request(url)).json();assert.equal(latest.answer.delivery.state,'blocked');assert.equal(latest.answer.delivery.code,'ANSWER_DEMO');assert.equal(latest.answer.text,answer.text);
    const listed=await (await api.request('http://127.0.0.1:47831/api/requests')).json();assert.equal(listed.requests.find((r:any)=>r.id===q.id).answer.delivery.requestId,answer.requestId);
    const foreign=await api.request(url+'/deliver',{method:'POST',headers:{...headers,Origin:'https://foreign.example'},body:JSON.stringify({requestId:answer.requestId})});assert.equal(foreign.status,403);
  }finally{
    await service.questionAnswers.shutdown();
    await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);
    db.close();rmSync(root,{recursive:true,force:true});
  }
});

test('native-chat completion or failure updates delivery without fabricating collection or allowing replay',async()=>{
  let sends=0;const f=fixture(async()=>{sends++;return {...accepted,transport:'native-chat'};});
  try{
    f.db.db.exec('CREATE TABLE native_chat_turns(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    f.db.db.prepare('INSERT INTO native_chat_turns VALUES(?,?)').run(answer.requestId,JSON.stringify({status:'failed',error:'NATIVE_HISTORY_CHANGED'}));
    assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.delivery?.state,'uncertain');
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);assert.equal(sends,1);
    f.db.db.prepare('UPDATE native_chat_turns SET payload=?').run(JSON.stringify({status:'completed',finishedAt:new Date().toISOString()}));
    const completed=f.delivery.decorate(f.attention.get(q.id));assert.equal(completed.answer?.delivery?.state,'delivered');assert.equal(completed.answer?.collected,null);
  }finally{await f.close();}
});

test('a queued answer the agent collects, or a card that closes, never stays "queued" with no copy in a queue',async()=>{
  // 6 November 2026: an answer collected from the mailbox left its chat queue, and its card said "queued" for good.
  const db=new BoardStore(':memory:');let delivery:QuestionAnswers;const withdrawn:string[]=[];
  db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT,payload TEXT)');
  const settle=(r:InputRequest,collected:boolean)=>{withdrawn.push(r.id);delivery.settleWithdrawn(r.id,collected);};
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,
    collectedInTransaction:r=>settle(r,true),closedInTransaction:r=>settle(r,false)});
  delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,send:async(_t,_x,id)=>({state:'queued',transport:'native-chat',receiptId:id,code:null}),waitingCode:()=>null});
  const id=randomUUID(),caller={sessionId:`claude:${id}`,parent:id,toolUseId:'synthetic-question',attribution:'confirmed-transcript' as const};
  try{
    const q=attention.ask(caller,{requestId:randomUUID(),question:'Which one?'}),answer=input(q);
    attention.answer(q.id,answer);await delivery.deliver(q.id);
    assert.equal(delivery.decorate(attention.get(q.id)).answer!.delivery!.state,'queued');
    attention.collect(q.id,caller,answer.requestId);
    const shown=delivery.decorate(attention.get(q.id)).answer!.delivery!;
    assert.equal(shown.state,'delivered');assert.equal(shown.code,'ANSWER_ALREADY_COLLECTED');
    // A send whose turn already started keeps the turn's state.
    const started=attention.ask(caller,{requestId:randomUUID(),question:'Which other one?'}),second=input(started);
    attention.answer(started.id,second);await delivery.deliver(started.id);
    db.db.prepare('INSERT INTO native_chat_turns(request_id,payload) VALUES(?,?)').run(second.requestId,JSON.stringify({status:'running'}));
    attention.collect(started.id,caller,second.requestId);
    assert.equal(delivery.read(started.id)!.state,'queued');
    assert.deepEqual(withdrawn,[q.id,started.id]);
  }finally{await delivery.shutdown();db.close();}
});
