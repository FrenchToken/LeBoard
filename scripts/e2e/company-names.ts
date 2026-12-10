import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && process.env.HOME === home && process.env.MASTER_BOARD_NO_JOBS);
const bench = new Bench();
bench.config = { defaultsProfile: 'legacy', owner: 'Test user', language: 'en', timezone: 'UTC', sessionRoots: [home],
  projects: [{ id: 'atlas', label: 'Atlas', paths: [join(home, 'projects/atlas')], repositories: ['acme/atlas'] },
    { id: 'master-board', label: 'La Régie', paths: [join(home, 'projects/master-board')], repositories: ['acme/master-board'] }],
  personal: { agentsEnabled: false, reader: { enabled: false } } };
await bench.start(process.env.CHAT_BENCH_DIST!);
bench.directory = join(home, 'projects/master-board');
mkdirSync(bench.directory, { recursive: true });
const chat = bench.chat('worker', 'Synthetic worker', 4);
await bench.listen(process.env.CHAT_BENCH_DIST!);
bench.service.pages.publish({ id: 'synthetic-company-config', title: 'A synthetic example', html: '<h1>A synthetic example</h1><p>Read the configured project.</p>',
  project: 'atlas', purpose: 'explain', origin: 'work', reason: 'asked', topics: ['sandbox'] }, { provider: 'claude', sessionId: chat.nativeId, path: null });
const phase = process.argv.includes('--before') ? 'before' : 'after';
const shots = resolve('.local/no-company-names', phase);
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let count = 0;
try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board.language', 'en'); }, theme);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const route of ['today', 'agents', 'artifacts']) {
      await page.goto(`${bench.base}${route === 'today' ? '/' : `/${route}`}`);
      await page.locator('main').first().waitFor();
      await page.waitForTimeout(1800);
      assert.deepEqual(errors, [], `${route}: no browser exception`);
      assert.ok((await page.locator('main').innerText()).trim().length > 0);
      assert.equal(await page.getByText('This page does not exist.', { exact: true }).count(), 0, `${route}: real page loaded`);
      await page.screenshot({ path: join(shots, `${route}-${width}-${theme}.png`), fullPage: true });
      count++;
    }
    await context.close();
  }
} finally { await browser.close(); await bench.stop(); }
console.error(`${count} synthetic page checks passed; screenshots: ${shots}`);
