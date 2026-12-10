import { boardTimezone } from '../../shared/board-settings';
import { LENSES, matchesLibrary, type Lens, type LibraryFilters } from '../../shared/artifact-library';
import { readNext, type CatalogueEntry, type CatalogueSearchResult } from '../../shared/catalogue';
import type { CompanionPageRef } from '../../shared/companion';
import { listScope } from './pageContext';

/** Canonical requests, each once even when their page link occurs several times. */
export const openQuestions = (entry: Pick<CatalogueEntry, 'openCards'>) => [...new Map(entry.openCards.map(card => [card.id, card])).values()];

/** Reading and answering finish independently. An open request always reaches him, even on a reference page. */
export function needsOf(entry: CatalogueEntry) {
  if (openQuestions(entry).length) return entry.needs === 'decide' || entry.kind === 'decision' ? 'decide' : 'answer';
  if (entry.needs === 'read') return entry.read ? 'nothing' : 'read';
  if (entry.needs === 'answer' || entry.needs === 'decide') return entry.answered > 0 ? 'nothing' : entry.needs;
  return 'nothing';
}

/** Open requests, declared actions, new entries, updates, then the two quiet groups. */
export function needsGroup(entry: CatalogueEntry): number {
  if (openQuestions(entry).length) return 0;
  if (needsOf(entry) !== 'nothing') return 1;
  if (entry.needs === 'nothing' || entry.store === 'course' || entry.isLesson || entry.tier === 'quiet') return 5;
  if (entry.needs == null && entry.fresh === 'new') return 2;
  if (entry.needs == null && entry.fresh === 'updated') return 3;
  return entry.tier === 'fold' ? 4 : 5;
}

/** Coach order stays within a group. Missing ranks have a stable date and key fallback. */
export const needsFirst = (a: CatalogueEntry, b: CatalogueEntry) => needsGroup(a) - needsGroup(b)
  || (a.priority?.rank ?? Infinity) - (b.priority?.rank ?? Infinity)
  || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.key.localeCompare(b.key);

/** The small Today head uses the same order as Artifacts. It never includes reference material. */
export function readingHead(entries: CatalogueEntry[]): CatalogueEntry[] {
  return entries.filter(entry => !entry.private && entry.space !== 'private' && needsGroup(entry) < 4).sort(needsFirst).slice(0, 3);
}

/** A row opens at its unresolved question. The shared reader owns rendering and answering it. */
export function catalogueOpenUrl(entry: CatalogueEntry): string {
  const card = openQuestions(entry).sort((a, b) => a.askedAt.localeCompare(b.askedAt) || a.id.localeCompare(b.id))[0];
  if (!card) return entry.url;
  const url = new URL(entry.url, 'http://localhost');
  if (card.step) url.hash = card.step;
  else if (entry.store === 'page') url.hash = `q-${card.id}`;
  if (entry.store === 'artifact') url.searchParams.set('question', card.id);
  return url.pathname + url.search + url.hash;
}

/*
 * The Artifacts screen, as pure data, from the catalogue's entries ("One line",
 * Owner, 2 Nov 2026). A private (career) entry is never in any of it: not a
 * tile, not a row, not a result. The complete table includes courses, lessons,
 * status and replaced pages. Other views retain their own Hidden choice.
 */

export type ListSpace = Lens;
export const SPACES: readonly ListSpace[] = LENSES;
/**
 * The chips under the tiles: Latest first (every page by last update, like a mail inbox), the four spaces, then
 * Pull requests, a list across every space (Owner, 5 Nov 2026).
 */
export type ListShelf = 'all' | 'latest' | ListSpace | 'prs';
export const SHELVES: readonly ListShelf[] = ['all', ...LENSES];

const time = (entry: Pick<CatalogueEntry, 'at'>) => Date.parse(entry.at) || 0;
const newestFirst = (a: CatalogueEntry, b: CatalogueEntry) => time(b) - time(a) || a.line.localeCompare(b.line);
/** The reading order of a subject: pages a fact numbers come first, 1 first; then the rest, newest first. */
export const readingOrder = (a: CatalogueEntry, b: CatalogueEntry) =>
  (a.order === null ? (b.order === null ? 0 : 1) : b.order === null ? -1 : a.order - b.order) || newestFirst(a, b);

/** Status pages and replaced pages: behind the Hidden toggle. */
export const isHidden = (entry: Pick<CatalogueEntry, 'tier'>) => entry.tier === 'quiet';
/** A card truly waits for him on this page: a blocker or an open question. A past question gives no dot. */
export const waitsForHim = (entry: Pick<CatalogueEntry, 'openCards' | 'tier'>) => entry.openCards.length > 0 && !isHidden(entry);

/** Everything the screen may show: never private, never a lesson. */
export function shownEntries(entries: CatalogueEntry[]): CatalogueEntry[] {
  return entries.filter(entry => !entry.private && entry.space !== 'private' && !entry.isLesson);
}

export const visibleWith = (showHidden: boolean) => (entry: CatalogueEntry) => showHidden || !isHidden(entry);

/* ───────────── Home: the next tiles ───────────── */

export interface Tile { entry: CatalogueEntry; waits: boolean }

/**
 * What to read now, as 3 to `limit` big tiles: what waits for him first, then
 * new pages; when that makes fewer than 3, the latest pages fill in. Never private,
 * never hidden, never a course (Learn has those).
 */
export function homeTiles(entries: CatalogueEntry[], now: number, limit = 4): Tile[] {
  const shown = shownEntries(entries);
  const picked = readNext(shown, 'all', limit, now).map(row => row.entry);
  const seen = new Set(picked.map(entry => entry.key));
  const fill = shown.filter(entry => !seen.has(entry.key) && !isHidden(entry) && entry.store !== 'course' && entry.kind !== 'course').sort(newestFirst);
  const tiles = [...picked, ...fill.slice(0, Math.max(0, 3 - picked.length))];
  return tiles.map(entry => ({ entry, waits: waitsForHim(entry) }));
}

/* ───────────── A space: grouped by subject, by date ───────────── */

export interface SubjectRows { key: string; title: string; subjectId: string; rows: CatalogueEntry[] }

/** One space, grouped by subject; subjects by their newest page, pages newest first. */
export function spaceSubjects(entries: CatalogueEntry[], space: ListSpace, showHidden: boolean): SubjectRows[] {
  const groups = new Map<string, SubjectRows>();
  for (const entry of shownEntries(entries)) {
    if (!entry.lenses.includes(space) || !visibleWith(showHidden)(entry)) continue;
    const key = `${entry.space}|${entry.subject.id}`;
    const group = groups.get(key) ?? { key, title: entry.subject.title, subjectId: entry.subject.id, rows: [] };
    group.rows.push(entry);
    groups.set(key, group);
  }
  const list = [...groups.values()];
  for (const group of list) group.rows.sort(newestFirst);
  return list.sort((a, b) => time(b.rows[0]) - time(a.rows[0]) || b.rows.length - a.rows.length || a.title.localeCompare(b.title));
}

/** A space's rows in screen order, for the arrow keys. */
export const spaceRows = (entries: CatalogueEntry[], space: ListSpace, showHidden: boolean) => spaceSubjects(entries, space, showHidden).flatMap(group => group.rows);

/* ───────────── Pull requests: every page about a PR, newest first ───────────── */

/** Every page that links a pull request, from every space, newest first. Status and replaced pages only with Hidden on. */
export function prRows(entries: CatalogueEntry[], showHidden: boolean): CatalogueEntry[] {
  return shownEntries(entries).filter(entry => entry.pullRequests.length > 0 && visibleWith(showHidden)(entry)).sort(newestFirst);
}

/* ───────────── Latest: every page by its last update, newest first ───────────── */

/** Every page from every space, by its last update, newest first, like a mail inbox. Learn paths have no date and stay in Learn. */
export function latestRows(entries: CatalogueEntry[], showHidden: boolean): CatalogueEntry[] {
  return shownEntries(entries).filter(entry => entry.store !== 'course' && time(entry) > 0 && visibleWith(showHidden)(entry)).sort(newestFirst);
}

/* ───────────── The table: like a mail client (Owner, 5 Nov 2026) ───────────── */

/** "All" lists every space; a space lists its own pages. Both as one flat table, never grouped by subject. */
export function tableRows(entries: CatalogueEntry[], shelf: 'all' | 'latest' | ListSpace, showHidden: boolean, complete = false, filters: LibraryFilters = {}): CatalogueEntry[] {
  const rows = complete ? entries.filter(entry => !entry.private && entry.space !== 'private') : latestRows(entries, showHidden);
  return rows.filter(entry => matchesLibrary(entry, { ...filters, lens: shelf === 'latest' ? 'all' : shelf }));
}

export const SORT_KEYS = ['needs', 'title', 'from', 'group', 'updated', 'created', 'opens'] as const;
export type SortKey = typeof SORT_KEYS[number];
export interface TableSort { key: SortKey; dir: 'asc' | 'desc' }
export const DEFAULT_SORT: TableSort = { key: 'needs', dir: 'asc' };
/** A first click on a column sorts the way he most often wants it: dates and opens newest or most first, words A to Z. */
export const firstDir = (key: SortKey): TableSort['dir'] => (key === 'updated' || key === 'created' || key === 'opens' ? 'desc' : 'asc');

/** The rows sorted by one column; ties fall back to the last update, newest first. `nameOf` gives the agent's shown name. */
export function sortRows(rows: CatalogueEntry[], sort: TableSort, nameOf: (entry: CatalogueEntry) => string): CatalogueEntry[] {
  if (sort.key === 'needs') return [...rows].sort(needsFirst);
  const value = (entry: CatalogueEntry): string | number => {
    switch (sort.key) {
      case 'needs': return 0;
      case 'title': return entry.title.toLocaleLowerCase();
      case 'from': return nameOf(entry).toLocaleLowerCase();
      case 'group': return entry.space;
      case 'updated': return time(entry);
      case 'created': return Date.parse(entry.createdAt) || 0;
      case 'opens': return entry.opens;
    }
  };
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sign || newestFirst(a, b);
  });
}

/** The rows of one chip, in screen order, for the arrow keys. */
export const shelfRows = (entries: CatalogueEntry[], shelf: ListShelf, showHidden: boolean) =>
  shelf === 'all' || shelf === 'latest' ? latestRows(entries, showHidden) : shelf === 'prs' ? prRows(entries, showHidden) : spaceRows(entries, shelf, showHidden);

/* ───────────── Search ───────────── */

export interface ResultRow { entry: CatalogueEntry; snippet: string }

/**
 * The server's ranked results, as rows of this screen: never private, hidden
 * pages only with Hidden on, and inside a space when one is given.
 */
export function resultRows(results: CatalogueSearchResult[], byKey: ReadonlyMap<string, CatalogueEntry>, showHidden: boolean, space: ListSpace | null = null): ResultRow[] {
  return results.flatMap(result => {
    const entry = byKey.get(result.key);
    if (!entry || entry.private || entry.space === 'private' || entry.isLesson || !visibleWith(showHidden)(entry)) return [];
    if (space && !entry.lenses.includes(space)) return [];
    return [{ entry, snippet: result.snippet }];
  });
}

/** What the page answers, when that says more than its title. */
export function subLine(entry: Pick<CatalogueEntry, 'title' | 'line'>): string {
  const title = entry.title.trim(), line = entry.line.trim();
  if (!line || line === title) return '';
  const fold = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (fold(line).startsWith(fold(title))) {
    const rest = line.slice(title.length).replace(/^[\s,:;.\-—·?]+/, '');
    return rest.length < 12 ? '' : rest;
  }
  return line;
}

/* ───────────── The ticket's pages, and what the assistant reads ───────────── */

export interface TicketRows { thought: CatalogueEntry[]; main: CatalogueEntry[]; more: CatalogueEntry[] }

/** The pages of one ticket, from both stores: thought, main, then the rest behind a fold. Never private. */
export function ticketRows(entries: CatalogueEntry[], ref: string | null, linked: ReadonlySet<string> = new Set()): TicketRows {
  const rows = entries.filter(entry => !entry.private && entry.space !== 'private' && entry.store !== 'course'
    && ((ref !== null && (entry.ticket?.ref === ref || entry.subject.ticketRef === ref || entry.otherTicketRefs.includes(ref))) || (entry.store === 'artifact' && linked.has(entry.id)))).sort(newestFirst);
  return {
    thought: rows.filter(entry => entry.tier === 'thought'),
    main: rows.filter(entry => entry.tier === 'main').sort(readingOrder),
    more: rows.filter(entry => entry.tier === 'fold' || entry.tier === 'quiet'),
  };
}

/** What the assistant may read of the screen: the document rows in view, never a private id. */
export function shelfPageRef(entries: CatalogueEntry[], space: ListShelf | null, query: string, search: string, ordered?: CatalogueEntry[]): CompanionPageRef {
  // All is every space (Sol, PR 62). `ordered`: the table's rows, so the assistant sees them in the order he sorted.
  const rows = ordered ? ordered.filter(entry => entry.store === 'artifact' && !entry.private && entry.space !== 'private' && !entry.isLesson && !isHidden(entry))
    : shownEntries(entries).filter(entry => entry.store === 'artifact' && !isHidden(entry)
      && (!space || space === 'all' || space === 'latest' || (space === 'prs' ? entry.pullRequests.length > 0 : entry.lenses.includes(space)))).sort(newestFirst);
  return { kind: 'library', query, artifactId: null, revision: null, questionId: null, list: listScope(rows.map(entry => entry.id), rows.length, { search: search.trim(), tab: space }) };
}

/* ───────────── Days ───────────── */

const PARIS_DAY = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayKey = (at: number | Date) => PARIS_DAY().format(at);
