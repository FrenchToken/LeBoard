import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import type {WorkflowGraph,GraphStep,GraphRun} from '../../shared/workflow-graph';
import type {RepairIncident,RepairWorkerResult} from '../../shared/workflow-repair';
import {WorkflowRepair,handoffDeliveryIn,type RepairDeps} from '../../server/workflow-repair';
import {repairFiles} from '../../server/workflow-repair-native';

/* Synthetic data only. The held manager is a fake owner boundary, never a real Desktop process.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/workflow-repairs-held.ts --no-write --shots output/playwright/workflow-repairs-held
 * --shots [directory]: Desktop-held, worker-queued, worker-started, awaiting-verification, blocked and verified; light/dark, 1440/390.
 * --api-only: run the state and API checks without launching a browser. Real before/after captures belong to the manager.
 */
const home=process.env.CHAT_BENCH_HOME;
if(!home||process.env.HOME!==home||process.env.MASTER_BOARD_DATA_DIR!==home||process.env.MASTER_BOARD_NO_JOBS!=='1'){
  throw Error('Run workflow-repairs-held.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const {Bench}=await import('../chat-bench/server');
const bench=new Bench();await bench.start(process.env.CHAT_BENCH_DIST!);
const manager=bench.chat('repair-manager','Synthetic Board manager',6),apiOnly=process.argv.includes('--api-only');
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!),apiOnly);
const native=bench.service.nativeChat;
// Model the Desktop ownership boundary without starting or signalling a holder process.
(native as unknown as {deps:{owner:unknown}}).deps.owner=async()=>({owner:'desktop',reason:'NATIVE_OWNED_ELSEWHERE',pids:[]});
let clock=Date.parse('2026-11-06T10:00:00.000Z');
const now=()=>new Date(clock).toISOString();
function fixture(status:GraphStep['status']='failed',run:GraphRun={at:'2026-11-06T09:00:00.000Z',result:'failed',document:false}):WorkflowGraph{
  const step:GraphStep={id:'reader/read',workflowId:'reader',title:'Read allowed conversations',does:'Check allowed source receipts.',actor:'board',trigger:'Scheduled',schedule:null,model:null,
    status,lastRunAt:run.at,reason:status==='ok'?null:'Some conversations could not be read.',source:{kind:'board',nativeId:'reader'},routineHref:null,reads:[],writes:[],
    checks:[{label:'Sources checked',met:status==='ok',detail:'Synthetic source receipt.'}],runs:[{...run,jobKey:'board:reader'}]};
  return {observedAt:now(),workflows:[{id:'reader',title:'Reader',purpose:'Read allowed conversations and retain their source evidence.',status,described:true,trigger:'Every night',lastRunAt:run.at,
    reason:step.reason,note:null,stepIds:[step.id],runs:[run],where:['board'],routineId:null}],steps:[step],stores:[],edges:[],links:[],blocked:[],coverage:[],registryErrors:[],data:{}};
}
let current=fixture(),launches=0,finished:(result:RepairWorkerResult)=>void=()=>{},started!:()=>void;
bench.service.workflowGraph.get=async()=>current;
const deps:RepairDeps={graph:async()=>current,retry:async()=>{throw Error('The Reader has no authorized immediate rerun.');},
  diagnose:async()=>{throw Error('The synthetic incident already has its diagnosis.');},changed:()=>{},
  handOff:async(text,requestId)=>{
    const receipt=await native.acceptAnswer(manager.id,{requestId,text},null);
    assert.equal(receipt.requestId,requestId);assert.equal(native.knows(manager.id,requestId),true);
    return {state:'queued',code:'NATIVE_HELD_IN_CLAUDE',sessionId:manager.id};
  },delivery:async h=>handoffDeliveryIn(bench.store.db,native,manager.id,h),
  worker:{allowedFiles:repairFiles,reconcile:async()=>null,run:async(_i,worker,onStarted)=>{
    launches++;started=()=>onStarted({pid:12345,at:now(),nativeId:worker.nativeId});
    return new Promise<RepairWorkerResult>(resolve=>{finished=resolve;});
  }}};
const repair=new WorkflowRepair(bench.store.db,bench.service.attention,deps,now);
Object.defineProperty(bench.service,'workflowRepair',{value:repair});
const shotIndex=process.argv.indexOf('--shots'),next=shotIndex>=0?process.argv[shotIndex+1]:null;
const shots=shotIndex>=0?resolve(next&&!next.startsWith('--')?next:'output/playwright/workflow-repairs-held'):null;
if(shots)mkdirSync(shots,{recursive:true});
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
const read=async(path:string)=>{
  const response=await bench.request(path);assert.equal(response.status,200);return response.json();
};
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined,scenes=0;
const errors:string[]=[];
try{
  if(!apiOnly)browser=await chromium.launch({executablePath:process.env.CHAT_BENCH_CHROMIUM,args:['--use-mock-keychain','--password-store=basic']});
  const layouts=apiOnly?[{theme:'light' as const,width:1440}]:(['light','dark'] as const).flatMap(theme=>[1440,390].map(width=>({theme,width})));
  for(const {theme,width} of layouts){
    bench.store.db.exec('DELETE FROM workflow_repairs');current=fixture();
    const incident:RepairIncident={id:randomUUID(),jobKey:'board:reader',workflowId:'reader',workflowTitle:'Reader',stepIds:['reader/read'],reason:'Some conversations could not be read.',
      openedAt:now(),updatedAt:now(),state:'with-manager',attempts:[],diagnosis:{cause:'A source adapter rejected a valid receipt.',evidence:['Synthetic failed run at 09:00.'],fixKind:'code',plan:'Fix the receipt parser and add a test.'},cardId:null,closedAt:null,
      failure:{observedAt:now(),steps:current.steps,runs:current.workflows[0].runs}};
    const initial=await deps.handOff('Synthetic failure notice. Incident '+incident.id+'.',randomUUID());
    incident.handoff={at:now(),...initial};
    bench.store.db.prepare('INSERT INTO workflow_repairs VALUES(?,?,?,?)').run(incident.id,incident.jobKey,1,JSON.stringify(incident));
    // The Board reads its theme from the server's display preferences; localStorage alone left « dark » captures light.
    bench.resetDisplay({'master-board.theme':theme});
    const context=await browser?.newContext({viewport:{width,height:1000},colorScheme:theme});
    await context?.addInitScript(theme=>{try{localStorage.setItem('master-board.locale','en');localStorage.setItem('master-board.theme',theme);}catch{/* sandboxed frame */}},theme);
    const page=await context?.newPage();page?.on('pageerror',e=>errors.push(e.message));
    const scene=async(name:string,words:RegExp)=>{
      const projection=await read('/api/workflow-graph');assert.match(projection.workflows[0].repair.text,words);
      if(page){
        await page.goto(`${bench.base}/workflows/reader`);await page.getByRole('heading',{name:'Reader',exact:true}).waitFor();
        await page.getByText(words).first().waitFor();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`${name}: no page overflow`);
        if(shots)await page.screenshot({path:join(shots,`${name}-${theme}-${width}.png`),fullPage:true});
      }
      assert.equal(bench.turns.length,0,'no turn writes into the held manager chat');
      scenes++;
    };
    await scene('desktop-held',/not delivered yet|Not delivered yet/i);
    const before=launches;await repair.sync();await flush();
    assert.equal(launches,before+1);await scene('worker-queued',/Repair worker queued/);
    started();await repair.sync();await repair.sync();assert.equal(launches,before+1);
    await scene('worker-started',/Repair worker started/);
    clock+=60_000;
    finished({summary:'The candidate fixes the synthetic receipt parser.',evidence:['A bounded parser test was added.'],changedFiles:['server/reader-source.ts'],costUsd:0.3,workspace:join(home,'synthetic-candidate')});
    await flush();await scene('awaiting-verification',/Waiting for the same job/);
    let saved=(await read('/api/workflow-repairs')).incidents[0] as RepairIncident;
    assert.equal(saved.closedAt,null);assert.equal(saved.handoff?.state,'queued');
    current=fixture('ok');await repair.sync();assert.equal(repair.list(true).length,1,'old green checks do not close the incident');
    // A missing restart receipt blocks another launch without a model call or a process probe.
    const blocked=structuredClone(repair.list(true)[0]);blocked.attempts.at(-1)!.worker!.state='blocked';
    blocked.attempts.at(-1)!.worker!.blockedReason='The worker result is unknown after a restart. The manager must check its receipt.';
    bench.store.db.prepare('UPDATE workflow_repairs SET payload=? WHERE id=?').run(JSON.stringify(blocked),blocked.id);
    await scene('blocked',/Repair blocked/);
    clock+=60_000;current=fixture('ok',{at:now(),startedAt:now(),result:'ok',document:true});await repair.sync();
    saved=(await read('/api/workflow-repairs')).incidents[0];
    assert.equal(saved.verification?.state,'verified');assert.ok(saved.closedAt);
    await scene('verified-recovery',/current checks confirm recovery/);
    assert.equal(bench.service.attention.list().length,0,'the agent repair makes no human card');
    await context?.close();
  }
  assert.deepEqual(errors,[]);console.log(`PASS: ${scenes} synthetic scenes; held manager, separate worker, receipts, blocked state and verified recovery.`);
}finally{
  finished({summary:'Synthetic test cleanup.',evidence:[],changedFiles:[],costUsd:0,workspace:null});
  await browser?.close();await repair.shutdown();await bench.stop();
}
