import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { CompanionCreateInput } from '../../shared/companion';

/*
 * Run only through the guarded bench:
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/assistant-page-capture.ts --no-write
 * Synthetic data, a temporary home, a random loopback port, no native jobs or real Keychain.
 */
const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && home === process.env.HOME && process.env.MASTER_BOARD_NO_JOBS === '1', 'Use the guarded bench');
const out = resolve('.local/e2e/assistant-page-capture');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); bench.demo = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service, base = bench.base;
let browser: Browser | undefined;
let broadcasts = 0;
const stopCounting = service.sight.subscribe(() => { broadcasts++; });
const errors: string[] = [];

const isSend = (url: string) => /\/api\/companion\/conversations(?:\/[^/]+\/messages)?$/.test(new URL(url).pathname);
async function send(page: Page, text: string) {
  const outgoing = page.waitForRequest(request => request.method() === 'POST' && isSend(request.url()));
  const composer = page.locator('#companion .ccompose__input');
  await composer.fill(text);
  await composer.press('Enter');
  const request = await outgoing;
  const input = request.postDataJSON() as CompanionCreateInput;
  await page.locator('#companion .cturn__you').filter({ hasText: text }).waitFor();
  await page.waitForFunction(() => !document.querySelector('#companion .cturn--preparing, #companion .cturn--running'));
  return input;
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, headless: true,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    bench.resetDisplay();
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'en-GB' });
    await context.addInitScript(theme => {
      if (window !== window.top) return;
      localStorage.setItem('master-board.theme', theme);
      localStorage.setItem('master-board.locale', 'en');
      localStorage.setItem('mb.assistant.recipient', 'assistant');
      if (!localStorage.getItem('master-board:companion')) localStorage.setItem('master-board:companion', JSON.stringify({ open: true, lastProvider: 'codex' }));
    }, theme);
    const a = await context.newPage();
    a.on('pageerror', error => errors.push(String(error)));
    await a.goto(`${base}/tickets`);
    await a.locator('#companion .ccompose__input').waitFor();
    await a.locator('#companion .ccompose__input').fill('Synthetic draft');
    assert.equal(await a.locator('#companion .ccompose .cchip-ctx:not(.is-subject):not(.is-offer)').count(), 0);
    assert.equal(await a.locator('#companion .ccompose').getByText(/not sent|non envoyée/i).count(), 0);
    await a.screenshot({ path: join(out, `${theme}-${width}-composer.png`) });

    // A second tab is ready to answer a broadcast immediately. Send must still use A's page only.
    const b = await context.newPage();
    await b.goto(`${base}/usage`);
    const input = await send(a, `Synthetic message ${theme} ${width}`);
    assert.equal(input.capture?.url, `${base}/tickets`);
    assert.ok(input.capture?.image, 'The sender captured its main pane');
    assert.equal(broadcasts, 0, 'Send never asks another tab');
    const bubble = a.locator('#companion .cturn__you').last();
    await bubble.locator('.ccapture__open').click();
    const preview = a.locator('dialog[open] .ccapture__image');
    assert.equal(await preview.getAttribute('src'), `data:image/jpeg;base64,${input.capture!.image!.data}`);
    assert.ok(await a.locator('dialog[open]').innerText().then(text => text.includes(input.capture!.url) && text.includes(input.capture!.at)));
    await a.screenshot({ path: join(out, `${theme}-${width}-sent-image.png`) });
    await a.keyboard.press('Escape');
    await a.reload();
    await a.locator('#companion .cturn__you .ccapture__open').last().click();
    assert.equal(await a.locator('dialog[open] .ccapture__image').getAttribute('src'), `data:image/jpeg;base64,${input.capture!.image!.data}`);
    await a.keyboard.press('Escape');
    await b.close();

    // Navigate to mail while the encoder is still busy. The frozen URL stays, but no image leaves.
    await a.evaluate(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args: Parameters<HTMLCanvasElement['toBlob']>) {
        (window as any).__captureStarted = true;
        setTimeout(() => original.apply(this, args), 600);
      };
    });
    const racing = send(a, `Synthetic mail race ${theme} ${width}`);
    await a.waitForFunction(() => (window as any).__captureStarted === true);
    await a.evaluate(() => {
      history.pushState(null, '', '/inbox?tab=mail');
      window.dispatchEvent(new Event('master-board:navigate'));
    });
    const raced = await racing;
    assert.equal(raced.capture?.url, `${base}/tickets`);
    assert.equal(raced.capture?.image, undefined);
    assert.equal(raced.capture?.notCaptured, 'mail');
    await a.locator('#companion .cturn__you').last().getByText(/Page not captured \(mail\)|Page non capturée \(mail\)/).waitFor();
    await a.screenshot({ path: join(out, `${theme}-${width}-mail-not-captured.png`) });
    await context.close();
    console.log(`ok - ${theme} ${width}: no page chip, sending tab only, exact image after reload, mail race refused`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  stopCounting(); service.sight.stop();
  await service.companion.shutdown(); await service.continuations.shutdown();
  await bench.stop();
}
