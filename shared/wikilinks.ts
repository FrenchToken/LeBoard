/*
 * First-class Obsidian-style [[wikilinks]], bidirectional backlinks, unlinked mentions,
 * and Knowledge Graph shared contracts & pure parsers.
 */

export const WIKILINK_NODE_KINDS = [
  'page',
  'document',
  'wiki',
  'source',
  'project',
  'ticket',
  'note',
  'unresolved',
] as const;

export type WikilinkNodeKind = (typeof WIKILINK_NODE_KINDS)[number];

export const WIKILINK_EDGE_KINDS = [
  'wikilink',
  'url',
  'hierarchy',
  'project_link',
  'source_citation',
  'unlinked_mention',
] as const;

export type WikilinkEdgeKind = (typeof WIKILINK_EDGE_KINDS)[number];

export interface ParsedWikilink {
  /** Exact source text including brackets, e.g. `[[rag-eval|RAG Eval]]`. */
  raw: string;
  /** Target identifier/slug/title before `#` or `|`. */
  target: string;
  /** Optional `#heading` anchor inside the target. */
  heading: string | null;
  /** Optional display alias after `|`. */
  alias: string | null;
  /** Character offset of `[[` in the scanned text. */
  start: number;
  /** Exclusive character offset after `]]`. */
  end: number;
  /** Surrounding excerpt for backlink previews. */
  snippet: string;
}

export interface ParsedBoardUrl {
  raw: string;
  kind: 'page' | 'document' | 'source' | 'project' | 'note' | 'ticket';
  id: string;
  snippet: string;
}

export interface KnowledgeGraphNode {
  /** Canonical unique key, e.g. `artifact:foo`, `page:bar`, `source:baz`, `project:board:...`, `ticket:...`, `note:...`, `unresolved:...`. */
  id: string;
  /** Store-local raw identifier (slug/id/uuid). */
  rawId: string;
  title: string;
  kind: WikilinkNodeKind;
  /** In-app navigation URL, or null for unresolved ghost nodes. */
  url: string | null;
  subtitle?: string | null;
  project?: string | null;
  tags?: string[];
  inDegree: number;
  outDegree: number;
  unlinkedMentionCount: number;
  isOrphan: boolean;
  private?: boolean;
  /** Distance from `center` when querying a local neighborhood graph (0 = center, 1 = 1-hop, 2 = 2-hop). */
  hop?: number;
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: WikilinkEdgeKind;
  weight: number;
  alias?: string | null;
  heading?: string | null;
  snippet?: string | null;
}

export interface KnowledgeGraphStats {
  totalNodes: number;
  totalEdges: number;
  explicitEdges: number;
  unlinkedEdges: number;
  orphanCount: number;
  brokenLinkCount: number;
  byKind: Record<WikilinkNodeKind, number>;
}

export interface KnowledgeGraphPayload {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  stats: KnowledgeGraphStats;
  center: string | null;
  hops: number | null;
  generatedAt: string;
}

export interface WikilinkLinkEntry {
  sourceKey: string;
  sourceTitle: string;
  sourceKind: WikilinkNodeKind;
  sourceUrl: string | null;
  targetKey: string | null;
  targetTitle: string;
  targetKind: WikilinkNodeKind;
  targetUrl: string | null;
  rawTarget: string;
  alias: string | null;
  heading: string | null;
  linkKind: WikilinkEdgeKind;
  snippet: string;
  resolved: boolean;
}

export interface NodeBacklinksPayload {
  node: KnowledgeGraphNode | null;
  outgoing: WikilinkLinkEntry[];
  brokenOutgoing: WikilinkLinkEntry[];
  incoming: WikilinkLinkEntry[];
  unlinkedMentions: WikilinkLinkEntry[];
  localGraph: KnowledgeGraphPayload;
  generatedAt: string;
}

export interface WikilinkSuggestion {
  key: string;
  rawId: string;
  title: string;
  kind: Exclude<WikilinkNodeKind, 'unresolved'>;
  url: string;
  subtitle: string;
  /** Canonical wikilink insertion text, e.g. `[[my-doc|My Document]]`. */
  insertText: string;
  score: number;
}

/* ───────────── Pure normalization & parsing helpers ───────────── */

/** Fold diacritics, lowercase, trim and collapse spaces for case-insensitive matching. */
export function normalizeWikilinkKey(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Deterministic URL/lookup slug from any title or target string. */
export function slugifyWikilink(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/** Extract a clean single-line context excerpt around `[start, end)`. */
export function extractSnippet(text: string, start: number, end: number, radius = 64): string {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const prefix = from > 0 ? '…' : '';
  const suffix = to < text.length ? '…' : '';
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${prefix}${body}${suffix}`;
}

/**
 * Replaces fenced code blocks (` ```...``` ` / `~~~...~~~`) and inline code spans (`` `...` ``)
 * with spaces of the exact same length so character indices remain aligned with the original text.
 */
export function maskCodeRegions(text: string): string {
  if (!text) return '';
  let masked = text.replace(/(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g, match =>
    match.replace(/[^\n]/g, ' '),
  );
  masked = masked.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, match => match.replace(/[^\n]/g, ' '));
  return masked;
}

/**
 * Shared regex matching Obsidian-style `[[target]]`, `[[target|alias]]`, `[[target#heading|alias]]`,
 * and ticket wikilinks `[[#123]]` / `[[owner/repo#123|alias]]`.
 */
export const WIKILINK_REGEX_SOURCE = String.raw`\[\[\s*((?:[A-Za-z0-9][\w.-]*\/[\w.-]+)?#\d{1,7}|[^\[\]|\n#]{1,180}?)(?:#([^\[\]|\n]{1,120}?))?(?:\|([^\[\]\n]{1,180}?))?\s*\]\]`;

/**
 * Parses Obsidian-style `[[target]]`, `[[target|alias]]`, `[[target#heading]]`, and `[[target#heading|alias]]`
 * from Markdown or plain text, skipping fenced & inline code blocks.
 */
export function parseWikilinks(text: string): ParsedWikilink[] {
  if (!text || !text.includes('[[')) return [];
  const masked = maskCodeRegions(text);
  const out: ParsedWikilink[] = [];
  const re = new RegExp(WIKILINK_REGEX_SOURCE, 'g');
  for (const m of masked.matchAll(re)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const raw = text.slice(start, end);
    const target = m[1].trim();
    if (!target) continue;
    const heading = m[2]?.trim() || null;
    const alias = m[3]?.trim() || null;
    out.push({
      raw,
      target,
      heading,
      alias,
      start,
      end,
      snippet: extractSnippet(text, start, end),
    });
  }
  return out;
}

/**
 * Parses Board-internal URL paths (`/artifacts/<id>`, `/bibliotheque/<id>`, `/sources/<id>`,
 * `/projects/<slug|id>`, `/notes/<id>`, `/work/item/<id>`) from Markdown, plain text, or HTML.
 */
export function parseBoardUrlLinks(text: string, port = 47831): ParsedBoardUrl[] {
  if (!text) return [];
  const origin = String.raw`(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):${port})?`;
  const re = new RegExp(
    String.raw`(?<![^\s"'(<>=\[,;\x60])${origin}\/(artifacts|bibliotheque|library|sources|projects|notes|work\/item)\/((?:board(?::|%3A)[0-9a-f-]{36})|[a-z0-9][a-z0-9._:%-]{0,139})(?![a-z0-9._:%-])`,
    'gi',
  );
  const seen = new Set<string>();
  const out: ParsedBoardUrl[] = [];
  for (const m of text.matchAll(re)) {
    const seg = m[1].toLowerCase();
    let id = m[2].replace(/\.+$/, '');
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep raw */
    }
    const low = id.toLowerCase();
    if (!low || low === 'decisions' || low === 'feedback' || low === 'deleted' || low === 'sources') continue;
    const kind: ParsedBoardUrl['kind'] =
      seg === 'artifacts'
        ? 'page'
        : seg === 'bibliotheque' || seg === 'library'
          ? 'document'
          : seg === 'sources'
            ? 'source'
            : seg === 'projects'
              ? 'project'
              : seg === 'notes'
                ? 'note'
                : 'ticket';
    const key = `${kind}:${low}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const start = m.index ?? 0;
    out.push({
      raw: m[0],
      kind,
      id,
      snippet: extractSnippet(text, start, start + m[0].length),
    });
  }
  return out;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
  nbsp: ' ',
};

/** Strips HTML scripts, styles, comments and tags to plain searchable prose for wikilinks & unlinked mentions. */
export function stripHtmlForText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:p|div|li|br|h[1-6]|tr|section|article|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/gi, (_m, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fast Obsidian-style fuzzy match score (>0 means match; higher is better).
 * Ranks: exact match > prefix > word-boundary match > substring > ordered subsequence.
 */
export function fuzzyScore(query: string, candidate: string, extras: readonly string[] = []): number {
  const q = normalizeWikilinkKey(query);
  if (!q) return 1;
  const bestFor = (field: string, weight: number): number => {
    const c = normalizeWikilinkKey(field);
    if (!c) return 0;
    if (c === q) return 100 * weight;
    if (c.startsWith(q)) return (85 - Math.min(20, (c.length - q.length) * 0.25)) * weight;
    const idx = c.indexOf(q);
    if (idx > 0) {
      const prev = c[idx - 1];
      const boundary = prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === ':';
      return (boundary ? 72 : 56) * weight - Math.min(12, idx * 0.2);
    }
    // Multi-token all-terms check
    const tokens = q.split(' ').filter(Boolean);
    if (tokens.length > 1 && tokens.every(tok => c.includes(tok))) {
      return 64 * weight;
    }
    // Ordered subsequence fuzzy match
    let qi = 0;
    let consecutive = 0;
    let maxConsecutive = 0;
    for (let ci = 0; ci < c.length && qi < q.length; ci += 1) {
      if (c[ci] === q[qi]) {
        qi += 1;
        consecutive += 1;
        if (consecutive > maxConsecutive) maxConsecutive = consecutive;
      } else {
        consecutive = 0;
      }
    }
    if (qi === q.length) {
      return Math.max(10, (32 + maxConsecutive * 4 - (c.length - q.length) * 0.2) * weight);
    }
    return 0;
  };
  let best = bestFor(candidate, 1);
  for (const extra of extras) {
    const s = bestFor(extra, 0.85);
    if (s > best) best = s;
  }
  return best;
}

/** Build the canonical `[[target|alias]]` wikilink string for insertion into Markdown/notes. */
export function formatWikilinkInsert(item: { kind: Exclude<WikilinkNodeKind, 'unresolved'>; rawId: string; title: string; ticketNumber?: number | null }): string {
  const cleanTitle = item.title.replace(/[\[\]|]/g, '').trim();
  if (item.kind === 'ticket' && item.ticketNumber) {
    return cleanTitle ? `[[#${item.ticketNumber}|#${item.ticketNumber} ${cleanTitle}]]` : `[[#${item.ticketNumber}]]`;
  }
  if (item.kind === 'source') {
    return cleanTitle ? `[[source:${item.rawId}|${cleanTitle}]]` : `[[source:${item.rawId}]]`;
  }
  if (item.kind === 'project') {
    return cleanTitle ? `[[project:${item.rawId}|${cleanTitle}]]` : `[[project:${item.rawId}]]`;
  }
  if (item.kind === 'note') {
    return cleanTitle ? `[[note:${item.rawId}|${cleanTitle}]]` : `[[note:${item.rawId}]]`;
  }
  // For pages, native docs, and wiki entries: keep clean Obsidian style [[id|Title]] or [[id]] when same
  if (!cleanTitle || normalizeWikilinkKey(item.rawId) === normalizeWikilinkKey(cleanTitle)) {
    return `[[${item.rawId}]]`;
  }
  return `[[${item.rawId}|${cleanTitle}]]`;
}
