import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';

/*
 * The Inbox deck's one part list (#209) on a synthetic card with five parts, one with a long title.
 * At 1440 px the part list sits in the left column: one line per part, number, title and state
 * (To answer, Draft, Skipped, Sent). The Contents column does not repeat the parts. The header says
 * "2 of 5 chosen · not sent" and Send says what it sends. At 390 px a "3/5 · Inbox" button opens the list.
 * Every display style (square, sharp, soft), light and dark. Keyboard ← / → and Enter still move.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-deck-parts.ts --no-write [--shots <dir>] [--before]
 * --before only takes the screenshots, for a build without the part list.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = arg('--shots');
const before = process.argv.includes('--before');
if (shots) mkdirSync(shots, { recursive: true });

const titles = ['Today', 'Work', 'Inbox', 'Library', 'Notes and the long reading column at phone width'];
const parts = deckParts.slice(0, 5).map((part, index) => ({ ...part, title: titles[index] }));

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-deck-worker', 'Synthetic redesign worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sent: string[] = [];
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (_target: string, text: string) => {
  sent.push(text); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
} });
// One page per card, so an answered card from an earlier round never shares the Contents column.
let pages = 0;
const publish = () => bench.service.pages.publish({ id: `synthetic-inbox-deck-${++pages}`, title: 'Synthetic redesign', project: 'master-board', purpose: 'decide', origin: 'work',
  // Each changed region has its own heading, so the Contents column would list the parts beside it.
  html: deckPageHtml().replace(/<p class="region__name">([^<]*)<\/p>/g, '<h3 class="region__name">$1</h3>') } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_inbox_deck', attribution: 'confirmed-transcript' as const };

/** A card with five parts; parts 1 and 3 already have a drafted choice. */
function ask() {
  const published = publish();
  const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Old or new look, page by page', ask: 'Choose old or new for each page, then send once.',
    comesFrom: 'A synthetic redesign with five pages.', standsNow: 'The page previews each option.', accepts: { text: true }, parts,
    context: [{ type: 'text', md: `[Open the page](http://127.0.0.1:47831/artifacts/${published.id})` }],
  } });
  for (const id of ['edges', 'sidebar']) bench.service.attention.saveDraft(request.id, { revision: request.revision, contentHash: request.contentHash,
    part: { id, choice: parts.find(part => part.id === id)!.options![0].id } });
  return request;
}

async function context(browser: Browser, width: number, theme: 'light' | 'dark', shape: 'square' | 'sharp' | 'soft'): Promise<BrowserContext> {
  bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:shape': shape } as never });
  const result = await browser.newContext({ viewport: { width, height: width < 1200 ? 844 : 900 }, colorScheme: theme });
  await result.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* Sandboxed frame. */ } });
  return result;
}

async function open(page: Page, id: string) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}`);
  await page.locator('.qdeck__card[data-state="active"] .qpart').waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector('.qdeck__card[data-state="active"] .qpart[disabled]'));
}
const shot = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(450); await page.screenshot({ path: join(shots, `${name}.png`) }); } };
const activeId = (page: Page) => page.locator('.qdeck__card[data-state="active"]').getAttribute('data-part-slot');
const waitActive = (page: Page, id: string) => page.waitForFunction(id => document.querySelector('.qdeck__card[data-state="active"]')?.getAttribute('data-part-slot') === id, id);
const chips = (page: Page) => page.locator('.qdeck__part .qdeck__chip').allTextContents();

/** Each part line is one line high: its title never wraps, a long one ends with an ellipsis. */
async function oneLineEach(page: Page) {
  const rows = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.qdeck__part')].map(row => {
    const title = row.querySelector<HTMLElement>('.qdeck__part-title')!;
    const line = parseFloat(getComputedStyle(title).lineHeight);
    return { text: title.textContent, height: title.getBoundingClientRect().height, line, row: row.getBoundingClientRect().height, visible: row.offsetParent !== null };
  }));
  assert.equal(rows.length, 5, 'five part lines');
  for (const row of rows) {
    assert.ok(row.visible, `${row.text} is visible`);
    assert.ok(row.height <= row.line + 1, `${row.text} is one line: ${JSON.stringify(row)}`);
    assert.ok(row.row <= 48, `${row.text} row stays one line high: ${JSON.stringify(row)}`);
  }
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });

  if (before) {
    for (const [width, theme] of [[1440, 'light'], [390, 'dark']] as const) {
      const ctx = await context(browser, width, theme, 'square');
      const page = await ctx.newPage();
      await open(page, ask().id);
      await page.locator('.qdeck__title').nth(2).click();
      await waitActive(page, 'sidebar');
      await shot(page, `before-${width}-${theme}`);
      await ctx.close();
    }
    console.error('pass: before screenshots.');
  } else {
    // 1440 px, every display style, light and dark.
    for (const shape of ['square', 'sharp', 'soft'] as const) for (const theme of ['light', 'dark'] as const) {
      const ctx = await context(browser, 1440, theme, shape);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(`${error.name}: ${error.message}`));
      const request = ask();
      await open(page, request.id);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.shape), shape);
      // One part navigation: the list in the left column, no part repeated under Contents.
      assert.equal(await page.locator('.page-outline__parts .qdeck__part').count(), 5, 'the part list sits in the left column');
      assert.equal(await page.locator('.qdeck__part').count(), 5, 'one part list only');
      assert.equal(await page.locator('.page-outline__question').count(), 0, 'Contents does not repeat the parts');
      assert.equal(await page.locator('.qdeck__titles').count(), 0, 'no row of titles above the deck');
      await oneLineEach(page);
      assert.deepEqual(await chips(page), ['Draft', 'To answer', 'Draft', 'To answer', 'To answer']);
      assert.equal(await page.locator('.qdeck__chosen').textContent(), '2 of 5 chosen · not sent');
      assert.deepEqual(await page.locator('.qdeck__meter i').evaluateAll(items => items.map(item => item.getAttribute('data-state'))),
        ['draft', 'to-answer', 'draft', 'to-answer', 'to-answer']);
      assert.equal((await page.locator('.qdeck__bar .qform__send').textContent())!.trim(), 'Send 2 drafts · skip 3');
      assert.equal(await page.locator('.qdeck__bar .qform__send').isEnabled(), true, 'two drafts can go; the rest is skipped');

      // The part list jumps to a part and shows where he is.
      await page.locator('.qdeck__part').nth(2).click();
      await waitActive(page, 'sidebar');
      assert.equal(await page.locator('.qdeck__part[aria-current="step"] .qdeck__part-title').textContent(), 'Inbox');
      assert.equal(await page.locator('.qdeck__position').textContent(), 'Part 3 of 5 · Inbox');
      if (shape === 'square') await shot(page, `after-1440-${theme}`);
      else if (theme === 'light') await shot(page, `after-1440-${theme}-${shape}`);

      if (shape === 'square' && theme === 'light') {
        // Keyboard: ← / → move without answering; Enter on the chosen option goes to the next part to answer.
        // Focus stays on the part line he clicked (in the left column): the keys still move the deck.
        assert.equal(await page.evaluate(() => document.activeElement?.closest('.page-outline__parts') !== null), true, 'focus is on the clicked part line');
        await page.keyboard.press('ArrowRight');
        await waitActive(page, 'today');
        await page.keyboard.press('j');
        await waitActive(page, 'lists');
        await page.keyboard.press('k');
        await waitActive(page, 'today');
        await page.keyboard.press('ArrowLeft');
        await waitActive(page, 'sidebar');
        await page.locator('.qdeck__card[data-state="active"] [data-part="sidebar"] .qopts__item.is-checked').focus();
        await page.keyboard.press('Enter');
        await waitActive(page, 'today');
        // A choice is a Draft until Send; a skip is Skipped.
        await page.locator('.qdeck__card[data-state="active"] [data-part="today"]').getByRole('button', { name: parts[3].options![0].label, exact: true }).click();
        await page.waitForFunction(() => document.querySelector('.qdeck__chosen')?.textContent === '3 of 5 chosen · not sent');
        await page.locator('.qdeck__part').nth(4).click();
        await waitActive(page, 'lists');
        await page.locator('.qdeck__card[data-state="active"] .qpart__skip').click();
        await page.waitForFunction(() => document.querySelectorAll('.qdeck__part .qdeck__chip')[4]?.textContent === 'Skipped');
        assert.deepEqual(await chips(page), ['Draft', 'To answer', 'Draft', 'Draft', 'Skipped']);
        await page.waitForFunction(() => document.querySelector('.qdeck__bar .qform__send')?.textContent?.trim() === 'Send 3 drafts · skip 2');
        await page.getByText('Draft saved', { exact: true }).waitFor();
        assert.equal(sent.length, 0, 'nothing is sent before Send');
        // Send: three choices and two skips, in one answer.
        await page.locator('.qdeck__bar .qform__send').click();
        await page.waitForFunction(id => fetch(`/api/requests/${encodeURIComponent(id)}`).then(r => r.json()).then(r => !!r.answer), request.id);
        const answer = bench.service.attention.get(request.id).answer!;
        assert.deepEqual(answer.parts!.map(part => part.skipped ? 'skipped' : part.choice), ['square', 'skipped', 'names', 'next', 'skipped']);
        await page.reload();
        await page.locator('.qdeck--panel .qdeck__answer').first().waitFor();
        assert.deepEqual(await page.locator('.qdeck__answer .qdeck__chip').allTextContents(), ['Sent', 'Skipped', 'Sent', 'Sent', 'Skipped']);
        await shot(page, 'after-1440-light-sent');
      }
      assert.deepEqual(errors, []);
      await ctx.close();
      console.error(`pass: part list at 1440 (${shape}, ${theme}).`);
    }

    // 390 px: a "3/5 · Inbox" button opens the list; nothing wraps one word per line.
    for (const shape of ['square', 'soft'] as const) for (const theme of ['dark', 'light'] as const) {
      const ctx = await context(browser, 390, theme, shape);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(`${error.name}: ${error.message}`));
      await open(page, ask().id);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal page scroll');
      assert.equal(await page.locator('.qdeck__parts').count(), 0, 'the list is closed');
      const picker = page.locator('.qdeck__picker');
      assert.equal((await picker.locator('.qdeck__picker-label').textContent()), '2/5 · Work', 'opens on the first part to answer');
      await picker.click();
      await oneLineEach(page);
      await page.locator('.qdeck__part').nth(2).click();
      await waitActive(page, 'sidebar');
      assert.equal(await page.locator('.qdeck__parts').count(), 0, 'choosing a part closes the list');
      assert.equal(await picker.locator('.qdeck__picker-label').textContent(), '3/5 · Inbox');
      assert.equal(await picker.locator('.qdeck__chip').textContent(), 'Draft');
      const height = await picker.evaluate(element => element.getBoundingClientRect().height);
      assert.ok(height <= 44, `the picker is one line: ${height}`);
      await picker.click();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.qdeck__parts').count(), 0, 'Escape closes the list');
      await picker.click();
      await page.locator('.qdeck__chosen').waitFor();
      assert.equal(await page.locator('.qdeck__chosen').textContent(), '2 of 5 chosen · not sent');
      if (shape === 'square') await shot(page, `after-390-${theme}`);
      await page.keyboard.press('Escape');
      if (shape === 'square') await shot(page, `after-390-${theme}-closed`);
      assert.equal(await activeId(page), 'sidebar');
      assert.deepEqual(errors, []);
      await ctx.close();
      console.error(`pass: part list at 390 (${shape}, ${theme}).`);
    }
  }
  console.error('pass: inbox deck parts.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
