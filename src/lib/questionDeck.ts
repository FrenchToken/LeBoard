import type { InputRequest, PartAnswer, PartInput, QuestionPart } from '../../shared/attention';

/*
 * The question deck (#153): a card with several parts on a page shows one part at a time.
 * The active part is the top card; the next ones are stacked behind it. Next sends the
 * active card to the back. Pure rules here; the component lives in PageCardParts.
 */

type PartValue = Omit<PartInput, 'id'> | undefined;
type Draft = Record<string, PartValue>;

/** A part counts as answered with a choice, a written answer, or an explicit skip. */
export function partComplete(p: PartValue): boolean { return Boolean(p && (p.skip || p.choice || p.text?.trim())); }

export function deckAnswered(parts: QuestionPart[], draft: Draft): number { return parts.filter(part => partComplete(draft[part.id])).length; }

/** Send is one action for the whole deck: every part answered or skipped. */
export function deckReady(parts: QuestionPart[], draft: Draft): boolean { return parts.length > 0 && deckAnswered(parts, draft) === parts.length; }

/** Where the deck opens: the part he left it on, else the first unanswered part, else the first. */
export function deckStart(parts: QuestionPart[], draft: Draft, stored: string | null): number {
  const kept = stored ? parts.findIndex(part => part.id === stored) : -1;
  if (kept >= 0) return kept;
  const open = parts.findIndex(part => !partComplete(draft[part.id]));
  return open >= 0 ? open : 0;
}

/**
 * Where each part stands (#209). To answer: nothing chosen yet. Draft: chosen or written, not sent.
 * Skipped: left out on Send. Sent: the agent has it. A saved choice stays a Draft until Send.
 */
export type PartState = 'to-answer' | 'draft' | 'skipped' | 'sent';
export const PART_STATES: readonly PartState[] = ['to-answer', 'draft', 'skipped', 'sent'];

export function partState(value: PartValue, answer?: Pick<PartAnswer, 'skipped'> | null): PartState {
  if (answer) return answer.skipped ? 'skipped' : 'sent';
  if (value?.skip) return 'skipped';
  return value?.choice || value?.text?.trim() ? 'draft' : 'to-answer';
}

/** One state per part, in card order. An answered card reads its answer; an open one reads its draft. */
export function deckStates(parts: QuestionPart[], draft: Draft, answers?: PartAnswer[] | null): PartState[] {
  return parts.map(part => partState(draft[part.id], answers ? answers.find(answer => answer.id === part.id) ?? { skipped: true } : null));
}

/**
 * What Send sends from the deck: each Draft as written, every other part as a skip.
 * Send is ready with at least one Draft, or when he skipped every part on purpose.
 */
export function deckSendPlan(parts: QuestionPart[], draft: Draft): { drafts: number; skips: number; ready: boolean; parts: PartInput[] } {
  const states = deckStates(parts, draft);
  const drafts = states.filter(state => state === 'draft').length;
  const skipped = states.filter(state => state === 'skipped').length;
  return {
    drafts, skips: parts.length - drafts, ready: parts.length > 0 && (drafts > 0 || skipped === parts.length),
    parts: parts.map((part, index) => states[index] === 'draft' ? { id: part.id, ...draft[part.id] } : { id: part.id, skip: true }),
  };
}

/** ← / → or K / J: one place along the card order, round the deck, without answering. */
export function deckMove(count: number, active: number, delta: 1 | -1): number { return count ? (active + delta + count) % count : 0; }

/** Next: the active card goes to the back. The next unanswered part comes forward; with none left, the following part. */
export function deckNext(parts: QuestionPart[], draft: Draft, active: number): number {
  for (let step = 1; step < parts.length; step++) {
    const index = (active + step) % parts.length;
    if (!partComplete(draft[parts[index].id])) return index;
  }
  return deckMove(parts.length, active, 1);
}

/** The parts stacked behind the active one, nearest first; at most `depth` edges show. */
export function deckBehind(count: number, active: number, depth = 3): number[] {
  return Array.from({ length: Math.min(depth, Math.max(0, count - 1)) }, (_, i) => (active + i + 1) % count);
}

export type DeckKey = 'next' | 'previous' | 'advance' | null;

/**
 * What a key does in the deck. Typing in a field is never a command. Enter on an option
 * he has not chosen yet chooses it (the button's own click); elsewhere Enter is Next.
 */
export function deckKey(event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  target: { typing: boolean; option: 'checked' | 'unchecked' | null; button: boolean }): DeckKey {
  if (event.metaKey || event.ctrlKey || event.altKey || target.typing) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (key === 'ArrowRight' || key === 'j') return 'next';
  if (key === 'ArrowLeft' || key === 'k') return 'previous';
  if (key !== 'Enter' || event.shiftKey) return null;
  // A chosen option: Enter moves on (its click would clear the choice). Any other button keeps its own Enter.
  if (target.option) return target.option === 'checked' ? 'advance' : null;
  return target.button ? null : 'advance';
}

/** The active part is a per-viewer convenience: kept in this browser only, per card revision. */
const activeKey = (request: Pick<InputRequest, 'id' | 'revision'>) => `master-board:deck:${request.id}:${request.revision}`;
export function readDeckActive(request: Pick<InputRequest, 'id' | 'revision'>, storage: Pick<Storage, 'getItem'> | null = safeStorage()): string | null {
  try { return storage?.getItem(activeKey(request)) ?? null; } catch { return null; }
}
export function saveDeckActive(request: Pick<InputRequest, 'id' | 'revision'>, partId: string, storage: Pick<Storage, 'setItem'> | null = safeStorage()) {
  try { storage?.setItem(activeKey(request), partId); } catch { /* In-memory only. */ }
}
function safeStorage(): Storage | null { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } }

/**
 * The reader's scroll position that puts a page step in the middle of the free part of the
 * reader (above a bottom sheet, beside the deck). A step taller than that area starts at its top.
 * `frameTop` and `free` are viewport coordinates; `box.top` is in the page's document.
 */
export function centreScroll(box: { top: number; height: number }, frameTop: number, free: { top: number; bottom: number }, scrollTop: number, margin = 16): number {
  const room = free.bottom - free.top;
  const wanted = box.height + 2 * margin > room ? free.top + margin : free.top + (room - box.height) / 2;
  return Math.max(0, Math.round(scrollTop + frameTop + box.top - wanted));
}

/**
 * #398: where the reader scrolls when a part arrives. The region is centred as before (centreScroll). Then:
 * - the heading that introduces it (`intro`, page coordinates) shows too: when it would sit above the view, the view
 *   starts 16 px above the heading (the region stays whole when the heading and the region fit together; a region
 *   taller than the view starts under its heading);
 * - the view never starts in the middle of a text line (`lines`, page coordinates): it moves up to that line's top,
 *   or down past it when moving up would push the region's end out of a view it fits in.
 * `k` is the page's scale; `frameTop` and `free` are in viewport coordinates; the result is the reader's scrollTop.
 */
/** The room left above a target the Board scrolls to: the reader, the Inbox pane and (#398) the Home tab. */
export const ARRIVAL_GAP = 16;
export function arrivalScroll(box: { top: number; height: number; intro?: number | null; prev?: number | null; lines?: [number, number][] }, k: number, frameTop: number, free: { top: number; bottom: number }, scrollTop: number, margin = ARRIVAL_GAP): number {
  let to = centreScroll({ top: box.top * k, height: box.height * k }, frameTop, free, scrollTop, margin);
  const room = (free.bottom - free.top) / k;
  // The page coordinate at the top of the free view for a given scrollTop, and back.
  const viewTop = (scroll: number) => (free.top - frameTop + scroll - scrollTop) / k;
  const scrollFor = (pageY: number) => Math.max(0, Math.round(scrollTop + frameTop - free.top + pageY * k));
  const regionEnd = box.top + box.height;
  if (box.intro != null && viewTop(to) > box.intro - margin) {
    const start = box.intro - margin;
    // Together they fit: show the heading; else the region starts under its heading.
    to = regionEnd - start <= room || box.height + margin * 2 > room ? scrollFor(start) : to;
  }
  // #398 (sixth Sol pass): the clearance above the part belongs to the part. When the block before it ends within that
  // clearance (`prev`, the previous block's bottom), the view starts at that bottom: no slice of the previous section.
  const anchor = box.intro ?? box.top;
  if (box.prev != null && box.prev <= anchor && box.prev >= anchor - margin - 1 && viewTop(to) < box.prev - 0.5) to = scrollFor(box.prev);
  // #398 (third Sol pass): snap to the cut line's own top. A 4 px margin above it fell inside the line before when the
  // lines sit close together (a 15 px summary: its glyph boxes leave less than 4 px between them).
  for (let pass = 0; pass < 6; pass++) {
    const y = viewTop(to), cut = box.lines?.find(([t, b]) => t < y - 0.5 && b > y + 0.5);
    if (!cut) break;
    const up = cut[0], down = cut[1] + 1;
    to = scrollFor(regionEnd - up <= room || box.height + margin * 2 > room ? up : Math.min(down, box.intro != null ? box.intro - 4 : box.top - 4));
  }
  return Math.max(0, to);
}

/** What the answered card says at its top: who received the answer, and what the agent did. */
export type ReceiptState = 'not-read' | 'read' | 'applied' | 'not-needed' | 'needs-clarification';
export function receiptOf(answer: InputRequest['answer']): { state: ReceiptState; receivedAt: string | null; settledAt: string | null; note: string | null } | null {
  if (!answer) return null;
  if (!answer.collected) return { state: 'not-read', receivedAt: null, settledAt: null, note: null };
  const outcome = answer.outcome;
  return { state: outcome ? outcome.state : 'read', receivedAt: answer.collected.at, settledAt: outcome?.at ?? null, note: outcome?.note?.trim() || null };
}
