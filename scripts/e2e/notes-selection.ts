import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

// The guarded launcher supplies temporary HOME/data and disables all real jobs.
if (!process.env.CHAT_BENCH_HOME || process.env.HOME !== process.env.CHAT_BENCH_HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const out = resolve('output/playwright/notes-selection', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const text = 'Synthetic note\nLeading context. Repeated phrase ends here.\n\nDifferent context. Repeated phrase ends here.\n- [ ] Check the synthetic task';
const phrase = 'Repeated phrase';
const note = bench.service.notes.create({ requestId: randomUUID(), text });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const errors: string[] = [];
let checks = 0;
function check(ok: boolean, message: string) { checks++; assert.ok(ok, message); }
async function ready(page: Page) {
  await page.locator('.notes-editor__reading').waitFor();
  await page.waitForFunction(() => !document.querySelector('.is-booting,.route-loading,.workspace-pending'));
}
async function select(page: Page, line: number, exact: string) {
  await page.locator('.notes-line__text').nth(line).evaluate((node, exact) => {
    const content = node.firstChild!, at = content.textContent!.indexOf(exact);
    if (at < 0) throw Error('Synthetic selection text missing');
    const range = document.createRange(); range.setStart(content, at); range.setEnd(content, at + exact.length);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange')); node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, exact);
}
async function saveComment(page: Page, quote: string | null) {
  const draft = page.locator('.note-card--draft');
  if (quote) check(await draft.locator('blockquote').textContent() === quote, 'the draft quotes the selected passage');
  else check(await draft.locator('blockquote').count() === 0, 'no selection creates a general comment');
  await draft.locator('textarea').fill('Synthetic selection regression comment.');
  await draft.locator('.note-composer__ask input').uncheck();
  const response = page.waitForResponse(response => response.url().endsWith(`/api/notes/${note.id}/comments`) && response.request().method() === 'POST');
  await draft.locator('.note-composer__send').click();
  const saved = await (await response).json();
  check((saved.anchor?.selector?.exact ?? null) === quote, 'the stored comment keeps the passage anchor');
  check(saved.askAgent === false, 'the regression never sends an agent job');
  return saved;
}
try {
  for (const shape of ['square', 'soft']) for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ shape, theme }) => {
      localStorage.setItem('master-board:shape', shape); localStorage.setItem('master-board.theme', theme);
    }, { shape, theme });
    await context.route('**/*', route => new URL(route.request().url()).origin === bench.base ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${bench.base}/notes/${note.id}`); await ready(page);
    await select(page, 2, phrase);
    const bar = page.locator('.note-bar');
    if (baseline) {
      await page.waitForTimeout(180);
      check(await bar.count() === 0, 'baseline reproduces the missing reading selection bar');
      await page.screenshot({ path: join(out, `${shape}-${theme}-${width}.png`) });
      await context.close(); continue;
    }
    await bar.waitFor({ timeout: 3000 });
    check(await page.locator('.notes-editor__text').isHidden(), 'selection stays in reading mode');
    await page.screenshot({ path: join(out, `${shape}-${theme}-${width}.png`) });
    await bar.getByRole('button', { name: 'Comment', exact: true }).click();
    const saved = await saveComment(page, phrase);
    check(saved.anchor.selector.prefix.endsWith('Different context. '), 'the anchor identifies the second occurrence');

    await page.reload(); await ready(page);
    await select(page, 0, phrase); await bar.waitFor({ timeout: 3000 });
    await page.locator('.notes-editor__bar').getByRole('button', { name: 'Comment', exact: true }).click();
    const toolbarSaved = await saveComment(page, phrase);
    check(toolbarSaved.anchor.selector.prefix.endsWith('Leading context. '), 'the general toolbar preserves the current selection');
    check(bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text === text, 'reading comments preserve the source text');
    await context.close();
  }
  if (!baseline) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${bench.base}/notes/${note.id}`); await ready(page);
    await select(page, 3, 'synthetic task'); await page.locator('.note-bar').waitFor();
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    const task = await saveComment(page, 'synthetic task');
    check(task.anchor.selector.prefix.endsWith('- [ ] Check the '), 'a rendered checkbox retains its plain-text source context');

    await page.reload(); await ready(page);
    await select(page, 0, phrase); await page.locator('.note-bar').waitFor();
    await page.evaluate(() => window.getSelection()!.collapseToEnd());
    await page.locator('.note-bar').waitFor({ state: 'hidden' }); checks++;
    await page.locator('.notes-editor__bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await saveComment(page, null);
    await page.close();
  }
  check(errors.length === 0, `unexpected browser errors: ${errors.join('; ')}`);
  writeFileSync(join(out, 'result.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(`Notes selection: ${checks} checks passed. ${out}`);
} finally { await browser.close(); await bench.stop(); }
