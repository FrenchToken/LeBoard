import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyPrivateWords, setPrivateWords, type PrivateWords } from '../shared/private-text';
import { PrivateWordsFile } from '../server/private-words';

/*
 * The code holds no private rule: a Board masks only what the user's local file says. A test that needs the private
 * topic masked imports this file. Importing it (a) installs the test patterns as the current rules and (b) makes every
 * `PrivateWordsFile` of the test add them when its file holds none, as an installed Board's file would.
 * In the private checkout the patterns are the real ones of the untracked file `.local-seed/owner-private-words.json`
 * (this checkout, or the main checkout when this is a worktree), so the tests guard them. Without that file, as in the
 * public tree, the fictional sample below applies; the export rewrites the test words to match it.
 */
const SAMPLE = [String.raw`\b(?:quokka|zephyr)\b`];
function ownerFile(): string | null {
  const here = join(dirname(fileURLToPath(import.meta.url)), '..');
  const candidates = [join(here, '.local-seed/owner-private-words.json')];
  try { candidates.push(join(dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()), '.local-seed/owner-private-words.json')); } catch { /* No git: the sample applies. */ }
  return candidates.find(path => existsSync(path)) ?? null;
}
const OWNER_FILE = ownerFile();
export const ownerPatternsFile = OWNER_FILE;
export const testPatterns: string[] = OWNER_FILE ? JSON.parse(readFileSync(OWNER_FILE, 'utf8')).patterns : SAMPLE;
export const testPrivateWords = (): PrivateWords => ({ ...emptyPrivateWords(), patterns: testPatterns });

const merged = new WeakMap<PrivateWords, PrivateWords>();
const withPatterns = (rules: PrivateWords): PrivateWords => {
  if (rules.patterns?.length) return rules;
  let found = merged.get(rules);
  if (!found) { found = { ...rules, patterns: testPatterns }; merged.set(rules, found); }
  return found;
};
const proto = PrivateWordsFile.prototype as unknown as { current(): PrivateWords; read(): { rules: PrivateWords } };
if (!('testPatched' in proto)) {
  const current = proto.current, read = proto.read;
  proto.current = function (this: PrivateWordsFile) { return withPatterns(current.call(this)); };
  proto.read = function (this: PrivateWordsFile) { const out = read.call(this); return { ...out, rules: withPatterns(out.rules) }; };
  Object.defineProperty(proto, 'testPatched', { value: true });
}
setPrivateWords(testPrivateWords());
