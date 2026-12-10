import type { ModelId, ModelEffort } from './model-settings';
import type { RoutineStageModel } from './workflow-details';
import type { SkillReceipt } from './skill-stage';
/** Daily work recall. Native providers own execution; the board stores dated evidence. */
export type WorkText = { en: string; fr: string };
export type WorkBriefStatus = 'running' | 'complete' | 'partial' | 'failed' | 'interrupted';
export interface WorkTerm { term: string; weight: number; kind: 'concept' | 'tool' | 'file' | 'person' | 'ticket' }
export interface WorkTopicTerm extends WorkTerm { sessionIds: string[] }
export interface WorkSession {
  id: string; nativeId: string; provider: 'claude' | 'codex'; title: string; cwd: string | null;
  parentId: string | null; lastInteractionAt: string; messages: number;
  readState: 'read' | 'partial' | 'failed'; summary: WorkText | null;
  terms?: WorkTerm[];
}
export interface WorkGithub {
  id: string; url: string; repository: string; number: number; kind: 'issue' | 'pull';
  title: string | null; state: string | null; draft: boolean | null;
  checkedAt: string; verification: 'verified' | 'unavailable'; sessionIds: string[];
}
export interface WorkTopic {
  id: string; title: WorkText; summary: WorkText; outcomes: WorkText[]; decisions: WorkText[];
  nextStep: WorkText; sessionIds: string[]; githubIds: string[];
  resumeSessionId?: string | null;
  terms?: WorkTopicTerm[];
}
export interface WorkBriefEdition {
  id: string; date: string; sourceDate: string; from: string; to: string; timezone: string;
  status: WorkBriefStatus; startedAt: string; finishedAt: string | null;
  model: ModelId; effort: ModelEffort; stageSettingsVersion?:number;stageModels?:Record<string,RoutineStageModel>; stage: 'collecting' | 'reading' | 'synthesizing' | 'finished';
  chunksDone: number; chunksTotal: number; nativeSessionIds: string[];
  sessions: WorkSession[]; github: WorkGithub[]; topics: WorkTopic[];
  summary: WorkText | null; recall: WorkText[]; priorityTopicIds: string[];
  coverage: { filesScanned: number; messages: number; skippedRecords: number; excludedInternal: number; warnings: string[] };
  /** #611: skill injected from disk for synthesis (voix) and its sha256, or skill not loaded. */
  skill?: SkillReceipt;
  error: string | null;
}
export interface WorkBriefSnapshot {
  today: string; now: string; edition: WorkBriefEdition | null; lastGood: WorkBriefEdition | null;
  archive: { date: string; sourceDate: string; status: WorkBriefStatus; topics: number }[];
  enabled: boolean; scheduleAutomationId: string | null; collectionTime: '08:00'; targetTime: '08:30';
  timezone: string; running: boolean; catchUpDue: boolean; demo: boolean;
  reading: { topicId: string; readAt: string | null; viewedAt: string | null }[];
  bookmark: { date: string; topicId: string; at: string } | null;
  activityToday: { date: string; observedAt: string; sessions: (WorkSession & { latestText: string })[]; warnings: string[] } | null;
  activityLoading: boolean;
}
export interface WorkBriefReceipt {
  accepted: boolean; date: string; reason: 'started' | 'running' | 'complete' | 'disabled' | 'cooldown' | 'retry-limit' | 'locked' | 'failed';
}
/** The global wake check does not read an edition or transcript. */
export type WorkBriefWake = Pick<WorkBriefSnapshot,'today'|'enabled'|'running'|'catchUpDue'|'demo'>;
/** Today's three topic rows. Full editions stay on the recall page. */
export type WorkBriefPreview = WorkBriefWake & { edition: Pick<WorkBriefEdition,'date'|'status'|'topics'|'priorityTopicIds'> | null };
