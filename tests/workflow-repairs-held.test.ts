import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BoardStore} from '../server/store';
import {AttentionStore} from '../server/attention';
import {WorkflowRepair,REPAIR_DAILY_WORKERS,type RepairDeps} from '../server/workflow-repair';
import {repairFiles,repairWorkerSettings,runRepairWorker,reconcileRepairWorker,REPAIR_WORKER_BUDGET} from '../server/workflow-repair-native';
import {claudeTaskCommand,roleBuiltinTools,type ClaudeTaskInput} from '../server/personal-agent-native';
import {workflowRetryAllowed} from '../server/workflow-safe';
import {verifiedFixed,type RepairIncident,type RepairWorker,type RepairWorkerResult} from '../shared/workflow-repair';
import type {WorkflowGraph,GraphStep,GraphRun} from '../shared/workflow-graph';

const at='2026-11-06T10:00:00.000Z';
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
function graph(status:GraphStep['status']='failed',run:GraphRun={at:'2026-11-06T09:00:00.000Z',result:'failed',document:false}):WorkflowGraph{
  const step:GraphStep={id:'reader/read',workflowId:'reader',title:'Read',does:'Read allowed sources.',actor:'board',trigger:'Scheduled',
    schedule:null,model:null,status,lastRunAt:run.at,reason:status==='ok'?null:'Some conversations could not be read.',
    source:{kind:'board',nativeId:'reader'},routineHref:null,reads:[],writes:[],checks:[{label:'Sources checked',met:status==='ok',detail:'Synthetic receipt.'}],
    runs:[{...run,jobKey:'board:reader'}]};
  return {observedAt:at,workflows:[{id:'reader',title:'Reader',purpose:'Read sources.',status,described:true,trigger:null,lastRunAt:run.at,
    reason:step.reason,note:null,stepIds:[step.id],runs:[run],where:['board'],routineId:'reader'}],steps:[step],stores:[],edges:[],links:[],blocked:[],coverage:[],registryErrors:[],data:{}};
}
function incident():RepairIncident{return {id:randomUUID(),jobKey:'board:reader',workflowId:'reader',workflowTitle:'Reader',stepIds:['reader/read'],reason:'Some conversations could not be read.',
  openedAt:at,updatedAt:at,state:'with-manager',attempts:[],diagnosis:{cause:'A source adapter rejected a valid receipt.',evidence:['server/reader-source.ts:1'],fixKind:'code',plan:'Validate the receipt fields.'},
  cardId:null,closedAt:null,handoff:{at,state:'queued',code:'NATIVE_HELD_IN_CLAUDE',sessionId:'claude:synthetic-manager',requestId:randomUUID()},
  failure:{observedAt:at,steps:graph().steps,runs:graph().workflows[0].runs}};}
const result:RepairWorkerResult={summary:'A candidate fixes the receipt parser.',evidence:['Synthetic test case added.'],changedFiles:['server/reader-source.ts'],costUsd:0.3,workspace:'/synthetic/candidate'};
function harness(){
  const board=new BoardStore(':memory:'),attention=new AttentionStore(board.db);
  let clock=Date.parse(at),finish!:(r:RepairWorkerResult)=>void,reject!:(e:Error)=>void;
  const state={graph:graph(),launches:0,notifications:0,retries:0,started:null as ((receipt:NonNullable<RepairWorker['startReceipt']>)=>void)|null,
    worker:null as RepairWorker|null,reconciled:null as RepairWorkerResult|null};
  const now=()=>new Date(clock).toISOString();
  const deps:RepairDeps={graph:async()=>state.graph,retry:async()=>{state.retries++;return null;},
    diagnose:async()=>({diagnosis:incident().diagnosis!,nativeId:null,costUsd:0.1}),
    handOff:async()=>{state.notifications++;return {state:'queued',code:'NATIVE_HELD_IN_CLAUDE',sessionId:'claude:synthetic-manager'};},
    delivery:async()=>({state:'queued',code:'NATIVE_HELD_IN_CLAUDE'}),changed:()=>{},
    worker:{allowedFiles:repairFiles,run:async(i,w,started)=>{
      state.launches++;state.worker=w;state.started=started;
      assert.equal(i.diagnosis?.fixKind,'code','a fresh worker receives its saved diagnosis');
      const saved=JSON.parse(String(board.db.prepare('SELECT payload FROM workflow_repairs WHERE id=?').get(i.id)!.payload)) as RepairIncident;
      assert.equal(saved.attempts.at(-1)?.worker?.id,w.id,'the reservation precedes launch');
      assert.equal(saved.attempts.at(-1)?.worker?.state,'queued');
      return new Promise<RepairWorkerResult>((yes,no)=>{finish=yes;reject=no;});
    },reconcile:async()=>state.reconciled}};
  const make=()=>new WorkflowRepair(board.db,attention,deps,now);
  const repair=make(),i=incident();
  const save=(item:RepairIncident)=>board.db.prepare('INSERT OR REPLACE INTO workflow_repairs VALUES(?,?,?,?)').run(item.id,item.jobKey,item.closedAt?0:1,JSON.stringify(item));
  save(i);
  return {board,attention,state,deps,make,repair,save,now,advance:(ms:number)=>{clock+=ms;},finish:(r=result)=>finish(r),reject:()=>reject(Error('synthetic budget limit')),
    started:()=>state.started!({pid:12345,at:now(),nativeId:state.worker!.nativeId})};
}

test('a Desktop-held manager cannot delay an eligible worker; reservation and actual start are separate',async()=>{
  const h=harness();
  await h.repair.sync();await flush();
  assert.equal(h.state.launches,1);assert.equal(h.state.notifications,0);assert.equal(h.state.retries,0);
  let i=h.repair.list(true)[0],w=i.attempts.at(-1)!.worker!;
  assert.equal(w.state,'queued');assert.equal(w.startReceipt,null);
  assert.notEqual(`claude:${w.nativeId}`,i.handoff?.sessionId);
  assert.match(h.repair.decorate(h.state.graph).workflows[0].repair!.text,/queued; no start receipt/);
  h.started();await h.repair.sync();await h.repair.sync();
  i=h.repair.list(true)[0];w=i.attempts.at(-1)!.worker!;
  assert.equal(w.state,'started');assert.equal(w.startReceipt?.pid,12345);assert.equal(h.state.launches,1);
  assert.match(h.repair.decorate(h.state.graph).workflows[0].repair!.text,/Repair worker started/);
  assert.equal(h.attention.list().length,0,'an agent-repairable failure makes no human card');
  h.finish();await h.repair.shutdown();h.board.close();
});

test('the first repair cycle saves a fresh diagnosis before reserving and starting its worker',async()=>{
  const h=harness(),i=h.repair.list(true)[0];i.diagnosis=null;i.state='retrying';i.handoff=null;h.save(i);
  await h.repair.sync();await flush();
  assert.equal(h.state.launches,1);assert.equal(h.state.worker?.state,'queued');
  const saved=h.repair.list(true)[0];assert.equal(saved.diagnosis?.fixKind,'code');
  assert.equal(saved.attempts.filter(a=>a.kind==='diagnosis').length,1);
  assert.equal(saved.attempts.filter(a=>a.kind==='worker').length,1);
  h.started();h.finish();await h.repair.shutdown();h.board.close();
});

test('concurrent controllers keep one reserved diagnosis and one worker without replacing newer receipts',async()=>{
  const h=harness(),i=h.repair.list(true)[0];i.diagnosis=null;i.state='retrying';i.handoff=null;h.save(i);
  let diagnoses=0,resolveDiagnosis!:(r:Awaited<ReturnType<RepairDeps['diagnose']>>)=>void;
  h.deps.diagnose=async()=>{diagnoses++;return new Promise(resolve=>{resolveDiagnosis=resolve;});};
  const first=h.repair.sync();await flush();const second=h.make();await second.sync();
  assert.equal(diagnoses,1,'a diagnosis reserved by the first controller is never paid twice');
  resolveDiagnosis({diagnosis:incident().diagnosis!,nativeId:randomUUID(),costUsd:0.1});
  await first;await flush();h.started();
  assert.equal(h.state.launches,1);assert.equal(h.repair.list(true)[0].attempts.at(-1)?.worker?.state,'started');
  h.finish();await h.repair.shutdown();await second.shutdown();h.board.close();
});

test('a delayed manager queue receipt preserves a newer verified recovery and its start receipt',async()=>{
  const h=harness();let notify!:(r:{state:string;code:string|null;sessionId:string})=>void;
  h.deps.handOff=async()=>{h.state.notifications++;return new Promise(resolve=>{notify=resolve;});};
  await h.repair.sync();await flush();h.started();h.advance(60_000);h.finish();await flush();
  assert.ok(h.repair.list(true)[0].handoff?.requestId,'the notification intent is durable before the send returns');
  await h.repair.sync();h.advance(60_000);h.state.graph=graph('ok',{at:h.now(),startedAt:h.now(),result:'ok',document:true});
  await h.repair.sync();assert.equal(h.repair.list(true).length,0);
  notify({state:'queued',code:'NATIVE_HELD_IN_CLAUDE',sessionId:'claude:synthetic-manager'});await h.repair.shutdown();
  assert.equal(h.repair.list(true).length,0,'a late notification cannot reopen a verified episode');
  assert.equal(h.repair.list()[0].attempts.at(-1)?.worker?.startReceipt?.pid,12345);
  assert.equal(h.repair.list()[0].verification?.state,'verified');h.board.close();
});

test('cycles, concurrent controllers and a restart never launch a second worker; unknown receipts block',async()=>{
  const h=harness();await Promise.all([h.repair.sync(),h.repair.sync()]);await flush();h.started();
  const restarted=h.make();await restarted.sync();await restarted.sync();
  const i=restarted.list(true)[0];
  assert.equal(h.state.launches,1);assert.equal(i.attempts.filter(a=>a.kind==='worker').length,1);
  assert.equal(i.attempts.at(-1)?.worker?.state,'blocked');
  assert.match(i.attempts.at(-1)?.worker?.blockedReason??'',/unknown after a restart/);
  h.finish();await h.repair.shutdown();await restarted.shutdown();h.board.close();
});

test('worker completion and a queued notification do not prove recovery; only its own newer successful run closes it',async()=>{
  const h=harness();await h.repair.sync();await flush();h.started();h.advance(60_000);h.finish();await flush();
  let i=h.repair.list(true)[0];assert.equal(i.attempts.at(-1)?.worker?.state,'completed');assert.equal(i.handoff?.state,'queued');assert.equal(h.state.notifications,1);
  h.state.graph=graph('ok');await h.repair.sync();assert.equal(h.repair.list(true).length,1,'old green checks cannot close it');
  assert.equal(h.repair.decorate(h.state.graph).workflows[0].status,'failed','an unverified incident cannot show Works');
  const newer=new Date(Date.parse(h.now())+60_000).toISOString();
  h.state.graph=graph('ok',{at:newer,startedAt:at,result:'ok',document:true});await h.repair.sync();assert.equal(h.repair.list(true).length,1,'a run started before the result is not verification');
  h.state.graph=graph('ok',{at:newer,startedAt:newer,result:'ok',document:true});
  h.state.graph.steps[0].checks[0].met=false;await h.repair.sync();assert.equal(h.repair.list(true).length,1,'all original checks must pass');
  h.state.graph.steps[0].checks[0].met=true;await h.repair.sync();
  assert.equal(h.repair.list(true).length,0);i=h.repair.list()[0];assert.equal(i.verification?.state,'verified');
  assert.match(h.repair.decorate(h.state.graph).workflows[0].reason??'',/confirm recovery/);
  await h.repair.shutdown();h.board.close();
});

test('a saved result without an actual start receipt remains blocked and open',async()=>{
  const h=harness();await h.repair.sync();await flush();h.finish();await flush();
  const i=h.repair.list(true)[0];assert.equal(i.attempts.at(-1)?.worker?.state,'blocked');
  assert.equal(i.verification?.state,'pending');assert.equal(i.attempts.at(-1)?.worker?.startReceipt,null);
  await h.repair.sync();assert.equal(h.state.launches,1);await h.repair.shutdown();h.board.close();
});

test('failed verification exhausts the bounded attempt and reports its own run evidence',async()=>{
  const h=harness();await h.repair.sync();await flush();h.started();h.advance(60_000);h.finish();await flush();
  h.advance(60_000);h.state.graph=graph('failed',{at:h.now(),startedAt:h.now(),result:'failed',document:false});
  await h.repair.sync();await h.repair.sync();const i=h.repair.list(true)[0];
  assert.equal(i.verification?.state,'failed');assert.equal(i.verification?.runAt,h.now());
  assert.equal(i.attempts.at(-1)?.worker?.state,'blocked');assert.equal(h.state.launches,1);
  assert.match(i.attempts.at(-1)?.worker?.blockedReason??'',/next permitted run/);
  assert.match(i.attempts.at(-1)?.worker?.result?.evidence.at(-1)??'',/recovery checks did not pass/);
  assert.equal(h.state.notifications,2,'the manager receives the failed verification result once');
  await h.repair.shutdown();h.board.close();
});

test('an exhausted worker or daily limit is blocked with evidence, never retried or sent to Owner',async()=>{
  const h=harness();await h.repair.sync();await flush();h.started();h.reject();await flush();await h.repair.sync();
  assert.equal(h.state.launches,1);assert.match(h.repair.list(true)[0].attempts.at(-1)?.worker?.blockedReason??'',/limit is exhausted/);
  assert.equal(h.attention.list().length,0);await h.repair.shutdown();h.board.close();
  const daily=harness();
  for(let n=0;n<REPAIR_DAILY_WORKERS;n++){
    const i=incident();i.jobKey=`board:synthetic-${n}`;i.closedAt=at;i.attempts=[{at,kind:'worker',outcome:'completed'}];daily.save(i);
  }
  await daily.repair.sync();await flush();assert.equal(daily.state.launches,0);
  assert.match(daily.repair.list(true)[0].attempts.at(-1)?.worker?.blockedReason??'',/daily repair worker limit/);
  await daily.repair.shutdown();daily.board.close();
});

test('a human-only diagnosis creates one contextual action card and no worker',async()=>{
  const h=harness(),i=h.repair.list(true)[0];i.diagnosis!.fixKind='human';i.diagnosis!.plan='Sign in to the source account.';i.state='retrying';h.save(i);
  await h.repair.sync();await h.repair.sync();
  assert.equal(h.state.launches,0);assert.equal(h.attention.list().length,1);
  const card=h.attention.get(h.repair.list(true)[0].cardId!);
  assert.match(JSON.stringify(card.document),/Goal: Restore Reader/);assert.match(JSON.stringify(card.document),/Sign in to the source account/);
  await h.repair.shutdown();h.board.close();
});

test('a workflow with several jobs never borrows another job success, and a reused step ID cannot change identity',()=>{
  const i=incident(),g=graph('ok',{at:'2026-11-06T11:00:00Z',result:'ok',document:true});
  g.steps[0].runs![0].jobKey='board:other';assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false,'an explicitly different job receipt is rejected');
  g.steps.push({...g.steps[0],id:'reader/other',source:{kind:'board',nativeId:'other'}});g.workflows[0].stepIds.push('reader/other');
  g.steps[0].runs=undefined;assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false,'unattributed workflow run is ambiguous');
  g.steps[0].runs=[{at:'2026-11-06T09:00:00Z',result:'failed',document:false}];assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false);
  g.steps[0].source={kind:'board',nativeId:'other'};assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false);
});

test('output checks must be newer than the attempt and must verify an originally unmet condition',()=>{
  const i=incident(),g=graph('ok');
  g.steps[0].checkedAt=at;assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false,'an old check is not verification');
  g.steps[0].checkedAt='2026-11-06T11:00:00.000Z';assert.equal(verifiedFixed(i,g.workflows[0],g.steps),true,'new checks of the same unmet condition can clear an output alarm');
  i.failure!.steps[0].checks[0].met=true;assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false,'re-reading an already green output cannot prove a failed run recovered');
});

test('running activity never replaces the recorded failure reason or the original run',async()=>{
  const h=harness();h.state.graph=graph('ok',{at:'2026-11-06T09:00:00Z',result:'running',document:false});h.state.graph.workflows[0].reason='Running now x3';
  await h.repair.sync();const i=h.repair.list(true)[0];assert.equal(i.reason,'Some conversations could not be read.');
  assert.equal(i.failure?.runs[0].result,'failed');assert.equal(i.failure?.runs[0].at,'2026-11-06T09:00:00.000Z');
  await h.repair.shutdown();h.board.close();
});

test('repair policy permits only exact job files and safe Board launchers',()=>{
  const i=incident();assert.ok(repairFiles(i)?.includes('server/reader-source.ts'));
  for(const jobKey of ['board:coach','board:tutor','launchd:com.synthetic.job','workflow:unknown'])assert.equal(repairFiles({...i,jobKey}),null);
  assert.equal(repairFiles({...i,diagnosis:{...i.diagnosis!,fixKind:'config'}}),null);
  assert.equal(workflowRetryAllowed({kind:'board',nativeId:'work-recall'}),true);
  assert.equal(workflowRetryAllowed({kind:'board',nativeId:'morning-brief'}),true);
  assert.equal(workflowRetryAllowed({kind:'board',nativeId:'reader'}),false);
  assert.equal(workflowRetryAllowed({kind:'launchd',nativeId:'com.synthetic.job'}),false);
  const settings=repairWorkerSettings('/synthetic/source',repairFiles(i)!);
  assert.ok(settings.permissions.deny.includes('Bash'));assert.ok(settings.permissions.deny.includes('Agent'));
  assert.ok(settings.permissions.allow.every(r=>r.includes('/synthetic/source/')));
  assert.ok(settings.permissions.allow.every(r=>!r.includes('managed-input')&&!r.includes('src/')));
});

test('native worker uses a fresh bounded task, isolated tools and allowed copies; reconciliation never resumes a process',async()=>{
  const root=await mkdtemp(join(tmpdir(),'workflow-repair-worker-')),boardRoot=join(root,'board'),dataDir=join(root,'data'),i=incident();
  const files=repairFiles(i)!,worker:RepairWorker={id:randomUUID(),nativeId:randomUUID(),jobKey:i.jobKey,state:'queued',startedAt:null,finishedAt:null,startReceipt:null,
    allowedFiles:files,result:null,blockedReason:null};
  try{
    for(const file of files.filter(f=>!f.startsWith('tests/'))){await mkdir(join(boardRoot,file,'..'),{recursive:true});await writeFile(join(boardRoot,file),'// synthetic source\n');}
    let input:ClaudeTaskInput|undefined,started=0;
    const candidate=await runRepairWorker(i,worker,{boardRoot,dataDir},receipt=>{started++;assert.equal(receipt.nativeId,worker.nativeId);},async task=>{
      input=task;assert.equal(task.resume,undefined);assert.equal(task.nativeId,worker.nativeId);assert.equal(task.isolatedTools,true);
      assert.equal(task.maxBudgetUsd,REPAIR_WORKER_BUDGET.maxBudgetUsd);assert.equal(task.maxTurns,40);
      assert.ok((await roleBuiltinTools(task.settingsPath!)).every(t=>['Read','Grep','Glob','Edit','Write'].includes(t)));
      const command=claudeTaskCommand({...task,builtinTools:await roleBuiltinTools(task.settingsPath!)});
      assert.ok(command.includes('--strict-mcp-config'));assert.ok(command.includes('--setting-sources'));assert.ok(!command.includes('--resume'));
      task.onProcess?.(12345);await writeFile(join(task.directory,'server/reader-source.ts'),'// repaired synthetic source\n');
      return {nativeId:worker.nativeId,text:JSON.stringify({summary:'Fixed the synthetic parser.',evidence:['Added a bounded case.']}),cost:0.2,usage:{} as never,diagnostic:{} as never};
    });
    assert.equal(started,1);assert.deepEqual(candidate.changedFiles,['server/reader-source.ts']);assert.match(candidate.evidence[0],/sha256/);
    assert.equal(await readFile(join(boardRoot,'server/reader-source.ts'),'utf8'),'// synthetic source\n','live source remains untouched');
    assert.deepEqual(await reconcileRepairWorker(worker,{boardRoot,dataDir}),candidate);
    assert.equal(await reconcileRepairWorker({...worker,jobKey:'board:other'},{boardRoot,dataDir}),null);
    await assert.rejects(runRepairWorker(i,{...worker,id:'../escape'},{boardRoot,dataDir},()=>{}));
    await assert.rejects(runRepairWorker(i,{...worker,allowedFiles:['server/managed-input.ts']},{boardRoot,dataDir},()=>{}),/SCOPE_REJECTED/);
    assert.equal(input?.directory,candidate.workspace);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a source symlink cannot expand the worker scope',async()=>{
  const root=await mkdtemp(join(tmpdir(),'workflow-repair-symlink-')),i=incident(),boardRoot=join(root,'board');
  try{
    const outside=join(root,'outside.ts');await writeFile(outside,'// excluded');await mkdir(join(boardRoot,'server'),{recursive:true});
    await symlink(outside,join(boardRoot,"server/personal-reader-zephyr"));
    const worker:RepairWorker={id:randomUUID(),nativeId:randomUUID(),jobKey:i.jobKey,state:'queued',startedAt:null,finishedAt:null,startReceipt:null,allowedFiles:repairFiles(i)!,result:null,blockedReason:null};
    await assert.rejects(runRepairWorker(i,worker,{boardRoot,dataDir:join(root,'data')},()=>{},async()=>{throw Error('must not launch');}),/SOURCE_UNAVAILABLE/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('a failed worker handoff is resent after restart and the resend window',async()=>{
  const h=harness();
  let restarted:WorkflowRepair|undefined;
  try{
    h.deps.delivery=async()=>({state:'failed',code:'MANAGER_CHANGED'});
    await h.repair.sync();await flush();h.started();h.advance(60_000);h.finish();await flush();
    assert.equal(h.state.notifications,1);
    await h.repair.sync();
    assert.equal(h.repair.list(true)[0].handoff?.state,'failed');
    h.advance(61*60_000);
    restarted=h.make();await restarted.sync();
    assert.equal(h.state.notifications,2,'a failed candidate handoff must reach the current manager after restart');
  }finally{await h.repair.shutdown();await restarted?.shutdown();h.board.close();}
});
