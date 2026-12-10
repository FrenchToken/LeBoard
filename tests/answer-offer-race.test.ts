import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, appendFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {NativeApps} from '../server/native-apps';
import {NativeChat, historyRevision} from '../server/native-chat';
import {AttentionStore, type Caller} from '../server/attention';
import {QuestionAnswers} from '../server/question-answers';
import {OFFER_TTL_MS} from '../server/in-turn-offers';
import type {AgentSession} from '../shared/contracts';

/*
 * Sol's race (PR 109 review): the hook offers an answer during a turn and its marker lands in the transcript; the turn ends
 * before the next sweep, and the native queue starts the answer's copy. One answer must reach the agent once.
 * The queue now asks QuestionAnswers before it sends a copy: proof withdraws it, an open offer waits, expiry sends it.
 */
async function until(check:()=>boolean, what='condition') {
  for(let i=0;i<300;i++) {if(check())return;await new Promise(done=>setTimeout(done,10));}
  assert.ok(check(),`Timed out: ${what}`);
}

async function fixture(clock:()=>number=Date.now) {
  const home=await mkdtemp(join(tmpdir(),'answer-offer-race-'));
  const nativeId=randomUUID(),id=`claude:${nativeId}`;
  const directory=join(home,'.claude/projects/synthetic');await mkdir(directory,{recursive:true});
  const path=join(directory,`${nativeId}.jsonl`);await writeFile(path,'{}\n');
  const db=new DatabaseSync(':memory:'),session={id,nativeId,provider:'claude',directory:home,title:'Synthetic',spawnedBy:null} as AgentSession;
  let release!:()=>void;const gate=new Promise<void>(done=>{release=done;});
  const messages:string[]=[];
  const runtime={home,dataDir:home,demo:false,port:47919,config:{sessionRoots:[]}};
  let answers!:QuestionAnswers;
  const chat=new NativeChat(db,runtime,new NativeApps(home),{
    reference:async selected=>selected===id?{session,path}:null,
    settings:async()=>({sandbox:'read-only',claudePermission:'default'}),
    owner:async(_p,_n,pids)=>({owner:pids.size?'board':'none',reason:null,pids:[...pids]}),
    openTerminal:async()=>({outcome:'opened',code:'NATIVE_OPENED'}),retained:()=>{},blocked:()=>false,
    arbitrateQueued:(target,requestId)=>answers.arbitrateQueuedCopy(target,requestId),
    waitRetryMs:40,
  },async input=>{
    messages.push(input.text);
    if(messages.length===1) await gate;
    return {status:'completed'};
  });
  const attention=new AttentionStore(db,{
    savedInTransaction:request=>answers.enqueueInTransaction(request),committed:()=>{},
    collectedInTransaction:request=>{
      const delivery=answers.read(request.id)!;
      chat.withdraw(id,delivery.sendId??delivery.requestId);answers.settleWithdrawn(request.id,true);
    },
  });
  answers=new QuestionAnswers(db,attention,{
    home,now:clock,managed:()=>false,
    send:async(target,text,requestId,_humanAt,beforeQueue)=>{
      await chat.acceptAnswer(target,{requestId,text},null,beforeQueue);
      return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};
    },
    waitingCode:(target,requestId)=>chat.waitingCode(target,requestId),
    withdraw:(target,requestId)=>chat.withdraw(target,requestId),
  });
  await chat.activate(id,randomUUID());
  await chat.send(id,{requestId:randomUUID(),text:'Continue synthetic work.',expectedHistoryRevision:await historyRevision(path)});
  await until(()=>messages.length===1,'the first turn runs');
  const caller:Caller={sessionId:id,parent:nativeId,toolUseId:'PostToolUse',attribution:'confirmed-transcript'};
  const q=attention.ask(caller,{requestId:randomUUID(),document:{schema:'board.question/1',format:'open',purpose:'decision',title:'Synthetic decision',ask:'Which setting?',accepts:{text:true}}});
  const saved=attention.answer(q.id,{requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',text:'Use setting 37.'});
  await answers.deliver(q.id);
  const offered=await answers.fresh(caller,path);
  assert.equal(offered.answers.length,1);assert.ok(offered.context.includes(saved.answer!.rendered));
  const rendered=saved.answer!.rendered;
  const copies=()=>[offered.context,...messages].filter(text=>text.includes(rendered)).length;
  const close=async()=>{release();await answers.shutdown();await chat.shutdown();db.close();await rm(home,{recursive:true,force:true});};
  return {home,id,path,chat,answers,attention,q,saved,offered,messages,release,copies,close,rendered};
}

test('proof written before the turn ends: the queued copy is withdrawn, never sent', async()=>{
  const f=await fixture();
  try {
    await appendFile(f.path,JSON.stringify({type:'attachment',attachment:{type:'hook_additional_context',hookEvent:'PostToolUse',content:f.offered.context}})+'\n');
    // The model consumes the hook context and finishes before the next sweep.
    f.release();
    await until(()=>f.answers.read(f.q.id)?.transport==='in-turn','the proof settles the delivery');
    await new Promise(done=>setTimeout(done,150));
    assert.equal(f.chat.knows(f.id,f.saved.answer!.requestId),false,'the queue copy is gone');
    assert.equal(f.messages.length,1,'no second turn carried the answer');
    assert.equal(f.copies(),1,'The hook already delivered this answer; finishing must not deliver it in another turn.');
    assert.equal(f.answers.read(f.q.id)?.code,'ANSWER_DELIVERED_IN_TURN');
  } finally {await f.close();}
});

test('proof written after the turn ends: the copy waits on the open offer, then is withdrawn', async()=>{
  const f=await fixture();
  try {
    f.release();
    await until(()=>f.chat.waitingCode(f.id,f.saved.answer!.requestId)==='ANSWER_OFFER_OPEN','the copy waits on the offer');
    assert.equal(f.messages.length,1);
    await appendFile(f.path,JSON.stringify({type:'attachment',attachment:{type:'hook_additional_context',hookEvent:'PostToolUse',content:f.offered.context}})+'\n');
    await until(()=>f.answers.read(f.q.id)?.transport==='in-turn','the next look proves the offer');
    await new Promise(done=>setTimeout(done,150));
    assert.equal(f.chat.knows(f.id,f.saved.answer!.requestId),false);
    assert.equal(f.copies(),1);
  } finally {await f.close();}
});

test('an offer that expires without proof lets the queued copy go once', async()=>{
  let now=Date.now();
  const f=await fixture(()=>now);
  try {
    f.release();
    await until(()=>f.chat.waitingCode(f.id,f.saved.answer!.requestId)==='ANSWER_OFFER_OPEN','the copy waits on the offer');
    now+=OFFER_TTL_MS+1;
    await until(()=>f.messages.length===2,'the copy goes after expiry');
    await new Promise(done=>setTimeout(done,150));
    assert.equal(f.answers.read(f.q.id)?.offer,undefined,'the expired offer is dropped');
    assert.equal(f.copies(),2,'the hook context was never proved, so the copy is the one delivery that counts');
    assert.equal(f.messages.filter(text=>text.includes(f.rendered)).length,1);
  } finally {await f.close();}
});
