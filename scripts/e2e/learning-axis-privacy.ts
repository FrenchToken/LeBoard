import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { LibraryTreeView } from '../../shared/library';
import { PrivateWordsFile } from '../../server/private-words';
import { demoLearning } from '../../server/personal';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || !process.env.MASTER_BOARD_NO_JOBS) throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--capture-before');
const shots = resolve(import.meta.dirname, '../../.local/e2e/privacy-151/learning-axis', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
new PrivateWordsFile(home).write({ words: ["Zorbax"], phrases: [], allow: [] });
const fixture: LibraryTreeView = {
  revision: 'a'.repeat(64), aliases: {}, diagnostics: [],
  tree: { schema: 'board.library-tree/1', axes: [
    { id: 'synthetic-private', label: { en: "Zorbax preparation", fr: "Préparation Zorbax" }, competences: ['core:agents'] },
    { id: 'synthetic-public', label: { en: 'Synthetic engineering', fr: 'Ingénierie synthétique' }, competences: ['core:python'] },
    { id: 'synthetic-evals', label: { en: 'Synthetic evaluation', fr: 'Évaluation synthétique' }, competences: ['core:evals'] },
  ], topics: [] },
};
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(join(resolve(import.meta.dirname, '../..'), process.env.CHAT_BENCH_DIST!));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
let checks = 0;
async function privateInDom(page: Page) {
  return page.evaluate(() => {
    const values = [document.title, document.body.textContent ?? ''];
    for (const element of document.body.querySelectorAll('*')) for (const attribute of element.attributes) values.push(attribute.value);
    for (const field of document.querySelectorAll('input,textarea,select')) values.push((field as HTMLInputElement).value);
    return values.some(value => /Zorbax/i.test(value));
  });
}
try {
  for (const mode of before ? ['observer'] as const : ['default', 'observer', 'revealed'] as const) {
    for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 960 }, colorScheme: theme, locale: 'en-US' });
      await context.addInitScript(({ mode, theme }) => {
        localStorage.setItem('master-board.theme', theme);
        localStorage.setItem('master-board.locale', 'en');
        // #478: 'default' is his stored Hide (nothing stored now shows his own private items).
        localStorage.setItem('mb.showPrivate', mode === 'default' ? '0' : '1');
      }, { mode, theme });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' && url.port !== '47831' ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/library/tree', route => route.fulfill({ json: fixture }));
      await page.route('**/api/learning', route => route.fulfill({ json: demoLearning() }));
      await page.goto(`${bench.base}/apprendre/progres${mode === 'observer' ? '?observer=1' : ''}`);
      await page.locator('.paxis__name').first().waitFor();
      await page.waitForTimeout(350);
      const tree = await page.locator('.ap__tree').textContent();
      const axes = await page.locator('.paxis__name').allTextContents();
      const visible = before || mode === 'revealed';
      assert.equal(await privateInDom(page), visible, `${mode} ${theme} ${width}: private text in the complete DOM`); checks++;
      assert.equal(tree?.includes("Zorbax preparation"), visible, 'the library tree follows privacy'); checks++;
      assert.equal(axes.some(label => label.includes("Zorbax preparation")), visible, 'the supplied learning axes follow privacy'); checks++;
      assert.ok(tree?.includes('Synthetic engineering') && axes.includes('Synthetic engineering'), 'public axes still reach both surfaces'); checks++;
      assert.deepEqual(errors, [], 'no JavaScript errors'); checks++;
      if (mode === 'observer') await page.screenshot({ path: join(shots, `${theme}-${width}.png`), fullPage: true });
      await context.close();
    }
  }
  console.error(`learning axis privacy: ${checks} checks passed${before ? ' (defect reproduced)' : ''}`);
} finally { await browser.close(); await bench.stop(); }
