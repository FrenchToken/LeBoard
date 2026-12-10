import { pageOutline, pageTeaches } from './page-outline';
import { AssumesSchema, assumesProblem } from './concept-assumes';
import { carryTopics, pageTeachesIds, type TeachesContext } from './concept-teaches';
import type { PageStep } from '../shared/pages';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { OUTPUT_KINDS, OUTPUT_KIND_UNKNOWN, isOutputKind, type OutputKind } from '../shared/page-notes';
import { publishPolicy, REASON_INVALID, type PolicyContext } from './page-policy';
import { StatusInputSchema } from './artifact-status-schema';
import { injectKits, kitBundle, kitNames, type KitBundle } from '../shared/page-kits';
import { PAGE_KINDS, PAGE_ORIGINS, PAGE_PURPOSES, PAGE_REASONS, type PageDetail, type PageSource, type PageSummary, type PageTicket, type PageVersion, type PageTeaches, type PagePublishReceipt } from '../shared/pages';
import { topicWarnings } from '../shared/artifact-library';
import { CATALOGUE_NEEDS } from '../shared/catalogue';
import { IMPORTANCE, LEARNING, matrixValues, type MatrixFields } from '../shared/attention-matrix';

/** Artifacts: agent HTML pages for Owner. An index file and one immutable file per distinct HTML. */
export class PageError extends Error {
  /** `detail` is the message an agent reads to fix its call; without it, the message is the code. */
  constructor(readonly code: string, readonly status: 400 | 404 | 409 | 413 = 400, detail?: string) { super(detail ?? code); }
}

export const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, 'Use lowercase letters, digits and hyphens.');

/** A refusal names the field and every allowed value, so the agent fixes it in one retry. */
const oneOf = <T extends readonly [string, ...string[]]>(field: string, values: T) =>
  z.enum(values, { error: () => `${field} is required and must be one of: ${values.join(', ')}.` });
const topic = z.string().trim().toLowerCase().min(1).max(160);
/** #409: a Library tree topic id or alias (the format of server/library-schema.ts). */
const conceptRef = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/);
const TeachesSchema = z.object({ page: z.array(z.string()), steps: z.record(z.string(), z.array(z.string())) }).strict();
const TopicMapSchema = z.record(z.string(), z.object({ topic: z.string().nullable(), tree: z.string().nullable() }).strict());
const TicketSchema = z.object({
  ref: z.string().trim().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)?#\d+$/, 'ticket.ref must be repo#number, for example atlas_app#946.'),
  title: z.string().trim().min(1).max(180),
}).strict();

export const PagePublishSchema = z.strictObject({
  importance: z.enum(IMPORTANCE).optional(), learning: z.enum(LEARNING).optional(),
  initiative: z.enum(['asked', 'pushed']).optional(),
  status: StatusInputSchema.optional(),
  needs: z.enum(CATALOGUE_NEEDS).optional(),
  id: slug.optional(),
  title: z.string().trim().min(1).max(180),
  html: z.string().min(1),
  project: slug,
  purpose: oneOf('purpose', PAGE_PURPOSES),
  origin: oneOf('origin', PAGE_ORIGINS),
  topics: z.array(topic).max(12).default([]),
  // #409: the Library tree topics the page teaches as a whole; checked by the publish route. Omitted: the last version's.
  teaches: z.array(conceptRef).max(12).optional(),
  // #497 phase 3: what the page assumes he already knows (checked against the tree). Omitted: the last version's; [] clears it.
  assumes: AssumesSchema.optional(),
  // What the page is, for routing his feedback (shared/page-notes.ts OUTPUT_KINDS). Checked by outputKindProblem so an unknown value gets OUTPUT_KIND_UNKNOWN. Omitted: the last value stays.
  outputKind: z.string().max(40).optional(),
  ticket: TicketSchema.optional(),
  summary: z.string().trim().max(500).optional(),
  note: z.string().trim().max(300).optional(),
  // Facts about the page, not the page: the publish route writes them apart, and they never reach a version.
  answers: z.string().trim().min(1).max(140, 'answers: at most 140 characters, the question this page answers.').optional(),
  replaces: slug.optional(),
  // Why the page exists (02/11). The publish route requires it for a new page; see server/page-policy.ts.
  reason: z.enum(PAGE_REASONS, { error: () => REASON_INVALID }).optional(),
  card: z.string().trim().min(1).max(160).optional(),
  newTopic: z.boolean().optional(),
  // The page stays on this Mac: the mirror never copies it. Only the caller that set it can unset it.
  localOnly: z.boolean().optional(),
}, { error: (issue: { code?: string; keys?: string[] }) => issue.code === 'unrecognized_keys'
  ? `Unknown field: ${(issue.keys ?? []).join(', ')}. kind and tags were replaced by purpose and topics; the session comes from the caller.` : undefined });

/** The fields a reviewed retag may set on a page published before 29/10. It adds no version. */
export const PageRetagSchema = z.object({
  id: slug,
  project: slug,
  purpose: oneOf('purpose', PAGE_PURPOSES),
  origin: oneOf('origin', PAGE_ORIGINS),
  topics: z.array(topic).max(12).optional(),
  ticket: TicketSchema.optional(),
  creator: z.object({ provider: z.enum(['claude', 'codex', 'gemini']), sessionId: z.string().min(1).max(200) }).strict().optional(),
}).strict();
export type PagePublish = z.input<typeof PagePublishSchema>;

const StepSchema = z.object({ id: z.string(), title: z.string(), hash: z.string(), blocks: z.array(z.string()).optional(), updatedAt: z.string().optional() }).strict();
const VersionSchema = z.object({ outline: z.array(StepSchema).optional(), assumes: AssumesSchema.optional(), teaches: TeachesSchema.optional(), teachesTopics: TopicMapSchema.optional(), version: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative(),
  publishedAt: z.string(), source: z.object({ provider: z.enum(['claude', 'codex', 'gemini', 'cli', 'import']), sessionId: z.string().nullable(), path: z.string().nullable() }).strict(), note: z.string().nullable(),
  kits: z.array(z.object({ name: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).optional() }).strict();
/** The private claude.ai copy of a page, made by the mirror session: its URL and the Board version it holds. */
const DesktopSchema = z.object({ url: z.string().regex(/^https:\/\/claude\.ai\/(code\/)?artifact\/[A-Za-z0-9_-]+$/, 'url must be a claude.ai artifact link.'), version: z.number().int().positive(), at: z.string() }).strict();
const CreatorSchema = z.object({ provider: z.enum(['claude', 'codex', 'gemini']), sessionId: z.string() }).strict();
// Pages written before 29/10 have kind and tags and no purpose; they stay readable as they are.
const IndexSchema = z.object({ schema: z.literal(1), pages: z.array(z.object({ id: slug, title: z.string(), project: slug,
  importance: z.enum(IMPORTANCE).optional(), learning: z.enum(LEARNING).optional(),
  kind: z.enum(PAGE_KINDS).nullable().optional(), purpose: z.enum(PAGE_PURPOSES).nullable().optional(), tags: z.array(slug).optional(), topics: z.array(topic).optional(),
  ticket: TicketSchema.nullable().optional(), creator: CreatorSchema.nullable().optional(),
  summary: z.string().nullable(), createdAt: z.string(), versions: z.array(VersionSchema).min(1), readVersion: z.number().int().positive().nullable().optional(), origin: z.enum(PAGE_ORIGINS).nullable().optional(),
  initiative: z.enum(['asked', 'pushed']).optional(),
  reason: z.enum(PAGE_REASONS).nullable().optional(), outputKind: z.enum(OUTPUT_KINDS).nullable().optional(),
  desktop: DesktopSchema.nullable().optional(), status: StatusInputSchema.optional(), statusBy: z.string().nullable().optional(), statusAt: z.string().optional() }).strict()) }).strict();

interface Entry extends MatrixFields {
  initiative?: 'asked' | 'pushed';
  status?: PageSummary['status'];
  statusBy?: string | null;
  statusAt?: string;
  id: string; title: string; project: string; kind?: PageSummary['kind']; purpose?: PageSummary['purpose']; tags?: string[]; topics?: string[];
  ticket?: PageTicket | null; creator?: PageSummary['creator']; summary: string | null; createdAt: string; versions: (PageVersion & { outline?: PageStep[] })[];
  readVersion?: number | null; origin?: PageSummary['origin']; reason?: PageSummary['reason']; outputKind?: OutputKind | null; desktop?: z.infer<typeof DesktopSchema> | null;
}

/** The caller as creator: a Claude or Codex session. An import or a CLI run without a session names nobody. */
function creatorOf(source: PageSource): PageSummary['creator'] {
  if (!source.sessionId || source.provider === 'cli' || source.provider === 'import') return null;
  return { provider: source.provider, sessionId: source.sessionId };
}
const topicsOf = (entry: Entry) => entry.topics ?? entry.tags ?? [];
/** #409 D: how a topic joined a page (topics-since.json). */
interface TopicJoin { version: number; withVersion: boolean; at: string }
/** #409: a version's teaches, or undefined when it teaches nothing (old versions have none either). */
function teachesOf(page: string[], steps: Record<string, string[]>): PageTeaches | undefined {
  const unique = [...new Set(page)];
  return unique.length || Object.keys(steps).length ? { page: unique, steps } : undefined;
}
const key = (teaches: PageTeaches | undefined) => JSON.stringify(teaches ? { page: [...teaches.page].sort(), steps: Object.keys(teaches.steps).sort().map(step => [step, [...teaches.steps[step]].sort()]) } : null);
interface Index { schema: 1; pages: Entry[] }

/** #600: soft-delete record for one HTML page, stored in deletions.json beside index.json (keeps index.json rollback-safe). */
export interface PageDeletionRecord { deletedAt: string; deletedBy: string; reason: string | null }
export interface PageDeletionLogEntry { id: string; pageId: string; action: 'delete' | 'restore'; actor: string; at: string; reason: string | null }
interface PageDeletionsFile { deleted: Record<string, PageDeletionRecord>; log: PageDeletionLogEntry[] }

export function slugify(title: string): string {
  const base = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return base || 'page';
}

export class PageStore {
  readonly dir: string;
  private readonly indexPath: string;
  /** Set by the content server: the separate origin that serves the HTML in a sandbox. */
  contentOrigin: string | null = null;
  private outlines = new Map<string, PageStep[]>();
  private outline(version: PageVersion & { outline?: PageStep[] }): PageStep[] {
    if (version.outline) return version.outline;
    let steps = this.outlines.get(version.sha256);
    if (!steps) { steps = pageOutline(readFileSync(this.blobPath(version.sha256), 'utf8')); this.outlines.set(version.sha256, steps); }
    return steps;
  }

  constructor(dataDir: string, private readonly kits: (name: string) => KitBundle | null = name => kitBundle(name), private readonly projects?: readonly {id:string}[]) {
    this.dir = join(dataDir, 'pages');
    this.indexPath = join(this.dir, 'index.json');
  }

  /** Only a missing index starts empty. An unreadable or unknown index is refused, never overwritten. */
  private checkProject(project: string): void {
    if (this.projects && project !== 'none' && !this.projects.some(item => item.id === project)) throw new PageError('PAGE_INVALID', 400, 'Choose a configured project.');
  }
  private indexCache: { stamp: string; value: Index } | null = null;
  private deletionsCache: { stamp: string; value: PageDeletionsFile } | null = null;
  private listCache: { stamp: string; value: PageSummary[] } | null = null;
  private deletedListCache: { stamp: string; value: (PageSummary & { deletedAt: string; deletedBy: string; deleteReason: string | null })[] } | null = null;

  private fileStamp(path: string): string {
    try {
      const s = statSync(path, { bigint: true });
      return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw error;
    }
  }

  /** Fast filesystem stamp of index.json + deletions.json for downstream read caches. */
  stamp(): string {
    return `${this.fileStamp(this.indexPath)}|${this.fileStamp(this.deletionsFile())}`;
  }

  private read(): Index {
    const stamp = this.fileStamp(this.indexPath);
    if (this.indexCache?.stamp === stamp) return this.indexCache.value;
    if (stamp === 'missing') {
      const empty: Index = { schema: 1, pages: [] };
      this.indexCache = { stamp, value: empty };
      return empty;
    }
    let text: string;
    try { text = readFileSync(this.indexPath, 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, pages: [] }; throw error; }
    try {
      const parsed = IndexSchema.parse(JSON.parse(text)) as Index;
      this.indexCache = { stamp, value: parsed };
      return parsed;
    }
    catch { throw new PageError('PAGE_INDEX_INVALID', 409); }
  }

  /** Deep copy for write paths that mutate entries before calling write(). */
  private readMutable(): Index {
    return structuredClone(this.read());
  }

  private write(index: Index) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.indexPath}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, JSON.stringify(index, null, 1) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temporary, this.indexPath); }
    finally { try { unlinkSync(temporary); } catch { /* Already renamed. */ } }
    this.indexCache = { stamp: this.fileStamp(this.indexPath), value: index };
    this.listCache = null;
    this.deletedListCache = null;
  }

  private blobPath(sha: string) { return join(this.dir, 'blobs', `${sha}.html`); }

  private summary(entry: Entry): PageSummary {
    const { outline: ignored, ...latest } = entry.versions[entry.versions.length - 1];
    return { ...matrixValues(entry), ...(entry.initiative ? { initiative: entry.initiative } : {}), id: entry.id, title: entry.title, project: entry.project, purpose: entry.purpose ?? null, kind: entry.kind ?? null, topics: topicsOf(entry),
      ...(entry.status ? { status: entry.status, statusBy: entry.statusBy ?? null, statusAt: entry.statusAt } : {}),
      ticket: entry.ticket ?? null, creator: entry.creator ?? null, summary: entry.summary,
      createdAt: entry.createdAt, updatedAt: latest.publishedAt, latest, versionCount: entry.versions.length,
      read: (entry.readVersion ?? 0) >= latest.version, seenBefore: (entry.readVersion ?? 0) > 0, origin: entry.origin ?? null, reason: entry.reason ?? null, ...(entry.outputKind ? { outputKind: entry.outputKind } : {}), desktop: entry.desktop ?? null };
  }

  private deletionsFile() { return join(this.dir, 'deletions.json'); }
  private readDeletions(): PageDeletionsFile {
    const stamp = this.fileStamp(this.deletionsFile());
    if (this.deletionsCache?.stamp === stamp) return this.deletionsCache.value;
    let value: PageDeletionsFile = { deleted: {}, log: [] };
    if (stamp !== 'missing') {
      try {
        const parsed = JSON.parse(readFileSync(this.deletionsFile(), 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const deleted = parsed.deleted && typeof parsed.deleted === 'object' && !Array.isArray(parsed.deleted) ? parsed.deleted : {};
          const log = Array.isArray(parsed.log) ? parsed.log : [];
          value = { deleted, log };
        }
      } catch { /* No deletions yet. */ }
    }
    this.deletionsCache = { stamp, value };
    return value;
  }
  private readDeletionsMutable(): PageDeletionsFile {
    return structuredClone(this.readDeletions());
  }
  private writeDeletions(data: PageDeletionsFile) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = `${this.deletionsFile()}.${randomUUID()}.tmp`;
    try { writeFileSync(file, JSON.stringify(data, null, 1) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(file, this.deletionsFile()); }
    finally { try { unlinkSync(file); } catch { /* Already renamed. */ } }
    this.deletionsCache = { stamp: this.fileStamp(this.deletionsFile()), value: data };
    this.listCache = null;
    this.deletedListCache = null;
  }
  isDeleted(id: string): boolean { return Boolean(this.readDeletions().deleted[id]); }
  deletedInfo(id: string): PageDeletionRecord | null { return this.readDeletions().deleted[id] ?? null; }

  list(): PageSummary[] {
    const stamp = this.stamp();
    if (this.listCache?.stamp === stamp) return [...this.listCache.value];
    const deleted = this.readDeletions().deleted;
    const value = this.read().pages.filter(entry => !deleted[entry.id]).map(entry => this.summary(entry)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    this.listCache = { stamp, value };
    return [...value];
  }

  listDeleted(): (PageSummary & { deletedAt: string; deletedBy: string; deleteReason: string | null })[] {
    const stamp = this.stamp();
    if (this.deletedListCache?.stamp === stamp) return [...this.deletedListCache.value];
    const deleted = this.readDeletions().deleted;
    const value = this.read().pages
      .filter(entry => Boolean(deleted[entry.id]))
      .map(entry => {
        const info = deleted[entry.id]!;
        return { ...this.summary(entry), deletedAt: info.deletedAt, deletedBy: info.deletedBy, deleteReason: info.reason ?? null };
      })
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    this.deletedListCache = { stamp, value };
    return [...value];
  }

  /** #600: soft-delete a page (hidden from every list, search, and Learn ref; blobs & index untouched on disk). */
  deletePage(id: string, actor: string, reason?: string | null): { page: PageSummary; deletedAt: string; deletedBy: string; reason: string | null; alreadyDeleted: boolean } {
    const entry = this.read().pages.find(page => page.id === id);
    if (!entry) throw new PageError('PAGE_NOT_FOUND', 404);
    const data = this.readDeletionsMutable();
    const existing = data.deleted[id];
    if (existing) return { page: this.summary(entry), ...existing, alreadyDeleted: true };
    const at = new Date().toISOString();
    const trimmed = reason?.trim() ? reason.trim().slice(0, 800) : null;
    const record: PageDeletionRecord = { deletedAt: at, deletedBy: actor, reason: trimmed };
    data.deleted[id] = record;
    data.log.push({ id: randomUUID(), pageId: id, action: 'delete', actor, at, reason: trimmed });
    this.writeDeletions(data);
    return { page: this.summary(entry), ...record, alreadyDeleted: false };
  }

  /** #600: restore a soft-deleted page and log the restore. */
  restorePage(id: string, actor: string, reason?: string | null): { page: PageSummary; restoredAt: string; restoredBy: string; reason: string | null; alreadyActive: boolean } {
    const entry = this.read().pages.find(page => page.id === id);
    if (!entry) throw new PageError('PAGE_NOT_FOUND', 404);
    const data = this.readDeletionsMutable();
    const at = new Date().toISOString();
    const trimmed = reason?.trim() ? reason.trim().slice(0, 800) : null;
    if (!data.deleted[id]) return { page: this.summary(entry), restoredAt: at, restoredBy: actor, reason: trimmed, alreadyActive: true };
    delete data.deleted[id];
    data.log.push({ id: randomUUID(), pageId: id, action: 'restore', actor, at, reason: trimmed });
    this.writeDeletions(data);
    return { page: this.summary(entry), restoredAt: at, restoredBy: actor, reason: trimmed, alreadyActive: false };
  }

  deletionLog(pageId?: string): PageDeletionLogEntry[] {
    const log = this.readDeletions().log;
    return pageId ? log.filter(entry => entry.pageId === pageId) : log;
  }

  get(id: string, options?: { includeDeleted?: boolean }): PageDetail {
    const entry = this.read().pages.find(page => page.id === id);
    if (!entry || (!options?.includeDeleted && this.isDeleted(id))) throw new PageError('PAGE_NOT_FOUND', 404);
    const steps: Record<number, PageStep[]> = {};
    for (const version of entry.versions) {
      const previous = steps[version.version - 1];
      steps[version.version] = this.outline(version).map(step => ({ ...step, updatedAt: step.updatedAt ?? (previous?.find(old => old.id === step.id && old.hash === step.hash)?.updatedAt ?? version.publishedAt) }));
    }
    return { ...this.summary(entry), readVersion: entry.readVersion ?? null, since: this.sinceOf(id, entry.readVersion), steps, versions: entry.versions.map(({ outline: ignored, ...version }) => ({ ...version,
      contentUrl: this.contentOrigin ? `${this.contentOrigin}/pages/${encodeURIComponent(id)}/${version.version}` : null })).reverse() };
  }

  /**
   * #350: when he last opened each page (lastSeen), in its own file beside the index. The index schema is strict, and an
   * older Board refuses an index with a field it does not know; a separate file keeps a rollback safe.
   */
  private seenFile() { return join(this.dir, 'seen.json'); }
  private seen(): Record<string, string> {
    try { const value = JSON.parse(readFileSync(this.seenFile(), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch { return {}; }
  }
  seenAt(id: string): string | null { const at = this.seen()[id]; return typeof at === 'string' ? at : null; }
  /**
   * #450: what he read and when, in its own file beside the index (the rollback reason of seen.json):
   * `{ [page id]: { at: { [version]: ISO time he first read it }, since: { version, at } | null } }`.
   * `since` is the version he had read before the versions he has opened but not finished: it stays while he reads (a
   * tab switch, a reload, a return), and goes when he reaches the end of the page or marks it read (`caughtUp`).
   * A read before this file existed falls back to seen.json for its time.
   */
  private readsFile() { return join(this.dir, 'reads.json'); }
  private reads(): Record<string, { at?: Record<string, string>; since?: { version: number; at: string | null } | null }> {
    try { const value = JSON.parse(readFileSync(this.readsFile(), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch { return {}; }
  }
  private writeReads(reads: ReturnType<PageStore['reads']>) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = `${this.readsFile()}.${randomUUID()}.tmp`;
    try { writeFileSync(file, JSON.stringify(reads) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(file, this.readsFile()); }
    finally { try { unlinkSync(file); } catch { /* Already renamed. */ } }
  }
  readAt(id: string, version: number): string | null {
    const at = this.reads()[id]?.at?.[String(version)];
    return typeof at === 'string' ? at : this.seenAt(id);
  }
  /** #450: the version the reader compares with ("new since you read it on …"), or null when he never read the page. */
  private sinceOf(id: string, readVersion: number | null | undefined): { version: number; at: string | null } | null {
    const since = this.reads()[id]?.since;
    if (since && Number.isInteger(since.version) && since.version > 0) return { version: since.version, at: typeof since.at === 'string' ? since.at : null };
    return readVersion ? { version: readVersion, at: this.readAt(id, readVersion) } : null;
  }
  /**
   * #449: the pages he opened at a newer version and has not read to the end (`since` is kept until he catches up):
   * « Reprendre où tu t'es arrêté » on Today. `at`: when he opened the version he is reading.
   */
  unfinished(): { id: string; title: string; version: number; since: number; at: string }[] {
    const reads = this.reads(), pages = new Map(this.read().pages.map(page => [page.id, page]));
    return Object.entries(reads).flatMap(([id, mark]) => {
      const entry = pages.get(id), since = mark?.since;
      if (!entry || !since || !Number.isInteger(since.version) || !entry.readVersion || entry.readVersion <= since.version) return [];
      const at = mark.at?.[String(entry.readVersion)] ?? this.seenAt(id);
      return at ? [{ id, title: entry.title, version: entry.readVersion, since: since.version, at }] : [];
    });
  }
  /** #450: he reached the end of the page or marked it read: what he opened is read, and the marks go. */
  caughtUp(id: string, version: number): { since: { version: number; at: string | null } | null } {
    const entry = this.read().pages.find(page => page.id === id);
    if (!entry || !entry.versions.some(v => v.version === version)) throw new PageError('PAGE_NOT_FOUND', 404);
    const reads = this.reads();
    if (reads[id]?.since && (entry.readVersion ?? 0) <= version) { reads[id] = { ...reads[id], since: null }; this.writeReads(reads); }
    return { since: this.sinceOf(id, entry.readVersion) };
  }

  /**
   * #409 D: when each topic joined each page, in its own file beside the index (same rollback reason as seen.json).
   * Topics accumulate across versions without a history; this file says, per topic added by a republish, the version
   * that was current once it joined (`version`), whether that publish made this version (`withVersion`), and the time.
   * A reading names a topic by version, never by time alone: a reading of a later version, or of that version when the
   * publish made it; a metadata-only join counts only for a page record of that version opened strictly after it.
   * Only an accepted publish writes it, just before the index. A retag is not a publish and leaves it alone (scripts/
   * retag-pages.ts reviews tags of pages from before 29/10). A topic with no entry was on the page from its first
   * version (or came by retag): any reading names it.
   */
  private topicsSinceFile() { return join(this.dir, 'topics-since.json'); }
  private topicsSince(): Record<string, Record<string, TopicJoin>> {
    try { const value = JSON.parse(readFileSync(this.topicsSinceFile(), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch { return {}; }
  }
  private dateTopics(id: string, added: readonly string[], join: TopicJoin) {
    if (!added.length) return;
    const all = this.topicsSince(), mine = { ...(all[id] ?? {}) };
    for (const topic of added) mine[topic] = join;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.topicsSinceFile()}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, JSON.stringify({ ...all, [id]: mine }) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temporary, this.topicsSinceFile()); }
    finally { try { unlinkSync(temporary); } catch { /* Already renamed. */ } }
  }
  /**
   * #409 D: what the read model needs to place an old reading, read only: each version's teaches ids, how each topic
   * joined the page, and the read version. seen.json is not read: it keeps a time without the version read.
   */
  readMarks(): { id: string; topics: ({ id: string } & TopicJoin)[]; versions: { version: number; teaches: string[] }[]; readVersion: number | null }[] {
    const since = this.topicsSince();
    return this.read().pages.map(entry => {
      const first: TopicJoin = { version: entry.versions[0]?.version ?? 1, withVersion: true, at: entry.createdAt };
      return { id: entry.id,
        topics: topicsOf(entry).map(topic => { const join = since[entry.id]?.[topic]; return { id: topic, ...(join && typeof join === 'object' && Number.isInteger(join.version) ? join : first) }; }),
        versions: entry.versions.map(version => ({ version: version.version, teaches: version.teaches ? pageTeachesIds(version.teaches) : [] })),
        readVersion: entry.readVersion ?? null };
    });
  }

  /**
   * Pages published with `localOnly`, in their own file beside the index (same rollback reason as seen.json).
   * `by` is the caller that set it: only that caller can unset it. An unreadable file keeps every page local.
   */
  private localOnlyFile() { return join(this.dir, 'local-only.json'); }
  private localOnlyMap(): Record<string, { by: string | null; at: string }> | null {
    let text: string;
    try { text = readFileSync(this.localOnlyFile(), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; return null; }
    try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; }
    catch { return null; }
  }
  /** True when the page was published with `localOnly`. An unreadable marker file counts as true for every page. */
  declaredLocalOnly(id: string): boolean { const map = this.localOnlyMap(); return map === null || Object.hasOwn(map, id); }
  /** #458 round 3: the same test for many pages, with one read of the marker file. */
  declaredLocalOnlyCheck(): (id: string) => boolean { const map = this.localOnlyMap(); return id => map === null || Object.hasOwn(map, id); }
  private writeLocalOnly(map: Record<string, { by: string | null; at: string }>) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.localOnlyFile()}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, JSON.stringify(map) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temporary, this.localOnlyFile()); }
    finally { try { unlinkSync(temporary); } catch { /* Already renamed. */ } }
  }

  /** Opening a version marks the page read up to it. A later version makes it unread again. */
  markRead(id: string, version: number): PageSummary {
    const index = this.readMutable();
    const entry = index.pages.find(page => page.id === id);
    if (!entry || !entry.versions.some(v => v.version === version)) throw new PageError('PAGE_NOT_FOUND', 404);
    if ((entry.readVersion ?? 0) < version) {
      const before = entry.readVersion ?? 0;
      entry.readVersion = version; this.write(index);
      // #450: the version he had read stays the reader's « since » until he catches up; a second unfinished opening keeps it.
      const reads = this.reads(), page = reads[id] && typeof reads[id] === 'object' ? reads[id] : {};
      const since = page.since ?? (before > 0 ? { version: before, at: this.readAt(id, before) } : null);
      reads[id] = { ...page, at: { ...page.at, [String(version)]: new Date().toISOString() }, since };
      this.writeReads(reads);
    }
    // #350: lastSeen reads when he last opened the page, not only how far he read it.
    const seen = { ...this.seen(), [id]: new Date().toISOString() }, temporary = `${this.seenFile()}.${randomUUID()}.tmp`;
    try { writeFileSync(temporary, JSON.stringify(seen) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temporary, this.seenFile()); }
    finally { try { unlinkSync(temporary); } catch { /* Already renamed. */ } }
    return this.summary(entry);
  }

  /** The mirror session records the claude.ai copy of one version. A copy of an older version never replaces a newer one. */
  setDesktop(raw: unknown, now = new Date(), localOnly: (page: { id: string; project: string }) => boolean = page => this.declaredLocalOnly(page.id)): PageSummary {
    const input = z.object({ id: slug, version: z.number().int().positive(), url: DesktopSchema.shape.url }).strict().parse(raw);
    const index = this.readMutable();
    const entry = index.pages.find(page => page.id === input.id);
    if (!entry || !entry.versions.some(v => v.version === input.version)) throw new PageError('PAGE_NOT_FOUND', 404);
    // A local-only page is never copied: an older record stays as it is and is never updated.
    if (localOnly(entry)) throw new PageError('PAGE_LOCAL_ONLY', 409, 'PAGE_LOCAL_ONLY: this page stays on this Mac. The mirror never copies it.');
    if (entry.desktop && entry.desktop.url !== input.url) throw new PageError('PAGE_DESKTOP_URL_CHANGED', 409);
    if (!entry.desktop || entry.desktop.version <= input.version) { entry.desktop = { url: input.url, version: input.version, at: now.toISOString() }; this.write(index); }
    return this.summary(entry);
  }

  /** The HTML of one version, for the content origin only. */
  html(id: string, version: number): Buffer {
    const entry = this.read().pages.find(page => page.id === id);
    const found = entry?.versions.find(v => v.version === version);
    if (!found) throw new PageError('PAGE_NOT_FOUND', 404);
    return readFileSync(this.blobPath(found.sha256));
  }

  /** #458: a version's HTML by its sha256 (the backlinks index reads every latest version once, without the index). */
  blob(sha256: string): Buffer {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new PageError('PAGE_NOT_FOUND', 404);
    return readFileSync(this.blobPath(sha256));
  }

  /** The HTML as the Board serves it: each kit marker replaced by the bundle pinned at publish, never a newer one. */
  served(id: string, version: number): string {
    const entry = this.read().pages.find(page => page.id === id);
    const found = entry?.versions.find(v => v.version === version);
    if (!found) throw new PageError('PAGE_NOT_FOUND', 404);
    const html = readFileSync(this.blobPath(found.sha256), 'utf8');
    const bundles = new Map((found.kits ?? []).flatMap(kit => { try { return [[kit.name, readFileSync(this.blobPath(kit.sha256), 'utf8')] as const]; } catch { return []; } }));
    return injectKits(html, bundles);
  }

  /** Store a blob once, by its hash. */
  private keep(sha: string, bytes: Buffer) {
    const path = this.blobPath(sha);
    if (existsSync(path)) return;
    mkdirSync(join(this.dir, 'blobs'), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' }); renameSync(temporary, path);
  }

  /** #409: the tree read a version's teaches are resolved with, when the caller gives none (server/page-guard.ts). */
  teachesTree?: () => TeachesContext;
  /** #409: the teaches and region checks of every publish (server/page-guard.ts). Without it, a page that teaches is refused. */
  teachesGuard?: (check: { html: string; teaches?: string[]; target: string | null; prior: PageVersion | null; tree: TeachesContext }) => { code: string; error: string } | null;
  /** The page a publish with this id and source would update, and its latest version; null for a new page. */
  latestFor(id: string | undefined, source: PageSource): { id: string; latest: PageVersion } | null {
    const entry = this.target(this.read(), id, source);
    return entry ? { id: entry.id, latest: entry.versions[entry.versions.length - 1] } : null;
  }
  /** The page a publish updates: the same id, else the page last published from the same file path. */
  private target(index: Index, id: string | undefined, source: PageSource): Entry | undefined {
    return id ? index.pages.find(page => page.id === id)
      : source.path ? index.pages.find(page => page.versions[page.versions.length - 1].source.path === source.path) : undefined;
  }

  /**
   * An agent publish (MCP tool, CLI, HTTP route): the Artifacts rules of 02/11 first, then the publish.
   * A refusal writes nothing. Warnings go back to the agent.
   */
  publishChecked(raw: PagePublish, source: PageSource, context: Omit<PolicyContext, 'source'>, now = new Date(), tree?: TeachesContext): PagePublishReceipt {
    const input = PagePublishSchema.parse(raw);
    if (input.outputKind !== undefined && !isOutputKind(input.outputKind)) throw new PageError('OUTPUT_KIND_UNKNOWN', 400, OUTPUT_KIND_UNKNOWN);
    this.checkProject(input.project);
    const index = this.read();
    const verdict = publishPolicy(input, this.target(index, input.id, source), index.pages, { ...context, source });
    if ('refusal' in verdict) throw new PageError(verdict.refusal.code, verdict.refusal.status, verdict.refusal.message);
    const receipt = this.publish(raw, source, now, tree);
    return verdict.warnings.length ? { ...receipt, warnings: [...(receipt.warnings ?? []), ...verdict.warnings] } : receipt;
  }

  /**
   * Same id: a new version, unless the HTML equals the latest one. No id: the artifact last published
   * from the same file path (as Claude Code's Artifact tool does), else a new id derived from the title.
   */
  publish(raw: PagePublish, source: PageSource, now = new Date(), tree?: TeachesContext): PagePublishReceipt {
    const input = PagePublishSchema.parse(raw);
    if (input.outputKind !== undefined && !isOutputKind(input.outputKind)) throw new PageError('OUTPUT_KIND_UNKNOWN', 400, OUTPUT_KIND_UNKNOWN);
    this.checkProject(input.project);
    const bytes = Buffer.from(input.html, 'utf8');
    if (bytes.length > MAX_PAGE_BYTES) throw new PageError('PAGE_TOO_LARGE', 413);
    const sha = createHash('sha256').update(bytes).digest('hex');
    // A page that names a kit pins the bundle installed now; an unknown kit is refused, never served empty.
    const kits = kitNames(input.html).map(name => {
      const bundle = this.kits(name);
      if (!bundle) throw new PageError(`PAGE_KIT_UNKNOWN: ${name}. Use data-board-kit="figure@1".`, 400);
      return bundle;
    });
    const index = this.readMutable();
    let entry = this.target(index, input.id, source);
    // #600 review: a deleted page takes no new version; it would be written and stay hidden.
    if (entry && this.isDeleted(entry.id)) throw new PageError('PAGE_DELETED', 409, `PAGE_DELETED: page ${entry.id} was deleted. Fix: restore it with board_delete {action: "restore", kind: "page", id: "${entry.id}"}, or publish a new page without this id.`);
    // #409: what the page teaches, and the regions programmes ref, are checked here, before any write, for every caller.
    const read = tree ?? this.teachesTree?.() ?? null, prior = entry ? entry.versions[entry.versions.length - 1] : null;
    if (this.teachesGuard && read) {
      // What will be stored: a publish that omits `teaches` keeps the stored page-level list (see teachesOf below).
      const refusal = this.teachesGuard({ html: input.html, teaches: input.teaches ?? prior?.teaches?.page, target: entry?.id ?? null, prior, tree: read });
      if (refusal) throw new PageError(refusal.code, 400, refusal.error);
    } else if (input.teaches?.length || Object.keys(pageTeaches(input.html).steps).length || pageTeaches(input.html).outside.length)
      throw new PageError('PAGE_TEACHES_UNCHECKED', 400, 'PAGE_TEACHES_UNCHECKED: this store cannot check what the page teaches against the Library. Fix: publish through the Board (board_publish_artifact), or with a store from server/page-guard.ts.');
    // #497 phase 3: what the page assumes he knows names tree topics, for every caller (a bare store has no tree and refuses it).
    if (input.assumes?.length) {
      const refusal = read ? assumesProblem(input.assumes, read) : { code: 'ASSUMES_UNCHECKED', error: 'ASSUMES_UNCHECKED: this store cannot check assumes against the Library. Fix: publish through the Board (board_publish_artifact).' };
      if (refusal) throw new PageError(refusal.code, 400, refusal.error);
    }
    const at = now.toISOString();
    if (!entry) {
      let id = input.id ?? slugify(input.title);
      if (!input.id) for (let n = 2; index.pages.some(page => page.id === id); n++) id = `${slugify(input.title).slice(0, 56)}-${n}`;
      entry = { id, title: input.title, project: input.project, purpose: input.purpose, topics: [], summary: null, createdAt: at, versions: [] };
      index.pages.push(entry);
    }
    const latest = entry.versions[entry.versions.length - 1];
    // #409: a version records what it teaches. The same HTML with another `teaches` is a new version of the same blob.
    const teaches = teachesOf(input.teaches ?? latest?.teaches?.page ?? [], pageTeaches(input.html).steps);
    const assumes = input.assumes === undefined ? latest?.assumes : input.assumes.length ? input.assumes : undefined;
    const changed = !latest || latest.sha256 !== sha || key(latest.teaches) !== key(teaches) || JSON.stringify(latest.assumes ?? null) !== JSON.stringify(assumes ?? null);
    if (changed) {
      this.keep(sha, bytes);
      for (const kit of kits) this.keep(kit.sha256, Buffer.from(kit.html, 'utf8'));
      // What each id names is written with the version, in the same index write: a version never exists without it.
      const teachesTopics = teaches ? carryTopics(pageTeachesIds(teaches), latest?.teachesTopics, read) : undefined;
      entry.versions.push({ outline: pageOutline(input.html), ...(assumes ? { assumes } : {}), ...(teaches ? { teaches } : {}), ...(teachesTopics ? { teachesTopics } : {}), version: (latest?.version ?? 0) + 1, sha256: sha, bytes: bytes.length, publishedAt: at, source, note: input.note ?? null,
        ...(kits.length ? { kits: kits.map(kit => ({ name: kit.name, sha256: kit.sha256 })) } : {}) });
    }
    // The newest publish owns the metadata; topics accumulate so a republish never drops a filter.
    entry.title = input.title; entry.project = input.project; entry.purpose = input.purpose; entry.origin = input.origin;
    const topicsBefore = topicsOf(entry);
    entry.topics = [...new Set([...topicsBefore, ...input.topics])]; delete entry.tags;
    // #409 D: a topic a republish adds joins at the version current after it (a new page's topics: its first version).
    const joined = entry.createdAt === at ? [] : entry.topics.filter(topic => !topicsBefore.includes(topic));
    if (input.reason) entry.reason = input.reason;
    if (input.outputKind) entry.outputKind = input.outputKind as OutputKind;
    if (input.initiative) entry.initiative = input.initiative;
    if (input.importance !== undefined) entry.importance = input.importance;
    if (input.learning !== undefined) entry.learning = input.learning;
    if (input.ticket) entry.ticket = input.ticket;
    if (input.summary !== undefined) entry.summary = input.summary || null;
    if (input.status !== undefined) {
      entry.status = input.status; entry.statusAt = at;
      entry.statusBy = source.sessionId && (source.provider === 'claude' || source.provider === 'codex') ? `${source.provider}:${source.sessionId}` : null;
    }
    // The first known caller is the creator; a later caller is recorded on its own version.
    entry.creator ??= creatorOf(source);
    // Check the marker file before the index changes: an unreadable one refuses the publish, never drops a mark.
    const marks = input.localOnly === undefined ? null : this.localOnlyMap();
    if (input.localOnly !== undefined && marks === null) throw new PageError('PAGE_LOCAL_ONLY_UNREADABLE', 409);
    const caller = source.sessionId && (source.provider === 'claude' || source.provider === 'codex') ? `${source.provider}:${source.sessionId}` : null;
    const mark = marks?.[entry.id];
    // The mark is written first: a page is never in the index without the mark it was published with.
    if (marks && input.localOnly && !mark) this.writeLocalOnly({ ...marks, [entry.id]: { by: caller, at } });
    // Accepted: no refusal is left. The join is written just before the index (a refused publish never writes it).
    this.dateTopics(entry.id, joined, { version: entry.versions[entry.versions.length - 1].version, withVersion: changed, at });
    this.write(index);
    const version = entry.versions[entry.versions.length - 1].version;
    const warnings = topicWarnings(topicsOf(entry));
    if (marks) {
      if (input.localOnly === false && mark) {
        if (caller && mark.by === caller) { const { [entry.id]: removed, ...rest } = marks; this.writeLocalOnly(rest); }
        else warnings.push('localOnly kept: only the session that set it can unset it.');
      }
    }
    return { id: entry.id, version, changed, url: `/artifacts/${encodeURIComponent(entry.id)}`, ...(warnings.length ? { warnings } : {}) };
  }

  /** Reviewed tags for a page published before 29/10. Metadata only: no version, no read change. */
  retag(raw: z.input<typeof PageRetagSchema>): PageSummary {
    const input = PageRetagSchema.parse(raw);
    this.checkProject(input.project);
    const index = this.readMutable();
    const entry = index.pages.find(page => page.id === input.id);
    if (!entry) throw new PageError('PAGE_NOT_FOUND', 404);
    entry.project = input.project; entry.purpose = input.purpose; entry.origin = input.origin;
    // A retag is not a publish: topics-since.json stays as it is (see topicsSinceFile).
    if (input.topics) { entry.topics = input.topics; delete entry.tags; }
    if (input.ticket) entry.ticket = input.ticket;
    if (input.creator) entry.creator = input.creator;
    else entry.creator ??= entry.versions.map(v => creatorOf(v.source)).find(Boolean) ?? null;
    this.write(index);
    return this.summary(entry);
  }
}
