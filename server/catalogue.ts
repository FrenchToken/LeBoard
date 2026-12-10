import { extractDocumentRefs, normalizeFolderPath, type LibraryMapEdge, type LibraryMapNode, type LibraryMapPayload } from '../shared/library-fs';
import { normalizeWorkspaceIcon } from '../shared/workspace-templates';
import { projectForLink } from '../shared/project-settings';
import { matrixValues } from '../shared/attention-matrix';
import type { ArtifactSummary } from '../shared/artifacts';
import type { CatalogueOpens, OpenCount } from './catalogue-opens';
import type { RatingSummary } from '../shared/page-record';
import type { Ticket } from '../shared/contracts';
import type { InputRequest } from '../shared/attention';
import { tabOf } from '../shared/attention';
import { cardHeadline, linkedDocumentIds, linkedPageIds, linkedStep } from '../shared/page-questions';
import { shownStakes } from '../shared/question-stakes';
import { pageCreator, type PageSummary } from '../shared/pages';
import {
  FILED_WHY, catalogueKey, isLessonDocument, isSynthesisDocument, isTicketRef, normalTicketRef, plainTicketTitle, shelfOf, facetsOf,
  type CatalogueEntry, type CatalogueFact, type FactField, type CatalogueInput, type CataloguePath, type CataloguePriority, type CatalogueSearchSnapshot, type CatalogueSnapshot, type CatalogueTicket, type OpenCard, type PageFiled,
} from '../shared/catalogue';
import type { CatalogueFacts } from './catalogue-facts';
import { matchesLibrary, type LibraryFilters, type LibraryLead } from '../shared/artifact-library';
import { queryTerms } from '../shared/catalogue-text';
import { TextCounts, pageBodyText, pageHasVideo, rankEntries, type RankInput } from './catalogue-search';
import type { LibraryAction, LibraryActionResult } from '../shared/library-actions';
import type { LocalProjectRef } from '../shared/work-projects';

/*
 * The Artifacts catalogue: every entry of both stores and every Learn path, each
 * with its shelf. It reads metadata only, so `GET /api/catalogue` stays fast;
 * page bodies are read by the search index, in the background, one at a time.
 */

const enc = encodeURIComponent;
const NAMES_MS = 60_000;

export const ANSWERS_WARNING = 'Give answers: the question this page answers, in under 15 words. It becomes the row.';

export interface CatalogueSources {
  leads?(): Promise<Map<string, LibraryLead>>;
  pages(): PageSummary[];
  artifacts(): ArtifactSummary[];
  paths(): CataloguePath[];
  requests(): InputRequest[];
  tickets(): Promise<Ticket[]>;
  /** Author names by board id (`provider:nativeId`), for search. */
  names(): Promise<Map<string, string>>;
  pageHtml(id: string, version: number): string;
  documentText(id: string, revision: string): { fields: { field: string; text: string }[]; hasVideo: boolean; html: string | null };
  /** The address agents are given: `http://127.0.0.1:<port>` + path. */
  origin(): string;
}

/* ───────────── Entries ───────────── */

interface TicketIndex { byRef: Map<string, Ticket>; byId: Map<string, Ticket> }
/** What an entry's author said about a ticket the Board may not hold. */
interface Declared { title: string; url: string | null }

function ticketIndex(tickets: Ticket[]): TicketIndex {
  const byRef = new Map<string, Ticket>(), byId = new Map<string, Ticket>();
  for (const ticket of tickets) {
    byId.set(ticket.id, ticket);
    for (const alias of ticket.aliases ?? []) byId.set(alias, ticket);
    if (ticket.repository && ticket.number !== null) byRef.set(normalTicketRef(`${ticket.repository}#${ticket.number}`), ticket);
  }
  return { byRef, byId };
}

function ticketView(ref: string, declared: Declared | undefined, tickets: TicketIndex): CatalogueTicket {
  const ticket = tickets.byRef.get(ref);
  return { ref, title: plainTicketTitle(ticket?.title ?? declared?.title ?? ''), ticketId: ticket?.id ?? null, url: ticket?.url ?? declared?.url ?? null };
}

/** A document's ticket links, normal, each once, with the label its author gave. */
function documentTickets(artifact: ArtifactSummary, tickets: TicketIndex): { refs: string[]; declared: Record<string, Declared> } {
  const refs: string[] = [], declared: Record<string, Declared> = {};
  for (const link of artifact.links) {
    if (link.kind !== 'ticket') continue;
    const known = tickets.byId.get(link.id);
    const ref = known?.repository && known.number !== null ? normalTicketRef(`${known.repository}#${known.number}`)
      : [link.id, link.url ?? ''].map(normalTicketRef).find(isTicketRef);
    if (!ref) continue;
    if (!refs.includes(ref)) refs.push(ref);
    const owned = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(link.id);
    declared[ref] ??= { title: link.label, url: link.url ?? (owned ? `https://github.com/${owned[1]}/${owned[2]}/issues/${owned[3]}` : null) };
  }
  return { refs, declared };
}

/** A document's pull-request links, normal, each once, in its order. A link GitHub can not place keeps no address. */
export function documentPullRequests(artifact: Pick<ArtifactSummary, 'links'>): CatalogueTicket[] {
  const seen = new Map<string, CatalogueTicket>();
  for (const link of artifact.links) {
    if (link.kind !== 'pull-request') continue;
    const ref = [link.id, link.url ?? ''].map(normalTicketRef).find(isTicketRef);
    if (!ref || seen.has(ref)) continue;
    const owned = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(link.id.trim());
    const url = link.url && /^https:\/\/github\.com\//.test(link.url) ? link.url : owned ? `https://github.com/${owned[1]}/${owned[2]}/pull/${owned[3]}` : null;
    // "atlas_app#1122 (one summary call)" and "PR #977 — tool result once" read "one summary call" and "tool result once".
    const title = plainTicketTitle(link.label.replace(/^\s*PR\s+(?=#)/i, '')).replace(/^\((.*)\)$/, '$1').trim();
    seen.set(ref, { ref, title, ticketId: null, url });
  }
  return [...seen.values()];
}

/** Many documents name no project but link one. The Harness 2.0 project is about the harness. */
function documentProject(artifact: ArtifactSummary): { project: string | null; topics: string[] } {
  const topics = [...artifact.conceptIds];
  if (artifact.project) return { project: artifact.project, topics };
  for (const link of artifact.links) {
    if (link.kind !== 'project') continue;
    const configured = projectForLink(link.id);
    if (configured) return { project: configured.project, topics: [...topics, ...configured.topics] };
  }
  return { project: null, topics };
}

function openCards(requests: InputRequest[]) {
  const pages = new Map<string, OpenCard[]>(), documents = new Map<string, OpenCard[]>();
  const answered = new Map<string, number>();
  const count = (key: string) => answered.set(key, (answered.get(key) ?? 0) + 1);
  // A decision an agent only reported in its text blocks nothing the Board can see.
  const card = (request: InputRequest, step: string | null): OpenCard => ({ id: request.id, stakes: request.origin === 'reported' ? null : shownStakes(request as never), title: cardHeadline(request), step, askedAt: request.askedAt });
  const canonical = new Map<string, InputRequest>();
  for (const request of requests) {
    const held = canonical.get(request.id);
    if (!held || request.revision >= held.revision) canonical.set(request.id, request);
  }
  for (const request of canonical.values()) {
    const tab = tabOf(request);
    if (tab === 'answered') {
      for (const id of linkedPageIds(request)) count(catalogueKey('page', id));
      for (const id of linkedDocumentIds(request)) count(catalogueKey('artifact', id));
    }
    if (tab !== 'owe') continue;
    for (const id of linkedPageIds(request)) pages.set(id, [...(pages.get(id) ?? []), card(request, linkedStep(request, id))]);
    for (const id of linkedDocumentIds(request)) documents.set(id, [...(documents.get(id) ?? []), card(request, null)]);
  }
  return { pages, documents, answered };
}

/** Where a row goes: a page, a document and a consolidated concept page open in place; a lesson and a path keep their Learn address. */
function documentUrl(artifact: ArtifactSummary): string {
  if (isLessonDocument(artifact)) {
    const course = artifact.courseIds?.[0] ?? artifact.courseId;
    return course ? `/apprendre/sources/${enc(course)}/${enc(artifact.id)}` : `/bibliotheque/${enc(artifact.id)}`;
  }
  return `/bibliotheque/${enc(artifact.id)}?read=1`;
}

/** He read this document before its latest revision was registered. */
const updatedSince = (artifact: Pick<ArtifactSummary, 'readAt' | 'registeredAt'>) =>
  artifact.readAt !== null && Date.parse(artifact.readAt) < Date.parse(artifact.registeredAt);

export interface EntrySources { localProjects?: Map<string, LocalProjectRef[]>; leads?: Map<string, LibraryLead>; pages: PageSummary[]; artifacts: ArtifactSummary[]; paths: CataloguePath[]; requests: InputRequest[]; tickets: Ticket[]; facts: Map<string, CatalogueFact>; hasVideo?: (key: string) => boolean; opens?: Map<string, OpenCount>; ratings?: Map<string, RatingSummary>; priorities?: Map<string, CataloguePriority> }

export function buildEntries(sources: EntrySources): CatalogueEntry[] {
  const tickets = ticketIndex(sources.tickets), cards = openCards(sources.requests);
  const hasVideo = sources.hasVideo ?? (() => false);
  const titleOf = (ref: string, declared?: Declared) => tickets.byRef.get(ref)?.title ?? declared?.title ?? '';
  const labelsOf = (refs: string[]) => Object.fromEntries(refs.map(ref => [ref, tickets.byRef.get(ref)?.labels ?? []]));
  const finish = (input: Omit<CatalogueInput, 'key' | 'ticketTitles' | 'ticketLabels'>, declared: Record<string, Declared>, rest: Pick<CatalogueEntry, 'url' | 'creator' | 'opensInLearn'> & Partial<Pick<CatalogueEntry, 'pullRequests' | 'fresh' | 'createdAt' | 'publicationReason' | 'initiative' | 'native'>>): CatalogueEntry => {
    const key = catalogueKey(input.store, input.id), fact = sources.facts.get(key) ?? null;
    const factRef = fact?.ticketRef ? normalTicketRef(fact.ticketRef) : null;
    const refs = [...new Set([...(factRef ? [factRef] : []), ...input.ticketRefs])];
    const complete = { ...input, key, ticketRefs: refs, ticketTitles: Object.fromEntries(refs.map(ref => [ref, titleOf(ref, declared[ref])])), ticketLabels: labelsOf(refs) };
    const shelf = shelfOf(complete, fact), facets = facetsOf(complete, fact);
    const subjectRef = shelf.subject.ticketRef;
    // A subject named by hand is a shorter name for its ticket than the ticket's own title.
    const named = (view: CatalogueTicket) => (view.ref === subjectRef && fact?.subjectTitle ? { ...view, title: fact.subjectTitle } : view);
    return {
      ...shelf, ...facets, key, store: input.store, id: input.id, title: fact?.customTitle?.trim() || input.title, summary: input.summary, at: input.at, read: input.read, hasVideo: hasVideo(key),
      needs: fact?.needs ?? null, folderPath: fact?.folderPath ?? null, parentKey: fact?.parentKey ?? null, icon: fact?.icon ?? null, sortOrder: fact?.sortOrder ?? null, priority: shelf.space === 'private' ? null : sources.priorities?.get(key) ?? null,
      ...matrixValues({...input,...(shelf.space === 'private'?{}:sources.priorities?.get(key))}),
      ticket: refs[0] ? named(ticketView(refs[0], declared[refs[0]], tickets)) : null,
      subjectTicket: subjectRef ? named(ticketView(subjectRef, declared[subjectRef], tickets)) : null,
      otherTicketRefs: refs.slice(1), openCards: input.openCards, replacedBy: fact?.replacedBy ?? null, order: fact?.order ?? null, answered: cards.answered.get(key) ?? 0,
      isLesson: input.isLesson, pullRequests: [], fresh: input.read ? null : 'new', createdAt: input.at,
      opens: sources.opens?.get(key)?.count ?? 0, lastOpenedAt: sources.opens?.get(key)?.lastAt ?? null,
      // A private entry's rating stays on its page: a list never carries it.
      rating: shelf.space === 'private' ? null : sources.ratings?.get(key) ?? null, ...rest,
      archivedAt: fact?.archivedAt ?? null, kept: fact?.kept === true,
      initiative: fact?.initiative ?? rest.initiative ?? null,
      lead: facets.private ? null : fact?.lead ?? (rest.creator ? sources.leads?.get(rest.creator.sessionId) ?? rest.creator : null),
      localProjects: sources.localProjects?.get(key) ?? [],
    };
  };
  const pages = sources.pages.map(page => {
    const ref = page.ticket ? normalTicketRef(page.ticket.ref) : null;
    const owned = page.ticket ? /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(page.ticket.ref) : null;
    return finish({
      ...matrixValues(page), store: 'page', id: page.id, title: page.title, summary: page.summary ?? '', project: page.project, purpose: page.purpose, legacyKind: page.kind, external: page.origin === 'external', origin: page.origin,
      topics: page.topics, ticketRefs: ref ? [ref] : [], isLesson: false, isSynthesis: false, at: page.updatedAt, read: page.read, openCards: cards.pages.get(page.id) ?? [],
    }, ref && page.ticket ? { [ref]: { title: page.ticket.title, url: owned ? `https://github.com/${owned[1]}/${owned[2]}/issues/${owned[3]}` : null } } : {}, { url: `/artifacts/${enc(page.id)}`, creator: pageCreator(page), opensInLearn: false, fresh: page.read ? null : page.seenBefore ? 'updated' : 'new', createdAt: page.createdAt, publicationReason: page.reason, initiative: page.initiative ?? (page.reason === 'asked' || page.reason === 'resource' ? 'asked' : null) });
  });
  const documents = sources.artifacts.map(artifact => {
    const { refs, declared } = documentTickets(artifact, tickets);
    const { project, topics } = documentProject(artifact);
    const lesson = isLessonDocument(artifact), synthesis = isSynthesisDocument(artifact);
    return finish({
      ...matrixValues(artifact), store: 'artifact', id: artifact.id, title: artifact.title, summary: artifact.summary, project, purpose: artifact.purpose ?? null, legacyKind: artifact.kind, external: artifact.origin?.kind === 'external', origin: artifact.origin?.kind === 'external' ? 'external' : artifact.origin?.kind === 'work' ? 'work' : null,
      // A document registered again after he read it is unread again: an update, as for pages (Latest, 05/11).
      topics, ticketRefs: refs, isLesson: lesson, isSynthesis: synthesis, at: artifact.registeredAt, read: artifact.readAt !== null && !updatedSince(artifact), openCards: cards.documents.get(artifact.id) ?? [],
    }, declared, {
      url: documentUrl(artifact), opensInLearn: lesson, pullRequests: documentPullRequests(artifact), native: artifact.boardDocument === true,
      fresh: artifact.readAt === null ? 'new' : updatedSince(artifact) ? 'updated' : null, createdAt: artifact.createdAt ?? artifact.registeredAt,
      initiative: artifact.initiative ?? null, creator: artifact.creator ? { provider: artifact.creator.provider, sessionId: artifact.creator.nativeId.startsWith(`${artifact.creator.provider}:`) ? artifact.creator.nativeId : `${artifact.creator.provider}:${artifact.creator.nativeId}` } : null,
    });
  });
  const paths = sources.paths.map(path => finish({
    store: 'course', id: path.id, title: path.title, summary: '', project: 'learning', purpose: null, legacyKind: null, external: false, topics: [], ticketRefs: [], isLesson: false, isSynthesis: false, at: '', read: false, openCards: [],
  }, {}, { url: `/apprendre/savoir?path=${enc(path.id)}`, creator: null, opensInLearn: true }));
  return [...pages, ...documents, ...paths];
}

/* ───────────── The service ───────────── */

export const REFILE_PLACES = ['work', 'harness', 'learning', 'other', 'old'] as const;
export type Refile = typeof REFILE_PLACES[number];
export class RefileError extends Error {
  constructor(readonly code: 'CATALOGUE_ENTRY_NOT_FOUND' | 'CATALOGUE_ENTRY_PRIVATE' | 'CATALOGUE_PARENT_CYCLE' | 'CATALOGUE_PARENT_NOT_FOUND', readonly status: 400 | 403 | 404 | 409) { super(code); }
}

interface IndexedBody { stamp: string; sealed: string; body: string; questions: string; hasVideo: boolean; refs: { id: string; store?: 'page' | 'artifact' }[] }

/** The names of private entries, long enough to be names and not words. */
const privateNames = (entries: CatalogueEntry[]) => [...new Set(entries.filter(entry => entry.space === 'private').flatMap(entry => [entry.title, entry.line]))].filter(name => name.length >= 8);
/** Another page can quote a private name, as a mock-up of the list does. Its text keeps the page, not the name: search must not surface it in a snippet. */
const withoutNames = (text: string, names: string[]) => names.reduce((clean, name) => clean.split(name).join(' '), text);

/** The words of the cards that link each page and document, with his answers: he can remember those. */
function cardWords(requests: InputRequest[]) {
  const words = new Map<string, string>();
  const add = (key: string, text: string) => words.set(key, `${words.get(key) ?? ''} ${text}`);
  for (const request of requests) {
    if (tabOf(request) === 'deleted') continue;
    const text = [request.document?.title, request.document?.ask, request.text, request.answer?.text, request.answer?.choice, request.chatAnswer?.text, request.conversationAnswer?.text]
      .filter((value): value is string => typeof value === 'string' && Boolean(value)).join(' ');
    for (const id of linkedPageIds(request)) add(catalogueKey('page', id), text);
    for (const id of linkedDocumentIds(request)) add(catalogueKey('artifact', id), text);
  }
  return words;
}

/** What else the catalogue carries per entry, from stores of its own. */
export interface CatalogueExtra {
  priorities?: () => Map<string, CataloguePriority>;
  /** Each entry's latest rating (server/page-record.ts). */
  ratings?: () => Map<string, RatingSummary>;
  /** #193: the local projects that link each page, by catalogue key. */
  localProjects?: () => Map<string, LocalProjectRef[]>;
  /** Domain + filesystem stamp so repeated catalogue reads skip rebuilding all entries when nothing changed. */
  version?: () => string;
}

export class Catalogue {
  private bodies = new Map<string, IndexedBody>();
  private counts = new TextCounts();
  private indexing: Promise<void> | null = null;
  private names: { at: number; map: Map<string, string> } | null = null;
  private auxInflight: Promise<[Ticket[], Map<string, LibraryLead> | undefined]> | null = null;
  private auxCached: { at: number; value: [Ticket[], Map<string, LibraryLead> | undefined] } | null = null;
  private entriesCached: { key: string; at: number; value: CatalogueEntry[] } | null = null;
  private entriesInflight: { key: string; promise: Promise<CatalogueEntry[]> } | null = null;

  constructor(private sources: CatalogueSources, private facts: CatalogueFacts, private opens: CatalogueOpens | null = null, private extra: CatalogueExtra = {}) {}

  invalidateCache() { this.auxCached = null; this.entriesCached = null; this.entriesInflight = null; }

  private async auxSources(): Promise<[Ticket[], Map<string, LibraryLead> | undefined]> {
    if (this.auxCached && Date.now() - this.auxCached.at < 15_000) return this.auxCached.value;
    if (this.auxInflight) return this.auxInflight;
    const pending = Promise.all([
      this.sources.tickets().catch(() => []),
      this.sources.leads?.().catch(() => new Map<string, LibraryLead>()),
    ]).then(value => {
      this.auxCached = { at: Date.now(), value };
      return value;
    }).finally(() => { if (this.auxInflight === pending) this.auxInflight = null; });
    this.auxInflight = pending;
    return pending;
  }

  private async entries(): Promise<CatalogueEntry[]> {
    const ver = this.extra.version?.();
    if (ver !== undefined) {
      const cacheKey = `${ver}|${this.bodies.size}`;
      if (this.entriesCached?.key === cacheKey && Date.now() - this.entriesCached.at < 15_000) return this.entriesCached.value;
      if (this.entriesInflight?.key === cacheKey) return this.entriesInflight.promise;
      const promise = (async () => {
        const [tickets, leads] = await this.auxSources();
        const built = buildEntries({ pages: this.sources.pages(), artifacts: this.sources.artifacts(), paths: this.sources.paths(), requests: this.sources.requests(), tickets, facts: this.facts.list(), opens: this.opens?.all(), hasVideo: key => this.bodies.get(key)?.hasVideo ?? false,
          ratings: this.extra.ratings?.(), priorities: this.extra.priorities?.(), leads, localProjects: this.extra.localProjects?.() });
        if (this.extra.version?.() === ver) this.entriesCached = { key: `${ver}|${this.bodies.size}`, at: Date.now(), value: built };
        return built;
      })().finally(() => { if (this.entriesInflight?.promise === promise) this.entriesInflight = null; });
      this.entriesInflight = { key: cacheKey, promise };
      return promise;
    }
    const [tickets, leads] = await this.auxSources();
    return buildEntries({ pages: this.sources.pages(), artifacts: this.sources.artifacts(), paths: this.sources.paths(), requests: this.sources.requests(), tickets, facts: this.facts.list(), opens: this.opens?.all(), hasVideo: key => this.bodies.get(key)?.hasVideo ?? false,
      ratings: this.extra.ratings?.(), priorities: this.extra.priorities?.(), leads, localProjects: this.extra.localProjects?.() });
  }

  /** One entry by its key (`page:abc`, `artifact:abc`), without warming the search index. Null when it is not listed. */
  async entry(key: string): Promise<CatalogueEntry | null> {
    return (await this.entries()).find(entry => entry.key === key) ?? null;
  }

  async read(filters?: LibraryFilters, { warm = true }: { warm?: boolean } = {}): Promise<CatalogueSnapshot> {
    const entries = await this.entries();
    if (warm) void this.warm(entries);
    return { entries: filters ? entries.filter(entry => matchesLibrary(entry, filters)) : entries, paths: this.sources.paths() };
  }

  /* The index: built at startup and at the first search, in the background; one entry again when its version or revision changes. */

  private stamps(): Map<string, string> {
    const stamps = new Map<string, string>();
    for (const page of this.sources.pages()) stamps.set(catalogueKey('page', page.id), String(page.latest.version));
    for (const artifact of this.sources.artifacts()) stamps.set(catalogueKey('artifact', artifact.id), artifact.revision);
    return stamps;
  }

  private indexOne(key: string, stamp: string, names: string[], sealed: string) {
    const [store, ...rest] = key.split(':'), id = rest.join(':');
    let body = '', hasVideo = false, questions: string[] = [], refs: { id: string; store?: 'page' | 'artifact' }[] = [];
    try {
      if (store === 'page') {
        const html = this.sources.pageHtml(id, Number(stamp));
        body = pageBodyText(html); hasVideo = pageHasVideo(html);
        refs = extractDocumentRefs(html);
      } else {
        const text = this.sources.documentText(id, stamp);
        questions = text.fields.filter(field => field.field.startsWith('questions[')).map(field => field.text);
        const rawDocText = [...text.fields.filter(field => !field.field.startsWith('questions[')).map(field => field.text), text.html ?? ''].join('\n');
        refs = extractDocumentRefs(rawDocText);
        body = [...text.fields.filter(field => !field.field.startsWith('questions[')).map(field => field.text), text.html ? pageBodyText(text.html) : ''].join(' ').replace(/\s+/g, ' ').trim().slice(0, 200_000);
        hasVideo = text.hasVideo;
      }
    } catch { /* A body that cannot be read stays out of the index; its title and summary are still searched. */ }
    this.bodies.set(key, { stamp, sealed, body: withoutNames(body, names), questions: questions.join(' '), hasVideo, refs });
  }

  /** Reads what is new or changed, one entry at a time, leaving the server free between two. */
  warm(known?: CatalogueEntry[]): Promise<void> {
    if (this.indexing) return this.indexing;
    const pending = (async () => {
      let stamps: Map<string, string>, entries: CatalogueEntry[];
      try { stamps = this.stamps(); entries = known ?? await this.entries(); } catch { return; }
      const names = privateNames(entries), sealed = names.join('\n');
      const hidden = new Set(entries.filter(entry => entry.space === 'private').map(entry => entry.key));
      for (const key of this.bodies.keys()) if (!stamps.has(key)) this.bodies.delete(key);
      for (const [key, stamp] of stamps) {
        // A private entry keeps its own words. Any other is read again when a private name changes.
        const seal = hidden.has(key) ? '' : sealed, held = this.bodies.get(key);
        if (held?.stamp === stamp && held.sealed === seal) continue;
        await new Promise<void>(done => { setImmediate(done); });
        this.indexOne(key, stamp, hidden.has(key) ? [] : names, seal);
      }
    })().finally(() => { this.indexing = null; });
    this.indexing = pending;
    return pending;
  }

  private async authorNames(): Promise<Map<string, string>> {
    if (this.names && Date.now() - this.names.at < NAMES_MS) return this.names.map;
    const map = await this.sources.names().catch(() => this.names?.map ?? new Map<string, string>());
    this.names = { at: Date.now(), map };
    return map;
  }

  /** Default scope: everything but private. `private`: the private entries alone. Old pages are returned too, in the same order: the client tags them. */
  async search(query: string, scope?: string): Promise<CatalogueSearchSnapshot> {
    if (!queryTerms(query).length) return { results: [] };
    const [entries, names] = await Promise.all([this.entries(), this.authorNames()]);
    await this.warm(entries);
    const inScope = entries.filter(entry => (entry.space === 'private') === (scope === 'private'));
    // Cards change without a new version: their words are read at each search.
    const cards = cardWords(this.sources.requests());
    const docs: RankInput[] = inScope.map(entry => {
      const held = this.bodies.get(entry.key);
      return { key: entry.key, replacedBy: entry.replacedBy, fields: {
        line: entry.line, title: entry.title,
        ticket: [entry.ticket?.ref, entry.ticket?.title, entry.subjectTicket?.ref, entry.subject.title, ...entry.otherTicketRefs, ...entry.pullRequests.flatMap(pr => [pr.ref, pr.title])].filter(Boolean).join(' '),
        author: entry.creator ? names.get(entry.creator.sessionId) ?? '' : '',
        summary: entry.summary, questions: `${held?.questions ?? ''} ${cards.get(entry.key) ?? ''}`.trim(), body: held?.body ?? '',
      } };
    });
    return { results: rankEntries(query, docs, this.counts) };
  }

  /**
   * Owner moves a page to another space, or to the old pages. His choice is a fact
   * no publish or migration overwrites. A private page is never refiled: career
   * stays private, and a page he made private he moves out from its own tab.
   */
  async refile(key: string, place: Refile): Promise<CatalogueEntry> {
    const entry = (await this.entries()).find(item => item.key === key);
    if (!entry || entry.store === 'course') throw new RefileError('CATALOGUE_ENTRY_NOT_FOUND', 404);
    if (entry.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
    // A page he brings out of the old pages comes back as a row.
    if (place === 'old') this.facts.merge(key, { tier: 'quiet', source: 'owner' });
    else this.facts.merge(key, { ...(place === 'learning' ? { purpose: 'teach', project: 'none' } : { project: entry.project ?? 'master-board', purpose: 'explain' }), ...(place === 'harness' ? { topics: ['loop'] } : {}), ...(entry.tier === 'quiet' ? { tier: 'main' as const } : {}), source: 'owner' });
    this.entriesCached = null;
    const entries = await this.entries();
    void this.warm(entries);
    return entries.find(item => item.key === key)!;
  }

  async editTopics(key: string, topics: string[]): Promise<CatalogueEntry> {
    const entry = await this.entry(key);
    if (!entry || entry.store === 'course') throw new RefileError('CATALOGUE_ENTRY_NOT_FOUND', 404);
    if (entry.private) throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
    this.facts.merge(key, { topics, source: 'owner' });
    this.entriesCached = null;
    return (await this.entry(key))!;
  }

  /**
   * Notion-style FS & sub-page organization: moves an entry into a nested `folderPath`,
   * nests it under a `parentKey` document (cycle-checked), updates custom `icon` / `customTitle` / `sortOrder`,
   * and/or reassigns its project.
   */
  async organize(key: string, patch: {
    folderPath?: string | null;
    parentKey?: string | null;
    project?: string | null;
    icon?: string | null;
    customTitle?: string | null;
    sortOrder?: number | null;
  }): Promise<CatalogueEntry> {
    const entries = await this.entries();
    const byKey = new Map(entries.map(item => [item.key, item]));
    const entry = byKey.get(key);
    if (!entry || entry.store === 'course') throw new RefileError('CATALOGUE_ENTRY_NOT_FOUND', 404);
    if (entry.private || entry.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);

    const update: Partial<Record<FactField, unknown>> = {};
    if (patch.folderPath !== undefined) {
      update.folderPath = patch.folderPath === null ? null : normalizeFolderPath(patch.folderPath);
    }
    if (patch.project !== undefined) {
      update.project = patch.project ? patch.project.trim() : null;
    }
    if (patch.icon !== undefined) {
      update.icon = patch.icon === null ? null : normalizeWorkspaceIcon(patch.icon);
    }
    if (patch.customTitle !== undefined) {
      const clean = patch.customTitle === null ? null : patch.customTitle.trim();
      update.customTitle = clean ? clean.slice(0, 180) : null;
    }
    if (patch.sortOrder !== undefined) {
      update.sortOrder = patch.sortOrder === null ? null : Math.max(0, Math.min(999_999, Math.round(patch.sortOrder)));
    }
    if (patch.parentKey !== undefined) {
      if (patch.parentKey === null) {
        update.parentKey = null;
      } else {
        if (patch.parentKey === key) throw new RefileError('CATALOGUE_PARENT_CYCLE', 409);
        const parent = byKey.get(patch.parentKey);
        if (!parent || parent.store === 'course') throw new RefileError('CATALOGUE_PARENT_NOT_FOUND', 404);
        if (parent.private || parent.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
        // Cycle detection: walk upward from target parent
        const seen = new Set<string>([key]);
        let cur: CatalogueEntry | undefined = parent;
        while (cur) {
          if (seen.has(cur.key)) throw new RefileError('CATALOGUE_PARENT_CYCLE', 409);
          seen.add(cur.key);
          cur = cur.parentKey ? byKey.get(cur.parentKey) : undefined;
        }
        update.parentKey = parent.key;
        // Inherit parent's folderPath if caller didn't explicitly specify one
        if (patch.folderPath === undefined && parent.folderPath) update.folderPath = parent.folderPath;
      }
    }
    this.facts.merge(key, { ...update, source: 'owner' });
    this.entriesCached = null;
    return (await this.entry(key))!;
  }

  /**
   * Reorders sibling pages under `parentKey` (null = workspace root) in one cycle-checked batch.
   * Assigns clean deterministic `sortOrder` steps (10, 20, 30, ...) and updates `parentKey` if moved.
   */
  async reorderSiblings(parentKey: string | null, orderedKeys: string[]): Promise<CatalogueEntry[]> {
    const entries = await this.entries();
    const byKey = new Map(entries.map(item => [item.key, item]));
    let parent: CatalogueEntry | null = null;
    if (parentKey !== null) {
      const found = byKey.get(parentKey);
      if (!found || found.store === 'course') throw new RefileError('CATALOGUE_PARENT_NOT_FOUND', 404);
      if (found.private || found.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
      parent = found;
    }
    const uniqueKeys = [...new Set(orderedKeys)];
    for (const key of uniqueKeys) {
      const entry = byKey.get(key);
      if (!entry || entry.store === 'course') throw new RefileError('CATALOGUE_ENTRY_NOT_FOUND', 404);
      if (entry.private || entry.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
      if (parent) {
        if (parent.key === key) throw new RefileError('CATALOGUE_PARENT_CYCLE', 409);
        const seen = new Set<string>([key]);
        let cur: CatalogueEntry | undefined = parent;
        while (cur) {
          if (seen.has(cur.key)) throw new RefileError('CATALOGUE_PARENT_CYCLE', 409);
          seen.add(cur.key);
          cur = cur.parentKey ? byKey.get(cur.parentKey) : undefined;
        }
      }
    }
    uniqueKeys.forEach((key, index) => {
      const patch: Partial<Record<FactField, unknown>> = {
        sortOrder: (index + 1) * 10,
        parentKey,
      };
      if (parent?.folderPath) patch.folderPath = parent.folderPath;
      this.facts.merge(key, { ...patch, source: 'owner' });
    });
    this.entriesCached = null;
    const refreshed = await this.entries();
    const refreshedByKey = new Map(refreshed.map(item => [item.key, item]));
    return uniqueKeys.flatMap(key => {
      const item = refreshedByKey.get(key);
      return item ? [item] : [];
    });
  }

  /**
   * Builds the Obsidian + Notion Library Map: every non-archived document node,
   * Notion parent->child edges, and Obsidian cross-document link edges parsed from bodies.
   */
  async map(includePrivate = false): Promise<LibraryMapPayload> {
    const entries = await this.entries();
    await this.warm(entries);
    const visible = entries.filter(entry => {
      if (entry.store === 'course') return false;
      if (!includePrivate && (entry.private || entry.space === 'private' || entry.localProjects?.some(p => p.private))) return false;
      if (entry.archivedAt || entry.replacedBy) return false;
      if (entry.tier === 'quiet' && entry.openCards.length === 0) return false;
      return true;
    });
    const byKey = new Map(visible.map(e => [e.key, e]));
    const byId = new Map<string, CatalogueEntry[]>();
    const byTitleSlug = new Map<string, CatalogueEntry>();
    for (const e of visible) {
      const idLow = e.id.toLowerCase();
      byId.set(idLow, [...(byId.get(idLow) ?? []), e]);
      const tSlug = e.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (tSlug && !byTitleSlug.has(tSlug)) byTitleSlug.set(tSlug, e);
    }

    const edgeSet = new Set<string>();
    const edges: LibraryMapEdge[] = [];
    const inDeg = new Map<string, number>();
    const outDeg = new Map<string, number>();
    const addEdge = (source: string, target: string, kind: 'parent' | 'link') => {
      if (source === target || !byKey.has(source) || !byKey.has(target)) return;
      const k = `${kind}:${source}->${target}`;
      if (edgeSet.has(k)) return;
      edgeSet.add(k);
      edges.push({ source, target, kind });
      outDeg.set(source, (outDeg.get(source) ?? 0) + 1);
      inDeg.set(target, (inDeg.get(target) ?? 0) + 1);
    };

    for (const entry of visible) {
      if (entry.parentKey && byKey.has(entry.parentKey)) {
        addEdge(entry.parentKey, entry.key, 'parent');
      }
      const indexed = this.bodies.get(entry.key);
      if (!indexed?.refs?.length) continue;
      for (const ref of indexed.refs) {
        let target: CatalogueEntry | undefined;
        if (ref.store) {
          target = byKey.get(catalogueKey(ref.store, ref.id));
        }
        if (!target) {
          const candidates = byId.get(ref.id);
          target = candidates?.find(c => c.store === 'artifact') ?? candidates?.[0] ?? byTitleSlug.get(ref.id);
        }
        if (target && target.key !== entry.key) {
          addEdge(entry.key, target.key, 'link');
        }
      }
    }

    const nodes: LibraryMapNode[] = visible.map(entry => ({
      key: entry.key,
      id: entry.id,
      store: entry.store,
      title: entry.title,
      kind: entry.kind,
      project: entry.project ?? null,
      projectLabel: entry.localProjects?.[0]?.title ?? (entry.project && entry.project !== 'none' ? entry.project : 'Sans projet'),
      localProjectIds: (entry.localProjects ?? []).map(p => p.id),
      folderPath: entry.folderPath ?? null,
      parentKey: entry.parentKey ?? null,
      url: entry.url,
      read: entry.read,
      needs: entry.needs ?? null,
      openCards: entry.openCards.length,
      native: entry.native === true,
      at: entry.at,
      inDegree: inDeg.get(entry.key) ?? 0,
      outDegree: outDeg.get(entry.key) ?? 0,
    }));

    return {
      nodes,
      edges,
      folders: this.facts.listFolders(),
      generatedAt: new Date().toISOString(),
    };
  }

  private async editableLibraryEntries(keys: string[]): Promise<CatalogueEntry[]> {
    const entries = await this.entries();
    return keys.map(key => {
      const entry = entries.find(item => item.key === key);
      if (!entry || entry.store === 'course') throw new RefileError('CATALOGUE_ENTRY_NOT_FOUND', 404);
      if (entry.private || entry.space === 'private') throw new RefileError('CATALOGUE_ENTRY_PRIVATE', 403);
      return entry;
    });
  }

  async libraryAction(id: string, keys: string[], action: LibraryAction): Promise<LibraryActionResult> {
    await this.editableLibraryEntries(keys);
    this.facts.libraryAction(id, keys, action);
    this.entriesCached = null;
    return { entries: await this.editableLibraryEntries(keys), undoId: id };
  }

  async undoLibraryAction(id: string): Promise<LibraryActionResult> {
    const keys = this.facts.libraryActionKeys(id);
    await this.editableLibraryEntries(keys);
    this.facts.undoLibraryAction(id);
    this.entriesCached = null;
    return { entries: await this.editableLibraryEntries(keys), undoId: id };
  }

  /* Publish */

  /**
   * After a publish: writes what the agent said about the page, as facts, and says
   * where the page landed. It never refuses: an agent mid-work would loop on an error.
   */
  async filed(id: string, input: { answers?: string; replaces?: string }): Promise<{ filed: PageFiled; warnings: string[] }> {
    const key = catalogueKey('page', id), warnings: string[] = [];
    const page = this.sources.pages().find(page => page.id === id);
    if (page) this.facts.merge(key, { topics: page.topics, project: page.project, purpose: page.purpose, source: 'publish' });
    if (input.answers) this.facts.merge(key, { answers: input.answers, source: 'publish' });
    else if (!this.facts.get(key)?.answers) warnings.push(ANSWERS_WARNING);
    if (input.replaces) {
      const target = this.sources.pages().some(page => page.id === input.replaces) ? catalogueKey('page', input.replaces)
        : this.sources.artifacts().some(artifact => artifact.id === input.replaces) ? catalogueKey('artifact', input.replaces) : null;
      if (target && target !== key) this.facts.merge(target, { replacedBy: key, source: 'publish' });
      else warnings.push(`replaces: ${target ? 'a page cannot replace itself' : `no page has the id ${input.replaces}`}. It was ignored.`);
    }
    const entries = await this.entries();
    void this.warm(entries);
    const entry = entries.find(item => item.key === key)!;
    return { warnings, filed: { space: entry.space, tier: entry.tier, subject: entry.subject.title, why: FILED_WHY[entry.reason], url: `${this.sources.origin()}${entry.url}` } };
  }
}
