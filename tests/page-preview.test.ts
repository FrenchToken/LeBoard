import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertBench, parseArgs, UsageError } from '../scripts/page-preview/lib';
import { findChromium } from '../scripts/chat-bench/cdp';

const repo = resolve(import.meta.dirname, '..');
// The capture tests need a Chromium: CHAT_BENCH_CHROMIUM, or one from `npx playwright install chromium`.
let hasChromium = true;
try { findChromium(); } catch { hasChromium = false; }
const skip = hasChromium ? false : 'no Chromium: run `npx playwright install chromium` to enable this test';
const bench = '/private/var/folders/ab/xyz/T/mb-chat-bench-AbC123';
const good = { CHAT_BENCH_HOME: bench, HOME: bench, MASTER_BOARD_NO_JOBS: '1', MASTER_BOARD_DATA_DIR: bench };

test('the preview refuses to run outside the bench guard or with a real data folder', () => {
  assert.equal(assertBench(good), bench);
  assert.throws(() => assertBench({}), /not running under the bench/);
  assert.throws(() => assertBench({ ...good, HOME: '/tmp/regie-home/someone' }), /HOME is not the bench home/);
  assert.throws(() => assertBench({ ...good, MASTER_BOARD_NO_JOBS: undefined }), /MASTER_BOARD_NO_JOBS/);
  assert.throws(() => assertBench({ ...good, MASTER_BOARD_DATA_DIR: '/tmp/regie-home/someone/Library/Application Support/Master Board' }), /data folder is not the bench home/);
  const real = '/tmp/regie-home/someone/Library/Application Support/Master Board';
  assert.throws(() => assertBench({ CHAT_BENCH_HOME: real, HOME: real, MASTER_BOARD_NO_JOBS: '1', MASTER_BOARD_DATA_DIR: real }), /not a temporary bench folder/);
  const mine = '/tmp/regie-home/someone/.claude/mb-chat-bench-x';
  assert.throws(() => assertBench({ CHAT_BENCH_HOME: mine, HOME: mine, MASTER_BOARD_NO_JOBS: '1', MASTER_BOARD_DATA_DIR: mine }), /not a temporary bench folder/);
});

test('the bench script, started by hand with the real environment, stops before it opens anything', () => {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/e2e/page-preview-run.ts', '--file', '/x.html', '--out', '/x'], { cwd: repo, encoding: 'utf8', env: { ...process.env, CHAT_BENCH_HOME: '' } });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Refused: not running under the bench/);
});

test('arguments: paths are made absolute and bad input names the reason', () => {
  const args = parseArgs(['--file', '/a/p.html', '--out', 'out'], '/work');
  assert.deepEqual([args.file, args.out, args.widths, args.themes, args.matchOnly], ['/a/p.html', '/work/out', [1440, 900, 390], ['light', 'dark'], false]);
  assert.equal(parseArgs(['--file', '/a/p.html', '--out', 'out', '--match-only'], '/work').matchOnly, true);
  for (const bad of [[], ['--file', '/a.html'], ['--file', '/a.html', '--document', '/b.json', '--out', '/o'], ['--file', '/a.html', '--out', '/o', '--widths', '10'], ['--file', '/a.html', '--out', '/o', '--themes', 'blue'], ['--nope']])
    assert.throws(() => parseArgs(bad), UsageError);
});

test('on a fixture page the command makes twelve captures (six matching, six with the Mac in the other theme) and its report names the wide table', { skip, timeout: 120_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'page-preview-test-'));
  try {
    const started = Date.now();
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/page-preview.ts', '--file', join(repo, 'tests/fixtures/page-preview-sample.html'), '--out', out], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr.slice(-1500));
    for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark']) {
      assert.ok(existsSync(join(out, `${width}-${theme}.png`)), `${width}-${theme}.png`);
      const other = theme === 'dark' ? 'light' : 'dark';
      assert.ok(existsSync(join(out, `${width}-${theme}-mac-${other}.png`)), `${width}-${theme}-mac-${other}.png`);
    }
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    assert.ok(report.widerThanFrame['390-light'].elements.some((item: { selector: string }) => item.selector.includes('wide-table')));
    assert.ok(report.textUnder14px['1440-light'].count >= 1);
    assert.equal(report.imagesFailed.length, 1);
    assert.equal(report.foreignObject.count, 1); assert.equal(report.foreignObject.zero, 0);
    assert.ok(report.math.mathml >= 1 && report.math.zero === 0);
    assert.match(report.commit, /^[0-9a-f]{7,}$/);
    console.log(`page-preview fixture run: ${Date.now() - started} ms`);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('a native document payload publishes on the bench and is captured', { skip, timeout: 120_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'page-preview-test-'));
  try {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/page-preview.ts', '--no-build', '--document', join(repo, 'tests/fixtures/page-preview-document.json'), '--out', out, '--widths', '900', '--themes', 'light'], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr.slice(-1500));
    assert.ok(existsSync(join(out, '900-light.png')));
  } finally { rmSync(out, { recursive: true, force: true }); }
});
