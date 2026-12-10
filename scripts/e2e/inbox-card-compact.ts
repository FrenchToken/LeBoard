import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * The compact Inbox card (#221, 15 Nov): a five-part card linked to a wide page.
 * The question stays on the left, the page on the right at its own width; the card fits one screen,
 * Send stays visible, choices stay small, and a URL in the context is a link chip.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-card-compact.ts --no-write -- --out <directory>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 && process.argv[outAt + 1] ? process.argv[outAt + 1] : join(home, 'inbox-compact'));
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-compact', 'Library worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-inbox-compact', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });
const published = bench.service.pages.publish({ id: 'library-clearer-list', title: 'Library: clearer list', project: 'master-board', purpose: 'decide', origin: 'work', html: deckPageHtml() } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const five = (): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Library: build the new list?', ask: 'Build the Library as in the mock-up?',
  comesFrom: 'Goal: the Library shows all your pages clearly.',
  standsNow: `Part: Library presentation. Mock-up on your real data: ${bench.base}/artifacts/${published.id}`,
  accepts: { text: true }, parts: deckParts.slice(0, 5), context: [{ type: 'text', md: `[Library mock-up](${bench.base}/artifacts/${published.id})` }],
});
const single: QuestionDocument = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Keep the filter', ask: 'Keep the visible topic filter above the list?',
  comesFrom: 'Goal: no hidden filter.', standsNow: 'Part: Library list.', accepts: { text: true }, options: [{ id: 'keep', label: 'Keep' }, { id: 'drop', label: 'Drop' }] };
async function until(check: () => boolean, why: string, ms = 12000) { for (const end = Date.now() + ms; !check();) { if (Date.now() > end) throw Error(why); await new Promise(r => setTimeout(r, 50)); } }
async function open(page: Page, r: InputRequest) { await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`); await page.locator('.inbox-question').waitFor(); }
const pageFrame = (page: Page) => page.frames().find(f => f.url().includes(`/pages/${published.id}/`));
async function sendVisible(page: Page) {
  const box = await page.locator('.inbox-actions .qform__send').boundingBox(); assert.ok(box, 'Send is rendered');
  const view = page.viewportSize()!;
  assert.ok(box.y >= 0 && box.y + box.height <= view.height && box.x + box.width <= view.width - 60, `Send is visible and clear of the assistant button: ${JSON.stringify(box)}`);
}
async function compact(page: Page) {
  const facts = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.inbox-document')!;
    const question = root.querySelector<HTMLElement>('.inbox-question')!;
    const left = root.querySelector<HTMLElement>('.inbox-document__question') ?? root;
    const visible = (el: Element) => !!(el as HTMLElement).offsetHeight && getComputedStyle(el).visibility !== 'hidden';
    return {
      font: parseFloat(getComputedStyle(question).fontSize), lines: Math.round(question.getBoundingClientRect().height / parseFloat(getComputedStyle(question).lineHeight)),
      largest: Math.max(...[...left.querySelectorAll<HTMLElement>('p,span,h1,h2,h3,button,label,summary')].filter(visible).map(el => parseFloat(getComputedStyle(el).fontSize))),
      raw: /https?:\/\//.test(left.innerText), options: [...root.querySelectorAll<HTMLElement>('.qopts__item')].filter(visible).map(el => el.getBoundingClientRect().height),
      overflow: document.documentElement.scrollWidth > innerWidth + 1, badge: [...root.querySelectorAll<HTMLElement>('.inbox-state')].map(el => el.textContent),
    };
  });
  assert.equal(facts.font, 20, 'question is 20 px'); assert.ok(facts.lines <= 2, 'question is at most two lines'); assert.ok(facts.largest <= 20, `the question is the largest text: ${facts.largest}`);
  assert.equal(facts.raw, false, 'no raw URL in the question column'); assert.equal(facts.overflow, false, 'no sideways scroll');
  assert.ok(facts.options.length > 0 && facts.options.every(h => h <= 48), `option buttons are at most 48 px tall: ${facts.options}`);
  assert.ok(!facts.badge.includes('Draft saved'), 'Draft saved is not a badge');
}
const NAME_SHIM = 'globalThis.__name = value => value;';
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light']] as const) {
    bench.resetDisplay({ 'master-board:inbox-view': 'list' });
    const card = ask(five()), small = ask(single);
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(NAME_SHIM);
    await context.addInitScript(({ theme }) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch {} }, { theme });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await open(page, card);
    assert.equal(await page.locator('.inbox-link-chip', { hasText: 'Open the page' }).count(), 1, 'the URL is a link chip');
    assert.match(await page.locator('.inbox-stepper__count').innerText(), /^1\/5$/);
    if (width === 1440) {
      await until(() => !!pageFrame(page), 'the page frame did not load');
      await pageFrame(page)!.waitForFunction(step => { const n = document.getElementById(step); return !!n && n.getBoundingClientRect().height > 0; }, deckParts[0].step!);
      await page.waitForTimeout(400);
      // 15 Nov feedback: the page is drawn at scale 1, as wide as its pane; the list keeps its 260 px column (inbox-deck-layout.ts).
      const pane = await page.locator('.inbox-page-pane__scroll').boundingBox(); assert.ok(pane && pane.width >= 500, `page pane is at least 500 px wide beside the list and the 400 px question column: ${pane?.width}`);
      const frame = await page.locator('.inbox-page-pane .pages-frame').evaluate(el => ({ width: (el as HTMLElement).offsetWidth, drawn: el.getBoundingClientRect().width }));
      assert.ok(Math.abs(frame.width - frame.drawn) <= 1 && frame.width >= pane!.width - 1, `the page is drawn at scale 1 across the pane: ${JSON.stringify(frame)}`);
      const fit = await page.evaluate(() => ({ pane: document.querySelector('.inbox-page-pane')!.getBoundingClientRect().bottom, foot: document.querySelector('.inbox-actions')!.getBoundingClientRect().top }));
      assert.ok(fit.pane <= fit.foot + 1, `the page pane ends above Send: ${JSON.stringify(fit)}`);
      assert.equal(await page.locator('.inbox-workspace__body > .inbox').count(), 1, 'the list keeps its column beside a page card');
    } else {
      await page.getByRole('button', { name: 'See the page', exact: true }).click();
      await page.locator('.inbox-page-pane.is-open .pages-frame').waitFor();
      await until(() => !!pageFrame(page), 'the page sheet did not load');
      await pageFrame(page)!.waitForFunction(step => !!document.getElementById(step)?.getBoundingClientRect().height, deckParts[0].step!);
      await page.waitForTimeout(300);
      const sheet = await page.locator('.inbox-page-pane.is-open').boundingBox(); assert.ok(sheet && sheet.width === 390 && sheet.y === 0, 'the page opens full-screen');
      await page.screenshot({ path: join(out, `after-page-${theme}-${width}.png`) });
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.locator('.inbox-page-pane.is-open').waitFor({ state: 'detached' });
    }
    await compact(page); await sendVisible(page);
    await page.locator(`.qpart[data-part="${deckParts[0].id}"] .qopts__item`).first().click();
    await page.locator('.inbox-actions .qparts__status', { hasText: 'Draft saved' }).waitFor();
    await page.screenshot({ path: join(out, `after-card-${theme}-${width}.png`) });
    await page.locator('.inbox-stepper').getByRole('button', { name: 'Previous', exact: true }).waitFor();
    for (let i = 1; i < 5; i++) {
      await page.locator('.inbox-stepper').getByRole('button', { name: new RegExp(`^${i + 1}\\.`) }).click();
      assert.match(await page.locator('.inbox-stepper__count').innerText(), new RegExp(`^${i + 1}/5$`));
      await page.locator(`.qpart[data-part="${deckParts[i].id}"] .qopts__item`).last().click();
    }
    await compact(page); await sendVisible(page);
    if (width === 1440) await pageFrame(page)!.waitForFunction(step => !!document.getElementById(step)?.getBoundingClientRect().height, deckParts[4].step!);
    await page.screenshot({ path: join(out, `after-card-last-${theme}-${width}.png`) });
    await page.locator('.inbox-actions .qform__send').click();
    await until(() => !!bench.service.attention.get(card.id).answer, 'the five answers were not saved');
    assert.equal(bench.service.attention.get(card.id).answer!.parts!.length, 5);
    await open(page, small); await compact(page); await sendVisible(page);
    await page.locator('.qopts__item', { hasText: 'Keep' }).click();
    await page.locator('.inbox-actions .qform__saved').waitFor();
    await page.locator('.inbox-note textarea').fill('Keep it above the list.');
    await page.screenshot({ path: join(out, `after-single-${theme}-${width}.png`) });
    await page.locator('.inbox-actions .qform__send').click();
    await until(() => !!bench.service.attention.get(small.id).answer, 'the single answer was not saved');
    assert.deepEqual(errors, []); await context.close();
  }
  console.log(`inbox-card-compact: ok · captures in ${out}`);
} finally {
  await browser?.close(); await content.close();
  await bench.stop();
}
