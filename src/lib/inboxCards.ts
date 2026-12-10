import type { InputRequest } from '../../shared/attention';
import { stakesOf } from '../../shared/question-stakes';

export const WORK_GROUPS = ['blocks', 'decisions', 'learning'] as const;
export type WorkGroup = typeof WORK_GROUPS[number];
/** A ticket always keeps learning beside its work. No author-name inference. */
export function coursePractice(request: InputRequest): boolean {
  if (request.ticketId || request.document?.ticket?.ticket || request.document?.activityContext === 'work' || request.document?.ticket?.stakes === 'blocker') return false;
  return request.document?.activityContext === 'study' || request.document?.purpose === 'practice';
}
export function workGroup(request: InputRequest): WorkGroup {
  if (stakesOf(request) === 'blocker') return 'blocks';
  if (request.document?.purpose === 'practice' || request.document?.ticket?.mode === 'understand' || request.document?.ticket?.mode === 'build') return 'learning';
  return 'decisions';
}
export function inboxScope(request: InputRequest, practice: boolean, focus: 'all' | WorkGroup): boolean {
  return coursePractice(request) === practice && (practice || focus === 'all' || workGroup(request) === focus);
}
const memory = new Map<string, boolean>();
const key = (practice: boolean, group: string) => `master-board:inbox-fold:${practice ? 'practice' : 'work'}:${group}`;
export function readGroupFold(practice: boolean, group: string): boolean {
  const k = key(practice, group);
  try { return localStorage.getItem(k) === 'true'; } catch { return memory.get(k) ?? false; }
}
export function writeGroupFold(practice: boolean, group: string, folded: boolean) {
  const k = key(practice, group); memory.set(k, folded);
  try { localStorage.setItem(k, String(folded)); } catch { /* The current session still remembers. */ }
}
export const inboxWords = (fr: boolean) => fr ? {
  blocks: 'Bloque le travail', decisions: 'Décisions', learning: 'Apprendre avec votre travail', all: 'Tout', learn: 'À apprendre', practice: 'Pratique',
} : { blocks: 'Blocks work', decisions: 'Decisions', learning: 'To learn from your work', all: 'All', learn: 'To learn', practice: 'Practice' };
