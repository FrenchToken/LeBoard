/*
 * Lot 2 (spec 2026-11-24, chantier « Citations cliquables & Source Peek »): the contract of one quick look at a cited
 * object. A card cites a file line, a dataset row, a table record, a PDF page, a conversation message, a document
 * section, a Board page section, a captured source passage or a web address; a click asks the server for that object
 * around the citation, and the drawer shows it in full, scrolled to the cited place with the exact passage marked.
 * The server reads the real source (server/source-peek.ts). Nothing here is an agent's copy.
 */

/** `auto` reads the extension and the first lines; `text` always shows raw lines; `csv` / `tsv` force a table. */
export type SourcePeekFormat = 'auto' | 'jsonl' | 'text' | 'csv' | 'tsv';

export type SourcePeekRequest =
  | { kind: 'file'; path: string; line?: number; endLine?: number; format?: SourcePeekFormat; /** PDF only. */ page?: number; quote?: string }
  | { kind: 'conversation'; sessionId: string; messageId: string; before?: number; after?: number }
  | { kind: 'artifact'; id: string; sectionId?: string; quote?: string }
  /** A Board HTML page (Artifacts › pages): its `data-mb-step` or `id` section, and/or an exact passage. */
  | { kind: 'page'; pageId: string; version?: number; section?: string; quote?: string }
  /** A captured Board source (website, article, paper, PDF, note, video transcript): an exact passage or a claim. */
  | { kind: 'source'; sourceId: string; quote?: string; prefix?: string; claimId?: string; page?: number }
  /** An external `http(s)://` address. A source already captured for it opens instead. */
  | { kind: 'web'; url: string; title?: string; quote?: string; page?: number };

/** One dataset line: its true number (1-indexed), the parsed value, the raw text, and why it did not parse. */
export interface JsonlRow {
  line: number;
  data: Record<string, unknown> | unknown;
  raw: string;
  parseError?: string;
}

export interface SourcePeekLine { line: number; text: string }

export interface SourcePeekFile {
  kind: 'file';
  path: string;
  name: string;
  totalLines: number;
  /** First and last line numbers in `lines` (1-indexed, inclusive). */
  startLine: number;
  endLine: number;
  focusStart?: number;
  focusEnd?: number;
  isJsonl: boolean;
  lines: SourcePeekLine[];
  /** JSONL only: the rows around the focus (80 at most), blank lines skipped. */
  jsonlRows?: JsonlRow[];
  /** CSV / TSV: true when the file reads as a table (`csvHeaders` from line 1, `csvRows` around the focus). */
  isTable?: boolean;
  csvHeaders?: string[];
  /** CSV / TSV only: the records around the focus (80 at most), with their true file line; the header line is left out. */
  csvRows?: { line: number; cells: string[] }[];
  /** The exact passage cited in the file, when the citation gives one. */
  quote?: string;
  /** True when the file has lines outside `lines`, or a line was cut. */
  truncated: boolean;
}

export interface SourcePeekTurn { id: string; speaker: string; at?: string; text: string; highlight?: 'focus' }

export interface SourcePeekConversation {
  kind: 'conversation';
  sessionId: string;
  messageId: string;
  /** Index of the cited message in `turns`. */
  focusIndex: number;
  turns: SourcePeekTurn[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

/**
 * One readable block of a document, page or source. `highlight`: inside the cited section. `focus`: the block that
 * holds the exact cited passage (the drawer scrolls to it and marks the passage with `highlightQuoteParts`).
 */
export interface SourcePeekBlock { id?: string; kind: string; text: string; level?: number; highlight?: boolean; focus?: boolean }

export interface SourcePeekArtifact {
  kind: 'artifact';
  id: string;
  title: string;
  sectionId?: string;
  quote?: string;
  blocks: SourcePeekBlock[];
}

/** A PDF: a local file inside the Board's folders, or a captured source whose current version is a PDF. */
export interface SourcePeekPdf {
  kind: 'pdf';
  title: string;
  /** Owner-only route that streams the PDF (GET /api/source-peek/pdf?path=… or ?sourceId=…). */
  pdfUrl: string;
  page?: number;
  quote?: string;
  /** Local file only. */
  path?: string;
  /** Captured source only: its id, its Board page and its original address. */
  sourceId?: string;
  openUrl?: string;
  sourceUrl?: string | null;
}

/** A Board HTML page as readable blocks, the cited section and passage lit. */
export interface SourcePeekPage {
  kind: 'page';
  id: string;
  title: string;
  version: number;
  section?: string;
  quote?: string;
  /** `/artifacts/<id>`, with `?v=<n>` for an older version and `#<section>` when cited. */
  openUrl: string;
  blocks: SourcePeekBlock[];
  /** False when the page has no element with this `data-mb-step` or `id`. */
  sectionFound?: boolean;
  /** False when the cited passage is not in this version. */
  quoteFound?: boolean;
}

/** A captured Board source as readable blocks, the cited passage lit. */
export interface SourcePeekSource {
  kind: 'source';
  id: string;
  title: string;
  sourceKind: string;
  author: string | null;
  url: string | null;
  openUrl: string;
  quote?: string;
  claimId?: string;
  blocks: SourcePeekBlock[];
  /** False when the cited passage (or claim) is not in the current version. */
  quoteFound?: boolean;
  /** False when the current version's text is not on this Mac. */
  available: boolean;
}

/** An external address no captured source holds yet: the passage, the domain, a link out, and a one-click capture. */
export interface SourcePeekWeb {
  kind: 'web';
  url: string;
  host: string;
  title?: string;
  quote?: string;
  page?: number;
  captured: false;
}

export type SourcePeekResponse = SourcePeekFile | SourcePeekConversation | SourcePeekArtifact | SourcePeekPdf | SourcePeekPage | SourcePeekSource | SourcePeekWeb;

export const SOURCE_PEEK_FORBIDDEN = 'SOURCE_PEEK_FORBIDDEN';
export const SOURCE_PEEK_NOT_FOUND = 'SOURCE_PEEK_NOT_FOUND';
export const SOURCE_PEEK_TOO_LARGE = 'SOURCE_PEEK_TOO_LARGE';
export const SOURCE_PEEK_INVALID = 'SOURCE_PEEK_INVALID';

/** JSONL rows shown around the focus: 40 before and 40 after at most, so a large dataset stays instant. */
export const JSONL_WINDOW_RADIUS = 40;
/** Text lines shown around the focus: 125 before and 125 after at most. */
export const FILE_WINDOW_RADIUS = 125;
/** One line longer than this is cut and marked: a dataset row can be very long. */
export const PEEK_LINE_MAX_CHARS = 64 * 1024;
/** Conversation turns before and after the cited message: default and cap. */
export const CONVERSATION_DEFAULT_WINDOW = 6;
export const CONVERSATION_MAX_WINDOW = 25;

const JSONL_EXT = /\.(jsonl|ndjson)$/i;
const CSV_EXT = /\.csv$/i;
const TSV_EXT = /\.(tsv|tab)$/i;
const PDF_EXT = /\.pdf$/i;

export const isPdfPath = (path: string) => PDF_EXT.test(path);

/** The cell separator when the file reads as a table: `,` for CSV, a tab for TSV; null for any other file. */
export function tableDelimiter({ path, format }: { path?: string; format?: SourcePeekFormat }): ',' | '\t' | null {
  if (format === 'text' || format === 'jsonl') return null;
  if (format === 'csv') return ',';
  if (format === 'tsv') return '\t';
  if (path && CSV_EXT.test(path)) return ',';
  if (path && TSV_EXT.test(path)) return '\t';
  return null;
}

/**
 * One table line into its cells. Quoted cells (`"a, b"`, `""` for a quote) are kept whole. A record that spans
 * several lines is read line by line: each physical line keeps its true number.
 */
export function parseDelimitedLine(line: string, delimiter: ',' | '\t'): string[] {
  const cells: string[] = [];
  let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { cells.push(cell); cell = ''; }
    else cell += ch;
  }
  cells.push(cell);
  return cells.map(value => value.replace(/\r$/, ''));
}

/** Table records around `focusLine` (a file line, 1 = header): 80 at most, header and blank lines left out. */
export function parseTableWindow(rawText: string, delimiter: ',' | '\t', focusLine?: number): { headers: string[]; rows: { line: number; cells: string[] }[]; totalLines: number } {
  const lines = rawText === '' ? [] : splitLines(rawText);
  const headers = lines.length ? parseDelimitedLine(capLine(lines[0]).text, delimiter) : [];
  const total = lines.length;
  const { start, end } = windowAround(total, Math.max(2, focusLine ?? 2), JSONL_WINDOW_RADIUS);
  const rows: { line: number; cells: string[] }[] = [];
  for (let n = Math.max(2, start); n <= end; n++) {
    const raw = lines[n - 1] ?? '';
    if (raw.trim()) rows.push({ line: n, cells: parseDelimitedLine(capLine(raw).text, delimiter) });
  }
  return { headers, rows, totalLines: total };
}

const QUOTE_MAX_CHARS = 4000;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Straight and typographic quotes, apostrophes and dashes match each other; any run of spaces matches any other. */
const FLEX: Record<string, string> = {
  "'": "['’‘ʼ]", '’': "['’‘ʼ]", '‘': "['’‘ʼ]", '"': '["“”«»]', '“': '["“”«»]', '”': '["“”«»]', '«': '["“”«»]', '»': '["“”«»]',
  '-': '[-–—]', '–': '[-–—]', '—': '[-–—]', '…': '(?:…|\\.\\.\\.)',
};

function quotePattern(quote: string | undefined): RegExp | null {
  const folded = (quote ?? '').replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX_CHARS);
  if (!folded) return null;
  let source = '';
  for (const ch of folded) source += ch === ' ' ? '\\s+' : FLEX[ch] ?? escapeRegExp(ch);
  try { return new RegExp(source, 'giu'); } catch { return null; }
}

/**
 * The text cut around each exact occurrence of the cited passage: case-insensitive, whitespace runs folded, straight
 * and typographic quotes alike. No passage, or no occurrence: the whole text as one part that is not a hit.
 */
export function highlightQuoteParts(text: string, quote?: string): { text: string; hit: boolean }[] {
  const pattern = quotePattern(quote);
  if (!pattern || !text) return [{ text, hit: false }];
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (!match[0]) continue;
    const index = match.index ?? 0;
    if (index > at) parts.push({ text: text.slice(at, index), hit: false });
    parts.push({ text: match[0], hit: true });
    at = index + match[0].length;
  }
  if (!parts.length) return [{ text, hit: false }];
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** True when `text` holds the cited passage (same matching as `highlightQuoteParts`). */
export function quoteIn(text: string, quote?: string): boolean {
  const pattern = quotePattern(quote);
  return !!pattern && !!text && pattern.test(text);
}

/**
 * Marks the block that holds the cited passage (`focus`). A passage that spans several blocks is found by its first
 * 80 characters. Returns whether it was found.
 */
export function focusQuoteBlock(blocks: SourcePeekBlock[], quote?: string): boolean {
  if (!quote?.trim()) return false;
  const folded = quote.replace(/\s+/g, ' ').trim();
  for (const probe of [folded, folded.slice(0, 80), folded.slice(0, 40)]) {
    if (probe.length < Math.min(12, folded.length)) continue;
    const at = blocks.findIndex(block => quoteIn(block.text, probe));
    if (at >= 0) { blocks[at].focus = true; return true; }
  }
  return false;
}

/** `example.org` from an address; the address itself when it does not parse. */
export function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

/** Only `http:` and `https:` addresses are web citations: never `javascript:`, `file:`, `data:`. */
export function isWebUrl(url: string): boolean {
  try { const parsed = new URL(url); return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !!parsed.host; } catch { return false; }
}

/** The file's lines, without the empty piece after a final newline. */
export function splitLines(raw: string): string[] {
  const lines = raw.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function isJsonObjectLine(line: string): boolean {
  const text = line.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return false;
  try {
    const value: unknown = JSON.parse(text);
    return !!value && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * True when the source is a JSON Lines dataset: the format says so, or the path ends in `.jsonl` / `.ndjson`, or at
 * least 2 of the first 5 non-empty lines are JSON objects. `format: 'text'` always reads as text.
 */
export function isJsonlSource({ path, format, text }: { path?: string; format?: SourcePeekFormat; text: string }): boolean {
  if (format === 'text') return false;
  if (format === 'jsonl') return true;
  if (path && JSONL_EXT.test(path)) return true;
  const firstLines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    firstLines.push(line);
    if (firstLines.length === 5) break;
  }
  return firstLines.filter(isJsonObjectLine).length >= 2;
}

/** A line as shown: verbatim up to the cap, then marked as cut. */
export function capLine(text: string): { text: string; cut: boolean } {
  return text.length > PEEK_LINE_MAX_CHARS ? { text: `${text.slice(0, PEEK_LINE_MAX_CHARS)} …`, cut: true } : { text, cut: false };
}

/** Clamped inclusive window [start, end] of at most `2 * radius` lines (and at least one) around `focus`, inside 1..total. */
export function windowAround(total: number, focus: number, radius: number): { start: number; end: number } {
  if (total <= 0) return { start: 1, end: 0 };
  const span = Math.max(1, Math.trunc(radius) * 2);
  const at = Math.min(Math.max(1, Math.trunc(focus) || 1), total);
  let start = Math.max(1, at - Math.trunc(radius));
  const end = Math.min(total, start + span - 1);
  start = Math.max(1, end - span + 1);
  return { start, end };
}

/** One JSONL line parsed into a row; a line that is not JSON keeps its raw text and the parser's reason. */
export function parseJsonlLine(line: number, raw: string): JsonlRow {
  const { text } = capLine(raw);
  try {
    return { line, data: JSON.parse(raw) as unknown, raw: text };
  } catch (error) {
    return { line, data: null, raw: text, parseError: error instanceof Error ? error.message : 'invalid JSON' };
  }
}

export interface JsonlWindow {
  totalLines: number;
  startLine: number;
  endLine: number;
  focusLine: number;
  rows: JsonlRow[];
  /** True when the dataset has lines outside the window. */
  truncated: boolean;
}

/**
 * The JSONL rows around `focusLine` (1-indexed, default 1): 2 × `windowRadius` lines at most (80 by default, never
 * more), shifted to stay inside the file. Blank lines are skipped but keep their numbers. A malformed line is a row
 * with `parseError` and its raw text.
 */
export function parseJsonlWindow(rawText: string, focusLine?: number, windowRadius = JSONL_WINDOW_RADIUS): JsonlWindow {
  const lines = splitLines(rawText);
  const totalLines = rawText === '' ? 0 : lines.length;
  const radius = Math.min(JSONL_WINDOW_RADIUS, Math.max(1, Math.trunc(windowRadius) || JSONL_WINDOW_RADIUS));
  const focus = Math.min(Math.max(1, Math.trunc(focusLine ?? 1) || 1), Math.max(1, totalLines));
  const { start, end } = windowAround(totalLines, focus, radius);
  const rows: JsonlRow[] = [];
  for (let n = start; n <= end; n++) {
    const raw = lines[n - 1] ?? '';
    if (!raw.trim()) continue;
    rows.push(parseJsonlLine(n, raw));
  }
  return { totalLines, startLine: start, endLine: end, focusLine: focus, rows, truncated: start > 1 || end < totalLines };
}

/** The short label of a citation chip: `L14`, `L14–20`, `JSONL #12`, a message, a section. */
export function sourcePeekLabel(req: SourcePeekRequest, fr = true): string {
  const passage = fr ? 'Passage cité' : 'Cited passage';
  const pageWord = (n: number) => `p. ${n}`;
  if (req.kind === 'file') {
    if (PDF_EXT.test(req.path)) return req.page ? `PDF ${pageWord(req.page)}` : 'PDF';
    const jsonl = req.format === 'jsonl' || (req.format !== 'text' && JSONL_EXT.test(req.path));
    const table = tableDelimiter(req);
    if (!req.line) return req.quote ? passage : fr ? 'Voir source' : 'View source';
    if (jsonl) return `JSONL #${req.line}`;
    if (table) return req.line > 1 ? `${table === ',' ? 'CSV' : 'TSV'} #${req.line - 1}` : (fr ? 'En-tête' : 'Header');
    return req.endLine && req.endLine !== req.line ? `L${req.line}–${req.endLine}` : `L${req.line}`;
  }
  if (req.kind === 'conversation') return fr ? 'Message cité' : 'Cited message';
  if (req.kind === 'artifact') return req.quote ? passage : req.sectionId ? (fr ? 'Section citée' : 'Cited section') : (fr ? 'Document' : 'Document');
  if (req.kind === 'page') return req.quote ? passage : req.section ? `§ ${req.section}` : (fr ? 'Page' : 'Page');
  if (req.kind === 'source') return req.page ? `Source ${pageWord(req.page)}` : req.quote || req.claimId ? passage : 'Source';
  return req.quote ? passage : req.page ? `${hostOf(req.url)} ${pageWord(req.page)}` : hostOf(req.url);
}

/** The query string the server route reads (GET /api/source-peek). Undefined fields are left out. */
export function sourcePeekQuery(req: SourcePeekRequest): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(req)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  return params.toString();
}

/** Parse a local citation before URL normalization can erase traversal segments. */
export function filePeekRequest(value: string, quote?: string): Extract<SourcePeekRequest, { kind: 'file' }> | null {
  const match = /^file:\/\/(\/(?!\/)[^?#]+?)(?:#L([1-9]\d*))?$/.exec(value);
  if (!match) return null;
  const suffix = /:([1-9]\d*)$/.exec(match[1]);
  const line = Number(match[2] ?? suffix?.[1]) || undefined;
  try {
    const path = decodeURIComponent(match[1].slice(0, suffix?.index));
    if (/[\\\u0000-\u001f]/.test(path) || path.startsWith('//') || path.split('/').includes('..')) return null;
    if (line !== undefined && !Number.isSafeInteger(line)) return null;
    return { kind: 'file', path, line, quote };
  } catch { return null; }
}

export function boardPeekRequest(value: string, quote?: string): SourcePeekRequest | null {
  const match = /^\/(sources|artifacts|pages)\/([^/?#]+)(?:\?[^#]*)?(?:#(.+))?$/.exec(value);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[2]);
    return match[1] === 'sources' ? { kind: 'source', sourceId: id, quote }
      : { kind: 'page', pageId: id, section: match[3] ? decodeURIComponent(match[3]) : undefined, quote };
  } catch { return null; }
}
