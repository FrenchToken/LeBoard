import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { CalendarConnection, CalendarSnapshot } from '../../shared/calendar';
import type { TodaySnapshot } from '../../shared/today';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/calendar-permission.ts --no-write -- --out <dir>
// #330: a bridge without Calendar access (denied or not determined) says so on Today and on Calendar, with a link to the
// macOS Privacy › Calendars pane. The bridge state is a routed snapshot: the Board never opens the real bridge app here,
// Reconnect is intercepted, and the System Settings link is checked, never followed.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/calendar-permission');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';
const LINE = 'Allow calendar access in System Settings › Privacy › Calendars · Open System Settings · Reconnect';
const states: Record<'denied' | 'not-determined', CalendarConnection> = {
  denied: { state: 'denied', from: null, to: null, lastSyncedAt: null, error: 'EVENTKIT_ACCESS_DENIED' },
  'not-determined': { state: 'not-determined', from: null, to: null, lastSyncedAt: null, error: 'EVENTKIT_ACCESS_NOT_DETERMINED' },
};
const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  const client = await (await import('playwright-core')).request.newContext({ baseURL: bench.base });
  const today = await (await client.get('/api/today')).json() as TodaySnapshot;
  await client.dispose();
  // Nothing timed: without #322 this day read "Nothing timed today".
  const empty = (access: CalendarConnection): TodaySnapshot => ({ ...today, visitThrough: null, today: { ...today.today, events: [], access }, agentWork: [],
    workBoard: today.workBoard && { ...today.workBoard, due: [], late: [], older: [], done: [] } });

  async function open(width: number, path: string, access: CalendarConnection) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const connects: string[] = [];
    await page.route('**/api/today', route => route.fulfill({ json: empty(access) }));
    await page.route(url => url.pathname === '/api/calendar', async route => {
      const real = await route.fetch(); const snapshot = await real.json() as CalendarSnapshot;
      await route.fulfill({ json: { ...snapshot, eventKit: access } });
    });
    await page.route('**/api/calendar/connect', route => { connects.push(route.request().method()); return route.fulfill({ json: { ...access, state: 'connecting', error: null } }); });
    await page.goto(`${bench.base}${path}`);
    await page.evaluate(async () => { await document.fonts.ready; });
    return { context, page, connects };
  }
  const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

  for (const [name, access] of Object.entries(states)) for (const width of [1440, 390]) {
    // Today: the permission line replaces "Nothing timed today", with the Settings link and Reconnect.
    {
      const { context, page, connects } = await open(width, '/', access);
      const strip = page.locator('.today-clock');
      const line = strip.locator('[data-calendar-offline]');
      await line.waitFor();
      check((await line.textContent()) === LINE, `today ${name} ${width}: "${await line.textContent()}"`);
      check(await line.getAttribute('data-calendar-access') === name, `today ${name} ${width}: the state is on the line`);
      check(!(await strip.textContent())!.includes('Nothing timed today'), `today ${name} ${width}: not an empty day`);
      check(await noOverflow(page), `today ${name} ${width}: no page overflow`);
      const settings = line.getByRole('link', { name: 'Open System Settings' });
      check(await settings.getAttribute('href') === SETTINGS, `today ${name} ${width}: the link opens Privacy › Calendars`);
      if (width === 390) for (const target of [settings, line.getByRole('button', { name: 'Reconnect' })]) {
        const box = (await target.boundingBox())!;
        check(box.height >= 44, `today ${name} 390: target ${box.height}px tall`);
      }
      await page.screenshot({ path: join(out, `today-${name}-${width}.png`) });
      await page.screenshot({ path: join(out, `today-${name}-${width}-strip.png`), clip: { ...(await strip.boundingBox())! } });
      await line.getByRole('button', { name: 'Reconnect' }).click();
      await page.waitForTimeout(200);
      check(connects.length === 1 && connects[0] === 'POST', `today ${name} ${width}: Reconnect posts the Connect action once`);
      await context.close();
    }
    // Calendar: the same line above the grid.
    {
      const { context, page } = await open(width, '/calendrier', access);
      const line = page.locator('.cal__offline');
      await line.waitFor();
      check((await line.textContent()) === LINE, `calendar ${name} ${width}: "${await line.textContent()}"`);
      check(await line.getByRole('link').getAttribute('href') === SETTINGS, `calendar ${name} ${width}: the Settings link`);
      check(await noOverflow(page), `calendar ${name} ${width}: no page overflow`);
      await page.screenshot({ path: join(out, `calendar-${name}-${width}.png`) });
      await context.close();
    }
  }
  // Observer mode: the line stays, the links do not.
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/today', route => route.fulfill({ json: empty(states.denied) }));
    await page.goto(`${bench.base}/?observer=1`);
    const line = page.locator('.today-clock [data-calendar-offline]');
    await line.waitFor();
    check(await line.getByRole('button').count() === 0 && await line.getByRole('link').count() === 0, 'observer: no Settings link, no Reconnect');
    check((await line.textContent()) === 'Allow calendar access in System Settings › Privacy › Calendars', 'observer: the words only');
    await context.close();
  }
  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Calendar permission: ${checks} assertions passed; captures in ${out}.`);
} finally { await browser.close(); await bench.stop(); }
