import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {BoardStore} from '../server/store';
import {AttentionStore} from '../server/attention';
import {claudeSessionMeta} from '../server/native-sessions';
import {WorkflowRepair,type RepairDeps,managerBusy,handoffDeliveryIn,HUMAN_HANDOFF,fallbackCard} from '../server/workflow-repair';
import {parseDiagnosis,plainSentence} from '../server/workflow-repair-native';
import {rawDataIn,rawDataInCard} from '../shared/plain-card';
import {retryable,verifiedFixed,type RepairIncident} from '../shared/workflow-repair';
import type {GraphRun,GraphStep,GraphWorkflow,WorkflowGraph} from '../shared/workflow-graph';
import {shownStatus,workflowGroup} from '../src/lib/workflowGraph';
import {routinesFr} from '../src/i18n/routines.fr';

const step=(id:string,status:GraphStep['status'],checks:GraphStep['checks']=[]):GraphStep=>({id:`work-recall/${id}`,workflowId:'work-recall',title:id,does:'',actor:'board',trigger:'',
  schedule:null,model:null,status,lastRunAt:null,reason:'Recorded error: work invalid references.',source:{kind:'board',nativeId:'work-recall'},routineHref:null,reads:[],writes:[],checks});
const graphOf=(status:GraphStep['status'],runs:GraphRun[],checks:GraphStep['checks']=[]):WorkflowGraph=>{
  const steps=['collect','readers','verify','synthesis'].map(id=>step(id,status,checks));
  const w:GraphWorkflow={id:'work-recall',title:'Work recall',purpose:'Summarise yesterday.',status,described:true,trigger:null,lastRunAt:null,
    reason:status==='ok'?null:'Recorded error: work invalid references.',note:null,stepIds:steps.map(s=>s.id),runs,where:['board'],routineId:'work-recall'};
  return {workflows:[w],steps} as unknown as WorkflowGraph;
};

test('off-by-default template labels preserve legacy designs and observed failure states',()=>{
  const template={...graphOf('not-built',[]).workflows[0],enabled:false};
  assert.equal(shownStatus(template).label,'Off by default');
  assert.match(shownStatus(template).reason!,/Nothing runs automatically/);
  assert.equal(shownStatus(template,routinesFr).label,'Désactivée par défaut');
  assert.equal(shownStatus({...template,enabled:undefined}).label,'Not built yet');
  assert.equal(shownStatus({...template,enabled:true}).label,'Not built yet');
  assert.equal(shownStatus({...template,status:'failed'}).label,'Failed');
  assert.equal(shownStatus({...template,status:'failed'}).attention,true);
  assert.equal(shownStatus({...template,status:'paused'}).label,'Paused');
});

function harness(){
  const board=new BoardStore(':memory:'),attention=new AttentionStore(board.db);
  let clock=Date.parse('2026-10-29T21:00:00Z');const now=()=>new Date(clock).toISOString();
  const state={graph:graphOf('failed',[{at:'2026-10-29T06:00:00Z',result:'failed',document:false}]),retries:0,diagnoses:0,fixKind:'code' as 'code'|'human',handoffs:[] as string[],handoffState:'queued',handoffCode:null as string|null};
  const deps:RepairDeps={graph:async()=>state.graph,retry:async()=>{state.retries++;return 'started';},
    diagnose:async()=>{state.diagnoses++;return {diagnosis:{cause:'Two topics cite conversation IDs that were not collected.',evidence:['work-brief-pipeline.ts:120'],fixKind:state.fixKind,plan:'Drop unknown IDs before validation.'},nativeId:null,costUsd:0.4};},
    handOff:async text=>{state.handoffs.push(text);return {state:state.handoffState,code:state.handoffCode};},changed:()=>{}};
  return {board,attention,state,deps,now,advance:(ms:number)=>{clock+=ms;},make:()=>new WorkflowRepair(board.db,attention,deps,now)};
}

/** A repair card posted before #610: code no longer writes one, but an open one is still read. */
function legacyCard(h:ReturnType<typeof harness>,repair:WorkflowRepair){
  const i=repair.list(true)[0];
  const card=h.attention.askSystemInTransaction({requestId:randomUUID(),owner:'board:workflow-repair',ref:i.id,system:{kind:'workflow-repair',incidentId:i.id},document:{schema:'board.question/1',format:'choose',purpose:'decision',activityContext:'work',context:[{type:'text',md:'Old card.'}],accepts:{text:true},title:'Old',ask:'Re-run?',why:'Old.',options:[{id:'retry',label:'Re-run',consequence:'c'},{id:'ignore',label:'Ignore',consequence:'c'}]} as never,observedAt:h.now()});
  i.cardId=card.id;i.handoff=null;i.state='needs-owner';h.board.db.prepare('UPDATE workflow_repairs SET payload=? WHERE id=?').run(JSON.stringify(i),i.id);
  return {i,card};
}

test('four failed steps of one job, many refreshes and a restart: one incident, two attempts, one hand-off, no card',async()=>{
  const h=harness();let repair=h.make();
  await repair.sync();await repair.sync();
  assert.equal(repair.list(true).length,1,'one incident for four steps');
  assert.equal(h.state.retries,1);
  // The re-run ends and fails again.
  h.advance(10*60_000);h.state.graph=graphOf('failed',[{at:new Date(Date.parse(h.now())).toISOString(),result:'failed',document:false}]);
  h.advance(60_000);
  repair=h.make();// Board restart
  await repair.sync();await repair.sync();await repair.sync();
  const [i]=repair.list(true);
  assert.equal(repair.list().length,1);
  assert.equal(i.attempts.length,2,'one re-run, one diagnosis');
  assert.equal(h.state.retries,1);assert.equal(h.state.diagnoses,1);
  assert.equal(i.state,'with-manager');assert.equal(h.state.handoffs.length,1,'one message to the manager');
  assert.match(h.state.handoffs[0],/Two topics cite conversation IDs/);
  assert.equal(h.attention.list().length,0,'nothing for Owner');
  assert.equal(h.board.db.prepare('SELECT count(*) n FROM workflow_repairs').get()!.n,1);
});

test('a green graph alone never closes the incident; a finished run after the attempt with met checks does',async()=>{
  const h=harness();const repair=h.make();
  await repair.sync();
  h.advance(60_000);
  // Running now: graph would read ok, but the run is not finished.
  h.state.graph=graphOf('ok',[{at:h.now(),result:'running',document:false}]);
  await repair.sync();
  assert.equal(repair.list(true).length,1);
  // Finished ok but a check is unmet: still open.
  h.state.graph=graphOf('ok',[{at:h.now(),result:'ok',document:true}],[{label:'Recall saved',met:false,detail:'none'}]);
  await repair.sync();
  assert.equal(repair.list(true).length,1);
  h.state.graph=graphOf('ok',[{at:h.now(),result:'ok',document:true}],[{label:'Recall saved',met:true,detail:'3 topics'}]);
  await repair.sync();
  assert.equal(repair.list(true).length,0);
  assert.equal(repair.list()[0].state,'fixed');
});

test('#610: only Owner can act: no card from code; the Board manager gets the incident and asks him; the row says « A besoin de toi »',async()=>{
  const h=harness();h.state.fixKind='human';const repair=h.make();
  await repair.sync();h.advance(46*60_000);await repair.sync();
  const [i]=repair.list(true);
  assert.equal(h.attention.list().length,0,'no system card');
  assert.equal(i.cardId,null);assert.equal(i.state,'needs-owner');
  assert.equal(h.state.handoffs.length,1,'one hand-off to the Board manager');
  assert.ok(h.state.handoffs[0].includes(HUMAN_HANDOFF),'the hand-off says to load ask-owner and use board_ask_human');
  assert.match(h.state.handoffs[0],/^A Board job is broken and its diagnosis says that only Owner can act\./);
  assert.doesNotMatch(h.state.handoffs[0],/Do not ask Owner/);
  const row=repair.decorate(h.state.graph).workflows[0];
  assert.equal(row.repair?.state,'needs-owner');
  const fr=shownStatus(row,routinesFr),en=shownStatus(row);
  assert.equal(fr.label,'A besoin de toi');assert.equal(en.label,'Needs you');
  // No plain sentence from the diagnosis: a fixed line, never the raw cause.
  assert.equal(fr.reason,'Ce travail est bloqué, et seule une action de ta part peut le débloquer. Transmis au Board manager : la question arrive dans ton Inbox.');
  assert.deepEqual(rawDataIn(fr.reason!),[]);assert.match(repair.list(true)[0].diagnosis!.cause,/Two topics cite/,'the raw cause stays in the incident');
  assert.doesNotMatch(en.reason!,/See the card/);
  // Later ticks track the same hand-off: never a second message, never a card.
  await repair.sync();await repair.sync();
  assert.equal(h.state.handoffs.length,1);assert.equal(h.attention.list().length,0);assert.equal(repair.list(true)[0].state,'needs-owner');
  // A hand-off that never reached a manager turn is sent again after the resend window, still as « needs you ».
  const again=harness();again.state.fixKind='human';again.state.handoffState='blocked';again.state.handoffCode='NATIVE_BUSY';const r2=again.make();
  await r2.sync();again.advance(46*60_000);await r2.sync();assert.equal(again.state.handoffs.length,1);
  again.state.handoffState='queued';again.state.handoffCode=null;await r2.sync();
  assert.equal(again.state.handoffs.length,2,'a blocked hand-off runs again');assert.equal(r2.list(true)[0].state,'needs-owner');assert.equal(again.attention.list().length,0);
});

test('an old repair card answered "Re-run it" closes and one more re-run starts in the same episode',async()=>{
  const h=harness();h.state.fixKind='human';const repair=h.make();
  await repair.sync();h.advance(46*60_000);await repair.sync();
  const {i,card}=legacyCard(h,repair);
  h.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',choice:'retry'});
  await repair.sync();
  const after=repair.list(true)[0];
  assert.equal(after.id,i.id);assert.equal(after.cardId,null);assert.equal(h.state.retries,2);
  assert.ok(h.attention.get(card.id).closed);
});

test('decorate shows the repair, never the bare failure, while an episode is open',async()=>{
  const h=harness();const repair=h.make();await repair.sync();
  const g=repair.decorate(h.state.graph);
  assert.equal(g.workflows[0].repair?.state,'retrying');
});

test('only what Owner alone can do reaches him; a blocked hand-off runs again; an old card leaves his Inbox',async()=>{
  const human=harness();human.state.fixKind='human';let repair=human.make();
  await repair.sync();human.advance(46*60_000);await repair.sync();
  assert.equal(repair.list(true)[0].state,'needs-owner');assert.equal(human.attention.list().length,0,'#610: no card from code');assert.equal(human.state.handoffs.length,1);
  const blocked=harness();blocked.state.handoffState='blocked';blocked.state.handoffCode='NATIVE_BUSY';repair=blocked.make();
  await repair.sync();blocked.advance(46*60_000);await repair.sync();
  assert.equal(repair.list(true)[0].handoff?.code,'NATIVE_BUSY');assert.match(repair.decorate(blocked.state.graph).workflows[0].repair!.text,/conversation is busy/);
  blocked.state.handoffState='queued';blocked.state.handoffCode=null;await repair.sync();await repair.sync();
  assert.equal(blocked.state.handoffs.length,2,'sent once more, then no repeat');assert.equal(blocked.attention.list().length,0);
  // A card from before this rule, on a job the manager can fix.
  const old=harness();repair=old.make();await repair.sync();old.advance(46*60_000);await repair.sync();
  const i=repair.list(true)[0];i.state='needs-owner';i.handoff=null;
  const card=old.attention.askSystemInTransaction({requestId:randomUUID(),owner:'board:workflow-repair',ref:i.id,system:{kind:'workflow-repair',incidentId:i.id},document:{schema:'board.question/1',format:'choose',purpose:'decision',activityContext:'work',context:[{type:'text',md:'Old card.'}],accepts:{text:true},title:'Old',ask:'Re-run?',why:'Old.',options:[{id:'retry',label:'Re-run',consequence:'c'},{id:'ignore',label:'Ignore',consequence:'c'}]} as never,observedAt:old.now()});
  i.cardId=card.id;old.board.db.prepare('UPDATE workflow_repairs SET payload=? WHERE id=?').run(JSON.stringify(i),i.id);
  await repair.sync();
  assert.ok(old.attention.get(card.id).closed);assert.equal(repair.list(true)[0].cardId,null);assert.equal(repair.list(true)[0].state,'with-manager');assert.equal(old.state.handoffs.length,2);
});

test('rules: no blind re-run for push, permission or a second failure; diagnosis must be JSON',()=>{
  assert.equal(retryable('git push rejected: non-fast-forward',[]),false);
  assert.equal(retryable('line 13: Operation not permitted',[]),false);
  assert.equal(retryable('Recorded error: work invalid references.',[]),true);
  assert.equal(retryable('x',[{at:'2026-10-29T00:00:00Z',kind:'retry',outcome:'started'}]),false);
  assert.throws(()=>parseDiagnosis('I think it is broken.'));
  assert.equal(parseDiagnosis('Here: {"cause":"c","evidence":[],"fixKind":"human","plan":"p"}').fixKind,'human');
  const long=parseDiagnosis(JSON.stringify({cause:'c'.repeat(1500),evidence:Array(12).fill('e'.repeat(500)),fixKind:'code',plan:'p'.repeat(2000)}));
  assert.deepEqual([long.cause.length,long.evidence.length,long.evidence[0].length,long.plan.length],[1000,8,400,1500],'a long answer is cut, never thrown away');
  const i={attempts:[{at:'2026-10-29T10:00:00Z',kind:'retry',outcome:'started'}],openedAt:'2026-10-29T09:00:00Z',stepIds:['work-recall/collect']} as unknown as RepairIncident;
  const g=graphOf('ok',[{at:'2026-10-29T09:30:00Z',result:'ok',document:true}]);
  assert.equal(verifiedFixed(i,g.workflows[0],g.steps),false,'a success before the attempt proves nothing');
});

test('a partial run reads Partial, not Failed, and leaves Needs attention; a real failure stays red; a card still needs him',()=>{
  const row=(result:GraphRun['result'],repair?:GraphWorkflow['repair'])=>({...graphOf('failed',[{at:'2026-11-01T06:00:00Z',result,document:false}]).workflows[0],repair});
  const partial=row('partial');
  assert.equal(shownStatus(partial).label,'Partial');
  assert.equal(shownStatus(partial).status,'waiting');
  assert.equal(workflowGroup(partial),'other');
  const failed=row('failed');
  assert.equal(shownStatus(failed).label,'Failed');
  assert.equal(workflowGroup(failed),'attention');
  const asked=row('partial',{state:'needs-owner',text:'Cause.',cardId:'input:1'});
  assert.equal(shownStatus(asked).label,'Needs you');
  assert.equal(workflowGroup(asked),'attention');
  assert.equal(workflowGroup(row('failed',{state:'retrying',text:'Re-running.',cardId:null})),'attention');
});

test('a hand-off waits for the manager: a pending prompt or a running turn is never touched',()=>{
  assert.equal(managerBusy('waiting'),'MANAGER_WAITS_FOR_A_PROMPT');assert.equal(managerBusy('busy'),'MANAGER_BUSY');assert.equal(managerBusy('shell'),'MANAGER_BUSY');
  assert.equal(managerBusy('idle'),null);assert.equal(managerBusy(undefined),null,'no process: the conversation is free');
});

test('what he types on an old card goes to the manager with his words; an unanswered old card leaves his Inbox',async()=>{
  for(const fixKind of ['code','human'] as const){
    const h=harness();h.state.fixKind='human';const repair=h.make();
    await repair.sync();h.advance(46*60_000);await repair.sync();
    const {i,card}=legacyCard(h,repair),sent=h.state.handoffs.length;
    if(fixKind==='code'){i.diagnosis!.fixKind='code';i.cardId=card.id;h.board.db.prepare('UPDATE workflow_repairs SET payload=? WHERE id=?').run(JSON.stringify(i),i.id);}
    h.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',text:'fix then rerun'});
    await repair.sync();
    const after=repair.list(true)[0];
    assert.equal(after.state,'with-manager');assert.equal(after.cardId,null);assert.ok(h.attention.get(card.id).closed);
    assert.match(h.state.handoffs.at(-1)!,/Owner answered on its card: "fix then rerun"/);
    await repair.sync();assert.equal(h.state.handoffs.length,sent+1,'once');
  }
  // #610: an old card on a job only he can fix, still unanswered: it closes and the manager asks him instead.
  const h=harness();h.state.fixKind='human';const repair=h.make();
  await repair.sync();h.advance(46*60_000);await repair.sync();
  const {card}=legacyCard(h,repair),sent=h.state.handoffs.length;
  await repair.sync();
  assert.ok(h.attention.get(card.id).closed);assert.equal(repair.list(true)[0].cardId,null);assert.equal(repair.list(true)[0].state,'needs-owner');
  assert.equal(h.state.handoffs.length,sent+1);assert.ok(h.state.handoffs.at(-1)!.includes(HUMAN_HANDOFF));
});

test('a transcript whose first rows hold no folder is still readable from its tail',()=>{
  const id='ecea7dff-182d-40e2-b49e-749b4cae5c1e',row=(cwd:string)=>({sessionId:id,cwd});
  assert.equal(claudeSessionMeta([{sessionId:id,type:'custom-title'},{type:'file-history-snapshot'}],[row('/a'),row('/b')],id).cwd,'/b');
  assert.equal(claudeSessionMeta([row('/first')],[row('/b')],id).cwd,'/first','the head wins, as before');
  assert.equal(claudeSessionMeta([],[{sessionId:'other',cwd:'/x'}],id),undefined);
});

// 2/11: Owner turned codex-baseline-refresh off in launchd. A job that does not run has nothing left to repair.
test('a job turned off closes its incident and its card',async()=>{
  const h=harness();const repair=h.make();
  await repair.sync();
  assert.equal(repair.list(true).length,1);
  h.advance(60_000);
  h.state.graph=graphOf('paused',[]);
  await repair.sync();
  assert.equal(repair.list(true).length,0);
  assert.equal(repair.list()[0].state,'fixed');
});

test('another job turned off never closes this incident',async()=>{
  const h=harness();const repair=h.make();
  await repair.sync();
  h.advance(60_000);
  const g=graphOf('failed',[]);(g.workflows[0] as {status:string}).status='paused';
  h.state.graph=g;
  await repair.sync();
  assert.equal(repair.list(true).length,1,'its own steps still fail');
});

test('a hand-off that never reached a manager turn shows "Not delivered", is sent again after an hour, and says "has it" only once a turn starts',async()=>{
  const h=harness();const deliveries:({state:'delivered'|'queued'|'failed';code:string|null}|null)[]=[];
  let next:{state:'delivered'|'queued'|'failed';code:string|null}|null={state:'queued',code:'NATIVE_HELD_IN_CLAUDE'};
  const seen:{requestId:string|null;sessionId:string|null}[]=[];
  h.deps.handOff=async text=>{h.state.handoffs.push(text);return {state:'queued',code:null,sessionId:'claude:11111111-1111-4111-8111-111111111111'};};
  h.deps.delivery=async x=>{seen.push(x);deliveries.push(next);return next;};
  const repair=h.make();
  await repair.sync();h.advance(46*60_000);await repair.sync();
  let i=repair.list(true)[0];
  assert.equal(i.state,'with-manager');assert.equal(h.state.handoffs.length,1);
  assert.ok(i.handoff?.requestId,'the request id is kept to find the message again');assert.equal(i.handoff?.sessionId,'claude:11111111-1111-4111-8111-111111111111');
  // Waiting in a queue that Claude Desktop holds: not "has it".
  await repair.sync();i=repair.list(true)[0];
  let shown=repair.decorate(h.state.graph).workflows[0];
  assert.equal(seen.at(-1)?.requestId,i.handoff?.requestId);
  assert.doesNotMatch(shown.repair!.text,/has it/);assert.match(shown.repair!.text,/Claude Desktop holds its conversation/);assert.equal(shown.repair!.delivery,'queued');
  // 2 Nov: the manager's turn failed on the Claude weekly limit.
  next={state:'failed',code:'CLAUDE_PLAN_LIMIT_REACHED'};await repair.sync();
  shown=repair.decorate(h.state.graph).workflows[0];
  assert.equal(shown.repair!.delivery,'failed');assert.match(shown.repair!.text,/^Not delivered to the Board manager \(the Claude usage limit stopped its turn\)/);
  const row=shownStatus({...shown,status:'failed'});assert.equal(row.label,'Not delivered');assert.equal(row.attention,true);
  assert.equal(h.state.handoffs.length,1,'no resend inside the hour');
  h.advance(61*60_000);next={state:'delivered',code:null};await repair.sync();
  assert.equal(h.state.handoffs.length,2,'sent again after an hour');
  i=repair.list(true)[0];assert.equal(i.handoff?.state,'queued');
  await repair.sync();await repair.sync();
  shown=repair.decorate(h.state.graph).workflows[0];
  assert.equal(shown.repair!.text,'The Board manager received the handoff. No repair worker is running.');assert.equal(shown.repair!.delivery,'delivered');
  assert.equal(shownStatus({...shown,status:'failed'}).label,'Awaiting repair');
  assert.equal(h.state.handoffs.length,2,'a delivered hand-off is not sent again');
});

test('delivery reads the native turn and queue: plan-limit turn, old manager queue withdrawn, legacy hand-off found by incident id',()=>{
  const board=new BoardStore(':memory:'),db=board.db;
  db.exec(`CREATE TABLE IF NOT EXISTS native_chat_bindings(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS native_chat_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER)`);
  const oldManager='claude:ecea7dff-182d-40e2-b49e-749b4cae5c1e',manager='claude:0498de09-a404-4799-ace0-c7342d082709';
  const turn=(requestId:string,status:string,text:string,error:string|null=null)=>db.prepare('INSERT INTO native_chat_turns VALUES(?,?,?,?,?,?)')
    .run(randomUUID(),requestId,oldManager,'h',JSON.stringify({requestId,sessionId:oldManager,status,text,error,startedAt:'2026-11-02T17:31:13Z'}),null);
  const queues=new Map<string,{requestId:string;text:string}[]>([[oldManager,[{requestId:'q-old',text:'A Board job is broken… Incident inc-weekly.'}]],[manager,[{requestId:'q-held',text:'… Incident inc-coach.'}]]]);
  for(const [id,queue] of queues)db.prepare('INSERT INTO native_chat_bindings VALUES(?,?)').run(id,JSON.stringify({queue}));
  const withdrawn:string[]=[];
  const queue={knows:(id:string,r:string)=>Boolean(queues.get(id)?.some(q=>q.requestId===r)),waitingCode:(id:string)=>id===manager?'NATIVE_HELD_IN_CLAUDE':null,
    withdraw:(id:string,r:string)=>{withdrawn.push(`${id}/${r}`);queues.set(id,queues.get(id)!.filter(q=>q.requestId!==r));}};
  turn('t-limit','failed','A Board job is broken… Incident inc-evening.',"You've hit your weekly limit · resets 11pm (Europe/Paris)");
  turn('t-done','completed','… Incident inc-memory.');
  turn('t-ext','interrupted','… Incident inc-brief.','NATIVE_EXTERNAL_WRITER');
  try{
    assert.deepEqual(handoffDeliveryIn(db,queue,manager,{requestId:'t-limit',sessionId:oldManager,incidentId:'x'}),{state:'failed',code:'CLAUDE_PLAN_LIMIT_REACHED',requestId:'t-limit',sessionId:oldManager});
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:'t-done',sessionId:oldManager,incidentId:'x'})?.state,'delivered');
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:'t-ext',sessionId:oldManager,incidentId:'x'})?.code,'MANAGER_TURN_INTERRUPTED');
    // Legacy rows (no ids) are found by "Incident <id>." in the turn or the queue.
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:null,sessionId:null,incidentId:'inc-evening'})?.code,'CLAUDE_PLAN_LIMIT_REACHED');
    assert.deepEqual(handoffDeliveryIn(db,queue,manager,{requestId:null,sessionId:null,incidentId:'inc-coach'}),{state:'queued',code:'NATIVE_HELD_IN_CLAUDE',requestId:'q-held',sessionId:manager});
    // Waiting in a session that is no longer the manager: withdrawn there, so the next hand-off reaches the current one.
    assert.deepEqual(handoffDeliveryIn(db,queue,manager,{requestId:null,sessionId:null,incidentId:'inc-weekly'}),{state:'failed',code:'MANAGER_CHANGED',requestId:'q-old',sessionId:oldManager});
    assert.deepEqual(withdrawn,[`${oldManager}/q-old`]);
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:'gone',sessionId:manager,incidentId:'x'})?.code,'HANDOFF_LOST');
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:'r',sessionId:'codex:019a0000-0000-7000-8000-000000000000',incidentId:'x'}),null,'Codex threads: unknown');
    assert.equal(handoffDeliveryIn(db,queue,manager,{requestId:null,sessionId:null,incidentId:'none'}),null);
  }finally{board.close();}
});

/** Real native-chat tables, a fake queue, and a manager that can change: the delivery check end to end. */
function liveHandoff(){
  const h=harness(),db=h.board.db;
  db.exec(`CREATE TABLE IF NOT EXISTS native_chat_bindings(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS native_chat_turns(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,session_id TEXT NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,owner_pid INTEGER)`);
  const m1='claude:11111111-1111-4111-8111-111111111111',m2='claude:22222222-2222-4222-8222-222222222222';
  const live={manager:m1,queues:new Map<string,{requestId:string;text:string}[]>(),withdrawn:[] as string[],sentTo:[] as string[]};
  const queue={knows:(id:string,r:string)=>Boolean(live.queues.get(id)?.some(q=>q.requestId===r)),waitingCode:()=>null,
    withdraw:(id:string,r:string)=>{live.withdrawn.push(`${id}/${r}`);live.queues.set(id,(live.queues.get(id)??[]).filter(q=>q.requestId!==r));}};
  h.deps.handOff=async(text,requestId)=>{h.state.handoffs.push(text);live.sentTo.push(live.manager);live.queues.set(live.manager,[...(live.queues.get(live.manager)??[]),{requestId,text}]);return {state:'queued',code:null,sessionId:live.manager};};
  h.deps.delivery=async x=>handoffDeliveryIn(db,queue,live.manager,x);
  /** The native chat takes the queued message and starts a turn with `status`. */
  const start=(status:string)=>{const id=live.sentTo.at(-1)!,item=live.queues.get(id)!.shift()!;
    db.prepare('INSERT INTO native_chat_turns VALUES(?,?,?,?,?,?)').run(randomUUID(),item.requestId,id,'h',JSON.stringify({requestId:item.requestId,sessionId:id,status,text:item.text,error:null}),null);return item;};
  const setStatus=(requestId:string,status:string)=>db.prepare("UPDATE native_chat_turns SET payload=json_set(payload,'$.status',?) WHERE request_id=?").run(status,requestId);
  /** native-chat.ts requeue(): a start that never ran goes back to the head of the queue and its turn row is deleted. */
  const requeue=(item:{requestId:string;text:string})=>{const id=live.sentTo.at(-1)!;db.prepare('DELETE FROM native_chat_turns WHERE request_id=?').run(item.requestId);live.queues.set(id,[item,...(live.queues.get(id)??[])]);};
  return {h,live,m1,m2,start,setStatus,requeue};
}
async function toManager(h:ReturnType<typeof harness>){const repair=h.make();await repair.sync();h.advance(46*60_000);await repair.sync();return repair;}

test('a waiting job delivery check preserves an incident resolved by another worker',async()=>{
  const h=harness(),repair=await toManager(h);
  let release:()=>void=()=>undefined;
  try{
    const entered=new Promise<void>(resolve=>{
      h.deps.delivery=()=>new Promise(done=>{release=()=>done({state:'delivered',code:null});resolve();});
    });
    const checking=repair.sync();
    await entered;
    h.advance(60_000);
    h.state.graph=graphOf('ok',[{at:h.now(),result:'ok',document:true}],[{label:'Recall saved',met:true,detail:'Output saved.'}]);
    await h.make().sync();
    assert.equal(repair.list(true).length,0);
    assert.equal(repair.list(false).length,1);
    const current=repair.list(false)[0];
    release();
    await checking;
    assert.equal(repair.list(true).length,0,'the delivery check cannot reopen the resolved job');
    assert.deepEqual(repair.list(false),[current],'the closed history keeps its resolution');
    assert.equal(h.state.handoffs.length,1);
  }finally{release();await repair.shutdown();h.board.close();}
});

test('Sol, PR 52: a start that falls back into the queue is not delivered; after the manager changes it is withdrawn and sent once to the new one',async()=>{
  const {h,live,m1,m2,start,requeue}=liveHandoff();
  const repair=await toManager(h);
  assert.equal(h.state.handoffs.length,1);assert.deepEqual(live.sentTo,[m1]);
  const item=start('starting');await repair.sync();
  let i=repair.list(true)[0];
  assert.equal(i.handoff?.state,'queued','starting is not delivered');assert.equal(i.handoff?.code,'MANAGER_TURN_STARTING');
  assert.doesNotMatch(repair.decorate(h.state.graph).workflows[0].repair!.text,/has it/);
  requeue(item);live.manager=m2;h.advance(61*60_000);await repair.sync();
  assert.deepEqual(live.withdrawn,[`${m1}/${item.requestId}`],'the old message is withdrawn');
  assert.equal(h.state.handoffs.length,2,'exactly one resend');assert.deepEqual(live.sentTo,[m1,m2]);
  i=repair.list(true)[0];assert.equal(i.handoff?.sessionId,m2);assert.equal(i.handoff?.state,'queued');
  h.advance(3*60*60_000);await repair.sync();await repair.sync();
  assert.equal(h.state.handoffs.length,2,'no further resend while it waits for the current manager');
});

test('a hand-off whose manager turn really ran is delivered and never sent again',async()=>{
  const {h,live,m1,m2,start,setStatus}=liveHandoff();
  const repair=await toManager(h);
  const item=start('starting');await repair.sync();
  setStatus(item.requestId,'running');await repair.sync();
  assert.equal(repair.list(true)[0].handoff?.state,'delivered');
  assert.equal(repair.decorate(h.state.graph).workflows[0].repair!.text,'The Board manager received the handoff. No repair worker is running.');
  setStatus(item.requestId,'completed');live.manager=m2;
  for(let n=0;n<4;n++){h.advance(2*60*60_000);await repair.sync();}
  assert.equal(h.state.handoffs.length,1);assert.deepEqual(live.sentTo,[m1]);assert.deepEqual(live.withdrawn,[]);
  assert.equal(repair.list(true)[0].handoff?.state,'delivered');
});

test('#610: the diagnosis gives one plain French sentence for him; /workflows shows only that; a raw one is dropped',async()=>{
  const plain=parseDiagnosis('{"cause":"today.json stale since 16:16 UTC (CLAUDE.md:34)","evidence":["CLAUDE.md:34"],"fixKind":"human","plan":"Owner chooses.","forOwner":"Le Coach ne met plus à jour ta journée depuis cet après-midi. Deuxième phrase."}');
  assert.equal(plain.forOwner,'Le Coach ne met plus à jour ta journée depuis cet après-midi.');
  assert.match(plain.cause,/16:16 UTC/,'the raw cause is kept as it came');
  for(const raw of ['Owner doit choisir.','Voir CLAUDE.md:34.','Bloqué depuis 16:16 UTC.','{"a":1}','x'.repeat(260)])assert.equal(plainSentence(raw),null,raw.slice(0,30));
  assert.equal(parseDiagnosis('{"cause":"c","evidence":[],"fixKind":"human","plan":"p","forOwner":"Voir today.json:531"}').forOwner,undefined);
  assert.equal(parseDiagnosis('{"cause":"c","evidence":[],"fixKind":"human","plan":"p"}').forOwner,undefined,'an older answer still parses');
  const h=harness();h.state.fixKind='human';
  h.deps.diagnose=async()=>({diagnosis:{cause:'today.json stale since 16:16 UTC; CLAUDE.md:34.',evidence:['CLAUDE.md:34'],fixKind:'human',plan:'p',forOwner:'Le Coach ne met plus à jour ta journée.'},nativeId:null,costUsd:0});
  const repair=h.make();await repair.sync();h.advance(46*60_000);await repair.sync();
  const shown=shownStatus(repair.decorate(h.state.graph).workflows[0],routinesFr);
  assert.equal(shown.label,'A besoin de toi');
  assert.equal(shown.reason,'Le Coach ne met plus à jour ta journée. Transmis au Board manager : la question arrive dans ton Inbox.');
  assert.match(repair.list(true)[0].diagnosis!.cause,/CLAUDE\.md:34/);assert.match(h.state.handoffs[0],/CLAUDE\.md:34/,'the manager still gets the raw diagnosis');
});

test('#610 review: the row says the manager asks him only once the hand-off left; each failure mode reads « Pas encore transmis »',async()=>{
  const cases:[string,string,string|null,string][]=[
    ['busy conversation','blocked','NATIVE_BUSY','Pas encore transmis au Board manager.'],
    ['plan limit','failed','CLAUDE_PLAN_LIMIT_REACHED','Pas encore transmis au Board manager.'],
    ['queued','queued',null,'Transmis au Board manager : la question arrive dans ton Inbox.'],
    ['delivered, no card yet','delivered',null,'Transmis au Board manager : la question arrive dans ton Inbox.'],
  ];
  for(const [name,state,code,hint] of cases){
    const h=harness();h.state.fixKind='human';h.state.handoffState=state;h.state.handoffCode=code;const repair=h.make();
    await repair.sync();h.advance(46*60_000);await repair.sync();
    const row=repair.decorate(h.state.graph).workflows[0],shown=shownStatus(row,routinesFr);
    assert.equal(repair.list(true)[0].state,'needs-owner',name);
    assert.equal(row.repair?.delivery,state==='blocked'?'not-sent':state,name);
    assert.equal(shown.label,'A besoin de toi',name);assert.equal(shown.attention,true,name);
    assert.ok(shown.reason!.endsWith(hint),`${name}: ${shown.reason}`);
    assert.equal(h.attention.list().length,0,`${name}: a manager exists, so no card`);
  }
});

test('#610 review: with no Board manager at all, one plain card from the diagnosis sentence reaches him, stays open, and its buttons work',async()=>{
  const h=harness();h.state.fixKind='human';h.state.handoffState='blocked';h.state.handoffCode='NO_BOARD_MANAGER';
  h.deps.diagnose=async()=>({diagnosis:{cause:'today.json stale since 16:16 UTC; CLAUDE.md:34.',evidence:['CLAUDE.md:34'],fixKind:'human',plan:'Owner chooses.',forOwner:'Le Coach ne met plus à jour ta journée.'},nativeId:null,costUsd:0});
  const repair=h.make();await repair.sync();h.advance(46*60_000);await repair.sync();
  const [card]=h.attention.list();assert.ok(card,'one card');
  const doc=card.document!;
  assert.deepEqual(rawDataInCard(doc),[]);
  assert.equal(doc.title,'Work recall a besoin de toi');assert.equal(doc.ask,'Le Coach ne met plus à jour ta journée.');
  assert.match(doc.why!,/Aucun Board manager/);
  assert.deepEqual(doc.options!.map(o=>o.label),['Vérifier à nouveau','Ignorer jusqu’au prochain succès']);
  const i=repair.list(true)[0];assert.equal(i.cardId,card.id);assert.equal(i.fallbackCard,true);assert.equal(i.state,'needs-owner');
  assert.equal(shownStatus(repair.decorate(h.state.graph).workflows[0],routinesFr).reason,'Le Coach ne met plus à jour ta journée. Vois la carte dans ton Inbox.');
  // Later ticks keep the same open card: never closed unanswered, never a second one.
  await repair.sync();h.advance(60*60_000);await repair.sync();
  assert.equal(h.attention.list().length,1);assert.ok(!h.attention.get(card.id).closed);
  // « Ignorer » works as before.
  h.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',choice:'ignore'});
  await repair.sync();assert.equal(repair.list(true)[0].state,'gave-up');
  // A diagnosis without a sentence, or a title that is not plain, still gives a plain card.
  const raw=fallbackCard({...i,workflowTitle:'job scripts/coach.sh',diagnosis:{...i.diagnosis!,forOwner:undefined}});
  assert.deepEqual(rawDataInCard(raw),[]);assert.equal(raw.title,'Un travail du Board a besoin de toi');
  assert.equal(raw.ask,'Ce travail est bloqué, et seule une action de ta part peut le débloquer.');
  // A manager exists but is busy: no card.
  const busy=harness();busy.state.fixKind='human';busy.state.handoffState='blocked';busy.state.handoffCode='MANAGER_BUSY';const r2=busy.make();
  await r2.sync();busy.advance(46*60_000);await r2.sync();assert.equal(busy.attention.list().length,0);
});

test('#610 follow-up: « te pose la question » only once the manager card exists, linked; the raw cause is folded, never in the reason',async()=>{
  const h=harness();h.state.fixKind='human';
  h.deps.diagnose=async()=>({diagnosis:{cause:'today.json stale since 16:16 UTC; CLAUDE.md:34. Owner must choose. {"state":"missing"}',evidence:['CLAUDE.md:34'],fixKind:'human',plan:'p',forOwner:'Le Coach ne met plus à jour ta journée.'},nativeId:null,costUsd:0});
  const repair=h.make();await repair.sync();h.advance(46*60_000);await repair.sync();
  const i=repair.list(true)[0];assert.ok(i.askRequestId);
  assert.ok(h.state.handoffs[0].includes(`Use requestId ${i.askRequestId} in board_ask_human`),'the hand-off names the requestId');
  let row=repair.decorate(h.state.graph).workflows[0];
  assert.equal(row.repair?.cardId,null);assert.match(shownStatus(row,routinesFr).reason!,/Transmis au Board manager : la question arrive dans ton Inbox\.$/);
  assert.match(row.repair!.technical!,/CLAUDE\.md:34/);assert.deepEqual(rawDataIn(shownStatus(row,routinesFr).reason!),[]);
  // The manager asks with that requestId: the row now says it, and links the card.
  const manager='claude:'+randomUUID();
  const card=h.attention.ask({sessionId:manager,parent:manager.slice(7),toolUseId:'t',attribution:'connection'},{requestId:i.askRequestId!,document:{schema:'board.question/1',format:'choose',purpose:'decision',subject:'other',title:'Ta journée',ask:'Le Coach ne met plus à jour ta journée. Tu fais une pause ?',accepts:{text:true},options:[{id:'a',label:'Oui'},{id:'b',label:'Non'}]} as never});
  row=repair.decorate(h.state.graph).workflows[0];
  assert.equal(row.repair?.cardId,card.id);assert.equal(row.repair?.askedBy,'manager');
  assert.match(shownStatus(row,routinesFr).reason!,/Le Board manager te pose la question dans l’Inbox\.$/);
  h.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',choice:'a'});
  row=repair.decorate(h.state.graph).workflows[0];
  assert.match(shownStatus(row,routinesFr).reason!,/Tu as répondu au Board manager\.$/);
});
