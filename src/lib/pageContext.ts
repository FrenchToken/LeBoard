import { useEffect, useSyncExternalStore } from 'react';
import type { CompanionContextRef, CompanionPageRef } from '../../shared/companion';
import type { CompanionListScope } from '../../shared/companion-page';
import type { Route } from '../router';

/*
 * What the page in this tab displays, for the assistant's page line. A page
 * publishes the exact reference it shows (the edition actually displayed, the
 * first rows of its filtered list in display order, its active filters); the
 * assistant reads it only when you send or open its preview. Nothing here is
 * sent on navigation, and no form or message draft is ever published.
 *
 * A page that publishes nothing is described from its route alone, with no
 * claimed list. The selected story or topic lives in the address hash, which
 * the router ignores: it is read here, and only an explicit selection counts.
 */

export const LIST_MAX = 10;
/** The contract's bounds for displayed summaries: never applied to IDs or edition identities. */
export const VALUE_MAX = 250;
export const KEY_MAX = 60;
export const FILTERS_MAX = 12;
export const QUERY_MAX = 2000;

/** At most `max` UTF-16 units, never splitting a character; a clipped value ends with "…" so it never reads as complete. */
export function clip(value: string, max = VALUE_MAX): string {
  if (value.length <= max) return value;
  let end = max - 1;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${value.slice(0, end)}…`;
}

type UsageFilters = NonNullable<Extract<CompanionPageRef, { kind: 'usage' }>['filters']>;

function boundFilters(filters: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(filters).slice(0, FILTERS_MAX).map(([key, value]) => [clip(key, KEY_MAX), clip(value)]));
}

/**
 * A route query within its bound: each parameter value clipped (a long search
 * shows its start and "…"), then whole parameters dropped from the end if it
 * is still too long. Never cut through an escape.
 */
export function boundQuery(query: string): string {
  if (query.length <= QUERY_MAX) return query;
  const params = [...new URLSearchParams(query)].map(([key, value]) => [clip(key, KEY_MAX), clip(value)] as const);
  while (params.length) {
    const text = `?${new URLSearchParams(params.map(([key, value]) => [key, value])).toString()}`;
    if (text.length <= QUERY_MAX) return text;
    params.pop();
  }
  return '';
}

/** Every displayed summary of a page reference within the contract's bounds; IDs, editions and versions as they are. */
function boundPage(ref: CompanionPageRef): CompanionPageRef {
  switch (ref.kind) {
    case 'inbox': case 'agents':
      return { ...ref, query: boundQuery(ref.query), ...(ref.list ? { list: boundList(ref.list) } : {}) };
    case 'exchanges':
      return { ...ref, query: boundQuery(ref.query), ...(ref.list ? { list: boundList(ref.list) } : {}) };
    case 'tickets': case 'threads':
      return ref.list ? { ...ref, list: boundList(ref.list) } : ref;
    case 'library': case 'courses':
      return { ...ref, query: boundQuery(ref.query), ...(ref.list ? { list: boundList(ref.list) } : {}) };
    case 'usage': {
      const filters = ref.filters;
      if (!filters) return ref;
      const out: UsageFilters = {};
      if (filters.provider !== undefined) out.provider = clip(filters.provider);
      if (filters.model !== undefined) out.model = clip(filters.model);
      if (filters.metric !== undefined) out.metric = clip(filters.metric);
      if (filters.grouping !== undefined) out.grouping = clip(filters.grouping);
      if (filters.mode !== undefined) out.mode = clip(filters.mode);
      if (filters.days !== undefined) out.days = filters.days;
      return { ...ref, filters: out };
    }
    default: return ref;
  }
}

const boundList = (list: CompanionListScope): CompanionListScope =>
  ({ ids: list.ids.slice(0, LIST_MAX), total: list.total, ...(list.filters ? { filters: boundFilters(list.filters) } : {}) });

export interface PagePublication {
  /** Path and query the page published for; a publication for another address is ignored. */
  location: string;
  ref: CompanionPageRef;
  /** A short, localized detail after the page name ("edition of Tue 21 Oct"). */
  detail: string | null;
  /** Titles of selectable items (stories, topics) by ID, for labels only. */
  titles: Record<string, string> | null;
}

let publication: PagePublication | null = null;
let parts: Readonly<Record<string, string | number>> = {};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

const here = () => window.location.pathname + window.location.search;

/** First rows in display order (at most 10), the matching count, and the displayed filters. */
export function listScope(ids: string[], total: number, filters?: Record<string, string | null | undefined | false>): CompanionListScope {
  const shown = Object.entries(filters ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '');
  return { ids: ids.slice(0, LIST_MAX), total, ...(shown.length ? { filters: boundFilters(Object.fromEntries(shown)) } : {}) };
}

/** What the assistant may read of one open document. A private one names nothing: neither its id nor its query. */
export function documentPageRef(place: { kind: 'library' | 'course'; courseId?: string | null; silent?: boolean }, artifact: { id: string; revision: string }, query: string, questionId: string | null): CompanionPageRef {
  if (place.silent) return { kind: 'library', query: '', artifactId: null, revision: null, questionId: null };
  return place.kind === 'course'
    ? { kind: 'courses', query, courseId: place.courseId ?? null, artifactId: artifact.id, revision: artifact.revision, questionId }
    : { kind: 'library', query, artifactId: artifact.id, revision: artifact.revision, questionId };
}

/** Publishes what this page displays, for as long as it is mounted at this address. */
export function usePublishPage(ref: CompanionPageRef | null, detail: string | null = null, titles: Record<string, string> | null = null) {
  const key = ref ? JSON.stringify([here(), ref, detail, titles]) : null;
  useEffect(() => {
    if (!key) return;
    const [location, value, text, names] = JSON.parse(key) as [string, CompanionPageRef, string | null, Record<string, string> | null];
    const entry: PagePublication = { location, ref: value, detail: text, titles: names };
    publication = entry;
    emit();
    return () => {
      if (publication !== entry) return;
      publication = null;
      emit();
    };
  }, [key]);
}

/** One displayed filter published by a part of a page (Usage's smoothing, metric, grouping). */
export function usePageFilter(name: string, value: string | number | null) {
  useEffect(() => {
    if (value === null) return;
    parts = { ...parts, [name]: value };
    emit();
    return () => {
      if (parts[name] !== value) return;
      const { [name]: _gone, ...rest } = parts;
      parts = rest;
      emit();
    };
  }, [name, value]);
}

export function usePublication(): { publication: PagePublication | null; parts: Readonly<Record<string, string | number>> } {
  const current = useSyncExternalStore(subscribe, () => publication);
  const filters = useSyncExternalStore(subscribe, () => parts);
  return { publication: current, parts: filters };
}

/* ───────────── The hash selection ───────────── */

const readHash = () => { try { return decodeURIComponent(window.location.hash.slice(1)); } catch { return ''; } };
function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  window.addEventListener('master-board:navigate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener('master-board:navigate', listener);
  };
}
export const useHash = () => useSyncExternalStore(subscribeHash, readHash, () => '');

const fromHash = (hash: string, prefix: string) => (hash.startsWith(prefix) ? hash.slice(prefix.length) || null : null);

/* ───────────── The page reference ───────────── */

/** From the route alone: where you are, without any claimed list or edition. */
export function routePage(route: Route, resolveSession: (id: string) => string, hash: string): CompanionPageRef | null {
  switch (route.view) {
    case 'today': return { kind: 'today' };
    case 'briefing': return { kind: 'briefing', requestedDate: route.date, editionId: null, panel: route.panel, storyId: route.targetId ?? fromHash(hash, 'story-') };
    case 'workBrief': return route.panel === 'today'
      ? { kind: 'workBrief', panel: 'today' }
      : { kind: 'workBrief', panel: 'recall', requestedDate: route.date, editionId: null, topicId: fromHash(hash, 'topic-') };
    case 'inbox': return { kind: 'inbox', query: route.query, questionId: route.id };
    case 'tickets': return { kind: 'tickets', project: route.project, ticketId: route.id };
    case 'agents': return { kind: 'agents', query: route.query, sessionId: route.id ? resolveSession(route.id) : null };
    case 'threads': return { kind: 'threads', threadId: route.id };
    case 'exchanges': {
      const query = new URLSearchParams();
      if (route.agent) query.set('agent', route.agent);
      if (route.ticket) query.set('ticket', route.ticket);
      if (route.chain) query.set('chain', route.chain);
      const text = query.toString();
      return { kind: 'exchanges', query: text ? `?${text}` : '' };
    }
    case 'usage': return { kind: 'usage', flow: route.flow };
    /*
     * Learning and Workflows name the page and the one skill or routine the
     * address opens: IDs only. The server reads its own bounded summary of
     * goal, skill, actions or routine; no learner document leaves this tab.
     */
    case 'learning': return { kind: 'learning', skillId: route.skillId };
    case 'workflows': return { kind: 'workflows', workflowId: route.id };
    /*
     * Library and Courses from the address alone: which document, lesson or
     * course, never a revision. Until the page publishes what it displays,
     * the server reads it as not loaded rather than guessing "latest".
     */
    case 'library': {
      const question = route.id ? new URLSearchParams(route.query).get('question') : null;
      return { kind: 'library', query: route.query, artifactId: route.id, revision: null, questionId: question };
    }
    case 'courses': {
      const query = route.query ?? '';
      const lesson = route.lesson ?? null;
      const question = lesson ? new URLSearchParams(query).get('question') : null;
      return { kind: 'courses', query, courseId: route.id && route.id !== ORPHAN ? route.id : null, artifactId: lesson, revision: null, questionId: question };
    }
    /*
     * Apprendre from the address alone. Progrès is the learning page; a source
     * read in its collection is a course document; a single segment may be a
     * collection or a resource, so it claims neither until its page publishes.
     */
    case 'apprendre': {
      if (route.tab === 'progres') return { kind: 'learning', skillId: route.id };
      if (route.tab === 'tests-blancs' || route.tab === 'cours') return null;
      const document = route.tab === 'sources' ? route.sub : null;
      const question = document ? new URLSearchParams(route.query).get('question') : null;
      return { kind: 'courses', query: route.query, courseId: document ? route.id : null, artifactId: document, revision: null, questionId: question };
    }
    default: return null;
  }
}

/** The course segment of a lesson that no course lists yet (`/cours/-/:id`): never a course ID. */
const ORPHAN = '-';

/** The published reference when it is for this address, with the selection the hash makes now. */
export function pageRef(route: Route, resolveSession: (id: string) => string, hash: string, current: PagePublication | null,
  filters: Readonly<Record<string, string | number>>): CompanionPageRef | null {
  const base = current && current.location === here() ? current.ref : routePage(route, resolveSession, hash);
  if (!base) return null;
  if (base.kind === 'briefing') return boundPage({ ...base, storyId: (route.view === 'briefing' ? route.targetId : null) ?? fromHash(hash, 'story-') ?? base.storyId });
  if (base.kind === 'workBrief' && base.panel === 'recall') return boundPage({ ...base, topicId: fromHash(hash, 'topic-') ?? base.topicId });
  if (base.kind === 'usage' && Object.keys(filters).length) {
    const extra = Object.fromEntries(Object.entries(filters).filter(([name]) => ['mode', 'metric', 'grouping'].includes(name)).map(([name, value]) => [name, String(value)]));
    return boundPage({ ...base, filters: { ...base.filters, ...extra } });
  }
  return boundPage(base);
}

/** What the page is about, when it is about one thing you could attach: a question, a chat, a ticket, a thread, a story, a topic. */
export function naturalSubject(ref: CompanionPageRef | null): CompanionContextRef | null {
  if (!ref) return null;
  switch (ref.kind) {
    case 'inbox': return ref.questionId ? { kind: 'question', id: ref.questionId } : null;
    case 'agents': return ref.sessionId ? { kind: 'session', id: ref.sessionId } : null;
    case 'tickets': return ref.ticketId ? { kind: 'ticket', id: ref.ticketId } : null;
    case 'threads': return ref.threadId ? { kind: 'thread', id: ref.threadId } : null;
    case 'briefing': return ref.storyId && ref.editionId
      ? { kind: 'story', id: ref.storyId, editionId: ref.editionId, ...(typeof ref.editionAttempt === 'number' ? { editionAttempt: ref.editionAttempt } : {}) }
      : null;
    case 'workBrief': return ref.panel === 'recall' && ref.topicId && ref.editionId
      ? { kind: 'topic', id: ref.topicId, editionId: ref.editionId, ...(ref.editionVersion ? { editionVersion: ref.editionVersion } : {}) }
      : null;
    // A document (or lesson) as displayed: its revision, and the question selected in it. Never before it has loaded.
    case 'library': return ref.artifactId && ref.revision
      ? { kind: 'artifact', id: ref.artifactId, revision: ref.revision, ...(ref.questionId ? { questionId: ref.questionId } : {}) }
      : null;
    case 'courses':
      if (ref.artifactId) {
        return ref.revision ? { kind: 'artifact', id: ref.artifactId, revision: ref.revision, ...(ref.questionId ? { questionId: ref.questionId } : {}) } : null;
      }
      return ref.courseId ? { kind: 'course', id: ref.courseId } : null;
    default: return null;
  }
}

/**
 * Same subject: same kind and ID; for a story, the same edition and attempt;
 * for a topic, the same edition and version. An absent attempt or version
 * equals only another absent one: it never stands for a known version, so a
 * subject pinned from an older version stays distinct and can be replaced.
 */
export function sameSubject(a: CompanionContextRef | null, b: CompanionContextRef | null): boolean {
  if (!a || !b || a.kind !== b.kind || a.id !== b.id) return false;
  if (a.kind === 'story' && b.kind === 'story') return a.editionId === b.editionId && (a.editionAttempt ?? null) === (b.editionAttempt ?? null);
  if (a.kind === 'topic' && b.kind === 'topic') return a.editionId === b.editionId && (a.editionVersion ?? null) === (b.editionVersion ?? null);
  // A document and one of its questions are different subjects, and so are two revisions of it.
  if (a.kind === 'artifact' && b.kind === 'artifact') return (a.questionId ?? null) === (b.questionId ?? null) && (a.revision ?? null) === (b.revision ?? null);
  return true;
}
