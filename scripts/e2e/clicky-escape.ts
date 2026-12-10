import assert from 'node:assert/strict';
import { PAGE_NOTES } from '../../server/page-notes-script';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

const bench = new Bench();
await bench.listen(process.env.CHAT_BENCH_DIST!);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.goto(bench.base);
  const launcher = page.locator('[data-guide-id="clicky-launcher"]');
  const input = page.locator('.clicky-spot__input');
  await launcher.click();
  await input.waitFor();
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-guide-id') === 'clicky-launcher');

  await launcher.click();
  await page.locator('.nv-bell__button:visible').click();
  const notifications = page.locator('.nv-bell__panel');
  await notifications.waitFor();
  await page.keyboard.press('Escape');
  await notifications.waitFor({ state: 'hidden' });
  assert.equal(await input.isVisible(), true);
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });

  const quote = 'Segmented mirror grating spectrum detector thermal aperture';
  const mark = (text: string) => page.evaluate(q => window.__mbClickyStudio.markText({ text: q, keepPrevious: false }), text);
  await page.evaluate(q => {
    const paragraph = document.createElement('p');
    paragraph.id = 'quote-fixture';
    paragraph.textContent = q;
    document.querySelector('main')!.prepend(paragraph);
  }, quote);
  assert.equal((await mark(quote)).via, 'dom');
  assert.equal((await mark(quote + ' XYZ')).ok, false);
  await page.locator('#quote-fixture').evaluate(el => el.remove());

  await page.evaluate(async ({ quote, script }) => {
    const frame = document.createElement('iframe');
    frame.className = 'pages-frame';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.srcdoc = '<p>' + quote + '</p>' + script;
    const ready = new Promise<void>(resolve => { frame.onload = () => resolve(); });
    document.body.prepend(frame);
    await ready;
  }, { quote, script: PAGE_NOTES });
  assert.equal((await mark(quote)).via, 'iframe');
  assert.equal((await mark(quote + ' XYZ')).ok, false);
  assert.equal(await page.frameLocator('iframe.pages-frame').locator('[data-mb-ink-group]').count(), 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await launcher.click();
  await input.fill('A mobile draft');
  assert.equal(await input.evaluate(el => getComputedStyle(el).fontSize), '16px');
  await page.locator('.clicky-spot-wrap').evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
  });
  for (const action of await page.locator('.clicky-spot button:visible').all()) {
    const box = await action.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, JSON.stringify({ label: await action.getAttribute('aria-label'), box }));
  }
  await page.goto(bench.base + '/?observer=1');
  await launcher.waitFor();
  assert.equal(await launcher.isDisabled(), true);
  await page.keyboard.press('Alt+Space');
  assert.equal(await launcher.getAttribute('aria-expanded'), 'false');
} finally {
  await browser.close();
  await bench.stop();
}
