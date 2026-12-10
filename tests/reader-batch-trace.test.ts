import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { ArtifactStore } from '../server/artifacts';
import { ReaderBatchTraces } from '../server/reader-batch-trace';
import { currentRunId, RUN_FILE_ENV, RUN_ID_ENV } from '../server/run-provenance';
import type { FilteredReaderBatch, ReaderObservation } from '../shared/personal-agents';
import type { ArtifactManifest } from '../shared/artifacts';
import './fixtures/private-routines';

const source={provider:'claude' as const,sessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',messageIndex:0,at:'2026-10-29T09:00:00Z'};
const batch:FilteredReaderBatch={batchId:'synthetic-trace-1',messages:[
  {...source,author:'owner',text:'SECRET_MESSAGE_TEXT I could not explain why the worker lost the lease.'},
  {...source,messageIndex:1,at:'2026-10-29T09:01:00Z',author:'assistant',text:'SECRET_MESSAGE_TEXT reply'}]};
const observation:ReaderObservation={id:'observation-1',nature:'difficulty',text:'The learner could not explain the lost lease.',sources:[source]};
const config=[{role:'tutor' as const,directory:'/synthetic/tutor'}];
const page:ArtifactManifest={schema:'master-board.artifact/1',id:'synthetic-lease-page',title:'Worker leases',kind:'course',summary:'Synthetic page.',externalUrl:'https://example.org/leases',creator:null,links:[],conceptIds:['leases'],questions:[],project:'atlas',purpose:'explain',origin:{kind:'work'}} as ArtifactManifest;

function setup(driverWrites:boolean){
  const root=mkdtempSync(join(tmpdir(),'reader-trace-')),db=new BoardStore(join(root,'board.sqlite'));
  const artifacts=new ArtifactStore(db.db,{home:root,dataDir:join(root,'data'),port:47831,demo:true,config:{sessionRoots:[]}} as any);
  const agents=new PersonalAgentRuntime(db.db,config,async(input:any)=>{
    if(driverWrites)artifacts.register(page,undefined,undefined,input.runId);
    return {nativeId:input.nativeId,text:'Synthetic Tutor reply',cost:0.42};
  },{enabled:true,autoPump:false,assertUnowned:async()=>{}});
  const reader=new PersonalReader(db.db,agents,async()=>({observations:[observation]}));
  const traces=new ReaderBatchTraces(db.db,{tutorMode:()=>agents.snapshot('tutor').mode});
  return {root,db,agents,reader,traces,artifacts,async close(){await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}};
}
const states=(t:{steps:{kind:string;state:string}[]})=>Object.fromEntries(t.steps.map(s=>[s.kind,s.state]));

test('a fully linked batch shows every step done, with real ids and the written page',async()=>{
  const f=setup(true);
  try{
    f.reader.register(batch);await f.reader.consume(batch.batchId);await f.agents.pump('tutor');
    const trace=f.traces.trace(batch.batchId);
    assert.deepEqual(states(trace),{read:'done',observations:'done',handoff:'done',tutor:'done',written:'done'});
    const [read,obs,handoff,tutor,written]=trace.steps;
    assert.equal(read.read!.messageCount,2);assert.equal(read.read!.sessionCount,1);assert.equal(read.read!.messages.length,2);
    assert.doesNotMatch(JSON.stringify(trace),/SECRET_MESSAGE_TEXT/,'message text never leaves the Reader store');
    assert.deepEqual(obs.observations!.byKind,{difficulty:1});
    assert.equal(handoff.handoff!.delivery,'processed');assert.equal(handoff.handoff!.eventId,f.reader.receipt(batch.batchId).eventId);
    const run=f.agents.snapshot('tutor').runs[0];assert.equal(tutor.tutor!.runId,run.id);assert.equal(tutor.tutor!.costUsd,0.42);
    assert.equal(written.written!.writes.length,1);assert.equal(written.written!.writes[0].artifactId,page.id);assert.equal(written.written!.writes[0].title,'Worker leases');
    assert.equal(written.written!.writes[0].changed,true);
    const [summary]=f.traces.list();assert.equal(summary.batchId,batch.batchId);assert.equal(summary.state,'done');assert.equal(summary.observationCount,1);
  }finally{await f.close();}
});

test('with the Tutor held in Desktop (manual), its background lane still takes the batch to the end',async()=>{
  const f=setup(true);
  try{
    await f.agents.setMode('tutor',{mode:'manual',requestId:randomUUID()});
    f.reader.register(batch);await f.reader.consume(batch.batchId);await f.agents.pump('tutor');
    const trace=f.traces.trace(batch.batchId);
    assert.equal(trace.tutorMode,'manual');
    assert.deepEqual(states(trace),{read:'done',observations:'done',handoff:'done',tutor:'done',written:'done'});
    assert.doesNotMatch(JSON.stringify(trace.steps),/paused/);
  }finally{await f.close();}
});

test('an older run without write tracking shows "not recorded", never a guessed write',async()=>{
  const f=setup(false);
  try{
    f.reader.register(batch);await f.reader.consume(batch.batchId);await f.agents.pump('tutor');
    // A page registered by hand around the same time carries no run id and must not be linked.
    f.artifacts.register(page);
    let trace=f.traces.trace(batch.batchId);
    assert.equal(trace.steps[4].state,'skipped','a tracked run that wrote nothing says so');
    const run=f.agents.snapshot('tutor').runs[0],raw=f.db.db.prepare('SELECT payload FROM personal_agent_runs WHERE id=?').get(run.id) as {payload:string};
    const {writeLink:_drop,...older}=JSON.parse(raw.payload);f.db.db.prepare('UPDATE personal_agent_runs SET payload=? WHERE id=?').run(JSON.stringify(older),run.id);
    trace=f.traces.trace(batch.batchId);
    assert.equal(trace.steps[4].state,'not-recorded');assert.deepEqual(trace.steps[4].written!.writes,[]);
    // An event processed without a recorded run id is not recorded either.
    f.db.db.prepare('UPDATE personal_agent_events SET run_id=NULL WHERE id=?').run(trace.steps[2].handoff!.eventId);
    trace=f.traces.trace(batch.batchId);
    assert.deepEqual(states(trace),{read:'done',observations:'done',handoff:'done',tutor:'not-recorded',written:'not-recorded'});
  }finally{await f.close();}
});

test('a failed Reader model step and an empty batch show their own states',async()=>{
  const f=setup(false);
  try{
    const failing=new PersonalReader(f.db.db,f.agents,async()=>{throw new Error('model down');});
    failing.register(batch);await assert.rejects(failing.consume(batch.batchId));await failing.shutdown();
    assert.deepEqual(states(f.traces.trace(batch.batchId)),{read:'done',observations:'failed',handoff:'pending',tutor:'pending',written:'pending'});
    const empty=new PersonalReader(f.db.db,f.agents,async()=>({observations:[]}));
    const other={...batch,batchId:'synthetic-trace-2'};empty.register(other);await empty.consume(other.batchId);await empty.shutdown();
    assert.deepEqual(states(f.traces.trace(other.batchId)),{read:'done',observations:'done',handoff:'skipped',tutor:'skipped',written:'skipped'});
    assert.throws(()=>f.traces.trace('missing'),/READER_BATCH_NOT_FOUND/);
  }finally{await f.close();}
});

test('run id comes from the env variable or the live run file, and only a valid id counts',()=>{
  const root=mkdtempSync(join(tmpdir(),'run-provenance-')),file=join(root,'run.json'),id=randomUUID();
  try{
    assert.equal(currentRunId({}),null);
    assert.equal(currentRunId({[RUN_ID_ENV]:id}),id);
    assert.equal(currentRunId({[RUN_ID_ENV]:'not-a-uuid'}),null);
    writeFileSync(file,JSON.stringify({runId:id}));assert.equal(currentRunId({[RUN_FILE_ENV]:file}),id);
    writeFileSync(file,JSON.stringify({runId:null}));assert.equal(currentRunId({[RUN_FILE_ENV]:file}),null,'between runs a live process records nothing');
    assert.equal(currentRunId({[RUN_FILE_ENV]:join(root,'missing.json')}),null);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('the artifacts CLI records the run id with the revision only when the env variable is set',()=>{
  const root=mkdtempSync(join(tmpdir(),'artifacts-cli-run-')),data=join(root,'data'),manifestPath=join(root,'manifest.json');
  mkdirSync(data);writeFileSync(join(data,'config.json'),JSON.stringify({projects:[page.project]}));writeFileSync(manifestPath,JSON.stringify(page));
  const run=(env:NodeJS.ProcessEnv,manifest=manifestPath)=>spawnSync(process.execPath,['--import','tsx','scripts/artifacts.ts','register',manifest,'--original'],
    {encoding:'utf8',env:{...process.env,MASTER_BOARD_DATA_DIR:data,MASTER_BOARD_DEMO:'',[RUN_ID_ENV]:'',[RUN_FILE_ENV]:'',...env},timeout:30_000});
  try{
    let r=run({});assert.equal(r.status,0,r.stderr);
    const id=randomUUID(),second=join(root,'manifest-2.json');writeFileSync(second,JSON.stringify({...page,title:'Worker leases, revised'}));
    r=run({[RUN_ID_ENV]:id},second);assert.equal(r.status,0,r.stderr);
    const db=new DatabaseSync(join(data,'board.sqlite'),{readOnly:true});
    try{
      const rows=db.prepare('SELECT run_id,artifact_id,revision,changed FROM artifact_run_writes').all() as any[];
      assert.equal(rows.length,1);assert.equal(rows[0].run_id,id);assert.equal(rows[0].changed,1);
      const current=db.prepare('SELECT revision,payload FROM artifacts WHERE id=?').get(page.id) as {revision:string;payload:string};
      assert.equal(rows[0].revision,current.revision);assert.doesNotMatch(current.payload,new RegExp(id),'the manifest stays unchanged');
    }finally{db.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Astra: a batch whose observation has a private theme is hidden from the list, unreachable by id, and its text never appears',async()=>{
  const f=setup(false);
  try{
    const privateObs={...observation,id:'observation-private',text:'PRIVATE_OBS_TEXT the learner mentions a plixmo appointment.'};
    const privateReader=new PersonalReader(f.db.db,f.agents,async()=>({observations:[privateObs]}));
    const hidden={...batch,batchId:'synthetic-private'};privateReader.register(hidden);await privateReader.consume(hidden.batchId);await privateReader.shutdown();
    f.reader.register(batch);await f.reader.consume(batch.batchId);
    assert.deepEqual(f.traces.list().map(b=>b.batchId),[batch.batchId]);
    assert.throws(()=>f.traces.trace(hidden.batchId),/READER_BATCH_NOT_FOUND/);
    const {createApi}=await import('../server/app');
    const app=createApi({runtime:{port:47831,demo:true,config:{sessionRoots:[]}},store:f.db,personalAgents:f.agents} as any);
    const list=await app.request('/api/workflows/reader/batches'),byId=await app.request(`/api/workflows/reader/batches/${hidden.batchId}/trace`);
    const missing=await app.request('/api/workflows/reader/batches/never-existed/trace');
    assert.equal(list.status,200);assert.equal(byId.status,404);
    const listBody=await list.text(),byIdBody=await byId.text();
    assert.equal(byIdBody,await missing.text(),'a hidden batch answers like a missing one');
    for(const body of [listBody,byIdBody])assert.doesNotMatch(body,/PRIVATE_OBS_TEXT|plixmo|synthetic-private/);
  }finally{await f.close();}
});

test('Astra: revisions a run recorded stay visible when the run is interrupted, and the step is never done',async()=>{
  const root=mkdtempSync(join(tmpdir(),'reader-trace-interrupt-')),path=join(root,'board.sqlite'),db=new BoardStore(path);
  const artifacts=new ArtifactStore(db.db,{home:root,dataDir:join(root,'data'),port:47831,demo:true,config:{sessionRoots:[]}} as any);
  let registered!:()=>void;const wrote=new Promise<void>(r=>{registered=r;});
  const agents=new PersonalAgentRuntime(db.db,config,async(input:any)=>{
    artifacts.register(page,undefined,undefined,input.runId);registered();
    return await new Promise<never>((_,reject)=>input.signal.addEventListener('abort',()=>reject(new Error('stopped')),{once:true}));
  },{enabled:true,autoPump:false,assertUnowned:async()=>{}});
  const reader=new PersonalReader(db.db,agents,async()=>({observations:[observation]}));
  let other:BoardStore|null=null,recovered:PersonalAgentRuntime|null=null;
  try{
    reader.register(batch);await reader.consume(batch.batchId);void agents.pump('tutor').catch(()=>{});await wrote;
    // The Board process dies mid-run: a new runtime finds a dead owner and marks the run interrupted.
    other=new BoardStore(path);recovered=new PersonalAgentRuntime(other.db,config,async()=>{throw new Error('no rerun');},{ownerAlive:()=>false,autoPump:false});
    const run=recovered.snapshot('tutor').runs[0];assert.equal(run.error,'PERSONAL_RUN_INTERRUPTED');
    assert.equal(db.db.prepare('SELECT count(*) n FROM artifact_run_writes').get()!.n,1);
    const step=new ReaderBatchTraces(other.db).trace(batch.batchId).steps[4];
    assert.notEqual(step.state,'done');assert.equal(step.written!.writes.length,1);assert.equal(step.written!.writes[0].artifactId,page.id);
    assert.match(step.reason,/1 revision recorded; processing interrupted/);
  }finally{await recovered?.shutdown();other?.close();await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});
