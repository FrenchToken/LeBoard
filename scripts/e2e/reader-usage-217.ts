import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

// Synthetic Board only. Run through scripts/chat-bench/run.ts --script with --no-write.
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || home !== process.env.MASTER_BOARD_DATA_DIR || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher.');
}
const at = process.argv.indexOf('--out');
const out = resolve(at >= 0 ? process.argv[at + 1] : '.local/e2e/reader-usage-217');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); bench.demo = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const writer = bench.chat('shrinking-page', 'Sample page writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const receipt = bench.service.pages.publish({ id: 'shrinking-page', title: 'Sample folding page', project: 'master-board', purpose: 'explain', origin: 'work',
  html: `<!doctype html><html><head><title>Sample folding page</title><style>
  html,body{min-height:100vh}body{margin:0;padding:24px;box-sizing:border-box;font:17px sans-serif}
  @media(prefers-color-scheme:dark){body{background:#202020;color:#eee}}
  h1{font-size:30px}#fold{height:2000px}details{margin-bottom:24px}
  </style></head><body><h1>Sample folding page</h1><details><summary>Open the long section</summary><div id="fold">Long section</div></details><p id="last">End of the page</p></body></html>`,
}, { provider: 'claude', sessionId: writer.nativeId, path: null });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    bench.resetDisplay();
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(() => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const long = 'sample-layout-'.repeat(12);
    const now = new Date().toISOString();
    await context.route('**/api/ui-usage?*', route => route.fulfill({ json: {
      actor: 'owner', days: 7, since: now, events: 20, unused: ['notes'],
      sections: [{ section: 'artifacts', views: 5, ms: 60000, clicks: 9, lastAt: now }],
      controls: [{ section: 'artifacts', target: long, clicks: 9, lastAt: now }],
      pages: [{ route: `/artifacts/${long}`, views: 5, ms: 60000, lastAt: now }],
    } }));
    await page.goto(`${bench.base}/usage`);
    await page.locator('.fusage__list a').waitFor();
    await page.screenshot({ path: join(out, `usage-${width}-${theme}.png`) });
    assert.equal(await page.locator('.fusage__list a').innerText(), long);
    assert.deepEqual(await page.locator('.view--scroll').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.className)), [], 'every reader fits horizontally');
    assert.ok(await page.locator('.fusage__list a').evaluate(node => node.scrollWidth <= node.clientWidth), 'the full long label wraps');
    for (const table of await page.locator('.utable-wrap').all()) {
      assert.ok(await table.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.right <= innerWidth && box.left >= 0 && getComputedStyle(node).overflowX === 'auto';
      }), 'wide tables stay in their own scrolling frame');
    }
    await page.goto(`${bench.base}/artifacts/${receipt.id}`);
    const frame = page.frameLocator('iframe.pages-frame');
    await frame.locator('#last').waitFor();
    await page.waitForFunction(() => Number.parseFloat(document.querySelector<HTMLIFrameElement>('iframe.pages-frame')!.style.height) > 0);
    const initial = (await page.locator('iframe.pages-frame').boundingBox())!.height;
    for (let cycle = 0; cycle < 3; cycle++) {
      await frame.locator('summary').click();
      await page.waitForFunction(initial => document.querySelector('iframe.pages-frame')!.getBoundingClientRect().height >= initial + 1999, initial);
      await page.screenshot({ path: join(out, `reader-open-${cycle}-${width}-${theme}.png`) });
      await frame.locator('summary').click();
      await page.waitForFunction(initial => Math.abs(document.querySelector('iframe.pages-frame')!.getBoundingClientRect().height - initial) <= 1, initial);
      const end = await frame.locator('body').evaluate(body => body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(body).marginBottom));
      const height = (await page.locator('iframe.pages-frame').boundingBox())!.height;
      assert.ok(Math.abs(height - end) <= 1, `no empty viewport floor: ${height} / ${end}`);
    }
    await page.screenshot({ path: join(out, `reader-closed-${width}-${theme}.png`) });
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS Usage width and repeated 2000 px fold growth/shrink in both themes and widths.');
} finally { await browser.close(); await content.close(); await bench.stop(); }
