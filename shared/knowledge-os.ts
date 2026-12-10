/*
 * Shared contracts for La Régie's Knowledge, LLM Wiki, Resources & Adaptive Learning OS.
 *
 * Grounded in:
 * - Karpathy's LLM Wiki & Retrieval as Reasoning (hybrid compiled wiki + verbatim source passages + Error Book)
 * - HippoRAG 2 (lexical/passage retrieval + concept/entity graph Personalized PageRank multi-hop recall)
 * - Zep / Graphiti (bi-temporal validity: validFrom/validUntil + superseding/contradiction alerts)
 * - A-MEM (dynamic neighbor linking & retroactive wiki/memory evolution)
 * - FSRS-5 (Difficulty, Stability, Retrievability spaced-repetition scheduling)
 */

export const KNOWLEDGE_LAYERS = [
  'wiki',
  'concept',
  'source',
  'claim',
  'document',
  'memory-note',
  'agora',
  'goal',
  'session',
] as const;
export type KnowledgeLayer = (typeof KNOWLEDGE_LAYERS)[number];

export const KNOWLEDGE_EDGE_KINDS = [
  'links-to',
  'mentions-concept',
  'prerequisite-of',
  'cites-source',
  'supports',
  'contradicts',
  'supersedes',
  'part-of-goal',
  'derived-from',
  'explains',
] as const;
export type KnowledgeEdgeKind = (typeof KNOWLEDGE_EDGE_KINDS)[number];

export type TemporalStatus = 'current' | 'superseded' | 'disputed';

export type VerificationState = 'verified' | 'draft' | 'stale' | 'contradicted';

export interface BiTemporalValidity {
  validFrom: string | null;
  validUntil: string | null;
  ingestedAt: string;
  supersededBy: string | null;
  status: TemporalStatus;
}

export interface RecallPassage {
  passageId: string;
  heading: string | null;
  locator: string | null;
  text: string;
  score: number;
  startOffset?: number | null;
  endOffset?: number | null;
  sourceUri?: string | null;
}

export type RecallMatchReason =
  | 'lexical'
  | 'passage'
  | 'graph-hop'
  | 'concept-match'
  | 'goal-aligned'
  | 'vector'
  | 'phrase'
  | 'alias'
  | 'verified-claim';

export interface LinkedReadingContext {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  relation: 'explains' | 'explained-by';
  seenByOwner: boolean;
}

export interface RecallHit {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  summary: string;
  path: string | null;
  url: string | null;
  /** Respects Owner's two-layer rule: true only when he directly read/opened/wrote THIS item. */
  seenByOwner: boolean;
  /** Linked raw source(s) or explainer artifact(s) with their own independent read status. */
  linkedReading?: LinkedReadingContext[];
  private: boolean;
  concepts: string[];
  tags: string[];
  aliases?: string[];
  verificationState?: VerificationState;
  confidence?: number;
  score: number;
  lexicalScore: number;
  vectorScore?: number;
  rrfScore?: number;
  graphScore: number;
  goalBoost: number;
  matchReason: RecallMatchReason[];
  whyMatched?: string[];
  hopsFromSeed: number;
  viaConcepts: string[];
  temporal: BiTemporalValidity;
  passages: RecallPassage[];
  updatedAt: string | null;
}

export interface PackedContextPassage {
  passageId: string;
  itemId: string;
  itemKind: KnowledgeLayer;
  title: string;
  sourceUri: string | null;
  sectionHeading: string | null;
  locator: string | null;
  startOffset: number | null;
  endOffset: number | null;
  text: string;
  confidence: number;
  verificationState: VerificationState;
  seenByOwner: boolean;
  whyMatched: string[];
  estimatedTokens: number;
}

export interface RecallPackedContext {
  budgetChars: number;
  usedChars: number;
  estimatedTokens: number;
  dedupedCount: number;
  truncated: boolean;
  passages: PackedContextPassage[];
}

export interface TemporalAlert {
  kind: 'superseded' | 'contradiction';
  itemId: string;
  title: string;
  relatedId: string | null;
  relatedTitle: string | null;
  detail: string;
  at: string | null;
}

export interface ActiveGoalRef {
  id: string;
  title: string;
  concepts: string[];
  source: 'today' | 'goals';
}

export interface MatchedConceptSummary {
  id: string;
  title: string;
  score: number;
  hasWikiEntry: boolean;
  wikiId: string | null;
}

export interface GraphContextEdge {
  from: string;
  to: string;
  kind: KnowledgeEdgeKind;
  weight: number;
}

export interface KnowledgeIndexStats {
  indexedItems: number;
  indexedPassages: number;
  graphNodes: number;
  graphEdges: number;
  byKind: Partial<Record<KnowledgeLayer, number>>;
  lastSyncedAt: string | null;
}

export interface RecallOptions {
  query: string;
  limit?: number;
  layers?: KnowledgeLayer[];
  concepts?: string[];
  project?: string | null;
  seenOnly?: boolean;
  includePrivate?: boolean;
  includeSuperseded?: boolean;
  passagesPerHit?: number;
  verificationStates?: VerificationState[];
  maxContextChars?: number;
  maxContextTokens?: number;
  packContext?: boolean;
}

export interface RecallResponse {
  query: string;
  reindexedAt: string | null;
  retrievalEngine?: 'fts5+rrf' | 'bm25f+rrf';
  stats: KnowledgeIndexStats & { elapsedMs: number };
  activeGoals: ActiveGoalRef[];
  matchedConcepts: MatchedConceptSummary[];
  hits: RecallHit[];
  packedContext?: RecallPackedContext;
  alerts: TemporalAlert[];
  graphContext: GraphContextEdge[];
}

export interface KnowledgeGraphView {
  center: string | null;
  nodes: {
    id: string;
    kind: KnowledgeLayer;
    title: string;
    seenByOwner: boolean;
    concepts: string[];
    degree: number;
  }[];
  edges: GraphContextEdge[];
}

/* ───────────── FSRS-5 Cognitive Retention, Error Book & Adaptive Questioning ───────────── */

/** FSRS-5 review grade: 1=Again (fail/lapse), 2=Hard (partial/helped), 3=Good (pass), 4=Easy (unaided fluent pass). */
export type FsrsRating = 1 | 2 | 3 | 4;

export type FsrsRetentionStatus = 'new' | 'fresh' | 'fading' | 'due' | 'overdue' | 'fragile';

export interface FsrsConceptCard {
  conceptId: string;
  title: string;
  stabilityDays: number;
  difficulty: number;
  retrievability: number;
  reps: number;
  lapses: number;
  lastReviewedAt: string | null;
  dueAt: string | null;
  elapsedDays: number;
  scheduledDays: number;
  status: FsrsRetentionStatus;
  /** 0..100 priority score combining overdue ratio, lapses, and low retrievability. */
  urgency: number;
  lastRating: FsrsRating | null;
}

export type ErrorBookStatus = 'active' | 'improving' | 'resolved';

export interface ErrorBookEntry {
  id: string;
  conceptId: string;
  pattern: string;
  wrongMentalModel: string;
  correctMechanism: string;
  triggerContext: string | null;
  exampleRef: string | null;
  occurrences: number;
  status: ErrorBookStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export type CalibrationGap = 'calibrated' | 'overconfident' | 'underconfident' | 'unclaimed';

export type QuestioningMode =
  | 'orient-and-scaffold'
  | 'targeted-misconception-probe'
  | 'spaced-recall'
  | 'unseen-variant-transfer'
  | 'critique-or-skip';

export interface AdaptiveConceptBrief {
  conceptId: string;
  title: string;
  degree: 0 | 1 | 2 | 3 | 4;
  degreeName: string;
  fsrs: FsrsConceptCard;
  calibration: CalibrationGap;
  ownerClaim: 'knows' | 'does-not-know' | null;
  activeErrors: ErrorBookEntry[];
  prerequisiteGaps: { id: string; title: string; degree: 0 | 1 | 2 | 3 | 4; retrievability: number }[];
  goalAligned: boolean;
  recommendedMode: QuestioningMode;
  scaffolding: {
    showMechanismFirst: boolean;
    maxHints: number;
    targetDifficulty: 'foundational' | 'reinforcement' | 'transfer' | 'frontier';
    suggestedFormat:
      | 'worked-example-then-predict'
      | 'contrast-misconception'
      | 'cold-recall'
      | 'unseen-variant'
      | 'design-tradeoff-critique';
  };
  agentDirective: string;
}

export interface AdaptiveLearnerProfile {
  generatedAt: string;
  summary: {
    trackedConcepts: number;
    dueNow: number;
    overdue: number;
    fragile: number;
    activeErrors: number;
    avgRetrievability: number;
  };
  dueQueue: FsrsConceptCard[];
  briefs: AdaptiveConceptBrief[];
  topErrors: ErrorBookEntry[];
}

/* ───────────── Seamless Ingestion, A-MEM Evolution & Health Lint ───────────── */

export const KNOWLEDGE_INGEST_KINDS = [
  'url',
  'file',
  'text',
  'conversation',
  'wiki-synthesis',
] as const;
export type KnowledgeIngestKind = (typeof KNOWLEDGE_INGEST_KINDS)[number];

export type KnowledgePersistMode = 'index-only' | 'memory-note' | 'wiki-proposal';

export interface IngestClaimInput {
  claimId?: string;
  quote: string;
  speaker?: string;
  kind?: string;
  concepts?: string[];
  keywords?: string[];
  locator?: string;
  statedAt?: string;
}

export interface VerifiedClaimResult {
  claimId: string;
  itemId: string;
  quote: string;
  startOffset: number;
  endOffset: number;
  heading: string | null;
  locator: string | null;
  matchMode: 'exact' | 'whitespace-normalized';
}

export interface RejectedClaimResult {
  claimId?: string;
  quote: string;
  reason: string;
}

export interface WikilinkCandidate {
  surface: string;
  targetId: string;
  targetSlug: string;
  targetTitle: string;
  kind: KnowledgeLayer;
  startOffset: number;
  endOffset: number;
  confidence: number;
}

export interface IngestChunkMetadata {
  ordinal: number;
  heading: string | null;
  headingPath: string | null;
  locator: string | null;
  startOffset: number;
  endOffset: number;
  charCount: number;
}

export interface KnowledgeIngestInput {
  kind: KnowledgeIngestKind;
  title?: string;
  url?: string;
  filePath?: string;
  content?: string;
  summary?: string;
  concepts?: string[];
  tags?: string[];
  aliases?: string[];
  verificationState?: VerificationState;
  sourceAgent?: string;
  seenByOwner?: boolean;
  persistTo?: KnowledgePersistMode;
  validFrom?: string;
  supersedesId?: string;
  /** Optional raw source/PDF/URL item id that this explanation/synthesis explains (keeps seenByOwner independent). */
  explainsSourceId?: string;
  claims?: IngestClaimInput[];
  /** When true, throw if any provided claim fails verbatim quote verification. Default false (rejects invalid claims into rejectedClaims). */
  strictClaims?: boolean;
  /** When true (default), idempotently register matched concepts in FSRS tracking without duplicating cards. */
  syncFsrs?: boolean;
  decisions?: string[];
  learnings?: string[];
  errorPatterns?: Array<{
    conceptId?: string;
    pattern: string;
    wrongMentalModel?: string;
    misconception?: string;
    correctMechanism: string;
    triggerContext?: string;
    exampleRef?: string;
  }>;
  fsrsReviews?: Array<{
    conceptId: string;
    rating: FsrsRating;
    source?: string;
    note?: string;
  }>;
}

export interface KnowledgeIngestNeighbor {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  path: string | null;
  score: number;
  relation: 'related-concept' | 'potential-contradiction' | 'update-vu-dans';
  reason: string;
}

export interface KnowledgeIngestResult {
  id: string;
  kind: KnowledgeLayer;
  ingestKind: KnowledgeIngestKind;
  title: string;
  summary: string;
  path: string | null;
  url: string | null;
  persistedFile: string | null;
  seenByOwner: boolean;
  verificationState?: VerificationState;
  passagesIndexed: number;
  chunks?: IngestChunkMetadata[];
  verifiedClaims?: VerifiedClaimResult[];
  rejectedClaims?: RejectedClaimResult[];
  wikilinkCandidates?: WikilinkCandidate[];
  matchedConcepts: string[];
  edgesCreated: number;
  supersededTarget: string | null;
  goalRelevance: ActiveGoalRef[];
  neighborSuggestions: KnowledgeIngestNeighbor[];
  contradictionAlerts: TemporalAlert[];
  loggedErrors: ErrorBookEntry[];
  loggedReviews: FsrsConceptCard[];
  fsrsSyncedConcepts?: string[];
  dueReviewConcepts: string[];
  timingMs: number;
}

export interface KnowledgeHealthRecommendation {
  priority: 'high' | 'medium' | 'low';
  category: 'wiki' | 'fsrs' | 'error-book' | 'temporal' | 'ingest';
  title: string;
  action: string;
  conceptIds?: string[];
}

export interface KnowledgeHealthReport {
  checkedAt: string;
  index: KnowledgeIndexStats;
  wiki: {
    totalEntries: number;
    treeTopicsTotal: number;
    treeTopicsCovered: number;
    coveragePercent: number;
    missingTopics: Array<{ id: string; title: string; axis: string | null; goalAligned: boolean }>;
    orphanEntries: Array<{ id: string; title: string }>;
    brokenWikilinks: Array<{ fromId: string; fromTitle: string; target: string }>;
    uncompiledSources: Array<{ id: string; title: string; missingSummary: boolean; missingClaims: boolean }>;
  };
  temporal: {
    supersededItems: number;
    openContradictions: number;
    recentSuperseded: Array<{ id: string; title: string; supersededBy: string | null }>;
  };
  learning: {
    totalTracked: number;
    dueNow: number;
    overdue: number;
    fragile: number;
    averageRetrievability: number | null;
    activeErrors: number;
    topDue: Array<{
      conceptId: string;
      title: string;
      retrievability: number;
      urgency: number;
      status: FsrsRetentionStatus;
      activeErrors: number;
    }>;
    topErrors: ErrorBookEntry[];
  };
  recommendations: KnowledgeHealthRecommendation[];
}
