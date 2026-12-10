import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { AttentionStore, AttentionError } from '../server/attention';
import { InputDelivery } from '../server/input-delivery';
import { RequestActions } from '../server/request-actions';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalAgentAnswers } from '../server/personal-agent-answers';
import { ManagedInput, managedHelperDescendsFrom } from '../server/managed-input';
import { reconcileRoleInputIncidents } from '../server/managed-input-recovery';
import { createApi } from '../server/app';
import { CardOwners, ownsCard } from '../server/card-owner';
import { KnowledgeChangeStore } from '../server/knowledge-changes';
import type { Caller } from '../server/attention';

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'managed-input-')),store=new BoardStore(':memory:'),runtime={home:root,dataDir:root,demo:false,port:47831,config:{sessionRoots:[]}};
  let time=Date.now(),childAlive=true,entered=deferred(),release=deferred(),work:Promise<void>|undefined,config:any,configPath='',mcpPath='',inspection:()=>Promise<void>=async()=>{};
  const managed=new ManagedInput(runtime,store.db,{now:()=>time,alive:pid=>childAlive&&pid===42,descendant:async(helper,child)=>{await inspection();return helper===43&&child===42;}});
  const agents=new PersonalAgentRuntime(store.db,[{role:'coach',directory:root,maxTimeMs:60_000},{role:'tutor',directory:root}],async input=>{
    input.onProcess(42);input.onSession(input.nativeId);mcpPath=input.mcpConfig!;configPath=JSON.parse(readFileSync(mcpPath,'utf8')).mcpServers.master_board.args.at(-1);config=JSON.parse(readFileSync(configPath,'utf8'));entered.resolve();await release.promise;return {nativeId:input.nativeId,text:'Synthetic native completion'};
  },{enabled:true,autoPump:false,prepareInput:(run,ms)=>managed.prepare(run,ms)});
  const answers=new PersonalAgentAnswers(store.db,agents);
  const attention=new AttentionStore(store.db,{savedInTransaction:r=>answers.enqueueInTransaction(r),committed:r=>answers.notify(r),collectedInTransaction:r=>answers.collectedInTransaction(r)});
  const delivery=new InputDelivery(root,attention,{autoStart:false,confirm:async()=>{throw new AttentionError('UNCONFIRMED_CALLER',403);}}),globalToken='a'.repeat(64);
  const calendarCalls: { role: string; nativeId: string }[] = [];
  let calendarRead: () => Promise<void> = async () => {};
  let knowledgeRead: () => Promise<void> = async () => {};
  const knowledge=new KnowledgeChangeStore(store.db,root);
  const requestActions=new RequestActions(attention,()=>({state:'disconnected',lastSyncedAt:null,from:null,to:null,error:null}),true);
  const api=createApi({runtime,store,
    noteOutbox:{forAnswers:async()=>[],attachInTransaction:()=>''},questionAnswers:{bundleInTransaction:()=>{}},attention,requestActions,inputDelivery:delivery,cardOwners:new CardOwners(async()=>[],id=>Boolean(agents.historicalRoleOf(id))),
    // The owner path of BoardService.cancelQuestion; the manager path is covered in tests/card-owner.test.ts.
    cancelQuestion:async(caller:Caller,id:string,_reason:string|undefined,beforeWrite?:()=>void)=>{const r=attention.get(id);if(!ownsCard(caller,r.asker.sessionId))throw new AttentionError('QUESTION_OWNER',403);beforeWrite?.();return attention.close(id,r.revision,r.contentHash,'source-cancelled');},personalAgents:agents,personalAgentAnswers:answers,decorateAnswer:(request:import('../shared/attention').InputRequest)=>answers.decorate(request),managedInput:managed,inputCredential:{authenticate:(token:string)=>token===globalToken},knowledge,writeKnowledge:(actor:import('../shared/knowledge-changes').KnowledgeActor,raw:unknown)=>knowledge.write(actor,raw),
    knowledgeActor:async(caller:Caller)=>{await knowledgeRead();return {role:agents.roleOf(caller.parent)??'agent',agentName:'Coach',provider:'claude',nativeSessionId:caller.parent};},
    library:{tree:()=>({revision:null,tree:null,aliases:{}})},
    calendar: { proposePersonal: async (_input: unknown, role: string, nativeId: string, recheck: () => void) => { await calendarRead(); recheck(); calendarCalls.push({ role, nativeId }); return { replayed: false }; } } } as unknown as BoardService);
  const identity=()=>({provider:'claude' as const,parentSessionId:agents.snapshot('coach').nativeId,toolUseId:'toolu_synthetic'});
  const post=(action:string,input:unknown,token=config.token,who=identity(),helper=43)=>api.request('http://127.0.0.1:47831/input-api/'+action,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Master-Board-Input-Version':'2','X-Master-Board-Helper-Pid':String(helper)},body:JSON.stringify({identity:who,input})});
  return {root,store,agents,attention,delivery,answers,managed,api,post,identity,globalToken,calendarCalls,knowledge,setKnowledgeRead:(read:()=>Promise<void>)=>{knowledgeRead=read;},get config(){return config;},get configPath(){return configPath;},get mcpPath(){return mcpPath;},
    setInspection:(read:()=>Promise<void>)=>{inspection=read;},setCalendarRead:(read:()=>Promise<void>)=>{calendarRead=read;},advance:(ms:number)=>{time+=ms;},childDead:()=>{childAlive=false;},
    start:async()=>{entered=deferred();release=deferred();agents.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic request'});work=agents.pump('coach');await entered.promise;},
    finish:async()=>{release.resolve();await work;},
    close:async()=>{release.resolve();await work;await agents.shutdown();delivery.stop();store.close();rmSync(root,{recursive:true,force:true});}};
}

test('C8 stamps a managed actor only through its active owned helper capability',async()=>{
  const f=fixture();try{
    await f.start();const input={action:'apply',requestId:randomUUID(),entity:{kind:'tree-topic',id:'managed-topic'},op:'create',expectedRevision:null,reason:'Accept a synthetic record.',value:{title:'Managed'}};
    assert.equal((await f.post('knowledge/write',input,f.globalToken)).status,403);
    assert.equal((await f.post('knowledge/write',input,f.config.token,f.identity(),999)).status,403);
    assert.equal(f.knowledge.changes().events.length,0);
    const response=await f.post('knowledge/write',input);assert.equal(response.status,200);const result=await response.json();
    assert.deepEqual(result.result.event.actor,{role:'coach',agentName:'Coach',provider:'claude',nativeSessionId:f.identity().parentSessionId});
    await f.finish();assert.equal((await f.post('knowledge/write',input)).status,403);
  }finally{await f.close();}
});

test('C8 rechecks the managed capability after actor metadata resolution and refuses a finished run',async()=>{
  const f=fixture();try{
    await f.start();f.setKnowledgeRead(async()=>{await f.finish();});
    const response=await f.post('knowledge/write',{action:'apply',requestId:randomUUID(),entity:{kind:'tree-topic',id:'late-topic'},op:'create',expectedRevision:null,reason:'Late synthetic record.',value:{title:'Late'}});
    assert.equal(response.status,403);assert.equal(f.knowledge.changes().events.length,0);
  }finally{await f.close();}
});

test('calendar proposals require an active managed role capability, not the global question credential', async () => {
  const f = fixture();
  try {
    await f.start();
    assert.equal((await f.post('calendar-propose', {}, f.globalToken)).status, 403);
    assert.equal((await f.post('calendar-propose', {}, f.config.token, f.identity(), 999)).status, 403);
    assert.equal(f.calendarCalls.length, 0);
    assert.equal((await f.post('calendar-propose', {})).status, 200);
    assert.deepEqual(f.calendarCalls, [{ role: 'coach', nativeId: f.identity().parentSessionId }]);
    await f.finish();
    assert.equal((await f.post('calendar-propose', {})).status, 403);
    assert.equal(f.calendarCalls.length, 1);
  } finally { await f.close(); }
});

test('a managed role finishing during a calendar source read cannot persist a late proposal', async () => {
  const f = fixture();
  try {
    await f.start(); f.setCalendarRead(() => f.finish());
    assert.equal((await f.post('calendar-propose', {})).status, 403);
    assert.equal(f.calendarCalls.length, 0);
  } finally { await f.close(); }
});

test('managed MCP proof publishes without transcript polling; a global caller declaring the same identity is refused',async()=>{
  const f=fixture();try{
    await f.start();const input={requestId:randomUUID(),question:'Synthetic managed question'};
    const response=await f.post('ask',input);assert.equal(response.status,200);const card=await response.json();
    assert.equal(card.asker.sessionId,'claude:'+f.agents.snapshot('coach').nativeId);assert.equal(card.asker.runId,f.agents.snapshot('coach').lastRun!.id);assert.equal(card.asker.attribution,'connection');assert.equal(card.token,undefined);
    assert.equal((await f.post('ask',{...input,requestId:randomUUID()},f.globalToken)).status,403);
    assert.equal((await f.post('ask',{...input,requestId:randomUUID()},f.config.token,{...f.identity(),parentSessionId:f.agents.snapshot('tutor').nativeId})).status,403);
    assert.equal(f.attention.list().length,1);assert.equal((await f.post('ask',input)).status,200);assert.equal(f.attention.list().length,1);
    const snapshot=JSON.stringify([f.agents.all(),f.attention.list(),f.store.db.prepare('SELECT * FROM managed_input_capabilities').all()]);assert.ok(!snapshot.includes(f.config.token));
    assert.equal(statSync(f.configPath).mode&0o777,0o600);assert.equal(statSync(f.mcpPath).mode&0o777,0o600);assert.ok(!readFileSync(f.mcpPath,'utf8').includes(f.config.token));
    const answered=await f.api.request('http://127.0.0.1:47831/api/requests/'+encodeURIComponent(card.id)+'/answer',{method:'POST',headers:{Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local','Content-Type':'application/json'},body:JSON.stringify({requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',text:'Synthetic answer'})});
    assert.equal(answered.status,200);const saved=await answered.json();assert.equal(saved.answer.roleDelivery.state,'queued');
    const event=f.agents.snapshot('coach').events.find(e=>e.type==='decision-answer')!;assert.deepEqual(event.payload,{questionId:card.id,revision:card.revision});
    const collected=await f.post('collect',{questionId:card.id,receiptId:saved.answer.requestId});assert.equal(collected.status,200);assert.ok((await collected.json()).answer.collected);
  }finally{await f.close();}
});

test('proof requires the recorded live child, an owned helper and an unexpired run',async()=>{
  const f=fixture();try{
    await f.start();const input={requestId:randomUUID(),question:'Must remain private'};
    assert.equal((await f.post('ask',input,f.config.token,f.identity(),999)).status,403);assert.equal(f.attention.list().length,0);
    f.childDead();assert.equal((await f.post('ask',input)).status,403);assert.equal(f.attention.list().length,0);
  }finally{await f.close();}
  const expiring=fixture();try{await expiring.start();expiring.advance(60_001);assert.equal((await expiring.post('ask',{requestId:randomUUID(),question:'Expired'})).status,403);assert.equal(expiring.attention.list().length,0);}finally{await expiring.close();}
});

test('finished or stopped runs revoke their secrets; a later managed run can retrieve its own earlier card',async()=>{
  const f=fixture();try{
    await f.start();const first=await (await f.post('ask',{requestId:randomUUID(),question:'Earlier managed card'})).json(),oldToken=f.config.token,oldConfig=f.configPath;
    await f.finish();assert.equal(existsSync(oldConfig),false);assert.equal((await f.post('poll',{questionId:first.id},oldToken)).status,403);
    await f.start();assert.notEqual(f.config.token,oldToken);assert.equal((await f.post('poll',{questionId:first.id})).status,200);
    const other=f.attention.ask({sessionId:'claude:'+f.agents.snapshot('tutor').nativeId,parent:f.agents.snapshot('tutor').nativeId,toolUseId:'synthetic_tutor',attribution:'connection'},{requestId:randomUUID(),question:'Another role owns this'});
    assert.equal((await f.post('poll',{questionId:other.id})).status,403);
    f.agents.stop('coach');assert.equal((await f.post('poll',{questionId:first.id})).status,403,'revocation must not wait for native shutdown');
  }finally{await f.close();}
});

test('a new server instance cannot reuse an old run capability',async()=>{
  const f=fixture();try{
    await f.start();const other=new ManagedInput({home:f.root,dataDir:f.root,demo:false,port:47831,config:{sessionRoots:[]}},f.store.db,{alive:()=>true,descendant:async()=>true});
    await assert.rejects(other.authorize(f.config.token,f.identity(),43),/MANAGED_RUN_EXPIRED/);
  }finally{await f.close();}
});

test('a rotated managed role collects its old card without granting access to another role or a retired session',async()=>{
  const f=fixture();try{
    await f.start();const oldId=f.identity().parentSessionId,oldToken=f.config.token;
    const card=await(await f.post('ask',{requestId:randomUUID(),question:'Synthetic card before rotation'})).json();
    await f.finish();
    const row=f.store.db.prepare("SELECT payload FROM personal_agents WHERE role='coach'").get() as {payload:string};
    f.store.db.prepare("UPDATE personal_agents SET payload=? WHERE role='coach'").run(JSON.stringify({...JSON.parse(row.payload),rotationPending:'explicit-reset'}));
    await f.start();assert.notEqual(f.identity().parentSessionId,oldId);
    assert.equal((await f.post('poll',{questionId:card.id},oldToken,{...f.identity(),parentSessionId:oldId})).status,403);
    const answered=f.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',text:'Synthetic explicit answer'});
    assert.equal(f.agents.snapshot('coach').events.filter(e=>e.type==='decision-answer').length,1);
    assert.equal((await f.post('poll',{questionId:card.id})).status,200);
    assert.equal((await f.post('collect',{questionId:card.id,receiptId:answered.answer!.requestId})).status,200);
    assert.ok(f.attention.get(card.id).answer?.collected);
    assert.equal((await f.post('cancel',{questionId:card.id})).status,403,'rotation does not grant edits under an old native identity');
    const otherId=f.agents.snapshot('tutor').nativeId,other=f.attention.ask({sessionId:'claude:'+otherId,parent:otherId,toolUseId:'toolu_other',attribution:'connection'},{requestId:randomUUID(),question:'Other role card'});
    assert.equal((await f.post('poll',{questionId:other.id})).status,403);
  }finally{await f.close();}
});


test('a run ending during process inspection cannot publish a late card',async()=>{
  const f=fixture(),entered=deferred(),release=deferred();try{
    await f.start();f.setInspection(async()=>{entered.resolve();await release.promise;});
    const request=f.post('ask',{requestId:randomUUID(),question:'Too late'});await entered.promise;
    await f.finish();release.resolve();assert.equal((await request).status,403);assert.equal(f.attention.list().length,0);
  }finally{release.resolve();await f.close();}
});

test('helper ancestry uses the live OS process tree',async()=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});try{
    assert.ok(child.pid);assert.equal(await managedHelperDescendsFrom(child.pid!,process.pid),true);assert.equal(await managedHelperDescendsFrom(process.pid,child.pid!),false);
  }finally{child.kill('SIGTERM');await once(child,'close');}
});

test('incident reconciliation requires exact native creation and call evidence and preserves card state',async()=>{
  const f=fixture();try{
    const nativeId=f.agents.snapshot('coach').nativeId,caller={sessionId:'claude:'+nativeId,parent:nativeId,toolUseId:'toolu_create',attribution:'confirmed-transcript' as const};
    const raw={requestId:randomUUID(),question:'Synthetic existing card'},card=f.attention.ask(caller,raw);f.attention.close(card.id,card.revision,card.contentHash,'source-cancelled');
    f.delivery.refused({...f.identity(),toolUseId:'toolu_wait'},card.id,'UNCONFIRMED_CALLER');
    const unproven=f.attention.ask({...caller,toolUseId:'toolu_unproven'},{requestId:randomUUID(),question:'Unproven card'});f.delivery.refused({...f.identity(),toolUseId:'toolu_forged'},unproven.id,'UNCONFIRMED_CALLER');
    const directory=join(f.root,'.claude','projects','fixture');mkdirSync(directory,{recursive:true});
    const row=(id:string,name:string,input:unknown)=>({sessionId:nativeId,type:'assistant',isSidechain:false,message:{content:[{type:'tool_use',id,name,input}]}});
    writeFileSync(join(directory,nativeId+'.jsonl'),[row('toolu_create','mcp__master_board__board_ask_human',{...raw,waitSeconds:0}),row('toolu_wait','mcp__master_board__board_await_answer',{questionId:card.id}),{...row('toolu_forged','mcp__master_board__board_await_answer',{questionId:unproven.id}),isSidechain:true,agentId:'child'}].map(v=>JSON.stringify(v)).join('\n')+'\n');
    const dry=await reconcileRoleInputIncidents(f.store.db,f.root,'coach');assert.equal(dry.find(r=>r.questionId===card.id)?.status,'verified');assert.equal(f.delivery.incidents().length,2);
    const fixed=await reconcileRoleInputIncidents(f.store.db,f.root,'coach',true);assert.equal(fixed.find(r=>r.questionId===card.id)?.status,'linked');assert.equal(fixed.find(r=>r.questionId===unproven.id)?.status,'unverified');
    assert.equal(f.delivery.incidents().length,1);assert.equal(f.delivery.incidents(true).length,2);assert.equal(f.attention.get(card.id).closed?.by,'source-cancelled');assert.equal(f.attention.get(card.id).answer,null);
  }finally{await f.close();}
});

test('a role conversation held in Desktop takes the transcript route; only a Board turn on that thread refuses it',async()=>{
  const f=fixture();try{
    await f.start();
    const busy=await f.post('ask',{requestId:randomUUID(),question:'Synthetic Desktop question during a run'},f.globalToken);
    assert.equal(busy.status,403);assert.equal((await busy.json()).code,'MANAGED_RUN_CAPABILITY_REQUIRED');
    await f.finish();
    // No Board turn: the call is not refused; it waits for the ordinary transcript proof, which this fixture never gives.
    const held=await f.post('ask',{requestId:randomUUID(),question:'Synthetic Desktop question'},f.globalToken);
    assert.equal(held.status,200);assert.notEqual((await held.json()).code,'MANAGED_RUN_CAPABILITY_REQUIRED');
    assert.equal(f.attention.list().length,0,'nothing is published without transcript proof');
  }finally{await f.close();}
});
