import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CLAUDE_FOR_CODEX, CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS } from '../shared/model-settings';
import type { EditableRoutineId, RoutineStageModel, RoutineStageSettingsEntry, RoutineStageSettingsChange, RoutineStageSettingsResult } from '../shared/workflow-details';
import { digest } from './personal-agent-runtime';
import { PRIVATE_ROUTINE, safeWorkflowText } from './workflow-safe';
import { isSmallReader, READER_EFFORT_MIGRATION, SMALL_READER_EFFORT } from './scheduled-reader-policy';

export const PIPELINE_IDS=['morning-brief','work-recall','evening-course'] as const;
export const PIPELINE_DEFAULTS:Record<EditableRoutineId,Record<string,RoutineStageModel>>={
  'morning-brief':{readers:{provider:'claude',model:'claude-haiku-5-5',effort:SMALL_READER_EFFORT},synthesis:{provider:'claude',model:'claude-opus-5-5',effort:'high'}},
  'work-recall':{readers:{provider:'claude',model:'claude-haiku-5-5',effort:'medium'},synthesis:{provider:'claude',model:'claude-haiku-5-5',effort:'medium'}},
  'evening-course':{readers:{provider:'claude',model:'claude-haiku-5-5',effort:'medium'},consolidation:{provider:'claude',model:'claude-opus-5-5',effort:'high'}},
};
/** #609: cold reader model for non-screen, non-practice cards before posting. */
export const COLD_READER_MODEL:RoutineStageModel={provider:'claude',model:'claude-sonnet-5-5',effort:'medium'};
/** 15/11: the evening course reads bulk material on the small model, then Opus reads a summary under 16,000 characters. */
export const EVENING_READERS_MIGRATION='2026-11-15-evening-course-readers';
/**
 * 17/11: the 15/11 migration kept Luna's effort max when the work recall moved to Haiku 5.5. At max, Haiku thought
 * until its 128,000-token output limit on the first reader batch (15, 16 and 17 Nov) and every recall timed out.
 * Once, the readers move to medium (the default) and the synthesis, which reads under 16,000 characters, to high.
 */
export const WORK_RECALL_EFFORT_MIGRATION='2026-11-17-work-recall-haiku-effort';
export const WORK_RECALL_EFFORTS={readers:'medium',synthesis:'high'} as const;
export const NATIVE_SCHEDULE_REASON='Le planificateur Codex possède cet horaire ; sa mise à jour native conditionnelle n’est pas qualifiée.';
export const NATIVE_TRIGGER_REASON='Le modèle du déclencheur appartient à l’automation Codex ; sa modification native n’est pas qualifiée.';
export class RoutineStageSettingsError extends Error{constructor(readonly code:string,readonly status:400|404|409=409,readonly reason:string|null=null){super(code);}}
const reason=z.string().trim().min(1).max(1000).refine(v=>!PRIVATE_ROUTINE.test(v)&&!safeWorkflowText(v).redacted);
const common={requestId:z.string().uuid(),expectedVersion:z.number().int().positive(),reason};
const model=z.discriminatedUnion('provider',[
  z.object({provider:z.literal('codex'),model:z.enum(CODEX_MODELS),effort:z.enum(MODEL_EFFORTS)}).strict(),
  z.object({provider:z.literal('claude'),model:z.enum(CLAUDE_MODELS),effort:z.enum(MODEL_EFFORTS)}).strict(),
]);
const update=z.object({...common,stages:z.record(z.string().min(1).max(60),model)}).strict();
const rollback=z.object({...common,targetVersion:z.number().int().positive()}).strict();
export function pipelineId(raw:string):EditableRoutineId{if(!(PIPELINE_IDS as readonly string[]).includes(raw))throw new RoutineStageSettingsError('ROUTINE_SETTINGS_NOT_QUALIFIED',409,'Cette routine conserve son réglage natif ou le registre existant.');return raw as EditableRoutineId;}
/** The migration id of 15/11: no ChatGPT login, so every Codex stage moves to its Claude counterpart. */
export const NO_CHATGPT_MIGRATION='2026-11-15-no-chatgpt';
/** Codex → Claude for one stage. Effort is kept. A reader stays on the small model whatever it was before. */
export function claudeStage(key:string,stage:RoutineStageModel):RoutineStageModel{
  if(stage.provider!=='codex')return stage;
  const mapped:RoutineStageModel={provider:'claude',model:CLAUDE_FOR_CODEX[stage.model as keyof typeof CLAUDE_FOR_CODEX]??'claude-haiku-5-5',effort:stage.effort};
  return key==='readers'&&!isSmallReader(mapped)?{...mapped,model:'claude-haiku-5-5'}:mapped;
}
export function stageModel(value:unknown,provider:'claude'|'codex'):RoutineStageModel{const v=model.parse(value);if(v.provider!==provider)throw new RoutineStageSettingsError('ROUTINE_PROVIDER_CHANGE_REFUSED',400,'Les outils et permissions de cette étape sont qualifiés uniquement pour '+provider+'.');return v;}

/** Workers read this append-only journal at admission. No detached UI copy of model settings. */
export class RoutineStageSettings {
  constructor(private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS routine_stage_settings(id TEXT PRIMARY KEY,routine_id TEXT NOT NULL,version INTEGER NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(routine_id,version))');
    this.tx(()=>{for(const id of PIPELINE_IDS)if(!this.latest(id))this.append(id,structuredClone(PIPELINE_DEFAULTS[id]),randomUUID(),'Initialisation des modèles des exécuteurs.','system',null,'seed:'+id);});
    // A Board seeded before 6 Nov still reads with Sol. One system entry moves its readers to Luna; a human change after that is kept.
    this.tx(()=>{const latest=this.latest('work-recall');if(latest&&latest.version===1&&latest.after.readers?.model==='gpt-6.1-sol')this.append('work-recall',{...latest.after,readers:{provider:'codex',model:'gpt-6-luna',effort:'medium'}},randomUUID(),'Lecture en volume jamais sur Sol (Owner, 06/11) : lecteurs sur gpt-6-luna.','system',null,'migration:work-recall-readers-luna');});
    // 15/11: no ChatGPT login any more. Once, append a new version for each routine with a Codex stage; history rows stay.
    // A later choice of a Codex model is kept: the migration id is recorded and never runs again.
    db.exec('CREATE TABLE IF NOT EXISTS workflow_settings_migrations(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
    const migration=NO_CHATGPT_MIGRATION+':routine-stages';
    this.tx(()=>{
      if(this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(migration))return;
      for(const id of PIPELINE_IDS){
        const latest=this.latest(id);if(!latest||!Object.values(latest.after).some(s=>s.provider==='codex'))continue;
        const stages=Object.fromEntries(Object.entries(latest.after).map(([key,s])=>[key,claudeStage(key,s)]));
        this.append(id,stages,randomUUID(),'No ChatGPT login since 15/11: Codex stages move to Claude (Luna → Haiku, Sol → Sonnet, Astra → Opus). Effort kept.','system',null,'migration:'+NO_CHATGPT_MIGRATION);
      }
      this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(migration,new Date().toISOString());
    });
    // Once: a Board seeded before 15/11 has no evening reader stage. Append one on the small model; consolidation is kept.
    this.tx(()=>{
      if(this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(EVENING_READERS_MIGRATION))return;
      const latest=this.latest('evening-course');
      if(latest&&!latest.after.readers)this.append('evening-course',{readers:PIPELINE_DEFAULTS['evening-course'].readers,...latest.after},randomUUID(),'Evening course: bulk material is read on the small model (Haiku 5.5) first; the consolidation model reads a summary under 16,000 characters.','system',null,'migration:'+EVENING_READERS_MIGRATION);
      this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(EVENING_READERS_MIGRATION,new Date().toISOString());
    });
    // Once: a work recall left on Haiku at effort max by the 15/11 migration gets explicit bounded efforts.
    this.tx(()=>{
      if(this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(WORK_RECALL_EFFORT_MIGRATION))return;
      const latest=this.latest('work-recall');
      const runaway=(key:keyof typeof WORK_RECALL_EFFORTS)=>{const s=latest?.after[key];return s?.provider==='claude'&&s.model==='claude-haiku-5-5'&&s.effort==='max';};
      if(latest&&(runaway('readers')||runaway('synthesis'))){
        const stages=Object.fromEntries(Object.entries(latest.after).map(([key,s])=>[key,Object.hasOwn(WORK_RECALL_EFFORTS,key)&&runaway(key as keyof typeof WORK_RECALL_EFFORTS)?{...s,effort:WORK_RECALL_EFFORTS[key as keyof typeof WORK_RECALL_EFFORTS]}:s]));
        this.append('work-recall',stages,randomUUID(),'Work recall on Haiku 5.5: effort max thought until the output limit and timed out (15–17 Nov). Readers at medium, synthesis at high.','system',null,'migration:'+WORK_RECALL_EFFORT_MIGRATION);
      }
      this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(WORK_RECALL_EFFORT_MIGRATION,new Date().toISOString());
    });
    // Once (17/11): the morning brief's readers left on Haiku at effort max move to medium, as the Reader does.
    this.tx(()=>{
      const migration=READER_EFFORT_MIGRATION+':morning-brief';
      if(this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(migration))return;
      const latest=this.latest('morning-brief'),readers=latest?.after.readers;
      if(latest&&readers?.provider==='claude'&&readers.model==='claude-haiku-5-5'&&readers.effort==='max')
        this.append('morning-brief',{...latest.after,readers:{...readers,effort:SMALL_READER_EFFORT}},randomUUID(),'Morning brief readers on Haiku 5.5: effort max thinks until the output limit (the Reader timed out on 17 Nov). Readers at medium.','system',null,'migration:'+READER_EFFORT_MIGRATION);
      this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(migration,new Date().toISOString());
    });
  }
  private tx<T>(f:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const r=f();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
  private latest(id:EditableRoutineId):RoutineStageSettingsChange|null{const row=this.db.prepare('SELECT payload FROM routine_stage_settings WHERE routine_id=? ORDER BY version DESC LIMIT 1').get(id) as {payload:string}|undefined;return row?JSON.parse(row.payload):null;}
  get(raw:string):RoutineStageSettingsEntry{const id=pipelineId(raw),latest=this.latest(id)!;return {routineId:id,version:latest.version,updatedAt:latest.at,stages:latest.after};}
  history(raw:string){const id=pipelineId(raw);return {changes:this.db.prepare('SELECT payload FROM routine_stage_settings WHERE routine_id=? ORDER BY version DESC LIMIT 100').all(id).map(r=>JSON.parse(r.payload as string) as RoutineStageSettingsChange)};}
  private validated(id:EditableRoutineId,stages:Record<string,RoutineStageModel>){
    const expected=PIPELINE_DEFAULTS[id];if(Object.keys(stages).some(k=>!Object.hasOwn(expected,k)))throw new RoutineStageSettingsError('ROUTINE_STAGE_NOT_QUALIFIED',409,NATIVE_TRIGGER_REASON);
    if(Object.keys(expected).some(k=>!Object.hasOwn(stages,k)))throw new RoutineStageSettingsError('ROUTINE_STAGE_MISSING',400);
    return Object.fromEntries(Object.entries(stages).map(([key,v])=>{
      const selected=stageModel(v,v.provider); // Since 15/11 each stage runs on Claude or Codex.
      if(key==='readers'&&!isSmallReader(selected))throw new RoutineStageSettingsError('ROUTINE_BULK_MODEL_REFUSED',400);
      return [key,selected];
    }));
  }
  private append(id:EditableRoutineId,stages:Record<string,RoutineStageModel>,requestId:string,reason:string,actor:'system'|'Owner',rollbackOf:number|null,inputHash:string):RoutineStageSettingsResult{
    const prior=this.latest(id),change:RoutineStageSettingsChange={id:randomUUID(),routineId:id,version:(prior?.version??0)+1,requestId,at:new Date().toISOString(),actor,before:prior?.after??null,after:stages,reason,rollbackOf};
    this.db.prepare('INSERT INTO routine_stage_settings VALUES(?,?,?,?,?,?)').run(change.id,id,change.version,requestId,inputHash,JSON.stringify(change));return {entry:this.get(id),change};
  }
  mutate(rawId:string,raw:unknown,action:'update'|'rollback'='update'):RoutineStageSettingsResult{
    const id=pipelineId(rawId);
    if(raw&&typeof raw==='object'&&['schedule','rrule','hour','time'].some(k=>Object.hasOwn(raw,k)))throw new RoutineStageSettingsError('ROUTINE_SCHEDULE_NOT_QUALIFIED',409,NATIVE_SCHEDULE_REASON);
    const input=(action==='update'?update:rollback).safeParse(raw);if(!input.success)throw new RoutineStageSettingsError('ROUTINE_SETTINGS_INVALID',400);
    const v=input.data,fingerprint=digest([id,action,v]);
    return this.tx(()=>{
      const prior=this.db.prepare('SELECT input_hash,payload FROM routine_stage_settings WHERE request_id=?').get(v.requestId) as {input_hash:string;payload:string}|undefined;
      if(prior){if(prior.input_hash!==fingerprint)throw new RoutineStageSettingsError('ROUTINE_SETTINGS_REQUEST_CONFLICT');return {entry:this.get(id),change:JSON.parse(prior.payload)};}
      if(this.get(id).version!==v.expectedVersion)throw new RoutineStageSettingsError('ROUTINE_SETTINGS_VERSION_CONFLICT');
      let stages:Record<string,RoutineStageModel>,target:number|null=null;
      if('stages' in v)stages=this.validated(id,v.stages);
      else{const row=this.db.prepare('SELECT payload FROM routine_stage_settings WHERE routine_id=? AND version=?').get(id,v.targetVersion) as {payload:string}|undefined;if(!row)throw new RoutineStageSettingsError('ROUTINE_SETTINGS_VERSION_NOT_FOUND',404);stages=this.validated(id,JSON.parse(row.payload).after);target=v.targetVersion;}
      return this.append(id,stages,v.requestId,v.reason,'Owner',target,fingerprint);
    });
  }
}
