/**
 * Shared contract for the daily 30-minute Evening Learning & Quiz Block.
 *
 * Rigid pedagogy: every generated evening block contains exactly 12 questions
 * across 4 timed stages totalling 30 minutes:
 *   Stage 1 (6 min, 3 Qs): Recall & Foundations (YouTube + Readings)
 *   Stage 2 (10 min, 4 Qs): Deep Technical & Debug Check (Agent Chats + Work)
 *   Stage 3 (8 min, 3 Qs): Synthesis & Connections (Readings + YouTube + Spaced Review)
 *   Stage 4 (6 min, 2 Qs): Transfer to Active Projects (Work + Agent Chats)
 */

export type EveningStageNumber = 1 | 2 | 3 | 4;
export type EveningStageId = 'recall' | 'debug' | 'synthesis' | 'transfer';
export type EveningSourceKind = 'youtube' | 'chat' | 'work' | 'reading' | 'review';
export type EveningMasteryRating = 'solid' | 'shaky' | 'missed';
export type EveningBlockStatus = 'ready' | 'in_progress' | 'completed';
export type EveningGeneratorMode = 'deterministic' | 'llm-enriched';

export interface EveningStageSpec {
  readonly stage: EveningStageNumber;
  readonly id: EveningStageId;
  readonly title: string;
  readonly titleFr: string;
  readonly subtitle: string;
  readonly subtitleFr: string;
  readonly minutes: number;
  readonly questionCount: number;
  readonly questionMinutes: readonly number[];
  readonly preferredSources: readonly EveningSourceKind[];
}

export const EVENING_BLOCK_TOTAL_MINUTES = 30;
export const EVENING_BLOCK_TOTAL_QUESTIONS = 12;
export const EVENING_BLOCK_DEFAULT_TIME = '18:30';

export const EVENING_STAGES: readonly EveningStageSpec[] = [
  {
    stage: 1,
    id: 'recall',
    title: 'Recall & Foundations',
    titleFr: 'Rappel & Fondations',
    subtitle: 'Crisp retrieval from videos watched and pages read today.',
    subtitleFr: 'Rappel actif des vidéos vues et lectures du jour.',
    minutes: 6,
    questionCount: 3,
    questionMinutes: [2, 2, 2],
    preferredSources: ['youtube', 'reading'],
  },
  {
    stage: 2,
    id: 'debug',
    title: 'Deep Technical & Debug Check',
    titleFr: 'Technique & Débogage',
    subtitle: 'Mechanisms, root causes, and edge cases from agent sessions and commits.',
    subtitleFr: 'Mécanismes, causes profondes et cas limites tirés de vos sessions et commits.',
    minutes: 10,
    questionCount: 4,
    questionMinutes: [3, 2, 3, 2],
    preferredSources: ['chat', 'work'],
  },
  {
    stage: 3,
    id: 'synthesis',
    title: 'Synthesis & Connections',
    titleFr: 'Synthèse & Connexions',
    subtitle: 'Cross-source synthesis and spaced-repetition carry-overs from prior days.',
    subtitleFr: 'Liens entre sources et reprises espacées des jours précédents.',
    minutes: 8,
    questionCount: 3,
    questionMinutes: [3, 3, 2],
    preferredSources: ['review', 'reading', 'youtube'],
  },
  {
    stage: 4,
    id: 'transfer',
    title: 'Transfer to Your Projects',
    titleFr: 'Transfert sur vos projets',
    subtitle: 'Architecture, testing, and launch decisions applied to active work.',
    subtitleFr: 'Décisions d’architecture, tests et mise en production sur vos projets actifs.',
    minutes: 6,
    questionCount: 2,
    questionMinutes: [3, 3],
    preferredSources: ['work', 'chat'],
  },
] as const;

export interface YoutubeWatchItem {
  videoId: string;
  url: string;
  title: string;
  channel: string | null;
  watchedAt: string;
  source: 'browser' | 'manual';
  browser: string | null;
}

export interface EveningSignalItem {
  id: string;
  kind: EveningSourceKind;
  title: string;
  summary: string;
  url: string | null;
  at: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface EveningSignalCounts {
  youtube: number;
  chat: number;
  work: number;
  reading: number;
  review: number;
}

export interface EveningReviewCarryover {
  priorQuestionId: string;
  priorDate: string;
  prompt: string;
  hint: string;
  sourceKind: EveningSourceKind;
  sourceTitle: string;
  sourceUrl: string | null;
  lastRating: 'shaky' | 'missed';
  modelAnswer: string;
  rubricPoints: string[];
  dueDate: string;
  intervalDays: number;
  repetitions: number;
}

export interface EveningDigest {
  date: string;
  harvestedAt: string;
  windowHours: number;
  tenantMode: boolean;
  counts: EveningSignalCounts;
  youtube: EveningSignalItem[];
  chats: EveningSignalItem[];
  work: EveningSignalItem[];
  readings: EveningSignalItem[];
  reviewsDue: EveningReviewCarryover[];
  notices: string[];
}

export interface EveningQuestionView {
  id: string;
  index: number;
  stage: EveningStageNumber;
  stageId: EveningStageId;
  estimatedMinutes: number;
  sourceKind: EveningSourceKind;
  sourceTitle: string;
  sourceUrl: string | null;
  prompt: string;
  hint: string;
  /** True once revealed or answered; while false, modelAnswer and rubricPoints stay sealed. */
  revealed: boolean;
  modelAnswer: string | null;
  rubricPoints: string[];
  userAnswer: string | null;
  rating: EveningMasteryRating | null;
  autoFeedback: string | null;
  rubricCoverage: number | null;
  answeredAt: string | null;
  nextReviewDate: string | null;
  carryoverFromDate: string | null;
}

export interface EveningBlockSummary {
  solid: number;
  shaky: number;
  missed: number;
  scorePercent: number | null;
  tomorrowCarryover: number;
}

export interface EveningBlockView {
  id: string;
  date: string;
  status: EveningBlockStatus;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  totalMinutes: number;
  totalQuestions: number;
  answeredCount: number;
  counts: EveningSignalCounts;
  digestNotices: string[];
  generatorMode: EveningGeneratorMode;
  summary: EveningBlockSummary;
  questions: EveningQuestionView[];
}

export interface EveningBlockTodayResponse {
  today: string;
  scheduledTime: string;
  streakDays: number;
  pendingCarryoverCount: number;
  recentYoutube: YoutubeWatchItem[];
  block: EveningBlockView | null;
  previewCounts: EveningSignalCounts;
}

export interface EveningBlockHistoryItem {
  id: string;
  date: string;
  status: EveningBlockStatus;
  answeredCount: number;
  totalQuestions: number;
  solid: number;
  shaky: number;
  missed: number;
  scorePercent: number | null;
  counts: EveningSignalCounts;
  createdAt: string;
  completedAt: string | null;
}

export interface EveningBlockHistoryResponse {
  streakDays: number;
  totalCompleted: number;
  pendingCarryoverCount: number;
  blocks: EveningBlockHistoryItem[];
}

export interface EveningGenerateRequest {
  date?: string;
  force?: boolean;
  useLlm?: boolean;
}

export interface EveningAnswerRequest {
  questionId: string;
  answer?: string;
  rating?: EveningMasteryRating;
  revealOnly?: boolean;
}

export interface EveningAnswerResponse {
  block: EveningBlockView;
  question: EveningQuestionView;
  streakDays: number;
  nextReviewDate: string | null;
}

export interface EveningYoutubeLogRequest {
  url: string;
  title?: string;
  channel?: string;
  watchedAt?: string;
}

export interface EveningYoutubeLogResponse {
  item: YoutubeWatchItem;
  recentYoutube: YoutubeWatchItem[];
}

export function emptySignalCounts(): EveningSignalCounts {
  return { youtube: 0, chat: 0, work: 0, reading: 0, review: 0 };
}

export function stageSpecOf(stage: EveningStageNumber): EveningStageSpec {
  return EVENING_STAGES[stage - 1] ?? EVENING_STAGES[0];
}
