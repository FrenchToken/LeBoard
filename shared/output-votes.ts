import { OUTPUT_KINDS } from './page-notes';

/*
 * #605: Owner rates any output with 👍 or 👎 and one word (≤ 40 chars).
 * Only (kind, id, version, vote, word, at) is stored; snapshots are resolved
 * on read from the existing immutable versioned stores.
 */

export const VOTE_WORD_MAX = 4000;
/** Maximum characters rendered directly on the closed thumb button chip; full note opens on click/hover. */
export const VOTE_CHIP_PREVIEW_MAX = 48;
export const VOTE_VALUES = ['up', 'down'] as const;
export type VoteValue = typeof VOTE_VALUES[number];

/** Every output kind that can be rated and read via `board_examples`. */
export const VOTE_KINDS = [...OUTPUT_KINDS, 'card', 'morning-brief', 'work-brief'] as const;
export type VoteKind = typeof VOTE_KINDS[number];

export const isVoteKind = (value: unknown): value is VoteKind =>
  typeof value === 'string' && (VOTE_KINDS as readonly string[]).includes(value);

export interface OutputVote {
  kind: VoteKind;
  id: string;
  version: string;
  vote: VoteValue;
  word: string;
  at: string;
}

/** Observer-safe counts: never includes his word or per-output choice. */
export interface OutputVoteCounts {
  up: number;
  down: number;
}

export interface OutputVoteResponse {
  observer: boolean;
  /** Present for the owner when querying a specific (kind, id, version). */
  vote: OutputVote | null;
  counts: OutputVoteCounts;
  /** Present for the owner when listing votes (by kind or all). */
  items?: OutputVote[];
}

export interface OutputExample {
  kind: VoteKind;
  id: string;
  version: string;
  vote: VoteValue;
  word: string;
  at: string;
  title: string | null;
  /** Text of the output at the exact version he rated, resolved from its versioned store. */
  snapshot: string | null;
}

export interface OutputExamplesResult {
  kind: VoteKind;
  counts: OutputVoteCounts;
  examples: OutputExample[];
}
