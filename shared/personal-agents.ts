export type PersonalRole = 'coach' | 'tutor' | 'editor';
export const PERSONAL_ROLES = ['coach', 'tutor', 'editor'] as const;
/** The words the Board shows for a role. One place: a binary ternary on the role would treat a new role as the Coach. */
export const PERSONAL_ROLE_LABEL: Record<PersonalRole, string> = { coach: 'Coach', tutor: 'Tutor', editor: 'Skills editor' };
/** Only the Coach wakes on a timer. The Tutor and the Skills editor wake on events and messages. */
export const isScheduledRole = (role: PersonalRole): boolean => role === 'coach';
import type { ClaudeModel, ModelEffort, ModelExecution } from './model-settings';
import type { RoleTurnLimits, RoleTurnKind, RoleBudgetSnapshot } from './workflow-settings';
export interface PersonalAgentSettingsInput {requestId:string;expectedVersion:number;model:ClaudeModel;effort:ModelEffort|null}
export type PersonalEventType = 'human-message' | 'evidence' | 'trial-result' | 'decision-answer' |
  'important-news' | 'agent-message' | 'reader-observations' | 'teaching-review' | 'source-added' | 'work-answer' | 'heartbeat'|'work-signal' | 'plan-overdue' | 'mail-waiting' | 'compact' | 'night-block' | 'morning-brief-items' | 'block-ended' | 'feedback-review';
export interface PersonalEventInput {type:PersonalEventType;source:string;key:string;payload:Record<string,unknown>}
export interface PersonalEvent extends PersonalEventInput {
  id:string;role:PersonalRole;state:'queued'|'running'|'completed'|'uncertain'|'superseded'|'filtered';createdAt:string;runId:string|null;
  /** A queued Reader notification stays pending until its source is verified. */
  sourcePolicyError?:string|null;
}
export interface PersonalNativeDiagnostic {
  exitCode:number|null;signal:string|null;lastErrorLine:string|null;
  limitReached:'time'|'cost'|'steps'|null;
}
export interface PersonalUsage {
  sessionTotalUsd:number|null;baselineUsd:number|null;
  costScope:'session-delta'|'fresh-session'|'unknown'|'legacy-interval';
  contextTokens:number|null;inputTokens:number|null;outputTokens:number|null;
}
export interface PersonalRunAttempt {
  id:string;number:number;startedAt:string;finishedAt:string|null;childPid:number|null;
  error:string|null;diagnostic:PersonalNativeDiagnostic|null;costUsd:number|null;limits?:RoleTurnLimits;
  usage?:PersonalUsage;
}
export interface PersonalAgentRun {
  id:string;role:PersonalRole;nativeId:string;eventIds:string[];
  /** Ran in the role's Board-owned background lane while Owner held its conversation in Desktop. */
  lane?:boolean;
  status:'running'|'retrying'|'completed'|'uncertain'|'resolved';startedAt:string;finishedAt:string|null;
  reply:string;error:string|null;ownerId:string;ownerPid:number;childPid:number|null;
  /** Absent on historical runs; never backfilled from today's setting. */
  execution?:ModelExecution;
  settingsVersion?:number;
  /** 'peer' is a turn another Claude session started in a live role; it has no Board events. */
  turnKind?:RoleTurnKind|'peer';limits?:RoleTurnLimits;
  limitPolicy?:'bounded'|'native';
  /** 'live' runs in the role's persistent process; absent means one native process per turn. */
  transport?:'live';
  attempts?:PersonalRunAttempt[];nextRetryAt?:string|null;maxAttempts?:number;
  diagnostic?:PersonalNativeDiagnostic|null;
  resolution?:'heartbeat-replaced'|'interrupted'|'preempted'|'withdrawn'|'human-continued'|'compaction-stopped'|'retry-recovered';
  /** A compaction, not a reply: what it did. */
  compacted?:string;
  notice?:{message:string;action:'retry'|'inspect';runId:string};
  rotation?:{fromNativeId:string;reason:string};
  /** Set when the role process received this run's id, so its page registrations carry it. Absent on older runs and peer turns. */
  writeLink?:'run-id';
}
export interface PersonalAgentSnapshot {
  role:PersonalRole;mode:'managed'|'manual';nativeId:string;enabled:boolean;
  model:ClaudeModel;effort:ModelEffort|null;
  /** Explicit selection of an existing conversation; prior Board records stay stored outside this chat. */
  historyScope?:'all'|'current';
  /** The provider's stable Desktop conversation, when explicitly selected by the user. */
  desktopId?:string;
  settingsVersion?:number;
  limitPolicy?:'bounded'|'native';
  budget?:RoleBudgetSnapshot;
  retry?:{runId:string;nextAt:string|null;attempt:number;maxAttempts:number}|null;
  /** What the triage agent decided in the last 24 hours, newest first. */
  filter?:{woke:number;skipped:number;lastSkipped:string|null;recent:{at:string;type:string|null;wake:boolean;reason:string}[]};
  /** His plan is near a limit: automatic work waits for this reset. His messages still pass. */
  usageHold?:{window:string;utilization:number|null;resetsAt:string}|null;
  /** Claude Desktop holds its thread, so automatic work waits. `since`: when the oldest waiting event arrived. */
  waitsForClaude?:{since:string;count:number}|null;
  /** `since` is when this owner was first observed. Queue age is measured separately. */
  hold?:{owner:string;since:string;queuedCount:number;oldestQueuedAt:string;oldestAgeMs:number}|null;
  status:'disabled'|'idle'|'running'|'manual'|'uncertain'|'unavailable'|'held';
  nextWakeAt:string|null;pendingCount:number;lastRun:PersonalAgentRun|null;
  activeRunId?:string|null;
  events:PersonalEvent[];runs:PersonalAgentRun[];
  sessions?:{nativeId:string;createdAt?:string;retiredAt:string|null;reason:string|null}[];
  /** Seen means displayed in the role conversation, never a learning or completion signal. */
  inbox?:{unseenCount:number;latestReply:{runId:string;nativeId:string;at:string;text:string}|null;seenAt:string|null};
}
export interface FilteredReaderMessage {
  provider:'claude'|'codex';sessionId:string;messageIndex:number;at:string;
  author:'owner'|'assistant'|'injected';text:string;
  /** Present together on validated v2 exports. Legacy batch indices cannot identify calendar sources. */
  messageId?:string;messageIdKind?:'native'|'source-position-hash';sourcePosition?:number|null;role?:'user'|'assistant'|'system'|'tool';
  /** v2 only: one part of a message over 24,000 characters, 1-based. The parts keep its identity; joined, they give its text. */
  part?:{index:number;count:number};
}
export interface FilteredReaderBatch {batchId:string;messages:FilteredReaderMessage[]}
export interface ReaderObservation {
  id:string;nature:'attempt'|'difficulty'|'explanation'|'preference'|'follow-up';text:string;
  /** general-mechanism: how a technique works in general (a night-block source). our-code: how our code does it today. Absent on older observations. */
  scope?:'general-mechanism'|'our-code';
  sources:Omit<FilteredReaderMessage,'author'|'text'|'part'>[];
  question?:{artifactId:string;questionId:string;revision:string};
}
export interface ReaderBatchReceipt {batchId:string;state:'exported'|'observed'|'delivered'|'excluded';observations:ReaderObservation[]|null;eventId:string|null;error:string|null}
export interface ReaderSessionPolicy {
  provider:'claude'|'codex';sessionId:string;state:'allowed'|'excluded'|'unverified';reason:'agora'|'managed_role'|'automation'|'private'|null;
}
export interface ReaderSourceIssue {
  sourceId:string;provider:'claude'|'codex'|null;sessionId:string|null;
  status:'error'|'unclassified'|'behind';reason:string;
}
export interface ReaderExportSummary {
  schema:'master-board.reader-export/1';status:'complete'|'partial';
  discoveredSources:number|null;queuedRecords:number|null;exportedBatches:number;exportedMessages:number|null;
  deferredBatches:number;deferredBatchIds:string[];deferredBatchIdsOmitted:number;
  sourceErrors:number;sourceIssues:ReaderSourceIssue[];sourceIssuesOmitted:number;
  /** Counts of discovered sessions, never counts or content of their messages. */
  excluded?:{agora:number;managed_role:number;automation?:number;private?:number};rescanned?:boolean;unsupportedBatches?:number;
  /** Batch counts by safe error code, without source paths or text. */
  deferredCauses?:{code:string;count:number}[];
  /** Full counts by reason, including sources beyond the bounded per-source list. */
  sourceIssueCounts?:{status:'error'|'unclassified'|'behind';reason:string;count:number}[];
  workPolicy?:{revision:'work-sessions/1'|'work-sessions/2';sha256:string};
}
export interface ReaderProgress {batches:number;exported:number;observed:number;delivered:number;excluded?:number;pending:number;observations:number;tutorEvents:number;errors:number}
export interface ReaderJobReceipt {
  id:string;trigger:'night'|'wake'|'manual'|'restart';status:'running'|'complete'|'partial'|'failed'|'interrupted';startedAt:string;finishedAt?:string;
  /** #418: the Board stopped while this pass ran (ISO time it found the pass stopped). */
  interruptedAt?:string;
  /** #418: this pass starts again a pass that a restart stopped (ISO time of that restart). Never caught up twice. */
  restartedAfter?:string;
  /** #418: the stopped attempt this catch-up answers: `<run id>@<its startedAt>`. One catch-up per attempt. */
  restartOf?:string;
  /** Durable identity of the scheduled occurrence. Restarts do not repeat it; manual runs remain explicit. */
  scheduleSlot?:string;
  /** These fields are absent on receipts from the previous job implementation. */
  exported?:ReaderExportSummary|null;error?:string|null;availableExports?:number;deliveredBatches?:number;recoveredBatches?:number;
  exportFailure?:{code:string;count:number;exitCode:number|null};
  alreadyDeliveredBatches?:number;excludedBatches?:number;pendingBatches?:number;observations?:number;
  batchErrors?:{file:string;batchId:string|null;error:string}[];
  /** Batches held by the privacy policy in this pass (session not proven to be work): intended, not errors. */
  heldBatches?:number;
  /** Everything held by design in this pass: held batches, exporter privacy deferrals, unclassified sources (listed ones). */
  held?:{batches:number;deferredBatches:number;unclassifiedSources:number;
    /** Codex conversations whose rollout file is gone: nothing left to read, so skipped, not unreadable (17/11). */
    skippedSources?:number;
    /** Batches that keep a message over 200,000 characters: the rest is read, that message is not (17/11). */
    tooLongBatches?:number};
  /** Exact batches handled by this pass, absent on older receipts. */
  batchIds?:string[];
  batchStates?:{id:string;state:ReaderBatchReceipt['state'];observations:number|null;at:string}[];
  settingsVersion?:number;execution?:ModelExecution;
}
