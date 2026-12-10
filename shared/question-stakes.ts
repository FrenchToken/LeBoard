/*
 * Every card says first what it is (Owner, 01/11): a blocker (work cannot
 * continue without you) or participation (work continues; this is for you to
 * design or learn). The Inbox shows the stakes as the card's first line.
 *
 * A page is optional (Owner, 02/11). A small question carries its context in
 * the card (context, example, preview). Link an Artifacts page only when the
 * question truly needs drawn context: a real system trace, several steps.
 * The server refuses only a link to a page that does not exist.
 */
export type Stakes = 'blocker' | 'participation';

export const PAGE_LINK = /\/artifacts\/([a-z0-9][a-z0-9-]{0,79})(?![a-z0-9-])(?:\?[^\s"'<>#)\]\\]*)?(?:#([A-Za-z][\w:-]{0,160}))?/g;

export function linkedPages(text: string): string[] {
  return [...new Set([...text.matchAll(PAGE_LINK)].map(match => match[1]))];
}

interface Card { document?: { purpose?: string; action?: string; kind?: string; blocks?: boolean; ticket?: { stakes?: string; mode?: string } } | null; question?: string; text?: string; context?: string | null }

/**
 * A ticket card names its stakes. A decision document is a blocker and a
 * practice document is participation. A plain question is participation only
 * when it links a page; otherwise it is a blocker.
 */
export function stakesOf(card: Card): Stakes {
  const doc = card.document;
  if (doc?.ticket?.stakes === 'blocker' || doc?.ticket?.stakes === 'participation') return doc.ticket.stakes;
  if (doc) return doc.purpose === 'practice' ? 'participation' : 'blocker';
  return linkedPages(`${card.question ?? card.text ?? ''}\n${card.context ?? ''}`).length ? 'participation' : 'blocker';
}

/**
 * The first line of a card. A card that names its stakes always shows them.
 * An old practice card with no stakes and no page shows no line, never a wrong one.
 */
export function shownStakes(card: Card): Stakes | null {
  const stakes = stakesOf(card);
  if (factWithoutBlock(card)) return null;
  if (card.document?.ticket?.stakes) return stakes;
  return stakes === 'participation' && !linkedPages(JSON.stringify(card)).length ? null : stakes;
}

/**
 * The reason a card is refused, or null. `pageExists` checks the Artifacts store.
 * A participation card without a page is accepted: its context is in the card.
 * A card that links only pages that do not exist is refused.
 */
export function stakesProblem(card: Card, pageExists: (id: string) => boolean): string | null {
  if (card.document?.action) return null;
  if (stakesOf(card) !== 'participation') return null;
  const pages = linkedPages(JSON.stringify(card));
  if (!pages.length) return null;
  const missing = pages.filter(id => !pageExists(id));
  if (missing.length === pages.length) return `QUESTION_CONTEXT: the linked page ${missing.map(id => `/artifacts/${id}`).join(', ')} does not exist. Publish it with board_publish_artifact first, then link its id.`;
  return null;
}

/** #492: a fact question names « Blocks the work » only when its agent says it blocks (ticket stakes or `blocks`). */
export const factWithoutBlock = (card: Card): boolean => card.document?.kind === 'fact' && !card.document.blocks && card.document.ticket?.stakes !== 'blocker';
