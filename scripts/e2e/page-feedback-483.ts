import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { PageNote } from '../../shared/page-notes';

/*
 * #483: on a passage or a figure, Ask or Feedback. Synthetic data only.
 * 1. A text selection shows Highlight, Ask and Feedback; a click on a figure shows Ask and Feedback. The page does not scroll.
 * 2. Feedback: one reason chip and a note, stored with the figure anchor, the output kind and the maker; no card, nothing to send.
 * 3. Ask on a figure is the existing thread, sent to the page's agent.
 * 4. An agent settles the feedback; the line shows under it.
 * 5. The Library lists feedback by output kind; an observer sees counts only, in the page and the list.
 * 6. (PR 3) A click in a plain table cell or on a 16 px icon shows no bar; a settled feedback is not counted open for an observer.
 * 8. (#483, working) The maker claims a feedback on a passage with one line: the chip shows « Sent to the page's agent », then « <maker> is on it ·
 *    since HH:MM · line » (one line, ellipsis), then the settle line; the text below the passage does not move across the three, at 1440 and 390 px. --before takes the captures only.
 * 7. (PR 3) Stacked margin: « Comment on the page » keeps a floated draft that holds words.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/page-feedback-483.ts --no-write [-- --shots <dir>] [-- --before]
 * --before only takes the captures (for the base branch), with no assertion on the new controls.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'page-feedback')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('page-feedback', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

const html = '<!doctype html><html><head><meta charset="utf-8"><style>body{font:17px/1.6 system-ui;max-width:720px;margin:24px auto;padding:0 16px}figure{margin:24px 0}</style></head><body>'
  + '<h1>Sample course step</h1><p id="first">A cache stores the keys and values of earlier tokens, so each new token reads them instead of computing them again.</p>'
  + '<figure id="fig-cache"><svg viewBox="0 0 320 120" width="320" height="120" role="img" aria-label="Cache size per token"><rect x="10" y="80" width="40" height="30" fill="#888"/><rect x="70" y="60" width="40" height="50" fill="#888"/><rect x="130" y="40" width="40" height="70" fill="#888"/><rect x="190" y="20" width="40" height="90" fill="#888"/></svg>'
  + '<figcaption>Cache size grows with each token</figcaption></figure>'
  + '<p id="second">The memory it needs grows in a straight line with the number of tokens.</p>'
  + '<p id="icon-line">An icon <svg id="icon" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#888"/></svg> sits in the text.</p>'
  + '<table><caption>Sample sizes</caption><tr><th>Tokens</th><th>Size</th></tr><tr><td>1 000</td><td>2 units</td></tr></table>'
  + '<p>A synthetic paragraph keeps the page readable. '.repeat(20) + '</p></body></html>';
const page0 = bench.service.pages.publish({ id: 'synthetic-feedback-step', title: 'Sample course step', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html },
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const errors: string[] = [];
const scrolls = (page: Page) => page.evaluate(() => [scrollY, ...[...document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')].map(node => node.scrollTop)]);
const frame = (page: Page) => page.frameLocator('iframe.pages-frame');
async function open(page: Page, query = '') {
  await page.goto(`${bench.base}/artifacts/${page0.id}${query}`);
  await frame(page).locator('#fig-cache').waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
}
async function selectText(page: Page) {
  await frame(page).locator('#first').evaluate(node => {
    const range = document.createRange(), text = node.firstChild!;
    range.setStart(text, 2); range.setEnd(text, 30);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.waitForTimeout(400);
}
let browser: Browser | undefined;
let checks = 0, extraOpen = 0;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 900, 390]) {
    const name = `${width}-${theme}`;
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await open(page);
    const at = await scrolls(page);
    // A plain table cell and a small icon are not figures to anchor (the captures are taken on both branches).
    await frame(page).locator('td').first().click(); await page.waitForTimeout(400);
    if (width !== 900) await page.screenshot({ path: join(shots, `click-cell-${name}.png`) });
    if (!before) { assert.equal(await page.locator('.note-bar').count(), 0, 'a table cell shows no bar'); checks++; }
    await frame(page).locator('#icon').click(); await page.waitForTimeout(400);
    if (width !== 900) await page.screenshot({ path: join(shots, `click-icon-${name}.png`) });
    if (!before) { assert.equal(await page.locator('.note-bar').count(), 0, 'a 16 px icon shows no bar'); checks++; }
    // Playwright scrolled the reader to the table it clicked (a chip above it makes the page longer): back to the top before the selection.
    await page.evaluate(() => { scrollTo(0, 0); for (const node of document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')) node.scrollTop = 0; });
    await page.waitForTimeout(200);
    await selectText(page);
    const bar = page.locator('.note-bar');
    await bar.waitFor();
    await page.screenshot({ path: join(shots, `bar-text-${name}.png`) });
    if (!before) {
      assert.deepEqual(await bar.getByRole('button').allInnerTexts(), ['Highlight', 'Ask', 'Feedback']); checks++;
      assert.deepEqual(await scrolls(page), at, `the selection bar does not move the page ${name}`); checks++;
    }
    if (theme === 'light' && width === 900) {
      // The margin is under the page: Ask floats a draft beside the passage. Words in it are kept by « Comment on the page ».
      await bar.getByRole('button', { name: 'Ask' }).click();
      const words = page.locator('.note-popover textarea'); await words.waitFor(); await words.fill('Keep these words.');
      await page.locator('.notes-margin__add').first().click(); await page.waitForTimeout(300);
      if (!before) { assert.equal(await page.locator('.note-popover').count(), 1, 'the floated draft stays'); assert.equal(await words.inputValue(), 'Keep these words.'); checks += 2; }
      await page.evaluate(() => { scrollTo(0, 0); for (const node of document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')) node.scrollTop = 0; });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(shots, `draft-kept-${name}.png`) });
      // Clicking the margin button scrolled the reader to it (Playwright does that): scroll back for the figure checks.
      await page.keyboard.press('Escape');
      await page.evaluate(() => { scrollTo(0, 0); for (const node of document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')) node.scrollTop = 0; });
      await page.waitForTimeout(300); await selectText(page); await bar.waitFor();
    }
    // A click on the figure.
    await frame(page).locator('#fig-cache svg').click({ position: { x: 100, y: 60 } });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, `bar-figure-${name}.png`) });
    if (before) { await context.close(); continue; }
    assert.deepEqual(await bar.getByRole('button').allInnerTexts(), ['Ask', 'Feedback'], 'a figure has no highlight'); checks++;
    if (width <= 390) for (const box of await bar.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) assert.ok(box >= 44, 'phone targets are 44 px'); checks++;
    assert.deepEqual(await scrolls(page), at, 'the figure bar does not move the page'); checks++;
    if (theme === 'light' && width === 1440) {
      const cards = bench.service.attention.list().length;
      await bar.getByRole('button', { name: 'Feedback' }).click();
      const draft = page.locator('.note-card--feedback'); await draft.waitFor();
      await draft.getByRole('button', { name: 'Wrong picture' }).click();
      await draft.locator('textarea').fill('The bars have no unit.');
      await page.screenshot({ path: join(shots, `feedback-draft-${name}.png`) });
      await draft.getByRole('button', { name: 'Save feedback' }).click();
      await page.locator('.thread-card__kind').waitFor();
      const saved = bench.service.pageNotes.list(page0.id).find(note => note.kind === 'feedback') as PageNote;
      assert.equal(saved.anchor?.figure?.id, 'fig-cache'); assert.equal(saved.anchor?.figure?.label, 'Cache size grows with each token');
      assert.deepEqual(saved.feedback?.reasons, ['wrong-picture']); assert.equal(saved.feedback?.outputKind, 'course-step');
      assert.equal(saved.feedback?.madeBy, worker.id); assert.equal(saved.delivery, null); checks += 5;
      assert.equal(bench.service.attention.list().length, cards, 'no card'); assert.equal((await bench.service.noteOutbox.snapshot()).count, 0, 'nothing to send'); checks += 2;
      // Ask on the figure: the existing thread, sent to the page's agent.
      await frame(page).locator('#fig-cache svg').click({ position: { x: 200, y: 40 } }); await page.waitForTimeout(400);
      await bar.getByRole('button', { name: 'Ask' }).click();
      const ask = page.locator('.note-card--draft textarea'); await ask.waitFor(); await ask.fill('Why does it grow in a line?');
      await page.locator('.note-card--draft .note-composer__send').click();
      await page.waitForTimeout(600);
      const asked = bench.service.pageNotes.list(page0.id).find(note => note.kind === 'comment') as PageNote;
      assert.equal(asked.anchor?.figure?.id, 'fig-cache'); assert.equal(asked.askAgent, true); checks += 2;
      await page.keyboard.press('Escape');
      // The owner settles it; the line shows under his feedback.
      await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, { action: 'settle', noteId: saved.id,
        settle: { outcome: 'changed', text: 'Every bar chart now names its unit.', rule: 'skills/montrer, Labels', file: 'skills/montrer/SKILL.md' } });
      await page.reload(); await frame(page).locator('#fig-cache').waitFor(); await page.locator('.feedback-line--settled').first().waitFor(); checks++;
      await page.locator('.feedback-line--settled').first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shots, `feedback-settled-${name}.png`) });
      // The outline sits on the noted figure.
      assert.equal(await frame(page).locator('#fig-cache').evaluate(node => node.classList.contains('board-note-figure')), true); checks++;
    }
    await context.close();
  }
  if (!before) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/bibliotheque?view=feedback`);
    await page.locator('.feedback-log__kinds').waitFor();
    await page.locator('.feedback-log__item').first().waitFor();
    assert.equal(await page.locator('tr[data-kind="course-step"] td[data-count="settled"]').innerText(), '1'); checks++;
    assert.equal(await page.evaluate(() => document.scrollingElement!.scrollWidth <= innerWidth), true, 'no sideways scroll'); checks++;
    await page.screenshot({ path: join(shots, `library-${width}-${theme}.png`) });
    // Observer: counts only, in the list and on the page.
    await page.goto(`${bench.base}/bibliotheque?view=feedback&observer=1`);
    await page.locator('.feedback-log[data-observer="1"]').waitFor();
    assert.equal(await page.locator('.feedback-log__item').count(), 0); assert.ok(!(await page.content()).includes('no unit')); checks += 2;
    await page.screenshot({ path: join(shots, `library-observer-${width}-${theme}.png`) });
    // An observer's page content is withheld by the observer guard (#441); the margin and its counts are the Board's own.
    await page.goto(`${bench.base}/artifacts/${page0.id}?observer=1`); await page.waitForTimeout(1200);
    assert.equal(await page.locator('[data-feedback-count]').count(), extraOpen, 'a settled feedback is not counted open'); checks++;
    // An open feedback on this non-private page: the observer sees the count and no words.
    const extra = extraOpen ? null : await bench.service.addPageNote(page0.id, { requestId: crypto.randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Second words here.', reasons: ['unclear'] });
    await page.goto(`${bench.base}/artifacts/${page0.id}?observer=1`);
    await page.locator('[data-feedback-count="1"]').waitFor({ timeout: 10000 }); checks++;
    assert.ok(!(await page.locator('body').innerText()).includes('Second words'), 'no words for an observer'); checks++;
    extraOpen = 1; assert.ok(extra === null || extra.kind === 'feedback');
    assert.ok(!(await page.locator('body').innerText()).includes('no unit'), 'no feedback words for an observer'); checks++;
    if (width === 1440 && theme === 'light') await page.screenshot({ path: join(shots, `page-observer-${width}-${theme}.png`) });
    await context.close();
  }

  // 8. The chip of a feedback, at its passage: sent -> claimed -> settled. The text below the passage must not move between the three.
  const combos = [
    { theme: 'light' as const, width: 1440, quote: { exact: 'A cache stores the keys and values', prefix: '', suffix: ' of earlier tokens' }, below: '#icon-line' },
    { theme: 'dark' as const, width: 1440, quote: { exact: 'The memory it needs grows in a straight line', prefix: '', suffix: ' with the number' }, below: 'table' },
    { theme: 'light' as const, width: 390, quote: { exact: 'sits in the text', prefix: 'An icon  ', suffix: '.' }, below: 'table' },
  ];
  for (const { theme, width, quote, below } of combos) {
    const note = await bench.service.addPageNote(page0.id, { requestId: crypto.randomUUID(), pageVersion: 1, kind: 'feedback', text: 'I did not understand this part.', reasons: ['unclear'], anchor: { selector: quote } }) as PageNote;
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(theme => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:fold:artifacts', 'folded'); } catch { /* frame */ } }, theme);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const as = { provider: 'claude' as const, sessionId: worker.nativeId };
    const name = `${width}-${theme}`;
    const belowTop = () => frame(page).locator(below).evaluate(node => Math.round(node.getBoundingClientRect().top + scrollY));
    const chip = () => frame(page).locator(`[data-board-chip="${note.id}"]`);
    const look = async (step: string) => {
      await open(page); await chip().waitFor({ timeout: 10000 });
      const info = await chip().evaluate(node => ({ text: node.textContent ?? '', height: node.getBoundingClientRect().height, clipped: node.scrollWidth > node.clientWidth }));
      assert.equal(info.height, 24, `${step}: one fixed line`);
      await page.screenshot({ path: join(shots, `working-${step}-${name}.png`) });
      return { ...info, top: await belowTop() };
    };
    if (before) { await open(page); await page.screenshot({ path: join(shots, `working-before-${name}.png`) }); await context.close(); continue; }
    const sent = await look('sent');
    assert.equal(sent.text, 'Sent to the page’s agent');
    const line = 'Rewriting the second step with one number you can check, then I republish. '.repeat(3).slice(0, 238);
    await bench.service.agentPageNotes(as, { action: 'working', noteId: note.id, text: line });
    const claimed = await look('claimed');
    assert.match(claimed.text, /^.+ is on it · since \d\d:\d\d · Rewriting the second step/, claimed.text);
    assert.equal(claimed.clipped, true, 'a long line is cut with an ellipsis, never wrapped');
    await page.evaluate(id => { location.hash = `note-${id}`; }, note.id); await page.waitForTimeout(600);
    assert.ok((await page.locator('.feedback-line--working').first().innerText()).includes(line.trim()), 'the thread holds the full line');
    await page.screenshot({ path: join(shots, `working-thread-${name}.png`) });
    await bench.service.agentPageNotes(as, { action: 'settle', noteId: note.id, settle: { outcome: 'no-change', text: 'Step two now has one number you can check.' } });
    const settled = await look('settled');
    assert.match(settled.text, /^No change · Step two now has one number/, settled.text);
    assert.deepEqual([sent.top, claimed.top], [settled.top, settled.top], `the text below the passage does not move: sent, claimed, settled (${name})`);
    checks += 8;
    await context.close();
  }
  assert.deepEqual(errors, [], 'no page error');
  console.log(`PASS page-feedback-483${before ? ' (before captures)' : ''}: ${checks} checks; shots in ${shots}`);
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
