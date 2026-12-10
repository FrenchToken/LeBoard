import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ArtifactStore,questionRevision} from '../server/artifacts';
import {ArtifactService,type ArtifactDelivery} from '../server/artifact-service';
import {artifactResponseRoute} from '../server/artifact-routing';
import {CompanionStore} from '../server/companion-store';
import type {CompanionService} from '../server/companion';
import type {ArtifactManifest} from '../shared/artifacts';
import {QuestionSchema} from '../server/attention';
const author={provider:'claude' as const,nativeId:'11111111-1111-4111-8111-111111111111'};
const manifest:ArtifactManifest={schema:'master-board.artifact/1',id:'ledger-note',title:'Ledger note',summary:'Synthetic example',kind:'explanation',context:'work',entry:'index.html',creator:author,links:[],conceptIds:[],questions:[{id:'restart',title:'Restart',prompt:'What survives?',purpose:'practice',intent:'understanding',taskId:'ledger-restart-v1',revealPolicy:'review-only',reference:'A saved file survives.'}]};
function fixture(delivery?:ArtifactDelivery){
 const root=mkdtempSync(join(tmpdir(),'artifact-route-')),db=new DatabaseSync(':memory:');writeFileSync(join(root,'index.html'),'<p>Synthetic</p>');
 const store=new ArtifactStore(db,{home:root,dataDir:root,port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:root}}});
 const chats=new CompanionStore(db);let reviews=0;
 const companion={create:(input:any)=>{reviews++;return chats.create(input);}} as CompanionService;
 const service=new ArtifactService(store,companion,chats,delivery);
 const register=(value=manifest)=>store.register(value,root).artifact;
 const input=(revision:string,text='The file survives',assistance='none')=>{
  const draft=store.saveDraft(manifest.id,{questionId:'restart',revision,expectedVersion:store.detail(manifest.id,revision).drafts.find(d=>d.questionId==='restart')?.version??0,text,requestId:randomUUID()});
  return {questionId:'restart',revision,draftVersion:draft.version,text,assistance,requestId:randomUUID()};
 };
 return {root,db,store,service,chats,register,input,reviews:()=>reviews,close:()=>{db.close();rmSync(root,{recursive:true,force:true});}};
}

test('recipient, practice eligibility and course filing are independent',()=>{
 const q=manifest.questions[0];
 assert.deepEqual(artifactResponseRoute({...manifest,courseId:'systems'},q),{context:'work',recipient:'author',target:author,learningEligible:true,basis:'authored'});
 assert.equal(artifactResponseRoute({...manifest,context:undefined,id:'savoir-ledger',conceptIds:['data'],courseId:'systems'},q).context,'unspecified');
 assert.equal(artifactResponseRoute({...manifest,context:undefined},q).recipient,'review');
 assert.equal(artifactResponseRoute(manifest,{...q,purpose:'decision'}).learningEligible,false);
 assert.equal(artifactResponseRoute(manifest,{...q,purpose:'decision',recipient:'review'}).recipient,'none');
 assert.equal(questionRevision(q),questionRevision({...q,recipient:'author'}),'Routing changes keep the same question and draft identity');
});

test('a work answer remains addressed to its author while blocked, without a Tutor or reviewer fallback',async()=>{
 let calls=0;const f=fixture({send:async(target)=>{calls++;assert.deepEqual(target,author);return {state:'blocked',transport:null,code:'NATIVE_OWNED_ELSEWHERE'};}});
 try{
  const a=f.register(),input=f.input(a.revision);const result=await f.service.submit(a.id,input);
  assert.equal(result.delivery?.state,'blocked');assert.equal(result.delivery?.route.learningEligible,true);assert.equal(result.reviews.length,0);assert.equal(f.reviews(),0);
  assert.equal(result.text,input.text);assert.equal(result.revision,a.revision);
  const missing=f.register({...manifest,creator:null});const saved=await f.service.submit(a.id,f.input(missing.revision,'A second answer'));
  assert.equal(saved.delivery?.code,'ARTIFACT_AUTHOR_MISSING');assert.equal(calls,1);
 }finally{f.close();}
});

test('concurrent retries send once and freeze the original author despite later metadata changes',async()=>{
 let calls=0,release!:()=>void;const wait=new Promise<void>(r=>{release=r;});
 const f=fixture({send:async(target,text,requestId)=>{calls++;assert.deepEqual(target,author);assert.ok(text.startsWith('<task-notification>'),'Transport context is not another human attempt');assert.ok(text.includes('A saved file survives.')===false,'The private expected answer is not sent');await wait;return {state:'queued',transport:'native-chat',receiptId:requestId,nativeTurnId:randomUUID()};}});
 try{
  const a=f.register(),input=f.input(a.revision);const first=f.service.submit(a.id,input);
  const second=await f.service.submit(a.id,input);assert.equal(second.delivery?.state,'sending');assert.equal(calls,1);
  f.register({...manifest,creator:{...author,nativeId:randomUUID()}});release();const received=await first;
  assert.equal(received.delivery?.state,'queued');assert.deepEqual(received.delivery?.route.target,author);
  await f.service.deliver(a.id,{attemptId:received.id,requestId:randomUUID()});assert.equal(calls,1);
 }finally{release();f.close();}
});

test('a page answer waiting in its chat says what holds it, and stops saying so when nothing does',async()=>{
 const f=fixture({send:async(_target,_text,id)=>({state:'queued',transport:'native-chat',receiptId:id})});
 try{
  const a=f.register(),answer=await f.service.submit(a.id,f.input(a.revision));
  f.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER)');
  f.db.exec('CREATE TABLE IF NOT EXISTS native_chat_bindings(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  const save=(hold:string|null,queue:{requestId:string}[])=>f.db.prepare('INSERT INTO native_chat_bindings VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(`claude:${author.nativeId}`,JSON.stringify({queue,queueHold:hold}));
  save('NATIVE_HELD_IN_CLAUDE',[{requestId:answer.delivery!.requestId}]);
  let shown=f.store.attempt(a.id,answer.id).delivery!;assert.equal(shown.state,'queued');assert.equal(shown.code,'NATIVE_HELD_IN_CLAUDE');
  save(null,[{requestId:answer.delivery!.requestId}]);
  shown=f.store.attempt(a.id,answer.id).delivery!;assert.equal(shown.state,'queued');assert.equal(shown.code,null);
  save('NATIVE_HELD_IN_CLAUDE',[]);
  assert.equal(f.store.attempt(a.id,answer.id).delivery!.code,null,'another message waits, not this one');
 }finally{f.close();}
});

test('author prose is not a grade, but it is help for a later attempt',async()=>{
 const f=fixture({send:async(_target,_text,id)=>({state:'queued',transport:'native-chat',receiptId:id,nativeTurnId:'turn-a'})});
 try{
  const a=f.register(),answer=await f.service.submit(a.id,f.input(a.revision));
  // The board's own native chat table (the store creates it); the receipt is read by request identity.
  f.db.exec('CREATE TABLE IF NOT EXISTS native_chat_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER)');
  f.db.prepare('INSERT INTO native_chat_turns(id,request_id,session_id,input_hash,payload) VALUES(?,?,?,?,?)').run('turn-a',answer.delivery!.requestId,`claude:${author.nativeId}`,'synthetic',JSON.stringify({id:'turn-a',nativeId:author.nativeId,provider:'claude',status:'completed',reply:'Consider the persisted file before restarting.',finishedAt:new Date().toISOString(),requestId:answer.delivery!.requestId}));
  const result=f.store.attempt(a.id,answer.id);assert.equal(result.delivery?.state,'replied');assert.equal(result.reviews.length,0);assert.equal(result.recorded,null);
  const next=f.store.submit(a.id,f.input(a.revision,'Revised answer','none'));assert.equal(next.assistance,'unknown');
 }finally{f.close();}
});

test('study routing starts one actual provider review server-side; a decision stays ungraded',async()=>{
 const f=fixture();try{
  const a=f.register({...manifest,context:'study'}),input=f.input(a.revision);const first=await f.service.submit(a.id,input);await f.service.submit(a.id,input);
  assert.equal(f.reviews(),1);assert.equal(first.reviews[0].provider,'codex');assert.equal(first.delivery,null);
  const d=f.register({...manifest,context:'study',questions:[{...manifest.questions[0],purpose:'decision',recipient:'review'}]});
  const decision=await f.service.submit(d.id,f.input(d.revision,'Keep this design'));
  assert.equal(decision.reviews.length,0);assert.equal(f.reviews(),1);assert.equal(decision.responseRoute?.recipient,'none');
 }finally{f.close();}
});

test('an uncertain author send never replays automatically',async()=>{
 let calls=0;const f=fixture({send:async()=>{calls++;throw Error('Lost receipt after transport');}});
 try{const a=f.register(),input=f.input(a.revision),first=await f.service.submit(a.id,input);assert.equal(first.delivery?.state,'uncertain');await f.service.submit(a.id,input);await f.service.deliver(a.id,{attemptId:first.id,requestId:randomUUID()});assert.equal(calls,1);}finally{f.close();}
});

test('a work response needs an explicit assessment request before any separate review',async()=>{
 const f=fixture({send:async()=>({state:'blocked',transport:null,code:'NATIVE_OWNED_ELSEWHERE'})});
 try{
  const a=f.register(),attempt=await f.service.submit(a.id,f.input(a.revision));
  assert.throws(()=>f.service.review(a.id,{attemptId:attempt.id,provider:'codex',requestId:randomUUID()}),/ARTIFACT_REVIEW_INTENT_REQUIRED/);
  assert.equal(f.reviews(),0);
  f.service.review(a.id,{attemptId:attempt.id,intent:'assessment',requestId:randomUUID()});
  const current=f.store.attempt(a.id,attempt.id);assert.equal(f.reviews(),1);assert.equal(current.delivery?.state,'blocked');assert.deepEqual(current.responseRoute?.target,author);
 }finally{f.close();}
});

test('Inbox activity context is descriptive and cannot supply a different recipient',()=>{
 const q={schema:'board.question/1',format:'open',purpose:'practice',activityContext:'work',title:'Predict this restart',ask:'What survives?',why:'Understand the work before changing it.',accepts:{text:true}};
 assert.equal(QuestionSchema.parse(q).activityContext,'work');
 assert.equal(QuestionSchema.parse({...q,activityContext:'study'}).purpose,'practice');
 assert.throws(()=>QuestionSchema.parse({...q,recipient:'tutor'}));
 assert.throws(()=>QuestionSchema.parse({...q,activityContext:'guessed-from-title'}));
});

test('a metadata migration cannot overwrite a newer artifact revision',()=>{
 const f=fixture();try{
  const first=f.register(),second=f.register({...manifest,title:'Newer author revision'});
  assert.throws(()=>f.store.register({...manifest,context:'study'},f.root,first.revision),/ARTIFACT_REVISION_CONFLICT/);
  assert.equal(f.store.summary(manifest.id).revision,second.revision);
 }finally{f.close();}
});
