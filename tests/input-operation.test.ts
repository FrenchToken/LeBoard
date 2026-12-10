import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AttentionStore, type Caller } from '../server/attention';
import { InputDelivery, VERIFICATION_MS, CALLER_HINT, FLUSH_HINT } from '../server/input-delivery';
import type { ToolIdentity } from '../server/native-inputs';

function fixture(wait=0) {
  const home=mkdtempSync(join(tmpdir(),'input-operation-')),project=join(home,'.claude/projects/synthetic'),native=randomUUID();
  mkdirSync(project,{recursive:true});const path=join(project,`${native}.jsonl`);
  writeFileSync(path,JSON.stringify({type:'user',sessionId:native,message:{content:'Synthetic conversation.'}})+'\n');
  const file=join(home,'board.sqlite');let db=new DatabaseSync(file),store=new AttentionStore(db),time=Date.now(),held=false,applied=0;
  const caller:Caller={sessionId:`claude:${native}`,parent:native,toolUseId:'toolu_synthetic_ask',attribution:'confirmed-transcript'};
  const card=store.ask(caller,{requestId:randomUUID(),question:'Choose a synthetic plan.'});
  const answer=store.answer(card.id,{requestId:randomUUID(),revision:1,contentHash:card.contentHash,route:'tool-response',text:'Use the first synthetic plan.'});
  const options={autoStart:false,proofWaitMs:wait,now:()=>time,held:()=>held,
    applyOperation:async(action:string,input:Record<string,unknown>,who:Caller,ready:()=>void)=>{
      ready();applied++;
      if(action==='mailbox'){
        if(input.settle===undefined)return store.mailbox(who);
        const v=input.settle as any,r=store.settleAnswer(v.questionId,who,v);return {questionId:r.id,outcome:r.answer!.outcome};
      }
      const r=store.assertOwner(String(input.questionId),who);
      return store.close(r.id,r.revision,r.contentHash,'source-cancelled',{closedBy:{sessionId:who.sessionId,label:'Synthetic owner'}});
    }};
  let delivery=new InputDelivery(home,store,options);
  const identity=():ToolIdentity=>({provider:'claude',parentSessionId:native,toolUseId:`toolu_${randomUUID()}`});
  const prove=(who:ToolIdentity,tool:string,input:unknown,child?:string)=>{
    const destination=child?join(project,native,'subagents',`agent-${child}.jsonl`):path;
    if(child)mkdirSync(join(project,native,'subagents'),{recursive:true});
    appendFileSync(destination,JSON.stringify({type:'assistant',sessionId:native,...(child?{agentId:child,isSidechain:true}:{}),timestamp:new Date().toISOString(),message:{content:[{type:'tool_use',id:who.toolUseId,name:`mcp__master_board__${tool}`,input}]}})+'\n');
  };
  return {home,native,card,answer,identity,prove,get store(){return store;},get delivery(){return delivery;},get applied(){return applied;},get db(){return db;},
    advance:(ms:number)=>{time+=ms;},hold:(value:boolean)=>{held=value;},
    restart(){delivery.stop();db.close();db=new DatabaseSync(file);store=new AttentionStore(db);delivery=new InputDelivery(home,store,options);},
    close(){delivery.stop();db.close();rmSync(home,{recursive:true,force:true});}};
}
const settle=(f:ReturnType<typeof fixture>)=>({settle:{questionId:f.card.id,receiptId:f.answer.answer!.requestId,state:'applied'}});

test('the first settle accepts its exact transcript row arriving two seconds into the call',async()=>{
  const f=fixture(3000),who=f.identity(),input=settle(f);
  const timer=setTimeout(()=>f.prove(who,'board_mailbox',input),2000);
  try{
    const result=await f.delivery.submitOperation(who,'mailbox',input,()=>{}) as any;
    assert.equal(result.outcome.state,'applied');assert.equal(f.applied,1);
  }finally{clearTimeout(timer);f.close();}
});

test('a deferred settle survives restart and applies once after its own row appears',async()=>{
  const f=fixture(),who=f.identity(),input=settle(f);
  try{
    const pending=await f.delivery.submitOperation(who,'mailbox',input,()=>{}) as any;
    assert.equal(pending.status,'verifying');assert.equal(pending.attribution,'pending-transcript');
    assert.equal(f.store.get(f.card.id).answer!.outcome,undefined);f.restart();
    f.prove(who,'board_mailbox',input);await f.delivery.verify();await f.delivery.verify();
    assert.equal(f.store.get(f.card.id).answer!.outcome?.state,'applied');assert.equal(f.applied,1);
    const retry=await f.delivery.submitOperation(who,'mailbox',input,()=>{}) as any;
    assert.equal(retry.outcome.state,'applied');assert.equal(f.applied,1);
    await assert.rejects(f.delivery.submitOperation(who,'mailbox',{settle:{...input.settle,state:'not-needed'}},()=>{}),/INPUT_OPERATION_CONFLICT/);
  }finally{f.close();}
});

test('an unconfirmed cancel expires without modifying a card and writes a visible incident',async()=>{
  const f=fixture(),who=f.identity(),input={questionId:f.card.id};
  try{
    assert.equal((await f.delivery.submitOperation(who,'cancel',input,()=>{}) as any).status,'verifying');
    assert.equal(f.store.get(f.card.id).closed,null);f.advance(VERIFICATION_MS);f.restart();await f.delivery.verify();
    assert.equal(f.store.get(f.card.id).closed,null);assert.equal(f.applied,0);
    assert.equal(f.delivery.undelivered()[0].cause,'VERIFICATION_EXPIRED');
    f.prove(who,'board_cancel_question',input);await f.delivery.verify();assert.equal(f.applied,0);
  }finally{f.close();}
});

test('an unknown session is refused at once with the actionable hint',async()=>{
  const f=fixture(5000),who={...f.identity(),parentSessionId:randomUUID()};
  try{
    const started=Date.now();
    await assert.rejects(f.delivery.submitOperation(who,'cancel',{questionId:f.card.id},()=>{}),(error:any)=>error.code==='UNCONFIRMED_CALLER'&&error.status===403&&error.hint===CALLER_HINT);
    await assert.rejects(f.delivery.prove(who,{tools:['board_mailbox']}),(error:any)=>error.status===403&&error.hint===CALLER_HINT);
    assert.ok(Date.now()-started<1000,'no transcript, no wait');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM input_operations').get()!.n,0);
  }finally{f.close();}
});

test('a recent main-thread call never lends its identity to an unproven child operation',async()=>{
  const f=fixture(),prior=f.identity(),who=f.identity(),input={questionId:f.card.id};
  try{
    f.prove(prior,'board_mailbox',{});await f.delivery.prove(prior,{tools:['board_mailbox']});
    assert.equal((await f.delivery.submitOperation(who,'cancel',input,()=>{}) as any).status,'verifying');
    f.prove(who,'board_cancel_question',input,'synthetic-child');await f.delivery.verify();
    assert.equal(f.store.get(f.card.id).closed,null);assert.equal(f.delivery.undelivered().length,1);
    const row=f.db.prepare('SELECT status,code FROM input_operations').get();assert.equal(row!.code,'QUESTION_OWNER');
  }finally{f.close();}
});

test('mismatched call arguments are refused rather than deferred, and held threads wait before applying',async()=>{
  const f=fixture(),who=f.identity(),input={questionId:f.card.id};
  try{
    f.prove(who,'board_cancel_question',{questionId:'input:other'});
    await assert.rejects(f.delivery.submitOperation(who,'cancel',input,()=>{}),/UNCONFIRMED_CALLER/);
    const pending=f.identity();await f.delivery.submitOperation(pending,'cancel',input,()=>{});
    f.prove(pending,'board_cancel_question',input);f.hold(true);await f.delivery.verify();assert.equal(f.applied,0);
    f.hold(false);await f.delivery.verify();assert.equal(f.store.get(f.card.id).closed?.closedBy?.sessionId,`claude:${f.native}`);
  }finally{f.close();}
});

test('a mailbox list waits for its own row, then refuses with the flush hint; no earlier call lends identity',async()=>{
  const f=fixture(600),prior=f.identity();
  try{
    f.prove(prior,'board_mailbox',{});assert.equal((await f.delivery.submitOperation(prior,'mailbox',{},()=>{}) as any).unread.length,1);
    // The same session, a minute later, with a confirmed call: the new call still needs its own row.
    const late=f.identity();
    await assert.rejects(f.delivery.submitOperation(late,'mailbox',{},()=>{}),(error:any)=>error.code==='UNCONFIRMED_CALLER'&&error.status===409&&error.hint===FLUSH_HINT);
    await assert.rejects(f.delivery.prove(late,{tools:['board_mailbox']}),(error:any)=>error.status===409&&error.hint===FLUSH_HINT);
    // A row that reaches the transcript during the wait proves the call.
    const slow=f.identity();setTimeout(()=>f.prove(slow,'board_mailbox',{}),300);
    assert.ok(Array.isArray((await f.delivery.submitOperation(slow,'mailbox',{},()=>{}) as any).unread));assert.equal(f.applied,2,'the first and the slow list, never the refused one');
    const read=f.identity();setTimeout(()=>f.prove(read,'board_mark_delivered',{questionId:f.card.id}),300);
    assert.equal((await f.delivery.prove(read,{tools:['board_mark_delivered']})).sessionId,`claude:${f.native}`);
  }finally{f.close();}
});

test('a confirmed main-thread call never proves a later cancel of the same session',async()=>{
  const f=fixture(200),prior=f.identity(),who=f.identity(),input={questionId:f.card.id};
  try{
    f.prove(prior,'board_cancel_question',input);await f.delivery.prove(prior,{tools:['board_cancel_question']});
    assert.equal((await f.delivery.submitOperation(who,'cancel',input,()=>{}) as any).status,'verifying');
    await f.delivery.verify();assert.equal(f.store.get(f.card.id).closed,null,'staged until its own row');assert.equal(f.applied,0);
    f.prove(who,'board_cancel_question',input);await f.delivery.verify();
    assert.equal(f.store.get(f.card.id).closed?.closedBy?.sessionId,`claude:${f.native}`);
  }finally{f.close();}
});

test('a Codex caller waits for its own rollout row like a Claude caller',async()=>{
  const f=fixture(3000),thread=randomUUID(),sessions=join(f.home,'.codex/sessions'),rollout=join(sessions,`rollout-${thread}.jsonl`);
  try{
    mkdirSync(sessions,{recursive:true});writeFileSync(rollout,JSON.stringify({type:'session_meta',payload:{id:thread}})+'\n');
    const index=new DatabaseSync(join(f.home,'.codex/state_5.sqlite'));
    index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT)');index.prepare('INSERT INTO threads VALUES(?,?)').run(thread,rollout);index.close();
    const who:ToolIdentity={provider:'codex',parentSessionId:thread,toolUseId:`call_${randomUUID().replaceAll('-','')}`};
    setTimeout(()=>appendFileSync(rollout,JSON.stringify({type:'response_item',payload:{type:'function_call',call_id:who.toolUseId,name:'board_mailbox'}})+'\n'),1000);
    const result=await f.delivery.submitOperation(who,'mailbox',{},()=>{}) as any;
    assert.deepEqual(result.unread,[],'a Codex thread owns no card of the Claude fixture');assert.equal(f.applied,1);
  }finally{f.close();}
});
