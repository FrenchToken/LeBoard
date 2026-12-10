import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { Bench } from '../chat-bench/server';

// The existing launcher owns the temporary HOME, data folder and process group.
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/e2e/page-library', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('library-author', 'Synthetic author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const html = '<!doctype html><html><head><style>body{font:17px/1.6 system-ui;margin:32px;color:CanvasText;background:Canvas}section{min-height:380px}h2{font-size:24px}</style></head><body><h1>Synthetic reference</h1>'
  + ['Overview', 'Storage', 'Delivery', 'Validation'].map((title, i) => `<section id="step-${i + 1}"><h2>${title}</h2><p>A synthetic section for reader checks.</p><h3>Details</h3><p>One record and one receipt.</p></section>`).join('') + '</body></html>';
for (const [id, title, purpose] of [
  ['library-reference', 'Synthetic reference', 'explain'],
  ['library-decision', 'Synthetic decision', 'decide'],
  ['library-old-note', 'Work notes: synthetic reference', 'explain'],
  ['library-status', 'Synthetic status', 'status'],
  ['library-resource', 'Synthetic external resource', 'explain'],
  ['library-manual-decision', 'Synthetic archived decision', 'decide'],
] as const) bench.service.pages.publish({ id, title, html, project: 'master-board', purpose, origin: id.endsWith('resource') ? 'external' : 'work', topics: ['sandbox'] } as never,
  { provider: 'claude', sessionId: author.nativeId, path: null });
bench.service.catalogueFacts.merge('page:library-manual-decision', { tier: 'quiet', source: 'owner' });
const indexPath = join(home, 'pages/index.json');
const index = JSON.parse(readFileSync(indexPath, 'utf8'));
for (const item of index.pages) if (['library-old-note', 'library-status'].includes(item.id)) {
  item.createdAt = new Date(Date.now() - 10 * 864e5).toISOString();
  for (const version of item.versions) version.publishedAt = item.createdAt;
}
writeFileSync(indexPath, JSON.stringify(index));
const request = bench.service.attention.ask({ sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_library', attribution: 'confirmed-transcript' }, {
  requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Review the synthetic reference',
    comesFrom: 'Check the synthetic reader.', standsNow: 'The reference has four sections.', ask: 'Review the two settings.', accepts: { text: true },
    context: [{ type: 'text', md: '[Synthetic reference](/artifacts/library-reference)' }],
    parts: [{ id: 'storage', ask: 'Check the storage setting.', step: 'step-2' }, { id: 'delivery', ask: 'Check the delivery setting.', step: 'step-3' }],
  },
} as never);
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.error(`pass ${label}`); };
try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) for (const shape of ['square', 'soft']) {
    // Display choices live on the server (they sync across browsers): each combination starts from the default Library view.
    // #443: archive, keep, restore, retention and columns live in the Library's Table view.
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': shape, 'master-board:library:display': JSON.stringify({ v: 3, mode: 'table' }) });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(({ theme, shape }) => { try { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape); } catch { /* sandbox */ } }, { theme, shape });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${bench.base}/bibliotheque`);
    await page.locator('.alibrary__title').first().waitFor();
    await page.screenshot({ path: join(out, `library-${width}-${theme}-${shape}.png`) });
    if (!baseline) {
      check(await page.getByRole('columnheader', { name: /Kind · project/, includeHidden: true }).count() === 1, 'Kind · project column');
      check(await page.getByRole('columnheader', { name: /Origin|Lifetime|Opened|Needs you/, includeHidden: true }).count() === 0, 'mostly empty columns left the default');
      check(await page.locator('[data-key="page:library-old-note"]').count() === 0, 'old temporary page folds');
      check(await page.locator('[data-key="page:library-manual-decision"]').count() === 0, 'explicitly archived decision stays folded');
      await page.getByRole('checkbox', { name: 'Select Synthetic decision', exact: true }).check();
      await page.getByRole('checkbox', { name: 'Select Synthetic external resource', exact: true }).check();
      await page.screenshot({ path: join(out, `selection-${width}-${theme}-${shape}.png`) });
      await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Archive', exact: true }).click();
      await page.locator('.library-selection[role=status]').waitFor();
      await page.locator('[data-key="page:library-decision"]').waitFor({ state: 'hidden' });
      check(Boolean((await bench.service.catalogue.entry('page:library-decision'))?.archivedAt), 'bulk Archive persists');
      await page.screenshot({ path: join(out, `archive-${width}-${theme}-${shape}.png`) });
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await page.getByRole('checkbox', { name: 'Select Synthetic decision', exact: true }).waitFor();
      check(!(await bench.service.catalogue.entry('page:library-decision'))?.archivedAt, 'bulk Archive Undo restores');
      await page.getByRole('button', { name: /^Answered/ }).click();
      await page.locator('[data-key="page:library-old-note"]').waitFor();
      check(await page.locator('[data-key="page:library-old-note"]').count() === 1, 'Answered reveals temporary page');
      await page.getByRole('radio', { name: 'Groups', exact: true }).click();
      await page.locator('[data-library-view="groups"]').waitFor();
      check(await page.locator('[data-library-view="groups"]').count() === 1, 'Groups view');
      await page.reload();
      await page.getByRole('radio', { name: 'Groups', exact: true }).waitFor();
      check(await page.getByRole('radio', { name: 'Groups', exact: true }).getAttribute('aria-checked') === 'true', 'view persists');
      await page.getByRole('radio', { name: 'Table', exact: true }).click();
      await page.locator('[data-library-view="table"]').waitFor();
      check(await page.locator('.alibrary select').count() === 0, 'no native select in Library');
      check(await page.locator('.alibrary').evaluate(root => [...root.querySelectorAll('*')].filter(node => node.textContent?.trim() && (node as HTMLElement).getClientRects().length).every(node => Number.parseFloat(getComputedStyle(node).fontSize) >= 14)), 'Library text is at least 14 px');
      if (width === 1440 && theme === 'light' && shape === 'square') {
        const oldNote = page.locator('[data-key="page:library-old-note"]');
        if (await page.getByRole('button', { name: /^Answered/ }).getAttribute('aria-expanded') === 'false') await page.getByRole('button', { name: /^Answered/ }).click();
        await oldNote.waitFor();
        await oldNote.getByRole('checkbox').check();
        await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Keep', exact: true }).click();
        await page.locator('.library-selection[role=status]').waitFor();
        await page.reload(); await oldNote.waitFor();
        check((await oldNote.textContent())?.includes('Kept'), 'Keep survives reload and prevents expiry');
        await page.getByRole('button', { name: /^Archived/ }).click();
        const archived = page.getByRole('rowgroup', { name: 'Archived', exact: true });
        await archived.getByRole('checkbox', { name: 'Select Synthetic archived decision', exact: true }).check();
        await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Keep', exact: true }).click();
        await page.locator('.library-selection[role=status]').waitFor();
        check(await archived.locator('[data-key="page:library-manual-decision"]').count() === 1, 'Keep respects legacy explicit archive');
        await archived.getByRole('checkbox', { name: 'Select Synthetic archived decision', exact: true }).check();
        await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Restore', exact: true }).click();
        await page.locator('.library-selection[role=status]').waitFor();
        await archived.locator('[data-key="page:library-manual-decision"]').waitFor({ state: 'hidden' });
        check(await page.locator('[data-key="page:library-manual-decision"]').count() === 1, 'Restore brings explicit archive back');
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await archived.locator('[data-key="page:library-manual-decision"]').waitFor();
        // Origin left the default columns (Library v2); the preset still shows it.
        await page.locator('[data-library-display]').click();
        await page.getByRole('button', { name: 'Project and Origin', exact: true }).click();
        await page.getByRole('dialog', { name: 'Library display' }).getByRole('button', { name: 'Close', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Select Synthetic decision', exact: true }).check();
        await page.getByRole('checkbox', { name: 'Select Synthetic external resource', exact: true }).check();
        await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Pushed by an agent', exact: true }).click();
        await page.locator('.library-selection[role=status]').waitFor();
        await page.waitForFunction(() => document.querySelector('[data-key="page:library-decision"] .library-table__origin')?.textContent === 'Pushed by an agent');
        check((await bench.service.catalogue.entry('page:library-resource'))?.initiative === 'pushed', 'bulk Pushed origin persists');
        await page.getByRole('checkbox', { name: 'Select Synthetic decision', exact: true }).check();
        await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'You asked', exact: true }).click();
        await page.locator('.library-selection[role=status]').waitFor();
        await page.reload();
        await page.waitForFunction(() => document.querySelector('[data-key="page:library-decision"] .library-table__origin')?.textContent === 'You asked');
        check(true, 'Asked origin survives reload');
        // Restore just the temporary fixture's retention, so the remaining viewports start identically.
        const keptReceipt = bench.service.store.db.prepare("SELECT id FROM catalogue_action_receipts WHERE json_extract(input,'$.action')='keep' AND json_extract(input,'$.keys[0]')='page:library-old-note'").get() as {id:string};
        await bench.service.catalogue.undoLibraryAction(keptReceipt.id);
        await page.reload(); await page.locator('.alibrary__title').first().waitFor();
        await page.getByRole('button', { name: /^Answered/ }).click(); await oldNote.waitFor();
        await page.locator('[data-library-display]').click();
        await page.getByRole('radio', { name: 'Manually', exact: true }).click();
        await page.getByRole('dialog', { name: 'Library display' }).getByRole('button', { name: 'Close', exact: true }).click();
        await page.locator('[data-key="page:library-old-note"]').waitFor(); check(true, 'manual retention remains available');
        await page.locator('[data-library-display]').click();
        await page.getByRole('radio', { name: 'After seven days', exact: true }).click();
        await page.getByRole('button', { name: '5 November columns', exact: true }).click();
        await page.getByRole('dialog', { name: 'Library display' }).getByRole('button', { name: 'Close', exact: true }).click();
        await page.getByRole('columnheader', { name: /^Created/ }).waitFor();
        check(await page.getByRole('columnheader', { name: /^From/ }).count() === 1, 'older columns remain available');
        await page.getByRole('columnheader', { name: /Title/ }).getByRole('button').click();
        await page.waitForFunction(() => document.querySelector('[role=columnheader]')?.getAttribute('aria-sort') === 'ascending');
        check(true, 'Title sorts ascending');
        await page.getByRole('columnheader', { name: /Title/ }).getByRole('button').click();
        await page.waitForFunction(() => document.querySelector('[role=columnheader]')?.getAttribute('aria-sort') === 'descending');
        check(true, 'Title sorts descending');
        await page.getByRole('separator', { name: 'Resize Title' }).focus(); await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.querySelector('.library-table [role=separator]')?.getAttribute('aria-valuenow') === '280');
        check(true, 'keyboard column resize');
        await page.getByRole('searchbox', { name: 'Search pages' }).fill('Work notes');
        await page.locator('[data-key="page:library-old-note"]').waitFor();
        check(true, 'search finds folded temporary pages');
        await page.getByRole('searchbox', { name: 'Search pages' }).fill('');
        await page.screenshot({ path: join(out, 'older-columns.png') });
        await page.getByRole('heading', { name: 'Library', exact: true }).click();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.keyboard.press('v'); await page.locator('[data-library-view="groups"]').waitFor();
        check(await page.locator('.library-table__row').first().evaluate(node => getComputedStyle(node).transitionDuration === '0s'), 'reduced motion removes row animation');
        // #443: v cycles Tree → Table → Groups → Tree.
        await page.keyboard.press('v'); await page.locator('[role="tree"]').waitFor();
        await page.keyboard.press('v'); await page.locator('[data-library-view="table"]').waitFor();
        await page.keyboard.press('/');
        check(await page.getByRole('searchbox', { name: 'Search pages' }).evaluate(node => node === document.activeElement), 'slash focuses search');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
    }
    await page.goto(`${bench.base}/artifacts/library-reference`);
    await page.frameLocator('iframe.pages-frame').locator('#step-2').waitFor();
    if (!baseline) await page.getByText('Draft saved', { exact: true }).waitFor();
    if (!baseline) {
      const outline = page.locator(width < 1200 ? '.page-outline__sheet' : '.page-outline__rail');
      if (width < 1200) await page.getByRole('button', { name: 'Contents', exact: true }).click();
      await outline.getByRole('button', { name: 'Storage', exact: true }).waitFor();
      check(await outline.getByText('Check the storage setting.', { exact: true }).count() === 1, 'question under heading');
      await outline.getByRole('button', { name: 'Storage', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.page-outline [aria-current="location"]')?.textContent === 'Storage').catch(async error => {
        console.error(JSON.stringify(await page.evaluate(() => ({ active: document.querySelector('.page-outline [aria-current="location"]')?.textContent,
          frame: document.querySelector('iframe.pages-frame')?.getBoundingClientRect().toJSON(),
          containers: [...document.querySelectorAll('.alibrary__reader,.pages-viewer,.page-outline')].map(node => ({ cls: node.className, scroll: node.scrollTop, box: node.getBoundingClientRect().toJSON() })) }))));
        await page.screenshot({ path: join(out, 'outline-failure.png') }); throw error;
      });
      check(true, 'outline scroll and active section');
      const position = await page.frameLocator('iframe.pages-frame').getByRole('heading', { name: 'Storage', exact: true }).boundingBox();
      check(position && position.y >= 0 && position.y < 150, `outline click moves the heading into view (${position?.y})`);
      if (width < 1200) await page.getByRole('button', { name: 'Contents', exact: true }).click();
    }
    await page.screenshot({ path: join(out, `reader-${width}-${theme}-${shape}.png`) });
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(request.id)}`);
    await page.frameLocator('iframe.pages-frame').locator('#step-2').waitFor();
    if (!baseline) {
      check(await page.locator('.page-outline').count() === 1, 'Inbox shared outline');
      if (width < 1200) await page.getByRole('button', { name: 'Contents', exact: true }).click();
      const outline = page.locator(width < 1200 ? '.page-outline__sheet' : '.page-outline__rail');
      await outline.getByRole('button', { name: 'Delivery', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.page-outline [aria-current="location"]')?.textContent === 'Delivery');
      check(true, 'Inbox outline navigation');
      // The deck's part list is the one part navigation (#209): the left column wide, the "n/m · title" button on a phone.
      if (width < 1200) await page.locator('.qdeck__picker').click();
      await page.locator(width < 1200 ? '.qdeck__menu' : '.page-outline__parts').getByRole('button', { name: /^Check the delivery setting\./ }).click();
      await page.waitForFunction(() => document.querySelector(innerWidth < 1200 ? '.qdeck__picker-label' : '.qdeck__part[aria-current=step]')?.textContent?.includes('Check the delivery setting.'));
      await page.waitForFunction(() => {
        const card = document.querySelector<HTMLElement>('.qdeck__card[data-state=active]');
        return card?.dataset.partSlot === 'delivery' && card.textContent?.includes('Check the delivery setting.') && !document.querySelector('.qdeck__card[data-state=leaving]');
      });
      check(true, 'the part list selects its matching deck card');
      const delivery = await page.frameLocator('iframe.pages-frame').getByRole('heading', { name: 'Delivery', exact: true }).boundingBox();
      check(delivery && delivery.y + delivery.height > 0 && delivery.y < 900, 'selected question keeps Delivery visible');
    }
    await page.screenshot({ path: join(out, `inbox-${width}-${theme}-${shape}.png`) });
    check(!errors.length, `no console errors ${width}/${theme}/${shape}`);
    await context.close();
  }
  if (!baseline) {
    bench.service.attention.answer(request.id, { requestId: randomUUID(), revision: request.revision, contentHash: request.contentHash, route: 'tool-response',
      parts: [{ id: 'storage', text: 'Save the synthetic storage setting.' }, { id: 'delivery', text: 'Save the synthetic delivery setting.' }] });
    const page = await browser.newPage();
    await page.goto(`${bench.base}/artifacts/library-reference`);
    await page.locator('.page-outline__state').filter({ hasText: 'Question · Answered' }).first().waitFor();
    check(await page.locator('.page-outline__state').filter({ hasText: 'Question · Answered' }).count() === 2, 'answered parts show their saved state');
    await page.screenshot({ path: join(out, 'reader-answered.png') });
    await page.close();
  }
} finally { await browser.close(); await content.close(); await bench.stop(); }
console.error(`${checks} page-library checks passed. Screenshots: ${out}`);
