import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

/*
 * The side assistant's chat and its eyes, in a real Chromium against a
 * synthetic Board (demo data, temporary home, its own port). Run after
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/assistant-sight.ts --no-write [--out <dir>]
 * Never the live Board on 47831, never its data directory.
 */

const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/assistant-sight');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); bench.demo = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service, base = bench.base;
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, headless: true });
const results: string[] = [];
const ok = (line: string) => { results.push(`ok - ${line}`); console.log(`ok - ${line}`); };
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // The panel opens on the side assistant, not on a main agent.
  await page.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('mb.assistant.recipient', 'assistant'); } catch { /* memory only */ } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${base}/agents`);
  await page.waitForSelector('#companion');
  await page.click('#companion');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, '0-opened.png') });
  const composer = page.locator('#companion textarea').first();
  await composer.waitFor();
  await composer.fill('Synthetic question: what is on this page?');
  await composer.press('Enter');
  await page.waitForSelector('#companion .cturn__bubble');
  await page.waitForFunction(() => document.querySelector('#companion .cturn__text')?.textContent?.includes('Demo reply'), null, { timeout: 15_000 });

  // 1. No line under the message: the receipts sit closed behind one small icon.
  const bubble = page.locator('#companion .cturn__you').first();
  assert.equal(await bubble.locator('.cturn__receipts').isVisible(), false);
  assert.equal(await bubble.locator('.creceipt').first().isVisible(), false);
  const clip = bubble.locator('.cattached > summary');
  assert.equal(await clip.count(), 1);
  const size = await clip.boundingBox();
  assert.ok(size && size.width <= 24 && size.height <= 24, `icon is small: ${JSON.stringify(size)}`);
  assert.equal((await clip.innerText()).trim(), '', 'the icon has no visible text');
  ok('no receipt line under the message, one small icon instead');
  await page.screenshot({ path: join(out, '1-chat-closed.png') });
  await clip.click();
  await bubble.locator('.creceipt--page').waitFor();
  ok('the icon reveals what was sent');
  await page.screenshot({ path: join(out, '2-chat-attached-open.png') });
  await clip.click();

  // 2. page_tree: numbered lines, without the assistant panel or typed text.
  await composer.fill('a private draft that must stay in the tab');
  const tree = await service.sight.look('synthetic', 'tree', null);
  const text = (tree.content[0] as { text: string }).text;
  assert.equal(tree.isError, undefined, text);
  assert.match(text, /^Page: \/agents/);
  assert.match(text, /\[1\] /);
  assert.doesNotMatch(text, /Synthetic question|private draft/);
  writeFileSync(join(out, '3-tree.txt'), text);
  ok(`page_tree returns ${text.split('\n').length} lines without the panel or the draft`);

  // 3. page_screenshot: a JPEG at most 1280 px, with an element outlined.
  const number = Number(text.match(/\[(\d+)\] link/)?.[1] ?? 1);
  const shot = await service.sight.look('synthetic', 'screenshot', number);
  assert.equal(shot.isError, undefined, JSON.stringify(shot.content.filter(block => block.type === 'text')));
  const image = shot.content[0] as { type: string; data: string; mimeType: string };
  assert.equal(image.type, 'image'); assert.equal(image.mimeType, 'image/jpeg');
  const bytes = Buffer.from(image.data, 'base64');
  assert.equal(bytes[0], 0xff); assert.equal(bytes[1], 0xd8);
  const dims = (shot.content[1] as { text: string }).text.match(/(\d+)×(\d+)/)!;
  assert.ok(Math.max(Number(dims[1]), Number(dims[2])) <= 1280, dims[0]);
  writeFileSync(join(out, '4-screenshot.jpg'), bytes);
  ok(`page_screenshot returns a ${dims[0]} JPEG of ${Math.round(bytes.length / 1024)} KB with element ${number} outlined`);

  // 4. page_point: an outline on the page.
  const pointed = await service.sight.look('synthetic', 'point', number);
  assert.equal(pointed.isError, undefined);
  await page.waitForSelector('.sight-point');
  await page.screenshot({ path: join(out, '5-point.png') });
  ok('page_point outlines the element on screen');

  // 5. Moving to the mail page during a capture sends no image.
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, ...args: Parameters<HTMLCanvasElement['toBlob']>) {
      setTimeout(() => original.apply(this, args), 800);
    };
  });
  const racing = service.sight.look('synthetic', 'screenshot', null);
  await page.waitForTimeout(300);
  await page.evaluate(() => { history.pushState(null, '', '/inbox?tab=mail'); window.dispatchEvent(new Event('master-board:navigate')); });
  const raced = await racing;
  assert.equal(raced.isError, true, JSON.stringify(raced.content.filter(block => block.type === 'text')));
  assert.ok(raced.content.every(block => block.type === 'text'));
  assert.match((raced.content[0] as { text: string }).text, /^Refused/);
  ok('moving to mail during a capture sends no image');

  // A round trip to mail and back during one capture sends no image either.
  await page.goto(`${base}/agents`);
  await page.waitForSelector('#companion');
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, ...args: Parameters<HTMLCanvasElement['toBlob']>) {
      setTimeout(() => original.apply(this, args), 1200);
    };
  });
  const roundTrip = service.sight.look('synthetic', 'screenshot', null);
  await page.waitForTimeout(250);
  await page.evaluate(() => { history.pushState(null, '', '/inbox?tab=mail'); window.dispatchEvent(new Event('master-board:navigate')); });
  await page.waitForTimeout(350);
  await page.evaluate(() => { history.pushState(null, '', '/agents'); window.dispatchEvent(new Event('master-board:navigate')); });
  const back = await roundTrip;
  assert.equal(back.isError, true, JSON.stringify(back.content.filter(block => block.type === 'text')));
  assert.ok(back.content.every(block => block.type === 'text'));
  ok('a round trip to mail during a capture sends no image');

  // 6. Mail and news pages refuse, and no pixels leave the tab.
  for (const path of ['/inbox?tab=mail', '/matin']) {
    await page.goto(`${base}${path}`);
    await page.waitForSelector('#companion');
    await page.waitForTimeout(400);
    for (const kind of ['tree', 'screenshot'] as const) {
      const refused = await service.sight.look('synthetic', kind, null);
      assert.equal(refused.isError, true, `${path} ${kind}`);
      assert.match((refused.content[0] as { text: string }).text, /^Refused/);
      assert.ok(refused.content.every(block => block.type === 'text'));
    }
    ok(`${path} refuses page_tree and page_screenshot`);
  }
  assert.deepEqual(errors, []);
  ok('no page errors');
} finally {
  await browser.close();
  service.sight.stop();
  await bench.stop();
}
console.log(`\n${results.length} checks passed. Captures in ${out}`);
