import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { SpendView } from '../../shared/usage-spend';
import { notConnectedSpend, okSpend } from '../../tests/spend-fixture';

// #555 slice 3: the Spend block on /usage. Synthetic Board only; the T3 answer is a fixture served by the browser,
// so nothing reaches a T3 server. Run through scripts/chat-bench/run.ts --script with --no-write.
// `--avant` captures the same crop on a build without the block (base commit), with no assertion on it.
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || home !== process.env.MASTER_BOARD_DATA_DIR || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use the guarded chat-bench launcher.');
}
const at = process.argv.indexOf('--out');
const out = resolve(at >= 0 ? process.argv[at + 1] : '.local/e2e/usage-spend-555');
const avant = process.argv.includes('--avant');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); bench.demo = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function hourSpend(): SpendView {
  const base = okSpend(today, 2);
  const now = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const series = Array.from({ length: 30 }, (_, i) => {
    const hourStart = new Date(now - (29 - i) * 3_600_000).toISOString();
    const c = (i * 7) % 23, x = (i * 5) % 11;
    return { day: today, hourStart, costUsd: c + x, tokens: 1, byProvider: { claude: { costUsd: c, tokens: 1 }, codex: { costUsd: x, tokens: 1 }, other: { costUsd: 0, tokens: 0 } } };
  });
  const claude = series.reduce((acc, p) => acc + p.byProvider.claude.costUsd, 0), codex = series.reduce((acc, p) => acc + p.byProvider.codex.costUsd, 0);
  return { ...base, window: { ...base.window, resolution: 'hour' }, series, totals: { ...base.totals!, costUsd: claude + codex },
    providers: base.providers.map(row => ({ ...row, costUsd: row.provider === 'claude' ? claude : codex })) };
}

type Case = 'not-connected' | 'ok' | 'warnings';
const answer = (kind: Case, url: string): SpendView => {
  const hourly = new URL(url).searchParams.get('resolution') === 'hour';
  if (kind === 'not-connected') return notConnectedSpend(today);
  if (hourly) return hourSpend();
  return kind === 'warnings' ? okSpend(today, 14, { skippedBuckets: 2, refreshing: true }) : okSpend(today);
};

/**
 * The crop: from the Today / Last 14 days figures to the end of « Tokens by model », the same on both builds.
 * The page scrolls inside `.view--scroll`, so the window grows to hold the crop (same width), then shrinks back.
 */
async function capture(page: Page, path: string, width: number) {
  await page.evaluate(() => { document.querySelector('.view--scroll.stats')!.scrollTop = 0; });
  const need = await page.evaluate(() => document.querySelector('[aria-labelledby="stats-models"]')!.getBoundingClientRect().bottom + 24);
  await page.setViewportSize({ width, height: Math.min(8000, Math.max(1000, Math.ceil(need))) });
  await page.waitForTimeout(150);
  const clip = await page.evaluate(() => {
    const top = document.querySelector('.stats__summary')!.getBoundingClientRect();
    const bottom = document.querySelector('[aria-labelledby="stats-models"]')!.getBoundingClientRect();
    const inner = document.querySelector('.stats__inner')!.getBoundingClientRect();
    return { x: Math.max(0, inner.left), y: Math.max(0, top.top - 12), width: Math.min(inner.width, innerWidth - Math.max(0, inner.left)), height: bottom.bottom + 12 - Math.max(0, top.top - 12) };
  });
  await page.screenshot({ path, clip });
  await page.setViewportSize({ width, height: 1000 });
}

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
const shots: string[] = [];
try {
  const cases: Case[] = avant ? ['not-connected'] : ['not-connected', 'ok', 'warnings'];
  for (const kind of cases) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 900]) {
    if (kind === 'warnings' && (theme === 'dark' || width === 900)) continue;
    bench.resetDisplay();
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme } });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(() => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const spendCalls: string[] = [];
    // `not-connected` uses the bench's own route (no token, so no T3 call); the other cases serve the fixture.
    if (kind !== 'not-connected') await context.route('**/api/usage/spend?*', route => { spendCalls.push(route.request().url()); return route.fulfill({ json: answer(kind, route.request().url()) }); });
    else page.on('request', request => { if (request.url().includes('/api/usage/spend')) spendCalls.push(request.url()); });
    await page.goto(`${bench.base}/usage`);
    await page.locator('[aria-labelledby="stats-models"] table').waitFor();
    const name = `${avant ? 'avant' : 'apres'}-${kind}-${width}-${theme}`;
    if (!avant) {
      await page.locator('.spend').waitFor();
      if (kind === 'not-connected') await page.getByText('Dollars appear once the Board is connected to T3 Code.').waitFor();
      else await page.locator('.spend__chart svg').waitFor();
    }
    await capture(page, join(out, `${name}.png`), width);
    shots.push(`${name}.png`);
    if (avant) { await context.close(); continue; }

    // Shared checks: the page fits, the spend text is at least 14 px, the block sits between the figures and the tables.
    assert.deepEqual(await page.locator('.view--scroll').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.className)), [], 'no sideways scroll');
    const small = await page.locator('.spend').evaluate(root => [...root.querySelectorAll<HTMLElement>('p, span, b, strong, button, li, text')]
      .filter(node => node.textContent?.trim() && node.getClientRects().length && parseFloat(getComputedStyle(node).fontSize) < 14).map(node => node.textContent!.trim().slice(0, 40)));
    assert.deepEqual(small, [], 'no spend text under 14 px');
    const order = await page.evaluate(() => ['.stats__summary', '.spend', '[aria-labelledby="stats-models"]']
      .map(selector => document.querySelector(selector)!.getBoundingClientRect().top));
    assert.ok(order[0] < order[1] && order[1] < order[2], 'Spend sits under the figures and above Tokens by model');
    assert.ok(spendCalls.length >= 1 && spendCalls.every(url => /days=14&resolution=day/.test(url)), `spend read for the page period: ${spendCalls.join(' ')}`);

    const heads = await page.locator('[aria-labelledby="stats-models"] thead th').allInnerTexts();
    if (kind === 'not-connected') {
      assert.equal(heads.includes('Cost'), false, 'not-connected keeps the model table as it is');
      assert.equal(await page.locator('.spend').getByText('$').count(), 0, 'no dollar value');
    } else {
      assert.deepEqual(heads.slice(0, 3), ['Model', 'Cost', 'Output'], 'one Cost column, no Price source column');
      assert.equal(heads.includes('Price source'), false);
      assert.match(await page.locator('[aria-labelledby="stats-models"] tbody tr').first().locator('td.utable__cost').innerText(), /^\$[\d,]+\s+From rates/);
      if (width >= 1440) {
        // Every column that was visible before stays visible: the table does not scroll sideways.
        const wrap = await page.locator('[aria-labelledby="stats-models"] .utable-wrap').evaluate(node => [node.scrollWidth, node.clientWidth]);
        assert.ok(wrap[0] <= wrap[1], `Tokens by model fits at ${width} px: ${wrap[0]} > ${wrap[1]}`);
        assert.ok(await page.locator('[aria-labelledby="stats-models"] thead th').last().evaluate(node => {
          const cell = node.getBoundingClientRect(), frame = node.closest('.utable-wrap')!.getBoundingClientRect();
          return cell.right <= frame.right + 0.5;
        }), 'Total observed in view');
      }
      assert.equal(await page.locator('.spend__chart svg > g').count() >= 14 + 5, true, 'one bar group per day, plus the grid');
      if (kind === 'warnings') {
        await page.getByText('2 usage rows from T3 Code could not be read').waitFor();
        await page.locator('.spend__head .tag').getByText('Calculating').waitFor();
        // One re-read, a few seconds later, never a loop.
        await page.waitForTimeout(6_500);
        assert.equal(spendCalls.filter(url => url.includes('resolution=day')).length, 2, `one re-read: ${spendCalls.length}`);
        await page.waitForTimeout(6_000);
        assert.equal(spendCalls.filter(url => url.includes('resolution=day')).length, 2, 'no second re-read');
      } else {
        // The Day / Hour switch: the window does not scroll, the button stays under the pointer.
        await page.locator('.spend').scrollIntoViewIfNeeded();
        const before = await page.evaluate(() => document.querySelector('.view--scroll.stats')!.scrollTop);
        const box = await page.locator('.spend').getByRole('radio', { name: 'Hour', exact: true }).boundingBox();
        await page.locator('.spend').getByRole('radio', { name: 'Hour', exact: true }).click();
        await page.getByText('Spend · last 2 days, by hour').waitFor();
        await page.locator('.spend__chart svg').waitFor();
        assert.equal(await page.evaluate(() => document.querySelector('.view--scroll.stats')!.scrollTop), before, 'no scroll on the switch');
        assert.deepEqual(await page.locator('.spend').getByRole('radio', { name: 'Hour', exact: true }).boundingBox(), box, 'the switch does not move');
        assert.ok(spendCalls.some(url => /days=2&resolution=hour/.test(url)), 'hour reads its own window');
        await capture(page, join(out, `apres-ok-hour-${width}-${theme}.png`), width);
        shots.push(`apres-ok-hour-${width}-${theme}.png`);
        await page.locator('.spend').getByRole('radio', { name: 'Day', exact: true }).click();
        await page.getByText('Spend · last 14 days').waitFor();
        // A picked day: the Cost cells show a dash and one note, never the period's amount.
        await page.locator('.chart__day').last().click();
        await page.getByText('Cost is shown for the whole period only').waitFor();
        assert.deepEqual(await page.locator('[aria-labelledby="stats-models"] td.utable__cost').allInnerTexts(), ['—', '—']);
        await page.locator('.chart__day').last().click();
        await page.locator('[aria-labelledby="stats-models"] td.utable__cost .spend-pill').first().waitFor();
      }
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log(`PASS ${avant ? 'Avant captures' : 'Spend block states, order, sizes, switch and one re-read'}: ${shots.join(', ')} in ${out}`);
} finally { await browser.close(); await bench.stop(); }
