import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { BoardStore } from '../server/store';
import { ArtifactError, ArtifactStore, ArtifactManifestSchema, CourseSchema } from '../server/artifacts';
import { AttentionStore } from '../server/attention';
import { codexInteractionAt } from '../server/native-catalog';
import type { ArtifactCitation, ArtifactAddition, ArtifactManifest, ArtifactAttempt, ArtifactReview, CourseDocument } from '../shared/artifacts';
import type { WorkNotesDay } from '../shared/work-notes';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { CompanionStore } from '../server/companion-store';
import {extractTicketReferences} from '../server/ticket-references';
import { currentOf, questionState, answersCurrent } from '../src/lib/artifacts';

const manifest:ArtifactManifest={schema:'master-board.artifact/1',id:'synthetic-storage',title:'A saved note',kind:'course',summary:'Synthetic course.',entry:'index.html',creator:null,links:[],conceptIds:['durability'],courseId:'storage',
 questions:[{id:'q1',title:'Predict the retained state',prompt:'A process restarts. What remains?',context:'The file contains note A. The draft in RAM contains note B.',purpose:'practice',intent:'understanding',taskId:'restart-v1',capabilityId:'concept:synthetic-storage.durability',revealPolicy:'review-only',reference:'The file retains note A. The volatile draft is lost.'}]};
function fixture(){const root=mkdtempSync(join(tmpdir(),'board-artifacts-')),bundle=join(root,'bundle'),learning=join(root,'learning');mkdirSync(bundle);mkdirSync(learning);writeFileSync(join(bundle,'index.html'),'<h1>Fixture</h1><video src="clip.mp4"></video>');writeFileSync(join(bundle,'clip.mp4'),'fixture');const db=new BoardStore(join(root,'board.sqlite'));
 const store=new ArtifactStore(db.db,{home:root,dataDir:join(root,'data'),port:47831,demo:true,config:{sessionRoots:[],personal:{learningRoot:learning}}});return{root,bundle,learning,db,store,close(){db.close();rmSync(root,{recursive:true,force:true});}};}
test('work index scans immutable public document text, excludes gated content, and refreshes by revision',()=>{
 const f=fixture();try{
  const document={schema:'master-board.document/1',lang:'en',blocks:[{type:'text',id:'public',markdown:'Follow org/repo#1.'},{type:'text',id:'gated',markdown:'PRIVATE_GATED org/repo#2',requiresFeedbackFor:'q1'}]};
  writeFileSync(join(f.bundle,'document.json'),JSON.stringify(document));
  const input={...manifest,document:'document.json',questions:manifest.questions.map(q=>({...q,reference:'PRIVATE_REFERENCE org/repo#2',guidance:{hint1:'PRIVATE_HINT org/repo#2',hint2:'Another private hint',solution:'PRIVATE_SOLUTION org/repo#2'}}))};
  const a=f.store.register(input,f.bundle).artifact,source=f.store.workTextSources([a])[0];assert.deepEqual(source.problems,[]);
  assert.doesNotMatch(JSON.stringify(source.fields),/PRIVATE_GATED|PRIVATE_REFERENCE|PRIVATE_HINT|PRIVATE_SOLUTION/);
  assert.ok(source.fields.some(s=>s.field==='document.blocks[0].markdown'&&s.text.includes('org/repo#1')));
  const tickets=[1,2].map(n=>({id:'ticket:'+n,repository:'org/repo',number:n} as any));
  assert.deepEqual(extractTicketReferences(source.fields,tickets).links.map(l=>l.ticketId),['ticket:1']);
  document.blocks[0].markdown='Follow org/repo#2.';writeFileSync(join(f.bundle,'document.json'),JSON.stringify(document));
  const b=f.store.register(input,f.bundle).artifact;assert.notEqual(a.revision,b.revision);
  assert.deepEqual(extractTicketReferences(f.store.workTextSources([b])[0].fields,tickets).links.map(l=>l.ticketId),['ticket:2']);
  assert.equal((f.db.db.prepare('SELECT count(*) AS n FROM artifact_attempts').get() as {n:number}).n,0);
 }finally{f.close();}
});
test('artifact copies full immutable bundle and rejects escaping paths and symlinks',()=>{const f=fixture();try{
 const first=f.store.register(manifest,f.bundle).artifact;const again=f.store.register(manifest,f.bundle).artifact;assert.equal(first.revision,again.revision);
 assert.equal(f.store.content(first.id,first.revision,'clip.mp4').bytes.toString(),'fixture');
 writeFileSync(join(f.bundle,'index.html'),'<h1>Changed</h1>');const changed=f.store.register(manifest,f.bundle).artifact;assert.notEqual(changed.revision,first.revision);
 assert.match(f.store.content(first.id,first.revision,'index.html').bytes.toString(),/Fixture/);
 assert.throws(()=>f.store.content(first.id,first.revision,'../../board.sqlite'));
 symlinkSync(join(f.root,'board.sqlite'),join(f.bundle,'steal.txt'));assert.throws(()=>f.store.register(manifest,f.bundle),/SYMLINK/);
}finally{f.close();}});
test('two tabs cannot overwrite drafts; submit retries survive reopening and bind exact text/revision',()=>{const f=fixture();try{
 const a=f.store.register(manifest,f.bundle).artifact,base={questionId:'q1',revision:a.revision};
 const d=f.store.saveDraft(a.id,{...base,expectedVersion:0,text:'A survives',requestId:randomUUID()});
 assert.throws(()=>f.store.saveDraft(a.id,{...base,expectedVersion:0,text:'B survives',requestId:randomUUID()}),/DRAFT_CONFLICT/);
 const submit={...base,draftVersion:d.version,text:'A survives',assistance:'none',requestId:randomUUID()};
 const saved=f.store.submit(a.id,submit);assert.deepEqual(f.store.submit(a.id,submit),saved);
 assert.throws(()=>f.store.submit(a.id,{...submit,text:'Changed'}),/OPERATION_CONFLICT/);
 const reloaded=new ArtifactStore(f.db.db,f.store.runtime);assert.equal(reloaded.detail(a.id).attempts[0].text,'A survives');assert.equal(reloaded.detail(a.id).questions[0].hasOwnProperty('reference'),false);
 const r:ArtifactReview={id:randomUUID(),attemptId:saved.id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'Consider the volatile state.',result:'partial',basis:'Synthetic page',createdAt:new Date().toISOString(),finishedAt:new Date().toISOString(),error:null};f.store.saveReview(a.id,r);
 const d2=f.store.saveDraft(a.id,{...base,expectedVersion:d.version,text:'A remains; B is lost',requestId:randomUUID()});
 const helped=f.store.submit(a.id,{...base,draftVersion:d2.version,text:d2.text,assistance:'none',requestId:randomUUID()});assert.equal(helped.assistance,'unknown');
}finally{f.close();}});
test('courses consolidate unique concepts, validate graph and retain explicit revision ownership',()=>{const f=fixture();try{
 f.store.register(manifest,f.bundle);const doc:CourseDocument={schema:'master-board.course/1',id:'storage',title:'Durability',goal:'Explain a process restart',summary:'One connected course.',concepts:[{id:'durability',title:'Durability',summary:'Saved state across restarts.',parentId:null,relatedIds:[],prerequisiteIds:[],artifactIds:[manifest.id]}],sections:[{id:'normal',title:'A note lifecycle',summary:'Start from saving one note.',conceptIds:['durability'],artifactIds:[manifest.id]}],artifactIds:[manifest.id],consolidation:null};
 const saved=f.store.putCourse(doc,null);assert.equal(saved.next.length,1);assert.throws(()=>f.store.putCourse(doc,null),/REVISION_CONFLICT/);
 assert.equal(f.store.putCourse({...doc,summary:'Updated without duplicate concepts'},saved.revision).concepts.length,1);
 assert.equal(CourseSchema.safeParse({...doc,concepts:[...doc.concepts,{...doc.concepts[0],id:'other'}]}).success,false);
 assert.equal(CourseSchema.safeParse({...doc,concepts:[{...doc.concepts[0],relatedIds:['missing']}]}).success,false);
 const a=f.store.summary(manifest.id),base={questionId:'q1',revision:a.revision};const draft=f.store.saveDraft(a.id,{...base,expectedVersion:0,text:'A learner response',requestId:randomUUID()});
 const attempt=f.store.submit(a.id,{...base,draftVersion:draft.version,text:draft.text,assistance:'unknown',requestId:randomUUID()});
 f.store.saveReview(a.id,{id:randomUUID(),attemptId:attempt.id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'The source is insufficient.',result:'ungraded',basis:'Incomplete source',createdAt:attempt.createdAt,finishedAt:attempt.createdAt,error:null});
 assert.equal(f.store.course(doc.id).next[0].reason,'review-pending');
}finally{f.close();}});
test('refusing a question is neither an answer nor deletion; deleted questions can be restored',()=>{const f=fixture();try{
 const store=new AttentionStore(f.db.db);const q=store.ask({sessionId:'claude:'+randomUUID(),parent:randomUUID(),toolUseId:'call1',attribution:'connection'},{requestId:randomUUID(),question:'Help choose the design?'});
 const v={revision:q.revision,contentHash:q.contentHash};const refused=store.disposition(q.id,{...v,action:'refuse',reason:'Not now'});assert.equal(refused.closed?.by,'user-refused');assert.equal(refused.answer,null);
 assert.ok(store.disposition(q.id,{...v,action:'delete'}).disposition?.deletedAt);const restored=store.disposition(q.id,{...v,action:'restore'});assert.equal(restored.disposition?.deletedAt,null);assert.equal(restored.closed?.by,'user-refused');
 assert.throws(()=>store.disposition(q.id,{...v,revision:99,action:'delete'}),/STALE_QUESTION/);
}finally{f.close();}});
test('visible Codex messages refresh interaction beyond stale indexes without treating tools as interaction',()=>{
 const rows=[{type:'event_msg',timestamp:'2026-10-23T17:00:00Z',payload:{type:'user_message'}},{type:'event_msg',timestamp:'2026-10-23T18:00:00Z',payload:{type:'token_count'}},{type:'response_item',timestamp:'2026-10-23T19:00:00Z',payload:{type:'message',role:'assistant',channel:'analysis'}}];
 assert.equal(codexInteractionAt(rows,'2026-10-23T16:00:00.000Z'),'2026-10-23T17:00:00.000Z');
});
test('learning import preserves full original proof, unknown assistance and idempotency without changing levels',()=>{const f=fixture();try{
 const id=randomUUID(),at='2026-10-01T10:00:00Z';const attempt:ArtifactAttempt={id,artifactId:manifest.id,revision:'a'.repeat(64),questionId:'q1',taskId:'restart-v1',text:'A persists\n```evidence\n{"fake":true}\n```',assistance:'unknown',createdAt:at,reviews:[],recorded:null};
 const review:ArtifactReview={id:randomUUID(),attemptId:id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'Correct for the stated file.',result:'pass',basis:'Synthetic source only',createdAt:at,finishedAt:at,error:null};
 const input=JSON.stringify({artifactId:manifest.id,artifactTitle:manifest.title,attempt,review,question:manifest.questions[0]});
 const run=()=>spawnSync('python3',['scripts/learning-record.py',f.learning],{input,encoding:'utf8'});
 const first=run();assert.equal(first.status,0,first.stderr);assert.equal(run().stdout,first.stdout);const receipt=JSON.parse(first.stdout),proof=readFileSync(join(f.learning,receipt.proof.split('#')[0]),'utf8');
 assert.equal((proof.match(/^```evidence$/gm)||[]).length,1);assert.match(proof,/"assistance": "unknown"/);assert.match(proof,/2026-10-01T10:00:00Z/);assert.match(proof,/fake/);
 const second=spawnSync('python3',['scripts/learning-record.py',f.learning],{input:JSON.stringify({...JSON.parse(input),attempt:{...attempt,text:'different'}}),encoding:'utf8'});assert.notEqual(second.status,0);
}finally{f.close();}});
test('artifact APIs reject frame-origin writes and never include drafts or rubrics in assistant previews',async()=>{const f=fixture();const service=new BoardService(f.store.runtime,f.db);try{
 const app=createApi(service);const a=service.artifacts.register(manifest,f.bundle).artifact;
 const input={questionId:'q1',revision:a.revision,expectedVersion:0,text:'PRIVATE UNSENT DRAFT',requestId:randomUUID()};
 const denied=await app.request('http://127.0.0.1:47831/api/artifacts/'+a.id+'/drafts',{method:'POST',headers:{'Content-Type':'application/json','Origin':'null','X-Master-Board-Action':'local'},body:JSON.stringify(input)});assert.equal(denied.status,403);
 const saved=await app.request('http://127.0.0.1:47831/api/artifacts/'+a.id+'/drafts',{method:'POST',headers:{'Content-Type':'application/json','Origin':'http://127.0.0.1:47831','X-Master-Board-Action':'local'},body:JSON.stringify(input)});assert.equal(saved.status,200);
 const preview=await service.companion.contexts.capture({kind:'artifact',id:a.id,questionId:'q1'});
 assert.equal(preview.text.includes('PRIVATE UNSENT DRAFT'),false);assert.equal(preview.text.includes(manifest.questions[0].reference!),false);
 assert.match(preview.text,/process restarts/);
}finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}});
test('course refresh observes a completed review without reopening its reader',()=>{const f=fixture();try{
 const a=f.store.register(manifest,f.bundle).artifact,base={questionId:'q1',revision:a.revision};
 const d=f.store.saveDraft(a.id,{...base,expectedVersion:0,text:'A persists',requestId:randomUUID()});const attempt=f.store.submit(a.id,{...base,draftVersion:d.version,text:d.text,assistance:'unknown',requestId:randomUUID()});
 const chats=new CompanionStore(f.db.db),native=chats.create({requestId:randomUUID(),provider:'claude',text:'Synthetic review',context:null});
 f.store.saveReview(a.id,{id:randomUUID(),attemptId:attempt.id,provider:'claude',nativeId:null,conversationId:native.conversation.id,turnId:native.turn.id,status:'running',feedback:'',result:'ungraded',basis:'Synthetic page',createdAt:native.turn.createdAt,finishedAt:null,error:null});
 chats.running(native.turn.id);chats.progress(native.turn.id,JSON.stringify({feedback:'Correct for this scenario.',result:'pass'}));chats.finish(native.turn.id,'completed');
 f.store.courses();const review=JSON.parse((f.db.db.prepare('SELECT payload FROM artifact_reviews').get() as any).payload);assert.equal(review.status,'completed');assert.equal(review.result,'pass');
}finally{f.close();}});
test('question and page resume markers are independent and scoped to a bundle revision',()=>{const f=fixture();try{
 const a=f.store.register(manifest,f.bundle).artifact;f.store.preferences(a.id,{position:'question:q1',revision:a.revision});f.store.preferences(a.id,{pagePosition:'step-2',revision:a.revision});
 assert.equal(f.store.summary(a.id).position,'question:q1');assert.equal(f.store.summary(a.id).pagePosition,'step-2');f.store.preferences(a.id,{pinned:true});assert.equal(f.store.summary(a.id).pagePosition,'step-2');
 const b=f.store.register({...manifest,title:'Revised page'},f.bundle).artifact;assert.equal(b.position,null);assert.equal(b.pagePosition,null);assert.equal(f.store.summary(a.id,a.revision).pagePosition,'step-2');
}finally{f.close();}});
test('an acknowledged attempt survives killing the writer before it closes its database',async()=>{const f=fixture();let child:ReturnType<typeof spawn>|undefined;try{
 const a=f.store.register(manifest,f.bundle).artifact,param=join(f.root,'crash.json');writeFileSync(param,JSON.stringify({runtime:f.store.runtime,db:join(f.root,'board.sqlite'),id:a.id,revision:a.revision}));
 const code=`import {readFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';import {BoardStore} from './server/store.ts';import {ArtifactStore} from './server/artifacts.ts';const p=JSON.parse(readFileSync(process.argv[1],'utf8'));const db=new BoardStore(p.db),s=new ArtifactStore(db.db,p.runtime);const d=s.saveDraft(p.id,{questionId:'q1',revision:p.revision,expectedVersion:0,text:'Acknowledged crash fixture',requestId:randomUUID()});const a=s.submit(p.id,{questionId:'q1',revision:p.revision,draftVersion:d.version,text:d.text,assistance:'unknown',requestId:randomUUID()});console.log(a.id);setInterval(()=>{},1000);`;
 child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',code,param],{stdio:['ignore','pipe','pipe']});
 let errors='';child.stderr!.on('data',d=>{errors+=d.toString();});
 const id=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('No acknowledgement: '+errors)),5000);child!.stdout!.once('data',d=>{clearTimeout(timer);resolve(d.toString().trim());});child!.once('error',e=>{clearTimeout(timer);reject(e);});child!.once('exit',code=>{clearTimeout(timer);reject(new Error('Writer exited '+code+': '+errors));});});
 const ended=new Promise(r=>child!.once('exit',r));child.kill('SIGKILL');await ended;
 assert.equal(f.store.attempt(a.id,id).text,'Acknowledged crash fixture');
}finally{child?.kill();f.close();}});
test('a changed scenario cannot inherit feedback while a style-only bundle keeps the same answer',()=>{const f=fixture();try{
 const a=f.store.register(manifest,f.bundle).artifact,base={questionId:'q1',revision:a.revision};
 const d=f.store.saveDraft(a.id,{...base,expectedVersion:0,text:'A persists',requestId:randomUUID()});const attempt=f.store.submit(a.id,{...base,draftVersion:d.version,text:d.text,assistance:'none',requestId:randomUUID()});
 f.store.saveReview(a.id,{id:randomUUID(),attemptId:attempt.id,provider:'claude',nativeId:null,conversationId:randomUUID(),turnId:randomUUID(),status:'completed',feedback:'Correct for that exact scenario.',result:'pass',basis:'Original fixture',createdAt:attempt.createdAt,finishedAt:attempt.createdAt,error:null});
 writeFileSync(join(f.bundle,'index.html'),'<h1>New appearance</h1>');f.store.register(manifest,f.bundle);
 const style=f.store.detail(a.id);assert.notEqual(style.artifact.revision,a.revision);assert.ok(answersCurrent(style.attempts[0],currentOf(style.questions[0],style.artifact.revision)));
 assert.equal(questionState('q1',style.attempts,style.drafts,currentOf(style.questions[0],style.artifact.revision)),'feedback');
 f.store.register({...manifest,questions:[{...manifest.questions[0],prompt:'What if the saved file is deleted before the restart?'}]},f.bundle);
 const scenario=f.store.detail(a.id);assert.equal(scenario.attempts.length,1);assert.equal(answersCurrent(scenario.attempts[0],currentOf(scenario.questions[0],scenario.artifact.revision)),false);
 assert.equal(questionState('q1',scenario.attempts,scenario.drafts,currentOf(scenario.questions[0],scenario.artifact.revision)),'none');
}finally{f.close();}});

const sourceText='Synthetic storage example: saved files survive a process restart.';
const sourcePin:ArtifactCitation={artifactId:'supporting-source',sha256:createHash('sha256').update(sourceText).digest('hex'),locator:{kind:'section',value:'Storage'}};
const addition:ArtifactAddition={id:'saved-file-example',at:'2026-10-01T10:00:00Z',title:'A saved file across a restart',blockId:'path',
 source:{kind:'work-session',date:'2026-09-30',label:'Synthetic storage example',nativeId:'synthetic-session',...sourcePin}};
const nativeManifest:ArtifactManifest={...manifest,document:'document.json',additions:[addition]};
function nativeFixture(){
 const f=fixture();
 const original=join(f.root,'original');mkdirSync(join(original,'versions'),{recursive:true});
 const file=`versions/${sourcePin.sha256}.txt`;writeFileSync(join(original,file),sourceText);
 f.store.register({schema:'master-board.artifact/1',id:sourcePin.artifactId,title:'Storage reference',kind:'research',summary:'Synthetic source.',creator:null,links:[],questions:[],conceptIds:[],
  externalUrl:'https://example.test/storage',origin:{kind:'external',url:'https://example.test/storage'},source:{key:'storage-reference',sha256:sourcePin.sha256,file}},original);
 writeFileSync(join(f.bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[
  {type:'text',id:'path',markdown:'The saved file survives the restart.'},
  {type:'text',id:'other-path',markdown:'A second synthetic example.'},
 ]}));
 return f;
}
const correctedAddition:ArtifactAddition={...addition,source:{...addition.source,label:'Corrected synthetic attribution'},
 change:{kind:'corrected',at:'2026-10-02T10:00:00Z',reason:'The example came from a different synthetic source.',source:sourcePin}};

test('manifests without additions retain the revision hash from the installed baseline',()=>{
 const f=fixture();try{
  const legacy={schema:'master-board.artifact/1',id:'legacy-hash-fixture',title:'Legacy link',kind:'explanation',
   summary:'Synthetic legacy manifest.',externalUrl:'https://example.test/legacy',creator:null,links:[],conceptIds:[],questions:[]};
  const first=f.store.register(legacy).artifact;
  // Computed using the unmodified ArtifactManifestSchema at bbd3f9c.
  assert.equal(first.revision,'bfbf67d6f9c854d5eb1dc861a033e994ecd6946e8eaef10448777faf5ed3c22b');
  assert.equal(Object.hasOwn(f.store.revision(first.id).manifest,'additions'),false);
  assert.equal(Object.hasOwn(first,'additions'),false);
  const cosmetic=f.store.register({...legacy,summary:'Cosmetic wording update.'}).artifact;
  assert.equal(Object.hasOwn(cosmetic,'additions'),false);
 }finally{f.close();}
});

test('additions register once and a cosmetic revision preserves their identity and publication time',()=>{
 const f=nativeFixture();try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  assert.deepEqual(first.additions,[addition]);
  assert.deepEqual(f.store.register(nativeManifest,f.bundle).artifact,first);
  assert.equal(f.store.detail(first.id).revisions?.length,1);
  writeFileSync(join(f.bundle,'style.css'),'body { color: black; }');
  const cosmetic=f.store.register(nativeManifest,f.bundle).artifact;
  assert.notEqual(cosmetic.revision,first.revision);
  assert.deepEqual(cosmetic.additions,[addition]);
  assert.equal(f.store.detail(first.id).revisions?.length,2);
 }finally{f.close();}
});

test('a later revision can append a new addition without changing published entries',()=>{
 const f=nativeFixture();try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  const extra={...addition,id:'another-example',blockId:'other-path',at:'2026-10-02T10:00:00Z'};
  const next=f.store.register({...nativeManifest,additions:[addition,extra]},f.bundle).artifact;
  assert.notEqual(next.revision,first.revision);
  assert.deepEqual(next.additions,[addition,extra]);
  assert.deepEqual(f.store.summary(first.id,first.revision).additions,[addition]);
 }finally{f.close();}
});

test('addition schema bounds metadata, requires a document, and rejects duplicate ids and invalid dates',t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T12:00:00Z')});
 const invalid:unknown[]=[
  {...nativeManifest,document:undefined},
  {...nativeManifest,additions:[addition,addition]},
  {...nativeManifest,additions:Array.from({length:101},(_,i)=>({...addition,id:`addition-${i}`}))},
  ...[
   {...addition,id:'../invalid'}, {...addition,title:'x'.repeat(181)},
   {...addition,at:'2026-10-01'}, {...addition,at:'2026-10-28T12:05:00.001Z'},
   {...addition,source:{...addition.source,kind:'unknown'}},
   {...addition,source:{...addition.source,date:'2026-02-30'}},
   {...addition,source:{...addition.source,date:'2026-1-01'}},
   {...addition,source:{...addition.source,label:'x'.repeat(181)}},
   {...correctedAddition,change:{...correctedAddition.change,at:'tomorrow'}},
   {...correctedAddition,change:{...correctedAddition.change,at:'2026-10-28T12:05:00.001Z'}},
   {...correctedAddition,change:{...correctedAddition.change,reason:'x'.repeat(501)}},
  ].map(a=>({...nativeManifest,additions:[a]})),
 ];
 for(const input of invalid)assert.equal(ArtifactManifestSchema.safeParse(input).success,false,JSON.stringify(input));
 assert.equal(ArtifactManifestSchema.safeParse({...nativeManifest,additions:Array.from({length:100},(_,i)=>({...addition,id:`addition-${i}`}))}).success,true);
 const f=nativeFixture();try{
  const a={...addition,at:'2026-10-28T12:05:00Z',title:'x'.repeat(180),source:{...addition.source,label:'x'.repeat(180)},
   change:{kind:'corrected',at:'2026-10-28T13:05:00+01:00',reason:'x'.repeat(500),source:sourcePin}};
  assert.equal(f.store.register({...nativeManifest,additions:[a]},f.bundle).artifact.additions?.length,1);
 }finally{f.close();}
});

test('an active addition must target a block in the registered native document',()=>{
 const f=nativeFixture();try{
  assert.throws(()=>f.store.register({...nativeManifest,additions:[{...addition,blockId:'missing'}]},f.bundle),/ARTIFACT_ADDITION_BLOCK_NOT_FOUND/);
  assert.equal(f.store.list().filter(a=>a.id!==sourcePin.artifactId).length,0);
 }finally{f.close();}
});

test('additions targeting requiresFeedbackFor blocks are refused',()=>{
 const f=nativeFixture();try{
  for(const requiresFeedbackFor of ['q1',['q1']]){
   writeFileSync(join(f.bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[
    {type:'text',id:'path',markdown:'A protected synthetic answer.',requiresFeedbackFor},
   ]}));
   for(const a of [addition,correctedAddition])assert.throws(()=>f.store.register({...nativeManifest,additions:[a]},f.bundle),
    new ArtifactError('ARTIFACT_ADDITION_BLOCK_PROTECTED',400));
  }
  assert.deepEqual(f.store.list().filter(a=>a.id!==sourcePin.artifactId),[]);
  const retracted={...addition,change:{kind:'retracted',at:'2026-10-02T10:00:00Z',reason:'Withdrawn synthetic addition.'}};
  assert.deepEqual(f.store.register({...nativeManifest,additions:[retracted]},f.bundle).artifact.additions,[]);
 }finally{f.close();}
});

test('additions targeting aid blocks are refused',()=>{
 const f=nativeFixture();try{
  const guided={...nativeManifest,questions:[{...manifest.questions[0],guidance:{hint1:'First hint.',hint2:'Second hint.',solution:'A protected synthetic answer.'}}]};
  for(const stage of ['hint1','hint2','solution']){
   writeFileSync(join(f.bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[
    {type:'aid',id:'path',questionId:'q1',stage},
   ]}));
   for(const a of [addition,correctedAddition])assert.throws(()=>f.store.register({...guided,additions:[a]},f.bundle),
    new ArtifactError('ARTIFACT_ADDITION_BLOCK_PROTECTED',400));
  }
  assert.deepEqual(f.store.list().filter(a=>a.id!==sourcePin.artifactId),[]);
  const retracted={...addition,change:{kind:'retracted',at:'2026-10-02T10:00:00Z',reason:'Withdrawn synthetic addition.'}};
  assert.deepEqual(f.store.register({...guided,additions:[retracted]},f.bundle).artifact.additions,[]);
 }finally{f.close();}
});

test('artifact and work-notes APIs expose no protected answers before any attempt and still list open additions',async()=>{
 const f=nativeFixture(),service=new BoardService(f.store.runtime,f.db),app=createApi(service);try{
  const feedbackAnswer='SYNTHETIC PROTECTED ANSWER: checkpoint 42 survives.';
  const aidAnswer='SYNTHETIC AID ANSWER: the transient buffer is lost.';
  const guided={...nativeManifest,questions:[{...manifest.questions[0],guidance:{hint1:'First hint.',hint2:'Second hint.',solution:aidAnswer}}]};
  writeFileSync(join(f.bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[
   {type:'text',id:'path',markdown:'An open synthetic example.'},
   {type:'text',id:'worked-answer',markdown:feedbackAnswer,requiresFeedbackFor:'q1'},
   {type:'aid',id:'solution',questionId:'q1',stage:'solution'},
  ]}));
  for(const blockId of ['worked-answer','solution']){
   const revealing={...addition,blockId,title:feedbackAnswer,source:{...addition.source,label:aidAnswer}};
   assert.throws(()=>f.store.register({...guided,additions:[revealing]},f.bundle),new ArtifactError('ARTIFACT_ADDITION_BLOCK_PROTECTED',400));
  }
  assert.deepEqual(f.store.list().filter(a=>a.id!==sourcePin.artifactId),[]);
  const absent=await app.request(`/api/artifacts/${guided.id}`);assert.equal(absent.status,404);
  assert.deepEqual(await absent.json(),{error:'ARTIFACT_NOT_FOUND',code:'ARTIFACT_NOT_FOUND'});
  const empty=await app.request('/api/work-notes?date=2026-10-01');assert.equal(empty.status,200);
  assert.deepEqual(await empty.json(),{date:'2026-10-01',note:null,additions:[]});

  const allowed=f.store.register(guided,f.bundle).artifact;
  const response=await app.request(`/api/artifacts/${allowed.id}`);assert.equal(response.status,200);
  const detail=await response.json();assert.deepEqual(detail.attempts,[]);
  assert.deepEqual(detail.artifact.additions,[addition]);
  assert.deepEqual(detail.document.blocks,[{type:'text',id:'path',markdown:'An open synthetic example.'}]);
  const notes=await app.request('/api/work-notes?date=2026-10-01');assert.equal(notes.status,200);
  const day:WorkNotesDay=await notes.json();
  assert.deepEqual(day.additions,[{artifactId:allowed.id,artifactTitle:allowed.title,conceptIds:allowed.conceptIds,courseId:allowed.courseId,addition}]);
  for(const payload of [detail,day])for(const answer of [feedbackAnswer,aidAnswer])assert.equal(JSON.stringify(payload).includes(answer),false);
  assert.deepEqual(f.store.attempts(),[]);
 }finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}
});

test('published addition ids cannot disappear, including by omitting the optional field',()=>{
 const f=nativeFixture();try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  const {additions:_additions,...without}=nativeManifest;
  for(const input of [without,{...nativeManifest,additions:[]},{...nativeManifest,additions:[{...addition,id:'replacement'}]}])
   assert.throws(()=>f.store.register(input,f.bundle,first.revision),/ARTIFACT_ADDITION_DROPPED/);
  assert.equal(f.store.summary(first.id).revision,first.revision);
  assert.equal(f.store.detail(first.id).revisions?.length,1);
 }finally{f.close();}
});

test('changed additions require a change later than both prior publication and prior change',()=>{
 const f=nativeFixture();try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  const changed={...addition,title:'A changed explanation'};
  for(const a of [changed,{...changed,change:{kind:'corrected',at:addition.at,reason:'Not newer.'}},
   {...changed,change:{kind:'corrected',at:'2026-09-30T10:00:00Z',reason:'Older.'}}])
   assert.throws(()=>f.store.register({...nativeManifest,additions:[a]},f.bundle,first.revision),/ARTIFACT_ADDITION_CHANGED/);
  const correction=f.store.register({...nativeManifest,additions:[correctedAddition]},f.bundle,first.revision).artifact;
  for(const at of [addition.at,'2026-10-01T11:00:00Z',correctedAddition.change!.at])
   assert.throws(()=>f.store.register({...nativeManifest,additions:[{...correctedAddition,title:'Another change',
    change:{kind:'corrected',at,reason:'Not later than the last change.'}}]},f.bundle,correction.revision),/ARTIFACT_ADDITION_CHANGED/);
  const next={...correctedAddition,title:'A second correction',change:{kind:'corrected',at:'2026-10-03T10:00:00Z',reason:'New source detail.',source:sourcePin}};
  assert.deepEqual(f.store.register({...nativeManifest,additions:[next]},f.bundle,correction.revision).artifact.additions,[next]);
 }finally{f.close();}
});

test('a correction needs the current expected revision and preserves the original historical revision',()=>{
 const f=nativeFixture();try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  const correction={...nativeManifest,additions:[correctedAddition]};
  assert.throws(()=>f.store.register(correction,f.bundle),/ARTIFACT_ADDITION_REVISION_REQUIRED/);
  const cosmetic=f.store.register({...nativeManifest,summary:'Cosmetic summary change.'},f.bundle).artifact;
  assert.throws(()=>f.store.register(correction,f.bundle,first.revision),/ARTIFACT_ADDITION_REVISION_REQUIRED/);
  const current=f.store.register(correction,f.bundle,cosmetic.revision).artifact;
  assert.deepEqual(current.additions,[correctedAddition]);
  assert.deepEqual(f.store.revision(first.id,first.revision).manifest.additions,[addition]);
  assert.deepEqual(f.store.register(correction,f.bundle,current.revision).artifact,current);
  assert.equal(f.store.detail(first.id).revisions?.length,3);
  for(const expected of [undefined,first.revision,current.revision])
   assert.throws(()=>f.store.register(nativeManifest,f.bundle,expected),/ARTIFACT_ADDITION_CHANGED/);
  assert.equal(f.store.summary(first.id).revision,current.revision);
 }finally{f.close();}
});

test('retraction hides an addition from summaries and work notes, and cannot be reversed or changed',async()=>{
 const f=nativeFixture(),service=new BoardService(f.store.runtime,f.db),app=createApi(service);try{
  const first=f.store.register(nativeManifest,f.bundle).artifact;
  const retracted:ArtifactAddition={...addition,change:{kind:'retracted',at:'2026-10-02T10:00:00Z',reason:'Incorrect synthetic attribution.'}};
  const withdrawn={...nativeManifest,additions:[retracted]};
  assert.throws(()=>f.store.register(withdrawn,f.bundle),/ARTIFACT_ADDITION_REVISION_REQUIRED/);
  // Removing its target block is permitted only with the explicit retraction.
  writeFileSync(join(f.bundle,'document.json'),JSON.stringify({schema:'master-board.document/1',lang:'en',blocks:[{type:'text',id:'other-path',markdown:'Remaining text.'}]}));
  const current=f.store.register(withdrawn,f.bundle,first.revision).artifact;
  assert.deepEqual(current.additions,[]);
  assert.deepEqual(f.store.list().find(a=>a.id===manifest.id)!.additions,[]);
  assert.deepEqual(f.store.revision(first.id).manifest.additions,[retracted]);
  assert.deepEqual(f.store.summary(first.id,first.revision).additions,[addition]);
  assert.deepEqual(f.store.register(withdrawn,f.bundle).artifact,current);
  for(const a of [{...retracted,source:{...retracted.source,label:'Edited after retraction'}},
   {...retracted,blockId:'other-path',change:{kind:'corrected',at:'2026-10-03T10:00:00Z',reason:'Attempt to restore.'}},
   {...retracted,change:{kind:'retracted',at:'2026-10-03T10:00:00Z',reason:'Edited reason.'}}])
   assert.throws(()=>f.store.register({...nativeManifest,additions:[a]},f.bundle,current.revision),/ARTIFACT_ADDITION_CHANGED/);
  for(const date of ['2026-10-01','2026-10-02']){
   const response=await app.request(`/api/work-notes?date=${date}`);
   assert.equal(response.status,200);assert.deepEqual(await response.json(),{date,note:null,additions:[]});
  }
 }finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}
});

test('work notes require one strict date and return an empty read-only projection when absent',async()=>{
 const f=nativeFixture(),service=new BoardService(f.store.runtime,f.db),app=createApi(service);try{
  const before=f.db.db.prepare('SELECT total_changes() AS count').get();
  for(const query of ['', '?date=', '?date=2026-02-30','?date=2026-2-03','?date=2026-10-01T00:00:00Z',
   '?date=2026-10-01&date=2026-10-02','?date=%202026-10-01']){
   const response=await app.request('/api/work-notes'+query);
   assert.equal(response.status,400,query);assert.deepEqual(await response.json(),{code:'INVALID_DATE'});
  }
  for(const date of ['2026-10-01','2024-02-29']){
   const response=await app.request(`/api/work-notes?date=${date}`);
   assert.equal(response.status,200);assert.deepEqual(await response.json(),{date,note:null,additions:[]});
  }
  assert.deepEqual(f.db.db.prepare('SELECT total_changes() AS count').get(),before);
 }finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}
});

test('work notes select current revisions and sort valid additions by publication time across all artifacts',async()=>{
 const f=nativeFixture(),service=new BoardService(f.store.runtime,f.db),app=createApi(service);try{
  const noteManifest={...manifest,id:'work-notes-2026-10-01',kind:'explanation',context:'work',conceptIds:[],courseId:undefined,questions:[]};
  f.store.register(noteManifest,f.bundle);
  f.store.register({...noteManifest,title:'Current work notes',summary:'Updated notes.'},f.bundle);
  const note=f.store.preferences(noteManifest.id,{read:true});
  const original=f.store.register(nativeManifest,f.bundle).artifact;
  const corrected={...correctedAddition,blockId:'other-path'};
  f.store.register({...nativeManifest,title:'Current concept title',additions:[corrected]},f.bundle,original.revision);
  f.store.register({...nativeManifest,title:'Current concept title',summary:'Cosmetic revision.',additions:[corrected]},f.bundle);
  // An independent artifact may use the same addition id. It need not belong to a course.
  const earlier={...addition,at:'2026-10-01T10:30:00+02:00'};
  f.store.register({...nativeManifest,id:'independent-note',title:'Independent note',courseId:undefined,conceptIds:[],additions:[earlier]},f.bundle);
  const before=f.db.db.prepare('SELECT total_changes() AS count').get();
  const response=await app.request('/api/work-notes?date=2026-10-01');assert.equal(response.status,200);
  const day:WorkNotesDay=await response.json();
  assert.deepEqual(day,{date:'2026-10-01',note:{id:note.id,title:note.title,summary:note.summary,revision:note.revision,registeredAt:note.registeredAt,readAt:note.readAt},
   additions:[{artifactId:'independent-note',artifactTitle:'Independent note',conceptIds:[],courseId:null,addition:earlier},
    {artifactId:manifest.id,artifactTitle:'Current concept title',conceptIds:manifest.conceptIds,courseId:manifest.courseId,addition:corrected}]});
  assert.deepEqual((await(await app.request('/api/work-notes?date=2026-10-02')).json()).additions,[]);
  assert.deepEqual(f.db.db.prepare('SELECT total_changes() AS count').get(),before);
 }finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}
});

test('work note additions use the Paris publication day, including midnight and summer time',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-29T12:00:00Z')});
 const f=nativeFixture(),service=new BoardService(f.store.runtime,f.db),app=createApi(service);try{
  const entries=[
   {...addition,id:'winter-before',at:'2026-10-27T22:59:59Z'},
   {...addition,id:'winter-midnight',at:'2026-10-27T23:00:00Z'},
   {...addition,id:'winter-after',at:'2026-10-27T23:30:00Z'},
   {...addition,id:'summer-after',at:'2026-07-01T22:30:00Z'},
  ];
  f.store.register({...nativeManifest,additions:entries},f.bundle);
  for(const [date,ids] of [['2026-10-27',['winter-before']],['2026-10-28',['winter-midnight','winter-after']],['2026-07-02',['summer-after']]] as const){
   const response=await app.request(`/api/work-notes?date=${date}`);assert.equal(response.status,200);
   const day:WorkNotesDay=await response.json();assert.deepEqual(day.additions.map(a=>a.addition.id),ids);
  }
 }finally{await service.companion.shutdown();await service.coordination.shutdown();f.close();}
});
