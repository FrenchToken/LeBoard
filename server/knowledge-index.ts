import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ActiveGoalRef,
  BiTemporalValidity,
  KnowledgeEdgeKind,
  KnowledgeIndexStats,
  KnowledgeLayer,
  TemporalStatus,
  VerificationState,
} from '../shared/knowledge-os';
import type { LibraryTopic, LibraryTreeView } from '../shared/library';
import { isCareerText } from '../shared/private-text';
import {
  LocalSemanticEmbeddingProvider,
  deleteRetrievalIndexItem,
  ensureRetrievalSchema,
  extractFieldTermFrequencies,
  foldBasic,
  upsertRetrievalIndexItem,
  type EmbeddingProvider,
} from './knowledge-retrieval';
import { parseFrontMatter } from './wiki-folder';

/*
 * Unified Hybrid Knowledge Index & Bi-Temporal Graph for La Régie.
 *
 * Indexes all local substrates into SQLite (`knowledge_os_*` tables):
 * - Library Tree concepts + prerequisites
 * - Compiled Wiki entries (`knowledge/wiki/*.md`)
 * - Raw Sources + Verbatim Passages + Claims + Remarks (`knowledge/sources/<id>/*`)
 * - Board Artifacts, Native Documents & Owner's Page Notes
 * - Memory Notes & Agora Conversations (`~/memory/MEMORY.md`, `notes/*.md`, `agora/*.md`)
 * - Goals, Today Plan, Competencies & Learning Sessions (`coach/goals.md`, `coach/today.json`, `sessions/*.md`)
 *
 * Uses a SQLite WITHOUT ROWID B-tree inverted posting table (works natively on node:sqlite
 * without FTS5) paired with a typed bi-temporal knowledge graph for HippoRAG-2 PPR recall.
 */

const MAX_TEXT_BYTES = 512_000;
const MAX_PASSAGE_CHARS = 680;
const MIN_PASSAGE_CHARS = 120;
const MAX_PASSAGES_PER_ITEM = 60;
const MAX_TERMS_PER_TARGET = 220;
const SYNC_COOLDOWN_MS = 15_000;

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
const DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;
const SUPERSEDES_RE = /\b(?:remplace|annule|superseded\s+by|obsolete|obsol[eè]te|corrig[eé]\s+le)\b/i;

export interface RawPassageInput {
  heading: string | null;
  headingPath?: string | null;
  locator: string | null;
  text: string;
  startOffset?: number | null;
  endOffset?: number | null;
}

export interface OffsetPassage extends RawPassageInput {
  ordinal: number;
  headingPath: string | null;
  startOffset: number;
  endOffset: number;
}

export interface IndexEdgeInput {
  to: string;
  kind: KnowledgeEdgeKind;
  weight: number;
  detail?: string | null;
  validFrom?: string | null;
  validUntil?: string | null;
}

export interface IndexItemInput {
  id: string;
  kind: KnowledgeLayer;
  title: string;
  summary: string;
  path: string | null;
  url: string | null;
  seenByOwner: boolean;
  isPrivate: boolean;
  concepts: string[];
  tags: string[];
  aliases?: string[];
  verificationState?: VerificationState;
  temporal: BiTemporalValidity;
  updatedAt: string | null;
  passages: RawPassageInput[];
  edges: IndexEdgeInput[];
}

export interface KnowledgeIndexDeps {
  db: DatabaseSync;
  learningRoot: () => string;
  wikiRoot: () => string;
  memoryRoot: () => string;
  libraryTree: () => LibraryTreeView;
  embedder?: EmbeddingProvider;
  now?: () => number;
}

interface ConceptMatcherEntry {
  id: string;
  title: string;
  patterns: string[];
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function safeReadText(root: string, filePath: string, maxBytes = MAX_TEXT_BYTES): { text: string; mtimeMs: number } | null {
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return null;
    const realRoot = realpathSync(root);
    const realPath = realpathSync(filePath);
    if (realPath !== realRoot && !realPath.startsWith(realRoot + sep)) return null;
    return { text: readFileSync(realPath, 'utf8'), mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function safeListDir(dir: string): string[] {
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMarkdownTitle(text: string, fallback: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const h1 = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (h1) return h1[1].replace(/[#*`]+/g, '').trim().slice(0, 200);
    if (!trimmed.startsWith('---')) break;
  }
  return fallback;
}

function extractSummary(text: string, maxChars = 320): string {
  const cleaned = text
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/^#+\s+.*$/gm, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => label || target)
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxChars);
}

export function extractWikilinks(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(WIKILINK_RE)) {
    const target = match[1].trim().replace(/\.md$/i, '');
    if (target && target.length <= 180) found.add(target);
  }
  return [...found];
}

/**
 * Deterministic semantic heading + character-offset chunker.
 * Preserves exact [startOffset, endOffset) slices into the original `text` and maintains
 * hierarchical heading breadcrumbs (`headingPath`) so every passage & quote is 100% groundable.
 */
export function chunkTextWithOffsets(text: string, baseLocatorPrefix = 'p'): OffsetPassage[] {
  if (!text || !text.trim()) return [];

  // Skip leading YAML frontmatter while tracking exact base offset into `text`
  let bodyStart = 0;
  const fmMatch = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (fmMatch) bodyStart = fmMatch[0].length;

  // Walk lines with exact character offsets in `text`
  const lines: Array<{ raw: string; start: number; end: number }> = [];
  let cursor = bodyStart;
  while (cursor < text.length) {
    const nlIdx = text.indexOf('\n', cursor);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const raw = text.slice(cursor, lineEnd).replace(/\r$/, '');
    lines.push({ raw, start: cursor, end: lineEnd });
    cursor = nlIdx === -1 ? text.length : nlIdx + 1;
  }

  interface SectionBlock {
    heading: string | null;
    headingPath: string | null;
    lines: Array<{ raw: string; start: number; end: number }>;
  }

  const sections: SectionBlock[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];
  let currentHeading: string | null = null;
  let currentHeadingPath: string | null = null;
  let currentLines: Array<{ raw: string; start: number; end: number }> = [];
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.raw.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) inCodeFence = !inCodeFence;
    const headingMatch = !inCodeFence ? /^(#{1,4})\s+(.+)$/.exec(trimmed) : null;
    if (headingMatch) {
      if (currentLines.some(l => l.raw.trim().length > 0)) {
        sections.push({ heading: currentHeading, headingPath: currentHeadingPath, lines: currentLines });
      }
      currentLines = [];
      const level = headingMatch[1].length;
      const cleanHeading = headingMatch[2].replace(/[*`]/g, '').trim().slice(0, 140);
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text: cleanHeading });
      currentHeading = cleanHeading;
      currentHeadingPath = headingStack.map(h => h.text).join(' > ');
    } else {
      currentLines.push(line);
    }
  }
  if (currentLines.some(l => l.raw.trim().length > 0)) {
    sections.push({ heading: currentHeading, headingPath: currentHeadingPath, lines: currentLines });
  }

  const passages: OffsetPassage[] = [];
  let ordinal = 0;

  for (const section of sections) {
    // Group non-empty contiguous lines into paragraphs with exact raw character offsets
    const paras: Array<{ start: number; end: number; text: string }> = [];
    let pStart = -1;
    let pEnd = -1;
    for (const l of section.lines) {
      if (l.raw.trim().length === 0) {
        if (pStart !== -1 && pEnd > pStart) {
          const rawSlice = text.slice(pStart, pEnd);
          const leadingWs = rawSlice.length - rawSlice.trimStart().length;
          const trailingWs = rawSlice.length - rawSlice.trimEnd().length;
          const s = pStart + leadingWs;
          const e = pEnd - trailingWs;
          if (e > s) paras.push({ start: s, end: e, text: text.slice(s, e) });
        }
        pStart = -1;
        pEnd = -1;
      } else {
        if (pStart === -1) pStart = l.start;
        pEnd = l.end;
      }
    }
    if (pStart !== -1 && pEnd > pStart) {
      const rawSlice = text.slice(pStart, pEnd);
      const leadingWs = rawSlice.length - rawSlice.trimStart().length;
      const trailingWs = rawSlice.length - rawSlice.trimEnd().length;
      const s = pStart + leadingWs;
      const e = pEnd - trailingWs;
      if (e > s) paras.push({ start: s, end: e, text: text.slice(s, e) });
    }

    let bufStart = -1;
    let bufEnd = -1;

    const flushRange = (start: number, end: number) => {
      if (end <= start || passages.length >= MAX_PASSAGES_PER_ITEM) return;
      const rawPiece = text.slice(start, end);
      const lead = rawPiece.length - rawPiece.trimStart().length;
      const trail = rawPiece.length - rawPiece.trimEnd().length;
      const s = start + lead;
      const e = end - trail;
      if (e <= s) return;
      ordinal += 1;
      const locator = section.heading
        ? `§${section.heading.slice(0, 60)} #${ordinal} [${s}:${e}]`
        : `${baseLocatorPrefix}.${ordinal} [${s}:${e}]`;
      passages.push({
        ordinal,
        heading: section.heading,
        headingPath: section.headingPath,
        locator,
        text: text.slice(s, e),
        startOffset: s,
        endOffset: e,
      });
    };

    const flushBuf = () => {
      if (bufStart !== -1 && bufEnd > bufStart) flushRange(bufStart, bufEnd);
      bufStart = -1;
      bufEnd = -1;
    };

    for (const para of paras) {
      if (passages.length >= MAX_PASSAGES_PER_ITEM) break;
      const paraLen = para.end - para.start;
      if (paraLen > MAX_PASSAGE_CHARS) {
        if (bufStart !== -1 && bufEnd - bufStart >= MIN_PASSAGE_CHARS) flushBuf();
        // Split long paragraph along sentence boundaries while tracking exact offsets in `text`
        const sentRe = /[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g;
        for (const m of para.text.matchAll(sentRe)) {
          if (passages.length >= MAX_PASSAGES_PER_ITEM) break;
          const sStart = para.start + (m.index ?? 0);
          const sEnd = sStart + m[0].trimEnd().length;
          const sLen = sEnd - sStart;
          if (sLen <= 0) continue;
          if (sLen > MAX_PASSAGE_CHARS) {
            flushBuf();
            for (let off = sStart; off < sEnd && passages.length < MAX_PASSAGES_PER_ITEM; off += MAX_PASSAGE_CHARS - 80) {
              flushRange(off, Math.min(sEnd, off + MAX_PASSAGE_CHARS));
            }
          } else if (bufStart !== -1 && sEnd - bufStart > MAX_PASSAGE_CHARS) {
            flushBuf();
            bufStart = sStart;
            bufEnd = sEnd;
          } else {
            if (bufStart === -1) bufStart = sStart;
            bufEnd = sEnd;
          }
        }
        if (bufStart !== -1 && bufEnd - bufStart >= MIN_PASSAGE_CHARS) flushBuf();
      } else if (bufStart !== -1 && para.end - bufStart > MAX_PASSAGE_CHARS) {
        flushBuf();
        bufStart = para.start;
        bufEnd = para.end;
      } else {
        if (bufStart === -1) bufStart = para.start;
        bufEnd = para.end;
      }
    }
    flushBuf();
  }

  return passages.slice(0, MAX_PASSAGES_PER_ITEM);
}

/**
 * Splits Markdown or plain text into heading-aware verbatim passages (~500-680 chars)
 * with exact character offsets so both high-level summaries and exact single-doc quotes remain directly retrievable.
 */
export function chunkTextIntoPassages(text: string, baseLocatorPrefix = 'p'): RawPassageInput[] {
  return chunkTextWithOffsets(text, baseLocatorPrefix);
}

function buildTermWeights(text: string, multiplier: number, into: Map<string, number>): number {
  const { terms, tokenCount } = extractFieldTermFrequencies(text);
  for (const [w, tf] of terms) {
    into.set(w, (into.get(w) ?? 0) + tf * multiplier);
  }
  return tokenCount;
}

function topWeightedTerms(map: Map<string, number>, cap = MAX_TERMS_PER_TARGET): [string, number][] {
  if (map.size <= cap) return [...map.entries()];
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, cap);
}

export class KnowledgeIndex {
  private lastSyncMs = 0;
  private fileMtimes = new Map<string, string>();
  private conceptMatchers: ConceptMatcherEntry[] = [];
  private conceptAliases = new Map<string, string>();
  private activeGoalsCache: ActiveGoalRef[] = [];
  readonly embedder: EmbeddingProvider;
  private _hasFts5 = false;

  constructor(private readonly deps: KnowledgeIndexDeps) {
    this.embedder = deps.embedder ?? new LocalSemanticEmbeddingProvider(384);
    this.ensureSchema();
  }

  get hasFts5(): boolean {
    return this._hasFts5;
  }

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private ensureSchema(): void {
    this.deps.db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_os_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        path TEXT,
        url TEXT,
        content_hash TEXT NOT NULL,
        seen_by_Owner INTEGER NOT NULL DEFAULT 0,
        is_private INTEGER NOT NULL DEFAULT 0,
        concepts_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        aliases_json TEXT NOT NULL DEFAULT '[]',
        verification_state TEXT NOT NULL DEFAULT 'draft',
        valid_from TEXT,
        valid_until TEXT,
        superseded_by TEXT,
        temporal_status TEXT NOT NULL DEFAULT 'current',
        updated_at TEXT,
        indexed_at TEXT NOT NULL,
        token_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_kos_items_kind ON knowledge_os_items(kind);

      CREATE TABLE IF NOT EXISTS knowledge_os_passages (
        passage_id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        heading TEXT,
        locator TEXT,
        text TEXT NOT NULL,
        token_count INTEGER NOT NULL DEFAULT 0,
        start_offset INTEGER,
        end_offset INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_kos_passages_item ON knowledge_os_passages(item_id);

      CREATE TABLE IF NOT EXISTS knowledge_os_terms (
        term TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        weight REAL NOT NULL,
        PRIMARY KEY(term, target_kind, target_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS idx_kos_terms_item ON knowledge_os_terms(item_id);

      CREATE TABLE IF NOT EXISTS knowledge_os_edges (
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        weight REAL NOT NULL,
        detail TEXT,
        valid_from TEXT,
        valid_until TEXT,
        PRIMARY KEY(from_id, to_id, kind)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS idx_kos_edges_to ON knowledge_os_edges(to_id);

      CREATE TABLE IF NOT EXISTS knowledge_os_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Safe online column migrations for pre-existing board.sqlite databases
    const safeAddColumn = (table: string, colDef: string) => {
      try {
        this.deps.db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`);
      } catch {
        // Column already exists
      }
    };
    safeAddColumn('knowledge_os_items', "aliases_json TEXT NOT NULL DEFAULT '[]'");
    safeAddColumn('knowledge_os_items', "verification_state TEXT NOT NULL DEFAULT 'draft'");
    safeAddColumn('knowledge_os_passages', 'start_offset INTEGER');
    safeAddColumn('knowledge_os_passages', 'end_offset INTEGER');

    const { hasFts5 } = ensureRetrievalSchema(this.deps.db);
    this._hasFts5 = hasFts5;
  }

  get db(): DatabaseSync {
    return this.deps.db;
  }

  activeGoals(): ActiveGoalRef[] {
    return this.activeGoalsCache;
  }

  /** Resolves a concept slug, title, or alias to its canonical Library Tree concept id. */
  canonicalizeConcept(raw: string): string {
    const clean = raw.replace(/^concept:/, '').trim();
    if (!clean) return clean;
    const key = foldBasic(clean).replace(/[^a-z0-9:_-]+/g, ' ').trim();
    return this.conceptAliases.get(key) ?? this.conceptAliases.get(key.replace(/[-_]+/g, ' ')) ?? clean;
  }

  /** Matches free text against known Library Tree topics, titles, and aliases. */
  matchConcepts(text: string, explicit: string[] = []): string[] {
    const matched = new Set<string>(explicit.map(c => this.canonicalizeConcept(c)).filter(Boolean));
    if (!text || !this.conceptMatchers.length) return [...matched];
    const normalized = ` ${text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9:_-]+/g, ' ')} `;
    for (const entry of this.conceptMatchers) {
      if (matched.has(entry.id)) continue;
      for (const pattern of entry.patterns) {
        if (pattern.length >= 3 && normalized.includes(` ${pattern} `)) {
          matched.add(entry.id);
          break;
        }
      }
    }
    return [...matched].slice(0, 16);
  }

  /** Returns all linkable wiki & concept entities with their titles and aliases for automatic [[wikilink]] discovery. */
  knownLinkableEntities(): Array<{ id: string; slug: string; title: string; kind: KnowledgeLayer; aliases: string[] }> {
    const rows = this.deps.db
      .prepare("SELECT id, kind, title, aliases_json FROM knowledge_os_items WHERE kind IN ('wiki', 'concept') AND is_private = 0")
      .all() as { id: string; kind: KnowledgeLayer; title: string; aliases_json: string | null }[];
    return rows.map(r => {
      let aliases: string[] = [];
      try {
        const parsed = JSON.parse(r.aliases_json ?? '[]');
        if (Array.isArray(parsed)) aliases = parsed.map(String).filter(Boolean);
      } catch { /* ignore */ }
      const slug = r.id.replace(/^(?:wiki|concept):/, '');
      return { id: r.id, slug, title: r.title, kind: r.kind, aliases };
    });
  }

  /** Ensures index is fresh without thrashing on every single request. */
  ensureFresh(force = false): KnowledgeIndexStats {
    const now = this.nowMs();
    const rowCount = (this.deps.db.prepare('SELECT count(*) as c FROM knowledge_os_items').get() as { c: number }).c;
    if (!force && rowCount > 0 && now - this.lastSyncMs < SYNC_COOLDOWN_MS) {
      return this.stats();
    }
    return this.sync(force);
  }

  /** Incrementally indexes one item (used by both sync() and instant board_ingest). */
  upsertItem(input: IndexItemInput, precomputedHash?: string): boolean {
    const db = this.deps.db;
    const nowIso = new Date(this.nowMs()).toISOString();
    const aliases = [...new Set((input.aliases ?? []).map(a => a.trim()).filter(Boolean))];
    const verificationState: VerificationState =
      input.verificationState ??
      (input.temporal.status === 'superseded'
        ? 'stale'
        : input.temporal.status === 'disputed'
          ? 'contradicted'
          : input.kind === 'wiki' || input.kind === 'claim' || input.kind === 'concept' || input.kind === 'source'
            ? 'verified'
            : 'draft');

    // Enforce full-text privacy guard: any career/private word in title, summary, or any passage marks the item private.
    const fullTextPrivate =
      input.isPrivate ||
      isCareerText(`${input.title} ${input.summary}`) ||
      input.passages.some(p => isCareerText(`${p.heading ?? ''} ${p.text}`));

    const contentHash =
      precomputedHash ??
      sha256(
        JSON.stringify([
          'v2-bm25f',
          input.kind,
          input.title,
          input.summary,
          input.path,
          input.url,
          input.seenByOwner,
          fullTextPrivate,
          input.concepts,
          input.tags,
          aliases,
          verificationState,
          input.temporal,
          input.passages,
          input.edges,
        ]),
      );

    const existing = db
      .prepare('SELECT content_hash FROM knowledge_os_items WHERE id = ?')
      .get(input.id) as { content_hash: string } | undefined;
    if (existing && existing.content_hash === contentHash) {
      return false;
    }

    const itemTerms = new Map<string, number>();
    let itemTokenCount = 0;
    itemTokenCount += buildTermWeights(input.title, 4.0, itemTerms);
    itemTokenCount += buildTermWeights([...input.concepts, ...aliases].join(' '), 3.5, itemTerms);
    itemTokenCount += buildTermWeights(input.tags.join(' '), 2.5, itemTerms);
    itemTokenCount += buildTermWeights(input.summary, 2.0, itemTerms);

    const preparedPassages = input.passages.slice(0, MAX_PASSAGES_PER_ITEM).map((p, idx) => {
      const pTerms = new Map<string, number>();
      let pTokens = 0;
      if (p.heading) pTokens += buildTermWeights(p.heading, 2.5, pTerms);
      pTokens += buildTermWeights(p.text, 1.0, pTerms);
      for (const [term, w] of pTerms) {
        itemTerms.set(term, (itemTerms.get(term) ?? 0) + Math.min(w, 3) * 0.45);
      }
      return {
        passageId: `${input.id}::p${idx + 1}`,
        ordinal: idx + 1,
        heading: p.heading,
        locator: p.locator,
        text: p.text,
        startOffset: p.startOffset ?? null,
        endOffset: p.endOffset ?? null,
        tokenCount: Math.max(1, pTokens),
        terms: topWeightedTerms(pTerms, 160),
      };
    });

    db.prepare('DELETE FROM knowledge_os_terms WHERE item_id = ?').run(input.id);
    db.prepare('DELETE FROM knowledge_os_passages WHERE item_id = ?').run(input.id);
    db.prepare('DELETE FROM knowledge_os_edges WHERE from_id = ?').run(input.id);

    db.prepare(`
      INSERT OR REPLACE INTO knowledge_os_items(
        id, kind, title, summary, path, url, content_hash,
        seen_by_Owner, is_private, concepts_json, tags_json,
        aliases_json, verification_state,
        valid_from, valid_until, superseded_by, temporal_status,
        updated_at, indexed_at, token_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.kind,
      input.title.slice(0, 240),
      input.summary.slice(0, 600),
      input.path,
      input.url,
      contentHash,
      input.seenByOwner ? 1 : 0,
      fullTextPrivate ? 1 : 0,
      JSON.stringify(input.concepts),
      JSON.stringify(input.tags),
      JSON.stringify(aliases),
      verificationState,
      input.temporal.validFrom,
      input.temporal.validUntil,
      input.temporal.supersededBy,
      input.temporal.status,
      input.updatedAt,
      nowIso,
      Math.max(1, itemTokenCount),
    );

    const insertTerm = db.prepare(
      'INSERT OR REPLACE INTO knowledge_os_terms(term, target_kind, target_id, item_id, weight) VALUES (?, ?, ?, ?, ?)',
    );
    for (const [term, weight] of topWeightedTerms(itemTerms, MAX_TERMS_PER_TARGET)) {
      insertTerm.run(term, 'item', input.id, input.id, weight);
    }

    const insertPassage = db.prepare(
      'INSERT INTO knowledge_os_passages(passage_id, item_id, ordinal, heading, locator, text, token_count, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const p of preparedPassages) {
      insertPassage.run(p.passageId, input.id, p.ordinal, p.heading, p.locator, p.text, p.tokenCount, p.startOffset, p.endOffset);
      for (const [term, weight] of p.terms) {
        insertTerm.run(term, 'passage', p.passageId, input.id, weight);
      }
    }

    // Index column-weighted BM25F fields + optional FTS5 + dense semantic vector
    const headingsText = preparedPassages
      .map(p => p.heading)
      .filter((h): h is string => Boolean(h))
      .join(' ');
    const claimsText =
      input.kind === 'claim' && verificationState === 'verified'
        ? `${input.summary}\n${preparedPassages.map(p => p.text).join('\n')}`
        : verificationState === 'verified'
          ? input.summary
          : '';
    const bodyText =
      input.kind === 'claim'
        ? preparedPassages.map(p => p.text).join('\n')
        : `${input.summary}\n${preparedPassages.map(p => p.text).join('\n')}`;

    upsertRetrievalIndexItem(
      db,
      {
        itemId: input.id,
        kind: input.kind,
        verificationState,
        title: input.title,
        aliasesAndTags: [...new Set([...aliases, ...input.concepts, ...input.tags].map(s => s.trim()).filter(Boolean))].join(' '),
        headings: headingsText,
        claimsText,
        bodyText,
      },
      this._hasFts5,
      this.embedder,
    );

    const insertEdge = db.prepare(
      'INSERT OR REPLACE INTO knowledge_os_edges(from_id, to_id, kind, weight, detail, valid_from, valid_until) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const edgeMap = new Map<string, IndexEdgeInput>();
    for (const concept of input.concepts) {
      const target = concept.startsWith('concept:') ? concept : `concept:${concept}`;
      if (target !== input.id) {
        edgeMap.set(`${target}|mentions-concept`, { to: target, kind: 'mentions-concept', weight: 1.0 });
      }
    }
    for (const edge of input.edges) {
      if (!edge.to || edge.to === input.id) continue;
      const key = `${edge.to}|${edge.kind}`;
      const prev = edgeMap.get(key);
      if (!prev || edge.weight > prev.weight) edgeMap.set(key, edge);
    }
    for (const edge of edgeMap.values()) {
      insertEdge.run(
        input.id,
        edge.to,
        edge.kind,
        edge.weight,
        edge.detail ?? null,
        edge.validFrom ?? input.temporal.validFrom,
        edge.validUntil ?? input.temporal.validUntil,
      );
    }

    return true;
  }

  /** Explicitly update Owner's direct read status on an indexed item (e.g. ingested PDF/URL). */
  setItemSeen(id: string, seen: boolean): boolean {
    const db = this.deps.db;
    const val = seen ? 1 : 0;
    const res = db.prepare('UPDATE knowledge_os_items SET seen_by_Owner = ? WHERE id = ?').run(val, id);
    try {
      db.prepare('UPDATE knowledge_ingested_items SET seen_by_Owner = ? WHERE id = ?').run(val, id);
    } catch { /* table may not be initialized yet */ }
    return Number(res.changes ?? 0) > 0;
  }

  /** Full incremental sync across all local substrates. */
  sync(force = false): KnowledgeIndexStats {
    const db = this.deps.db;
    const nowIso = new Date(this.nowMs()).toISOString();
    const seenIds = new Set<string>();

    const openedKeys = this.loadOpenedArtifactIds();
    const seenConcepts = this.loadSeenConceptIds();

    const treeView = this.deps.libraryTree();
    const topics: LibraryTopic[] = treeView.tree?.topics ?? [];
    this.buildConceptMatchers(topics);

    db.exec('BEGIN');
    try {
      for (const topic of topics) {
        const id = `concept:${topic.id}`;
        seenIds.add(id);
        const goals = topic.learning?.goals ?? [];
        const prereqs = [...new Set([...(topic.prerequisites ?? []), ...(topic.learning?.prerequisites ?? [])])];
        const summary = [topic.axis ? `Axis: ${topic.axis}` : '', ...goals].filter(Boolean).join(' · ');
        const edges: IndexEdgeInput[] = prereqs.map(p => ({
          to: `concept:${p}`,
          kind: 'prerequisite-of',
          weight: 1.2,
        }));
        if (topic.parent) edges.push({ to: `concept:${topic.parent}`, kind: 'links-to', weight: 0.9 });
        if (topic.homeArtifactId) edges.push({ to: `document:${topic.homeArtifactId}`, kind: 'links-to', weight: 1.1 });

        this.upsertItem({
          id,
          kind: 'concept',
          title: topic.title,
          summary,
          path: null,
          url: `/bibliotheque?topic=${encodeURIComponent(topic.id)}`,
          seenByOwner: seenConcepts.has(topic.id),
          isPrivate: isCareerText(`${topic.title} ${summary}`),
          concepts: [topic.id],
          tags: [topic.axis, ...(topic.aliases ?? [])].filter(Boolean),
          aliases: topic.aliases ?? [],
          verificationState: 'verified',
          temporal: { validFrom: topic.learning?.since ?? null, validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' },
          updatedAt: topic.learning?.since ?? null,
          passages: goals.length ? [{ heading: 'Learning goals', locator: `concept:${topic.id}`, text: goals.join('\n') }] : [],
          edges,
        });
      }

      const artifactToSources = new Map<string, Set<string>>();
      const urlToSources = new Map<string, Set<string>>();
      this.syncWikiEntries(seenIds, seenConcepts, nowIso, force);
      this.syncKnowledgeSources(seenIds, openedKeys, nowIso, force, artifactToSources, urlToSources);
      this.syncIngestedReadingState(openedKeys, urlToSources);
      this.syncBoardArtifacts(seenIds, openedKeys, nowIso, artifactToSources, urlToSources);
      this.syncMemorySubstrate(seenIds, nowIso, force);
      this.syncLearningSubstrate(seenIds, nowIso, force);

      const existingRows = db
        .prepare("SELECT id FROM knowledge_os_items WHERE id NOT LIKE 'ingested:%' AND id NOT LIKE 'claim:ingested:%'")
        .all() as { id: string }[];
      for (const row of existingRows) {
        if (!seenIds.has(row.id)) {
          db.prepare('DELETE FROM knowledge_os_terms WHERE item_id = ?').run(row.id);
          db.prepare('DELETE FROM knowledge_os_passages WHERE item_id = ?').run(row.id);
          db.prepare('DELETE FROM knowledge_os_edges WHERE from_id = ?').run(row.id);
          deleteRetrievalIndexItem(db, row.id, this._hasFts5);
          db.prepare('DELETE FROM knowledge_os_items WHERE id = ?').run(row.id);
        }
      }

      db.prepare('INSERT OR REPLACE INTO knowledge_os_meta(key, value) VALUES (?, ?)').run('last_synced_at', nowIso);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    this.lastSyncMs = this.nowMs();
    return this.stats();
  }

  private buildConceptMatchers(topics: LibraryTopic[]): void {
    this.conceptAliases.clear();
    const treeAliases = this.deps.libraryTree().aliases ?? {};
    for (const [alias, target] of Object.entries(treeAliases)) {
      const k = foldBasic(alias).replace(/[^a-z0-9:_-]+/g, ' ').trim();
      if (k) this.conceptAliases.set(k, target);
    }
    this.conceptMatchers = topics.map(t => {
      const patterns = new Set<string>();
      const add = (raw: string) => {
        const cleaned = raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9:_-]+/g, ' ').trim();
        if (cleaned.length >= 2) this.conceptAliases.set(cleaned, t.id);
        if (cleaned.length >= 3) patterns.add(cleaned);
        const hyphenToSpace = cleaned.replace(/[-_]+/g, ' ').trim();
        if (hyphenToSpace.length >= 2) this.conceptAliases.set(hyphenToSpace, t.id);
        if (hyphenToSpace.length >= 3) patterns.add(hyphenToSpace);
      };
      add(t.id);
      add(t.title);
      for (const alias of t.aliases ?? []) add(alias);
      return { id: t.id, title: t.title, patterns: [...patterns] };
    });
  }

  private loadOpenedArtifactIds(): Set<string> {
    const out = new Set<string>();
    try {
      const rows = this.deps.db.prepare('SELECT key FROM catalogue_opens').all() as { key: string }[];
      for (const r of rows) {
        out.add(r.key);
        const colon = r.key.indexOf(':');
        if (colon >= 0) out.add(r.key.slice(colon + 1));
      }
    } catch { /* ignore */ }
    try {
      const notes = this.deps.db.prepare("SELECT DISTINCT page_id FROM page_notes WHERE author_kind = 'owner'").all() as { page_id: string }[];
      for (const n of notes) out.add(n.page_id);
    } catch { /* ignore */ }
    return out;
  }

  private loadSeenConceptIds(): Set<string> {
    const out = new Set<string>();
    try {
      const rows = this.deps.db.prepare('SELECT DISTINCT concept FROM concept_evidence').all() as { concept: string }[];
      for (const r of rows) out.add(r.concept);
    } catch { /* ignore */ }
    try {
      const rows = this.deps.db.prepare('SELECT DISTINCT concept FROM concept_view_credits').all() as { concept: string }[];
      for (const r of rows) out.add(r.concept);
    } catch { /* ignore */ }
    return out;
  }

  private syncWikiEntries(seenIds: Set<string>, seenConcepts: Set<string>, nowIso: string, force: boolean): void {
    const root = this.deps.wikiRoot();
    const skip = new Set(['index.md', 'log.md', 'readme.md', 'schema.md']);
    for (const file of safeListDir(root)) {
      if (!file.endsWith('.md') || skip.has(file.toLowerCase())) continue;
      const fullPath = join(root, file);
      const id = `wiki:${file.replace(/\.md$/i, '')}`;
      seenIds.add(id);
      const fileData = safeReadText(root, fullPath);
      if (!fileData) continue;
      const mtimeKey = `${fullPath}:${fileData.mtimeMs}`;
      if (!force && this.fileMtimes.get(id) === mtimeKey) continue;

      const parsed = parseFrontMatter(fileData.text);
      const slug = (typeof parsed.data.id === 'string' && parsed.data.id.trim()) || file.replace(/\.md$/i, '');
      const title = (typeof parsed.data.title === 'string' && parsed.data.title.trim()) || extractMarkdownTitle(parsed.body, slug);
      const topics = Array.isArray(parsed.data.topics) ? parsed.data.topics.map(String) : [];
      const sources = Array.isArray(parsed.data.sources) ? parsed.data.sources.map(String) : [];
      const metRaw = typeof parsed.data.met === 'string' ? parsed.data.met.toLowerCase() : '';
      const explicitNotMet = metRaw.includes('not recorded') || metRaw.includes('pas encore') || metRaw === 'false' || metRaw === 'no';
      const explicitMet = Boolean(metRaw) && !explicitNotMet;
      const concepts = this.matchConcepts(`${title} ${parsed.body.slice(0, 4000)}`, [slug, ...topics]);
      const seenByOwner = explicitMet || (!explicitNotMet && concepts.some(c => seenConcepts.has(c)));

      const edges: IndexEdgeInput[] = [];
      for (const link of extractWikilinks(parsed.body)) {
        edges.push({ to: `wiki:${link}`, kind: 'links-to', weight: 1.1 });
        edges.push({ to: `memory-note:${link}`, kind: 'links-to', weight: 0.85 });
      }
      for (const s of sources) {
        const cleanSource = s.replace(/^source:/, '').trim();
        if (cleanSource) edges.push({ to: `source:${cleanSource}`, kind: 'cites-source', weight: 1.0 });
      }

      const summary =
        (typeof parsed.data.summary === 'string' && parsed.data.summary.trim()) || extractSummary(parsed.body);
      const wikiAliases = Array.isArray(parsed.data.aliases) ? parsed.data.aliases.map(String) : [];
      const rawVer = typeof parsed.data.verification === 'string'
        ? parsed.data.verification.toLowerCase()
        : typeof parsed.data.status === 'string'
          ? parsed.data.status.toLowerCase()
          : '';
      const wikiVerState: VerificationState =
        rawVer === 'draft' || rawVer === 'stale' || rawVer === 'contradicted' || rawVer === 'verified'
          ? rawVer
          : rawVer === 'superseded' || rawVer === 'obsolete'
            ? 'stale'
            : 'verified';

      this.upsertItem({
        id,
        kind: 'wiki',
        title,
        summary,
        path: fullPath,
        url: `/bibliotheque/${encodeURIComponent(slug)}`,
        seenByOwner,
        isPrivate: parsed.data.private === 'true' || isCareerText(`${title} ${summary} ${parsed.body}`),
        concepts,
        tags: ['wiki', ...topics],
        aliases: wikiAliases,
        verificationState: wikiVerState,
        temporal: {
          validFrom: typeof parsed.data.updated === 'string' ? parsed.data.updated : null,
          validUntil: null,
          ingestedAt: nowIso,
          supersededBy: null,
          status: wikiVerState === 'stale' ? 'superseded' : wikiVerState === 'contradicted' ? 'disputed' : 'current',
        },
        updatedAt: new Date(fileData.mtimeMs).toISOString(),
        passages: chunkTextIntoPassages(parsed.body, `wiki:${slug}`),
        edges,
      });
      this.fileMtimes.set(id, mtimeKey);
    }
  }

  private static normalizeSourceUrl(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const u = new URL(raw.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      u.hash = '';
      return u.toString().replace(/\/+$/, '').toLowerCase();
    } catch {
      return null;
    }
  }

  private syncIngestedReadingState(openedKeys: Set<string>, urlToSources: Map<string, Set<string>>): void {
    const db = this.deps.db;
    let rows: { id: string; url: string | null; seen_by_Owner: number }[] = [];
    try {
      rows = db.prepare('SELECT id, url, seen_by_Owner FROM knowledge_ingested_items').all() as typeof rows;
    } catch {
      return;
    }
    for (const r of rows) {
      const normUrl = KnowledgeIndex.normalizeSourceUrl(r.url);
      if (normUrl) {
        const set = urlToSources.get(normUrl) ?? new Set<string>();
        set.add(r.id);
        urlToSources.set(normUrl, set);
      }
      if (r.seen_by_Owner === 0 && openedKeys.has(r.id)) {
        db.prepare('UPDATE knowledge_ingested_items SET seen_by_Owner = 1 WHERE id = ?').run(r.id);
        db.prepare('UPDATE knowledge_os_items SET seen_by_Owner = 1 WHERE id = ?').run(r.id);
      }
    }
  }

  private syncKnowledgeSources(
    seenIds: Set<string>,
    openedKeys: Set<string>,
    nowIso: string,
    force: boolean,
    artifactToSources: Map<string, Set<string>>,
    urlToSources: Map<string, Set<string>>,
  ): void {
    const sourcesRoot = join(this.deps.learningRoot(), 'knowledge', 'sources');
    for (const entry of safeListDir(sourcesRoot)) {
      const dir = join(sourcesRoot, entry);
      let isDir = false;
      try { isDir = lstatSync(dir).isDirectory(); } catch { isDir = false; }
      if (!isDir) continue;

      const metaFile = safeReadText(sourcesRoot, join(dir, 'meta.json'));
      if (!metaFile) continue;
      let meta: Record<string, unknown>;
      try { meta = JSON.parse(metaFile.text); } catch { continue; }

      const sourceId = `source:${entry}`;
      seenIds.add(sourceId);
      const title = String(meta.title ?? entry);
      const author = typeof meta.author === 'string' ? meta.author : null;
      const sourceUrl = typeof meta.url === 'string' ? meta.url : null;
      const pageArtifact = typeof meta.page_artifact === 'string' ? meta.page_artifact : null;
      if (pageArtifact) {
        const set = artifactToSources.get(pageArtifact) ?? new Set<string>();
        set.add(sourceId);
        artifactToSources.set(pageArtifact, set);
      }
      const normUrl = KnowledgeIndex.normalizeSourceUrl(sourceUrl);
      if (normUrl) {
        const set = urlToSources.get(normUrl) ?? new Set<string>();
        set.add(sourceId);
        urlToSources.set(normUrl, set);
      }
      const isPrivate = isCareerText([title, author, sourceUrl, entry].filter(Boolean).join(' '));
      // Independent two-layer rule: reading an agent explainer artifact (pageArtifact) does NOT
      // mark the raw PDF/URL source itself as read by Owner. They are linked via an explains edge.
      const seenByOwner = Boolean(openedKeys.has(entry) || openedKeys.has(sourceId));

      let rawText = '';
      for (const candidate of ['current.md', 'text.md', 'content.md', 'source.md', 'raw.md', 'text.txt', 'current.txt']) {
        const read = safeReadText(sourcesRoot, join(dir, candidate));
        if (read && read.text.trim()) {
          rawText = read.text;
          break;
        }
      }
      if (!rawText) {
        const versionsDir = join(dir, 'versions');
        for (const vf of safeListDir(versionsDir).reverse()) {
          if (vf.endsWith('.md') || vf.endsWith('.txt')) {
            const read = safeReadText(sourcesRoot, join(versionsDir, vf));
            if (read && read.text.trim()) {
              rawText = read.text;
              break;
            }
          }
        }
      }

      const mtimeKey = `${dir}:${metaFile.mtimeMs}:${rawText.length}`;
      const claimsFile = safeReadText(sourcesRoot, join(dir, 'claims.json'));
      const remarksFile = safeReadText(sourcesRoot, join(dir, 'remarks.json')) ?? safeReadText(sourcesRoot, join(dir, 'notes.json'));
      const fullStamp = `${mtimeKey}:${claimsFile?.mtimeMs ?? 0}:${remarksFile?.mtimeMs ?? 0}:seen=${seenByOwner ? 1 : 0}`;

      let claimsArr: Record<string, unknown>[] = [];
      if (claimsFile) {
        try {
          const parsed = JSON.parse(claimsFile.text);
          claimsArr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.claims) ? parsed.claims : [];
        } catch { claimsArr = []; }
      }
      for (const c of claimsArr) {
        const cid = String(c.claimId ?? c.id ?? '').trim();
        if (cid) seenIds.add(`claim:${entry}/${cid}`);
      }

      if (!force && this.fileMtimes.get(sourceId) === fullStamp) continue;

      const concepts = this.matchConcepts(`${title} ${rawText.slice(0, 5000)}`);
      const edges: IndexEdgeInput[] = [];
      if (pageArtifact) edges.push({ to: `document:${pageArtifact}`, kind: 'links-to', weight: 1.0 });

      let remarksArr: Record<string, unknown>[] = [];
      if (remarksFile) {
        try {
          const parsed = JSON.parse(remarksFile.text);
          remarksArr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.notes) ? parsed.notes : [];
        } catch { remarksArr = []; }
      }
      for (const remark of remarksArr) {
        const rKind = String(remark.kind ?? '');
        const edgeKind: KnowledgeEdgeKind =
          rKind === 'disagreement' || rKind === 'counter-argument' || rKind === 'contradiction'
            ? 'contradicts'
            : rKind === 'evolution'
              ? 'supersedes'
              : 'links-to';
        const targets = Array.isArray(remark.sourceIds) ? remark.sourceIds.map(String) : [];
        for (const t of targets) {
          if (t && t !== entry) {
            edges.push({ to: `source:${t}`, kind: edgeKind, weight: 1.15, detail: String(remark.text ?? '').slice(0, 240) });
          }
        }
      }

      const summary = [
        author ? `By ${author}` : '',
        typeof meta.date === 'string' ? meta.date : '',
        rawText ? extractSummary(rawText, 240) : '',
      ]
        .filter(Boolean)
        .join(' — ');

      this.upsertItem({
        id: sourceId,
        kind: 'source',
        title,
        summary,
        path: dir,
        url: `/sources/${encodeURIComponent(entry)}`,
        seenByOwner,
        isPrivate,
        concepts,
        tags: ['source', ...(typeof meta.kind === 'string' ? [meta.kind] : [])],
        temporal: {
          validFrom: typeof meta.date === 'string' ? meta.date : null,
          validUntil: null,
          ingestedAt: typeof meta.captured_at === 'string' ? meta.captured_at : nowIso,
          supersededBy: null,
          status: 'current',
        },
        updatedAt: typeof meta.captured_at === 'string' ? meta.captured_at : new Date(metaFile.mtimeMs).toISOString(),
        passages: rawText ? chunkTextIntoPassages(rawText, `src:${entry}`) : [],
        edges,
      });

      for (const c of claimsArr) {
        const cid = String(c.claimId ?? c.id ?? '').trim();
        const quote = String(c.quote ?? c.text ?? '').trim();
        if (!cid || !quote) continue;
        const claimId = `claim:${entry}/${cid}`;
        const claimConcepts = this.matchConcepts(
          quote,
          Array.isArray(c.concepts) ? c.concepts.map(String) : concepts,
        );
        const speaker = typeof c.speaker === 'string' ? c.speaker : author;
        const statedAt = typeof c.statedAt === 'string' ? c.statedAt : typeof meta.date === 'string' ? meta.date : null;
        const claimKind = typeof c.kind === 'string' ? c.kind : 'observed';
        const keywords = Array.isArray(c.keywords) ? c.keywords.map(String) : [];

        this.upsertItem({
          id: claimId,
          kind: 'claim',
          title: `${speaker ? `${speaker}: ` : ''}${quote.slice(0, 120)}${quote.length > 120 ? '…' : ''}`,
          summary: quote.slice(0, 420),
          path: join(dir, 'claims.json'),
          url: `/sources/${encodeURIComponent(entry)}`,
          seenByOwner,
          isPrivate: isPrivate || isCareerText(quote),
          concepts: claimConcepts,
          tags: ['claim', claimKind, ...keywords],
          temporal: {
            validFrom: statedAt,
            validUntil: null,
            ingestedAt: nowIso,
            supersededBy: null,
            status: 'current',
          },
          updatedAt: statedAt,
          passages: [
            {
              heading: `${title}${speaker ? ` (${speaker})` : ''}`,
              locator: typeof (c.locator as { value?: unknown })?.value === 'string' ? String((c.locator as { value: string }).value) : cid,
              text: quote,
            },
          ],
          edges: [{ to: sourceId, kind: 'cites-source', weight: 1.25 }],
        });
      }

      this.fileMtimes.set(sourceId, fullStamp);
    }
  }

  private syncBoardArtifacts(
    seenIds: Set<string>,
    openedKeys: Set<string>,
    nowIso: string,
    artifactToSources: Map<string, Set<string>>,
    urlToSources: Map<string, Set<string>>,
  ): void {
    const db = this.deps.db;
    let rows: {
      id: string;
      title: string;
      summary: string | null;
      project: string | null;
      purpose: string | null;
      origin: string | null;
      registered_at: string | null;
      updated_at: string | null;
      replaced_by: string | null;
      manifest_json: string | null;
    }[] = [];

    try {
      rows = db
        .prepare(`
          SELECT id, title, summary, project, purpose, origin, registered_at, updated_at, replaced_by, manifest_json
          FROM artifacts
          WHERE id NOT IN (SELECT id FROM artifact_deletions)
        `)
        .all() as typeof rows;
    } catch {
      try {
        rows = db
          .prepare('SELECT id, title, summary, project, purpose, origin, registered_at, updated_at, NULL as replaced_by, manifest_json FROM artifacts')
          .all() as typeof rows;
      } catch {
        return;
      }
    }

    const sectionsByDoc = new Map<string, { heading: string | null; text: string }[]>();
    try {
      const secRows = db
        .prepare('SELECT artifact_id, heading, body FROM native_document_sections ORDER BY artifact_id, position')
        .all() as { artifact_id: string; heading: string | null; body: string | null }[];
      for (const s of secRows) {
        if (!s.body?.trim()) continue;
        const list = sectionsByDoc.get(s.artifact_id) ?? [];
        list.push({ heading: s.heading, text: s.body.trim() });
        sectionsByDoc.set(s.artifact_id, list);
      }
    } catch { /* ignore */ }

    const notesByPage = new Map<string, string[]>();
    try {
      const noteRows = db
        .prepare("SELECT page_id, text FROM page_notes WHERE author_kind = 'owner' AND text IS NOT NULL")
        .all() as { page_id: string; text: string }[];
      for (const n of noteRows) {
        const list = notesByPage.get(n.page_id) ?? [];
        list.push(n.text);
        notesByPage.set(n.page_id, list);
      }
    } catch { /* ignore */ }

    for (const row of rows) {
      const id = `document:${row.id}`;
      seenIds.add(id);
      const manifest = (() => {
        if (!row.manifest_json) return null;
        try { return JSON.parse(row.manifest_json) as Record<string, unknown>; } catch { return null; }
      })();

      const docSections = sectionsByDoc.get(row.id) ?? [];
      const userNotes = notesByPage.get(row.id) ?? [];
      const passages: RawPassageInput[] = [];
      for (let i = 0; i < docSections.length && passages.length < 30; i++) {
        const sec = docSections[i];
        passages.push({
          heading: sec.heading,
          locator: sec.heading ? `§${sec.heading}` : `section.${i + 1}`,
          text: stripHtml(sec.text).slice(0, MAX_PASSAGE_CHARS),
        });
      }
      if (userNotes.length) {
        passages.push({
          heading: 'Owner notes',
          locator: 'notes',
          text: userNotes.join('\n').slice(0, MAX_PASSAGE_CHARS),
        });
      }

      const explicitConcepts: string[] = [];
      if (Array.isArray(manifest?.teaches)) {
        for (const t of manifest.teaches) {
          if (typeof t === 'string') explicitConcepts.push(t);
          else if (t && typeof (t as { concept?: unknown }).concept === 'string') explicitConcepts.push((t as { concept: string }).concept);
        }
      }
      const combinedText = `${row.title} ${row.summary ?? ''} ${passages.map(p => p.text).join(' ').slice(0, 3000)}`;
      const concepts = this.matchConcepts(combinedText, explicitConcepts);

      const edges: IndexEdgeInput[] = [];
      const explainedSources = new Set<string>(artifactToSources.get(row.id) ?? []);
      const originObj = manifest?.origin && typeof manifest.origin === 'object' ? (manifest.origin as Record<string, unknown>) : null;
      const originUrl = KnowledgeIndex.normalizeSourceUrl(typeof originObj?.url === 'string' ? originObj.url : null);
      if (originUrl) {
        for (const srcId of urlToSources.get(originUrl) ?? []) explainedSources.add(srcId);
      }
      for (const srcId of explainedSources) {
        edges.push({ to: srcId, kind: 'explains', weight: 1.15, detail: 'Board explainer artifact for raw source' });
      }
      const supersededBy = row.replaced_by ? `document:${row.replaced_by}` : null;
      if (supersededBy) {
        edges.push({ to: supersededBy, kind: 'supersedes', weight: 0.9, detail: 'Replaced by newer Board document' });
      }
      if (Array.isArray(manifest?.contradictions)) {
        for (const c of manifest.contradictions as Record<string, unknown>[]) {
          if (c?.status === 'open' && typeof (c.source as { artifactId?: unknown })?.artifactId === 'string') {
            edges.push({
              to: `document:${(c.source as { artifactId: string }).artifactId}`,
              kind: 'contradicts',
              weight: 1.2,
              detail: String(c.reason ?? 'Recorded contradiction').slice(0, 220),
            });
          }
        }
      }

      const hasOpenContradiction = edges.some(e => e.kind === 'contradicts');
      const temporalStatus: TemporalStatus = supersededBy ? 'superseded' : hasOpenContradiction ? 'disputed' : 'current';
      const docVerState: VerificationState = supersededBy ? 'stale' : hasOpenContradiction ? 'contradicted' : 'verified';

      this.upsertItem({
        id,
        kind: 'document',
        title: row.title || row.id,
        summary: (row.summary ?? '').slice(0, 420),
        path: null,
        url: `/bibliotheque/${encodeURIComponent(row.id)}`,
        seenByOwner: openedKeys.has(row.id) || userNotes.length > 0,
        isPrivate: isCareerText(`${row.title} ${row.summary ?? ''}`),
        concepts,
        tags: [row.project, row.purpose, row.origin].filter((v): v is string => Boolean(v)),
        verificationState: docVerState,
        temporal: {
          validFrom: row.registered_at,
          validUntil: supersededBy ? (row.updated_at ?? nowIso) : null,
          ingestedAt: row.registered_at ?? nowIso,
          supersededBy,
          status: temporalStatus,
        },
        updatedAt: row.updated_at ?? row.registered_at,
        passages,
        edges,
      });
    }
  }

  private syncMemorySubstrate(seenIds: Set<string>, nowIso: string, force: boolean): void {
    const memoryRoot = this.deps.memoryRoot();

    const memoryMdPath = join(memoryRoot, 'MEMORY.md');
    const memoryMd = safeReadText(memoryRoot, memoryMdPath);
    if (memoryMd) {
      const id = 'memory-note:MEMORY';
      seenIds.add(id);
      const stamp = `${memoryMdPath}:${memoryMd.mtimeMs}`;
      if (force || this.fileMtimes.get(id) !== stamp) {
        const wikilinks = extractWikilinks(memoryMd.text);
        const concepts = this.matchConcepts(memoryMd.text.slice(0, 8000));
        this.upsertItem({
          id,
          kind: 'memory-note',
          title: 'MEMORY.md — Mémoire vivante',
          summary: extractSummary(memoryMd.text, 320),
          path: memoryMdPath,
          url: null,
          seenByOwner: true,
          isPrivate: isCareerText(memoryMd.text),
          concepts,
          tags: ['memory', 'curated'],
          verificationState: 'verified',
          temporal: { validFrom: null, validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' },
          updatedAt: new Date(memoryMd.mtimeMs).toISOString(),
          passages: chunkTextIntoPassages(memoryMd.text, 'MEMORY'),
          edges: wikilinks.map(link => ({ to: `memory-note:${link}`, kind: 'links-to', weight: 0.9 })),
        });
        this.fileMtimes.set(id, stamp);
      }
    }

    const buckets: { subdir: string; kind: KnowledgeLayer; prefix: string }[] = [
      { subdir: 'notes', kind: 'memory-note', prefix: 'memory-note' },
      { subdir: 'agora', kind: 'agora', prefix: 'agora' },
    ];

    for (const bucket of buckets) {
      const dir = join(memoryRoot, bucket.subdir);
      for (const file of safeListDir(dir)) {
        if (!file.endsWith('.md')) continue;
        const slug = file.replace(/\.md$/i, '');
        const id = `${bucket.prefix}:${slug}`;
        seenIds.add(id);
        const fullPath = join(dir, file);
        const read = safeReadText(memoryRoot, fullPath, 260_000);
        if (!read) continue;

        const stamp = `${fullPath}:${read.mtimeMs}`;
        if (!force && this.fileMtimes.get(id) === stamp) continue;

        const parsed = parseFrontMatter(read.text);
        const title =
          (typeof parsed.data.title === 'string' && parsed.data.title.trim()) ||
          extractMarkdownTitle(parsed.body, slug.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/-/g, ' '));
        const dateMatch = DATE_PREFIX_RE.exec(slug);
        const validFrom =
          (typeof parsed.data.date === 'string' && parsed.data.date) ||
          (dateMatch ? dateMatch[1] : null);
        const wikilinks = extractWikilinks(read.text);
        const isSuperseded =
          parsed.data.status === 'superseded' ||
          parsed.data.status === 'obsolete' ||
          typeof parsed.data.superseded_by === 'string';
        const supersededBy =
          typeof parsed.data.superseded_by === 'string' ? `memory-note:${parsed.data.superseded_by.replace(/\.md$/, '')}` : null;

        const edges: IndexEdgeInput[] = wikilinks.map(link => ({
          to: link.startsWith('20') ? `memory-note:${link}` : `wiki:${link}`,
          kind: SUPERSEDES_RE.test(read.text.slice(0, 600)) ? 'supersedes' : 'links-to',
          weight: 0.95,
        }));

        const summary = extractSummary(parsed.body, 320);
        const concepts = this.matchConcepts(`${title} ${parsed.body.slice(0, 4000)}`);
        const explicitPrivate = parsed.data.private === 'true';
        const isPrivate = explicitPrivate || isCareerText(`${slug} ${title} ${summary} ${parsed.body}`);
        const noteAliases = Array.isArray(parsed.data.aliases) ? parsed.data.aliases.map(String) : [];
        const rawVer = typeof parsed.data.verification === 'string'
          ? parsed.data.verification.toLowerCase()
          : typeof parsed.data.status === 'string'
            ? parsed.data.status.toLowerCase()
            : '';
        const noteVerState: VerificationState = isSuperseded
          ? 'stale'
          : rawVer === 'contradicted' || rawVer === 'disputed'
            ? 'contradicted'
            : rawVer === 'verified' || parsed.data.verified === 'true'
              ? 'verified'
              : 'draft';

        this.upsertItem({
          id,
          kind: bucket.kind,
          title,
          summary,
          path: fullPath,
          url: null,
          seenByOwner: bucket.kind === 'agora' ? true : false,
          isPrivate,
          concepts,
          tags: [bucket.subdir, ...(dateMatch ? [dateMatch[1].slice(0, 7)] : [])],
          aliases: noteAliases,
          verificationState: noteVerState,
          temporal: {
            validFrom,
            validUntil: isSuperseded ? nowIso : null,
            ingestedAt: nowIso,
            supersededBy,
            status: isSuperseded ? 'superseded' : noteVerState === 'contradicted' ? 'disputed' : 'current',
          },
          updatedAt: new Date(read.mtimeMs).toISOString(),
          passages: chunkTextIntoPassages(parsed.body, slug),
          edges,
        });
        this.fileMtimes.set(id, stamp);
      }
    }
  }

  private syncLearningSubstrate(seenIds: Set<string>, nowIso: string, force: boolean): void {
    const learningRoot = this.deps.learningRoot();
    const activeGoals: ActiveGoalRef[] = [];

    const todayPath = join(learningRoot, 'coach', 'today.json');
    const todayRead = safeReadText(learningRoot, todayPath);
    if (todayRead) {
      try {
        const parsed = JSON.parse(todayRead.text) as Record<string, unknown>;
        const items = Array.isArray(parsed.items)
          ? parsed.items
          : Array.isArray(parsed.blocks)
            ? parsed.blocks
            : Array.isArray(parsed.actions)
              ? parsed.actions
              : [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i] as Record<string, unknown>;
          const title = String(item.title ?? item.label ?? item.name ?? '').trim();
          if (!title) continue;
          const status = String(item.status ?? '').toLowerCase();
          if (status === 'done' || status === 'completed' || status === 'cancelled') continue;
          const itemId = `goal:today-${String(item.id ?? i + 1)}`;
          const itemText = `${title} ${String(item.detail ?? item.note ?? item.description ?? '')}`;
          const concepts = this.matchConcepts(
            itemText,
            Array.isArray(item.concepts) ? item.concepts.map(String) : [],
          );
          activeGoals.push({ id: itemId, title, concepts, source: 'today' });
          seenIds.add(itemId);
          this.upsertItem({
            id: itemId,
            kind: 'goal',
            title: `Today: ${title}`,
            summary: itemText.slice(0, 320),
            path: todayPath,
            url: '/today',
            seenByOwner: true,
            isPrivate: isCareerText(itemText),
            concepts,
            tags: ['goal', 'today'],
            temporal: { validFrom: typeof parsed.date === 'string' ? parsed.date : null, validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' },
            updatedAt: new Date(todayRead.mtimeMs).toISOString(),
            passages: [{ heading: title, locator: 'today.json', text: itemText }],
            edges: concepts.map(c => ({ to: `concept:${c}`, kind: 'part-of-goal', weight: 1.4 })),
          });
        }
      } catch { /* ignore */ }
    }

    for (const relFile of ['coach/goals.md', 'competences.md', 'PLAN.md']) {
      const fullPath = join(learningRoot, relFile);
      const read = safeReadText(learningRoot, fullPath);
      if (!read) continue;
      const slug = relFile.replace(/[^\w]+/g, '-').toLowerCase();
      const id = `goal:${slug}`;
      seenIds.add(id);
      const concepts = this.matchConcepts(read.text.slice(0, 12_000));
      if (relFile === 'coach/goals.md') {
        activeGoals.push({ id, title: extractMarkdownTitle(read.text, 'Goals'), concepts, source: 'goals' });
      }
      const stamp = `${fullPath}:${read.mtimeMs}`;
      if (!force && this.fileMtimes.get(id) === stamp) continue;

      this.upsertItem({
        id,
        kind: 'goal',
        title: extractMarkdownTitle(read.text, relFile),
        summary: extractSummary(read.text, 340),
        path: fullPath,
        url: '/learn',
        seenByOwner: true,
        isPrivate: isCareerText(read.text.slice(0, 1500)),
        concepts,
        tags: ['goal', basename(relFile, '.md')],
        temporal: { validFrom: null, validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' },
        updatedAt: new Date(read.mtimeMs).toISOString(),
        passages: chunkTextIntoPassages(read.text, relFile),
        edges: concepts.map(c => ({ to: `concept:${c}`, kind: 'part-of-goal', weight: 1.25 })),
      });
      this.fileMtimes.set(id, stamp);
    }

    const sessionsDir = join(learningRoot, 'sessions');
    for (const file of safeListDir(sessionsDir)) {
      if (!file.endsWith('.md')) continue;
      const slug = file.replace(/\.md$/i, '');
      const id = `session:${slug}`;
      seenIds.add(id);
      const fullPath = join(sessionsDir, file);
      const read = safeReadText(learningRoot, fullPath, 260_000);
      if (!read) continue;

      const stamp = `${fullPath}:${read.mtimeMs}`;
      if (!force && this.fileMtimes.get(id) === stamp) continue;

      const dateMatch = DATE_PREFIX_RE.exec(slug);
      const title = extractMarkdownTitle(read.text, slug);
      const summary = extractSummary(read.text, 320);
      const concepts = this.matchConcepts(`${title} ${read.text.slice(0, 5000)}`);

      this.upsertItem({
        id,
        kind: 'session',
        title,
        summary,
        path: fullPath,
        url: null,
        seenByOwner: true,
        isPrivate: isCareerText(`${title} ${summary}`),
        concepts,
        tags: ['session', ...(dateMatch ? [dateMatch[1].slice(0, 7)] : [])],
        temporal: { validFrom: dateMatch ? dateMatch[1] : null, validUntil: null, ingestedAt: nowIso, supersededBy: null, status: 'current' },
        updatedAt: new Date(read.mtimeMs).toISOString(),
        passages: chunkTextIntoPassages(read.text, relative(learningRoot, fullPath)),
        edges: extractWikilinks(read.text).map(link => ({ to: `wiki:${link}`, kind: 'links-to', weight: 0.9 })),
      });
      this.fileMtimes.set(id, stamp);
    }

    this.activeGoalsCache = activeGoals;
  }

  /** Clean accessors for sibling Knowledge OS services (ingest & health lint). */
  roots(): { learningRoot: string; wikiRoot: string; memoryRoot: string } {
    return {
      learningRoot: this.deps.learningRoot(),
      wikiRoot: this.deps.wikiRoot(),
      memoryRoot: this.deps.memoryRoot(),
    };
  }

  libraryTree(): LibraryTreeView {
    return this.deps.libraryTree();
  }

  rawDb(): DatabaseSync {
    return this.deps.db;
  }

  /** Add or strengthen a typed directed edge in the knowledge graph. */
  addEdge(
    fromId: string,
    toId: string,
    kind: KnowledgeEdgeKind,
    weight = 0.85,
    validFrom: string | null = null,
    validUntil: string | null = null,
  ): void {
    if (!fromId || !toId || fromId === toId) return;
    this.deps.db
      .prepare(
        `INSERT INTO knowledge_os_edges (from_id, to_id, kind, weight, valid_from, valid_until)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(from_id, to_id, kind) DO UPDATE SET
           weight = MAX(knowledge_os_edges.weight, excluded.weight),
           valid_from = COALESCE(excluded.valid_from, knowledge_os_edges.valid_from),
           valid_until = COALESCE(excluded.valid_until, knowledge_os_edges.valid_until)`,
      )
      .run(fromId, toId, kind, weight, validFrom, validUntil);
  }

  /** Bi-temporally supersede an older item with a newer authoritative item. */
  markSuperseded(oldId: string, byId: string, nowIso = new Date(this.nowMs()).toISOString()): boolean {
    if (!oldId || !byId || oldId === byId) return false;
    const exists = this.deps.db.prepare('SELECT id FROM knowledge_os_items WHERE id = ?').get(oldId) as { id: string } | undefined;
    if (!exists) return false;
    this.deps.db
      .prepare(
        `UPDATE knowledge_os_items
         SET temporal_status = 'superseded',
             verification_state = 'stale',
             superseded_by = ?,
             valid_until = COALESCE(valid_until, ?)
         WHERE id = ?`,
      )
      .run(byId, nowIso, oldId);
    this.addEdge(byId, oldId, 'supersedes', 1.4, nowIso, null);
    return true;
  }

  /** Record a potential contradiction edge between two items for bi-temporal visibility. */
  recordContradiction(fromId: string, toId: string, nowIso = new Date(this.nowMs()).toISOString(), detail?: string): void {
    if (!fromId || !toId || fromId === toId) return;
    this.deps.db
      .prepare(
        `INSERT INTO knowledge_os_edges (from_id, to_id, kind, weight, detail, valid_from, valid_until)
         VALUES (?, ?, 'contradicts', 1.0, ?, ?, NULL)
         ON CONFLICT(from_id, to_id, kind) DO UPDATE SET
           weight = MAX(knowledge_os_edges.weight, excluded.weight),
           detail = COALESCE(excluded.detail, knowledge_os_edges.detail),
           valid_from = COALESCE(excluded.valid_from, knowledge_os_edges.valid_from)`,
      )
      .run(fromId, toId, detail ?? null, nowIso);
  }

  /** Marks an item as contradicted (penalized in retrieval until resolved/superseded). */
  markContradicted(itemId: string, byId: string, detail?: string, nowIso = new Date(this.nowMs()).toISOString()): boolean {
    if (!itemId || !byId || itemId === byId) return false;
    const exists = this.deps.db.prepare('SELECT id FROM knowledge_os_items WHERE id = ?').get(itemId) as { id: string } | undefined;
    if (!exists) return false;
    this.deps.db
      .prepare(
        `UPDATE knowledge_os_items
         SET temporal_status = CASE WHEN temporal_status = 'superseded' THEN 'superseded' ELSE 'disputed' END,
             verification_state = CASE WHEN verification_state = 'stale' THEN 'stale' ELSE 'contradicted' END
         WHERE id = ?`,
      )
      .run(itemId);
    this.recordContradiction(byId, itemId, nowIso, detail);
    return true;
  }

  stats(): KnowledgeIndexStats {
    const db = this.deps.db;
    const indexedItems = (db.prepare('SELECT count(*) as c FROM knowledge_os_items').get() as { c: number }).c;
    const indexedPassages = (db.prepare('SELECT count(*) as c FROM knowledge_os_passages').get() as { c: number }).c;
    const graphEdges = (db.prepare('SELECT count(*) as c FROM knowledge_os_edges').get() as { c: number }).c;
    const kindRows = db.prepare('SELECT kind, count(*) as c FROM knowledge_os_items GROUP BY kind').all() as {
      kind: KnowledgeLayer;
      c: number;
    }[];
    const byKind: Partial<Record<KnowledgeLayer, number>> = {};
    for (const r of kindRows) byKind[r.kind] = r.c;
    const metaRow = db.prepare("SELECT value FROM knowledge_os_meta WHERE key = 'last_synced_at'").get() as { value: string } | undefined;
    return {
      indexedItems,
      indexedPassages,
      graphNodes: indexedItems,
      graphEdges,
      byKind,
      lastSyncedAt: metaRow?.value ?? null,
    };
  }
}
