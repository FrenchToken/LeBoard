import type { ConceptState } from './concept-state';

/*
 * #497 phase 1: what the owner knows about a concept, as one degree from 0 to 4. ONE pure function, no I/O.
 * The Tutor may correct this mapping: change the table in `degreeOf` and the cases in tests/concept-degree.test.ts, nothing else.
 *   0 not-known   no record, never / never-tried, an unknown concept, a read the Board could not measure
 *   1 seen        read `seen` with no graded answer; or tried and not passed (also pending, not-graded)
 *   2 recalled    a right night recall; or passed with help, help not recorded (unknown) or key opened
 *   3 passed      passed on a non-night question with help known as none
 *   4 passed-alone  `passed-alone`
 * A night recall alone never exceeds 2: only a non-night pass gives 3 or 4.
 * Phase 2, the Tutor's corrections (#497 comment 1): the most recent unaided graded attempt decides.
 *   - A `mock` record (a mock-interview answer, no help, a question he had not seen) newer than his last Board answer decides:
 *     pass gives 4 at once; fail or partial gives 1, whatever came before.
 *   - A Board answer newer than the mock decides, except that a mock pass is lowered only by an unaided failure: a missed night
 *     choice gives 3 (one degree), a failed open answer gives 1. A later answer with help or a right recall never lowers it.
 *   - A missed night choice lowers a Board pass by one degree at most (never below 1). Time alone never lowers a degree.
 *   - A page opened gives 1 at most.
 *   - Degree 4 from a Board question needs a pass without help on a variant at least 24 h after the last explanation. The Board
 *     does not record that today, so a Board question never gives 4: only a mock pass does.
 */
export const DEGREE_NAMES = ['not-known', 'seen', 'recalled', 'passed', 'passed-alone'] as const;
export type DegreeName = (typeof DEGREE_NAMES)[number];
/** The names he sees (the Tutor's table, #497 comment 1). The machine names above stay stable; `degreeName` returns these. */
export const DEGREE_LABELS = ['Not known', 'Seen, or tried and not passed', 'Passed with help', 'Passed', 'Passed alone'] as const;

/** The part of a concept state the mapping reads. */
export type DegreeInput = {
  known: boolean;
  read: ConceptState['read']['state'];
  label: ConceptState['result']['label'];
  help: ConceptState['result']['help'];
  keyRead?: ConceptState['keyRead'];
  /** When the last Board answer was given (`result.at`). */
  answerAt?: string | null;
  /** When the pass behind `label` was given: `answerAt`, or the earlier pass a night answer sits on. */
  passAt?: string | null;
  /** How the last Board answer was a night choice: a right recall, a miss (incorrect or skipped), or waiting for the Tutor. Null for any other answer. */
  night?: 'right' | 'miss' | 'pending' | null;
  /** The latest mock-interview record on the concept. */
  mock?: MockInput | null;
};
export type MockInput = { result: 'pass' | 'partial' | 'fail'; at: string };

/** True when the mock record is newer than (or as new as) the last Board answer: it is the deciding record. */
export function mockDecides(mock: MockInput | null | undefined, answerAt: string | null | undefined): boolean {
  if (!mock) return false;
  const mockTime = Date.parse(mock.at), answerTime = answerAt ? Date.parse(answerAt) : Number.NEGATIVE_INFINITY;
  return !Number.isNaN(mockTime) && (Number.isNaN(answerTime) || mockTime >= answerTime);
}

export function degreeOf(input: DegreeInput): 0 | 1 | 2 | 3 | 4 {
  if (!input.known) return 0;
  const board = boardDegree(input), mock = input.mock;
  if (!mock) return board;
  if (mockDecides(mock, input.answerAt)) return mock.result === 'pass' ? 4 : 1;
  // A later Board answer. A mock pass drops only for an unaided failure; a mock fail or partial gives way to a later answer, never below 1.
  if (mock.result !== 'pass') {
    // A pass older than the mock fail or partial no longer counts: only the later night answer does (right recall 2, a miss or pending 1).
    const passTime = input.passAt ? Date.parse(input.passAt) : NaN;
    if ((input.label === 'passed' || input.label === 'passed-alone') && input.night && passTime < Date.parse(mock.at)) return input.night === 'right' ? 2 : 1;
    return Math.max(1, board) as 1 | 2 | 3 | 4;
  }
  if (input.night === 'miss') return 3;
  return input.label === 'tried' ? 1 : 4;
}

/** The degree from the Board's own stores alone. */
function boardDegree(input: DegreeInput): 0 | 1 | 2 | 3 | 4 {
  // A missed night choice lowers a pass by one degree at most.
  const drop = input.night === 'miss' ? 1 : 0;
  switch (input.label) {
    case 'passed-alone': return 4 - drop as 3 | 4;
    case 'passed': return (input.help === 'none' && input.keyRead !== 'unknown' ? 3 : 2) - drop as 1 | 2 | 3;
    case 'recalled': return 2;
    case 'tried': case 'pending': case 'not-graded': return 1;
    case 'never-tried': case 'unknown': return input.read === 'seen' ? 1 : 0;
  }
}

/** The key of a degree (stable). */
export const degreeKey = (degree: number): DegreeName => DEGREE_NAMES[degree] ?? 'not-known';
/** The name he sees. */
export const degreeName = (degree: number): string => DEGREE_LABELS[degree] ?? DEGREE_LABELS[0];
