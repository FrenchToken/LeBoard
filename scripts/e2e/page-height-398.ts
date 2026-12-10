import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #398 (fourth Sol pass, major): a 40 810 px page was cut at 40 000 px (PageFrame's MAX_HEIGHT) and the Board's card
 * under it was drawn over the page's end. At 1440×900, on a synthetic page of about 45 000 px with a card linked to it:
 * the frame is as tall as the page, the card block starts at or below the frame's bottom, and opening a <details> that
 * adds 2 000 px moves the card block down by 2 000 px. The Inbox page pane draws the same page at its full height.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/page-height-398.ts --no-write -- --out <dir> [--before]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'page-height-398'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('page-height-398', 'Synthetic writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
// 44 sections of 1 000 px, a closed disclosure of 2 000 px, and a last figure with its caption at the very end.
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{font:17px/1.5 system-ui;margin:0;padding:24px}section{height:1000px;border-top:1px solid #8885}</style></head><body>`
  + Array.from({ length: 44 }, (_, i) => `<section id="s${i}"><h2>Section ${i + 1}</h2></section>`).join('')
  + `<details id="more"><summary>More detail</summary><div style="height:2000px">Synthetic detail.</div></details>`
  + `<figure id="last"><div style="height:300px;background:#bbb"></div><figcaption id="caption">The last figure's caption.</figcaption></figure></body></html>`;
const page0 = bench.service.pages.publish({ id: 'page-height-398', title: 'Synthetic long page', project: 'master-board', purpose: 'explain', origin: 'work', html } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_page_height_398', attribution: 'confirmed-transcript' as const };
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Sample question under a long page',
  ask: 'Which sample option?', comesFrom: 'A synthetic long page.', standsNow: `Read the page: ${bench.base}/artifacts/${page0.id}`, accepts: { text: true },
  context: [{ type: 'text', md: `[The page](${bench.base}/artifacts/${page0.id})` }], options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }] } } as never);

const errors: string[] = [], checks: Record<string, string> = {}, report: Record<string, unknown> = {};
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }
const frameOf = (page: Page) => page.frames().find(f => f.url().includes(`/pages/${page0.id}/`))!;
/** The frame's box, the page's own height, and the card block's top, in the reader's document coordinates. */
const measure = (page: Page, cardSelector: string) => page.evaluate(selector => {
  const frame = document.querySelector<HTMLIFrameElement>('.pages-frame')!, f = frame.getBoundingClientRect();
  const card = document.querySelector<HTMLElement>(selector);
  let scroller: HTMLElement | null = frame.parentElement;
  while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
  const offset = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : scrollY;
  return { frameTop: Math.round(f.top + offset), frameBottom: Math.round(f.bottom + offset), frameHeight: Math.round(f.height), cardTop: card ? Math.round(card.getBoundingClientRect().top + offset) : null };
}, cardSelector);
const pageHeight = (page: Page) => frameOf(page).evaluate(() => Math.ceil(Math.max(document.body.offsetHeight, document.body.scrollHeight) + document.body.getBoundingClientRect().top + scrollY));

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript('window.__name = (f) => f');
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
  const page = await context.newPage(); page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/artifacts/${page0.id}`);
  await page.locator('.pages-frame').waitFor();
  await page.waitForFunction(() => (document.querySelector<HTMLIFrameElement>('.pages-frame')?.getBoundingClientRect().height ?? 0) > 30_000);
  await page.locator('.page-questions').waitFor();
  await page.waitForTimeout(800);
  const closed = { ...(await measure(page, '.page-questions')), page: await pageHeight(page) };
  report.closed = closed;
  // The end of the page and the card block, as he sees them after scrolling down.
  await page.locator('.page-questions').scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, -500));
  await page.screenshot({ path: join(out, `${before ? 'before' : 'after'}-page-end-1440.png`) });
  await check('the frame is as tall as the page, and the card block starts at or below its bottom', async () => {
    assert.ok(closed.page > 40_000, JSON.stringify(closed));
    assert.ok(Math.abs(closed.frameHeight - closed.page) <= 2, `frame ${closed.frameHeight} for a ${closed.page} px page`);
    assert.ok(closed.cardTop !== null && closed.cardTop >= closed.frameBottom - 1, JSON.stringify(closed));
  });
  await frameOf(page).locator('#more > summary').click();
  await page.waitForTimeout(800);
  const open = { ...(await measure(page, '.page-questions')), page: await pageHeight(page) };
  report.open = open;
  await check('opening a 2 000 px disclosure moves the card block down by 2 000 px', async () => {
    assert.ok(Math.abs(open.frameHeight - open.page) <= 2, JSON.stringify(open));
    assert.ok(Math.abs((open.cardTop ?? 0) - (closed.cardTop ?? 0) - 2000) <= 4, JSON.stringify({ closed, open }));
  });
  console.error(`${before ? 'before' : 'after'} reader: ${JSON.stringify(report)}`);
  // The Inbox pane draws the same page whole.
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
  await page.locator('.inbox-page-pane .pages-frame').waitFor();
  await page.waitForTimeout(1500);
  const pane = await page.locator('.inbox-page-pane .pages-frame').evaluate(el => Math.round(el.getBoundingClientRect().height));
  report.pane = pane;
  console.error(`${before ? 'before' : 'after'} pane frame: ${pane}`);
  await check('the Inbox page pane draws the page at its full height', async () => assert.ok(pane > 40_000, String(pane)));
  await context.close();
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, report, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
