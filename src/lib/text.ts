export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Every query word must appear somewhere in the fields. */
export function matches(query: string, ...fields: (string | number | null | undefined)[]): boolean {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = fold(fields.filter(field => field !== null && field !== undefined).join(' '));
  return words.every(word => haystack.includes(word.replace(/^#/, '')));
}

/** Rank for palette results: 3 = starts with, 2 = word start, 1 = contains, 0 = no match. */
export function rank(query: string, value: string): number {
  const q = fold(query.trim());
  if (!q) return 1;
  const v = fold(value);
  if (v.startsWith(q)) return 3;
  if (v.includes(` ${q}`) || v.includes(`/${q}`) || v.includes(`#${q}`)) return 2;
  return v.includes(q) ? 1 : 0;
}

/** 1 when every word of the query is in the value, in any order: "sandbox third" finds "Why the third sandbox waits". */
export function rankWords(query: string, value: string): number {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  const v = fold(value);
  return words.length > 1 && words.every(word => v.includes(word)) ? 1 : 0;
}

export function hue(value: string): number {
  let hash = 7;
  for (const char of value) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % 360;
}

const STOP_WORDS = new Set([
  'avec', 'dans', 'pour', 'plus', 'sans', 'sous', 'vers', 'chez', 'entre', 'depuis', 'cette', 'notre', 'votre', 'leur', 'leurs',
  'faire', 'mettre', 'demo', 'main', 'master', 'feature', 'with', 'from', 'that', 'this', 'into', 'about', 'make', 'when',
  'session', 'sessions', 'ticket', 'tickets', 'codex', 'claude',
]);

export function keywords(value: string): Set<string> {
  return new Set(fold(value).split(/[^a-z0-9]+/).filter(word => word.length >= 4 && !STOP_WORDS.has(word)));
}

export function initials(login: string): string {
  const parts = login.replace(/^@/, '').split(/[-_.\s]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : login.slice(0, 2);
  return letters.toUpperCase();
}
