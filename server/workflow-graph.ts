import { boardTimezone } from '../shared/board-settings';
import { execFile } from 'node:child_process';
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { GRAPH_PRIVATE, PRIVATE_ROUTINE_LIST_MISSING, privateRoutineListMissing, safeWorkflowText } from './workflow-safe';
import { workBriefJobOutcome } from './work-brief-health';
import { launchDailySchedule } from './personal-today';
import { awakeWindow, type SleepReader } from './workflow-sleep';
import { ClaudeTaskReader, TASK_ID, claudeTaskJob, outputsFreshness, type ClaudeTaskEvidence, type ClaudeTaskRecords } from './workflow-claude-tasks';
import { routinePagePath, type RoutineId, type RoutineSummary } from '../shared/workflow-details';
import type { WorkflowSettings } from '../shared/workflow-settings';
import {
  BLOCKED_STATUSES, STATUS_RANK, type DiscoveredJob, type Expectation, type GraphEdge, type GraphStatus, type GraphStep,
  type BoardExpectation, type DataDefinition, type GraphRun, type WorkflowPlace, type GraphStore, type GraphWorkflow, type JobSource, type RegistryWorkflow, type WorkflowGraph, type WorkflowLink,
} from '../shared/workflow-graph';

/** This page's private rule: the local per-view rules of server/workflow-safe.ts (`graphShown`, `graphHidden`). */
export const isPrivateJob = (...texts:(string|null|undefined)[]) => texts.some(t => !!t && GRAPH_PRIVATE.test(t));

/** Same guards as readWorkflowFile (inside root, no symlink escape, bounded), with this page's private rule. */
async function readBounded(path:string,root:string,options:{tail?:boolean;limit?:number}={}){
  const limit=options.limit??256000;
  try{
    const [canonicalRoot,canonical]=await Promise.all([realpath(root),realpath(path)]),rel=relative(canonicalRoot,canonical);
    if(rel.startsWith('..')||isAbsolute(rel)||isPrivateJob(canonical))return null;
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const st=await handle.stat();if(!st.isFile()||(!options.tail&&st.size>limit))return null;
      const buf=Buffer.alloc(Math.min(st.size,limit)),start=options.tail?Math.max(0,st.size-limit):0;
      const {bytesRead}=await handle.read(buf,0,buf.length,start);
      let text=buf.toString('utf8',0,bytesRead);if(start>0)text=text.slice(text.indexOf('\n')+1);
      return {text,truncated:st.size>limit};
    }finally{await handle.close();}
  }catch{return null;}
}

/**
 * Board routines whose native job lives in Codex, launchd or a Claude scheduled task: one job, several identities.
 * Since 15 Nov a Claude scheduled task starts the four routines Codex used to start (#352).
 */
const BOARD_ALIASES:Record<string,string[]>={
  'morning-brief':['codex:morning-intelligence-daily-edition','claude-task:morning-intelligence-daily-edition'],
  'work-recall':['codex:morning-work-recall','claude-task:morning-work-recall'],
  'evening-course':['codex:master-board-cours-du-soir','claude-task:master-board-cours-du-soir'],
  'teaching-review':['codex:learning-revue-p-dagogique','claude-task:learning-revue-pedagogique'],
  'memory-consolidation':['launchd:com.owner.memory-consolidate'],watch:['launchd:com.owner.veille'],
};
const BOARD_NAMES:Record<string,string>={'morning-brief':'Morning brief','work-recall':'Work recall','evening-course':'Evening course',
  'teaching-review':'Teaching review','memory-consolidation':'Memory consolidator',watch:'Tech watch',reader:'Reader',coach:'Coach',tutor:'Tutor','feedback-review':'Feedback review'};
/**
 * #435 fail-safe: the built-in public list. While the owner's private routine list is missing, a discovered job or a
 * registry workflow is shown only when it is one of the Board's own routines or one of their native identities.
 */
const PUBLIC_ROUTINES=new Set([...Object.keys(BOARD_NAMES),...Object.values(BOARD_ALIASES).flat()]);
const withheld=(source:JobSource,...ids:string[])=>privateRoutineListMissing()&&!ids.some(id=>PUBLIC_ROUTINES.has(source+':'+id));
const withheldWorkflow=(id:string)=>privateRoutineListMissing()&&!PUBLIC_ROUTINES.has(id);
/** Vendor agents in ~/Library/LaunchAgents are not the owner's workflows. */
const VENDOR_LAUNCHD=/^(?:org\.zephrax\.|com\.quoklax\.)/;

/** Error codes the Board already records, in plain words. */
const CAUSES:Record<string,string>={
  MEMORY_PUBLICATION_PENDING:'The notes were consolidated but not published to the remote repository.',
  MEMORY_PREPARATION_ABORTED:'The consolidator stopped before it read anything.',
  WORK_JOB_FAILED:'The work recall job stopped with an error.',WORK_MODEL_FAILED:'The model failed while writing the recall.',
  WORK_MODEL_TIMEOUT:'The model took too long to write the recall.',NEWS_JOB_FAILED:'The morning brief job stopped with an error.',
  EDITOR_MISSING:'The Skills editor was off: nothing was sent, and the feedback waits for the next evening.',
  FEEDBACK_REVIEW_NOT_WRITTEN:'The Skills editor did not write the evening review; its feedback goes again the next evening.',
  EDITOR_RUN_FAILED:'The Skills editor\'s run failed; its feedback goes again the next evening.',
  READER_SOURCE_ERRORS:'Some conversations could not be read.',READER_DEFERRED_BATCHES:'Some conversation batches were left for the next pass.',
};
export function plainCause(code:string|null|undefined):string|null{
  if(!code)return null;const c=code.trim();if(CAUSES[c])return CAUSES[c];
  const exit=c.match(/^(?:CLAUDE|VEILLE)_EXIT_(\d+)$/);if(exit)return `The program exited with code ${exit[1]}.`;
  if(/^[A-Z0-9_]+$/.test(c))return `Recorded error: ${c.toLowerCase().replace(/_/g,' ')}.`;
  return safeWorkflowText(c,240).markdown;
}

const DAYS:Record<string,string>={MO:'Mon',TU:'Tue',WE:'Wed',TH:'Thu',FR:'Fri',SA:'Sat',SU:'Sun'};
const pad=(n:number|string)=>String(n).padStart(2,'0');
/** RRULE in plain English; null when the rule is not one we read. */
export function ruleText(rule:string|null|undefined):string|null{
  if(!rule)return null;
  const f:Record<string,string>=Object.fromEntries(rule.replace(/^RRULE:/,'').split(';').map(p=>p.split('=') as [string,string]));
  const every=Number(f.INTERVAL??1),days=f.BYDAY?.split(',').map(d=>DAYS[d]??d),hours=f.BYHOUR?.split(',')??[],minute=f.BYMINUTE?.split(',')[0]??'0';
  const at=hours.length?' at '+hours.map(h=>pad(h)+':'+pad(minute)).join(', '):'';
  let text:string;
  switch(f.FREQ){
    case 'MINUTELY':text=every===1?'Every minute':`Every ${every} minutes`;break;
    case 'HOURLY':text=every===1?'Every hour':`Every ${every} hours`;break;
    case 'DAILY':text=(every===1?'Every day':`Every ${every} days`)+at;break;
    case 'WEEKLY':text=(days?.length===7?'Every day':days?'Every '+days.join(', '):'Every week')+at;break;
    default:return 'Custom schedule';
  }
  if(f.UNTIL)text+=' (ends '+f.UNTIL.slice(0,4)+'-'+f.UNTIL.slice(4,6)+'-'+f.UNTIL.slice(6,8)+')';
  return text;
}
export function settingsScheduleText(s:WorkflowSettings['schedule']):string{
  if(s.kind==='manual')return 'On demand, and on Board events';
  if(s.kind==='interval')return (s.minutes%60===0?`Every ${s.minutes/60} hours`:`Every ${s.minutes} minutes`)+(s.onWake?', catch-up on wake':'');
  return 'Every day at '+s.times.join(', ')+(s.onWake?', catch-up on wake':'');
}

export interface GraphDeps {
  home:string;registryDir:string;registryOptional?:boolean;
  /** The nine Board routines (null in tests that only look at native tools). */
  routines?:()=>Promise<RoutineSummary[]>;
  settings?:(id:'reader'|'coach'|'tutor')=>WorkflowSettings|null;
  /** Personal agents (mode and queue), so an agent in manual mode never reads as ok. */
  agents?:()=>AgentState[];
  /** Results the Board stores itself, for `boardExpects`. */
  outputs?:()=>Promise<BoardOutputs>;
  launchctl?:()=>Promise<string>;
  git?:(repo:string,args:string[])=>Promise<string>;
  /** Cached system sleep evidence; absent or unavailable keeps wall-clock checks. */
  sleepPeriods?:SleepReader;
  /** Claude's own task registry and run records; by default read under `home`. */
  claudeTasks?:Pick<ClaudeTaskReader,'records'>;
  now?:()=>Date;cacheMs?:number;
}
export interface AgentState {role:string;mode:string;enabled:boolean;pendingCount:number;events?:{type:string;state:string}[]}
export interface BoardOutputs {
  /** Today's date in the Board's time zone (YYYY-MM-DD). */
  today:string;
  newsEdition:{date:string;status:string}|null;
  newsWeekly:{createdAt:string}|null;
  workRecall:{date:string;status:string;topics:number;error:string|null;warnings?:string[]}|null;
}
/** A Board run outcome in plain terms. */
export function runResult(outcome:string):GraphRun['result']{
  return outcome==='complete'?'ok':outcome==='interrupted'?'waiting':outcome==='failed'?'failed':outcome==='partial'?'partial':outcome==='running'?'running':outcome==='retrying'?'waiting':'unrecorded';
}
const run=(cmd:string,args:string[])=>new Promise<string>((ok,fail)=>execFile(cmd,args,{timeout:3000,maxBuffer:4_000_000},(e,out)=>e?fail(e):ok(out)));

/** `excluded`: every identity (`kind:id`) discovery hid as private, whatever its text; the registry may not bring it back. */
interface Discovery {jobs:DiscoveredJob[];hidden:number;services:number;notes:string[];excluded:Set<string>;
  /** What a `claude-task` source's `withinHours` check reads, by task id. */
  claudeTasks:Map<string,ClaudeTaskEvidence>}

/** Board routines: identity, state and last run, read from the existing adapters (no prompts). */
async function boardJobs(deps:GraphDeps):Promise<DiscoveredJob[]>{
  if(!deps.routines)return [];
  const routines=await deps.routines();
  return routines.map(r=>{
    let status:DiscoveredJob['status']='unknown',reason:string|null=null;const last=r.lastRun;
    if(r.state==='disabled'||r.enabled===false){status='paused';reason='Turned off in the Board.';}
    else if(r.state==='held'&&r.hold){status='waiting';reason=`${r.hold.owner==='desktop'?'Claude Desktop':r.hold.owner==='terminal'?'A terminal':'Another app'} holds this conversation. ${r.hold.queuedCount} events wait; the oldest arrived at ${r.hold.oldestQueuedAt}.`;}
    // 3 Nov: the Tutor showed "retry after an error" for 19 h while Claude Desktop held its conversation; the retry waits for that.
    else if(r.waitsForClaude&&(r.state==='retrying'||r.state==='idle')){status='waiting';reason=`Claude Desktop holds this conversation since ${r.waitsForClaude.since.slice(0,16).replace('T',' ')} UTC, so ${r.waitsForClaude.count} event${r.waitsForClaude.count===1?'':'s'} wait${r.waitsForClaude.count===1?'s':''}${r.state==='retrying'?', with a retry after an error':''}. They run when that chat closes or Owner writes there.`;}
    else if(r.state==='retrying'){status='waiting';reason='Waiting to retry after an error.';}
    // 2-3 Nov: the Coach sat "uncertain" for 17 h and Workflows only said the journal was late.
    else if(r.state==='uncertain'){status='failed';reason='A turn failed and every later turn waits until it is checked ('+(plainCause(last?.cause)??'no cause recorded')+').';}
    else if(last?.outcome==='failed'){status='failed';reason=plainCause(last.cause)??'The last run failed.';}
    else if(last?.outcome==='partial'){status='failed';reason='The last run finished only in part. '+(plainCause(last.cause)??'');}
    else if(r.state==='running'){status='ok';reason='Running now.';}
    else if(last?.outcome==='running'){status='unknown';reason='The last run has no recorded finish; no current run is confirmed.';}
    else if(last?.outcome==='complete'){status='ok';}
    else if(last?.outcome==='interrupted'){status='waiting';reason='Stopped by a restart.';}
    else reason=last?'The last run has no recorded outcome.':'No run observed yet.';
    const agent=deps.agents?.().find(a=>a.role===r.id);
    if(agent&&agent.mode==='manual'&&status!=='paused'){
      const batches=agent.events?.filter(e=>e.type==='reader-observations'&&e.state==='queued').length??0,other=Math.max(0,agent.pendingCount-batches);
      status='waiting';
      reason=agent.pendingCount?`Manual mode: ${[batches?`${batches} Reader batch${batches>1?'es':''}`:'',other?`${other} other event${other>1?'s':''}`:''].filter(Boolean).join(' and ')} waiting until Owner runs it.`
        :'Manual mode: it runs only when Owner starts it.';
    }
    const settings=['reader','coach','tutor'].includes(r.id)?deps.settings?.(r.id as 'reader'|'coach'|'tutor'):null;
    return {source:'board',nativeId:r.id,name:BOARD_NAMES[r.id]??r.title,schedule:settings?settingsScheduleText(settings.schedule):null,
      model:r.execution.find(e=>e.model)?.model??null,status,lastRunAt:last?.finishedAt??last?.startedAt??null,plainReason:reason?.trim()||null,
      aliases:BOARD_ALIASES[r.id]??[],routineHref:routinePagePath(r.id as RoutineId),
      runs:r.recentRuns?r.recentRuns.slice(0,7).map(x=>({at:x.at,id:x.id,startedAt:x.startedAt,result:x.outcome==='running'&&r.state!=='running'?'unrecorded':runResult(x.outcome),document:x.document})):last?[{id:last.id,startedAt:last.startedAt,at:last.finishedAt??last.startedAt,result:last.outcome==='running'&&r.state!=='running'?'unrecorded':runResult(last.outcome),document:last.output!==null}]:[]};
  });
}

/** Codex automations: id, name, schedule, status and model from automation.toml. The prompt is parsed but never kept. */
async function codexJobs(deps:GraphDeps,count:{hidden:number;excluded:Set<string>}):Promise<DiscoveredJob[]>{
  const root=join(deps.home,'.codex','automations');let names:string[]=[];
  try{names=(await readdir(root,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name);}catch{return [];}
  const jobs:DiscoveredJob[]=[];
  for(const dir of names.sort()){
    if(isPrivateJob(dir)){count.hidden++;count.excluded.add('codex:'+dir);continue;}
    const file=await readBounded(join(root,dir,'automation.toml'),root);if(!file)continue;
    let config:Record<string,unknown>;try{config=parse(file.text) as Record<string,unknown>;}catch{
      jobs.push({source:'codex',nativeId:dir,name:dir,schedule:null,model:null,status:'unknown',lastRunAt:null,plainReason:'Its definition file cannot be read.',aliases:[],routineHref:null});continue;}
    const id=typeof config.id==='string'?config.id:dir,name=typeof config.name==='string'?config.name:id;
    if(isPrivateJob(id,name)||withheld('codex',dir,id)){count.hidden++;count.excluded.add('codex:'+dir).add('codex:'+id);continue;}
    let lastRunAt:string|null=null;try{lastRunAt=(await stat(join(root,dir,'memory.md'))).mtime.toISOString();}catch{/* never ran */}
    const st=config.status,heartbeat=config.kind==='heartbeat',schedule=ruleText(typeof config.rrule==='string'?config.rrule:null);
    const status:DiscoveredJob['status']=st==='PAUSED'?'paused':'unknown';
    const reason=st==='PAUSED'?'Paused in Codex.':st==='ACTIVE'?(lastRunAt?'Active in Codex. Its run notes are free text, so the outcome of the last run is not read.':'Active in Codex. No run note yet.'):'Codex status not recognised.';
    jobs.push({source:'codex',nativeId:id,name:safeWorkflowText(name,120).markdown,schedule:schedule?(heartbeat?'Heartbeat, ':'')+schedule:null,
      model:typeof config.model==='string'?config.model:null,status,lastRunAt,plainReason:reason,aliases:[],routineHref:null});
  }
  return jobs;
}

const plistString=(xml:string,key:string)=>xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1]?.replace(/&amp;/g,'&')??null;
/** launchd agents: label, schedule, load state and last exit. Program arguments are never read out. */
async function launchdJobs(deps:GraphDeps,count:{hidden:number;services:number;excluded:Set<string>},referenced:Set<string>):Promise<DiscoveredJob[]>{
  const root=join(deps.home,'Library','LaunchAgents');let files:string[]=[];
  try{files=(await readdir(root)).filter(f=>f.endsWith('.plist')).sort();}catch{return [];}
  let listing='';try{listing=await (deps.launchctl??(()=>run('launchctl',['list'])))();}catch{/* status stays unknown */}
  const loaded=new Map<string,{pid:string;code:number}>();
  for(const line of listing.split('\n')){const m=line.match(/^(\S+)\s+(-?\d+)\s+(\S+)$/);if(m)loaded.set(m[3],{pid:m[1],code:Number(m[2])});}
  const jobs:DiscoveredJob[]=[];
  for(const f of files){
    const fallback=f.slice(0,-6);if(VENDOR_LAUNCHD.test(fallback))continue;
    if(isPrivateJob(fallback)){count.hidden++;count.excluded.add('launchd:'+fallback);continue;}
    const file=await readBounded(join(root,f),root,{limit:200_000});if(!file)continue;
    const xml=file.text,label=plistString(xml,'Label')??fallback;
    if(VENDOR_LAUNCHD.test(label))continue;if(isPrivateJob(label)||withheld('launchd',label,fallback)){count.hidden++;count.excluded.add('launchd:'+label).add('launchd:'+fallback);continue;}
    const interval=xml.match(/<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/)?.[1],daily=launchDailySchedule(xml);
    const calendar=/<key>StartCalendarInterval<\/key>/.test(xml),watch=/<key>WatchPaths<\/key>/.test(xml);
    if(!interval&&!calendar&&!watch&&!referenced.has('launchd:'+label)){count.services++;continue;}
    const schedule=interval?(+interval%3600===0?`Every ${+interval/3600===1?'hour':+interval/3600+' hours'}`:+interval%60===0?`Every ${+interval/60} minutes`:`Every ${interval} seconds`)
      :daily.length?'Every day at '+daily.join(', '):calendar?'Calendar schedule':watch?'When watched files change':'Always running';
    let lastRunAt:string|null=null,logPath:string|null=null;
    for(const key of ['StandardErrorPath','StandardOutPath']){const p=plistString(xml,key);if(!p||isPrivateJob(p))continue;
      try{const s=await stat(p);if(!lastRunAt||s.mtime.toISOString()>lastRunAt){lastRunAt=s.mtime.toISOString();logPath=p;}}catch{/* no log yet */}}
    const state=loaded.get(label);let status:DiscoveredJob['status']='unknown',reason:string|null=null,running=false;
    if(/<key>Disabled<\/key>\s*<true/.test(xml)){status='paused';reason='Disabled in its launchd file.';}
    else if(!listing){reason='launchd status could not be read.';}
    else if(!state){status='paused';reason='Not loaded in launchd, so it does not run.';}
    else if(state.pid!=='-'){status='ok';reason='Running now.';running=true;}
    else if(state.code!==0){status='failed';reason=`The last run exited with code ${state.code}.`;
      if(logPath){const tail=await readBounded(logPath,deps.home,{tail:true,limit:4000});
        const line=tail?.text.split('\n').map(l=>l.trim()).filter(Boolean).at(-1);
        if(line&&!isPrivateJob(line))reason+=' Last log line: '+safeWorkflowText(line,160).markdown;}}
    else status='ok';
    // A PID means a run is in progress: its square says "Running now", never a result. The last exit code
    // belongs to the previous run, whose end time launchd does not report, so it gets no square of its own.
    jobs.push({source:'launchd',nativeId:label,name:label,schedule,model:null,status,lastRunAt,plainReason:reason,aliases:[],routineHref:null,
      ...(running?{runs:[{at:null,result:'running' as const,document:false}]}:{})});
  }
  return jobs;
}

/** Session rows are cached per file, so one reader lives as long as the process for each home. */
const claudeReaders=new Map<string,ClaudeTaskReader>();
const claudeReader=(deps:GraphDeps)=>deps.claudeTasks??claudeReaders.get(deps.home)??claudeReaders.set(deps.home,new ClaudeTaskReader(deps.home)).get(deps.home)!;
/** Claude scheduled tasks (#352): each folder with a SKILL.md is a task. Its prompt is never read. */
async function claudeJobs(deps:GraphDeps,count:{hidden:number;excluded:Set<string>},notes:string[],now:Date):Promise<{jobs:DiscoveredJob[];evidence:Map<string,ClaudeTaskEvidence>}>{
  const root=join(deps.home,'.claude','scheduled-tasks'),evidence=new Map<string,ClaudeTaskEvidence>(),jobs:DiscoveredJob[]=[];
  let names:string[]=[];
  try{names=(await readdir(root,{withFileTypes:true})).filter(e=>e.isDirectory()&&TASK_ID.test(e.name)).map(e=>e.name).sort().slice(0,200);}catch{return {jobs,evidence};}
  const defined:string[]=[];
  for(const id of names){
    if(isPrivateJob(id)||withheld('claude-task',id)){count.hidden++;count.excluded.add('claude-task:'+id);continue;}
    try{if((await lstat(join(root,id,'SKILL.md'))).isFile())defined.push(id);}catch{/* not a task folder */}
  }
  if(!defined.length)return {jobs,evidence};
  let records:ClaudeTaskRecords;
  try{records=await claudeReader(deps).records();}catch{records={registry:null,runs:new Map(),complete:false};}
  if(!records.complete)notes.push('Some Claude session records could not be read.');
  for(const id of defined){
    if(isPrivateJob(records.registry?.get(id)?.displayName)){count.hidden++;count.excluded.add('claude-task:'+id);continue;}
    const found=claudeTaskJob(id,records,await outputsFreshness(join(root,id)),now,isPrivateJob);
    jobs.push(found.job);evidence.set(id,found.evidence);
  }
  return {jobs,evidence};
}

const runTime=(r:GraphRun)=>{const t=Date.parse(r.startedAt??r.at??'');return Number.isFinite(t)?t:0;};
/**
 * A Claude task that starts a Board routine (#352). The Board's own record stands: the task fills in the status only
 * when the Board records no outcome, and its runs only when no Board run has a result. A paused task pauses the routine.
 */
function mergeClaudeTask(board:DiscoveredJob,native:DiscoveredJob):DiscoveredJob{
  const paused=board.status==='paused'||native.status==='paused',fills=board.status==='unknown'&&native.status!=='unknown';
  let runs=board.runs;
  if(native.runs?.length&&!board.runs?.some(r=>r.result!=='unrecorded')){
    // One square per day: an unrecorded Board document of a day with a task run is that run.
    const days=new Set(native.runs.map(r=>r.at?.slice(0,10)));
    runs=[...native.runs,...(board.runs??[]).filter(r=>!days.has(r.at?.slice(0,10)))].sort((a,b)=>runTime(b)-runTime(a)).slice(0,7);
  }
  return {...board,schedule:native.schedule??board.schedule,model:board.model??native.model,
    status:paused?'paused':fills?native.status:board.status,
    plainReason:paused?(board.status==='paused'?board.plainReason:native.plainReason):fills?native.plainReason:board.plainReason,
    lastRunAt:[board.lastRunAt,native.lastRunAt].filter(Boolean).sort().at(-1)??null,runs,
    places:['claude-task',...jobPlaces(board).filter(p=>p!=='claude-task')]};
}

/** Fold a native job into the Board routine that already represents it. */
export function merge(board:DiscoveredJob,native:DiscoveredJob):DiscoveredJob{
  if(native.source==='claude-task')return mergeClaudeTask(board,native);
  const paused=board.status==='paused'||native.status==='paused';
  // A native job with status unknown says nothing about its run: what the Board observed stands.
  const worse=native.status!=='unknown'&&STATUS_RANK[native.status]<STATUS_RANK[board.status]?native:board;
  return {...board,schedule:native.schedule??board.schedule,model:board.model??native.model,
    status:paused?'paused':worse.status,plainReason:paused?(board.status==='paused'?board.plainReason:native.plainReason):worse.plainReason??board.plainReason,
    lastRunAt:[board.lastRunAt,native.lastRunAt].filter(Boolean).sort().at(-1)??null,runs:board.runs?.length?board.runs:native.runs};
}

export async function discoverJobs(deps:GraphDeps,referenced=new Set<string>()):Promise<Discovery>{
  const count={hidden:0,services:0,excluded:new Set<string>()},notes:string[]=[];
  const [board,codex,launchd,claude]=await Promise.all([
    boardJobs(deps).catch(()=>{notes.push('Board routines could not be read.');return [];}),
    codexJobs(deps,count),launchdJobs(deps,count,referenced),claudeJobs(deps,count,notes,(deps.now??(()=>new Date()))())]);
  const byKey=new Map<string,DiscoveredJob>();for(const j of board)byKey.set('board:'+j.nativeId,j);
  for(const j of [...codex,...launchd,...claude.jobs]){
    const key=j.source+':'+j.nativeId,owner=board.find(b=>b.aliases.includes(key));
    if(owner)byKey.set('board:'+owner.nativeId,merge(byKey.get('board:'+owner.nativeId)!,j));else byKey.set(key,j);
  }
  return {jobs:[...byKey.values()],hidden:count.hidden,services:count.services,notes,excluded:count.excluded,claudeTasks:claude.evidence};
}

const RegistrySchema:z.ZodType<RegistryWorkflow>=z.object({
  id:z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),title:z.string().min(1).max(120),purpose:z.string().min(1).max(400),
  enabled:z.boolean().optional(),
  steps:z.array(z.object({id:z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),title:z.string().min(1).max(120),
    actor:z.string().regex(/^(model|script|agent):.+/),trigger:z.string().max(200),reads:z.array(z.string().min(1).max(120)),writes:z.array(z.string().min(1).max(120)),
    source:z.object({kind:z.enum(['board','codex','launchd','cloud','claude-task']),id:z.string().min(1),lastObservedAt:z.string().optional(),
      withinHours:z.number().positive().max(2160).optional()}).refine(s=>s.withinHours===undefined||s.kind==='claude-task',{message:'withinHours applies only to a claude-task source',path:['withinHours']}).nullable().optional(),
    status:z.literal('not built').nullable().optional(),does:z.string().max(300).optional(),
    expects:z.union([z.array(z.any()),z.any()]).optional(),boardExpects:z.union([z.array(z.any()),z.any()]).optional()}).passthrough()).min(1),
}).passthrough() as unknown as z.ZodType<RegistryWorkflow>;
const ExpectationSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('log-line'),path:z.string(),pattern:z.string().max(200),withinHours:z.number().positive(),label:z.string().optional()}),
  z.object({kind:z.literal('file-fresh'),path:z.string(),withinHours:z.number().positive(),label:z.string().optional()}),
  z.object({kind:z.literal('git-published'),repo:z.string(),branch:z.string().regex(/^[\w./-]+$/),label:z.string().optional()}),
]);
const BoardExpectationSchema=z.object({output:z.enum(['news-edition','news-weekly','work-recall']),
  due:z.string().regex(/^(?:(?:MO|TU|WE|TH|FR|SA|SU) )?(?:[01]\d|2[0-3]):[0-5]\d$/),graceMinutes:z.number().int().min(0).max(1440).optional(),
  label:z.string().max(120).optional()}).strict().superRefine((e,ctx)=>{if((e.output==='news-weekly')!==/^[A-Z]{2} /.test(e.due))ctx.addIssue({code:'custom',message:'a weekly result needs a day in due ("SU 18:00"), a daily one only a time'});});

const WEEKDAYS=['SU','MO','TU','WE','TH','FR','SA'];
const PARIS = () => new Intl.DateTimeFormat('en-GB',{timeZone:boardTimezone(),weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
/** Due instant for "HH:MM" (today's, Paris time) or "DD HH:MM" (the latest at or before `now`). */
export function lastSlot(due:string,now:Date):Date{
  const parts=Object.fromEntries(PARIS().formatToParts(now).map(p=>[p.type,p.value]));
  const nowMin=Number(parts.hour)*60+Number(parts.minute),nowDay=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday);
  const m=due.match(/^(?:([A-Z]{2}) )?(\d{2}):(\d{2})$/)!,slotMin=Number(m[2])*60+Number(m[3]);
  let days=m[1]?(nowDay-WEEKDAYS.indexOf(m[1])+7)%7:0;
  // Weekly: the latest slot at or before now. Daily: today's slot, even if it is still ahead (the result is dated today).
  if(m[1]&&days===0&&nowMin<slotMin)days=7;
  const back=days*1440+nowMin-slotMin;
  return new Date(Math.floor(now.getTime()/60_000)*60_000-back*60_000);
}
const parisTime=(d:Date)=>new Intl.DateTimeFormat('en-GB',{timeZone:boardTimezone(),hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);

export async function readRegistry(dir:string,optional=false):Promise<{workflows:RegistryWorkflow[];errors:string[]}>{
  const workflows:RegistryWorkflow[]=[],errors:string[]=[];let files:string[]=[];
  try{files=(await readdir(dir)).filter(f=>f.endsWith('.json')&&!f.startsWith('_')).sort();}catch(error){return {workflows,errors:optional&&(error as NodeJS.ErrnoException).code==='ENOENT'?[]:[`No registry folder at ${dir}.`]};}
  for(const f of files){
    try{const parsed=RegistrySchema.parse(JSON.parse(await readFile(join(dir,f),'utf8')));
      for(const s of parsed.steps){if(s.expects)for(const e of [s.expects].flat())ExpectationSchema.parse(e);
        if(s.boardExpects)for(const e of [s.boardExpects].flat())BoardExpectationSchema.parse(e);}
      if(workflows.some(w=>w.id===parsed.id))throw new Error('duplicate id '+parsed.id);
      workflows.push(parsed);
    }catch(e){errors.push(`${f}: ${e instanceof z.ZodError?e.issues.map(i=>i.path.join('.')+' '+i.message).join('; '):(e as Error).message}`);}
  }
  return {workflows,errors};
}

/** `_data.json` beside the registry: plain labels and definitions of data. Read like the workflow files (inside the folder, no symlink, bounded); private entries are dropped; a bad file gives none. */
export async function readDataDictionary(dir:string):Promise<Record<string,DataDefinition>>{
  const out:Record<string,DataDefinition>={};
  try{const file=await readBounded(join(dir,'_data.json'),dir,{limit:256_000});if(!file||file.truncated)return out;
    const raw=JSON.parse(file.text) as {data?:Record<string,unknown>};
    for(const [key,value] of Object.entries(raw.data??{})){
      const v=value as {label?:unknown;what?:unknown;example?:unknown;everyAgent?:unknown};
      if(typeof v?.label!=='string'||typeof v.what!=='string'||key.length>120)continue;
      const example=typeof v.example==='string'?v.example:null;
      if(isPrivateJob(key,v.label,v.what,example))continue;
      out[key]={label:safeWorkflowText(v.label,80).markdown,what:safeWorkflowText(v.what,300).markdown,example:example?safeWorkflowText(example,300).markdown:null,...(v.everyAgent===true?{everyAgent:true}:{})};
    }
  }catch{/* no dictionary: labels stay the raw names */}
  return out;
}
/** A job never seen by the Board: one run at its last activity, when one is known. */
export function nativeRuns(job:DiscoveredJob):GraphRun[]{
  if(job.runs)return job.runs;if(!job.lastRunAt)return [];
  // launchd reports the exit code of the last run; a Codex note is free text, so its result is not recorded.
  return [{at:job.lastRunAt,result:job.source==='launchd'&&job.status==='ok'?'ok':job.source==='launchd'&&job.status==='failed'?'failed':'unrecorded',document:false}];
}
/** Where a job runs: a Board routine folded with its native job runs where that job lives. */
function jobPlaces(job:DiscoveredJob):WorkflowPlace[]{
  if(job.places?.length)return job.places;
  const native=job.aliases.map(a=>a.split(':')[0]).filter((k):k is WorkflowPlace=>k==='codex'||k==='launchd');
  return native.length?native:[job.source];
}

/** Expected results are read only under HOME, never in a private path. */
function homePath(home:string,p:string):string|null{
  const full=resolve(p.startsWith('~/')?join(home,p.slice(2)):p),rel=relative(resolve(home),full);
  return rel.startsWith('..')||isAbsolute(rel)||isPrivateJob(full)?null:full;
}
function parseStamp(line:string):Date|null{
  const m=line.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:?\d{2})?/);if(!m)return null;
  const d=new Date(`${m[1]}T${m[2]}${m[3]??''}`);return Number.isFinite(d.getTime())?d:null;
}
const when=(d:Date)=>d.toISOString().slice(0,16).replace('T',' ')+' UTC';
const ago=(now:Date,d:Date)=>{const h=(now.getTime()-d.getTime())/3_600_000;return h<1?'less than an hour ago':h<48?`${Math.round(h)} h ago`:`${Math.round(h/24)} days ago`;};

type ExpectationCheck = GraphStep['checks'][number];
async function elapsedAwake(deps:GraphDeps,at:Date,now:Date){
  let periods=null;
  try{periods=await deps.sleepPeriods?.()??null;}catch{/* Keep the wall-clock fallback. */}
  return awakeWindow(at.getTime(),now.getTime(),periods);
}
const slept=(ms:number)=>ms<3_600_000?`${Math.round(ms/60_000)} min`:`${Math.round(ms/360_000)/10} h`;

async function freshness(deps:GraphDeps,now:Date,at:Date,hours:number,label:string,success:string,previous:string,tail=''):Promise<ExpectationCheck>{
  const limit=hours*3_600_000;
  if(now.getTime()-at.getTime()<=limit)return {label,met:true,detail:success};
  const elapsed=await elapsedAwake(deps,at,now);
  const detail=`Expected within ${hours} awake hours; ${previous} ${ago(now,at)} (${when(at)})`
    +(elapsed.sleepMs?` (the Mac slept ${slept(elapsed.sleepMs)} of it).`:'.')+tail;
  if(elapsed.sleepMs>0&&elapsed.awakeMs<=limit)return {label,met:null,waiting:true,detail:'Waiting: the Mac was asleep. '+detail};
  return {label,met:false,detail};
}

/**
 * `withinHours` on a `claude-task` source: a successful run within that many awake hours. Claude's run records decide;
 * when they cannot be read at all, the newest file in the task's `outputs/` folder is the evidence.
 */
export async function claudeTaskCheck(deps:GraphDeps,e:ClaudeTaskEvidence|undefined,hours:number,now:Date):Promise<ExpectationCheck>{
  const label=`Successful run in the last ${hours} h`;
  if(!e)return {label,met:false,detail:'The Claude scheduled task was not found.'};
  if(e.records){
    if(!e.okAt)return {label,met:false,detail:'No successful run is recorded.'};
    const at=new Date(e.okAt);return freshness(deps,now,at,hours,label,`Last successful run ${ago(now,at)}.`,'last successful run');
  }
  if(!e.outputsAt)return {label,met:false,detail:"Claude's run records cannot be read, and the task has no outputs."};
  const at=new Date(e.outputsAt);
  return freshness(deps,now,at,hours,label,`Outputs updated ${ago(now,at)}; Claude's run records cannot be read.`,'last output');
}

export async function checkExpectation(deps:GraphDeps,e:Expectation,now:Date,memoryNoChange=false):Promise<ExpectationCheck>{
  if(e.kind==='git-published'){
    const label=e.label??`Published to origin/${e.branch}`,repo=homePath(deps.home,e.repo);if(!repo)return {label,met:null,detail:'Repository path not allowed.'};
    try{const git=deps.git??((r,a)=>run('git',['-C',r,...a]));
      const ahead=Number((await git(repo,['rev-list','--count',`refs/remotes/origin/${e.branch}..refs/heads/${e.branch}`])).trim());
      return ahead===0?{label,met:true,detail:'Local and remote branches match.'}:{label,met:false,detail:`${ahead} local commit${ahead>1?'s are':' is'} not published to origin/${e.branch}.`};
    }catch(error){const raw=error instanceof Error?((error as {stderr?:string}).stderr||error.message):String(error);
      return {label,met:null,detail:'Could not compare local and remote: '+safeWorkflowText(raw.trim().split('\n').at(-1)??'unknown error',200).markdown};}
  }
  const path=homePath(deps.home,e.path),label=e.label??(e.kind==='log-line'?`“${e.pattern}” in the log`:'Output file is fresh');
  if(!path)return {label,met:null,detail:'Path not allowed.'};
  if(e.kind==='file-fresh'){
    try{const s=await stat(path);let latest=s.mtime;
      // A folder counts by its newest entry: its own time changes on delete or rename too.
      if(s.isDirectory()){let newest:Date|null=null;for(const entry of await readdir(path)){if(entry.startsWith('.'))continue;try{const m=(await stat(join(path,entry))).mtime;if(!newest||m>newest)newest=m;}catch{/* gone */}}if(newest)latest=newest;}
      return freshness(deps,now,latest,e.withinHours,label,`Updated ${ago(now,latest)}.`,'last update');
    }catch{return {label,met:false,detail:'The expected output does not exist.'};}
  }
  const file=await readBounded(path,deps.home,{tail:true,limit:8_000_000});if(!file)return {label,met:false,detail:'The log does not exist.'};
  let pattern:RegExp;try{pattern=new RegExp(e.pattern);}catch{return {label,met:null,detail:'Invalid pattern.'};}
  const lines=file.text.split('\n').map(l=>l.trim()).filter(Boolean);
  const latest=[...lines].reverse().find(l=>parseStamp(l));
  // The memory job completes without publishing when it has no new notes. Accept only its latest exact receipt.
  // Its separate git-published check still rejects pending commits; other jobs keep their declared log rule.
  const noChange=memoryNoChange&&pattern.test('published')&&!!latest&&/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})? no change$/.test(latest);
  const hit=noChange?latest:[...lines].reverse().find(l=>pattern.test(l)),at=hit?parseStamp(hit):null;
  const tail=latest&&latest!==hit&&!isPrivateJob(latest)?' Latest entry: '+safeWorkflowText(latest,140).markdown:'';
  if(!hit)return {label,met:false,detail:`“${e.pattern}” does not appear in the ${file.truncated?'last 8 MB of the ':''}log.${tail}`};
  if(!at)return {label,met:null,detail:'The matching line has no time.'};
  return freshness(deps,now,at,e.withinHours,label,noChange?`Successful run ${ago(now,at)}; no change to publish.`:`Last seen ${ago(now,at)}.`,'last seen',tail);
}

/**
 * Results the Board stores itself: read through its own stores, never from files.
 * A result counts only after its due time plus grace (Astra, 29/10): before that the check is `scheduled`, never missing.
 */
/** `read` is called only once the result is due, so a failing store is never read (or left unhandled) before. */
/** How early a weekly review may be saved and still count for its slot. */
export const WEEKLY_EARLY_MS=2*3_600_000;
export async function checkBoardExpectation(deps:GraphDeps,e:BoardExpectation,now:Date,read?:()=>Promise<BoardOutputs>):Promise<ExpectationCheck>{
  const label=e.label??(e.output==='news-edition'?"Today's edition complete":e.output==='news-weekly'?'Weekly review saved':"Today's work recall written");
  const grace=(e.graceMinutes??90)*60_000,slot=lastSlot(e.due,now),dueTime=e.due.replace(/^([A-Z]{2}) /,(_,d:string)=>({MO:'Mon',TU:'Tue',WE:'Wed',TH:'Thu',FR:'Fri',SA:'Sat',SU:'Sun'} as Record<string,string>)[d]+' ');
  const wallPassed=now.getTime()>=slot.getTime()+grace;
  const elapsed=wallPassed?await elapsedAwake(deps,slot,now):null;
  const passed=wallPassed&&elapsed!.awakeMs>=grace;
  const waiting:ExpectationCheck={label,met:null,waiting:true,detail:`Waiting: the Mac was asleep. Due ${dueTime} Paris time, with ${Math.round(grace/60_000)} awake min grace (the Mac slept ${slept(elapsed?.sleepMs??0)} of it).`};
  if(e.output!=='news-weekly'&&!wallPassed)return {label,met:null,scheduled:true,detail:`Due ${dueTime} Paris time, with ${Math.round(grace/60_000)} min grace; not due yet.`};
  const get=read??deps.outputs;
  if(!get)return {label,met:null,detail:'The Board results could not be read.'};
  let out:BoardOutputs;
  try{out=await get();}catch(error){
    const cause=error instanceof Error?error.message:String(error);
    return {label,met:null,detail:'The Board results could not be read: '+safeWorkflowText(cause.split('\n')[0]||'unknown error',160).markdown};
  }
  if(e.output==='news-weekly'){
    // Before this week's slot is due, last week's review is the one that must exist.
    const target=passed?slot:new Date(slot.getTime()-7*86_400_000);
    if(!out.newsWeekly)return {label,met:false,detail:`No weekly review has ever been saved (due ${dueTime} Paris time).`};
    const at=new Date(out.newsWeekly.createdAt);
    // A scheduler can fire a few minutes before its slot (1/11: saved 17:57 for an 18:00 slot). It is still that week's review.
    if(at.getTime()>=target.getTime()-WEEKLY_EARLY_MS)return wallPassed&&!passed&&at.getTime()<slot.getTime()-WEEKLY_EARLY_MS?waiting:{label,met:true,detail:`Saved ${ago(now,at)}.`};
    return {label,met:false,detail:`Expected after ${when(target)}; last saved ${ago(now,at)} (${when(at)}).`};
  }
  if(e.output==='news-edition'){
    const ed=out.newsEdition;
    if(!ed||ed.date!==out.today)return !passed?waiting:{label,met:false,detail:`No edition for ${out.today}; it was due at ${parisTime(slot)} Paris time.`};
    return ed.status==='complete'?{label,met:true,detail:`The ${out.today} edition is complete.`}:{label,met:false,detail:`The ${out.today} edition is ${safeWorkflowText(ed.status,40).markdown}, not complete.`};
  }
  const wr=out.workRecall;
  if(!wr||wr.date!==out.today)return !passed?waiting:{label,met:false,detail:`No work recall for ${out.today}; it was due at ${parisTime(slot)} Paris time.`};
  if(workBriefJobOutcome(wr)==='complete'&&wr.topics>0)return {label,met:true,detail:`${wr.topics} topic${wr.topics>1?'s':''} written for ${out.today}.`+(wr.warnings?.length?' Coverage warnings: '+wr.warnings.map(w=>safeWorkflowText(w,160).markdown).join(', ')+'.':'')};
  return {label,met:false,detail:`The ${out.today} recall is ${safeWorkflowText(wr.status,40).markdown} with ${wr.topics} topic${wr.topics===1?'':'s'}.`+(wr.error?' '+(plainCause(wr.error)??''):'')};
}

const slug=(s:string)=>s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'x';
const worst=(list:GraphStatus[])=>{const live=list.filter(s=>s!=='not-built');return live.length?live.reduce((a,b)=>STATUS_RANK[b]<STATUS_RANK[a]?b:a):'not-built';};

export async function buildGraph(deps:GraphDeps):Promise<WorkflowGraph>{
  const now=(deps.now??(()=>new Date()))();
  const [registry,dictionary]=await Promise.all([readRegistry(deps.registryDir,deps.registryOptional),readDataDictionary(deps.registryDir)]);
  // A registry file never re-exposes a private job: its steps go before any step, store or edge is built.
  registry.workflows=registry.workflows.filter(w=>!isPrivateJob(w.id,w.title)&&!withheldWorkflow(w.id)).map(w=>({...w,steps:w.steps
    .filter(st=>!isPrivateJob(st.id,st.title,st.source?.id))
    .map(st=>({...st,reads:st.reads.filter(r=>!isPrivateJob(r)),writes:st.writes.filter(r=>!isPrivateJob(r))}))})).filter(w=>w.steps.length>0);
  const referenced=new Set(registry.workflows.flatMap(w=>w.steps.flatMap(s=>s.source?[s.source.kind+':'+s.source.id]:[])));
  const found=await discoverJobs(deps,referenced);
  // A step pointing at a job discovery hid is dropped with its stores and checks, whatever its own text says.
  registry.workflows=registry.workflows.map(w=>({...w,steps:w.steps.filter(st=>!st.source||!found.excluded.has(st.source.kind+':'+st.source.id))})).filter(w=>w.steps.length>0);
  const find=(kind:JobSource,id:string)=>found.jobs.find(j=>j.source===kind&&j.nativeId===id||j.aliases.includes(kind+':'+id));
  const used=new Set<DiscoveredJob>();
  // Read once, lazily, on the first due check; every caller awaits it inside a try.
  let outputs:Promise<BoardOutputs>|undefined;
  const boardOutputs=deps.outputs?()=>outputs??=Promise.resolve().then(()=>deps.outputs!()):undefined;
  const workflows:GraphWorkflow[]=[],steps:GraphStep[]=[];
  for(const w of registry.workflows){
    if(isPrivateJob(w.id,w.title))continue;
    const ids:string[]=[],jobs:DiscoveredJob[]=[],places:WorkflowPlace[]=[];
    for(const s of w.steps){
      const job=s.source&&s.source.kind!=='cloud'?find(s.source.kind,s.source.id):undefined;if(job)used.add(job);
      if(job&&!jobs.includes(job))jobs.push(job);
      for(const p of job?jobPlaces(job):s.source?.kind==='cloud'?['cloud' as const]:[])if(!places.includes(p))places.push(p);
      let status:GraphStatus,reason:string|null;
      if(s.status==='not built'){status='not-built';reason='Designed, not built yet.';}
      else if(s.source?.kind==='cloud'){status='unknown';reason='claude.ai cloud routine: coverage not verified.'+(s.source.lastObservedAt?` Last observed ${s.source.lastObservedAt}.`:'');}
      else if(!s.source){status='unknown';reason='No scheduler runs this step; it happens on demand.';}
      else if(!job){status='unknown';reason=s.source.kind==='claude-task'?`Its Claude scheduled task ${s.source.id} was not found in ~/.claude/scheduled-tasks.`:`Its job ${s.source.id} was not found in ${s.source.kind}.`;}
      else{status=job.status;reason=job.plainReason;}
      const memoryNoChange=job?.status==='ok'&&(s.source?.kind==='launchd'&&s.source.id==='com.owner.memory-consolidate'||s.source?.kind==='board'&&s.source.id==='memory-consolidation');
      const task=s.source?.kind==='claude-task'&&s.source.withinHours?[await claudeTaskCheck(deps,found.claudeTasks.get(s.source.id),s.source.withinHours,now)]:[];
      const checks:GraphStep['checks']=status==='not-built'?[]:[...task,...await Promise.all([s.expects??[]].flat().map(e=>checkExpectation(deps,e,now,memoryNoChange))),
        ...await Promise.all([s.boardExpects??[]].flat().map(e=>checkBoardExpectation(deps,e,now,boardOutputs)))];
      const unmet=checks.filter(c=>c.met===false);
      // A paused or waiting job keeps its state; a missing result only adds to its reason.
      if(unmet.length&&!['paused','failed','waiting','not-built'].includes(status)){
        status='missing';reason=unmet.map(c=>c.label+': '+c.detail).join(' ')+(job?.status==='ok'?' The job itself reported success.':'');
      }else if(unmet.length)reason=(reason?reason+' ':'')+'Its expected result is also missing.';
      // A mandatory check nobody could decide never lets the step read as ok (Astra, 29/10).
      const undecided=checks.filter(c=>c.met===null&&!c.scheduled&&!c.waiting),scheduled=checks.filter(c=>c.scheduled),sleepWaiting=checks.filter(c=>c.waiting);
      if(undecided.length&&!unmet.length&&!['paused','failed','waiting','not-built'].includes(status)){
        status='unknown';reason=undecided.map(c=>c.label+': '+c.detail).join(' ')+(job?.status==='ok'?' The job itself reported success.':'');
      }
      else if(sleepWaiting.length&&!unmet.length&&!undecided.length&&['ok','unknown'].includes(status)){
        status='waiting';reason=sleepWaiting.map(c=>c.label+': '+c.detail).join(' ');}
      else if(scheduled.length&&!unmet.length&&!undecided.length&&['ok','unknown'].includes(status)){
        status='scheduled';reason=scheduled.map(c=>c.label+': '+c.detail).join(' ')+(job?.plainReason?' '+job.plainReason:'');}
      else if(checks.length&&checks.every(c=>c.met)&&status==='unknown'){status='ok';reason='Expected result observed.';}
      const id=w.id+'/'+s.id;ids.push(id);
      steps.push({id,workflowId:w.id,title:s.title,does:s.does??w.purpose,actor:s.actor,trigger:s.trigger,schedule:job?.schedule??null,
        model:s.actor.startsWith('model:')?s.actor.slice(6):job?.model??null,status,lastRunAt:job?.lastRunAt??null,reason,
        source:s.source?{kind:s.source.kind,nativeId:s.source.id}:null,routineHref:job?.routineHref??null,
        reads:s.reads,writes:s.writes,checks,...(checks.length?{checkedAt:now.toISOString()}:{}),...(job&&s.source?{runs:nativeRuns(job).map(r=>({...r,jobKey:`${s.source!.kind}:${s.source!.id}`}))}:{})});
    }
    const runsOf=jobs.find(j=>j.source==='board')??jobs.find(j=>nativeRuns(j).length);
    // A step nobody schedules (on demand) has no status of its own: it does not colour the workflow.
    const own=steps.filter(s=>s.workflowId===w.id),tracked=own.filter(s=>s.source||s.checks.length);
    const status=worst((tracked.length?tracked:own).map(s=>s.status)),worstStep=(tracked.length?tracked:own).find(s=>s.status===status);
    const trigger=w.trigger?safeWorkflowText(w.trigger,200).markdown:own.find(s=>s.schedule)?.schedule??own[0]?.trigger??null;
    workflows.push({id:w.id,title:w.title,purpose:w.purpose,status,described:true,note:null,stepIds:ids,trigger,
      ...(w.enabled!==undefined?{enabled:w.enabled}:{}),
      lastRunAt:own.map(s=>s.lastRunAt).filter((t):t is string=>!!t).sort().at(-1)??null,reason:status==='ok'||status==='not-built'?null:worstStep?.reason??null,
      // Runs come from its Board routine first, else from the first job that records any.
      runs:runsOf?nativeRuns(runsOf):[],
      where:places.length?places:['board'],routineId:jobs.find(j=>j.source==='board')?.nativeId??null});
  }
  for(const job of found.jobs){
    if(used.has(job))continue;
    const id='job-'+job.source+'-'+slug(job.nativeId),stepId=id+'/run';
    workflows.push({id,title:job.name,purpose:`A ${job.source==='board'?'Board routine':job.source==='codex'?'Codex automation':job.source==='claude-task'?'Claude scheduled task':'launchd job'} found on this Mac.`,
      status:job.status,described:false,note:'Relations not described.',stepIds:[stepId],trigger:job.schedule,lastRunAt:job.lastRunAt,reason:job.status==='ok'?null:job.plainReason,
      runs:nativeRuns(job),where:jobPlaces(job),routineId:job.source==='board'?job.nativeId:null});
    steps.push({id:stepId,workflowId:id,title:job.name,does:'Not described in the registry yet: add a file in the workflows folder to show what it reads and writes.',
      actor:job.source==='codex'?'agent:codex':job.source==='board'?'agent:board':job.source==='claude-task'?'agent:claude':'script:launchd',trigger:job.schedule??'Unknown',schedule:job.schedule,model:job.model,
      status:job.status,lastRunAt:job.lastRunAt,reason:job.plainReason,source:{kind:job.source,nativeId:job.nativeId},routineHref:job.routineHref,reads:[],writes:[],checks:[],
      runs:nativeRuns(job).map(r=>({...r,jobKey:`${job.source}:${job.nativeId}`}))});
  }
  const stores=new Map<string,GraphStore>(),edges:GraphEdge[]=[];
  for(const s of steps){
    for(const [list,kind] of [[s.reads,'reads'],[s.writes,'writes']] as const)for(const label of list){
      const sid='store:'+slug(label);if(!stores.has(sid))stores.set(sid,{id:sid,label});
      edges.push(kind==='reads'?{id:`${sid}->${s.id}`,from:sid,to:s.id,kind}:{id:`${s.id}->${sid}`,from:s.id,to:sid,kind});
    }
  }
  const links=workflowLinks(steps);
  const blocked=steps.filter(s=>BLOCKED_STATUSES.includes(s.status)).sort((a,b)=>STATUS_RANK[a.status]-STATUS_RANK[b.status]).map(s=>s.id);
  const by=(k:JobSource)=>found.jobs.filter(j=>j.source===k||j.aliases.some(a=>a.startsWith(k+':'))).length;
  // A routine counts as a Claude task only when one was found and folded into it: its aliases name every possible task.
  const claudeTasks=found.jobs.filter(j=>j.source==='claude-task'||j.places?.includes('claude-task')).length;
  const coverage=[
    `${by('board')} Board routines, ${by('codex')} Codex automations, ${claudeTasks} Claude scheduled tasks and ${by('launchd')} scheduled launchd jobs found.`,
    'Status is read when the page loads; it is not live.',
    ...(found.services?[`${found.services} always-on launchd services are not workflows and are not shown.`]:[]),
    ...(privateRoutineListMissing()?[`${PRIVATE_ROUTINE_LIST_MISSING}: only the Board's own routines are shown until private-routines.json is in the data folder.`]:[]),
    ...(found.hidden?[`${found.hidden} private jobs are hidden.`]:[]),
    'claude.ai cloud routines cannot be inspected: they appear only when a registry step declares them, with coverage not verified.',
    ...found.notes,
  ];
  return {observedAt:now.toISOString(),workflows,steps,stores:[...stores.values()],edges,links,blocked,coverage,registryErrors:registry.errors,data:dictionary,
    notice:privateRoutineListMissing()?PRIVATE_ROUTINE_LIST_MISSING:null};
}

/**
 * Overview edges: one workflow writes a data store another reads. Only built steps count:
 * a designed step does not link workflows yet.
 */
export function workflowLinks(steps:GraphStep[]):WorkflowLink[]{
  const writers=new Map<string,Set<string>>(),readers=new Map<string,Set<string>>();
  for(const s of steps){if(s.status==='not-built')continue;
    for(const w of s.writes)(writers.get(w)??writers.set(w,new Set()).get(w)!).add(s.workflowId);
    for(const r of s.reads)(readers.get(r)??readers.set(r,new Set()).get(r)!).add(s.workflowId);}
  const byPair=new Map<string,WorkflowLink>();
  for(const [data,ws] of writers)for(const from of ws)for(const to of readers.get(data)??[]){
    if(from===to)continue;const id=from+'>'+to,link=byPair.get(id)??{id,from,to,data:[]};
    if(!link.data.includes(data))link.data.push(data);byPair.set(id,link);
  }
  return [...byPair.values()];
}

/** A short cache so the page opens fast; `refresh` forces a new read. */
export class WorkflowGraphService {
  private cached:{at:number;graph:Promise<WorkflowGraph>}|null=null;
  constructor(private deps:GraphDeps){}
  get(refresh=false):Promise<WorkflowGraph>{
    const now=Date.now();
    if(refresh||!this.cached||now-this.cached.at>(this.deps.cacheMs??30_000)){
      const graph=buildGraph(this.deps);this.cached={at:now,graph};graph.catch(()=>{this.cached=null;});
    }
    return this.cached!.graph;
  }
}
