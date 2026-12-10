import { z } from 'zod';

/*
 * Closed-Loop Inbox Compiler (#inbox-compiler):
 * Separates raw worker agent intent (`InboxIntent`) from the Board's editorial
 * visual compilation, deterministic learner/Wiki calibration, locked-fact verification,
 * mechanical quality guard, and closed-loop Wiki/Error-Book updates.
 */

export const LockedFactSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(160),
  /** Exact measured or observed value (e.g. "43 850", "±1,16 pt", "40 %"). Never altered by the compiler. */
  value: z.string().trim().min(1).max(80),
  unit: z.string().trim().max(40).optional(),
  source: z.string().trim().min(1).max(240),
}).strict();
export type LockedFact = z.infer<typeof LockedFactSchema>;

export const VisualBarRowSchema = z.object({
  label: z.string().trim().min(1).max(120),
  valueLabel: z.string().trim().min(1).max(40),
  /** Numeric bar length on the shared scale (0..maxValue). */
  value: z.number().min(0),
  tone: z.enum(['danger', 'warning', 'success', 'accent', 'neutral']).default('accent'),
}).strict();
export type VisualBarRow = z.infer<typeof VisualBarRowSchema>;

export const VisualComparisonSpecSchema = z.object({
  kicker: z.string().trim().min(1).max(120),
  heading: z.string().trim().min(1).max(180),
  maxValue: z.number().positive(),
  targetValue: z.number().min(0).optional(),
  targetLabel: z.string().trim().max(80).optional(),
  rows: z.array(VisualBarRowSchema).min(2).max(6),
  concreteExample: z.string().trim().min(1).max(360),
}).strict();
export type VisualComparisonSpec = z.infer<typeof VisualComparisonSpecSchema>;

export const IntentOptionSchema = z.object({
  id: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(160),
  consequence: z.string().trim().min(1).max(260).optional(),
  /** Bulleted concrete impact shown in the right-hand preview pane when Owner clicks this choice. */
  impactPoints: z.array(z.string().trim().min(1).max(220)).max(4).optional(),
  recommendedReason: z.string().trim().min(1).max(300).optional(),
}).strict();
export type IntentOption = z.infer<typeof IntentOptionSchema>;

export const InboxIntentSchema = z.object({
  kind: z.enum(['decision', 'prediction', 'fact']).default('decision'),
  title: z.string().trim().min(1).max(80),
  ask: z.string().trim().min(1).max(400),
  lang: z.enum(['fr', 'en']).default('fr'),
  subject: z.enum(['ui', 'system', 'other']).default('other'),
  importance: z.enum(['urgent', 'important', 'normal', 'low']).default('important'),
  learning: z.enum(['high', 'medium', 'low', 'none']).default('high'),
  concepts: z.array(z.string().trim().min(1).max(100)).min(1).max(6),
  lockedFacts: z.array(LockedFactSchema).max(24).default([]),
  options: z.array(IntentOptionSchema).min(2).max(4).optional(),
  rawContext: z.string().trim().min(1).max(2400),
  realArtifacts: z.array(z.object({
    ref: z.string().trim().min(1).max(300),
    label: z.string().trim().min(1).max(120),
    quote: z.string().trim().max(300).optional(),
  }).strict()).max(6).default([]),
  visual: VisualComparisonSpecSchema.optional(),
}).strict();
export type InboxIntent = z.infer<typeof InboxIntentSchema>;

export type CalibrationAction = 'visual-scaffold' | 'brief-reminder' | 'compress';

export interface ConceptCalibration {
  conceptId: string;
  degree: 0 | 1 | 2 | 3 | 4;
  wikiPresent: boolean;
  wikiSlug: string | null;
  wikiSummary: string | null;
  inErrorBook: boolean;
  errorPatterns: string[];
  action: CalibrationAction;
}

export interface CardQualityIssue {
  code: 'CARD_STUDY_NO_VISUAL' | 'CARD_DUPLICATE_PROSE' | 'CARD_UNDEFINED_JARGON';
  message: string;
  terms?: string[];
}

export interface CardQualityGuardResult {
  ok: boolean;
  issues: CardQualityIssue[];
}

export interface FactVerificationResult {
  ok: boolean;
  checkedCount: number;
  missingFacts: Array<{ id: string; value: string }>;
}

export interface CompiledInboxResult {
  deduplicated: boolean;
  existingRequestId: string | null;
  existingAnswerSummary: string | null;
  calibration: ConceptCalibration[];
  compilerMode: 'visual-scaffold' | 'compressed-mastered';
  document: Record<string, unknown>;
  factVerification: FactVerificationResult;
  guard: CardQualityGuardResult;
}

export interface WikiSignalReceipt {
  recorded: boolean;
  conceptId: string;
  errorBookId: string | null;
  fsrsUpdated: boolean;
  wikiPath: string | null;
  adaptationRule: string;
}
