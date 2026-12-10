import { fold } from './text';

/*
 * #556: the ranking of the palette's search. Pure functions, no React: the palette builds one `SearchDoc` per item when
 * its data changes, and each typed query only walks that list.
 *
 * Tiers, best first: the title starts with the query, a title word starts with it, the title contains it, a title word
 * is one typo away (words of 5 letters or more). The words of the item's other text (keywords, summary) count below
 * every title tier. Accents and case never matter. A small boost (recent, open) never lifts an item over a better tier.
 */

export interface SearchDoc {
  id: string;
  /** The title, folded (no accents, lower case). */
  ft: string;
  /** The words of the folded title. */
  words: string[];
  /** The other text that finds the item, folded. */
  fk: string;
  /** 0 to `MAX_BOOST`: recent and open items. */
  boost: number;
  titleLength: number;
}

export interface ParsedQuery { whole: string; words: string[] }

export const TIER = { prefix: 4000, wordStart: 3000, substring: 2000, fuzzy: 1000, text: 500 } as const;
export const MAX_BOOST = 150;
export const MIN_FUZZY_LENGTH = 5;

const splitWords = (folded: string) => folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function makeDoc(id: string, title: string, keywords = '', boost = 0): SearchDoc {
  const ft = fold(title);
  return { id, ft, words: splitWords(ft), fk: fold(keywords), boost: Math.min(MAX_BOOST, Math.max(0, boost)), titleLength: ft.length };
}

export function parseQuery(query: string): ParsedQuery {
  const whole = fold(query.trim()).replace(/\s+/g, ' ');
  return { whole, words: splitWords(whole) };
}

/** True when `a` and `b` differ by one insertion, deletion, substitution or swap of two neighbours. */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (i === la || i === lb) return true; // one extra letter at the end
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true; // substitution
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}

/** The tier of one query word against a title. 0 when nothing matches. */
function wordTier(word: string, doc: SearchDoc): number {
  if (doc.ft.startsWith(word)) return TIER.prefix;
  for (const title of doc.words) if (title.startsWith(word)) return TIER.wordStart;
  if (doc.ft.includes(word)) return TIER.substring;
  if (word.length >= MIN_FUZZY_LENGTH) {
    for (const title of doc.words) {
      if (title.length < MIN_FUZZY_LENGTH - 1) continue;
      if (withinOneEdit(word, title) || (title.length > word.length && withinOneEdit(word, title.slice(0, word.length)))) return TIER.fuzzy;
    }
  }
  return doc.fk.includes(word) ? TIER.text : 0;
}

/** 0 when the item does not match; otherwise a score where a higher tier always beats a lower one. */
export function scoreDoc(query: ParsedQuery, doc: SearchDoc): number {
  if (!query.words.length) return 0;
  let tier = 0;
  if (doc.ft.startsWith(query.whole)) tier = TIER.prefix;
  else {
    tier = Infinity;
    for (const word of query.words) {
      const one = wordTier(word, doc);
      if (one === 0) return 0;
      if (one < tier) tier = one;
    }
    // A query of several words that all start title words reads as a word-start match of the whole.
    if (tier === TIER.prefix) tier = TIER.wordStart;
  }
  // Inside a tier: a shorter title is closer to what was typed.
  return tier + doc.boost + Math.max(0, 99 - doc.titleLength) / 100;
}

export interface Scored<T> { item: T; doc: SearchDoc; score: number }

/** The matching items, best first. Stable on ties. */
export function search<T>(query: string, items: readonly { item: T; doc: SearchDoc }[]): Scored<T>[] {
  const parsed = parseQuery(query);
  if (!parsed.words.length) return [];
  const out: Scored<T>[] = [];
  for (const entry of items) {
    const score = scoreDoc(parsed, entry.doc);
    if (score > 0) out.push({ item: entry.item, doc: entry.doc, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * The ranges of `text` to highlight: every place where a query word occurs, accents and case ignored.
 * Offsets are in the original text even where folding changed a letter's length.
 */
export function highlightRanges(text: string, query: string): [number, number][] {
  const words = parseQuery(query).words.filter(word => word.length >= 2 || parseQuery(query).words.length === 1);
  if (!words.length || !text) return [];
  let folded = '';
  const origin: number[] = [];
  let index = 0;
  for (const char of text) {
    const piece = fold(char);
    for (let k = 0; k < piece.length; k++) origin.push(index);
    folded += piece;
    index += char.length;
  }
  const ranges: [number, number][] = [];
  for (const word of words) {
    let at = folded.indexOf(word);
    // A fuzzy word has no exact place: nothing is highlighted for it.
    while (at >= 0) {
      const start = origin[at], endFolded = at + word.length;
      const end = endFolded < origin.length ? origin[endFolded] : text.length;
      ranges.push([start, end]);
      at = folded.indexOf(word, at + word.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

/** The passage of `text` that starts a little before the first place the query occurs, so a one-line row shows it. */
export function snippetAround(text: string, query: string, before = 36): string {
  const first = highlightRanges(text, query)[0];
  if (!first || first[0] <= before) return text;
  const cut = text.indexOf(' ', first[0] - before);
  const from = cut >= 0 && cut < first[0] ? cut + 1 : first[0] - before;
  return `… ${text.slice(from)}`;
}
