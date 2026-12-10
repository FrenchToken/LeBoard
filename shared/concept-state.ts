import type { ArtifactReview, LearningAssistance } from './artifacts';
import type { NightBlockResult } from './night-block';

/** #409 D: the read model of one concept, as GET /api/concepts/state returns it (server/concept-state.ts). */
/** `recalled` (#467): the last answer is a right evening recall (a choice or a number): recall, not mastery. Only a non-night answer gives `passed`. */
export type ResultLabel = 'never-tried' | 'pending' | 'not-graded' | 'tried' | 'recalled' | 'passed' | 'passed-alone' | 'unknown';
/** Where the last answer was given: a document question (its link), or an Inbox practice card (its id is evidence). */
export type AnswerWhere = { store: 'document'; artifactId: string; questionId: string } | { store: 'inbox' }
  /** #467: a night-block answer: its block, item and night (Europe/Paris), and how it was graded. */
  | { store: 'night'; blockId: string; itemId: string; day: string; result: NightBlockResult };
export interface ConceptResult {
  label: ResultLabel; verdict: ArtifactReview['result'] | null; help: LearningAssistance | null; kind: string | null; at: string | null;
  where: AnswerWhere | null; evidence?: string[];
  /** #497: when a night answer sits on an earlier non-night pass, the time of that pass. */
  keptAt?: string | null;
}
/** `title` and `heading` name the page and its region in words (the page or document title; the region's first heading), never by id; null when unknown. */
export interface ConceptRead { state: 'seen' | 'unmeasured' | 'never'; at: string | null; store?: 'page' | 'document'; page?: string; step?: string | null; title?: string | null; heading?: string | null }
export interface ConceptState {
  id: string; topic: string | null; read: ConceptRead; earlier: boolean;
  /** #497 phase 3: the Board link of the page or document whose old reading made `earlier` true. Only when `earlier` is true. */
  earlierLink?: string;
  result: ConceptResult; keyRead: null | 'unknown';
  prerequisites: { ids: string[]; source: 'tree' | 'course' | 'none' };
}
export const MAX_STATE_IDS = 60;

export type DecidedBy = 'none' | 'read' | 'board-answer' | 'night-recall' | 'mock';
/** The deciding record kind of an evidence entry. One function, so `decidedBy` and `evidence.kind` cannot disagree. */
export const decidedByOf = (evidence: { kind: string } | null): DecidedBy =>
  evidence === null ? 'none' : evidence.kind === 'read' ? 'read' : evidence.kind === 'mock' ? 'mock' : evidence.kind === 'night' ? 'night-recall' : 'board-answer';

/** #497: one concept as the agent read `board_library` action `state` returns it. Evidence carries a kind, a date and a Board link, never page text. */
export interface ConceptDegreeRead {
  id: string; name: string; known: boolean; degree: 0 | 1 | 2 | 3 | 4; degreeName: string;
  /** The kind of record that decided the degree; always agrees with `evidence.kind` (none: evidence null). `boardLabel` only with `board-answer`. */
  decidedBy: DecidedBy; boardLabel?: ResultLabel;
  evidence: { kind: string; at: string | null; link: string | null } | null;
  prerequisites: { id: string; name: string; degree: 0 | 1 | 2 | 3 | 4 }[];
  near?: { id: string; name: string }[];
  /** #497 phase 3: older answers exist on a page that names the concept but are not linked to it; `earlierLink` is that page. */
  earlier: boolean;
  earlierLink?: string;
  /** What he said himself about the concept. A claim, never evidence: it does not change `degree`. */
  ownerClaim: OwnerClaim | null;
}
export type ClaimKind = 'knows' | 'does-not-know';
export interface OwnerClaim { claim: ClaimKind; at: string }
/** #497 phase 3: what a page assumes the reader already knows: a tree topic id and a degree 0 to 4. */
export interface Assumes { concept: string; degree: 0 | 1 | 2 | 3 | 4 }
export const MAX_ASSUMES = 8;
export const MAX_DEGREE_CONCEPTS = 20;
/** The Board app's own degrees route takes more ids than the agent tool: Learn › Progress reads every learning topic in one request. */
export const MAX_DEGREE_VIEW_IDS = 200;
