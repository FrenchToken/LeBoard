/*
 * Code colours for a chat, with no dependency and no language server: comments, strings, numbers, keywords, calls and
 * type names, from one pass over the text. It only colours: the text is never changed, and a language it does not know
 * stays plain. Linear, so a block still being written can be coloured again with every word.
 */

export type TokenKind = 'comment' | 'string' | 'number' | 'keyword' | 'function' | 'type' | 'added' | 'removed' | 'heading';
export interface Token { text: string; kind: TokenKind | null }

const words = (text: string) => new Set(text.split(' '));
const JS = words('as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield');
const PYTHON = words('and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield match case');
const SHELL = words('alias break case cd continue do done echo elif else esac eval exec exit export fi for function if in local read return set shift then trap unset until while');
const GO = words('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var');
const RUST = words('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while');
const C = words('auto break case catch char class const continue default delete do double else enum extern false float for if include inline int long namespace new nullptr private protected public return short signed sizeof static struct switch template this throw true try typedef union unsigned using virtual void volatile while');
const SQL = words('add all alter and as asc by create delete desc distinct drop from group having in index inner insert into is join key left limit not null on or order primary references right select set table union unique update values where');
const LITERALS = words('true false null');
const NONE = new Set<string>();

const C_COMMENT = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`;
const HASH_COMMENT = String.raw`(?<![\w$])#[^\n]*`;
const QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?`;
const TEMPLATE = String.raw`\x60(?:[^\x60\\]|\\[\s\S])*\x60?`;
const NUMBER = String.raw`\b0[xXbB][\da-fA-F_]+\b|\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;

interface Grammar { comment: string | null; strings: string; keywords: Set<string>; folded?: boolean }
const make = (comment: string | null, keywords: Set<string>, strings = QUOTED, folded = false): Grammar => ({ comment, strings, keywords, folded });
const grammars: Record<string, Grammar> = {
  js: make(C_COMMENT, JS, `${QUOTED}|${TEMPLATE}`),
  python: make(HASH_COMMENT, PYTHON),
  shell: make(HASH_COMMENT, SHELL),
  go: make(C_COMMENT, GO, `${QUOTED}|${TEMPLATE}`),
  rust: make(C_COMMENT, RUST),
  c: make(C_COMMENT, C),
  json: make(null, LITERALS),
  yaml: make(HASH_COMMENT, LITERALS),
  toml: make(HASH_COMMENT, LITERALS),
  css: make(String.raw`\/\*[\s\S]*?(?:\*\/|$)`, NONE),
  sql: make(String.raw`--[^\n]*`, SQL, QUOTED, true),
};
const ALIASES: Record<string, string> = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', typescript: 'js', py: 'python', python3: 'python', bash: 'shell', sh: 'shell', zsh: 'shell', console: 'shell',
  golang: 'go', rs: 'rust', cpp: 'c', 'c++': 'c', h: 'c', hpp: 'c', java: 'c', cs: 'c', kotlin: 'c', swift: 'c', scss: 'css', jsonc: 'json', yml: 'yaml', postgres: 'sql',
};

function diff(code: string): Token[] {
  return code.split(/(?<=\n)/).map(line => ({
    text: line,
    kind: line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---') ? 'heading' as const : line.startsWith('+') ? 'added' as const : line.startsWith('-') ? 'removed' as const : null,
  }));
}

/** Above this, a block stays plain: nobody reads colours in a file this long, and every word of a reply would pay for it. */
const MAX_CHARS = 60_000;

/** The same text, cut into coloured pieces. Joined back, the pieces are exactly `code`. */
export function highlight(code: string, language: string): Token[] {
  const name = language.toLowerCase();
  if (code.length > MAX_CHARS) return [{ text: code, kind: null }];
  if (name === 'diff' || name === 'patch') return diff(code);
  const grammar = grammars[ALIASES[name] ?? name];
  if (!grammar) return [{ text: code, kind: null }];
  const pattern = new RegExp(`${grammar.comment ? `(${grammar.comment})|` : '()'}(${grammar.strings})|(${NUMBER})|(${WORD})`, 'g');
  const tokens: Token[] = [];
  let plain = '';
  const flush = () => { if (plain) { tokens.push({ text: plain, kind: null }); plain = ''; } };
  const push = (text: string, kind: TokenKind) => { flush(); tokens.push({ text, kind }); };
  let at = 0;
  for (const match of code.matchAll(pattern)) {
    if (!match[0]) continue;
    plain += code.slice(at, match.index);
    at = match.index + match[0].length;
    if (match[1]) push(match[0], 'comment');
    else if (match[2]) push(match[0], 'string');
    else if (match[3]) push(match[0], 'number');
    else {
      const word = match[0];
      const key = grammar.folded ? word.toLowerCase() : word;
      if (grammar.keywords.has(key)) push(word, 'keyword');
      else if (grammar.keywords === NONE || grammar.keywords === LITERALS) plain += word;
      else if (/^\s*\(/.test(code.slice(at, at + 12))) push(word, 'function');
      else if (/^[A-Z][a-z]/.test(word)) push(word, 'type');
      else plain += word;
    }
  }
  plain += code.slice(at);
  flush();
  return tokens;
}

/*
 * A file path as agents write it: `src/app.ts:12`, `./x/y.py`, `package.json`. A name alone needs a known extension, so
 * `row.amount` and `v1.2` stay text. Whether it exists is the server's to say, at the click.
 */
const PATH_SHAPE = /^(?:~?\/|\.{1,2}\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*(?::\d+(?::\d+)?)?$/;
const EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonc|md|mdx|py|go|rs|rb|java|kt|swift|c|h|cpp|hpp|cs|css|scss|html|yml|yaml|toml|sh|zsh|bash|sql|txt|lock|env|csv|svg|proto|tf|vue|svelte)(?::\d+(?::\d+)?)?$/i;
export function isFilePath(text: string): boolean {
  const value = text.trim();
  if (value.length > 400 || !PATH_SHAPE.test(value)) return false;
  return EXTENSION.test(value) || (value.includes('/') && /\.[A-Za-z]\w{0,9}(?::\d+(?::\d+)?)?$/.test(value));
}
