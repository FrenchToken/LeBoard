import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseTerms, readExceptions, review, scanPushed, scanTree, termListPath } from './privacy/scan';

/*
 * #435: `npm run privacy:scan`. Scans every tracked file (contents and paths) for the owner's private terms.
 * It refuses to run without the real list: a pass without it would prove nothing. The Board manager runs it before merge.
 * With `--pushed`, it reads the pre-push hook's stdin and scans only what the push sends (scanPushed).
 * It prints file:line and the term's line number in the list, never the term.
 */
const root = resolve(import.meta.dirname, '..');
const path = termListPath(root);
if (!path) {
  console.error('privacy:scan needs the private term list: set MB_PRIVACY_TERMS, or put .local-seed/privacy-terms.txt in this checkout or the main checkout.');
  process.exit(2);
}
const terms = parseTerms(readFileSync(path, 'utf8'));
if (!terms.length) { console.error(`privacy:scan: the term list at ${path} has no term.`); process.exit(2); }
if (process.argv.includes('--pushed')) {
  // The pre-push hook: scan the commits this push sends (their messages and added lines), read from stdin.
  const found = scanPushed(root, terms, readExceptions(path), readFileSync(0, 'utf8'));
  for (const line of found) console.log(`private term: ${line}`);
  console.log(`privacy:scan (push): ${terms.length} terms, ${found.length} hit(s).`);
  process.exit(found.length ? 1 : 0);
}
const { found, stale } = review(scanTree(root, terms), readExceptions(path));
for (const line of found) console.log(`private term: ${line}`);
for (const line of stale) console.log(`exception to review: ${line}`);
console.log(`privacy:scan: ${terms.length} terms, ${found.length} hit(s), ${stale.length} exception(s) to review.`);
process.exit(found.length || stale.length ? 1 : 0);
