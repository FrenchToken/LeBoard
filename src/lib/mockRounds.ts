import type { MockRoundRow } from '../../shared/mock-rounds';

/*
 * #526, Learn's « Mock rounds » tab: the rules that turn one row of `GET /api/mock-rounds` into what the table shows.
 * Pure. Nothing here scores, averages or invents: a score is shown as the Tutor wrote it, a missing summary is said
 * missing, and a masked row (an observer, a private round) keeps only its time and its counts.
 */

export const SCORE_MAX = 4;

export interface RoundCell {
  masked: boolean;
  at: string;
  /** The round's name; null on a masked row. */
  name: string | null;
  /** The Tutor's scores, in the order given. Empty when there is no summary. */
  scores: { name: string; score: number }[];
  /** False when the round has records but no summary: the Scores cell says so. */
  hasSummary: boolean;
  gaps: string[];
  notPassed: string[];
  counts: MockRoundRow['questions'];
  /** Null when no second grader is recorded. */
  secondAgreed: boolean | null;
  /** A Board path, or null: no path, no link. */
  ref: string | null;
}

export function roundCell(row: MockRoundRow): RoundCell {
  const masked = row.masked === true;
  return {
    masked, at: row.at, name: masked ? null : row.round, hasSummary: !masked && row.summary && row.scores !== null,
    scores: masked ? [] : row.scores ?? [], gaps: masked ? [] : row.gaps, notPassed: masked ? [] : row.notPassed,
    counts: row.questions, secondAgreed: masked ? null : row.secondGrader?.agreed ?? null, ref: masked ? null : row.ref || null,
  };
}

/** A score as filled segments of the bar: the integer 0 to 4, never more. */
export const filledSegments = (score: number): number => Math.max(0, Math.min(SCORE_MAX, Math.round(score)));

export interface CountWords { colon: string; questions: (n: number) => string; passed: (n: number) => string; partial: (n: number) => string; failed: (n: number) => string }

/** « 9 questions: 2 passed, 3 partial, 4 failed »: only the parts that are not zero; nothing when no question was posed. */
export function countsLine(counts: MockRoundRow['questions'], words: CountWords): string | null {
  if (counts.posed <= 0) return null;
  const parts = [[counts.pass, words.passed], [counts.partial, words.partial], [counts.fail, words.failed]] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label(n)}`);
  return shown.length ? `${words.questions(counts.posed)}${words.colon}${shown.join(', ')}` : words.questions(counts.posed);
}

/** Concepts listed inline up to this many; more fold behind one line with their count. */
export const INLINE_CONCEPTS = 2;

/** A debrief path opens only when it is still a Board path (a privacy mask turns a private path into a label, never a link). */
export const boardRef = (ref: string | null): string | null => (ref && /^\/(?!\/)/.test(ref) ? ref : null);
