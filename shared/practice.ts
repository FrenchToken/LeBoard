 
export const PRACTICE_KINDS = ['new', 'reprise', 'variant'] as const;
export type PracticeKind = typeof PRACTICE_KINDS[number];
/** One recall chip: one fact he saw before, on the page it comes from. */
export interface PracticeRecall { ref: string; label: string; lastSeenAt?: string | null; /** #409: the concept this fact belongs to. */ concept?: string }
export interface PracticeFields {
  course: { id: string; lesson: string; step: string };
  kind: PracticeKind;
  recalls?: PracticeRecall[];
  sizeOfAnswer: string;
  minutes: number;
  capabilityId: string;
  taskId: string;
  sealed: true;
  /** #409: the one Library tree topic this question assesses; one of the card's `concepts`. */
  assesses?: string;
}
/** At most this many recall chips on a reprise. */
export const MAX_RECALLS = 3;
export const MAX_PRACTICE_MINUTES = 10;

interface Doc { purpose?: string; action?: string; learning?: string; practice?: unknown; ticket?: { stakes?: string; mode?: string } | null }

/**
 * A practice question: a learning question he answers to learn (purpose practice). Not a decision, not a ticket blocker,
 * not a Design request (his design is input to the work, not practice), not a card with no learning. A card that carries
 * `practice` fields, and a ticket card in mode understand or build, is always a practice question.
 */
export function isPracticeDocument(doc: Doc | null | undefined): boolean {
  if (!doc || doc.action) return false;
  // Understand and Build requests are practice by definition (#395): only the Tutor posts them, whatever `learning` or
  // `stakes` say. A blocker in one of these modes is a contradiction, treated as practice too.
  if (doc.ticket?.mode === 'understand' || doc.ticket?.mode === 'build') return true;
  if (doc.purpose !== 'practice') return false;
  if (doc.practice !== undefined) return true;
  if (doc.ticket?.stakes === 'blocker' || doc.ticket?.mode === 'design') return false;
  return doc.learning !== 'none';
}

/** The card's quiet line: "Programme · lesson · recalls: X, Y · 6 min". */
export function practiceLine(practice: PracticeFields, fr = false): string {
  const recalls = (practice.recalls ?? []).map(recall => recall.label);
  return [practice.course.id, practice.course.lesson, recalls.length ? `${fr ? 'rappels' : 'recalls'}: ${recalls.join(', ')}` : null, `${practice.minutes} min`]
    .filter(Boolean).join(' · ');
}

/** "seen 12 days ago", from a lastSeen time, or null when he never saw it. */
export function seenAgo(at: string | null | undefined, now: number, fr = false): string | null {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const days = Math.floor((now - Date.parse(at)) / 86_400_000);
  if (days <= 0) return fr ? 'vu aujourd’hui' : 'seen today';
  if (days === 1) return fr ? 'vu hier' : 'seen yesterday';
  return fr ? `vu il y a ${days} jours` : `seen ${days} days ago`;
}
