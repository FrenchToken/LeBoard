/** Importance and learning value are independent. Missing historical fields use these same defaults everywhere. */
export const IMPORTANCE = ['important', 'not-important'] as const;
export const LEARNING = ['high', 'low'] as const;
/** A card can also say `none` (#111): no learning at all. It stores no competence, is never consolidated, and lists with low learning. */
export const CARD_LEARNING = ['high', 'low', 'none'] as const;
export type CardLearning = typeof CARD_LEARNING[number];
export interface MatrixFields { importance?: typeof IMPORTANCE[number]; learning?: typeof LEARNING[number] }
export const MATRIX_GROUPS = ['important-high', 'important-low', 'not-important-high', 'not-important-low'] as const;
export type MatrixGroup = typeof MATRIX_GROUPS[number];

export function matrixValues(raw: Omit<MatrixFields, 'learning'> & { learning?: CardLearning; purpose?: string | null; kind?: string | null; stakes?: string | null }): Required<MatrixFields> {
  const value = { ...raw, learning: raw.learning === 'none' ? 'low' as const : raw.learning };
  return {
    importance: value.importance ?? (value.stakes === 'blocker' || ['decision', 'decide'].includes(value.purpose ?? '') || ['decision', 'permission'].includes(value.kind ?? '') ? 'important' : 'not-important'),
    learning: value.learning ?? (value.stakes === 'participation' || (value.purpose === 'teach' || value.purpose === 'practice' && value.stakes !== 'blocker') || value.kind === 'course' ? 'high' : 'low'),
  };
}

export function matrixGroup(value: MatrixFields): MatrixGroup {
  const fields = matrixValues(value);
  return `${fields.importance}-${fields.learning}`;
}
export const compareMatrix = (a: MatrixFields, b: MatrixFields) => MATRIX_GROUPS.indexOf(matrixGroup(a)) - MATRIX_GROUPS.indexOf(matrixGroup(b));
