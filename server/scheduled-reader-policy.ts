import type { RoutineStageModel } from '../shared/workflow-details';

export type ScheduledInput = 'bulk-reader' | 'prepared-summary';
export const PREPARED_SUMMARY_LIMIT = 16_000;
/** Upper bound on a local SKILL.md injected into a strong-model stage (#611). */
export const MAX_SKILL_CHARS = 16_000;
export const allowedSkillChars = (skillChars = 0): number => Math.min(Math.max(0, Math.floor(skillChars)), MAX_SKILL_CHARS);
/**
 * 17 Nov: at effort max, Haiku 5.5 thinks until its output limit. The Reader's 120 s call limit stopped 25 batches
 * (READER_CALL_TIMEOUT) and the work recall timed out. Small readers run at medium.
 */
export const SMALL_READER_EFFORT = 'medium' as const;
/** Once: the Reader and the morning brief's readers on Haiku at max move to SMALL_READER_EFFORT. A later choice of max is kept. */
export const READER_EFFORT_MIGRATION = '2026-11-17-reader-haiku-effort';

export function isSmallReader(selection: RoutineStageModel): boolean {
  return selection.provider === 'codex' && selection.model === 'gpt-6-luna'
    || selection.provider === 'claude' && selection.model === 'claude-haiku-5-5';
}

/** Check at admission as well as in settings: old settings are evidence, not permission to reread on Sol. */
export function admitScheduledInput(selection: RoutineStageModel, input: ScheduledInput, prompt: string, skillChars = 0): void {
  if (isSmallReader(selection)) return;
  if (input === 'bulk-reader') throw new Error('ROUTINE_BULK_MODEL_REFUSED');
  // Count the entire request, including instructions, so no uncounted raw material reaches a strong model.
  // A local SKILL.md injected from disk (#611) is bounded owner instructions, not untrusted source material.
  if (prompt.length - allowedSkillChars(skillChars) >= PREPARED_SUMMARY_LIMIT) throw new Error('ROUTINE_PREPARED_SUMMARY_TOO_LARGE');
}
