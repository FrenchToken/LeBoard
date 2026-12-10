import type { PageDetail } from '../../shared/pages';
import { pageStepStates, type StepState } from './pageSteps';

/* #450: the pure part of « Nouveau depuis ta lecture »: which sections of a version are new since the version he read. */

export interface ReadMark { version: number | null; at: string | null }

/** The sections of `version` added or changed since the read version; none when he never read it or reads an older one. */
export function sinceRead(page: Pick<PageDetail, 'steps'>, version: number, mark: ReadMark): StepState[] {
  if (!mark.version || version <= mark.version) return [];
  return pageStepStates(page.steps?.[version] ?? [], page.steps?.[mark.version] ?? [], undefined, false).filter(step => step.state === 'new');
}

/** A section and its own heading are two steps with one title: count them once. */
export const newSectionCount = (steps: StepState[]) => steps.filter((step, i) => i === 0 || steps[i - 1].title !== step.title).length;
