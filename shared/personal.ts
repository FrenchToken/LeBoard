/** Projections of existing learning and scheduling sources, plus explicit dated-action completion receipts. */
export interface PersonalText { en: string; fr: string }
export interface PersonalSource { id: string; label: string; path: string; available: boolean; modifiedAt: string | null; readAt: string; warning: string | null }
export interface LearningEvidence {
  id: string; at: string; skillIds: string[]; title: string; kind: string; result: string;
  assistance: string; sourceId: string; proof: string | null;
}
export interface LearningSkill {
  id: string; label: string; category: string; level: number | null;
  assessment: 'estimated' | 'assessed' | 'unassessed'; sourceId: string;
  evidenceIds: string[]; note: string | null;
}
export interface LearningAction { id: string; title: string; detail: string | null; date: string | null; status: string; sourceId: string; skillIds: string[]; sessionIds: string[] }
export type TrialSlotState = 'to-prepare' | 'prepared' | 'started' | 'postponed' | 'declined' | 'result-recorded' | 'no-attempt-recorded' | 'unknown';
export interface TrialSlot {
  n: number; date: string; title: string; dir: string | null; file: string | null; check: string | null;
  reminders: number;
  /** Last start/no/postpone declaration. A done event belongs to result. */
  declared: { answer: 'start' | 'no' | 'postpone'; at: string; to: string | null } | null;
  result: { at: string; exit: number; lastLine: string } | null;
  state: TrialSlotState;
}
export interface TrialSnapshot {
  sourceId: string; startHour: number; required: number; requiredPython: number; total: number;
  /** Distinct slots with a recorded check, including failed checks. Not verified personal authorship. */
  attempts: number; slots: TrialSlot[];
}
export interface CoachSnapshot {
  schedule: string[]; nextAt: string | null;
  lastRun: { at: string; mode: string; exit: number; session: string | null } | null;
  journal: { date: string; sourceId: string } | null; sourceIds: string[];
}
export interface TodayAction {
  id: string; title: string; detail: string | null; date: string; due: string | null;
  state: 'open' | 'done' | 'dropped'; link: string | null; source: string; sourceId: string;
  /** Optional time slot (ISO with offset). Absent or null: a whole-day action on `date`. `end` is null without `start`. */
  start?: string | null; end?: string | null;
  /** Set when the source gave a bad slot (end before start, or end without start): its times were dropped. */
  timeIgnored?: 'END_BEFORE_START' | 'END_WITHOUT_START';
  /** Set when the source gave a link the page must not open (`file://`, `javascript:`): the link was dropped, the action kept. */
  linkIgnored?: 'UNSAFE_LINK';
  /** Source revision for an explicit completion/reopen operation; absent on older/demo projections. */
  revision?: string;
}
export interface TodayActionUpdate { state: 'open' | 'done'; expectedRevision: string }
export interface TodayActionReceipt { id: string; state: 'open' | 'done'; revision: string }
export interface LearningSnapshot {
  observedAt: string; demo: boolean; sources: PersonalSource[];
  levelScale: 4;
  trial: TrialSnapshot | null; coach: CoachSnapshot | null; today: TodayAction[];
  goal: { title: string; detail: string | null; sourceId: string } | null;
  notices: { code: string; text: PersonalText; sourceIds: string[] }[];
  skills: LearningSkill[]; evidence: LearningEvidence[]; actions: LearningAction[];
  checkpoints: { id: string; skillId: string; status: string; next: string; sourceId: string; sessionIds: string[] }[];
  daily: { date: string; attempts: number; independentAttempts: number; skillIds: string[] }[];
  memoryMap: { available: boolean; concepts: number; learned: number; seen: number; difficulties: number; staging: boolean; sourceId: string | null };
}
export interface WorkflowStage {
  id: string; title: PersonalText; owner: string; input: PersonalText; output: PersonalText;
  state: 'observed' | 'failed' | 'waiting-human' | 'unknown'; observedAt: string | null;
  sourceIds: string[]; sessionIds: string[]; detail: PersonalText;
}
export interface WorkflowDefinition {
  id: string; title: PersonalText; purpose: PersonalText; scheduler: string;
  enabled: boolean | null; schedule: string | null; nextAt: string | null;
  lastRun: { at: string | null; outcome: 'complete' | 'partial' | 'failed' | 'running' | 'unknown'; detail: PersonalText };
  prerequisites: PersonalText; sourceIds: string[]; stages: WorkflowStage[];
  edges: { from: string; to: string; basis: 'definition' | 'observation'; sourceIds: string[] }[];
}
export interface WorkflowsSnapshot { observedAt: string; demo: boolean; sources: PersonalSource[]; workflows: WorkflowDefinition[]; coverage: PersonalText[] }
