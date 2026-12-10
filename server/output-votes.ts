import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { InputRequest } from '../shared/attention';
import type { NewsEdition, NewsText } from '../shared/news';
import {
  VOTE_KINDS, VOTE_VALUES, VOTE_WORD_MAX,
  type OutputExample, type OutputVote, type OutputVoteCounts, type VoteKind, type VoteValue,
} from '../shared/output-votes';
import type { WorkBriefEdition, WorkText } from '../shared/work-brief';
import type { ArtifactStore } from './artifacts';
import { nativeDocumentExcerpt, validateNativeDocument } from './native-documents';
import type { PageStore } from './page-store';
import { decodeEntities, readable } from './readable';

/*
 * #605: 👍 / 👎 + one word (≤ 40 chars) on any output.
 * Only (kind, id, version, vote, word, at) is stored in SQLite; snapshots are
 * resolved on read from the existing immutable versioned stores — no file copies.
 */

export class OutputVoteError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 400, message?: string) {
    super(message ?? code);
  }
}

const KindSchema = z.enum(VOTE_KINDS);
const IdSchema = z.string().trim().min(1).max(200);
const VersionSchema = z.string().trim().min(1).max(100);

export const VoteInputSchema = z.object({
  kind: KindSchema,
  id: IdSchema,
  version: VersionSchema,
  vote: z.enum(VOTE_VALUES).nullable(),
  word: z.string().optional(),
}).strict();

export const VotesQuerySchema = z.object({
  kind: KindSchema.optional(),
  id: IdSchema.optional(),
  version: VersionSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const ExamplesQuerySchema = z.object({
  kind: KindSchema,
  vote: z.enum(VOTE_VALUES).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
}).strict();

function normalizeWord(raw: string | undefined): string {
  const cleaned = (raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  if (cleaned.length > VOTE_WORD_MAX) {
    throw new OutputVoteError('VOTE_WORD_TOO_LONG', 400, `Feedback note must be at most ${VOTE_WORD_MAX} characters.`);
  }
  return cleaned;
}

/**
 * Deterministic UUID (v5 layout) for a rating item, so evening review causes accept it as a UUID noteId.
 * Includes vote, word and at so a changed vote (👍→👎 or a new word) on the same version gets a fresh id and is reviewed again.
 */
export function ratingReviewId(vote: Pick<OutputVote, 'kind' | 'id' | 'version' | 'vote' | 'word' | 'at'>): string {
  const hex = createHash('sha256')
    .update(JSON.stringify(['rating', vote.kind, vote.id, vote.version, vote.vote, vote.word, vote.at]))
    .digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

type VoteRow = { kind: string; id: string; version: string; vote: string; word: string; at: string };
const toVote = (row: VoteRow): OutputVote => ({
  kind: row.kind as VoteKind,
  id: row.id,
  version: row.version,
  vote: row.vote as VoteValue,
  word: row.word,
  at: row.at,
});

export class OutputVotesStore {
  constructor(readonly db: DatabaseSync, private now: () => string = () => new Date().toISOString()) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS output_votes (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        version TEXT NOT NULL,
        vote TEXT NOT NULL CHECK(vote IN ('up', 'down')),
        word TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL,
        PRIMARY KEY (kind, id, version)
      );
      CREATE INDEX IF NOT EXISTS output_votes_kind_at ON output_votes(kind, at DESC);
      CREATE INDEX IF NOT EXISTS output_votes_at ON output_votes(at ASC);
    `);
  }

  /** Tests and the bench may inject a fake clock. */
  setClock(now: () => string) { this.now = now; }

  /** Save or update a vote (or remove it when vote is null). */
  record(raw: unknown): { vote: OutputVote | null; counts: OutputVoteCounts } {
    const input = VoteInputSchema.parse(raw);
    if (input.vote === null) {
      this.db.prepare('DELETE FROM output_votes WHERE kind=? AND id=? AND version=?').run(input.kind, input.id, input.version);
      return { vote: null, counts: this.counts({ kind: input.kind, id: input.id, version: input.version }) };
    }
    const word = normalizeWord(input.word);
    const at = this.now();
    this.db.prepare(`
      INSERT INTO output_votes(kind, id, version, vote, word, at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, id, version) DO UPDATE SET vote=excluded.vote, word=excluded.word, at=excluded.at
    `).run(input.kind, input.id, input.version, input.vote, word, at);
    return {
      vote: { kind: input.kind, id: input.id, version: input.version, vote: input.vote, word, at },
      counts: this.counts({ kind: input.kind, id: input.id, version: input.version }),
    };
  }

  get(kind: VoteKind, id: string, version: string): OutputVote | null {
    const row = this.db.prepare('SELECT kind,id,version,vote,word,at FROM output_votes WHERE kind=? AND id=? AND version=?')
      .get(kind, id, version) as VoteRow | undefined;
    return row ? toVote(row) : null;
  }

  counts(filter: { kind?: VoteKind; id?: string; version?: string } = {}): OutputVoteCounts {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter.kind) { clauses.push('kind=?'); args.push(filter.kind); }
    if (filter.id) { clauses.push('id=?'); args.push(filter.id); }
    if (filter.version) { clauses.push('version=?'); args.push(filter.version); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT vote, COUNT(*) AS n FROM output_votes ${where} GROUP BY vote`).all(...args) as { vote: string; n: number }[];
    let up = 0, down = 0;
    for (const row of rows) {
      if (row.vote === 'up') up = Number(row.n);
      else if (row.vote === 'down') down = Number(row.n);
    }
    return { up, down };
  }

  list(filter: { kind?: VoteKind; id?: string; version?: string; vote?: VoteValue; limit?: number } = {}): OutputVote[] {
    const clauses: string[] = [];
    const args: (string | number)[] = [];
    if (filter.kind) { clauses.push('kind=?'); args.push(filter.kind); }
    if (filter.id) { clauses.push('id=?'); args.push(filter.id); }
    if (filter.version) { clauses.push('version=?'); args.push(filter.version); }
    if (filter.vote) { clauses.push('vote=?'); args.push(filter.vote); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    args.push(limit);
    const rows = this.db.prepare(`SELECT kind,id,version,vote,word,at FROM output_votes ${where} ORDER BY at DESC, rowid DESC LIMIT ?`).all(...args) as VoteRow[];
    return rows.map(toVote);
  }

  /** All votes, oldest first, for the evening review. */
  chronological(): OutputVote[] {
    const rows = this.db.prepare('SELECT kind,id,version,vote,word,at FROM output_votes ORDER BY at ASC, rowid ASC').all() as VoteRow[];
    return rows.map(toVote);
  }
}

/* ───────────── Snapshot resolution from existing versioned stores (no file copies) ───────────── */

const SNAPSHOT_MAX = 6_000;
const clip = (text: string | null | undefined, max = SNAPSHOT_MAX): string | null => {
  const clean = text?.trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

function htmlToPlainText(html: string): string {
  const parsed = readable(html);
  if (parsed.markdown.trim()) {
    return [parsed.title ? `# ${parsed.title}` : null, parsed.markdown].filter(Boolean).join('\n\n');
  }
  const stripped = decodeEntities(
    html
      .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
  return stripped;
}

const pickText = (t: NewsText | WorkText | null | undefined): string =>
  (t?.fr?.trim() || t?.en?.trim() || '');

function formatCardSnapshot(r: InputRequest): { title: string | null; snapshot: string | null } {
  const doc = r.document;
  const title = doc?.title ?? r.text.split('\n')[0] ?? null;
  const parts: string[] = [];
  if (doc?.title) parts.push(`# ${doc.title}`);
  if (doc?.ask ?? r.text) parts.push(doc?.ask ?? r.text);
  if (doc?.why ?? r.context) parts.push(doc?.why ?? r.context ?? '');
  if (doc?.standsNow) parts.push(doc.standsNow);
  if (doc?.options?.length) {
    parts.push('Options:\n' + doc.options.map(o =>
      `- ${o.label}${o.consequence ? ` — ${o.consequence}` : ''}${o.cost ? ` (cost: ${o.cost})` : ''}`,
    ).join('\n'));
  } else if (r.options?.length) {
    parts.push('Options:\n' + r.options.map(o => `- ${o.label}`).join('\n'));
  }
  if (doc?.content?.length) {
    for (const block of doc.content) {
      if (block.type === 'text') parts.push(block.text);
      else if (block.type === 'code' || block.type === 'prompt') parts.push(block.text);
      else if (block.type === 'table') parts.push([block.columns.join(' | '), ...block.rows.map(row => row.join(' | '))].join('\n'));
      else if (block.type === 'media' && block.caption) parts.push(`[${block.mediaKind}: ${block.caption}]`);
    }
  }
  if (doc?.parts?.length) {
    parts.push(doc.parts.map((p, i) => `Part ${i + 1}: ${p.ask}`).join('\n'));
  }
  return { title, snapshot: clip(parts.filter(Boolean).join('\n\n')) };
}

function formatNewsSnapshot(edition: NewsEdition): { title: string; snapshot: string | null } {
  const title = `Morning brief · ${edition.date}`;
  const parts: string[] = [];
  if (edition.brief?.lede) parts.push(pickText(edition.brief.lede));
  for (const story of edition.brief?.stories ?? []) {
    const lines = [`## ${pickText(story.headline)}`, pickText(story.takeaway ?? story.whatChanged), pickText(story.whyItMatters)].filter(Boolean);
    if (lines.length) parts.push(lines.join('\n'));
  }
  return { title, snapshot: clip(parts.filter(Boolean).join('\n\n')) };
}

function formatWorkBriefSnapshot(edition: WorkBriefEdition): { title: string; snapshot: string | null } {
  const title = `Work brief · ${edition.date}`;
  const parts: string[] = [];
  if (edition.summary) parts.push(pickText(edition.summary));
  for (const topic of edition.topics ?? []) {
    const lines = [
      `## ${pickText(topic.title)}`,
      pickText(topic.summary),
      ...(topic.outcomes ?? []).map(pickText).filter(Boolean).map(line => `- ${line}`),
      ...(topic.decisions ?? []).map(pickText).filter(Boolean).map(line => `Decision: ${line}`),
    ].filter(Boolean);
    if (lines.length) parts.push(lines.join('\n'));
  }
  return { title, snapshot: clip(parts.filter(Boolean).join('\n\n')) };
}

export interface VoteSnapshotDeps {
  db: DatabaseSync;
  pages: PageStore;
  artifacts: ArtifactStore;
  baseUrl: string;
}

export interface ResolvedVoteTarget {
  store: 'page' | 'artifact' | 'card' | 'morning-brief' | 'work-brief';
  rawId: string;
  title: string | null;
  snapshot: string | null;
  url: string | null;
  project?: string | null;
  private?: boolean;
}

/** Resolve an output vote's title, URL and immutable version snapshot from the existing stores. */
export function resolveVoteTarget(vote: Pick<OutputVote, 'kind' | 'id' | 'version'>, deps: VoteSnapshotDeps): ResolvedVoteTarget {
  const { db, pages, artifacts, baseUrl } = deps;

  if (vote.kind === 'card') {
    const rev = Number(vote.version);
    const row = (Number.isInteger(rev) && rev > 0
      ? db.prepare('SELECT payload FROM input_revisions WHERE question_id=? AND revision=?').get(vote.id, rev)
      : undefined) as { payload: string } | undefined;
    const currentRow = db.prepare('SELECT payload FROM input_requests WHERE id=?').get(vote.id) as { payload: string } | undefined;
    const current = currentRow ? JSON.parse(currentRow.payload) as InputRequest : null;
    const parsed = row ? JSON.parse(row.payload) as InputRequest : current;
    const matched = parsed && (!Number.isInteger(rev) || parsed.revision === rev) ? parsed : null;
    const isCardPrivate = (card: InputRequest | null): boolean => Boolean(
      card && (
        card.document?.ticket?.private === true
        || (card as { private?: unknown }).private === true
        || (card.document as { private?: unknown } | null)?.private === true
      ),
    );
    const formatted = matched ? formatCardSnapshot(matched) : { title: null, snapshot: null };
    return {
      store: 'card', rawId: vote.id,
      title: formatted.title, snapshot: formatted.snapshot,
      url: `${baseUrl}/inbox/${encodeURIComponent(vote.id)}`,
      project: null,
      private: isCardPrivate(matched) || isCardPrivate(current),
    };
  }

  if (vote.kind === 'morning-brief') {
    const attempt = Number(vote.version);
    const row = (Number.isInteger(attempt) && attempt > 0
      ? db.prepare('SELECT payload FROM news_edition_attempts WHERE edition_id=? AND attempt=?').get(vote.id, attempt)
      : undefined) as { payload: string } | undefined;
    const fallback = !row
      ? (db.prepare('SELECT payload FROM news_editions WHERE id=? OR date=?').get(vote.id, vote.id) as { payload: string } | undefined)
      : undefined;
    const edition = row ? JSON.parse(row.payload) as NewsEdition : fallback ? JSON.parse(fallback.payload) as NewsEdition : null;
    const formatted = edition ? formatNewsSnapshot(edition) : { title: null, snapshot: null };
    return {
      store: 'morning-brief', rawId: vote.id,
      title: formatted.title, snapshot: formatted.snapshot,
      url: edition ? `${baseUrl}/matin/${encodeURIComponent(edition.date)}` : `${baseUrl}/matin`,
    };
  }

  if (vote.kind === 'work-brief') {
    const attemptRow = db.prepare('SELECT payload FROM work_brief_attempts WHERE date=? AND started_at=?').get(vote.id, vote.version) as { payload: string } | undefined;
    const currentRow = !attemptRow
      ? (db.prepare("SELECT payload FROM work_brief_editions WHERE date=? OR json_extract(payload,'$.id')=?").get(vote.id, vote.id) as { payload: string } | undefined)
      : undefined;
    const edition = attemptRow ? JSON.parse(attemptRow.payload) as WorkBriefEdition : currentRow ? JSON.parse(currentRow.payload) as WorkBriefEdition : null;
    const formatted = edition ? formatWorkBriefSnapshot(edition) : { title: null, snapshot: null };
    return {
      store: 'work-brief', rawId: vote.id,
      title: formatted.title, snapshot: formatted.snapshot,
      url: edition ? `${baseUrl}/reprise/${encodeURIComponent(edition.date)}` : `${baseUrl}/reprise`,
    };
  }

  const isExplicitArtifact = vote.id.startsWith('artifact:');
  const isExplicitPage = vote.id.startsWith('page:');
  const rawPageId = isExplicitPage ? vote.id.slice(5) : vote.id;
  const rawArtifactId = isExplicitArtifact ? vote.id.slice(9) : vote.id;
  const versionNum = /^\d+$/.test(vote.version) ? Number(vote.version) : null;

  const tryPage = (): ResolvedVoteTarget | null => {
    if (versionNum === null || versionNum <= 0) return null;
    try {
      const page = pages.get(rawPageId, { includeDeleted: true });
      const html = pages.html(rawPageId, versionNum).toString('utf8');
      return {
        store: 'page', rawId: rawPageId,
        title: page.title,
        snapshot: clip(htmlToPlainText(html)),
        url: `${baseUrl}/artifacts/${encodeURIComponent(rawPageId)}?v=${versionNum}`,
        project: page.project,
      };
    } catch { return null; }
  };

  const tryArtifact = (): ResolvedVoteTarget | null => {
    try {
      const rev = artifacts.revision(rawArtifactId, vote.version);
      let text: string | null = null;
      if (rev.manifest.document) {
        try {
          const bytes = artifacts.content(rawArtifactId, rev.revision, rev.manifest.document).bytes;
          const doc = validateNativeDocument(JSON.parse(bytes.toString('utf8')), new Set(rev.files.map(f => f.path)), new Set(rev.manifest.questions.map(q => q.id)));
          text = nativeDocumentExcerpt(doc, SNAPSHOT_MAX);
        } catch { /* fall back to entry HTML or summary */ }
      }
      if (!text && rev.manifest.entry) {
        try {
          const bytes = artifacts.content(rawArtifactId, rev.revision, rev.manifest.entry).bytes;
          text = htmlToPlainText(bytes.toString('utf8'));
        } catch { /* fall back to summary */ }
      }
      if (!text) text = rev.manifest.summary || null;
      return {
        store: 'artifact', rawId: rawArtifactId,
        title: rev.manifest.title,
        snapshot: clip(text),
        url: `${baseUrl}/bibliotheque/${encodeURIComponent(rawArtifactId)}?revision=${encodeURIComponent(rev.revision)}`,
        project: rev.manifest.project ?? null,
      };
    } catch { return null; }
  };

  if (isExplicitPage) return tryPage() ?? { store: 'page', rawId: rawPageId, title: null, snapshot: null, url: `${baseUrl}/artifacts/${encodeURIComponent(rawPageId)}` };
  if (isExplicitArtifact) return tryArtifact() ?? { store: 'artifact', rawId: rawArtifactId, title: null, snapshot: null, url: `${baseUrl}/bibliotheque/${encodeURIComponent(rawArtifactId)}` };
  if (versionNum !== null) return tryPage() ?? tryArtifact() ?? { store: 'page', rawId: rawPageId, title: null, snapshot: null, url: null };
  return tryArtifact() ?? tryPage() ?? { store: 'artifact', rawId: rawArtifactId, title: null, snapshot: null, url: null };
}

export function toOutputExample(vote: OutputVote, resolved: ResolvedVoteTarget): OutputExample {
  return {
    kind: vote.kind,
    id: vote.id,
    version: vote.version,
    vote: vote.vote,
    word: vote.word,
    at: vote.at,
    title: resolved.title,
    snapshot: resolved.snapshot,
  };
}
