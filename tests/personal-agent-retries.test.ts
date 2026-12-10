import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime, PersonalAgentError } from '../server/personal-agent-runtime';
import { runClaudeTask, safeNativeErrorLine } from '../server/personal-agent-native';
import { ManagedInput } from '../server/managed-input';
import type { PersonalRole } from '../shared/personal-agents';

const config=[{role:'coach' as const,directory:'/synthetic'}];
const options={enabled:true,autoPump:false,retryDelaysMs:[10,20] as const};
const failure=()=>new PersonalAgentError('PERSONAL_NATIVE_FAILED',409,{exitCode:1,signal:null,lastErrorLine:'ECONNRESET',limitReached:null});
const heartbeat=(key:string)=>({type:'heartbeat' as const,source:'clock',key,payload:{}});
const deferred=()=>{let resolve!:()=>void,reject!:(error:unknown)=>void;const promise=new Promise<void>((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};};

test('native child exits 1 twice, then succeeds automatically: one result, three causes/receipts and fresh MCP proof',{timeout:60_000},async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.parse('2026-10-25T12:00:00Z')});
  const root=mkdtempSync(join(tmpdir(),'role-retries-')),bin=join(root,'bin'),trace=join(root,'calls.jsonl'),oldPath=process.env.PATH;
  mkdirSync(bin);writeFileSync(join(bin,'claude'),`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2),file=${JSON.stringify(trace)};const calls=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\\n').length:0;const id=args.includes('--resume')?args[args.indexOf('--resume')+1]:args[args.indexOf('--session-id')+1],model=args[args.indexOf('--model')+1];let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{fs.appendFileSync(file,JSON.stringify({args,pid:process.pid})+'\\n');const out=x=>console.log(JSON.stringify(x));out({type:'system',subtype:'init',session_id:id,model});if(calls<2){console.error('ECONNRESET: do not persist synthetic-private-prompt or bearer synthetic-secret');process.exitCode=1;return;}out({type:'assistant',message:{model,content:[{type:'text',text:'One synthetic result'}]}});out({type:'result',is_error:false,result:'One synthetic result',total_cost_usd:0.05});});\n`,{mode:0o700});process.env.PATH=bin;
  const store=new BoardStore(join(root,'board.sqlite')),native=new ManagedInput({home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[]}},store.db);
  let peak=0,active=0;const tokens:string[]=[];
  const runtime=new PersonalAgentRuntime(store.db,[{role:'coach',directory:root}],async input=>{
    active++;peak=Math.max(peak,active);
    const configPath=JSON.parse(readFileSync(input.mcpConfig!,'utf8')).mcpServers.master_board.args.at(-1);tokens.push(JSON.parse(readFileSync(configPath,'utf8')).token);
    try{return await runClaudeTask({...input,prompt:'Synthetic request only',noTools:true});}finally{active--;}
  },{enabled:true,retryDelaysMs:[10,20],prepareInput:(run,ms)=>native.prepare(run,ms)});
  // Await durable attempt completion, not a fixed polling window. Only backoff time is advanced.
  const ended=[deferred(),deferred(),deferred()],pump=runtime.pump.bind(runtime);
  t.mock.method(runtime,'pump',async (role:PersonalRole)=>{
    try{await pump(role);const run=runtime.snapshot(role).lastRun,attempt=run?.attempts?.at(-1);
      if(attempt?.finishedAt&&run?.status!=='running')ended[attempt.number-1]?.resolve();
    }catch(error){ended.forEach(event=>event.reject(error));throw error;}
  });
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic retry qualification'});
    for(let n=0;n<3;n++){
      await ended[n].promise;
      if(n<2){assert.equal(runtime.snapshot('coach').lastRun?.status,'retrying');
        const delay=[10,20][n];t.mock.timers.tick(delay-1);assert.equal(tokens.length,n+1);
        t.mock.timers.tick(1);}
    }
    const state=runtime.snapshot('coach'),run=state.lastRun!,calls=readFileSync(trace,'utf8').trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(peak,1);assert.equal(calls.length,3);assert.equal(state.runs.length,1);assert.equal(run.reply,'One synthetic result');assert.equal(state.events[0].state,'completed');assert.equal(state.status,'idle');assert.equal(run.notice,undefined);
    assert.deepEqual(run.attempts!.map(a=>a.diagnostic?.exitCode),[1,1,0]);assert.deepEqual(run.attempts!.map(a=>a.error),['PERSONAL_NATIVE_FAILED','PERSONAL_NATIVE_FAILED',null]);
    assert.equal(run.attempts![0].diagnostic!.lastErrorLine,'ECONNRESET');assert.ok(!JSON.stringify(state).includes('synthetic-private-prompt'));assert.ok(!JSON.stringify(state).includes('synthetic-secret'));
    assert.ok(calls[1].args.includes('--resume'));assert.ok(calls[2].args.includes('--resume'));assert.equal(new Set(tokens).size,3);
    assert.equal(store.db.prepare('SELECT count(*) n FROM managed_input_capabilities WHERE revoked=0').get()!.n,0);
    await runtime.pump('coach');assert.equal(readFileSync(trace,'utf8').trim().split('\n').length,3);
    console.log(JSON.stringify({qualification:'native-retries',status:'passed',exitCodes:[1,1,0],nativeCalls:3,peakNativeTurns:peak,results:1}));
  }finally{await runtime.shutdown();store.close();if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}
});

test('persistent failures request one human action only after three attempts; heartbeat-only failures are superseded',async()=>{
  for(const human of [false,true]){
    const store=new BoardStore(':memory:');let at=Date.now(),calls=0;
    const runtime=new PersonalAgentRuntime(store.db,config,async()=>{calls++;throw failure();},{...options,now:()=>at});
    try{
      if(human)runtime.humanMessage('coach',{requestId:randomUUID(),text:'Needs a result'});else runtime.enqueue('coach',heartbeat('one'));
      for(let i=0;i<3;i++){
        await runtime.pump('coach');if(i<2){assert.equal(runtime.snapshot('coach').status,'idle');assert.equal(runtime.snapshot('coach').lastRun?.status,'retrying');at+=100;}
      }
      const state=runtime.snapshot('coach');assert.equal(calls,3);assert.equal(state.lastRun!.attempts!.length,3);
      if(human){assert.equal(state.status,'uncertain');assert.equal(state.lastRun?.notice?.action,'retry');assert.match(state.lastRun!.notice!.message,/3 essais.*sortie 1/);}
      else{assert.equal(state.status,'idle');assert.equal(state.lastRun!.status,'resolved');assert.equal(state.lastRun!.resolution,'heartbeat-replaced');assert.equal(state.events[0].state,'superseded');assert.equal(state.lastRun!.notice,undefined);}
      await runtime.pump('coach');assert.equal(calls,3);
    }finally{await runtime.shutdown();store.close();}
  }
});

test('a pending retry survives restart; competing owners admit one attempt and preserve a newer human message priority',async()=>{
  const root=mkdtempSync(join(tmpdir(),'retry-restart-')),path=join(root,'board.sqlite');let db=new BoardStore(path),at=Date.now(),calls=0;
  const events:string[][]=[];const driver=async(input:any)=>{events.push(input.events.map((e:any)=>e.type));calls++;input.onSession(input.nativeId);if(calls===1)throw failure();return {nativeId:input.nativeId,text:'Confirmed '+calls,cost:0.1};};
  let runtime=new PersonalAgentRuntime(db.db,config,driver,{...options,now:()=>at});
  try{
    runtime.enqueue('coach',heartbeat('first'));await runtime.pump('coach');const firstId=runtime.snapshot('coach').lastRun!.id;
    await runtime.shutdown();db.close();at+=100;db=new BoardStore(path);runtime=new PersonalAgentRuntime(db.db,config,driver,{...options,now:()=>at});
    const otherDb=new BoardStore(path),other=new PersonalAgentRuntime(otherDb.db,config,driver,{...options,now:()=>at});
    try{
      runtime.humanMessage('coach',{requestId:randomUUID(),text:'Human before background retry'});
      await Promise.all([runtime.pump('coach'),other.pump('coach')]);assert.equal(calls,2);assert.deepEqual(events[1],['human-message']);
      await Promise.all([runtime.pump('coach'),other.pump('coach')]);assert.equal(calls,3);assert.deepEqual(events[2],['heartbeat']);
      const completed=runtime.snapshot('coach').runs.find(r=>r.id===firstId)!;assert.equal(completed.status,'completed');assert.equal(completed.attempts?.length,2);
      await other.pump('coach');assert.equal(calls,3);
    }finally{await other.shutdown();otherDb.close();}
  }finally{await runtime.shutdown();db.close();rmSync(root,{recursive:true,force:true});}
});

test('a live orphan heartbeat stays fenced without a visible incident; it is replaced only after the child exits',async()=>{
  const db=new BoardStore(':memory:');let alive=true,calls=0;
  let runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;input.onProcess(123456);throw new PersonalAgentError('PERSONAL_RUN_INTERRUPTED');},{...options,ownerAlive:pid=>pid===123456&&alive});
  try{
    runtime.enqueue('coach',heartbeat('old'));await runtime.pump('coach');await runtime.shutdown();
    runtime=new PersonalAgentRuntime(db.db,config,async input=>{calls++;return {nativeId:input.nativeId,text:'New heartbeat'};},{...options,ownerAlive:pid=>pid===123456&&alive});
    runtime.enqueue('coach',heartbeat('new'));await runtime.pump('coach');assert.equal(calls,1);assert.equal(runtime.snapshot('coach').status,'idle');
    await assert.rejects(runtime.setMode('coach',{mode:'manual',requestId:randomUUID()}),/PERSONAL_RUN_BUSY/);
    alive=false;await runtime.pump('coach');await runtime.pump('coach');assert.equal(calls,2);assert.equal(runtime.snapshot('coach').runs.find(r=>r.resolution==='heartbeat-replaced')?.status,'resolved');
  }finally{await runtime.shutdown();db.close();}
});

test('native diagnostics identify limits and sanitize arbitrary stderr content',{timeout:60_000},async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  assert.equal(safeNativeErrorLine('HTTP 429: secret prompt'),'HTTP 429');assert.equal(safeNativeErrorLine('My private answer is here'),'Native CLI diagnostic (content omitted)');
  const root=mkdtempSync(join(tmpdir(),'native-limits-')),bin=join(root,'bin'),oldPath=process.env.PATH;mkdirSync(bin);
  const write=(code:string)=>writeFileSync(join(bin,'claude'),`#!${process.execPath}\n${code}\n`,{mode:0o700});process.env.PATH=bin;
  const input=()=>({directory:root,model:'claude-opus-5-5' as const,nativeId:randomUUID(),prompt:'Private synthetic source',signal:new AbortController().signal,maxTimeMs:1000,maxBudgetUsd:1,maxTurns:1,noTools:true});
  try{
    write("process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'result',subtype:'error_max_budget_usd',is_error:true,total_cost_usd:1}))); ");
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.diagnostic?.limitReached==='cost'&&e.diagnostic.exitCode===0);
    write("console.log(JSON.stringify({type:'assistant'}));console.log(JSON.stringify({type:'assistant'}));setInterval(()=>{},1000);");
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.diagnostic?.limitReached==='steps');
    const ready=deferred();
    write("const args=process.argv.slice(2);process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'system',subtype:'init',session_id:args[args.indexOf('--session-id')+1],model:args[args.indexOf('--model')+1]})));setInterval(()=>{},1000);");
    let settled=false;
    const pending=runClaudeTask({...input(),onSession:()=>ready.resolve()});
    void pending.then(()=>{settled=true;},error=>{settled=true;ready.reject(error);});
    const timedOut=assert.rejects(pending,e=>e instanceof PersonalAgentError&&e.diagnostic?.limitReached==='time'&&e.diagnostic.signal==='SIGTERM');
    await ready.promise;
    t.mock.timers.tick(999);assert.equal(settled,false,'startup and CPU load do not spend the simulated time budget');
    t.mock.timers.tick(1);await timedOut;
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}
});

test('stopping a retry prevents further calls and keeps its original native cause',async()=>{
  const db=new BoardStore(':memory:');let at=Date.now(),calls=0;
  const runtime=new PersonalAgentRuntime(db.db,config,async()=>{calls++;throw failure();},{...options,now:()=>at});
  try{
    runtime.humanMessage('coach',{requestId:randomUUID(),text:'Stop the waiting retry'});await runtime.pump('coach');
    runtime.stop('coach');at+=10000;await runtime.pump('coach');assert.equal(calls,1);
    const run=runtime.snapshot('coach').lastRun!;assert.equal(run.status,'uncertain');assert.equal(run.attempts![0].diagnostic?.exitCode,1);assert.equal(run.attempts![0].error,'PERSONAL_NATIVE_FAILED');
  }finally{await runtime.shutdown();db.close();}
});

test('legacy heartbeat incidents are retired at startup while legacy human work remains protected',async()=>{
  for(const human of [false,true]){
    const db=new BoardStore(':memory:');let runtime=new PersonalAgentRuntime(db.db,config,async()=>{throw failure();},options);
    try{
      if(human)runtime.humanMessage('coach',{requestId:randomUUID(),text:'Unconfirmed historical message'});else runtime.enqueue('coach',heartbeat('legacy'));
      await runtime.pump('coach');const run=runtime.snapshot('coach').lastRun!;
      db.db.prepare("UPDATE personal_agent_runs SET status='uncertain',payload=? WHERE id=?").run(JSON.stringify({...run,status:'uncertain',attempts:undefined,error:'PERSONAL_NATIVE_FAILED'}),run.id);
      db.db.prepare("UPDATE personal_agent_events SET state='uncertain' WHERE run_id=?").run(run.id);
      await runtime.shutdown();runtime=new PersonalAgentRuntime(db.db,config,async()=>{throw Error('Must not replay historical work');},options);
      const state=runtime.snapshot('coach');assert.equal(state.status,human?'uncertain':'idle');assert.equal(state.lastRun?.status,human?'uncertain':'resolved');
      if(!human)assert.equal(state.events[0].state,'superseded');
    }finally{await runtime.shutdown();db.close();}
  }
});

test('a Claude plan limit on an automatic turn settles it once: no uncertain block, its signal waits, the next turn runs (2 Nov Coach)',async()=>{
  const store=new BoardStore(':memory:');let at=Date.now(),calls=0,limit=true;
  const runtime=new PersonalAgentRuntime(store.db,config,async input=>{calls++;if(limit)throw new PersonalAgentError('PERSONAL_PLAN_LIMIT',409,{exitCode:1,signal:null,lastErrorLine:null,limitReached:null});return {nativeId:input.nativeId,text:'Planned'};},{...options,oneThread:true,now:()=>at});
  try{
    runtime.enqueue('coach',{type:'plan-overdue',source:'board-plan',key:'post-1',payload:{title:'Post 1'}});
    await runtime.pump('coach');
    let state=runtime.snapshot('coach');
    assert.equal(calls,1,'a plan limit is not retried at once');
    assert.notEqual(state.status,'uncertain');assert.equal(state.lastRun?.status,'resolved');assert.equal(state.lastRun?.notice,undefined);
    assert.equal(state.events[0].state,'queued','the signal stays to run later');
    await runtime.pump('coach');assert.equal(calls,1,'it waits (an hour, or the plan hold)');
    limit=false;at+=61*60_000;await runtime.pump('coach');
    state=runtime.snapshot('coach');assert.equal(calls,2);assert.equal(state.lastRun?.status,'completed');
  }finally{await runtime.shutdown();store.close();}
});

test('the native runner reports a Claude weekly limit as PERSONAL_PLAN_LIMIT',{timeout:30_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'native-plan-limit-')),bin=join(root,'bin'),oldPath=process.env.PATH;mkdirSync(bin);
  const write=(code:string)=>writeFileSync(join(bin,'claude'),`#!${process.execPath}\n${code}\n`,{mode:0o700});process.env.PATH=bin;
  const input=()=>({directory:root,model:'claude-opus-5-5' as const,nativeId:randomUUID(),prompt:'Synthetic',signal:new AbortController().signal,maxTimeMs:5000,maxBudgetUsd:1,maxTurns:5,noTools:true});
  const limited=(lines:object[])=>`process.stdin.resume();process.stdin.on('end',()=>{for(const l of ${JSON.stringify(lines)})console.log(JSON.stringify(l));process.exit(1);});`;
  try{
    // The shape Claude Code wrote on 2 Nov: a rejected seven_day window and a synthetic assistant message with error rate_limit.
    write(limited([{type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'seven_day',resetsAt:1793656800}},
      {type:'assistant',error:'rate_limit',message:{id:'m1',content:[{type:'text',text:"You've hit your weekly limit · resets 11pm (Europe/Paris)"}]}}]));
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.code==='PERSONAL_PLAN_LIMIT');
    write(limited([{type:'result',subtype:'success',is_error:true,result:"You've hit your weekly limit · resets 11pm (Europe/Paris)"}]));
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.code==='PERSONAL_PLAN_LIMIT');
    // Sol, PR 52: a quota event first, then the final error is an HTTP 500. The last error wins: not a plan limit.
    write(limited([{type:'rate_limit_event',rate_limit_info:{status:'rejected',rateLimitType:'five_hour',resetsAt:1793656800}},
      {type:'assistant',error:'rate_limit',message:{id:'m1',content:[{type:'text',text:"You've hit your session limit"}]}},
      {type:'assistant',error:'server_error',message:{id:'m2',content:[{type:'text',text:'API Error: 500 Internal server error'}]}},
      {type:'result',subtype:'success',is_error:true,result:'API Error: 500 Internal server error'}]));
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.code==='PERSONAL_NATIVE_FAILED');
    write(limited([{type:'result',subtype:'error_during_execution',is_error:true,result:'Internal error'}]));
    await assert.rejects(runClaudeTask(input()),e=>e instanceof PersonalAgentError&&e.code==='PERSONAL_NATIVE_FAILED');
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}
});
