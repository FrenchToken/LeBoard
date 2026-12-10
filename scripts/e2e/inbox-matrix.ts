import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--capture-before');
const out = resolve('.local/e2e/inbox-matrix', before ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const encoderRevision = JSON.parse(readFileSync(new URL('../../node_modules/playwright-core/browsers.json', import.meta.url), 'utf8')).browsers.find((item: {name:string}) => item.name === 'ffmpeg').revision;
const encoderDir = join(home, process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright', `ffmpeg-${encoderRevision}`);
mkdirSync(encoderDir, {recursive:true});
const encoder = execFileSync('/usr/bin/which', ['ffmpeg'], { encoding: 'utf8', env: { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' } }).trim();
symlinkSync(encoder, join(encoderDir, process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux'));
const groups = ['important-high', 'important-low', 'not-important-high', 'not-important-low'];
const labels = ['Important × High learning', 'Important × Low learning', 'Not important × High learning', 'Not important × Low learning'];
const bench = new Bench();
const dist = before ? '.local/inbox-matrix-before-dist' : process.env.CHAT_BENCH_DIST!;
await bench.start(dist);
const author = bench.chat('matrix-builder', 'Sample builder', 2);
await bench.listen(resolve(dist));
const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_matrix', attribution: 'confirmed-transcript' as const };
// Reverse publication order makes a date-only sort disagree with the matrix.
for (const i of [3, 2, 1, 0]) {
  const matrix = { importance: i < 2 ? 'important' : 'not-important', learning: i % 2 ? 'low' : 'high' };
  bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose: i % 2 ? 'decision' : 'practice',
    title: `Sample request ${i + 1}`, ask: `Describe sample setting ${i + 1}.`, accepts: { text: true },
    ...(!before ? matrix : {}),
  } });
  bench.service.pages.publish({ id: `sample-matrix-${i}`, title: `Sample page ${i + 1}`, project: 'none',
    purpose: i % 2 ? 'decide' : 'teach', origin: 'work', html: `<html><body><h1>Sample page ${i + 1}</h1></body></html>`,
    ...(!before ? matrix : {}),
  } as never, { provider: 'claude', sessionId: author.nativeId, path: null }, new Date(Date.now() + i * 1000));
}
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
let checks = 0;
try {
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    const recording = theme === 'light' && width === 1440;
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'list', 'master-board:library:display': JSON.stringify({ mode: 'table' }) }, initialize: false });
    const context = await browser.newContext({ viewport: { width, height: 1100 }, colorScheme: theme as 'light' | 'dark',
      ...(recording ? { recordVideo: { dir: join(out, 'motion'), size: { width, height: 1100 } } } : {}) });
    await context.addInitScript(theme => {
      localStorage.setItem('master-board.theme', theme);
      localStorage.setItem('master-board:inbox-view', 'list');
    }, theme);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.qrow').first().waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme); checks++;
    await page.waitForTimeout(300);
    if (!before) {
      assert.deepEqual(await page.locator('[data-matrix-group]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-matrix-group'))), groups); checks++;
      assert.deepEqual(await page.locator('[data-matrix-group] > h2').allTextContents(), labels); checks++;
      assert.deepEqual(await page.locator('.qrow__title').allTextContents(), [1, 2, 3, 4].map(i => `Sample request ${i}`)); checks++;
    }
    await page.screenshot({ path: join(out, `inbox-${width}-${theme}.png`), fullPage: true });
    if (recording) await page.waitForTimeout(2000);
    await page.goto(`${bench.base}/artifacts`);
    await page.locator(before ? '.library-table__row' : '[role="tree"]').first().waitFor();
    await page.waitForTimeout(300);
    if (!before) {
      // #443 (owner, 18 Nov 2026): the importance × learning grouping left the Library. The tree and the Table show none.
      assert.equal(await page.locator('[data-matrix-group]').count(), 0); checks++;
      assert.equal(await page.locator('.ltree-folder [data-key]').count(), 4); checks++;
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); checks++;
    }
    await page.screenshot({ path: join(out, `library-${width}-${theme}.png`), fullPage: true });
    if (recording) await page.waitForTimeout(2000);
    if (!before) {
      // Library v2 (15 Nov 2026): Groups are Needs you · New · Earlier; the matrix stays in Table.
      await page.getByRole('button', { name: 'Table', exact: true }).click();
      await page.locator('.library-table__row').first().waitFor();
      assert.equal(await page.locator('[data-matrix-group]').count(), 0); checks++;
      await page.getByRole('radio', { name: 'Groups', exact: true }).click();
      await page.locator('[data-library-group]').first().waitFor();
      assert.equal(await page.locator('[data-matrix-group]').count(), 0); checks++;
      await page.getByRole('tab', {name:'Work 0',exact:true}).click();
      await page.waitForFunction(() => document.querySelectorAll('.library-table__row').length === 0);
      assert.equal(await page.locator('[data-library-group]').count(), 0); checks++;
      // Back to the tree, so the next window opens on it.
      await page.getByRole('radio', { name: 'Tree', exact: true }).click();
      await page.locator('[role="tree"]').waitFor();
    }
    const video = page.video();
    await context.close();
    if (recording) await video?.saveAs(join(out, 'ui.webm'));
  }
  if (!before) {
    const first = bench.service.attention.list().find(card => card.document?.title === 'Sample request 1')!;
    const added = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'open', purpose: 'decision', importance: 'important', learning: 'high',
      title: 'Sample ranked setting', ask: 'Describe the ranked sample.', accepts: { text: true },
    } });
    const coach = { provider: 'claude' as const, sessionId: 'sample-coach', role: 'coach' as const };
    bench.service.catalogueNeeds.rank({ key: first.id, rank: 2, reason: 'Read after the ranked sample.' }, coach);
    bench.service.catalogueNeeds.rank({ key: added.id, rank: 1, reason: 'Read the ranked sample first.' }, coach);
    bench.service.displayPreferences.write({ values: { 'master-board:inbox-view': 'list' }, initialize: false });
    const context = await browser.newContext({ viewport: { width: 390, height: 1100 } });
    const page = await context.newPage();
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.qrow').first().waitFor();
    assert.deepEqual((await page.locator('.qrow__title').allTextContents()).slice(0, 2), ['Sample ranked setting', 'Sample request 1']); checks++;
    await context.close();
  }
  assert.deepEqual(errors, []); checks++;
} finally { await browser.close(); await bench.stop(); }
console.error(`Inbox matrix: ${checks} checks passed. Screenshots: ${out}`);
writeFileSync(join(out, 'result.json'), JSON.stringify({ before, checks, result: 'pass', synthetic: true, jobs: false }, null, 2));
