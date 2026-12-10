import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,appendFile,rm } from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DiagnosticsSource,initialDiagnosticState,parseDiagnosticLine,errorCategory} from '../server/diagnostics';
import {BoardStore} from '../server/store';
import {UsageSource} from '../server/usage';
import {AccountLimits} from '../server/account-limits';
import {ClaudeAccountLimits} from '../server/claude-limits';
import type {NativeSessions} from '../server/native-sessions';
import type {LocalReference} from '../server/native-sessions';

const codex=(type:string,at:string,p:any={})=>({type:'event_msg',timestamp:at,payload:{type,...p}});
test('native turn duration and errors use the declared model, while rerouted turn duration stays unattributed',()=>{
 const state=initialDiagnosticState();
 parseDiagnosticLine('codex',codex('task_started','2026-10-13T10:00:00Z',{turn_id:'a'}),state,0);
 parseDiagnosticLine('codex',{type:'turn_context',timestamp:'2026-10-13T10:00:01Z',payload:{model:'model-a',turn_id:'a'}},state,1);
 const errors=parseDiagnosticLine('codex',codex('stream_error','2026-10-13T10:00:02Z',{codex_error_info:{http_connection_failed:{http_status_code:429}},message:'PRIVATE ERROR CONTENT'}),state,2);
 assert.equal(errors[0].model,'model-a');assert.equal(errors[0].category,'rateLimit');assert.equal(errors[1].kind,'retry');assert.ok(!JSON.stringify(errors).includes('PRIVATE'));
 parseDiagnosticLine('codex',codex('model_reroute','2026-10-13T10:00:03Z',{to_model:'model-b'}),state,3);
 const done=parseDiagnosticLine('codex',codex('task_complete','2026-10-13T10:00:10Z',{turn_id:'a',duration_ms:9000,error:{codex_error_info:'rate_limit_exceeded'}}),state,4);
 assert.equal(done.length,1);assert.equal(done[0].kind,'finish');assert.equal(done[0].durationMs,9000);assert.equal(done[0].model,null);
 assert.equal(parseDiagnosticLine('codex',codex('error','2026-10-13T10:00:11Z',{codex_error_info:'Unauthorized'}),state,5)[0].model,null);
 assert.equal(errorCategory('InternalServerError'),'provider');assert.equal(errorCategory({status:503,type:'overloaded_error'}),'provider');
});
test('Claude API error does not borrow the previous turn model; repeated response blocks produce one turn duration',()=>{
 const state=initialDiagnosticState();
 parseDiagnosticLine('claude',{type:'user',uuid:'user-a',timestamp:'2026-10-13T10:00:00Z',message:{content:'PRIVATE PROMPT'}},state,0);
 for(let i=0;i<2;i++)parseDiagnosticLine('claude',{type:'assistant',timestamp:'2026-10-13T10:00:01Z',message:{id:'a',model:'claude-test'}},state,i+1);
 const finished=parseDiagnosticLine('claude',{type:'system',subtype:'turn_duration',uuid:'done-a',timestamp:'2026-10-13T10:00:04Z',durationMs:4000},state,3);
 assert.equal(finished[0].model,'claude-test');assert.equal(finished[0].durationMs,4000);
 const next=parseDiagnosticLine('claude',{type:'system',subtype:'api_error',uuid:'error-b',timestamp:'2026-10-13T10:00:06Z',retryInMs:1000,error:{status:503,message:'PRIVATE ERROR'}},state,4);
 assert.equal(next[0].model,null);assert.equal(next[0].category,'provider');assert.equal(next[1].kind,'retry');assert.ok(!JSON.stringify(next).includes('PRIVATE'));
});
test('diagnostic cursors deduplicate restart and copied Claude records without consuming partial appends',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'board-diag-'));const store=new BoardStore(':memory:');
 new UsageSource(store,{references:async()=>[]} as unknown as NativeSessions,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
 const path=join(dir,'native.jsonl'),copy=join(dir,'copy.jsonl');const at=new Date().toISOString();
 const record=JSON.stringify({type:'system',subtype:'turn_duration',uuid:'duration-one',timestamp:at,durationMs:1000});
 const refs=[{path,session:{id:'claude:main',provider:'claude'}},{path:copy,session:{id:'claude:copy',provider:'claude'}}] as LocalReference[];
 try{
  await writeFile(path,record+'\n');await writeFile(copy,record+'\n');
  let source=new DiagnosticsSource(store);await source.ingest(refs);let data=source.snapshot('2026-01-01','2099-01-01');assert.equal(data.diagnostics?.reduce((n,r)=>n+r.finishedTurns,0),1);
  source=new DiagnosticsSource(store);await source.ingest(refs);assert.equal(source.snapshot('2026-01-01','2099-01-01').diagnostics?.[0].finishedTurns,1);
  const next=JSON.stringify({type:'system',subtype:'turn_duration',uuid:'duration-two',timestamp:at,durationMs:2000});await appendFile(path,next.slice(0,50));await source.ingest(refs);assert.equal(source.snapshot('2026-01-01','2099-01-01').diagnostics?.[0].finishedTurns,1);
  await appendFile(path,next.slice(50)+'\n');await source.ingest(refs);data=source.snapshot('2026-01-01','2099-01-01');assert.equal(data.diagnostics?.[0].finishedTurns,2);assert.deepEqual(data.diagnostics?.[0].turnDurationsMs.sort(),[1000,2000]);
 }finally{store.close();await rm(dir,{recursive:true,force:true})}
});

test('capped duration samples cover the whole day rather than retaining only its latest segment',()=>{
 const store=new BoardStore(':memory:');new UsageSource(store,{references:async()=>[]} as unknown as NativeSessions,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
 try{
  const put=store.db.prepare('INSERT INTO diagnostic_events VALUES(?,?,?,?,?,?,?,?,?)');
  for(let i=0;i<1024;i++)put.run('sample-'+i,'codex:sample','codex','model','2026-10-13T10:00:00Z','2026-10-13','finish',i,null);
  const source=new DiagnosticsSource(store),g=source.snapshot('2026-10-13','2026-10-13').diagnostics![0];
  assert.equal(g.durationSamples,1024);assert.equal(g.turnDurationsMs.length,512);assert.ok(g.turnDurationsMs.some(n=>n<200));assert.ok(g.turnDurationsMs.some(n=>n>800));assert.deepEqual(source.snapshot('2026-10-13','2026-10-13').diagnostics![0].turnDurationsMs,g.turnDurationsMs);
 }finally{store.close()}
});

test('an unrelated terminal event never borrows another turn model or clears its active correlation',()=>{
 const state=initialDiagnosticState();parseDiagnosticLine('codex',codex('task_started','2026-10-13T10:00:00Z',{turn_id:'active'}),state,0);
 parseDiagnosticLine('codex',{type:'turn_context',timestamp:'2026-10-13T10:00:01Z',payload:{turn_id:'active',model:'active-model'}},state,1);
 const other=parseDiagnosticLine('codex',codex('task_complete','2026-10-13T10:00:02Z',{turn_id:'other'}),state,2)[0];
 assert.equal(other.model,null);assert.equal(other.durationMs,null);assert.equal(state.turnId,'active');
 const clockBackwards=parseDiagnosticLine('codex',codex('task_complete','2026-10-13T09:59:59Z',{turn_id:'active'}),state,3)[0];
 assert.equal(clockBackwards.durationMs,null);
});

test('first-token latency is stored only when explicitly reported, preserving zero and unknown model attribution',()=>{
 const finish=(timing:unknown,models:string[]=['model-a'])=>{
  const state=initialDiagnosticState();
  parseDiagnosticLine('codex',codex('task_started','2026-10-13T10:00:00Z',{turn_id:'t'}),state,0);
  parseDiagnosticLine('codex',{type:'turn_context',timestamp:'2026-10-13T10:00:01Z',payload:{model:models[0],turn_id:'t'}},state,1);
  if(models[1])parseDiagnosticLine('codex',codex('model_reroute','2026-10-13T10:00:02Z',{to_model:models[1]}),state,2);
  return parseDiagnosticLine('codex',codex('task_complete','2026-10-13T10:00:10Z',{turn_id:'t',duration_ms:10000,time_to_first_token_ms:timing}),state,3);
 };
 const reported=finish(1200);
 assert.equal(reported.find(e=>e.kind==='first-token')?.durationMs,1200);
 assert.equal(reported.find(e=>e.kind==='first-token')?.model,'model-a');
 assert.equal(finish(0).find(e=>e.kind==='first-token')?.durationMs,0);
 for(const missing of [undefined,null,-1,'1200',Infinity])assert.ok(!finish(missing).some(e=>e.kind==='first-token'));
 assert.equal(finish(1200,['model-a','model-b']).find(e=>e.kind==='first-token')?.model,null);
});

test('native timing survives cursor restarts without inventing generation speed or doubling finished turns',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'board-timing-')),store=new BoardStore(':memory:');
 new UsageSource(store,{references:async()=>[]} as unknown as NativeSessions,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
 const path=join(dir,'timing.jsonl');
 try{
  await writeFile(path,[codex('task_started','2026-10-13T10:00:00Z',{turn_id:'timed'}),{type:'turn_context',timestamp:'2026-10-13T10:00:01Z',payload:{model:'model',turn_id:'timed'}},codex('task_complete','2026-10-13T10:00:10Z',{turn_id:'timed',time_to_first_token_ms:500})].map(r=>JSON.stringify(r)).join('\n')+'\n');
  const refs=[{path,session:{id:'codex:timing',provider:'codex'}}] as LocalReference[];
  await new DiagnosticsSource(store).ingest(refs);const source=new DiagnosticsSource(store);await source.ingest(refs);
  const data=source.snapshot('2026-10-13','2026-10-13').diagnostics![0];
  assert.equal(data.finishedTurns,1);assert.equal(data.durationSamples,1);assert.deepEqual(data.firstTokenMs,[500]);assert.equal(data.firstTokenSamples,1);
  assert.equal(data.intervalSamples,0);assert.deepEqual(data.intervalRates,[]);
 }finally{store.close();await rm(dir,{recursive:true,force:true})}
});

test('backfilled explicit reroutes repair old model attribution without changing tokens or other sessions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'board-reroute-')),store=new BoardStore(':memory:');
 new UsageSource(store,{references:async()=>[]} as unknown as NativeSessions,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
 const at='2026-10-13T10:00:03Z',path=join(dir,'codex.jsonl'),tokens=JSON.stringify({output:12,inputTotal:100});
 try{
  for(const sid of ['codex:one','codex:other'])store.db.prepare('INSERT INTO usage_events VALUES(?,?,?,?,?,?,?,?,?)').run(sid,sid,'codex','requested',at,'2026-10-13',tokens,0,null);
  await writeFile(path,[codex('task_started','2026-10-13T10:00:00Z',{turn_id:'t'}),{type:'turn_context',timestamp:'2026-10-13T10:00:01Z',payload:{model:'requested',turn_id:'t'}},codex('model_reroute','2026-10-13T10:00:02Z',{to_model:'reported'}),codex('token_count',at)].map(r=>JSON.stringify(r)).join('\n')+'\n');
  await new DiagnosticsSource(store).ingest([{path,session:{id:'codex:one',provider:'codex'}} as LocalReference]);
  const own=store.db.prepare('SELECT model,tokens FROM usage_events WHERE id=?').get('codex:one') as any;
  assert.equal(own.model,'reported');assert.equal(own.tokens,tokens);assert.equal((store.db.prepare('SELECT model FROM usage_events WHERE id=?').get('codex:other') as any).model,'requested');
 }finally{store.close();await rm(dir,{recursive:true,force:true})}
});
