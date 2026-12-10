
/*
 * Artifacts: publishing stops meaning "show him" (decision of 2 Nov 2026). The
 * two stores keep every page whole, forever, at its address. A row needs a
 * reason. `shelfOf` is the one rule that gives each entry its reason, from what
 * the entry declares and from its facts. Facts live in their own table, never in
 * a page version, so filing a page adds no version and changes no date. Delete
 * every fact and this rule still files everything.
 *
 * An entry's key carries its store ("page:abc", "artifact:abc"): the same id in
 * both stores never collides.
 */

import { projectForRepository } from './project-settings';
import type { MatrixFields } from './attention-matrix';
import type { RatingSummary } from './page-record';
import type { LocalProjectRef } from './work-projects';
import { domainsOf, lensesOf, topicsOf, type LibraryFacets, type LibraryLead, type Lens } from './artifact-library';
export { LENSES, lensesOf, TOPICS, DOMAINS } from './artifact-library';
export type { Lens } from './artifact-library';

export type CatalogueStore = 'page' | 'artifact' | 'course';
export const catalogueKey = (store: CatalogueStore, id: string) => `${store}:${id}`;

export type Space = 'work' | 'harness' | 'learning' | 'other' | 'private';
// Legacy space is retained only for old facts, note routing and older clients.
export type Tier = 'thought' | 'main' | 'fold' | 'quiet';
export type EntryKind = 'explanation' | 'resource' | 'course' | 'decision' | 'record';
export type FactSource = 'publish' | 'migration' | 'owner';
export const CATALOGUE_NEEDS = ['nothing', 'read', 'answer', 'decide'] as const;
export type CatalogueNeed = typeof CATALOGUE_NEEDS[number];

export interface CataloguePriority extends MatrixFields {
  rank: number;
  reason: string;
  /** The configured Coach session that wrote this order. */
  by: { provider: 'claude' | 'codex' | 'gemini'; sessionId: string; role: 'coach' };
  at: string;
}

export const FACT_FIELDS = ['topics', 'project', 'purpose', 'lead', 'private', 'answers', 'space', 'subjectId', 'subjectTitle', 'ticketRef', 'tier', 'kind', 'replacedBy', 'startHere', 'order', 'needs', 'archivedAt', 'kept', 'initiative', 'folderPath', 'parentKey', 'icon', 'customTitle', 'sortOrder'] as const;
export type FactField = typeof FACT_FIELDS[number];

export interface CatalogueFact {
  archivedAt?: string | null;
  kept?: boolean | null;
  initiative?: 'asked' | 'pushed' | null;
  topics?: string[] | null;
  project?: string | null;
  purpose?: string | null;
  lead?: LibraryLead | null;
  private?: boolean | null;
  needs?: CatalogueNeed | null;
  answers?: string | null;
  space?: Space | null;
  subjectId?: string | null;
  subjectTitle?: string | null;
  ticketRef?: string | null;
  tier?: Tier | null;
  kind?: EntryKind | null;
  /** The key of the page that replaces this one. */
  replacedBy?: string | null;
  startHere?: boolean | null;
  /** Its place among the main rows of its subject, 1 first. Rows without one follow, newest first. */
  order?: number | null;
  /** Notion-style nested folder path inside its project, e.g. "Architecture/Voice". */
  folderPath?: string | null;
  /** Notion-style parent document key (`page:<id>` or `artifact:<id>`) for nested sub-pages. */
  parentKey?: string | null;
  /** Optional custom emoji/icon displayed in the sidebar & Library tree. */
  icon?: string | null;
  /** Optional user-edited display title (inline rename without mutating immutable revisions). */
  customTitle?: string | null;
  /** Explicit sibling ordering index inside the Notion workspace tree (ascending). */
  sortOrder?: number | null;
  source: FactSource;
  at: string;
}

export interface OpenCard {
  id: string;
  stakes: 'blocker' | 'participation' | null;
  title: string;
  /** The step of the page it sits at (`#step`), when it names one. */
  step: string | null;
  askedAt: string;
}

export interface CatalogueInput extends MatrixFields {
  key: string;
  store: CatalogueStore;
  id: string;
  title: string;
  summary: string;
  project: string | null;
  purpose: string | null;
  /** A page's old `kind`, or a document's manifest kind. */
  legacyKind: string | null;
  external: boolean;
  origin?: 'work' | 'external' | null;
  topics: string[];
  /** Normal refs (see normalTicketRef), the primary one first. */
  ticketRefs: string[];
  ticketTitles: Record<string, string>;
  ticketLabels: Record<string, string[]>;
  isLesson: boolean;
  isSynthesis: boolean;
  at: string;
  read: boolean;
  openCards: OpenCard[];
}

export interface ShelfSubject { id: string; title: string; ticketRef: string | null }

export interface Shelf {
  space: Space;
  subject: ShelfSubject;
  tier: Tier;
  kind: EntryKind;
  /** Why it landed here: see FILED_WHY. */
  reason: ShelfReason;
  /** The row: the question the page answers, else its title. */
  line: string;
  startHere: boolean;
}

export type ShelfReason = 'replaced' | 'card' | 'fact' | 'status' | 'external' | 'course' | 'teach' | 'decide' | 'consolidate' | 'pr-explainer' | 'work-notes' | 'explanation';

/** What an agent reads in its publish receipt: why the page landed where it did. */
export const FILED_WHY: Record<ShelfReason, string> = {
  replaced: 'Another page replaces it. It stays at its address, out of the lists.',
  card: 'An open card links it, so it waits at the top of the list.',
  fact: 'A filing fact puts it here.',
  status: 'A status goes with its ticket, out of the lists.',
  external: 'A resource he gave gets a row.',
  course: 'Course material opens in Learn.',
  teach: 'Course material gets a row.',
  decide: 'A decision goes under its ticket, one click away.',
  consolidate: 'A consolidated page is where its subject starts.',
  'pr-explainer': 'A PR explainer goes under its ticket, one click away.',
  'work-notes': 'Work notes go under their ticket, one click away.',
  explanation: 'A durable explanation gets a row.',
};

export interface CatalogueTicket { ref: string; title: string; ticketId: string | null; url: string | null }

/** One row of the catalogue, as `GET /api/catalogue` returns it. Never holds a page body. */
export interface CatalogueEntry extends Shelf, LibraryFacets, MatrixFields {
  archivedAt?: string | null;
  kept?: boolean;
  /** Who initiated this publication, independent of its work/external placement. Null means undeclared. */
  initiative?: 'asked' | 'pushed' | null;
  /** The publisher's reason is independent of the shelf rule (which an open card can override). */
  publicationReason?: 'asked' | 'resource' | 'question' | 'course' | null;
  /** Publication intent, independent of filing and reading. Null for older entries. */
  needs?: CatalogueNeed | null;
  /** Notion-style nested folder path inside its project, e.g. "Architecture/Voice". */
  folderPath?: string | null;
  /** Notion-style parent document key (`page:<id>` or `artifact:<id>`) for nested sub-pages. */
  parentKey?: string | null;
  /** Optional custom emoji/icon displayed in the sidebar & Library tree. */
  icon?: string | null;
  /** Explicit sibling ordering index inside the Notion workspace tree (ascending). */
  sortOrder?: number | null;
  priority?: CataloguePriority | null;
  key: string;
  store: CatalogueStore;
  id: string;
  title: string;
  summary: string;
  at: string;
  read: boolean;
  /** Unread: new to him, or an update of a page he read before (Latest, 05/11). Null once he read the latest version. */
  fresh: 'new' | 'updated' | null;
  /** When it first appeared: a page's first version, a document's first registration. Empty for a Learn path. */
  createdAt: string;
  /** How many times he opened it since 05/11, and when last. */
  opens: number;
  lastOpenedAt: string | null;
  /** His latest rating at the end of the page, without his words; null for none and for a private entry. Provisional as learning evidence. */
  rating: RatingSummary | null;
  url: string;
  hasVideo: boolean;
  /** This row's own ticket, for By date, the strip above the reader and the ticket sheet. */
  ticket: CatalogueTicket | null;
  /** The subject's ticket, for the subject's chip. Rows of one subject can have different tickets. */
  subjectTicket: CatalogueTicket | null;
  otherTicketRefs: string[];
  /** The pull requests a document links (`kind: "pull-request"`), in its order, each once. `ticketId` is always null: a PR opens on GitHub. */
  pullRequests: CatalogueTicket[];
  /** `sessionId` is the board id (`provider:nativeId`). */
  creator: { provider: 'claude' | 'codex' | 'gemini'; sessionId: string } | null;
  openCards: OpenCard[];
  replacedBy: string | null;
  /** Its place in its subject's reading order, from a fact. */
  order: number | null;
  /** How many cards on this page he answered: the row says so, and search reads his words. */
  answered: number;
  isLesson: boolean;
  /** Its address leaves Artifacts for Learn: a Learn path or a lesson. */
  opensInLearn: boolean;
  /** #193: the local projects that link this page. A private one shows as "Private project" on list rows. */
  localProjects?: LocalProjectRef[];
  /** #314: a document written with board_document (wiki entry, course notes). Imported documents keep their kind label. */
  native?: boolean;
}

/** Private on Today and in Work lists: a private entry, or a page a private local project links (#193). */
/** The private-space rule for one page: the career project, or a fact that marks it private. The Library and the mirror share it. */
export const privateByFacts = (project: string | null | undefined, fact: Pick<CatalogueFact, 'project' | 'private' | 'space'> | null | undefined) =>
  project === 'career' || fact?.project === 'career' || fact?.private === true || fact?.space === 'private';
/**
 * A local-only page stays on this Mac: private by its facts, linked to a private local project, or published with
 * `localOnly`. The mirror never lists, exports or records a copy of it.
 */
export const isLocalOnlyPage = (page: { project: string | null; localOnly?: boolean }, fact: Pick<CatalogueFact, 'project' | 'private' | 'space'> | null | undefined,
  localProjects?: readonly { private?: boolean }[]) => !!page.localOnly || privateByFacts(page.project, fact) || !!localProjects?.some(project => project.private);
export const isPrivateEntry = (entry: Pick<CatalogueEntry, 'space' | 'localProjects'>) => entry.space === 'private' || !!entry.localProjects?.some(project => project.private);

export interface CataloguePath { id: string; title: string; revision: string; next: string | null }
export interface CatalogueSnapshot { entries: CatalogueEntry[]; paths: CataloguePath[] }
export interface CatalogueSearchResult { key: string; score: number; snippet: string }
export interface CatalogueSearchSnapshot { results: CatalogueSearchResult[] }

/** Where a page landed, in the publish receipt. */
export interface PageFiled { space: Space; tier: Tier; subject: string; why: string; url: string }

/** A consolidated concept page, written by the Tutor from its sources. */
export const SYNTHESIS_PREFIX = 'savoir-';
export const isSynthesisDocument = (artifact: { id: string }) => artifact.id.startsWith(SYNTHESIS_PREFIX);

/**
 * A lesson: declared external material in a course, read in Learn. Work or
 * unspecified course material stays in Artifacts, and a consolidated page never is a lesson.
 */
export function isLessonDocument(artifact: { id: string; kind: string; origin?: { kind: string } | null; courseId?: string | null; courseIds?: string[] }): boolean {
  if (artifact.origin?.kind !== 'external' || isSynthesisDocument(artifact)) return false;
  return (artifact.courseIds?.length ?? 0) > 0 || Boolean(artifact.courseId) || artifact.kind === 'course';
}

const TICKET_REF = /^(?:[A-Za-z0-9_.-]+\/)?([A-Za-z0-9_.-]+)#(\d+)$/;
const ISSUE_URL = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/(?:issues|pull)\/(\d+)/;

/** "acme/atlas_app#946" and "atlas_app#946" give "atlas_app#946". A GitHub issue address too. Anything else stays as it is. */
export function normalTicketRef(ref: string): string {
  const text = ref.trim();
  const match = TICKET_REF.exec(text) ?? ISSUE_URL.exec(text);
  return match ? `${match[1].toLowerCase()}#${match[2]}` : text;
}
export const isTicketRef = (value: string) => TICKET_REF.test(value.trim());

/** A ticket title without its leading `[...]` tags, or the number a label starts with. */
export const plainTicketTitle = (title: string) => title.replace(/^(\s*\[[^\]]*\])+\s*/, '').replace(/^(?:[\w.-]+)?#\d+\s*[·:—-]?\s*/, '').trim();

const PR_EXPLAINER = /^pr-video-|(^|-)pr-?\d+($|-)/;
const WORK_NOTES = /^work notes/i;
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const isCourse = (input: CatalogueInput) => input.store === 'course' || input.legacyKind === 'course';

function primaryTicket(input: CatalogueInput, fact: CatalogueFact | null): string | null {
  const declared = fact?.ticketRef ? normalTicketRef(fact.ticketRef) : null;
  return declared ?? input.ticketRefs[0] ?? null;
}

/** A document often names no project; its ticket's repository says what it is about. */
function projectOf(input: CatalogueInput, primary: string | null): string | null {
  if (input.project) return input.project;
  return projectForRepository(primary?.split('#')[0])?.id ?? null;
}

/** Facts change facets without changing a page version. Legacy space is no longer a lens. */
export function facetsOf(input: CatalogueInput, fact: CatalogueFact | null): LibraryFacets {
  const privatePage = privateByFacts(input.project, fact);
  const declared = fact?.project ?? projectOf(input, primaryTicket(input, fact));
  const project = declared === 'none' || declared === 'learning' ? null : declared;
  const purpose = fact?.purpose ?? input.purpose ?? (isCourse(input) || input.isLesson ? 'teach' : input.isSynthesis ? 'consolidate' : null);
  const topics = privatePage ? [] : topicsOf(fact?.topics ?? input.topics);
  const origin = input.origin ?? (input.external ? 'external' as const : null);
  const shelfProject = privatePage || !declared || declared === 'none' ? null : declared;
  return { private: privatePage, project: privatePage ? null : project, shelfProject, purpose, origin, topics, domains: domainsOf(topics),
    lenses: [...lensesOf({ project, purpose, private: privatePage, origin })], lead: privatePage ? null : fact?.lead ?? null };
}

/** What the entry's own fields say, with no card and no fact. */
function ruleOf(input: CatalogueInput): { tier: Tier; kind: EntryKind; reason: ShelfReason } {
  if (input.purpose === 'status' || input.legacyKind === 'status') return { tier: 'quiet', kind: 'record', reason: 'status' };
  if (input.external) return { tier: 'main', kind: 'resource', reason: 'external' };
  if (isCourse(input) || input.isLesson || input.isSynthesis) return { tier: 'main', kind: 'course', reason: 'course' };
  if (input.purpose === 'teach') return { tier: 'main', kind: 'course', reason: 'teach' };
  if (input.purpose === 'decide') return { tier: 'fold', kind: 'decision', reason: 'decide' };
  if (input.purpose === 'consolidate') return { tier: 'main', kind: 'explanation', reason: 'consolidate' };
  if (PR_EXPLAINER.test(input.id) || PR_EXPLAINER.test(slug(input.title))) return { tier: 'fold', kind: 'explanation', reason: 'pr-explainer' };
  if (WORK_NOTES.test(input.title)) return { tier: 'fold', kind: 'explanation', reason: 'work-notes' };
  return { tier: 'main', kind: 'explanation', reason: 'explanation' };
}

function tierOf(input: CatalogueInput, fact: CatalogueFact | null): Pick<Shelf, 'tier' | 'kind' | 'reason'> {
  const rule = ruleOf(input);
  const kind = fact?.kind ?? rule.kind;
  // A replaced page leaves the lists whatever its cards ask. Its cards stay in the Inbox.
  if (fact?.replacedBy) return { tier: 'quiet', kind, reason: 'replaced' };
  // A card can always reach him, whatever a fact said before it was asked.
  if (input.openCards.length) return { tier: 'thought', kind, reason: 'card' };
  // Only an open card makes a thought: a fact cannot pin a page at the top.
  if (fact?.tier && fact.tier !== 'thought') return { tier: fact.tier, kind, reason: 'fact' };
  return { tier: rule.tier, kind, reason: fact?.kind ? 'fact' : rule.reason };
}

function subjectOf(input: CatalogueInput, fact: CatalogueFact | null, space: Space, kind: EntryKind): ShelfSubject {
  if (fact?.subjectId || fact?.subjectTitle) {
    const id = fact.subjectId ?? slug(fact.subjectTitle!);
    return { id: isTicketRef(id) ? normalTicketRef(id) : id, title: fact.subjectTitle ?? id, ticketRef: isTicketRef(id) ? normalTicketRef(id) : null };
  }
  const primary = primaryTicket(input, fact);
  if (primary) return { id: primary, title: plainTicketTitle(input.ticketTitles[primary] ?? '') || primary, ticketRef: isTicketRef(primary) ? primary : null };
  if (space === 'learning' || kind === 'course' || input.external) {
    // A course is real course material. A teach page with no course, and a consolidated concept page, are concepts.
    if (kind === 'course' && (isCourse(input) || input.isLesson)) return { id: 'courses', title: 'Courses', ticketRef: null };
    if (kind === 'resource' || input.external) return { id: 'resources', title: 'Resources you gave', ticketRef: null };
    return { id: 'concepts', title: 'Concepts', ticketRef: null };
  }
  return { id: `${space}:no-ticket`, title: 'No ticket', ticketRef: null };
}

export function shelfOf(input: CatalogueInput, fact: CatalogueFact | null): Shelf {
  const facets = facetsOf(input, fact);
  // Retained for note routing and older clients. New lists use every lens.
  const space: Space = facets.private ? 'private' : facets.lenses.includes('work') ? 'work' : facets.lenses.includes('learning') || facets.lenses.includes('resources') ? 'learning' : 'other';
  const { tier, kind, reason } = tierOf({ ...input, purpose: facets.purpose }, fact);
  return {
    space, tier, kind, reason,
    subject: subjectOf(input, fact, space, kind),
    line: fact?.answers?.trim() || fact?.customTitle?.trim() || input.title,
    startHere: fact?.startHere ?? input.purpose === 'consolidate',
  };
}

/** The subject groups no ticket and no fact named: Records alone keeps their quiet rows. */
export const isPlainSubject = (subject: Pick<ShelfSubject, 'id'>) => subject.id.endsWith(':no-ticket');

const NEW_DAYS = 14;
const DAY_MS = 24 * 3_600_000;
export const isFresh = (entry: Pick<CatalogueEntry, 'at' | 'read'>, now: number) => !entry.read && now - (Date.parse(entry.at) || 0) <= NEW_DAYS * DAY_MS;

export interface ReadNextRow { entry: CatalogueEntry; reason: 'blocker' | 'participation' | 'new'; card: OpenCard | null }

const asked = (card: OpenCard) => Date.parse(card.askedAt) || 0;

/**
 * What to read now, and it ends: open blockers, oldest first; then questions
 * for him, newest first; then new pages, newest first, at most two per subject.
 * Never private, never a record, never a lesson or a course: Inbox and Learn keep those.
 */
export function readNext(entries: CatalogueEntry[], space: Lens | 'all' | 'private', limit = 5, now = Date.now()): ReadNextRow[] {
  if (space === 'private') return [];
  const candidates = entries.filter(entry => !entry.private && entry.space !== 'private' && (space === 'all' || entry.lenses.includes(space))
    && entry.tier !== 'quiet' && !entry.isLesson && entry.kind !== 'course' && entry.store !== 'course');
  const oldest = (kind: OpenCard['stakes'][]) => (entry: CatalogueEntry) => entry.openCards.filter(card => kind.includes(card.stakes)).sort((a, b) => asked(a) - asked(b))[0] ?? null;
  const newest = (entry: CatalogueEntry) => entry.openCards.filter(card => card.stakes !== 'blocker').sort((a, b) => asked(b) - asked(a))[0] ?? null;
  const blockers = candidates.flatMap(entry => { const card = oldest(['blocker'])(entry); return card ? [{ entry, reason: 'blocker' as const, card }] : []; })
    .sort((a, b) => asked(a.card) - asked(b.card));
  const blocked = new Set(blockers.map(row => row.entry.key));
  const questions = candidates.filter(entry => !blocked.has(entry.key)).flatMap(entry => { const card = newest(entry); return card ? [{ entry, reason: 'participation' as const, card }] : []; })
    .sort((a, b) => asked(b.card) - asked(a.card));
  const perSubject = new Map<string, number>();
  const fresh = candidates.filter(entry => entry.tier === 'main' && isFresh(entry, now)).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
    .flatMap(entry => {
      const seen = perSubject.get(entry.subject.id) ?? 0;
      if (seen >= 2) return [];
      perSubject.set(entry.subject.id, seen + 1);
      return [{ entry, reason: 'new' as const, card: null }];
    });
  return [...blockers, ...questions, ...fresh].slice(0, limit);
}

/** #600: a soft-deleted HTML page or native document waiting in Library › Deleted. Nothing is erased from disk. */
export interface DeletedLibraryItem {
  kind: 'page' | 'document';
  id: string;
  key: string;
  title: string;
  summary: string | null;
  project: string | null;
  deletedAt: string;
  deletedBy: string;
  reason: string | null;
  private?: boolean;
}
