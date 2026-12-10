import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
// In-memory, read-only replay of the owner's current source shapes. No data, text or image is saved.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1')
  throw Error('Use the guarded launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const paths = ['/api/workspace', '/api/work', '/api/work-board', '/api/private-words'];
const values = new Map<string, unknown>();
for (const path of paths) {
  const response = await fetch(`http://127.0.0.1:47831${path}?observer=1`, {
    headers: { Cookie: 'mb_observer=1' },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error(`Observer source unavailable: ${path} (${response.status})`);
  values.set(path, await response.json());
}
const errors: string[] = [];
let writes = 0,
  checks = 0;
const browser = await chromium.launch({
  executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic'],
});
try {
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.route('**/api/**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (request.method() !== 'GET') {
        writes++;
        return route.fulfill({ status: 403, json: { code: 'OBSERVER_READ_ONLY' } });
      }
      if (values.has(url.pathname)) return route.fulfill({ json: values.get(url.pathname) });
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', () => errors.push('Browser exception'));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push('Browser console error');
    });
    for (const view of ['board', 'agents', 'list', 'todos', 'overview']) {
      await page.goto(`${bench.base}/tickets?vue=${view}&observer=1`);
      await page.locator('.work-page').waitFor();
      assert.equal(await page.locator('.work-page select').count(), 0);
      assert.equal(await page.locator('.work-card[draggable="true"]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      checks += 3;
      if (view === 'board') {
        const summaries = await page.locator('.work-lane').evaluateAll(lanes => lanes.every(lane => {
          const groups = [...lane.querySelectorAll(':scope > .private-group')];
          if (groups.length > 1) return false;
          return groups.every(group => {
            const a = group.getBoundingClientRect(), b = lane.getBoundingClientRect();
            return group === lane.lastElementChild && a.right <= b.right + 1 && group.scrollWidth <= group.clientWidth + 1;
          });
        }));
        assert.equal(summaries, true, 'masked cards stay in one contained summary at each column end');
        assert.equal(await page.locator('.work-card__move').count(), 0, 'observer board has no repeated status controls');
        checks += 2;
      }
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  assert.equal(writes, 0);
  console.log(
    `PASS observer replay: ${checks} checks, 20 scenes, no browser errors, zero writes, no private output saved.`,
  );
} finally {
  await browser.close();
  await bench.stop();
}
