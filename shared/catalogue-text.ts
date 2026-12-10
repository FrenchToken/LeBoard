/*
 * How Artifacts search reads text: lower case, no diacritics ("troisieme" finds
 * "troisième"), split on anything that is not a letter or a digit (so "946"
 * finds atlas_app#946), and a plain trailing `s` dropped ("waits" finds "wait").
 * No other stemming. The server ranks with these tokens and the client marks
 * the same words in a snippet, so what is found is what is highlighted.
 */

const WORD = /[\p{L}\p{N}]+/gu;

export function foldWord(word: string): string {
  const folded = word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  return folded.length > 3 && folded.endsWith('s') && !folded.endsWith('ss') ? folded.slice(0, -1) : folded;
}

export function tokenize(text: string): string[] {
  return [...text.matchAll(WORD)].map(match => foldWord(match[0]));
}

/** The words of a query, each once, in order. */
export const queryTerms = (query: string) => [...new Set(tokenize(query))];

/** A query word also finds what starts with it ("sandbox" finds "sandboxes", and "sandb" finds both while you type). */
export const termMatches = (term: string, word: string) => word === term || (term.length >= 3 && word.startsWith(term));

/*
 * Words a question is made of, in English and in French. Search ranks without
 * them and a snippet does not mark them, unless the query holds nothing else.
 */
const STOP_WORDS = new Set([
  'a', 'about', 'all', 'also', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'each', 'for', 'from',
  'had', 'has', 'have', 'here', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'may', 'me', 'might', 'more', 'most', 'must', 'my', 'no', 'not', 'of', 'on',
  'or', 'our', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'too', 'very', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'why', 'will', 'with', 'would', 'you', 'your',
  'au', 'aux', 'avec', 'ce', 'ces', 'cet', 'cette', 'comment', 'dans', 'de', 'des', 'donc', 'du', 'elle', 'elles', 'en', 'est', 'et', 'il', 'ils', 'je', 'la', 'le',
  'les', 'leur', 'leurs', 'mais', 'me', 'ne', 'nous', 'on', 'ou', 'où', 'par', 'pas', 'plus', 'pour', 'pourquoi', 'quand', 'que', 'quel', 'quelle', 'qui', 'quoi',
  'sa', 'sans', 'se', 'ses', 'son', 'sont', 'sur', 'te', 'tu', 'un', 'une', 'vous', 'y', 'été', 'être', 'très', 'tout', 'tous', 'toute', 'toutes', 'doit', 'faut',
].map(foldWord));

/** The words of a query that tell pages apart: no stop word, no single letter. A query of stop words alone keeps them all. */
export function meaningfulTerms(query: string): string[] {
  const all = queryTerms(query);
  const meaningful = all.filter(term => term.length > 1 && !STOP_WORDS.has(term));
  return meaningful.length ? meaningful : all;
}

/** Cuts a text around the words of a query, to mark them. Pure, so it can be tested. */
export function markedParts(text: string, query: string): { text: string; marked: boolean }[] {
  const terms = meaningfulTerms(query);
  if (!terms.length) return text ? [{ text, marked: false }] : [];
  const parts: { text: string; marked: boolean }[] = [];
  let at = 0;
  for (const match of text.matchAll(WORD)) {
    if (!terms.some(term => termMatches(term, foldWord(match[0])))) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index), marked: false });
    parts.push({ text: match[0], marked: true });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), marked: false });
  return parts;
}
