import { writeReaderPolicy } from './reader-policy-fixture';
import './fixtures/private-routines';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ROUTINE_IDS } from '../shared/workflow-details';
import { ROUTINE_AUTOMATIONS } from '../server/workflow-details';
import { safeWorkflowText,readWorkflowFile } from '../server/workflow-safe';
import { prepareNewsEdition } from '../server/news-pipeline';
import { NewsSourceRegistry } from '../server/news-source-registry';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs } from '../server/personal-reader-jobs';
import { buildGraph } from '../server/workflow-graph';

const headers={'Content-Type':'application/json',Origin:'http://127.0.0.1:47831','X-Master-Board-Action':'local'};
function fixture(){
  const home=mkdtempSync(join(tmpdir(),'routine-detail-')),dataDir=join(home,'data'),learning=join(home,'projects/learning'),memory=join(home,'memory');
  const put=(relative:string,text:string)=>{const p=join(home,relative);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text);return p;};
  for(const [routine,id] of Object.entries(ROUTINE_AUTOMATIONS))put('.codex/automations/'+id+'/automation.toml',`id=${JSON.stringify(id)}\nname=${JSON.stringify(routine)}\nstatus="ACTIVE"\nmodel="gpt-6-astra"\nreasoning_effort="high"\nrrule="FREQ=DAILY;BYHOUR=8;BYMINUTE=0"\nprompt=${JSON.stringify('## Real saved prompt\n\nSynthetic '+routine+' instructions\nAPI_TOKEN="sensitive-synthetic-token"\nPlixmo: forbidden private note\nDo the scoped work.')}\n`);
  put('.codex/automations/private-plixmo/automation.toml','name="PRIVATE_ROUTINE_SENTINEL"\nprompt="PRIVATE_PROMPT_SENTINEL"');
  put('Library/LaunchAgents/com.private.Zorwatch.plist','<dict><key>Label</key><string>PRIVATE_LAUNCH_SENTINEL</string></dict>');
  for(const [label,script] of [['com.owner.veille',join(learning,'bin/veille-local.sh')],['com.owner.memory-consolidate',join(memory,'bin/consolidate.sh')]])put('Library/LaunchAgents/'+label+'.plist',`<dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/bin/bash</string><string>${script}</string></array><key>StartCalendarInterval</key><dict><key>Hour</key><integer>7</integer><key>Minute</key><integer>5</integer></dict></dict>`);
  put('projects/learning/bin/veille-local.sh','prompt="Read the watch instructions in .claude/skills/veille/SKILL.md. Date: $day."\nclaude -p "$prompt" --model claude-sonnet-5\n');
  put('projects/learning/.claude/skills/veille/SKILL.md','# Real watch procedure\nhttps://research.example.org/feed\nhttps://zorwatch.example/SECRET_PRIVATE_SOURCE\n');
  put('memory/bin/consolidate.sh','PROMPT="$(cat "$MEM/bin/prompt.md")"\nclaude -p "$PROMPT" --model claude-sonnet-5\n');
  put('memory/bin/prompt.md','# Consolidation instructions\nUse permitted work observations.\nAuthorization: Bearer sensitive-memory-secret\n');
  put('memory/.state/consolidate.log','2026-10-25 10:00:00 changed: 2 file(s)\nprivate native output that is not a receipt\n2026-10-25 10:01:00 claude -p exit 1\n2026-10-25 11:00:00 changed: 1 file(s)\n2026-10-25 11:02:00 claude -p exit 0\n2026-10-25 11:02:10 done\n');
  put('projects/learning/coach/CLAUDE.md','# Real Coach\nChoose one next action.');
  put('projects/learning/tutor/CLAUDE.md','# Real Tutor\nRead recorded attempts.');
  put('projects/learning/skills/review-learning-system/SKILL.md','# Review method\nUse evidence.');
  put('projects/learning/reviews/teaching/2026-10-25.md','# Teaching review\nA synthetic evidence-based report.');
  put('projects/learning/veille/2026-10-25.md','# Watch report\n[Paper](https://research.example.org/paper)');
  mkdirSync(dataDir,{recursive:true});const db=new BoardStore(join(dataDir,'board.sqlite'));
  const service=new BoardService({home,dataDir,demo:true,port:47831,config:{sessionRoots:[],personal:{learningRoot:learning,memoryRoot:memory}}},db),api=createApi(service);
  return {home,dataDir,learning,memory,put,db,service,api,close:async()=>{service.workflowSettings.stop();service.inputDelivery.stop();await Promise.all([service.personalAgents.shutdown(),service.personalAgentInputs.shutdown(),service.personalReaderJobs.shutdown(),service.nativeChat.shutdown(),service.companion.shutdown(),service.coordination.shutdown(),service.continuations.shutdown()]);db.close();rmSync(home,{recursive:true,force:true});}};
}
const get=async(f:ReturnType<typeof fixture>,id:string)=>{const res=await f.api.request('/api/workflows/'+id+'/detail');assert.equal(res.status,200);return res.json();};

test('the catalog contains only ten allowlisted routines (#607 added the evening feedback review); actual prompts are formatted data with private lines and secrets removed',async()=>{
  const f=fixture();try{
    const result=await(await f.api.request('/api/workflows')).json();assert.deepEqual(result.routines.map((r:any)=>r.id),[...ROUTINE_IDS]);assert.equal(result.workflows.length,10);assert.deepEqual(result.sources,[]);
    const all=await Promise.all(ROUTINE_IDS.map(id=>get(f,id))),wire=JSON.stringify([result,...all]);
    for(const secret of ['PRIVATE_ROUTINE_SENTINEL','PRIVATE_PROMPT_SENTINEL','PRIVATE_LAUNCH_SENTINEL','sensitive-synthetic-token','sensitive-memory-secret','SECRET_PRIVATE_SOURCE'])assert.ok(!wire.includes(secret),secret);
    assert.ok(!/zorwatch|plixmo/i.test(wire),wire.match(/.{0,60}(?:zorwatch|plixmo).{0,60}/i)?.[0]??'No private routine should be returned');assert.equal(all[0].prompt.format,'markdown');assert.match(all[0].prompt.parts[0].markdown,/## Real saved prompt/);assert.equal(all[0].prompt.parts[0].redacted,true);
    assert.equal(all[0].settings.editable,false);assert.match(all[0].settings.reason,/TOML/);assert.equal(all[3].settings.editable,false);
    assert.equal(all[6].settings.registryId,'reader');assert.equal(all[6].execution[0].model,'claude-haiku-5-5');assert.equal(all[6].sources.items.length,3);
    assert.equal(all[4].execution[0].model,'claude-sonnet-5');assert.equal(all[5].execution[0].model,'claude-sonnet-5');
    assert.equal(all[5].sources.items[0].url,'https://research.example.org/feed');assert.equal(all[5].sources.editable,false);
    assert.equal(all[0].execution.find((e:any)=>e.stage==='Lecteurs').model,'claude-haiku-5-5');assert.equal(all[0].execution.find((e:any)=>e.stage==='Synthèse').model,'claude-opus-5-5');
    assert.equal(all[1].execution.find((e:any)=>e.stage==='Lecture et synthèse').model,'claude-haiku-5-5');
    assert.equal((await f.api.request('/api/workflows/private-plixmo/detail')).status,404);assert.equal((await f.api.request('/api/workflows/Zorwatch/detail')).status,404);
    assert.equal((await f.api.request('/api/workflows/watch/documents/report-../../secrets')).status,404);
  }finally{await f.close();}
});

test('journal outputs and causes come from exact receipts; document existence never invents a successful process',async()=>{
  const f=fixture();try{
    const review=await get(f,'teaching-review');assert.equal(review.runs[0].outcome,'unknown');assert.equal(review.runs[0].startedAt,null);assert.equal(review.runs[0].finishedAt,null);
    const doc=await(await f.api.request('/api/workflows/teaching-review/documents/report-2026-10-25')).json();assert.match(doc.markdown,/synthetic evidence-based report/);assert.equal(doc.format,'markdown');
    const memory=await get(f,'memory-consolidation');assert.equal(memory.runs.length,2);assert.equal(memory.runs[0].outcome,'complete');assert.equal(memory.runs[1].cause,'CLAUDE_EXIT_1');assert.equal(memory.runs[0].startedAt,'2026-10-25T10:00:00.000Z');assert.equal(memory.runs[0].output,null);
    const runId=randomUUID(),nativeId=f.service.personalAgents.snapshot('coach').nativeId;
    const run={id:runId,role:'coach',nativeId,status:'completed',eventIds:[],startedAt:'2026-10-25T12:00:00.000Z',finishedAt:'2026-10-25T12:01:00.000Z',reply:'## Result\nUseful next action.',error:null,ownerId:'fixture',ownerPid:999999,childPid:null};
    f.db.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(runId,'coach','completed',JSON.stringify(run));
    f.put('projects/learning/coach/journal/2026-10-25.md','# Journal\n\n## 10:00 old section\nDo not attach this section.\n\n## 13:00 current section\nRelated trace.\n');
    const detail=await get(f,'coach');assert.equal(detail.runs[0].outcome,'complete');assert.match(detail.runs[0].output.href,new RegExp(runId));
    const output=await(await f.api.request('/api/workflows/coach/documents/run-'+runId)).json();assert.match(output.markdown,/Related trace/);assert.ok(!output.markdown.includes('Do not attach'));
    assert.equal((await f.api.request('/api/workflows/tutor/documents/run-'+runId)).status,404);
    f.put('projects/learning/coach/journal/2026-10-25.md','## 13:00 first\nAmbiguous section one.\n## 13:00 second\nAmbiguous section two.');
    const ambiguous=await(await f.api.request('/api/workflows/coach/documents/run-'+runId)).json();assert.ok(!ambiguous.markdown.includes('Ambiguous section'));
    f.put('memory/.state/consolidate.log','2026-10-25 02:30:00 changed: 1 file(s)\n2026-10-25 02:31:00 done\n');
    const dst=await get(f,'memory-consolidation');assert.equal(dst.runs[0].startedAt,null);assert.equal(dst.runs[0].finishedAt,null,'ambiguous local DST times must not acquire an invented offset');
  }finally{await f.close();}
});

test('course fallback receipts show the actual Codex executor and a safe explanation in the run document',async()=>{
  const f=fixture();try{
    const date='2026-10-25',fallback={from:{provider:'claude',model:'claude-opus-5-5',effort:'high'},reason:'Claude limit reached'};
    const dir=join(f.dataDir,'artifacts/evening');mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,date+'.json'),JSON.stringify({kind:'course-consolidation',date,status:'complete',startedAt:date+'T18:00:00Z',finishedAt:date+'T18:01:00Z',
      provider:'codex',model:'gpt-6.1-sol',effort:'max',fallback,reminder:{text:'Resume the synthetic course.'},notes:[]}));
    const detail=await get(f,'evening-course'),run=detail.runs[0];
    assert.equal(run.outcome,'complete');assert.equal(run.cause,'ran on Codex: Claude limit reached');
    assert.deepEqual(run.execution[0],{stage:'Consolidation',provider:'codex',model:'gpt-6.1-sol',effort:'max',basis:'receipt'});
    const doc=await(await f.api.request('/api/workflows/evening-course/documents/course-'+date)).json();
    assert.match(doc.markdown,/ran on Codex: Claude limit reached/);assert.match(doc.markdown,/Resume the synthetic course/);
  }finally{await f.close();}
});

test('twenty actual briefing attempts keep their own dates, outcomes and output after source changes',async()=>{
  const f=fixture();try{
    f.db.db.exec('DELETE FROM news_edition_attempts; DELETE FROM news_editions');
    for(let i=0;i<24;i++){
      const date='2026-10-'+String(i+1).padStart(2,'0'),e={id:'news:'+date,date,status:'partial',attempt:1,sourcesVersion:1,startedAt:date+'T06:00:00Z',finishedAt:date+'T06:05:00Z',error:'NEWS_SOURCE_GAP',runs:[],coverage:[],items:[],brief:{lede:{fr:'Saved edition '+i,en:''},stories:[]}};
      f.db.db.prepare('INSERT INTO news_editions VALUES(?,?,?)').run(e.id,date,JSON.stringify(e));f.db.db.prepare('INSERT INTO news_edition_attempts VALUES(?,?,?)').run(e.id,1,JSON.stringify(e));
    }
    const result=await get(f,'morning-brief');assert.equal(result.runs.length,20);assert.equal(result.runs[0].id,'edition-2026-10-24-1');assert.equal(result.runs[0].cause,'NEWS_SOURCE_GAP');
    const original=readFileSync(join(f.home,'.codex/automations/morning-intelligence-daily-edition/automation.toml'),'utf8');
    f.service.news.sources.mutate('remove',{requestId:randomUUID(),expectedVersion:1,sourceId:f.service.news.sources.current().items[0].id,reason:'Synthetic removal'});
    const doc=await(await f.api.request('/api/workflows/morning-brief/documents/edition-2026-10-24-1')).json();assert.match(doc.markdown,/Saved edition 23/);
    assert.equal(readFileSync(join(f.home,'.codex/automations/morning-intelligence-daily-edition/automation.toml'),'utf8'),original);
  }finally{await f.close();}
});

test('brief source changes enforce origin, expected version, replay, input validation and journaled rollback',async()=>{
  const f=fixture();try{
    const detail=await get(f,'morning-brief'),initial=detail.sources.items.length;
    const input={requestId:randomUUID(),expectedVersion:detail.sources.version,reason:'Add a synthetic publication',source:{name:'Research source',url:'https://research.example.org/',feedUrl:'https://research.example.org/rss',group:'papers',kind:'primary'}};
    const post=(path:string,v:unknown,h=headers)=>f.api.request(path,{method:'POST',headers:h,body:JSON.stringify(v)}),base='/api/workflows/morning-brief/sources';
    assert.equal((await post(base,input,{...headers,Origin:'https://outside.example'})).status,403);
    const added=await post(base,input);assert.equal(added.status,200);const a=await added.json();assert.equal(a.version,2);assert.equal(a.items.length,initial+1);
    assert.equal((await(await post(base,input)).json()).version,2);
    assert.equal((await post(base,{...input,requestId:randomUUID()})).status,409);
    const sameRequest=await post(base,{...input,reason:'Different operation'});assert.equal(sameRequest.status,409);
    const id=a.items.at(-1).id;const removed=await post(base+'/remove',{requestId:randomUUID(),expectedVersion:2,sourceId:id,reason:'Remove synthetic source'});assert.equal(removed.status,200);
    const restored=await post(base+'/rollback',{requestId:randomUUID(),expectedVersion:3,targetVersion:2,reason:'Restore synthetic source'});assert.equal(restored.status,200);assert.equal((await restored.json()).items.at(-1).id,id);
    const history=await(await f.api.request(base+'/history')).json();assert.deepEqual(history.changes.map((c:any)=>c.action),['rollback','remove','add','seed']);assert.equal(history.changes[0].actor,'Owner');
    for(const url of ['http://research.example.org','https://127.0.0.1/','https://localhost./','https://host.internal./','https://user:pass@research.example.org','https://research.example.org/?token=secret','file:///tmp/secrets','https://zorwatch.example','https://research.example.org/#access_token=secret']){
      const bad=await post(base,{...input,requestId:randomUUID(),expectedVersion:4,source:{...input.source,url}});assert.equal(bad.status,400,url);
    }
    const current=await get(f,'morning-brief');assert.equal(current.sources.version,4);assert.equal(current.sources.items.find((s:any)=>s.id===id).state,'not-read');
  }finally{await f.close();}
});

test('private automation aliases and escaping symlinks cannot reveal prompt or report content',async()=>{
  const f=fixture();try{
    const path=join(f.home,'.codex/automations/learning-revue-p-dagogique');rmSync(path,{recursive:true});symlinkSync(join(f.home,'.codex/automations/private-plixmo'),path);
    const detail=await get(f,'teaching-review');assert.ok(!JSON.stringify(detail).includes('PRIVATE_PROMPT_SENTINEL'));assert.equal(detail.execution.length,0);
    f.put('outside.md','OUTSIDE_PRIVATE_REPORT');const report=join(f.learning,'reviews/teaching/2026-10-25.md');rmSync(report);symlinkSync(join(f.home,'outside.md'),report);
    assert.equal((await f.api.request('/api/workflows/teaching-review/documents/report-2026-10-25')).status,404);
    const secret='-----BEGIN PRIVATE KEY-----\nprivate-key-value\n-----END PRIVATE KEY-----\nAUTH_TOKEN="secret spaces value"\nhttps://user:pass@example.org/?access_token=very-private';
    const cleaned=safeWorkflowText(secret);for(const needle of ['private-key-value','secret spaces value','user:pass','very-private'])assert.ok(!cleaned.markdown.includes(needle));
    const oversized=f.put('large.md','x'.repeat(300000));assert.equal(await readWorkflowFile(oversized,f.home),null);
  }finally{await f.close();}
});

test('reader passes retain historical receipts and link only their exact batches, without exposing raw messages',async()=>{
  const f=fixture(),bin=join(f.home,'bin'),data=join(f.dataDir,'synthetic-reader'),oldPath=process.env.PATH;
  const sessionId=randomUUID(),workPolicy=writeReaderPolicy(data,[{provider:'claude',sessionId,state:'allowed',reason:null}]);
  mkdirSync(bin);writeFileSync(join(bin,'python3'),`#!${process.execPath}\nconsole.log(JSON.stringify({workPolicy:${JSON.stringify(workPolicy)},exportedBatches:0,deferredBatches:0,sourceErrors:0}));\n`,{mode:0o700});process.env.PATH=bin;
  const reader=new PersonalReader(f.db.db,f.service.personalAgents,async input=>({observations:[{id:'observed',nature:'difficulty',text:'A synthetic difficulty.',sources:[{provider:'claude',sessionId:input.batch.messages[0].sessionId,messageIndex:0,at:input.batch.messages[0].at}]}]}));
  const jobs=new PersonalReaderJobs(f.db.db,reader,{enabled:true,sourceRoot:f.home,dataDirectory:data,since:'2026-10-25T00:00:00Z'});
  const batch=(id:string)=>({batchId:id,messages:[{provider:'claude',sessionId,messageIndex:0,at:'2026-10-25T10:00:00Z',author:'owner',text:'RAW_MESSAGE_MUST_NOT_APPEAR'}]});
  try{
    reader.register(batch('batch-one'));await jobs.run('same-day','manual');reader.register(batch('batch-two'));await jobs.run('same-day','wake');
    const detail=await get(f,'reader');assert.equal(detail.runs.length,2);assert.notEqual(detail.runs[0].id,detail.runs[1].id);
    assert.deepEqual(detail.runs[0].read.batches.map((b:any)=>[b.id,b.state,b.observations]),[['batch-two','delivered',1]]);assert.deepEqual(detail.runs[1].read.batches.map((b:any)=>b.id),['batch-one']);
    const firstKey=new URL(detail.runs[1].output.href,'http://example.org').searchParams.get('document');
    const first=await(await f.api.request('/api/workflows/reader/documents/'+firstKey)).json();assert.ok(first.markdown.includes(Buffer.from('batch-one').toString('base64url')));assert.ok(!first.markdown.includes(Buffer.from('batch-two').toString('base64url')));
    const content=await(await f.api.request('/api/workflows/reader/documents/batch-'+Buffer.from('batch-one').toString('base64url'))).json();assert.match(content.markdown,/synthetic difficulty/);assert.ok(!JSON.stringify(content).includes('RAW_MESSAGE_MUST_NOT_APPEAR'));
  }finally{await jobs.shutdown();if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;await f.close();}
});

test('historical Reader attempts marked running never become current activity or an incident cause',async()=>{
  const f=fixture();
  try{
    f.db.db.exec('DELETE FROM personal_reader_jobs; DELETE FROM personal_reader_job_attempts');
    const entry=f.service.workflowSettings.get('reader');
    f.service.workflowSettings.update('reader',{requestId:randomUUID(),expectedVersion:entry.version,settings:{...entry.settings,enabled:true},reason:'Enable the synthetic Reader projection.'},{kind:'human',id:'synthetic'});
    for(let n=0;n<3;n++){
      const startedAt=`2026-11-05T0${n}:00:00.000Z`,r={id:'synthetic-day',startedAt,status:'running',batchIds:[],exported:null,error:null};
      f.db.db.prepare('INSERT INTO personal_reader_job_attempts VALUES(?,?,?)').run(r.id,startedAt,JSON.stringify(r));
    }
    const current={id:'synthetic-day',startedAt:'2026-11-05T03:00:00.000Z',finishedAt:'2026-11-05T03:04:00.000Z',
      status:'failed',error:'READER_SOURCE_ERRORS',batchIds:[],exported:null};
    f.db.db.prepare('INSERT INTO personal_reader_jobs VALUES(?,?,?,?)').run(current.id,12345,current.status,JSON.stringify(current));
    const detail=await get(f,'reader');
    assert.equal(detail.state,'idle');assert.equal(detail.runs.filter((r:any)=>r.outcome==='running').length,0);
    assert.equal(detail.runs.filter((r:any)=>r.outcome==='unknown').length,3,'an absent finish receipt cannot invent an outcome');
    assert.equal(detail.lastRun.cause,'READER_SOURCE_ERRORS');
    const graph=await buildGraph({home:f.home,registryDir:join(f.learning,'workflows'),routines:async()=>(await f.service.workflows.list()).routines,launchctl:async()=>''}),reader=graph.workflows.find(w=>w.routineId==='reader')!;
    assert.match(reader.reason??'',/could not be read/);assert.doesNotMatch(reader.reason??'',/Running now/i);
    assert.equal(reader.runs.filter(r=>r.result==='running').length,0);
    // Reading the projection leaves historical receipts intact.
    assert.equal(f.db.db.prepare("SELECT count(*) n FROM personal_reader_job_attempts WHERE json_extract(payload,'$.status')='running'").get()!.n,3);
  }finally{await f.close();}
});

test('source journal serializes independent writers and survives a fresh connection',()=>{
  const root=mkdtempSync(join(tmpdir(),'news-source-journal-')),path=join(root,'db.sqlite'),a=new BoardStore(path),b=new BoardStore(path);
  try{
    const one=new NewsSourceRegistry(a.db),two=new NewsSourceRegistry(b.db),id=one.current().items[0].id;
    one.mutate('remove',{requestId:randomUUID(),expectedVersion:1,sourceId:id,reason:'Synthetic removal'});
    assert.throws(()=>two.mutate('remove',{requestId:randomUUID(),expectedVersion:1,sourceId:id,reason:'Stale removal'}),/VERSION_CONFLICT/);
    assert.equal(new NewsSourceRegistry(b.db).current().version,2);assert.ok(!two.current().items.some(s=>s.id===id));
  }finally{a.close();b.close();rmSync(root,{recursive:true,force:true});}
});


test('the real briefing pipeline freezes the edited source set and the next passage reads the next version',async()=>{
  const f=fixture();try{
    const registry=f.service.news.sources,current=registry.current(),removed=current.items.find(s=>s.access==='public')!;
    registry.mutate('remove',{requestId:randomUUID(),expectedVersion:current.version,sourceId:removed.id,reason:'Remove a synthetic source before the run'});
    registry.mutate('add',{requestId:randomUUID(),expectedVersion:2,reason:'Add the publication to read',source:{name:'Synthetic publication',url:'https://synthetic.example.org/news',group:'papers',kind:'primary'}});
    const custom=registry.current().items.at(-1)!,seen:string[][]=[];let switched=false;
    const response={nativeSessionId:randomUUID(),receipts:new Set<string>(),inputTokens:1,outputTokens:1,observedAt:new Date().toISOString(),reused:false};
    const call:any=async()=>({...response,value:{lede:{en:'No new publication.',fr:'Aucune nouveauté.'},stories:[],alsoNoted:[],coverageNote:{en:'Sources checked.',fr:'Sources consultées.'}}});
    // #276: the code collector receives the frozen source set; a change during the run applies to the next passage.
    const collect:any=async(sources:any[])=>{
      seen.push(sources.map((s:any)=>s.id));
      if(!switched){switched=true;registry.mutate('remove',{requestId:randomUUID(),expectedVersion:3,sourceId:custom.id,reason:"zephyr the following passage"});}
      return sources.filter((s:any)=>s.access!=='personal').map((s:any)=>({sourceId:s.id,state:'empty',items:[],inWindow:0,requests:1,httpStatus:200,error:null,ms:1}));
    };
    const result=await prepareNewsEdition(f.service.runtime,f.service.news,'2026-09-01','manual',call,Date.now,collect);
    assert.equal(result?.sourcesVersion,3);assert.ok(['complete','partial'].includes(result!.status));assert.ok(seen.flat().includes(custom.id));assert.ok(!seen.flat().includes(removed.id));
    seen.length=0;const next=await prepareNewsEdition(f.service.runtime,f.service.news,'2026-09-02','manual',call,Date.now,collect);assert.equal(next?.sourcesVersion,4);assert.ok(!seen.flat().includes(custom.id));
    assert.ok(registry.at(result!.sourcesVersion!).some(s=>s.id===custom.id),'old editions retain their actual source catalog');
  }finally{await f.close();}
});
