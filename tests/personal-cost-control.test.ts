import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime,PersonalAgentError,type PersonalTurnInput } from '../server/personal-agent-runtime';
import { PersonalAgentBudget } from '../server/personal-agent-budget';
import { runClaudeTask,personalAgentPrompt } from '../server/personal-agent-native';
import { nativeSessionUsage,personalUsage } from '../server/personal-native-usage';
import { AttentionStore } from '../server/attention';
import { WorkflowSettingsRegistry } from '../server/workflow-settings';
import { workflowDefaults } from '../server/workflow-defaults';

const usage=(cost:number,context=1000)=>({sessionTotalUsd:cost,baselineUsd:0,costScope:'fresh-session' as const,contextTokens:context,inputTokens:context,outputTokens:10});
const event=(n:number)=>({type:'reader-observations' as const,source:'reader',key:'batch-'+n,payload:{batchId:'batch-'+n,observations:Array.from({length:12},(_,i)=>({id:'obs-'+i,nature:'explanation',text:'Synthetic explanation '.repeat(50),sources:[{messageId:'message-'+i}]}))}});
const noRole=async()=>{throw Error('No native role in this test');};

test('native session totals become per-call costs; missing/reset totals never become free usage',()=>{
  assert.equal(personalUsage(29.066603745,28.948765945,551699,2,75,true).cost?.toFixed(6),'0.117838');
  assert.equal(personalUsage(0,29,1000,1,2,true).cost,null);
  assert.equal(personalUsage(10,null,1000,1,2,true).cost,null);
  assert.equal(personalUsage(0.15,0,1000,1,2,false).cost,0.15);
});

test('native transport reads the previous cost-state and deduplicates assistant fragments',async()=>{
  const root=mkdtempSync(join(tmpdir(),'personal-native-cost-')),bin=join(root,'bin'),role=join(root,'role'),nativeId=randomUUID(),config=join(root,'claude');
  mkdirSync(bin);mkdirSync(role);const native=join(config,'projects',role.replace(/[^a-zA-Z0-9]/g,'-'));mkdirSync(native,{recursive:true});
  writeFileSync(join(native,nativeId+'.jsonl'),JSON.stringify({type:'cost-state',sessionId:nativeId,totalCostUSD:10})+'\n');
  writeFileSync(join(bin,'claude'),`#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>{const out=x=>console.log(JSON.stringify(x));out({type:'system',subtype:'init',session_id:${JSON.stringify(nativeId)},model:'claude-opus-5-5'});const m={id:'same-message',model:'claude-opus-5-5',usage:{input_tokens:2,cache_creation_input_tokens:20,cache_read_input_tokens:500},content:[{type:'text',text:'Synthetic result'}]};out({type:'assistant',message:m});out({type:'assistant',message:m});out({type:'result',is_error:false,result:'Synthetic result',total_cost_usd:10.5,usage:{input_tokens:22,output_tokens:8}});});\n`,{mode:0o700});
  const oldPath=process.env.PATH,oldConfig=process.env.CLAUDE_CONFIG_DIR;process.env.PATH=bin;process.env.CLAUDE_CONFIG_DIR=config;
  try{
    assert.equal((await nativeSessionUsage(role,nativeId)).cost,10);
    const result=await runClaudeTask({directory:role,nativeId,resume:true,model:'claude-opus-5-5',prompt:'Synthetic',signal:new AbortController().signal,maxTimeMs:30_000,maxBudgetUsd:1,maxTurns:1,noTools:true});
    assert.equal(result.cost,0.5);assert.equal(result.usage.sessionTotalUsd,10.5);assert.equal(result.usage.contextTokens,522);
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;if(oldConfig===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=oldConfig;rmSync(root,{recursive:true,force:true});}
});

test('legacy accounting preserves raw reports and corrects cumulative double counting once',()=>{
  const db=new BoardStore(':memory:');db.db.exec('CREATE TABLE personal_agent_runs(id TEXT PRIMARY KEY,role TEXT,status TEXT,payload TEXT)');
  const budget=new PersonalAgentBudget(db.db),nativeId=randomUUID();
  const add=(id:string,day:string,total:number|null)=>{
    const attempt={id:id+':1',number:1,startedAt:day+'T12:00:00Z',finishedAt:day+'T12:01:00Z',costUsd:total};
    db.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(id,'tutor','completed',JSON.stringify({id,role:'tutor',nativeId,attempts:[attempt]}));
    db.db.prepare('INSERT INTO personal_agent_costs VALUES(?,?,?,?,?,1)').run(attempt.id,'tutor',day,1,total);
  };
  try{
    add('old','2026-10-25',10);add('first','2026-10-26',12);add('retry','2026-10-26',12.2);add('unknown','2026-10-26',null);
    budget.migrateLegacy();budget.migrateLegacy();const snapshot=budget.snapshot('tutor',70,Date.parse('2026-10-26T14:00:00Z'));
    assert.ok(Math.abs(snapshot.reportedUsd-2.2)<1e-9);assert.equal(snapshot.reservedUsd,1);assert.equal(snapshot.unknownCostRuns,1);
    const receipt=JSON.parse((db.db.prepare("SELECT payload FROM personal_agent_cost_receipts WHERE id='retry:1'").get() as any).payload);
    assert.equal(receipt.originalReportedUsd,12.2);assert.ok(Math.abs(receipt.normalizedUsd-0.2)<1e-9);
    assert.equal(db.db.prepare('SELECT count(*) n FROM personal_agent_cost_receipts').get()?.n,4);
  }finally{db.close();}
});

test('a cost limit is not retried; queued real work and its single receipt remain inspectable',async()=>{
  const db=new BoardStore(':memory:');let calls=0;
  const agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:'/synthetic'}],async input=>{
    calls++;input.onCost?.(1.1);input.onUsage?.(usage(1.1));throw new PersonalAgentError('PERSONAL_TURN_BUDGET',409,{exitCode:1,signal:null,lastErrorLine:'Native cost limit',limitReached:'cost'});
  },{enabled:true,autoPump:false,retryDelaysMs:[0,0]});
  try{
    agents.enqueue('tutor',event(1));await agents.pump('tutor');await agents.pump('tutor');
    assert.equal(calls,1);assert.equal(agents.snapshot('tutor').lastRun?.attempts?.length,1);assert.equal(agents.snapshot('tutor').status,'uncertain');
    assert.equal(db.db.prepare('SELECT count(*) n FROM personal_agent_costs').get()?.n,1);
    assert.equal(agents.snapshot('tutor').events[0].state,'uncertain');
  }finally{await agents.shutdown();db.close();}
});

test('persistent role identity keeps the queue and batches 20 reader events without permitting a second writer',async()=>{
  const db=new BoardStore(':memory:'),calls:PersonalTurnInput[]=[];
  let agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:'/synthetic'}],async input=>{
    calls.push(input);input.onSession(input.nativeId);return {nativeId:input.nativeId,text:'Synthetic completion',cost:calls.length===1?3.1:0.2,usage:usage(0.2,calls.length===1?80_000:1000)};
  },{enabled:true,autoPump:false});
  try{
    agents.humanMessage('tutor',{requestId:randomUUID(),text:'Initial synthetic request'});await agents.pump('tutor');const old=agents.snapshot('tutor').nativeId;
    for(let n=0;n<21;n++)agents.enqueue('tutor',event(n));
    await agents.pump('tutor');const current=agents.snapshot('tutor').nativeId;
    assert.equal(current,old);assert.equal(calls[1].resume,true);assert.equal(calls[1].rotation,undefined);assert.equal(calls[1].events.length,20);
    assert.equal(agents.snapshot('tutor').pendingCount,1);assert.equal(agents.historicalRoleOf(old),'tutor');assert.ok(agents.nativeIds().includes(old));
    assert.throws(()=>agents.execution.assertChatAvailable('claude',old),/NATIVE_MANAGED_ELSEWHERE/);assert.equal(agents.snapshot('tutor').sessions?.length,1);
    const prompt=personalAgentPrompt(calls[1]);assert.ok(prompt.length<75_000);assert.equal((prompt.match(/"observationCount":12/g)??[]).length,20);assert.equal((prompt.match(/"id":"obs-11"/g)??[]).length,20);
    await agents.shutdown();agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:'/synthetic',nativeId:old,resume:true}],async input=>{calls.push(input);return {nativeId:input.nativeId,text:'Recovered remaining event',cost:0.1};},{enabled:true,autoPump:false});
    await agents.pump('tutor');assert.equal(calls[2].nativeId,current);assert.equal(calls[2].events.length,1);assert.equal(agents.snapshot('tutor').pendingCount,0);
    assert.equal(agents.snapshot('tutor').events.filter(e=>e.state==='completed').length,22);
  }finally{await agents.shutdown();db.close();}
});

test('Tutor has no timer, Coach defaults to six hours, and existing schedules migrate through the journal',async()=>{
  const root=mkdtempSync(join(tmpdir(),'role-schedules-')),db=new BoardStore(':memory:'),roles=[{role:'coach' as const,directory:root},{role:'tutor' as const,directory:root}];
  const seeds=workflowDefaults(db.db,{home:root,dataDir:root,port:47831,demo:false,config:{sessionRoots:[],personal:{agentsEnabled:true}}},roles),attention=new AttentionStore(db.db);
  assert.deepEqual(seeds.tutor.schedule,{kind:'manual'});assert.deepEqual(seeds.coach.schedule,{kind:'interval',minutes:360,onWake:true});
  seeds.tutor.schedule={kind:'interval',minutes:120,onWake:true};seeds.coach.schedule={kind:'interval',minutes:120,onWake:true};
  let registry=new WorkflowSettingsRegistry(db.db,seeds,attention);db.db.exec('DELETE FROM workflow_settings_migrations');registry=new WorkflowSettingsRegistry(db.db,seeds,attention);
  let agents=new PersonalAgentRuntime(db.db,roles,noRole,{enabled:true,autoPump:false,settings:r=>registry.get(r)});
  try{
    assert.equal(registry.get('tutor').version,2);assert.deepEqual(registry.get('tutor').settings.schedule,{kind:'manual'});assert.deepEqual(registry.get('coach').settings.schedule,{kind:'interval',minutes:360,onWake:true});
    agents.tick();agents.tick();assert.equal(agents.snapshot('tutor').events.length,0);assert.equal(agents.snapshot('tutor').nextWakeAt,null);assert.equal(agents.snapshot('coach').events.length,1);
    const rejected=agents.enqueue('tutor',{type:'heartbeat',source:'old-clock',key:'old',payload:{}});assert.equal(rejected.state,'superseded');
    const runId=randomUUID();db.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(runId,'tutor','retrying',JSON.stringify({id:runId,role:'tutor',nativeId:agents.snapshot('tutor').nativeId,eventIds:[rejected.id],ownerId:'old-owner',ownerPid:0,childPid:null,status:'retrying'}));
    db.db.prepare("UPDATE personal_agent_events SET state='queued',run_id=? WHERE id=?").run(runId,rejected.id);
    await agents.shutdown();agents=new PersonalAgentRuntime(db.db,roles,noRole,{enabled:true,autoPump:false,settings:r=>registry.get(r)});
    assert.equal(agents.snapshot('tutor').lastRun?.status,'resolved');assert.equal(agents.snapshot('tutor').pendingCount,0);
    const again=new WorkflowSettingsRegistry(db.db,seeds,attention);assert.equal(again.get('tutor').version,2);
  }finally{await agents.shutdown();registry.stop();db.close();rmSync(root,{recursive:true,force:true});}
});

test('transient retries and their accumulated cost keep the same native conversation for the following turn',async()=>{
  const db=new BoardStore(':memory:'),ids:string[]=[];let calls=0;
  const agents=new PersonalAgentRuntime(db.db,[{role:'coach',directory:'/synthetic'}],async input=>{
    ids.push(input.nativeId);input.onSession(input.nativeId);input.onCost?.(1.1);
    if(++calls<3)throw new PersonalAgentError('PERSONAL_NATIVE_FAILED');
    return {nativeId:input.nativeId,text:'Recovered',cost:1.1};
  },{enabled:true,autoPump:false,retryDelaysMs:[0,0]});
  try{
    agents.humanMessage('coach',{requestId:randomUUID(),text:'First synthetic turn'});
    for(let i=0;i<3;i++)await agents.pump('coach');assert.equal(new Set(ids).size,1);
    agents.humanMessage('coach',{requestId:randomUUID(),text:'Following turn'});await agents.pump('coach');
    assert.equal(ids[3],ids[0]);assert.equal(agents.snapshot('coach').lastRun?.rotation,undefined);
  }finally{await agents.shutdown();db.close();}
});
