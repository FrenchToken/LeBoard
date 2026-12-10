/**
 * `words`, `phrases` and `allow` are literal text. `patterns` are regular expression sources (flags `iu`) for the shapes a
 * literal cannot say, such as a family of web addresses. All of them come from the user's local file; the code holds none.
 * No personal default belongs here: a new Board has no rule and masks nothing.
 */
export interface PrivateWords { words: string[]; phrases: string[]; allow: string[]; patterns?: string[] }
export const emptyPrivateWords = (): PrivateWords => ({ words: [], phrases: [], allow: [], patterns: [] });
/** Compiles pattern sources. A source that is not a valid expression is skipped (the settings route refuses it on write). */
export function compilePatterns(sources: readonly string[] | undefined): RegExp[] {
  const out: RegExp[] = [];
  for (const source of sources ?? []) { try { out.push(new RegExp(source, 'iug')); } catch { /* Skipped. */ } }
  return out;
}
const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase('en');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRule = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(normalize(word))}(?![\\p{L}\\p{N}])`, 'gu');

/*
 * Private text is matched twice: as written, and as a browser or a Markdown renderer would show it
 * (« a.**b** », « a&#46;b », « a%2Eb » all show « a.b »). The second form is only for matching; the display never changes.
 * Every step is linear in the text: each scan is anchored on a literal and bounded.
 */
// Default-ignorable code points render as nothing: soft hyphen, zero-width characters, variation selectors.
const HIDDEN = /\p{Default_Ignorable_Code_Point}/gu;
const ENTITY = /&#x0*([0-9a-f]{1,6});?|&#0*([0-9]{1,7});?|&(period|sol|colon|commat|lowbar|ast);/giu;
const NAMED: Record<string, string> = { period: '.', sol: '/', colon: ':', commat: '@', lowbar: '_', ast: '*' };
const fromCode = (code: number) => code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
// Percent-encoding of any character: « le%76er » is « lever » in a browser's address.
const PERCENT = /(?:%[0-9a-f]{2})+/giu;
function decodePercent(run: string): string {
  try { return decodeURIComponent(run); } catch { return run.replace(/%([0-7][0-9a-f])/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))); }
}
// A line break inside a dotted name: « a.\nb.c », « a.b.\nc », « a\n.b.c ». A sentence that ends with a dot stays apart.
const BREAK_AT_DOT = /\.[ \t]{0,16}\r?\n\s{0,16}|\r?\n\s{0,16}\./gu;
function joinBrokenNames(text: string): string {
  return text.replace(BREAK_AT_DOT, (found: string, at: number) => {
    const left = text.slice(Math.max(0, at - 128), at).split(/\s/u).pop() ?? '';
    const right = text.slice(at + found.length, at + found.length + 128).split(/\s/u)[0];
    return left.includes('.') || right.includes('.') ? '.' : found;
  });
}
function asRendered(text: string): string {
  return normalize(joinBrokenNames(text
    .replace(ENTITY, (_, hex: string | undefined, dec: string | undefined, name: string | undefined) => name ? NAMED[name.toLowerCase()] : fromCode(hex ? parseInt(hex, 16) : Number(dec)))
    .replace(PERCENT, decodePercent)
    .replace(HIDDEN, '') // After decoding: « jo%C2%ADin » is « join ».
    .replace(/[\u3002\uff61\ufe12]/gu, '.') // Ideographic full stops: a browser reads them as dots in a host.
    .replace(/\\(?=[!-/:-@[-`{-~])/gu, '') // Markdown escapes: « a\.b » shows « a.b ».
    .replace(/\\/gu, '/') // A browser reads any other backslash in an address as « / ».
    .replace(/<\/?[a-z][a-z0-9]{0,16}(?:\s[^<>]{0,512})?>/giu, '') // Inline tags; an autolink <https://…> is not a tag and stays.
    .replace(/[*_~`]+/gu, ''))); // Markdown emphasis inside a word: « a.**b** » shows « a.b ».
}
// Only these characters can make the rendered form differ from the written one.
const MAY_RENDER_OTHERWISE = /[&%\\*_~`<\n\r\u3002\uff61\ufe12]|\p{Default_Ignorable_Code_Point}/u;

/*
 * One exemption: a pattern match that is clearly a source or data file name, or a method call in code.
 * Examples: « server/name.ts », « scripts/name.test.ts », « name.json », « name.queue.run() ».
 * Everything else stays masked. Privacy wins whenever the text could be a web address.
 */
const FILE_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonl', 'css', 'scss', 'html',
  'toml', 'yaml', 'yml', 'sql', 'txt', 'lock', 'log', 'csv', 'snap', 'mdx', 'md', 'sh', 'py', 'rs', 'map']);
// These extensions are also top-level domains (.md Moldova, .sh Saint Helena, .py Paraguay, .rs Serbia; .map by caution).
const ALSO_A_DOMAIN = new Set(['md', 'sh', 'py', 'rs', 'map']);
// A method call never ends in a domain that people use for sites.
const COMMON_DOMAINS = new Set(['com', 'net', 'org', 'io', 'co', 'ai', 'app', 'dev', 'info', 'biz', 'xyz', 'tech', 'site', 'online']);
const IDENTIFIER = /^[a-z_$][a-z0-9_$]*$/u;
// The characters of « \s », compared by code: a regular expression per character would be slower.
const SPACES = new Set([9, 10, 11, 12, 13, 32, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff, ...Array.from({ length: 11 }, (_, n) => 0x2000 + n)]);
const isSpace = (code: number) => SPACES.has(code);
const NAME = /[\p{L}\p{N}_$.-]{1,512}/uy;
// Glued before the name in the same word: « // » (a scheme or a scheme-relative address), « www. », a user « @ ».
const HOST_BEFORE = /\/\/|www\.|@/u;
// The name is a link target: « ](x », « ]( x "title" », « href = "x" », or a reference definition line « [1]: x ».
const LINK_TARGET = /(?:\]\(\s*<?|\b(?:href|src)\s*=\s*["']?|(?:^|\n)[ \t]{0,3}\[[^\]\n]{1,100}\]:[ \t]*<?)[^\s"'()<>]*$/u;

function isFileOrCode(text: string, start: number, patterns: RegExp[]): boolean {
  NAME.lastIndex = start;
  const full = NAME.exec(text)?.[0];
  if (!full || full.length === 512) return false;
  const name = full.replace(/\.+$/u, ''), trailingDot = name.length < full.length;
  const labels = name.split('.');
  const last = labels[labels.length - 1];
  if (labels.length < 2 || labels.some(label => !label)) return false;
  // A later label that starts a private match itself is a host part (« x.example.<private label>() »).
  if (labels.slice(1).some(label => patterns.some(rule => { rule.lastIndex = 0; return rule.test(`${label}.example`); }))) return false;
  // The same word, bounded: a scheme further back than 256 characters starts a path, not this host.
  let wordStart = start;
  while (wordStart > 0 && start - wordStart < 256 && !isSpace(text.charCodeAt(wordStart - 1))) wordStart--;
  const before = text.slice(wordStart, start);
  if (HOST_BEFORE.test(before) || before.endsWith('.')) return false;
  const near = text.slice(Math.max(0, start - 160), start);
  if ((near.includes('](') || near.includes('=') || near.includes(']:')) && LINK_TARGET.test(near)) return false;
  // Right after the name: a path, a query, a fragment, an encoded or escaped character, an address.
  const after = text.slice(start + name.length, start + name.length + 2);
  if (/^[/?#%&\\@]/u.test(after)) return false;
  if (FILE_EXTENSIONS.has(last)) {
    if (!ALSO_A_DOMAIN.has(last)) return true; // « name.ts:42 » is a file and a line; « name.ts. » ends a sentence.
    // An extension that is also a domain: only a bare « name.md », with no second label, no port and no final dot, is a file.
    return labels.length === 2 && !trailingDot && !/^:\d/u.test(after);
  }
  return after.startsWith('(') && labels.every(label => IDENTIFIER.test(label)) && last.length > 2 && !COMMON_DOMAINS.has(last);
}

function patternMatch(text: string, patterns: RegExp[]): boolean {
  for (const rule of patterns) {
    rule.lastIndex = 0;
    for (let found = rule.exec(text); found; found = rule.exec(text)) {
      if (!found[0].includes('.') || !isFileOrCode(text, found.index, patterns)) return true;
      // An exempt name may hide another match in the same word (« a.ts,b.example.com »): look again from the next character.
      rule.lastIndex = found.index + 1;
    }
  }
  return false;
}

export function privateTextMatcher(rules: PrivateWords): (raw: string | null | undefined) => boolean {
  const patterns = compilePatterns(rules.patterns);
  const words = rules.words.map(wordRule);
  const phrases = rules.phrases.map(normalize).filter(Boolean);
  // Exceptions remove only their own literal span. A second private name still masks the row.
  const allow = rules.allow.map(wordRule);
  const matches = (view: string) => {
    let text = view;
    for (const rule of allow) text = text.replace(rule, ' ');
    return patternMatch(text, patterns) || words.some(rule => { rule.lastIndex = 0; return rule.test(text); }) || phrases.some(phrase => text.includes(phrase));
  };
  return raw => {
    if (!raw) return false;
    const written = normalize(raw);
    if (matches(written)) return true;
    if (!MAY_RENDER_OTHERWISE.test(written)) return false;
    const rendered = asRendered(written);
    return rendered !== written && matches(rendered);
  };
}

let matcher = privateTextMatcher(emptyPrivateWords());
let load: (() => PrivateWords) | null = null;
let lastRules: PrivateWords | null = null;
let revision = 0;
/** The browser installs one snapshot; the server supplies its local file reader. */
export function setPrivateWords(rules: PrivateWords) { lastRules = rules; matcher = privateTextMatcher(rules); revision++; }
export function setPrivateWordsReader(reader: () => PrivateWords) { load = reader; }
export function isCareerText(raw: string | null | undefined): boolean {
  const rules = load?.();
  if (rules && rules !== lastRules) setPrivateWords(rules);
  return matcher(raw);
}
export function privateWordsRevision(): number { isCareerText(null); return revision; }

/** Every string inside a value (object keys and non-strings are skipped): a row's fields, however nested. */
export function fieldStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || value === null || value === undefined) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) fieldStrings(item, out, depth + 1);
  else if (typeof value === 'object') for (const item of Object.values(value)) fieldStrings(item, out, depth + 1);
  return out;
}
/**
 * The row gate of Today, the Inbox and « Nouveau » (#443): a row is private when ANY string of its fields names the
 * private topic. The client adds its placeholder words (src/lib/todayPage.ts privateRow).
 */
export const privateFields = (fields: unknown[]): boolean => fieldStrings(fields).some(value => isCareerText(value));
