/*
 * Polled reads send only what changed (fix 2 of the ten fixes, 31/10). The
 * client names the sections it holds with their hash; the server leaves out
 * each section whose hash is the same and lists it in `unchanged`. A client
 * that kept nothing sends no hashes and gets everything.
 */

export interface SectionInfo { sectionHashes?: Record<string, string>; unchanged?: string[] }

/** The `known` query value: `tickets:hash,sessions:hash`. Empty when the client holds nothing. */
export function knownParam(hashes: Record<string, string> | null): string {
  return hashes ? Object.entries(hashes).map(([key, hash]) => `${key}:${hash}`).join(',') : '';
}

/**
 * The full value: sections the server left out come from `previous`. Returns
 * null when `previous` lacks one of them; the caller then reads everything.
 */
export function mergeSections<T extends object>(previous: T | null, next: Partial<T> & SectionInfo): T | null {
  const { sectionHashes: _hashes, unchanged = [], ...rest } = next;
  const merged = { ...rest } as Record<string, unknown>;
  for (const key of unchanged) {
    if (!previous || !(key in previous)) return null;
    merged[key] = (previous as Record<string, unknown>)[key];
  }
  return merged as T;
}
