import { TimezoneSchema } from './config';
import { randomUUID, createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AttentionStore } from './attention';
import type { InputRequest } from '../shared/attention';
import { CLAUDE_FOR_CODEX, CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS, type CodexModel } from '../shared/model-settings';
import { rawDataIn } from '../shared/plain-card';
import { isSmallReader, READER_EFFORT_MIGRATION, SMALL_READER_EFFORT } from './scheduled-reader-policy';
import type { WorkflowId, WorkflowSettings, WorkflowSettingsEntry, WorkflowSettingsChange, WorkflowSettingsProposal, WorkflowSettingsResult, WorkflowSettingsUpdate, WorkflowSettingsRollback, SettingsActor, SettingsRisk, WorkflowCapabilities } from '../shared/workflow-settings';

export class WorkflowSettingsError extends Error {constructor(readonly code:string,readonly status:400|403|404|409=409){super(code);}}
export const WorkflowIdSchema=z.enum(['reader','coach','tutor','editor']);
/** The agent tool board_workflow_settings keeps its three workflows. The Skills editor's settings are the owner's, in the Board. */
export const AgentWorkflowIdSchema=WorkflowIdSchema.exclude(['editor']);
const schedule=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('manual')}).strict(),
  z.object({kind:z.literal('interval'),minutes:z.number().int().min(5).max(1440),onWake:z.boolean()}).strict(),
  z.object({kind:z.literal('daily'),times:z.array(z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)).min(1).max(24).refine(v=>new Set(v).size===v.length),timezone:TimezoneSchema,onWake:z.boolean()}).strict(),
]);
const common={enabled:z.boolean(),schedule};
const turnLimits=z.object({maxBudgetUsd:z.number().min(0.01).max(20),maxTurns:z.number().int().min(1).max(100),maxTimeMs:z.number().int().min(1000).max(2_700_000)}).strict();
const callCaps={maxCallsPerDay:z.number().int().min(1).max(1000),maxTokensPerDay:z.number().int().min(1000).max(20_000_000),maxTimeMs:z.number().int().min(1000).max(600_000)};
export const WorkflowSettingsSchema=z.discriminatedUnion('provider',[
  z.object({...common,provider:z.literal('codex'),model:z.enum(CODEX_MODELS),effort:z.enum(MODEL_EFFORTS),limits:z.object({kind:z.literal('codex'),...callCaps}).strict()}).strict(),
  z.object({...common,provider:z.literal('claude'),model:z.enum(CLAUDE_MODELS),effort:z.enum(MODEL_EFFORTS).nullable(),limits:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('claude'),human:turnLimits,automatic:turnLimits,maxBudgetPerDay:z.number().min(0.01).max(200).nullable(),policy:z.enum(['bounded','native']).optional()}).strict(),
    // The Reader on Claude keeps its daily call and token caps (15/11).
    z.object({kind:z.literal('calls'),...callCaps}).strict(),
  ])}).strict(),
]).superRefine((value,context)=>{if(value.provider==='claude'&&value.limits.kind==='claude'&&value.limits.policy==='native'&&value.limits.maxBudgetPerDay!==null)context.addIssue({code:'custom',message:'Native turn policy requires no Board daily budget cap.'});});
export const WorkflowUpdateSchema=z.object({requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),settings:WorkflowSettingsSchema,reason:z.string().trim().min(1).max(1000)}).strict();
export const WorkflowRollbackSchema=z.object({requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),targetVersion:z.number().int().positive(),reason:z.string().trim().min(1).max(1000)}).strict();
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const labels={reader:'Lecteur',coach:'Coach',tutor:'Tuteur',editor:'Skills editor'};
/** The Reader runs on Claude or Codex, always on a small model; Coach and Tutor run on Claude. */
export const READER_MODELS=['claude-haiku-5-5','gpt-6-luna'] as const;
export function settingsCapabilities(id:WorkflowId,provider:'codex'|'claude'='claude'):WorkflowCapabilities{
  const reader=id==='reader';return {provider:reader?provider:'claude',models:reader?[...READER_MODELS]:[...CLAUDE_MODELS],efforts:[...MODEL_EFFORTS],nativeEffort:!reader,permissions:reader?'none':'role-policy',permissionsMutable:false,
    limitBounds:reader?[{field:'maxCallsPerDay',min:1,max:1000},{field:'maxTokensPerDay',min:1000,max:20_000_000},{field:'maxTimeMs',min:1000,max:600_000}]:[
      ...['human','automatic'].flatMap(prefix=>[{field:prefix+'.maxBudgetUsd',min:0.01,max:20},{field:prefix+'.maxTurns',min:1,max:100},{field:prefix+'.maxTimeMs',min:1000,max:2_700_000}]),
      {field:'maxBudgetPerDay',min:0.01,max:200}]};
}
export function validateWorkflowSettings(id:WorkflowId,input:unknown):WorkflowSettings{
  const settings=WorkflowSettingsSchema.parse(input);
  // The Reader keeps call caps on either provider; a role keeps its Claude turn limits.
  const fits=id==='reader'?(settings.provider==='codex'?settings.limits.kind==='codex':settings.limits.kind==='calls'):settings.provider==='claude'&&settings.limits.kind==='claude';
  if(!fits)throw new WorkflowSettingsError('WORKFLOW_PROVIDER_NOT_SUPPORTED',400);
  if(id==='reader'&&!isSmallReader({...settings,effort:settings.effort??'medium'}))throw new WorkflowSettingsError('WORKFLOW_BULK_MODEL_REFUSED',400);
  if(settings.schedule.kind==='daily')settings.schedule.times.sort();return settings;
}
/** Codex → Claude for one workflow (15/11). Effort is kept; the Reader stays on the small model and keeps its caps. */
export function claudeWorkflowSettings(id:WorkflowId,settings:WorkflowSettings):WorkflowSettings{
  if(settings.provider!=='codex')return settings;
  const mapped=CLAUDE_FOR_CODEX[settings.model as CodexModel]??'claude-haiku-5-5';
  const limits=settings.limits.kind==='codex'?{...settings.limits,kind:'calls' as const}:settings.limits;
  return {...settings,provider:'claude',model:id==='reader'?'claude-haiku-5-5':mapped,limits};
}
export function settingsRisks(before:WorkflowSettings,after:WorkflowSettings):SettingsRisk[]{
  const risks:SettingsRisk[]=[];if(!before.enabled&&after.enabled)risks.push('enabled');
  if(before.model!==after.model)risks.push('model-cost-unclassified');
  if(before.effort!==after.effort&&(before.effort===null||after.effort===null||MODEL_EFFORTS.indexOf(after.effort)>MODEL_EFFORTS.indexOf(before.effort)))risks.push('effort-increase');
  const frequency=(s:WorkflowSettings['schedule'])=>s.kind==='manual'?0:s.kind==='interval'?1440/s.minutes:s.times.length;
  const wake=(s:WorkflowSettings['schedule'])=>s.kind!=='manual'&&s.onWake;
  if(frequency(after.schedule)>frequency(before.schedule)||!wake(before.schedule)&&wake(after.schedule))risks.push('frequency-increase');
  const increased=(a:unknown,b:unknown):boolean=>{
    if(b===null)return typeof a==='number'; // Removing a daily limit is an increase.
    if(typeof b==='number')return typeof a==='number'&&b>a;
    return Boolean(b&&typeof b==='object'&&Object.entries(b).some(([key,v])=>increased((a as Record<string,unknown>)?.[key],v)));
  };
  if(increased(before.limits,after.limits)||after.limits.kind==='claude'&&after.limits.policy==='native'&&(before.limits.kind!=='claude'||before.limits.policy!=='native'))risks.push('limit-increase');
  return risks;
}

/** A model id in words: « claude-opus-5-5 » → « Opus 5.5 », « gpt-6.1-sol » → « GPT-6.1 Sol ». */
export function modelWords(model:string):string{
  const claude=/^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model);if(claude)return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  const gpt=/^gpt-([\d.]+)-([a-z]+)$/.exec(model);if(gpt)return `GPT-${gpt[1]} ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}`;
  return model;
}
const scheduleWords=(s:WorkflowSettings['schedule'])=>s.kind==='manual'?'à la demande':s.kind==='interval'
  ?(s.minutes%60===0?`toutes les ${s.minutes/60} h`:`toutes les ${s.minutes} min`)+(s.onWake?', et au réveil du Mac':'')
  :`${s.times.length} réveil${s.times.length>1?'s':''} par jour (${s.times.join(', ')})`+(s.onWake?', et au réveil du Mac':'');
/** « Europe/Paris » → « Paris », « America/New_York » → « New York ». */
export const zoneWords=(zone:string)=>zone.split('/').at(-1)!.replace(/_/g,' ');
const LIMIT_WORDS:Record<string,[string,(n:number)=>string]>={
  maxBudgetUsd:['budget par tour',n=>`${n.toLocaleString('fr-FR',{maximumFractionDigits:2})} $`],maxTurns:['tours',n=>String(n)],maxTimeMs:['durée',n=>n>=60_000?`${Math.round(n/60_000)} min`:`${Math.round(n/1000)} s`],
  maxBudgetPerDay:['budget par jour',n=>`${n.toLocaleString('fr-FR',{maximumFractionDigits:2})} $`],maxCallsPerDay:['appels par jour',n=>String(n)],maxTokensPerDay:['tokens par jour',n=>n.toLocaleString('fr-FR')],
};
/**
 * #610: the settings change in his words, one short line per change, never the raw settings.
 * The settings confirmation card shows these lines; the agent's notice keeps the full values.
 */
export function settingsChangeLines(id:WorkflowId,before:WorkflowSettings,after:WorkflowSettings):string[]{
  const who=`Le ${labels[id]}`,lines:string[]=[];
  if(before.enabled!==after.enabled)lines.push(after.enabled?`${who} serait activé.`:`${who} serait arrêté.`);
  const provider=(p:string)=>p==='claude'?'Claude':p==='codex'?'Codex':p;
  if(before.provider!==after.provider)lines.push(`${who} passerait sur ${provider(after.provider)} (aujourd’hui ${provider(before.provider)}).`);
  if(before.model!==after.model)lines.push(`${who} passerait à ${modelWords(after.model)} (aujourd’hui ${modelWords(before.model)}).`);
  if(before.effort!==after.effort)lines.push(`Effort : ${before.effort??'par défaut'} → ${after.effort??'par défaut'}.`);
  // #610: the time zone has its own line; the wake line compares the rest, so no line reads « X → X ».
  const zone=(sc:WorkflowSettings['schedule'])=>sc.kind==='daily'?sc.timezone:null,bz=zone(before.schedule),az=zone(after.schedule);
  const bs=bz&&az?{...before.schedule,timezone:''} as WorkflowSettings['schedule']:before.schedule,as=bz&&az?{...after.schedule,timezone:''} as WorkflowSettings['schedule']:after.schedule;
  if(bz&&az&&bz!==az)lines.push(`Fuseau horaire : ${zoneWords(bz)} → ${zoneWords(az)}.`);
  if(bs.kind==='daily'&&as.kind==='daily'&&bs.times.length!==as.times.length&&bs.onWake===as.onWake)lines.push(`${who} passerait de ${bs.times.length} à ${as.times.length} réveils par jour (${as.times.join(', ')}).`);
  else if(JSON.stringify(bs)!==JSON.stringify(as)){
    const [x,y]=[scheduleWords(before.schedule),scheduleWords(after.schedule)];
    lines.push(x!==y?`Réveils : ${x} → ${y}.`:'Le rythme des réveils changerait.');
  }
  const flat=(l:WorkflowSettings['limits'])=>{const out:Record<string,number|null|string>={};
    for(const [k,v] of Object.entries(l)){if(v&&typeof v==='object')for(const [kk,vv] of Object.entries(v))out[`${k}.${kk}`]=vv as number;else out[k]=v as number|null|string;}return out;};
  const a=flat(before.limits),b=flat(after.limits);
  for(const key of new Set([...Object.keys(a),...Object.keys(b)])){
    if(key==='kind'||a[key]===b[key])continue;
    if(key==='policy'){lines.push(b[key]==='native'?'Plus de plafond en dollars par réveil : les fenêtres du forfait limitent le travail.':'Un plafond en dollars par réveil reviendrait.');continue;}
    // #610: a limit without words still gets its own plain line; its exact values stay in the agent's notice.
    const [scope,field]=key.includes('.')?key.split('.'):[null,key],words=LIMIT_WORDS[field];if(!words){lines.push('Un autre plafond changerait.');continue;}
    // #610: a value is shown at the precision that makes the change visible (60 s → 66 s, never « 1 min → 1 min »).
    let show=(v:unknown)=>typeof v==='number'?words[1](v):'sans plafond';
    if(show(a[key])===show(b[key]))show=(v:unknown)=>typeof v!=='number'?'sans plafond':field==='maxTimeMs'?`${(v/1000).toLocaleString('fr-FR')} s`:v.toLocaleString('fr-FR',{maximumFractionDigits:4})+(field.includes('Budget')?' $':'');
    lines.push(`${words[0][0].toUpperCase()}${words[0].slice(1)}${scope==='human'?' (tour lancé par toi)':scope==='automatic'?' (tour automatique)':''} : ${show(a[key])} → ${show(b[key])}.`);
  }
  return lines.length?lines:[`Les réglages du ${labels[id]} changeraient.`];
}

/** The append-only change journal is the single source of current settings. */
export class WorkflowSettingsRegistry {
  private timer:ReturnType<typeof setInterval>|null=null;
  constructor(readonly db:DatabaseSync,seeds:Partial<Record<WorkflowId,WorkflowSettings>>,private attention:AttentionStore,
    private announce:(actor:SettingsActor,id:string,text:string)=>void=()=>{},private now:()=>number=Date.now){
    db.exec(`CREATE TABLE IF NOT EXISTS workflow_settings_changes(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL,UNIQUE(workflow_id,version));
      CREATE TABLE IF NOT EXISTS workflow_settings_operations(request_id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,kind TEXT NOT NULL,target_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_settings_proposals(id TEXT PRIMARY KEY,question_id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_settings_notices(id TEXT PRIMARY KEY,payload TEXT NOT NULL,sent INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS workflow_settings_migrations(id TEXT PRIMARY KEY,at TEXT NOT NULL);`);
    this.tx(()=>{
      const existing=Boolean(this.latest('coach')||this.latest('tutor'));
      for(const id of WorkflowIdSchema.options)if(!this.latest(id)&&seeds[id])this.apply(id,validateWorkflowSettings(id,seeds[id]!),{kind:'system',id:'settings-registry-migration'},randomUUID(),'Import des réglages existants ; Lecteur Luna/max demandé par Owner le 25/10.',null,null);
      // One Coach wake cost $3.98 on 01/11 (a 493k-token conversation with a cold cache), so a $1 cap stopped every wake. The daily cap stays.
      const wakeCost='2026-11-01-coach-wake-cost';
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(wakeCost)){
        const coach=this.latest('coach')?.after;
        if(existing&&coach?.limits.kind==='claude'&&coach.limits.automatic.maxBudgetUsd<=1)this.apply('coach',{...coach,limits:{...coach.limits,automatic:{...coach.limits.automatic,maxBudgetUsd:5}}},{kind:'system',id:wakeCost},randomUUID(),'Plafond par réveil du Coach porté à 5 $. Plafond du jour inchangé.',null,null);
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(wakeCost,this.stamp());
      }
      // Wakes have no dollar cap: the model plan's usage windows are the limit (server/plan-usage.ts).
      const noCaps='2026-11-01-no-dollar-caps';
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(noCaps)){
        if(existing)for(const id of ['coach','tutor'] as const){
          const prior=this.latest(id)?.after;
          if(prior?.limits.kind==='claude'&&(prior.limits.policy!=='native'||prior.limits.maxBudgetPerDay!==null))this.apply(id,{...prior,limits:{...prior.limits,policy:'native',maxBudgetPerDay:null}},{kind:'system',id:noCaps},randomUUID(),'No dollar cap on wakes. Automatic work now stops near the plan\'s usage windows.',null,null);
        }
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(noCaps,this.stamp());
      }
      // 15/11: no ChatGPT login. Once, append a Claude version for every workflow still on Codex. History rows stay.
      const noChatgpt='2026-11-15-no-chatgpt';
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(noChatgpt)){
        for(const id of WorkflowIdSchema.options){
          const prior=this.latest(id)?.after;
          if(prior?.provider==='codex')this.apply(id,validateWorkflowSettings(id,claudeWorkflowSettings(id,prior)),{kind:'system',id:noChatgpt},randomUUID(),'No ChatGPT login since 15/11: Codex moves to Claude (Luna → Haiku, Sol → Sonnet, Astra → Opus). Effort and daily caps kept.',null,null);
        }
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(noChatgpt,this.stamp());
      }
      // 17/11: the Reader on Haiku at effort max thought until its output limit; the 120 s call limit stopped 25 batches.
      // Once, a Board that already had a Reader there moves it to medium. A later choice of max is his and is kept.
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(READER_EFFORT_MIGRATION)){
        const prior=this.latest('reader')?.after;
        if(existing&&prior?.provider==='claude'&&prior.model==='claude-haiku-5-5'&&prior.effort==='max')this.apply('reader',{...prior,effort:SMALL_READER_EFFORT},{kind:'system',id:READER_EFFORT_MIGRATION},randomUUID(),'Reader on Haiku 5.5: effort max thought until the output limit, and the 120 s call limit stopped 25 batches (READER_CALL_TIMEOUT, 17 Nov). Effort medium.',null,null);
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(READER_EFFORT_MIGRATION,this.stamp());
      }
      const migration='2026-10-26-role-wake-costs';
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(migration)){
        if(existing)for(const id of ['coach','tutor'] as const){
          const prior=this.latest(id)!.after;
          const schedule:WorkflowSettings['schedule']=id==='tutor'?{kind:'manual'}:prior.schedule.kind==='interval'?{...prior.schedule,minutes:Math.max(360,prior.schedule.minutes)}:prior.schedule;
          if(JSON.stringify(schedule)!==JSON.stringify(prior.schedule))this.apply(id,{...prior,schedule},{kind:'system',id:migration},randomUUID(),id==='tutor'?'Tuteur sur événements seulement, demandé le 26/10.':'Réveil du Coach espacé à six heures, demandé le 26/10.',null,null);
        }
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(migration,this.stamp());
      }
      const authoring='2026-10-26-tutor-authoring-four-dollars';
      if(!this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(authoring)){
        const prior=this.latest('tutor')!.after;
        // Explicit 26/10 instruction: change the old $1 automatic cap only.
        // Keep the daily budget, enabled state and any other customized cap.
        if(existing&&prior.limits.kind==='claude'&&prior.limits.automatic.maxBudgetUsd===1){
          this.apply('tutor',{...prior,limits:{...prior.limits,automatic:{...prior.limits.automatic,maxBudgetUsd:4}}},
            {kind:'system',id:authoring},randomUUID(),'Tour automatique du Tuteur à 4 $, demandé le 26/10 ; plafond journalier inchangé.',null,null);
        }
        this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(authoring,this.stamp());
      }
    });
  }
  private tx<T>(fn:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const result=fn();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}}
  private stamp(){return new Date(this.now()).toISOString();}
  private latest(id:WorkflowId):WorkflowSettingsChange|null{const row=this.db.prepare('SELECT payload FROM workflow_settings_changes WHERE workflow_id=? ORDER BY version DESC LIMIT 1').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):null;}
  private table(name:string){return Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name));}
  get(id:WorkflowId):WorkflowSettingsEntry{
    WorkflowIdSchema.parse(id);const change=this.latest(id);if(!change)throw new WorkflowSettingsError('WORKFLOW_NOT_FOUND',404);
    let running=false,activeVersion:number|null=null;
    const table=id==='reader'?'personal_reader_jobs':'personal_agent_runs';
    if(this.table(table)){
      const row=this.db.prepare(id==='reader'?"SELECT payload FROM personal_reader_jobs WHERE status='running' ORDER BY rowid DESC LIMIT 1":"SELECT payload FROM personal_agent_runs WHERE role=? AND status IN ('running','retrying') ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END,rowid LIMIT 1").get(...(id==='reader'?[]:[id])) as {payload:string}|undefined;
      if(row){const run=JSON.parse(row.payload);running=run.status==='running';activeVersion=run.settingsVersion??null;}
    }
    return {id,kind:id==='reader'?'routine':'agent',label:labels[id],version:change.version,settings:change.after,updatedAt:change.at,capabilities:settingsCapabilities(id,change.after.provider),running,activeVersion};
  }
  snapshot(){return {entries:WorkflowIdSchema.options.filter(id=>this.latest(id)).map(id=>this.get(id)),proposals:this.proposals()};}
  history(id:WorkflowId){WorkflowIdSchema.parse(id);return {changes:(this.db.prepare('SELECT payload FROM workflow_settings_changes WHERE workflow_id=? ORDER BY version DESC').all(id) as {payload:string}[]).map(r=>JSON.parse(r.payload) as WorkflowSettingsChange),proposals:this.proposals().filter(p=>p.workflowId===id)};}
  proposals():WorkflowSettingsProposal[]{return (this.db.prepare('SELECT payload FROM workflow_settings_proposals ORDER BY rowid DESC LIMIT 100').all() as {payload:string}[]).map(r=>JSON.parse(r.payload));}
  private proposal(id:string):WorkflowSettingsProposal{return JSON.parse((this.db.prepare('SELECT payload FROM workflow_settings_proposals WHERE id=?').get(id) as {payload:string}).payload);}
  private notice(actor:SettingsActor,text:string){if(actor.kind==='coordinator')this.db.prepare('INSERT INTO workflow_settings_notices VALUES(?,?,0)').run(randomUUID(),JSON.stringify({actor,text}));}
  start(){if(this.timer)return;this.flushNotices();this.timer=setInterval(()=>this.flushNotices(),30_000).unref();}
  stop(){if(this.timer)clearInterval(this.timer);this.timer=null;}
  flushNotices(){for(const row of this.db.prepare('SELECT id,payload FROM workflow_settings_notices WHERE sent=0 ORDER BY rowid').all() as {id:string;payload:string}[]){try{const notice=JSON.parse(row.payload);this.announce(notice.actor,row.id,notice.text);this.db.prepare('UPDATE workflow_settings_notices SET sent=1 WHERE id=?').run(row.id);}catch{/* Durable outbox: retry without duplicating an acknowledged announcement. */}}}
  private apply(id:WorkflowId,settings:WorkflowSettings,actor:SettingsActor,requestId:string,reason:string,rollbackOf:number|null,approval:WorkflowSettingsChange['approval']):WorkflowSettingsChange{
    const prior=this.latest(id),change:WorkflowSettingsChange={id:randomUUID(),workflowId:id,version:(prior?.version??0)+1,requestId,at:this.stamp(),actor,before:prior?.after??null,after:settings,reason,rollbackOf,approval};
    this.db.prepare('INSERT INTO workflow_settings_changes VALUES(?,?,?,?)').run(change.id,id,change.version,JSON.stringify(change));
    this.notice(actor,`${labels[id]} : réglages appliqués, version ${change.version}, au prochain passage. ${reason}\nAvant : ${JSON.stringify(change.before)}\nAprès : ${JSON.stringify(settings)}`);return change;
  }
  private result(kind:string,target:string):WorkflowSettingsResult{
    if(kind==='change'){const change=JSON.parse((this.db.prepare('SELECT payload FROM workflow_settings_changes WHERE id=?').get(target) as {payload:string}).payload) as WorkflowSettingsChange;return {status:'applied',entry:this.get(change.workflowId),change};}
    const proposal=this.proposal(target);if(proposal.changeId)return this.result('change',proposal.changeId);return {status:'confirmation-required',entry:this.get(proposal.workflowId),proposal};
  }
  update(id:WorkflowId,raw:unknown,actor:SettingsActor):WorkflowSettingsResult{const input=WorkflowUpdateSchema.parse(raw);return this.mutate(id,input,actor,null);}
  rollback(id:WorkflowId,raw:unknown,actor:SettingsActor):WorkflowSettingsResult{
    const input=WorkflowRollbackSchema.parse(raw);const row=this.db.prepare('SELECT payload FROM workflow_settings_changes WHERE workflow_id=? AND version=?').get(id,input.targetVersion) as {payload:string}|undefined;
    if(!row)throw new WorkflowSettingsError('WORKFLOW_VERSION_NOT_FOUND',404);
    return this.mutate(id,{...input,settings:JSON.parse(row.payload).after},actor,input.targetVersion);
  }
  private mutate(id:WorkflowId,input:WorkflowSettingsUpdate|WorkflowSettingsRollback&{settings:WorkflowSettings},actor:SettingsActor,rollbackOf:number|null):WorkflowSettingsResult{
    WorkflowIdSchema.parse(id);const settings=validateWorkflowSettings(id,input.settings),fingerprint=hash([id,input,actor,rollbackOf]);
    if(id==='tutor'&&settings.schedule.kind!=='manual')throw new WorkflowSettingsError('TUTOR_EVENT_SCHEDULE_ONLY');
    const result=this.tx(()=>{
      const old=this.db.prepare('SELECT * FROM workflow_settings_operations WHERE request_id=?').get(input.requestId) as {input_hash:string;kind:string;target_id:string}|undefined;
      if(old){if(old.input_hash!==fingerprint)throw new WorkflowSettingsError('WORKFLOW_REQUEST_CONFLICT');return this.result(old.kind,old.target_id);}
      const entry=this.get(id);if(entry.version!==input.expectedVersion)throw new WorkflowSettingsError('WORKFLOW_VERSION_CONFLICT');
      const risks=settingsRisks(entry.settings,settings);
      if(actor.kind==='coordinator'&&risks.length){
        if(!actor.nativeId||!actor.nativeId.match(/^(claude|codex):[a-f0-9-]{36}$/i))throw new WorkflowSettingsError('WORKFLOW_COORDINATOR_ID_REQUIRED',403);
        const questionRequestId=randomUUID(),proposal:WorkflowSettingsProposal={id:randomUUID(),workflowId:id,expectedVersion:entry.version,before:entry.settings,after:settings,requestedBy:actor,reason:input.reason,createdAt:this.stamp(),status:'pending',questionId:'input:'+questionRequestId,changeId:null,risks};
        // #610: a fixed text in his words. Line one says what changes, line two asks; no raw settings. The agent's reason shows only when it is plain.
        const lines=settingsChangeLines(id,entry.settings,settings),reason=input.reason.trim(),plainReason=rawDataIn(reason).length?null:reason;
        const document={schema:'board.question/1' as const,format:'choose' as const,purpose:'decision' as const,title:`Réglages du ${labels[id]}`,
          ask:`${lines.length>1?`${lines[0].replace(/\.$/,'')}, et ${lines.length-1} autre${lines.length>2?'s':''} changement${lines.length>2?'s':''}.`:lines[0]} Appliquer au prochain passage ?`.slice(0,600),
          why:'Ce changement peut coûter plus. Rien ne change sans ton accord.',
          context:[{type:'text' as const,md:[lines.length>1?lines.map(l=>`- ${l}`).join('\n'):'',plainReason?`Pourquoi, selon l’agent : ${plainReason}`:''].filter(Boolean).join('\n\n')||'Ton accord est demandé avant tout changement.'}],
          options:[{id:'approve',label:'Appliquer',consequence:'Le changement s’applique au prochain passage.'},{id:'reject',label:'Garder les réglages actuels',consequence:'Rien ne change.'}],accepts:{text:true}};
        this.attention.askInTransaction({sessionId:actor.nativeId,parent:actor.nativeId.split(':')[1],toolUseId:'settings-'+proposal.id,attribution:'connection'},{requestId:questionRequestId,document});
        this.db.prepare('INSERT INTO workflow_settings_proposals VALUES(?,?,?)').run(proposal.id,proposal.questionId,JSON.stringify({...proposal,rollbackOf}));
        this.db.prepare('INSERT INTO workflow_settings_operations VALUES(?,?,?,?)').run(input.requestId,fingerprint,'proposal',proposal.id);
        this.notice(actor,`${labels[id]} : confirmation demandée, aucun changement appliqué. ${input.reason}\nCarte : /inbox/${encodeURIComponent(proposal.questionId)}`);
        return {status:'confirmation-required' as const,entry,proposal};
      }
      const change=this.apply(id,settings,actor,input.requestId,input.reason,rollbackOf,null);this.db.prepare('INSERT INTO workflow_settings_operations VALUES(?,?,?,?)').run(input.requestId,fingerprint,'change',change.id);return {status:'applied' as const,entry:this.get(id),change};
    });this.flushNotices();return result;
  }
  /** Runs inside the human answer transaction. A coordinator cannot call this through MCP. */
  closeInTransaction(request:InputRequest){
    const row=this.db.prepare('SELECT payload FROM workflow_settings_proposals WHERE question_id=?').get(request.id) as {payload:string}|undefined;if(!row)return;
    const proposal=JSON.parse(row.payload) as WorkflowSettingsProposal;if(proposal.status!=='pending')return;
    proposal.status='rejected';this.db.prepare('UPDATE workflow_settings_proposals SET payload=? WHERE id=?').run(JSON.stringify(proposal),proposal.id);
    this.notice(proposal.requestedBy,`${labels[proposal.workflowId]} : modification non appliquée, confirmation fermée ou supprimée.`);
  }
  answerInTransaction(request:InputRequest){
    if(!request.answer)return;const row=this.db.prepare('SELECT payload FROM workflow_settings_proposals WHERE question_id=?').get(request.id) as {payload:string}|undefined;if(!row)return;
    const proposal=JSON.parse(row.payload) as WorkflowSettingsProposal&{rollbackOf:number|null};if(proposal.status!=='pending')return;
    if(request.answer.choice!=='approve')proposal.status='rejected';
    else if(this.get(proposal.workflowId).version!==proposal.expectedVersion)proposal.status='stale';
    else{const change=this.apply(proposal.workflowId,proposal.after,proposal.requestedBy,request.answer.requestId,proposal.reason,proposal.rollbackOf,{questionId:request.id,answerRequestId:request.answer.requestId});proposal.status='applied';proposal.changeId=change.id;}
    this.db.prepare('UPDATE workflow_settings_proposals SET payload=? WHERE id=?').run(JSON.stringify(proposal),proposal.id);
    if(proposal.status!=='applied')this.notice(proposal.requestedBy,`${labels[proposal.workflowId]} : modification non appliquée (${proposal.status==='stale'?'version modifiée entre-temps':'confirmation refusée ou non explicite'}).`);
  }
}
