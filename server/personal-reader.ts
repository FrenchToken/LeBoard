import { isSmallReader, SMALL_READER_EFFORT } from './scheduled-reader-policy';
import { boardTimezone } from '../shared/board-settings';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { FilteredReaderBatch, ReaderBatchReceipt, ReaderObservation, ReaderProgress, ReaderSessionPolicy } from '../shared/personal-agents';
import { canonical, digest, PersonalAgentError, PersonalAgentRuntime, processAlive } from './personal-agent-runtime';
import type { ModelId, ModelEffort } from '../shared/model-settings';
import type { ReaderTokenUsage, ReaderBudgetSnapshot, WorkflowSettingsEntry } from '../shared/workflow-settings';
import { ReaderMessageSchema, ReaderObservationSourceSchema, ReaderSourceV2Schema, isReaderV2, readerPartsProblem, readerWholeMessages } from './reader-source';
import type { FilteredReaderMessageV2 } from '../shared/reader-source';
import type { CalendarProposalCandidate } from '../shared/calendar';
import type { NativeMessageIdentity } from '../shared/native-message';
import { CalendarCandidateSchema } from './calendar-validation';

export const ReaderBatchSchema=z.object({batchId:z.string().regex(/^[a-zA-Z0-9._:-]{1,160}$/),messages:z.array(ReaderMessageSchema).max(100)}).strict();
const ObservationSchema=z.object({id:z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/),nature:z.enum(['attempt','difficulty','explanation','preference','follow-up']),
  /** general-mechanism: how a technique works in general, a night-block source (#158). our-code: how our code does it today, never quizzed. */
  scope:z.enum(['general-mechanism','our-code']).optional(),text:z.string().trim().min(1).max(1500),sources:z.array(ReaderObservationSourceSchema).min(1).max(4),
  question:z.object({artifactId:z.string().min(1).max(100),questionId:z.string().min(1).max(100),revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional()}).strict();
const ResultSchema=z.object({observations:z.array(ObservationSchema).max(12),calendar:z.array(z.object({source:ReaderSourceV2Schema,events:z.array(CalendarCandidateSchema).max(20)}).strict()).max(100).optional()}).strict();
/** A citation names the message, never one of its parts: drop a part or label the model copied from the batch. */
function citedMessages(value:unknown):unknown{
  if(!value||typeof value!=='object')return value;
  const drop=(source:unknown)=>{if(!source||typeof source!=='object'||Array.isArray(source))return source;const {part:_part,label:_label,...rest}=source as Record<string,unknown>;return rest;};
  const v=value as {observations?:unknown;calendar?:unknown};
  return {...v,...(Array.isArray(v.observations)?{observations:v.observations.map(o=>o&&typeof o==='object'&&Array.isArray((o as any).sources)?{...o,sources:(o as any).sources.map(drop)}:o)}:{}),
    ...(Array.isArray(v.calendar)?{calendar:v.calendar.map(c=>c&&typeof c==='object'?{...c,source:drop((c as any).source)}:c)}:{})};
}
interface BatchRow {batch:FilteredReaderBatch;observations:ReaderObservation[]|null;eventId:string|null;error:string|null;createdAt:string;observedAt:string|null;deliveredAt:string|null}
export interface ReaderModelInput {batch:FilteredReaderBatch;calendarPending?:NativeMessageIdentity[];signal:AbortSignal;invocationId:string;provider:'claude'|'codex';model:ModelId;effort:ModelEffort;maxTimeMs:number;onProcess:(pid:number)=>void;onSession?:(id:string)=>void;onUsage:(usage:ReaderTokenUsage)=>void}
export interface ReaderCalendarHooks {has(source:NativeMessageIdentity):boolean;propose(message:FilteredReaderMessageV2,events:CalendarProposalCandidate[]):Promise<void>}
export type ReaderModel=(input:ReaderModelInput)=>Promise<unknown>;
interface ReaderOptions {now?:()=>number;ownerAlive?:(pid:number)=>boolean;maxCallsPerDay?:number;maxTokensPerDay?:number;settings?:()=>WorkflowSettingsEntry;allowExecution?:boolean;validateQuestion?:(ref:NonNullable<ReaderObservation['question']>)=>boolean;afterObserved?:()=>void}

export class PersonalReader {
  readonly ownerId=randomUUID();
  private clock:()=>number;
  private active=new Set<Promise<ReaderBatchReceipt>>();
  private controller=new AbortController();
  private calendar: ReaderCalendarHooks | null = null;
  private sessionPolicy:Map<string,ReaderSessionPolicy>|null=null;
  setSessionPolicy(sessions:ReaderSessionPolicy[]){
    this.sessionPolicy=new Map(sessions.map(s=>[`${s.provider}:${s.sessionId}`,s]));
    // Retain historical confirmed deliveries. Retract only pending model work
    // or saved observations that have not yet been handed to the Tutor.
    this.tx(()=>{for(const id of this.pendingBatchIds()){
      const row=this.row(id),reason=this.batchPolicy(row.data.batch);
      if(reason?.startsWith('READER_SESSION_EXCLUDED'))this.db.prepare("UPDATE personal_reader_batches SET state='excluded',payload=? WHERE id=?")
        .run(JSON.stringify({...row.data,error:reason}),id);
    }});
  }
  batchPolicy(batch:FilteredReaderBatch):string|null{
    if(!this.sessionPolicy)return null; // Direct synthetic consumers do not discover native sessions.
    const policies=batch.messages.map(m=>this.sessionPolicy!.get(`${m.provider}:${m.sessionId}`));
    const excluded=policies.find(p=>p?.state==='excluded');
    if(excluded)return 'READER_SESSION_EXCLUDED:'+ (excluded.reason??'source_policy');
    return policies.some(p=>p?.state!=='allowed')?'READER_SESSION_UNVERIFIED':null;
  }
  setCalendar(hooks: ReaderCalendarHooks) { this.calendar = hooks; }
  constructor(readonly db:DatabaseSync,private agents:PersonalAgentRuntime,private model:ReaderModel,private options:ReaderOptions={}){
    this.clock=options.now??Date.now;
    db.exec(`CREATE TABLE IF NOT EXISTS personal_reader_batches(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS personal_reader_claim(id INTEGER PRIMARY KEY CHECK(id=1),owner_id TEXT NOT NULL,owner_pid INTEGER NOT NULL,child_pid INTEGER,batch_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reader_invocations(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,day TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS personal_reader_batches_state ON personal_reader_batches(state);`);
    for(const row of db.prepare("SELECT id,payload FROM reader_invocations WHERE status='running'").all() as {id:string;payload:string}[]){if(!(options.ownerAlive??processAlive)(JSON.parse(row.payload).ownerPid))db.prepare("UPDATE reader_invocations SET status='unconfirmed' WHERE id=?").run(row.id);}
  }
  private tx<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const value=fn();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  private row(batchId:string){const row=this.db.prepare('SELECT * FROM personal_reader_batches WHERE id=?').get(batchId) as {state:ReaderBatchReceipt['state'];payload:string;input_hash:string}|undefined;if(!row)throw new PersonalAgentError('READER_BATCH_NOT_FOUND',404);return {...row,data:JSON.parse(row.payload) as BatchRow};}
  receipt(batchId:string):ReaderBatchReceipt{const row=this.row(batchId);return {batchId,state:row.state,observations:row.data.observations,eventId:row.data.eventId,error:row.data.error};}
  register(raw:unknown):ReaderBatchReceipt{
    const batch=ReaderBatchSchema.parse(raw);if(canonical(batch).length>180_000)throw new PersonalAgentError('READER_BATCH_TOO_LARGE',400);
    // One source once, except the ordered parts of one long message (17 Nov).
    const parts=readerPartsProblem(batch.messages);if(parts)throw new PersonalAgentError(parts,400);
    return this.tx(()=>{const hash=digest(batch),old=this.db.prepare('SELECT input_hash FROM personal_reader_batches WHERE id=?').get(batch.batchId) as {input_hash:string}|undefined;
      if(old){if(old.input_hash!==hash)throw new PersonalAgentError('READER_BATCH_CONFLICT');return this.receipt(batch.batchId);}
      const data:BatchRow={batch,observations:null,eventId:null,error:null,createdAt:new Date(this.clock()).toISOString(),observedAt:null,deliveredAt:null};
      this.db.prepare('INSERT INTO personal_reader_batches VALUES(?,?,?,?)').run(batch.batchId,hash,'exported',JSON.stringify(data));return this.receipt(batch.batchId);});
  }
  private cachedVersion='';
  private cachedList:ReaderBatchReceipt[]|null=null;
  private cachedProgress:ReaderProgress|null=null;
  private dbVersion():string{
    return `${(this.db.prepare('SELECT total_changes() AS n').get() as {n:number}).n}:${(this.db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version}`;
  }
  list():ReaderBatchReceipt[]{
    const v=this.dbVersion();
    if(this.cachedList&&this.cachedVersion===v)return this.cachedList;
    const rows=this.db.prepare('SELECT id,state,payload FROM personal_reader_batches ORDER BY rowid DESC LIMIT 100').all() as {id:string;state:ReaderBatchReceipt['state'];payload:string}[];
    const list=rows.map(r=>{const data=JSON.parse(r.payload) as BatchRow;return {batchId:r.id,state:r.state,observations:data.observations,eventId:data.eventId,error:data.error};});
    if(this.cachedVersion!==v){this.cachedVersion=v;this.cachedProgress=null;}
    this.cachedList=list;return list;
  }
  pendingBatchIds():string[]{return (this.db.prepare("SELECT id FROM personal_reader_batches WHERE state IN ('exported','observed') ORDER BY rowid").all() as {id:string}[]).map(r=>r.id);}
  progress():ReaderProgress{
    const v=this.dbVersion();
    if(this.cachedProgress&&this.cachedVersion===v)return {...this.cachedProgress};
    const progress:ReaderProgress={batches:0,exported:0,observed:0,delivered:0,pending:0,observations:0,tutorEvents:0,errors:0};
    for(const row of this.db.prepare(`SELECT state,count(*) n,sum(COALESCE(json_array_length(json_extract(payload,'$.observations')),0)) observations,
      sum(json_extract(payload,'$.eventId') IS NOT NULL) events,sum(json_extract(payload,'$.error') IS NOT NULL) errors FROM personal_reader_batches GROUP BY state`).all() as {state:ReaderBatchReceipt['state'];n:number;observations:number;events:number;errors:number}[]){
      progress[row.state]=row.n;progress.batches+=row.n;progress.observations+=row.observations;progress.tutorEvents+=row.events;progress.errors+=row.errors;
    }
    progress.pending=progress.exported+progress.observed;
    if(this.cachedVersion!==v){this.cachedVersion=v;this.cachedList=null;}
    this.cachedProgress=progress;return {...progress};
  }
  private claim(batchId:string):boolean{
    return this.tx(()=>{
      const old=this.db.prepare('SELECT * FROM personal_reader_claim WHERE id=1').get() as {owner_pid:number;child_pid:number|null}|undefined;
      if(old){const alive=this.options.ownerAlive??processAlive;if(alive(old.owner_pid)||old.child_pid&&alive(old.child_pid))return false;this.db.prepare('DELETE FROM personal_reader_claim WHERE id=1').run();}
      if(['delivered','excluded'].includes(this.row(batchId).state))return false;
      this.db.prepare('INSERT INTO personal_reader_claim VALUES(1,?,?,NULL,?)').run(this.ownerId,process.pid,batchId);return true;
    });
  }
  private day(){return new Intl.DateTimeFormat('en-CA',{timeZone:boardTimezone()}).format(new Date(this.clock()));}
  private policy(frozen?:WorkflowSettingsEntry){
    const entry=frozen??this.options.settings?.();
    const limits=entry?.settings.limits;
    // Codex keeps `codex` caps; Claude (15/11) keeps the same caps as `calls`.
    if(entry&&(!entry.settings.effort||!(entry.settings.provider==='codex'?limits?.kind==='codex':limits?.kind==='calls')))throw new PersonalAgentError('READER_SETTINGS_INVALID');
    const caps=limits&&limits.kind!=='claude'?limits:null;
    return {enabled:entry?.settings.enabled??true,version:entry?.version??null,provider:entry?.settings.provider??'claude',model:(entry?.settings.model??'claude-haiku-5-5') as ModelId,effort:(entry?.settings.effort??SMALL_READER_EFFORT) as ModelEffort,
      maxCallsPerDay:caps?caps.maxCallsPerDay:this.options.maxCallsPerDay??8,
      maxTokensPerDay:caps?caps.maxTokensPerDay:this.options.maxTokensPerDay??100_000,maxTimeMs:caps?caps.maxTimeMs:120_000};
  }
  budget(frozen?:WorkflowSettingsEntry):ReaderBudgetSnapshot{
    const policy=this.policy(frozen),day=this.day(),result:ReaderBudgetSnapshot={day,calls:0,reportedTokens:0,inputTokens:0,outputTokens:0,unknownTokenCalls:0,pendingCalls:0,maxCallsPerDay:policy.maxCallsPerDay,maxTokensPerDay:policy.maxTokensPerDay,tokenLimitEnforcement:'reported-after-call'};
    for(const row of this.db.prepare('SELECT status,payload FROM reader_invocations WHERE day=?').all(day) as {status:string;payload:string}[]){
      const data=JSON.parse(row.payload);result.calls++;
      if(data.usage){result.reportedTokens+=data.usage.totalTokens;result.inputTokens+=data.usage.inputTokens;result.outputTokens+=data.usage.outputTokens;}
      else if(row.status!=='running')result.unknownTokenCalls++;
      if(row.status==='running')result.pendingCalls++;
    }
    return result;
  }
  private reserveBudget(batchId:string,frozen?:WorkflowSettingsEntry){
    return this.tx(()=>{const policy=this.policy(frozen),budget=this.budget(frozen);
      if(!policy.enabled)throw new PersonalAgentError('READER_DISABLED');
      if(!isSmallReader({provider:policy.provider,model:policy.model,effort:policy.effort}))throw new PersonalAgentError('READER_BULK_MODEL_REFUSED');
      if(budget.calls>=policy.maxCallsPerDay)throw new PersonalAgentError('READER_DAILY_CALL_BUDGET');
      if(budget.reportedTokens>=policy.maxTokensPerDay)throw new PersonalAgentError('READER_DAILY_TOKEN_BUDGET');
      const id=randomUUID(),payload={ownerPid:process.pid,ownerId:this.ownerId,settingsVersion:policy.version,provider:policy.provider,model:policy.model,effort:policy.effort,startedAt:new Date(this.clock()).toISOString(),nativeSessionId:null,usage:null};
      this.db.prepare('INSERT INTO reader_invocations VALUES(?,?,?,?,?)').run(id,batchId,budget.day,'running',JSON.stringify(payload));return {id,policy};
    });
  }
  private usage(id:string,patch:Record<string,unknown>,status?:string){const row=this.db.prepare('SELECT status,payload FROM reader_invocations WHERE id=?').get(id) as {status:string;payload:string};this.db.prepare('UPDATE reader_invocations SET status=?,payload=? WHERE id=?').run(status??row.status,JSON.stringify({...JSON.parse(row.payload),...patch}),id);}
  consume(batchId:string,frozen?:WorkflowSettingsEntry):Promise<ReaderBatchReceipt>{const work=this.run(batchId,frozen);this.active.add(work);void work.finally(()=>this.active.delete(work)).catch(()=>{});return work;}
  private async run(batchId:string,frozen?:WorkflowSettingsEntry):Promise<ReaderBatchReceipt>{
    if(this.options.allowExecution===false)throw new PersonalAgentError('READER_DISABLED');
    if(this.controller.signal.aborted)throw new PersonalAgentError('READER_STOPPED');
    if(!this.claim(batchId))return this.receipt(batchId);
    try{
      let row=this.row(batchId);
      const denied=this.batchPolicy(row.data.batch);if(denied)throw new PersonalAgentError(denied);
      if(row.state==='exported'){
        // A long message counts once, its parts joined. One with parts in another batch cannot be quoted whole here.
        const whole = readerWholeMessages(row.data.batch.messages.filter(isReaderV2)).filter(w => w.complete).map(w => w.message);
        const pending = this.calendar ? whole.filter(m => m.author === 'owner' && m.role === 'user' && !this.calendar!.has(m)) : [];
        let value:unknown={observations:[]};
        if(row.data.batch.messages.length){
          const call=this.reserveBudget(batchId,frozen);
          try{
            value=await this.model({batch:row.data.batch,calendarPending:pending.map(({provider,sessionId,messageId})=>({provider,sessionId,messageId})),signal:this.controller.signal,invocationId:call.id,provider:call.policy.provider,model:call.policy.model,effort:call.policy.effort,maxTimeMs:call.policy.maxTimeMs,
              onProcess:pid=>{this.db.prepare('UPDATE personal_reader_claim SET child_pid=? WHERE id=1 AND owner_id=?').run(pid,this.ownerId);},
              onSession:id=>this.usage(call.id,{nativeSessionId:id}),onUsage:usage=>this.usage(call.id,{usage})});
            this.usage(call.id,{finishedAt:new Date(this.clock()).toISOString()},'completed');
          }catch(error){this.usage(call.id,{finishedAt:new Date(this.clock()).toISOString()},'failed');throw error;}
        }
        if(this.controller.signal.aborted)throw new PersonalAgentError('READER_STOPPED');
        const {observations,calendar}=ResultSchema.parse(citedMessages(value));
        if(new Set(observations.map(o=>o.id)).size!==observations.length)throw new PersonalAgentError('READER_OBSERVATION_CONFLICT');
        for(const observation of observations){
          const sources=observation.sources.map(source=>row.data.batch.messages.find(m=>m.provider===source.provider&&m.sessionId===source.sessionId&&('messageId' in source?m.messageId===source.messageId:!m.messageId&&m.messageIndex===source.messageIndex&&m.at===source.at)));
          if(sources.some(s=>!s)||observation.nature==='attempt'&&!sources.some(s=>s?.author==='owner'))throw new PersonalAgentError('READER_INVALID_PROVENANCE');
          observation.sources = sources.map(message => {
            const { author: _author, text: _text, role: _role, part: _part, ...coordinates } = message!;
            return ReaderObservationSourceSchema.parse(coordinates);
          });
          if(observation.question&&!this.options.validateQuestion?.(observation.question))throw new PersonalAgentError('READER_UNKNOWN_QUESTION');
        }
        const key = (s: NativeMessageIdentity) => canonical([s.provider, s.sessionId, s.messageId]);
        const entries = new Map((calendar ?? []).map(entry => [key(entry.source), entry]));
        if (entries.size !== (calendar?.length ?? 0)) throw new PersonalAgentError('READER_CALENDAR_DUPLICATE_SOURCE');
        const verified = (calendar ?? []).map(entry => {
          const message = whole.find(m => key(m) === key(entry.source));
          if (!this.calendar || !message || message.author !== 'owner' || message.role !== 'user' || entry.events.some(e => !message.text.includes(e.quote))) throw new PersonalAgentError('READER_INVALID_PROVENANCE');
          return { message, events: entry.events };
        });
        if (pending.some(m => !entries.has(key(m)))) throw new PersonalAgentError('READER_CALENDAR_COVERAGE_MISSING');
        for (const entry of verified) await this.calendar!.propose(entry.message, entry.events);
        const data={...row.data,observations,error:null,observedAt:new Date(this.clock()).toISOString()};
        this.tx(()=>{if(!this.db.prepare('SELECT 1 FROM personal_reader_claim WHERE id=1 AND owner_id=? AND batch_id=?').get(this.ownerId,batchId))throw new PersonalAgentError('READER_OWNER_CHANGED');
          this.db.prepare("UPDATE personal_reader_batches SET state='observed',payload=? WHERE id=? AND state='exported'").run(JSON.stringify(data),batchId);});
        this.options.afterObserved?.();
      }
      this.tx(()=>{
        row=this.row(batchId);if(row.state==='delivered')return;
        if(row.state!=='observed'||!row.data.observations)throw new PersonalAgentError('READER_OBSERVATIONS_MISSING');
        const event=row.data.observations.length?this.agents.enqueueInTransaction('tutor',{type:'reader-observations',source:'reader',key:'reader:'+batchId,payload:{batchId,observations:row.data.observations}}):null;
        this.db.prepare("UPDATE personal_reader_batches SET state='delivered',payload=? WHERE id=?").run(JSON.stringify({...row.data,eventId:event?.id??null,error:null,deliveredAt:new Date(this.clock()).toISOString()}),batchId);
      });
      this.agents.notify('tutor');return this.receipt(batchId);
    }catch(error){const row=this.row(batchId);this.db.prepare('UPDATE personal_reader_batches SET payload=? WHERE id=?').run(JSON.stringify({...row.data,error:error instanceof PersonalAgentError?error.code:'READER_MODEL_FAILED'}),batchId);throw error;}
    finally{this.db.prepare('DELETE FROM personal_reader_claim WHERE id=1 AND owner_id=? AND batch_id=?').run(this.ownerId,batchId);}
  }
  async shutdown(){this.controller.abort();await Promise.allSettled([...this.active]);}
}
