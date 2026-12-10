import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type {
  ActiveGoalRef,
  ErrorBookEntry,
  FsrsConceptCard,
  IngestChunkMetadata,
  IngestClaimInput,
  KnowledgeIngestInput,
  KnowledgeIngestNeighbor,
  KnowledgeIngestResult,
  KnowledgeLayer,
  RejectedClaimResult,
  TemporalAlert,
  VerificationState,
  VerifiedClaimResult,
  WikilinkCandidate,
} from '../shared/knowledge-os';
import { isCareerText } from '../shared/private-text';
import {
  chunkTextWithOffsets,
  extractWikilinks,
  type IndexEdgeInput,
  type KnowledgeIndex,
  type OffsetPassage,
} from './knowledge-index';
import type { KnowledgeRecall } from './knowledge-recall';
import { foldBasic, tokenizeBilingual } from './knowledge-retrieval';
import type { FsrsStore } from './fsrs';
import type { ErrorBookStore } from './error-book';

/*
 * Seamless Zero-Friction Ingestion & A-MEM Evolution Engine.
 *
 * Any agent (Claude Code, Codex, Gemini, T3 Code) or Owner in the Learn UI can drop:
 *   - a public URL (fetches & strips HTML into clean heading-structured text)
 *   - a local file (Markdown, plain text, code, JSON, HTML, or PDF via pdftotext / pypdf)
 *   - raw text / notes
 *   - a conversation capture (decisions, learnings, concepts + atomic Error Book & FSRS review logging)
 *   - a wiki-synthesis (Query -> Wiki compounding with optional log.md append; never silently mutates Tutor entries)
 *
 * Every ingested item is:
 *   1. Persisted durably in `knowledge_ingested_items` + immediately indexed in `knowledge_os_items` (<5 ms)
 *   2. Concept-matched against Owner's Library Tree & aligned against active goals
 *   3. Checked via HippoRAG-2 / BM25 recall for A-MEM neighbor evolution (`update-vu-dans`, `potential-contradiction`, `related-concept`)
 *   4. Linked into the bi-temporal knowledge graph (`links-to`, `supersedes`, `contradicts`)
 */

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_CONTENT_CHARS = 400_000;

const CONTRADICTION_CUES_RE =
  /\b(actually|contrary|instead of|no longer|deprecated|replaced by|superseded|correction|wrong that|not true|false that|unlike|contraire|en fait|remplac[ée]|obsol[èe]te|faux|erreur|au lieu de|ne\s+plus|incorrect)\b/i;

const POLARITY_OPPOSITES: readonly [RegExp, RegExp, string][] = [
  [/\b(always|toujours|must|doit toujours)\b/i, /\b(never|jamais|avoid|eviter|do not|ne pas)\b/i, 'normative polarity (always vs never/avoid)'],
  [/\b(quadratic|quadratique|o\(n\^2\)|o\(n2\))\b/i, /\b(linear|lineaire|o\(n\))\b/i, 'complexity assertion (O(n^2) vs O(n))'],
  [/\b(fp32|float32)\b/i, /\b(bf16|fp8|fp16|int8|int4)\b/i, 'precision policy (fp32 vs low-precision)'],
  [/\b(contiguous|contigus|static slabs|fixed slabs)\b/i, /\b(non[- ]?contiguous|non[- ]?contigus|dynamic block|paged)\b/i, 'allocation strategy (contiguous/static vs paged/dynamic)'],
  [/\b(increases?|augmente|higher|plus eleve)\b/i, /\b(decreases?|reduces?|reduit|diminue|lower|plus bas)\b/i, 'directional claim (increase vs decrease)'],
];

export interface VerbatimQuoteVerification {
  verified: boolean;
  matchMode?: 'exact' | 'whitespace-normalized';
  startOffset?: number;
  endOffset?: number;
  matchedText?: string;
  reason?: string;
}

/**
 * Verifies that `quote` appears verbatim inside `sourceText` before claim storage.
 * Supports exact substring match or exact whitespace-normalized span match mapped back
 * to exact [startOffset, endOffset) in `sourceText`. Rejects any paraphrased, altered,
 * or hallucinated quote!
 */
export function verifyVerbatimQuote(sourceText: string, quote: string): VerbatimQuoteVerification {
  const cleanQuote = (quote ?? '').trim();
  if (!cleanQuote) return { verified: false, reason: 'Empty claim quote.' };
  if (cleanQuote.length < 8) return { verified: false, reason: 'Claim quote is too short (< 8 chars) to verify reliably.' };
  if (!sourceText) return { verified: false, reason: 'Source text is empty; cannot verify quote.' };

  // 1. Exact byte-for-byte substring match
  const exactIdx = sourceText.indexOf(cleanQuote);
  if (exactIdx !== -1) {
    return {
      verified: true,
      matchMode: 'exact',
      startOffset: exactIdx,
      endOffset: exactIdx + cleanQuote.length,
      matchedText: sourceText.slice(exactIdx, exactIdx + cleanQuote.length),
    };
  }

  // 2. Whitespace-normalized verbatim match (collapses runs of \s+ to single space while mapping exact offsets)
  const normChars: string[] = [];
  const rawIdxMap: number[] = [];
  let prevWasSpace = true;
  for (let i = 0; i < sourceText.length; i++) {
    const ch = sourceText[i];
    if (/\s/.test(ch)) {
      if (!prevWasSpace) {
        normChars.push(' ');
        rawIdxMap.push(i);
        prevWasSpace = true;
      }
    } else {
      normChars.push(ch);
      rawIdxMap.push(i);
      prevWasSpace = false;
    }
  }
  const normSource = normChars.join('').trimEnd();
  const normQuote = cleanQuote.replace(/\s+/g, ' ').trim();
  const normIdx = normSource.indexOf(normQuote);
  if (normIdx !== -1) {
    const startOffset = rawIdxMap[normIdx];
    const lastNormIdx = normIdx + normQuote.length - 1;
    const endOffset = (rawIdxMap[lastNormIdx] ?? startOffset) + 1;
    return {
      verified: true,
      matchMode: 'whitespace-normalized',
      startOffset,
      endOffset,
      matchedText: sourceText.slice(startOffset, endOffset),
    };
  }

  return {
    verified: false,
    reason: 'Quote not found verbatim in source text (possible hallucination, paraphrase, or altered wording).',
  };
}

/**
 * Finds automatic [[wikilink]] candidates in prose matching known wiki entries, Library Tree concepts,
 * and their aliases. Skips YAML frontmatter, fenced/inline code, and existing [[wikilink]] spans.
 */
export function extractWikilinkCandidates(
  text: string,
  entities: Array<{ id: string; slug: string; title: string; kind: KnowledgeLayer; aliases: string[] }>,
  excludeIds: ReadonlySet<string> = new Set(),
): WikilinkCandidate[] {
  if (!text || !entities.length) return [];

  // Build masked intervals (frontmatter, code fences, inline code, existing [[...]])
  const masked: Array<[number, number]> = [];
  const fm = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) masked.push([0, fm[0].length]);
  for (const m of text.matchAll(/```[\s\S]*?```|`[^`\n]+`|\[\[[^\]]+\]\]/g)) {
    if (m.index !== undefined) masked.push([m.index, m.index + m[0].length]);
  }
  const isMasked = (start: number, end: number) => masked.some(([ms, me]) => start < me && end > ms);

  // Build deduplicated longest-first surface lookup preferring wiki entries over concept stubs
  interface SurfaceTarget {
    surfaceFold: string;
    targetId: string;
    targetSlug: string;
    targetTitle: string;
    kind: KnowledgeLayer;
    confidence: number;
  }
  const bySurface = new Map<string, SurfaceTarget>();
  const sortedEntities = [...entities].sort((a, b) => (a.kind === 'wiki' ? 0 : 1) - (b.kind === 'wiki' ? 0 : 1));

  for (const ent of sortedEntities) {
    if (excludeIds.has(ent.id)) continue;
    const forms: Array<{ label: string; conf: number }> = [
      { label: ent.title, conf: 0.95 },
      { label: ent.slug.replace(/[-_]+/g, ' '), conf: 0.9 },
      ...(ent.slug.includes('-') ? [{ label: ent.slug, conf: 0.92 }] : []),
      ...ent.aliases.map(a => ({ label: a, conf: 0.85 })),
    ];
    for (const f of forms) {
      const clean = foldBasic(f.label).replace(/[^a-z0-9\s_-]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (clean.length < 4) continue;
      if (!bySurface.has(clean)) {
        bySurface.set(clean, {
          surfaceFold: clean,
          targetId: ent.id,
          targetSlug: ent.slug,
          targetTitle: ent.title,
          kind: ent.kind,
          confidence: f.conf,
        });
      }
    }
  }

  // Fold text with 1:1 char offset mapping (stripping combining marks keeps indices aligned with original UTF-16 positions)
  const foldedChars: string[] = [];
  const idxMap: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const f = foldBasic(ch);
    for (let j = 0; j < f.length; j++) {
      foldedChars.push(f[j]);
      idxMap.push(i);
    }
  }
  const foldedText = foldedChars.join('');

  const surfaces = [...bySurface.values()].sort((a, b) => b.surfaceFold.length - a.surfaceFold.length);
  const usedSpans: Array<[number, number]> = [];
  const seenTargets = new Set<string>();
  const candidates: WikilinkCandidate[] = [];

  const isBoundary = (pos: number) => pos < 0 || pos >= foldedText.length || !/[a-z0-9]/.test(foldedText[pos]);

  for (const s of surfaces) {
    if (seenTargets.has(s.targetId)) continue;
    let from = 0;
    while (from < foldedText.length) {
      const pos = foldedText.indexOf(s.surfaceFold, from);
      if (pos === -1) break;
      from = pos + s.surfaceFold.length;
      if (!isBoundary(pos - 1) || !isBoundary(pos + s.surfaceFold.length)) continue;
      const startOffset = idxMap[pos];
      const endOffset = (idxMap[pos + s.surfaceFold.length - 1] ?? startOffset) + 1;
      if (isMasked(startOffset, endOffset)) continue;
      if (usedSpans.some(([us, ue]) => startOffset < ue && endOffset > us)) continue;
      usedSpans.push([startOffset, endOffset]);
      seenTargets.add(s.targetId);
      candidates.push({
        surface: text.slice(startOffset, endOffset),
        targetId: s.targetId,
        targetSlug: s.targetSlug,
        targetTitle: s.targetTitle,
        kind: s.kind,
        startOffset,
        endOffset,
        confidence: s.confidence,
      });
      break;
    }
    if (candidates.length >= 20) break;
  }

  return candidates.sort((a, b) => a.startOffset - b.startOffset);
}

/** Detects explicit correction cues, polarity inversions, or conflicting quantitative metrics against an existing item. */
function detectContradictionAgainstHit(
  newText: string,
  hitText: string,
  sharedConcepts: string[],
  hasExplicitCue: boolean,
): { contradicted: boolean; reason: string } {
  // 1. Explicit correction/superseding language with topic overlap
  if (hasExplicitCue) {
    return {
      contradicted: true,
      reason: `Contains explicit correction/update cues overlapping on [${sharedConcepts.join(', ') || 'topic'}].`,
    };
  }

  // 2. Polarity / policy opposition on overlapping concepts/terms
  const newTokens = new Set(tokenizeBilingual(newText).filter(t => t.length >= 4));
  const hitTokens = new Set(tokenizeBilingual(hitText).filter(t => t.length >= 4));
  let sharedTermCount = 0;
  for (const t of newTokens) if (hitTokens.has(t)) sharedTermCount += 1;
  if (sharedConcepts.length === 0 && sharedTermCount < 2) {
    return { contradicted: false, reason: '' };
  }

  for (const [reA, reB, label] of POLARITY_OPPOSITES) {
    const conflict = (reA.test(newText) && reB.test(hitText)) || (reB.test(newText) && reA.test(hitText));
    if (conflict) {
      return {
        contradicted: true,
        reason: `Conflicting ${label} detected on overlapping topic [${sharedConcepts.join(', ') || 'shared terms'}].`,
      };
    }
  }

  // 3. Conflicting numeric percentages/multipliers on closely overlapping subject (e.g., "4%" vs "25%")
  const extractMetrics = (s: string) =>
    [...s.matchAll(/\b(\d+(?:\.\d+)?)\s*(%|(?:percent|x|gb|mb|ms|tokens)\b)/gi)].map(m => ({
      val: Number.parseFloat(m[1]),
      unit: m[2].toLowerCase() === 'percent' ? '%' : m[2].toLowerCase(),
      raw: m[0],
    }));

  if (sharedTermCount >= 3 || sharedConcepts.length >= 1) {
    const newMetrics = extractMetrics(newText);
    const hitMetrics = extractMetrics(hitText);
    for (const nm of newMetrics) {
      for (const hm of hitMetrics) {
        if (nm.unit === hm.unit && Math.max(nm.val, hm.val) > 0) {
          const ratio = Math.max(nm.val, hm.val) / Math.max(0.001, Math.min(nm.val, hm.val));
          if (ratio >= 2.0) {
            return {
              contradicted: true,
              reason: `Conflicting quantitative assertion (${nm.raw} vs existing ${hm.raw}) on [${sharedConcepts.join(', ') || 'topic'}].`,
            };
          }
        }
      }
    }
  }

  return { contradicted: false, reason: '' };
}

export interface KnowledgeIngestDeps {
  index: KnowledgeIndex;
  recall: KnowledgeRecall;
  fsrs: FsrsStore;
  errorBook: ErrorBookStore;
  fetchFn?: typeof fetch;
  now?: () => number;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56) || 'item';
}

function sha12(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

/** Convert fetched HTML into clean heading-structured Markdown-like text for verbatim passage chunking. */
export function htmlToReadableText(html: string): { title: string | null; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : null;

  let body = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '\n')
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, '\n')
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, '\n');

  body = body
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n# $1\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n## $1\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n### $1\n')
    .replace(/<h[4-6][^>]*>([\s\S]*?)<\/h[4-6]>/gi, '\n#### $1\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<(?:p|div|section|article|blockquote|pre|tr|br)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const cleaned = decodeHtmlEntities(body)
    .split(/\r?\n/)
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { title, text: cleaned.slice(0, MAX_CONTENT_CHARS) };
}

function extractPdfText(filePath: string): string {
  try {
    const out = execFileSync('pdftotext', ['-layout', filePath, '-'], {
      encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
      timeout: 15_000,
    });
    if (out.trim()) return out.slice(0, MAX_CONTENT_CHARS);
  } catch {
    // Fall through to Python pypdf/pymupdf fallback.
  }
  try {
    const pyScript = [
      'import sys',
      'path = sys.argv[1]',
      'try:',
      '  import pypdf',
      '  r = pypdf.PdfReader(path)',
      '  print("\\n\\n".join((p.extract_text() or "") for p in r.pages))',
      'except ImportError:',
      '  import fitz',
      '  doc = fitz.open(path)',
      '  print("\\n\\n".join(page.get_text() for page in doc))',
    ].join('\n');
    const out = execFileSync('python3', ['-c', pyScript, filePath], {
      encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024,
      timeout: 20_000,
    });
    if (out.trim()) return out.slice(0, MAX_CONTENT_CHARS);
  } catch {
    // Neither extractor available.
  }
  throw new Error(
    `PDF text extraction requires pdftotext (poppler) or python3 pypdf/pymupdf. Paste extracted text with kind="text" or install poppler.`,
  );
}

function summarizeText(text: string, fallbackTitle: string): string {
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && !l.startsWith('---'));
  const joined = lines.slice(0, 4).join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return fallbackTitle;
  return joined.length > 320 ? `${joined.slice(0, 317)}...` : joined;
}

function extractHeadingTitle(text: string): string | null {
  const m = /^#\s+(.+)$/m.exec(text);
  return m ? m[1].trim().slice(0, 140) : null;
}

function mapIngestKindToLayer(kind: KnowledgeIngestInput['kind']): KnowledgeLayer {
  switch (kind) {
    case 'url':
    case 'file':
      return 'source';
    case 'conversation':
      return 'session';
    case 'wiki-synthesis':
      return 'wiki';
    case 'text':
    default:
      return 'memory-note';
  }
}

export class KnowledgeIngest {
  private readonly nowMs: () => number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly deps: KnowledgeIngestDeps) {
    this.nowMs = deps.now ?? (() => Date.now());
    this.fetchFn = deps.fetchFn ?? ((...args) => fetch(...args));
    this.initSchema();
  }

  private initSchema(): void {
    this.deps.index.rawDb().exec(`
      CREATE TABLE IF NOT EXISTS knowledge_ingested_items (
        id TEXT PRIMARY KEY,
        ingest_kind TEXT NOT NULL,
        layer TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        content TEXT NOT NULL,
        url TEXT,
        path TEXT,
        persisted_file TEXT,
        source_agent TEXT,
        seen_by_Owner INTEGER NOT NULL DEFAULT 1,
        concepts_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        valid_from TEXT,
        supersedes_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS knowledge_ingested_claims (
        claim_item_id TEXT PRIMARY KEY,
        source_item_id TEXT NOT NULL,
        claim_id TEXT NOT NULL,
        quote TEXT NOT NULL,
        start_offset INTEGER NOT NULL,
        end_offset INTEGER NOT NULL,
        heading TEXT,
        locator TEXT,
        match_mode TEXT NOT NULL,
        speaker TEXT,
        claim_kind TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ingested_claims_source ON knowledge_ingested_claims(source_item_id);
    `);
  }

  async ingest(input: KnowledgeIngestInput): Promise<KnowledgeIngestResult> {
    const start = Date.now();
    const nowIso = new Date(this.nowMs()).toISOString();
    this.deps.index.ensureFresh();

    // 1. Resolve title, raw content, url, path depending on ingest kind
    let title = input.title?.trim() ?? '';
    let content = (input.content ?? '').trim();
    let url = input.url?.trim() || null;
    let filePath = input.filePath?.trim() || null;

    if (input.kind === 'url') {
      if (!url) throw new Error('url is required when kind="url"');
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`Invalid URL: ${url}`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
      }
      if (!content) {
        const res = await this.fetchFn(url, {
          headers: { 'user-agent': 'MasterBoard-KnowledgeOS/1.0 (+local)' },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`Failed to fetch URL (${res.status} ${res.statusText})`);
        const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
        const rawBody = await res.text();
        if (ctype.includes('html') || rawBody.trimStart().startsWith('<')) {
          const parsedHtml = htmlToReadableText(rawBody);
          if (!title && parsedHtml.title) title = parsedHtml.title;
          content = parsedHtml.text;
        } else {
          content = rawBody.slice(0, MAX_CONTENT_CHARS);
        }
      }
      if (!title) title = parsed.hostname + (parsed.pathname !== '/' ? parsed.pathname : '');
    } else if (input.kind === 'file') {
      if (!filePath) throw new Error('filePath is required when kind="file"');
      if (filePath.includes('\0')) throw new Error('Invalid filePath');
      const resolved = resolve(filePath);
      if (!existsSync(resolved)) throw new Error(`File not found: ${resolved}`);
      const st = statSync(resolved);
      if (!st.isFile()) throw new Error(`Path is not a file: ${resolved}`);
      if (st.size > MAX_FILE_BYTES) throw new Error(`File exceeds 5 MB limit (${st.size} bytes)`);
      filePath = resolved;
      const ext = extname(resolved).toLowerCase();
      if (!content) {
        if (ext === '.pdf') {
          content = extractPdfText(resolved);
        } else if (ext === '.html' || ext === '.htm') {
          const parsedHtml = htmlToReadableText(readFileSync(resolved, 'utf8'));
          if (!title && parsedHtml.title) title = parsedHtml.title;
          content = parsedHtml.text;
        } else {
          content = readFileSync(resolved, 'utf8').slice(0, MAX_CONTENT_CHARS);
        }
      }
      if (!title) title = extractHeadingTitle(content) ?? basename(resolved, ext);
    } else if (input.kind === 'conversation') {
      const sections: string[] = [];
      if (input.decisions?.length) {
        sections.push('## Decisions\n' + input.decisions.map(d => `- ${d.trim()}`).filter(Boolean).join('\n'));
      }
      if (input.learnings?.length) {
        sections.push('## Learnings\n' + input.learnings.map(l => `- ${l.trim()}`).filter(Boolean).join('\n'));
      }
      if (content) {
        sections.push('## Notes\n' + content);
      }
      if (!sections.length) {
        throw new Error('conversation ingest requires at least one of content, decisions, or learnings');
      }
      content = sections.join('\n\n').slice(0, MAX_CONTENT_CHARS);
      if (!title) {
        title =
          extractHeadingTitle(content) ??
          input.learnings?.[0]?.slice(0, 90) ??
          input.decisions?.[0]?.slice(0, 90) ??
          `Conversation takeaway (${nowIso.slice(0, 10)})`;
      }
    } else if (input.kind === 'wiki-synthesis') {
      if (!content) throw new Error('content is required when kind="wiki-synthesis"');
      if (!title) title = extractHeadingTitle(content) ?? `Wiki synthesis (${nowIso.slice(0, 10)})`;
    } else {
      if (!content) throw new Error('content is required when kind="text"');
      if (!title) title = extractHeadingTitle(content) ?? content.split(/\r?\n/)[0].slice(0, 90);
    }

    content = content.slice(0, MAX_CONTENT_CHARS);
    const summary = input.summary?.trim() || summarizeText(content, title);
    const layer = mapIngestKindToLayer(input.kind);
    // Two-layer reading boundary: raw dropped PDFs/files and public URLs default to unread
    // (seenByOwner = false) until Owner actually reads/opens them or passes seenByOwner: true.
    const defaultSeen = input.kind !== 'url' && input.kind !== 'file';
    const seenByOwner = input.seenByOwner ?? defaultSeen;

    // Stable deterministic ID for URL/file re-ingests; content-hashed for text/conversation/wiki-synthesis
    const slug = slugify(title);
    const idSeed =
      input.kind === 'url' && url
        ? `url:${url}`
        : input.kind === 'file' && filePath
          ? `file:${filePath}`
          : `${input.kind}:${slug}:${sha12(content)}`;
    const id = `ingested:${input.kind}:${slug}-${sha12(idSeed)}`;

    // 2. Match & canonicalize concepts against Library Tree + align against active goals
    const matchedConcepts = [
      ...new Set(
        this.deps.index
          .matchConcepts(`${title}\n${summary}\n${content.slice(0, 8000)}`, input.concepts ?? [])
          .map(c => this.deps.index.canonicalizeConcept(c)),
      ),
    ];
    const activeGoals = this.deps.index.activeGoals();
    const conceptSet = new Set(matchedConcepts);
    const goalRelevance: ActiveGoalRef[] = activeGoals.filter(g => {
      if (g.concepts.some(c => conceptSet.has(c))) return true;
      const lowerTitle = `${title} ${summary}`.toLowerCase();
      return g.title.length >= 4 && lowerTitle.includes(g.title.toLowerCase().slice(0, 24));
    });

    // 2b. Verify all submitted claims verbatim against raw source text BEFORE any storage!
    const offsetPassages: OffsetPassage[] = chunkTextWithOffsets(content, slug);
    const verifiedPairs: Array<{ verified: VerifiedClaimResult; raw: IngestClaimInput }> = [];
    const verifiedClaims: VerifiedClaimResult[] = [];
    const rejectedClaims: RejectedClaimResult[] = [];

    const findHeadingForOffset = (offset: number): { heading: string | null; locator: string | null } => {
      for (const p of offsetPassages) {
        if (offset >= p.startOffset && offset <= p.endOffset) {
          return { heading: p.heading, locator: p.locator };
        }
      }
      return { heading: offsetPassages[0]?.heading ?? null, locator: null };
    };

    for (let ci = 0; ci < (input.claims ?? []).length; ci++) {
      const claim = input.claims![ci];
      const check = verifyVerbatimQuote(content, claim.quote);
      if (!check.verified || check.startOffset === undefined || check.endOffset === undefined || !check.matchMode) {
        rejectedClaims.push({
          claimId: claim.claimId,
          quote: claim.quote,
          reason: check.reason ?? 'Quote failed verbatim grounding check.',
        });
        continue;
      }
      const claimId = claim.claimId?.trim() || `c${ci + 1}-${sha12(`${id}:${check.startOffset}:${check.endOffset}`).slice(0, 6)}`;
      const claimItemId = `claim:${id}/${claimId}`;
      const locInfo = findHeadingForOffset(check.startOffset);
      const locator = claim.locator?.trim() || locInfo.locator || `offset:${check.startOffset}-${check.endOffset}`;
      const verified: VerifiedClaimResult = {
        claimId,
        itemId: claimItemId,
        quote: check.matchedText ?? claim.quote.trim(),
        startOffset: check.startOffset,
        endOffset: check.endOffset,
        heading: locInfo.heading,
        locator,
        matchMode: check.matchMode,
      };
      verifiedClaims.push(verified);
      verifiedPairs.push({ verified, raw: claim });
    }

    if (input.strictClaims && rejectedClaims.length > 0) {
      throw new Error(
        `Rejected ${rejectedClaims.length} ungrounded claim(s): ${rejectedClaims[0].reason}`,
      );
    }

    // 3. Optional disk persistence (memory-note or wiki-proposal; NEVER silently overwrites Tutor wiki entries!)
    const persistMode = input.persistTo ?? 'index-only';
    let persistedFile: string | null = null;
    if (persistMode === 'memory-note' || persistMode === 'wiki-proposal') {
      const roots = this.deps.index.roots();
      const notesDir = join(roots.memoryRoot, 'notes');
      try {
        mkdirSync(notesDir, { recursive: true });
        const day = nowIso.slice(0, 10);
        const filename = `${day}-${slug}-${sha12(idSeed).slice(0, 6)}.md`;
        const target = join(notesDir, filename);
        const fm = [
          '---',
          `title: "${title.replace(/"/g, '\\"')}"`,
          `date: ${day}`,
          `kind: ${input.kind}`,
          `source_agent: ${input.sourceAgent ?? 'board-ingest'}`,
          `seen_by_Owner: ${seenByOwner}`,
          ...(url ? [`url: "${url}"`] : []),
          ...(matchedConcepts.length ? [`concepts: [${matchedConcepts.join(', ')}]`] : []),
          ...(input.tags?.length ? [`tags: [${input.tags.join(', ')}]`] : []),
          '---',
          '',
          `# ${title}`,
          '',
          content,
          '',
        ].join('\n');
        writeFileSync(target, fm, 'utf8');
        persistedFile = target;

        if (persistMode === 'wiki-proposal' && existsSync(roots.wikiRoot)) {
          const logPath = join(roots.wikiRoot, 'log.md');
          const conceptSuffix = matchedConcepts.length ? ` (${matchedConcepts.join(', ')})` : '';
          const logLine = `\n- **${day}** — synthesis proposal *${title}*${conceptSuffix} → \`${filename}\` (via ${input.sourceAgent ?? 'agent'})\n`;
          appendFileSync(logPath, logLine, 'utf8');
        }
      } catch {
        // Persistence to disk is best-effort; SQLite index remains authoritative.
      }
    }

    // 4. Query existing knowledge BEFORE upserting to discover A-MEM neighbor evolution, [[wikilink]] candidates & contradictions
    const probeQuery = [title, ...matchedConcepts.slice(0, 4), summary.slice(0, 140)].filter(Boolean).join(' ');
    const priorRecall = this.deps.recall.recall({
      query: probeQuery,
      limit: 8,
      includePrivate: true,
      includeSuperseded: false,
      packContext: false,
    });

    const newProbeText = `${title}\n${summary}\n${content.slice(0, 3500)}`;
    const hasContradictionCue = CONTRADICTION_CUES_RE.test(newProbeText);
    const neighborSuggestions: KnowledgeIngestNeighbor[] = [];
    const contradictionAlerts: TemporalAlert[] = [];
    const dynamicEdges: IndexEdgeInput[] = [];

    // Explicit [[wikilinks]] written in content
    for (const link of extractWikilinks(content)) {
      dynamicEdges.push({ to: `wiki:${link}`, kind: 'links-to', weight: 0.95 });
    }

    // Automatic entity/alias [[wikilink]] candidate discovery
    const wikilinkCandidates: WikilinkCandidate[] = extractWikilinkCandidates(
      content,
      this.deps.index.knownLinkableEntities(),
      new Set([id]),
    );
    for (const cand of wikilinkCandidates) {
      dynamicEdges.push({
        to: cand.targetId,
        kind: cand.kind === 'concept' ? 'mentions-concept' : 'links-to',
        weight: Math.min(1.0, cand.confidence),
      });
    }

    for (const hit of priorRecall.hits) {
      if (hit.id === id) continue;
      const sharedConcepts = hit.concepts.filter(c => conceptSet.has(c));
      if (sharedConcepts.length === 0 && hit.score < 0.32) continue;

      const hitText = `${hit.title}\n${hit.summary}\n${hit.passages.map(p => p.text).join('\n')}`;
      const contraCheck =
        hit.kind === 'claim' || hit.kind === 'wiki' || hit.kind === 'memory-note' || hit.kind === 'source'
          ? detectContradictionAgainstHit(newProbeText, hitText, sharedConcepts, hasContradictionCue)
          : { contradicted: false, reason: '' };

      let relation: KnowledgeIngestNeighbor['relation'] = 'related-concept';
      let reason = sharedConcepts.length
        ? `Shares concept(s): ${sharedConcepts.slice(0, 3).join(', ')}`
        : `High lexical/graph overlap (score ${hit.score.toFixed(2)})`;

      if (contraCheck.contradicted) {
        relation = 'potential-contradiction';
        reason = `New item conflicts with ${hit.kind} "${hit.title}": ${contraCheck.reason}`;
        contradictionAlerts.push({
          kind: 'contradiction',
          itemId: hit.id,
          title: hit.title,
          relatedId: id,
          relatedTitle: title,
          detail: reason,
          at: nowIso,
        });
        dynamicEdges.push({ to: hit.id, kind: 'contradicts', weight: 1.0, detail: reason.slice(0, 220) });
      } else if (hit.kind === 'wiki' && sharedConcepts.length > 0) {
        relation = 'update-vu-dans';
        reason = `Existing wiki entry covers [${sharedConcepts.slice(0, 3).join(', ')}] — consider adding a "Vu dans" backlink.`;
        dynamicEdges.push({ to: hit.id, kind: 'links-to', weight: 0.95 });
      } else {
        dynamicEdges.push({ to: hit.id, kind: 'links-to', weight: 0.75 });
      }

      neighborSuggestions.push({
        id: hit.id,
        kind: hit.kind,
        title: hit.title,
        path: hit.path,
        score: hit.score,
        relation,
        reason,
      });
      if (neighborSuggestions.length >= 6) break;
    }

    if (input.explainsSourceId?.trim()) {
      const rawTarget = input.explainsSourceId.trim();
      const db = this.deps.index.rawDb();
      const directHit = db.prepare('SELECT id FROM knowledge_os_items WHERE id = ?').get(rawTarget) as { id: string } | undefined;
      const prefixedTarget = rawTarget.includes(':') ? rawTarget : `source:${rawTarget}`;
      const resolvedTarget = directHit?.id ?? prefixedTarget;
      dynamicEdges.push({
        to: resolvedTarget,
        kind: 'explains',
        weight: 1.15,
        detail: 'Explanation or synthesis derived from raw source',
      });
    }

    for (const goal of goalRelevance) {
      dynamicEdges.push({ to: goal.id, kind: 'part-of-goal', weight: 1.0 });
    }

    // 5. Persist durably in SQLite + upsert into KnowledgeIndex immediately (<5 ms)
    const passages = offsetPassages;
    const chunks: IngestChunkMetadata[] = offsetPassages.map(p => ({
      ordinal: p.ordinal,
      heading: p.heading,
      headingPath: p.headingPath,
      locator: p.locator,
      startOffset: p.startOffset,
      endOffset: p.endOffset,
      charCount: p.text.length,
    }));
    const tags = [
      ...new Set([
        input.kind,
        ...(input.sourceAgent ? [`agent:${input.sourceAgent}`] : []),
        ...(input.tags ?? []),
      ]),
    ];
    const aliases = [...new Set((input.aliases ?? []).map(a => a.trim()).filter(Boolean))];
    const verificationState: VerificationState =
      input.verificationState ??
      (input.kind === 'url' || input.kind === 'file' || verifiedClaims.length > 0 ? 'verified' : 'draft');

    this.deps.index
      .rawDb()
      .prepare(
        `INSERT INTO knowledge_ingested_items (
           id, ingest_kind, layer, title, summary, content, url, path, persisted_file,
           source_agent, seen_by_Owner, concepts_json, tags_json, valid_from, supersedes_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           summary = excluded.summary,
           content = excluded.content,
           url = excluded.url,
           path = excluded.path,
           persisted_file = COALESCE(excluded.persisted_file, knowledge_ingested_items.persisted_file),
           source_agent = excluded.source_agent,
           seen_by_Owner = excluded.seen_by_Owner,
           concepts_json = excluded.concepts_json,
           tags_json = excluded.tags_json,
           valid_from = excluded.valid_from,
           supersedes_id = excluded.supersedes_id,
           created_at = excluded.created_at`,
      )
      .run(
        id,
        input.kind,
        layer,
        title,
        summary,
        content,
        url,
        filePath ?? persistedFile,
        persistedFile,
        input.sourceAgent ?? null,
        seenByOwner ? 1 : 0,
        JSON.stringify(matchedConcepts),
        JSON.stringify(tags),
        input.validFrom ?? nowIso.slice(0, 10),
        input.supersedesId ?? null,
        nowIso,
      );

    const itemIsPrivate = isCareerText(`${title} ${summary} ${content}`);
    this.deps.index.upsertItem({
      id,
      kind: layer,
      title,
      summary,
      path: filePath ?? persistedFile,
      url,
      seenByOwner,
      isPrivate: itemIsPrivate,
      concepts: matchedConcepts,
      tags,
      aliases,
      verificationState,
      temporal: {
        validFrom: input.validFrom ?? nowIso.slice(0, 10),
        validUntil: null,
        ingestedAt: nowIso,
        supersededBy: null,
        status: 'current',
      },
      updatedAt: nowIso,
      passages,
      edges: dynamicEdges,
    });

    // 5b. Persist & index ONLY verified verbatim claims (hallucinated quotes were already rejected!)
    const insertClaimRow = this.deps.index.rawDb().prepare(`
      INSERT OR REPLACE INTO knowledge_ingested_claims(
        claim_item_id, source_item_id, claim_id, quote, start_offset, end_offset,
        heading, locator, match_mode, speaker, claim_kind, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const { verified: vc, raw: rawClaim } of verifiedPairs) {
      const claimConcepts = [
        ...new Set(
          this.deps.index
            .matchConcepts(vc.quote, rawClaim.concepts ?? matchedConcepts)
            .map(c => this.deps.index.canonicalizeConcept(c)),
        ),
      ];
      const speaker = rawClaim.speaker?.trim() || null;
      const claimKind = rawClaim.kind?.trim() || 'observed';
      const keywords = rawClaim.keywords ?? [];
      const statedAt = rawClaim.statedAt ?? input.validFrom ?? nowIso.slice(0, 10);

      insertClaimRow.run(
        vc.itemId,
        id,
        vc.claimId,
        vc.quote,
        vc.startOffset,
        vc.endOffset,
        vc.heading,
        vc.locator,
        vc.matchMode,
        speaker,
        claimKind,
        nowIso,
      );

      this.deps.index.upsertItem({
        id: vc.itemId,
        kind: 'claim',
        title: `${speaker ? `${speaker}: ` : ''}${vc.quote.slice(0, 120)}${vc.quote.length > 120 ? '…' : ''}`,
        summary: vc.quote.slice(0, 420),
        path: filePath ?? persistedFile,
        url,
        seenByOwner,
        isPrivate: itemIsPrivate || isCareerText(vc.quote),
        concepts: claimConcepts,
        tags: ['claim', 'verified', claimKind, ...keywords],
        aliases: [],
        verificationState: 'verified',
        temporal: {
          validFrom: statedAt,
          validUntil: null,
          ingestedAt: nowIso,
          supersededBy: null,
          status: 'current',
        },
        updatedAt: nowIso,
        passages: [
          {
            heading: vc.heading ?? title,
            locator: vc.locator,
            text: vc.quote,
            startOffset: vc.startOffset,
            endOffset: vc.endOffset,
          },
        ],
        edges: [{ to: id, kind: 'cites-source', weight: 1.3 }],
      });
    }

    // 6. Bi-temporal explicit superseding
    let supersededTarget: string | null = null;
    if (input.supersedesId) {
      const ok = this.deps.index.markSuperseded(input.supersedesId, id, nowIso);
      if (ok) supersededTarget = input.supersedesId;
    }

    // 7. Atomic Error Book, FSRS Concept Sync (deduplicated) & FSRS Review logging
    const loggedErrors: ErrorBookEntry[] = [];
    for (const err of input.errorPatterns ?? []) {
      const wrongMentalModel = (err.wrongMentalModel ?? err.misconception ?? '').trim();
      if (!wrongMentalModel) continue;
      const canonicalConcept = this.deps.index.canonicalizeConcept(err.conceptId ?? matchedConcepts[0] ?? 'general');
      const entry = this.deps.errorBook.record({
        conceptId: canonicalConcept,
        pattern: err.pattern,
        wrongMentalModel,
        correctMechanism: err.correctMechanism,
        triggerContext: err.triggerContext ?? `Ingested from ${title}`,
        exampleRef: err.exampleRef ?? id,
      });
      loggedErrors.push(entry);
    }

    const fsrsSyncedConcepts =
      input.syncFsrs !== false && matchedConcepts.length > 0
        ? this.deps.fsrs.ensureTracked(matchedConcepts)
        : [];

    const loggedReviews: FsrsConceptCard[] = [];
    for (const rev of input.fsrsReviews ?? []) {
      const canonicalConcept = this.deps.index.canonicalizeConcept(rev.conceptId);
      const result = this.deps.fsrs.recordReview({
        conceptId: canonicalConcept,
        rating: rev.rating,
        source: (['mock', 'night', 'practice', 'tutor', 'session', 'manual'] as const).includes(rev.source as 'session') ? (rev.source as 'mock' | 'night' | 'practice' | 'tutor' | 'session' | 'manual') : 'session',
        note: rev.note ?? title,
      });
      loggedReviews.push(result);
    }

    // 8. Check which matched concepts are currently due or fragile in FSRS!
    const fsrsCards = this.deps.fsrs.list();
    const fsrsById = new Map(fsrsCards.map(c => [c.conceptId, c]));
    const dueReviewConcepts = matchedConcepts.filter(cid => {
      const card = fsrsById.get(cid);
      return card ? card.status === 'due' || card.status === 'overdue' || card.status === 'fragile' || card.retrievability < 0.85 : false;
    });

    return {
      id,
      kind: layer,
      ingestKind: input.kind,
      title,
      summary,
      path: filePath ?? persistedFile,
      url,
      persistedFile,
      seenByOwner,
      verificationState,
      passagesIndexed: passages.length,
      chunks,
      verifiedClaims,
      rejectedClaims,
      wikilinkCandidates,
      matchedConcepts,
      edgesCreated: dynamicEdges.length + matchedConcepts.length + verifiedClaims.length + (supersededTarget ? 1 : 0),
      supersededTarget,
      goalRelevance,
      neighborSuggestions,
      contradictionAlerts,
      loggedErrors,
      loggedReviews,
      fsrsSyncedConcepts,
      dueReviewConcepts,
      timingMs: Math.max(1, Date.now() - start),
    };
  }
}
