import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { AttentionStore, type Caller } from '../server/attention';
import { PersonalAgentRuntime, type PersonalAgentDriver } from '../server/personal-agent-runtime';
import { PersonalAgentAnswers } from '../server/personal-agent-answers';
import type { InputRequest, QuestionDocument } from '../shared/attention';

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
async function until(check:()=>boolean){for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.ok(check());}
const answer=(question:InputRequest)=>({requestId:randomUUID(),revision:question.revision,contentHash:question.contentHash,route:'tool-response' as const,text:'PRIVATE_ANSWER_TEXT'});
const practiceDocument=(ticket=true):QuestionDocument=>({schema:'board.question/1',format:'open',purpose:'practice',title:'Retry behavior',ask:'What survives the synthetic restart?',accepts:{text:true},
  context:[{type:'text',md:'PRIVATE_HINT_TEXT'}],...(ticket?{ticket:{mode:'understand' as const,understand:'predict' as const,subject:'Retry handling',ticket:'example/repo#12',goal:'Explain a restart.',answerUse:'Check the causal explanation.',competence:'core:durability',contract:'PRIVATE_EXPECTED_ANSWER'}}:{})});
const externalCaller=():Caller=>{const id=randomUUID();return {sessionId:'codex:'+id,parent:id,toolUseId:'synthetic-practice',attribution:'confirmed-transcript'};};
function fixture(driver:PersonalAgentDriver=async i=>({nativeId:i.nativeId,text:'Synthetic role reply'}),autoPump=false){
  const root=mkdtempSync(join(tmpdir(),'role-answers-')),path=join(root,'board.sqlite'),db=new BoardStore(path);
  const agents=new PersonalAgentRuntime(db.db,[{role:'coach',directory:root},{role:'tutor',directory:root}],driver,{enabled:true,autoPump});
  const delivery=new PersonalAgentAnswers(db.db,agents);
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:r=>delivery.notify(r),collectedInTransaction:r=>delivery.collectedInTransaction(r)});
  const caller=(role:'coach'|'tutor'):Caller=>{const nativeId=agents.snapshot(role).nativeId;return {sessionId:'claude:'+nativeId,parent:nativeId,toolUseId:'synthetic-tool',attribution:'confirmed-transcript'};};
  return {root,path,db,agents,delivery,attention,caller,ask:(role:'coach'|'tutor')=>attention.ask(caller(role),{requestId:randomUUID(),question:'Synthetic decision?'}),close:async()=>{await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}};
}

test('a saved role answer wakes exactly its native author immediately, without copying the answer into the event',async()=>{
  let calls=0;const entered=deferred(),release=deferred();
  const f=fixture(async input=>{calls++;assert.equal(input.role,'coach');assert.equal(input.events.length,1);assert.equal(input.events[0].type,'decision-answer');
    const other=new BoardStore(f.path);try{const saved=JSON.parse((other.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(input.events[0].payload.questionId as string) as any).payload);assert.equal(saved.answer.text,'PRIVATE_ANSWER_TEXT');}finally{other.close();}
    entered.resolve();await release.promise;return {nativeId:input.nativeId,text:'Wake received, answer not yet collected'};
  },true);
  try{
    const question=f.ask('coach'),input=answer(question);f.attention.answer(question.id,input);await entered.promise;
    f.attention.answer(question.id,input);assert.equal(calls,1);assert.equal(f.agents.snapshot('tutor').events.length,0);
    const [event]=f.agents.snapshot('coach').events;assert.equal(event.key,question.id);assert.deepEqual(event.payload,{questionId:question.id,revision:question.revision});assert.doesNotMatch(JSON.stringify(event),/PRIVATE_ANSWER_TEXT/);
    assert.equal(f.delivery.decorate(f.attention.get(question.id)).answer?.roleDelivery?.state,'running');assert.equal(f.attention.get(question.id).answer?.collected,null);
    release.resolve();await until(()=>f.agents.snapshot('coach').lastRun?.status==='completed');
    assert.equal(f.delivery.decorate(f.attention.get(question.id)).answer?.roleDelivery?.state,'completed');assert.equal(f.attention.get(question.id).answer?.collected,null,'a completed wake does not prove tool retrieval');
  }finally{release.resolve();await f.close();}
});

test('answer and notification roll back together when queue insertion fails',async()=>{
  const f=fixture();try{
    const attention=new AttentionStore(f.db.db,{savedInTransaction:r=>{f.delivery.enqueueInTransaction(r);throw Error('synthetic failure before commit');},committed:()=>assert.fail('must not notify after rollback'),collectedInTransaction:()=>{}});
    const q=attention.ask(f.caller('coach'),{requestId:randomUUID(),question:'Synthetic atomicity check?'}),input=answer(q);
    assert.throws(()=>attention.answer(q.id,input),/synthetic failure/);assert.equal(attention.get(q.id).answer,null);
    assert.equal(f.db.db.prepare('SELECT count(*) n FROM input_answers').get()!.n,0);assert.equal(f.agents.snapshot('coach').events.length,0);
    f.attention.answer(q.id,input);assert.equal(f.agents.snapshot('coach').events.length,1);
  }finally{await f.close();}
});

test('an author already awaiting the answer collects it in the current turn without a redundant wake',async()=>{
  const entered=deferred(),release=deferred();let calls=0;
  const f=fixture(async input=>{calls++;entered.resolve();await release.promise;return {nativeId:input.nativeId,text:'Current turn finished'};},true);
  try{
    f.agents.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic current work'});await entered.promise;
    const q=f.ask('coach'),input=answer(q);f.attention.answer(q.id,input);
    assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.roleDelivery?.state,'queued');assert.equal(calls,1);
    assert.throws(()=>f.attention.collect(q.id,f.caller('tutor'),input.requestId),/QUESTION_OWNER/);
    f.attention.collect(q.id,f.caller('coach'),input.requestId);
    assert.equal(f.delivery.decorate(f.attention.get(q.id)).answer?.roleDelivery?.state,'completed');assert.equal(f.attention.get(q.id).answer?.collected?.evidence,'tool-client');
    release.resolve();await until(()=>f.agents.snapshot('coach').status==='idle');assert.equal(calls,1);assert.equal(f.agents.snapshot('coach').pendingCount,0);
  }finally{release.resolve();await f.close();}
});

test('recovery queues only uncollected open answers from exact main-role identities, once',async()=>{
  const f=fixture();try{
    const legacy=new AttentionStore(f.db.db),pending=legacy.ask(f.caller('tutor'),{requestId:randomUUID(),question:'Pending before upgrade?'});legacy.answer(pending.id,answer(pending));
    const collected=legacy.ask(f.caller('tutor'),{requestId:randomUUID(),question:'Already collected?'}),collectedInput=answer(collected);legacy.answer(collected.id,collectedInput);legacy.collect(collected.id,f.caller('tutor'),collectedInput.requestId);
    const closed=legacy.ask(f.caller('tutor'),{requestId:randomUUID(),question:'Closed?'});legacy.answer(closed.id,answer(closed));legacy.close(closed.id,closed.revision,closed.contentHash);
    const deleted=legacy.ask(f.caller('coach'),{requestId:randomUUID(),question:'Deleted?'});legacy.answer(deleted.id,answer(deleted));legacy.disposition(deleted.id,{revision:deleted.revision,contentHash:deleted.contentHash,action:'delete'});
    for(const sessionId of ['claude:'+randomUUID(),f.caller('coach').sessionId+':agent:child','codex:'+f.caller('coach').parent]){
      const q=legacy.ask({...f.caller('coach'),sessionId},{requestId:randomUUID(),question:'Unrelated identity?'});legacy.answer(q.id,answer(q));
    }
    f.delivery.recover(legacy.list());new PersonalAgentAnswers(f.db.db,f.agents).recover(legacy.list());
    const [event]=f.agents.snapshot('tutor').events;assert.equal(f.agents.snapshot('tutor').events.length,1);assert.equal(event.key,pending.id);assert.equal(f.agents.snapshot('coach').events.length,0);
    assert.equal(f.delivery.decorate(legacy.get(pending.id)).answer?.roleDelivery?.state,'queued');assert.equal(legacy.get(pending.id).answer?.collected,null);
  }finally{await f.close();}
});

test('HTTP answer delivery keeps origin checks, revision checks and a separate tool receipt',async()=>{
  const root=mkdtempSync(join(tmpdir(),'role-answer-api-')),db=new BoardStore(':memory:'),service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db),api=createApi(service);
  const nativeId=service.personalAgents.snapshot('coach').nativeId,caller:Caller={sessionId:'claude:'+nativeId,parent:nativeId,toolUseId:'synthetic',attribution:'confirmed-transcript'};
  const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  try{
    const q=service.attention.ask(caller,{requestId:randomUUID(),question:'API synthetic decision?'}),input=answer(q),path='/api/requests/'+encodeURIComponent(q.id)+'/answer';
    const post=(body:unknown,origin=headers.Origin)=>api.request('http://127.0.0.1:47831'+path,{method:'POST',headers:{...headers,Origin:origin},body:JSON.stringify(body)});
    assert.equal((await post(input,'https://foreign.example')).status,403);assert.equal((await post({...input,revision:99})).status,409);assert.equal(service.personalAgents.snapshot('coach').events.length,0);
    const response=await post(input);assert.equal(response.status,200);const saved=await response.json();assert.equal(saved.answer.roleDelivery.role,'coach');assert.equal(saved.answer.roleDelivery.state,'queued');assert.equal(saved.answer.collected,null);
    assert.equal((await post(input)).status,200);assert.equal(service.personalAgents.snapshot('coach').events.length,1);
    const listed=await (await api.request('/api/requests')).json();assert.equal(listed.requests.find((r:any)=>r.id===q.id).answer.roleDelivery.eventId,saved.answer.roleDelivery.eventId);
    service.attention.collect(q.id,caller,input.requestId);
    const read=await (await api.request('/api/requests/'+encodeURIComponent(q.id))).json();assert.equal(read.answer.collected.evidence,'tool-client');assert.equal(read.answer.roleDelivery.state,'completed');
    const roles=await (await api.request('/api/personal-agents')).json();assert.deepEqual(roles.reader.progress,{batches:0,exported:0,observed:0,delivered:0,pending:0,observations:0,tutorEvents:0,errors:0});
  }finally{await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);db.close();rmSync(root,{recursive:true,force:true});}
});

test('a practice answer from a coding agent queues one metadata-only Tutor event across retries and same-revision answer changes',async()=>{
  const f=fixture();try{
    const q=f.attention.ask(externalCaller(),{requestId:randomUUID(),document:practiceDocument()}),input=answer(q);
    const saved=f.attention.answer(q.id,input);f.attention.answer(q.id,input);
    f.delivery.enqueueInTransaction({...saved,answer:{...saved.answer!,text:'REVISED_PRIVATE_TEXT',rendered:'REVISED_PRIVATE_TEXT'}});
    const events=f.agents.snapshot('tutor').events.filter(e=>e.type==='work-answer');assert.equal(events.length,1);
    assert.equal(events[0].key,`${q.id}:${q.revision}`);
    assert.deepEqual(events[0].payload,{questionId:q.id,revision:q.revision,ticket:'example/repo#12',mode:'understand'});
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_ANSWER_TEXT|PRIVATE_HINT_TEXT|PRIVATE_EXPECTED_ANSWER|REVISED_PRIVATE_TEXT|aidsOpened/);
    assert.equal(f.agents.snapshot('coach').events.length,0);
  }finally{await f.close();}
});

test('#111: a practice card with learning none is never consolidated by the Tutor',async()=>{
  const f=fixture();try{
    const document=practiceDocument();const {competence:_c,...ticket}=document.ticket!;
    const q=f.attention.ask(externalCaller(),{requestId:randomUUID(),document:{...document,learning:'none',ticket}});
    f.attention.answer(q.id,answer(q));
    assert.equal(f.agents.snapshot('tutor').events.length,0);
    assert.equal(f.attention.get(q.id).learning,'low','it lists with low learning');
  }finally{await f.close();}
});

test('the Tutor event key distinguishes answered revisions while answer origins share the same key',async()=>{
  const f=fixture();try{
    const q=f.attention.ask(externalCaller(),{requestId:randomUUID(),document:practiceDocument(false)}),saved=f.attention.answer(q.id,answer(q));
    // Exercise the delivery contract without changing the Board's immutable-answer/revision rules.
    const next:InputRequest={...saved,revision:q.revision+1,answer:{...saved.answer!,revision:q.revision+1}};
    f.delivery.enqueueInTransaction(next);
    f.delivery.enqueueInTransaction({...next,answer:null,chatAnswer:{text:'PRIVATE_CHAT_TEXT',nativeMessageId:'synthetic-chat',at:q.askedAt,linkedAt:q.askedAt,revision:next.revision}});
    const events=f.agents.snapshot('tutor').events.filter(e=>e.type==='work-answer');assert.equal(events.length,2);
    assert.deepEqual(events.map(e=>e.payload),[{questionId:q.id,revision:q.revision},{questionId:q.id,revision:q.revision+1}]);
    assert.notEqual(events[0].id,events[1].id);
  }finally{await f.close();}
});

test('a later answered revision keeps a managed author wakeup and a distinct Tutor event without changing its earlier receipt',async()=>{
  const f=fixture();try{
    const q=f.attention.ask(f.caller('tutor'),{requestId:randomUUID(),document:practiceDocument(false)}),input=answer(q),saved=f.attention.answer(q.id,input);
    const original=f.delivery.decorate(saved).answer!.roleDelivery!;
    f.attention.collect(q.id,f.caller('tutor'),input.requestId);
    const next:InputRequest={...saved,revision:q.revision+1,answer:{...saved.answer!,requestId:randomUUID(),revision:q.revision+1,collected:null}};
    f.delivery.enqueueInTransaction(next);f.delivery.enqueueInTransaction(next);
    const events=f.agents.snapshot('tutor').events;
    assert.equal(events.filter(e=>e.type==='work-answer').length,2);assert.equal(events.filter(e=>e.type==='decision-answer').length,2);
    assert.equal(events.find(e=>e.id===original.eventId)!.state,'completed');
    assert.notEqual(f.delivery.decorate(next).answer!.roleDelivery!.eventId,original.eventId);
    assert.equal(f.delivery.decorate(next).answer!.roleDelivery!.state,'queued');
  }finally{await f.close();}
});

test('a linked chat practice answer commits its Tutor event once and notifies only after the answer is visible',async()=>{
  const f=fixture(),caller=externalCaller();try{
    const q=f.attention.ask(caller,{requestId:randomUUID(),document:practiceDocument(false)}),wake:string[]=[];
    f.agents.notify=role=>{assert.ok(f.attention.get(q.id).chatAnswer);wake.push(role);};
    const message={id:'human-chat',text:'PRIVATE_CHAT_TEXT',at:new Date(Date.parse(q.askedAt)+1000).toISOString()};
    f.attention.linkChatAnswer(q.id,caller,{revision:q.revision,message});
    f.attention.linkChatAnswer(q.id,caller,{revision:q.revision,message});
    const events=f.agents.snapshot('tutor').events;assert.equal(events.length,1);assert.equal(events[0].type,'work-answer');
    assert.deepEqual(events[0].payload,{questionId:q.id,revision:q.revision});assert.deepEqual(wake,['tutor']);
    assert.doesNotMatch(JSON.stringify(events),/PRIVATE_CHAT_TEXT|PRIVATE_HINT_TEXT/);
  }finally{await f.close();}
});

test('card and chat decisions produce no work-answer, while existing asking-role delivery is preserved',async()=>{
  const f=fixture();try{
    const caller=externalCaller(),doc={...practiceDocument(false),purpose:'decision' as const};
    const card=f.attention.ask(caller,{requestId:randomUUID(),document:doc});f.attention.answer(card.id,answer(card));
    const chat=f.attention.ask(caller,{requestId:randomUUID(),document:doc});
    f.attention.linkChatAnswer(chat.id,caller,{revision:chat.revision,message:{id:'decision-chat',text:'A decision.',at:chat.askedAt}});
    assert.equal(f.agents.snapshot('tutor').events.length,0);
    const own=f.ask('tutor');f.attention.answer(own.id,answer(own));
    assert.deepEqual(f.agents.snapshot('tutor').events.map(e=>e.type),['decision-answer']);
    const practice=f.attention.ask(f.caller('coach'),{requestId:randomUUID(),document:practiceDocument(false)}),input=answer(practice);
    f.attention.answer(practice.id,input);
    assert.deepEqual(f.agents.snapshot('coach').events.map(e=>e.type),['decision-answer']);
    const work=f.agents.snapshot('tutor').events.filter(e=>e.type==='work-answer');assert.equal(work.length,1);
    f.attention.collect(practice.id,f.caller('coach'),input.requestId);
    assert.equal(f.delivery.decorate(f.attention.get(practice.id)).answer?.roleDelivery?.state,'completed');
    assert.equal(f.agents.snapshot('tutor').events.find(e=>e.id===work[0].id)!.state,'queued','Author collection does not mark Tutor work complete');
  }finally{await f.close();}
});

test('practice card and chat answers roll back with their Tutor event when the answer transaction fails',async()=>{
  for(const source of ['card','chat']){
    const f=fixture();try{
      const broken=new AttentionStore(f.db.db,{savedInTransaction:r=>{f.delivery.enqueueInTransaction(r);throw Error('after Tutor enqueue');},committed:()=>assert.fail('A rolled-back answer must not wake the Tutor'),collectedInTransaction:()=>{}});
      const caller=externalCaller(),q=broken.ask(caller,{requestId:randomUUID(),document:practiceDocument(false)});
      const save=()=>source==='card'?broken.answer(q.id,answer(q)):broken.linkChatAnswer(q.id,caller,{revision:q.revision,message:{id:'atomic-chat',text:'PRIVATE_CHAT_TEXT',at:q.askedAt}});
      assert.throws(save,/after Tutor enqueue/);
      assert.equal(f.agents.snapshot('tutor').events.length,0);assert.equal(broken.get(q.id).answer,null);assert.equal(broken.get(q.id).chatAnswer,undefined);assert.equal(broken.get(q.id).closed,null);
    }finally{await f.close();}
  }
});

test('work-answer payload validation rejects answer content and invented aid metadata',async()=>{
  const f=fixture();try{
    const event={type:'work-answer' as const,source:'synthetic',key:'practice',payload:{questionId:'input:synthetic',revision:1}};
    for(const field of ['text','hints','expectedAnswer','aidsOpened'])assert.throws(()=>f.agents.enqueue('tutor',{...event,payload:{...event.payload,[field]:'PRIVATE'}}),/work-answer contains only/);
    assert.equal(f.agents.snapshot('tutor').events.length,0);
  }finally{await f.close();}
});
