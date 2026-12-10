/**
 * Artifacts: standalone HTML pages that agents make for Owner: explanations he asked for, explanations of his resources,
 * questions that need context, and courses (see PAGE_REASONS). Old status pages stay readable.
 * Code name "pages": "artifact" already names the native course documents in shared/artifacts.ts.
 * Each publish of the same id adds a version; a version's HTML is immutable and content-addressed.
 */

/** Read-only history: what pages declared before `purpose` (29/10). New pages have none. */
export const PAGE_KINDS = ['explainer', 'status', 'decision', 'report', 'other'] as const;
export type PageKind = typeof PAGE_KINDS[number];

/*
 * Every publish declares project, purpose and origin (Owner's "go yes", 29/10).
 * A page published before then may still lack them: Knowledge shows it under "Untagged".
 */
export const PAGE_PROJECTS = ['none'] as const;
export type PageProject = string;
/** explain: how something works. teach: course material. decide: a real decision. consolidate: one page that merges several. status: where work stands. */
export const PAGE_PURPOSES = ['explain', 'teach', 'decide', 'consolidate', 'status'] as const;
export type PagePurpose = typeof PAGE_PURPOSES[number];
/** work: about Owner's own work. external: explains a video, paper or article he gave. */
export const PAGE_ORIGINS = ['work', 'external'] as const;
export type PageOrigin = typeof PAGE_ORIGINS[number];

import type { CatalogueNeed, PageFiled } from './catalogue';
import type { StatusInput } from './artifact-status';
import type { MatrixFields } from './attention-matrix';
/*
 * Why a page exists (Owner, 02/11). Every new page names one reason; a small
 * question stays a card, and a status goes in the ticket or a card.
 * asked: he asked for this explanation. resource: it explains a video, paper
 * or post he gave. question: it puts one question in context. course: the
 * Tutor's consolidation. Pages from before 02/11 have none.
 */
export const PAGE_REASONS = ['asked', 'resource', 'question', 'course'] as const;
export type PageReason = typeof PAGE_REASONS[number];

/** A page's purpose, or `status` for a page from before 29/10 whose `kind` was status. */
export function shownPurpose(page: { purpose?: PagePurpose | null; kind?: PageKind | null }): PagePurpose | null {
  return page.purpose ?? (page.kind === 'status' ? 'status' : null);
}

/** Status pages from before 02/11 stay readable, but the default list leaves them out. */
export function inDefaultList(page: { purpose?: PagePurpose | null; kind?: PageKind | null }): boolean {
  return shownPurpose(page) !== 'status';
}

/** The ticket a page is about: `repo#number` (for example `atlas_app#946`) and its title. */
export interface PageTicket { ref: string; title: string }

/** Who published a version. Reported by the caller's native identity or the CLI; not a transcript proof. */
export interface PageSource {
  provider: 'claude' | 'codex' | 'gemini' | 'cli' | 'import';
  sessionId: string | null;
  /** The local file the HTML came from, when the caller gave one. Republishing the same file adds a version. */
  path: string | null;
}

/** #409: what a page version teaches: the page as a whole, and each data-mb-step region. Library tree topic ids or aliases. */
export interface PageTeaches { page: string[]; steps: Record<string, string[]> }
export interface PageVersion {
  /** #497 phase 3: what the page assumes he already knows (tree topic ids, degrees 0 to 4). Absent when it assumes nothing. */
  assumes?: import('./concept-state').Assumes[];
  /** #409: absent on versions published before it, and when the version teaches nothing. */
  teaches?: PageTeaches;
  /** #409: what each teaches id named when this version was published, and the tree revision (server/concept-teaches.ts). */
  teachesTopics?: Record<string, { topic: string | null; tree: string | null }>;
  version: number;
  sha256: string;
  bytes: number;
  publishedAt: string;
  source: PageSource;
  note: string | null;
  /** Page kits this version names, pinned to the exact bundle served (visual standard, 30/10). */
  kits?: { name: string; sha256: string }[];
}

export interface PageSummary extends MatrixFields {
  initiative?: 'asked' | 'pushed';
  /** Author declarations; GitHub facts live in the status store. */
  status?: StatusInput;
  statusBy?: string | null;
  statusAt?: string;
  id: string;
  title: string;
  project: string;
  /** Null only on a page published before 29/10 and not yet tagged. */
  purpose: PagePurpose | null;
  /** History only; null for pages published with a purpose. */
  kind: PageKind | null;
  /** What the maker declared the page is (shared/page-notes.ts OUTPUT_KINDS). Absent when it declared nothing. */
  outputKind?: import('./page-notes').OutputKind;
  /** Shared library topics. Unknown ids are kept with a warning during migration. */
  topics: string[];
  ticket: PageTicket | null;
  /** The session that first published the page, stamped from the caller, never from an argument. */
  creator: { provider: 'claude' | 'codex' | 'gemini'; sessionId: string } | null;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
  latest: PageVersion;
  versionCount: number;
  /** Owner opened the latest version. */
  read: boolean;
  /** He opened an earlier version: an unread page is then an update, not a new page. */
  seenBefore?: boolean;
  /** Null only on a page published before 29/10 and not yet tagged. */
  origin: PageOrigin | null;
  /** Why the page exists. Null only on a page published before 02/11. */
  reason: PageReason | null;
  /** Its private copy in Claude Desktop's Artifacts, made by the mirror session; `version` is the Board version it holds. */
  desktop: { url: string; version: number; at: string } | null;
  /** The page stays on this Mac (private space, private local project, or published with localOnly). Set by the Board routes. */
  localOnly?: boolean;
  /** A local-only page with an older claude.ai copy: the record is kept and never updated. */
  desktopStale?: 'local-only';
}

export interface PageStep { id: string; title: string; hash: string; blocks?: string[]; updatedAt?: string }

export interface PageDetail extends PageSummary {
  /** #193: the local projects that link this page (`GET /api/pages/:id` only). */
  localProjects?: import('./work-projects').LocalProjectRef[];
  /** #458: the projects and pages that link this page (« Lié depuis »; `GET /api/pages/:id` only). */
  linkedFrom?: import('./work-projects').LinkedFrom[];
  readVersion?: number | null;
  /**
   * #450: the version the reader compares with, and when he read it: the version he had read before the versions he
   * opened and has not finished (it stays until he reaches the end of the page or marks it read), else `readVersion`.
   * Null when he never read the page. The reader marks each section added or changed since « Nouveau depuis ta lecture du <date> ».
   */
  since?: { version: number; at: string | null } | null;
  steps?: Record<number, PageStep[]>;
  versions: (PageVersion & { contentUrl: string | null })[];
}

/** The board id of the session that wrote a version (`provider:nativeId`), or null. Imported pages came from Claude scratchpads. */
export function pageAuthor(source: PageSource): { sessionId: string; provider: 'claude' | 'codex' | 'gemini' } | null {
  if (!source.sessionId || source.provider === 'cli') return null;
  const provider = source.provider === 'codex' || source.provider === 'gemini' ? source.provider : 'claude';
  return { sessionId: `${provider}:${source.sessionId}`, provider };
}

/** The board id of the page's creator (`provider:nativeId`), for the author button and the creator filter. */
export function pageCreator(page: Pick<PageSummary, 'creator'>): { sessionId: string; provider: 'claude' | 'codex' | 'gemini' } | null {
  return page.creator ? { sessionId: `${page.creator.provider}:${page.creator.sessionId}`, provider: page.creator.provider } : null;
}

export interface PagePublishInput extends MatrixFields {
  status?: StatusInput;
  /** What this page needs from Owner. Omission preserves its current declaration. */
  initiative?: 'asked' | 'pushed';
  needs?: CatalogueNeed;
  id?: string;
  title: string;
  html: string;
  project: PageProject;
  purpose: PagePurpose;
  origin: PageOrigin;
  topics?: string[];
  ticket?: PageTicket;
  summary?: string;
  note?: string;
  /** The question this page answers, in under 15 words. It becomes the row. Kept apart from the page version. */
  answers?: string;
  /** The id of the page this one replaces. That page leaves the lists and links here. */
  replaces?: string;
  /** Required for a new page. See PAGE_REASONS. */
  reason?: PageReason;
  /** reason question: the card that asks the question, when it exists already. */
  card?: string;
  /** A new page on the same ticket as a page with a close title or topic. Only when it is truly another topic. */
  newTopic?: boolean;
}

export interface PagePublishReceipt {
  attention?: { status: 'accepted' | 'deferred'; requested: CatalogueNeed; needs: CatalogueNeed; day: string; limit: number; message: string };
  id: string;
  version: number;
  /** False when the HTML was identical to the latest version: no new version was made. */
  changed: boolean;
  url: string;
  /** Missing or unknown shared topics, a missing `answers`, or a `replaces` with no page. Warnings, never a refusal. */
  warnings?: string[];
  /** Where the page landed in Artifacts, and why. */
  filed?: PageFiled;
}
