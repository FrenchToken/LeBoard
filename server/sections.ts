import { createHash } from 'node:crypto';
import type { SectionInfo } from '../shared/sections';

/** Leave out each named section whose hash the client already holds (shared/sections.ts). */
export function sectioned<T extends object>(payload: T, keys: readonly (keyof T & string)[], known: string | undefined): Partial<T> & SectionInfo {
  const held = new Map<string, string>();
  for (const pair of (known ?? '').split(',')) {
    const at = pair.indexOf(':');
    if (at > 0) held.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const out = { ...payload } as Partial<T> & SectionInfo, hashes: Record<string, string> = {}, unchanged: string[] = [];
  for (const key of keys) {
    if (!(key in payload)) continue;
    const hash = createHash('sha1').update(JSON.stringify(payload[key]) ?? 'undefined').digest('base64url').slice(0, 16);
    hashes[key] = hash;
    if (held.get(key) === hash) { delete out[key]; unchanged.push(key); }
  }
  return Object.assign(out, { sectionHashes: hashes, unchanged });
}
