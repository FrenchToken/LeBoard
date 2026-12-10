import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { seedDemoWorkBrief } from '../../server/work-brief-demo';
import { workDate } from '../../server/work-brief-source';
import { Bench } from '../chat-bench/server';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Run under scripts/chat-bench/run.ts.');
const before = process.argv.includes('--before');
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt >= 0 ? resolve(process.argv[shotsAt + 1]) : resolve('output/playwright/readers', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(process.env.CHAT_BENCH_DIST!);
seedDemoWorkBrief(bench.service.workBrief);
const edition = bench.service.workBrief.get(workDate())!;
const [one, two] = edition.sessions.map(session => session.id);
// A realistic day: one topic with more words than fit on its line, files and tickets in monospace.
edition.topics[0].terms = [
  { term: 'compaction', kind: 'concept', weight: 5, sessionIds: [one, two] },
  { term: 'retry', kind: 'concept', weight: 5, sessionIds: [one] },
  { term: 'idempotency key', kind: 'concept', weight: 4, sessionIds: [one] },
  { term: 'example/workspace#14', kind: 'ticket', weight: 4, sessionIds: [one] },
  { term: 'notifications.ts', kind: 'file', weight: 3, sessionIds: [one] },
  { term: 'network timeout', kind: 'concept', weight: 3, sessionIds: [one] },
  { term: 'Playwright', kind: 'tool', weight: 3, sessionIds: [one] },
  { term: 'request ID', kind: 'concept', weight: 2, sessionIds: [one] },
  { term: 'backoff', kind: 'concept', weight: 2, sessionIds: [one] },
  { term: 'launch review', kind: 'concept', weight: 1, sessionIds: [one] },
  { term: 'queue depth', kind: 'concept', weight: 1, sessionIds: [one] },
];
edition.topics[1].terms = [
  { term: 'retention', kind: 'concept', weight: 4, sessionIds: [two] },
  { term: 'failed uploads', kind: 'concept', weight: 3, sessionIds: [two] },
  { term: 'settings.json', kind: 'file', weight: 2, sessionIds: [two] },
];
bench.service.workBrief.save(edition);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
let checks = 0;
try {
  for (const width of [1440, 390]) for (const theme of ['dark', 'light'] as const) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(({ theme }) => {
      localStorage.setItem('master-board.theme', theme);
      if (!localStorage.getItem('master-board.locale')) localStorage.setItem('master-board.locale', 'en');
    }, { theme });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base + '/reprise');
    await page.getByText('Finish the notification review', { exact: true }).first().waitFor();
    // The server owns the saved theme after the first context; set this context's theme on the page itself.
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    if (!before) {
      const words = page.getByRole('region', { name: 'Yesterday in words' });
      await words.waitFor();
      assert.equal(await words.getByRole('button', { name: 'compaction', exact: true }).count(), 1); checks++;
      await words.getByRole('button', { name: 'compaction', exact: true }).click();
      const selected = words.getByRole('list', { name: 'Sessions for compaction' });
      assert.equal(await selected.getByRole('link').count(), 2); checks++;
      await words.getByRole('button', { name: 'request ID', exact: true }).click();
      assert.equal(await words.getByRole('list', { name: 'Sessions for request ID' }).getByRole('link').count(), 1); checks++;
      // Compact: eight words per topic, then "+3 more" opens the rest and "Fewer" closes them.
      assert.equal(await words.getByRole('button', { name: 'queue depth', exact: true }).count(), 0); checks++;
      await words.getByRole('button', { name: '+3 more', exact: true }).click();
      assert.equal(await words.getByRole('button', { name: 'queue depth', exact: true }).count(), 1); checks++;
      await words.getByRole('button', { name: 'Fewer', exact: true }).click();
      // Words follow the topic order and sizes follow weights: the strongest word is larger than the weakest shown.
      const size = (name: string) => words.getByRole('button', { name, exact: true }).evaluate(node => parseFloat(getComputedStyle(node).fontSize));
      assert.ok(await size('compaction') > await size('request ID')); checks++;
      assert.ok(await size('request ID') >= 14); checks++;
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false); checks++;
      await words.getByRole('button', { name: 'compaction', exact: true }).click();
      await words.getByRole('list', { name: 'Sessions for compaction' }).waitFor();
      await words.locator('button[aria-pressed="true"]', { hasText: 'compaction' }).waitFor();
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: join(shots, `${width}-${theme}.png`), fullPage: true });
    if (!before) await page.locator('.rwords').screenshot({ path: join(shots, `${width}-${theme}-words.png`) });
    if (!before && width === 1440 && theme === 'light') {
      await page.evaluate(() => localStorage.setItem('master-board.locale', 'fr'));
      await page.reload();
      await page.getByRole('region', { name: 'Hier en mots' }).waitFor(); checks++;
      // An old edition still renders, without inventing or backfilling its missing terms.
      const saved = structuredClone(edition);
      edition.topics.forEach(topic => { delete topic.terms; });
      bench.service.workBrief.save(edition);
      await page.reload();
      await page.getByText('Terminer la revue des notifications', { exact: true }).first().waitFor();
      assert.equal(await page.getByRole('region', { name: 'Hier en mots' }).count(), 0); checks++;
      bench.service.workBrief.save(saved);
    }
    await context.close();
  }
  assert.deepEqual(errors, []); checks++;
  console.error(`Work recall words: ${checks} checks passed. Screenshots: ${shots}`);
} finally { await browser.close(); await bench.stop(); }
