import { foldWord, meaningfulTerms, termMatches, tokenize } from '../shared/catalogue-text';

/*
 * Full text search across both stores, bodies included. `node:sqlite` here has no
 * FTS5, so this is a small in-process BM25: each field keeps its own length
 * normalisation and weight. Nothing here calls a model or leaves the machine.
 */

const BODY_CAP = 200_000;
const SCRIPT_CAP = 2_000_000;
const SNIPPET_BEFORE = 70;
const SNIPPET_AFTER = 130;
const MAX_RESULTS = 12;
/** A result that matches fewer of the query's words than this share, or scores under this share of the first result, is noise. */
const MIN_WORDS = 0.5;
const MIN_SCORE = 0.3;
const K1 = 1.2;
const B = 0.75;
const PREFIX_WEIGHT = 0.5;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←', middot: '·', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', laquo: '«', raquo: '»', times: '×' };

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const value = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ' ';
  });
}

const stripTags = (text: string) => text.replace(/<[^>]*>/g, ' ');

/** A script's human strings: quoted, with a space, at least 12 characters. Many pages keep their text there. */
function scriptStrings(script: string): string[] {
  const found: string[] = [];
  for (const match of script.slice(0, SCRIPT_CAP).matchAll(/"((?:[^"\\\n]|\\.){12,})"|'((?:[^'\\\n]|\\.){12,})'|`((?:[^`\\]|\\.){12,})`/g)) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (!/\s/.test(raw)) continue;
    const text = raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))).replace(/\\n|\\t/g, ' ').replace(/\\(.)/g, '$1');
    found.push(decode(stripTags(text)));
  }
  return found;
}

/** What a person reads on a page, from its HTML, without its styles and embedded files. */
export function pageBodyText(html: string): string {
  const scripts: string[] = [];
  const page = html
    .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_, body: string) => { scripts.push(body); return ' '; });
  const text = decode(stripTags(page));
  return `${text} ${scripts.flatMap(scriptStrings).join(' ')}`.replace(/\s+/g, ' ').trim().slice(0, BODY_CAP);
}

export const pageHasVideo = (html: string) => /<video\b/i.test(html);

/** The fields of one entry, with their weights in `WEIGHTS`. */
export interface SearchFields { line: string; title: string; ticket: string; author: string; summary: string; questions: string; body: string }
const WEIGHTS: Record<keyof SearchFields, number> = { line: 4, title: 4, ticket: 3, author: 3, summary: 2, questions: 2, body: 1 };
const FIELDS = Object.keys(WEIGHTS) as (keyof SearchFields)[];

interface Counted { terms: Map<string, number>; length: number }

function count(text: string): Counted {
  const terms = new Map<string, number>();
  const words = tokenize(text);
  for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
  return { terms, length: words.length };
}

export interface RankInput {
  key: string;
  fields: SearchFields;
  /** The key of the page that replaces this one: a hit here counts for that page too. */
  replacedBy?: string | null;
}

/**
 * Keeps the counts of a text from one search to the next: a body is long, and
 * most searches read the same texts as the last one.
 */
export class TextCounts {
  private cache = new Map<string, Counted>();
  readonly vocabulary = new Set<string>();
  of(text: string): Counted {
    const held = this.cache.get(text);
    if (held) return held;
    const counted = count(text);
    if (this.cache.size >= 20_000) this.cache.clear();
    this.cache.set(text, counted);
    for (const term of counted.terms.keys()) this.vocabulary.add(term);
    return counted;
  }
}

/** The passage around the first rare word of the query. A body is cut there; a short text comes whole. */
function snippetOf(fields: SearchFields, wanted: string[]): string {
  for (const text of [fields.body, fields.questions, fields.summary]) {
    if (!text) continue;
    for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
      const word = foldWord(match[0]);
      if (!wanted.some(term => termMatches(term, word))) continue;
      const start = Math.max(0, match.index - SNIPPET_BEFORE), end = Math.min(text.length, match.index + match[0].length + SNIPPET_AFTER);
      const from = start === 0 ? 0 : text.indexOf(' ', start) + 1 || start;
      const to = end === text.length ? end : text.lastIndexOf(' ', end) > match.index ? text.lastIndexOf(' ', end) : end;
      return `${from > 0 ? '… ' : ''}${text.slice(from, to).trim()}${to < text.length ? ' …' : ''}`;
    }
  }
  return fields.summary.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER);
}

/**
 * BM25 over weighted fields, on the words that tell pages apart. A query word also
 * finds what starts with it, at half weight. The order: how many distinct query
 * words a result holds, then its score. A hit on a replaced page counts for its
 * replacement, so a French note leads to the English page that replaced it.
 */
export function rankEntries(query: string, docs: RankInput[], counts = new TextCounts(), limit = MAX_RESULTS): { key: string; score: number; snippet: string }[] {
  const terms = meaningfulTerms(query);
  if (!terms.length || !docs.length) return [];
  const counted = docs.map(doc => ({ doc, fields: FIELDS.map(field => counts.of(doc.fields[field])) }));
  const average = FIELDS.map((_, index) => counted.reduce((sum, item) => sum + item.fields[index].length, 0) / counted.length || 1);
  const vocabulary = [...counts.vocabulary];
  const expansions = new Map(terms.map(term => [term, term.length >= 3 ? vocabulary.filter(word => word !== term && word.startsWith(term)).slice(0, 200) : []]));
  const hasTerm = (item: typeof counted[number], term: string) => item.fields.some(field => field.terms.has(term) || expansions.get(term)!.some(word => field.terms.has(word)));
  const idf = new Map(terms.map(term => {
    const df = counted.filter(item => hasTerm(item, term)).length;
    return [term, df ? Math.log(1 + (counted.length - df + 0.5) / (df + 0.5)) : 0];
  }));
  // The words that tell pages apart choose the snippet.
  const best = Math.max(...idf.values());
  const rare = terms.filter(term => idf.get(term)! >= best * 0.5);
  const hits = new Map<string, { item: typeof counted[number]; score: number; matched: Set<string> }>();
  for (const item of counted) {
    let score = 0;
    const matched = new Set<string>();
    for (const term of terms) {
      let weighted = 0;
      FIELDS.forEach((field, index) => {
        const { terms: words, length } = item.fields[index];
        const frequency = (words.get(term) ?? 0) + PREFIX_WEIGHT * expansions.get(term)!.reduce((sum, word) => sum + (words.get(word) ?? 0), 0);
        if (frequency) weighted += WEIGHTS[field] * frequency / (1 - B + B * (length / average[index]));
      });
      if (weighted) { score += idf.get(term)! * weighted / (K1 + weighted); matched.add(term); }
    }
    if (score > 0) hits.set(item.doc.key, { item, score, matched });
  }
  // The replacement holds what the replaced page said: it ranks as if it held both texts.
  const byKey = new Map(counted.map(item => [item.doc.key, item]));
  for (const [key, hit] of [...hits]) {
    const target = hit.item.doc.replacedBy ? byKey.get(hit.item.doc.replacedBy) : undefined;
    if (!target || target.doc.key === key) continue;
    const held = hits.get(target.doc.key) ?? { item: target, score: 0, matched: new Set<string>() };
    hits.set(target.doc.key, { item: target, score: held.score + hit.score, matched: new Set([...held.matched, ...hit.matched]) });
  }
  const ranked = [...hits.values()].filter(hit => hit.matched.size >= terms.length * MIN_WORDS)
    .sort((a, b) => b.matched.size - a.matched.size || b.score - a.score || Number(Boolean(a.item.doc.replacedBy)) - Number(Boolean(b.item.doc.replacedBy)));
  const first = ranked[0]?.score ?? 0;
  return ranked.filter(hit => hit.score >= first * MIN_SCORE).slice(0, limit)
    .map(({ item, score }) => ({ key: item.doc.key, score, snippet: snippetOf(item.doc.fields, rare) }));
}
