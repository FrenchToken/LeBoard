import type { ModelId, ModelEffort } from './model-settings';

export type WorkflowId = 'reader' | 'coach' | 'tutor' | 'editor';
export type WorkflowSchedule = {kind:'manual'}
  | {kind:'interval';minutes:number;onWake:boolean}
  | {kind:'daily';times:string[];timezone: string;onWake:boolean};
export interface RoleTurnLimits {maxBudgetUsd:number;maxTurns:number;maxTimeMs:number}
export type RoleTurnKind = 'human'|'automatic';
/** `codex` and `calls` hold the same daily caps; `calls` is the Reader's caps when it runs on Claude (15/11). */
export type WorkflowLimits = {kind:'codex'|'calls';maxCallsPerDay:number;maxTokensPerDay:number;maxTimeMs:number}
  | {kind:'claude';human:RoleTurnLimits;automatic:RoleTurnLimits;maxBudgetPerDay:number|null;policy?:'bounded'|'native'};
export interface WorkflowSettings {
  enabled:boolean;provider:'codex'|'claude';model:ModelId;effort:ModelEffort|null;
  schedule:WorkflowSchedule;limits:WorkflowLimits;
}
export interface SettingsActor {kind:'human'|'coordinator'|'system';id:string;nativeId?:string;conversationId?:string;turnId?:string}
export type SettingsRisk = 'enabled'|'model-cost-unclassified'|'effort-increase'|'frequency-increase'|'limit-increase';
export interface WorkflowCapabilities {
  provider:'codex'|'claude';models:ModelId[];efforts:ModelEffort[];nativeEffort:boolean;
  permissions:'none'|'role-policy';permissionsMutable:false;
  limitBounds:{field:string;min:number;max:number}[];
}
export interface WorkflowSettingsEntry {
  id:WorkflowId;kind:'agent'|'routine';label:string;version:number;settings:WorkflowSettings;updatedAt:string;
  capabilities:WorkflowCapabilities;running:boolean;activeVersion:number|null;
}
export interface WorkflowSettingsChange {
  id:string;workflowId:WorkflowId;version:number;requestId:string;at:string;actor:SettingsActor;
  before:WorkflowSettings|null;after:WorkflowSettings;reason:string;rollbackOf:number|null;
  approval:{questionId:string;answerRequestId:string}|null;
}
export interface WorkflowSettingsProposal {
  id:string;workflowId:WorkflowId;expectedVersion:number;before:WorkflowSettings;after:WorkflowSettings;
  requestedBy:SettingsActor;reason:string;createdAt:string;status:'pending'|'applied'|'rejected'|'stale';
  questionId:string;changeId:string|null;risks:SettingsRisk[];
}
export interface WorkflowSettingsUpdate {requestId:string;expectedVersion:number;settings:WorkflowSettings;reason:string}
export interface WorkflowSettingsRollback {requestId:string;expectedVersion:number;targetVersion:number;reason:string}
export type WorkflowSettingsResult = {status:'applied';entry:WorkflowSettingsEntry;change:WorkflowSettingsChange}
  | {status:'confirmation-required';entry:WorkflowSettingsEntry;proposal:WorkflowSettingsProposal};
export interface WorkflowSettingsSnapshot {entries:WorkflowSettingsEntry[];proposals:WorkflowSettingsProposal[]}

/** Reported tokens are observations. Missing native usage is never counted as zero. */
export interface ReaderTokenUsage {inputTokens:number;outputTokens:number;cachedInputTokens:number|null;totalTokens:number}
export interface ReaderBudgetSnapshot {
  day:string;calls:number;reportedTokens:number;inputTokens:number;outputTokens:number;
  unknownTokenCalls:number;pendingCalls:number;maxCallsPerDay:number;maxTokensPerDay:number;
  tokenLimitEnforcement:'reported-after-call';
}
export interface RoleBudgetSnapshot {
  day:string;maxBudgetPerDay:number|null;reportedUsd:number;reservedUsd:number;unknownCostRuns:number;
  remainingUsd:number|null;nextResetAt:string;
}
