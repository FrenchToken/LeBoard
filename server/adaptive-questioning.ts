import type { ConceptDegreeRead } from '../shared/concept-state';
import type {
  ActiveGoalRef,
  AdaptiveConceptBrief,
  AdaptiveLearnerProfile,
  CalibrationGap,
  ErrorBookEntry,
  FsrsConceptCard,
  QuestioningMode,
} from '../shared/knowledge-os';
import type { ErrorBookStore } from './error-book';
import type { FsrsStore } from './fsrs';

/*
 * Adaptive Questioning Strategy Engine.
 *
 * Fuses:
 * 1. Board mastery degrees (0..4, prerequisites, owner self-claim)
 * 2. Live FSRS-5 retention state (Stability, Difficulty, Retrievability, due/overdue/fragile)
 * 3. Persistent Error Book (recurring misconceptions & flawed mental models)
 * 4. Active Goal alignment (`today.json` + `goals.md`)
 *
 * Produces concrete, calibrated questioning guidance so ANY agent (Tutor, Coach,
 * coding agent in Claude/Codex/Gemini/T3 Code) knows *how* to ask Owner a question
 * or explain a concept based on his real performance.
 */

export interface AdaptiveQuestioningDeps {
  degrees: (conceptIds: string[]) => ConceptDegreeRead[];
  fsrs: FsrsStore;
  errorBook: ErrorBookStore;
  activeGoals: () => ActiveGoalRef[];
  matchConcepts: (query: string) => string[];
  now?: () => number;
}

export function computeCalibrationGap(
  degree: 0 | 1 | 2 | 3 | 4,
  fsrs: FsrsConceptCard,
  ownerClaim: 'knows' | 'does-not-know' | null,
): CalibrationGap {
  if (!ownerClaim) return 'unclaimed';
  if (ownerClaim === 'knows') {
    if (degree <= 1 || (fsrs.reps > 0 && fsrs.retrievability < 0.72) || fsrs.lapses >= 2) {
      return 'overconfident';
    }
    return 'calibrated';
  }
  // ownerClaim === 'does-not-know'
  if (degree >= 3 && (fsrs.reps === 0 || fsrs.retrievability >= 0.8)) {
    return 'underconfident';
  }
  return 'calibrated';
}

export function buildConceptBrief(input: {
  degreeRead: ConceptDegreeRead;
  fsrs: FsrsConceptCard;
  activeErrors: ErrorBookEntry[];
  prereqCards: Map<string, FsrsConceptCard>;
  goalConcepts: Set<string>;
}): AdaptiveConceptBrief {
  const { degreeRead, fsrs, activeErrors, prereqCards, goalConcepts } = input;
  const degree = degreeRead.degree;
  const ownerClaim = degreeRead.ownerClaim?.claim ?? null;
  const calibration = computeCalibrationGap(degree, fsrs, ownerClaim);
  const goalAligned = goalConcepts.has(degreeRead.id);

  const prerequisiteGaps = degreeRead.prerequisites
    .map(p => ({
      id: p.id,
      title: p.name,
      degree: p.degree,
      retrievability: prereqCards.get(p.id)?.retrievability ?? (p.degree >= 3 ? 0.9 : 0),
    }))
    .filter(p => p.degree <= 1 || (p.retrievability > 0 && p.retrievability < 0.7));

  let recommendedMode: QuestioningMode;
  let scaffolding: AdaptiveConceptBrief['scaffolding'];
  let agentDirective: string;

  const topErr = activeErrors[0] ?? null;

  if (prerequisiteGaps.length > 0 && degree <= 1) {
    recommendedMode = 'orient-and-scaffold';
    scaffolding = {
      showMechanismFirst: true,
      maxHints: 2,
      targetDifficulty: 'foundational',
      suggestedFormat: 'worked-example-then-predict',
    };
    const gapNames = prerequisiteGaps.slice(0, 2).map(g => `${g.title} (deg ${g.degree})`).join(', ');
    agentDirective = `Prerequisite gap (${gapNames}). Anchor on the prerequisite first with one concrete worked example, define terms before use, then ask a bounded prediction.`;
  } else if (topErr || calibration === 'overconfident' || fsrs.status === 'fragile') {
    recommendedMode = 'targeted-misconception-probe';
    scaffolding = {
      showMechanismFirst: false,
      maxHints: 1,
      targetDifficulty: degree <= 1 ? 'foundational' : 'reinforcement',
      suggestedFormat: 'contrast-misconception',
    };
    if (topErr) {
      agentDirective = `Active Error Book pattern (${topErr.occurrences}x): "${topErr.pattern}". Probe directly around the wrong mental model ("${topErr.wrongMentalModel.slice(0, 120)}") with a concrete counter-example — do NOT lecture first; start from his prediction and show where it breaks.`;
    } else if (calibration === 'overconfident') {
      agentDirective = `Calibration gap: Owner marked "knows" but evidence is degree ${degree} (R=${Math.round(fsrs.retrievability * 100)}%). Ask one crisp diagnostic prediction with real numbers before assuming mastery.`;
    } else {
      agentDirective = `Fragile retention (${fsrs.lapses} lapses, R=${Math.round(fsrs.retrievability * 100)}%). Test the exact failure boundary on a small concrete scenario before expanding.`;
    }
  } else if (degree <= 1) {
    recommendedMode = 'orient-and-scaffold';
    scaffolding = {
      showMechanismFirst: true,
      maxHints: 2,
      targetDifficulty: 'foundational',
      suggestedFormat: 'worked-example-then-predict',
    };
    agentDirective = `Degree ${degree} (${degreeRead.degreeName}). Explain the mechanism once on a small concrete case with real values, then ask him to predict one step.`;
  } else if (fsrs.reps > 0 && (fsrs.status === 'due' || fsrs.status === 'overdue' || fsrs.retrievability < 0.84)) {
    recommendedMode = 'spaced-recall';
    scaffolding = {
      showMechanismFirst: false,
      maxHints: 1,
      targetDifficulty: 'reinforcement',
      suggestedFormat: 'cold-recall',
    };
    agentDirective = `FSRS review ${fsrs.status} (R=${Math.round(fsrs.retrievability * 100)}%, S=${fsrs.stabilityDays}d). Ask for cold retrieval first without re-explaining; only show mechanism if he gets stuck.`;
  } else if (degree === 3 && (fsrs.elapsedDays >= 1 || fsrs.reps === 0)) {
    recommendedMode = 'unseen-variant-transfer';
    scaffolding = {
      showMechanismFirst: false,
      maxHints: 0,
      targetDifficulty: 'transfer',
      suggestedFormat: 'unseen-variant',
    };
    agentDirective = `Degree 3 (Passed) with solid retention (R=${Math.round((fsrs.retrievability || 0.9) * 100)}%). Ready for an unseen transfer variant (>24h) with zero scaffolding to prove unaided mastery (Degree 4).`;
  } else if (degree === 4 && (fsrs.reps === 0 || fsrs.retrievability >= 0.85)) {
    recommendedMode = 'critique-or-skip';
    scaffolding = {
      showMechanismFirst: false,
      maxHints: 0,
      targetDifficulty: 'frontier',
      suggestedFormat: 'design-tradeoff-critique',
    };
    agentDirective = `Mastered (Degree 4, R=${Math.round((fsrs.retrievability || 0.95) * 100)}%). Skip foundational explanation — one-line reminder max; go straight to edge cases, system tradeoffs, or design critique.`;
  } else {
    recommendedMode = 'spaced-recall';
    scaffolding = {
      showMechanismFirst: degree === 2,
      maxHints: 1,
      targetDifficulty: 'reinforcement',
      suggestedFormat: 'cold-recall',
    };
    agentDirective = `Degree ${degree} (${degreeRead.degreeName}). Brief reminder of the core mechanism, then ask him to apply it to the current real system case.`;
  }

  if (goalAligned) {
    agentDirective += ' [Aligned with active learning goal.]';
  }

  return {
    conceptId: degreeRead.id,
    title: degreeRead.name,
    degree,
    degreeName: degreeRead.degreeName,
    fsrs,
    calibration,
    ownerClaim,
    activeErrors,
    prerequisiteGaps,
    goalAligned,
    recommendedMode,
    scaffolding,
    agentDirective,
  };
}

export class AdaptiveQuestioning {
  constructor(private readonly deps: AdaptiveQuestioningDeps) {}

  profile(options: { concepts?: string[]; query?: string; limit?: number; includePrivate?: boolean } = {}): AdaptiveLearnerProfile {
    const includePrivate = options.includePrivate !== false;
    const limit = Math.max(1, Math.min(30, options.limit ?? 10));
    const allCards = this.deps.fsrs.list();
    const cardMap = new Map(allCards.map(c => [c.conceptId, c]));
    const activeGoals = this.deps.activeGoals();
    const goalConcepts = new Set(activeGoals.flatMap(g => g.concepts));

    const openErrors = this.deps.errorBook.list({ status: 'open', includePrivate, limit: 100 });
    const errorsByConcept = new Map<string, ErrorBookEntry[]>();
    for (const err of openErrors) {
      const list = errorsByConcept.get(err.conceptId) ?? [];
      list.push(err);
      errorsByConcept.set(err.conceptId, list);
    }

    // Choose target concepts: explicit -> query-matched -> highest-urgency due/active-error/goal concepts
    let targetIds = (options.concepts ?? []).map(c => c.replace(/^concept:/, '').trim()).filter(Boolean);
    if (!targetIds.length && options.query?.trim()) {
      targetIds = this.deps.matchConcepts(options.query);
    }
    if (!targetIds.length) {
      const prioritized = [...allCards]
        .sort((a, b) => {
          const aScore = a.urgency + (errorsByConcept.has(a.conceptId) ? 25 : 0) + (goalConcepts.has(a.conceptId) ? 15 : 0);
          const bScore = b.urgency + (errorsByConcept.has(b.conceptId) ? 25 : 0) + (goalConcepts.has(b.conceptId) ? 15 : 0);
          return bScore - aScore;
        })
        .slice(0, limit)
        .map(c => c.conceptId);
      targetIds = prioritized;
    }

    targetIds = [...new Set(targetIds)].slice(0, limit);
    const degreeReads = targetIds.length ? this.deps.degrees(targetIds) : [];
    const briefs = degreeReads.map(degreeRead =>
      buildConceptBrief({
        degreeRead,
        fsrs: cardMap.get(degreeRead.id) ?? this.deps.fsrs.card(degreeRead.id),
        activeErrors: errorsByConcept.get(degreeRead.id) ?? [],
        prereqCards: cardMap,
        goalConcepts,
      }),
    );

    const tracked = allCards.filter(c => c.reps > 0);
    const dueNow = allCards.filter(c => c.status === 'due' || c.status === 'overdue' || c.status === 'fragile').length;
    const overdue = allCards.filter(c => c.status === 'overdue').length;
    const fragile = allCards.filter(c => c.status === 'fragile').length;
    const avgRetrievability = tracked.length
      ? Number((tracked.reduce((s, c) => s + c.retrievability, 0) / tracked.length).toFixed(3))
      : 0;

    return {
      generatedAt: new Date(this.deps.now ? this.deps.now() : Date.now()).toISOString(),
      summary: {
        trackedConcepts: tracked.length,
        dueNow,
        overdue,
        fragile,
        activeErrors: openErrors.length,
        avgRetrievability,
      },
      dueQueue: allCards
        .filter(c => c.status === 'fragile' || c.status === 'overdue' || c.status === 'due' || c.status === 'fading')
        .slice(0, 15),
      briefs,
      topErrors: openErrors.slice(0, 12),
    };
  }
}
