/** Explicit opt-in. Native provider calls use synthetic data, an isolated store and no tools. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { runClaudeTask } from '../server/personal-agent-native';
import { PersonalReader } from '../server/personal-reader';
import { lunaReaderModel } from '../server/reader-native';
import type { PersonalAgentDriver } from '../server/personal-agent-runtime';

if(!process.argv.includes('--run-native'))throw new Error('Pass --run-native for isolated native qualification.');
mkdirSync('.local',{recursive:true});const root=mkdtempSync(join(process.cwd(),'.local','agents-v2-qualification-')),path=join(root,'board.sqlite');
let db=new BoardStore(path),entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
const calls:{events:string[];nativeId:string;pid:number|null}[]=[];let current=0,peak=0;
const driver:PersonalAgentDriver=async input=>{
  const call={events:input.events.map(e=>e.type),nativeId:input.nativeId,pid:null as number|null};calls.push(call);current++;peak=Math.max(peak,current);
  try{return await runClaudeTask({...input,directory:join(root,'coach'),model:'claude-opus-5-5',noTools:true,maxBudgetUsd:0.5,maxTurns:2,
    prompt:'[SYSTEM NOTIFICATION] Synthetic La Régie transport qualification. No learner attempt or real work. Reply only: ACK '+input.events.map(e=>e.type).join(', '),
    onProcess:pid=>{call.pid=pid;input.onProcess(pid);if(calls.length===1)entered();},onSession:input.onSession});}
  finally{current--;}
};
const configs=[{role:'coach' as const,directory:join(root,'coach')},{role:'tutor' as const,directory:join(root,'tutor')}],options={enabled:true,autoPump:false};
let runtime=new PersonalAgentRuntime(db.db,configs,driver,options);let reader:PersonalReader|undefined;
const report:Record<string,unknown>={synthetic:true,root,startedAt:new Date().toISOString()};
try{
  if(!process.argv.includes('--reader-only')){
  runtime.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic first human message'});const first=runtime.pump('coach');await started;
  const evidence={type:'evidence' as const,source:'qualification',key:'proof',payload:{id:'synthetic-proof'}};
  const one=runtime.enqueue('coach',evidence);assert.equal(runtime.enqueue('coach',evidence).id,one.id);
  runtime.enqueue('coach',{type:'important-news',source:'qualification',key:'news',payload:{id:'synthetic-news'}});
  runtime.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic next human message'});
  await first;assert.equal(runtime.snapshot('coach').lastRun?.status,'completed');
  await runtime.pump('coach');assert.deepEqual(calls[1].events,['human-message']);assert.equal(runtime.snapshot('coach').lastRun?.status,'completed');
  const nativeId=runtime.snapshot('coach').nativeId;await runtime.shutdown();db.close();db=new BoardStore(path);
  runtime=new PersonalAgentRuntime(db.db,configs,driver,options);await runtime.pump('coach');
  assert.deepEqual(calls[2].events,['evidence','important-news']);assert.equal(runtime.snapshot('coach').lastRun?.status,'completed');
  assert.equal(runtime.snapshot('coach').nativeId,nativeId);assert.equal(peak,1);assert.equal(runtime.snapshot('coach').events.length,4);
  report.lot1={status:'passed',calls,peakNativeTurns:peak,events:runtime.snapshot('coach').events.map(e=>({id:e.id,state:e.state}))};
  console.log(JSON.stringify({lot:1,status:'passed',nativeTurns:calls.length,peakNativeTurns:peak}));
  }
  let modelCalls=0;const nativeModel=lunaReaderModel(join(root,'reader'));
  reader=new PersonalReader(db.db,runtime,async input=>{modelCalls++;return nativeModel(input);},{afterObserved:()=>{throw new Error('QUALIFICATION_STOP_AFTER_OBSERVATIONS');}});
  // Fictional content inside this isolated fixture, never written to a learner journal.
  const batch={batchId:'qualification-'+randomUUID(),messages:[{provider:'claude',sessionId:randomUUID(),messageIndex:0,at:new Date().toISOString(),author:'owner',text:"J'ai tenté l'exercice Python sur les dictionnaires. Je n'ai pas compris pourquoi l'assertion échoue après la copie. Je bloque encore sur la différence entre une copie et une référence."}]};
  reader.register(batch);const firstRead=reader.consume(batch.batchId);const duplicate=await reader.consume(batch.batchId);assert.equal(duplicate.state,'exported');
  await assert.rejects(firstRead,/QUALIFICATION_STOP_AFTER_OBSERVATIONS/);assert.equal(reader.receipt(batch.batchId).state,'observed');await reader.shutdown();
  reader=new PersonalReader(db.db,runtime,async()=>{throw new Error('Native model must not run twice');});
  const delivered=await reader.consume(batch.batchId);assert.equal(delivered.state,'delivered');assert.ok(delivered.observations?.length,'The native delivery qualification requires a nonempty observation');
  assert.ok(delivered.eventId,'The native delivery qualification requires a Tutor queue receipt');
  assert.equal((await reader.consume(batch.batchId)).eventId,delivered.eventId);assert.equal(modelCalls,1);
  assert.equal(runtime.snapshot('tutor').events.filter(e=>e.type==='reader-observations').length,1);
  report.lot2={status:'passed',model:'gpt-6-luna',effort:'max',modelCalls,batchId:batch.batchId,eventId:delivered.eventId,observations:delivered.observations?.length,budget:reader.budget()};
  console.log(JSON.stringify({lot:2,status:'passed',model:'gpt-6-luna',effort:'max',modelCalls,observations:delivered.observations?.length,budget:reader.budget()}));
  report.status='passed';
}catch(error){report.status='failed';report.error=error instanceof Error?error.message:'unknown';process.exitCode=1;console.error(JSON.stringify({status:'failed',error:report.error}));}
finally{await reader?.shutdown();await runtime.shutdown();db.close();report.finishedAt=new Date().toISOString();writeFileSync(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({report:join(root,'report.json'),status:report.status}));}
