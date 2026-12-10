import { createHash } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { setImmediate } from 'node:timers/promises';
import type { Context } from 'hono';

const zip = promisify(gzip);
export const PAYLOAD_MAX_AGE_MS = 1000;
const MAX_ENTRIES = 128, MAX_BYTES = 96 * 1024 * 1024, MAX_VARIANTS = 4;
type Representation = { text: string; etag: string; compressed?: Promise<Uint8Array<ArrayBuffer>> };

/** Serialize and hash each field once. A client's known hashes select already serialized fields. */
class Payload {
  private fields: [string, string][];
  private hashes: Record<string, string> = {};
  private variants = new Map<string, Representation>();
  readonly bytes: number;
  constructor(value: object, private sections: readonly string[]) {
    this.fields = Object.entries(value).flatMap(([key, field]) => {
      const text = JSON.stringify(field);
      if (text === undefined) return [];
      if (sections.includes(key)) this.hashes[key] = createHash('sha1').update(text).digest('base64url').slice(0, 16);
      return [[key, text] as [string, string]];
    });
    this.bytes = this.fields.reduce((n, [, text]) => n + Buffer.byteLength(text), 0);
  }
  representation(known?: string): Representation {
    const held = new Map((known ?? '').split(',').map(pair => { const at = pair.indexOf(':'); return [pair.slice(0, at), pair.slice(at + 1)]; }));
    const unchanged = this.sections.filter(key => this.hashes[key] && held.get(key) === this.hashes[key]);
    // Canonicalize the mask: arbitrary query strings cannot fill the cache with equivalent bodies.
    const key = unchanged.join(',');
    const cached = this.variants.get(key); if (cached) return cached;
    const omitted = new Set(unchanged);
    const fields = this.fields.filter(([name]) => !omitted.has(name)).map(([name, text]) => `${JSON.stringify(name)}:${text}`);
    if (this.sections.length) fields.push(`"sectionHashes":${JSON.stringify(this.hashes)}`, `"unchanged":${JSON.stringify(unchanged)}`);
    const text = `{${fields.join(',')}}`, etag = `W/"${createHash('sha256').update(text).digest('base64url')}"`;
    const result = { text, etag };
    if (this.variants.size >= MAX_VARIANTS) this.variants.delete(this.variants.keys().next().value!);
    this.variants.set(key, result); return result;
  }
}

/** Render reads only. Action-time permission and ownership checks never use this cache. */
export class PayloadCache {
  private entries = new Map<string, { version: string; expires: number; staleUntil: number; settled: boolean; refreshing: boolean; invalidated: boolean; promise: Promise<Payload>; bytes: number }>();
  private inflight = new Set<{ name: string; invalidated: boolean }>();
  private generation = 0;
  constructor(private version: () => string, private now = () => Date.now()) {}
  invalidate() {
    this.generation++;
    for (const item of this.inflight) item.invalidated = true;
    for (const entry of this.entries.values()) entry.invalidated = true;
    this.entries.clear();
  }
  invalidatePrefix(prefix: string) {
    for (const item of this.inflight) if (item.name.startsWith(prefix)) item.invalidated = true;
    for (const [key, entry] of [...this.entries.entries()]) {
      if (key.startsWith(prefix)) { entry.invalidated = true; this.entries.delete(key); }
    }
  }

  private buildEntry(name: string, version: string, read: () => object | Promise<object>, sections: readonly string[], freshUntil: (value: object) => number, maxAgeMs: number, staleWhileRevalidateMs: number, background: boolean) {
    const generation = this.generation;
    const tracker = { name, invalidated: false };
    this.inflight.add(tracker);
    const entry = { version, expires: Infinity, staleUntil: Infinity, settled: false, refreshing: false, invalidated: false, bytes: 0, promise: null as unknown as Promise<Payload> };
    // Let small requests run before a cold build starts. Concurrent reads join this entry first.
    entry.promise = setImmediate().then(read).then(value => {
      this.inflight.delete(tracker);
      const payload = new Payload(value, sections);
      entry.bytes = payload.bytes * (MAX_VARIANTS + 1) * 2;
      const now = this.now();
      entry.expires = Math.min(now + maxAgeMs, freshUntil(value));
      entry.staleUntil = staleWhileRevalidateMs > 0 ? entry.expires + staleWhileRevalidateMs : entry.expires;
      entry.settled = true;
      if (generation !== this.generation || tracker.invalidated || entry.invalidated || this.version() !== version) {
        if (!background && this.entries.get(name) === entry) this.entries.delete(name);
      } else if (background) {
        this.entries.set(name, entry);
      }
      while (this.entries.size > MAX_ENTRIES || [...this.entries.values()].reduce((n, e) => n + e.bytes, 0) > MAX_BYTES) this.entries.delete(this.entries.keys().next().value!);
      return payload;
    }).catch(error => {
      this.inflight.delete(tracker);
      if (!background && this.entries.get(name) === entry) this.entries.delete(name);
      if (background) return undefined as unknown as Payload;
      throw error;
    });
    if (!background) {
      this.entries.set(name, entry);
      while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    }
    return entry;
  }

  private get(name: string, read: () => object | Promise<object>, sections: readonly string[], refresh: boolean, freshUntil:(value:object)=>number, maxAgeMs = PAYLOAD_MAX_AGE_MS, staleWhileRevalidateMs = 0) {
    const version = this.version(), cached = this.entries.get(name), now = this.now();
    if (!refresh && cached?.version === version) {
      if (cached.expires > now) {
        this.entries.delete(name); this.entries.set(name, cached); return cached.promise;
      }
      if (staleWhileRevalidateMs > 0 && cached.settled && cached.staleUntil > now) {
        this.entries.delete(name); this.entries.set(name, cached);
        if (!cached.refreshing) {
          cached.refreshing = true;
          void this.buildEntry(name, version, read, sections, freshUntil, maxAgeMs, staleWhileRevalidateMs, true).promise.finally(() => { cached.refreshing = false; });
        }
        return cached.promise;
      }
    }
    return this.buildEntry(name, version, read, sections, freshUntil, maxAgeMs, staleWhileRevalidateMs, false).promise;
  }

  async respond(c: Context, name: string, read: () => object | Promise<object>, options: { sections?: readonly string[]; refresh?: boolean; freshUntil?:(value:object)=>number; maxAgeMs?: number; staleWhileRevalidateMs?: number } = {}): Promise<Response> {
    const payload = await this.get(name, read, options.sections ?? [], options.refresh ?? false,options.freshUntil??(()=>Infinity), options.maxAgeMs ?? PAYLOAD_MAX_AGE_MS, options.staleWhileRevalidateMs ?? 0);
    const representation = payload.representation(c.req.query('known'));
    c.header('ETag', representation.etag);
    c.header('Vary', 'Accept-Encoding');
    // Keep private text out of persistent browser/proxy caches. Validators also work for explicit API clients.
    c.header('Cache-Control', 'no-store, no-transform');
    const tag = representation.etag.replace(/^W\//, '');
    if ((c.req.header('if-none-match') ?? '').split(',').some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === tag)) return c.body(null, 304);
    c.header('Content-Type', 'application/json; charset=UTF-8');
    const accepted = (c.req.header('accept-encoding') ?? '').split(',').map(value => value.trim().split(';'));
    const gzip = accepted.find(([name]) => name === 'gzip') ?? accepted.find(([name]) => name === '*');
    const quality = gzip?.slice(1).find(value => value.trim().startsWith('q='))?.trim().slice(2);
    if (gzip && (quality === undefined || Number(quality) > 0)) {
      representation.compressed ??= zip(representation.text).then(buffer => new Uint8Array(buffer));
      c.header('Content-Encoding', 'gzip');
      return c.body(await representation.compressed);
    }
    return c.body(representation.text);
  }
}
