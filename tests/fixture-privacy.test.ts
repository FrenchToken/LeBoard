import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseTerms, readExceptions, review, scanTree, termHash, termListPath, textHits } from '../scripts/privacy/scan';

/*
 * #435: no personal value of the owner in any tracked file, contents or path (scripts/privacy/scan.ts).
 * With the owner's local term list (MB_PRIVACY_TERMS or .local-seed/privacy-terms.txt), this test scans the whole
 * tracked tree with it. Without the list (CI, a fresh clone), it proves the scanner on a synthetic tree with a
 * synthetic list, then scans the real tree with that list. `npm run privacy:scan` refuses to run without the real list.
 */

const ROOT = resolve(import.meta.dirname, '..');
// Synthetic terms, spelled backwards here so this file never holds them.
const back = (text: string) => [...text].reverse().join('');
const ONE = back('liuqxerv'), TWO = back('kcinnef robmin'), TWO_JOINED = back('kcinnefrobmin');
const wide = (text: string) => [...text].map(char => /[a-z]/.test(char) ? String.fromCodePoint(char.codePointAt(0)! + 0xfee0) : char).join('');
const camel = (text: string) => text.split(' ').map(word => word[0].toUpperCase() + word.slice(1)).join('');
const SYNTHETIC_LIST = `# synthetic\n${ONE}\n${TWO}\n`;

function syntheticRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'privacy-scan-'));
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
  writeFileSync(join(root, 'untracked.txt'), ONE);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q'); git('add', ...Object.keys(files));
  return root;
}

test('#435 scanner: every disguise of a term is found, in contents and in file names; neighbours are not', () => {
  const terms = parseTerms(SYNTHETIC_LIST);
  assert.equal(terms.length, 2);
  const lines = (text: string) => textHits(text, terms).map(hit => hit.line);
  // Found: case, Unicode compatibility forms, accents, invisible characters, camelCase, snake, kebab, dots.
  for (const text of [ONE, ONE.toUpperCase(), wide(ONE), ONE.replace('o', 'ó'), ONE.replace('r', 'r​'), `my${camel(ONE)}Config`,
    `my_${ONE}_config`, `${ONE}-notes`, `a.${ONE}.b`, TWO, camel(TWO), TWO.replace(' ', '_'), TWO.replace(' ', '-'), TWO_JOINED, TWO.replace(' ', '  ')]) {
    assert.deepEqual(lines(text), [1], text);
  }
  // Not found: a longer word, a split single word, two words apart or on two lines, a long id with digits.
  for (const text of [`${ONE}ish`, `${ONE.slice(0, 3)} ${ONE.slice(3)}`, TWO.replace(' ', ' and '), TWO.replace(' ', '\n'), `a1b2c3${ONE}4d5e6f7a8b9`]) {
    assert.deepEqual(lines(text), [], text);
  }
  assert.deepEqual(lines(`x\n\ny ${ONE} ${ONE}\n${camel(TWO)}`), [3, 3, 4], 'each occurrence counts, with its line');

  const root = syntheticRepo({ 'docs/a.md': `ok\nsee ${ONE}\nsee ${ONE}\n`, [`src/${ONE}-view.ts`]: 'export {};\n', 'src/b.ts': `const ${camel(TWO)} = 1;\n`, 'clean.ts': 'export {};\n' });
  try {
    const hits = scanTree(root, terms);
    assert.deepEqual(hits.map(hit => [hit.file, hit.line, hit.where]).sort(), [
      ['docs/a.md', 2, 'content'], ['docs/a.md', 3, 'content'], ['src/b.ts', 1, 'content'], [`src/${ONE}-view.ts`, 0, 'path'],
    ].sort(), 'tracked files only, contents and paths');
    // An exception covers one term in one file, with its exact count: a duplicated line is one more occurrence.
    const one = termHash(terms[0].form);
    assert.deepEqual(review(hits, [{ file: 'docs/a.md', term: one, count: 2, why: 'synthetic' }]).found.length, 2, 'the other files still fail');
    assert.deepEqual(review(hits, [{ file: 'docs/a.md', term: one, count: 1, why: 'synthetic' }]).stale.length, 1, 'a grown count asks for a review');
    assert.deepEqual(review(hits, [{ file: 'clean.ts', term: one, count: 1, why: 'synthetic' }]).stale.length, 1, 'an unused exception asks for a review');
    assert.deepEqual(review(hits, [{ file: 'docs/a.md', term: termHash(terms[1].form), count: 2, why: 'synthetic' }]).found.length, 4, 'an exception is for one term');
    const found = review(hits, []).found;
    assert.ok(found.filter(line => !line.includes('(file name')).every(line => !line.includes(ONE)), 'a report names the file and line, never the term');
    assert.ok(found.includes('docs/a.md:2 (term #2)'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const list = termListPath(ROOT);

test('#435: no tracked file holds a private term, in its contents or its path', () => {
  if (!list) {
    // CI or a fresh clone: the synthetic list proves the whole-tree path runs; the real check is `npm run privacy:scan`.
    const { found, stale } = review(scanTree(ROOT, parseTerms(SYNTHETIC_LIST)), []);
    assert.deepEqual([...found, ...stale], []);
    return;
  }
  const terms = parseTerms(readFileSync(list, 'utf8'));
  assert.ok(terms.length > 0, 'the local term list is empty');
  const { found, stale } = review(scanTree(ROOT, terms), readExceptions(list));
  assert.deepEqual(found, [], `Replace these with synthetic content (Acme, Example, Sample, fictional people and dates):\n${found.join('\n')}`);
  assert.deepEqual(stale, [], `Review these local exceptions (privacy-exceptions.json beside the list):\n${stale.join('\n')}`);
});
