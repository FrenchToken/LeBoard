/*
 * The night block (issue #158, learning v3 design §4.1–4.2, approved 5 Nov 2026).
 * At 23:00 the Board wakes the Tutor with one `night-block` event that lists the
 * day's new material. The Tutor writes one short review block back through the
 * Board tool `board_night_block`. Today shows it with inline answers. The Board
 * keeps the answer keys and never sends one to the browser before its item is
 * answered. An unanswered block expires 24 hours after it was first written.
 */
import type { RoutineCalendarOutcome } from './calendar';

/** choice: one option id is the key. number: the key is a number, with an optional absolute tolerance. short: a model answer the Tutor grades. */
export const NIGHT_BLOCK_FORMATS = ['choice', 'number', 'short'] as const;
export type NightBlockFormat = typeof NIGHT_BLOCK_FORMATS[number];
/** At most 6 items or 15 minutes, whichever comes first; at most 5 items in the first week of use. */
export const NIGHT_BLOCK_MAX_ITEMS = 6;
export const NIGHT_BLOCK_FIRST_WEEK_MAX_ITEMS = 5;
export const NIGHT_BLOCK_MAX_MINUTES = 15;
export const NIGHT_BLOCK_TTL_MS = 24 * 60 * 60 * 1000;
export const NIGHT_BLOCK_DEFAULT_TIME = '23:00';

export interface NightBlockOption { id: string; text: string }

/** One item as the Tutor writes it. The key comes first: an item without one is refused. */
export interface NightBlockItemInput {
  id: string;
  ask: string;
  format: NightBlockFormat;
  key: string;
  /** The notion this item checks (learner-model id or name). */
  notion: string;
  /** Where the notion comes from, in words: a short label, shown when its page has no title. */
  source: string;
  /**
   * #467: the Library tree topic this item checks (a topic id or an alias). Checked at write; an unknown id is refused
   * with the close topics. His answer counts as an attempt on it (kind « night »), never as a level by itself.
   */
  concept: string;
  /**
   * #467: the Board path of what the item comes from, opened at its step: `/artifacts/<page>#<step>`, `/sources/<id>`,
   * `/bibliotheque/<id>`, `/apprendre/savoir/<topic>` (a wiki entry), `/apprendre/sources/<collection>/<document>`,
   * `/cours/<course>/<lesson>`. Required for a new block; it must name a Board object. Old blocks have none.
   */
  ref: string;
  options?: NightBlockOption[];
  /** number only: the largest accepted distance from the key. */
  tolerance?: number;
  /** The Tutor's estimate, 1 to 15 minutes. Default 2. */
  minutes?: number;
  /** Shown with the key after he answers. */
  explanation?: string;
}

export interface NightBlockWrite { requestId: string; day: string; items: NightBlockItemInput[] }

/** What he gave: one option, a number, a short text, or "I don't know". */
export type NightBlockGiven = { choice: string } | { value: number } | { text: string } | { skipped: true };
/** correct / incorrect: graded by the Board against the key. recorded: a short answer the Tutor grades. skipped: "I don't know". */
export type NightBlockResult = 'correct' | 'incorrect' | 'recorded' | 'skipped';

export interface NightBlockItemView {
  id: string;
  ask: string;
  format: NightBlockFormat;
  options: NightBlockOption[] | null;
  notion: string;
  source: string;
  /** #467: the topic it checks, with its title from the tree; null on an old item. `topic` null: the tree had no such topic. */
  concept: { id: string; topic: string | null; title: string | null } | null;
  /**
   * #467: « Vient de » — its Board path and the title of what it names (the page and its step's heading); null on an old
   * item. For an observer, a private origin comes as `{ref: null, title: "Page privée"}`: no id, no title.
   */
  origin: { ref: string | null; title: string } | null;
  minutes: number;
  /** `given` is null for an observer: his answer text never leaves for a tester or a capture. */
  answer: { given: NightBlockGiven | null; result: NightBlockResult; at: string } | null;
  /** Null until this item is answered. */
  key: string | null;
  explanation: string | null;
}

export interface NightBlockView {
  id: string;
  /** The day whose material the block reviews (Europe/Paris). */
  day: string;
  revision: number;
  createdAt: string;
  expiresAt: string;
  state: 'open' | 'complete' | 'expired';
  minutes: number;
  total: number;
  answered: number;
  items: NightBlockItemView[];
}

export interface NightBlockRunView {
  day: string;
  scheduledAt: string;
  queuedAt: string | null;
  outcome: RoutineCalendarOutcome;
  /** A code when the run failed or produced nothing. */
  cause: string | null;
  eventId: string | null;
  blockId: string | null;
}

/**
 * GET /api/night-block/today. `notice`: one line when the Tutor run failed or produced nothing.
 * `earlier`: the run belongs to an earlier evening than today (Europe/Paris), so it is not "tonight".
 * `next`: tonight's scheduled run when it has not happened yet; null when the routine is off or tonight already ran.
 */
export interface NightBlockToday { block: NightBlockView | null; run: NightBlockRunView | null; notice: string | null; earlier: boolean; next: { scheduledAt: string } | null }

/** #467: GET /api/night-block/history, Learn › « Révisions du soir »: every block, newest night first (keys only for answered items). */
export interface NightBlockHistory { blocks: NightBlockView[] }

/** #467: one night answer as the #409 read model counts it: an attempt on its topic, kind « night ». */
export interface NightAttempt { blockId: string; itemId: string; day: string; concept: string; topic: string; result: NightBlockResult; at: string }

/** POST /api/night-block/:id/answer. */
export interface NightBlockAnswerInput { requestId: string; itemId: string; answer: NightBlockGiven }
export interface NightBlockAnswerReceipt {
  blockId: string;
  itemId: string;
  result: NightBlockResult;
  key: string;
  explanation: string | null;
  answeredAt: string;
  replayed: boolean;
  /** One evidence event for the Tutor when the last item is answered (or at expiry with the answered items). */
  evidence: { eventId: string } | null;
  block: NightBlockView;
}

/** One entry of the night-block event's `artifacts` list. */
export interface NightArtifact {
  id: string;
  title: string;
  kind: 'source' | 'explanation' | 'course';
  /** False only for a source page that still holds the ingest stub ("Waiting for the Tutor: no summary yet"). */
  hasTutorSummary: boolean;
  addedAt: string;
  origin: 'work' | 'external' | null;
  url: string;
}

/** A learning record the Board itself recorded from his own action on a Board page. */
export interface NightRecord { id: string; source: 'page-practice' | 'night-block'; at: string; summary: Record<string, unknown> }
export interface NightObservation { id: string; batchId: string; nature: string; text: string }

/** The payload of the `night-block` event in the Tutor's queue. */
export interface NightBlockEventPayload {
  day: string;
  cap: { items: number; minutes: number; firstWeek: boolean };
  artifacts: NightArtifact[];
  records: NightRecord[];
  observations: NightObservation[];
  /** Entries left out to keep the event under its size limit. */
  omitted: { artifacts: number; records: number; observations: number };
  /** Inputs the Board could not read tonight. */
  unavailable: string[];
  instruction: string;
}
