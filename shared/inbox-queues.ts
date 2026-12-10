import { requestMatrix, type InputRequest } from './attention';
import { factWithoutBlock, stakesOf } from './question-stakes';

/*
 * Lot 3 (docs/specs/2026-11-24-refonte-5-chantiers.md, Chantier 3): the Inbox holds two queues.
 *
 * Blocking (the agent stops and waits):
 *   1. the decision depends on his taste, priorities or goal;
 *   2. the action is irreversible, external or commits someone else, even when the best choice is known.
 * Not blocking (the agent goes on):
 *   3. important, but the best choice is known and reversible: no blocking card at all;
 *   4. an async review or a learning moment: the « Decide & Learn » queue.
 *
 * A card posted with `document.blocking` says it itself. An older card keeps its fields as they are: this module
 * only reads them, it never writes them back and never asks the question again.
 */

export type InboxQueue = 'blocking' | 'async';
export const INBOX_QUEUES: readonly InboxQueue[] = ['blocking', 'async'];

export interface ProjectedCardState {
  queue: InboxQueue;
  blocking: boolean;
  learning: boolean;
  practice: boolean;
  /** True when projected read-only from legacy 8-field metadata (never re-asked). */
  legacyProjected: boolean;
  /** Short human reason (FR/EN key) for why it sits in this queue. */
  reason: 'waiting-agent' | 'irreversible' | 'taste-priority' | 'learning-decision' | 'async-review' | 'practice';
}

type Projectable = Pick<InputRequest, 'document' | 'kind' | 'text' | 'context' | 'importance' | 'learning' | 'priority' | 'waitingClient'>;

/** A Tutor practice card: the new `kind` or the legacy `purpose`. */
export function isPracticeCard(req: Pick<InputRequest, 'document'>): boolean {
  return req.document?.kind === 'practice' || req.document?.purpose === 'practice';
}

/**
 * Learning, read only. A boolean `document.learning` (new cards) wins; otherwise the legacy matrix value as the Inbox
 * always read it: the Coach's override, then the request, then the document, then the stakes default.
 */
function learningOf(req: Projectable): boolean {
  const own = (req.document as { learning?: unknown } | null | undefined)?.learning;
  if (typeof own === 'boolean') return own;
  return requestMatrix(req).learning === 'high';
}

/**
 * Legacy blocking, read only, in the order the old card itself showed its first line (src/components/InboxCard.tsx):
 * - `kind: 'permission'` (a tool approval): an action waits for his go;
 * - `document.blocks: true` (#492) or `document.ticket.stakes: 'blocker'`: the agent said it blocks;
 * - `document.ticket.stakes: 'participation'`: the agent said work goes on;
 * - `document.kind: 'fact'` without `blocks`: a fact never blocks by default (#492);
 * - `waitingClient.connected`: the asking tool call is open and waits;
 * - otherwise `stakesOf` (a decision document or a plain question without a page is a blocker).
 */
function legacyBlocking(req: Projectable): { blocking: boolean; reason?: ProjectedCardState['reason'] } {
  const doc = req.document;
  if (req.kind === 'permission') return { blocking: true, reason: 'irreversible' };
  if (doc?.blocks === true || doc?.ticket?.stakes === 'blocker') return { blocking: true, reason: req.waitingClient?.connected ? 'waiting-agent' : 'taste-priority' };
  if (doc?.ticket?.stakes === 'participation') return { blocking: false };
  if (factWithoutBlock(req)) return { blocking: false };
  if (req.waitingClient?.connected === true) return { blocking: true, reason: 'waiting-agent' };
  return stakesOf(req) === 'blocker' ? { blocking: true, reason: 'taste-priority' } : { blocking: false };
}

/** Pure and read only: it never changes `req` and never asks anything again. */
export function projectInboxQueue(req: Projectable): ProjectedCardState {
  if (isPracticeCard(req)) return { queue: 'async', blocking: false, learning: true, practice: true, legacyProjected: false, reason: 'practice' };
  const learning = learningOf(req);
  const explicit = req.document?.blocking;
  let blocking: boolean, reason: ProjectedCardState['reason'] | undefined;
  if (typeof explicit === 'boolean') {
    blocking = explicit;
    reason = !blocking ? undefined : req.kind === 'permission' ? 'irreversible' : req.waitingClient?.connected ? 'waiting-agent' : 'taste-priority';
  } else ({ blocking, reason } = legacyBlocking(req));
  return {
    queue: blocking ? 'blocking' : 'async', blocking, learning, practice: false,
    legacyProjected: typeof explicit !== 'boolean',
    reason: reason ?? (learning ? 'learning-decision' : 'async-review'),
  };
}

/** Splits cards into the two queues. Each queue keeps the order it was given (the Inbox's priority order). */
export function partitionInboxQueues<T extends Projectable>(requests: T[]): { blocking: T[]; async: T[] } {
  const out: { blocking: T[]; async: T[] } = { blocking: [], async: [] };
  for (const request of requests) out[projectInboxQueue(request).queue].push(request);
  return out;
}

/** The focus chip in the URL. `blocks`, `decisions` and `learning` are the older chips, kept so bookmarks still open. */
export const INBOX_FOCUS_VALUES = ['blocking', 'async', 'blocks', 'decisions', 'learning'] as const;
export type InboxFocusValue = typeof INBOX_FOCUS_VALUES[number];

/** Reads `?focus=`; anything unknown is « all ». Never throws. */
export function readInboxFocus(raw: string | null | undefined): 'all' | InboxFocusValue {
  return (INBOX_FOCUS_VALUES as readonly string[]).includes(raw ?? '') ? raw as InboxFocusValue : 'all';
}

/** The queue a focus value shows: older chips map onto the two queues; « all » shows both. */
export function focusQueue(focus: 'all' | InboxFocusValue): InboxQueue | null {
  if (focus === 'all') return null;
  return focus === 'blocking' || focus === 'blocks' ? 'blocking' : 'async';
}
