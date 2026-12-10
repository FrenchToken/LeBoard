// Run through scripts/chat-bench/run.ts --script scripts/e2e/disabled-routines.ts --no-write.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { newUserConfig } from '../../server/config';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && process.env.HOME === home && process.env.MASTER_BOARD_NO_JOBS === '1', 'Use the isolated chat bench.');
const baseline = process.argv.includes('--baseline');
const output = resolve('output/playwright/disabled-routines', baseline ? 'before' : 'after');
mkdirSync(output, { recursive: true });
cpSync(resolve('templates/learning'), join(home, 'Regie/learning'), { recursive: true });
const bench = new Bench(home);
bench.config = { ...newUserConfig(), language: 'en' };
await bench.listen(resolve(baseline ? '.local/disabled-routines-before-dist' : process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
const errors: string[] = [];
let screenshots = 0;
try {
  for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(theme => {
      localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
    }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    for (const [name, path] of [['list', '/workflows'], ['map', '/workflows?tab=map&focus=coach'],
      ['coach', '/workflows/coach'], ['morning-brief', '/workflows/morning-brief']]) {
      await page.goto(bench.base + path);
      await page.locator(name === 'list' || name === 'map' ? '.wg-page' : '.wp-facts').first().waitFor();
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await page.waitForTimeout(400);
      if (!baseline) {
        assert.ok((await page.locator('#main').innerText()).includes('Off by default'), name);
        assert.ok(!(await page.locator('#main').innerText()).includes('Not built yet'), name);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      }
      await page.screenshot({ path: join(output, `${name}-${width}-${theme}.png`), fullPage: true }); screenshots++;
    }
    await context.close();
  }
  assert.deepEqual(errors, []); assert.equal(bench.turns.length, 0);
  const count = (table: string) => Number((bench.store.db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n);
  assert.equal(count('news_editions') + count('work_brief_editions') + count('personal_agent_runs') + count('personal_reader_jobs'), 0);
  writeFileSync(join(output, 'report.json'), JSON.stringify({ screenshots, errors, nativeTurns: bench.turns.length, jobs: 0 }) + '\n');
  console.log(`pass: ${screenshots} synthetic screenshots, 0 browser errors, 0 jobs, 0 native turns`);
} finally { await browser.close(); await bench.stop(); }
