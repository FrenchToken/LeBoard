import type { InputRequest } from './attention';
import { linkedReaders, type ReaderReference } from './page-questions';

/*
 * #367 follow-up (17 Nov): three Tutor cards showed a large right pane with only « Page unavailable ». Their context
 * text listed Library entries as full URLs (`http://127.0.0.1:47831/artifacts/savoir-kv-cache`). That URL opens: the
 * Artifacts route resolves a Library entry too. But the Board took the first link of the card's text as the card's
 * Board page, and the page store has no page of that id (PAGE_NOT_FOUND), so the pane failed.
 *
 * The rule: a card's page is a reference the card makes on purpose, and it must resolve.
 * - On purpose: `ticket.page`, a link in `comesFrom`, `standsNow` or `why`, the text of a plain question, or the context of
 *   a card built on a page (parts with steps, or `subject` ui or system: the Board requires them to link one).
 * - Any other link in the context is a reference, shown in the text. It is the card's page only when it loads in its
 *   own store: a Board page for `/artifacts/`, a Library document for `/bibliotheque/` (#111, owner 29/10: a question
 *   about an agent's page links that page in its text). A Library entry linked as `/artifacts/<id>`, or a missing page,
 *   is never the card's page.
 * - A page made on purpose that fails to load falls back to the card's own context, with one quiet « Linked page
 *   unavailable · Open » line.
 */
type Card = Pick<InputRequest, 'text' | 'context' | 'document'>;
export type PageCheck = 'loading' | 'found' | 'missing';
export interface PageLinks { stated: ReaderReference | null; mentioned: ReaderReference | null }
export interface CardPage { page: ReaderReference | null; checking: boolean; dead: ReaderReference | null }

const first = (text: string) => linkedReaders({ text, context: null, document: null })[0] ?? null;

/** The card's stated page, else the first link its context mentions. */
export function pageLinks(request: Card): PageLinks {
  const doc = request.document;
  if (!doc) return { stated: first([request.text, request.context ?? ''].join('\n')), mentioned: null };
  const builtOnPage = doc.subject === 'ui' || doc.subject === 'system' || !!doc.parts?.some(part => part.step);
  const context = (doc.context ?? []).flatMap(block => block.type === 'text' ? [block.md] : []).join('\n');
  const stated = first([doc.ticket?.page ?? '', doc.comesFrom ?? '', doc.standsNow ?? '', doc.why ?? '', builtOnPage ? context : ''].join('\n'));
  return { stated, mentioned: stated || builtOnPage ? null : first(context) };
}

/** The reference to load first: the stated page, else the mentioned one. */
export const pageToCheck = (links: PageLinks) => links.stated ?? links.mentioned;

/**
 * What the pane shows for the checked reference. While a stated page loads, the pane keeps its page shape; a mentioned
 * link is not the card's page until it has loaded, so a Tutor's reference never flashes « Loading page… ».
 */
export function cardPage(links: PageLinks, check: PageCheck, library: PageCheck = 'missing'): CardPage {
  const target = pageToCheck(links);
  if (!target) return { page: null, checking: false, dead: null };
  if (check === 'found') return { page: target, checking: false, dead: null };
  if (check === 'loading') return { page: links.stated ? target : null, checking: true, dead: null };
  // A stated `/artifacts/<id>` that is no Board page may be a Library entry (the Artifacts route opens both): the pane
  // shows it in the Library reader. Until that check ends, the pane shows the card's own context.
  if (links.stated?.store === 'page') {
    if (library === 'found') return { page: { store: 'artifact', id: target.id, query: '', step: target.step }, checking: false, dead: null };
    if (library === 'loading') return { page: null, checking: true, dead: null };
  }
  // A stated page that fails is named, quietly. A mentioned link stays a link in the text.
  return { page: null, checking: false, dead: links.stated ? target : null };
}

/** The Library entry to look for: a stated `/artifacts/<id>` that the page store does not have. */
export const libraryToCheck = (links: PageLinks, check: PageCheck) => links.stated?.store === 'page' && check === 'missing' ? links.stated.id : null;
