import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'parse5';
import type { NewsCollectSpec, NewsSourceView } from '../shared/news';
import { canonicalNewsUrl, hashId } from './news-validation';

/*
 * Morning brief v3 (#276): the Board reads its sources by code. On 16 Nov, 20 of 36 sources failed because a small
 * model browsed them with WebFetch (NEWS_MODEL_TIMEOUT ×14). A feed, an API or a page is now one plain GET with a
 * 10-second timeout; a model only reads text that this file already fetched. Nothing here calls a model.
 */

export const COLLECT_TIMEOUT_MS = 10_000;
export const COLLECT_CONCURRENCY = 6;
/** Text kept per raw item. The item card reads its first part; the long explanation reads all of it. */
export const RAW_TEXT_MAX = 6_000;
/** One response larger than this is cut: the ChatGPT and Codex changelog page is about 5 MB. */
const BODY_MAX = 7 * 1024 * 1024;
const CACHE_BODY_MAX = 6 * 1024 * 1024;
/** A polite agent name, with no personal detail. */
export const COLLECT_USER_AGENT = 'MasterBoard-NewsCollector/1.0 (local personal news reader)';
const DEFAULT_WINDOW_HOURS = 36;
/** Pages fetched per source to read the text behind a short feed entry or a link. */
const ENRICH_PER_SOURCE = 3;

export interface RawNewsItem {
  id: string; sourceId: string; url: string; title: string; publishedAt: string | null;
  /** Extracted plain text, at most RAW_TEXT_MAX characters. */
  text: string;
  /** Points, score or upvotes when the source gives them. */
  signal: number | null;
  scope: 'full' | 'abstract' | 'excerpt' | 'headline';
}
export interface SourceCollection {
  sourceId: string; state: 'read' | 'empty' | 'failed'; items: RawNewsItem[];
  /** Items inside the window before the per-source cap. */
  inWindow: number; requests: number; httpStatus: number | null; error: string | null; ms: number;
}
export type Fetcher = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'follow' }) => Promise<Response>;
export interface CollectOptions {
  /** Items published at or after this instant are new. */
  since: string; now: string;
  fetch?: Fetcher;
  /** ETag / Last-Modified cache and the seen-link state. null: no cache, nothing written (dry run). */
  cacheDir: string | null;
  timeoutMs?: number; concurrency?: number;
  /** Minimum gap between two requests to one host, in ms. Reddit asks for more. */
  hostGapMs?: (host: string) => number;
  /** Tests shorten the wait before the one retry. */
  retryScale?: number;
  /** #523: the wait before the one retry; tests inject it so no real time passes. */
  sleep?: (ms: number) => Promise<void>;
}
/** The retry of #523: one more try of the first request of a source, after a short wait. */
export const RETRY_WAIT_MS = 2_000;
/** A 429 asks for a wait with Retry-After (or Reddit's x-ratelimit-reset); the wait never passes 30 seconds. */
export const RETRY_AFTER_MAX_MS = 30_000;
/** A timeout, a network error, a 429 or a 5xx can pass. A 404, a 410 or a page that is not a feed does not. */
export const isPassingError = (error: unknown): boolean =>
  error instanceof CollectError && (error.code === 'TIMEOUT' || error.code === 'NETWORK' || error.status === 429 || (error.status !== null && error.status >= 500));
/** The answers that mean the address is dead: three editions in a row suspend the source (#523). */
export const isPermanentError = (code: string | null | undefined): boolean => code === 'HTTP_404' || code === 'HTTP_410' || code === 'NOT_A_FEED' || code === 'REDIRECTED_AWAY';

export class CollectError extends Error { constructor(readonly code: string, readonly status: number | null = null, readonly retryAfter = 0) { super(code); } }

/* ───────────── HTTP: timeout, size cap, per-host gap, conditional requests ───────────── */

interface CacheEntry { url: string; etag: string | null; lastModified: string | null; body: string; at: string }
const cacheFile = (dir: string, url: string) => join(dir, createHash('sha256').update(url).digest('hex').slice(0, 24) + '.json');
async function readJson<T>(path: string): Promise<T | null> { try { return JSON.parse(await readFile(path, 'utf8')) as T; } catch { return null; } }
async function writeJson(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.tmp`; await writeFile(temporary, JSON.stringify(value), { mode: 0o600 }); await rename(temporary, path);
}

export class HttpClient {
  private hosts = new Map<string, Promise<void>>();
  requests = 0;
  constructor(private options: CollectOptions) {}
  private async turn(host: string) {
    const gap = this.options.hostGapMs?.(host) ?? (/(^|\.)reddit\.com$/.test(host) ? 10_000 : 300);
    const previous = this.hosts.get(host) ?? Promise.resolve();
    let release!: () => void; const mine = new Promise<void>(resolve => { release = resolve; });
    this.hosts.set(host, previous.then(() => mine));
    await previous;
    return () => { setTimeout(release, gap); };
  }
  /**
   * GET with a timeout. A 304 returns the cached body. A non-2xx status throws HTTP_<status>. With `retry`, a passing
   * error (timeout, network, 429, 5xx) is tried once more after a short wait: 2 seconds, or the Retry-After of a 429
   * (at most 30 seconds). A second failure is the result.
   */
  async get(url: string, accept = '*/*', counter?: { n: number }, retry = false): Promise<{ status: number; body: string; url: string }> {
    try { return await this.once(url, accept, counter); }
    catch (error) {
      if (!retry || !isPassingError(error)) throw error;
      const asked = error instanceof CollectError && error.status === 429 ? error.retryAfter : RETRY_WAIT_MS;
      const wait = Math.min(RETRY_AFTER_MAX_MS, asked) * (this.options.retryScale ?? 1);
      await (this.options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))))(wait);
      return this.once(url, accept, counter);
    }
  }
  private async once(url: string, accept: string, counter?: { n: number }): Promise<{ status: number; body: string; url: string }> {
    const host = new URL(url).hostname, done = await this.turn(host);
    const cachePath = this.options.cacheDir ? cacheFile(this.options.cacheDir, url) : null;
    const cached = cachePath ? await readJson<CacheEntry>(cachePath) : null;
    const headers: Record<string, string> = { 'User-Agent': COLLECT_USER_AGENT, Accept: accept };
    if (cached?.etag) headers['If-None-Match'] = cached.etag;
    if (cached?.lastModified) headers['If-Modified-Since'] = cached.lastModified;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? COLLECT_TIMEOUT_MS);
    this.requests++; if (counter) counter.n++;
    try {
      const response = await (this.options.fetch ?? (fetch as unknown as Fetcher))(url, { headers, signal: controller.signal, redirect: 'follow' });
      if (response.status === 304 && cached) return { status: 304, body: cached.body, url };
      if (response.status === 429) {
        // Reddit says when its window resets (x-ratelimit-reset); others may send Retry-After.
        const header = response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset'), seconds = header === null ? NaN : Number(header);
        throw new CollectError('HTTP_429', 429, Math.min(30, Math.max(1, Number.isFinite(seconds) ? seconds + 1 : 10)) * 1000);
      }
      if (response.status < 200 || response.status >= 300) throw new CollectError(`HTTP_${response.status}`, response.status);
      const body = await readCapped(response);
      if (cachePath && body.length <= CACHE_BODY_MAX && (response.headers.get('etag') || response.headers.get('last-modified'))) {
        await writeJson(cachePath, { url, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'), body, at: this.options.now } satisfies CacheEntry).catch(() => undefined);
      }
      return { status: response.status, body, url: response.url || url };
    } catch (error) {
      if (error instanceof CollectError) throw error;
      if (controller.signal.aborted) throw new CollectError('TIMEOUT');
      throw new CollectError('NETWORK');
    } finally { clearTimeout(timer); done(); }
  }
  async json<T = any>(url: string, counter?: { n: number }): Promise<T> {
    const { body } = await this.get(url, 'application/json', counter);
    try { return JSON.parse(body) as T; } catch { throw new CollectError('PARSE'); }
  }
}
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    size += value.length; if (size > BODY_MAX) { await reader.cancel().catch(() => undefined); break; }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/* ───────────── Text helpers ───────────── */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') { const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}
/** Feed HTML to plain text: block tags become line breaks, the rest is dropped. */
export function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(p|div|br|li|ul|ol|h[1-6]|pre|tr|table|blockquote|section|article)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const clip = (value: string, size: number) => value.length > size ? value.slice(0, size - 1).trimEnd() + '…' : value;
const iso = (value: unknown): string | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? new Date(value).toISOString() : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const at = Date.parse(value.trim()); return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
/** https only, tracking removed. An http address is tried once as https; anything else is left out. */
export function publicUrl(value: string, base?: string): string | null {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'http:') url.protocol = 'https:';
    return canonicalNewsUrl(url.toString());
  } catch { return null; }
}
const scopeOf = (text: string): RawNewsItem['scope'] => text.length >= 1500 ? 'full' : text.length >= 300 ? 'excerpt' : 'headline';

/** Words that make a title about AI, for general tech feeds and Hacker News. */
export const AI_TERMS = /(?<![\p{L}\p{N}])(ai|a\.i\.|agi|llms?|gpt[\w.-]*|chatgpt|claude|anthropic|openai|gemini|deepmind|mistral|llama|qwen|deepseek|copilot|codex|cursor|agents?|agentic|machine learning|deep learning|neural|transformers?|diffusion|language models?|hugging ?face|nvidia|inference|fine-?tun\w*|reinforcement learning|rlhf|benchmarks?|chatbots?|generative|genai|artificial intelligence|model weights|open[- ]weights?|reasoning model|mcp)(?![\p{L}\p{N}])/iu;
/** arXiv interest terms: his agent, evaluation, post-training and clinical work. A paper needs at least one. */
const INTEREST: [RegExp, number][] = [
  [/\bagent(s|ic)?\b/i, 2], [/\b(reinforcement learning|rlhf|rlvr|grpo|ppo|reward)\b/i, 2], [/\b(evaluat\w+|benchmark\w*)\b/i, 1.5],
  [/\b(llms?|large language models?|language models?)\b/i, 1], [/\b(tool[- ]use|tool calls?|function calling)\b/i, 2], [/\b(code|coding|software engineering|swe-bench)\b/i, 1.5],
  [/\b(post-training|fine-?tun\w+|distillation|alignment)\b/i, 1.5], [/\b(reasoning|chain[- ]of[- ]thought)\b/i, 1], [/\b(inference|kv cache|serving|speculative decoding)\b/i, 1],
  [/\b(clinical|medical|medicine|patient|health\w*|biomedical)\b/i, 2], [/\b(long context|memory)\b/i, 1],
];
export function interestScore(text: string): number { return INTEREST.reduce((sum, [rule, weight]) => sum + (rule.test(text) ? weight : 0), 0); }

/* ───────────── Feeds: RSS 2.0, RSS 1.0 (RDF) and Atom ───────────── */

export interface FeedEntry { title: string; url: string | null; publishedAt: string | null; text: string }
const tagContent = (block: string, names: string[]): string | null => {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name.replace(':', '\\:')}(?:\\s[^>]*)?>([\\s\\S]*?)</${name.replace(':', '\\:')}>`, 'i'));
    if (match) return match[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');
  }
  return null;
};
/** RSS 2.0 (`rss`), Atom (`feed`) or RSS 1.0 / RDF (`rdf:RDF`, items at the root level, as npj Digital Medicine sends it). */
export const isFeedDocument = (body: string): boolean => /<(rss|feed|(?:rdf:)?RDF)\b/i.test(body.slice(0, 4000));
export function parseFeed(xml: string): FeedEntry[] {
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) ?? [];
  return blocks.map(block => {
    const atomLinks = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map(m => ({ href: m[1].match(/\bhref=["']([^"']+)["']/i)?.[1], rel: m[1].match(/\brel=["']([^"']+)["']/i)?.[1] ?? 'alternate' }));
    const link = atomLinks.find(l => l.href && l.rel === 'alternate')?.href ?? (tagContent(block, ['link'])?.trim() || null)
      ?? (block.match(/<guid[^>]*isPermaLink=["']true["'][^>]*>([^<]+)<\/guid>/i)?.[1] ?? null);
    const raw = tagContent(block, ['content:encoded', 'content', 'description', 'summary', 'media:description']) ?? '';
    return {
      title: htmlToText(tagContent(block, ['title']) ?? '').replace(/\s+/g, ' ').trim(),
      url: link ? decodeEntities(link.trim()) : null,
      publishedAt: iso(decodeEntities(tagContent(block, ['pubDate', 'published', 'dc:date', 'prism:publicationDate', 'prism:coverDate', 'updated']) ?? '')),
      text: htmlToText(raw.includes('&lt;') && !raw.includes('<') ? decodeEntities(raw) : raw),
    };
  }).filter(entry => entry.title);
}

/* ───────────── Pages: readability-style text, date, links ───────────── */

interface Node { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[]; content?: Node }
const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'aside', 'form', 'iframe', 'template', 'button', 'select', 'dialog']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'tr', 'table', 'br', 'time', 'figcaption', 'dd', 'dt']);
const attr = (node: Node, name: string) => node.attrs?.find(a => a.name === name)?.value ?? null;
function find(node: Node, test: (n: Node) => boolean): Node | null {
  if (test(node)) return node;
  for (const child of node.childNodes ?? []) { const found = find(child, test); if (found) return found; }
  return null;
}
function each(node: Node, visit: (n: Node) => void) { visit(node); for (const child of node.childNodes ?? []) each(child, visit); }
function textOf(node: Node, out: string[]) {
  if (node.nodeName === '#text') { out.push(node.value ?? ''); return; }
  if (node.tagName && SKIP.has(node.tagName)) return;
  const block = !!node.tagName && BLOCK.has(node.tagName);
  if (block) out.push('\n');
  for (const child of node.childNodes ?? []) textOf(child, out);
  if (block) out.push('\n');
}
export interface PageExtract { title: string; publishedAt: string | null; text: string; links: { url: string; text: string }[] }
/** `whole`: the text of the whole body (a changelog's dates sit outside its articles); else the article or main element. */
export function extractPage(html: string, baseUrl: string, whole = false): PageExtract {
  const document = parse(html) as unknown as Node;
  const meta = (key: string) => { let value: string | null = null; each(document, n => { if (!value && n.tagName === 'meta' && [attr(n, 'property'), attr(n, 'name'), attr(n, 'itemprop')].includes(key)) value = attr(n, 'content'); }); return value; };
  const titleNode = find(document, n => n.tagName === 'title'), h1 = find(document, n => n.tagName === 'h1');
  const plain = (n: Node | null) => { if (!n) return ''; const out: string[] = []; textOf(n, out); return out.join(' ').replace(/\s+/g, ' ').trim(); };
  const title = (meta('og:title') ?? (plain(h1) || plain(titleNode))).trim();
  const timeNode = find(document, n => n.tagName === 'time' && !!attr(n, 'datetime'));
  const publishedAt = iso(meta('article:published_time') ?? meta('datePublished') ?? meta('date') ?? meta('pubdate') ?? meta('publish-date') ?? meta('parsely-pub-date')
    ?? html.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] ?? (timeNode ? attr(timeNode, 'datetime') : null));
  const body = find(document, n => n.tagName === 'body') ?? document;
  const root = whole ? body : find(body, n => n.tagName === 'article') ?? find(body, n => n.tagName === 'main') ?? body;
  const out: string[] = []; textOf(root, out);
  const text = out.join('').replace(/[ \t\f\v ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
  const links: PageExtract['links'] = [];
  each(document, n => {
    if (n.tagName !== 'a') return;
    const href = attr(n, 'href'); if (!href || href.startsWith('#') || /^(mailto|javascript|tel):/i.test(href)) return;
    const url = publicUrl(href, baseUrl); if (url) links.push({ url, text: plain(n) });
  });
  return { title: decodeEntities(title), publishedAt, text, links };
}

/* ───────────── Changelog pages split on their date headings ───────────── */

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DATE_LINE = new RegExp(`^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s+)?(?:(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)|(\\d{1,2})\\s+(${MONTHS})\\.?\\s+(20\\d\\d)|(20\\d\\d)-(\\d\\d)-(\\d\\d))$`, 'i');
const MONTH_INDEX = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A line that is only a date, as YYYY-MM-DD; null otherwise. */
export function dateLine(line: string): string | null {
  const m = line.trim().match(DATE_LINE); if (!m) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (m[7]) return `${m[7]}-${m[8]}-${m[9]}`;
  const month = MONTH_INDEX.indexOf((m[1] ?? m[5]).slice(0, 3).toLowerCase()) + 1, day = Number(m[2] ?? m[4]), year = m[3] ?? m[6];
  return month > 0 && day >= 1 && day <= 31 ? `${year}-${pad(month)}-${pad(day)}` : null;
}
export interface DatedSection { date: string; text: string }
export function datedSections(text: string): DatedSection[] {
  const sections: DatedSection[] = []; let current: DatedSection | null = null;
  for (const line of text.split('\n')) {
    const date = dateLine(line);
    if (date) { current = { date, text: '' }; sections.push(current); continue; }
    if (current && line.trim()) current.text += (current.text ? '\n' : '') + line.trim();
  }
  // One date can head several entries (two releases on one day): they read as one section.
  const merged = new Map<string, string>();
  for (const s of sections) if (s.text) merged.set(s.date, merged.has(s.date) ? `${merged.get(s.date)}\n${s.text}` : s.text);
  return [...merged.entries()].map(([date, text]) => ({ date, text })).sort((a, b) => b.date.localeCompare(a.date));
}

/* ───────────── The collector ───────────── */

/** The spec a source reads with: its own, else derived from its addresses. */
export function collectSpec(source: Pick<NewsSourceView, 'url' | 'feedUrl' | 'collect'>): NewsCollectSpec {
  if (source.collect) return source.collect;
  const url = new URL(source.url), feed = source.feedUrl;
  const repo = url.hostname === 'github.com' && url.pathname.match(/^\/([^/]+\/[^/]+)\/releases/);
  if (repo) return { kind: 'github-releases', target: repo[1] };
  if (feed) return { kind: 'feed' };
  if (/release-notes|changelog/.test(url.pathname)) return { kind: 'html-dated', max: 1 };
  return { kind: 'html-links', match: url.pathname.endsWith('/') ? url.pathname : url.pathname + '/', max: 3 };
}
const windowStart = (spec: NewsCollectSpec, options: CollectOptions) =>
  Math.min(Date.parse(options.since), Date.parse(options.now) - (spec.windowHours ?? DEFAULT_WINDOW_HOURS) * 3600_000);
const inWindow = (publishedAt: string | null, start: number, now: number) => publishedAt !== null && Date.parse(publishedAt) >= start && Date.parse(publishedAt) <= now + 86400_000;
const raw = (source: NewsSourceView, url: string, title: string, publishedAt: string | null, text: string, signal: number | null = null, scope?: RawNewsItem['scope']): RawNewsItem => {
  const body = clip(text.trim(), RAW_TEXT_MAX);
  return { id: hashId(url), sourceId: source.id, url, title: clip(title.replace(/\s+/g, ' ').trim(), 300), publishedAt, text: body, signal, scope: scope ?? scopeOf(body) };
};

/** Each source counts its own requests: the client is shared by sources that run at once. */
class SourceHttp {
  readonly counter = { n: 0 };
  /** Only the first request of a source can be tried again (#523): the retry adds at most one wait and one attempt per source. */
  private first = true;
  constructor(private client: HttpClient) {}
  private retry() { const now = this.first; this.first = false; return now; }
  get(url: string, accept?: string) { return this.client.get(url, accept, this.counter, this.retry()); }
  async json<T = any>(url: string): Promise<T> {
    const { body } = await this.client.get(url, 'application/json', this.counter, this.retry());
    try { return JSON.parse(body) as T; } catch { throw new CollectError('PARSE'); }
  }
}
interface Ctx { http: SourceHttp; options: CollectOptions; start: number; now: number }
type Found = { items: RawNewsItem[]; inWindow: number };
/** Reads the article behind a short entry: its page text, when the page gives more than the entry. */
async function enrich(ctx: Ctx, items: RawNewsItem[], limit = ENRICH_PER_SOURCE): Promise<RawNewsItem[]> {
  let left = limit;
  const out: RawNewsItem[] = [];
  for (const item of items) {
    if (left > 0 && item.text.length < 500 && !/(^|\.)(reddit\.com|youtube\.com|news\.ycombinator\.com)$/.test(new URL(item.url).hostname)) {
      left--;
      try {
        const page = await ctx.http.get(item.url, 'text/html');
        const extract = extractPage(page.body, item.url);
        if (extract.text.length > item.text.length) { out.push({ ...item, text: clip(`${item.text}\n${extract.text}`.trim(), RAW_TEXT_MAX), scope: scopeOf(extract.text) }); continue; }
      } catch { /* The entry stays as it was: a link that does not open is not a failed source. */ }
    }
    out.push(item);
  }
  return out;
}
const keep = (items: RawNewsItem[], spec: NewsCollectSpec, fallback: number): Found => ({ items: items.slice(0, spec.max ?? fallback), inWindow: items.length });

async function collectFeed(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const address = spec.target ?? source.feedUrl ?? source.url;
  const { body, url } = await ctx.http.get(address, 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5');
  if (!isFeedDocument(body)) {
    // An HTML page on ANOTHER host is the sign-in page that the address was sent to, not a dead feed: nature.com sends a cold
    // request to its sign-in host (19 Nov 2026). The old code reported that HTML as NOT_A_FEED. It has its own code; a retry does not help.
    if (new URL(url).hostname !== new URL(address).hostname) throw new CollectError('REDIRECTED_AWAY');
    throw new CollectError('NOT_A_FEED');
  }
  const entries = parseFeed(body).flatMap(entry => {
    const link = entry.url ? publicUrl(entry.url, url) : null;
    if (!link || !inWindow(entry.publishedAt, ctx.start, ctx.now)) return [];
    if (spec.aiOnly && !AI_TERMS.test(`${entry.title} ${entry.text.slice(0, 400)}`)) return [];
    return [raw(source, link, entry.title, entry.publishedAt, entry.text)];
  });
  const kept = keep(entries, spec, 6);
  return { ...kept, items: await enrich(ctx, kept.items) };
}
async function collectGithubReleases(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const repo = spec.target ?? '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new CollectError('BAD_TARGET');
  const releases = await ctx.http.json<any[]>(`https://api.github.com/repos/${repo}/releases?per_page=20`);
  if (!Array.isArray(releases)) throw new CollectError('PARSE');
  const name = repo.split('/')[1];
  const items = releases.flatMap(r => {
    const at = iso(r?.published_at), link = typeof r?.html_url === 'string' ? publicUrl(r.html_url) : null;
    if (r?.draft || r?.prerelease || !link || !inWindow(at, ctx.start, ctx.now)) return [];
    const label = String(r.name || r.tag_name || '').trim();
    return [raw(source, link, label.toLowerCase().includes(name.toLowerCase()) ? label : `${name} ${label}`, at, String(r.body ?? ''), null, 'full')];
  });
  return keep(items, spec, 4);
}
const QUANTIZED = /(gguf|awq|gptq|fp8|int4|int8|mlx|bnb|exl2|-4bit|-8bit)/i;
async function collectHfModels(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const author = spec.target ?? '';
  if (!/^[\w.-]+$/.test(author)) throw new CollectError('BAD_TARGET');
  const models = await ctx.http.json<any[]>(`https://huggingface.co/api/models?author=${encodeURIComponent(author)}&sort=createdAt&direction=-1&limit=30`);
  if (!Array.isArray(models)) throw new CollectError('PARSE');
  const fresh = models.filter(m => typeof m?.id === 'string' && !QUANTIZED.test(m.id) && inWindow(iso(m.createdAt), ctx.start, ctx.now));
  const items: RawNewsItem[] = [];
  for (const model of fresh.slice(0, spec.max ?? 3)) {
    const link = publicUrl(`https://huggingface.co/${model.id}`); if (!link) continue;
    let card = '';
    try { card = (await ctx.http.get(`https://huggingface.co/${model.id}/raw/main/README.md`, 'text/plain')).body.replace(/^---[\s\S]*?\n---\n/, ''); } catch { /* A model without a card keeps its tags. */ }
    const tags = Array.isArray(model.tags) ? model.tags.filter((t: unknown) => typeof t === 'string' && !t.startsWith('region:')).slice(0, 12).join(', ') : '';
    items.push(raw(source, link, `New model: ${model.id}`, iso(model.createdAt), `${model.pipeline_tag ? `Task: ${model.pipeline_tag}. ` : ''}Tags: ${tags}.\n${htmlToText(card)}`, typeof model.likes === 'number' ? model.likes : null));
  }
  return { items, inWindow: fresh.length };
}
async function collectHackerNews(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const minimum = spec.minScore ?? 100;
  const data = await ctx.http.json<any>(`https://hn.algolia.com/api/v1/search?tags=story&numericFilters=${encodeURIComponent(`created_at_i>${Math.floor(ctx.start / 1000)},points>=${minimum}`)}&hitsPerPage=100`);
  const hits: any[] = Array.isArray(data?.hits) ? data.hits : [];
  const items = hits.filter(h => typeof h?.title === 'string' && (!spec.aiOnly || AI_TERMS.test(h.title)))
    .sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).flatMap(h => {
      const link = (typeof h.url === 'string' && publicUrl(h.url)) || publicUrl(`https://news.ycombinator.com/item?id=${h.objectID}`);
      if (!link) return [];
      return [raw(source, link, h.title, iso(h.created_at), `Hacker News: ${h.points ?? 0} points, ${h.num_comments ?? 0} comments.${h.story_text ? '\n' + htmlToText(h.story_text) : ''}`, h.points ?? null)];
    });
  const kept = keep(items, spec, 8);
  return { ...kept, items: await enrich(ctx, kept.items, 4) };
}
/**
 * Reddit's top posts of the day. Its JSON API (`/top.json`) answered 403 to an unauthenticated client on 16 Nov; its
 * top-of-day Atom feed answered, without scores, so the feed is read and the top order kept. One request per subreddit,
 * ten seconds apart, and one retry when its window resets: Reddit answers 429 to faster clients.
 */
async function collectReddit(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const sub = spec.target ?? '';
  if (!/^\w+$/.test(sub)) throw new CollectError('BAD_TARGET');
  const { body } = await ctx.http.get(`https://www.reddit.com/r/${sub}/top/.rss?t=day`, 'application/atom+xml');
  if (!/<feed\b/i.test(body.slice(0, 4000))) throw new CollectError('NOT_A_FEED');
  const items = parseFeed(body).flatMap(entry => {
    const link = entry.url ? publicUrl(entry.url) : null;
    if (!link || !inWindow(entry.publishedAt, ctx.start, ctx.now) || /^\[?(weekly|daily|monthly)\b|megathread/i.test(entry.title)) return [];
    return [raw(source, link, entry.title, entry.publishedAt, `r/${sub}, top of the day.\n${entry.text.replace(/submitted by\s+\/u\/\S+\s*(\[link\])?\s*(\[comments\])?/i, '').trim()}`)];
  });
  return keep(items, spec, 5);
}
async function collectArxiv(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const { body } = await ctx.http.get(spec.target ?? 'https://export.arxiv.org/api/query?search_query=cat:cs.AI+OR+cat:cs.CL+OR+cat:cs.LG&sortBy=submittedDate&sortOrder=descending&max_results=200', 'application/atom+xml');
  const entries = parseFeed(body).flatMap(entry => {
    const id = entry.url?.match(/arxiv\.org\/abs\/([\w.\/-]+?)(v\d+)?$/)?.[1];
    if (!id || !inWindow(entry.publishedAt, ctx.start, ctx.now)) return [];
    const score = interestScore(`${entry.title} ${entry.text}`);
    return score >= 2 ? [{ score, item: raw(source, `https://arxiv.org/abs/${id}`, entry.title, entry.publishedAt, entry.text, null, 'abstract') }] : [];
  }).sort((a, b) => b.score - a.score).map(e => e.item);
  return keep(entries, spec, 12);
}
async function collectHfPapers(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const rows = await ctx.http.json<any[]>('https://huggingface.co/api/daily_papers?limit=100');
  if (!Array.isArray(rows)) throw new CollectError('PARSE');
  const items = rows.flatMap(row => {
    const paper = row?.paper, at = iso(paper?.submittedOnDailyAt ?? row?.publishedAt);
    if (typeof paper?.id !== 'string' || !inWindow(at, ctx.start, ctx.now)) return [];
    const link = publicUrl(`https://arxiv.org/abs/${paper.id}`); if (!link) return [];
    return [raw(source, link, String(paper.title ?? row.title ?? ''), at, `Hugging Face daily papers: ${paper.upvotes ?? 0} upvotes.\n${String(paper.summary ?? row.summary ?? '')}`, Number(paper.upvotes ?? 0), 'abstract')];
  }).sort((a, b) => (b.signal ?? 0) - (a.signal ?? 0));
  return keep(items, spec, 10);
}
async function collectDated(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const address = spec.target ?? source.url, page = await ctx.http.get(address, 'text/html');
  const extract = extractPage(page.body, address, true), startDay = new Date(ctx.start).toISOString().slice(0, 10), today = new Date(ctx.now).toISOString().slice(0, 10);
  const sections = datedSections(extract.text);
  if (!sections.length) throw new CollectError('NO_DATED_ENTRIES');
  const fresh = sections.filter(s => s.date >= startDay && s.date <= today);
  if (!fresh.length) return { items: [], inWindow: 0 };
  // A changelog keeps one address: one item per edition, its newest dated entries first.
  const first = fresh[0].text.split('\n')[0];
  const link = publicUrl(address); if (!link) throw new CollectError('BAD_TARGET');
  const text = fresh.map(s => `${s.date}\n${s.text}`).join('\n\n');
  return { items: [raw(source, link, `${source.name}, ${fresh[0].date}: ${clip(first, 120)}`, `${fresh[0].date}T12:00:00.000Z`, text, null, 'full')], inWindow: fresh.length };
}
async function collectLinks(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const address = spec.target ?? source.url, page = await ctx.http.get(address, 'text/html');
  const base = new URL(address), prefix = spec.match ?? '/';
  const seenPath = ctx.options.cacheDir ? join(ctx.options.cacheDir, `seen-${hashId(source.id)}.json`) : null;
  const seen = seenPath ? await readJson<string[]>(seenPath) : null;
  const links = [...new Set(extractPage(page.body, address).links.map(l => l.url))].filter(url => {
    const u = new URL(url), path = u.pathname.replace(/\/$/, '');
    return u.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '') && (u.pathname + '/').startsWith(prefix) && path !== prefix.replace(/\/$/, '') && path !== base.pathname.replace(/\/$/, '')
      && path.split('/').filter(Boolean).length > prefix.split('/').filter(Boolean).length && !/\/(page|tag|tags|category|categories|author|authors|topic|topics)(\/|$)/.test(u.pathname) && !u.search;
  });
  // A link seen at the last collection is not new. Without a seen list (first run, dry run), only a dated page counts.
  const candidates = (seen ? links.filter(l => !seen.includes(l)) : links).slice(0, 8), items: RawNewsItem[] = [];
  for (const url of candidates) {
    try {
      const article = extractPage((await ctx.http.get(url, 'text/html')).body, url);
      const dated = article.publishedAt !== null;
      if (dated ? inWindow(article.publishedAt, ctx.start, ctx.now) : !!seen) items.push(raw(source, url, article.title || url, article.publishedAt, article.text));
    } catch { /* One article that does not open leaves the others. */ }
  }
  if (seenPath) await writeJson(seenPath, [...new Set([...links, ...(seen ?? [])])].slice(0, 500)).catch(() => undefined);
  return keep(items, spec, 3);
}
async function collectShowHn(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const minimum = spec.minScore ?? 30;
  const data = await ctx.http.json<any>(`https://hn.algolia.com/api/v1/search?tags=show_hn&numericFilters=${encodeURIComponent(`created_at_i>${Math.floor(ctx.start / 1000)},points>=${minimum}`)}&hitsPerPage=60`);
  const hits: any[] = Array.isArray(data?.hits) ? data.hits : [];
  const launchOnly = spec.target === 'launch';
  const items = hits.filter(h => typeof h?.title === 'string' && (!launchOnly || /^launch hn:/i.test(h.title) || (h.points ?? 0) >= 60))
    .sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).flatMap(h => {
      const link = (typeof h.url === 'string' && publicUrl(h.url)) || publicUrl(`https://news.ycombinator.com/item?id=${h.objectID}`);
      if (!link) return [];
      return [raw(source, link, h.title, iso(h.created_at), `Show HN: ${h.points ?? 0} points, ${h.num_comments ?? 0} comments.${h.story_text ? '\n' + htmlToText(h.story_text) : ''}`, h.points ?? null)];
    });
  return keep(items, spec, 6);
}
async function collectLobsters(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const minimum = spec.minScore ?? 15;
  const stories = await ctx.http.json<any[]>(spec.target ?? source.feedUrl ?? 'https://lobste.rs/hottest.json');
  if (!Array.isArray(stories)) throw new CollectError('PARSE');
  const items = stories.filter(s => typeof s?.title === 'string' && Number(s.score ?? 0) >= minimum)
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0)).flatMap(s => {
      const link = (typeof s.url === 'string' && s.url ? publicUrl(s.url) : null) || (typeof s.comments_url === 'string' ? publicUrl(s.comments_url) : null);
      const at = iso(s.created_at);
      if (!link || (at && !inWindow(at, ctx.start, ctx.now))) return [];
      const tags = Array.isArray(s.tags) ? s.tags.filter((t: unknown): t is string => typeof t === 'string').join(', ') : '';
      return [raw(source, link, s.title, at, `Lobste.rs: ${s.score ?? 0} points, ${s.comment_count ?? 0} comments.${tags ? ` Tags: ${tags}.` : ''}${s.description ? '\n' + htmlToText(String(s.description)) : ''}`, Number(s.score ?? 0))];
    });
  return keep(items, spec, 6);
}
async function collectGithubTrending(source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx): Promise<Found> {
  const weekAgo = new Date(ctx.now - 7 * 86400_000).toISOString().slice(0, 10);
  const minimum = spec.minScore ?? 200;
  const query = encodeURIComponent(`(topic:ai OR topic:llm OR topic:agent) pushed:>=${weekAgo} stars:>=${minimum}`);
  const data = await ctx.http.json<any>(`https://api.github.com/search/repositories?q=${query}&sort=stars&order=desc&per_page=20`);
  const repos: any[] = Array.isArray(data?.items) ? data.items : [];
  const items = repos.flatMap(r => {
    const link = typeof r?.html_url === 'string' ? publicUrl(r.html_url) : null;
    if (!link || typeof r?.full_name !== 'string') return [];
    const topics = Array.isArray(r.topics) ? r.topics.slice(0, 8).join(', ') : '';
    const desc = typeof r.description === 'string' ? r.description : '';
    return [raw(source, link, `${r.full_name}${desc ? `: ${desc}` : ''}`, iso(r.pushed_at ?? r.created_at), `GitHub: ${r.stargazers_count ?? 0} stars.${topics ? ` Topics: ${topics}.` : ''}\n${desc}`, Number(r.stargazers_count ?? 0))];
  });
  return keep(items, spec, 6);
}
const ADAPTERS: Record<NewsCollectSpec['kind'], (source: NewsSourceView, spec: NewsCollectSpec, ctx: Ctx) => Promise<Found>> = {
  feed: collectFeed, 'github-releases': collectGithubReleases, 'hf-models': collectHfModels, hn: collectHackerNews, 'hn-show': collectShowHn, reddit: collectReddit,
  arxiv: collectArxiv, 'hf-papers': collectHfPapers, lobsters: collectLobsters, 'github-trending': collectGithubTrending, 'html-dated': collectDated, 'html-links': collectLinks,
};

/** Reads one source. A failure is a result, never an exception: one source never stops the others. */
export async function collectSource(source: NewsSourceView, options: CollectOptions, http = new HttpClient(options)): Promise<SourceCollection> {
  const began = Date.now(), spec = collectSpec(source), scoped = new SourceHttp(http);
  const ctx: Ctx = { http: scoped, options, start: windowStart(spec, options), now: Date.parse(options.now) };
  try {
    const found = await ADAPTERS[spec.kind](source, spec, ctx);
    return { sourceId: source.id, state: found.items.length ? 'read' : 'empty', items: found.items, inWindow: found.inWindow, requests: scoped.counter.n, httpStatus: 200, error: null, ms: Date.now() - began };
  } catch (error) {
    const code = error instanceof CollectError ? error.code : 'COLLECT_FAILED';
    return { sourceId: source.id, state: 'failed', items: [], inWindow: 0, requests: scoped.counter.n, httpStatus: error instanceof CollectError ? error.status : null, error: code, ms: Date.now() - began };
  }
}
/** Reads every public source, a few at a time, each host at a polite pace. */
export async function collectSources(sources: NewsSourceView[], options: CollectOptions): Promise<SourceCollection[]> {
  if (options.cacheDir) await mkdir(options.cacheDir, { recursive: true, mode: 0o700 });
  const http = new HttpClient(options), list = sources.filter(s => s.access !== 'personal'), results: SourceCollection[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? COLLECT_CONCURRENCY, list.length) }, async () => {
    while (next < list.length) { const at = next++; results[at] = await collectSource(list[at], options, http); }
  }));
  return results;
}
/** The same development from two sources (an arXiv paper on Hugging Face and on arXiv) keeps the stronger copy. */
export function mergeRaw(collections: SourceCollection[]): RawNewsItem[] {
  const byId = new Map<string, RawNewsItem>();
  for (const item of collections.flatMap(c => c.items)) {
    const prior = byId.get(item.id);
    if (!prior || (item.signal ?? 0) > (prior.signal ?? 0) || (!prior.signal && item.text.length > prior.text.length)) byId.set(item.id, item);
  }
  return [...byId.values()];
}
