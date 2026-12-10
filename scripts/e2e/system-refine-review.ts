import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('review-author', 'Synthetic author', 2);
const dist = resolve(process.env.CHAT_BENCH_DIST!);
await bench.listen(dist);
for (const [id, title] of [['review-public', 'Sample public page'], ['review-private', "Zorbax sample page"]]) {
  bench.service.pages.publish({ id, title, html: '<p>A synthetic page.</p>', project: 'master-board', purpose: 'explain', origin: 'work', topics: ['board'] } as never,
    { provider: 'claude', sessionId: worker.nativeId, path: null });
}
await build({ entryPoints: ['scripts/e2e/system-refine-review-fixture.tsx'], bundle: true, format: 'esm', outfile: join(dist, 'review-fixture.js'), jsx: 'automatic', logLevel: 'silent' });
writeFileSync(join(dist, 'review-fixture.html'), '<!doctype html><link rel="stylesheet" href="/review-fixture.css"><div id="root"></div><script type="module" src="/review-fixture.js"></script>');
const out = resolve('.local/e2e/system-refine-review'); mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const failures: string[] = [], errors: string[] = []; let checks = 0;
const check = (ok: boolean, label: string) => { checks++; if (!ok) failures.push(label); };
try {
  for (const theme of ['dark', 'light'] as const) for (const mode of ['table', 'groups'] as const) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    // #478: nothing stored now shows his private items; these checks start from his stored Hide, once per tab.
    await context.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* A sandboxed frame. */ } });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const sent: { keys: string[] }[] = [];
    await page.route('**/api/catalogue/actions', async route => { sent.push(route.request().postDataJSON()); await route.fulfill({ json: { entries: [], undoId: randomUUID() } }); });
    await page.goto(`${bench.base}/review-fixture.html?mode=${mode}`);
    await page.locator('[data-key="page:review-public"]').waitFor();
    check(await page.locator('[data-key="page:review-private"]').count() === 0, `${theme}/${mode}: private row is absent`);
    await page.getByRole('checkbox', { name: 'Select visible pages', exact: true }).check();
    await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.library-selection[role=status]'));
    check(JSON.stringify(sent[0]?.keys) === JSON.stringify(['page:review-public']), `${theme}/${mode}: select-all archives only the rendered public page`);
    // A previously selected page must leave the selection when it becomes masked.
    await page.getByRole('button', { name: 'Toggle private pages', exact: true }).click();
    await page.locator('[data-key="page:review-private"]').waitFor();
    await page.getByRole('checkbox', { name: 'Select visible pages', exact: true }).check();
    await page.getByRole('button', { name: 'Toggle private pages', exact: true }).click();
    await page.locator('[data-key="page:review-private"]').waitFor({ state: 'hidden' });
    const selection = page.getByRole('toolbar', { name: 'Selected pages' });
    check((await selection.textContent())?.includes('1 selected') === true, `${theme}/${mode}: stale hidden selection is removed from the count`);
    await selection.getByRole('button', { name: 'Archive', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.library-selection[role=status]'));
    check(JSON.stringify(sent[1]?.keys) === JSON.stringify(['page:review-public']), `${theme}/${mode}: action excludes a selection masked after selection`);
    // Even reveal cannot select a source-redacted row marked private by the server.
    await page.goto(`${bench.base}/review-fixture.html?mode=${mode}&flag=1`);
    await page.locator('[data-key="page:review-public"]').waitFor();
    await page.getByRole('button', { name: 'Toggle private pages', exact: true }).click();
    check(await page.locator('[data-key="page:review-private"]').count() === 0, `${theme}/${mode}: reveal cannot expose a source-redacted row`);
    await page.getByRole('checkbox', { name: 'Select visible pages', exact: true }).check();
    await page.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Archive', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.library-selection[role=status]'));
    check(JSON.stringify(sent[2]?.keys) === JSON.stringify(['page:review-public']), `${theme}/${mode}: source-redacted rows never enter a bulk action`);
    await page.goto(`${bench.base}/review-fixture.html`);
    const select = page.getByRole('combobox', { name: 'Sample setting', exact: true }); await select.waitFor();
    await select.click(); await page.getByRole('option', { name: 'Delta', exact: true }).hover(); await page.getByRole('button', { name: 'Outside', exact: true }).click();
    check(await page.locator('[data-setting]').textContent() === 'a', `${theme}/${mode}: outside pointer preserves the selected value`);
    check(await page.locator('[data-changes]').textContent() === '0', `${theme}/${mode}: outside pointer never invokes onChange`);
    check(!await page.getByRole('listbox').isVisible(), `${theme}/${mode}: outside pointer closes the menu`);
    await select.click(); await page.getByRole('option', { name: 'Delta', exact: true }).click();
    check(await page.locator('[data-setting]').textContent() === 'd', `${theme}/${mode}: explicit pointer selection commits`);
    await select.press('Home'); await page.keyboard.press('Enter');
    check(await page.locator('[data-setting]').textContent() === 'a', `${theme}/${mode}: explicit keyboard selection commits`);
    await select.click(); await page.getByRole('option', { name: 'Delta', exact: true }).hover(); await page.keyboard.press('Escape');
    check(await page.locator('[data-setting]').textContent() === 'a', `${theme}/${mode}: Escape preserves selection`);
    await select.press('ArrowDown'); await select.press('ArrowDown'); await page.keyboard.press('Tab');
    check(await page.locator('[data-setting]').textContent() === 'c', `${theme}/${mode}: keyboard Tab still commits its explicit navigation`);
    await context.close();
  }
  check(errors.length === 0, 'no browser exceptions');
} finally { writeFileSync(join(out, 'report.json'), JSON.stringify({ checks, failures, errors }, null, 2)); await browser.close(); await bench.stop(); }
assert.deepEqual(failures, []); console.log(`Review regressions: ${checks} checks passed.`);
