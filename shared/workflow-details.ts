import type { WorkflowId, WorkflowSettingsEntry } from './workflow-settings';
import type { WorkflowsSnapshot } from './personal';
import type { ModelId, ModelEffort } from './model-settings';

export const ROUTINE_IDS = ['morning-brief','work-recall','evening-course','teaching-review','memory-consolidation','watch','reader','coach','tutor','feedback-review'] as const;
export type RoutineId = typeof ROUTINE_IDS[number];
const ROUTINE_PAGE_KEYS:Record<RoutineId,string>={'morning-brief':'brief','work-recall':'recall','evening-course':'evening','teaching-review':'review','memory-consolidation':'memory',watch:'watch',reader:'reader',coach:'coach',tutor:'tutor','feedback-review':'feedback'};
export const routinePagePath=(id:RoutineId)=>'/routines/'+ROUTINE_PAGE_KEYS[id];
export interface RoutineExecution {
  stage:string;provider:'codex'|'claude'|null;model:string|null;effort:string|null;
  basis:'registry'|'automation'|'script'|'receipt'|'unknown';
}
export type RoutineOutcome = 'running'|'retrying'|'complete'|'partial'|'failed'|'interrupted'|'superseded'|'unknown';
export interface RoutineOutputLink {label:string;href:string;kind:'brief'|'work-recall'|'document'|'reader-batch'|'conversation'}
export interface RoutineRun {
  id:string;startedAt:string|null;finishedAt:string|null;outcome:RoutineOutcome;cause:string|null;
  output:RoutineOutputLink|null;execution:RoutineExecution[];
  read?:RoutineRead|null;readReason?:string|null;
}
export interface RoutineSummary {
  id:RoutineId;title:string;purpose:string;detailHref:string;
  text?:{en:{title:string;purpose:string};fr:{title:string;purpose:string}};
  schedule:{text:string|null;nextAt:string|null;timezone: string;basis:'registry'|'automation'|'launchd'|'unknown'};
  enabled:boolean|null;state:'running'|'retrying'|'idle'|'disabled'|'uncertain'|'unknown'|'held';
  execution:RoutineExecution[];lastRun:RoutineRun|null;
  /** Coach and Tutor: Claude Desktop holds the role's conversation, so automatic work waits there (not an error). */
  waitsForClaude?:{since:string;count:number}|null;
  hold?:import('./personal-agents').PersonalAgentSnapshot['hold'];
  /** The last 7 runs, newest first: outcome and whether a document exists. Set by the list only. */
  recentRuns?:{at:string|null;outcome:RoutineOutcome;document:boolean;id?:string;startedAt?:string|null}[];
}
export interface RoutinePromptPart {id:string;title:string;markdown:string;sourceLabel:string;redacted:boolean;truncated:boolean}
export interface RoutineSource {
  id:string;label:string;kind:'url'|'feed'|'folder';url:string|null;path:string|null;feedUrl?:string|null;
  state:string;checkedAt:string|null;note:string|null;removable:boolean;
  /** #523: present while the source is suspended. */
  suspended?:import('./news').NewsSuspension;
}
export interface RoutineSources {version:number|null;editable:boolean;reason:string|null;items:RoutineSource[]}
export interface RoutineDetail extends RoutineSummary {
  observedAt:string;prompt:{format:'markdown';available:boolean;parts:RoutinePromptPart[]};
  runs:RoutineRun[];sources:RoutineSources;
  settings:{editable:boolean;registryId:WorkflowId|null;entry:WorkflowSettingsEntry|null;reason:string|null};
  warnings:string[];
  stages?:RoutineStage[];
  stageSettings?:RoutineStageSettingsSnapshot|null;
}
export interface RoutineStage {
  id:string;title:string;role:string;provider:'codex'|'claude'|null;model:string|null;effort:string|null;
  input:string;output:string;promptPartIds:string[];
  example:{runId:string;metrics:{key:string;label:string;value:number}[]}|null;
  settings:{editable:boolean;reason:string|null};
}
export type RoutineRead =
  | {kind:'sources';sources:{id:string;title:string;url:string|null;state:string;items:{title:string|null;url:string;state:'opened'|'retained'}[]}[]}
  | {kind:'conversations';conversations:{sessionId:string;title:string;href:string;state:'read'|'partial'|'failed'}[]}
  | {kind:'batches';batches:{id:string;state:string;observations:number|null;href:string}[]}
  | {kind:'documents';documents:{id:string;title:string;href:string}[]};
export type EditableRoutineId = 'morning-brief'|'work-recall'|'evening-course';
export interface RoutineStageModel {provider:'codex'|'claude';model:ModelId;effort:ModelEffort}
export interface RoutineStageFallback {from:RoutineStageModel;reason:'Claude limit reached'|'Claude subscription blocked'|'Provider unavailable';nativeSessionId?:string|null}
export interface RoutineStageSettingsEntry {routineId:EditableRoutineId;version:number;updatedAt:string;stages:Record<string,RoutineStageModel>}
export interface RoutineStageSettingsSnapshot extends RoutineStageSettingsEntry {
  capabilities:{stageId:string;editable:boolean;provider:'codex'|'claude'|null;models:ModelId[];efforts:ModelEffort[];reason:string|null}[];
  schedule:{editable:false;reason:string;current:RoutineSummary['schedule']};
}
/** Only model-backed worker stages are mutable. Native launchers and schedules are explicitly refused. */
export interface RoutineStageSettingsUpdate {requestId:string;expectedVersion:number;stages:Record<string,RoutineStageModel>;reason:string}
export interface RoutineStageSettingsRollback {requestId:string;expectedVersion:number;targetVersion:number;reason:string}
export interface RoutineStageSettingsChange {
  id:string;routineId:EditableRoutineId;version:number;requestId:string;at:string;actor:'Owner'|'system'|'agent';
  before:Record<string,RoutineStageModel>|null;after:Record<string,RoutineStageModel>;reason:string;rollbackOf:number|null;
}
export interface RoutineStageSettingsResult {entry:RoutineStageSettingsEntry;change:RoutineStageSettingsChange}
/** Compatibility fields remain for the existing Workflows screen; routines is the nine-item list. */
export interface RoutineList extends WorkflowsSnapshot {routines:RoutineSummary[]}
export interface RoutineDocument {
  routineId:RoutineId;id:string;title:string;format:'markdown';markdown:string;redacted:boolean;truncated:boolean;
}
export interface BriefSourceInput {
  name:string;url:string;feedUrl?:string|null;group:'papers'|'engineering'|'releases'|'clinical'|'analysis'|'community';
  kind:'primary'|'analysis'|'community';
}
export interface BriefSourceAdd {requestId:string;expectedVersion:number;source:BriefSourceInput;reason:string}
export interface BriefSourceRemove {requestId:string;expectedVersion:number;sourceId:string;reason:string}
export interface BriefSourceSuspend {requestId:string;expectedVersion:number;sourceId:string;reason:string;by?:'owner'|'agent'}
export interface BriefSourceResume {requestId:string;expectedVersion:number;sourceId:string;reason:string}
export interface BriefSourceRollback {requestId:string;expectedVersion:number;targetVersion:number;reason:string}
export interface BriefSourceChange {
  id:string;version:number;at:string;actor:'Owner'|'system'|'agent';requestId:string;reason:string;
  action:'seed'|'add'|'remove'|'rollback'|'suspend'|'resume';rollbackOf:number|null;
  before:BriefSourceRecord[];after:BriefSourceRecord[];
}
export interface BriefSourceRecord extends Omit<BriefSourceInput,'group'> {id:string;group:'papers'|'engineering'|'releases'|'clinical'|'analysis'|'community'|'personal';feedUrl:string|null;access:'public'|'mixed'|'personal';note:string;
  /** #276: how the code collector reads it. */
  collect?:import('./news').NewsCollectSpec;
  /** #523 */
  suspended?:import('./news').NewsSuspension}
export interface BriefSourcesResult {version:number;items:BriefSourceRecord[];change:BriefSourceChange}
