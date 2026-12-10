import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader } from '../server/personal-reader';
import { PersonalReaderJobs, readerExportHeld, readerExportProblems, readerExportSummary, readerProblemReason, readerReceiptStatus } from '../server/personal-reader-jobs';
import { writeReaderPolicy } from './reader-policy-fixture';
import type { ReaderJobReceipt } from '../shared/personal-agents';
import type { WorkflowSettingsEntry } from '../shared/workflow-settings';
import { projectRoutines } from '../server/calendar';
import { calendarOutcome } from '../server/workflow-details';
import { shownStatus } from '../src/lib/workflowGraph';
import { routineDayGroups, recordedRoutineEvents } from '../src/lib/calendarRoutines';

const day=new Date().toISOString().slice(0,10), at=(time:string)=>Date.parse(`${day}T${time}:00Z`);
const empty=()=>readerExportSummary(JSON.stringify({exportedBatches:0,deferredBatches:0,sourceErrors:0}),0);
const receipt=(extra:Partial<ReaderJobReceipt>={}):ReaderJobReceipt=>({id:day,trigger:'night',status:'complete',startedAt:new Date(at('03:00')).toISOString(),finishedAt:new Date(at('03:02')).toISOString(),exported:empty(),...extra});

test('a fresh Reader with wake catch-up disabled runs at 03:00 after continuous ticks from 01:00',async()=>{
 const db=new BoardStore(':memory:');
 const schedule={kind:'daily' as const,times:['03:00'],timezone:'UTC',onWake:false};
 const entry={version:1,settings:{enabled:true,schedule}} as WorkflowSettingsEntry;
 const jobs=new PersonalReaderJobs(db.db,{shutdown:async()=>{}} as PersonalReader,{enabled:true,sourceRoot:join(tmpdir(),'synthetic-reader-source'),dataDirectory:join(tmpdir(),'synthetic-reader-data'),since:'2026-11-08T00:00:00Z'},()=>entry);
 const runs:{at:string;id:string;trigger:string;slot:string|undefined}[]=[];
 let tick=Date.parse('2026-11-08T01:00:00Z');
 jobs.run=async(id,trigger,slot)=>{runs.push({at:new Date(tick).toISOString(),id,trigger,slot});};
 try{
  assert.equal(db.db.prepare('SELECT count(*) n FROM workflow_schedule_state').get()?.n,0);
  for(;tick<=Date.parse('2026-11-08T03:01:00Z');tick+=60_000)jobs.tick(tick);
  assert.deepEqual(runs,[{at:'2026-11-08T03:00:00.000Z',id:'2026-11-08',trigger:'night',slot:'daily:2026-11-08:03:00'}]);
 }finally{await jobs.shutdown();db.close();}
});

async function fixture(settings=true){
 const root=mkdtempSync(join(tmpdir(),'routines-fix-')),db=new BoardStore(join(root,'board.sqlite'));
 const agents=new PersonalAgentRuntime(db.db,[{role:'tutor',directory:root}],async()=>{throw Error('No model in this test');},{enabled:false});
 const reader=new PersonalReader(db.db,agents,async()=>{throw Error('No model in this test');});
 const config={enabled:true,dataDirectory:join(root,'reader'),sourceRoot:join(root,'synthetic-source'),since:`${day}T00:00:00Z`};
 const policy=writeReaderPolicy(config.dataDirectory,[]);
 const entry={version:1,settings:{enabled:true,schedule:{kind:'daily',times:['03:00'],timezone:'UTC',onWake:true}}} as WorkflowSettingsEntry;
 let jobs:PersonalReaderJobs, calls=0;
 const open=()=>{jobs=new PersonalReaderJobs(db.db,reader,config,settings?()=>entry:undefined);Object.defineProperty(jobs,'export',{value:async()=>{calls++;return {...empty(),workPolicy:policy};}});};
 open();
 const settled=async()=>{for(let i=0;i<100;i++){await new Promise(r=>setTimeout(r,5));if(jobs.snapshot()[0]?.status!=='running')return;}throw Error('Synthetic pass did not finish');};
 return {db,get jobs(){return jobs;},calls:()=>calls,settled,seed:(r:ReaderJobReceipt)=>db.db.prepare('INSERT OR REPLACE INTO personal_reader_jobs VALUES(?,?,?,?)').run(r.id,process.pid,r.status,JSON.stringify(r)),restart:async()=>{await jobs.shutdown();open();},close:async()=>{await jobs.shutdown();await reader.shutdown();await agents.shutdown();db.close();rmSync(root,{recursive:true,force:true});}};
}

test('Reader starts at its schedule, and fourteen service restarts never repeat its completed slot',async()=>{
 const f=await fixture();try{
  f.jobs.tick(at('01:00'));await f.settled();assert.equal(f.calls(),0);
  f.jobs.tick(at('03:00'));await f.settled();assert.equal(f.calls(),1);assert.equal(f.jobs.snapshot()[0].trigger,'wake');
  for(let i=0;i<14;i++){await f.restart();f.jobs.tick(at('10:00')+i*60_000);await f.settled();}
  assert.equal(f.calls(),1);assert.equal(f.db.db.prepare('SELECT count(*) n FROM personal_reader_job_attempts').get()?.n,0);
 }finally{await f.close();}
});

test('Reader catches a missed slot once; manual runs remain available',async()=>{
 const f=await fixture();try{
  f.jobs.tick(at('10:00'));await f.settled();assert.equal(f.calls(),1);
  await f.jobs.run(day,'manual');assert.equal(f.calls(),2);
  await f.restart();f.jobs.tick(at('12:00'));await f.settled();assert.equal(f.calls(),2);
 }finally{await f.close();}
});

for(const status of ['complete','partial','failed','interrupted'] as const)test(`restart preserves a legacy ${status} receipt from today's slot`,async()=>{
 const f=await fixture();try{f.seed(receipt({status}));await f.restart();f.jobs.tick(at('11:00'));await f.settled();assert.equal(f.calls(),0);assert.equal(f.jobs.snapshot()[0].status,status);}finally{await f.close();}
});

test('a prior day receipt does not prevent today; a manual run before schedule does not consume the future slot',async()=>{
 const f=await fixture();try{
  f.seed(receipt({startedAt:new Date(at('01:00')).toISOString(),finishedAt:new Date(at('01:01')).toISOString(),trigger:'manual'}));
  f.jobs.tick(at('03:00'));await f.settled();assert.equal(f.calls(),1);
  const tomorrow=new Date(at('10:00')+86400_000);f.jobs.tick(tomorrow.getTime());await f.settled();assert.equal(f.calls(),2);
 }finally{await f.close();}
});

test('legacy Reader without registry settings never runs before the night hour or repeats on wake',async()=>{
 const f=await fixture(false);try{f.jobs.tick(at('00:00'));await f.settled();assert.equal(f.calls(),0);f.jobs.tick(at('15:00'));await f.settled();assert.equal(f.calls(),1);await f.restart();f.jobs.tick(at('16:00'));await f.settled();assert.equal(f.calls(),1);}finally{await f.close();}
});

test('exclusions are not failures; real unreadable conversations retain their counted reasons',()=>{
 const issue={sourceId:'a'.repeat(64),provider:'claude' as const,sessionId:null,status:'unclassified' as const,reason:'interactive_human_missing'};
 const held={...empty(),status:'partial' as const,sourceIssues:[issue],deferredBatches:5,deferredCauses:[{code:'READER_SOURCE_UNVERIFIED',count:5}],excluded:{agora:2,managed_role:3,private:4}};
 const r=receipt({status:'partial',exported:held});
 assert.equal(readerExportProblems(held),false);assert.equal(readerReceiptStatus(r),'complete');assert.equal(readerProblemReason(r),null);
 const broken={...held,sourceErrors:2,sourceIssues:[{...issue,status:'error' as const,reason:'PermissionError'},{...issue,sourceId:'b'.repeat(64),status:'error' as const,reason:'json_error'}]};
 assert.equal(readerReceiptStatus({...r,exported:broken}),'partial');assert.equal(readerProblemReason({...r,exported:broken}),'2 unreadable conversations (1: PermissionError; 1: json_error).');
 assert.equal(readerExportProblems({...held,deferredBatches:6}),true,'an unexplained deferred batch stays a real gap');
 assert.equal(readerExportProblems({...held,sourceIssuesOmitted:1}),true,'omitted source issues cannot prove complete coverage');
 assert.equal(readerProblemReason(receipt({exported:{...held,sourceIssuesOmitted:1}})),'1 source with no recorded classification.');
 assert.equal(readerReceiptStatus({...r,exported:{...held,status:'partial',sourceIssues:[],deferredBatches:0}}),'partial','an unexplained historical partial stays partial');
 assert.equal(readerProblemReason(receipt({status:'interrupted'})),'Stopped by a restart.');
});

test('17 Nov: a Codex conversation whose rollout file is gone is skipped, not an unreadable conversation',()=>{
 const codex={sourceId:'c'.repeat(64),provider:'codex' as const,sessionId:null,status:'error' as const,reason:'selected_rollout_unavailable'};
 // The live receipt: 1165 missing Codex rollouts and 7 real problems, counted beyond the 200 listed sources.
 const live={...empty(),status:'partial' as const,sourceErrors:1172,sourceIssues:Array.from({length:200},()=>codex),sourceIssuesOmitted:972,
  sourceIssueCounts:[{status:'error' as const,reason:'selected_rollout_unavailable',count:1165},{status:'error' as const,reason:'work_origin_unverified',count:7}]};
 assert.equal(readerProblemReason(receipt({exported:live})),'7 unreadable conversations (7: work_origin_unverified).');
 // Only missing rollouts: the pass is complete, and the count is kept as skipped.
 const gone={...live,sourceErrors:1165,sourceIssuesOmitted:965,sourceIssueCounts:[{status:'error' as const,reason:'selected_rollout_unavailable',count:1165}]};
 const normalized=readerExportSummary(JSON.stringify(gone),0);
 assert.equal(normalized.status,'complete');assert.equal(readerExportProblems(normalized),false);
 assert.equal(readerProblemReason(receipt({exported:normalized})),null);assert.equal(readerReceiptStatus(receipt({status:'partial',exported:normalized})),'complete');
 assert.equal(readerExportHeld(normalized).skippedSources,1165);
 // Without full counts, the listed sources decide the same way.
 const listed={...empty(),status:'partial' as const,sourceErrors:2,sourceIssues:[codex,{...codex,sourceId:'d'.repeat(64)}]};
 assert.equal(readerExportProblems(listed),false);assert.equal(readerProblemReason(receipt({exported:listed})),null);
});

test('Calendar does not invent occurrences before existence; missing expected records and future schedules stay distinct',()=>{
 const schedules=[{id:'night-block',title:'Tutor night block',rules:['FREQ=DAILY;BYHOUR=23;BYMINUTE=0'],timezone:'UTC',activeSince:'2026-11-07T12:00:00Z'}];
 const rows=projectRoutines(schedules,[],{from:'2026-11-01T00:00:00Z',to:'2026-11-10T00:00:00Z'},new Date('2026-11-08T12:00:00Z'));
 assert.equal(rows.length,3);assert.equal(rows[0].start,'2026-11-07T23:00:00.000Z');assert.deepEqual(rows.map(r=>r.routine?.outcome),['unknown','scheduled','scheduled']);
 assert.equal(calendarOutcome('interrupted'),'stopped');
 const groups=routineDayGroups(rows,'UTC');assert.equal(groups.length,3);assert.equal(recordedRoutineEvents(rows).length,0);
});

test('a delivered manager handoff is not evidence of a repair running',()=>{
 const w={status:'failed' as const,reason:'A run failed.',repair:{state:'with-manager' as const,delivery:'delivered' as const,text:'Manager received the handoff.',cardId:null},runs:[{at:null,result:'failed' as const,document:false}]};
 assert.equal(shownStatus(w).label,'Awaiting repair');assert.equal(shownStatus(w).reason,'No repair is running.');
 assert.equal(shownStatus({...w,runs:[{at:null,result:'partial',document:false}]}).label,'Partial');
 assert.equal(shownStatus({...w,repair:{...w.repair,worker:{state:'started'} as never}}).label,'Awaiting repair');
 assert.equal(shownStatus({...w,repair:{...w.repair,active:true,worker:{state:'started'} as never}}).label,'Repairing');
});

test('more than 200 expected holds do not become an unreadable-source failure',()=>{
 const issue={sourceId:'a'.repeat(64),provider:'claude' as const,sessionId:null,status:'unclassified' as const,reason:'interactive_human_missing'};
 const summary={...empty(),status:'partial' as const,sourceIssues:Array.from({length:200},()=>issue),sourceIssuesOmitted:145,sourceIssueCounts:[{status:'unclassified' as const,reason:'interactive_human_missing',count:345}]};
 const normalized=readerExportSummary(JSON.stringify(summary),0);
 assert.equal(normalized.status,'complete');assert.equal(readerExportProblems(normalized),false);assert.equal(readerProblemReason(receipt({exported:normalized})),null);
 const gaps={...summary,sourceErrors:3,sourceIssuesOmitted:148,sourceIssueCounts:[...summary.sourceIssueCounts,{status:'error' as const,reason:'PermissionError',count:3}]};
 assert.equal(readerExportProblems(gaps),true);assert.equal(readerProblemReason(receipt({exported:gaps})),'3 unreadable conversations (3: PermissionError).');
});

test('a manual pass that finishes after the scheduled time answers the missed slot',async()=>{
 const f=await fixture();try{f.seed(receipt({trigger:'manual',startedAt:new Date(at('02:55')).toISOString(),finishedAt:new Date(at('03:05')).toISOString()}));f.jobs.tick(at('10:00'));await f.settled();assert.equal(f.calls(),0);}finally{await f.close();}
});
