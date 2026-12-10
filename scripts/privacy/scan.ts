import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/*
 * #435: no personal value of the owner in any tracked file, in its contents or its path.
 * The term list is private and never in git: a text file, one term per line (`#` starts a comment). It is found at
 * $MB_PRIVACY_TERMS, then `.local-seed/privacy-terms.txt` in this checkout, then in the main checkout (a worktree
 * shares it). Its exceptions sit beside it (exceptionsPath). Reports name the file, the line and the term's line
 * number in the list, never the term.
 *
 * Matching ignores case, accents, Unicode compatibility forms (full-width letters, ligatures) and invisible characters.
 * Text and terms are cut into words the same way: at any character that is not a letter or a digit, at a
 * lower-to-upper case change (camelCase), and between letters and digits. A long run with digits (a hash, an id)
 * stays one word. Inside one identifier (no space between its words: « acme_corp », « acme-corp », « AcmeCorp »),
 * a term matches when the joined letters are equal, so « Acme Corp » and « acmecorp » match all three. Across a
 * space, a term matches only the same words in the same order (« acme corp »). It never matches inside a longer word.
 */

export interface Term { index: number; form: string; parts: string[]; hash: string }
export interface Hit { file: string; line: number; term: number; hash: string; where: 'path' | 'content' }
/** One exception: one term (by hash) in one file, with its exact number of occurrences, and why it is allowed. */
export interface Exception { file: string; term: string; count: number; why: string }

const MAX_WINDOW = 6;
/** Two words still form one name when at most this many separator characters stand between them, on one line. */
const MAX_GAP = 3;
const HIDDEN = /\p{Default_Ignorable_Code_Point}/gu;
const fold = (text: string) => text.normalize('NFKC').replace(HIDDEN, '').normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFKC');
const PIECE = /\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lu}+|\p{N}+|\p{L}+/gu;

interface Word { text: string; start: number; end: number; line: number }
/** The words of a text, with their offsets in the folded text and their line (1-based). */
export function words(raw: string, text = fold(raw)): Word[] {
  const out: Word[] = [];
  let line = 1, lastNewline = 0;
  for (const run of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    for (let at = text.indexOf('\n', lastNewline); at !== -1 && at < run.index!; at = text.indexOf('\n', at + 1)) { line++; lastNewline = at + 1; }
    const opaque = run[0].length >= 20 && /\p{N}/u.test(run[0]) && /\p{L}/u.test(run[0]);
    for (const piece of run[0].matchAll(PIECE)) {
      const start = run.index! + piece.index!;
      if (opaque) { out.push({ text: run[0].toLocaleLowerCase('en'), start: run.index!, end: run.index! + run[0].length, line }); break; }
      out.push({ text: piece[0].toLocaleLowerCase('en'), start, end: start + piece[0].length, line });
    }
  }
  return out;
}
export const termParts = (term: string) => words(term).map(word => word.text);
export const termHash = (form: string) => createHash('sha256').update(form).digest('hex').slice(0, 16);

export function parseTerms(text: string): Term[] {
  const seen = new Set<string>(), terms: Term[] = [];
  text.split('\n').forEach((line, at) => {
    const value = line.replace(/#.*$/, '').trim(), parts = value ? termParts(value) : [], form = parts.join('');
    if (form.length < 3 || seen.has(form)) return;
    seen.add(form); terms.push({ index: at + 1, form, parts, hash: termHash(form) });
  });
  return terms;
}

/** Every hit of a term in a text: each start word counts once per term. */
export function textHits(raw: string, terms: Term[]): { line: number; term: Term }[] {
  const byForm = new Map(terms.map(term => [term.form, term])), folded = fold(raw), list = words(raw, folded), hits: { line: number; term: Term }[] = [];
  const longest = Math.max(0, ...terms.map(term => term.form.length));
  for (let i = 0; i < list.length; i++) {
    let joined = '', spaced = false;
    for (let k = i; k < list.length && k - i < MAX_WINDOW; k++) {
      if (k > i) {
        const gap = folded.slice(list[k - 1].end, list[k].start);
        if (list[k].line !== list[k - 1].line || gap.length > MAX_GAP) break;
        if (/\s/u.test(gap)) spaced = true;
      }
      joined += list[k].text;
      if (joined.length > longest) break;
      const term = byForm.get(joined);
      // Across a space, only the term's own words in order: « acme corp » is not the one-word term « acmecorp ».
      if (term && (!spaced || (term.parts.length === k - i + 1 && term.parts.every((part, n) => part === list[i + n].text)))) hits.push({ line: list[i].line, term });
    }
  }
  return hits;
}

const git = (root: string, args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

/** Every tracked file of the checkout at `root`: its path, and its contents unless it is binary. */
export function scanTree(root: string, terms: Term[]): Hit[] {
  const hits: Hit[] = [];
  for (const file of git(root, ['ls-files', '-z']).split('\0').filter(Boolean)) {
    for (const hit of textHits(file, terms)) hits.push({ file, line: 0, term: hit.term.index, hash: hit.term.hash, where: 'path' });
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue;
    for (const hit of textHits(bytes.toString('utf8'), terms)) hits.push({ file, line: hit.line, term: hit.term.index, hash: hit.term.hash, where: 'content' });
  }
  return hits;
}

const ZERO = /^0+$/;
/**
 * #435: what a push sends, not the working tree. `updates` is the pre-push hook's stdin: one
 * `<local ref> <local sha> <remote ref> <remote sha>` line per ref. For each, the new commits are the range from the
 * remote sha, or, for a new branch, the commits on no remote ref. Each commit's message and added lines (and the
 * names of the files it adds or renames) are scanned. A hit covered by an exception for that file and term is allowed.
 * Each finding is `<short sha> <file>:<line> (term #n)`, `<short sha> message (term #n)` or
 * `<short sha> a file name (term #n)`: never the term, nor a path that holds it.
 */
export function scanPushed(root: string, terms: Term[], exceptions: Exception[], updates: string): string[] {
  const allowed = new Set(exceptions.map(entry => `${entry.file}\0${entry.term}`));
  const commits = new Set<string>();
  for (const line of updates.split('\n')) {
    const [, local, , remote] = line.trim().split(/\s+/);
    if (!local || ZERO.test(local)) continue; // a deleted ref sends nothing
    const range = remote && !ZERO.test(remote) ? [`${remote}..${local}`] : [local, '--not', '--remotes'];
    for (const sha of git(root, ['rev-list', '--reverse', ...range]).split('\n').filter(Boolean)) commits.add(sha);
  }
  const found: string[] = [];
  for (const sha of commits) {
    const short = sha.slice(0, 8);
    for (const hit of textHits(git(root, ['log', '-1', '--format=%B', sha]), terms)) found.push(`${short} message (term #${hit.term.index})`);
    const patch = git(root, ['show', '--format=', '--patch', '--unified=0', '--no-color', '--no-ext-diff', '--diff-merges=first-parent', '--src-prefix=a/', '--dst-prefix=b/', sha]);
    let file = '', at = 0;
    for (const row of patch.split('\n')) {
      if (row.startsWith('+++ ')) {
        file = row === '+++ /dev/null' ? '' : row.slice(6);
        for (const hit of textHits(file, terms)) if (!allowed.has(`${file}\0${hit.term.hash}`)) found.push(`${short} a file name (term #${hit.term.index})`);
        continue;
      }
      const hunk = /^@@ -\S+ \+(\d+)/.exec(row);
      if (hunk) { at = Number(hunk[1]); continue; }
      if (row.startsWith('+') && file) {
        for (const hit of textHits(row.slice(1), terms)) if (!allowed.has(`${file}\0${hit.term.hash}`)) found.push(`${short} ${file}:${at} (term #${hit.term.index})`);
        at++;
      }
    }
  }
  return found;
}

/** The hits no exception covers, and the exceptions whose count no longer matches (stale or grown). */
export function review(hits: Hit[], exceptions: Exception[]): { found: string[]; stale: string[] } {
  const counts = new Map<string, number>();
  for (const hit of hits) counts.set(`${hit.file}\0${hit.hash}`, (counts.get(`${hit.file}\0${hit.hash}`) ?? 0) + 1);
  const allowed = new Map(exceptions.map(entry => [`${entry.file}\0${entry.term}`, entry]));
  const found = hits.filter(hit => !allowed.has(`${hit.file}\0${hit.hash}`))
    .map(hit => hit.where === 'path' ? `${hit.file} (file name, term #${hit.term})` : `${hit.file}:${hit.line} (term #${hit.term})`);
  const stale = exceptions.filter(entry => counts.get(`${entry.file}\0${entry.term}`) !== entry.count)
    .map(entry => `${entry.file} term ${entry.term}: ${counts.get(`${entry.file}\0${entry.term}`) ?? 0} occurrence(s), the exception allows exactly ${entry.count}`);
  return { found, stale };
}

/**
 * The exceptions live beside the term list, never in git: `privacy-exceptions.json` in the list's folder. In git, a
 * file name with an occurrence count would let a reader guess the term by counting.
 */
export const exceptionsPath = (termList: string) => join(dirname(termList), 'privacy-exceptions.json');
export function readExceptions(termList: string): Exception[] {
  const path = exceptionsPath(termList);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Exception[] : [];
}

/** The private term list: $MB_PRIVACY_TERMS, then this checkout's `.local-seed/`, then the main checkout's. */
export function termListPath(root: string): string | null {
  if (process.env.MB_PRIVACY_TERMS) return existsSync(process.env.MB_PRIVACY_TERMS) ? process.env.MB_PRIVACY_TERMS : null;
  const local = join(root, '.local-seed/privacy-terms.txt');
  if (existsSync(local)) return local;
  try {
    const main = join(dirname(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()), '.local-seed/privacy-terms.txt');
    return existsSync(main) ? main : null;
  } catch { return null; }
}
