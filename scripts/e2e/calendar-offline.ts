import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { CalendarConnection, CalendarSnapshot } from '../../shared/calendar';
import type { TodaySnapshot } from '../../shared/today';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/calendar-offline.ts --no-write -- --out <dir>
// #322: an offline Apple Calendar bridge says so on Today and on Calendar. The bridge state is a routed snapshot:
// the bench data never holds a connected bridge, so the Board never opens the real bridge app here, and Reconnect is intercepted.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/calendar-offline');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const offline: CalendarConnection = { state: 'unavailable', from: null, to: null, lastSyncedAt: '2026-11-04T22:59:00Z', error: 'EVENTKIT_BRIDGE_OFFLINE' };
const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  const client = await (await import('playwright-core')).request.newContext({ baseURL: bench.base });
  const today = await (await client.get('/api/today')).json() as TodaySnapshot;
  await client.dispose();
  // Nothing timed: without #322 this day read "Nothing timed today".
  const empty: TodaySnapshot = { ...today, visitThrough: null, today: { ...today.today, events: [], access: offline }, agentWork: [],
    workBoard: today.workBoard && { ...today.workBoard, due: [], late: [], older: [], done: [] } };

  async function open(width: number, path: string) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const connects: string[] = [];
    await page.route('**/api/today', route => route.fulfill({ json: empty }));
    await page.route(url => url.pathname === '/api/calendar', async route => {
      const real = await route.fetch(); const snapshot = await real.json() as CalendarSnapshot;
      await route.fulfill({ json: { ...snapshot, eventKit: offline } });
    });
    await page.route('**/api/calendar/connect', route => { connects.push(route.request().method()); return route.fulfill({ json: { ...offline, state: 'connecting', error: null } }); });
    await page.goto(`${bench.base}${path}`);
    await page.evaluate(async () => { await document.fonts.ready; });
    return { context, page, connects };
  }
  const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

  for (const width of [1440, 390]) {
    // Today: the offline line sits in the 24-hour strip (#478 part 2: the strip has no « Nothing timed today »), and Reconnect calls the Connect action.
    {
      const { context, page, connects } = await open(width, '/');
      const strip = page.locator('.today-clock');
      const line = strip.locator('[data-calendar-offline]');
      await line.waitFor();
      check((await line.textContent())!.startsWith('Calendar offline since 4 Nov · Reconnect'), `today ${width}: "${await line.textContent()}"`);
      check(await strip.locator('.today-clock__empty, .today-day__quiet').count() === 0, `today ${width}: no "Nothing timed today"`);
      check(!(await strip.textContent())!.includes('Nothing timed today'), `today ${width}: the empty-day words are gone`);
      check(await noOverflow(page), `today ${width}: no page overflow`);
      const button = line.getByRole('button', { name: 'Reconnect' });
      const box = (await button.boundingBox())!;
      if (width === 390) check(box.height >= 44, `today 390: Reconnect target ${box.height}px tall`);
      await page.screenshot({ path: join(out, `today-offline-${width}.png`) });
      await page.screenshot({ path: join(out, `today-offline-${width}-strip.png`), clip: { ...(await strip.boundingBox())! } });
      await button.click();
      await page.waitForTimeout(200);
      check(connects.length === 1 && connects[0] === 'POST', `today ${width}: Reconnect posts the Connect action once`);
      await context.close();
    }
    // Calendar: the same line above the grid.
    {
      const { context, page, connects } = await open(width, '/calendrier');
      const line = page.locator('.cal__offline');
      await line.waitFor();
      check((await line.textContent())!.startsWith('Calendar offline since 4 Nov · Reconnect'), `calendar ${width}: "${await line.textContent()}"`);
      check(await noOverflow(page), `calendar ${width}: no page overflow`);
      await page.screenshot({ path: join(out, `calendar-offline-${width}.png`) });
      await line.getByRole('button', { name: 'Reconnect' }).click();
      await page.waitForTimeout(200);
      check(connects.length === 1, `calendar ${width}: Reconnect posts the Connect action once`);
      await context.close();
    }
  }
  // Observer mode: the line stays, the button does not.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/today', route => route.fulfill({ json: empty }));
    await page.goto(`${bench.base}/?observer=1`);
    const line = page.locator('.today-clock [data-calendar-offline]');
    await line.waitFor();
    check(await line.getByRole('button').count() === 0, 'observer: no Reconnect button');
    await context.close();
  }
  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Calendar offline: ${checks} assertions passed; captures in ${out}.`);
} finally { await browser.close(); await bench.stop(); }
