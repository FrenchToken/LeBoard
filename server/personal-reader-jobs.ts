import { boardTimezone } from '../shared/board-settings';
import { spawn } from 'node:child_process';
import { readFile, readdir, lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { PersonalAgentError, processAlive } from './personal-agent-runtime';
import type { PersonalReader } from './personal-reader';
import type { ReaderExportSummary, ReaderJobReceipt, ReaderSessionPolicy } from '../shared/personal-agents';
import type { WorkflowSettingsEntry } from '../shared/workflow-settings';
import { currentScheduleSlot, slotInWindow, WorkflowScheduleClock } from './workflow-schedule';
import { READER_MESSAGE_MAX_CHARS, READER_PART_CHARS, ReaderMessageV2Schema, normalizeReaderBatchMessages } from './reader-source';
import { CLAUDE_SUBSCRIPTION_BLOCKED } from './routine-stage-runner';
import { readReaderWorkPolicy } from './reader-policy';
import { awakeWatchdog } from './awake-watchdog';
import { InstallHeldError, activeHold, ensureInstallTables } from './install-hold';

/** Awake time the exporter may take. Normal passes take 4-9 min. */
export const READER_EXPORT_AWAKE_MS=30*60_000;

const PIN='76b8f4e542aedc66126c2a6c315605669297eec8';
const count=z.number().int().nonnegative();
const ExportSummarySchema=z.object({
  schema:z.literal('master-board.reader-export/1').optional(),status:z.enum(['complete','partial']).optional(),
  discoveredSources:count.nullable().optional(),queuedRecords:count.nullable().optional(),exportedBatches:count,exportedMessages:count.nullable().optional(),
  deferredBatches:count,deferredBatchIds:z.array(z.string().regex(/^[a-zA-Z0-9._:-]{1,160}$/)).max(200).optional(),deferredBatchIdsOmitted:count.optional(),
  sourceErrors:count,sourceIssues:z.array(z.object({sourceId:z.string().regex(/^[a-f0-9]{64}$/),provider:z.enum(['claude','codex']).nullable(),sessionId:z.string().uuid().nullable(),
    status:z.enum(['error','unclassified','behind']),reason:z.string().regex(/^[A-Za-z_][A-Za-z0-9_:-]{0,119}$/)}).strict()).max(200).optional(),sourceIssuesOmitted:count.optional(),
  excluded:z.object({agora:count,managed_role:count,automation:count.optional(),private:count.optional()}).strict().optional(),rescanned:z.boolean().optional(),unsupportedBatches:count.optional(),
  workPolicy:z.object({revision:z.enum(['work-sessions/1','work-sessions/2']),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
  deferredCauses:z.array(z.object({code:z.string().regex(/^READER_[A-Z0-9_]{1,80}$/),count:count.positive()}).strict()).max(16).optional(),
  sourceIssueCounts:z.array(z.object({status:z.enum(['error','unclassified','behind']),reason:z.string().regex(/^[A-Za-z_][A-Za-z0-9_:-]{0,119}$/),count:count.positive()}).strict()).max(200).optional(),
}).strict();
export class ReaderExportError extends PersonalAgentError {
  constructor(readonly exportFailure:NonNullable<ReaderJobReceipt['exportFailure']>){super(exportFailure.code);}
}
export function readerExportSummary(stdout:string,exitCode:number|null,stderr=''):ReaderExportSummary{
  if(exitCode!==0){
    const failure={code:'READER_EXPORT_FAILED',count:1,exitCode};
    let diagnosed=false;
    // Only accept a structured diagnostic, never a raw native error line.
    for(const text of [stderr,stdout])try{
      const value=z.object({error:z.string().regex(/^READER_[A-Z0-9_]{1,80}$/),count:count.positive().optional()}).strict().parse(JSON.parse(text));
      failure.code=value.error;failure.count=value.count??1;diagnosed=true;break;
    }catch{/* An unavailable or malformed diagnostic stays generic. */}
    if(diagnosed||exitCode!==1)throw new ReaderExportError(failure);
  }
  let parsed:z.infer<typeof ExportSummarySchema>;
  try{parsed=ExportSummarySchema.parse(JSON.parse(stdout));}catch{throw new PersonalAgentError('READER_EXPORT_INVALID');}
  const sourceIssues=parsed.sourceIssues??[],deferredBatchIds=parsed.deferredBatchIds??[];
  const partial=parsed.status==='partial'||parsed.sourceErrors>0||parsed.deferredBatches>0||sourceIssues.length>0||Boolean(parsed.sourceIssuesOmitted);
  // Exit 1 was the previous adapter's valid partial-result convention. Never accept an unexplained failure.
  if(exitCode===1&&!partial)throw new PersonalAgentError('READER_EXPORT_FAILED');
  const summary:ReaderExportSummary={schema:'master-board.reader-export/1',status:partial?'partial':'complete',discoveredSources:parsed.discoveredSources??null,queuedRecords:parsed.queuedRecords??null,
    exportedBatches:parsed.exportedBatches,exportedMessages:parsed.exportedMessages??null,deferredBatches:parsed.deferredBatches,deferredBatchIds,
    deferredBatchIdsOmitted:parsed.deferredBatchIdsOmitted??Math.max(0,parsed.deferredBatches-deferredBatchIds.length),sourceErrors:parsed.sourceErrors,sourceIssues,
    sourceIssuesOmitted:parsed.sourceIssuesOmitted??Math.max(0,parsed.sourceErrors-sourceIssues.length),
    ...(parsed.unsupportedBatches!==undefined?{unsupportedBatches:parsed.unsupportedBatches}:{}),
    ...(parsed.deferredCauses?{deferredCauses:parsed.deferredCauses}:{}),
    ...(parsed.sourceIssueCounts?{sourceIssueCounts:parsed.sourceIssueCounts}:{}),
    ...(parsed.excluded?{excluded:parsed.excluded}:{}),...(parsed.rescanned!==undefined?{rescanned:parsed.rescanned}:{}),...(parsed.workPolicy?{workPolicy:parsed.workPolicy}:{})};
  return {...summary,status:readerExportProblems(summary)?'partial':'complete'};
}
/** A batch whose session is not proven to be Owner's work (or is excluded) is held by design, never sent and never a failure. */
const PRIVACY_HELD=/^READER_SESSION_(?:UNVERIFIED|EXCLUDED)\b/;
/** The exporter's own privacy hold: a pending batch whose session is not allowed work. */
const EXPORT_PRIVACY_DEFERRAL='READER_SOURCE_UNVERIFIED';
/**
 * A batch that keeps a message over 200,000 characters (17 Nov). The rest of the batch is read; that message is not,
 * and the batch stays pending in the pinned Reader. Held by design, like the privacy hold: a later pass cannot read it either.
 */
export const EXPORT_TOO_LONG_DEFERRAL='READER_MESSAGE_TOO_LONG';
/** Deferrals by design, never a problem of the pass. Same set as HELD_DEFERRALS in scripts/reader-export-batches.py. */
const EXPORT_HELD_DEFERRALS:ReadonlySet<string>=new Set([EXPORT_PRIVACY_DEFERRAL,EXPORT_TOO_LONG_DEFERRAL]);
/** Transient deferral when an active native conversation file grows mid-scan: automatically retried next pass, never wedges the workflow. */
export const EXPORT_TRANSIENT_DEFERRALS:ReadonlySet<string>=new Set(['READER_NATIVE_SOURCE_CHANGED']);
const EXPORT_NON_FATAL_DEFERRALS:ReadonlySet<string>=new Set([...EXPORT_HELD_DEFERRALS,...EXPORT_TRANSIENT_DEFERRALS]);
/** Privacy-policy source classifications held by design (unverified work origin): visible in diagnostics, never wedges the workflow in perpetual partial error. */
export const READER_NON_FATAL_SOURCE_REASONS:ReadonlySet<string>=new Set(['work_origin_unverified']);
/** Provider-level errors that will fail every remaining batch in the same pass; circuit-break immediately instead of hammering the provider 50+ times. */
const READER_PROVIDER_CIRCUIT_ERRORS:ReadonlySet<string>=new Set([
  CLAUDE_SUBSCRIPTION_BLOCKED,
  'CLAUDE_PLAN_LIMIT_REACHED',
  'PERSONAL_PLAN_LIMIT',
  'PROVIDER_AUTH_FAILED',
]);
const deferralCount=(e:ReaderExportSummary|null|undefined,codes:ReadonlySet<string>)=>e?.deferredCauses?.filter(c=>codes.has(c.code)).reduce((n,c)=>n+c.count,0)??0;
/**
 * Whether an export summary reports a real blocking problem, not only privacy/oversized holds or transient active-file changes.
 * Held by design: deferrals for READER_SOURCE_UNVERIFIED, READER_MESSAGE_TOO_LONG, READER_NATIVE_SOURCE_CHANGED,
 * unclassified sources, skipped rollouts, and `work_origin_unverified` privacy holds.
 */
export function readerExportProblems(e:ReaderExportSummary|null|undefined):boolean{
  if(!e)return false;
  const issues=e.sourceIssues??[],explained=e.sourceErrors>0||e.deferredBatches>0||issues.length>0||Boolean(e.sourceIssuesOmitted)||Boolean(e.sourceIssueCounts?.length);
  if(!explained)return e.status==='partial';
  const deferred=Math.max(0,e.deferredBatches-deferralCount(e,EXPORT_NON_FATAL_DEFERRALS));
  const blockingSources=new Map([...readerSourceProblems(e)].filter(([reason])=>!READER_NON_FATAL_SOURCE_REASONS.has(reason)));
  return deferred>0||blockingSources.size>0;
}
/**
 * Codex conversations with nothing left to read: the Codex index still lists the thread, but its rollout file is gone.
 * No ChatGPT login since 15/11, so no new Codex rollout appears and the old ones were cleared. On 17 Nov they were
 * 1165 of 1172 "unreadable conversations" and kept every pass partial. They are skipped, not failures: a later pass
 * cannot read them either. The pinned Reader gives this reason to Codex sources only.
 */
export const READER_SKIPPED_SOURCE_REASONS:ReadonlySet<string>=new Set(['selected_rollout_unavailable']);
const skippedSource=(issue:{status:string;reason:string})=>issue.status==='error'&&READER_SKIPPED_SOURCE_REASONS.has(issue.reason);
function readerSourceProblems(e:ReaderExportSummary){
  const counts=new Map<string,number>(),issues=e.sourceIssues??[];
  const all=e.sourceIssueCounts??issues.map(issue=>({...issue,count:1}));
  let skipped=0;
  for(const issue of all){if(skippedSource(issue)){skipped+=issue.count;continue;}if(issue.status!=='unclassified')counts.set(issue.reason,(counts.get(issue.reason)??0)+issue.count);}
  const named=[...counts.values()].reduce((a,b)=>a+b,0);
  const errors=Math.max(0,e.sourceErrors-named-skipped);
  const unclassified=Math.max(0,issues.length+(e.sourceIssuesOmitted??0)-all.reduce((n,i)=>n+i.count,0)-errors);
  if(errors)counts.set('reason_not_recorded',errors);
  if(unclassified)counts.set('coverage_not_recorded',unclassified);
  return counts;
}
/** Normalize old privacy-only partial receipts for display, without changing their saved evidence. */
export function readerReceiptStatus(r:ReaderJobReceipt):ReaderJobReceipt['status']{
  if(r.status!=='partial'||!r.exported)return r.status;
  return !readerExportProblems(r.exported)&&!r.batchErrors?.length&&(r.pendingBatches??0)<=(r.heldBatches??r.held?.batches??0)?'complete':'partial';
}
/** Counted reasons only: never native paths, titles or conversation content. */
export function readerProblemReason(r:ReaderJobReceipt):string|null{
  if(r.status==='interrupted')return 'Stopped by a restart.';
  // #418: the record of a catch-up says so first, then its own counted reasons.
  const restarted=r.restartedAfter?`Started again after a restart at ${new Intl.DateTimeFormat('en-GB',{timeZone:boardTimezone(),hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(r.restartedAfter))}.`:null;
  const own=readerOwnReason(r);
  return restarted?[restarted,own].filter(Boolean).join(' '):own;
}
function readerOwnReason(r:ReaderJobReceipt):string|null{
  const e=r.exported,counts=e?readerSourceProblems(e):new Map<string,number>();
  const unknown=counts.get('coverage_not_recorded')??0;counts.delete('coverage_not_recorded');
  const sources=[...counts.values()].reduce((a,b)=>a+b,0);
  const reasons=sources?[`${sources} unreadable conversation${sources===1?'':'s'} (${[...counts].map(([reason,n])=>`${n}: ${reason}`).join('; ')}).`]:[];
  if(unknown)reasons.push(`${unknown} source${unknown===1?'':'s'} with no recorded classification.`);
  const deferred=Math.max(0,(e?.deferredBatches??0)-deferralCount(e,EXPORT_HELD_DEFERRALS));
  if(deferred)reasons.push(`${deferred} deferred batch${deferred===1?'':'es'} (${(e?.deferredCauses??[]).filter(c=>!EXPORT_HELD_DEFERRALS.has(c.code)).map(c=>`${c.count}: ${c.code}`).join('; ')||'reason_not_recorded'}).`);
  const tooLong=deferralCount(e,new Set([EXPORT_TOO_LONG_DEFERRAL]));
  const one=tooLong===1,limit=READER_MESSAGE_MAX_CHARS.toLocaleString('en-US');
  if(tooLong)reasons.push(`${tooLong} batch${one?' keeps a message':'es keep messages'} over ${limit} characters: the rest is read, ${one?'that message is':'those messages are'} not (${EXPORT_TOO_LONG_DEFERRAL}).`);
  if(r.error)reasons.push(r.error);
  if(r.batchErrors?.length)reasons.push(`${r.batchErrors.length} batch error${r.batchErrors.length===1?'':'s'} (${[...new Set(r.batchErrors.map(b=>b.error))].join('; ')}).`);
  return reasons.join(' ')||null;
}
/** What a pass held back by design, for the run detail. */
export function readerExportHeld(e:ReaderExportSummary|null|undefined){
  const all=e?.sourceIssueCounts??(e?.sourceIssues??[]).map(issue=>({...issue,count:1}));
  const skippedSources=all.filter(skippedSource).reduce((n,i)=>n+i.count,0);
  const unverifiedWorkSources=all.filter(i=>i.status==='error'&&READER_NON_FATAL_SOURCE_REASONS.has(i.reason)).reduce((n,i)=>n+i.count,0);
  const tooLongBatches=deferralCount(e,new Set([EXPORT_TOO_LONG_DEFERRAL]));
  const transientDeferredBatches=deferralCount(e,EXPORT_TRANSIENT_DEFERRALS);
  return {deferredBatches:e?.deferredCauses?.find(c=>c.code===EXPORT_PRIVACY_DEFERRAL)?.count??0,unclassifiedSources:all.filter(i=>i.status==='unclassified').reduce((n,i)=>n+i.count,0),
    ...(skippedSources?{skippedSources}:{}),...(unverifiedWorkSources?{unverifiedWorkSources}:{}),...(tooLongBatches?{tooLongBatches}:{}),...(transientDeferredBatches?{transientDeferredBatches}:{})};
}
/** #418: a writer never downgrades a finished receipt of the same attempt, and never overwrites a newer attempt. */
export function saveReaderReceipt(db:DatabaseSync,id:string,pid:number,receipt:ReaderJobReceipt){
  db.prepare(`INSERT INTO personal_reader_jobs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner_pid=excluded.owner_pid,status=excluded.status,payload=excluded.payload
    WHERE json_extract(excluded.payload,'$.startedAt')>COALESCE(json_extract(personal_reader_jobs.payload,'$.startedAt'),'')
      OR (json_extract(excluded.payload,'$.startedAt')=json_extract(personal_reader_jobs.payload,'$.startedAt') AND (personal_reader_jobs.status NOT IN ('complete','partial') OR excluded.status IN ('complete','partial')))`).run(id,pid,receipt.status,JSON.stringify(receipt));
}
/** #418: a stopped attempt is its run id and its start; its catch-up runs under its own id, never over the stopped row. */
const attemptKey=(r:ReaderJobReceipt)=>`${r.id}@${r.startedAt}`;
const restartRunId=(r:ReaderJobReceipt)=>`${r.id}~restart~${r.startedAt.replace(/[^0-9]/g,'').slice(0,17)}`;
export interface ReaderJobConfig {enabled:boolean;sourceRoot:string;dataDirectory:string;since:string;nightHour?:number;allowed?:boolean;dataRoot?:string}
export class PersonalReaderJobs {
  private active:Promise<unknown>|null=null;
  private timer:ReturnType<typeof setInterval>|null=null;
  private child:ReturnType<typeof spawn>|null=null;
  private previousTick=0;
  /** #418: the slot this process started and has not seen refused; an untaken slot is tried again at the next tick. */
  private launched:string|null=null;
  private stopped=false;
  private schedules:WorkflowScheduleClock;
  constructor(private db:DatabaseSync,private reader:PersonalReader,private config:ReaderJobConfig,private settings?:()=>WorkflowSettingsEntry){
    this.schedules=new WorkflowScheduleClock(db);
    ensureInstallTables(db);
    db.exec(`CREATE TABLE IF NOT EXISTS personal_reader_jobs(id TEXT PRIMARY KEY,owner_pid INTEGER NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_reader_job_attempts(id TEXT NOT NULL,started_at TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(id,started_at));
      CREATE TABLE IF NOT EXISTS personal_reader_restarts(id TEXT PRIMARY KEY,claimed_at TEXT NOT NULL,answered_by TEXT NOT NULL);`);
    for(const row of db.prepare("SELECT id,owner_pid,payload FROM personal_reader_jobs WHERE status='running'").all() as any[]){
      if(processAlive(row.owner_pid))continue;
      const stopped:ReaderJobReceipt={...JSON.parse(row.payload),status:'interrupted',interruptedAt:new Date().toISOString()};
      // Only that attempt, still running and still owned by the dead process: never a receipt another Board finished since.
      db.prepare("UPDATE personal_reader_jobs SET status='interrupted',payload=? WHERE id=? AND status='running' AND owner_pid=?").run(JSON.stringify(stopped),row.id,row.owner_pid);
    }
  }
  start(){if(this.config.allowed===false||(!this.config.enabled&&!this.settings)||this.timer)return;
    // #418: a busy database at one tick is retried at the next one; it never escapes the timer.
    const beat=()=>{try{this.catchUp();this.tick();}catch{/* Retried in a minute. */}};beat();this.timer=setInterval(beat,60_000).unref();}
  /**
   * #418: a pass a restart stopped is answered exactly once. The reader is safe to start again: it reads local
   * transcripts, its batches are idempotent (a batch already delivered is counted, never sent twice), and it sends
   * nothing outward. A stopped pass is any `interrupted` row: the Board writes it on a clean stop, and the start-up
   * step writes it for a pass whose process died. Only a pass of the last 24 hours and not itself a catch-up.
   * The claim (`personal_reader_restarts`) is taken in `execute`, under the same lock as the start, so two Boards that
   * read the same row start it once. While another pass runs, nothing is claimed and the next tick tries again;
   * a pass that completes after the stop answers it, with no second export.
   */
  private catchUp(at=Date.now()){
    const entry=this.settings?.();if(this.config.allowed===false||!(entry?.settings.enabled??this.config.enabled)||this.stopped||this.active||activeHold(this.db))return;
    const stopped=this.restartCandidates(at)[0];
    if(stopped)void this.run(restartRunId(stopped),'restart',stopped.scheduleSlot,stopped.interruptedAt??stopped.finishedAt??new Date(at).toISOString(),attemptKey(stopped)).catch(()=>{});
  }
  /** Stopped attempts of the last 24 hours that no catch-up has answered, newest first. An attempt is its run id and its start. */
  private restartCandidates(at:number):ReaderJobReceipt[]{
    const answered=this.db.prepare('SELECT 1 FROM personal_reader_restarts WHERE id=?');
    return (this.db.prepare("SELECT payload FROM personal_reader_jobs WHERE status='interrupted'").all() as {payload:string}[])
      .map(row=>JSON.parse(row.payload) as ReaderJobReceipt)
      .filter(stopped=>!stopped.restartedAfter&&stopped.trigger!=='restart'&&typeof stopped.startedAt==='string'&&at-Date.parse(stopped.startedAt)<=24*60*60_000&&!answered.get(attemptKey(stopped)))
      .sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  }
  tick(at=Date.now()){
    const entry=this.settings?.();if(this.config.allowed===false||!(entry?.settings.enabled??this.config.enabled)||this.stopped)return;
    const formatter = new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone(),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}),parts=Object.fromEntries(formatter.formatToParts(at).map(p=>[p.type,p.value]));
    // #418: the first tick of a process is a Board start, not a wake: an untaken slot then runs whatever onWake says.
    const first=!this.previousTick,slept=!first&&at-this.previousTick>5*60_000,before=this.previousTick;this.previousTick=at;
    const day=`${parts.year}-${parts.month}-${parts.day}`,wake=first||slept;
    if(entry){
      const schedule=entry.settings.schedule;
      // The scheduler's one rule (server/workflow-schedule.ts). The slot is taken only by the start's own transaction.
      const slot=this.schedules.decide('reader',schedule,at,slept&&before);
      if(!slot||this.active||this.launched===slot)return;
      this.launched=slot;
      const retry=()=>{if(this.launched===slot)this.launched=null;};
      // Refused by an install, a busy database or a pass already running: the slot stays untaken, the next tick tries it.
      void this.run(schedule.kind==='daily'?slot.slice(6,16):day,wake?'wake':'night',slot,undefined,undefined,at).then(r=>{if((r as {status?:string}|undefined)?.status==='running')retry();},retry);
      return;
    }
    const prior=this.db.prepare('SELECT status FROM personal_reader_jobs WHERE id=?').get(day) as {status:string}|undefined;
    if(Number(parts.hour)>=(this.config.nightHour??3)&&!prior)void this.run(day,wake?'wake':'night').catch(()=>{});
  }
  snapshot():ReaderJobReceipt[]{return (this.db.prepare('SELECT payload FROM personal_reader_jobs ORDER BY id DESC LIMIT 14').all() as {payload:string}[]).map(row=>{
    const receipt=JSON.parse(row.payload) as ReaderJobReceipt;
    if(receipt.exported){try{receipt.exported=readerExportSummary(JSON.stringify(receipt.exported),0);}catch{receipt.exported=null;}}
    return receipt;
  });}
  /** `decidedAt`: the tick's time; the admission checks the slot's window on that clock, plus the time since. */
  run(id:string,trigger:ReaderJobReceipt['trigger'],scheduleSlot?:string,restartedAfter?:string,restartOf?:string,decidedAt?:number):Promise<unknown>{
    if(this.active)return this.active;if(this.stopped)return Promise.reject(new PersonalAgentError('READER_STOPPED'));
    const wall=Date.now(),clock=()=>decidedAt===undefined?Date.now():decidedAt+Date.now()-wall;
    const work=this.execute(id,trigger,scheduleSlot,restartedAfter,restartOf,clock);this.active=work;void work.finally(()=>{this.active=null;}).catch(()=>{});return work;
  }
  private export():Promise<ReaderExportSummary>{
    return new Promise((resolve,reject)=>{
      const child=spawn('python3',[fileURLToPath(new URL('../scripts/reader-export-batches.py',import.meta.url)),'--source',this.config.sourceRoot,'--data',this.config.dataDirectory,'--since',this.config.since],{stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',...(this.config.dataRoot?{MASTER_BOARD_DATA_DIR:this.config.dataRoot}:{})}});this.child=child;
      let out='',err='',failure:string|null=null,kill:ReturnType<typeof setTimeout>|undefined;
      const stop=(code:string)=>{if(failure)return;failure=code;child.kill('SIGTERM');kill=setTimeout(()=>child.kill('SIGKILL'),1500).unref();};
      // A month of local compressed transcripts can take minutes to scan.
      // This is a bounded local watchdog, independent of any model-call budget.
      // It counts awake time only: a run started at a night DarkWake must not time out while the Mac sleeps.
      const timer=awakeWatchdog(READER_EXPORT_AWAKE_MS,()=>stop('READER_EXPORT_TIMEOUT'));
      child.stdout.on('data',b=>{if(out.length<=256_000)out+=b;if(out.length>256_000)stop('READER_EXPORT_LIMIT');});
      child.stderr.on('data',b=>{if(err.length<=16_000)err+=b;if(err.length>16_000)stop('READER_EXPORT_LIMIT');});
      child.once('error',()=>{timer.stop();if(kill)clearTimeout(kill);this.child=null;reject(new ReaderExportError({code:'READER_EXPORT_UNAVAILABLE',count:1,exitCode:null}));});
      child.once('close',code=>{timer.stop();if(kill)clearTimeout(kill);this.child=null;
        try{if(failure)throw new ReaderExportError({code:failure,count:1,exitCode:code});resolve(readerExportSummary(out,code,err));}catch(error){reject(error);}});
    });
  }
  private async sourcePolicy(summary:ReaderExportSummary):Promise<ReaderSessionPolicy[]>{
    if(summary.workPolicy?.revision!=='work-sessions/2')throw new PersonalAgentError('READER_WORK_POLICY_UNVERIFIED');
    return (await readReaderWorkPolicy(this.config.dataDirectory,summary.workPolicy.sha256)).sessions;
  }
  private async execute(id:string,trigger:ReaderJobReceipt['trigger'],scheduleSlot?:string,restartedAfter?:string,restartOf?:string,clock:()=>number=Date.now){
    // A catch-up after a restart is as explicit as a manual run: the stopped pass answered nothing.
    const explicit=trigger==='manual'||trigger==='restart';
    if(this.config.allowed===false)throw new PersonalAgentError('READER_DISABLED');
    const frozen=this.settings?.();if(frozen&&!frozen.settings.enabled)throw new PersonalAgentError('READER_DISABLED');
    const receipt:ReaderJobReceipt={id,trigger,...(scheduleSlot?{scheduleSlot}:{}),...(restartedAfter?{restartedAfter}:{}),...(restartOf?{restartOf}:{}),status:'running',startedAt:new Date().toISOString(),exported:null,error:null,
      availableExports:0,deliveredBatches:0,recoveredBatches:0,alreadyDeliveredBatches:0,excludedBatches:0,pendingBatches:this.reader.progress().pending,observations:0,batchErrors:[],batchIds:[],batchStates:[],
      ...(frozen?{settingsVersion:frozen.version,execution:{model:frozen.settings.model,effort:frozen.settings.effort,reportedModel:null}}:{})};
    const save=()=>saveReaderReceipt(this.db,id,process.pid,receipt);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      // #418: admission and start row in one write transaction, the one the installer's last check also takes.
      // Refused: nothing is written, so a scheduled slot stays untaken and runs at a later tick (workflow-schedule.ts).
      if(activeHold(this.db))throw new InstallHeldError(); // the catch below rolls back
      if((this.db.prepare("SELECT owner_pid FROM personal_reader_jobs WHERE status='running'").all() as {owner_pid:number}[]).some(r=>processAlive(r.owner_pid))){this.db.exec('COMMIT');return {status:'running'};}
      // #418: a scheduled slot is admitted only inside its window, and only once (the clock's compare-and-set). Taken here,
      // with the start row or the receipt that answers it, never before.
      if(!explicit&&scheduleSlot&&frozen){
        const now=clock();
        if(!slotInWindow(frozen.settings.schedule,scheduleSlot,now)){this.db.exec('COMMIT');return {status:'expired'};}
        if(!this.schedules.take('reader',scheduleSlot,now)){this.db.exec('COMMIT');return {status:'taken'};}
      }
      if(trigger==='restart'){
        // #418: one answer per stopped attempt (its run id and its start). Claimed already (another Board, an earlier
        // start), or that attempt is no longer the stopped one: nothing.
        const at=restartOf?.lastIndexOf('@')??-1,originId=at>0?restartOf!.slice(0,at):'',originStart=at>0?restartOf!.slice(at+1):'';
        const stopped=restartOf&&!this.db.prepare('SELECT 1 FROM personal_reader_restarts WHERE id=?').get(restartOf)
          ?this.db.prepare("SELECT payload FROM personal_reader_jobs WHERE id=? AND status='interrupted' AND json_extract(payload,'$.startedAt')=?").get(originId,originStart) as {payload:string}|undefined:undefined;
        if(!stopped){this.db.exec('COMMIT');return {status:'claimed'};}
        // A pass that completed after the stop already read what it would have read: it answers it, with no second export.
        const later=this.db.prepare("SELECT id,payload FROM personal_reader_jobs WHERE id NOT IN (?,?) AND status IN ('complete','partial') AND json_extract(payload,'$.startedAt')>? ORDER BY json_extract(payload,'$.startedAt') LIMIT 1").get(originId,id,originStart) as {id:string;payload:string}|undefined;
        this.db.prepare('INSERT INTO personal_reader_restarts VALUES(?,?,?)').run(restartOf!,new Date().toISOString(),later?.id??id);
        if(later){this.db.exec('COMMIT');return JSON.parse(later.payload);}
      }
      const answersSlot=(previous:ReaderJobReceipt)=>previous.scheduleSlot===scheduleSlot||Boolean(frozen&&[previous.startedAt,previous.finishedAt].some(at=>at&&Number.isFinite(Date.parse(at))&&currentScheduleSlot(frozen.settings.schedule,Date.parse(at))===scheduleSlot));
      const completed=this.db.prepare("SELECT payload FROM personal_reader_jobs WHERE status IN ('complete','partial') ORDER BY json_extract(payload,'$.finishedAt') DESC LIMIT 1").get() as {payload:string}|undefined;
      if(!explicit&&scheduleSlot&&completed&&answersSlot(JSON.parse(completed.payload))){this.db.exec('COMMIT');return JSON.parse(completed.payload);}
      const old=this.db.prepare('SELECT payload FROM personal_reader_jobs WHERE id=?').get(id) as {payload:string}|undefined;
      if(old){const previous=JSON.parse(old.payload) as ReaderJobReceipt;
        // Claim and receipt are checked under the same lock, including receipts written before slot tracking.
        if(!explicit&&scheduleSlot&&answersSlot(previous)){this.db.exec('COMMIT');return previous;}
        this.db.prepare('INSERT OR IGNORE INTO personal_reader_job_attempts VALUES(?,?,?)').run(id,previous.startedAt,old.payload);
        if(receipt.startedAt<=previous.startedAt)receipt.startedAt=new Date(Date.parse(previous.startedAt)+1).toISOString();}
      save();this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    try{
      const directory=join(this.config.dataDirectory,'exports');await mkdir(directory,{recursive:true,mode:0o700});
      const names = async (dir: string) => {
        const info = await lstat(dir).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (!info) return [];
        if (!info.isDirectory() || info.isSymbolicLink()) throw new PersonalAgentError('READER_EXPORT_INVALID');
        return (await readdir(dir)).filter(f => /^[a-f0-9-]+-\d+\.json$/.test(f)).sort();
      };
      const files=async()=>[...await names(directory), ...(await names(join(directory, 'v2'))).map(f => `v2/${f}`)];
      const previous=new Set(await files()),oldPending=new Set(this.reader.pendingBatchIds());
      let exportFailure:unknown=null;
      try{receipt.exported=await this.export();this.reader.setSessionPolicy(await this.sourcePolicy(receipt.exported));}catch(error){exportFailure=error;}
      const candidates=new Map<string,string>(),recoverable=new Set(oldPending),available=await files();receipt.availableExports=available.length;
      for(const file of available){
        if(this.stopped)throw new PersonalAgentError('READER_STOPPED');let batchId:string|null=null;
        try{
          const path=join(directory,file),stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1_000_000)throw new PersonalAgentError('READER_EXPORT_INVALID');
          const packet=JSON.parse(await readFile(path,'utf8'));if(!['master-board.reader-batch/1','master-board.reader-batch/2'].includes(packet.schema)||packet.filterRevision!==PIN)throw new PersonalAgentError('READER_FILTER_UNCONFIRMED');
          if (packet.schema === 'master-board.reader-batch/2' && Array.isArray(packet.batch?.messages) && packet.batch.messages.some((m: any) => typeof m?.text === 'string' && m.text.length > READER_PART_CHARS)) {
            packet.batch = { ...packet.batch, messages: normalizeReaderBatchMessages(packet.batch.messages).messages };
          }
          if (packet.schema === 'master-board.reader-batch/2') z.array(ReaderMessageV2Schema).parse(packet.batch?.messages);
          if (packet.schema === 'master-board.reader-batch/1' && packet.batch?.messages?.some((m: any) => m.messageId !== undefined)) throw new PersonalAgentError('READER_FILTER_UNCONFIRMED');
          if(!exportFailure&&this.reader.batchPolicy(packet.batch)?.startsWith('READER_SESSION_EXCLUDED')){receipt.excludedBatches!++;continue;}
          const registered=this.reader.register(packet.batch);batchId=registered.batchId;
          if(registered.state==='delivered'){receipt.alreadyDeliveredBatches!++;continue;}
          candidates.set(batchId,file);if(previous.has(file))recoverable.add(batchId);
        }catch(error){receipt.batchErrors!.push({file,batchId,error:error instanceof PersonalAgentError?error.code:'READER_EXPORT_INVALID'});}
      }
      receipt.pendingBatches=this.reader.progress().pending;save();
      // Invalid/fatal exports never authorize a model call. Local valid packets remain durable for a later verified pass.
      if(exportFailure)throw exportFailure;
      for(const batchId of this.reader.pendingBatchIds()){
        if(this.stopped)throw new PersonalAgentError('READER_STOPPED');
        receipt.batchIds!.push(batchId);save();
        try{
          const result=await this.reader.consume(batchId,frozen);
          if(result.state==='delivered'){receipt.deliveredBatches!++;receipt.observations!+=result.observations?.length??0;if(recoverable.has(batchId))receipt.recoveredBatches!++;}
        }catch(error){
          const code=error instanceof PersonalAgentError?error.code:'READER_MODEL_FAILED';
          // 2 Nov: 34 held batches were counted as errors, so every pass was "partial" and opened a repair.
          if(PRIVACY_HELD.test(code))receipt.heldBatches=(receipt.heldBatches??0)+1;
          else receipt.batchErrors!.push({file:candidates.get(batchId)??'',batchId,error:code});
          if(READER_PROVIDER_CIRCUIT_ERRORS.has(code)){
            receipt.error=code;
            const observed=this.reader.receipt(batchId);receipt.batchStates!.push({id:batchId,state:observed.state,observations:observed.observations?.length??null,at:new Date().toISOString()});
            receipt.pendingBatches=this.reader.progress().pending;save();
            break;
          }
        }
        const observed=this.reader.receipt(batchId);receipt.batchStates!.push({id:batchId,state:observed.state,observations:observed.observations?.length??null,at:new Date().toISOString()});
        receipt.pendingBatches=this.reader.progress().pending;save();
      }
      if(this.stopped)throw new PersonalAgentError('READER_STOPPED');
      // Held batches stay pending on purpose; only other pending work, errors or real export problems make a pass partial.
      const held=receipt.heldBatches??0;receipt.held={batches:held,...readerExportHeld(receipt.exported)};
      receipt.status=readerExportProblems(receipt.exported)||receipt.batchErrors!.length||Math.max(0,(receipt.pendingBatches??0)-held)?'partial':'complete';
      receipt.finishedAt=new Date().toISOString();save();return receipt;
    }catch(error){receipt.status=this.stopped?'interrupted':'failed';receipt.finishedAt=new Date().toISOString();receipt.pendingBatches=this.reader.progress().pending;
      if(error instanceof ReaderExportError)receipt.exportFailure=error.exportFailure;
      receipt.error=error instanceof PersonalAgentError?error.code:'READER_JOB_FAILED';save();throw error;}
  }
  async shutdown(){this.stopped=true;if(this.timer)clearInterval(this.timer);this.child?.kill('SIGTERM');await this.reader.shutdown();if(this.active)await this.active.catch(()=>{});}
}
