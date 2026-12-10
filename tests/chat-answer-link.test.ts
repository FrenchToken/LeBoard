import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store';
import {AttentionStore,type Caller} from '../server/attention';
import {findHumanMessage} from '../server/native-inputs';
import {inputHistory} from '../server/input-history';
import {demoSnapshot} from '../server/demo';
import type {QuestionDocument} from '../shared/attention';

const parent='2ad6dc0b-2ab0-45d8-91b5-649bda9c3936';
const caller:Caller={sessionId:`claude:${parent}`,parent,toolUseId:'toolu_retention',attribution:'confirmed-transcript'};
const doc=(title:string):QuestionDocument=>({schema:'board.question/1',format:'open',purpose:'decision',title,ask:title,accepts:{text:true}} as QuestionDocument);
const user=(uuid:string,timestamp:string,content:string,extra={})=>({type:'user',uuid,timestamp,sessionId:parent,message:{role:'user',content},...extra});

async function fixture(rows:any[]){
 const dir=await mkdtemp(join(tmpdir(),'board-chat-link-')),path=join(dir,'conversation.jsonl');
 await writeFile(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
 const ref={session:{...demoSnapshot().sessions[0],id:caller.sessionId,provider:'claude' as const,spawnedBy:undefined},path} as any;
 const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
 return {ref,store,db,cleanup:async()=>{db.close();await rm(dir,{recursive:true,force:true});}};
}

test('a card answered in chat keeps that exact answer once the asking agent links it',async()=>{
 const f=await fixture([]);
 try{
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc('7 or 30 days?')});
  await writeFile(f.ref.path,[
   user('m0','2000-01-01T00:00:00.000Z','7 days, written before the question'),
   user('m1',new Date(Date.parse(q.askedAt)+60_000).toISOString(),'<system-reminder>7 days</system-reminder>'),
   user('m2',new Date(Date.parse(q.askedAt)+120_000).toISOString(),'7 days'),
  ].map(r=>JSON.stringify(r)).join('\n')+'\n');
  const message=await findHumanMessage(f.ref,q.askedAt,{quote:'7 days'});
  assert.equal(message.id,'m2','Injected context and earlier messages never count');
  const linked=f.store.linkChatAnswer(q.id,caller,{revision:q.revision,message});
  assert.equal(linked.chatAnswer?.text,'7 days');assert.equal(linked.closed?.by,'source-resolved');
  assert.equal(f.store.linkChatAnswer(q.id,caller,{revision:q.revision,message}).chatAnswer?.linkedAt,linked.chatAnswer?.linkedAt,'A repeated link changes nothing');
  const h=inputHistory(f.store.list());
  assert.equal(h.counts['answered-in-chat'],1);assert.equal(h.rows.filter(r=>r.answerText==='7 days').length,1,'The Coach finds it exactly once');
 }finally{await f.cleanup();}
});

test('one message answers one card, and only the asking agent can link it',async()=>{
 const f=await fixture([]);
 try{
  const a=f.store.ask(caller,{requestId:randomUUID(),document:doc('Storage choice?')}),b=f.store.ask(caller,{requestId:randomUUID(),document:doc('Retention?')});
  const message={at:new Date(Date.parse(a.askedAt)+1000).toISOString(),text:'Blob',id:'m9'};
  f.store.linkChatAnswer(a.id,caller,{revision:a.revision,message});
  assert.throws(()=>f.store.linkChatAnswer(b.id,caller,{revision:b.revision,message}),/CHAT_MESSAGE_ALREADY_LINKED/);
  assert.throws(()=>f.store.linkChatAnswer(a.id,caller,{revision:a.revision,message:{...message,id:'m10'}}),/ALREADY_ANSWERED/);
  const other={...caller,sessionId:'claude:3ad6dc0b-2ab0-45d8-91b5-649bda9c3936'};
  assert.throws(()=>f.store.linkChatAnswer(b.id,other,{revision:b.revision,message:{...message,id:'m11'}}),/QUESTION_OWNER/);
  assert.throws(()=>f.store.linkChatAnswer(b.id,caller,{revision:b.revision+1,message:{...message,id:'m12'}}),/STALE_QUESTION/);
  assert.throws(()=>f.store.linkChatAnswer(b.id,caller,{revision:b.revision,message:{...message,id:'m13',at:'2000-01-01T00:00:00.000Z'}}),/CHAT_MESSAGE_BEFORE_QUESTION/);
 }finally{await f.cleanup();}
});

test('the board finds only a unique human message, never a sub-agent prompt',async()=>{
 const at='2026-10-29T10:00:00.000Z';
 const f=await fixture([user('a','2026-10-29T10:01:00.000Z','Use Blob'),user('b','2026-10-29T10:02:00.000Z','Use Blob, not Postgres'),
  user('c','2026-10-29T10:03:00.000Z','Parent instruction: use Blob storage',{isSidechain:true,agentId:'x'})]);
 try{
  await assert.rejects(findHumanMessage(f.ref,at,{quote:'Use Blob'}),/CHAT_MESSAGE_AMBIGUOUS/);
  assert.equal((await findHumanMessage(f.ref,at,{quote:'not Postgres'})).id,'b');
  assert.equal((await findHumanMessage(f.ref,at,{nativeMessageId:'a'})).text,'Use Blob');
  await assert.rejects(findHumanMessage(f.ref,at,{quote:'Parent instruction'}),/CHAT_MESSAGE_NOT_FOUND/);
  await assert.rejects(findHumanMessage({...f.ref,session:{...f.ref.session,spawnedBy:{address:'task-only'}}},at,{quote:'not Postgres'}),/CHAT_MESSAGE_CHILD/);
 }finally{await f.cleanup();}
});

test('full path: a Claude agent links a chat answer to its reported STOP-DECISION through its own MCP call',async()=>{
 const home=await mkdtemp(join(tmpdir(),'board-link-home-'));
 try{
  const {mkdir}=await import('node:fs/promises');
  const {confirmCaller,projectNativeInputs}=await import('../server/native-inputs');
  const project=join(home,'.claude/projects/p');await mkdir(project,{recursive:true});
  const path=join(project,`${parent}.jsonl`);
  const rows=[
   {type:'assistant',uuid:'d1',sessionId:parent,timestamp:'2026-10-29T10:00:00.000Z',message:{content:[{type:'text',text:'STOP-DECISION: keep failed uploads 7 or 30 days?'}]}},
   user('h1','2026-10-29T10:02:00.000Z','7 days'),
   {type:'assistant',uuid:'d2',sessionId:parent,timestamp:'2026-10-29T10:03:00.000Z',message:{content:[{type:'tool_use',id:'toolu_link',name:'mcp__master_board__board_link_answer',input:{}}]}},
  ];
  await writeFile(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const ref={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const,spawnedBy:undefined},path} as any;
  const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
  try{
   for(const r of projectNativeInputs(ref,rows.slice(0,1)))store.import(r);
   const card=store.list().find(r=>r.origin==='reported')!;assert.ok(card);
   const linker=await confirmCaller(home,{provider:'claude',parentSessionId:parent,toolUseId:'toolu_link'});
   assert.equal(linker.sessionId,`claude:${parent}`,'The board_link_answer call proves its caller');
   const saved=store.linkChatAnswer(card.id,linker,{revision:card.revision,message:await findHumanMessage(ref,card.askedAt,{quote:'7 days'})});
   assert.equal(saved.chatAnswer?.text,'7 days');assert.equal(saved.chatAnswer?.nativeMessageId,'h1');
  }finally{db.close();}
 }finally{await rm(home,{recursive:true,force:true});}
});

test('a native prompt saved open keeps its exact answer after the result is imported and the database reopened',async()=>{
 const {mkdtemp:tmp}=await import('node:fs/promises');
 const {projectNativeInputs}=await import('../server/native-inputs');
 const dir=await tmp(join(tmpdir(),'board-native-answer-')),file=join(dir,'board.sqlite');
 try{
  const ref={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'} as any;
  const ask={type:'assistant',uuid:'q-row',timestamp:'2026-10-29T10:00:00.000Z',message:{content:[{type:'tool_use',id:'q7',name:'AskUserQuestion',input:{questions:[{question:'7 or 30 days?',options:[{label:'7 days'},{label:'30 days'}]}]}}]}};
  const result={type:'user',timestamp:'2026-10-29T10:01:00.000Z',message:{content:[{type:'tool_result',tool_use_id:'q7',content:'7 days'}]}};
  let db=new BoardStore(file),store=new AttentionStore(db.db);
  const [open]=projectNativeInputs(ref,[ask]);store.import(open);
  assert.equal(store.get(open.id).closed,null);
  for(const r of projectNativeInputs(ref,[result],store.list()))store.import(r);
  db.close();
  db=new BoardStore(file);store=new AttentionStore(db.db);
  const saved=store.get(open.id);db.close();
  assert.equal(saved.closed?.by,'source-resolved');assert.equal(saved.conversationAnswer?.text,'7 days');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a reply to the first wording never answers a revised question',async()=>{
 const f=await fixture([]);
 try{
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc('7 or 30 days?')});
  const reply={at:new Date(Date.parse(q.askedAt)+1).toISOString(),text:'7 days',id:'h-old'};
  await new Promise(r=>setTimeout(r,5));
  const revised=f.store.revise(q.id,caller,q.revision,doc('30 or 90 days?'));
  assert.ok(revised.revisedAt&&Date.parse(revised.revisedAt)>Date.parse(reply.at));
  await writeFile(f.ref.path,JSON.stringify(user('h-old',reply.at,'7 days'))+'\n');
  await assert.rejects(findHumanMessage(f.ref,revised.revisedAt!,{quote:'7 days'}),/CHAT_MESSAGE_NOT_FOUND/);
  assert.throws(()=>f.store.linkChatAnswer(q.id,caller,{revision:revised.revision,message:reply}),/CHAT_MESSAGE_BEFORE_QUESTION/);
  const still=f.store.get(q.id);assert.equal(still.closed,null);assert.equal(still.chatAnswer,undefined);
 }finally{await f.cleanup();}
});

test('closing an inferred card in the Inbox records your decision, invents no answer, and lifts the delivery block',async()=>{
 const {projectNativeInputs}=await import('../server/native-inputs');
 const {requestTicketReferences}=await import('../server/ticket-references');
 const {holdsDelivery}=await import('../server/work-ticket-sync');
 const ref={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'} as any;
 const ticket={...demoSnapshot().tickets[0],id:'github:t751',repository:'example/repo',number:751};
 const db=new BoardStore(':memory:'),store=new AttentionStore(db.db);
 try{
  const rows=[{type:'assistant',uuid:'d1',sessionId:parent,timestamp:'2026-10-29T10:00:00.000Z',message:{content:[{type:'text',text:'STOP-DECISION for example/repo#751: keep the old path?'}]}},
   user('h1','2026-10-29T10:02:00.000Z','Je ne comprends pas')];
  for(const r of projectNativeInputs(ref,rows))store.import(r);
  const card=store.list().find(r=>r.origin==='reported')!;
  assert.equal(card.closed?.by,'source-resolved');
  const blocking=(r:any)=>holdsDelivery(r)&&requestTicketReferences(r,[ticket]).links.length>0;
  assert.equal(blocking(card),true,'An inferred closure still blocks');
  const closed=store.close(card.id,card.revision,card.contentHash,'user');
  assert.equal(closed.closed?.by,'user');assert.equal(closed.answer,null);assert.equal(closed.chatAnswer,undefined);
  assert.equal(blocking(closed),false,'Your close lifts the block');
  assert.equal(store.close(card.id,card.revision,card.contentHash,'source-resolved').closed?.by,'user','A later inferred closure never replaces yours');
 }finally{db.close();}
});

test('Astra round 17: no silent truncation, quotes only over a complete tail, Codex children refused',async()=>{
 const {mainTranscript,projectNativeInputs}=await import('../server/native-inputs');
 const {mkdir}=await import('node:fs/promises');
 const {DatabaseSync}=await import('node:sqlite');
 const long='x'.repeat(30_000)+' final choice';
 const f=await fixture([user('big','2026-10-29T10:01:00.000Z',long)]);
 try{
  await assert.rejects(findHumanMessage(f.ref,'2026-10-29T10:00:00.000Z',{quote:'final choice'}),/CHAT_MESSAGE_TOO_LARGE/,'5: refused, never cut');
  const ref={session:{...demoSnapshot().sessions[0],id:`claude:${parent}`,provider:'claude' as const},path:'/synthetic'} as any;
  const ask={type:'assistant',uuid:'q',timestamp:'2026-10-29T10:00:00.000Z',message:{content:[{type:'tool_use',id:'q9',name:'AskUserQuestion',input:{questions:[{question:'Which?'}]}}]}};
  const answer='y'.repeat(9_000);
  const [closed]=projectNativeInputs(ref,[{type:'user',timestamp:'2026-10-29T10:01:00.000Z',message:{content:[{type:'tool_result',tool_use_id:'q9',content:answer}]}}],[projectNativeInputs(ref,[ask])[0]]);
  assert.equal(closed.conversationAnswer?.text.length,9_000,'5: a native answer is kept whole');
  const pad=JSON.stringify(user('pad','2026-10-29T09:00:00.000Z','p'.repeat(1000)))+'\n';
  await writeFile(f.ref.path,pad.repeat(9000)+[user('s1','2026-10-29T10:01:00.000Z','Use Blob'),user('s2','2026-10-29T10:02:00.000Z','Use Blob')].map(r=>JSON.stringify(r)).join('\n')+'\n');
  await assert.rejects(findHumanMessage(f.ref,'2026-10-29T08:00:00.000Z',{quote:'Use Blob'}),/CHAT_MESSAGE_QUOTE_UNVERIFIABLE/,'6: a tail that starts after the question cannot prove a quote unique');
  const home=await mkdtemp(join(tmpdir(),'board-codex-child-'));
  try{
   const id='01a17dbd-4137-70e1-aaf4-4c9388e912c1',rollout=join(home,'rollout.jsonl');
   await mkdir(join(home,'.codex'),{recursive:true});
   await writeFile(rollout,JSON.stringify({type:'session_meta',payload:{id,source:{subagent:{thread_spawn:{parent_thread_id:'p'}}}}})+'\n');
   const db=new DatabaseSync(join(home,'.codex/state_5.sqlite'));db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT)');db.prepare('INSERT INTO threads VALUES(?,?)').run(id,rollout);db.close();
   assert.equal((await mainTranscript(home,`codex:${id}`))?.child,true,'3: a Codex sub-agent is a child');
  }finally{await rm(home,{recursive:true,force:true});}
 }finally{await f.cleanup();}
});

// #111 check 9: an important question is asked in chat (the agent's question tool) and as a card. Either answer closes both.
const later=(at:string,ms:number)=>new Date(Date.parse(at)+ms).toISOString();
const askTool=(id:string,timestamp:string,question:string)=>({type:'assistant',uuid:`a-${id}`,sessionId:parent,timestamp,message:{content:[{type:'tool_use',id,name:'AskUserQuestion',input:{questions:[{question,header:'Library',options:[{label:'Build it now',description:''},{label:'Wait',description:''}],multiSelect:false}]}}]}});
const toolAnswer=(uuid:string,id:string,timestamp:string,question:string,answer:string)=>({type:'user',uuid,timestamp,sessionId:parent,
 message:{role:'user',content:[{type:'tool_result',tool_use_id:id,content:`User has answered your questions: "${question}"="${answer}". You can now continue with the user's answers in mind.`}]},
 toolUseResult:{questions:[{question,header:'Library',options:[{label:'Build it now',description:''},{label:'Wait',description:''}],multiSelect:false}],answers:{[question]:answer},annotations:{}}});

test('#111 check 9: board_link_answer links an answer given through the chat question tool, and the card shows it',async()=>{
 const f=await fixture([]);
 try{
  const ask='Build the new library now?';
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc(ask)});
  const rows=[askTool('toolu_q',later(q.askedAt,1000),ask),toolAnswer('r1','toolu_q',later(q.askedAt,60_000),ask,'Build it now')];
  await writeFile(f.ref.path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  // A quote of the question text alone never matches: only what he chose or typed.
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{quote:'new library'}),/CHAT_MESSAGE_NOT_FOUND/);
  const message=await findHumanMessage(f.ref,q.askedAt,{quote:'Build it now'});
  assert.equal(message.id,'r1');assert.equal(message.via,'chat-question');
  assert.equal(message.text,`${ask}\n→ Build it now`);
  const linked=f.store.linkChatAnswer(q.id,caller,{revision:q.revision,message});
  assert.equal(linked.chatAnswer?.via,'chat-question');assert.equal(linked.chatAnswer?.text,`${ask}\n→ Build it now`);
  assert.equal(linked.closed?.by,'source-resolved','the card closes with the chat answer');
  // The same tool result by its native id.
  assert.equal((await findHumanMessage(f.ref,q.askedAt,{nativeMessageId:'r1'})).via,'chat-question');
  // An answer before the card never counts; typed text counts like a label.
  const typed=toolAnswer('r2','toolu_t',later(q.askedAt,90_000),'Which name?','Call it Shelf, typed by hand');
  await writeFile(f.ref.path,[...rows,askTool('toolu_t',later(q.askedAt,80_000),'Which name?'),typed].map(r=>JSON.stringify(r)).join('\n')+'\n');
  assert.equal((await findHumanMessage(f.ref,q.askedAt,{quote:'typed by hand'})).id,'r2');
  await assert.rejects(findHumanMessage(f.ref,later(q.askedAt,120_000),{quote:'Build it now'}),/CHAT_MESSAGE_NOT_FOUND/);
  // A sub-agent's tool result is never his answer.
  await writeFile(f.ref.path,[askTool('toolu_s',later(q.askedAt,50_000),ask),{...toolAnswer('r3','toolu_s',later(q.askedAt,60_000),ask,'Wait'),isSidechain:true}].map(r=>JSON.stringify(r)).join('\n')+'\n');
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{quote:'Wait'}),/CHAT_MESSAGE_NOT_FOUND/);
 }finally{await f.cleanup();}
});

test('#111: an answer on the card closes the same agent\'s open chat question with the same text',async()=>{
 const {projectNativeInputs}=await import('../server/native-inputs');
 const f=await fixture([]);
 try{
  const ask='Build the new library now?';
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc(ask)});
  const before=f.store.ask(caller,{requestId:randomUUID(),document:doc('Rename the sidebar section?')});
  for(const r of projectNativeInputs(f.ref,[askTool('toolu_twin',later(q.askedAt,1000),ask),askTool('toolu_other',later(q.askedAt,2000),'Which colour for the badge?')]))f.store.import(r);
  const natives=f.store.list().filter(r=>r.origin==='native');assert.equal(natives.length,2);
  f.store.answer(q.id,{requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',text:'Build it now'});
  const twin=f.store.list().find(r=>r.origin==='native'&&r.text===ask)!,other=f.store.list().find(r=>r.origin==='native'&&r.text!==ask)!;
  assert.equal(twin.closed?.by,'source-resolved');assert.match(twin.closed?.reason??'',new RegExp(q.id));
  assert.equal(other.closed,null,'another question stays open');
  assert.equal(f.store.get(before.id).closed,null);
  // A later read of the same transcript keeps the closure.
  for(const r of projectNativeInputs(f.ref,[askTool('toolu_twin',later(q.askedAt,1000),ask)],f.store.list()))f.store.import(r);
  assert.equal(f.store.list().find(r=>r.origin==='native'&&r.text===ask)!.closed?.by,'source-resolved');
 }finally{await f.cleanup();}
});

// Sol, PR 206 (P1): only the result of a real chat question call in the same transcript is his answer.
test('#111: a look-alike tool result, or a result with no matching call, is never his answer (Claude)',async()=>{
 const f=await fixture([]);
 try{
  const ask='Ship the launch page today?';
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc(ask)});
  const otherTool={type:'assistant',uuid:'a-read',sessionId:parent,timestamp:later(q.askedAt,1000),message:{content:[{type:'tool_use',id:'toolu_read',name:'Read',input:{file_path:'/synthetic/notes.json'}}]}};
  const sidechainAsk={...askTool('toolu_side',later(q.askedAt,1500),ask),isSidechain:true};
  const rows=[otherTool,toolAnswer('look','toolu_read',later(q.askedAt,2000),ask,'Ship it from a file'),
   toolAnswer('orphan','toolu_missing',later(q.askedAt,3000),ask,'Ship it with no call'),
   sidechainAsk,toolAnswer('side','toolu_side',later(q.askedAt,3500),ask,'Ship it from a sub-agent'),
   askTool('toolu_real',later(q.askedAt,4000),ask),toolAnswer('real','toolu_real',later(q.askedAt,5000),ask,'Ship it today')];
  await writeFile(f.ref.path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{quote:'Ship it from a file'}),/CHAT_MESSAGE_NOT_FOUND/,'another tool\'s result');
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{nativeMessageId:'look'}),/CHAT_MESSAGE_NOT_FOUND/);
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{quote:'Ship it with no call'}),/CHAT_MESSAGE_NOT_FOUND/,'no matching call');
  await assert.rejects(findHumanMessage(f.ref,q.askedAt,{quote:'Ship it from a sub-agent'}),/CHAT_MESSAGE_NOT_FOUND/,'a sub-agent call');
  const real=await findHumanMessage(f.ref,q.askedAt,{quote:'Ship it'});
  assert.equal(real.id,'real','only the real call matches, so the quote is unique');assert.equal(real.via,'chat-question');
  assert.equal(q.closed,null);
 }finally{await f.cleanup();}
});

test('#111: Codex: only a request_user_input output with its own call is his answer',async()=>{
 const f=await fixture([]);
 try{
  const q=f.store.ask(caller,{requestId:randomUUID(),document:doc('Ship the launch page today?')});
  const item=(timestamp:string,payload:any)=>({type:'response_item',timestamp,payload});
  const output=(call:string,answer:string)=>({type:'function_call_output',call_id:call,output:JSON.stringify({answers:{launch:{answers:[answer]}}})});
  const rows=[
   item(later(q.askedAt,1000),{type:'function_call',name:'read_document',call_id:'c-read',arguments:'{}'}),
   item(later(q.askedAt,2000),output('c-read','Ship it from a document')),
   item(later(q.askedAt,3000),output('c-missing','Ship it with no call')),
   item(later(q.askedAt,4000),{type:'function_call',name:'request_user_input',call_id:'c-real',arguments:JSON.stringify({questions:[{id:'launch',question:'Ship the launch page today?'}]})}),
   item(later(q.askedAt,5000),output('c-real','Ship it today')),
  ];
  await writeFile(f.ref.path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const ref={...f.ref,session:{...f.ref.session,provider:'codex' as const}};
  await assert.rejects(findHumanMessage(ref,q.askedAt,{quote:'from a document'}),/CHAT_MESSAGE_NOT_FOUND/,'another tool\'s output');
  await assert.rejects(findHumanMessage(ref,q.askedAt,{quote:'with no call'}),/CHAT_MESSAGE_NOT_FOUND/,'no matching call');
  const real=await findHumanMessage(ref,q.askedAt,{quote:'Ship it'});
  assert.equal(real.text,'launch\n→ Ship it today');assert.equal(real.via,'chat-question');
 }finally{await f.cleanup();}
});
