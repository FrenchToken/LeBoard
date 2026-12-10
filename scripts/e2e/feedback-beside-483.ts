import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #483 PR 2: when the margin is stacked under the page, Ask or Feedback opens beside the passage or figure. Synthetic data only.
 * 1. Library at 1440 (tree open), 900 and 390: a figure click, then Feedback, opens a small panel beside the figure
 *    (right of it, or under it); the page does not scroll.
 * 2. Esc closes it; an outside click closes it while it is empty.
 * 3. Ask on a sentence, then Save: the thread lives in the margin, as before; the panel is gone.
 * 4. Where the margin is beside the text (a 1920 window), the draft opens in the margin, as before.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/feedback-beside-483.ts --no-write [-- --shots <dir>] [-- --before]
 * --before only takes the captures (for the base branch) and prints the scroll each one caused.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'feedback-beside')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('feedback-beside', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

const html = '<!doctype html><html><head><meta charset="utf-8"><style>body{font:17px/1.6 system-ui;max-width:720px;margin:24px auto;padding:0 16px}figure{margin:24px 0}</style></head><body>'
  + '<h1>Sample course step</h1>' + '<p>A synthetic paragraph opens the step so the figure sits lower on the page. </p>'.repeat(3)
  + '<p id="first">A cache stores the keys and values of earlier tokens, so each new token reads them instead of computing them again.</p>'
  + '<figure id="fig-cache"><svg viewBox="0 0 320 120" width="320" height="120" role="img" aria-label="Cache size per token"><rect x="10" y="80" width="40" height="30" fill="#888"/><rect x="70" y="60" width="40" height="50" fill="#888"/><rect x="130" y="40" width="40" height="70" fill="#888"/><rect x="190" y="20" width="40" height="90" fill="#888"/></svg>'
  + '<figcaption>Cache size grows with each token</figcaption></figure>'
  + '<p id="second">The memory it needs grows in a straight line with the number of tokens.</p>'
  + '<p>A synthetic paragraph keeps the page long enough to scroll. '.repeat(40) + '</p></body></html>';
const page0 = bench.service.pages.publish({ id: 'synthetic-feedback-beside', title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html },
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const errors: string[] = [];
const scrolls = (page: Page) => page.evaluate(() => [scrollY, ...[...document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader,.library__reader')].map(node => node.scrollTop)]);
const frame = (page: Page) => page.frameLocator('iframe.pages-frame');
async function open(page: Page, path: string) {
  await page.goto(`${bench.base}${path}`);
  await frame(page).locator('#fig-cache').waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
}
/** The figure's box in the window, through its frame. */
async function figureBox(page: Page) {
  const outer = (await page.locator('iframe.pages-frame').boundingBox())!;
  const inner = await frame(page).locator('#fig-cache svg').evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
  const scale = await page.locator('iframe.pages-frame').evaluate((node: HTMLIFrameElement) => node.getBoundingClientRect().width / node.offsetWidth || 1);
  return { x: outer.x + inner.x * scale, y: outer.y + inner.y * scale, width: inner.width * scale, height: inner.height * scale };
}
async function clickFigure(page: Page) {
  await frame(page).locator('#fig-cache svg').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await frame(page).locator('#fig-cache svg').click({ position: { x: 100, y: 60 } });
  await page.locator('.note-bar').waitFor();
}
async function selectText(page: Page) {
  await frame(page).locator('#second').evaluate(node => {
    // An earlier case's thread can split the text: select the whole sentence.
    const range = document.createRange(); range.selectNodeContents(node);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('.note-bar').waitFor();
}
const form = (page: Page) => page.locator('.note-card--draft').first();

let browser: Browser | undefined;
let checks = 0;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  const cases = [
    { name: 'library-1440', width: 1440, path: `/bibliotheque/${page0.id}` },
    { name: '900', width: 900, path: `/artifacts/${page0.id}` },
    { name: '390', width: 390, path: `/artifacts/${page0.id}` },
    { name: 'wide-1920', width: 1920, path: `/artifacts/${page0.id}`, beside: true },
  ];
  for (const theme of ['light', 'dark'] as const) for (const item of cases) {
    const name = `${item.name}-${theme}`;
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width: item.width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await open(page, item.path);
    // Feedback on the figure.
    await clickFigure(page);
    // Playwright scrolls a button into view before it clicks: do it first, so only the app's own scroll is measured.
    await page.locator('.note-bar').getByRole('button', { name: 'Feedback' }).scrollIntoViewIfNeeded();
    const at = await scrolls(page);
    await page.locator('.note-bar').getByRole('button', { name: 'Feedback' }).click();
    await form(page).waitFor(); await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `feedback-figure-${name}.png`) });
    const moved = (await scrolls(page)).map((value, i) => value - at[i]);
    const fig = await figureBox(page), panel = await form(page).boundingBox();
    console.log(`${name}: scroll moved by ${JSON.stringify(moved)}; form at ${panel ? `${Math.round(panel.x)},${Math.round(panel.y)}` : 'none'} (figure ${Math.round(fig.x)},${Math.round(fig.y)}–${Math.round(fig.y + fig.height)}); window ${item.width}x900`);
    if (before) { await context.close(); continue; }
    if (item.beside) {
      // Preserve: the margin is beside the text, so the draft stays in the margin.
      assert.equal(await page.locator('.note-popover').count(), 0, 'no floating panel where the margin is beside the text'); checks++;
      assert.equal(await page.locator('.notes-margin .note-card--feedback').count(), 1); checks++;
      await context.close(); continue;
    }
    assert.equal(await page.locator('.note-popover .note-card--feedback').count(), 1, 'the form floats beside the figure'); checks++;
    assert.deepEqual(moved.map(value => Math.abs(value) <= 1), moved.map(() => true), 'the page does not scroll'); checks++;
    const right = panel!.x >= fig.x + fig.width + 4 && Math.abs(panel!.y - fig.y) <= 8;
    // The anchor is the figure element: its caption sits under the drawing.
    const under = panel!.y >= fig.y + fig.height - 2 && panel!.y <= fig.y + fig.height + 80;
    const over = panel!.y + panel!.height <= fig.y + 2 && panel!.y + panel!.height >= fig.y - 40;
    assert.ok(right || under || over, `the form is right of the figure, under it or above it (${name})`); checks++;
    assert.ok(panel!.y >= 0 && panel!.y + panel!.height <= 900 || under, 'the form is in the window when it can be'); checks++;
    assert.ok(panel!.x >= 0 && panel!.x + panel!.width <= item.width + 1, 'the form fits the window'); checks++;
    assert.equal(await page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth), true, 'no sideways scroll'); checks++;
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.note-popover') !== null), true, 'focus is in the form'); checks++;
    // Esc closes it.
    await page.keyboard.press('Escape');
    await page.locator('.note-popover').waitFor({ state: 'detached' }); checks++;
    // An outside click closes an empty form.
    await clickFigure(page);
    await page.locator('.note-bar').getByRole('button', { name: 'Ask' }).click();
    await page.locator('.note-popover').waitFor();
    await page.mouse.click(4, 890);
    await page.locator('.note-popover').waitFor({ state: 'detached' }); checks++;
    // Ask on a sentence: the saved thread is in the margin, as before.
    await selectText(page);
    await page.locator('.note-bar').getByRole('button', { name: 'Ask' }).scrollIntoViewIfNeeded();
    const at2 = await scrolls(page);
    await page.locator('.note-bar').getByRole('button', { name: 'Ask' }).click();
    const box = page.locator('.note-popover textarea'); await box.waitFor();
    assert.deepEqual(await scrolls(page), at2, 'Ask does not scroll'); checks++;
    await box.fill('Why does it grow in a straight line?');
    if (theme === 'light') await page.screenshot({ path: join(shots, `ask-text-${name}.png`) });
    // A click outside keeps a form that holds words.
    await page.mouse.click(4, 890); await page.waitForTimeout(200);
    assert.equal(await page.locator('.note-popover').count(), 1, 'a form with words stays open'); checks++;
    await page.locator('.note-popover .note-composer__send').click();
    await page.locator('.note-popover').waitFor({ state: 'detached' });
    await page.locator('.notes-margin [data-thread-card]').first().waitFor(); checks++;
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page error');
  console.log(`PASS feedback-beside-483${before ? ' (before captures)' : ''}: ${checks} checks; shots in ${shots}`);
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
