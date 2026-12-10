import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { ReviewArtifactDetail, ReviewConversationMessage } from '../shared/review-card';
import { foldPieces, resolveQuote } from '../shared/page-notes';
import { normalizeSelector, sourceBlocks, sourcePath, type SourceBlock } from '../shared/sources';
import { htmlToMarkdown } from './readable';
import {
  capLine,
  focusQuoteBlock,
  hostOf,
  isPdfPath,
  isWebUrl,
  parseDelimitedLine,
  parseTableWindow,
  quoteIn,
  tableDelimiter,
  CONVERSATION_DEFAULT_WINDOW,
  CONVERSATION_MAX_WINDOW,
  FILE_WINDOW_RADIUS,
  isJsonlSource,
  JSONL_WINDOW_RADIUS,
  parseJsonlLine,
  parseJsonlWindow,
  SOURCE_PEEK_FORBIDDEN,
  SOURCE_PEEK_INVALID,
  SOURCE_PEEK_NOT_FOUND,
  SOURCE_PEEK_TOO_LARGE,
  splitLines,
  windowAround,
  type JsonlRow,
  type SourcePeekBlock,
  type SourcePeekFile,
  type SourcePeekPdf,
  type SourcePeekRequest,
  type SourcePeekResponse,
  type SourcePeekTurn,
} from '../shared/source-peek';

export * from '../shared/source-peek';

/*
 * Lot 2: the server side of Source Peek. It reads a cited object around its citation, inside the same limits as a
 * review card's sourceRef (server/question-review.ts): a file only inside the Board's folders after symbolic links,
 * a conversation through the session reader, never a private review artifact.
 * Lot 2D: every cited kind. A CSV/TSV table, a PDF (local file or captured source), a Board HTML page at its section,
 * a captured source at its exact passage, and a web address (the captured source when one exists for it).
 */

/** A file up to this size is read whole; a larger one is streamed and only the window is kept. */
export const SOURCE_PEEK_READ_WHOLE_MAX_BYTES = 1024 * 1024;
/** A file larger than this is refused: streaming it to count its lines would not stay instant. */
export const SOURCE_PEEK_STREAM_MAX_BYTES = 32 * 1024 * 1024;
/** A PDF larger than this is not streamed into the drawer. */
export const SOURCE_PEEK_PDF_MAX_BYTES = 64 * 1024 * 1024;
/** Blocks of a page or source shown around the cited passage: 200 before and 200 after at most. */
export const SOURCE_PEEK_BLOCK_RADIUS = 200;
/** How many session pages the reader walks back to find the cited message. */
export const SOURCE_PEEK_SESSION_PAGES = 8;
/** One conversation turn longer than this is cut and marked. */
export const SOURCE_PEEK_TURN_MAX_CHARS = 20_000;

/** One page of a conversation, as the session reader returns it (shared/contracts.ts SessionDetail). */
export interface SourcePeekSessionPage {
  messages: readonly ReviewConversationMessage[];
  history?: { before: string | null; hasMore: boolean } | null;
}

export interface SourcePeekDeps {
  /** Folders a file may be read from. Each is resolved through symbolic links before the check. */
  allowedRoots: readonly string[];
  /** One page of a conversation: the newest without `before`, else the page before that cursor. May throw. */
  session: (sessionId: string, before?: string) => Promise<SourcePeekSessionPage | null> | SourcePeekSessionPage | null;
  /** The artifact's detail (server/artifacts.ts detail). May throw when the artifact is unknown. */
  artifactDetail: (id: string) => ReviewArtifactDetail | null;
  /** True for an artifact that is a private review conversation: never shown. */
  isPrivateArtifact?: (id: string) => boolean;
  /** Lot 2D: a Board HTML page as served (kits injected), at `version` or the newest. Null or a throw: not found. */
  page?: (id: string, version?: number) => { title: string; version: number; html: string } | null;
  /** Lot 2D: a captured source's metadata, current version blocks and claims. Null or a throw: not found. */
  sourceDetail?: (id: string) => SourcePeekSourceDetail | null;
  /** Lot 2D: the id of a captured source for a web address, or null. */
  sourceByUrl?: (url: string) => string | null;
  /** Lot 2D: the PDF file of a captured source whose current version is a PDF, or null. */
  sourcePdf?: (id: string) => { path: string; title: string } | null;
}

/** What Source Peek needs of a captured source (server/sources.ts SourceLibrary). */
export interface SourcePeekSourceDetail {
  id: string;
  title: string;
  kind: string;
  author: string | null;
  url: string | null;
  format: 'markdown' | 'html' | 'text' | 'pdf' | null;
  blocks: SourceBlock[] | null;
  claims?: readonly { claimId: string; quote: string }[];
}

export type SourcePeekFailureCode = typeof SOURCE_PEEK_FORBIDDEN | typeof SOURCE_PEEK_NOT_FOUND | typeof SOURCE_PEEK_TOO_LARGE | typeof SOURCE_PEEK_INVALID;

export type SourcePeekResult =
  | { ok: true; peek: SourcePeekResponse }
  | { ok: false; code: SourcePeekFailureCode; status: 400 | 403 | 404 | 413; error: string };

const fail = (code: SourcePeekFailureCode, status: 400 | 403 | 404 | 413, why: string): SourcePeekResult =>
  ({ ok: false, code, status, error: `${code}: ${why}` });

const isInside = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

function realRoots(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const root of roots) {
    if (!root) continue;
    try { out.push(realpathSync(root)); } catch { /* A root that does not exist allows nothing. */ }
  }
  return out;
}

/**
 * Where `path` really is, when the Board may read it. A missing path inside a root is `missing`; any path outside the
 * roots, missing or not, is `forbidden` (so a refusal never tells what exists elsewhere).
 */
export function locateInsideRoots(path: string, roots: readonly string[]): { real: string } | 'missing' | 'forbidden' {
  if (!isAbsolute(path)) return 'forbidden';
  const reals = realRoots(roots);
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    const lexical = resolve(path);
    const given = roots.filter(Boolean).map(root => resolve(root));
    return reals.some(root => isInside(lexical, root)) || given.some(root => isInside(lexical, root)) ? 'missing' : 'forbidden';
  }
  return reals.some(root => isInside(real, root)) ? { real } : 'forbidden';
}

const positive = (n: number | undefined) => (n !== undefined && Number.isFinite(n) && n >= 1 ? Math.trunc(n) : undefined);

function fileShape(req: Extract<SourcePeekRequest, { kind: 'file' }>, real: string) {
  const focusStart = positive(req.line);
  const end = positive(req.endLine);
  const focusEnd = focusStart !== undefined ? Math.max(focusStart, end ?? focusStart) : undefined;
  return { path: real, name: basename(real), focusStart, focusEnd };
}

const quoteOf = (req: Extract<SourcePeekRequest, { kind: 'file' }>) => (req.quote?.trim() ? { quote: req.quote.trim() } : {});

function readWholeFile(req: Extract<SourcePeekRequest, { kind: 'file' }>, real: string): SourcePeekFile {
  const raw = readFileSync(real, 'utf8');
  const shape = fileShape(req, real);
  const { path, name } = shape;
  let { focusStart, focusEnd } = shape;
  const all = raw === '' ? [] : splitLines(raw);
  const totalLines = all.length;
  // A passage cited without a line: the first line that holds it is the focus.
  if (focusStart === undefined && req.quote?.trim()) {
    const at = all.findIndex(text => quoteIn(text, req.quote));
    if (at >= 0) focusStart = focusEnd = at + 1;
  }
  const delimiter = tableDelimiter({ path: real, format: req.format });
  const isJsonl = !delimiter && isJsonlSource({ path: real, format: req.format, text: raw.slice(0, 64 * 1024) });
  const { start, end } = windowAround(totalLines, focusStart ?? 1, FILE_WINDOW_RADIUS);
  let cut = false;
  const lines = [];
  for (let n = start; n <= end; n++) {
    const shown = capLine(all[n - 1] ?? '');
    cut ||= shown.cut;
    lines.push({ line: n, text: shown.text });
  }
  const jsonlRows = isJsonl ? parseJsonlWindow(raw, focusStart ?? 1, JSONL_WINDOW_RADIUS).rows : undefined;
  const table = delimiter ? parseTableWindow(raw, delimiter, focusStart) : null;
  return {
    kind: 'file', path, name, totalLines, startLine: totalLines ? start : 0, endLine: end,
    ...(focusStart !== undefined ? { focusStart, focusEnd } : {}),
    isJsonl, lines, ...(jsonlRows ? { jsonlRows } : {}),
    ...(table ? { isTable: true, csvHeaders: table.headers, csvRows: table.rows } : {}),
    ...quoteOf(req),
    truncated: cut || start > 1 || end < totalLines,
  };
}

/** A file over 1 MB: one streamed pass counts its lines and keeps only the windows around the focus. */
async function readLargeFile(req: Extract<SourcePeekRequest, { kind: 'file' }>, real: string): Promise<SourcePeekFile> {
  const { path, name, focusStart, focusEnd } = fileShape(req, real);
  const focus = focusStart ?? 1;
  // The window depends on the total, unknown until the end: keep the widest band the window can reach (2 radii on each side).
  const keepFrom = Math.max(1, focus - 2 * FILE_WINDOW_RADIUS), keepTo = focus + 2 * FILE_WINDOW_RADIUS;
  const kept = new Map<number, string>();
  const head: string[] = [];
  let totalLines = 0, firstLine = '';
  const reader = createInterface({ input: createReadStream(real, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of reader) {
    totalLines += 1;
    if (totalLines === 1) firstLine = line.length > 64 * 1024 ? line.slice(0, 64 * 1024) : line;
    if (head.length < 5 && line.trim()) head.push(line);
    if (totalLines >= keepFrom && totalLines <= keepTo) kept.set(totalLines, line.length > 2 * 64 * 1024 ? line.slice(0, 2 * 64 * 1024) : line);
  }
  const delimiter = tableDelimiter({ path: real, format: req.format });
  const isJsonl = !delimiter && isJsonlSource({ path: real, format: req.format, text: head.join('\n') });
  const { start, end } = windowAround(totalLines, focus, FILE_WINDOW_RADIUS);
  let cut = false;
  const lines = [];
  for (let n = start; n <= end; n++) {
    const shown = capLine(kept.get(n) ?? '');
    cut ||= shown.cut;
    lines.push({ line: n, text: shown.text });
  }
  let jsonlRows: JsonlRow[] | undefined;
  if (isJsonl) {
    const rows = windowAround(totalLines, focus, JSONL_WINDOW_RADIUS);
    jsonlRows = [];
    for (let n = rows.start; n <= rows.end; n++) {
      const raw = kept.get(n) ?? '';
      if (raw.trim()) jsonlRows.push(parseJsonlLine(n, raw));
    }
  }
  let table: { headers: string[]; rows: { line: number; cells: string[] }[] } | null = null;
  if (delimiter) {
    const window = windowAround(totalLines, Math.max(2, focus), JSONL_WINDOW_RADIUS);
    const rows: { line: number; cells: string[] }[] = [];
    for (let n = Math.max(2, window.start); n <= window.end; n++) {
      const raw = kept.get(n) ?? '';
      if (raw.trim()) rows.push({ line: n, cells: parseDelimitedLine(capLine(raw).text, delimiter) });
    }
    table = { headers: totalLines ? parseDelimitedLine(capLine(firstLine).text, delimiter) : [], rows };
  }
  return {
    kind: 'file', path, name, totalLines, startLine: totalLines ? start : 0, endLine: end,
    ...(focusStart !== undefined ? { focusStart, focusEnd } : {}),
    isJsonl, lines, ...(jsonlRows ? { jsonlRows } : {}),
    ...(table ? { isTable: true, csvHeaders: table.headers, csvRows: table.rows } : {}),
    ...quoteOf(req),
    truncated: cut || start > 1 || end < totalLines,
  };
}

async function peekFile(req: Extract<SourcePeekRequest, { kind: 'file' }>, deps: SourcePeekDeps): Promise<SourcePeekResult> {
  if (!req.path?.trim()) return fail(SOURCE_PEEK_INVALID, 400, 'a file citation needs its path.');
  const where = locateInsideRoots(req.path, deps.allowedRoots);
  if (where === 'forbidden') return fail(SOURCE_PEEK_FORBIDDEN, 403, `"${req.path}" is outside the folders the Board may read.`);
  if (where === 'missing') return fail(SOURCE_PEEK_NOT_FOUND, 404, `file "${req.path}" does not exist.`);
  let size: number;
  try {
    const stat = statSync(where.real);
    if (!stat.isFile()) return fail(SOURCE_PEEK_NOT_FOUND, 404, `"${req.path}" is not a regular file.`);
    size = stat.size;
  } catch {
    return fail(SOURCE_PEEK_NOT_FOUND, 404, `file "${req.path}" cannot be read.`);
  }
  if (isPdfPath(where.real)) {
    if (size > SOURCE_PEEK_PDF_MAX_BYTES) return fail(SOURCE_PEEK_TOO_LARGE, 413, `PDF "${req.path}" is larger than ${SOURCE_PEEK_PDF_MAX_BYTES / 1024 / 1024} MB.`);
    const page = positive(req.page);
    const peek: SourcePeekPdf = {
      kind: 'pdf', title: basename(where.real), pdfUrl: `/api/source-peek/pdf?path=${encodeURIComponent(where.real)}`, path: where.real,
      ...(page ? { page } : {}), ...quoteOf(req),
    };
    return { ok: true, peek };
  }
  if (size > SOURCE_PEEK_STREAM_MAX_BYTES) return fail(SOURCE_PEEK_TOO_LARGE, 413, `file "${req.path}" is larger than ${SOURCE_PEEK_STREAM_MAX_BYTES / 1024 / 1024} MB.`);
  try {
    const peek = size <= SOURCE_PEEK_READ_WHOLE_MAX_BYTES ? readWholeFile(req, where.real) : await readLargeFile(req, where.real);
    return { ok: true, peek };
  } catch {
    return fail(SOURCE_PEEK_NOT_FOUND, 404, `file "${req.path}" cannot be read.`);
  }
}

const SPEAKER: Record<ReviewConversationMessage['role'], string> = { user: 'Owner', assistant: 'Agent', system: 'Système' };
const turnWindow = (n: number | undefined) => Math.min(CONVERSATION_MAX_WINDOW, Math.max(0, Math.trunc(n ?? CONVERSATION_DEFAULT_WINDOW) || 0));

async function peekConversation(req: Extract<SourcePeekRequest, { kind: 'conversation' }>, deps: SourcePeekDeps): Promise<SourcePeekResult> {
  if (!req.sessionId?.trim() || !req.messageId?.trim()) return fail(SOURCE_PEEK_INVALID, 400, 'a conversation citation needs sessionId and messageId.');
  const before = turnWindow(req.before), after = turnWindow(req.after);
  const notFound = () => fail(SOURCE_PEEK_NOT_FOUND, 404, `message "${req.messageId}" is not in conversation "${req.sessionId}".`);
  let page: SourcePeekSessionPage | null;
  try { page = await deps.session(req.sessionId); } catch { return fail(SOURCE_PEEK_NOT_FOUND, 404, `conversation "${req.sessionId}" cannot be read.`); }
  if (!page) return fail(SOURCE_PEEK_NOT_FOUND, 404, `conversation "${req.sessionId}" was not found.`);
  // Messages with no text (a tool call) are left out; the cited message always stays.
  const readable = (list: readonly ReviewConversationMessage[]) => list.filter(m => m.text.trim() || m.id === req.messageId);
  const messages = [...readable(page.messages)];
  let older = page.history?.hasMore && page.history.before ? page.history.before : null;
  let pages = 1;
  const loadOlder = async () => {
    if (!older || pages >= SOURCE_PEEK_SESSION_PAGES) return false;
    let prev: SourcePeekSessionPage | null;
    try { prev = await deps.session(req.sessionId, older); } catch { prev = null; }
    pages += 1;
    if (!prev) { older = null; return false; }
    messages.unshift(...readable(prev.messages));
    older = prev.history?.hasMore && prev.history.before ? prev.history.before : null;
    return true;
  };
  let idx = messages.findIndex(m => m.id === req.messageId);
  while (idx < 0 && await loadOlder()) idx = messages.findIndex(m => m.id === req.messageId);
  if (idx < 0) return notFound();
  while (idx - before < 0 && await loadOlder()) idx = messages.findIndex(m => m.id === req.messageId);
  const start = Math.max(0, idx - before), end = Math.min(messages.length - 1, idx + after);
  const turns: SourcePeekTurn[] = messages.slice(start, end + 1).map(m => {
    const text = m.text.trim();
    return {
      id: m.id,
      speaker: SPEAKER[m.role] ?? m.role,
      ...(m.createdAt ? { at: m.createdAt } : {}),
      text: text.length > SOURCE_PEEK_TURN_MAX_CHARS ? `${text.slice(0, SOURCE_PEEK_TURN_MAX_CHARS)} …` : text,
      ...(m.id === req.messageId ? { highlight: 'focus' as const } : {}),
    };
  });
  return {
    ok: true,
    peek: {
      kind: 'conversation', sessionId: req.sessionId, messageId: req.messageId, focusIndex: idx - start, turns,
      hasMoreBefore: start > 0 || older !== null,
      hasMoreAfter: end < messages.length - 1,
    },
  };
}

function peekArtifact(req: Extract<SourcePeekRequest, { kind: 'artifact' }>, deps: SourcePeekDeps): SourcePeekResult {
  if (!req.id?.trim()) return fail(SOURCE_PEEK_INVALID, 400, 'a document citation needs its id.');
  const notFound = fail(SOURCE_PEEK_NOT_FOUND, 404, `artifact "${req.id}" was not found.`);
  // A private review conversation answers as if it did not exist.
  if (deps.isPrivateArtifact?.(req.id)) return notFound;
  let detail: ReviewArtifactDetail | null;
  try { detail = deps.artifactDetail(req.id); } catch { return notFound; }
  if (!detail) return notFound;
  const source = detail.document?.blocks ?? [];
  let from = -1, to = -1;
  if (req.sectionId) {
    from = source.findIndex(b => b.type === 'heading' && b.id === req.sectionId);
    if (from >= 0) {
      const level = source[from].level ?? 2;
      const stop = source.findIndex((b, i) => i > from && b.type === 'heading' && (b.level ?? 2) <= level);
      to = stop < 0 ? source.length - 1 : stop - 1;
    }
  }
  const blocks: SourcePeekBlock[] = [];
  source.forEach((b, i) => {
    const text = (b.type === 'heading' ? b.text : b.markdown ?? b.text)?.trim();
    if (!text) return;
    blocks.push({ ...(b.id ? { id: b.id } : {}), kind: b.type, text, ...(from >= 0 && i >= from && i <= to ? { highlight: true } : {}) });
  });
  const title = detail.artifact?.title?.trim() || req.id;
  const summary = detail.artifact?.summary?.trim();
  if (!blocks.length && summary) blocks.push({ kind: 'text', text: summary });
  const quote = req.quote?.trim();
  if (quote) focusQuoteBlock(blocks, quote);
  return { ok: true, peek: { kind: 'artifact', id: req.id, title, ...(req.sectionId ? { sectionId: req.sectionId } : {}), ...(quote ? { quote } : {}), blocks } };
}

/* ───────────── Lot 2D: Board pages, captured sources, web addresses ───────────── */

/** A source block as the drawer shows it: its plain text (inline marks dropped), its kind and level. */
function peekBlock(block: SourceBlock): SourcePeekBlock {
  return { kind: block.kind, text: block.parts.map(part => part.text).join(''), ...(block.level ? { level: block.level } : {}) };
}

/** Keeps the blocks around the first focused or highlighted one: a long article stays instant. */
function windowBlocks(blocks: SourcePeekBlock[]): SourcePeekBlock[] {
  if (blocks.length <= 2 * SOURCE_PEEK_BLOCK_RADIUS) return blocks;
  let at = blocks.findIndex(block => block.focus);
  if (at < 0) at = blocks.findIndex(block => block.highlight);
  const { start, end } = windowAround(blocks.length, (at < 0 ? 0 : at) + 1, SOURCE_PEEK_BLOCK_RADIUS);
  return blocks.slice(start - 1, end);
}

const START = '\u0001MBSTART\u0001', END = '\u0001MBEND\u0001';
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where the element with `data-mb-step="<section>"` (else `id="<section>"`) starts and ends in the HTML. */
export function sectionRange(html: string, section: string): { start: number; end: number } | null {
  const value = escapeRegExp(section);
  for (const name of ['data-mb-step', 'id']) {
    const open = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\s${name}\\s*=\\s*(?:"${value}"|'${value}')[^>]*>`, 'i').exec(html);
    if (!open) continue;
    const tag = open[1].toLowerCase(), openEnd = open.index + open[0].length;
    if (VOID_TAGS.has(tag) || open[0].endsWith('/>')) return { start: open.index, end: openEnd };
    const scan = new RegExp(`<(/?)${escapeRegExp(tag)}\\b[^>]*>`, 'gi');
    scan.lastIndex = openEnd;
    let depth = 1;
    for (let match = scan.exec(html); match; match = scan.exec(html)) {
      if (match[1]) depth -= 1;
      else if (!match[0].endsWith('/>')) depth += 1;
      if (depth === 0) return { start: open.index, end: match.index + match[0].length };
    }
    return { start: open.index, end: html.length };
  }
  return null;
}

/**
 * A Board page's readable blocks, the cited section lit. The page's own header, asides and figures are content here
 * (a web reader drops them): they read as plain blocks. Scripts, styles and drawings are left out.
 */
export function pageBlocks(html: string, section?: string): { blocks: SourcePeekBlock[]; sectionFound: boolean } {
  let marked = html;
  const range = section ? sectionRange(html, section) : null;
  if (range) marked = `${html.slice(0, range.start)}\n\n${START}\n\n${html.slice(range.start, range.end)}\n\n${END}\n\n${html.slice(range.end)}`;
  marked = marked.replace(/<(\/?)(header|footer|aside|figure|nav)\b([^>]*)>/gi, '<$1div$3>');
  const blocks: SourcePeekBlock[] = [];
  let inside = false, seenStart = false;
  for (const block of sourceBlocks(htmlToMarkdown(marked))) {
    const peek = peekBlock(block);
    if (peek.text.includes(START)) { inside = true; seenStart = true; peek.text = peek.text.replace(START, '').trim(); }
    const closes = peek.text.includes(END);
    if (closes) peek.text = peek.text.replace(END, '').trim();
    if (peek.text) blocks.push(inside ? { ...peek, highlight: true } : peek);
    if (closes) inside = false;
  }
  return { blocks, sectionFound: !!range && seenStart };
}

function peekPage(req: Extract<SourcePeekRequest, { kind: 'page' }>, deps: SourcePeekDeps): SourcePeekResult {
  if (!req.pageId?.trim()) return fail(SOURCE_PEEK_INVALID, 400, 'a page citation needs its pageId.');
  const notFound = fail(SOURCE_PEEK_NOT_FOUND, 404, `page "${req.pageId}" was not found.`);
  let page: ReturnType<NonNullable<SourcePeekDeps['page']>>;
  try { page = deps.page?.(req.pageId, positive(req.version)) ?? null; } catch { return notFound; }
  if (!page) return notFound;
  const section = req.section?.trim() || undefined, quote = req.quote?.trim() || undefined;
  const { blocks, sectionFound } = pageBlocks(page.html, section);
  const quoteFound = quote ? focusQuoteBlock(blocks, quote) : undefined;
  const openUrl = `/artifacts/${encodeURIComponent(req.pageId)}${req.version ? `?v=${page.version}` : ''}${section ? `#${encodeURIComponent(section)}` : ''}`;
  return {
    ok: true,
    peek: {
      kind: 'page', id: req.pageId, title: page.title || req.pageId, version: page.version, openUrl, blocks: windowBlocks(blocks),
      ...(section ? { section, sectionFound } : {}), ...(quote ? { quote, quoteFound } : {}),
    },
  };
}

/** Marks the blocks the cited passage covers, found as the source reader finds it (folded text, prefix as a tie-break). */
function markSourcePassage(source: SourceBlock[], blocks: SourcePeekBlock[], quote: string, prefix?: string): boolean {
  const pieces: { text: string; block: number }[] = [];
  source.forEach((block, index) => { for (const part of block.parts) pieces.push({ text: part.text, block: index }); });
  const folded = foldPieces(pieces);
  const at = resolveQuote(folded.text, normalizeSelector({ exact: quote, prefix }));
  if (at && folded.node.length) {
    const first = pieces[folded.node[at[0]]]?.block, last = pieces[folded.node[Math.max(at[0], at[1] - 1)]]?.block ?? first;
    if (first !== undefined) {
      for (let i = first; i <= last; i++) blocks[i].highlight = true;
      blocks[first].focus = true;
      return true;
    }
  }
  return focusQuoteBlock(blocks, quote);
}

function peekSource(req: Extract<SourcePeekRequest, { kind: 'source' }>, deps: SourcePeekDeps): SourcePeekResult {
  if (!req.sourceId?.trim()) return fail(SOURCE_PEEK_INVALID, 400, 'a source citation needs its sourceId.');
  const notFound = fail(SOURCE_PEEK_NOT_FOUND, 404, `source "${req.sourceId}" was not found.`);
  let detail: SourcePeekSourceDetail | null;
  try { detail = deps.sourceDetail?.(req.sourceId) ?? null; } catch { return notFound; }
  if (!detail) return notFound;
  const claim = req.claimId ? detail.claims?.find(item => item.claimId === req.claimId) : undefined;
  const quote = req.quote?.trim() || claim?.quote?.trim() || undefined;
  const page = positive(req.page);
  const openUrl = sourcePath(detail.id, req.claimId && claim ? { claim: req.claimId } : quote ? { q: quote, ...(req.prefix ? { p: req.prefix } : {}) } : {});
  if (detail.format === 'pdf') {
    const pdf = deps.sourcePdf?.(detail.id);
    if (pdf) {
      return {
        ok: true,
        peek: {
          kind: 'pdf', title: detail.title, pdfUrl: `/api/source-peek/pdf?sourceId=${encodeURIComponent(detail.id)}`, sourceId: detail.id,
          openUrl, sourceUrl: detail.url, ...(page ? { page } : {}), ...(quote ? { quote } : {}),
        },
      };
    }
  }
  const source = detail.blocks ?? [];
  const blocks = source.map(peekBlock);
  const quoteFound = quote ? markSourcePassage(source, blocks, quote, req.prefix) : undefined;
  return {
    ok: true,
    peek: {
      kind: 'source', id: detail.id, title: detail.title, sourceKind: detail.kind, author: detail.author, url: detail.url, openUrl,
      blocks: windowBlocks(blocks.filter(block => block.text.trim())), available: detail.blocks !== null,
      ...(quote ? { quote, quoteFound } : {}), ...(req.claimId ? { claimId: req.claimId } : {}),
    },
  };
}

function peekWeb(req: Extract<SourcePeekRequest, { kind: 'web' }>, deps: SourcePeekDeps): SourcePeekResult {
  const url = req.url?.trim() ?? '';
  if (!isWebUrl(url)) return fail(SOURCE_PEEK_INVALID, 400, 'a web citation needs an http or https address.');
  const quote = req.quote?.trim() || undefined, page = positive(req.page);
  let captured: string | null = null;
  try { captured = deps.sourceByUrl?.(url) ?? null; } catch { captured = null; }
  if (captured) {
    const found = peekSource({ kind: 'source', sourceId: captured, ...(quote ? { quote } : {}), ...(page ? { page } : {}) }, deps);
    if (found.ok) return found;
  }
  const title = req.title?.trim() || undefined;
  return { ok: true, peek: { kind: 'web', url, host: hostOf(url), captured: false, ...(title ? { title } : {}), ...(quote ? { quote } : {}), ...(page ? { page } : {}) } };
}

export type PeekPdfResult =
  | { ok: true; filePath: string; filename: string }
  | { ok: false; code: SourcePeekFailureCode; status: 400 | 403 | 404 | 413; error: string };

/**
 * GET /api/source-peek/pdf: the PDF file to stream. `sourceId`: a captured source's current PDF. `path`: a local PDF,
 * only inside the Board's folders after symbolic links, a regular file of 64 MB at most.
 */
export function resolvePeekPdf(query: { sourceId?: string; path?: string }, deps: Pick<SourcePeekDeps, 'allowedRoots' | 'sourcePdf'>): PeekPdfResult {
  const refuse = (code: SourcePeekFailureCode, status: 400 | 403 | 404 | 413, why: string): PeekPdfResult => ({ ok: false, code, status, error: `${code}: ${why}` });
  const checked = (real: string, label: string): PeekPdfResult => {
    try {
      const stat = statSync(real);
      if (!stat.isFile()) return refuse(SOURCE_PEEK_NOT_FOUND, 404, `"${label}" is not a regular file.`);
      if (stat.size > SOURCE_PEEK_PDF_MAX_BYTES) return refuse(SOURCE_PEEK_TOO_LARGE, 413, `"${label}" is larger than ${SOURCE_PEEK_PDF_MAX_BYTES / 1024 / 1024} MB.`);
    } catch { return refuse(SOURCE_PEEK_NOT_FOUND, 404, `"${label}" cannot be read.`); }
    return { ok: true, filePath: real, filename: basename(real) };
  };
  const sourceId = query.sourceId?.trim(), path = query.path?.trim();
  if (sourceId) {
    let pdf: { path: string; title: string } | null = null;
    try { pdf = deps.sourcePdf?.(sourceId) ?? null; } catch { pdf = null; }
    if (!pdf) return refuse(SOURCE_PEEK_NOT_FOUND, 404, `source "${sourceId}" has no PDF.`);
    const result = checked(pdf.path, sourceId);
    return result.ok ? { ...result, filename: `${pdf.title.replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 120) || sourceId}.pdf` } : result;
  }
  if (!path) return refuse(SOURCE_PEEK_INVALID, 400, 'a PDF needs its sourceId or path.');
  const where = locateInsideRoots(path, deps.allowedRoots);
  if (where === 'forbidden') return refuse(SOURCE_PEEK_FORBIDDEN, 403, `"${path}" is outside the folders the Board may read.`);
  if (where === 'missing') return refuse(SOURCE_PEEK_NOT_FOUND, 404, `file "${path}" does not exist.`);
  if (!isPdfPath(where.real)) return refuse(SOURCE_PEEK_INVALID, 400, `"${path}" is not a PDF.`);
  return checked(where.real, path);
}

/** Reads one cited object around its citation. Never throws: a refusal carries its code and HTTP status. */
export async function readSourcePeek(req: SourcePeekRequest, deps: SourcePeekDeps): Promise<SourcePeekResult> {
  if (req.kind === 'file') return peekFile(req, deps);
  if (req.kind === 'conversation') return peekConversation(req, deps);
  if (req.kind === 'artifact') return peekArtifact(req, deps);
  if (req.kind === 'page') return peekPage(req, deps);
  if (req.kind === 'source') return peekSource(req, deps);
  if (req.kind === 'web') return peekWeb(req, deps);
  return fail(SOURCE_PEEK_INVALID, 400, 'unknown citation kind.');
}

const line = z.coerce.number().int().min(1).max(10_000_000).optional();
const turns = z.coerce.number().int().min(0).max(CONVERSATION_MAX_WINDOW).optional();
const text = (max: number) => z.string().trim().min(1).max(max);
const pdfPage = z.coerce.number().int().min(1).max(100_000).optional();
const quote = text(4000).optional();

/** The query of GET /api/source-peek, read into a SourcePeekRequest. Unknown params are dropped. */
export const SourcePeekQuerySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), path: text(4096), line, endLine: line, format: z.enum(['auto', 'jsonl', 'text', 'csv', 'tsv']).optional(), page: pdfPage, quote }),
  z.object({ kind: z.literal('conversation'), sessionId: text(256), messageId: text(256), before: turns, after: turns }),
  z.object({ kind: z.literal('artifact'), id: text(256), sectionId: text(256).optional(), quote }),
  z.object({ kind: z.literal('page'), pageId: text(256), version: z.coerce.number().int().min(1).max(1_000_000).optional(), section: text(256).optional(), quote }),
  z.object({ kind: z.literal('source'), sourceId: text(200), quote, prefix: z.string().max(2000).optional(), claimId: text(400).optional(), page: pdfPage }),
  z.object({ kind: z.literal('web'), url: text(4096).refine(isWebUrl, 'only http and https addresses'), title: text(500).optional(), quote, page: pdfPage }),
]) satisfies z.ZodType<SourcePeekRequest>;

/** The query of GET /api/source-peek/pdf: a captured source or a local path, one of them. */
export const SourcePeekPdfQuerySchema = z.object({ sourceId: text(200).optional(), path: text(4096).optional() })
  .refine(query => !!query.sourceId !== !!query.path, 'give sourceId or path');
