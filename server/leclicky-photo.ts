// Fast, same-origin real photo resolver via Wikimedia Commons (zero API key, strict CSP safe).

export interface ResolvedPhoto {
  id: string;
  imageUrl: string;
  credit: string;
  title: string;
  width?: number;
  height?: number;
}

interface CachedSearch {
  expiresAt: number;
  photo: ResolvedPhoto | null;
  remoteUrl: string | null;
}

interface CachedBytes {
  expiresAt: number;
  bytes: Uint8Array;
  contentType: string;
}

const SEARCH_TTL_MS = 60 * 60 * 1000;
const BYTES_TTL_MS = 60 * 60 * 1000;
const MAX_SEARCH_CACHE = 160;
const MAX_BYTES_CACHE = 80;
const USER_AGENT = "MasterBoardClicky/1.0 (https://localhost; local-learning-assistant)";

const searchCache = new Map<string, CachedSearch>();
const idToRemote = new Map<string, { url: string; expiresAt: number }>();
const bytesCache = new Map<string, CachedBytes>();

function normQuery(q: string): string {
  return q.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 120);
}

function hashId(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function pruneMap<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const first = map.keys().next().value;
    if (first === undefined) break;
    map.delete(first);
  }
}

function isGoodPhotoCandidate(title: string, mime: string, w?: number, h?: number): boolean {
  if (!mime || !/^image\/(jpeg|png|webp)$/i.test(mime)) return false;
  if (/\.(svg|pdf|tif|tiff|gif)$/i.test(title)) return false;
  if (/(diagram|logo|icon|map|flag|chart|coat of arms|silhouette|symbol|schema|vector)/i.test(title)) {
    return false;
  }
  if (w && h) {
    const ratio = w / h;
    if (ratio < 0.45 || ratio > 2.6) return false;
  }
  return true;
}

async function searchWikimediaOnce(rawQuery: string): Promise<ResolvedPhoto | null> {
  const key = normQuery(rawQuery);
  if (!key) return null;

  const now = Date.now();
  const cached = searchCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.photo;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const url =
      "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6" +
      `&gsrsearch=${encodeURIComponent(key)}&gsrlimit=8&prop=imageinfo&iiprop=url|mime|size&iiurlwidth=480&format=json`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            index?: number;
            imageinfo?: Array<{
              thumburl?: string;
              url?: string;
              mime?: string;
              thumbwidth?: number;
              thumbheight?: number;
              width?: number;
              height?: number;
            }>;
          }
        >;
      };
    };

    const pages = Object.values(json.query?.pages ?? {}).sort(
      (a, b) => (a.index ?? 99) - (b.index ?? 99),
    );

    let chosen: { title: string; remoteUrl: string; w?: number; h?: number } | null = null;
    for (const page of pages) {
      const info = page.imageinfo?.[0];
      const title = page.title ?? "";
      const remoteUrl = info?.thumburl || info?.url || "";
      if (!remoteUrl) continue;
      if (isGoodPhotoCandidate(title, info?.mime ?? "", info?.thumbwidth ?? info?.width, info?.thumbheight ?? info?.height)) {
        chosen = {
          title: title.replace(/^File:/i, "").replace(/\.[^.]+$/, "").replace(/_/g, " "),
          remoteUrl,
          w: info?.thumbwidth ?? info?.width,
          h: info?.thumbheight ?? info?.height,
        };
        break;
      }
    }

    if (!chosen) {
      // Relax filter once (allow any raster image)
      for (const page of pages) {
        const info = page.imageinfo?.[0];
        const remoteUrl = info?.thumburl || info?.url || "";
        if (remoteUrl && /^image\/(jpeg|png|webp)$/i.test(info?.mime ?? "")) {
          chosen = {
            title: (page.title ?? "").replace(/^File:/i, "").replace(/\.[^.]+$/, "").replace(/_/g, " "),
            remoteUrl,
            w: info?.thumbwidth ?? info?.width,
            h: info?.thumbheight ?? info?.height,
          };
          break;
        }
      }
    }

    if (!chosen) {
      searchCache.set(key, { expiresAt: now + 5 * 60 * 1000, photo: null, remoteUrl: null });
      pruneMap(searchCache, MAX_SEARCH_CACHE);
      return null;
    }

    const id = hashId(chosen.remoteUrl);
    idToRemote.set(id, { url: chosen.remoteUrl, expiresAt: now + SEARCH_TTL_MS });
    pruneMap(idToRemote, MAX_SEARCH_CACHE * 2);

    const photo: ResolvedPhoto = {
      id,
      imageUrl: `/api/leclicky/photo/proxy?id=${encodeURIComponent(id)}`,
      credit: "Wikimedia Commons",
      title: chosen.title.slice(0, 80),
      width: chosen.w,
      height: chosen.h,
    };
    // Pre-verify bytes download so we NEVER hand the UI a broken grey placeholder image
    const verified = await fetchProxiedPhoto(id);
    if (!verified) {
      searchCache.set(key, { expiresAt: now + 5 * 60 * 1000, photo: null, remoteUrl: null });
      return null;
    }
    searchCache.set(key, { expiresAt: now + SEARCH_TTL_MS, photo, remoteUrl: chosen.remoteUrl });
    pruneMap(searchCache, MAX_SEARCH_CACHE);
    return photo;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchProxiedPhoto(
  id: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const now = Date.now();
  const cached = bytesCache.get(cleanId);
  if (cached && cached.expiresAt > now) {
    return { bytes: cached.bytes, contentType: cached.contentType };
  }

  const target = idToRemote.get(cleanId);
  if (!target || target.expiresAt <= now) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(target.url, {
      headers: { "User-Agent": USER_AGENT, Accept: "image/*" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "image/jpeg";
    if (!contentType.startsWith("image/")) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) return null;
    bytesCache.set(cleanId, { expiresAt: now + BYTES_TTL_MS, bytes: buf, contentType });
    pruneMap(bytesCache, MAX_BYTES_CACHE);
    return { bytes: buf, contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function searchWikimediaPhoto(rawQuery: string): Promise<ResolvedPhoto | null> {
  const first = await searchWikimediaOnce(rawQuery);
  if (first) return first;
  // Retry once with simplified 2-word core English query (strip punctuation/French filler)
  const words = rawQuery
    .replace(/[^a-zA-Z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^(the|and|for|with|from|une|des|les|dans|sur|pour|par|avec|rgb|map)$/i.test(w));
  if (words.length >= 2) {
    const fallback = words.slice(0, 2).join(" ");
    if (fallback.toLowerCase() !== normQuery(rawQuery)) {
      return searchWikimediaOnce(fallback);
    }
  }
  return null;
}
