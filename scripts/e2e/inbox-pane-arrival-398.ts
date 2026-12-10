import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Frame, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { QuestionDocument } from '../../shared/attention';

/*
 * #398 (second Sol pass): a decision card's page opened partway through the part's context; the part's heading sat
 * 68 to 117 px above the visible pane and a sliced line showed under the pane header. At 1440×900 and 2000×1100, after
 * Next: the heading that introduces the part's region is inside the visible pane, and no text line is cut at its top
 * edge. An option click still moves nothing (the deck guard keeps the rest).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-pane-arrival-398.ts --no-write -- --out <dir> [--before]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'inbox-pane-arrival-398'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('pane-arrival-398', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

// Three parts. Each: a heading, two paragraphs of context, then a region taller than the pane (a mock-up).
const paragraph = (n: number) => `<p>Synthetic context sentence ${n}, long enough to wrap over several lines of the page, so that a view stopping in the middle of a line would show half of it under the pane header.</p>`;
const parts = ['tickets', 'inbox', 'register', 'records'];
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:17px/1.6 system-ui;margin:0;padding:24px}h2{margin:6px 0 12px;font-size:24px}p{margin:0 0 4px;line-height:1.15}.mock{height:900px;background:linear-gradient(#ddd,#bbb);border:1px solid #888}</style></head><body>`
  + `<h1>Synthetic redesign</h1>${paragraph(0)}${paragraph(1)}`
  + parts.slice(0, 3).map((id, i) => `<h2 id="h-${id}">Part ${i + 1}: the ${id}</h2><div data-mb-step="${id}"><p>Today, then the new one.</p><div class="mock"></div></div>${paragraph(10 + i)}${paragraph(20 + i)}`).join('')
  // Sixth Sol pass, as on the live decision page: the region starts with its own heading (32 px of padding above it),
  // and the block before it ends 10 px above the region, 42 px above the heading. No slice of that block may show.
  + `<div id="before-records" style="height:140px;background:#9bd;border:1px solid #57a"></div>`
  + `<section data-mb-step="records" style="margin-top:10px;padding-top:32px"><h2 id="h-records">Part 4: the records</h2><p>Today, then the new one.</p><div class="mock"></div></section>${paragraph(40)}`
  + `</body></html>`;
const page0 = bench.service.pages.publish({ id: 'arrival-398-page', title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work', html } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-pane-arrival', attribution: 'confirmed-transcript' as const };
const link = `${bench.base}/artifacts/${page0.id}`;
const document: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic redesign: four choices', ask: 'Choose each part.',
  comesFrom: 'Goal: a synthetic redesign.', standsNow: `Mock-up: ${link}`, accepts: { text: true }, context: [{ type: 'text', md: `[Mock-up](${link})` }],
  parts: parts.map((id, i) => ({ id, title: `Part ${i + 1}`, ask: `Which ${id}?`, step: id, options: [{ id: 'today', label: 'Keep today' }, { id: 'new', label: 'The new one' }] })) };
const card = bench.service.attention.ask(caller, { requestId: randomUUID(), document });

const errors: string[] = [], checks: Record<string, string> = {}, captures: string[] = [];
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
async function check(name: string, run: () => Promise<void>) { if (before) return; await run(); checks[name] = 'pass'; }
/** The visible pane (between the pane header and footer), the heading of the part, and any text line cut at the top. */
async function arrival(page: Page, frame: Frame, id: string) {
  const view = await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('.inbox-page-pane__scroll')!, r = scroll.getBoundingClientRect();
    const f = document.querySelector<HTMLIFrameElement>('.inbox-page-pane .pages-frame')!.getBoundingClientRect();
    return { top: r.top + scroll.clientTop, bottom: r.top + scroll.clientTop + scroll.clientHeight, frameTop: f.top };
  });
  const inner = await frame.evaluate(({ id, viewTop }) => {
    const heading = document.getElementById(`h-${id}`)!.getBoundingClientRect();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange(), cut: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) if (line.top < viewTop - 1 && line.bottom > viewTop + 1) cut.push(node.textContent.trim().slice(0, 40));
    }
    const before = document.getElementById(`before-${id}`)?.getBoundingClientRect() ?? null;
    return { headingTop: heading.top, headingBottom: heading.bottom, cut, beforeBottom: before ? before.bottom - viewTop : null };
  }, { id, viewTop: view.top - view.frameTop });
  return { headingTop: view.frameTop + inner.headingTop - view.top, headingBottom: view.frameTop + inner.headingBottom, paneBottom: view.bottom, cut: inner.cut, beforeBottom: inner.beforeBottom };
}

try {
  // Third Sol pass: at 1440 light and dark, a line above part 2's heading spanned −7 to +11 px at the pane's top edge.
  // The headings here sit 6 px under the paragraph above them, so 16 px of room above a heading always holds text.
  for (const [width, height, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [2000, 1100, 'light']] as const) {
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:inbox-view': 'card' });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
    await context.addInitScript('window.__name = (f) => f');
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board:inbox-view', 'card'); localStorage.setItem('master-board.theme', theme); } catch {} }, theme);
    const page = await context.newPage(); page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
    await page.locator('.inbox-page-pane .pages-frame').waitFor();
    const frame = page.frames().find(f => f.url().includes(`/pages/${page0.id}/`)) ?? await (async () => { await page.waitForTimeout(800); return page.frames().find(f => f.url().includes(`/pages/${page0.id}/`))!; })();
    for (const [index, id] of parts.entries()) {
      if (index > 0) await page.locator('.inbox-stepper').getByRole('button', { name: 'Next', exact: true }).click();
      await page.waitForTimeout(900); // the glide (300 ms) and the settle
      const file = join(out, `${before ? 'before' : 'after'}-part-${index + 1}-${width}-${theme}.png`);
      await page.screenshot({ path: file }); captures.push(file);
      const seen = await arrival(page, frame, id);
      console.error(`${before ? 'before' : 'after'} ${width} ${theme} part ${index + 1}: ${JSON.stringify(seen)}`);
      await check(`part ${index + 1}: its heading is in view and no line is cut at the top (${width} ${theme})`, async () => {
        assert.ok(seen.headingTop >= 0 && seen.headingBottom <= seen.paneBottom, `heading ${JSON.stringify(seen)}`);
        assert.deepEqual(seen.cut, [], `a line is cut at the top: ${JSON.stringify(seen)}`);
        if (seen.beforeBottom !== null) assert.ok(seen.beforeBottom <= 1, `a slice of the previous block shows above the part (${JSON.stringify(seen)})`);
      });
    }
    // An option click moves nothing (the deck guard asserts it on its own pages too).
    await check(`an option click does not move the pane (${width} ${theme})`, async () => {
      const at = await page.evaluate(() => document.querySelector<HTMLElement>('.inbox-page-pane__scroll')!.scrollTop);
      await page.locator('.qopts__item:visible', { hasText: 'The new one' }).first().click();
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>('.inbox-page-pane__scroll')!.scrollTop), at);
    });
    await context.close();
  }
  await check('no page error', async () => assert.deepEqual(errors, []));
} finally {
  writeFileSync(join(out, `${before ? 'before' : 'after'}-findings.json`), JSON.stringify({ checks, captures, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  await browser.close(); await content.close(); await bench.stop();
}
