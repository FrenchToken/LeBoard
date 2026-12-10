import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ModelExplorerContextSchema } from './model-explorer';
import { NativeExecutionGate } from './native-execution';
import { NEVER_FILTERED, alwaysWakes, isScheduledSlot, type FilterDecision, type FilterEvent, type TriageRole } from './wake-filter';
import { needsCompaction, type ThreadState } from './role-compaction';
import type { UsageHold } from './plan-usage';
import { HUMAN_ACTION_MS } from './native-release';
import { PERSONAL_ROLES, PERSONAL_ROLE_LABEL, isScheduledRole } from '../shared/personal-agents';
import type { PersonalAgentRun, PersonalAgentSnapshot, PersonalEvent, PersonalEventInput, PersonalRole, PersonalNativeDiagnostic, PersonalRunAttempt, PersonalUsage } from '../shared/personal-agents';
import { CLAUDE_MODELS, type ClaudeModel, type ModelEffort } from '../shared/model-settings';
import { ModelEffortSchema } from './model-settings';
import type { ManagedInputLease } from './managed-input';
import type { WorkflowSettingsEntry, WorkflowSchedule, RoleTurnLimits, RoleTurnKind } from '../shared/workflow-settings';
import { WorkflowScheduleClock, nextScheduledAt } from './workflow-schedule';
import { PersonalAgentBudget } from './personal-agent-budget';
import type { TranscriptMessage } from '../shared/contracts';

export class PersonalAgentError extends Error {owner?:string;constructor(readonly code:string,readonly status:400|404|409=409,readonly diagnostic?:PersonalNativeDiagnostic){super(code);}}
export const PersonalRoleSchema=z.enum(PERSONAL_ROLES);
const WorkAnswerPayloadSchema=z.object({questionId:z.string().min(1).max(160),revision:z.number().int().positive(),ticket:z.string().min(1).max(2000).optional(),mode:z.enum(['design','understand','build']).optional()}).strict();
const EventSchema=z.object({type:z.enum(['human-message','evidence','trial-result','decision-answer','important-news','agent-message','reader-observations','teaching-review','source-added','work-answer','heartbeat','work-signal','compact','plan-overdue','mail-waiting','night-block','morning-brief-items','block-ended','feedback-review']),
  source:z.string().min(1).max(120),key:z.string().min(1).max(200),payload:z.record(z.string(),z.unknown())}).strict().superRefine((event,context)=>{
    if(event.type==='work-answer'&&!WorkAnswerPayloadSchema.safeParse(event.payload).success)context.addIssue({code:'custom',path:['payload'],message:'A work-answer contains only questionId, revision, optional ticket and mode.'});
  });
/**
 * The events the Skills editor can receive: what Owner says, what other agents say, the answers to its own cards and its
 * own housekeeping, and the evening review of his feedback (#607). Evidence, briefs, night blocks, reader notes, plan and mail signals belong to the Coach and the Tutor.
 */
export const EDITOR_EVENT_TYPES:ReadonlySet<string>=new Set(['human-message','agent-message','decision-answer','work-answer','compact','feedback-review']);
export function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value)??'null';
}
export const digest=(value:unknown)=>createHash('sha256').update(canonical(value)).digest('hex');
const SETTLED_SIGNAL_WAIT_MS=60*60_000;
const THREAD_NOT_FREE=['NATIVE_OWNED_ELSEWHERE','NATIVE_OWNER_UNVERIFIED','NATIVE_PRESENCE_UNAVAILABLE'];
/** What he answered on a card or a page reaches a role as these events. */
const HUMAN_ANSWERS=new Set(['decision-answer','work-answer']);
/** Stopped by you, or an automatic turn that reached its budget. */
/**
 * 2 Nov: the Coach's automatic turn hit the Claude weekly limit three times, became "uncertain" and blocked every later
 * turn for 17 h. A plan limit on an automatic turn ends like a spent turn budget: the conversation holds what happened,
 * its signals wait (the plan hold, or an hour), and nothing needs a click.
 */
const selfSettled=(code:string,kind?:string)=>code==='PERSONAL_RUN_STOPPED'||((code==='PERSONAL_TURN_BUDGET'||code==='PERSONAL_PLAN_LIMIT')&&kind!=='human');
export const processAlive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH';}};
const parse=<T>(row:any):T=>JSON.parse(row.payload);
/** Shared durable admission. The caller owns the transaction; this function never starts a model turn. */
export function enqueuePersonalEventInTransaction(db:DatabaseSync,role:PersonalRole,raw:PersonalEventInput,createdAt=new Date().toISOString()):PersonalEvent{
  PersonalRoleSchema.parse(role);
  const agent=db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(role);
  if(!agent)throw new PersonalAgentError('PERSONAL_ROLE_NOT_FOUND',404);
  const event=EventSchema.parse(raw);
  if(role==='editor'&&!EDITOR_EVENT_TYPES.has(event.type))throw new PersonalAgentError('PERSONAL_EVENT_NOT_FOR_ROLE',400);
  if(canonical(event).length>32_000)throw new PersonalAgentError('PERSONAL_EVENT_TOO_LARGE',400);
  const hash=digest(event),old=db.prepare('SELECT * FROM personal_agent_events WHERE role=? AND source=? AND dedupe_key=?').get(role,event.source,event.key) as any;
  if(old){if(old.input_hash!==hash)throw new PersonalAgentError('PERSONAL_EVENT_CONFLICT');return {...parse<PersonalEventInput>(old),id:old.id,role,state:old.state,runId:old.run_id,createdAt:old.created_at};}
  if(event.type==='human-message'&&parse<{mode:string}>(agent).mode==='manual')throw new PersonalAgentError('PERSONAL_MANUAL_OWNER');
  if(event.type==='heartbeat')db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE role=? AND type='heartbeat' AND state='queued'").run(role);
  const id=randomUUID(),state=!isScheduledRole(role)&&event.type==='heartbeat'?'superseded':'queued';
  db.prepare('INSERT INTO personal_agent_events VALUES(?,?,?,?,?,?,?,NULL,?,?)').run(id,role,event.type,event.source,event.key,hash,state,createdAt,JSON.stringify(event));
  return {...event,id,role,state,runId:null,createdAt};
}
export interface PersonalRoleConfig {role:PersonalRole;directory:string;nativeId?:string;resume?:boolean;maxTimeMs?:number;maxBudgetUsd?:number;maxTurns?:number;model?:ClaudeModel;effort?:ModelEffort|null;limitPolicy?:'bounded'|'native'}
interface AgentRecord extends PersonalRoleConfig {desktopId?:string;historyScope?:'all'|'current';historyChangedAt?:string;nativeId:string;resume:boolean;mode:'managed'|'manual';model:ClaudeModel;effort:ModelEffort|null;settingsCustomized?:boolean;settingsVersion?:number;registryEnabled?:boolean;schedule?:WorkflowSchedule;turnLimits?:Record<RoleTurnKind,RoleTurnLimits>;maxBudgetPerDay?:number|null;contextVersion?:number;rotationPending?:string|null;
  /** Board-owned background conversation used while Owner holds the role's own conversation in Desktop. */
  laneId?:string;laneResume?:boolean}
export interface PersonalTurnInput {
  role:PersonalRole;directory:string;nativeId:string;resume:boolean;events:PersonalEvent[];signal:AbortSignal;
  model:ClaudeModel;effort:ModelEffort|null;onModel?:(model:string)=>void;onCost?:(cost:number)=>void;
  mcpConfig?:string;
  rotation?:PersonalAgentRun['rotation'];onUsage?:(usage:PersonalUsage)=>void;
  /** True for a background-lane turn: one-shot, never the live process. */
  lane?:boolean;
  onPrompt?:(nativePrompt:string)=>void;
  limitPolicy?:'bounded'|'native';
  /** Present on every Board run. A live role matches its turn result to this run. */
  runId?:string;
  /** Daily budget left at admission, for a live process backstop. Null when no daily cap applies. */
  dailyRemainingUsd?:number|null;budgetDay?:string;
  /** Events an earlier run started and a human message interrupted. Partial actions may exist. */
  redelivered?:string[];
  /** #460: the user's standing principles, read from the profile document for this turn. Absent: nothing is said about them. */
  principles?:string|null;
  maxTimeMs:number;maxBudgetUsd:number;maxTurns:number;
  onProcess:(pid:number)=>void;onSession:(id:string)=>void;
}
export type PersonalAgentDriver=(input:PersonalTurnInput)=>Promise<{nativeId:string;text:string;cost?:number|null;usage?:PersonalUsage;diagnostic?:PersonalNativeDiagnostic}>;
/** Live roles keep one persistent native process; the ledger still admits one run at a time. */
export interface LiveRoleControl {
  enabled:(role:PersonalRole)=>boolean;
  /** True while the given run's turn is in flight in the live process. */
  active:(runId:string)=>boolean;
  /** True only while the run's own turn executes (not while its input waits behind a peer turn). */
  started?:(runId:string)=>boolean;
  preempt:(role:PersonalRole)=>boolean;
  release:(role:PersonalRole)=>Promise<void>;
  pids:(nativeId:string)=>Set<number>;
  shutdown:()=>Promise<void>;
  /** Start the role's process idle (no input). Resolves true when a process was started. */
  warm?:(spec:{role:PersonalRole;directory:string;nativeId:string;resume:boolean;model:ClaudeModel;effort:ModelEffort|null;limitPolicy:'bounded'|'native';dailyCapUsd:number|null;budgetDay:string},eligible:()=>boolean)=>Promise<boolean>;
}
interface RuntimeOptions {
  /** One thread (Owner, 1/11): where a chat is open changes nothing. No manual mode, no lane; every turn goes to the same conversation. */
  oneThread?:boolean;
  /**
   * Frees the thread from an idle Desktop process, for his own act only. `dropPrompt`: it answers a question waiting there.
   * `closeUntil`: until when his act allows a signal, checked right before each one. False: it stays held.
   */
  releaseDesktop?:(nativeId:string,dropPrompt:boolean,closeUntil?:number)=>Promise<boolean>;
  /** Desktop is running a turn on this thread: he typed there, and he wins over a Board turn. */
  desktopBusy?:(nativeId:string)=>Promise<boolean>;
  /** The small model that reads a batch of events before the role wakes. */
  wakeFilter?:(role:PersonalRole,events:FilterEvent[],agent:TriageRole)=>Promise<FilterDecision[]>;
  /** His plan's real limits. Automatic work waits; his messages pass. */
  usageHold?:()=>UsageHold|null;
  /** What compaction must read. Without it a role never compacts. */
  compaction?:{thread:(directory:string,nativeId:string)=>Promise<ThreadState|null>;waits:(nativeId:string)=>Promise<boolean>};
  yieldWaitMs?:number;
  live?:LiveRoleControl;enabled?:boolean;now?:()=>number;/** #418: an install holds: no run is claimed (queued work waits for the release). */held?:()=>boolean;ownerAlive?:(pid:number)=>boolean;assertUnowned?:(nativeId:string)=>Promise<void>;autoPump?:boolean;prepareInput?:(run:PersonalAgentRun,maxTimeMs:number|null)=>Promise<ManagedInputLease>;settings?:(role:PersonalRole)=>WorkflowSettingsEntry;updateSettings?:(role:PersonalRole,raw:unknown)=>void;retryDelaysMs?:readonly [number,number];eventPolicy?:(event:PersonalEventInput)=>string|null}
const HEARTBEAT_MS=6*60*60*1000;

/** Durable turn admission only. Native providers retain their agent loop and permissions. */
const HELD_RETRY_MS=30_000;
const ORPHAN_RETRY_GRACE_MS=2*60_000;
/** A scheduled wake older than this always runs: the role must not go a whole day without looking. */
const FILTER_MAX_SILENCE_MS=12*60*60*1000;
export class PersonalAgentRuntime {
  readonly ownerId=randomUUID();
  private jobs=new Map<PersonalRole,{controller:AbortController;work:Promise<void>}>();
  private stopped=false;
  private timer:ReturnType<typeof setInterval>|null=null;
  readonly enabled:boolean;
  private clock:()=>number;
  readonly execution:NativeExecutionGate;
  private schedules:WorkflowScheduleClock;
  private budgets:PersonalAgentBudget;
  private previousTick=0;
  private retries=new Map<PersonalRole,ReturnType<typeof setTimeout>>();
  private heldUntil=new Map<PersonalRole,number>();
  private holdOwners=new Map<PersonalRole,{owner:string;since:string}>();
  constructor(readonly db:DatabaseSync,configs:PersonalRoleConfig[],private driver:PersonalAgentDriver,private options:RuntimeOptions={}){
    this.clock=options.now??Date.now;this.enabled=options.enabled??false;
    this.execution=new NativeExecutionGate(db);
    this.schedules=new WorkflowScheduleClock(db);
    this.budgets=new PersonalAgentBudget(db);
    db.exec(`CREATE TABLE IF NOT EXISTS personal_agents(role TEXT PRIMARY KEY,native_id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_agent_events(id TEXT PRIMARY KEY,role TEXT NOT NULL,type TEXT NOT NULL,source TEXT NOT NULL,dedupe_key TEXT NOT NULL,input_hash TEXT NOT NULL,state TEXT NOT NULL,run_id TEXT,created_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(role,source,dedupe_key));
      CREATE TABLE IF NOT EXISTS personal_agent_runs(id TEXT PRIMARY KEY,role TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_event_leases(event_id TEXT PRIMARY KEY,until_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_signal_wait(role TEXT PRIMARY KEY,until_ms INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_event_filter(event_id TEXT PRIMARY KEY,role TEXT NOT NULL,wake INTEGER NOT NULL,reason TEXT NOT NULL,at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS personal_agent_running ON personal_agent_runs(role) WHERE status='running';
      CREATE TABLE IF NOT EXISTS personal_agent_sessions(native_id TEXT PRIMARY KEY,role TEXT NOT NULL,created_at TEXT NOT NULL,retired_at TEXT,previous_native_id TEXT,reason TEXT);
      CREATE TABLE IF NOT EXISTS personal_agent_seen(role TEXT PRIMARY KEY,run_rowid INTEGER NOT NULL,seen_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_agent_prompt_inputs(native_id TEXT NOT NULL,prompt_hash TEXT NOT NULL,event_id TEXT NOT NULL,PRIMARY KEY(native_id,prompt_hash));
      CREATE TABLE IF NOT EXISTS personal_agent_operations(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,payload TEXT NOT NULL);`);
    for(const config of configs){
      PersonalRoleSchema.parse(config.role);if(config.nativeId)z.string().uuid().parse(config.nativeId);
      if(config.model!==undefined)z.enum(CLAUDE_MODELS).parse(config.model);
      if(config.effort!==undefined&&config.effort!==null)ModelEffortSchema.parse(config.effort);
      const old=db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(config.role);
      if(old){const prior=parse<AgentRecord>(old);db.prepare('UPDATE personal_agents SET payload=? WHERE role=?').run(JSON.stringify({...prior,...config,nativeId:prior.nativeId,resume:prior.resume,mode:prior.mode,
        model:prior.settingsCustomized?prior.model:config.model??prior.model??'claude-opus-5-5',effort:prior.settingsCustomized?prior.effort:config.effort!==undefined?config.effort:prior.effort??null}),config.role);}
      else {const value:AgentRecord={...config,nativeId:config.nativeId??randomUUID(),resume:config.resume??false,contextVersion:1,mode:'managed',model:config.model??'claude-opus-5-5',effort:config.effort??null};db.prepare('INSERT INTO personal_agents VALUES(?,?,?)').run(config.role,value.nativeId,JSON.stringify(value));}
      const current=this.agent(config.role);db.prepare('INSERT OR IGNORE INTO personal_agent_sessions VALUES(?,?,?,NULL,NULL,NULL)').run(current.nativeId,config.role,this.stamp());
    }
    this.budgets.migrateLegacy();
    // Timer work is no longer a Tutor input. Preserve every real queued event.
    db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE role IN ('tutor','editor') AND type='heartbeat' AND state='queued' AND run_id IS NULL").run();
    for(const row of db.prepare("SELECT payload FROM personal_agent_runs WHERE status='running'").all()){
      const run=parse<PersonalAgentRun>(row);
      if(!(options.ownerAlive??processAlive)(run.ownerPid)){this.budgets.finish(run.attempts?.at(-1)?.id??run.id,null);this.failed(run,new PersonalAgentError('PERSONAL_RUN_INTERRUPTED'),true);}
    }
    // Old heartbeat-only incidents have no human work to reconcile. Keep a live orphan fenced until it exits.
    if(options.oneThread)db.prepare("UPDATE personal_agents SET payload=json_set(payload,'$.mode','managed') WHERE json_extract(payload,'$.mode')='manual'").run();
    // A turn refused before it started ran nothing: it was never uncertain. Its events go back to the queue.
    for(const row of db.prepare("SELECT payload FROM personal_agent_runs WHERE status='uncertain' AND json_extract(payload,'$.error')='NATIVE_OWNED_ELSEWHERE'").all()){
      const run=parse<PersonalAgentRun>(row);run.status='resolved';run.resolution='withdrawn';
      db.prepare('UPDATE personal_agent_runs SET status=?,payload=? WHERE id=?').run('resolved',JSON.stringify(run),run.id);
      db.prepare("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE run_id=? AND state<>'completed'").run(run.id);
    }
    if(options.oneThread){
      for(const row of db.prepare("SELECT payload FROM personal_agent_runs WHERE status='uncertain'").all()){
        const run=parse<PersonalAgentRun>(row);
        // It was refused before it started: nothing ran, so everything it held runs again, your message too.
        if(THREAD_NOT_FREE.includes(run.error??'')&&!this.childAlive(run)){
          db.prepare("UPDATE personal_agent_runs SET status='resolved',payload=? WHERE id=?").run(JSON.stringify({...run,status:'resolved',resolution:'withdrawn',notice:undefined}),run.id);
          db.prepare("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE run_id=? AND state<>'completed'").run(run.id);
        }else if(selfSettled(run.error??'',run.turnKind)&&!this.childAlive(run))this.settle(run);
      }
      // A signal its own policy refuses can never run. After a day it stops counting as waiting.
      const dayAgo=new Date((options.now?.()??Date.now())-24*3_600_000).toISOString();
      for(const row of db.prepare("SELECT id,payload FROM personal_agent_events WHERE state='queued' AND run_id IS NULL AND created_at<?").all(dayAgo) as {id:string;payload:string}[]){
        if(options.eventPolicy?.(JSON.parse(row.payload)))db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE id=?").run(row.id);
      }
    }
    for(const row of db.prepare("SELECT payload FROM personal_agent_runs WHERE status='uncertain'").all()){
      const run=parse<PersonalAgentRun>(row);if(this.heartbeatOnly(run))this.failed(run,new PersonalAgentError('PERSONAL_RUN_INTERRUPTED'),true);
    }
    for(const row of db.prepare("SELECT payload FROM personal_agent_runs WHERE role IN ('tutor','editor') AND status='retrying'").all()){
      const run=parse<PersonalAgentRun>(row);if(this.heartbeatOnly(run)&&!this.childAlive(run))this.failed(run,new PersonalAgentError('PERSONAL_RUN_INTERRUPTED'),true);
    }
    for(const role of this.recoverStaleRetries())this.logWake(role,'retry','owner-exited');
  }
  /** A dead service cannot deliver its retry timer. Retain its receipt and release its events for normal admission. */
  private recoverStaleRetries(role?:PersonalRole):Set<PersonalRole>{
    const recovered=new Set<PersonalRole>(),alive=this.options.ownerAlive??processAlive;
    this.tx(()=>{
      const rows=role?this.db.prepare("SELECT payload FROM personal_agent_runs WHERE status='retrying' AND role=?").all(role)
        :this.db.prepare("SELECT payload FROM personal_agent_runs WHERE status='retrying'").all();
      for(const row of rows){
        const run=parse<PersonalAgentRun>(row),due=Date.parse(run.nextRetryAt??'');
        if(!Number.isFinite(due)||this.clock()-due<=ORPHAN_RETRY_GRACE_MS||this.jobs.has(run.role)||alive(run.ownerPid)||this.childAlive(run)||Boolean(run.childPid&&alive(run.childPid)))continue;
        this.budgets.finish(run.attempts?.at(-1)?.id??run.id,null);
        Object.assign(run,{status:'resolved',resolution:'retry-recovered',finishedAt:this.stamp(),nextRetryAt:null,notice:undefined});
        this.saveRun(run);
        this.db.prepare("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE run_id=? AND state IN ('queued','running')").run(run.id);
        recovered.add(run.role);
      }
    });
    return recovered;
  }
  private queuedSummary(role:PersonalRole){
    const row=this.db.prepare("SELECT count(*) n,min(created_at) oldest FROM personal_agent_events WHERE role=? AND state='queued'").get(role) as {n:number;oldest:string|null};
    return {count:Number(row.n),oldest:row.oldest};
  }
  private lastWakeLog=new Map<PersonalRole,{key:string;at:number}>();
  private logWake(role:PersonalRole,decision:'ran'|'withdrawn'|'held'|'retry',reason:string,queuedCount=this.queuedSummary(role).count){
    const key=`${decision}:${reason}:${queuedCount}`,now=Date.now(),prev=this.lastWakeLog.get(role);
    if((decision==='held'||decision==='retry')&&prev&&prev.key===key&&now-prev.at<60_000)return;
    this.lastWakeLog.set(role,{key,at:now});
    console.log(JSON.stringify({event:'personal-agent-wake',role,decision,reason,queuedCount}));
  }
  /** Read-only ownership inspection. It never releases Desktop or starts a turn. */
  async inspectHold(role:PersonalRole):Promise<void>{
    const work=this.queuedSummary(role);
    const clear=()=>{this.holdOwners.delete(role);this.heldInClaude.delete(role);};
    // The active Board driver owns its process, including a live child. New queued work does not change that owner.
    if(!work.count||this.jobs.has(role)||!this.options.oneThread||!this.options.assertUnowned){clear();return;}
    try{await this.options.assertUnowned(this.agent(role).nativeId);clear();}
    catch(error){
      // The driver may have started while this ownership read was in flight.
      if(this.jobs.has(role)){clear();return;}
      if(!(error instanceof PersonalAgentError)||!THREAD_NOT_FREE.includes(error.code))return;
      this.recordHold(role,error.owner??'unknown');
    }
  }
  private recordHold(role:PersonalRole,owner:string){
    // Owners come from native inspection, never from message text. Bound the public and logged value.
    const safe=['desktop','terminal','unknown','external'].includes(owner)?owner:'unknown';
    const old=this.holdOwners.get(role);
    this.holdOwners.set(role,{owner:safe,since:old?.owner===safe?old.since:this.stamp()});
    if(safe==='desktop')this.heldInClaude.add(role);else this.heldInClaude.delete(role);
  }
  private stamp(){return new Date(this.clock()).toISOString();}
  private tx<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const result=fn();this.db.exec('COMMIT');return result;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  private agent(role:PersonalRole):AgentRecord{
    PersonalRoleSchema.parse(role);const row=this.db.prepare('SELECT payload FROM personal_agents WHERE role=?').get(role);if(!row)throw new PersonalAgentError('PERSONAL_ROLE_NOT_FOUND',404);
    const stored=parse<AgentRecord>(row),agent=this.options.oneThread?{...stored,mode:'managed' as const}:stored,entry=this.options.settings?.(role);if(!entry)return agent;
    if(entry.settings.provider!=='claude'||entry.settings.limits.kind!=='claude')throw new PersonalAgentError('PERSONAL_SETTINGS_INVALID');
    return {...agent,model:entry.settings.model as ClaudeModel,effort:entry.settings.effort,
      turnLimits:{human:entry.settings.limits.human,automatic:entry.settings.limits.automatic},maxBudgetPerDay:entry.settings.limits.maxBudgetPerDay,limitPolicy:entry.settings.limits.policy??'bounded',
      registryEnabled:entry.settings.enabled,settingsVersion:entry.version,schedule:entry.settings.schedule};
  }
  nativeIds(){return (this.db.prepare("SELECT native_id FROM personal_agent_sessions WHERE COALESCE(reason,'')<>'privacy-purge'").all() as {native_id:string}[]).map(r=>r.native_id);}
  currentNativeId(role:PersonalRole){return this.agent(role).nativeId;}
  isPurgedSession(nativeId:string){return Boolean(this.db.prepare("SELECT 1 FROM personal_agent_sessions WHERE native_id=? AND reason='privacy-purge'").get(nativeId));}
  /** True when the role has a registered session. The Skills editor has none until its folder holds a session. */
  hasRole(role:PersonalRole):boolean{return Boolean(this.db.prepare('SELECT 1 FROM personal_agents WHERE role=?').get(role));}
  roleOf(nativeId:string):PersonalRole|null{return (this.db.prepare('SELECT role FROM personal_agents WHERE native_id=?').get(nativeId) as {role:PersonalRole}|undefined)?.role??null;}
  /** #464: every native session each role ever had (current, retired, Board lanes). Card ownership reads only this binding. */
  roleSessions():{nativeId:string;role:PersonalRole}[]{
    return (this.db.prepare('SELECT native_id,role FROM personal_agent_sessions UNION SELECT native_id,role FROM personal_agents').all() as {native_id:string;role:PersonalRole}[]).map(r=>({nativeId:r.native_id,role:r.role}));
  }
  /** #464: the role a native session holds now: the role's bound conversation, or its Board lane while that lane is not retired. */
  holderOf(nativeId:string):PersonalRole|null{
    return this.roleOf(nativeId)??(this.db.prepare(`SELECT a.role FROM personal_agents a WHERE json_extract(a.payload,'$.laneId')=?
      AND NOT EXISTS(SELECT 1 FROM personal_agent_sessions s WHERE s.native_id=? AND s.retired_at IS NOT NULL)`).get(nativeId,nativeId) as {role:PersonalRole}|undefined)?.role??null;
  }
  historicalRoleOf(nativeId:string):PersonalRole|null{return this.roleOf(nativeId)??(this.db.prepare('SELECT role FROM personal_agent_sessions WHERE native_id=?').get(nativeId) as {role:PersonalRole}|undefined)?.role??null;}
  isRetiredConversation(nativeId:string):boolean{
    const role=this.historicalRoleOf(nativeId);if(!role)return false;
    const current=this.agent(role);return Boolean(current.desktopId||current.historyScope==='current')&&current.nativeId!==nativeId;
  }
  ownedNativePids(nativeId:string):Set<number>{
    const role=this.roleOf(nativeId);if(role&&this.options.live?.enabled(role)){const live=this.options.live.pids(nativeId);if(live.size)return live;}
    if(!role||!this.jobs.has(role))return new Set();
    const row=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE role=? AND status='running'").get(role);
    const run=row?parse<PersonalAgentRun>(row):null;
    return run&&run.nativeId===nativeId&&run.ownerId===this.ownerId&&run.ownerPid===process.pid&&run.childPid&&processAlive(run.childPid)?new Set([run.childPid]):new Set();
  }
  recordHumanPrompt(role:PersonalRole,eventId:string,nativeId:string,prompt:string){
    const row=this.db.prepare("SELECT 1 FROM personal_agent_events WHERE id=? AND role=? AND type='human-message' AND source='human' AND state='running'").get(eventId,role);
    if(!row||this.roleOf(nativeId)!==role)throw new PersonalAgentError('PERSONAL_PROMPT_SOURCE_INVALID');
    this.db.prepare('INSERT OR IGNORE INTO personal_agent_prompt_inputs VALUES(?,?,?)').run(nativeId,createHash('sha256').update(prompt.trim()).digest('hex'),eventId);
  }
  /** Render a Board-authored human envelope as its exact saved message, retaining the native message identity. */
  projectMessages(nativeId:string,messages:TranscriptMessage[]):TranscriptMessage[]{
    const role=this.historicalRoleOf(nativeId);if(!role||this.isPurgedSession(nativeId))return this.isPurgedSession(nativeId)?[]:messages;
    const records=this.db.prepare(`SELECT p.prompt_hash,e.payload FROM personal_agent_prompt_inputs p JOIN personal_agent_events e ON e.id=p.event_id
      WHERE p.native_id=? AND e.role=? AND e.type='human-message' AND e.source='human'`).all(nativeId,role) as {prompt_hash:string;payload:string}[];
    // Earlier releases recorded the same human envelope for calendar provenance. Reuse only its exact hash and native run.
    if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='calendar_prompt_sources'").get()){
      records.push(...this.db.prepare(`SELECT p.prompt_hash,e.payload FROM calendar_prompt_sources p JOIN personal_agent_events e ON p.turn_id='personal:'||e.id
        JOIN personal_agent_runs r ON r.id=e.run_id WHERE e.role=? AND e.type='human-message' AND e.source='human'
        AND json_extract(r.payload,'$.nativeId')=?`).all(role,nativeId) as {prompt_hash:string;payload:string}[]);
    }
    const known=new Map(records.map(r=>[r.prompt_hash,parse<PersonalEventInput>(r).payload.text]));
    return messages.map(message=>{
      if(message.role==='assistant')return message;
      const text=known.get(createHash('sha256').update(message.text.trim()).digest('hex'));
      if(typeof text==='string')return {...message,role:'user',text,activity:undefined};
      if(message.text.startsWith(`<task-notification>\n[Master Board ${role} turn]`))return {...message,role:'system',activity:{type:'system',title:PERSONAL_ROLE_LABEL[role]+' background input'}};
      return message;
    });
  }
  private saveAgent(saved:AgentRecord){const agent=this.options.oneThread?{...saved,mode:'managed' as const}:saved;this.db.prepare('UPDATE personal_agents SET native_id=?,payload=? WHERE role=?').run(agent.nativeId,JSON.stringify(agent),agent.role);}
  /** Desktop can hold the role's own conversation for days. Background events then run in a
   * Board-owned lane conversation in the same directory, so the role stays on. Call inside a transaction. */
  private laneAgent(agent:AgentRecord):AgentRecord{
    const retired=agent.laneId&&this.db.prepare('SELECT 1 FROM personal_agent_sessions WHERE native_id=? AND retired_at IS NOT NULL').get(agent.laneId);
    if(!agent.laneId||retired){
      const laneId=randomUUID();
      this.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,?,?)').run(laneId,agent.role,this.stamp(),agent.nativeId,'background-lane');
      agent={...agent,laneId,laneResume:false};this.saveAgent(agent);
    }
    return {...agent,nativeId:agent.laneId!,resume:agent.laneResume??false};
  }
  private markResumed(role:PersonalRole,run:PersonalAgentRun){const agent=this.agent(role);this.saveAgent(run.lane?{...agent,laneResume:true}:{...agent,resume:true});}
  private events(role:PersonalRole,limit=100):PersonalEvent[]{return (this.db.prepare('SELECT * FROM personal_agent_events WHERE role=? ORDER BY rowid DESC LIMIT ?').all(role,limit) as any[]).reverse().map(r=>({...parse<PersonalEventInput>(r),id:r.id,role:r.role,state:r.state,createdAt:r.created_at,runId:r.run_id,...(r.state==='queued'?{sourcePolicyError:this.options.eventPolicy?.(parse<PersonalEventInput>(r))??null}:{})}));}
  private runs(role:PersonalRole):PersonalAgentRun[]{return this.db.prepare('SELECT payload FROM personal_agent_runs WHERE role=? ORDER BY rowid DESC LIMIT 30').all(role).map(r=>parse<PersonalAgentRun>(r));}
  /** #464: Claude Desktop holds this role's thread, so its queued events wait and no Board turn runs. */
  heldInClaudeDesktop(role:PersonalRole){return this.heldInClaude.has(role)&&!this.jobs.has(role);}
  /** The agent says it: this much has waited for Claude Desktop to let go of its thread, since this time. */
  private waitingForClaude(role:PersonalRole){
    if(!this.heldInClaude.has(role))return null;
    const work=this.queuedWork(role).filter(event=>event.type!=='compact');
    return work.length?{since:work[0].created,count:work.length}:null;
  }
  private conversationInbox(role:PersonalRole):NonNullable<PersonalAgentSnapshot['inbox']>{
    const seen=this.db.prepare('SELECT run_rowid,seen_at FROM personal_agent_seen WHERE role=?').get(role) as {run_rowid:number;seen_at:string}|undefined;
    // The background lane belongs to the current conversation: its replies are the role's latest word too.
    const active=this.agent(role),scope=active.historyScope==='current'?` AND json_extract(r.payload,'$.nativeId') IN (?,?)`:'';
    const params=active.historyScope==='current'?[role,active.nativeId,active.laneId??active.nativeId]:[role];
    const visible=`r.role=?${scope} AND r.status='completed' AND length(trim(COALESCE(json_extract(r.payload,'$.reply'),'')))>0
      AND NOT EXISTS(SELECT 1 FROM personal_agent_sessions s WHERE s.native_id=json_extract(r.payload,'$.nativeId') AND s.reason='privacy-purge')`;
    const row=this.db.prepare(`SELECT r.payload FROM personal_agent_runs r WHERE ${visible} ORDER BY r.rowid DESC LIMIT 1`).get(...params);
    const reply=row?parse<PersonalAgentRun>(row):null;
    const count=this.db.prepare(`SELECT count(*) n FROM personal_agent_runs r WHERE ${visible} AND r.rowid>?`).get(...params,seen?.run_rowid??0) as {n:number};
    return {unseenCount:Number(count.n),latestReply:reply?{runId:reply.id,nativeId:reply.nativeId,at:reply.finishedAt??reply.startedAt,text:reply.reply}:null,seenAt:seen?.seen_at??null};
  }
  /** Mark only the completed reply actually displayed. Older tabs cannot hide newer replies. */
  seen(role:PersonalRole,raw:unknown):PersonalAgentSnapshot{
    this.agent(role);const v=z.object({runId:z.string().uuid()}).strict().parse(raw);
    this.tx(()=>{
      const row=this.db.prepare(`SELECT r.rowid AS sequence FROM personal_agent_runs r WHERE r.id=? AND r.role=? AND r.status='completed'
        AND length(trim(COALESCE(json_extract(r.payload,'$.reply'),'')))>0
        AND NOT EXISTS(SELECT 1 FROM personal_agent_sessions s WHERE s.native_id=json_extract(r.payload,'$.nativeId') AND s.reason='privacy-purge')`).get(v.runId,role) as {sequence:number}|undefined;
      if(!row)throw new PersonalAgentError('PERSONAL_REPLY_NOT_FOUND',404);
      this.db.prepare(`INSERT INTO personal_agent_seen VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET
        run_rowid=excluded.run_rowid,seen_at=excluded.seen_at WHERE excluded.run_rowid>personal_agent_seen.run_rowid`).run(role,row.sequence,this.stamp());
    });return this.snapshot(role);
  }
  snapshot(role:PersonalRole):PersonalAgentSnapshot{
    const agent=this.agent(role),runs=this.runs(role).filter(run=>agent.historyScope!=='current'||run.nativeId===agent.nativeId),running=runs.find(r=>r.status==='running'),uncertain=runs.some(r=>r.status==='uncertain'),retry=runs.find(r=>r.status==='retrying');
    const enabled=this.enabled&&agent.registryEnabled!==false;
    const queue=this.queuedSummary(role),owner=this.holdOwners.get(role),hold=owner&&queue.oldest?{...owner,queuedCount:queue.count,oldestQueuedAt:queue.oldest,oldestAgeMs:Math.max(0,this.clock()-Date.parse(queue.oldest))}:null;
    return {role,mode:agent.mode,nativeId:agent.nativeId,desktopId:agent.desktopId,historyScope:agent.historyScope??'all',enabled,model:agent.model,effort:agent.effort,settingsVersion:agent.settingsVersion,limitPolicy:agent.limitPolicy??'bounded',
      filter:this.filterStats(role),usageHold:this.options.usageHold?.()??null,
      waitsForClaude:this.waitingForClaude(role),hold,
      budget:this.budgets.snapshot(role,agent.maxBudgetPerDay??null,this.clock()),
      retry:retry?{runId:retry.id,nextAt:retry.nextRetryAt??null,attempt:retry.attempts?.length??1,maxAttempts:retry.maxAttempts??3}:null,
      status:running?'running':agent.mode==='manual'?'manual':uncertain?'uncertain':!enabled?'disabled':hold?'held':'idle',
      nextWakeAt:enabled&&isScheduledRole(role)?(agent.schedule?nextScheduledAt(agent.schedule,this.clock()):new Date((Math.floor(this.clock()/HEARTBEAT_MS)+1)*HEARTBEAT_MS).toISOString()):null,
      pendingCount:queue.count,lastRun:runs[0]??null,activeRunId:running?.id??retry?.id??null,events:this.events(role),runs,
      inbox:this.conversationInbox(role),
      sessions:(this.db.prepare("SELECT native_id,created_at,retired_at,reason FROM personal_agent_sessions WHERE role=? AND COALESCE(reason,'')<>'privacy-purge' ORDER BY rowid DESC").all(role) as any[]).filter(r=>agent.historyScope!=='current'||r.native_id===agent.nativeId).map(r=>({nativeId:r.native_id,createdAt:r.created_at,retiredAt:r.retired_at,reason:r.reason}))};
  }
  /** In the order the Board shows them: Coach, Tutor, Skills editor (not the alphabet). */
  all(){return (this.db.prepare('SELECT role FROM personal_agents').all() as {role:PersonalRole}[]).sort((a,b)=>PERSONAL_ROLES.indexOf(a.role)-PERSONAL_ROLES.indexOf(b.role)).map(r=>this.snapshot(r.role));}
  /** Called inside the caller's transaction when delivery must commit with another receipt. */
  enqueueInTransaction(role:PersonalRole,raw:PersonalEventInput):PersonalEvent{
    this.agent(role);return enqueuePersonalEventInTransaction(this.db,role,raw,this.stamp());
  }
  enqueue(role:PersonalRole,event:PersonalEventInput){const receipt=this.tx(()=>this.enqueueInTransaction(role,event));this.notify(role);return receipt;}
  humanMessage(role:PersonalRole,raw:unknown){const v=z.object({requestId:z.string().uuid(),text:z.string().trim().min(1).max(16_000),model3d:ModelExplorerContextSchema.optional()}).strict().parse(raw);
    if(v.model3d&&role!=='tutor')throw new PersonalAgentError('PERSONAL_INVALID_EVENT',400);
    const receipt=this.enqueue(role,{type:'human-message',source:'human',key:v.requestId,payload:{text:v.text,...(v.model3d?{model3d:v.model3d}:{})}});
    this.preemptAutomatic(role);return receipt;
  }
  /** A human message ends a running automatic turn of a live role; its events run again after the reply. */
  private preemptAutomatic(role:PersonalRole){
    if(!this.options.live?.enabled(role))return;
    const row=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE role=? AND status='running'").get(role);
    const run=row?parse<PersonalAgentRun>(row):null;
    if(run&&run.transport==='live'&&run.turnKind==='automatic'&&run.ownerId===this.ownerId&&this.jobs.has(role))this.options.live.preempt(role);
  }
  /** A turn another session started in a live role (SendMessage). Recorded so its reply and cost are visible. Returns false when the day's budget is spent. */
  recordPeerTurn(role:PersonalRole,turn:{nativeId:string;text:string;cost:number|null;usage?:PersonalUsage}):boolean{
    const agent=this.agent(role);
    return this.tx(()=>{
      const id=randomUUID(),attempt=this.attempt(id,1),at=this.stamp();
      attempt.finishedAt=at;attempt.costUsd=turn.cost;attempt.usage=turn.usage;
      const run:PersonalAgentRun={id,role,nativeId:turn.nativeId,eventIds:[],status:'completed',startedAt:at,finishedAt:at,reply:turn.text.slice(0,100_000),error:null,ownerId:this.ownerId,ownerPid:process.pid,childPid:null,
        execution:{model:agent.model,effort:agent.effort,reportedModel:null},turnKind:'peer',transport:'live',attempts:[attempt],maxAttempts:1,nextRetryAt:null};
      this.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(run.id,role,run.status,JSON.stringify(run));
      // The conversation now exists: later processes must resume it, never start it again with --session-id.
      const current=this.agent(role);if(current.nativeId===turn.nativeId&&!current.resume)this.saveAgent({...current,resume:true});
      // An unknown cost counts as one automatic turn cap, so a peer cannot hide spending.
      this.budgets.record(attempt.id,role,turn.cost,agent.turnLimits?.automatic.maxBudgetUsd??1,this.clock(),turn.nativeId,turn.usage);
      const left=this.budgets.snapshot(role,agent.maxBudgetPerDay??null,this.clock()).remainingUsd;
      return left===null||left>=0.01;
    });
  }
  notify(role:PersonalRole){if(this.options.autoPump!==false)void this.pump(role).catch(()=>{});}
  /** Keep a live role reachable between runs: start its process idle when the role is managed, enabled,
   * has budget left today and is not owned elsewhere. The host keeps one process per role. */
  private releasing=new Set<PersonalRole>();
  /** Stop the idle live process for a mode change; no warm start until the change is saved. */
  private async releaseLive(role:PersonalRole){if(!this.options.live?.enabled(role))return;this.releasing.add(role);await this.options.live.release(role);}
  async warmLive(role:PersonalRole):Promise<boolean>{
    const live=this.options.live;if(!live?.warm||!live.enabled(role)||!this.enabled||this.stopped||this.releasing.has(role)||this.jobs.has(role))return false;
    const agent=this.agent(role);if(agent.mode!=='managed'||agent.registryEnabled===false||live.pids(agent.nativeId).size)return false;
    const budget=this.budgets.snapshot(role,agent.maxBudgetPerDay??null,this.clock());
    if(budget.remainingUsd!==null&&budget.remainingUsd<0.01)return false;
    try{await this.options.assertUnowned?.(agent.nativeId);}catch{return false;}
    // Re-read eligibility right before the spawn: a mode change, disable, new identity or spent budget cancels it.
    const eligible=()=>{
      if(this.stopped||this.releasing.has(role))return false;
      const now=this.agent(role);if(now.mode!=='managed'||now.registryEnabled===false||now.nativeId!==agent.nativeId)return false;
      const left=this.budgets.snapshot(role,now.maxBudgetPerDay??null,this.clock()).remainingUsd;return left===null||left>=0.01;
    };
    if(!eligible())return false;
    const started=await live.warm({role,directory:agent.directory,nativeId:agent.nativeId,resume:agent.resume,model:agent.model,effort:agent.effort,
      limitPolicy:agent.limitPolicy??'bounded',dailyCapUsd:budget.remainingUsd===null?null:Math.max(0.01,budget.remainingUsd),budgetDay:budget.day},eligible).catch(()=>false);
    // A host that could not check at spawn time: stop a process that is no longer allowed.
    if(started&&!eligible()){await live.release(role).catch(()=>{});return false;}
    return started;
  }
  private warmAll(){for(const a of this.all())void this.warmLive(a.role);}
  start(){if(!this.enabled||this.timer)return;this.tick();this.timer=setInterval(()=>this.tick(),30_000).unref();for(const a of this.all())this.notify(a.role);}
  /**
   * #418: the slot is taken in the same transaction that queues its heartbeat (its start row), so a stop or a busy
   * database never loses it. An install hold does not stop the queueing: it stops the claim, and the run starts after.
   */
  tick(){if(!this.enabled||this.stopped)return;if(!this.options.held?.())this.warmAll();const at=this.clock(),slept=this.previousTick>0&&at-this.previousTick>5*60000&&this.previousTick;this.previousTick=at;
    for(const a of this.all())if(a.enabled){const agent=this.agent(a.role);
      if(isScheduledRole(a.role))try{this.tx(()=>{const slot=agent.schedule?this.schedules.due(a.role,agent.schedule,at,slept):String(Math.floor(at/HEARTBEAT_MS));if(slot!==null)this.enqueueInTransaction(a.role,{type:'heartbeat',source:'heartbeat',key:slot,payload:{slot}});});}catch{/* Busy: the slot stays untaken; the next tick tries it. */}
      this.notify(a.role);}}
  private attempt(runId:string,n:number):PersonalRunAttempt{
    return {id:runId+':'+n,number:n,startedAt:this.stamp(),finishedAt:null,childPid:null,error:null,diagnostic:null,costUsd:null};
  }
  private saveRun(run:PersonalAgentRun){this.db.prepare('UPDATE personal_agent_runs SET status=?,payload=? WHERE id=?').run(run.status,JSON.stringify(run),run.id);}
  private runEvents(run:PersonalAgentRun):PersonalEvent[]{return (this.db.prepare('SELECT * FROM personal_agent_events WHERE run_id=? ORDER BY rowid').all(run.id) as any[]).map(r=>({...parse<PersonalEventInput>(r),id:r.id,role:r.role,state:r.state,createdAt:r.created_at,runId:r.run_id}));}
  private heartbeatOnly(run:PersonalAgentRun){const events=this.runEvents(run);return events.length>0&&events.every(e=>e.type==='heartbeat');}
  private childAlive(run:PersonalAgentRun){
    // A live process outlives its turns: only an in-flight turn counts as a running child.
    if(run.transport==='live')return run.ownerId===this.ownerId&&Boolean(this.options.live?.active(run.id));
    return Boolean(run.childPid&&(this.options.ownerAlive??processAlive)(run.childPid));
  }
  private claim(role:PersonalRole):{agent:AgentRecord;run:PersonalAgentRun;events:PersonalEvent[]}|null{
    return this.tx(()=>{
      if(this.humanHolds.has(role)||this.options.held?.())return null;
      // A wait for the thread is no reason for his own act to wait: it is the one thing that can end that wait.
      if((this.heldUntil.get(role)??0)>this.clock()&&!this.humanAct(this.queuedWork(role)))return null;
      let agent=this.agent(role);if(agent.registryEnabled===false||this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status IN ('running','uncertain')").get(role))return null;
      const lane=agent.mode==='manual';if(lane)agent=this.laneAgent(agent);
      let pending=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE role=? AND status='retrying' ORDER BY rowid LIMIT 1").get(role);
      if(pending&&this.runEvents(parse<PersonalAgentRun>(pending)).some(e=>e.state!=='completed'&&this.options.eventPolicy?.(e)))pending=undefined;
      // An event the Desktop conversation has taken through its inbox stays with it until the lease ends: one event, one consumer.
      const rows=(this.db.prepare("SELECT * FROM personal_agent_events WHERE role=? AND state='queued' AND run_id IS NULL AND id NOT IN (SELECT event_id FROM personal_event_leases WHERE until_ms>?) ORDER BY CASE WHEN type='human-message' THEN 0 WHEN type='reader-observations' THEN 2 WHEN type='compact' THEN 3 ELSE 1 END,rowid").all(role,this.clock()) as any[])
        .filter(row=>!this.options.eventPolicy?.(parse<PersonalEventInput>(row))&&!(lane&&row.type==='human-message')).slice(0,role==='tutor'?20:16);/* Explicit: only the Tutor takes 20 events a turn. The Coach and the Skills editor take 16. */
      if(pending){
        const run=parse<PersonalAgentRun>(pending);
        if(this.childAlive(run)||Boolean(run.ownerId!==this.ownerId&&run.childPid&&(this.options.ownerAlive??processAlive)(run.childPid)))return null;
        if(Boolean(run.lane)!==lane){
          // The role changed hands since this run failed: its events go back to the queue for the current conversation.
          run.status='resolved';run.resolution='withdrawn';run.finishedAt=this.stamp();run.nextRetryAt=null;this.saveRun(run);
          this.db.prepare("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE run_id=? AND state<>'completed'").run(run.id);return null;
        }
        if(!isScheduledRole(role)&&this.heartbeatOnly(run)){
          run.status='resolved';run.resolution='heartbeat-replaced';run.finishedAt=this.stamp();run.nextRetryAt=null;this.saveRun(run);
          this.db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE run_id=?").run(run.id);return null;
        }
        if(this.runEvents(run).every(e=>e.state==='completed')){run.status='resolved';run.finishedAt=this.stamp();run.nextRetryAt=null;this.saveRun(run);return null;}
        if(run.resolution==='interrupted'){
          // Only disposable heartbeat work is parked here after an unknown interruption.
          run.status='resolved';run.resolution='heartbeat-replaced';run.finishedAt=this.stamp();run.nextRetryAt=null;this.saveRun(run);
          this.db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE run_id=?").run(run.id);
          return null;
        }
        // A new human message gets the next available turn before a failed automatic mission.
        if(!(rows[0]?.type==='human-message'&&run.turnKind==='automatic')){
          if(run.nextRetryAt&&Date.parse(run.nextRetryAt)>this.clock())return null;
          this.execution.assertPersonalAvailable(agent.nativeId);
          const attempt=this.attempt(run.id,(run.attempts?.length??1)+1),limits={...(run.limits??agent.turnLimits?.[run.turnKind==='human'?'human':'automatic']??{maxBudgetUsd:1,maxTurns:20,maxTimeMs:180_000})};
          const nativePolicy=agent.limitPolicy==='native',cap=this.budgets.reserve(attempt.id,role,nativePolicy?null:limits.maxBudgetUsd,agent.maxBudgetPerDay??null,this.clock());
          if(cap===null)return null;if(!nativePolicy)limits.maxBudgetUsd=cap;attempt.limits=nativePolicy?undefined:limits;run.limitPolicy=nativePolicy?'native':'bounded';run.limits=attempt.limits;
          Object.assign(run,{status:'running',ownerId:this.ownerId,ownerPid:process.pid,childPid:null,nextRetryAt:null,finishedAt:null,transport:!lane&&this.options.live?.enabled(role)?'live':undefined});
          (run.attempts??=[]).push(attempt);this.saveRun(run);
          this.db.prepare("UPDATE personal_agent_events SET state='running' WHERE run_id=? AND state='queued'").run(run.id);
          return {agent:{...agent,model:run.execution!.model as ClaudeModel,effort:run.execution!.effort,...limits},run,events:this.runEvents(run).filter(e=>e.state!=='completed')};
        }
      }
      if(!rows.length)return null;let size=0;
      if(rows[0].type!=='human-message'&&Number((this.db.prepare('SELECT until_ms FROM personal_signal_wait WHERE role=?').get(role) as {until_ms:number}|undefined)?.until_ms??0)>this.clock())return null;
      // A wake comes first, and then the thread is not idle any more.
      if(rows.length>1)for(const row of rows.filter(r=>r.type==='compact'))this.db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE id=?").run(row.id);
      const compact=rows[0].type==='compact';
      const readerBatch=role==='tutor'&&rows[0].type==='reader-observations';
      // Source text stays in the filtered batch store. The prompt carries up to
      // 20 batch references and small observation previews, not twenty transcripts.
      const selected=rows[0].type==='human-message'||compact?[rows[0]]:readerBatch?rows.filter(r=>r.type==='reader-observations'):rows.filter(r=>{if(r.type==='compact')return false;size+=r.payload.length;return size<=48_000;});
      if(!selected.length)throw new PersonalAgentError('PERSONAL_EVENT_TOO_LARGE');
      this.execution.assertPersonalAvailable(agent.nativeId);
      const turnKind:RoleTurnKind=selected[0].type==='human-message'?'human':'automatic';
      const limits={...(agent.turnLimits?.[turnKind]??{maxTimeMs:agent.maxTimeMs??180_000,maxBudgetUsd:agent.maxBudgetUsd??1,maxTurns:agent.maxTurns??20})};
      const nativePolicy=agent.limitPolicy==='native';
      const id=randomUUID(),attempt=this.attempt(id,1),cap=this.budgets.reserve(attempt.id,role,nativePolicy?null:limits.maxBudgetUsd,agent.maxBudgetPerDay??null,this.clock());if(cap===null)return null;if(!nativePolicy)limits.maxBudgetUsd=cap;attempt.limits=nativePolicy?undefined:limits;
      let rotation:PersonalAgentRun['rotation'];
      let reason=lane?null:agent.rotationPending??(agent.resume&&!agent.contextVersion?'legacy-context':null);
      if(reason&&['context-limit','turn-cost','legacy-context'].includes(reason)){agent={...agent,rotationPending:null,contextVersion:1};this.saveAgent(agent);reason=null;}
      if(reason&&!pending){
        rotation={fromNativeId:agent.nativeId,reason};
        const nativeId=randomUUID();this.execution.assertPersonalAvailable(nativeId);
        this.db.prepare('UPDATE personal_agent_sessions SET retired_at=? WHERE native_id=?').run(this.stamp(),agent.nativeId);
        this.db.prepare('INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,?,?)').run(nativeId,role,this.stamp(),agent.nativeId,reason);
        agent={...agent,nativeId,resume:false,contextVersion:1,rotationPending:null};this.saveAgent(agent);
      }
      const run:PersonalAgentRun={id,role,nativeId:agent.nativeId,eventIds:selected.map(r=>r.id),writeLink:'run-id',status:'running',startedAt:this.stamp(),finishedAt:null,reply:'',error:null,ownerId:this.ownerId,ownerPid:process.pid,childPid:null,execution:{model:agent.model,effort:agent.effort,reportedModel:null},settingsVersion:agent.settingsVersion,turnKind,limits:attempt.limits,limitPolicy:nativePolicy?'native':'bounded',attempts:[attempt],maxAttempts:3,nextRetryAt:null,...(rotation?{rotation}:{}),...(lane?{lane:true}:this.options.live?.enabled(role)?{transport:'live' as const}:{})};
      this.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(run.id,role,run.status,JSON.stringify(run));
      for(const row of selected)this.db.prepare("UPDATE personal_agent_events SET state='running',run_id=? WHERE id=? AND state='queued'").run(run.id,row.id);
      return {agent:{...agent,...limits},run,events:this.runEvents(run)};
    });
  }
  private compactionRun(run:PersonalAgentRun){return this.runEvents(run).some(event=>event.type==='compact');}
  private owned(run:PersonalAgentRun){const row=this.db.prepare('SELECT payload FROM personal_agent_runs WHERE id=? AND status=?').get(run.id,'running');return row&&parse<PersonalAgentRun>(row).ownerId===run.ownerId;}
  private failed(run:PersonalAgentRun,error:unknown,interrupted=false){
    this.tx(()=>{
      const row=this.db.prepare('SELECT payload FROM personal_agent_runs WHERE id=?').get(run.id);if(!row)return;
      const current=parse<PersonalAgentRun>(row);if(current.ownerId!==run.ownerId||!['running','retrying','uncertain'].includes(current.status))return;
      const code=error instanceof PersonalAgentError?error.code:
        typeof (error as any)?.code==='string'&&/^[A-Z_]{4,80}$/.test((error as any).code)?(error as any).code:'PERSONAL_NATIVE_FAILED';
      const diagnostic=error instanceof PersonalAgentError?error.diagnostic??null:null;
      const attempt=run.attempts?.at(-1);if(attempt&&current.status==='running'){attempt.error=code;attempt.diagnostic=diagnostic;attempt.finishedAt=this.stamp();}
      run.error=code;run.diagnostic=diagnostic;run.finishedAt=this.stamp();run.nextRetryAt=null;
      const alive=this.childAlive(run),heartbeat=this.heartbeatOnly(run);
      const unsafe=interrupted||this.stopped||['PERSONAL_RUN_STOPPED','PERSONAL_RUN_INTERRUPTED','PERSONAL_OWNER_CHANGED','PERSONAL_NATIVE_ID_CHANGED','NATIVE_OWNER_UNCERTAIN'].includes(code);
      const transient=!unsafe&&code!=='PERSONAL_TURN_BUDGET'&&code!=='PERSONAL_PLAN_LIMIT';
      // The thread did not change. The next check decides again, and nothing needs you.
      if(this.compactionRun(run)){
        run.status='resolved';run.resolution='compaction-stopped';run.error=null;run.diagnostic=null;this.saveRun(run);
        this.db.prepare("UPDATE personal_agent_events SET state='superseded' WHERE run_id=? AND state<>'completed'").run(run.id);
        return;
      }
      if(code==='PERSONAL_RUN_PREEMPTED'||code==='PERSONAL_TURN_WITHDRAWN'){
        // Preempted: started, interrupted for a human message; its events run again with a notice.
        // Withdrawn: never started in the live process, so its events run again as they are.
        run.status='resolved';run.resolution=code==='PERSONAL_RUN_PREEMPTED'?'preempted':'withdrawn';this.saveRun(run);
        this.db.prepare("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE run_id=? AND state<>'completed'").run(run.id);
        return;
      }
      // One thread: your Stop is your decision, and an automatic turn that spent its budget ends there. The conversation holds
      // what happened, so neither blocks the next message or waits for a click.
      if(this.options.oneThread&&!alive&&!this.stopped&&selfSettled(code,run.turnKind)){this.settle(run);return;}
      if(heartbeat&&unsafe&&alive){run.status='retrying';run.resolution='interrupted';}
      else if(transient&&!alive&&(run.attempts?.length??1)<3){
        run.status='retrying';run.childPid=null;run.finishedAt=null;
        const delay=(this.options.retryDelaysMs??[5000,20000])[(run.attempts?.length??1)-1];
        run.nextRetryAt=new Date(this.clock()+delay).toISOString();
      }else if(heartbeat&&!alive){run.status='resolved';run.resolution='heartbeat-replaced';}
      else if(heartbeat){run.status='retrying';run.resolution='interrupted';}
      else{
        run.status='uncertain';if(unsafe)run.resolution='interrupted';
        const cause=diagnostic?.limitReached?'limite '+({time:'de temps',cost:'de coût',steps:'d’étapes'}[diagnostic.limitReached]):diagnostic?.exitCode!==null&&diagnostic?.exitCode!==undefined?'sortie '+diagnostic.exitCode:code;
        run.notice={runId:run.id,action:unsafe||alive?'inspect':'retry',message:unsafe||alive?'Tour interrompu : vérifier son résultat avant de le reprendre.':`Échec après ${run.attempts?.length??1} essais : ${cause}.`};
      }
      this.saveRun(run);
      this.db.prepare('UPDATE personal_agent_events SET state=? WHERE run_id=? AND state<>?').run(run.status==='retrying'?'queued':run.status==='resolved'?'superseded':'uncertain',run.id,'completed');
    });
  }
  /**
   * Opening a role in Claude Desktop is a normal move, not a failure. The role follows: Desktop keeps the chat and the
   * background lane keeps the work going, until "Bring here". Any other holder (for example a process that a Board
   * restart has not reaped yet) is waited for, and the turn tries again.
   */
  get oneThread(){return Boolean(this.options.oneThread);}
  private filtering=new Set<PersonalRole>();
  private humanHolds=new Map<PersonalRole,number>();
  /** Claude Desktop holds this role's thread, as of the last look. What waits for it is said on the agent. */
  private heldInClaude=new Set<PersonalRole>();
  /** Until when his own act allows a Desktop session to close: his message has no limit, an answer one minute. 0: none of this is his act. */
  private closeUntil(events:{type:string;created:string}[]){
    return Math.max(0,...events.map(event=>event.type==='human-message'?Infinity:HUMAN_ANSWERS.has(event.type)?Date.parse(event.created)+HUMAN_ACTION_MS:0));
  }
  private humanAct(events:{type:string;created:string}[]){return this.clock()<=this.closeUntil(events);}
  private queuedWork(role:PersonalRole){
    return (this.db.prepare("SELECT type,created_at,payload FROM personal_agent_events WHERE role=? AND state='queued' AND run_id IS NULL AND id NOT IN (SELECT event_id FROM personal_event_leases WHERE until_ms>?) ORDER BY rowid").all(role,this.clock()) as {type:string;created_at:string;payload:string}[])
      .filter(row=>!this.options.eventPolicy?.(JSON.parse(row.payload))).map(row=>({type:row.type,created:row.created_at}));
  }
  /**
   * Whether an automatic wake must wait for the thread. It looks before it claims: while Desktop holds the thread nothing runs,
   * so nothing is recorded as a run, however long that lasts. Anything else about the thread is decided after the claim.
   */
  private async waitsForThread(role:PersonalRole):Promise<boolean>{
    if(!this.options.oneThread||!this.options.assertUnowned||this.agent(role).registryEnabled===false)return false;
    const work=this.queuedWork(role);
    if(!work.length){this.heldInClaude.delete(role);return false;}
    if(this.humanAct(work))return false;
    if((this.heldUntil.get(role)??0)>this.clock())return true;
    try{await this.options.assertUnowned(this.agent(role).nativeId);}
    catch(error){
      if(!(error instanceof PersonalAgentError)||!THREAD_NOT_FREE.includes(error.code))return false;
      if(error.owner==='desktop')this.heldInClaude.add(role);else this.heldInClaude.delete(role);
      this.heldElsewhere(role,error.owner??'unknown');
      return true;
    }
    this.heldInClaude.delete(role);this.holdOwners.delete(role);
    return false;
  }
  /** Each queued signal is read once by the triage agent. A failed triage wakes the role: it never loses a signal. */
  private async filterQueued(role:PersonalRole){
    const filter=this.options.wakeFilter;if(!filter)return;
    const queued=(this.db.prepare("SELECT id,type,source,payload FROM personal_agent_events WHERE role=? AND state='queued' AND run_id IS NULL AND id NOT IN (SELECT event_id FROM personal_event_filter) ORDER BY rowid LIMIT 40").all(role) as {id:string;type:string;source:string;payload:string}[])
      .filter(row=>!this.options.eventPolicy?.(JSON.parse(row.payload)));
    const always=(row:{type:string;payload:string})=>NEVER_FILTERED.has(row.type)||isScheduledSlot(row.type,JSON.parse(row.payload).payload);
    const rows=queued.filter(row=>!always(row));
    // What always wakes is still one decision in the log. Your own message and a compaction are not signals.
    let decisions:FilterDecision[]=queued.filter(row=>always(row)&&row.type!=='human-message'&&row.type!=='compact').map(row=>({id:row.id,wake:true,reason:alwaysWakes(row.type)}));
    if(rows.length){
      const last=this.runs(role).find(run=>run.status==='completed')?.finishedAt,silent=!last||this.clock()-Date.parse(last)>FILTER_MAX_SILENCE_MS;
      const asked=rows.filter(row=>!(row.type==='heartbeat'&&silent));
      this.filtering.add(role);
      const agent=this.agent(role);
      decisions=[...decisions,...rows.filter(row=>!asked.includes(row)).map(row=>({id:row.id,wake:true,reason:'No turn for over 12 hours.'}))];
      try{if(asked.length)decisions=[...decisions,...await filter(role,asked.map(row=>({id:row.id,type:row.type,source:row.source,payload:JSON.parse(row.payload).payload})),{model:agent.model,directory:agent.directory})];}
      catch{decisions=[...decisions.filter(item=>!asked.some(row=>row.id===item.id)),...asked.map(row=>({id:row.id,wake:true,reason:'The triage failed, so the event wakes the role.'}))];}
      finally{this.filtering.delete(role);}
    }
    if(!decisions.length)return;
    this.tx(()=>{for(const decision of decisions){
      this.db.prepare('INSERT OR IGNORE INTO personal_event_filter VALUES(?,?,?,?,?)').run(decision.id,role,decision.wake?1:0,decision.reason,this.stamp());
      if(!decision.wake)this.db.prepare("UPDATE personal_agent_events SET state='filtered' WHERE id=? AND state='queued' AND run_id IS NULL").run(decision.id);
    }});
  }
  /** What the triage agent did in the last 24 hours. */
  filterStats(role:PersonalRole){
    const since=new Date(this.clock()-24*60*60*1000).toISOString();
    const rows=this.db.prepare('SELECT f.wake,f.reason,f.at,e.type FROM personal_event_filter f LEFT JOIN personal_agent_events e ON e.id=f.event_id WHERE f.role=? AND f.at>? ORDER BY f.at DESC,f.rowid DESC').all(role,since) as {wake:number;reason:string;at:string;type:string|null}[];
    return {woke:rows.filter(row=>row.wake).length,skipped:rows.filter(row=>!row.wake).length,lastSkipped:rows.find(row=>!row.wake)?.reason??null,
      recent:rows.slice(0,12).map(row=>({at:row.at,type:row.type,wake:Boolean(row.wake),reason:row.reason}))};
  }
  /**
   * Every few minutes. What waited for a free thread or a usage reset runs. A role idle for long compacts, once per idle
   * stretch and hour, never during a turn, with work queued, or while a card or a job waits for its answer.
   */
  async tend(role:PersonalRole){
    if(!this.enabled||this.stopped)return;
    this.notify(role);
    const compaction=this.options.compaction;if(!compaction)return;
    const agent=this.agent(role);
    if(agent.registryEnabled===false||agent.mode!=='managed'||!agent.resume||this.jobs.has(role)||this.filtering.has(role)||this.humanHolds.has(role)||this.options.usageHold?.())return;
    const busy=()=>Boolean(this.jobs.has(role)||this.db.prepare("SELECT 1 FROM personal_agent_events WHERE role=? AND state IN ('queued','running') LIMIT 1").get(role)||this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying','uncertain') LIMIT 1").get(role));
    if(busy())return;
    const thread=await compaction.thread(agent.directory,agent.nativeId);
    if(!needsCompaction(thread)||await compaction.waits(agent.nativeId)||busy()||this.humanHolds.has(role))return;
    this.enqueue(role,{type:'compact',source:'board-compact',key:`${agent.nativeId}:${thread!.mtimeMs}:${Math.floor(this.clock()/3_600_000)}`,payload:{contextTokens:thread!.contextTokens}});
  }
  private heldElsewhere(role:PersonalRole,owner:string){
    this.recordHold(role,owner);
    if(owner==='desktop'&&!this.options.oneThread){const agent=this.agent(role);if(agent.mode==='managed')this.saveAgent({...agent,mode:'manual'});if(!this.stopped&&this.options.autoPump!==false)this.notify(role);return;}
    this.heldUntil.set(role,this.clock()+HELD_RETRY_MS);
    if(!this.stopped&&this.options.autoPump!==false)setTimeout(()=>this.notify(role),HELD_RETRY_MS+50).unref();
  }
  private scheduleRetry(role:PersonalRole){
    const old=this.retries.get(role);if(old)clearTimeout(old);this.retries.delete(role);
    if(this.stopped||this.options.autoPump===false)return;
    const agent=this.agent(role);if(agent.registryEnabled===false)return;
    const run=this.runs(role).find(r=>r.status==='retrying');if(!run)return;
    const budget=this.budgets.snapshot(role,agent.maxBudgetPerDay??null,this.clock());
    const delay=budget.remainingUsd!==null&&budget.remainingUsd<0.01?Math.max(1000,Date.parse(budget.nextResetAt)-this.clock()):run.nextRetryAt?Math.max(10,Date.parse(run.nextRetryAt)-this.clock()):30000;
    this.retries.set(role,setTimeout(()=>{this.retries.delete(role);this.notify(role);},delay).unref());
  }
  /** Near a plan limit only your message runs. */
  private usageHeld(role:PersonalRole){return Boolean(this.options.usageHold?.())&&!this.db.prepare("SELECT 1 FROM personal_agent_events WHERE role=? AND state='queued' AND type='human-message' LIMIT 1").get(role);}
  async pump(role:PersonalRole):Promise<void>{
    if(!this.enabled||this.stopped||this.jobs.has(role)||this.filtering.has(role)||this.humanHolds.has(role))return;
    this.recoverStaleRetries(role);
    if(this.usageHeld(role)){if(this.queuedSummary(role).count)this.logWake(role,'held','usage-limit');return;}
    await this.filterQueued(role);
    if(this.stopped||this.jobs.has(role))return;
    // The triage has just read the plan's limits.
    if(this.usageHeld(role)){if(this.queuedSummary(role).count)this.logWake(role,'held','usage-limit');return;}
    if(await this.waitsForThread(role)){this.logWake(role,'held',this.holdOwners.get(role)?.owner??'thread-busy');return;}
    if(this.stopped||this.jobs.has(role)||this.humanHolds.has(role))return;
    const queuedCount=this.queuedSummary(role).count;
    const held=this.claim(role);if(!held){this.scheduleRetry(role);if(queuedCount)this.logWake(role,this.runs(role).some(run=>run.status==='retrying')?'retry':'held','admission-wait',queuedCount);return;}
    const {agent,run,events}=held,controller=new AbortController(),attempt=run.attempts!.at(-1)!;
    let inputLease:ManagedInputLease|undefined,revokeOnAbort:(()=>void)|undefined;
    let cost:number|null=null,invoked=false,failure:unknown=null,heldBy:string|null=null,desktopWatch:ReturnType<typeof setInterval>|undefined;
    const nativePolicy=run.limitPolicy==='native';let leaseTimer:ReturnType<typeof setInterval>|undefined;
    const timer=nativePolicy?null:setTimeout(()=>controller.abort(new PersonalAgentError('PERSONAL_TURN_BUDGET')),agent.maxTimeMs??180_000).unref();
    const work=Promise.resolve().then(async()=>{
      if(run.rotation)await this.options.assertUnowned?.(run.rotation.fromNativeId);
      try{await this.options.assertUnowned?.(agent.nativeId);}
      catch(error){
        // Nothing ran in any of these: the events wait in the queue, and no incident shows.
        if(!(error instanceof PersonalAgentError)||!THREAD_NOT_FREE.includes(error.code))throw error;
        // Only his own act closes a Desktop session. An automatic wake waits for the thread.
        const closeUntil=this.closeUntil(events.map(event=>({type:event.type,created:event.createdAt})));
        const freed=error.owner==='desktop'&&this.clock()<=closeUntil&&await this.options.releaseDesktop?.(agent.nativeId,true,closeUntil);
        // Not free yet (a reply is running there): nothing ran, so this is no incident. The events wait in the queue.
        if(!freed){
          heldBy=error.owner??'unknown';
          if(heldBy==='desktop')this.heldInClaude.add(role);
          throw new PersonalAgentError('PERSONAL_TURN_WITHDRAWN');
        }
      }
      inputLease=await this.options.prepareInput?.(run,nativePolicy?null:agent.maxTimeMs??180_000);
      if(nativePolicy&&inputLease?.renew)leaseTimer=setInterval(()=>{try{inputLease?.renew?.();}catch{controller.abort(new PersonalAgentError('PERSONAL_INPUT_LEASE_LOST'));}},30_000).unref();
      if(inputLease){revokeOnAbort=()=>{void inputLease!.revoke().catch(()=>{});};controller.signal.addEventListener('abort',revokeOnAbort,{once:true});}
      if(controller.signal.aborted)throw controller.signal.reason;
      for(const event of events){const blocked=this.options.eventPolicy?.(event);if(blocked)throw new PersonalAgentError(blocked);}
      invoked=true;this.heldInClaude.delete(role);this.holdOwners.delete(role);
      this.logWake(role,attempt.number>1?'retry':'ran',attempt.number>1?'retry-due':'queued-events',queuedCount);
      if(this.options.desktopBusy)desktopWatch=setInterval(()=>{void this.options.desktopBusy!(agent.nativeId).then(busy=>{if(busy)controller.abort(new PersonalAgentError('PERSONAL_RUN_PREEMPTED'));}).catch(()=>undefined);},2000).unref();
      const result=await this.driver({role,directory:agent.directory,nativeId:agent.nativeId,resume:agent.resume,lane:run.lane,events,signal:controller.signal,onCost:value=>{cost=value;},
        mcpConfig:inputLease?.mcpConfig,model:agent.model,effort:agent.effort,rotation:run.rotation,limitPolicy:run.limitPolicy,
        onUsage:usage=>{attempt.usage=usage;if(this.owned(run))this.saveRun(run);},
        onModel:model=>{if(run.execution)run.execution.reportedModel=model;if(this.owned(run))this.saveRun(run);},
        maxTimeMs:agent.maxTimeMs??180_000,maxBudgetUsd:agent.maxBudgetUsd??1,maxTurns:agent.maxTurns??20,
        runId:run.id,...this.liveBudget(role,agent,attempt.limits?.maxBudgetUsd??0),redelivered:this.redelivered(role,events),
        onProcess:pid=>{run.childPid=pid;attempt.childPid=pid;if(this.owned(run))this.saveRun(run);inputLease?.bindChild(pid);},
        onSession:id=>{if(id!==agent.nativeId)throw new PersonalAgentError('PERSONAL_NATIVE_ID_CHANGED');this.tx(()=>{if(!this.owned(run))throw new PersonalAgentError('PERSONAL_OWNER_CHANGED');this.markResumed(role,run);});}});
      if(result.cost!==undefined)cost=result.cost;
      if(result.usage)attempt.usage=result.usage;
      if(controller.signal.aborted)throw controller.signal.reason;
      if(result.nativeId!==agent.nativeId||!result.text.trim()||result.text.length>100_000)throw new PersonalAgentError('PERSONAL_INVALID_RESULT');
      this.tx(()=>{if(!this.owned(run))throw new PersonalAgentError('PERSONAL_OWNER_CHANGED');
        this.markResumed(role,run);
        attempt.finishedAt=this.stamp();attempt.costUsd=cost;attempt.diagnostic=result.diagnostic??null;
        const compacted=events.some(event=>event.type==='compact');
        Object.assign(run,{status:'completed',reply:compacted?'':result.text,...(compacted?{compacted:result.text}:{}),finishedAt:this.stamp(),error:null,diagnostic:null,nextRetryAt:null});this.saveRun(run);
        this.budgets.finish(attempt.id,cost,run.nativeId,attempt.usage);
        this.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE run_id=? AND state='running'").run(run.id);
      });
    }).catch(error=>{failure=error??new PersonalAgentError('PERSONAL_NATIVE_FAILED');}).finally(async()=>{
      if(timer)clearTimeout(timer);if(leaseTimer)clearInterval(leaseTimer);if(desktopWatch)clearInterval(desktopWatch);
      // A Desktop window opened during his turn holds the thread from before it. It reloads the file at its next message.
      // After an automatic turn it stays: an automatic wake never closes a Desktop session.
      if(!failure&&this.options.oneThread&&events.some(event=>event.type==='human-message'))void this.options.releaseDesktop?.(agent.nativeId,false).catch(()=>undefined);
     if(revokeOnAbort)controller.signal.removeEventListener('abort',revokeOnAbort);
      try{await inputLease?.revoke();}finally{
        attempt.costUsd=invoked?cost:0;this.budgets.finish(attempt.id,attempt.costUsd,run.nativeId,attempt.usage);
        // The native runtime compacts this persistent conversation. Turn budgets never replace its identity.
        if(failure)this.failed(run,failure);
        if(!invoked)this.logWake(role,heldBy?'withdrawn':run.status==='retrying'?'retry':'withdrawn',heldBy?['desktop','terminal'].includes(heldBy)?heldBy:'thread-busy':'native-failed',queuedCount);
        this.jobs.delete(role);
        if(heldBy)this.heldElsewhere(role,heldBy);
        else{this.scheduleRetry(role);
        if(!this.stopped&&this.options.autoPump!==false)this.notify(role);}
      }
    });
    this.jobs.set(role,{controller,work});await work;
  }
  /** Allowance for a live process started for this run: today's remaining budget, keeping earlier
   * unknown-cost reservations, plus this run's own reservation (already inside reservedUsd, so added back once). */
  private liveBudget(role:PersonalRole,agent:AgentRecord,currentCap:number){
    const budget=this.budgets.snapshot(role,agent.maxBudgetPerDay??null,this.clock());
    return {budgetDay:budget.day,dailyRemainingUsd:budget.remainingUsd===null?null:Math.max(0.01,Math.min(agent.maxBudgetPerDay??Infinity,budget.remainingUsd+currentCap))};
  }
  private redelivered(role:PersonalRole,events:PersonalEvent[]):string[]|undefined{
    const ids=new Set(events.map(e=>e.id)),found=new Set<string>();
    for(const row of this.db.prepare("SELECT payload FROM personal_agent_runs WHERE role=? AND status='resolved' AND json_extract(payload,'$.resolution') IN ('preempted','retry-recovered') ORDER BY rowid DESC LIMIT 50").all(role))
      for(const id of parse<PersonalAgentRun>(row).eventIds)if(ids.has(id))found.add(id);
    return found.size?[...found]:undefined;
  }
  /** Explicit external opening pauses automatic work, but never confirms or replays an interrupted turn. */
  async prepareOpen(role:PersonalRole,nativeId:string,requestId:string){
    z.string().uuid().parse(requestId);
    const operation='native-open:'+requestId,hash=digest([role,nativeId,'manual-open']);
    const prior=this.db.prepare('SELECT input_hash FROM personal_agent_operations WHERE id=?').get(operation) as {input_hash:string}|undefined;
    if(prior){if(prior.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');return;}
    if(this.agent(role).nativeId!==nativeId)throw new PersonalAgentError('PERSONAL_NATIVE_ID_CHANGED');
    // Opening by hand needs the live process gone; an in-flight turn refuses (PERSONAL_RUN_BUSY).
    try{
    await this.releaseLive(role);
    await this.options.assertUnowned?.(nativeId);
    this.tx(()=>{
      const repeated=this.db.prepare('SELECT input_hash FROM personal_agent_operations WHERE id=?').get(operation) as {input_hash:string}|undefined;
      if(repeated){if(repeated.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');return;}
      const agent=this.agent(role);if(agent.nativeId!==nativeId)throw new PersonalAgentError('PERSONAL_NATIVE_ID_CHANGED');
      const runs=(this.db.prepare("SELECT payload FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying','uncertain')").all(role) as {payload:string}[]).map(parse<PersonalAgentRun>).filter(run=>!run.lane);
      if(runs.some(run=>run.status!=='uncertain'))throw new PersonalAgentError('PERSONAL_RUN_BUSY');
      if(runs.some(run=>this.childAlive(run)))throw new PersonalAgentError('PERSONAL_NATIVE_STILL_RUNNING');
      this.execution.assertPersonalAvailable(nativeId);
      this.saveAgent({...agent,mode:'manual'});
      this.db.prepare('INSERT INTO personal_agent_operations VALUES(?,?,?)').run(operation,hash,JSON.stringify({role,nativeId,mode:'manual',unresolvedRuns:runs.map(run=>run.id)}));
    });
    // A refused opening leaves the role managed: its process comes back idle.
    }finally{this.releasing.delete(role);void this.warmLive(role);}
  }
  async setMode(role:PersonalRole,raw:unknown){const v=z.object({mode:z.enum(['managed','manual']),requestId:z.string().uuid()}).strict().parse(raw),hash=digest([role,v]);
    const old=this.db.prepare('SELECT * FROM personal_agent_operations WHERE id=?').get(v.requestId) as any;
    if(old){if(old.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');return this.snapshot(role);}
    try{
    if(v.mode==='manual')await this.releaseLive(role);
    if(v.mode==='managed')await this.options.assertUnowned?.(this.agent(role).nativeId);
    this.tx(()=>{if(this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying')").get(role))throw new PersonalAgentError('PERSONAL_RUN_BUSY');
      if(this.db.prepare("SELECT 1 FROM personal_agent_runs WHERE role=? AND status='uncertain'").get(role))throw new PersonalAgentError('PERSONAL_RUN_UNCERTAIN');
      this.execution.assertPersonalAvailable(this.agent(role).nativeId);
      this.saveAgent({...this.agent(role),mode:v.mode});this.db.prepare('INSERT INTO personal_agent_operations VALUES(?,?,?)').run(v.requestId,hash,JSON.stringify({role,mode:v.mode}));});
    }finally{this.releasing.delete(role);}
    if(v.mode==='managed')this.notify(role);void this.warmLive(role);return this.snapshot(role);
  }
  settings(role:PersonalRole,raw:unknown):PersonalAgentSnapshot{
    if(this.options.updateSettings){this.options.updateSettings(role,raw);return this.snapshot(role);}
    const v=z.object({requestId:z.string().uuid(),model:z.enum(CLAUDE_MODELS),effort:ModelEffortSchema.nullable()}).strict().parse(raw),hash=digest(['settings',role,v]);
    this.tx(()=>{
      const old=this.db.prepare('SELECT input_hash FROM personal_agent_operations WHERE id=?').get(v.requestId) as {input_hash:string}|undefined;
      if(old){if(old.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');return;}
      this.saveAgent({...this.agent(role),model:v.model,effort:v.effort,settingsCustomized:true});
      this.db.prepare('INSERT INTO personal_agent_operations VALUES(?,?,?)').run(v.requestId,hash,JSON.stringify({role,model:v.model,effort:v.effort}));
    });
    return this.snapshot(role);
  }
  /**
   * The run ends with no incident. Your message was seen by you. A signal stays unprocessed: it runs again, an hour
   * later if the turn reached its limit or you stopped it, so neither repeats at once.
   */
  private settle(run:PersonalAgentRun){
    const done={...run,status:'resolved' as const,resolution:'interrupted' as const,notice:undefined};
    this.db.prepare("UPDATE personal_agent_runs SET status='resolved',payload=? WHERE id=?").run(JSON.stringify(done),run.id);
    this.db.prepare("UPDATE personal_agent_events SET state=CASE WHEN type='human-message' THEN 'completed' ELSE 'queued' END,run_id=CASE WHEN type='human-message' THEN run_id ELSE NULL END WHERE run_id=? AND state<>'completed'").run(run.id);
    if(run.turnKind==='human'||!['PERSONAL_TURN_BUDGET','PERSONAL_RUN_STOPPED','PERSONAL_PLAN_LIMIT'].includes(run.error??''))return;
    this.db.prepare('INSERT INTO personal_signal_wait VALUES(?,?) ON CONFLICT(role) DO UPDATE SET until_ms=excluded.until_ms').run(run.role,this.clock()+SETTLED_SIGNAL_WAIT_MS);
    if(!this.stopped&&this.options.autoPump!==false)setTimeout(()=>this.notify(run.role),SETTLED_SIGNAL_WAIT_MS+50).unref();
  }
  /**
   * You wrote in this role's chat. A running automatic turn stops, and its events run again after your reply. A turn that
   * already stopped is settled: you continue from what the conversation holds, so nothing needs a separate confirmation.
   */
  async yieldToHuman(nativeId:string):Promise<()=>void>{
    const role=this.roleOf(nativeId);if(!role)return ()=>{};
    // From here until your message is in the thread, no automatic turn starts. The stopped turn would start again at once.
    this.humanHolds.set(role,(this.humanHolds.get(role)??0)+1);
    let released=false;
    const release=()=>{if(released)return;released=true;
      const left=(this.humanHolds.get(role)??1)-1;if(left>0)this.humanHolds.set(role,left);else this.humanHolds.delete(role);
      this.notify(role);};
    try{
      const job=this.jobs.get(role),running=this.runs(role).find(run=>run.status==='running');
      if(job&&running&&running.turnKind!=='human'){
        job.controller.abort(new PersonalAgentError('PERSONAL_RUN_PREEMPTED'));
        await Promise.race([job.work.catch(()=>undefined),new Promise(done=>setTimeout(done,this.options.yieldWaitMs??8000))]);
      }
      this.tx(()=>{for(const run of this.runs(role).filter(item=>item.status==='uncertain'&&!this.childAlive(item))){
        this.db.prepare("UPDATE personal_agent_runs SET status='resolved',payload=? WHERE id=?").run(JSON.stringify({...run,status:'resolved',resolution:'human-continued'}),run.id);
        this.db.prepare("UPDATE personal_agent_events SET state=CASE WHEN type='human-message' THEN 'completed' ELSE 'queued' END,run_id=CASE WHEN type='human-message' THEN run_id ELSE NULL END WHERE run_id=? AND state<>'completed'").run(run.id);
      }});
    }catch(error){release();throw error;}
    return release;
  }
  /** Your reply ended on this thread: what waited for it runs now. */
  threadFreed(nativeId:string){const role=this.roleOf(nativeId);if(role){this.heldUntil.delete(role);this.holdOwners.delete(role);this.heldInClaude.delete(role);this.notify(role);}}
  stop(role:PersonalRole,expectedRunId?:string){this.agent(role);
    const target=expectedRunId?this.db.prepare("SELECT status FROM personal_agent_runs WHERE id=? AND role=? AND status IN ('running','retrying')").get(expectedRunId,role) as {status:string}|undefined:null;
    if(expectedRunId&&!target)throw new PersonalAgentError('PERSONAL_RUN_CHANGED');
    if(!expectedRunId||target?.status==='running')this.jobs.get(role)?.controller.abort(new PersonalAgentError('PERSONAL_RUN_STOPPED'));
    for(const run of this.runs(role).filter(r=>r.status==='retrying'&&(!expectedRunId||r.id===expectedRunId)))this.failed(run,new PersonalAgentError('PERSONAL_RUN_STOPPED'));
    this.scheduleRetry(role);return this.snapshot(role);}
  async resolve(role:PersonalRole,raw:unknown){
    const v=z.object({runId:z.string().uuid(),requestId:z.string().uuid(),action:z.enum(['confirm','retry']),note:z.string().trim().min(1).max(2000)}).strict().parse(raw);
    await this.options.assertUnowned?.(this.agent(role).nativeId);
    this.tx(()=>{const hash=digest([role,v]),old=this.db.prepare('SELECT * FROM personal_agent_operations WHERE id=?').get(v.requestId) as any;if(old){if(old.input_hash!==hash)throw new PersonalAgentError('PERSONAL_OPERATION_CONFLICT');return;}
      this.execution.assertPersonalAvailable(this.agent(role).nativeId);
      const row=this.db.prepare("SELECT payload FROM personal_agent_runs WHERE id=? AND role=? AND status='uncertain'").get(v.runId,role);if(!row)throw new PersonalAgentError('PERSONAL_RUN_NOT_UNCERTAIN');const run=parse<PersonalAgentRun>(row);
      if(this.childAlive(run))throw new PersonalAgentError('PERSONAL_NATIVE_STILL_RUNNING');
      this.db.prepare("UPDATE personal_agent_runs SET status='resolved',payload=? WHERE id=?").run(JSON.stringify({...run,status:'resolved',error:'HUMAN_'+v.action.toUpperCase(),reply:v.note}),v.runId);
      this.db.prepare('UPDATE personal_agent_events SET state=?,run_id=? WHERE run_id=?').run(v.action==='confirm'?'completed':'queued',v.action==='confirm'?v.runId:null,v.runId);
      this.db.prepare('INSERT INTO personal_agent_operations VALUES(?,?,?)').run(v.requestId,hash,JSON.stringify(v));});
    this.notify(role);return this.snapshot(role);
  }
  async shutdown(){this.stopped=true;if(this.timer)clearInterval(this.timer);for(const timer of this.retries.values())clearTimeout(timer);this.retries.clear();const jobs=[...this.jobs.values()];jobs.forEach(j=>j.controller.abort(new PersonalAgentError('PERSONAL_RUN_STOPPED')));await Promise.allSettled(jobs.map(j=>j.work));await this.options.live?.shutdown();}
}
