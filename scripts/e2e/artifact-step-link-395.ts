import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #395: a direct link to a step (/artifacts/<id>#<step>) opens the page at that step, as a status row's anchor does:
 * on load, and on a fragment change. The step is an element with that id, or a data-mb-step region. An unknown step
 * leaves the page at its top, with no error. Synthetic data only. 1440×900 and 2000×1100.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/artifact-step-link-395.ts --no-write [-- --out <directory>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'artifact-step-link-395'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('step-link-395', 'Sample author', 1);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:17px/1.5 system-ui,sans-serif}section{padding:24px}.filler{height:1800px}</style></head>
<body><section><h1>Sample step page</h1></section><section class="filler"><p>Earlier parts.</p></section>
<section data-mb-step="far"><h2>The far step</h2><p>A region tagged data-mb-step only.</p></section>
<section class="filler"><p>More parts.</p></section><section id="byid"><h2>The id step</h2><p>An element with an id.</p></section><section class="filler"></section></body></html>`;
bench.service.pages.publish({ id: 'sample-step-page', title: 'Sample step page', project: 'master-board', purpose: 'explain', origin: 'work', html } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });

/** The step's box in the window, read through the frame. */
async function boxOf(page: Page, selector: string) {
  const frame = page.frameLocator('iframe.pages-frame');
  return frame.locator(selector).boundingBox();
}
const inView = (box: { y: number; height: number } | null, height: number) => !!box && box.y >= 0 && box.y < height - 40;

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, height] of [[1440, 900], [2000, 1100]] as const) {
    const context = await browser.newContext({ viewport: { width, height } });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    // A direct link to a data-mb-step region.
    await page.goto(`${bench.base}/artifacts/sample-step-page#far`);
    await page.frameLocator('iframe.pages-frame').locator('[data-mb-step="far"]').waitFor();
    await page.waitForFunction(() => { const f = document.querySelector('iframe.pages-frame'); return !!f && f.getBoundingClientRect().top < -500; }, undefined, { timeout: 10000 });
    await page.waitForTimeout(400);
    assert.ok(inView(await boxOf(page, '[data-mb-step="far"]'), height), `${width}: the link opens the data-mb-step region`);
    await page.screenshot({ path: join(out, `far-${width}.png`) });
    // A fragment change goes to the new step: an element with that id.
    await page.evaluate(() => { location.hash = 'byid'; });
    await page.waitForTimeout(800);
    assert.ok(inView(await boxOf(page, '#byid'), height), `${width}: a fragment change opens the new step`);
    // An unknown step, opened fresh: the page stays at its top, with no error.
    await page.goto('about:blank');
    await page.goto(`${bench.base}/artifacts/sample-step-page#nope`);
    await page.frameLocator('iframe.pages-frame').locator('h1').waitFor();
    await page.waitForTimeout(1200);
    assert.ok(inView(await boxOf(page, 'h1'), height), `${width}: an unknown step leaves the page at its top`);
    assert.deepEqual(errors, [], `${width}: no page errors`);
    await context.close();
  }
  console.log(`artifact-step-link-395: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
