import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { readerCodexCommand } from '../server/reader-native';
import type { FilteredReaderBatch, ReaderObservation } from '../shared/personal-agents';

const source={provider:'claude' as const,sessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',messageIndex:0,at:'2026-10-25T10:00:00Z'};
const batch:FilteredReaderBatch={batchId:'synthetic-batch-1',messages:[{...source,author:'owner',text:'I tried the bounded test and could not explain the result.'}]};
const observation:ReaderObservation={id:'observation-1',nature:'difficulty',text:'The learner reports difficulty explaining the test result.',sources:[source]};
const config=[{role:'tutor' as const,directory:'/synthetic/tutor'}];
const driver=async (input:any)=>({nativeId:input.nativeId,text:'Synthetic'});

test('LOT 2: night and wake share one batch; observations survive interruption before one Tutor delivery',async()=>{
  const root=mkdtempSync(join(tmpdir(),'agents-v2-reader-')),path=join(root,'board.sqlite');let db=new BoardStore(path);
  let agents=new PersonalAgentRuntime(db.db,config,driver),calls=0,release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  let reader=new PersonalReader(db.db,agents,async()=>{calls++;await wait;return {observations:[observation]};},{afterObserved:()=>{throw new Error('Synthetic interruption after durable observations');}});
  try{
    reader.register(batch);const night=reader.consume(batch.batchId);
    const otherDb=new BoardStore(path),otherAgents=new PersonalAgentRuntime(otherDb.db,config,driver);
    const wake=new PersonalReader(otherDb.db,otherAgents,async()=>{calls++;throw new Error('duplicate model call');});
    assert.equal((await wake.consume(batch.batchId)).state,'exported');assert.equal(calls,1);
    release();await assert.rejects(night,/Synthetic interruption/);assert.equal(reader.receipt(batch.batchId).state,'observed');
    await wake.shutdown();await otherAgents.shutdown();otherDb.close();await reader.shutdown();await agents.shutdown();db.close();
    db=new BoardStore(path);agents=new PersonalAgentRuntime(db.db,config,driver);reader=new PersonalReader(db.db,agents,async()=>{calls++;throw new Error('No model replay after saved observations');});
    const result=await reader.consume(batch.batchId);assert.equal(result.state,'delivered');assert.deepEqual(result.observations,[observation]);
    assert.equal((await reader.consume(batch.batchId)).eventId,result.eventId);assert.equal(calls,1);
    const events=agents.snapshot('tutor').events;assert.equal(events.length,1);assert.equal(events[0].type,'reader-observations');
  }finally{release();await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('a real process exit after observations recovers the owner claim without repeating the extractor',async()=>{
  const root=mkdtempSync(join(tmpdir(),'agents-v2-reader-crash-')),path=join(root,'board.sqlite'),childPath=join(root,'crash.mjs');
  const module=(name:string)=>JSON.stringify(new URL('../server/'+name,import.meta.url).href);
  writeFileSync(childPath,`import {BoardStore} from ${module('store.ts')};\nimport {PersonalAgentRuntime} from ${module('personal-agent-runtime.ts')};\nimport {PersonalReader} from ${module('personal-reader.ts')};\nconst db=new BoardStore(${JSON.stringify(path)});const agents=new PersonalAgentRuntime(db.db,${JSON.stringify(config)},async()=>{throw Error('disabled')});const reader=new PersonalReader(db.db,agents,async()=>(${JSON.stringify({observations:[observation]})}),{afterObserved:()=>process.exit(23)});reader.register(${JSON.stringify(batch)});await reader.consume(${JSON.stringify(batch.batchId)});`);
  // Resolved like any import, so a worktree under the main checkout finds its node_modules (not only a folder that has its own).
  const loader=pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child=spawnSync(process.execPath,['--import',loader,childPath],{encoding:'utf8',timeout:20_000});assert.equal(child.status,23,child.stderr);
  const db=new BoardStore(path),agents=new PersonalAgentRuntime(db.db,config,driver),reader=new PersonalReader(db.db,agents,async()=>{throw new Error('model must not run');});
  try{assert.equal(reader.receipt(batch.batchId).state,'observed');assert.equal((await reader.consume(batch.batchId)).state,'delivered');assert.equal(agents.snapshot('tutor').events.length,1);}
  finally{await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('provenance, batch identity and daily model budget are enforced before delivery',async()=>{
  const db=new BoardStore(':memory:'),agents=new PersonalAgentRuntime(db.db,config,driver);let calls=0;
  const reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[{...observation,nature:'attempt'}]};},{maxCallsPerDay:1,maxTokensPerDay:100_000});
  try{
    reader.register({...batch,messages:batch.messages.map(m=>({...m,author:'assistant'}))});
    assert.throws(()=>reader.register(batch),/BATCH_CONFLICT/);
    await assert.rejects(reader.consume(batch.batchId),/INVALID_PROVENANCE/);assert.equal(agents.snapshot('tutor').pendingCount,0);
    const next={...batch,batchId:'synthetic-batch-2'};reader.register(next);await assert.rejects(reader.consume(next.batchId),/DAILY_CALL_BUDGET/);assert.equal(calls,1);
    assert.throws(()=>reader.register({...batch,batchId:'raw',messages:[{...batch.messages[0],raw:{private:'not accepted'}}]}));
  }finally{await reader.shutdown();await agents.shutdown();db.close();}
});

test('Luna uses the native Codex CLI with no action tools and effort max',()=>{
  const args=readerCodexCommand({model:'gpt-6-luna',effort:'max'},'/synthetic/answer.json');
  assert.equal(args[args.indexOf('-m')+1],'gpt-6-luna');assert.ok(args.includes('model_reasoning_effort="max"'));
  assert.ok(args.includes('--ignore-user-config'));assert.ok(args.includes('read-only'));assert.ok(args.includes('shell_tool'));assert.ok(args.includes('--ephemeral'));assert.equal(args.at(-1),'-');
});

test('empty input or empty observations finish without waking the Tutor',async()=>{
  const db=new BoardStore(':memory:'),agents=new PersonalAgentRuntime(db.db,config,driver);let calls=0;
  const reader=new PersonalReader(db.db,agents,async()=>{calls++;return {observations:[]};});
  try{reader.register({batchId:'empty',messages:[]});assert.equal((await reader.consume('empty')).state,'delivered');assert.equal(calls,0);
    reader.register(batch);const receipt=await reader.consume(batch.batchId);assert.equal(receipt.state,'delivered');assert.equal(receipt.eventId,null);assert.equal(calls,1);assert.equal(agents.snapshot('tutor').pendingCount,0);
  }finally{await reader.shutdown();await agents.shutdown();db.close();}
});
