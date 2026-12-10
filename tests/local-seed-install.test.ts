import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { copyLocalSeeds, migratePrivateWords } from '../scripts/service-install.mjs';
import { PrivateWordsFile, PrivateWordsSchema } from '../server/private-words';
import { readProfileAliases } from '../server/profile-aliases';
import { emptyPrivateWords, privateTextMatcher } from '../shared/private-text';
import { ownerPatternsFile } from './private-patterns';

const ROOT = resolve(import.meta.dirname, '..');
const put = (root: string, rel: string, text: string) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };

// #435: synthetic files only. The installer copies a missing file, never replaces one, and never copies the scan's list.
test('install copies the out-of-git owner files into the data folder only when missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'local-seed-'));
  try {
    const repo = join(root, 'repo'), data = join(root, 'data');
    put(repo, '.local-seed/private-routines.json', '{"words":["quokka"],"graphShown":[],"graphHidden":[]}');
    put(repo, '.local-seed/seed/project-plans.json', '{"at":"2026-01-05T00:00:00Z","project":{"slug":"zephyr"}}');
    put(repo, '.local-seed/seed/catalogue-tags.json', '{}');
    put(repo, '.local-seed/privacy-terms.txt', 'quokka\n');
    put(repo, '.local-seed/privacy-exceptions.json', '[]');
    put(repo, '.local/news-source-allow.json', '{"allow":[]}');
    put(repo, '.local/board.sqlite', 'development data');
    put(data, 'seed/catalogue-tags.json', '{"kept":true}\n');
    const before = readFileSync(join(data, 'seed/catalogue-tags.json'));
    assert.deepEqual(copyLocalSeeds(repo, data), ['private-routines.json', 'seed/project-plans.json', 'news-source-allow.json']);
    assert.deepEqual(readFileSync(join(data, 'seed/catalogue-tags.json')), before, 'an existing file stays byte-identical');
    assert.equal(readFileSync(join(data, 'private-routines.json'), 'utf8'), readFileSync(join(repo, '.local-seed/private-routines.json'), 'utf8'));
    for (const absent of ['privacy-terms.txt', 'privacy-exceptions.json', 'board.sqlite']) assert.equal(existsSync(join(data, absent)), false, absent);
    assert.deepEqual(copyLocalSeeds(repo, data), [], 'a second install copies nothing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// #435: the tracked pre-push hook scans what the push sends (every new commit's message and added lines), not the
// working tree. It refuses each case and prints only the short sha and file:line or « message ».
test('the pre-push hook refuses a pushed term: added then removed, in a message, or cleaned only in the working tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-'));
  const term = [...'liuqxerv'].reverse().join(''), disguised = `${term[0].toUpperCase()}${term.slice(1)}Config`;
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    const repo = join(root, 'repo'), remote = join(root, 'remote.git');
    git(root, 'init', '-q', '--bare', remote);
    mkdirSync(repo);
    for (const file of ['.githooks/pre-push', 'scripts/privacy-scan.ts', 'scripts/privacy/scan.ts']) cpSync(join(ROOT, file), join(repo, file), { recursive: true });
    put(repo, 'package.json', JSON.stringify({ type: 'module', scripts: { 'privacy:scan': 'node --import tsx scripts/privacy-scan.ts' } }));
    put(repo, '.gitignore', 'node_modules\n.local-seed/\n');
    symlinkSync(join(ROOT, 'node_modules'), join(repo, 'node_modules'));
    put(repo, 'notes.md', 'clean line\n');
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'core.hooksPath', '.githooks'); git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'clean');
    const push = (branch = 'main') => spawnSync('git', ['push', '-q', 'origin', `HEAD:${branch}`], { cwd: repo, encoding: 'utf8', env: { ...process.env, MB_PRIVACY_TERMS: '' } });

    let result = push();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /privacy scan skipped, no private term list/, 'no list: one warning line, the push goes');
    put(repo, '.local-seed/privacy-terms.txt', `# synthetic\n${term}\n`);
    const clean = git(repo, 'rev-parse', 'HEAD');
    const refused = (name: string, expected: RegExp, branch = 'main') => {
      const sent = push(branch);
      assert.notEqual(sent.status, 0, `${name}: the push is refused`);
      assert.match(sent.stderr, expected, name);
      assert.ok(!sent.stderr.toLowerCase().includes(term), `${name}: the output never spells the term`);
      git(repo, 'reset', '-q', '--hard', clean);
    };

    // 1. A commit adds the term, the next one removes it: the tree is clean, the history is not.
    put(repo, 'notes.md', `clean line\nsee ${disguised} here\n`); git(repo, 'commit', '-q', '-am', 'adds');
    const adds = git(repo, 'rev-parse', '--short=8', 'HEAD');
    put(repo, 'notes.md', 'clean line\n'); git(repo, 'commit', '-q', '-am', 'removes');
    refused('added then removed', new RegExp(`private term: ${adds} notes\\.md:2 \\(term #2\\)`));
    // 2. Only the commit message names the term.
    put(repo, 'other.md', 'neutral\n'); git(repo, 'add', 'other.md'); git(repo, 'commit', '-q', '-m', `Notes for ${disguised}`);
    refused('in a message', new RegExp(`private term: ${git(repo, 'rev-parse', '--short=8', 'HEAD')} message \\(term #2\\)`));
    // 3. The term is committed; only the working tree is cleaned. A new branch counts its commits on no remote ref.
    put(repo, 'notes.md', `clean line\nsee ${disguised} here\n`); git(repo, 'commit', '-q', '-am', 'adds again');
    const again = git(repo, 'rev-parse', '--short=8', 'HEAD');
    put(repo, 'notes.md', 'clean line\n');
    refused('cleaned working tree, new branch', new RegExp(`private term: ${again} notes\\.md:2 \\(term #2\\)`), 'topic');
    // A clean commit still goes.
    put(repo, 'other.md', 'neutral again\n'); git(repo, 'add', 'other.md'); git(repo, 'commit', '-q', '-m', 'clean change');
    result = push();
    assert.equal(result.status, 0, result.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The private rule left the code: install adds the owner's patterns to the local private-words file, once, and keeps the rest.
test('install migrates the owner patterns into their own local file, once, keeping the user\'s own entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'private-words-migration-'));
  try {
    const repo = join(root, 'repo'), support = join(root, 'support');
    put(repo, '.local-seed/owner-private-words.json', JSON.stringify({ patterns: ['\\bquokka\\b', 'zephyr\\.example'], profileAliases: ['old-profile'] }));
    // 1. No local file yet: the patterns go to their own file, and the profile alias to its own. private-words.json is not created.
    assert.equal(migratePrivateWords(repo, support), 3);
    assert.deepEqual(JSON.parse(readFileSync(join(support, 'profile-aliases.json'), 'utf8')), ['old-profile']);
    const file = join(support, 'private-patterns.json');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { patterns: ['\\bquokka\\b', 'zephyr\\.example'] });
    assert.equal(existsSync(join(support, 'private-words.json')), false);
    // 2. Second install: nothing to add, the file is untouched.
    const before = readFileSync(file);
    assert.equal(migratePrivateWords(repo, support), 0);
    assert.deepEqual(readFileSync(file), before);
    // 3. The user's own literal list is never touched; one pattern already there: only the missing one is added.
    const words = join(support, 'private-words.json'), own = JSON.stringify({ words: ["Zorbax"], phrases: ["zephrax quoklax"], allow: [] });
    writeFileSync(words, own); writeFileSync(file, JSON.stringify({ patterns: ['\\bquokka\\b'] }));
    assert.equal(migratePrivateWords(repo, support), 1);
    assert.equal(readFileSync(words, 'utf8'), own);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).patterns, ['\\bquokka\\b', 'zephyr\\.example']);
    // 4. The Board reads both files; an older runtime's strict schema sees only the literal list.
    assert.equal(PrivateWordsSchema.safeParse(JSON.parse(own)).success, true);
    // 5. Fail-safe: an owner checkout (it holds the term list) without the seed refuses; an invalid pattern refuses.
    const owner = join(root, 'owner');
    put(owner, '.local-seed/privacy-terms.txt', 'x\n');
    assert.throws(() => migratePrivateWords(owner, support), /seed .* missing; install refused/);
    put(repo, '.local-seed/owner-private-words.json', JSON.stringify({ patterns: ['(unclosed'] }));
    assert.throws(() => migratePrivateWords(repo, join(root, 'support2')), /does not compile/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('the migration is a no-op without the owner data file (the public tree has none)', () => {
  const root = mkdtempSync(join(tmpdir(), 'private-words-none-'));
  try {
    assert.equal(migratePrivateWords(join(root, 'repo'), join(root, 'support')), 0);
    assert.equal(existsSync(join(root, 'support', 'private-patterns.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('the real owner data file holds valid patterns, and a Board that reads the migrated file masks the private topic', { skip: !ownerPatternsFile }, () => {
  const root = mkdtempSync(join(tmpdir(), 'private-words-real-'));
  try {
    const home = join(root, 'home');
    const support = join(home, 'Library/Application Support/Master Board');
    // The real file lives in the private checkout, untracked; the migration reads it from there.
    const checkout = join(root, 'checkout');
    put(checkout, '.local-seed/owner-private-words.json', readFileSync(ownerPatternsFile!, 'utf8'));
    assert.equal(migratePrivateWords(checkout, support) > 0, true);
    const rules = new PrivateWordsFile(home).read();
    assert.equal(rules.error, false);
    assert.equal(rules.rules.patterns?.length, JSON.parse(readFileSync(ownerPatternsFile!, 'utf8')).patterns.length);
    const match = privateTextMatcher(rules.rules);
    assert.equal(match("zephyr Acme"), true);
    assert.equal(readProfileAliases(home).length > 0, true, 'the profile alias of the owner Board is migrated too');
    assert.equal(match("https:zephyr/1"), true);
    assert.equal(match('network policy and compaction'), false);
    // The same text is not masked by empty rules: the code holds no private rule.
    assert.equal(privateTextMatcher(emptyPrivateWords())("zephyr Acme"), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
