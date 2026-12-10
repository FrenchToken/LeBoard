import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { SOURCE_KINDS, type SourceCaptureReceipt, type SourceKind } from '../shared/sources';
import { readable } from './readable';
import { SourceError } from './sources';

 

export const SourceCaptureSchema = z.object({
  url: z.string().trim().url().max(2000),
  title: z.string().trim().min(1).max(300).optional(),
  author: z.string().trim().min(1).max(200).optional(),
  published: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  kind: z.enum(SOURCE_KINDS).optional(),
  text: z.string().min(1).max(2_000_000).optional(),
  html: z.string().min(1).max(4_000_000).optional(),
}).strict().refine(value => !(value.text && value.html), { message: 'Give text or html, not both.' });
export type SourceCaptureInput = z.infer<typeof SourceCaptureSchema>;

const MAX_PAGE = 5 * 1024 * 1024;
const FETCH_MS = 20_000;
const INGEST_MS = 180_000;

/** Only the public web: never this Mac, the local network or a link-local address. */
export function publicAddress(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new SourceError('SOURCE_URL_INVALID', 400); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SourceError('SOURCE_URL_INVALID', 400);
  if (url.username || url.password) throw new SourceError('SOURCE_URL_INVALID', 400);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateV4 = (ip: string) => { const [a, b] = ip.split('.').map(Number); return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; };
  const local = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')
    || (isIP(host) === 4 && privateV4(host))
    || (isIP(host) === 6 && (host === '::1' || host === '::' || /^(fc|fd|fe8|fe9|fea|feb)/.test(host) || host.startsWith('::ffff:')));
  if (local) throw new SourceError('SOURCE_URL_NOT_PUBLIC', 400);
  return url;
}

export interface FetchedPage { url: string; contentType: string; body: string }

/** The page's bytes, at most 5 MiB, within 20 seconds, following redirects only to public addresses. */
export async function fetchPage(raw: string, fetcher: typeof fetch = fetch): Promise<FetchedPage> {
  let url = publicAddress(raw);
  for (let hop = 0; hop < 6; hop += 1) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), FETCH_MS);
    try {
      const response = await fetcher(url, { redirect: 'manual', signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) MasterBoard/1 source capture', Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9' } });
      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { url = publicAddress(new URL(response.headers.get('location')!, url).href); continue; }
      if (!response.ok) throw new SourceError(response.status === 401 || response.status === 403 ? 'SOURCE_PAGE_LOGIN' : 'SOURCE_PAGE_UNAVAILABLE', 502);
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!/text\/html|application\/xhtml|text\/plain|text\/markdown/.test(contentType)) throw new SourceError('SOURCE_PAGE_TYPE', 415);
      const length = Number(response.headers.get('content-length') ?? 0);
      if (length > MAX_PAGE) throw new SourceError('SOURCE_PAGE_TOO_LARGE', 413);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_PAGE) throw new SourceError('SOURCE_PAGE_TOO_LARGE', 413);
      return { url: url.href, contentType, body: new TextDecoder('utf-8', { fatal: false }).decode(bytes) };
    } catch (error) {
      if (error instanceof SourceError) throw error;
      throw new SourceError(controller.signal.aborted ? 'SOURCE_PAGE_TIMEOUT' : 'SOURCE_PAGE_UNAVAILABLE', controller.signal.aborted ? 504 : 502);
    } finally { clearTimeout(timer); }
  }
  throw new SourceError('SOURCE_PAGE_UNAVAILABLE', 502);
}

/** What ingest.py's add receives: one Markdown file and its facts. */
export interface IngestNote { url: string; title: string; kind: SourceKind; author: string | null; date: string | null; markdown: string }

function kindOf(url: URL, contentType: string | null): SourceKind {
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'youtu.be' || host.endsWith('youtube.com')) return 'video';
  if (host === 'gist.github.com') return 'gist';
  if (host === 'arxiv.org') return 'paper';
  return contentType?.includes('text/plain') ? 'note' : 'post';
}

/** The note to ingest: from the text an agent gave, or from the page fetched now. */
export async function captureNote(input: SourceCaptureInput, fetcher: typeof fetch = fetch): Promise<IngestNote> {
  const url = publicAddress(input.url);
  let page: FetchedPage | null = null;
  if (!input.text && !input.html) page = await fetchPage(url.href, fetcher);
  const html = input.html ?? (page && /html/.test(page.contentType) ? page.body : null);
  const found = html ? readable(html) : null;
  const markdown = (found ? found.markdown : input.text ?? page?.body ?? '').trim();
  if (markdown.replace(/\s+/g, ' ').length < 40) throw new SourceError('SOURCE_PAGE_EMPTY', 400);
  const title = input.title ?? found?.title ?? url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/$/, '');
  return { url: url.href, title: title.slice(0, 300), kind: input.kind ?? kindOf(url, page?.contentType ?? null), author: input.author ?? found?.author ?? null,
    date: input.published ?? found?.published ?? null, markdown };
}

/** The interpreter for ingest.py: MASTER_BOARD_PYTHON when set, else python3 on the service's PATH. */
export const pythonCommand = () => process.env.MASTER_BOARD_PYTHON || 'python3';

/**
 * ingest.py add, in the learning repository: exit 0 done, 2 invalid, 3 its call to the Board failed (the version is
 * saved; a later `ingest.py sync` finishes). Its own lock keeps two captures from writing at once.
 */
export function runIngest(learningRoot: string, note: IngestNote): Promise<SourceCaptureReceipt> {
  const script = join(learningRoot, 'bin', 'ingest.py');
  if (!existsSync(script)) return Promise.reject(new SourceError('SOURCE_INGEST_MISSING', 502));
  const dir = mkdtempSync(join(tmpdir(), 'mb-source-')), file = join(dir, 'source.md');
  writeFileSync(file, note.markdown.endsWith('\n') ? note.markdown : `${note.markdown}\n`);
  const args = [script, 'add', '--url', note.url, '--title', note.title, '--kind', note.kind, '--file', file];
  if (note.author) args.push('--author', note.author);
  if (note.date) args.push('--date', note.date);
  return new Promise<SourceCaptureReceipt>((resolve, reject) => {
    execFile(pythonCommand(), args, { cwd: learningRoot, timeout: INGEST_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, INGEST_LEARNING_ROOT: learningRoot } }, (error, stdout) => {
      rmSync(dir, { recursive: true, force: true });
      const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? -1 : 0;
      if (code === 2) return reject(new SourceError('SOURCE_INGEST_INVALID', 400));
      if (code === 3) return reject(new SourceError('SOURCE_INGEST_BOARD_FAILED', 502));
      if (code !== 0) return reject(new SourceError('SOURCE_INGEST_FAILED', 502));
      try {
        const out = JSON.parse(stdout) as { id: string; added?: string[]; tutor_event?: string };
        resolve({ id: out.id, title: note.title, existing: !(out.added ?? []).includes('version'), added: out.added ?? [], tutorEvent: out.tutor_event ?? null });
      } catch { reject(new SourceError('SOURCE_INGEST_FAILED', 502)); }
    });
  });
}
