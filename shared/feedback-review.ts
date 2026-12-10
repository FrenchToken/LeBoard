import type { VoteKind, VoteValue } from './output-votes';

/*
 * #607 + #605: the evening review of his passage feedback and 👍/👎 ratings.
 * Each evening one event goes to the Skills editor with the day's new items;
 * the editor groups them by cause, acts, settles each passage feedback and
 * writes one line per cause. The Board stores only that summary; Today shows
 * it the next morning under « Hier soir ».
 */

/** What the editor does for one cause. */
export const FEEDBACK_REVIEW_OUTCOMES = ['skill', 'example', 'ticket', 'no-change'] as const;
export type FeedbackReviewOutcome = typeof FEEDBACK_REVIEW_OUTCOMES[number];

/** A cause line: at most this many characters, so it reads as one line on Today. */
export const FEEDBACK_REVIEW_LINE_MAX = 200;
export const FEEDBACK_REVIEW_DEFAULT_TIME = '23:30';

/** One passage feedback item in the evening event. */
export interface FeedbackReviewNoteItem {
  kind: 'feedback';
  noteId: string;
  /** The page or document, with the link to the passage. */
  page: { id: string; store: 'page' | 'artifact'; title: string; url: string };
  /** The version he read: a page's number, or a document's number and revision. */
  version: { number: number; revision: string | null };
  /** The passage he selected, or null when the feedback is on a figure or the whole page. */
  quote: string | null;
  /** The figure's caption (and the label he picked inside it), or null. */
  figure: string | null;
  /** His own words, and the reasons he clicked. */
  words: string;
  reasons: string[];
  outputKind: string;
  madeBy: string | null;
  at: string;
}

/** One 👍/👎 output rating item in the evening event (#605). */
export interface FeedbackReviewRatingItem {
  kind: 'rating';
  /** Deterministic UUID for cause grouping and deduplication across nights. */
  noteId: string;
  outputKind: VoteKind;
  id: string;
  version: string;
  vote: VoteValue;
  word: string;
  title: string | null;
  url: string | null;
  at: string;
}

/** One LLM rewrite trace `(before, feedback, after)` in the evening review (#697). */
export interface FeedbackReviewRewriteItem {
  kind: 'rewrite';
  /** Deterministic UUID for cause grouping and deduplication across nights. */
  noteId: string;
  traceId: string;
  artifactId: string;
  blockId: string;
  status: 'pending_review' | 'accepted' | 'reverted';
  beforeText: string;
  afterText: string;
  feedback: string;
  title: string | null;
  url: string | null;
  at: string;
}

export type FeedbackReviewItem = FeedbackReviewNoteItem | FeedbackReviewRatingItem | FeedbackReviewRewriteItem;

export interface FeedbackReviewPayload {
  day: string;
  counts: { feedback: number; ratings: number; rewrites?: number };
  items: FeedbackReviewItem[];
  /** Items left for the next night because the event would be too large. */
  omitted: number;
  instruction: string;
}

export interface FeedbackReviewCause {
  line: string;
  outcome: FeedbackReviewOutcome;
  /** What changed: the skill's case, the example, the ticket. Null only for « no change ». */
  link: string | null;
  noteIds: string[];
}

/** Today's « Hier soir »: last night's review, or that it did not happen. Null when there was nothing to review. */
export interface FeedbackReviewToday {
  day: string;
  state: 'reviewed' | 'not-reviewed' | 'running';
  causes: (FeedbackReviewCause & { count: number })[];
  /** Items that wait for the next night (not reviewed). */
  waiting: number;
}
