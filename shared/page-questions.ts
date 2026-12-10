import type { InputRequest } from './attention';
import { PAGE_LINK } from './question-stakes';

/*
 * A question about an agent's HTML page links that page (`…/artifacts/<id>`)
 * in its text. The Board then shows the question under the page and the page
 * above the question (Owner, 29/10: context, explanation, example, then the
 * question and the answer). A question can also link a document
 * (`…/bibliotheque/<id>`). The Artifacts list reads both.
 */
const CONTENT_LINK = /\/(artifacts|bibliotheque)\/([a-z0-9][a-z0-9-]{0,79})(?![a-z0-9-])(?:\?([^\s"'<>#)\]\\]*))?(?:#([A-Za-z][\w:-]{0,160}))?/g;

type Card = Pick<InputRequest, 'text' | 'context' | 'document'>;
// A practice card's recall chips (#350) point to pages he saw before: they are not the page the card opens.
const textOf = (request: Card) => [request.text, request.context ?? '', JSON.stringify(request.document ?? null, (key, value) => key === 'recalls' ? undefined : value)].join('\n');

/** A content reference never turns a page version into a document revision or a question id. */
export type ReaderReference =
  | { store: 'page'; id: string; version: number | null; step: string | null }
  | { store: 'artifact'; id: string; query: string; step: string | null };

export function pageVersion(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const version = Number(value);
  return Number.isSafeInteger(version) ? version : null;
}

/** Resolve old plain links, Markdown links and links in structured context without reading page content. */
export function linkedReaders(request: Card): ReaderReference[] {
  const readers = new Map<string, ReaderReference>();
  for (const match of textOf(request).matchAll(CONTENT_LINK)) {
    const [, path, id, search, anchor] = match;
    const params = new URLSearchParams((search ?? '').replaceAll('&amp;', '&'));
    const ref: ReaderReference = path === 'artifacts'
      ? { store: 'page', id, version: pageVersion(params.get('v')), step: anchor ?? null }
      : { store: 'artifact', id, query: params.toString() ? `?${params}` : '', step: anchor ?? null };
    const key = `${ref.store}:${ref.id}`;
    const previous = readers.get(key);
    // A title often links the page first. Fill its missing pin and step from the detailed link.
    if (!previous) readers.set(key, ref);
    else if (ref.store === 'page' && previous.store === 'page') readers.set(key, {
      ...previous, version: previous.version ?? ref.version, step: previous.step ?? ref.step,
    });
    else if (ref.store === 'artifact' && previous.store === 'artifact') {
      const query = new URLSearchParams(previous.query);
      for (const [key, value] of new URLSearchParams(ref.query)) if (!query.has(key)) query.set(key, value);
      readers.set(key, { ...previous, query: query.size ? `?${query}` : '', step: previous.step ?? ref.step });
    }
  }
  return [...readers.values()];
}

export function readerStep(request: Card, reference: ReaderReference): string | null {
  return reference.step ?? (linkedReaders(request).length === 1 ? request.document?.parts?.find(part => part.step)?.step ?? null : null);
}

export function linkedPageIds(request: Card): string[] {
  return [...new Set([...textOf(request).matchAll(PAGE_LINK)].map(match => match[1]))];
}

/** The step a question belongs to on one page (`…/artifacts/<id>#<step>`, Tutor rule 29/10), or null: then it shows under the page. */
export function linkedStep(request: Card, pageId: string): string | null {
  return linkedReaders(request).find(ref => ref.store === 'page' && ref.id === pageId)?.step ?? null;
}

export function linkedDocumentIds(request: Card): string[] {
  return linkedReaders(request).filter(ref => ref.store === 'artifact').map(ref => ref.id);
}

/** One line for a list: the document title, or the first line of the plain text. */
export function cardHeadline(request: Card): string {
  const title = typeof request.document?.title === 'string' ? request.document.title.trim() : '';
  if (title) return title;
  return (request.text.split('\n').map(line => line.trim()).find(Boolean) ?? '').replace(/^#+\s*/, '');
}
