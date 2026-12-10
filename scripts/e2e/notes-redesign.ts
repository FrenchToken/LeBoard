import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

// Run through chat-bench/run.ts: temporary HOME and data, stub providers, no jobs.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('output/playwright/notes', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const text = 'Sample project plan\n\nReview the prototype with the team.\nKeep the writing surface quiet and the next step clear.\n\n- [ ] Check the sample layout\n- [ ] Read the synthetic specification';
bench.service.notes.create({ requestId: randomUUID(), text: 'Reading list\nA synthetic reference for the next project.' });
const note = bench.service.notes.create({ requestId: randomUUID(), text });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
  args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const errors: string[] = [];
let checks = 0;
const check = (ok: boolean, message: string) => { checks++; assert.ok(ok, message); };
async function settled(page: Page) {
  await page.locator('.notes-list__title').waitFor({ state: 'attached' });
  await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading, .workspace-pending'));
  await page.waitForTimeout(250);
}
try {
  const mockupAt = process.argv.indexOf('--mockup');
  if (mockupAt >= 0) {
    const reference = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await reference.goto(`file://${resolve(process.argv[mockupAt + 1])}`);
    await reference.locator('#docText').waitFor();
    // Read layout only. The reference contains private content; never capture or print it.
    console.log('reference layout', await reference.locator('#main').evaluate(node => ({
      columns: getComputedStyle(node).gridTemplateColumns, list: (node as HTMLElement).dataset.list,
      headerHeight: document.querySelector('.ed-head')?.getBoundingClientRect().height,
    })));
    await reference.close();
  }
  for (const shape of ['square', 'soft']) for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(({ theme, shape }) => {
      localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape);
    }, { theme, shape });
    await context.route('**/*', route => new URL(route.request().url()).origin === bench.base ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${bench.base}/notes/${note.id}`); await settled(page);
    await page.locator('.notes-editor__text').waitFor({ state: 'attached' });
    await page.screenshot({ path: join(out, `editor-${shape}-${theme}-${width}.png`) });
    if (!baseline) {
      check(await page.locator('.notes-app').evaluate(node => getComputedStyle(node).getPropertyValue('--notes-measure').trim() === '860px'), 'wide is the default');
      check(await page.locator('.notes-editor input[type="checkbox"]').count() === 2, 'plain-text tasks render as checkboxes');
      const small = await page.locator('.notes-app').evaluate(root => [...root.querySelectorAll<HTMLElement>('*')].filter(node => {
        const style = getComputedStyle(node);
        return node.getClientRects().length && style.visibility !== 'hidden' && !node.closest('[hidden], .sr-only, [aria-hidden="true"]')
          && [...node.childNodes].some(child => child.nodeType === 3 && child.textContent?.trim()) && parseFloat(style.fontSize) < 14;
      }).map(node => node.className));
      check(small.length === 0, `text below 14px: ${small.join(', ')}`);
      check(await page.locator('.notes-app select').count() === 0, 'no native select');
    }
    if (width === 390) {
      await page.locator('.notes-editor__back').click();
      await page.locator('.notes-row').first().waitFor();
      await page.screenshot({ path: join(out, `list-${shape}-${theme}-${width}.png`) });
    }
    if (!baseline) check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${shape}/${theme}/${width}: no overflow`);
    await context.close();
  }
  if (!baseline) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript('window.__notesTransitions = 0; const start = document.startViewTransition.bind(document); document.startViewTransition = update => { window.__notesTransitions++; return start(update); };');
    await page.goto(`${bench.base}/notes/${note.id}`); await settled(page);
    const display = () => page.locator('.notes-editor').getByRole('button', { name: 'Notes display', exact: true });
    const menu = () => page.getByRole('dialog', { name: 'Notes display', exact: true });
    await display().click();
    await menu().getByRole('radio', { name: 'Hidden', exact: true }).click(); await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.notes-app')?.getAttribute('data-column-folded') === 'true');
    check(!await page.locator('.notes-list').isVisible(), 'the list hides');
    for (const [label, width] of [['Narrow', 540], ['Medium', 680], ['Wide', 860]] as const) {
      await display().click(); await menu().getByRole('radio', { name: label, exact: true }).click(); await page.keyboard.press('Escape');
      await page.waitForFunction(width => Math.abs(document.querySelector('.notes-editor__title')!.getBoundingClientRect().width - width) < 1, width);
      check(true, `${label} writing measure is ${width}px`);
      check(await page.evaluate('window.__notesTransitions > 0'), 'display changes use view transitions');
      await page.screenshot({ path: join(out, `width-${label.toLowerCase()}.png`) });
      await page.reload(); await settled(page);
      check(await page.locator('.notes-app').evaluate((node, label) => node.classList.contains(`notes-width--${label}`), label.toLowerCase()), `${label} survives reload`);
    }
    await page.reload(); await settled(page);
    check(await page.locator('.notes-app').evaluate(node => node.classList.contains('notes-width--wide')), 'page width survives reload');
    await display().click(); await menu().getByRole('radio', { name: 'Titles', exact: true }).click(); await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.notes-app')?.classList.contains('notes-list--titles'));
    check(await page.locator('.notes-list').isVisible(), 'choosing a list style restores the list');
    check(!await page.locator('.notes-row__preview').first().isVisible(), 'titles view hides previews');
    await page.reload(); await settled(page);
    check(await page.locator('.notes-app').evaluate(node => node.classList.contains('notes-list--titles')), 'list style survives reload');
    check(bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text === text, 'display changes preserve the exact note text');

    const task = page.getByRole('checkbox', { name: 'Check the sample layout', exact: true });
    await task.check();
    await page.waitForFunction(() => document.querySelector('.notes-editor__state')?.textContent === 'Saved');
    check(bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text === text.replace('- [ ] Check', '- [x] Check'), 'checkbox writes the existing plain-text marker');
    await page.locator('.notes-editor__reading').focus(); await page.keyboard.press('Enter');
    const body = page.getByRole('textbox', { name: 'Note text', exact: true });
    await body.fill('\nA synthetic edit.\n\n- [x] Check the sample layout\n- [ ] Read the synthetic specification');
    await page.getByRole('textbox', { name: 'Note title', exact: true }).fill('Updated sample plan');
    await page.waitForFunction(() => document.querySelector('.notes-editor__state')?.textContent === 'Saved');
    check(bench.service.notes.snapshot().notes.find(n => n.id === note.id)?.text === 'Updated sample plan\n\nA synthetic edit.\n\n- [x] Check the sample layout\n- [ ] Read the synthetic specification', 'title and body save as one plain-text note');

    // A comment quotes a passage from the saved plain-text body.
    await page.locator('.notes-editor__reading').focus(); await page.keyboard.press('Enter');
    await body.evaluate(field => { field.focus(); field.setSelectionRange(1, 1); });
    for (let i = 0; i < 17; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.locator('.note-bar').waitFor({ timeout: 5000 });
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('.note-composer textarea').fill('Synthetic passage comment.');
    await page.locator('.note-composer__ask input').uncheck();
    await page.locator('.note-composer__send').click();
    await page.getByText('Synthetic passage comment.', { exact: true }).waitFor(); checks++;
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Comment thread', exact: true }).waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(out, 'passage-comment.png') });

    // A stale save keeps the draft until an explicit conflict choice.
    const saved = bench.service.notes.snapshot().notes.find(n => n.id === note.id)!;
    bench.service.notes.update(note.id, { expectedRevision: saved.revision, text: 'Remote title\nRemote body' });
    await page.getByRole('textbox', { name: 'Note title', exact: true }).fill('Local draft');
    await page.getByRole('button', { name: 'Keep mine', exact: true }).waitFor();
    check(await page.getByRole('textbox', { name: 'Note title', exact: true }).inputValue() === 'Local draft', 'a conflict retains the local draft');
    await page.screenshot({ path: join(out, 'conflict.png') });
    await page.getByRole('button', { name: 'Use theirs', exact: true }).click();
    await page.waitForFunction(() => (document.querySelector('.notes-editor__title') as HTMLTextAreaElement)?.value === 'Remote title'); checks++;

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate('window.__notesTransitions = 0');
    await display().click(); await menu().getByRole('radio', { name: 'Narrow', exact: true }).click(); await page.keyboard.press('Escape');
    check(await page.evaluate('window.__notesTransitions === 0'), 'reduced motion skips view transitions');
    check(await page.locator('.notes-row').first().evaluate(node => getComputedStyle(node).transitionDuration === '0s'), 'reduced motion removes CSS transitions');
    const consolidations: { provider: string; model: string; notes: unknown[] }[] = [];
    await page.route('**/api/notes/consolidate', route => {
      consolidations.push(route.request().postDataJSON());
      return route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ code: 'NOTES_TOO_LONG', error: 'Synthetic refusal' }) });
    });
    await page.getByRole('button', { name: /^Consolidate/ }).click();
    await page.getByRole('alert').filter({ hasText: 'Too much text' }).waitFor();
    const consolidation = consolidations[0];
    check(consolidation?.provider === 'claude' && consolidation.model === 'claude-opus-5-5' && consolidation.notes.length === 2,
      'the toolbar sends the displayed changed notes to the existing consolidator');
    await page.close();

    for (const n of bench.service.notes.snapshot().notes) bench.service.notes.remove(n.id, { expectedRevision: n.revision });
    for (const shape of ['square', 'soft']) for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
      await context.addInitScript(({ theme, shape }) => {
        localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape);
      }, { theme, shape });
      const page = await context.newPage();
      await page.goto(`${bench.base}/notes`); await settled(page);
      check(await page.getByRole('button', { name: 'New note', exact: true }).count() === 1, 'the empty page has one next step');
      await page.screenshot({ path: join(out, `empty-${shape}-${theme}-${width}.png`) });
      await context.close();
    }
    const empty = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await empty.goto(`${bench.base}/notes`); await settled(empty);
    check(await empty.getByRole('button', { name: 'New note', exact: true }).count() === 1, 'the empty page has one next step');
    await empty.screenshot({ path: join(out, 'empty-390.png') });
    await empty.getByRole('button', { name: 'New note', exact: true }).click();
    await empty.getByRole('textbox', { name: 'Note title', exact: true }).fill('A first note');
    await empty.keyboard.press('Enter');
    await empty.getByRole('textbox', { name: 'Note text', exact: true }).fill('A first paragraph.');
    await empty.waitForFunction(() => document.querySelector('.notes-editor__state')?.textContent === 'Saved');
    check(bench.service.notes.snapshot().notes[0]?.text === 'A first note\nA first paragraph.', 'the empty-page action creates and saves a note');
    const firstBody = empty.getByRole('textbox', { name: 'Note text', exact: true });
    await firstBody.evaluate(field => field.setSelectionRange(0, 0)); await firstBody.press('Backspace');
    await empty.waitForFunction(() => document.querySelector('.notes-editor__state')?.textContent === 'Saved');
    check(bench.service.notes.snapshot().notes[0]?.text === 'A first noteA first paragraph.', 'Backspace joins the title and body in the original text');
    await empty.keyboard.press('Enter');
    await empty.waitForFunction(() => document.querySelector('.notes-editor__state')?.textContent === 'Saved');
    check(bench.service.notes.snapshot().notes[0]?.text === 'A first note\nA first paragraph.', 'Enter splits the title at the caret without losing text');
    await empty.close();
  }
  check(errors.length === 0, `browser errors: ${errors.join('; ')}`);
  writeFileSync(join(out, 'result.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(`Notes: ${checks} checks passed. Screenshots: ${out}`);
} catch (error) {
  for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: join(out, 'failure.png') }).catch(() => undefined);
  throw error;
} finally { await browser.close(); await bench.stop(); }
