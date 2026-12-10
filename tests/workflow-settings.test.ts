import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { AttentionStore } from '../server/attention';
import { WorkflowSettingsRegistry, settingsRisks, settingsChangeLines, modelWords } from '../server/workflow-settings';
import { rawDataInCard } from '../shared/plain-card';
import { WorkflowScheduleClock, nextScheduledAt } from '../server/workflow-schedule';
import { PersonalAgentRuntime, type PersonalTurnInput } from '../server/personal-agent-runtime';
import type { WorkflowId, WorkflowSettings, SettingsActor } from '../shared/workflow-settings';

const human:SettingsActor={kind:'human',id:'Owner'};
const coordinator:SettingsActor={kind:'coordinator',id:'coordinator:synthetic',nativeId:'codex:'+randomUUID(),conversationId:randomUUID(),turnId:randomUUID()};
const seeds=():Record<'reader' | 'coach' | 'tutor', WorkflowSettings>=>({
  reader:{enabled:false,provider:'claude',model:'claude-haiku-5-5',effort:'max',schedule:{kind:'daily',times:['03:00'],timezone:'Europe/Paris',onWake:true},limits:{kind:'calls',maxCallsPerDay:8,maxTokensPerDay:100000,maxTimeMs:120000}},
  coach:{enabled:true,provider:'claude',model:'claude-opus-5-5',effort:null,schedule:{kind:'interval',minutes:120,onWake:true},limits:{kind:'claude',human:{maxBudgetUsd:4,maxTurns:60,maxTimeMs:900000},automatic:{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180000},maxBudgetPerDay:12}},
  tutor:{enabled:true,provider:'claude',model:'claude-opus-5-5',effort:null,schedule:{kind:'interval',minutes:120,onWake:true},limits:{kind:'claude',human:{maxBudgetUsd:4,maxTurns:60,maxTimeMs:900000},automatic:{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180000},maxBudgetPerDay:12}},
});
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'workflow-settings-')),path=join(root,'board.sqlite'),db=new BoardStore(path),notices=new Map<string,string>();
  let registry:WorkflowSettingsRegistry;
  const attention=new AttentionStore(db.db,{savedInTransaction:r=>registry.answerInTransaction(r),committed:()=>registry.flushNotices(),collectedInTransaction:()=>{},closedInTransaction:r=>registry.closeInTransaction(r)});
  registry=new WorkflowSettingsRegistry(db.db,seeds(),attention,(_actor,id,text)=>{notices.set(id,text);});
  return {root,path,db,attention,registry,notices,close:()=>{registry.stop();db.close();rmSync(root,{recursive:true,force:true});}};
}
const update=(entry:ReturnType<WorkflowSettingsRegistry['get']>,settings:WorkflowSettings)=>({requestId:randomUUID(),expectedVersion:entry.version,settings,reason:'Synthetic settings change'});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};

 test('journal versions serialize two writers, preserve retries and roll back by appending a new version',()=>{
  const f=fixture(),other=new BoardStore(f.path);try{
    const second=new WorkflowSettingsRegistry(other.db,seeds(),new AttentionStore(other.db)),initial=f.registry.get('reader');
    const first=update(initial,{...initial.settings,limits:{kind:'calls',maxCallsPerDay:4,maxTokensPerDay:50000,maxTimeMs:60000}});
    const changed=f.registry.update('reader',first,human);assert.equal(changed.status,'applied');assert.equal(changed.entry.version,2);
    assert.throws(()=>second.update('reader',update(initial,initial.settings),human),/WORKFLOW_VERSION_CONFLICT/);
    assert.equal(f.registry.update('reader',first,human).entry.version,2);assert.equal(f.registry.history('reader').changes.length,2);
    assert.throws(()=>f.registry.update('reader',{...first,settings:initial.settings},human),/WORKFLOW_REQUEST_CONFLICT/);
    const rollback=f.registry.rollback('reader',{requestId:randomUUID(),expectedVersion:2,targetVersion:1,reason:'Undo synthetic change'},human);
    assert.equal(rollback.entry.version,3);assert.deepEqual(rollback.entry.settings,initial.settings);assert.equal(f.registry.history('reader').changes[0].rollbackOf,1);
    const restarted=new WorkflowSettingsRegistry(other.db,{...seeds(),reader:first.settings},new AttentionStore(other.db));assert.deepEqual(restarted.get('reader').settings,initial.settings);
    assert.equal(restarted.history('reader').changes.length,3);
  }finally{other.close();f.close();}
});

test('resource increases wait for a concrete human approval; replay cannot apply the change twice',()=>{
  const f=fixture();try{
    const initial=f.registry.get('reader'),request=update(initial,{...initial.settings,enabled:true});
    const pending=f.registry.update('reader',request,coordinator);assert.equal(pending.status,'confirmation-required');if(pending.status!=='confirmation-required')return;
    assert.equal(f.registry.get('reader').version,1);assert.equal(f.registry.get('reader').settings.enabled,false);assert.equal(f.attention.list().length,1);
    const replay=f.registry.update('reader',request,coordinator);assert.equal(replay.status,'confirmation-required');assert.equal(f.attention.list().length,1);
    const card=f.attention.get(pending.proposal.questionId);assert.equal(card.document!.ask,'Le Lecteur serait activé. Appliquer au prochain passage ?');assert.deepEqual(rawDataInCard(card.document),[],'#610: no raw settings in the card');
    const reply={requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response' as const,choice:'approve'};
    f.attention.answer(card.id,reply);assert.equal(f.registry.get('reader').version,2);assert.equal(f.registry.get('reader').settings.enabled,true);
    f.attention.answer(card.id,reply);assert.equal(f.registry.get('reader').version,2);assert.equal(f.notices.size,2);
    const change=f.registry.history('reader').changes[0];assert.equal(change.actor.id,coordinator.id);assert.equal(change.approval?.answerRequestId,reply.requestId);
    assert.equal(f.registry.update('reader',request,coordinator).status,'applied');
  }finally{f.close();}
});

test('stale, refused and deleted confirmations cannot grant a later resource increase',()=>{
  const f=fixture();try{
    const initial=f.registry.get('reader'),p=f.registry.update('reader',update(initial,{...initial.settings,enabled:true}),coordinator);assert.equal(p.status,'confirmation-required');if(p.status!=='confirmation-required')return;
    f.registry.update('reader',update(initial,{...initial.settings,effort:'low'}),human);
    const card=f.attention.get(p.proposal.questionId);f.attention.answer(card.id,{requestId:randomUUID(),revision:card.revision,contentHash:card.contentHash,route:'tool-response',choice:'approve'});
    assert.equal(f.registry.proposals()[0].status,'stale');assert.equal(f.registry.get('reader').version,2);assert.equal(f.registry.get('reader').settings.enabled,false);
    const current=f.registry.get('reader'),deleted=f.registry.update('reader',update(current,{...current.settings,enabled:true}),coordinator);if(deleted.status!=='confirmation-required')throw Error('expected proposal');
    const q=f.attention.get(deleted.proposal.questionId);f.attention.disposition(q.id,{revision:q.revision,contentHash:q.contentHash,action:'delete'});
    assert.throws(()=>f.attention.answer(q.id,{requestId:randomUUID(),revision:q.revision,contentHash:q.contentHash,route:'tool-response',choice:'approve'}),/REQUEST_CLOSED/);
    assert.equal(f.registry.proposals()[0].status,'rejected');assert.equal(f.registry.get('reader').version,2);
    const free=f.registry.update('reader',update(current,{...current.settings,enabled:true}),coordinator);if(free.status!=='confirmation-required')throw Error('expected proposal');
    const q2=f.attention.get(free.proposal.questionId);f.attention.answer(q2.id,{requestId:randomUUID(),revision:q2.revision,contentHash:q2.contentHash,route:'tool-response',text:'Maybe later'});
    assert.equal(f.registry.proposals()[0].status,'rejected');assert.equal(f.registry.get('reader').version,2);
  }finally{f.close();}
});

test('a coordinator can reduce limits immediately; model changes remain explicitly unclassified costs and permissions are immutable',()=>{
  const f=fixture();try{
    const r=f.registry.get('reader');assert.equal(f.registry.update('reader',update(r,{...r.settings,limits:{kind:'calls',maxCallsPerDay:2,maxTokensPerDay:10000,maxTimeMs:30000}}),coordinator).status,'applied');
    const next=f.registry.get('reader');assert.ok(settingsRisks(next.settings,{...next.settings,model:'gpt-6-astra'}).includes('model-cost-unclassified'));
    // Codex caps with a Claude reader, or the reverse, never validate; a strong reader is refused on either provider.
    assert.throws(()=>f.registry.update('reader',update(next,{...next.settings,provider:'codex',model:'gpt-6-luna'} as WorkflowSettings),human));
    assert.throws(()=>f.registry.update('reader',update(next,{...next.settings,model:'claude-sonnet-5-5'}),human),/WORKFLOW_BULK_MODEL_REFUSED/);
    assert.throws(()=>f.registry.update('coach',update(f.registry.get('coach'),{...next.settings} as WorkflowSettings),human),/WORKFLOW_PROVIDER_NOT_SUPPORTED/);
    assert.throws(()=>f.registry.update('reader',{...update(next,next.settings),settings:{...next.settings,permissions:'write-anywhere'}},human));
    assert.throws(()=>f.registry.update('reader',update(next,{...next.settings,limits:{kind:'calls',maxCallsPerDay:0,maxTokensPerDay:10000,maxTimeMs:30000}}),human));
    assert.equal(f.registry.get('reader').version,2);
  }finally{f.close();}
});

test('an announcement interrupted after publication retries the same durable notice identity',()=>{
  const f=fixture();try{
    const published=new Set<string>();let fail=true;
    const registry=new WorkflowSettingsRegistry(f.db.db,seeds(),f.attention,(_actor,id)=>{published.add(id);if(fail)throw Error('uncertain announcement');});
    const entry=registry.get('coach');registry.update('coach',update(entry,{...entry.settings,enabled:false}),coordinator);assert.equal(published.size,1);
    fail=false;registry.flushNotices();registry.flushNotices();assert.equal(published.size,1);
    assert.equal(f.db.db.prepare('SELECT count(*) n FROM workflow_settings_notices WHERE sent=0').get()!.n,0);
  }finally{f.close();}
});

test('a running role keeps its admitted version while the next run uses the new limits and model',async()=>{
  const f=fixture(),entered=deferred(),release=deferred(),calls:PersonalTurnInput[]=[];
  const agents=new PersonalAgentRuntime(f.db.db,[{role:'coach',directory:f.root}],async input=>{calls.push(input);if(calls.length===1){entered.resolve();await release.promise;}return {nativeId:input.nativeId,text:'Synthetic completion'};},{enabled:true,autoPump:false,settings:role=>f.registry.get(role)});
  try{
    agents.humanMessage('coach',{requestId:randomUUID(),text:'First synthetic turn'});const first=agents.pump('coach');await entered.promise;
    const before=f.registry.get('coach');assert.equal(before.activeVersion,1);const after={...before.settings,model:'claude-sonnet-5-5' as const,effort:'low' as const,limits:{kind:'claude' as const,human:{maxBudgetUsd:0.5,maxTurns:4,maxTimeMs:60000},automatic:{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180000},maxBudgetPerDay:12}};
    f.registry.update('coach',update(before,after),human);assert.equal(agents.snapshot('coach').settingsVersion,2);assert.equal(agents.snapshot('coach').lastRun?.settingsVersion,1);
    assert.equal(calls[0].model,'claude-opus-5-5');assert.equal(calls[0].maxTurns,60);assert.equal(calls[0].signal.aborted,false);
    release.resolve();await first;agents.humanMessage('coach',{requestId:randomUUID(),text:'Second synthetic turn'});await agents.pump('coach');
    assert.equal(calls[1].model,'claude-sonnet-5-5');assert.equal(calls[1].maxBudgetUsd,0.5);assert.equal(calls[1].maxTurns,4);assert.equal(agents.snapshot('coach').lastRun?.settingsVersion,2);
  }finally{release.resolve();await agents.shutdown();f.close();}
});

test('daily and interval schedules deduplicate catch-up and handle both Paris daylight-saving transitions',()=>{
  const f=fixture(),clock=new WorkflowScheduleClock(f.db.db);try{
    const interval={kind:'interval' as const,minutes:120,onWake:true},at=Date.parse('2026-10-25T08:00:00Z');
    assert.ok(clock.due('coach',interval,at,true));assert.equal(clock.due('coach',interval,at+60000,false),null);assert.ok(clock.due('coach',interval,at+12*3600000,true));
    const daily={kind:'daily' as const,times:['02:30'],timezone:'Europe/Paris' as const,onWake:true};
    assert.ok(clock.due('reader',daily,Date.parse('2026-10-25T00:30:00Z'),true));assert.equal(clock.due('reader',daily,Date.parse('2026-10-25T01:00:00Z'),false),null);assert.equal(clock.due('reader',daily,Date.parse('2026-10-25T01:30:00Z'),false),null);
    assert.equal(nextScheduledAt(daily,Date.parse('2026-03-29T00:59:00Z')),'2026-03-29T01:00:00.000Z');
    assert.equal(nextScheduledAt(daily,Date.parse('2026-10-25T00:30:00Z')),'2026-10-26T01:30:00.000Z');
  }finally{f.close();}
});

test('human and automatic turns use distinct caps; missing costs reserve the Coach daily budget across restart',async()=>{
  const f=fixture(),calls:PersonalTurnInput[]=[];let at=Date.parse('2026-10-25T12:00:00Z');
  let agents=new PersonalAgentRuntime(f.db.db,[{role:'coach',directory:f.root}],async input=>{calls.push(input);return {nativeId:input.nativeId,text:'Synthetic result'};},{enabled:true,autoPump:false,now:()=>at,settings:role=>f.registry.get(role)});
  try{
    agents.enqueue('coach',{type:'heartbeat',source:'clock',key:'one',payload:{}});await agents.pump('coach');
    assert.deepEqual([calls[0].maxTimeMs,calls[0].maxBudgetUsd,calls[0].maxTurns],[180000,1,20]);
    for(let i=0;i<3;i++){agents.humanMessage('coach',{requestId:randomUUID(),text:'Synthetic message '+i});await agents.pump('coach');}
    assert.deepEqual([calls[1].maxTimeMs,calls[1].maxBudgetUsd,calls[1].maxTurns],[900000,4,60]);
    assert.equal(calls[3].maxBudgetUsd,3,'last admission is clamped to the remaining daily reserve');
    assert.equal(agents.snapshot('coach').budget?.reservedUsd,12);assert.equal(agents.snapshot('coach').budget?.unknownCostRuns,4);
    await agents.shutdown();agents=new PersonalAgentRuntime(f.db.db,[{role:'coach',directory:f.root}],async input=>{calls.push(input);return {nativeId:input.nativeId,text:'Known usage',cost:0.25};},{enabled:true,autoPump:false,now:()=>at,settings:role=>f.registry.get(role)});
    agents.humanMessage('coach',{requestId:randomUUID(),text:'Must wait until tomorrow'});await agents.pump('coach');assert.equal(calls.length,4);assert.equal(agents.snapshot('coach').pendingCount,1);
    at=Date.parse('2026-10-25T23:01:00Z');await agents.pump('coach');assert.equal(calls.length,5);assert.equal(agents.snapshot('coach').budget?.reportedUsd,0.25);assert.equal(agents.snapshot('coach').budget?.remainingUsd,11.75);
    const base=f.registry.get('coach').settings;
    assert.ok(settingsRisks(base,{...base,limits:{kind:'claude',human:{maxTimeMs:900000,maxBudgetUsd:5,maxTurns:60},automatic:{maxTimeMs:180000,maxBudgetUsd:1,maxTurns:20},maxBudgetPerDay:12}}).includes('limit-increase'));
    assert.ok(settingsRisks(base,{...base,limits:{...(base.limits as Extract<WorkflowSettings['limits'],{kind:'claude'}>),maxBudgetPerDay:null}}).includes('limit-increase'));
  }finally{await agents.shutdown();f.close();}
});

test('UI and coordinator API share the registry; workers and stale coordinator turns cannot write or approve',async()=>{
  const root=mkdtempSync(join(tmpdir(),'workflow-api-')),db=new BoardStore(':memory:'),service=new BoardService({home:root,dataDir:root,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:join(root,'learning'),memoryRoot:join(root,'memory')}}},db),api=createApi(service);
  const humanHeaders={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
  try{
    const initial=service.workflowSettings.get('coach');const missing=await api.request('/api/personal-agents/coach/settings',{method:'POST',headers:humanHeaders,body:JSON.stringify({requestId:randomUUID(),model:'claude-sonnet-5-5',effort:'low'})});assert.equal(missing.status,400);
    const saved=await api.request('/api/personal-agents/coach/settings',{method:'POST',headers:humanHeaders,body:JSON.stringify({requestId:randomUUID(),expectedVersion:initial.version,model:'claude-sonnet-5-5',effort:'low'})});assert.equal(saved.status,200);assert.equal((await saved.json()).settingsVersion,2);assert.equal(service.workflowSettings.get('coach').settings.model,'claude-sonnet-5-5');
    const made=service.companionStore.create({requestId:randomUUID(),provider:'codex',text:'Synthetic settings task',context:null}),prepared=await service.coordination.prepare(made.turn),nativeId=randomUUID();service.companionStore.native(made.turn.id,nativeId);service.coordination.bind(prepared.actorId,nativeId);
    const token=JSON.parse(readFileSync(prepared.config,'utf8')).token,headers={'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Master-Board-Native-Id':nativeId};
    const read=await api.request('/agent-api/settings',{method:'POST',headers,body:JSON.stringify({action:'read',id:'reader'})});assert.equal(read.status,200);
    const reader=await read.json(),request={action:'update',id:'reader',requestId:randomUUID(),expectedVersion:reader.version,settings:{...reader.settings,enabled:true},reason:'Synthetic enable request'};
    const result=await api.request('/agent-api/settings',{method:'POST',headers,body:JSON.stringify(request)});assert.equal(result.status,200);assert.equal((await result.json()).status,'confirmation-required');assert.equal(service.workflowSettings.get('reader').settings.enabled,false);
    assert.equal((await api.request('/agent-api/settings',{method:'POST',headers,body:JSON.stringify({...request,actor:{kind:'human',id:'Owner'}})})).status,400);
    assert.equal((await api.request('/api/workflow-settings/reader',{method:'POST',headers:{...humanHeaders,Origin:'https://foreign.example'},body:JSON.stringify(update(service.workflowSettings.get('reader'),reader.settings))})).status,403);
    service.companionStore.finish(made.turn.id,'completed');assert.equal((await api.request('/agent-api/settings',{method:'POST',headers,body:JSON.stringify(request)})).status,403);
    const worker='managed:'+randomUUID(),workerToken=service.channel.enrollNative(worker,'Synthetic worker','codex',made.conversation.id),workerNative=randomUUID();service.channel.bindNative(worker,workerNative);
    db.db.prepare('INSERT INTO coordination_actors VALUES(?,?,?,?,?,?,0)').run(worker,made.conversation.id,made.turn.id,'worker','codex','Synthetic worker');
    assert.equal((await api.request('/agent-api/settings',{method:'POST',headers:{...headers,Authorization:'Bearer '+workerToken,'X-Master-Board-Native-Id':workerNative},body:JSON.stringify(request)})).status,403);
    assert.ok(service.channel.board().messages.some(m=>m.text.includes('confirmation demandée')));
  }finally{service.workflowSettings.stop();service.inputDelivery.stop();await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.nativeChat.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);db.close();rmSync(root,{recursive:true,force:true});}
});

test('the 15/11 migration appends one Claude version per Codex workflow, keeps history and runs once', () => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-no-chatgpt-')), path = join(root, 'board.sqlite');
  try {
    // A Board from before 15/11: the Reader seeded on Codex Luna, and no 15/11 migration recorded.
    const db = new BoardStore(path), legacy = seeds();
    legacy.reader = { ...legacy.reader, enabled: true, provider: 'codex', model: 'gpt-6-luna', effort: 'max', limits: { kind: 'codex', maxCallsPerDay: 8, maxTokensPerDay: 100000, maxTimeMs: 120000 } };
    const attention = new AttentionStore(db.db, { savedInTransaction: () => {}, committed: () => {}, collectedInTransaction: () => {}, closedInTransaction: () => {} });
    let registry = new WorkflowSettingsRegistry(db.db, legacy, attention);
    // The seed was written before the migration existed: undo the migration and its version to reproduce that state.
    db.db.prepare("DELETE FROM workflow_settings_changes WHERE workflow_id='reader' AND version>1").run();
    db.db.prepare("DELETE FROM workflow_settings_migrations WHERE id='2026-11-15-no-chatgpt'").run();
    const before = db.db.prepare('SELECT id,payload FROM workflow_settings_changes ORDER BY workflow_id,version').all() as { id: string; payload: string }[];
    assert.equal(registry.get('reader').settings.provider, 'codex');
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, legacy, attention);
    const reader = registry.get('reader');
    assert.equal(reader.version, 2);
    assert.deepEqual(reader.settings, { ...legacy.reader, provider: 'claude', model: 'claude-haiku-5-5', effort: 'max', limits: { kind: 'calls', maxCallsPerDay: 8, maxTokensPerDay: 100000, maxTimeMs: 120000 } });
    assert.equal(reader.capabilities.provider, 'claude'); assert.deepEqual(reader.capabilities.models, ['claude-haiku-5-5', 'gpt-6-luna']);
    const change = registry.history('reader').changes[0];
    assert.deepEqual(change.actor, { kind: 'system', id: '2026-11-15-no-chatgpt' }); assert.equal(change.before?.provider, 'codex'); assert.match(change.reason, /No ChatGPT login since 15\/11/);
    // Coach and Tutor were already on Claude: nothing appended for them.
    assert.equal(registry.get('coach').settings.provider, 'claude');
    for (const row of before) assert.equal((db.db.prepare('SELECT payload FROM workflow_settings_changes WHERE id=?').get(row.id) as { payload: string }).payload, row.payload, 'history rows never change');
    // Idempotent, and a later human choice of Codex is kept across restarts.
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, legacy, attention);
    assert.equal(registry.get('reader').version, 2);
    registry.update('reader', update(registry.get('reader'), { ...registry.get('reader').settings, provider: 'codex', model: 'gpt-6-luna', limits: { kind: 'codex', maxCallsPerDay: 8, maxTokensPerDay: 100000, maxTimeMs: 120000 } }), human);
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, legacy, attention);
    assert.equal(registry.get('reader').version, 3); assert.equal(registry.get('reader').settings.model, 'gpt-6-luna');
    registry.stop(); db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the 15/11 model mapping: Luna to Haiku, Sol to Sonnet, Astra to Opus', async () => {
  const { CLAUDE_FOR_CODEX, providerOfModel } = await import('../shared/model-settings');
  const { claudeWorkflowSettings } = await import('../server/workflow-settings');
  assert.deepEqual({ ...CLAUDE_FOR_CODEX }, { 'gpt-6-luna': 'claude-haiku-5-5', 'gpt-6.1-sol': 'claude-sonnet-5-5', 'gpt-6-sol': 'claude-sonnet-5-5', 'gpt-6-astra': 'claude-opus-5-5' });
  assert.equal(providerOfModel('gpt-6-luna'), 'codex'); assert.equal(providerOfModel('claude-haiku-5-5'), 'claude');
  const codexReader: WorkflowSettings = { ...seeds().reader, provider: 'codex', model: 'gpt-6-astra', effort: 'high', limits: { kind: 'codex', maxCallsPerDay: 3, maxTokensPerDay: 5000, maxTimeMs: 1000 } };
  assert.deepEqual(claudeWorkflowSettings('reader', codexReader), { ...codexReader, provider: 'claude', model: 'claude-haiku-5-5', limits: { kind: 'calls', maxCallsPerDay: 3, maxTokensPerDay: 5000, maxTimeMs: 1000 } }, 'the Reader stays small');
  const coach = seeds().coach; assert.equal(claudeWorkflowSettings('coach', coach), coach);
});

test('#610: the settings card says the change in his words; a reason with raw data stays out of the card',()=>{
  const f=fixture();try{
    const tutor=seeds().tutor,before={...tutor,schedule:{kind:'daily' as const,times:['08:00'],timezone:'Europe/Paris',onWake:false}},after={...before,schedule:{...before.schedule,times:['08:00','18:00']}};
    assert.deepEqual(settingsChangeLines('tutor',before,after),['Le Tuteur passerait de 1 à 2 réveils par jour (08:00, 18:00).']);
    assert.equal(modelWords('claude-opus-5-5'),'Opus 5.5');assert.equal(modelWords('gpt-6.1-sol'),'GPT-6.1 Sol');
    const coach=f.registry.get('coach'),limits=coach.settings.limits.kind==='claude'?coach.settings.limits:null;assert.ok(limits);
    const next={...coach.settings,model:'claude-sonnet-5-5' as const,effort:'max' as const,limits:{...limits,automatic:{...limits.automatic,maxTurns:40}}};
    const raw={requestId:randomUUID(),expectedVersion:coach.version,settings:next,reason:'See server/coach.ts:120; Owner asked at 16:16 UTC {"maxTurns":40}'};
    const pending=f.registry.update('coach',raw,coordinator);if(pending.status!=='confirmation-required')throw Error('expected proposal');
    const card=f.attention.get(pending.proposal.questionId),doc=card.document!;
    assert.deepEqual(rawDataInCard(doc),[]);
    assert.equal(doc.title,'Réglages du Coach');
    assert.match(doc.ask,/^Le Coach passerait à Sonnet 5\.5 \(aujourd’hui Opus 5\.5\), et 2 autres changements\. Appliquer au prochain passage \?$/);
    const md=doc.context!.map(b=>b.type==='text'?b.md:'').join('\n');
    assert.match(md,/Effort : par défaut → max\./);assert.match(md,/Tours \(tour automatique\) : 20 → 40\./);assert.doesNotMatch(md,/Pourquoi/);
    assert.deepEqual(doc.options!.map(o=>o.label),['Appliquer','Garder les réglages actuels']);
    // A plain reason is kept, under its author.
    const reader=f.registry.get('reader'),plain=f.registry.update('reader',{requestId:randomUUID(),expectedVersion:reader.version,settings:{...reader.settings,limits:{kind:'calls',maxCallsPerDay:16,maxTokensPerDay:100000,maxTimeMs:120000}},reason:'Les cours du soir manquent de profondeur.'},coordinator);
    if(plain.status!=='confirmation-required')throw Error('expected proposal');
    assert.equal(f.attention.get(plain.proposal.questionId).document!.ask,'Appels par jour : 8 → 16. Appliquer au prochain passage ?');
    assert.match(f.attention.get(plain.proposal.questionId).document!.context!.map(b=>b.type==='text'?b.md:'').join(''),/Pourquoi, selon l’agent : Les cours du soir manquent de profondeur\./);
  }finally{f.close();}
});

test('#610 review: a provider change and a limit without words each get a plain line',()=>{
  const reader=seeds().reader;
  const codex={...reader,provider:'codex' as const,model:'gpt-6-luna' as const,limits:{kind:'codex' as const,maxCallsPerDay:8,maxTokensPerDay:100000,maxTimeMs:120000}};
  const lines=settingsChangeLines('reader',reader,codex);
  assert.ok(lines.includes('Le Lecteur passerait sur Codex (aujourd’hui Claude).'),lines.join(' | '));
  const withUnknown={...reader,limits:{...reader.limits,maxRetries:3} as never};
  assert.deepEqual(settingsChangeLines('reader',reader,withUnknown),['Un autre plafond changerait.']);
  for(const line of [...lines,'Un autre plafond changerait.'])assert.deepEqual(rawDataInCard({ask:line}),[]);
});

test('#610 follow-up: every changed field gets a line, at the precision that shows the change',()=>{
  const reader=seeds().reader,paris={...reader,schedule:{kind:'daily' as const,times:['03:00'],timezone:'Europe/Paris',onWake:true}};
  assert.deepEqual(settingsChangeLines('reader',paris,{...paris,schedule:{...paris.schedule,timezone:'America/New_York'}}),['Fuseau horaire : Paris → New York.']);
  const limits={kind:'calls' as const,maxCallsPerDay:8,maxTokensPerDay:100000,maxTimeMs:120000};
  assert.deepEqual(settingsChangeLines('reader',{...reader,limits:{...limits,maxTimeMs:60_000}},{...reader,limits:{...limits,maxTimeMs:66_000}}),['Durée : 60 s → 66 s.']);
  assert.deepEqual(settingsChangeLines('reader',{...reader,limits:{...limits,maxTimeMs:60_000}},{...reader,limits:{...limits,maxTimeMs:180_000}}),['Durée : 1 min → 3 min.']);
  const coach=seeds().coach,cl=coach.limits as Extract<typeof coach.limits,{kind:'claude'}>;
  assert.deepEqual(settingsChangeLines('coach',coach,{...coach,limits:{...cl,human:{...cl.human,maxBudgetUsd:4.004}}}),['Budget par tour (tour lancé par toi) : 4 $ → 4,004 $.']);
  // A zone change and a time change together: two lines.
  assert.equal(settingsChangeLines('reader',paris,{...paris,schedule:{...paris.schedule,timezone:'America/New_York',times:['04:00']}}).length,2);
});
