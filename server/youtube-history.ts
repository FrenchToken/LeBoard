import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { YoutubeWatchItem } from '../shared/evening-block';

/** Milliseconds between Windows/Chromium epoch (1601-01-01) and Unix epoch (1970-01-01). */
export const CHROMIUM_EPOCH_OFFSET_MS = 11_644_473_600_000;

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_WATCH_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);
const YOUTUBE_SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);

export class YoutubeLogError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 404 = 400,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'YoutubeLogError';
  }
}

export interface ParsedYoutubeUrl {
  videoId: string;
  canonicalUrl: string;
}

/**
 * Parses and normalizes a YouTube watch URL (`youtube.com/watch?v=` or `youtu.be/<id>`).
 * Explicitly rejects Shorts (`/shorts/`), channel/feed/home pages, and non-YouTube URLs.
 */
export function parseYoutubeUrl(rawUrl: string): ParsedYoutubeUrl | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  // Explicitly skip Shorts, feeds, search results, channels, and studio pages.
  if (/^\/(?:shorts|feed|results|channel|c|user|playlist|live|@)/i.test(path)) {
    return null;
  }

  let videoId: string | null = null;
  if (YOUTUBE_WATCH_HOSTS.has(host)) {
    if (path === '/watch' || path === '/watch/') {
      videoId = parsed.searchParams.get('v');
    }
  } else if (YOUTUBE_SHORT_HOSTS.has(host)) {
    const seg = path.replace(/^\/+/, '').split('/')[0] ?? '';
    if (seg && seg !== 'watch' && seg !== 'shorts') {
      videoId = seg;
    }
  }

  if (!videoId || !VIDEO_ID_RE.test(videoId)) return null;
  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/** Strips browser notification counts (`(3) `) and trailing ` - YouTube` suffixes. */
export function cleanYoutubeTitle(rawTitle: string | null | undefined, videoId: string): string {
  const cleaned = (rawTitle ?? '')
    .replace(/^\(\d+\)\s+/, '')
    .replace(/\s+[-–—]\s+YouTube(?:\s+Music)?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^youtube(?:\s+music)?$/i.test(cleaned)) {
    return `YouTube video (${videoId})`;
  }
  return cleaned.slice(0, 200);
}

export function isGenericYoutubeTitle(title: string | null | undefined, videoId: string): boolean {
  if (!title) return true;
  const trimmed = title.trim();
  return !trimmed
    || /^youtube(?:\s+music)?$/i.test(trimmed)
    || trimmed === `YouTube video (${videoId})`;
}

/** Converts Unix epoch ms into Chromium millisecond-scaled timestamp (microseconds / 1000). */
export function unixMsToChromiumMs(unixMs: number): number {
  return Math.floor(unixMs + CHROMIUM_EPOCH_OFFSET_MS);
}

/** Converts Unix epoch ms into Chromium microseconds (BigInt for 64-bit SQLite precision). */
export function unixMsToChromiumMicros(unixMs: number): bigint {
  return BigInt(Math.floor(unixMs) + CHROMIUM_EPOCH_OFFSET_MS) * 1000n;
}

/** Converts Chromium millisecond-scaled timestamp back to ISO string. */
export function chromiumMsToIso(chromiumMs: number): string | null {
  if (!Number.isFinite(chromiumMs)) return null;
  const unixMs = chromiumMs - CHROMIUM_EPOCH_OFFSET_MS;
  if (!Number.isFinite(unixMs) || unixMs < 946_684_800_000 || unixMs > 4_102_444_800_000) return null;
  return new Date(unixMs).toISOString();
}

export interface BrowserHistoryLocation {
  browser: string;
  path: string;
}

interface BrowserRoot {
  browser: string;
  relativeRoot: string;
}

const MACOS_CHROMIUM_ROOTS: readonly BrowserRoot[] = [
  { browser: 'Chrome', relativeRoot: join('Library', 'Application Support', 'Google', 'Chrome') },
  { browser: 'Chrome Canary', relativeRoot: join('Library', 'Application Support', 'Google', 'Chrome Canary') },
  { browser: 'Arc', relativeRoot: join('Library', 'Application Support', 'Arc', 'User Data') },
  { browser: 'Brave', relativeRoot: join('Library', 'Application Support', 'BraveSoftware', 'Brave-Browser') },
  { browser: 'Edge', relativeRoot: join('Library', 'Application Support', 'Microsoft Edge') },
];

/** Discovers existing Chromium-family History SQLite files on macOS across Default and Profile directories. */
export function discoverBrowserHistoryFiles(home: string = homedir()): BrowserHistoryLocation[] {
  const found: BrowserHistoryLocation[] = [];
  for (const root of MACOS_CHROMIUM_ROOTS) {
    const baseDir = join(home, root.relativeRoot);
    let entries: string[] = [];
    try {
      entries = readdirSync(baseDir);
    } catch {
      continue;
    }
    const profileDirs = entries.filter(
      name => name === 'Default' || /^Profile\s+\d+$/i.test(name),
    );
    for (const profile of profileDirs.sort()) {
      const histPath = join(baseDir, profile, 'History');
      try {
        const info = statSync(histPath);
        if (info.isFile() && info.size > 0) {
          found.push({
            browser: profile === 'Default' ? root.browser : `${root.browser} (${profile})`,
            path: histPath,
          });
        }
      } catch {
        // Permission denied (TCC) or missing profile History file: skip cleanly.
      }
    }
  }
  return found;
}

export interface BrowserHarvestOptions {
  home?: string;
  nowMs?: number;
  windowHours?: number;
  tenantMode?: boolean;
  /** Explicit History SQLite locations (overrides macOS auto-discovery; ideal for tests). */
  historyFiles?: BrowserHistoryLocation[];
  maxItems?: number;
}

export interface BrowserHarvestResult {
  items: YoutubeWatchItem[];
  notices: string[];
  browsersScanned: string[];
}

/**
 * Safely reads a single Chromium History SQLite DB by copying it into `os.tmpdir()` first
 * so live browser write locks never cause `SQLITE_BUSY`. Always removes the temp copy in `finally`.
 */
export function readYoutubeVisitsFromHistoryCopy(
  sourcePath: string,
  browser: string,
  cutoffUnixMs: number,
  maxItems = 80,
): { items: YoutubeWatchItem[]; notice: string | null } {
  const tempDir = mkdtempSync(join(tmpdir(), 'mb-yt-hist-'));
  const tempDbPath = join(tempDir, 'History');
  let db: DatabaseSync | null = null;

  try {
    copyFileSync(sourcePath, tempDbPath);
    // Copy WAL/SHM companions if present so very recent uncheckpointed visits are visible.
    for (const suffix of ['-wal', '-shm']) {
      const companion = `${sourcePath}${suffix}`;
      if (existsSync(companion)) {
        try {
          copyFileSync(companion, `${tempDbPath}${suffix}`);
        } catch {
          // Companion file is optional; ignore copy races.
        }
      }
    }

    db = new DatabaseSync(tempDbPath, { readOnly: true });
    const cutoffChromiumMs = unixMsToChromiumMs(cutoffUnixMs);
    const items: YoutubeWatchItem[] = [];

    type QueryRow = { url: string; title: string | null; visit_ms: number | bigint };
    let rows: QueryRow[] = [];

    try {
      rows = db.prepare(`
        SELECT u.url AS url, u.title AS title, CAST(v.visit_time / 1000 AS INTEGER) AS visit_ms
        FROM visits v
        INNER JOIN urls u ON u.id = v.url
        WHERE (u.url LIKE '%youtube.com/watch%' OR u.url LIKE '%youtu.be/%')
          AND CAST(v.visit_time / 1000 AS INTEGER) >= ?
        ORDER BY v.visit_time DESC
        LIMIT ?
      `).all(cutoffChromiumMs, Math.max(maxItems * 4, 120)) as QueryRow[];
    } catch {
      // Fallback for History databases where only the `urls` table is populated.
      rows = db.prepare(`
        SELECT url, title, CAST(last_visit_time / 1000 AS INTEGER) AS visit_ms
        FROM urls
        WHERE (url LIKE '%youtube.com/watch%' OR url LIKE '%youtu.be/%')
          AND CAST(last_visit_time / 1000 AS INTEGER) >= ?
        ORDER BY last_visit_time DESC
        LIMIT ?
      `).all(cutoffChromiumMs, Math.max(maxItems * 4, 120)) as QueryRow[];
    }

    for (const row of rows) {
      if (typeof row.url !== 'string') continue;
      const parsed = parseYoutubeUrl(row.url);
      if (!parsed) continue;
      const watchedAt = chromiumMsToIso(Number(row.visit_ms));
      if (!watchedAt) continue;
      items.push({
        videoId: parsed.videoId,
        url: parsed.canonicalUrl,
        title: cleanYoutubeTitle(row.title, parsed.videoId),
        channel: null,
        watchedAt,
        source: 'browser',
        browser,
      });
    }

    return { items, notice: null };
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    const code = err?.code ?? 'READ_FAILED';
    if (code === 'EACCES' || code === 'EPERM') {
      return { items: [], notice: `${browser} history unavailable (macOS privacy permission required).` };
    }
    if (code === 'ENOENT') {
      return { items: [], notice: null };
    }
    return { items: [], notice: `${browser} history skipped (${code}).` };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error on read-only copy.
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp directory.
    }
  }
}

/** Deduplicates watch items by `videoId`, preferring newest `watchedAt` and richer metadata. */
export function deduplicateYoutubeWatches(items: YoutubeWatchItem[]): YoutubeWatchItem[] {
  const byId = new Map<string, YoutubeWatchItem>();
  for (const item of items) {
    const existing = byId.get(item.videoId);
    if (!existing) {
      byId.set(item.videoId, { ...item });
      continue;
    }
    const existingTs = Date.parse(existing.watchedAt) || 0;
    const nextTs = Date.parse(item.watchedAt) || 0;
    const existingGeneric = isGenericYoutubeTitle(existing.title, existing.videoId);
    const nextGeneric = isGenericYoutubeTitle(item.title, item.videoId);

    const bestTitle = !existingGeneric && nextGeneric
      ? existing.title
      : existingGeneric && !nextGeneric
        ? item.title
        : nextTs >= existingTs
          ? item.title
          : existing.title;

    const bestChannel = item.channel?.trim() || existing.channel?.trim() || null;
    const newest = nextTs >= existingTs ? item : existing;

    byId.set(item.videoId, {
      ...newest,
      title: bestTitle,
      channel: bestChannel,
      // Prefer manual attribution if the user explicitly logged it.
      source: existing.source === 'manual' || item.source === 'manual' ? 'manual' : newest.source,
    });
  }
  return [...byId.values()].sort(
    (a, b) => (Date.parse(b.watchedAt) || 0) - (Date.parse(a.watchedAt) || 0) || a.videoId.localeCompare(b.videoId),
  );
}

/** Harvests YouTube watch visits from local macOS Chromium browsers over the last `windowHours`. */
export function harvestBrowserYoutubeHistory(options: BrowserHarvestOptions = {}): BrowserHarvestResult {
  if (options.tenantMode) {
    return {
      items: [],
      notices: ['Browser history harvesting is disabled in tenant mode; using manually logged YouTube URLs only.'],
      browsersScanned: [],
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const windowHours = Math.max(1, Math.min(options.windowHours ?? 24, 168));
  const cutoffUnixMs = nowMs - windowHours * 3_600_000;
  const maxItems = options.maxItems ?? 40;
  const locations = options.historyFiles ?? discoverBrowserHistoryFiles(options.home ?? homedir());

  if (locations.length === 0) {
    return {
      items: [],
      notices: ['No local Chromium browser history found; log YouTube URLs manually or grant disk access.'],
      browsersScanned: [],
    };
  }

  const collected: YoutubeWatchItem[] = [];
  const notices: string[] = [];
  const browsersScanned: string[] = [];

  for (const loc of locations) {
    const result = readYoutubeVisitsFromHistoryCopy(loc.path, loc.browser, cutoffUnixMs, maxItems);
    if (result.notice) {
      notices.push(result.notice);
    } else {
      browsersScanned.push(loc.browser);
    }
    collected.push(...result.items);
  }

  return {
    items: deduplicateYoutubeWatches(collected).slice(0, maxItems),
    notices,
    browsersScanned,
  };
}

export interface YoutubeOembedOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Fetches YouTube oEmbed metadata (title & channel) with strict timeout and graceful offline fallback. */
export async function fetchYoutubeOembed(
  canonicalUrl: string,
  options: YoutubeOembedOptions = {},
): Promise<{ title: string | null; channel: string | null } | null> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return null;
  const timeoutMs = Math.max(250, Math.min(options.timeoutMs ?? 2500, 8000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }
  try {
    const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const response = await fetchFn(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { title?: unknown; author_name?: unknown };
    const title = typeof data?.title === 'string' && data.title.trim() ? data.title.trim().slice(0, 200) : null;
    const channel = typeof data?.author_name === 'string' && data.author_name.trim()
      ? data.author_name.trim().slice(0, 120)
      : null;
    return { title, channel };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Enriches items missing a descriptive title or channel via YouTube oEmbed (best-effort, bounded). */
export async function enrichYoutubeWatches(
  items: YoutubeWatchItem[],
  options: YoutubeOembedOptions & { maxLookups?: number } = {},
): Promise<YoutubeWatchItem[]> {
  const maxLookups = Math.max(0, Math.min(options.maxLookups ?? 8, 20));
  if (maxLookups === 0 || items.length === 0) return items;

  const out = items.map(item => ({ ...item }));
  let lookups = 0;
  for (const item of out) {
    if (lookups >= maxLookups) break;
    const needsMeta = isGenericYoutubeTitle(item.title, item.videoId) || !item.channel;
    if (!needsMeta) continue;
    lookups += 1;
    const meta = await fetchYoutubeOembed(item.url, options);
    if (!meta) continue;
    if (meta.title && isGenericYoutubeTitle(item.title, item.videoId)) {
      item.title = cleanYoutubeTitle(meta.title, item.videoId);
    }
    if (meta.channel && !item.channel) {
      item.channel = meta.channel;
    }
  }
  return out;
}

interface YoutubeLogRow {
  id: string;
  video_id: string;
  url: string;
  title: string;
  channel: string | null;
  watched_at: string;
  created_at: string;
}

/** Persistent SQLite store (`evening_youtube_log`) for manually logged YouTube watches. */
export class YoutubeLogStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS evening_youtube_log (
        id TEXT PRIMARY KEY,
        video_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        channel TEXT,
        watched_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS evening_youtube_log_watched ON evening_youtube_log(watched_at DESC);
      CREATE INDEX IF NOT EXISTS evening_youtube_log_video ON evening_youtube_log(video_id);
    `);
  }

  async addYoutubeWatch(
    input: { url: string; title?: string; channel?: string; watchedAt?: string },
    oembedOptions?: YoutubeOembedOptions & { enrichOembed?: boolean },
  ): Promise<YoutubeWatchItem> {
    const parsed = parseYoutubeUrl(input.url);
    if (!parsed) {
      throw new YoutubeLogError(
        'INVALID_YOUTUBE_URL',
        400,
        'Provide a valid YouTube watch URL (youtube.com/watch?v=... or youtu.be/...). Shorts and homepages are excluded.',
      );
    }

    const nowIso = new Date(this.now()).toISOString();
    const watchedAt = input.watchedAt && Number.isFinite(Date.parse(input.watchedAt))
      ? new Date(Date.parse(input.watchedAt)).toISOString()
      : nowIso;

    let title = input.title?.trim() ? cleanYoutubeTitle(input.title, parsed.videoId) : `YouTube video (${parsed.videoId})`;
    let channel = input.channel?.trim() ? input.channel.trim().slice(0, 120) : null;

    if (oembedOptions?.enrichOembed !== false && (isGenericYoutubeTitle(title, parsed.videoId) || !channel)) {
      const meta = await fetchYoutubeOembed(parsed.canonicalUrl, oembedOptions);
      if (meta?.title && isGenericYoutubeTitle(title, parsed.videoId)) {
        title = cleanYoutubeTitle(meta.title, parsed.videoId);
      }
      if (meta?.channel && !channel) {
        channel = meta.channel;
      }
    }

    const existing = this.db
      .prepare('SELECT id, title, channel FROM evening_youtube_log WHERE video_id = ? ORDER BY watched_at DESC LIMIT 1')
      .get(parsed.videoId) as { id: string; title: string; channel: string | null } | undefined;

    if (existing) {
      const mergedTitle = !isGenericYoutubeTitle(title, parsed.videoId) ? title : existing.title;
      const mergedChannel = channel ?? existing.channel ?? null;
      this.db
        .prepare('UPDATE evening_youtube_log SET url = ?, title = ?, channel = ?, watched_at = ? WHERE id = ?')
        .run(parsed.canonicalUrl, mergedTitle, mergedChannel, watchedAt, existing.id);
      return {
        videoId: parsed.videoId,
        url: parsed.canonicalUrl,
        title: mergedTitle,
        channel: mergedChannel,
        watchedAt,
        source: 'manual',
        browser: null,
      };
    }

    const id = randomUUID();
    this.db
      .prepare('INSERT INTO evening_youtube_log(id, video_id, url, title, channel, watched_at, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(id, parsed.videoId, parsed.canonicalUrl, title, channel, watchedAt, nowIso);

    return {
      videoId: parsed.videoId,
      url: parsed.canonicalUrl,
      title,
      channel,
      watchedAt,
      source: 'manual',
      browser: null,
    };
  }

  listRecent(sinceIso?: string, limit = 30): YoutubeWatchItem[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = (sinceIso
      ? this.db
        .prepare('SELECT * FROM evening_youtube_log WHERE watched_at >= ? ORDER BY watched_at DESC LIMIT ?')
        .all(sinceIso, safeLimit)
      : this.db
        .prepare('SELECT * FROM evening_youtube_log ORDER BY watched_at DESC LIMIT ?')
        .all(safeLimit)
    ) as unknown as YoutubeLogRow[];

    return rows.map(row => ({
      videoId: row.video_id,
      url: row.url,
      title: row.title,
      channel: row.channel ?? null,
      watchedAt: row.watched_at,
      source: 'manual',
      browser: null,
    }));
  }
}

export interface CombinedYoutubeHarvestOptions extends BrowserHarvestOptions, YoutubeOembedOptions {
  enrichOembed?: boolean;
}

/** Combines local browser YouTube watch history (when not in tenant mode) with manual `evening_youtube_log`. */
export async function harvestYoutubeWatches(
  logStore: YoutubeLogStore,
  options: CombinedYoutubeHarvestOptions = {},
): Promise<{ items: YoutubeWatchItem[]; notices: string[]; browsersScanned: string[] }> {
  const nowMs = options.nowMs ?? Date.now();
  const windowHours = Math.max(1, Math.min(options.windowHours ?? 24, 168));
  const sinceIso = new Date(nowMs - windowHours * 3_600_000).toISOString();

  const browserResult = harvestBrowserYoutubeHistory({
    home: options.home,
    nowMs,
    windowHours,
    tenantMode: options.tenantMode,
    historyFiles: options.historyFiles,
    maxItems: options.maxItems,
  });

  const manualItems = logStore.listRecent(sinceIso, options.maxItems ?? 40);
  let merged = deduplicateYoutubeWatches([...manualItems, ...browserResult.items]);

  if (options.enrichOembed !== false && merged.length > 0) {
    merged = await enrichYoutubeWatches(merged, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      maxLookups: 8,
    });
  }

  return {
    items: merged.slice(0, options.maxItems ?? 40),
    notices: browserResult.notices,
    browsersScanned: browserResult.browsersScanned,
  };
}
