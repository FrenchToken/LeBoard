import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store';
import {AttentionStore} from '../server/attention';
import {QuestionAnswers,OPEN_IN_DESKTOP,type QuestionAnswerDeps} from '../server/question-answers';
import {findAnswerInChat,boardMarker,type AnswerLookup} from '../server/answer-relay';
import {BoardService} from '../server/service';
import {createApi} from '../server/app';
import type {InputRequest} from '../shared/attention';

/*
 * A Claude chat held by Claude Desktop: the answer is said "Not delivered", a retry looks in the chat first and sends a
 * new native request only when it did not arrive, and a relay by hand is marked delivered once, from the chat's own record.
 * Synthetic data in temp dirs only. Nothing here sends to a real session.
 */
const ANSWER='go for 1';
const input=(q:InputRequest,text=ANSWER)=>({requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response' as const,text});
function fixture(options:{hold?:()=>string|null;reached?:QuestionAnswerDeps['reached']}={}){
  const db=new BoardStore(':memory:');let delivery:QuestionAnswers;
  db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  const sent:{target:string;requestId:string}[]=[],withdrawn:string[]=[];
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,collectedInTransaction:()=>undefined});
  delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,
    send:async(target,_text,requestId)=>{sent.push({target,requestId});return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};},
    waitingCode:()=>options.hold?.()??null,withdraw:(_t,id)=>{withdrawn.push(id);},reached:options.reached});
  const native=randomUUID(),caller={sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic-question',attribution:'confirmed-transcript' as const};
  const ask=()=>attention.ask(caller,{requestId:randomUUID(),question:'Which do you want? (1) fix, (2) abort.'});
  const turn=(requestId:string,payload:object)=>db.db.prepare('INSERT OR REPLACE INTO native_chat_turns VALUES(?,?)').run(requestId,JSON.stringify(payload));
  return {db,attention,delivery,caller,ask,sent,withdrawn,turn,close:async()=>{await delivery.shutdown();db.close();}};
}
const shown=(f:ReturnType<typeof fixture>,id:string)=>f.delivery.decorate(f.attention.get(id)).answer!.delivery!;

test('an answer held behind Claude Desktop is shown Not delivered, never a silent queued',async()=>{
  let hold:string|null='NATIVE_TURN_RUNNING';const f=fixture({hold:()=>hold});
  try{
    const q=f.ask();f.attention.answer(q.id,input(q));await f.delivery.deliver(q.id);
    assert.deepEqual([shown(f,q.id).state,shown(f,q.id).code],['queued','NATIVE_TURN_RUNNING'],'a Desktop turn in progress: it still goes when that turn ends');
    hold='NATIVE_HELD_IN_CLAUDE';
    assert.deepEqual([shown(f,q.id).state,shown(f,q.id).code],['blocked',OPEN_IN_DESKTOP]);
  }finally{await f.close();}
});

test('once shown Not delivered, nothing goes by itself: a paste in Desktop then a freed chat sends 0 more',async()=>{
  let hold:string|null='NATIVE_HELD_IN_CLAUDE';const f=fixture({hold:()=>hold});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    assert.equal(shown(f,q.id).code,OPEN_IN_DESKTOP);
    // The card offered Copy answer: the waiting copy left the queue, and the row is blocked for good.
    assert.deepEqual(f.withdrawn,[answer.requestId]);
    const stored=f.delivery.read(q.id)!;assert.deepEqual([stored.state,stored.code],['blocked',OPEN_IN_DESKTOP]);
    hold=null;f.delivery.start();await f.delivery.deliver(q.id);
    assert.equal(f.sent.length,1,'Desktop let go: still no second send without his Retry');
    assert.deepEqual([shown(f,q.id).state,shown(f,q.id).code],['blocked',OPEN_IN_DESKTOP]);
  }finally{await f.close();}
});

test('blocking the row and removing its queued copy commit together, or not at all',async()=>{
  const db=new BoardStore(':memory:');let delivery:QuestionAnswers;let fail=true;
  db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE copies(request_id TEXT PRIMARY KEY)');
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,collectedInTransaction:()=>undefined});
  delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,
    send:async(_t,_x,requestId)=>{db.db.prepare('INSERT INTO copies VALUES(?)').run(requestId);return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};},
    waitingCode:()=>'NATIVE_HELD_IN_CLAUDE',
    // The queue lives in the same database: its removal is part of the same commit. A crash here is a throw.
    withdraw:(_t,requestId)=>{db.db.prepare('DELETE FROM copies WHERE request_id=?').run(requestId);if(fail)throw Error('synthetic crash');}});
  const native=randomUUID(),q=attention.ask({sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Which?'});
  const copies=()=>(db.db.prepare('SELECT count(*) AS n FROM copies').get() as {n:number}).n;
  try{
    const answer=input(q);attention.answer(q.id,answer);await delivery.deliver(q.id);
    const waiting=delivery.decorate(attention.get(q.id)).answer!.delivery!;
    assert.deepEqual([waiting.state,waiting.code],['queued','NATIVE_HELD_IN_CLAUDE'],'no Copy answer while a copy can still go');
    assert.equal(delivery.read(q.id)!.state,'queued');assert.equal(copies(),1,'neither write survived: the copy still waits');
    fail=false;
    assert.equal(delivery.decorate(attention.get(q.id)).answer!.delivery!.code,OPEN_IN_DESKTOP);
    assert.equal(delivery.read(q.id)!.state,'blocked');assert.equal(copies(),0);
    delivery.retry(q.id,answer.requestId);await delivery.deliver(q.id);
    assert.equal(copies(),1,'his Retry still works after that');
  }finally{await delivery.shutdown();db.close();}
});

test('a send resumed after a crash finds a relay that arrived meanwhile and removes its queued copy in the same commit',async()=>{
  const root=mkdtempSync(join(tmpdir(),'resume-relay-')),path=join(root,'board.sqlite');
  const open=(reached:QuestionAnswerDeps['reached'])=>{
    const db=new BoardStore(path);let delivery:QuestionAnswers;
    db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS copies(request_id TEXT PRIMARY KEY)');
    let sends=0;
    const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,collectedInTransaction:()=>undefined});
    delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,reached,
      send:async(_t,_x,requestId)=>{sends++;db.db.prepare('INSERT OR IGNORE INTO copies VALUES(?)').run(requestId);return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};},
      withdraw:(_t,requestId)=>{db.db.prepare('DELETE FROM copies WHERE request_id=?').run(requestId);}});
    return {db,attention,delivery,sends:()=>sends,copies:()=>(db.db.prepare('SELECT count(*) AS n FROM copies').get() as {n:number}).n};
  };
  const first=open(async()=>({found:null}));
  const native=randomUUID(),q=first.attention.ask({sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Which?'});
  const answer=input(q);first.attention.answer(q.id,answer);
  // The send entered the native queue, then the service died before its receipt was saved.
  first.db.db.prepare('INSERT INTO copies VALUES(?)').run(answer.requestId);
  first.db.db.prepare("UPDATE question_answer_deliveries SET payload=json_set(payload,'$.state','sending'),owner_pid=2147483647 WHERE question_id=?").run(q.id);
  await first.delivery.shutdown();first.db.close();
  const second=open(async()=>({found:{via:'peer',at:new Date().toISOString(),receiptId:'peer-after-crash'}}));
  try{
    second.delivery.start();await second.delivery.deliver(q.id);
    const d=second.delivery.decorate(second.attention.get(q.id)).answer!.delivery!;
    assert.deepEqual([d.state,d.receiptId],['delivered','peer-after-crash']);
    assert.equal(second.sends(),0);assert.equal(second.copies(),0,'the copy is gone: Desktop letting go sends nothing');
  }finally{await second.delivery.shutdown();second.db.close();rmSync(root,{recursive:true,force:true});}
});

test('at restart the queued copy of a resumed send leaves its queue before the chat is read; it is queued again only if absent',async()=>{
  for(const relayed of [true,false]){
    const root=mkdtempSync(join(tmpdir(),'resume-park-')),path=join(root,'board.sqlite');
    const make=(reached:QuestionAnswerDeps['reached'])=>{
      const db=new BoardStore(path);let delivery:QuestionAnswers;const sent:string[]=[];
      db.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(request_id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE IF NOT EXISTS copies(request_id TEXT PRIMARY KEY)');
      const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>undefined,collectedInTransaction:()=>undefined});
      delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,reached,
        send:async(_t,_x,requestId)=>{sent.push(requestId);db.db.prepare('INSERT OR IGNORE INTO copies VALUES(?)').run(requestId);return {state:'queued',transport:'native-chat',receiptId:requestId,code:null};},
        withdraw:(_t,requestId)=>{db.db.prepare('DELETE FROM copies WHERE request_id=?').run(requestId);}});
      return {db,attention,delivery,sent,copies:()=>(db.db.prepare('SELECT count(*) AS n FROM copies').get() as {n:number}).n};
    };
    const first=make(undefined);
    const native=randomUUID(),q=first.attention.ask({sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Which?'});
    const answer=input(q);first.attention.answer(q.id,answer);
    first.db.db.prepare('INSERT INTO copies VALUES(?)').run(answer.requestId);
    first.db.db.prepare("UPDATE question_answer_deliveries SET payload=json_set(payload,'$.state','sending'),owner_pid=2147483647 WHERE question_id=?").run(q.id);
    await first.delivery.shutdown();first.db.close();
    let release!:(value:AnswerLookup)=>void;const lookup=new Promise<AnswerLookup>(done=>release=done);
    const second=make(()=>lookup);
    try{
      second.delivery.parkResumed();
      // What the native queue would resume now: nothing for this answer while the chat is being read.
      assert.equal(second.copies(),0);
      second.delivery.start();const running=second.delivery.deliver(q.id);
      await new Promise(done=>setTimeout(done,20));assert.equal(second.copies(),0,'no copy while the lookup runs');
      release(relayed?{found:{via:'peer',at:new Date().toISOString(),receiptId:'relay'}}:{found:null});await running;
      assert.equal(second.delivery.read(q.id)!.state,relayed?'delivered':'queued');
      assert.deepEqual(second.sent,relayed?[]:[answer.requestId],'absent: queued again under the same request');
      assert.equal(second.copies(),relayed?0:1);
    }finally{await second.delivery.shutdown();second.db.close();rmSync(root,{recursive:true,force:true});}
  }
});

test('a Board turn that Desktop took back before any reply is Not delivered; one with a reply stays uncertain',async()=>{
  const f=fixture();
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    f.turn(answer.requestId,{status:'interrupted',error:'NATIVE_EXTERNAL_WRITER',reply:''});
    assert.deepEqual([shown(f,q.id).state,shown(f,q.id).code],['blocked',OPEN_IN_DESKTOP]);
    const r=f.ask(),replied=input(r);f.attention.answer(r.id,replied);await f.delivery.deliver(r.id);
    f.turn(replied.requestId,{status:'interrupted',error:'NATIVE_EXTERNAL_WRITER',reply:'Doing option 1.'});
    assert.equal(shown(f,r.id).state,'uncertain','the agent may have acted: never offered as not delivered');
  }finally{await f.close();}
});

test('retry withdraws the waiting copy, looks in the chat, then sends under one new native request',async()=>{
  const looked:any[]=[];
  const f=fixture({hold:()=>'NATIVE_HELD_IN_CLAUDE',reached:async(_t,input)=>{looked.push(input);return {found:null};}});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    assert.deepEqual(f.sent.map(s=>s.requestId),[answer.requestId]);
    f.delivery.retry(q.id,answer.requestId);
    // A second click while the first retry runs: one send only.
    f.delivery.retry(q.id,answer.requestId);
    await f.delivery.deliver(q.id);
    assert.deepEqual(f.withdrawn,[answer.requestId]);
    assert.equal(f.sent.length,2);assert.notEqual(f.sent[1].requestId,answer.requestId);
    assert.equal(looked.length,1);assert.equal(looked[0].quote,ANSWER);assert.equal(looked[0].questionId,q.id);
    const stored=f.delivery.read(q.id)!;assert.equal(stored.sendId,f.sent[1].requestId);assert.equal(stored.requestId,answer.requestId,'the answer identity never changes');
    assert.equal(f.attention.get(q.id).answer!.rendered,ANSWER);
  }finally{await f.close();}
});

test('retry finds the answer already in the chat and never sends it twice',async()=>{
  const f=fixture({hold:()=>'NATIVE_HELD_IN_CLAUDE',reached:async():Promise<AnswerLookup>=>({found:{via:'peer',at:new Date().toISOString(),receiptId:'row-1'}})});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);
    assert.equal(f.sent.length,1);
    const d=shown(f,q.id);assert.deepEqual([d.state,d.transport,d.code,d.receiptId],['delivered','peer-message','ANSWER_FOUND_IN_CHAT','row-1']);
  }finally{await f.close();}
});

test('a retry that cannot read the chat stays Not delivered instead of guessing',async()=>{
  const f=fixture({hold:()=>'NATIVE_HELD_IN_CLAUDE',reached:async():Promise<AnswerLookup>=>({unknown:'ANSWER_CHAT_UNREADABLE'})});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);
    assert.equal(f.sent.length,1);assert.deepEqual([shown(f,q.id).state,shown(f,q.id).code],['blocked','ANSWER_CHAT_UNREADABLE']);
  }finally{await f.close();}
});

test('a relay marked by hand is delivered once: the waiting copy leaves, and no later send runs',async()=>{
  const f=fixture({hold:()=>'NATIVE_HELD_IN_CLAUDE'});
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    const relay={by:'claude:relayer',at:new Date().toISOString(),quote:ANSWER,via:'peer' as const};
    const marked=f.delivery.markRelayed(q.id,relay,'row-uuid').answer!.delivery!;
    assert.deepEqual([marked.state,marked.transport,marked.code,marked.receiptId],['delivered','peer-message','ANSWER_RELAYED','row-uuid']);
    assert.deepEqual(marked.relay,relay);assert.deepEqual(f.withdrawn,[answer.requestId]);
    f.delivery.markRelayed(q.id,{...relay,by:'claude:other'},'row-2');assert.equal(shown(f,q.id).relay!.by,'claude:relayer','the first proof stays');
    f.delivery.retry(q.id,answer.requestId);await f.delivery.deliver(q.id);assert.equal(f.sent.length,1);
  }finally{await f.close();}
});

test('a relay cannot overwrite a send in progress',async()=>{
  const f=fixture();
  try{
    const q=f.ask(),answer=input(q);f.attention.answer(q.id,answer);await f.delivery.deliver(q.id);
    f.turn(answer.requestId,{status:'running',reply:''});
    assert.throws(()=>f.delivery.markRelayed(q.id,{by:'claude:x',at:new Date().toISOString(),quote:ANSWER,via:'peer'},'r'),/ANSWER_SEND_IN_PROGRESS/);
  }finally{await f.close();}
});

/* The chat's own record, as Claude Code writes it (shapes seen on 2 November 2026, synthetic content). */
function chat(rows:object[]){
  const home=mkdtempSync(join(tmpdir(),'answer-relay-')),native=randomUUID(),dir=join(home,'.claude','projects','-synthetic');
  mkdirSync(dir,{recursive:true});writeFileSync(join(dir,`${native}.jsonl`),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  return {home,target:`claude:${native}`,done:()=>rmSync(home,{recursive:true,force:true})};
}
const QID='input:a7d2c9f1-946b-4e30-b1c4-000000000001',SAVED='2026-11-02T17:16:00.000Z';
const relayText=`<cross-session-message from="uds:/tmp/synthetic.sock" from-name="Board manager">\nOwner answered your card (input:a7d2c9f1): "${ANSWER}".\n</cross-session-message>`;

test('a relay counts from a peer turn or a mid-turn queued command, with the question and his words, after his answer',async()=>{
  const cases:[string,object[],boolean][]=[
    ['peer turn',[{type:'user',isSidechain:false,timestamp:'2026-11-02T17:19:38.000Z',uuid:'u-1',origin:{kind:'peer',body:relayText},message:{role:'user',content:'Another Claude session sent a message:\n'+relayText}}],true],
    ['queued command',[{type:'attachment',isSidechain:false,timestamp:'2026-11-02T17:19:38.000Z',attachment:{type:'queued_command',prompt:relayText,source_uuid:'s-1'}}],true],
    ['queue entry only',[{type:'queue-operation',operation:'enqueue',timestamp:'2026-11-02T17:19:38.000Z',content:relayText}],false],
    ['before his answer',[{type:'user',timestamp:'2026-11-02T17:00:00.000Z',uuid:'u-0',origin:{kind:'peer',body:relayText},message:{content:relayText}}],false],
    ['no question named',[{type:'user',timestamp:'2026-11-02T17:19:38.000Z',uuid:'u-2',origin:{kind:'peer',body:`<cross-session-message>"${ANSWER}"</cross-session-message>`},message:{content:''}}],false],
    ['other words',[{type:'user',timestamp:'2026-11-02T17:19:38.000Z',uuid:'u-3',origin:{kind:'peer',body:relayText.replace(ANSWER,'go for 2')},message:{content:''}}],false],
  ];
  for(const [name,rows,expected] of cases){
    const c=chat(rows);
    try{
      const seen=await findAnswerInChat(c.home,c.target,{questionId:QID,revision:1,quote:ANSWER,after:SAVED});
      assert.ok('found' in seen,name);assert.equal(Boolean(seen.found),expected,name);
      if(seen.found)assert.equal(seen.found.via,'peer',name);
    }finally{c.done();}
  }
});

test('his own paste counts only with his whole answer; a shared first line or a short word does not',async()=>{
  const A="D'accord\n\nGarde la branche A.",B="D'accord\n\nAttends les tests avant la mise en production.";
  const paste=chat([{type:'user',timestamp:'2026-11-02T17:20:00.000Z',uuid:'h-1',origin:{kind:'human'},message:{role:'user',content:A}}]);
  const short=chat([{type:'user',timestamp:'2026-11-02T17:20:00.000Z',uuid:'h-2',message:{role:'user',content:'Option 1 then.'}}]);
  const exact=chat([{type:'user',timestamp:'2026-11-02T17:20:00.000Z',uuid:'h-3',message:{role:'user',content:' 1 '}}]);
  try{
    const seen=await findAnswerInChat(paste.home,paste.target,{questionId:QID,revision:1,quote:"D'accord",whole:A,after:SAVED});
    assert.ok('found' in seen&&seen.found);assert.equal(seen.found!.via,'human');
    assert.deepEqual(await findAnswerInChat(paste.home,paste.target,{questionId:QID,revision:1,quote:"D'accord",whole:B,after:SAVED}),{found:null},'pasting A never delivers B');
    assert.deepEqual(await findAnswerInChat(paste.home,paste.target,{questionId:QID,revision:1,quote:A,after:SAVED}),{found:null},'without his whole answer a paste never counts');
    assert.deepEqual(await findAnswerInChat(short.home,short.target,{questionId:QID,revision:1,quote:'1',whole:'1',after:SAVED}),{found:null});
    const whole=await findAnswerInChat(exact.home,exact.target,{questionId:QID,revision:1,quote:'1',whole:'1',after:SAVED});
    assert.ok('found' in whole&&whole.found?.via==='human','his whole message is his whole answer');
  }finally{paste.done();short.done();exact.done();}
});

test('the Board\'s own message counts only as a real user turn, never as a queue entry Desktop dropped',async()=>{
  const envelope=`<task-notification>\n\n${boardMarker(QID,1)}\n\nOwner's answer:\n${ANSWER}\n</task-notification>`;
  const queued=chat([{type:'queue-operation',operation:'enqueue',timestamp:'2026-11-02T17:17:14.874Z',content:envelope},{type:'user',timestamp:'2026-11-02T17:17:14.961Z',uuid:'i-1',message:{content:[{type:'text',text:'[Request interrupted by user]'}]}}]);
  const ran=chat([{type:'user',timestamp:'2026-11-02T17:17:14.900Z',uuid:'b-1',message:{role:'user',content:envelope}}]);
  try{
    assert.deepEqual(await findAnswerInChat(queued.home,queued.target,{questionId:QID,revision:1,quote:ANSWER,after:SAVED}),{found:null});
    const seen=await findAnswerInChat(ran.home,ran.target,{questionId:QID,revision:1,quote:ANSWER,after:SAVED});
    assert.ok('found' in seen&&seen.found);assert.equal(seen.found!.via,'board');
    assert.deepEqual(await findAnswerInChat(ran.home,ran.target,{questionId:QID,revision:2,quote:ANSWER,after:SAVED}),{found:null},'another revision is another answer');
    assert.ok('unknown' in await findAnswerInChat(ran.home,`claude:${randomUUID()}`,{questionId:QID,revision:1,quote:ANSWER,after:SAVED}));
  }finally{queued.done();ran.done();}
});

test('board_mark_delivered: a confirmed agent marks a proven relay; a missing relay or wrong words are refused',async()=>{
  const root=mkdtempSync(join(tmpdir(),'mark-delivered-')),db=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47999,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db);
  const native=randomUUID(),asker={sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
  const relayer={sessionId:`claude:${randomUUID()}`,parent:'relayer',toolUseId:'synthetic-relay',attribution:'confirmed-transcript' as const};
  const dir=join(root,'.claude','projects','-synthetic');mkdirSync(dir,{recursive:true});
  const file=join(dir,`${native}.jsonl`);writeFileSync(file,'');
  try{
    const q=service.attention.ask(asker,{requestId:randomUUID(),question:'Which do you want?'}),answer=input(q);
    service.attention.answer(q.id,answer);await service.questionAnswers.deliver(q.id);
    assert.equal(service.decorateAnswer(service.attention.get(q.id)).answer!.delivery!.state,'blocked','demo: no native send');
    await assert.rejects(service.markAnswerDelivered(relayer,q.id,{revision:q.revision,quote:ANSWER}),/ANSWER_RELAY_NOT_FOUND/);
    await assert.rejects(service.markAnswerDelivered(relayer,q.id,{revision:q.revision,quote:'go'}),/ANSWER_QUOTE_MISMATCH/);
    await assert.rejects(service.markAnswerDelivered(relayer,q.id,{revision:q.revision+1,quote:ANSWER}),/STALE_QUESTION/);
    const short=/([a-f0-9]{8})-/.exec(q.id)![1],body=`<cross-session-message from="uds:/tmp/synthetic.sock">Owner answered your card (${q.id.split(':')[0]}:${short}): "${ANSWER}".</cross-session-message>`;
    writeFileSync(file,JSON.stringify({type:'user',isSidechain:false,timestamp:new Date(Date.now()+1000).toISOString(),uuid:'relay-row',origin:{kind:'peer',body},message:{content:body}})+'\n');
    const marked=await service.markAnswerDelivered(relayer,q.id,{revision:q.revision,quote:ANSWER});
    const d=marked.answer!.delivery!;
    assert.deepEqual([d.state,d.transport,d.code,d.receiptId,d.relay?.by,d.relay?.quote],['delivered','peer-message','ANSWER_RELAYED','relay-row',relayer.sessionId,ANSWER]);
    assert.equal(marked.answer!.rendered,ANSWER);
    const again=await service.markAnswerDelivered(relayer,q.id,{revision:q.revision,quote:ANSWER});assert.equal(again.answer!.delivery!.receiptId,'relay-row');
    // The card still waits for the asker's read: a relay is not a read receipt.
    assert.equal(marked.answer!.collected,null);
  }finally{
    await service.questionAnswers.shutdown();
    await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);
    db.close();rmSync(root,{recursive:true,force:true});
  }
});

test('a paste that could answer two cards of the same chat is refused as ambiguous',async()=>{
  const root=mkdtempSync(join(tmpdir(),'paste-ambiguous-')),db=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47999,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db);
  const native=randomUUID(),asker={sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
  const relayer={sessionId:`claude:${randomUUID()}`,parent:'relayer',toolUseId:'synthetic-relay',attribution:'confirmed-transcript' as const};
  const dir=join(root,'.claude','projects','-synthetic');mkdirSync(dir,{recursive:true});
  try{
    const one=service.attention.ask(asker,{requestId:randomUUID(),question:'First?'}),two=service.attention.ask(asker,{requestId:randomUUID(),question:'Second?'});
    service.attention.answer(one.id,input(one));service.attention.answer(two.id,input(two));
    writeFileSync(join(dir,`${native}.jsonl`),JSON.stringify({type:'user',timestamp:new Date(Date.now()+1000).toISOString(),uuid:'paste-row',origin:{kind:'human'},message:{content:ANSWER}})+'\n');
    await assert.rejects(service.markAnswerDelivered(relayer,one.id,{revision:one.revision,quote:ANSWER}),/ANSWER_CHAT_AMBIGUOUS/);
    const other=service.attention.ask(asker,{requestId:randomUUID(),question:'Third?'});
    service.attention.answer(other.id,input(other,'Something else entirely'));
    await assert.rejects(service.markAnswerDelivered(relayer,other.id,{revision:other.revision,quote:'Something else entirely'}),/ANSWER_RELAY_NOT_FOUND/);
  }finally{
    await service.questionAnswers.shutdown();
    await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);
    db.close();rmSync(root,{recursive:true,force:true});
  }
});

test('the HTTP retry route retries the same saved answer and refuses another answer identity',async()=>{
  const root=mkdtempSync(join(tmpdir(),'retry-route-')),db=new BoardStore(':memory:');
  const service=new BoardService({home:root,dataDir:root,demo:true,port:47999,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db),api=createApi(service);
  const native=randomUUID(),asker={sessionId:`claude:${native}`,parent:native,toolUseId:'synthetic',attribution:'confirmed-transcript' as const};
  try{
    const q=service.attention.ask(asker,{requestId:randomUUID(),question:'Which?'}),answer=input(q);
    service.attention.answer(q.id,answer);await service.questionAnswers.deliver(q.id);
    const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47999','X-Master-Board-Action':'local'};
    const url=`http://127.0.0.1:47999/api/requests/${encodeURIComponent(q.id)}/deliver`;
    assert.equal((await api.request(url,{method:'POST',headers,body:JSON.stringify({requestId:randomUUID()})})).status,404);
    const ok=await api.request(url,{method:'POST',headers,body:JSON.stringify({requestId:answer.requestId})});assert.equal(ok.status,200);
    assert.equal((await ok.json()).answer.text,ANSWER);
  }finally{
    await service.questionAnswers.shutdown();
    await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown(),service.nativeChat.shutdown()]);
    db.close();rmSync(root,{recursive:true,force:true});
  }
});

test('a compaction summary that retells his answer is never his answer',async()=>{
  const A="D'accord\n\nGarde la branche A.";
  const summary=chat([{type:'user',timestamp:'2026-11-02T17:20:00.000Z',uuid:'s-1',isCompactSummary:true,isVisibleInTranscriptOnly:true,message:{role:'user',content:`Summary: he answered ${A} and ${boardMarker(QID,1)}`}}]);
  try{
    assert.deepEqual(await findAnswerInChat(summary.home,summary.target,{questionId:QID,revision:1,quote:"D'accord",whole:A,after:SAVED}),{found:null});
  }finally{summary.done();}
});


test('batch receipt proof covers the whole frozen packet for every transcript shape', async () => {
  const first = `${boardMarker(QID, 1)}\nFirst exact answer`;
  const second = `Question: input:bbbbbbbb-0000-4000-8000-000000000002 (revision 1)\nSecond exact answer`;
  const comment = 'Saved comment: keep the synthetic setting.';
  const packet = `${first}\n\n${second}\n\n${comment}`;
  for (const shape of ['peer', 'queued', 'board'] as const) for (const text of [first, `${first}\n\n${second}`, packet]) {
    const body = shape === 'board' ? text : `<cross-session-message>${text}</cross-session-message>`;
    const row = { timestamp: '2026-11-02T17:20:00.000Z', uuid: 'synthetic-batch-receipt',
      ...(shape === 'queued' ? { type: 'attachment', attachment: { type: 'queued_command', prompt: body } }
        : { type: 'user', ...(shape === 'peer' ? { origin: { kind: 'peer', body } } : {}), message: { role: 'user', content: body } }) };
    const c = chat([row]);
    try {
      const seen = await findAnswerInChat(c.home, c.target, { questionId: QID, revision: 1, quote: 'First exact answer', whole: packet, requireWhole: true, after: SAVED });
      assert.ok('found' in seen);
      assert.equal(Boolean(seen.found), text === packet, `${shape}: both answers and the comment must be present`);
    } finally { c.done(); }
  }
});
