import { PAGE_REASONS, shownPurpose, type PageKind, type PagePurpose, type PageReason, type PageSource } from '../shared/pages';

/*
 * What an agent may store in Artifacts (Owner, 02/11). A page is only:
 * an explanation he asked for, an explanation of a resource he gave, a
 * question that truly needs context, or the Tutor's course. A small question
 * stays a card. A status goes in the ticket (board_work) or a card.
 * The publish route runs these rules; the store itself stays permissive, so
 * imports and old pages keep working.
 */

const REASON_LINES = [
  'asked: Owner asked for this explanation.',
  'resource: it explains a video, paper or post he gave (origin external).',
  'question: it puts one question in context. Name the card, or link the page from a card in this run.',
  'course: the Tutor consolidates a topic (purpose consolidate).',
];
export const REASON_REQUIRED = `reason is required for a new page. Give one of:\n${REASON_LINES.join('\n')}`;
export const REASON_INVALID = `reason must be one of:\n${REASON_LINES.join('\n')}`;
export const STATUS_REFUSED = 'Status goes in the ticket (board_work) or a card, not in Artifacts. A project\'s Home page is not a status page: publish it with purpose explain, reason asked, origin work, then set it with board_project action home.';
/** #111: the Inbox shows only cards. A decision page with no card is never seen until the safety net shows it. */
export const DECIDE_WITHOUT_CARD = 'Owner will not see this. Post a card with board_ask_ticket that links this page. Without a card, the Inbox shows this page as « Ton go sur une page » after 5 minutes.';

export interface PolicyPage {
  id: string; title: string; purpose?: PagePurpose | null; kind?: PageKind | null; reason?: PageReason | null;
  topics?: string[]; tags?: string[]; ticket?: { ref: string } | null;
}
export interface PolicyInput {
  id?: string; title: string; purpose: string; origin: string; topics: string[];
  ticket?: { ref: string }; reason?: PageReason; card?: string; newTopic?: boolean;
  /** The id of the page this one replaces (#395): its draft on the same ticket is not a twin. */
  replaces?: string;
}
/** A refusal: a stable code, an HTTP status, and a message the agent can act on in one retry. */
export interface PolicyRefusal { code: string; status: 400 | 409; message: string }
export interface PolicyContext { source: PageSource; cardExists: (id: string) => boolean;
  /** True when a card already links this page (#111). Without it, every decision page without `card` is warned. */
  pageHasCard?: (pageId: string) => boolean }

const STOP = new Set(['the', 'and', 'for', 'with', 'how', 'what', 'why', 'when', 'where', 'who', 'which', 'are', 'does', 'its', 'this', 'that',
  'from', 'into', 'page', 'one', 'two', 'not', 'but', 'you', 'his', 'her', 'our', 'can', 'will', 'was', 'has', 'have']);

/** The words that carry a title's topic: three letters or more, no stop word, no number. */
export function titleWords(title: string): Set<string> {
  return new Set(title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/)
    .filter(word => word.length >= 3 && !STOP.has(word) && !/^\d+$/.test(word)));
}

/** Two pages are on the same topic when they share a Tutor topic, two title words, or every word of the shorter title. */
export function sameTopic(a: { title: string; topics: string[] }, b: { title: string; topics: string[] }): boolean {
  if (a.topics.some(topic => b.topics.includes(topic))) return true;
  const x = titleWords(a.title), y = titleWords(b.title);
  const shared = [...x].filter(word => y.has(word)).length;
  const shorter = Math.min(x.size, y.size);
  return shared >= 2 || (shorter > 0 && shared === shorter);
}

const sameTicket = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Check one agent publish. `existing` is the page this publish updates, or undefined for a new page.
 * Returns warnings, or a refusal. Updating an old page without a reason keeps working.
 */
export function publishPolicy(input: PolicyInput, existing: PolicyPage | undefined, pages: PolicyPage[], context: PolicyContext):
  { refusal: PolicyRefusal } | { warnings: string[] } {
  const refuse = (code: string, message: string, status: 400 | 409 = 400) => ({ refusal: { code, status, message } });
  // Status: only an old status page may get a new version.
  if (input.purpose === 'status' && (!existing || shownPurpose(existing) !== 'status')) return refuse('PAGE_STATUS_REFUSED', STATUS_REFUSED);
  const reason = input.reason ?? existing?.reason ?? undefined;
  if (!existing && !reason) return refuse('PAGE_REASON_REQUIRED', REASON_REQUIRED);
  if (input.reason && !PAGE_REASONS.includes(input.reason)) return refuse('PAGE_REASON_REQUIRED', REASON_INVALID);
  if (existing?.reason && input.reason && input.reason !== existing.reason)
    return refuse('PAGE_REASON_CHANGED', `${existing.id} was published with reason ${existing.reason}. Keep that reason, or publish another page.`, 409);
  if (reason === 'resource' && input.origin !== 'external') return refuse('PAGE_REASON_MISMATCH', 'reason resource explains a resource he gave: set origin external.');
  if (reason === 'course' && input.purpose !== 'consolidate') return refuse('PAGE_REASON_MISMATCH', 'reason course is the Tutor\'s consolidation: set purpose consolidate.');
  const warnings: string[] = [];
  if (reason === 'question') {
    if (input.card !== undefined && !context.cardExists(input.card))
      return refuse('PAGE_QUESTION_CARD', `The card ${input.card} does not exist. Give the questionId of an existing card, or omit card and link the page from a card in this run.`);
    const inRun = Boolean(context.source.sessionId) && context.source.provider !== 'cli' && context.source.provider !== 'import';
    if (input.card === undefined && !inRun)
      return refuse('PAGE_QUESTION_CARD', 'reason question needs a card. Give card (the questionId), or publish from the agent run that posts the card.');
    if (input.card === undefined) warnings.push('Link this page from a card in this run: pass its url as the card page, or put it in the card context.');
  }
  // A decision page is seen only through a card (#111). A warning, not a refusal: the card often follows the page.
  const pageId = existing?.id ?? input.id;
  if (input.purpose === 'decide' && input.card === undefined && !(pageId && context.pageHasCard?.(pageId))) warnings.push(DECIDE_WITHOUT_CARD);
  // One topic, one page: a new page on a ticket that already has a page on the same topic is refused.
  // The page it replaces (its own draft) is not a twin (#395); every other twin still refuses.
  if (!existing && input.ticket && !input.newTopic) {
    const twin = pages.find(page => page.id !== input.replaces && shownPurpose(page) !== 'status' && page.ticket && sameTicket(page.ticket.ref, input.ticket!.ref)
      && sameTopic({ title: input.title, topics: input.topics }, { title: page.title, topics: page.topics ?? page.tags ?? [] }));
    if (twin) return refuse('PAGE_SAME_TOPIC', `Update ${twin.id} instead (one topic, one page). Pass newTopic: true only when this page is about another topic.`, 409);
  }
  return { warnings };
}
