/** One row of the read `GET /api/mock-rounds`. */
export interface MockRoundRow {
  /** The id of the mock interview. Named `mock` here: the observer filter renames a key `interview` (a career word). */
  mock: string | null; round: string | null; at: string; summary: boolean;
  scores: { name: string; score: number }[] | null; gaps: string[]; secondGrader: { agreed: boolean } | null; ref: string | null;
  questions: { posed: number; pass: number; partial: number; fail: number }; notPassed: string[];
  /** Only for an observer, on a round whose page cannot be proven visible. */
  masked?: true;
}
