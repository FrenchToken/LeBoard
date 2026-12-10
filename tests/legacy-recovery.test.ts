import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store.ts';
import {AttentionStore} from '../server/attention.ts';
import {QuestionAnswers,answerQuote} from '../server/question-answers.ts';
import {findAnswerInChat} from '../server/answer-relay.ts';
const accepted={state:'queued' as const,transport:'native-chat' as const,receiptId:'synthetic-send',code:null};
function fixture(){
 const db=new BoardStore(':memory:');let delivery:QuestionAnswers;
 const attention=new AttentionStore(db.db,{savedInTransaction:r=>delivery.enqueueInTransaction(r),committed:()=>{},collectedInTransaction:()=>{}});
 delivery=new QuestionAnswers(db.db,attention,{managed:()=>false,send:async()=>({state:'blocked',transport:null,receiptId:null,code:'NATIVE_DIRECTORY_MISSING'})});
 const id=randomUUID();const q=attention.ask({sessionId:'claude:'+id,parent:id,toolUseId:'synthetic-review',attribution:'confirmed-transcript'},{requestId:randomUUID(),question:'Keep the synthetic setting?'});
 attention.answer(q.id,{requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',text:'Keep the synthetic setting.'});
 return {db,attention,q,id,delivery};
}
test('legacy recovery reads a real existing human paste and must not send it again',async()=>{
 const f=fixture(),home=await mkdtemp(join(tmpdir(),'board119-review-home-'));let recovery:QuestionAnswers|undefined;
 try{
  await f.delivery.deliver(f.q.id);assert.equal(f.delivery.read(f.q.id)?.state,'blocked');await f.delivery.shutdown();
  const project=join(home,'.claude/projects/synthetic');await mkdir(project,{recursive:true});
  const answer=f.attention.get(f.q.id).answer!;
  await writeFile(join(project,f.id+'.jsonl'),JSON.stringify({type:'user',uuid:randomUUID(),sessionId:f.id,cwd:home,timestamp:new Date(Date.parse(answer.savedAt)+1).toISOString(),message:{role:'user',content:answer.rendered}})+'\n');
  const target='claude:'+f.id,input={questionId:f.q.id,revision:answer.revision,quote:answerQuote(answer.rendered),whole:answer.rendered.trim(),after:answer.savedAt};
  const lookup=await findAnswerInChat(home,target,input);assert.ok('found' in lookup&&lookup.found?.via==='human');
  let sends=0,reads=0,scans=0;
  recovery=new QuestionAnswers(f.db.db,f.attention,{managed:()=>false,discover:async()=>{scans++;},reached:async(t,i)=>{reads++;return findAnswerInChat(home,t,i);},send:async()=>{sends++;return accepted;}});
  recovery.start();await recovery.deliver(f.q.id);
  console.log(JSON.stringify({sends,reads,scans,pasteFound:lookup,delivery:recovery.read(f.q.id)?.state}));
  assert.equal(sends,0,'the synthetic chat already contains this answer');
 }finally{await recovery?.shutdown();await f.delivery.shutdown();f.db.close();await rm(home,{recursive:true,force:true});}
});
test('legacy recovery never sends a card closed before startup',async()=>{
 const f=fixture();let recovery:QuestionAnswers|undefined;
 try{
  await f.delivery.deliver(f.q.id);await f.delivery.shutdown();f.attention.close(f.q.id,f.q.revision,f.q.contentHash,'source-cancelled');
  let sends=0,scans=0;
  recovery=new QuestionAnswers(f.db.db,f.attention,{managed:()=>false,discover:async()=>{scans++;},send:async()=>{sends++;return accepted;}});
  recovery.start();await recovery.deliver(f.q.id);
  assert.equal(sends,0);assert.equal(scans,0);assert.equal(recovery.read(f.q.id)?.code,'REQUEST_CLOSED');
 }finally{await recovery?.shutdown();await f.delivery.shutdown();f.db.close();}
});
test('a close during discovery prevents the retry dispatch',async()=>{
 const f=fixture();let recovery:QuestionAnswers|undefined;let release!:()=>void;
 try{
  await f.delivery.deliver(f.q.id);await f.delivery.shutdown();
  let entered!:()=>void,sends=0;const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
  recovery=new QuestionAnswers(f.db.db,f.attention,{managed:()=>false,discover:async()=>{entered();await gate;},send:async()=>{sends++;return accepted;}});
  recovery.start();const done=recovery.deliver(f.q.id);await started;
  f.attention.close(f.q.id,f.q.revision,f.q.contentHash,'source-cancelled');release();await done;
  assert.equal(sends,0);assert.equal(recovery.read(f.q.id)?.code,'REQUEST_CLOSED');
 }finally{release?.();await recovery?.shutdown();await f.delivery.shutdown();f.db.close();}
});
