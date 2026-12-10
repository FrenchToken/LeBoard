import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/* Library v2 (15 Nov 2026): "Showing N of M", strong filter chip, Show all, filters never restored, groups
 * Needs you · New · Earlier, rows without empty columns, phone without sideways scroll. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/library-v2.ts --no-write -- --out <dir>
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run library-v2.ts through scripts/chat-bench/run.ts with its temporary home.');
}
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/library-v2');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const { TOPICS, topicLabel } = await import('../../shared/artifact-library');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('library-v2-author', 'Synthetic author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

// The live shape of 15 Nov 2026: 153 pages, 3 of them under one topic, 64 not opened.
const topic = TOPICS[0].id, label = topicLabel(topic);
const html = '<!doctype html><html><body style="font:16px system-ui;padding:24px"><h1>Synthetic page</h1><p>A synthetic trace.</p></body></html>';
const source = { provider: 'cli' as const, sessionId: null, path: null };
const now = Date.now();
const purposes = ['explain', 'decide', 'explain', 'teach', 'explain'] as const;
for (let i = 0; i < 153; i++) {
  const id = `v2-${String(i).padStart(3, '0')}`;
  bench.service.pages.publish({ id, title: `Synthetic page ${i}`, summary: `What synthetic page ${i} explains, in one line.`, html,
    project: 'master-board', purpose: purposes[i % purposes.length], origin: 'work', topics: i < 3 ? [topic] : [] } as never,
  source, new Date(now - i * 3_600_000));
  bench.service.catalogueFacts.merge(`page:${id}`, { answers: `What synthetic page ${i} explains, in one line of plain words.`, source: 'publish' } as never);
  if (i >= 64) bench.service.pages.markRead(id, 1);
}
bench.service.attention.ask({ sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_library_v2', attribution: 'confirmed-transcript' },
  { requestId: randomUUID(), question: 'A synthetic choice: /artifacts/v2-005' } as never);

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
let checks = 0;
const check = (ok: unknown, name: string) => { assert.ok(ok, name); checks++; console.error(`pass ${name}`); };
const showing = (page: Page) => page.locator('[data-library-showing]').innerText();
const waitShowing = (page: Page, text: string) => page.locator('[data-library-showing]', { hasText: text }).waitFor();
const setTopic = async (page: Page) => {
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: new RegExp(`^(?:✓ )?${label} \\d+$`) }).click();
  await page.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Done', exact: true }).click();
};
try {
  for (const width of [1440, 390]) for (const theme of ['light', 'dark'] as const) {
    if (width === 390 && theme === 'dark') continue;
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:library:display': JSON.stringify({ v: 3, mode: 'groups' }) });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    // An old saved filter from before: it must be deleted, never restored.
    await context.addInitScript(([theme, topic]) => {
      try {
        localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
        if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('master-board:artifacts:library', JSON.stringify({ lens: 'work', topic, query: '' })); }
      } catch { /* sandboxed frame */ }
    }, [theme, topic]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const tag = `${width}-${theme}`;
    await page.goto(`${bench.base}/bibliotheque`);
    await waitShowing(page, 'Showing 153 of 153 pages');
    check(await page.locator('.alibrary__tokens').count() === 0, `${tag}: an old saved topic is not restored`);
    check(await page.evaluate(() => localStorage.getItem('master-board:artifacts:library')) === null, `${tag}: the old saved filter is deleted`);
    check(await page.locator('[role="tab"][data-lens="all"]').getAttribute('aria-selected') === 'true', `${tag}: the load opens All`);
    const groups = await page.locator('[data-library-group]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-library-group')));
    check(JSON.stringify(groups) === JSON.stringify(['needs', 'new', 'earlier']), `${tag}: groups are Needs you, New, Earlier (${groups})`);
    const headings = await page.locator('[data-library-group] > .library-table__group').allInnerTexts();
    check(['Needs you', 'New', 'Earlier'].every((name, i) => headings[i]?.startsWith(name)), `${tag}: group headings read Needs you, New, Earlier`);
    check(await page.locator('[data-matrix-group]').count() === 0, `${tag}: no importance × learning heading in Groups`);
    const cells = await page.locator('.library-table__row').evaluateAll(rows => rows.flatMap(row => [...row.querySelectorAll('.library-table__cell, .library-table__mobile')]
      .filter(cell => (cell as HTMLElement).getClientRects().length).map(cell => (cell.textContent ?? '').trim())));
    check(cells.length > 0 && !cells.some(text => text === '—' || /\bUnknown\b/.test(text)), `${tag}: no "Unknown" or "—" cell`);
    const need = page.locator('[data-key="page:v2-005"] .library-table__need:visible');
    check(await page.locator('[data-key="page:v2-010"] .library-table__summary').innerText() === 'What synthetic page 10 explains, in one line of plain words.', `${tag}: the summary line sits under the title`);
    check(await need.innerText() === 'Needs you', `${tag}: the page with an open card says Needs you in its tags`);
    check(await need.evaluate(node => getComputedStyle(node).color) !== await page.locator('[data-key="page:v2-005"] .alibrary__title').evaluate(node => getComputedStyle(node).color), `${tag}: Needs you has its own colour`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.alibrary, .alibrary__list')].every(node => node.scrollWidth <= node.clientWidth + 1)), `${tag}: no sideways scroll`);
    await page.screenshot({ path: join(out, `state1-${tag}.png`) });

    await setTopic(page);
    await waitShowing(page, 'Showing 3 of 153 pages');
    check(await page.locator('.alibrary__token', { hasText: `Topic: ${label}` }).isVisible(), `${tag}: the topic chip is visible`);
    check(await page.locator('.alibrary__token').evaluate(node => getComputedStyle(node).backgroundColor) !== 'rgba(0, 0, 0, 0)', `${tag}: the chip is solid`);
    check(await page.getByRole('button', { name: 'Clear filter', exact: true }).isVisible(), `${tag}: Clear filter is beside the chip`);
    check(await page.getByRole('button', { name: `Remove Topic: ${label}`, exact: true }).isVisible(), `${tag}: the chip has its own ×`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${tag}: filtered list has no sideways scroll`);
    await page.screenshot({ path: join(out, `state2-${tag}.png`) });
    await page.getByRole('button', { name: 'Show all 153', exact: true }).click();
    await waitShowing(page, 'Showing 153 of 153 pages');
    check(await page.locator('.alibrary__tokens').count() === 0, `${tag}: Show all clears every filter`);

    await setTopic(page);
    await waitShowing(page, 'Showing 3 of 153 pages');
    await page.reload();
    await waitShowing(page, 'Showing 153 of 153 pages');
    check(await page.locator('.alibrary__tokens').count() === 0, `${tag}: a reload restores no filter`);
    await page.getByRole('button', { name: /^Filter/ }).waitFor();
    check(errors.length === 0, `${tag}: no page error (${errors.join(' | ')})`);
    await context.close();
  }
  console.log(`PASS: ${checks} checks; captures in ${out}`);
} finally {
  await browser.close(); await content.close(); await bench.stop();
}
