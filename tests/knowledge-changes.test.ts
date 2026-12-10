import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BoardStore} from '../server/store';
import {KnowledgeChangeStore} from '../server/knowledge-changes';
import type {KnowledgeActor,KnowledgeWrite} from '../shared/knowledge-changes';
const actor:KnowledgeActor={role:'tutor',agentName:'Tutor',provider:'claude',nativeSessionId:'10000000-0000-4000-8000-000000000001'};
const entity={kind:'tree-topic' as const,id:'retry-topic'};
const sha=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
function command(overrides:Partial<KnowledgeWrite>={}):KnowledgeWrite{return {requestId:randomUUID(),entity,op:'create',expectedRevision:null,reason:'Create the test topic.',value:{id:entity.id,title:'Retries'},...overrides};}
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'knowledge-c8-')),learning=join(root,'learning');mkdirSync(join(learning,'library'),{recursive:true});
  const db=new BoardStore(join(root,'board.sqlite')),store=new KnowledgeChangeStore(db.db,learning);
  return {root,learning,db,store,close(){db.close();rmSync(root,{recursive:true,force:true});}};
}
function interrupted(f:ReturnType<typeof fixture>,input:KnowledgeWrite,phase:'before'|'after'){
  const packet=join(f.root,'command.json'),receipt=join(f.root,'first-result.json');
  writeFileSync(packet,JSON.stringify({actor,input,root:f.root,learning:f.learning,phase,receipt}));
  const code=`import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';import {BoardStore} from './server/store.ts';import {KnowledgeChangeStore} from './server/knowledge-changes.ts';
    const p=JSON.parse(readFileSync(process.argv[1],'utf8')),db=new BoardStore(join(p.root,'board.sqlite'));
    const store=new KnowledgeChangeStore(db.db,p.learning,{beforeCommit:()=>{if(p.phase==='before')process.kill(process.pid,'SIGKILL');}});
    const result=store.write(p.actor,p.input);writeFileSync(p.receipt,JSON.stringify(result));process.kill(process.pid,'SIGKILL');`;
  const child=spawnSync(process.execPath,['--import','tsx','-e',code,packet],{cwd:resolve('.'),encoding:'utf8',timeout:10000});
  assert.equal(child.signal,'SIGKILL',child.stderr);return receipt;
}

test('A4a: a real process interruption before commit leaves no accepted change or event; retry commits once',()=>{
  const f=fixture();try{
    const input=command();interrupted(f,input,'before');
    assert.equal(f.store.get(entity),null);assert.equal(f.store.changes().events.length,0);
    assert.equal(f.db.db.prepare('SELECT count(*) n FROM knowledge_revisions').get()!.n,0);
    const result=f.store.write(actor,input);assert.equal(f.store.get(entity)!.revision,result.revision);
    assert.deepEqual(f.store.write(actor,input),result);assert.equal(f.store.changes().events.length,1);
  }finally{f.close();}
});

test('A4b: a new request checks its expected revision before importing or accepting anything',()=>{
  const f=fixture();try{
    const first=f.store.write(actor,command());
    const second=f.store.write(actor,command({op:'update',expectedRevision:first.revision,value:{title:'Current'}}));
    const stale=command({op:'update',expectedRevision:first.revision,value:undefined,import:{path:'library/tree.json',sha256:'f'.repeat(64),pointer:''}});
    assert.throws(()=>f.store.write(actor,stale),/KNOWLEDGE_REVISION_CONFLICT/);
    assert.equal(f.store.get(entity)!.revision,second.revision);assert.equal(f.store.changes().events.length,2);
  }finally{f.close();}
});

test('A4c: a direct tree.json edit raises a diagnostic while accepted data stays unchanged until an attributed import',()=>{
  const f=fixture();try{
    const path=join(f.learning,'library/tree.json'),original=JSON.stringify({topics:[{id:entity.id,title:'Accepted title'}]});writeFileSync(path,original);
    const input=command({value:undefined,import:{path:'library/tree.json',sha256:sha(original),pointer:'/topics/0'}}),first=f.store.write(actor,input);
    const edited=JSON.stringify({topics:[{id:entity.id,title:'Edited on disk'}]});writeFileSync(path,edited);
    const view=f.store.changes({entity});assert.equal(view.current!.revision,first.revision);
    assert.equal(f.store.get(entity)!.value!.title,'Accepted title');assert.equal(view.diagnostics[0].code,'KNOWLEDGE_FILE_CHANGED');
    assert.equal(view.diagnostics[0].observedSha256,sha(edited));assert.equal(view.events.length,1);
    assert.deepEqual(f.store.write(actor,input),first,'The retry does not re-read the changed file');
    const second=f.store.write(actor,command({op:'update',expectedRevision:first.revision,value:undefined,reason:'Import the reviewed title.',import:{path:'library/tree.json',sha256:sha(edited),pointer:'/topics/0'}}));
    assert.equal(f.store.get(entity)!.value!.title,'Edited on disk');assert.deepEqual(f.store.diagnostics(),[]);
    assert.equal(f.store.get(entity,first.revision)!.value!.title,'Accepted title');assert.equal(second.event.source!.kind,'file');
  }finally{f.close();}
});

test('A4e: losing the response after commit returns the recorded result, despite the original stale expected revision',()=>{
  const f=fixture();try{
    const input=command(),path=interrupted(f,input,'after'),first=JSON.parse(readFileSync(path,'utf8'));
    assert.equal(f.store.changes().events.length,1);assert.deepEqual(f.store.write(actor,input),first);
    assert.equal(f.store.changes().events.length,1);assert.equal(f.store.get(entity)!.revision,first.revision);
  }finally{f.close();}
});

test('request ids bind every parameter and the confirmed actor; object key ordering does not change an exact retry',()=>{
  const f=fixture();try{
    const input=command(),first=f.store.write(actor,input);
    assert.deepEqual(f.store.write(actor,{...input,value:{title:'Retries',id:entity.id}}),first);
    for(const changed of [{...input,reason:'Another reason.'},{...input,expectedRevision:first.revision},{...input,value:{title:'Different'}}])
      assert.throws(()=>f.store.write(actor,changed),/KNOWLEDGE_REQUEST_CONFLICT/);
    for(const changed of [{...actor,agentName:'Other'},{...actor,role:'coach' as const},{...actor,provider:'codex' as const},{...actor,nativeSessionId:randomUUID()}])
      assert.throws(()=>f.store.write(changed,input),/KNOWLEDGE_REQUEST_CONFLICT/);
    assert.equal(f.store.changes().events.length,1);
  }finally{f.close();}
});

test('an A to B to A cycle cannot revive an older expected revision',()=>{
  const f=fixture();try{
    const first=f.store.write(actor,command({value:{title:'A'}}));
    const same=f.store.write(actor,command({op:'update',expectedRevision:first.revision,value:{title:'A'}}));
    assert.notEqual(same.revision,first.revision);
    const second=f.store.write(actor,command({op:'update',expectedRevision:same.revision,value:{title:'B'}}));
    const restored=f.store.write(actor,command({op:'correct',expectedRevision:second.revision,value:{title:'A'}}));
    assert.notEqual(restored.revision,first.revision);
    assert.throws(()=>f.store.write(actor,command({op:'update',expectedRevision:first.revision,value:{title:'Stale'}})),/KNOWLEDGE_REVISION_CONFLICT/);
    assert.equal(f.store.changes().events.length,4);
  }finally{f.close();}
});

test('the journal exposes metadata only, supports actor/entity/time filters, and paginates equal timestamps without skipping',()=>{
  const f=fixture();try{
    const store=new KnowledgeChangeStore(f.db.db,f.learning,{now:()=> '2026-10-29T10:00:00.000Z'});
    const first=store.write(actor,command({value:{hint:'PRIVATE_HINT',guidance:{solution:'PRIVATE_SOLUTION'},reference:'PRIVATE_REFERENCE'}}));
    const other={...actor,provider:'codex' as const,agentName:'Codex',nativeSessionId:randomUUID()};
    store.write(other,command({op:'correct',expectedRevision:first.revision,value:{title:'Corrected'}}));
    const page=store.changes({entity,from:'2026-10-29T11:00:00+01:00',to:'2026-10-29T10:00:01Z',limit:1});
    assert.equal(page.events.length,1);assert.equal(page.hasMore,true);
    const second=store.changes({entity,after:page.nextAfter,limit:1});assert.equal(second.events.length,1);assert.equal(second.hasMore,false);
    assert.equal(second.events[0].revisionBefore,first.revision);assert.equal(second.events[0].actor.nativeSessionId,other.nativeSessionId);
    assert.equal(store.changes({actor:{provider:'claude',role:'tutor',nativeSessionId:actor.nativeSessionId}}).events.length,1);
    assert.equal(store.changes({to:'2026-10-29T10:00:00Z'}).events.length,0);
    assert.doesNotMatch(JSON.stringify([page,second,first,f.db.db.prepare('SELECT payload FROM knowledge_changes').all()]),/PRIVATE_HINT|PRIVATE_SOLUTION|PRIVATE_REFERENCE/);
    assert.equal(store.get(entity,first.revision)!.value!.reference,'PRIVATE_REFERENCE','Private accepted content remains separate from the event log');
  }finally{f.close();}
});

test('invalid import hash, pointers, symlinks and injected actor fields cannot publish a revision',()=>{
  const f=fixture();try{
    const path=join(f.learning,'library/tree.json'),bytes=JSON.stringify({topics:[]});writeFileSync(path,bytes);
    const input=command({value:undefined,import:{path:'library/tree.json',sha256:sha(bytes),pointer:'/missing'}});
    assert.throws(()=>f.store.write(actor,input),/KNOWLEDGE_IMPORT_POINTER/);
    assert.throws(()=>f.store.write(actor,{...input,import:{...input.import,sha256:'f'.repeat(64)}}),/KNOWLEDGE_IMPORT_CHANGED/);
    assert.throws(()=>f.store.write(actor,{...command(),actor}),/Unrecognized key/);
    assert.throws(()=>f.store.write(actor,{...input,import:{...input.import,path:'../private.json'}}));
    const elsewhere=join(f.root,'private.json');writeFileSync(elsewhere,'{}');rmSync(path);symlinkSync(elsewhere,path);
    assert.throws(()=>f.store.write(actor,input),/KNOWLEDGE_IMPORT_SYMLINK/);
    assert.equal(f.store.get(entity),null);assert.equal(f.store.changes().events.length,0);
  }finally{f.close();}
});

test('concurrent processes retrying one request publish one accepted revision and one event',async()=>{
  const f=fixture();try{
    const input=command(),packet=join(f.root,'parallel.json');writeFileSync(packet,JSON.stringify({actor,input,root:f.root,learning:f.learning}));
    const code=`import {readFileSync} from 'node:fs';import {join} from 'node:path';import {BoardStore} from './server/store.ts';import {KnowledgeChangeStore} from './server/knowledge-changes.ts';const p=JSON.parse(readFileSync(process.argv[1],'utf8')),db=new BoardStore(join(p.root,'board.sqlite'));console.log(JSON.stringify(new KnowledgeChangeStore(db.db,p.learning).write(p.actor,p.input)));db.close();`;
    const run=()=>promisify(execFile)(process.execPath,['--import','tsx','-e',code,packet],{cwd:resolve('.')});
    const [one,two]=await Promise.all([run(),run()]);assert.deepEqual(JSON.parse(one.stdout),JSON.parse(two.stdout));
    assert.equal(f.store.changes().events.length,1);
  }finally{f.close();}
});
