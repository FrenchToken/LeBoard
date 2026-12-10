import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
/*
 * Today's review card on the live state of 15/11: the 14th's night failed with NIGHT_BLOCK_NOT_WRITTEN and tonight's
 * 23:00 run has not happened. `--baseline` serves a build of main (before); without it, this branch (after).
 * Usage: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/night-review-card.ts --no-write [--baseline --no-build]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve(process.env.NIGHT_CARD_OUT ?? '.local/e2e/night-review-card', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
const dist = baseline ? '.local/night-before-dist' : process.env.CHAT_BENCH_DIST!;
await bench.start(dist);
await bench.listen(resolve(dist));
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const tonight = new Date(`${day}T22:00:00.000Z`).toISOString(); // 23:00 Paris in November
const run = { day: '2026-11-14', scheduledAt: '2026-11-14T22:00:00.000Z', queuedAt: '2026-11-14T22:00:05.000Z', outcome: 'failed', cause: 'NIGHT_BLOCK_NOT_WRITTEN', eventId: 'synthetic-event', blockId: null };
const payload = baseline ? { block: null, run, notice: 'The Tutor has not written tonight\'s review block.' }
  : { block: null, run, notice: 'The Tutor did not write the review block.', earlier: true, next: { scheduledAt: tonight } };
const errors: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await context.addInitScript(() => { localStorage.setItem('master-board.theme', 'light'); localStorage.setItem('master-board.locale', 'en'); });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/api/night-block/today', route => route.fulfill({ json: payload }));
  await page.goto(`${bench.base}/?observer=1`);
  const card = page.locator('#night-block');
  await card.waitFor({ timeout: 15000 });
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await card.screenshot({ path: join(out, 'night-card-light-1440.png') });
  await page.screenshot({ path: join(out, 'today-light-1440.png') });
  const text = await card.innerText();
  if (!baseline) {
    assert.match(text, /Tonight at 23:00/);
    assert.match(text, /Last night \(14 Nov\): the Tutor did not write the review block\./);
    assert.doesNotMatch(text, /could not prepare/);
  }
  assert.deepEqual(errors, []);
  writeFileSync(join(out, 'result.json'), JSON.stringify({ text, errors }, null, 2));
  console.log(`card text: ${JSON.stringify(text)}; screenshots: ${out}`);
} finally { await browser.close(); await bench.stop(); }
