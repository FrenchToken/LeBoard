import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { z } from 'zod';
import { AUTHORITIES, SOURCE_ID, normalizeQuote, normalizeSelector, sourceBlocks, type SourceAuthority, type SourceBlock, type SourceVersion } from '../shared/sources';
import type { NoteSelector } from '../shared/page-notes';
import { htmlToMarkdown } from './readable';

/*
 * The raw sources the Tutor keeps with ingest.py (#157), read-only: `<learning>/knowledge/sources/<id>/`. meta.json says
 * what the source is and which version is current; `versions/<sha256>.<ext>` holds each version's text, local only;
 * claims.json the Tutor's quoted claims and dated notes; annotations.json Owner's highlights the Tutor entered for him.
 * A folder without meta.json (an old transcript dump) is not a source. Nothing here writes: ingest.py is the one writer.
 */

export class SourceError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 502 | 504 = 404) { super(code); }
}

const VersionSchema = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), file: z.string().regex(/^versions\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/), added: z.string().nullable().optional(), supersedes: z.string().nullable().optional() }).passthrough();
const MetaSchema = z.object({
  id: z.string().regex(SOURCE_ID), title: z.string().min(1).max(1000), kind: z.string().max(40),
  url: z.string().max(4000).nullable().optional(), resolved_url: z.string().max(4000).nullable().optional(), submitted_url: z.string().max(4000).nullable().optional(),
  author: z.string().max(1000).nullable().optional(), date: z.string().max(40).nullable().optional(), published: z.string().max(40).nullable().optional(),
  added: z.string().max(40).nullable().optional(), use: z.string().max(40).nullable().optional(), authority: z.string().max(40).nullable().optional(),
  current: z.string().nullable().optional(), versions: z.array(VersionSchema).max(500).default([]), page_artifact: z.string().max(200).nullable().optional(),
}).passthrough();
export type SourceMeta = z.infer<typeof MetaSchema>;

const ClaimSchema = z.object({
  claimId: z.string().min(1).max(200), quote: z.string().min(1).max(20_000), sha256: z.string().max(64).optional(),
  locator: z.object({ kind: z.string(), value: z.string() }).passthrough().nullable().optional(), kind: z.string().max(40).nullable().optional(),
  speaker: z.string().max(500).nullable().optional(), statedAt: z.string().max(40).nullable().optional(),
}).passthrough();
const RemarkSchema = z.object({
  noteId: z.string().min(1).max(200), kind: z.string().max(40), text: z.string().max(20_000), status: z.string().max(40).default('open'),
  claimIds: z.array(z.string().max(400)).max(200).default([]), sourceIds: z.array(z.string().max(200)).max(50).default([]), at: z.string().max(40).nullable().optional(),
}).passthrough();
const ClaimsSchema = z.object({ claims: z.array(z.unknown()).max(2000).default([]), notes: z.array(z.unknown()).max(2000).default([]) }).passthrough();
export type SourceClaimRow = z.infer<typeof ClaimSchema>;
export type SourceRemarkRow = z.infer<typeof RemarkSchema>;

const AnnotationSchema = z.object({
  id: z.string().min(1).max(200), type: z.string().max(40).optional(), author: z.string().max(40).optional(),
  enteredBy: z.string().max(80).nullable().optional(), enteredAt: z.string().max(40).nullable().optional(), via: z.string().max(2000).nullable().optional(),
  target: z.object({ sourceId: z.string().max(200).optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    selector: z.object({ exact: z.string().min(1).max(20_000), prefix: z.string().max(2000).nullable().optional(), suffix: z.string().max(2000).nullable().optional() }).passthrough() }).passthrough(),
  comment: z.object({ text: z.string().max(8000).nullable().optional(), original: z.string().max(8000).nullable().optional(),
    links: z.array(z.object({ sourceId: z.string().max(200), why: z.string().max(2000).nullable().optional() }).passthrough()).max(20).optional() }).passthrough().nullable().optional(),
}).passthrough();
const AnnotationsSchema = z.object({ annotations: z.array(z.unknown()).max(2000).default([]) }).passthrough();
export type SourceAnnotation = z.infer<typeof AnnotationSchema>;

const MAX_META = 256 * 1024, MAX_JSON = 4 * 1024 * 1024, MAX_VERSION = 8 * 1024 * 1024;

export interface SourceFiles {
  meta: SourceMeta;
  claims: SourceClaimRow[];
  remarks: SourceRemarkRow[];
  annotations: SourceAnnotation[];
  /** The annotations file as read, for the importer: its hash changes when the Tutor rewrites it. */
  annotationsText: string | null;
}

export const authorityOf = (value: unknown): SourceAuthority | null => (AUTHORITIES as readonly string[]).includes(String(value)) ? value as SourceAuthority : null;
export const versionsOf = (meta: SourceMeta): SourceVersion[] => meta.versions.map(v => ({ sha256: v.sha256, added: v.added ?? null, supersedes: v.supersedes ?? null, current: v.sha256 === meta.current }));
/** A version's place in the list, 1 first; an unknown one is 1. */
export const versionNumber = (meta: SourceMeta, sha: string | null) => Math.max(1, meta.versions.findIndex(v => v.sha256 === sha) + 1);

export class SourceLibrary {
  constructor(private readonly learningRoot: () => string) {}

  get folder(): string { return join(this.learningRoot(), 'knowledge', 'sources'); }

  /** A file inside the sources folder, never through a link out of it. Null when it is not there. */
  private read(path: string, max: number): string | null {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      if (stat.size > max) throw new SourceError('SOURCE_FILE_TOO_LARGE', 413);
      const root = realpathSync(this.folder), real = realpathSync(path);
      if (!real.startsWith(root + sep)) return null;
      return readFileSync(real, 'utf8');
    } catch (error) { if (error instanceof SourceError) throw error; return null; }
  }

  private json(path: string, max = MAX_JSON): unknown {
    const text = this.read(path, max);
    if (text === null) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  /** Every source with a valid meta.json. A folder that is not one is listed in `problems` by name only. */
  list(): { metas: SourceMeta[]; problems: string[] } {
    let names: string[] = [];
    try { names = readdirSync(this.folder).filter(name => SOURCE_ID.test(name)).sort(); } catch { return { metas: [], problems: [] }; }
    const metas: SourceMeta[] = [], problems: string[] = [];
    for (const name of names) {
      const path = join(this.folder, name);
      try { if (!lstatSync(path).isDirectory()) continue; } catch { continue; }
      const raw = this.json(join(path, 'meta.json'), MAX_META);
      if (raw === null) continue;
      const parsed = MetaSchema.safeParse(raw);
      if (!parsed.success || parsed.data.id !== name) { problems.push(name); continue; }
      metas.push(parsed.data);
    }
    return { metas, problems };
  }

  meta(id: string): SourceMeta {
    if (!SOURCE_ID.test(id)) throw new SourceError('SOURCE_NOT_FOUND', 404);
    const parsed = MetaSchema.safeParse(this.json(join(this.folder, id, 'meta.json'), MAX_META));
    if (!parsed.success || parsed.data.id !== id) throw new SourceError('SOURCE_NOT_FOUND', 404);
    return parsed.data;
  }

  files(id: string): SourceFiles {
    const meta = this.meta(id), base = join(this.folder, id);
    const claimsFile = ClaimsSchema.safeParse(this.json(join(base, 'claims.json')) ?? {});
    const claims = claimsFile.success ? claimsFile.data.claims.flatMap(row => { const claim = ClaimSchema.safeParse(row); return claim.success ? [claim.data] : []; }) : [];
    const remarks = claimsFile.success ? claimsFile.data.notes.flatMap(row => { const remark = RemarkSchema.safeParse(row); return remark.success ? [remark.data] : []; }) : [];
    const annotationsText = this.read(join(base, 'annotations.json'), MAX_JSON);
    let annotations: SourceAnnotation[] = [];
    if (annotationsText !== null) {
      try {
        const file = AnnotationsSchema.safeParse(JSON.parse(annotationsText));
        if (file.success) annotations = file.data.annotations.flatMap(row => { const item = AnnotationSchema.safeParse(row); return item.success && (!item.data.target.sourceId || item.data.target.sourceId === id) ? [item.data] : []; });
      } catch { /* An unreadable file imports nothing. */ }
    }
    return { meta, claims, remarks, annotations, annotationsText };
  }

  /** Whether a `practice.json` file exists beside the source. */
  hasPractice(id: string): boolean { return SOURCE_ID.test(id) && this.read(join(this.folder, id, 'practice.json'), MAX_JSON) !== null; }

  /** A source's `practice.json` (#445): its rows, as an array or `{ publisher, rows }`. Null when there is none or it cannot be read. */
  practice(id: string): { publisher: string | null; rows: unknown[] } | null {
    if (!SOURCE_ID.test(id)) return null;
    const raw = this.json(join(this.folder, id, 'practice.json'));
    if (Array.isArray(raw)) return { publisher: null, rows: raw.slice(0, 500) };
    if (raw && typeof raw === 'object') {
      const file = raw as { publisher?: unknown; rows?: unknown; practice?: unknown };
      const rows = Array.isArray(file.rows) ? file.rows : Array.isArray(file.practice) ? file.practice : null;
      if (rows) return { publisher: typeof file.publisher === 'string' ? file.publisher.slice(0, 200) : null, rows: rows.slice(0, 500) };
    }
    return null;
  }

  /** The remarks in every claims.json: a remark on another source can name this one. */
  allRemarks(): { from: string; remark: SourceRemarkRow }[] {
    return this.list().metas.flatMap(meta => {
      const file = ClaimsSchema.safeParse(this.json(join(this.folder, meta.id, 'claims.json')) ?? {});
      return file.success ? file.data.notes.flatMap(row => { const remark = RemarkSchema.safeParse(row); return remark.success ? [{ from: meta.id, remark: remark.data }] : []; }) : [];
    });
  }

  /** The current version as reading blocks. Null when its file is not on this Mac (or it is a PDF, which has no text here). */
  version(meta: SourceMeta, sha = meta.current ?? null): { format: 'markdown' | 'html' | 'text' | 'pdf' | null; blocks: SourceBlock[] | null } {
    const version = meta.versions.find(v => v.sha256 === sha);
    if (!version) return { format: null, blocks: null };
    const ext = version.file.split('.').pop()!.toLowerCase();
    if (ext === 'pdf') return { format: 'pdf', blocks: null };
    const raw = this.read(join(this.folder, meta.id, version.file), MAX_VERSION);
    if (raw === null) return { format: null, blocks: null };
    if (ext === 'html' || ext === 'htm') return { format: 'html', blocks: sourceBlocks(htmlToMarkdown(raw)) };
    return { format: ext === 'md' || ext === 'markdown' ? 'markdown' : 'text', blocks: sourceBlocks(raw) };
  }

  /**
   * Lot 2D Source Peek: the current version's PDF file, read-only. Null when the source is unknown, its current version
   * is not a PDF, the file is missing or a link, or (`observer`) the source is private by its title, author or address.
   */
  pdfFilePath(id: string, { observer = false, isPrivate }: { observer?: boolean; isPrivate?: (meta: SourceMeta) => boolean } = {}): { path: string; title: string } | null {
    let meta: SourceMeta;
    try { meta = this.meta(id); } catch { return null; }
    if (observer && isPrivate?.(meta)) return null;
    const version = meta.versions.find(v => v.sha256 === meta.current);
    if (!version || !/\.pdf$/i.test(version.file)) return null;
    const path = join(this.folder, meta.id, version.file);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      const root = realpathSync(this.folder), real = realpathSync(path);
      if (!real.startsWith(root + sep)) return null;
      return { path: real, title: meta.title };
    } catch { return null; }
  }

  /** Lot 2D: the id of a captured source for this web address (its url, resolved or submitted one), or null. */
  findByUrl(url: string): string | null {
    const wanted = urlKey(url);
    if (!wanted) return null;
    for (const meta of this.list().metas) {
      if ([meta.url, meta.resolved_url, meta.submitted_url].some(candidate => candidate && urlKey(candidate) === wanted)) return meta.id;
    }
    return null;
  }
}

/**
 * The same page whatever the way it is written: `http` and `https`, a `www.` host, a trailing slash, a fragment and the
 * host's case do not count. The query does.
 */
export function urlKey(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.host.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '') || '';
    return `${host}${path}${url.search}`;
  } catch { return null; }
}

/** A claim's quote as an anchor on the reader's text. */
export const claimSelector = (quote: string): NoteSelector => ({ exact: normalizeQuote(quote) });
/** An annotation's TextQuoteSelector as an anchor on the reader's text. */
export const annotationSelector = (annotation: SourceAnnotation): NoteSelector => normalizeSelector(annotation.target.selector);
