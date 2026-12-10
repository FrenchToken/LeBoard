import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BoardStore} from '../server/store';
import {PersonalAgentRuntime,PersonalAgentError} from '../server/personal-agent-runtime';
import {runClaudeTask,claudeTaskCommand} from '../server/personal-agent-native';
import {ManagedInput,type ManagedInputLease} from '../server/managed-input';
import {WorkflowSettingsSchema} from '../server/workflow-settings';

test('native policy keeps the same Tutor identity beyond prior time, cost and context thresholds while accounting for usage',async()=>{
 const root=mkdtempSync(join(tmpdir(),'native-role-policy-')),store=new BoardStore(':memory:');let at=new Date().setUTCHours(11,0,0,0),lease:ManagedInputLease|undefined;const identities:string[]=[];
 const managed=new ManagedInput({home:root,dataDir:root,demo:false,port:47831,config:{sessionRoots:[]}},store.db,{now:()=>at,alive:()=>true});
 const roles=new PersonalAgentRuntime(store.db,[{role:'tutor',directory:root,limitPolicy:'native',maxTimeMs:1,maxBudgetUsd:0.01,maxTurns:1}],async input=>{
  identities.push(input.nativeId);assert.equal(input.limitPolicy,'native');input.onSession(input.nativeId);input.onProcess(987654);
  const before=store.db.prepare('SELECT expires FROM managed_input_capabilities WHERE run_id=?').get(roles.snapshot('tutor').lastRun!.id) as {expires:number};
  at+=60_000;lease!.renew!();const after=store.db.prepare('SELECT expires FROM managed_input_capabilities WHERE run_id=?').get(roles.snapshot('tutor').lastRun!.id) as {expires:number};assert.ok(after.expires>before.expires);
  await new Promise(r=>setTimeout(r,15));assert.equal(input.signal.aborted,false);
  return {nativeId:input.nativeId,text:'Completed',cost:5,usage:{sessionTotalUsd:5,baselineUsd:0,costScope:'fresh-session',contextTokens:800000,inputTokens:10,outputTokens:1}};
 },{enabled:true,autoPump:false,now:()=>at,prepareInput:async(run,ms)=>{assert.equal(ms,null);lease=await managed.prepare(run,ms);return lease;}});
 try{
  for(let i=0;i<2;i++){roles.humanMessage('tutor',{requestId:randomUUID(),text:'Synthetic request'});await roles.pump('tutor');}
  assert.equal(identities[0],identities[1]);const view=roles.snapshot('tutor');assert.equal(view.sessions?.length,1);assert.equal(view.lastRun?.limitPolicy,'native');assert.equal(view.lastRun?.limits,undefined);assert.equal(view.budget?.reportedUsd,10);assert.equal(view.budget?.maxBudgetPerDay,null);
  assert.throws(()=>lease!.renew!(),/MANAGED_RUN_NOT_ACTIVE/);
 }finally{await roles.shutdown();store.close();rmSync(root,{recursive:true,force:true});}
});

test('native CLI policy omits Board caps and completes after more steps and time than legacy values',async()=>{
 const root=mkdtempSync(join(tmpdir(),'native-cli-policy-')),bin=join(root,'bin'),trace=join(root,'args.json');mkdirSync(bin);
 writeFileSync(join(bin,'claude'),`#!${process.execPath}\nconst fs=require('node:fs'),a=process.argv.slice(2),id=a[a.indexOf('--session-id')+1],model=a[a.indexOf('--model')+1];let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(trace)},JSON.stringify(a));setTimeout(()=>{const out=x=>console.log(JSON.stringify(x));out({type:'system',subtype:'init',session_id:id,model});for(let i=0;i<3;i++)out({type:'assistant',message:{id:'m'+i,model,content:[{type:'text',text:'Step '+i}]}});out({type:'result',is_error:false,result:'Completed',total_cost_usd:3});},40);});\n`,{mode:0o700});
 const old=process.env.PATH;process.env.PATH=bin;
 try{
  const input={directory:root,nativeId:randomUUID(),model:'claude-opus-5-5' as const,prompt:'Synthetic',signal:new AbortController().signal,maxTimeMs:5,maxBudgetUsd:0.01,maxTurns:1,noTools:true,limitPolicy:'native' as const};
  assert.ok(!claudeTaskCommand(input).includes('--max-turns'));assert.ok(!claudeTaskCommand(input).includes('--max-budget-usd'));
  const result=await runClaudeTask(input);assert.equal(result.nativeId,input.nativeId);assert.equal(result.diagnostic.limitReached,null);assert.ok(!JSON.parse(readFileSync(trace,'utf8')).includes('--max-turns'));
 }finally{if(old===undefined)delete process.env.PATH;else process.env.PATH=old;rmSync(root,{recursive:true,force:true});}
});

test('explicit stop still interrupts a native-policy role and cannot target a later run by a stale ID',async()=>{
 const store=new BoardStore(':memory:');let entered!:()=>void;const ready=new Promise<void>(r=>entered=r);
 const roles=new PersonalAgentRuntime(store.db,[{role:'tutor',directory:'/synthetic',limitPolicy:'native'}],async input=>{
  entered();await new Promise<void>((_,reject)=>input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true}));return {nativeId:input.nativeId,text:'unreachable'};
 },{enabled:true,autoPump:false});
 try{
  roles.humanMessage('tutor',{requestId:randomUUID(),text:'Wait'});const work=roles.pump('tutor');await ready;const id=roles.snapshot('tutor').activeRunId!;
  assert.throws(()=>roles.stop('tutor',randomUUID()),/PERSONAL_RUN_CHANGED/);assert.equal(roles.snapshot('tutor').status,'running');
  roles.stop('tutor',id);await work;assert.equal(roles.snapshot('tutor').lastRun?.error,'PERSONAL_RUN_STOPPED');
 }finally{await roles.shutdown();store.close();}
});

test('native policy does not disguise a remaining Board daily cap',()=>{
 const config={enabled:true,provider:'claude',model:'claude-opus-5-5',effort:'high',schedule:{kind:'manual'},limits:{kind:'claude',policy:'native',maxBudgetPerDay:null,human:{maxBudgetUsd:4,maxTurns:60,maxTimeMs:900000},automatic:{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180000}}};
 assert.equal(WorkflowSettingsSchema.parse(config).limits.kind,'claude');assert.equal(WorkflowSettingsSchema.safeParse({...config,limits:{...config.limits,maxBudgetPerDay:70}}).success,false);
});

test('stopping an older retry cannot interrupt the human response now running',async()=>{
 const store=new BoardStore(':memory:');let calls=0,entered!:()=>void,release!:()=>void,currentSignal:AbortSignal|undefined;
 const ready=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r);
 const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic'}],async input=>{
  if(++calls===1)throw new PersonalAgentError('PERSONAL_NATIVE_FAILED',409,{exitCode:1,signal:null,lastErrorLine:'ECONNRESET',limitReached:null});
  currentSignal=input.signal;input.onProcess(process.pid);entered();await wait;return {nativeId:input.nativeId,text:'Human response'};
 },{enabled:true,autoPump:false});
 try{
  roles.enqueue('coach',{type:'evidence',source:'fixture',key:'old',payload:{}});await roles.pump('coach');const retry=roles.snapshot('coach').lastRun!;assert.equal(retry.status,'retrying');
  roles.humanMessage('coach',{requestId:randomUUID(),text:'Human priority'});const running=roles.pump('coach');await ready;
  assert.ok(roles.ownedNativePids(roles.snapshot('coach').nativeId).has(process.pid));
  roles.stop('coach',retry.id);assert.equal(currentSignal!.aborted,false);release();await running;
  assert.equal(roles.snapshot('coach').lastRun?.reply,'Human response');assert.equal(roles.ownedNativePids(roles.snapshot('coach').nativeId).size,0);
 }finally{release();await roles.shutdown();store.close();}
});

test('bounded role turns also keep one native conversation across old context and cost thresholds',async()=>{
 const store=new BoardStore(':memory:');const ids:string[]=[];
 const roles=new PersonalAgentRuntime(store.db,[{role:'coach',directory:'/synthetic',maxBudgetUsd:8}],async input=>{
  ids.push(input.nativeId);assert.equal(input.maxBudgetUsd,8);
  return {nativeId:input.nativeId,text:'Completed',cost:4,usage:{sessionTotalUsd:4,baselineUsd:0,costScope:'fresh-session',contextTokens:180000,inputTokens:1,outputTokens:1}};
 },{enabled:true,autoPump:false});
 try{
  const id=roles.snapshot('coach').nativeId,row=store.db.prepare("SELECT payload FROM personal_agents WHERE role='coach'").get() as {payload:string};
  store.db.prepare("UPDATE personal_agents SET payload=? WHERE role='coach'").run(JSON.stringify({...JSON.parse(row.payload),rotationPending:'context-limit'}));
  for(let n=0;n<3;n++){roles.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic '+n});await roles.pump('coach');}
  assert.deepEqual(ids,[id,id,id]);assert.equal(roles.snapshot('coach').sessions?.length,1);assert.equal(roles.snapshot('coach').lastRun?.rotation,undefined);
  assert.equal(roles.snapshot('coach').budget?.reportedUsd,12);
 }finally{await roles.shutdown();store.close();}
});
