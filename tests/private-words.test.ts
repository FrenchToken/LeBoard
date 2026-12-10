import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { PrivateWordsFile, PrivateWordsSchema, privatePatternsPath, privateWordsPath } from '../server/private-words';
import { emptyPrivateWords, privateTextMatcher } from '../shared/private-text';
import { createApi } from '../server/app';
import type { BoardService } from '../server/service';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'private-words-'));
  const file = new PrivateWordsFile(home);
  return { home, file, close: () => rmSync(home, { recursive: true, force: true }) };
}
test('missing file is empty and creates nothing', () => {
  const f = fixture();
  try { assert.deepEqual(f.file.read().rules, emptyPrivateWords()); assert.equal(existsSync(f.file.path), false); }
  finally { f.close(); }
});
test('file is private, atomic and re-read after external edits, replacement and deletion', () => {
  const f = fixture();
  try {
    assert.equal(f.file.path, privateWordsPath(f.home));
    f.file.write({ words: ["Zorbax"], phrases: [], allow: [] });
    assert.equal(statSync(f.file.path).mode & 0o777, 0o600);
    assert.equal(privateTextMatcher(f.file.read().rules)("Zorbax"), true);
    writeFileSync(f.file.path, JSON.stringify({ words: ['Violet'], phrases: [], allow: [] }));
    assert.deepEqual(f.file.read().rules.words, ['Violet']);
    unlinkSync(f.file.path);
    assert.deepEqual(f.file.read().rules, emptyPrivateWords());
  } finally { f.close(); }
});
test('invalid external edits keep validated rules and return a content-free error', () => {
  const f = fixture();
  try {
    f.file.write({ words: ["Zorbax"], phrases: [], allow: [] });
    for (const content of ['{', '{"words":"bad"}', 'x'.repeat(70_000)]) {
      writeFileSync(f.file.path, content);
      const result = f.file.read();
      assert.equal(result.error, true);
      assert.deepEqual(result.rules.words, ["Zorbax"]);
    }
    assert.throws(() => f.file.write({ words: [''], phrases: [], allow: [] }));
  } finally { f.close(); }
});
test('privacy API reads without creating a file, validates writes, and refuses observers and foreign origins', async () => {
  const f = fixture();
  const app = createApi({ runtime: { port: 47909 }, privateWords: f.file } as unknown as BoardService);
  const url = 'http://127.0.0.1:47909/api/private-words';
  const body = JSON.stringify({ words: ["Zorbax"], phrases: [], allow: [] });
  const headers = { origin: 'http://127.0.0.1:47909', 'content-type': 'application/json', 'x-master-board-action': 'local' };
  try {
    assert.equal((await app.request(url)).status, 200);
    assert.equal(existsSync(f.file.path), false);
    assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, cookie: 'mb_observer=1' }, body })).status, 403);
    assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, origin: 'https://example.invalid' }, body })).status, 403);
    assert.equal((await app.request(url + '?observer=1', { method: 'POST', headers, body })).status, 403);
    assert.equal((await app.request(url, { method: 'POST', headers, body: '{}' })).status, 400);
    assert.equal((await app.request(url, { method: 'POST', headers, body })).status, 200);
    assert.deepEqual((await (await app.request(url)).json()).rules.words, ["Zorbax"]);
  } finally { f.close(); }
});

/** Files under the folders whose text holds a configured literal: whole words for `words`, plain spans for `phrases`. */
function sourceLeaks(rules: { words: string[]; phrases: string[] }, folders: string[]): string[] {
  const scan = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? scan(join(folder, entry.name)) : [join(folder, entry.name)]);
  // Test only configured literals, not the generic built-in phrases present in implementation comments.
  const norm = (text: string) => text.normalize('NFKC').toLocaleLowerCase('en');
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = rules.words.map(word => new RegExp(`(?<![\\p{L}\\p{N}])${escape(norm(word))}(?![\\p{L}\\p{N}])`, 'u'));
  const phrases = rules.phrases.map(norm);
  return folders.flatMap(scan).filter(path => {
    const text = norm(readFileSync(path, 'utf8'));
    return words.some(rule => rule.test(text)) || phrases.some(phrase => text.includes(phrase));
  });
}

test('source scan finds a configured name in a file and finds no invented name in shared/ or server/', () => {
  // Hermetic: invented words only. It never reads the real Board data folder.
  const folder = mkdtempSync(join(tmpdir(), 'private-scan-'));
  try {
    const rules = { words: ['Quillmarsh'], phrases: ['amber lantern room'] };
    writeFileSync(join(folder, 'planted.ts'), "export const label = 'Quillmarsh notes';\n");
    writeFileSync(join(folder, 'phrase.ts'), "// The amber lantern room meets at noon.\n");
    writeFileSync(join(folder, 'clean.ts'), "export const label = 'Quillmarshes and lanterns';\n");
    assert.deepEqual(sourceLeaks(rules, [folder]).map(path => path.slice(folder.length + 1)).sort(), ['phrase.ts', 'planted.ts']);
    assert.equal(sourceLeaks(rules, ['shared', 'server']).length, 0);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

/** The staged list, or one fixed error that carries no content of the file (no parser message, no cause). */
function readStagedList(path: string) {
  let rules: ReturnType<typeof PrivateWordsSchema.parse> | null = null;
  try { rules = PrivateWordsSchema.parse(JSON.parse(readFileSync(path, 'utf8'))); } catch { /* Content-free error below. */ }
  if (!rules) throw new Error('MB_PRIVATE_SCAN_LIST is not a valid private-words file.');
  return rules;
}

test('coordinator source scan with a staged list of moved names (opt-in)', { skip: !process.env.MB_PRIVATE_SCAN_LIST }, () => {
  // MB_PRIVATE_SCAN_LIST names a JSON file { words, phrases, allow } that holds only the names moved out of git.
  // The result is a count; no matched or staged text is printed.
  const leaks = sourceLeaks(readStagedList(process.env.MB_PRIVATE_SCAN_LIST!), ['shared', 'server']);
  assert.equal(leaks.length, 0, `Moved private text found in ${leaks.length} source files.`);
});

test('a malformed staged list fails without printing its words', () => {
  const folder = mkdtempSync(join(tmpdir(), 'private-stage-'));
  try {
    const cases = ['{"words":[Zorvantel],"phrases":[],"allow":[]}', '{"words":"Zorvantel","phrases":[],"allow":[]}', '{"words":["Zorvantel"]}', 'Zorvantel'];
    cases.forEach((content, index) => {
      const path = join(folder, `staged-${index}.json`);
      writeFileSync(path, content);
      assert.throws(() => readStagedList(path), (error: Error) => {
        assert.ok(!`${error.message}\n${error.stack}\n${String((error as { cause?: unknown }).cause ?? '')}`.includes('Zorvantel'), `case ${index}`);
        return true;
      });
      // The whole opt-in test run, as the coordinator sees it.
      const run = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-name-pattern', 'coordinator source scan', import.meta.filename],
        { env: { ...process.env, NODE_TEST_CONTEXT: undefined, MB_PRIVATE_SCAN_LIST: path }, encoding: 'utf8' });
      assert.notEqual(run.status, 0, `case ${index} fails`);
      assert.ok(!`${run.stdout}${run.stderr}`.includes('Zorvantel'), `case ${index}: output holds no staged word`);
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('an oversized formatted save leaves the previous valid file intact', () => {
  const f = fixture();
  try {
    f.file.write({ words: ["Zorbax"], phrases: [], allow: [] });
    const previous = readFileSync(f.file.path, 'utf8');
    const large = { words: Array(500).fill('x'.repeat(125)), phrases: [], allow: [] };
    assert.ok(Buffer.byteLength(JSON.stringify(large)) < 65_536);
    assert.throws(() => f.file.write(large));
    assert.equal(readFileSync(f.file.path, 'utf8'), previous);
    assert.equal(f.file.read().error, false);
  } finally { f.close(); }
});

test('patterns live in their own file: a save from the settings screen keeps them, and a save that names them is refused', () => {
  const f = fixture();
  try {
    mkdirSync(dirname(privatePatternsPath(f.home)), { recursive: true });
    writeFileSync(privatePatternsPath(f.home), JSON.stringify({ patterns: ['\\bquokka\\b'] }));
    assert.deepEqual(f.file.read().rules.patterns, ['\\bquokka\\b']);
    f.file.write({ words: ["Zorbax"], phrases: [], allow: [] });
    assert.deepEqual(JSON.parse(readFileSync(f.file.path, 'utf8')), { words: ["Zorbax"], phrases: [], allow: [] }, 'the literal file never holds patterns');
    assert.deepEqual(JSON.parse(readFileSync(privatePatternsPath(f.home), 'utf8')), { patterns: ['\\bquokka\\b'] }, 'the settings save leaves the patterns file alone');
    const matcher = privateTextMatcher(f.file.current());
    assert.ok(matcher('a quokka') && matcher("Zorbax"));
    assert.throws(() => f.file.write({ words: [], phrases: [], allow: [], patterns: [] }));
    // The same rules are read again from disk, and an invalid patterns file keeps the last valid ones.
    writeFileSync(privatePatternsPath(f.home), '{ not json');
    const again = f.file.read();
    assert.equal(again.error, true); assert.deepEqual(again.rules.patterns, ['\\bquokka\\b']);
    assert.equal(PrivateWordsSchema.safeParse({ words: [], phrases: [], allow: [], patterns: [] }).success, false, 'an older runtime refuses the key, so it never sees it');
  } finally { f.close(); }
});
