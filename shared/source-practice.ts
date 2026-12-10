/*
 * #445 Practice rows from trusted sources. A source that says how to work gets a `practice.json` beside it (the Tutor's
 * `wiki` rule 14b). The Board stores each row, an agent searches them, and when work touches a row where our way differs
 * the owner sees one line in « Nouveau ». His decision on a row is the Board's own: a re-import never changes it.
 */

/** How our practice compares with the source's: the same, partly the same, different, or we have no rule on it. */
export const PRACTICE_MATCHES = ['same', 'partly', 'differs', 'none'] as const;
export type PracticeMatch = (typeof PRACTICE_MATCHES)[number];
/** Only an `open` row can surface. `declined` is never raised again. */
export const PRACTICE_DECISIONS = ['open', 'adopted', 'partly', 'declined'] as const;
export type PracticeDecision = (typeof PRACTICE_DECISIONS)[number];

/** A row that can surface: our way differs, or we have no rule. */
export const raisesLine = (match: PracticeMatch) => match === 'differs' || match === 'none';

/** Topics that mean the same work: reviews, checks, rules and verification. A query on one reaches all. */
export const PRACTICE_TOPIC_FAMILIES: readonly (readonly string[])[] = [
  ['review', 'reviews', 'reviewer', 'check', 'checks', 'rule', 'rules', 'verify', 'verification', 'verifying', 'judge', 'grader', 'controle', 'controles', 'revue', 'regle', 'regles', 'verifier'],
];

export interface PracticeRow {
  /** `<sourceId>#<section slug>`: stable across imports. */
  id: string;
  sourceId: string;
  sourceTitle: string;
  sourceUrl: string | null;
  publisher: string | null;
  section: string;
  /** The source's words, exactly as in `practice.json`. */
  quote: string;
  ourRule: string | null;
  match: PracticeMatch;
  weDo: string | null;
  /** The quote was found in the source's current text; null: the text is not on this Mac. */
  found: boolean | null;
  decision: PracticeDecision;
  decidedAt: string | null;
  words: string | null;
  /** First time work touched it (a topic search by an agent, with `touch`); null: never. */
  touchedAt: string | null;
  /** Where the quote opens in the source reader. */
  url: string;
}

export interface PracticeSearchResult {
  /** `kind: practice` marks these among other search results. */
  kind: 'practice';
  rows: PracticeRow[];
}

export interface PracticeImportResult { sources: number; added: number; updated: number; skipped: number }
