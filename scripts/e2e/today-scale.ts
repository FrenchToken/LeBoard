import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, request, type Page } from 'playwright-core';
import { parisDay, parisTime } from '../../server/calendar-validation';
import type { CalendarEvent } from '../../shared/calendar';
import type { TodaySnapshot } from '../../shared/today';

/*
 * #553: Today's 24-hour line is compact (at most 64 px high, with the agents' lane) and linear, so the day fits the
 * width. A replay of the 17 Nov evening: four blocks in 75 minutes (18:43–20:00), now at 18:45, an empty morning, agents
 * at work. Synthetic titles only.
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-scale.ts --no-write -- --out <dir>
 * At 1291, 1440, 900 and 390 px, light and dark: the block is at most 64 px high; the one title above the bars is the
 * next row and is not cut on a wide window; hour numbers are at least 12 px, every hour on a wide window and every third
 * hour on a phone; the morning folds; now is marked; hover and keyboard focus show a bar's time and title in a tooltip;
 * a click opens the row; no sideways scroll; the window never moves.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const out = resolve(outAt >= 0 ? process.argv[outAt + 1] : '.local/e2e/today-scale');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));

const day = parisDay(new Date()), at = (time: string) => parisTime(day, time)!;
const event = (id: string, from: string, to: string, title: string): CalendarEvent => ({
  id: `board:${id}`, calendarId: 'board', source: 'board', title, start: at(from), end: at(to), allDay: false, due: null,
  type: null, state: 'planned', sourceState: null, link: null, revision: '1', editableBy: [], editableFields: [], reminders: [], externalLink: null,
  provenance: { sourceId: 'board', label: 'Board', observedAt: at('08:00'), conversationId: null, messageId: null, commandId: null },
} as CalendarEvent);
const EVENING = [
  event('decide', '18:43', '18:50', 'DECISIONS · write the sample review notes for the demo'),
  event('learn-a', '18:50', '19:10', 'LEARN · read the synthetic chapter on scales'),
  event('learn-b', '19:15', '19:45', 'LEARN · compute the sample exercises by hand'),
  event('plan', '19:45', '20:00', 'PLAN · sort the demo tasks for tomorrow'),
];
const client = await request.newContext({ baseURL: bench.base });
const real = await (await client.get('/api/today')).json() as TodaySnapshot;
await client.dispose();
const snapshot: TodaySnapshot = {
  ...real, visitThrough: null,
  today: { ...real.today, events: EVENING, available: true },
  workBoard: real.workBoard && { ...real.workBoard, due: [], late: [], older: [], done: [] },
  agentWork: [
    { ticketId: 'issue:51', title: 'Sample export retry', number: 51, private: false, periods: [{ from: at('00:00'), to: at('12:30') }] },
    { ticketId: 'issue:52', title: 'Synthetic scale review', number: 52, private: false, periods: [{ from: at('17:10'), to: at('18:40') }] },
  ],
};

const errors: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1291, 1440, 900, 390]) {
    bench.resetDisplay({ 'master-board.theme': theme });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce' });
    await context.clock.setFixedTime(new Date(at('18:45')));
    // tsx keeps function names with a `__name` helper that the page does not have.
    await context.addInitScript('globalThis.__name = (fn) => fn');
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`${theme}-${width}: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`${theme}-${width}: ${message.text()}`); });
    await page.route('**/api/today', route => route.fulfill({ json: snapshot }));
    await page.goto(bench.base);
    await page.evaluate(async () => { await document.fonts.ready; });
    const strip = page.locator('.today-clock');
    await strip.locator('.today-clock__bar').nth(3).waitFor();
    await page.waitForTimeout(250);
    const tag = `${theme}-${width}`;
    const box = (await strip.boundingBox())!;
    check(box.height <= 64.01, `${tag}: the line block is ${box.height} px high (at most 64)`);
    const m = await strip.evaluate(node => {
      const rect = (n: Element) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
      const line = node.querySelector('.today-clock__line')!;
      const next = node.querySelector<HTMLElement>('.today-clock__next');
      return {
        line: rect(line), scrollWidth: line.scrollWidth, clientWidth: line.clientWidth,
        next: next && { ...rect(next), text: next.textContent, cut: next.scrollWidth > next.clientWidth + 1, font: parseFloat(getComputedStyle(next).fontSize) },
        nextCount: node.querySelectorAll('.today-clock__next').length,
        bars: [...node.querySelectorAll('.today-clock__bar')].map(n => ({ label: n.getAttribute('aria-label'), ...rect(n) })),
        hours: [...node.querySelectorAll<HTMLElement>('.today-clock__hour:not(.is-quiet)')].map(n => ({ hour: Number(n.dataset.hour), ...rect(n), font: parseFloat(getComputedStyle(n).fontSize) })),
        fold: [...node.querySelectorAll<HTMLElement>('.today-clock__fold')].map(n => ({ label: n.dataset.fold, ...rect(n.firstElementChild!), width: rect(n).width })),
        nowTime: (() => { const n = node.querySelector('.today-clock__now-time')!; return { text: n.textContent, ...rect(n), weight: Number(getComputedStyle(n).fontWeight) }; })(),
        now: rect(node.querySelector('.today-clock__now')!),
        agents: node.querySelectorAll('.today-clock__work').length,
      };
    });
    // Four bars, each at least 6 px wide, inside the line.
    check(m.bars.length === 4, `${tag}: four bars`);
    for (const bar of m.bars) check(bar.width >= 6 - 0.01 && bar.left >= m.line.left - 0.5 && bar.right <= m.line.right + 0.5, `${tag}: bar "${bar.label}" is ${bar.width.toFixed(1)} px, inside the line`);
    // One title above the bars: the next row (18:50), inside the line, not cut on a wide window.
    check(m.nextCount === 1 && m.next!.text!.startsWith('18:50') && m.next!.text!.includes('LEARN · read the synthetic chapter on scales'), `${tag}: one title, the next row ("${m.next?.text}")`);
    check(m.next!.left >= m.line.left - 0.5 && m.next!.right <= m.line.right + 0.5 && m.next!.font >= 14, `${tag}: the title sits inside the line at ${m.next!.font} px`);
    if (width >= 900) check(!m.next!.cut, `${tag}: the title is not cut`);
    // Hour numbers: at least 12 px, quiet, no overlap with each other or the now time; every hour wide, every third hour narrow.
    for (const h of m.hours) check(h.font >= 12, `${tag}: hour ${h.hour} is ${h.font} px`);
    for (let i = 1; i < m.hours.length; i++) check(m.hours[i].left >= m.hours[i - 1].right - 0.5, `${tag}: hours ${m.hours[i - 1].hour} and ${m.hours[i].hour} do not overlap`);
    for (const h of m.hours) check(h.right <= m.nowTime.left + 0.5 || h.left >= m.nowTime.right - 0.5, `${tag}: hour ${h.hour} clears the now time`);
    if (width >= 900) check(m.hours.length >= 4, `${tag}: an hour number for each hour (${m.hours.length})`);
    else check(m.hours.length > 0 && m.hours.every(h => h.hour % 3 === 0), `${tag}: hour numbers every 3 hours (${m.hours.map(h => h.hour).join(' ')})`);
    // The empty morning folds and takes less than a quarter of the line; now is marked with its time, in bold.
    check(m.fold.length === 1 && m.fold[0].label === '00–17' && m.fold[0].width < 0.25 * m.line.width, `${tag}: the empty past folds to "00–17" (${m.fold[0]?.width.toFixed(0)} of ${m.line.width.toFixed(0)} px)`);
    check(m.nowTime.text === '18:45' && m.nowTime.weight >= 600, `${tag}: now is labelled 18:45, bold`);
    check(m.agents === 2, `${tag}: the agents' lane stays (two segments)`);
    // No sideways scroll, in the line or in the page.
    check(m.scrollWidth <= m.clientWidth + 1, `${tag}: the whole day fits the line (${m.scrollWidth} > ${m.clientWidth})`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${tag}: no page overflow`);
    check(await page.evaluate(() => scrollY) === 0, `${tag}: the window did not move on load`);
    await page.screenshot({ path: join(out, `today-scale-${tag}.png`) });
    await page.screenshot({ path: join(out, `today-scale-${tag}-strip.png`), clip: { x: box.x, y: box.y - 4, width: box.width, height: box.height + 8 } });

    // A real mouse hover on a bar: its time and title show in a small tooltip, inside the window.
    const target = strip.locator('.today-clock__bar').nth(2);
    check(!(await target.locator('.today-clock__tip').isVisible()), `${tag}: the tooltip is hidden at rest`);
    const bar = (await target.boundingBox())!;
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
    await target.locator('.today-clock__tip').waitFor({ state: 'visible' });
    const tip = (await target.locator('.today-clock__tip').boundingBox())!;
    check((await target.locator('.today-clock__tip').textContent()) === '19:15–19:45 · LEARN · compute the sample exercises by hand', `${tag}: tooltip text`);
    check(tip.x >= 0 && tip.x + tip.width <= width + 0.5 && tip.y >= 0, `${tag}: the tooltip is inside the window`);
    check(await target.getAttribute('title') === null, `${tag}: no title attribute on the bar`);
    check(await page.evaluate(() => scrollY) === 0, `${tag}: hover does not move the window`);
    if (theme === 'light' || width === 1291) await page.screenshot({ path: join(out, `today-scale-${tag}-hover.png`), clip: { x: 0, y: Math.max(0, tip.y - 6), width, height: box.height + (box.y - Math.max(0, tip.y - 6)) + 12 } });
    await page.mouse.move(width / 2, 700);
    await target.locator('.today-clock__tip').waitFor({ state: 'hidden' });
    // Keyboard focus shows the same tooltip.
    for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); if (await page.evaluate(() => document.activeElement?.classList.contains('today-clock__bar'))) break; }
    check(await page.evaluate(() => document.activeElement?.classList.contains('today-clock__bar')), `${tag}: a bar takes the keyboard focus`);
    check(await page.locator('.today-clock__bar:focus-visible .today-clock__tip').isVisible(), `${tag}: focus shows the tooltip`);
    await page.mouse.move(width / 2, 700);
    // A click opens the row.
    const open = (await strip.locator('.today-clock__bar').nth(1).boundingBox())!;
    await page.mouse.click(open.x + open.width / 2, open.y + open.height / 2);
    await page.locator('[data-task-peek]').waitFor();
    check((await page.locator('[data-task-peek]').innerText()).includes('LEARN · read the synthetic chapter on scales'), `${tag}: a click on a bar opens the row's peek`);
    await page.keyboard.press('Escape');

    // Resize: the line relays itself out without a window jump or a ResizeObserver loop.
    if (theme === 'light' && width === 1440) {
      for (const next of [900, 390, 1440]) {
        await page.setViewportSize({ width: next, height: 1000 });
        await page.waitForTimeout(150);
        check(await page.evaluate(() => scrollY) === 0, `resize ${next}: the window did not move`);
        check((await strip.boundingBox())!.height <= 64.01, `resize ${next}: still at most 64 px`);
      }
    }
    await context.close();
  }
  check(errors.length === 0, `no browser errors: ${errors.join(' | ')}`);
  console.log(`Today scale: ${checks} assertions passed; captures in ${out}.`);
} finally { await browser.close(); await bench.stop(); }
