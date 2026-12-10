/*
 * The end of a page or a document (spec 05/11, §3): "Read", then "Understood well" or "Not understood well", and a
 * last comment. Each act is kept per page and version, with when he opened it and when he rated it. A rating is not
 * proof of learning (the illusion of explanatory depth): what the Board UI records proves only a click here, so every
 * record says `evidence: "provisional"` until the provenance test exists and Owner has chosen (§9).
 */

import { ANSWER_LIMITS } from './answer-limits';

export const RATING_VALUES = ['understood', 'not-understood'] as const;
export type RatingValue = typeof RATING_VALUES[number];

/** What a record proves as learning evidence: a local action in the Board UI, nothing more. */
export const RECORD_EVIDENCE = 'provisional' as const;

/** `page:<id>` for an Artifacts page, `artifact:<id>` for a document. */
export const RECORD_KEY = /^(page|artifact):[\w.:-]{1,200}$/;
export const LINE_MAX = ANSWER_LIMITS.pageLine;
export const WHERE_TEXT_MAX = 600;
export const END_COMMENT_MAX = 4000;

/** Where he lost it: the passage he clicked (a page's quote, its prefix and suffix, and the element id it sits in), or a document block. */
export interface RatingWhere {
  selector?: { exact: string; prefix?: string; suffix?: string; start?: number; end?: number } | null;
  /** A document block id (`b-<id>` anchors), or the id of the page element around the passage (`#step`). */
  block?: string | null;
  /** The passage as he saw it, cut to WHERE_TEXT_MAX. */
  text?: string | null;
}

export interface PageRating {
  key: string;
  version: string;
  value: RatingValue;
  /** When he opened this version before rating it; null when the Board saw no opening. */
  openedAt: string | null;
  /** When he chose this value. A later sentence or passage does not move it. */
  ratedAt: string;
  updatedAt: string;
  /** "Say it in one sentence", or where he lost it in his words. Optional, never required. */
  line: string | null;
  where: RatingWhere | null;
  evidence: typeof RECORD_EVIDENCE;
}

/** The latest rating of an entry, in `GET /api/catalogue`: no words, so a list never carries his sentences. */
export interface RatingSummary {
  value: RatingValue;
  version: string;
  /** It rates the version shown now. */
  current: boolean;
  openedAt: string | null;
  ratedAt: string;
  evidence: typeof RECORD_EVIDENCE;
}

export type EndCommentDelivery = { to: string; state: 'queued' | 'delivered' | 'uncertain' | 'blocked'; code: string | null; at: string };

/** A last comment on a document. A page's last comment is a page note (shared/page-notes.ts) and lives with its threads. */
export interface EndComment {
  id: string;
  key: string;
  version: string;
  text: string;
  createdAt: string;
  /** He asked to send it to the document's agent; false: kept here. */
  send: boolean;
  delivery: EndCommentDelivery | null;
}

export type RecordEventKind = 'open' | 'read' | 'unread' | 'rating' | 'rating-detail' | 'comment' | 'comment-sent';
export interface RecordEvent { kind: RecordEventKind; version: string; at: string; value?: RatingValue }

/** How he used one page or document: `GET /api/page-record?key=`. */
export interface PageRecord {
  key: string;
  evidence: typeof RECORD_EVIDENCE;
  opens: { count: number; firstAt: string | null; lastAt: string | null; versions: { version: string; count: number; lastAt: string }[] };
  /** "Read" from the end of the page: the version and when; null when he never marked it, or unmarked it. */
  read: { version: string; at: string } | null;
  /** Newest first, one per version. */
  ratings: PageRating[];
  /** A document's last comments, newest first. */
  comments: EndComment[];
  /** A page's notes by him: comments, highlights and the last one's time (shared/page-notes.ts). */
  notes: { comments: number; highlights: number; lastAt: string | null } | null;
  /** The last acts, newest first, at most 50. */
  events: RecordEvent[];
}

/** The first rating of a version took this long after opening it; null when the opening is not known. A short time is a likely skip; no rule acts on it (§3). */
export const secondsToRate = (rating: Pick<PageRating, 'openedAt' | 'ratedAt'>): number | null =>
  rating.openedAt ? Math.max(0, Math.round((Date.parse(rating.ratedAt) - Date.parse(rating.openedAt)) / 1000)) : null;
