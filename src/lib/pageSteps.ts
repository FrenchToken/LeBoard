import { linkedReaders } from '../../shared/page-questions';
import type { InputRequest } from '../../shared/attention';
import type { PageStep } from '../../shared/pages';
export interface StepState { id: string; title: string; state: 'open' | 'answered' | 'earlier' | 'new'; date?: string; changedChild?: number }
/** No answer is inferred from a read. A removed part or an agent follow-up supplies the section's answered state. */
export function pageStepStates(steps: PageStep[], readSteps: PageStep[] | null, request: InputRequest | undefined, inbox: boolean): StepState[] {
  const open = new Set(request?.document?.parts?.map(part => part.step).filter(Boolean) ?? []);
  const direct = request && linkedReaders(request).find(ref => ref.store === 'page')?.step;
  if (direct) open.add(direct);
  const fold = inbox && open.size > 0;
  return steps.map(step => {
    const before = readSteps?.find(old => old.id === step.id);
    const changed = readSteps !== null && (!before || before.hash !== step.hash);
    const earlier = request?.earlierSteps?.find(old => old.id === step.id);
    const followedUp = request && step.updatedAt && step.updatedAt > request.askedAt;
    const state = open.has(step.id) ? 'open' : changed ? 'new' : fold && (earlier || followedUp) ? 'answered' : 'earlier';
    const child = changed ? step.blocks?.findIndex((block, index) => before?.blocks?.[index] !== block) : -1;
    return { id: step.id, title: step.title, state: !fold && state !== 'new' ? 'open' : state, date: earlier?.at ?? (followedUp ? step.updatedAt : undefined), ...(child !== undefined && child >= 0 ? { changedChild: child } : {}) };
  });
}
export const foldedSteps = (states: StepState[]) => states.filter(step => step.state === 'answered' || step.state === 'earlier').map(step => step.id);
