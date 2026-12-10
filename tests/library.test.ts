import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {ZodError} from 'zod';
import {libraryFixture,treeInput,pathInput,libraryActor,fileHash} from './library-fixture';
import {TREE_ENTITY,LibraryStore} from '../server/library';
import {BoardStore} from '../server/store';
import {ArtifactStore} from '../server/artifacts';
import {KnowledgeChangeStore} from '../server/knowledge-changes';
import type {LibraryCommand} from '../shared/library';

test('qualified evidence maps retain document identity across imports, including questions outside the home',()=>{
 const f=libraryFixture();try{
  f.artifacts.register({...f.manifests.get('savoir-state')!,questions:f.manifests.get('lesson')!.questions},f.bundles.get('lesson'));
  const revisionCount=f.db.db.prepare('SELECT count(*) n FROM artifact_revisions').get()!.n;
  const input=treeInput();input.topics[1].questionIds=['lesson:q'];
  input.topics[2].questionIds=['lesson:q','savoir-state:q'];
  input.topics.push({...input.topics[1],id:'other-topic',aliases:[],questionIds:[]});
  f.tree(input);const mapped=f.library.topic('retry')!,empty=f.library.topic('other-topic')!;
  assert.deepEqual(mapped.questionIds,['lesson:q']);assert.deepEqual(empty.questionIds,[]);
  assert.deepEqual(f.library.topic('durable-state')!.questionIds,['lesson:q','savoir-state:q']);
  assert.deepEqual(f.library.export('tree').document,input);
  assert.equal(f.db.db.prepare('SELECT count(*) n FROM artifact_revisions').get()!.n,revisionCount);
  assert.doesNotMatch(JSON.stringify(f.knowledge.changes()),/FIRST_HINT|PRIVATE_REFERENCE|PRIVATE_SOLUTION/);
 }finally{f.close();}
});

test('topic imports reject duplicate qualified refs and report the topic for missing documents or questions',()=>{
 const f=libraryFixture();try{
  const first=f.tree();
  for(const [index,questionIds] of [[1,['lesson:missing']],[1,['lesson:q','lesson:q']],[2,['savoir-state:q']],[2,['missing:q']],[0,['lesson:q']]] as const){
   const input=treeInput();input.topics[index].questionIds=[...questionIds];assert.throws(()=>f.tree(input));
   assert.equal(f.library.tree().revision,first.result.revision);assert.deepEqual(f.library.tree().tree,treeInput());
  }
  const input=treeInput();input.topics[2].questionIds=['missing:q'];
  assert.throws(()=>f.tree(input),error=>{assert.equal((error as any).code,'LIBRARY_REFERENCE_NOT_FOUND');assert.deepEqual((error as any).issues,[{topicId:'durable-state',artifactId:'missing',questionId:'q'}]);return true;});
 }finally{f.close();}
});

test('bare or malformed topic question IDs are refused with a topic-specific format diagnostic',()=>{
 const f=libraryFixture();try{
  const first=f.tree();
  for(const questionId of ['q','lesson:','lesson:q:extra',':q','../lesson:q']){
   const input=treeInput();input.topics[2].questionIds=[questionId];
   assert.throws(()=>f.tree(input),error=>{assert.ok(error instanceof ZodError);assert.match(error.issues[0].message,/Topic "durable-state": questionIds must use "<artifactId>:<questionId>"/);return true;});
   assert.equal(f.library.tree().revision,first.result.revision);
  }
 }finally{f.close();}
});

test('tree import serves the accepted axes, groups, aliases and learning layers, and unchanged imports create no events',()=>{
 const f=libraryFixture();try{
  const initial=f.tree(),view=f.library.tree(),count=f.knowledge.changes().events.length;
  assert.deepEqual(view.tree,treeInput());assert.equal(view.aliases['old-retry'],'retry');assert.equal(f.library.topic('old-state')!.id,'durable-state');
  assert.ok(initial.result.events.some(e=>e.entity.kind==='theme-tree'));assert.ok(initial.result.events.some(e=>e.entity.kind==='learning-layer'));
  assert.deepEqual(f.library.write(libraryActor,initial.input),initial.result);
  const again=f.library.write(libraryActor,{...initial.input,requestId:randomUUID(),expectedRevision:view.revision});
  assert.equal(again.changed,false);assert.equal(again.revision,view.revision);assert.equal(f.knowledge.changes().events.length,count);
  const exported=f.library.export('tree');assert.deepEqual(exported.document,treeInput());assert.deepEqual(JSON.parse(exported.text),view.tree);
  assert.doesNotMatch(JSON.stringify(f.knowledge.changes()),/FIRST_HINT|PRIVATE_REFERENCE|PRIVATE_SOLUTION/);
 }finally{f.close();}
});

test('tree validation rejects drafts, invalid groups, alias conflicts and cycles without partial publication',()=>{
 const f=libraryFixture();try{
  const base=treeInput();const invalids:unknown[]=[{...base,schema:'board.library-tree/1-draft'},
   {...base,topics:base.topics.map((t,i)=>i===0?{...t,homeArtifactId:'lesson'}:t)},
   {...base,topics:base.topics.map((t,i)=>i===2?{...t,aliases:['old-retry']}:t)},
   {...base,topics:base.topics.map((t,i)=>i===0?{...t,parent:'retry'}:t)},
   {...base,topics:base.topics.map((t,i)=>i===1?{...t,homeArtifactId:'missing'}:t)},
   {...base,topics:base.topics.map((t,i)=>i===1?{...t,learning:{since:'2026-10-20',goals:['Test'],prerequisites:['durable-state']}}:t)},
  ];
  for(const value of invalids){const sha256=f.file('tutor/library/tree.json',value);assert.throws(()=>f.library.write(libraryActor,{command:'import-tree',requestId:randomUUID(),expectedRevision:null,reason:'Rejected fixture.',sha256}));}
  assert.equal(f.library.tree().tree,null);assert.equal(f.knowledge.changes().events.length,0);assert.equal(f.knowledge.all('tree-topic').length,0);
 }finally{f.close();}
});

test('library receipts bind the actor and parameters; formatting-only imports update diagnostics without another event',()=>{
 const f=libraryFixture();try{
  const first=f.tree(),count=f.knowledge.changes().events.length;
  assert.throws(()=>f.library.write({...libraryActor,nativeSessionId:randomUUID()},first.input),/KNOWLEDGE_REQUEST_CONFLICT/);
  assert.throws(()=>f.library.write(libraryActor,{...first.input,reason:'Different command.'}),/KNOWLEDGE_REQUEST_CONFLICT/);
  writeFileSync(join(f.learning,'tutor/library/tree.json'),JSON.stringify(treeInput()));
  assert.equal(f.library.tree().diagnostics[0].code,'KNOWLEDGE_FILE_CHANGED');
  const bytes=readFileSync(join(f.learning,'tutor/library/tree.json'),'utf8');
  const noop=f.library.write(libraryActor,{...first.input,requestId:randomUUID(),expectedRevision:first.result.revision,sha256:fileHash(bytes)});
  assert.equal(noop.changed,false);assert.deepEqual(noop.events,[]);assert.equal(noop.revision,first.result.revision);
  assert.deepEqual(f.library.tree().diagnostics,[]);assert.equal(f.knowledge.changes().events.length,count);
 }finally{f.close();}
});

test('a reader cannot mix topic revisions when another database connection commits a tree during its read',()=>{
 const f=libraryFixture(),other=new BoardStore(join(f.root,'board.sqlite'));
 try{
  const first=f.tree(),edited=treeInput();edited.topics[1].title='Second accepted title';
  const command={...first.input,requestId:randomUUID(),expectedRevision:first.result.revision,sha256:f.file('tutor/library/tree.json',edited)};
  const writer=new LibraryStore(new KnowledgeChangeStore(other.db,f.learning),new ArtifactStore(other.db,f.runtime));
  const original=f.knowledge.get.bind(f.knowledge);let interrupted=false;
  f.knowledge.get=(entity,revision)=>{if(entity.kind==='tree-topic'&&!interrupted){interrupted=true;writer.write(libraryActor,command);}return original(entity,revision);};
  const snapshot=f.library.tree();assert.equal(snapshot.revision,first.result.revision);assert.equal(snapshot.tree!.topics[1].title,'Retries');
  assert.equal(f.library.tree().tree!.topics[1].title,'Second accepted title');
 }finally{other.close();f.close();}
});

test('A4b/c: file drift cannot replace the served tree, and a stale new import is refused before reading the file',()=>{
 const f=libraryFixture();try{
  const first=f.tree(),edited=treeInput();edited.topics[1].title='Edited on disk';
  const sha256=f.file('tutor/library/tree.json',edited),before=f.knowledge.changes().events.length;
  assert.equal(f.library.tree().tree!.topics[1].title,'Retries');assert.equal(f.library.tree().diagnostics[0].code,'KNOWLEDGE_FILE_CHANGED');
  assert.deepEqual(f.library.write(libraryActor,first.input),first.result);
  assert.throws(()=>f.library.write(libraryActor,{...first.input,requestId:randomUUID(),sha256:'f'.repeat(64)}),/KNOWLEDGE_REVISION_CONFLICT/);
  assert.equal(f.knowledge.changes().events.length,before);
  f.library.write(libraryActor,{...first.input,requestId:randomUUID(),expectedRevision:first.result.revision,sha256});
  assert.equal(f.library.tree().tree!.topics[1].title,'Edited on disk');assert.deepEqual(f.library.tree().diagnostics,[]);
 }finally{f.close();}
});

test('A4a/e: interrupted tree imports are atomic and lost responses replay the exact batch result',()=>{
 for(const phase of ['before','after']){const f=libraryFixture();try{
  const input={command:'import-tree',requestId:randomUUID(),expectedRevision:null,reason:'Atomic import.',sha256:f.file('tutor/library/tree.json',treeInput())};
  const packet=join(f.root,'command.json'),receipt=join(f.root,'receipt.json');writeFileSync(packet,JSON.stringify({root:f.root,runtime:f.runtime,input,actor:libraryActor,phase,receipt}));
  const code=`import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {BoardStore} from './server/store.ts';import {ArtifactStore} from './server/artifacts.ts';import {KnowledgeChangeStore} from './server/knowledge-changes.ts';import {LibraryStore} from './server/library.ts';const p=JSON.parse(readFileSync(process.argv[1],'utf8')),db=new BoardStore(join(p.root,'board.sqlite')),knowledge=new KnowledgeChangeStore(db.db,p.runtime.config.personal.learningRoot,{beforeCommit:()=>{if(p.phase==='before')process.kill(process.pid,'SIGKILL');}});const result=new LibraryStore(knowledge,new ArtifactStore(db.db,p.runtime)).write(p.actor,p.input);writeFileSync(p.receipt,JSON.stringify(result));process.kill(process.pid,'SIGKILL');`;
  const child=spawnSync(process.execPath,['--import','tsx','-e',code,packet],{cwd:resolve('.'),encoding:'utf8',timeout:10000});assert.equal(child.signal,'SIGKILL',child.stderr);
  if(phase==='before'){assert.equal(f.library.tree().tree,null);assert.equal(f.knowledge.changes().events.length,0);assert.equal(f.knowledge.all('tree-topic').length,0);}
  const recovered=f.library.write(libraryActor,input);
  if(phase==='after')assert.deepEqual(recovered,JSON.parse(readFileSync(receipt,'utf8')));
  assert.deepEqual(f.library.write(libraryActor,input),recovered);assert.equal(f.knowledge.changes({entity:TREE_ENTITY}).events.length,1);
 }finally{f.close();}}
});

test('done events are keyed by path and step, replay safely, and never change next or competence levels',()=>{
 const f=libraryFixture();try{
  f.path();f.path(pathInput('second-path'));const path=f.library.path('course-old');
  const input:LibraryCommand={command:'done',requestId:randomUUID(),pathId:'course-old',stepId:'verify-q',pathRevision:path.revision,expectedRevision:null,done:true,reason:'Completed the synthetic step.'};
  const result=f.library.write(libraryActor,input);assert.deepEqual(f.library.write(libraryActor,input),result);
  assert.equal(f.library.path('course-old').done[0].done,true);assert.equal(f.library.path('second-path').done[0].done,false);
  const same=f.library.write(libraryActor,{...input,requestId:randomUUID(),expectedRevision:result.revision});assert.equal(same.changed,false);
  assert.throws(()=>f.library.write(libraryActor,{...input,requestId:randomUUID(),done:false}),/KNOWLEDGE_REVISION_CONFLICT/);
  f.library.write(libraryActor,{...input,requestId:randomUUID(),expectedRevision:result.revision,done:false});
  assert.equal(f.library.path('course-old').done[0].done,false);assert.equal(f.library.path('course-old').path.next,'verify-q');
  assert.equal(readFileSync(join(f.learning,'competences.md'),'utf8'),'UNCHANGED_COMPETENCE_LEVELS');
  assert.equal(f.knowledge.changes({entity:result.events[0].entity}).events.length,2);
 }finally{f.close();}
});

test('path validation rejects drafts and dangling refs; a retired step id cannot acquire another meaning',()=>{
 const f=libraryFixture();try{
  const p=pathInput();assert.throws(()=>f.library.validatePath({...p,schema:'board.path/1-draft'}),/LIBRARY_DRAFT_SCHEMA/);
  assert.throws(()=>f.library.validatePath({...p,steps:[{...p.steps[0],refs:[{artifactId:'lesson',questionId:'missing'}]}]}),/LIBRARY_REFERENCE_NOT_FOUND/);
  assert.throws(()=>f.library.validatePath({...p,steps:[{...p.steps[0],refs:[{artifactId:'lesson',blockId:'missing'}]}]}),/LIBRARY_REFERENCE_NOT_FOUND/);
  f.path(p);f.path({...p,steps:[],next:null});
  assert.throws(()=>f.path({...p,steps:[{...p.steps[0],refs:[{artifactId:'savoir-state'}]}]}),/LIBRARY_STEP_ID_REUSED/);
  f.path(p);assert.equal((f.library.path(p.id).path.steps[0].refs[0] as {questionId?:string}).questionId,'q');
 }finally{f.close();}
});

test('path edits stay diagnostic until import; a stale done command cannot mark the changed path',()=>{
 const f=libraryFixture();try{
  const first=f.path(),changed=pathInput();changed.title='Reviewed new title';
  const sha256=f.file('tutor/library/paths/course-old.json',changed);
  assert.equal(f.library.path(changed.id).path.title,'A synthetic path');
  assert.equal(f.library.path(changed.id).diagnostics[0].code,'KNOWLEDGE_FILE_CHANGED');
  const second=f.library.write(libraryActor,{...first.input,requestId:randomUUID(),expectedRevision:first.result.revision,sha256});
  assert.deepEqual(f.library.path(changed.id).diagnostics,[]);
  assert.deepEqual(f.library.export('path',changed.id).document,changed);
  const done:LibraryCommand={command:'done',requestId:randomUUID(),pathId:changed.id,stepId:'verify-q',pathRevision:first.result.revision,expectedRevision:null,done:true,reason:'Complete the displayed step.'};
  assert.throws(()=>f.library.write(libraryActor,done),/LIBRARY_PATH_REVISION_CONFLICT/);
  assert.equal(f.library.path(changed.id).done[0].done,false);
  f.library.write(libraryActor,{...done,pathRevision:second.revision});
  assert.equal(f.library.path(changed.id).done[0].done,true);
 }finally{f.close();}
});

test('legacy course conversion preserves ids and question order, freezes courseId, and emits no answer keys',()=>{
 const f=libraryFixture();try{
  const course={schema:'master-board.course/1',id:'course-old',title:'Old course',goal:'Understand',summary:'Synthetic.',concepts:[],sections:[],artifactIds:['lesson'],questionOrder:[{artifactId:'lesson',questionId:'q'}],consolidation:null};
  const before=f.artifacts.summary('lesson').revision,sha256=f.file('courses/course-old.json',course);
  f.library.write(libraryActor,{command:'import-course',id:course.id,requestId:randomUUID(),expectedRevision:null,reason:'Convert the accepted legacy course.',sha256});
  const result=f.library.path(course.id);assert.equal(result.path.id,course.id);assert.deepEqual(result.path.steps.filter(s=>s.kind==='verify').flatMap(s=>s.refs),course.questionOrder);
  assert.ok(result.path.steps.every(s=>s.estMinutes===0));assert.equal(f.artifacts.summary('lesson').revision,before);
  assert.equal(f.artifacts.summary('lesson').courseId,course.id);assert.doesNotMatch(JSON.stringify(result),/PRIVATE_REFERENCE|PRIVATE_SOLUTION|FIRST_HINT/);
  assert.throws(()=>f.artifacts.register({...f.manifests.get('lesson')!,courseId:'other'},f.bundles.get('lesson'),before),/ARTIFACT_COURSE_READ_ONLY/);
  assert.equal(f.artifacts.register({...f.manifests.get('lesson')!,summary:'Cosmetic.'},f.bundles.get('lesson'),before).artifact.courseId,course.id);
 }finally{f.close();}
});
