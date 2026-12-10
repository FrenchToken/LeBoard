import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { RoutineStageSettings, PIPELINE_DEFAULTS } from '../server/routine-stage-settings';
import { prepareNewsEdition, publicDone, reviseNewsEdition, reviewNewsWeek } from '../server/news-pipeline';
import { EditorialSchema, WeeklySchema, hashId } from '../server/news-validation';
import { CardSchema, ExplainSchema } from '../server/news-cards';
import type { RawNewsItem, SourceCollection } from '../server/news-collect';
import { prepareWorkBrief } from '../server/work-brief-pipeline';
import { nativeNewsCall } from '../server/news-native';
import { workModel } from '../server/work-brief-native';
import { batchReading } from '../server/routine-stage-view';
import { pipelinePrompt } from '../server/routine-prompts';
import { z } from 'zod';
import { workDate } from '../server/work-brief-source';
import type { RoutineStageModel } from '../shared/workflow-details';
import './fixtures/private-routines';
const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'routine-stages-')),dataDir=join(root,'data');mkdirSync(dataDir);
  const store=new BoardStore(join(dataDir,'board.sqlite')),runtime={home:root,dataDir,demo:true,port:47831,config:{sessionRoots:[]}};
  for(const id of ['morning-intelligence-daily-edition','morning-work-recall','master-board-cours-du-soir']){
    const file=join(root,'.codex/automations',id,'automation.toml');mkdirSync(dirname(file),{recursive:true});writeFileSync(file,`id="${id}"\nstatus="ACTIVE"\nmodel="gpt-6-astra"\nreasoning_effort="max"\nrrule="FREQ=DAILY;BYHOUR=8;BYMINUTE=0"\nprompt="Launch the installed worker once."\n`);
  }
  const service=new BoardService(runtime,store),api=createApi(service);
  // Use only the collector inputs supplied by this fixture.
  store.db.exec('DELETE FROM intel_items; DELETE FROM news_editions; DELETE FROM news_edition_attempts; DELETE FROM work_brief_editions; DELETE FROM work_brief_attempts');
  return {root,dataDir,store,runtime,service,api,close:async()=>{service.inputDelivery.stop();service.workflowSettings.stop();await Promise.allSettled([service.personalAgents.shutdown(),service.personalReaderJobs.shutdown(),service.personalAgentInputs.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.nativeChat.shutdown(),service.continuations.shutdown()]);store.close();rmSync(root,{recursive:true,force:true});}};
}
const read=async(f:ReturnType<typeof fixture>,id:string)=>{const r=await f.api.request('/api/workflows/'+id+'/detail');assert.equal(r.status,200);return r.json();};
const change=(entry:ReturnType<RoutineStageSettings['get']>,stages=entry.stages)=>({requestId:randomUUID(),expectedVersion:entry.version,stages,reason:'Synthetic model selection'});
const received=(value:any,urls:string[]=[])=>({value,nativeSessionId:randomUUID(),receipts:new Set(urls),inputTokens:1,outputTokens:1,observedAt:new Date().toISOString(),reused:false});
const noNews={lede:{en:'No new publication.',fr:'Aucune nouveauté.'},stories:[],alsoNoted:[],coverageNote:{en:'Sources checked.',fr:'Sources consultées.'}};
/* #276: sources are fetched by code. These tests replace the collector with a fake one: no network in tests. */
const rawItem=(sourceId:string,url:string,title:string,text='Synthetic fetched text about the change.'):RawNewsItem=>({id:hashId(url),sourceId,url,title,publishedAt:new Date().toISOString(),text,signal:null,scope:'excerpt'});
const collector=(extra:Record<string,RawNewsItem[]>={},failed:(id:string,group:string)=>boolean=()=>false,seen?:string[][])=>async(sources:any[]):Promise<SourceCollection[]>=>{
  seen?.push(sources.map(s=>s.id));
  return sources.filter(s=>s.access!=='personal').map(s=>failed(s.id,s.group)?{sourceId:s.id,state:'failed' as const,items:[],inWindow:0,requests:1,httpStatus:503,error:'HTTP_503',ms:1}
    :{sourceId:s.id,state:extra[s.id]?.length?'read' as const:'empty' as const,items:extra[s.id]??[],inWindow:extra[s.id]?.length??0,requests:1,httpStatus:200,error:null,ms:1});
};
const cardsFor=(input:Parameters<typeof nativeNewsCall>[0],section='uses')=>received({cards:[...input.prompt.matchAll(/^### (r\d+) \|/gm)].map(m=>({id:m[1],what:'A synthetic release',summary:'A synthetic summary of the change.',section,importance:4,topics:['agents']}))});
const longText={explanation:{en:'A long synthetic explanation of what it is and how it works. '.repeat(8),fr:'Une longue explication synthétique de ce que c’est et de son fonctionnement. '.repeat(8)}};
const prepare=(f:ReturnType<typeof fixture>,date:string,call:any,collect:any=collector())=>prepareNewsEdition(f.runtime,f.service.news,date,'manual',call,Date.now,collect);

test('the code collector feeds the item cards; a failed card batch keeps its items as plain cards and the edition goes on',async()=>{
  const f=fixture();const cardCalls:Parameters<typeof nativeNewsCall>[0][]=[];let failedOnce=false;
  try{
    const items=Array.from({length:10},(_,i)=>rawItem('claude-code-releases',`https://github.com/anthropics/claude-code/releases/tag/v9.9.${i}`,`Claude Code 9.9.${i}`));
    const edition=await prepare(f,'2026-11-04',async (input:Parameters<typeof nativeNewsCall>[0])=>{
      if(input.schema===EditorialSchema)return received(noNews);
      cardCalls.push(input);
      if(!failedOnce){failedOnce=true;throw Error('NEWS_MODEL_TIMEOUT');}
      return cardsFor(input);
    },collector({'claude-code-releases':items}));
    assert.equal(cardCalls.length,2,'10 raw items read as 2 card calls');
    for(const call of cardCalls){assert.ok(!call.web,'a card call has no web tools');assert.deepEqual(call.selection,{provider:'claude',model:'claude-haiku-5-5',effort:'low'});assert.ok(call.prompt.length<16_000);}
    const failed=edition!.runs.find(r=>r.error==='NEWS_MODEL_TIMEOUT');assert.equal(failed?.role,'reader');assert.match(failed!.batch!,/^cards-\d$/);
    assert.equal(edition!.items.length,10,'no fetched item is lost');assert.equal(edition!.collection?.cardFallbacks,8);
    assert.equal(edition!.items.filter(i=>i.importance===4).length,2);
    assert.equal(edition!.status,'complete');assert.equal(edition!.coverage.find(c=>c.sourceId==='claude-code-releases')?.state,'read');
  }finally{await f.close();}
});

test('a source the collector cannot fetch is failed with its reason; the edition publishes as partial and the coordinator learns it',async()=>{
  const f=fixture();const coordinator:string[]=[];
  try{
    const edition=await prepare(f,'2026-11-10',async (input:Parameters<typeof nativeNewsCall>[0])=>{
      if(input.schema===EditorialSchema){coordinator.push(input.prompt);return received(noNews);}
      return cardsFor(input);
    },collector({'openai-news':[rawItem('openai-news','https://openai.com/index/synthetic','Synthetic launch')]},(_id,group)=>group==='releases'&&_id!=='openai-news'));
    assert.equal(edition!.status,'partial');assert.equal(edition!.error,null);assert.ok(edition!.brief);
    const cc=edition!.coverage.find(c=>c.sourceId==='claude-code-releases')!;
    assert.equal(cc.state,'failed');assert.equal(cc.reason,'collect-error');assert.equal(cc.httpStatus,503);assert.match(cc.note!,/HTTP_503/);
    assert.equal(coordinator.length,1);assert.match(coordinator[0],/Not read: .*Claude Code Releases/);assert.ok(coordinator[0].length<16_000);
  }finally{await f.close();}
});

test('a published brief: ranked headlines get a long explanation each; the Tutor and the Coach get one event each; repeats are skipped',async()=>{
  const f=fixture();try{
    const url='https://github.com/anthropics/claude-code/releases',id=hashId(url),paper='https://arxiv.org/abs/2611.00001',pid=hashId(paper);
    const raw=(title:string)=>collector({'claude-code-releases':[rawItem('claude-code-releases',url,title,'FETCHED_RELEASE_TEXT subagents share one scratch file.')],'arxiv-ai':[rawItem('arxiv-ai',paper,'Synthetic paper on graders','A synthetic abstract.')]});
    const editorial={lede:{en:'Claude Code subagents now share a scratch file.',fr:'Les sous-agents partagent un fichier.'},coverageNote:{en:'Read.',fr:'Lu.'},alsoNoted:[],
      stories:[{section:'uses',rank:1,itemIds:[id],headline:{en:'Subagents share a scratch file',fr:'Fichier partagé'},whatChanged:{en:'Subagents share one scratch file.',fr:'Un fichier partagé.'},whyItMatters:{en:'Fewer hand-offs.',fr:'Moins de relais.'},priority:'know'},
        {section:'papers',itemIds:[pid],headline:{en:'Graders that disagree less',fr:'Des correcteurs plus d’accord'},whatChanged:{en:'A third less disagreement.',fr:'Un tiers de désaccord en moins.'},whyItMatters:{en:'Your evals.',fr:'Tes évals.'},priority:'watch'}]};
    const explains:string[]=[];
    const call=async(input:Parameters<typeof nativeNewsCall>[0])=>input.schema===EditorialSchema?received(editorial):input.schema===ExplainSchema?(explains.push(input.prompt),received(longText)):cardsFor(input);
    const edition=await prepare(f,'2026-11-11',call,raw('Claude Code 9.9.9'));
    const story=edition!.brief!.stories.find(s=>s.itemIds[0]===id)!;
    assert.deepEqual(edition!.brief!.headlines,[story.id],'only the ranked entry is a headline: no minimum, no padding');
    assert.equal(explains.length,1);assert.ok(explains[0].length<16_000);assert.match(explains[0],/FETCHED_RELEASE_TEXT/,'the explanation reads the fetched text');
    assert.ok(story.explanation!.en.length>300);assert.equal(edition!.brief!.stories.find(s=>s.itemIds[0]===pid)!.explanation,undefined);
    assert.ok(edition!.preparedChars!<16_000);assert.deepEqual(edition!.collection!.explainChars,[explains[0].length]);
    assert.equal(edition!.tutorEvent?.state,'queued');assert.equal(edition!.coachEvent?.state,'queued');
    const events=(role:string)=>f.store.db.prepare("SELECT payload FROM personal_agent_events WHERE role=? AND type='morning-brief-items'").all(role) as {payload:string}[];
    assert.equal(events('tutor').length,1);assert.equal(events('coach').length,1);
    const tutor=JSON.parse(events('tutor')[0].payload).payload,coach=JSON.parse(events('coach')[0].payload).payload;
    assert.deepEqual(Object.keys(tutor.items[0]).sort(),['date','itemId','learnLinks','section','title','url','whatChanged']);
    assert.equal(tutor.tool,'board_brief_link');assert.equal(coach.headlines.length,1);assert.equal(coach.headlines[0].itemId,story.id);assert.equal(coach.headlines[0].url,url);
    assert.equal(coach.items,undefined,'the Coach gets the headlines only');
    // board_brief_link action note: stored per role on the edition; the brief does not change.
    const noted=f.service.news.setRoleNotes('2026-11-11','coach',[{itemId:story.id,importance:'high',integrate:'Try it on the synthetic project eval.'}],new Date().toISOString());
    assert.equal(noted.roleNotes![story.id].coach!.importance,'high');assert.deepEqual(noted.brief,edition!.brief);
    assert.throws(()=>f.service.news.setRoleNotes('2026-11-11','tutor',[{itemId:'made-up',importance:'low',integrate:'x'}],new Date().toISOString()),/NEWS_BRIEF_ITEM_UNKNOWN/);
    f.service.news.setTutorLinks('2026-11-11',tutor.items.map((i:any)=>({itemId:i.itemId,link:{kind:'skill',id:'core:agent-loop',label:'Agent loop'}})),new Date().toISOString());
    // The same changelog entry the next day is a repeat: it never reaches the brief, nor the roles.
    const next=await prepare(f,'2026-11-12',call,raw('Claude Code 9.9.9'));
    assert.equal(next!.brief!.stories.length,0,'a repeat within 7 days is not shown');assert.equal(next!.tutorEvent?.state,'skipped');assert.equal(next!.coachEvent?.state,'skipped');
    // A new entry on the same changelog is new: shown and sent.
    const third=await prepare(f,'2026-11-13',call,raw('Claude Code 9.9.10'));
    assert.ok(third!.brief!.stories.length>=1);assert.equal(third!.tutorEvent?.state,'queued');assert.equal(third!.coachEvent?.state,'queued');
  }finally{await f.close();}
});

test('item cards run on the small model without web tools; a Claude limit on synthesis fails once and is recorded (no Codex since 15/11)',async()=>{
  const f=fixture();try{
    const cards:Parameters<typeof nativeNewsCall>[0][]=[],calls:Parameters<typeof nativeNewsCall>[0][]=[];
    const edition=await prepare(f,'2026-11-05',async (input:Parameters<typeof nativeNewsCall>[0])=>{
      if(input.schema===CardSchema){cards.push(input);return cardsFor(input);}
      calls.push(input);throw Error('CLAUDE_PLAN_LIMIT_REACHED');
    },collector({'openai-news':[rawItem('openai-news','https://openai.com/index/synthetic','Synthetic launch')]}));
    assert.equal(cards.length,1);
    for(const card of cards){assert.equal(card.provider,'claude');assert.ok(!card.web);assert.deepEqual(card.selection,{provider:'claude',model:'claude-haiku-5-5',effort:'low'});}
    assert.equal(calls.length,1,'no second attempt');assert.equal(calls[0].provider,'claude');
    assert.equal(edition!.status,'failed');assert.equal(edition!.error,'CLAUDE_PLAN_LIMIT_REACHED');
    const run=edition!.runs.at(-1)!;
    assert.equal(run.outcome,'failed');assert.equal(run.error,'CLAUDE_PLAN_LIMIT_REACHED');assert.equal(run.provider,'claude');assert.equal(run.fallback,undefined);
  }finally{await f.close();}
});

test('news synthesis keeps ordinary errors visible without more retries',async()=>{
  const f=fixture();try{
    for(const [index,mode] of ['timeout','invalid'].entries()){
      const providers:string[]=[],date='2026-11-'+String(6+index).padStart(2,'0');
      const edition=await prepare(f,date,async (input:Parameters<typeof nativeNewsCall>[0])=>{
        if(input.schema===CardSchema)return cardsFor(input);
        providers.push(input.provider);
        if(mode==='invalid')return received({invalid:true});
        throw Error('NEWS_MODEL_TIMEOUT');
      });
      assert.equal(edition!.status,'failed');assert.equal(edition!.runs.at(-1)!.outcome,'failed');
      assert.deepEqual(providers,['claude']);assert.equal(edition!.runs.at(-1)!.fallback,undefined);
    }
  }finally{await f.close();}
});

test('weekly news synthesis records a Claude limit as its failure, with no fallback',async()=>{
  const f=fixture();try{
    f.store.db.exec('DELETE FROM news_weekly_reviews');
    const calls:Parameters<typeof nativeNewsCall>[0][]=[];
    await assert.rejects(reviewNewsWeek(f.runtime,f.service.news,async input=>{
      assert.equal(input.schema,WeeklySchema);calls.push(input);throw Error('CLAUDE_PLAN_LIMIT_REACHED');
    }),/CLAUDE_PLAN_LIMIT_REACHED/);
    assert.equal(calls.length,1);
    const failure=JSON.parse(readFileSync(join(f.dataDir,'newsroom','weekly','last-failure.json'),'utf8'));
    assert.equal(failure.error,'CLAUDE_PLAN_LIMIT_REACHED');assert.equal(failure.provider,'claude');
  }finally{await f.close();}
});

test('an editorial revision reuses the collected items and their cards; only the editorial step and the explanations run again',async()=>{
  const f=fixture();try{
    const date='2026-11-09',url='https://openai.com/index/synthetic',id=hashId(url);
    const editorial={...noNews,lede:{en:'A synthetic launch.',fr:'Un lancement synthétique.'},stories:[{section:'uses',rank:1,itemIds:[id],headline:{en:'Synthetic launch',fr:'Lancement'},whatChanged:{en:'A launch.',fr:'Un lancement.'},whyItMatters:{en:'For agents.',fr:'Pour les agents.'},priority:'know'}]};
    await prepare(f,date,async (input:Parameters<typeof nativeNewsCall>[0])=>input.schema===CardSchema?cardsFor(input):input.schema===ExplainSchema?received(longText):received(editorial),
      collector({'openai-news':[rawItem('openai-news',url,'Synthetic launch','REVISION_RAW_TEXT of the launch.')]}));
    const schemas:unknown[]=[],prompts:string[]=[];
    const edition=await reviseNewsEdition(f.runtime,f.service.news,date,async input=>{schemas.push(input.schema);prompts.push(input.prompt);return input.schema===ExplainSchema?received(longText):received(editorial);});
    assert.deepEqual(schemas,[EditorialSchema,ExplainSchema],'no card call and no collection on a revision');assert.equal(edition.attempt,2);
    assert.match(prompts[1],/REVISION_RAW_TEXT/,'the explanation reads the saved fetched text');
    assert.equal(edition.items.length,1);assert.equal(edition.brief!.headlines!.length,1);
    await assert.rejects(reviseNewsEdition(f.runtime,f.service.news,date,async input=>{throw Error('CLAUDE_PLAN_LIMIT_REACHED');}),/CLAUDE_PLAN_LIMIT_REACHED/);
  }finally{await f.close();}
});

test('work recall health reaches the Board graph with warnings while recorded reader failures stay broken',async()=>{
  const f=fixture();try{
    const today=workDate(),registry=join(f.root,'Regie/learning/workflows');mkdirSync(registry,{recursive:true});
    writeFileSync(join(registry,'work-recall.json'),JSON.stringify({id:'work-recall',title:'Work recall',purpose:'Recall work.',steps:[{
      id:'recall',title:'Recall',actor:'model:sol',trigger:'Daily',reads:[],writes:['Topics'],boardExpects:{output:'work-recall',due:'00:00',graceMinutes:0}}]}));
    const work:any={id:'work:'+today,date:today,status:'partial',startedAt:today+'T00:00:00Z',finishedAt:today+'T00:01:00Z',topics:[{id:'topic'}],
      sessions:[{readState:'read'}],summary:{en:'A result.',fr:'Un résultat.'},error:null,coverage:{warnings:['RECORDS_UNREADABLE']}};
    f.service.workBrief.save(work);
    const graph=await f.service.workflowGraph.get(true),step=graph.steps.find(s=>s.id==='work-recall/recall')!;
    assert.equal(step.status,'ok');assert.ok(step.checks[0].detail?.includes('RECORDS_UNREADABLE'));
    assert.equal((await read(f,'work-recall')).runs[0].outcome,'complete');
    assert.equal(f.service.workBrief.get(today)!.status,'partial','health must not rewrite coverage status');
    for(const changed of [{...work,error:'WORK_MODEL_FAILED'},{...work,sessions:[{readState:'failed'}]},{...work,status:'failed'}]){
      f.service.workBrief.save(changed);
      const broken=await f.service.workflowGraph.get(true);
      assert.equal(broken.steps.find(s=>s.id==='work-recall/recall')!.status,'missing');
      assert.equal((await read(f,'work-recall')).runs[0].outcome,'failed');
    }
  }finally{await f.close();}
});

test('stage settings use one versioned journal with replay, conflicts, rollback and explicit native-scheduler refusals',async()=>{
  const f=fixture(),second=new BoardStore(join(f.dataDir,'board.sqlite'));
  try{
    const api=f.api,store=f.service.routineStageSettings,entry=store.get('morning-brief'),other=new RoutineStageSettings(second.db);
    const value=change(entry,{...entry.stages,readers:{provider:'codex',model:'gpt-6-luna',effort:'high'}});
    const post=(body:unknown,origin=headers.Origin)=>api.request('/api/workflows/morning-brief/stage-settings',{method:'POST',headers:{...headers,Origin:origin},body:JSON.stringify(body)});
    assert.equal((await post(value,'https://outside.example')).status,403);
    const changed=await post(value);assert.equal(changed.status,200);assert.equal((await changed.json()).entry.version,2);
    assert.equal((await(await post(value)).json()).entry.version,2);assert.equal(store.history('morning-brief').changes.length,2);
    assert.throws(()=>other.mutate('morning-brief',change(entry)),/VERSION_CONFLICT/);
    assert.equal((await post({...value,reason:'Different request body'})).status,409);
    const rollback=await api.request('/api/workflows/morning-brief/stage-settings/rollback',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),expectedVersion:2,targetVersion:1,reason:'Undo synthetic change'})});assert.equal(rollback.status,200);assert.deepEqual((await rollback.json()).entry.stages,entry.stages);
    const current=store.get('morning-brief');assert.equal(new RoutineStageSettings(second.db).get('morning-brief').version,3);
    const schedule=await post({...change(current),schedule:{time:'09:00'}});assert.equal(schedule.status,409);assert.equal((await schedule.json()).code,'ROUTINE_SCHEDULE_NOT_QUALIFIED');
    const trigger=await post(change(current,{...current.stages,trigger:{provider:'codex',model:'gpt-6-astra',effort:'max'}}));assert.equal(trigger.status,409);assert.equal((await trigger.json()).code,'ROUTINE_STAGE_NOT_QUALIFIED');
    // Since 15/11 a stage may switch provider, but a reader never leaves the small model.
    const wrong=await post(change(current,{...current.stages,readers:{provider:'claude',model:'claude-sonnet-5-5',effort:'low'}}));assert.equal(wrong.status,400);
    const unsupported=await api.request('/api/workflows/tutor/stage-settings');assert.equal(unsupported.status,409);
    const detail=await read(f,'morning-brief');assert.deepEqual(detail.stages.map((s:any)=>s.id),['trigger','readers','synthesis']);assert.equal(detail.detailHref,'/routines/brief');
    assert.equal(detail.stageSettings.version,3);assert.equal(detail.stageSettings.schedule.editable,false);assert.match(detail.stageSettings.schedule.reason,/planificateur Codex/);
    for(const stage of detail.stages){assert.equal(stage.example,null);assert.ok(stage.promptPartIds.every((id:string)=>detail.prompt.parts.some((p:any)=>p.id===id)));}
    assert.equal(detail.prompt.parts.find((p:any)=>p.id==='news-cards').markdown,pipelinePrompt('news-cards'));
    assert.equal(detail.prompt.parts.find((p:any)=>p.id==='news-synthesis').markdown,pipelinePrompt('news-synthesis'));
    assert.match(readFileSync(join(f.root,'.codex/automations/morning-intelligence-daily-edition/automation.toml'),'utf8'),/BYHOUR=8/);
  }finally{second.close();await f.close();}
});

test('news readers and synthesis freeze the admitted settings version and the next passage uses the change',async()=>{
  const f=fixture();try{
    const registry=f.service.routineStageSettings,calls:any[]=[];let updated=false;
    const call:any=async(input:any)=>{
      calls.push({provider:input.provider,...input.selection,prompt:input.prompt});
      if(!updated){updated=true;const entry=registry.get('morning-brief');registry.mutate('morning-brief',change(entry,{readers:{provider:'codex',model:'gpt-6-luna',effort:'low'},synthesis:{provider:'claude',model:'claude-haiku-5-5',effort:'medium'}}));}
      return input.schema===EditorialSchema?received(noNews):cardsFor(input);
    };
    const collect=collector({'openai-news':[rawItem('openai-news','https://openai.com/index/synthetic','Synthetic launch')]});
    const first=await prepare(f,'2026-11-01',call,collect);assert.equal(first?.stageSettingsVersion,1);assert.ok(['complete','partial'].includes(first!.status));
    // The card step runs on the configured reader model at low effort at most (the stage says max).
    const readers=calls.slice(0,-1);assert.ok(readers.length>0&&readers.every(c=>c.provider==='claude'&&c.model==='claude-haiku-5-5'&&c.effort==='low'));assert.equal(calls.at(-1).model,'claude-opus-5-5');
    const firstDetail=await read(f,'morning-brief');assert.equal(firstDetail.runs[0].read.kind,'sources');assert.ok(firstDetail.runs[0].read.sources.length>0);
    assert.ok(firstDetail.stages.find((s:any)=>s.id==='readers').example.metrics.some((m:any)=>m.key==='sourcesConfirmed'&&m.value>0));
    calls.length=0;const next=await prepare(f,'2026-11-02',call,collect);assert.equal(next?.stageSettingsVersion,2);
    // He may still choose Codex for the readers: the next passage uses it.
    const nextReaders=calls.slice(0,-1);assert.ok(nextReaders.length>0&&nextReaders.every(c=>c.provider==='codex'&&c.model==='gpt-6-luna'&&c.effort==='low'));assert.equal(calls.at(-1).model,'claude-haiku-5-5');
    assert.equal(next?.runs.at(-1)?.effort,'medium');
    // A newer failed passage cannot borrow examples from the earlier success.
    const failed=await prepare(f,'2026-11-03',async()=>{throw Error('Synthetic unavailable provider');},collect);assert.equal(failed?.status,'failed');
    const detail=await read(f,'morning-brief');assert.equal(detail.stages.find((s:any)=>s.id==='synthesis').example,null);assert.equal(detail.runs[0].startedAt,failed?.startedAt);
  }finally{await f.close();}
});

test('work recall selects both worker models from one journal snapshot and exposes no conversation text',async()=>{
  const f=fixture();try{
    const nativeId=randomUUID(),id='codex:'+nativeId,root=join(f.root,'projects','example'),text={en:'A work result.',fr:'Un résultat de travail.'};
    const packet:any={sources:[{session:{id,nativeId,provider:'codex',title:'Synthetic code change',cwd:root,parentId:null,lastInteractionAt:'2026-11-01T12:00:00Z',messages:1,readState:'read',summary:null},messages:[{id:'m',at:'2026-11-01T12:00:00Z',role:'user',text:'RAW_CONVERSATION_TEXT'}],githubIds:[]}],github:[],coverage:{filesScanned:1,messages:1,skippedRecords:0,excludedInternal:0,warnings:[]}};
    const calls:RoutineStageModel[]=[];let updated=false;
    const dependencies:any={collect:async()=>packet,github:async(v:any)=>v,model:async(_directory:string,prompt:string,_schema:any,onSession:any,_validate:any,selection:RoutineStageModel)=>{
      calls.push(selection);onSession(randomUUID());
      if(!updated){updated=true;const entry=f.service.routineStageSettings.get('work-recall');f.service.routineStageSettings.mutate('work-recall',change(entry,{readers:{provider:'codex',model:'gpt-6-luna',effort:'high'},synthesis:{provider:'codex',model:'gpt-6-astra',effort:'max'}}));}
      return prompt.includes('Read every session fragment')?{sessions:[{sessionId:id,summary:text,outcomes:[text],decisions:[],nextStep:text,recall:[],githubIds:[]}]}:{summary:text,topics:[{id:'work',title:text,summary:text,outcomes:[text],decisions:[],nextStep:text,sessionIds:[id],githubIds:[],resumeSessionId:id}],recall:[],priorityTopicIds:['work']};
    }};
    const first=await prepareWorkBrief(f.runtime,f.service.workBrief,'2026-11-02',dependencies);assert.equal(first.stageSettingsVersion,1);assert.equal(calls.length,2);assert.deepEqual(calls.map(c=>c.model),['claude-haiku-5-5','claude-haiku-5-5']);
    calls.length=0;const next=await prepareWorkBrief(f.runtime,f.service.workBrief,'2026-11-03',dependencies);assert.equal(next.stageSettingsVersion,2);assert.deepEqual(calls.map(c=>[c.model,c.effort]),[['gpt-6-luna','high'],['gpt-6-astra','max']]);
    const detail=await read(f,'work-recall');assert.deepEqual(detail.stages.map((s:any)=>s.id),['trigger','collect','readers','verify','synthesis']);
    assert.equal(detail.runs[0].read.conversations[0].href,'/agents/'+encodeURIComponent(id));assert.ok(!JSON.stringify(detail).includes('RAW_CONVERSATION_TEXT'));
    assert.equal(detail.stages.find((s:any)=>s.id==='readers').example.metrics[0].value,1);
    assert.equal(detail.prompt.parts.find((p:any)=>p.id==='work-readers').markdown,pipelinePrompt('work-readers'));
    assert.equal(detail.prompt.parts.find((p:any)=>p.id==='work-synthesis').markdown,pipelinePrompt('work-synthesis'));
  }finally{await f.close();}
});

test('reading projections omit private titles, account URLs, credentials and unclassified conversations; missing provenance stays null',async()=>{
  const f=fixture();try{
    const date='2026-11-04',privateId=randomUUID(),publicId=randomUUID();
    const news:any={id:'news:'+date,date,status:'partial',attempt:1,startedAt:date+'T08:00:00Z',finishedAt:date+'T08:05:00Z',error:null,brief:null,sourcesVersion:1,
      coverage:[],items:[{sourceId:'openai-news',title:'Public release',url:'https://openai.com/news/public-release'},{sourceId:'openai-news',title:'Quoklaxia PRIVATE_TITLE',url:'https://openai.com/news/PRIVATE_URL'}],
      runs:[{role:'reader',provider:'codex',model:'gpt-6-luna',effort:'max',openedUrls:['https://openai.com/news/public-release','https://openai.com/news/PRIVATE_URL','https://x.com/home','https://example.org/?token=PRIVATE_TOKEN','https://zorwatch.example/private']}]};
    f.store.db.prepare('INSERT INTO news_editions VALUES(?,?,?)').run(news.id,date,JSON.stringify(news));
    const nd=await read(f,'morning-brief'),wire=JSON.stringify(nd);for(const value of ['PRIVATE_TITLE','PRIVATE_URL','PRIVATE_TOKEN','x.com/home','zorwatch'])assert.ok(!wire.includes(value),value);
    assert.equal(nd.runs[0].read.sources[0].items[0].state,'opened');assert.equal(nd.runs[0].read.sources[0].items[0].title,'Public release');
    const work:any={id:'work:'+date,date,status:'partial',startedAt:date+'T08:00:00Z',finishedAt:date+'T08:01:00Z',model:'gpt-6.1-sol',effort:'medium',summary:null,topics:[],sessions:[
      {id:'codex:'+publicId,nativeId:publicId,provider:'codex',title:'Work',cwd:join(f.root,'projects/atlas'),readState:'read',summary:'NEVER_RETURN_SUMMARY'},
      {id:'codex:'+privateId,nativeId:privateId,provider:'codex',title:'Unclassified',cwd:join(f.root,'projects/plixmo_notes'),readState:'read'},
      {id:'codex:'+randomUUID(),nativeId:randomUUID(),provider:'codex',title:'Generic',cwd:null,readState:'read'}]};
    f.store.db.prepare('INSERT INTO work_brief_editions VALUES(?,?)').run(date,JSON.stringify(work));
    const wd=await read(f,'work-recall');assert.equal(wd.runs[0].read.conversations.length,1);assert.ok(!JSON.stringify(wd).includes(privateId));assert.ok(!JSON.stringify(wd).includes('NEVER_RETURN_SUMMARY'));assert.ok(wd.runs[0].readReason);
    f.store.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run('legacy',0,'complete',JSON.stringify({id:'legacy',startedAt:date+'T08:00:00Z',status:'complete'}));
    const rd=await read(f,'reader');assert.equal(rd.runs[0].read,null);assert.match(rd.runs[0].readReason,/identifiants/);
  }finally{await f.close();}
});

test('native command arguments and reuse keys honor model and effort changes for both worker transports',async()=>{
  const root=mkdtempSync(join(tmpdir(),'stage-cli-')),bin=join(root,'bin'),capture=join(root,'calls'),oldPath=process.env.PATH;mkdirSync(bin);
  const script=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify(args)+'\\n');const file=args[args.indexOf('--output-last-message')+1];fs.writeFileSync(file,JSON.stringify({ready:true}));console.log(JSON.stringify({type:'thread.started',thread_id:'11111111-1111-4111-8111-111111111111'}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));});\n`;
  writeFileSync(join(bin,'codex'),script,{mode:0o700});
  writeFileSync(join(bin,'claude'),`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);process.stdin.resume();process.stdin.on('end',()=>{fs.appendFileSync(${JSON.stringify(capture)},JSON.stringify(args)+'\\n');console.log(JSON.stringify({is_error:false,session_id:args[args.indexOf('--session-id')+1],modelUsage:{[args[args.indexOf('--model')+1]]:{}},structured_output:{ready:true},usage:{input_tokens:1,cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:1}}));});\n`,{mode:0o700});process.env.PATH=bin;
  const first:RoutineStageModel={provider:'codex',model:'gpt-6-luna',effort:'low'},next:RoutineStageModel={provider:'codex',model:'gpt-6-astra',effort:'max'},schema=z.object({ready:z.boolean()});
  try{
    await workModel(join(root,'work'),'unchanged prompt',schema,()=>{},undefined,first);
    await workModel(join(root,'work'),'unchanged prompt',schema,()=>{},undefined,first);
    await workModel(join(root,'work'),'unchanged prompt',schema,()=>{},undefined,{...first,effort:'high'});
    await workModel(join(root,'work'),'unchanged prompt',schema,()=>{},undefined,next,'prepared-summary');
    const base={provider:'codex' as const,input:'prepared-summary' as const,prompt:'unchanged prompt',schema,onSession:()=>{}};
    await nativeNewsCall({...base,directory:join(root,'news-1'),selection:first});
    const reused=await nativeNewsCall({...base,directory:join(root,'news-2'),reuseFromDirectory:join(root,'news-1'),selection:first});assert.equal(reused.reused,true);
    const effortChanged=await nativeNewsCall({...base,directory:join(root,'news-effort'),reuseFromDirectory:join(root,'news-1'),selection:{...first,effort:'high'}});assert.equal(effortChanged.reused,false);
    const changed=await nativeNewsCall({...base,directory:join(root,'news-3'),reuseFromDirectory:join(root,'news-1'),selection:next});assert.equal(changed.reused,false);
    await nativeNewsCall({...base,provider:'claude',directory:join(root,'news-claude'),selection:{provider:'claude',model:'claude-sonnet-5-5',effort:'low'}});
    const calls=readFileSync(capture,'utf8').trim().split('\n').map(r=>JSON.parse(r));assert.equal(calls.length,7);assert.deepEqual(calls.map(c=>c[c.indexOf('--model')+1]),['gpt-6-luna','gpt-6-luna','gpt-6-astra','gpt-6-luna','gpt-6-luna','gpt-6-astra','claude-sonnet-5-5']);
    assert.ok(calls[0].includes('model_reasoning_effort="low"'));assert.ok(calls[1].includes('model_reasoning_effort="high"'));assert.ok(calls[2].includes('model_reasoning_effort="max"'));assert.equal(calls[6][calls[6].indexOf('--effort')+1],'low');
  }finally{if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;rmSync(root,{recursive:true,force:true});}
});


test('a Reader trace retains its recorded batch state after a later passage delivers that batch',()=>{
  const current=[{id:'one',state:'delivered',observations:2,visible:true}];
  const then={batchIds:['one'],batchStates:[{id:'one',state:'observed',observations:2,at:'2026-10-25T12:00:00Z'}]};
  const reading=batchReading(then,current);assert.equal(reading.read?.kind,'batches');if(reading.read?.kind!=='batches')throw Error('batch trace missing');assert.equal(reading.read.batches[0].state,'observed');
  const legacy=batchReading({batchIds:['one']},current);if(legacy.read?.kind!=='batches')throw Error('legacy identities missing');assert.equal(legacy.read.batches[0].state,'unknown');assert.equal(legacy.read.batches[0].observations,null);assert.match(legacy.readReason!,/historique/);
});

test('a Board seeded before 6 Nov moves Sol readers to Luna, then the 15/11 migration moves every Codex stage to Claude once; history and later human choices are kept', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const first = new RoutineStageSettings(db);
  // Fresh defaults are on Claude and keep readers small.
  assert.deepEqual(first.get('work-recall').stages, { readers: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }, synthesis: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' } });
  assert.deepEqual(first.get('morning-brief').stages.readers, { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' });
  assert.equal(first.get('work-recall').version, 1);
  // The live Board of 25 Oct: Codex seeds, readers on Sol, and no 15/11 migration yet.
  const codex = (model: string, effort: string) => ({ provider: 'codex', model, effort });
  db.prepare("UPDATE routine_stage_settings SET payload=json_set(payload,'$.after',json(?)) WHERE routine_id='work-recall' AND version=1").run(JSON.stringify({ readers: codex('gpt-6.1-sol', 'medium'), synthesis: codex('gpt-6-luna', 'max') }));
  db.prepare("UPDATE routine_stage_settings SET payload=json_set(payload,'$.after',json(?)) WHERE routine_id='morning-brief' AND version=1").run(JSON.stringify({ readers: codex('gpt-6-luna', 'max'), synthesis: { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } }));
  db.prepare("UPDATE routine_stage_settings SET payload=json_set(payload,'$.after',json(?)) WHERE routine_id='evening-course' AND version=1").run(JSON.stringify({ consolidation: codex('gpt-6-astra', 'high') }));
  db.prepare("DELETE FROM workflow_settings_migrations WHERE id='2026-11-15-no-chatgpt:routine-stages'").run();
  const before = db.prepare('SELECT id,payload FROM routine_stage_settings ORDER BY routine_id,version').all();
  const second = new RoutineStageSettings(db);
  const recall = second.get('work-recall');
  assert.equal(recall.version, 3, 'Sol → Luna (v2), then Luna → Haiku (v3)');
  assert.deepEqual(recall.stages, { readers: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }, synthesis: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' } });
  const [latest, luna] = second.history('work-recall').changes;
  assert.match(luna.reason, /Owner, 06\/11/); assert.deepEqual(luna.after.readers, codex('gpt-6-luna', 'medium'));
  assert.equal(latest.actor, 'system'); assert.match(latest.reason, /No ChatGPT login since 15\/11/); assert.deepEqual(latest.before, luna.after);
  assert.deepEqual(second.get('morning-brief').stages, { readers: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' }, synthesis: { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' } });
  assert.equal(second.get('morning-brief').version, 2);
  assert.deepEqual(second.get('evening-course').stages.consolidation, { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' }, 'Astra → Opus, effort kept');
  // Append-only: every earlier row is unchanged.
  for (const row of before as { id: string; payload: string }[]) assert.equal((db.prepare('SELECT payload FROM routine_stage_settings WHERE id=?').get(row.id) as { payload: string }).payload, row.payload);
  // Idempotent: a restart adds nothing.
  assert.equal(new RoutineStageSettings(db).get('work-recall').version, 3);
  // A later human choice of Codex is kept across restarts: he may come back.
  second.mutate('work-recall', { requestId: randomUUID(), expectedVersion: 3, reason: 'Synthetic choice.', stages: { readers: { provider: 'codex', model: 'gpt-6-luna', effort: 'high' }, synthesis: { provider: 'codex', model: 'gpt-6.1-sol', effort: 'medium' } } });
  assert.equal(new RoutineStageSettings(db).get('work-recall').stages.readers.model, 'gpt-6-luna');
  assert.equal(new RoutineStageSettings(db).get('work-recall').version, 4);
  db.close();
});

test('the 15/11 stage mapping keeps effort and readers small', async () => {
  const { claudeStage } = await import('../server/routine-stage-settings');
  assert.deepEqual(claudeStage('readers', { provider: 'codex', model: 'gpt-6-luna', effort: 'max' }), { provider: 'claude', model: 'claude-haiku-5-5', effort: 'max' });
  assert.deepEqual(claudeStage('synthesis', { provider: 'codex', model: 'gpt-6.1-sol', effort: 'xhigh' }), { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'xhigh' });
  assert.deepEqual(claudeStage('synthesis', { provider: 'codex', model: 'gpt-6-sol', effort: 'low' }), { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' });
  assert.deepEqual(claudeStage('consolidation', { provider: 'codex', model: 'gpt-6-astra', effort: 'high' }), { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(claudeStage('readers', { provider: 'codex', model: 'gpt-6.1-sol', effort: 'medium' }), { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }, 'a reader never maps to a strong model');
  const opus = { provider: 'claude' as const, model: 'claude-opus-5-5' as const, effort: 'high' as const };
  assert.equal(claudeStage('synthesis', opus), opus, 'a Claude stage is left as it is');
});

/* #523: suspended sources, the status rule, the Board's own suspension, the retry of an explanation. */
test('a suspended source is not fetched, shows as suspended with its reason, and leaves the edition complete; a real gap of the day stays partial',async()=>{
  const f=fixture();const seen:string[][]=[];
  try{
    const call=async(input:Parameters<typeof nativeNewsCall>[0])=>input.schema===EditorialSchema?received(noNews):cardsFor(input);
    const edition=await prepare(f,'2026-11-14',call,collector({},()=>false,seen));
    for(const id of ['reddit-localllama','reddit-machinelearning','reddit-claudeai','reddit-openai']){
      assert.ok(!seen[0].includes(id),id+' is not fetched');
      const row=edition!.coverage.find(c=>c.sourceId===id)!;assert.equal(row.state,'suspended');assert.equal(row.reason,'Reddit ended RSS on 13/11/2026');assert.match(row.note!,/^Suspended by the Board since 2026-11-13: Reddit ended RSS/);
    }
    const five=edition!.coverage.filter(c=>c.state==='suspended').map(c=>c.sourceId).sort();
    assert.deepEqual(five,['npj-digital-medicine','reddit-claudeai','reddit-localllama','reddit-machinelearning','reddit-openai']);
    assert.equal(edition!.status,'complete','five suspended and every other public source read or empty: complete');
    assert.equal(edition!.collection!.sources,seen[0].filter(id=>!id.startsWith('x-')&&!id.startsWith('youtube-home')&&id!=='youtube-subscriptions').length);
    const next=await prepare(f,'2026-11-15',call,collector({},id=>id==='openai-news'));
    assert.equal(next!.status,'partial','one active source failed: a real gap');
    // The rule itself, on synthetic rows: only an active source that is not read or empty makes it partial.
    const sources=[{id:'a',access:'public'},{id:'b',access:'public',suspended:{reason:'r',since:'2026-11-13T00:00:00.000Z',by:'owner'}},{id:'p',access:'personal'}] as any[];
    const row=(sourceId:string,state:string)=>({sourceId,state,checkedAt:null,items:0,note:null});
    assert.equal(publicDone({coverage:[row('a','read'),row('b','failed'),row('p','not-qualified')]} as any,sources),true,'a suspended source is ignored even when its row says failed');
    assert.equal(publicDone({coverage:[row('a','empty'),row('b','suspended')]} as any,sources),true);
    assert.equal(publicDone({coverage:[row('a','failed'),row('b','suspended')]} as any,sources),false);
  }finally{await f.close();}
});

test('three permanent failures in a row suspend a source at the start of the next run; a passing error never counts; a resumed source is not suspended again',async()=>{
  const f=fixture();const seen:string[][]=[];
  try{
    const row=(sourceId:string,note:string|null,state='failed',extra:object={})=>({sourceId,state,checkedAt:null,items:0,note,reason:'collect-error',...extra});
    const dates=['2026-11-01','2026-11-02','2026-11-03'];
    // google-research: HTTP_404 with the structured code; stat-ai: NOT_A_FEED known only from an older note; cohere-blog: TIMEOUT x3; verge-ai: 404, 404, then a 429; techcrunch-ai: one day only.
    const coverage=(i:number)=>[row('google-research','Not fetched: HTTP_404.','failed',{error:'HTTP_404',httpStatus:404}),row('stat-ai','Not fetched: NOT_A_FEED.'),row('cohere-blog','Not fetched: TIMEOUT.','failed',{error:'TIMEOUT'}),
      row('verge-ai',i<2?'Not fetched: HTTP_404.':'Not fetched: HTTP_429.','failed',{error:i<2?'HTTP_404':'HTTP_429'}),row('ars-technica-ai','Redirected to a sign-in page (not a dead feed).','failed',{error:'REDIRECTED_AWAY'}),row('techcrunch-ai','Not fetched: HTTP_410.','failed',{error:i===0?'HTTP_410':'HTTP_503'})];
    dates.forEach((date,i)=>f.store.db.prepare('INSERT INTO news_editions(id,date,payload) VALUES(?,?,?)').run('e'+i,date,JSON.stringify({id:'e'+i,date,status:'partial',attempt:1,startedAt:date+'T06:00:00.000Z',finishedAt:date+'T06:30:00.000Z',trigger:'schedule',runs:[],coverage:coverage(i),items:[],brief:null,error:null})));
    const call=async(input:Parameters<typeof nativeNewsCall>[0])=>input.schema===EditorialSchema?received(noNews):cardsFor(input);
    const edition=await prepare(f,'2026-11-04',call,collector({},()=>false,seen));
    const registry=f.service.news.sources;
    const suspended=registry.current().items.filter(s=>s.suspended&&s.suspended.by==='board'&&!s.id.startsWith('reddit')&&s.id!=='npj-digital-medicine').map(s=>s.id).sort();
    assert.deepEqual(suspended,['ars-technica-ai','google-research','stat-ai'],'only those with three permanent failures, a redirect to a sign-in page included');
    for(const id of suspended){assert.ok(!seen[0].includes(id),id+' is not fetched in this run');const c=edition!.coverage.find(x=>x.sourceId===id)!;assert.equal(c.state,'suspended');assert.match(c.note!,/^Suspended by the Board at the start of this run: Fetch failed with a permanent answer/);}
    assert.ok(seen[0].includes('cohere-blog')&&seen[0].includes('verge-ai')&&seen[0].includes('techcrunch-ai'),'a timeout, a 429 or a 5xx breaks the streak');
    const changes=registry.history().changes.filter(c=>c.action==='suspend');assert.equal(changes.length,1,'one source change');assert.equal(changes[0].actor,'system');
    assert.equal(edition!.status,'complete','the suspended sources no longer hold the status down');
    // The next day nothing changes: no second change for a source that is already suspended.
    await prepare(f,'2026-11-05',call,collector({},()=>false,seen));assert.equal(registry.history().changes.filter(c=>c.action==='suspend').length,1);
    // He resumes google-research: the last editions show it as suspended, so it is not suspended again.
    registry.mutate('resume',{requestId:randomUUID(),expectedVersion:registry.current().version,sourceId:'google-research',reason:'The feed is back'});
    const after=await prepare(f,'2026-11-06',call,collector({},()=>false,seen));
    assert.ok(seen[2].includes('google-research'),'fetched again');assert.equal(registry.current().items.find(s=>s.id==='google-research')?.suspended,undefined);assert.ok(after);
  }finally{await f.close();}
});

test('an explanation that ends in NEWS_MODEL_TIMEOUT is tried once more in the same run record; a second timeout fails it; another error is not retried',async()=>{
  const f=fixture();
  try{
    const base='https://github.com/anthropics/claude-code/releases';
    const editorialFor=(id:string)=>({lede:{en:'Subagents share a scratch file.',fr:'Un fichier partagé.'},coverageNote:{en:'Read.',fr:'Lu.'},alsoNoted:[],
      stories:[{section:'uses',rank:1,itemIds:[id],headline:{en:'Subagents share a file',fr:'Fichier partagé'},whatChanged:{en:'One scratch file.',fr:'Un fichier.'},whyItMatters:{en:'Fewer hand-offs.',fr:'Moins de relais.'},priority:'know'}]});
    const run=async(date:string,explain:(n:number)=>any)=>{let n=0;const url=base+'/'+date;
      const edition=await prepare(f,date,async(input:Parameters<typeof nativeNewsCall>[0])=>input.schema===EditorialSchema?received(editorialFor(hashId(url))):input.schema===ExplainSchema?explain(++n):cardsFor(input),collector({'claude-code-releases':[rawItem('claude-code-releases',url,({'2026-11-04':'Subagents gain a shared scratch file','2026-11-05':'Hooks now run before every tool call','2026-11-06':'Sandbox profiles load from project settings'} as Record<string,string>)[date])]}));
      return {edition:edition!,calls:n};};
    const retried=await run('2026-11-04',n=>{if(n===1)throw Error('NEWS_MODEL_TIMEOUT');return received(longText);});
    assert.equal(retried.calls,2);assert.ok(retried.edition.brief!.stories[0].explanation);
    const explainRuns=retried.edition.runs.filter(r=>r.batch==='explain-1');assert.equal(explainRuns.length,1,'one run record');assert.equal(explainRuns[0].outcome,'complete','no failed run is left behind');
    const twice=await run('2026-11-05',()=>{throw Error('NEWS_MODEL_TIMEOUT');});
    assert.equal(twice.calls,2,'one retry, no more');assert.equal(twice.edition.runs.find(r=>r.batch==='explain-1')!.outcome,'failed');assert.equal(twice.edition.runs.find(r=>r.batch==='explain-1')!.error,'NEWS_MODEL_TIMEOUT');
    const other=await run('2026-11-06',()=>{throw Error('NEWS_INVALID_OUTPUT');});assert.equal(other.calls,1,'only a timeout is tried again');
  }finally{await f.close();}
});

test('the source settings route lists a suspended source with its reason and resumes or suspends it',async()=>{
  const f=fixture();
  try{
    const post=(path:string,body:object)=>f.api.request('/api/workflows/morning-brief/sources/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    let detail=await read(f,'morning-brief');
    const reddit=detail.sources.items.find((s:any)=>s.id==='reddit-openai');
    assert.equal(reddit.state,'suspended');assert.equal(reddit.suspended.reason,'Reddit ended RSS on 13/11/2026');assert.equal(reddit.suspended.by,'board');
    const resumed=await post('resume',{requestId:randomUUID(),expectedVersion:detail.sources.version,sourceId:'reddit-openai',reason:'Resumed by the owner in Routines'});
    assert.equal(resumed.status,200);
    detail=await read(f,'morning-brief');
    const after=detail.sources.items.find((s:any)=>s.id==='reddit-openai');assert.equal(after.suspended,undefined);assert.notEqual(after.state,'suspended');
    const suspended=await post('suspend',{requestId:randomUUID(),expectedVersion:detail.sources.version,sourceId:'reddit-openai',reason:'Feed down again',by:'agent'});
    assert.equal(suspended.status,200);assert.equal((await suspended.json()).change.actor,'agent');
    const stale=await post('resume',{requestId:randomUUID(),expectedVersion:1,sourceId:'reddit-openai',reason:'Stale'});assert.equal(stale.status,409);
  }finally{await f.close();}
});
