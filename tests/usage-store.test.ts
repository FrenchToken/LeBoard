import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { UsageSource } from '../server/usage';
import { AccountLimits } from '../server/account-limits';
import { ClaudeAccountLimits } from '../server/claude-limits';
import type { NativeSessions } from '../server/native-sessions';

test('streamed Claude usage is counted once across refresh/restart, with a partial JSONL append retained',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'board-usage-'));const path=join(dir,'transcript.jsonl'), forkPath=join(dir,'fork.jsonl');const store=new BoardStore(join(dir,'usage.sqlite'));
 const native={references:async()=>[{path,session:{id:'claude:example',provider:'claude'}},{path:forkPath,session:{id:'claude:copied-fork',provider:'claude'}}]} as unknown as NativeSessions;
 const now=new Date().toISOString();const row=(output:number)=>JSON.stringify({type:'assistant',timestamp:now,message:{id:'msg-one',model:'claude-test',usage:{input_tokens:10,cache_read_input_tokens:20,cache_creation_input_tokens:5,output_tokens:output}}});
 try {
  await writeFile(path,row(10)+'\n'+row(20)+'\n');await writeFile(forkPath,row(10)+'\n'+row(20)+'\n');
  let source=new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));let snap=await source.snapshot();assert.equal(snap.days[0].tokens.output,20);assert.equal(snap.days[0].tokens.inputUncached,10);
  source=new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));snap=await source.snapshot();assert.equal(snap.days[0].tokens.output,20);
  const next=row(30);await appendFile(path,next.slice(0,40));source=new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));snap=await source.snapshot();assert.equal(snap.days[0].tokens.output,20);
  await appendFile(path,next.slice(40)+'\n');source=new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));snap=await source.snapshot();assert.equal(snap.days[0].tokens.output,30);assert.equal(snap.agents.length,1);
 }finally{store.close();await rm(dir,{recursive:true,force:true});}
});

test('input-total migration preserves historical Codex totals while marking an unknown write split honestly',async()=>{
 const store=new BoardStore(':memory:');const native={references:async()=>[]} as unknown as NativeSessions;
 try{
  new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
  store.db.exec("DELETE FROM usage_migrations WHERE name='input-total-v1'");
  const old={inputUncached:40,cacheRead:60,cacheWrite:null,output:20,reasoningIncludedInOutput:8};const now=new Date().toISOString();
  store.db.prepare('INSERT INTO usage_events VALUES(?,?,?,?,?,?,?,?,?)').run('old','codex:example','codex','gpt-test',now,'2026-10-13',JSON.stringify(old),0,null);
  new UsageSource(store,native,new AccountLimits(async()=>({})),new ClaudeAccountLimits(async()=>({})));
  const saved=JSON.parse((store.db.prepare('SELECT tokens FROM usage_events WHERE id=?').get('old') as any).tokens);
  assert.equal(saved.inputTotal,100);assert.equal(saved.inputUncached,null);assert.equal(saved.cacheRead,60);assert.equal(saved.cacheWrite,null);assert.equal(saved.output,20);
 }finally{store.close()}
});
