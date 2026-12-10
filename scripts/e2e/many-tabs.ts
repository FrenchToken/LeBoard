import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

/*
 * Many Board tabs in one browser stay fast (05/11: each tab held its own streams; three tabs used all 6
 * connections a browser opens to one address, and every click waited 20 to 30 s).
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/many-tabs.ts --no-write
 * Opens five tabs on a throwaway Board, then checks that a sixth tab loads fast and that a change reaches a tab
 * that does not hold the shared stream.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run under scripts/chat-bench/run.ts with its temporary HOME and jobs disabled.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
bench.chat('tabs-worker', 'Synthetic tabs worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const step = (text: string) => console.error(`step: ${text}`);

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  const watch = (page: import('playwright-core').Page) => page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const tabs = [];
  for (const path of ['/', '/inbox', '/agents', '/tickets', '/artifacts']) {
    const page = await context.newPage(); watch(page);
    await page.goto(`${bench.base}${path}`);
    await page.locator('.nav').first().waitFor({ timeout: 15_000 });
    tabs.push(page);
  }
  step('five tabs open');

  const sixth = await context.newPage(); watch(sixth);
  const started = Date.now();
  await sixth.goto(`${bench.base}/inbox`);
  const loaded = await sixth.waitForResponse(response => response.url().includes('/api/requests'), { timeout: 15_000 });
  const took = Date.now() - started;
  assert.equal(loaded.status(), 200);
  assert.ok(took < 5_000, `a sixth tab loads its data in under 5 s, took ${took} ms`);
  step(`sixth tab loaded its data in ${took} ms`);

  // A live change on the server reaches the last tab, which follows the stream held by the first tab: it reloads its work.
  const last = tabs[tabs.length - 1];
  await last.waitForTimeout(1_500);
  const reload = last.waitForRequest(request => request.url().includes('/api/work'), { timeout: 4_000 });
  for (const call of (bench.service as unknown as { liveListeners: Set<() => void> }).liveListeners) call();
  await reload;
  step('a change reached a following tab through the shared stream');

  assert.deepEqual(errors, [], `no console errors: ${errors.join(' | ')}`);
  console.error('pass: six tabs stay fast; a following tab receives live changes.');
} finally {
  await browser?.close();
  await bench.stop?.();
}
