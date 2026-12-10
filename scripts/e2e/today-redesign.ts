import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { parisDay, parisTime } from '../../server/calendar-validation';

// Synthetic data only. The existing guard owns the temporary HOME, server and browser.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const day = parisDay(new Date()), at = (time: string) => parisTime(day, time);
const coach = join(home, 'Regie/learning/coach'); mkdirSync(coach, { recursive: true });
writeFileSync(join(coach, 'projects.json'), JSON.stringify({ v: 1, revision: 'synthetic-1', updatedAt: new Date().toISOString(), projects: [{
  id: 'garden', title: 'Garden sensor', horizon: 'weekend', start: day, end: day, tags: ['learning'], status: 'active', why: 'Compare two sensor readings.', next: 'predict',
  steps: [{ id: 'predict', title: 'Predict the next sensor reading', owner: 'owner', state: 'open', slot: null, evidence: null, doneAt: null },
    { id: 'check', title: 'Check the prediction', owner: 'agent', state: 'open', slot: null, evidence: null, doneAt: null }],
}] }));
bench.service.calendar.create({ requestId: randomUUID(), item: { title: 'Synthetic planning call', start: at('10:00'), end: at('10:30'), allDay: false, due: null, type: 'pro', link: null }, reminders: [] });
bench.service.workflows.calendarSchedules = async () => [
  { id: 'synthetic-reader', title: 'Synthetic reader', rules: ['FREQ=DAILY;BYHOUR=03;BYMINUTE=0'] },
  { id: 'synthetic-recall', title: 'Synthetic recall', rules: ['FREQ=DAILY;BYHOUR=23;BYMINUTE=0'] },
];
bench.service.workflows.calendarRuns = async () => [{ routineId: 'synthetic-reader', name: 'Synthetic reader', runId: 'reader-1',
  startedAt: at('03:00'), finishedAt: at('03:10'), scheduledFor: at('03:00'), day, outcome: 'failed', outputUrl: '/workflows/synthetic-reader', cause: 'SYNTHETIC_FAILURE' }];
const settings = bench.service.calendar.store.settings();
bench.service.calendar.settings({ expectedVersion: settings.version, calendars: [{ id: 'routine', enabled: true, agentAccess: 'titles' }] });
// #467: every night item names the Board page it comes from (a synthetic one here).
bench.service.pages.publish({ id: 'garden-guide', title: 'Garden guide', project: 'none', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>Synthetic.</p></body></html>' } as never, { provider: 'claude', sessionId: randomUUID(), path: null } as never);
bench.service.nightBlocks.write({ requestId: randomUUID(), day, items: [
  { id: 'choice', ask: 'Which reading is larger?', format: 'choice', options: [{ id: 'a', text: 'Ten' }, { id: 'b', text: 'Twenty' }], key: 'b', notion: 'comparison', source: 'garden-guide', ref: '/artifacts/garden-guide', minutes: 2, explanation: 'Twenty is larger than ten.' },
  { id: 'number', ask: 'How many sensors are in three pairs?', format: 'number', key: '6', notion: 'counting', source: 'garden-guide', ref: '/artifacts/garden-guide', minutes: 2 },
  { id: 'short', ask: 'Why compare repeated readings?', format: 'short', key: 'To detect changes.', notion: 'measurement', source: 'garden-guide', ref: '/artifacts/garden-guide', minutes: 2 },
] }, { provider: 'claude', sessionId: randomUUID() });
const out = resolve('output/playwright/page-today'); mkdirSync(out, { recursive: true });
const errors: string[] = [];
const rows: string[] = [];
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function shot(page: Page, name: string) { await page.evaluate(async () => {
  await document.fonts.ready;
  await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
}); await page.screenshot({ path: join(out, `${name}.png`) }); }
async function layout(page: Page, selector: string) {
  const result = await page.locator(selector).first().evaluate(root => {
    let smallest = Infinity, label = '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const element = text.parentElement;
      if (!element || !text.textContent?.trim() || !element.getClientRects().length || element.closest('[hidden], [aria-hidden="true"], .sr-only, script, style')) continue;
      const style = getComputedStyle(element); if (style.visibility === 'hidden') continue;
      const size = parseFloat(style.fontSize);
      if (size < smallest) { smallest = size; label = element.className; }
    }
    return { smallest, label, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  check(!result.overflow, 'no page overflow');
  check(result.smallest >= 14, `font minimum: ${result.smallest}px on ${result.label}`);
}
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
try {
  if (!process.argv.includes('--interactions')) for (const shape of ['square', 'soft']) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    // Display choices (Today layout, Calendar run view) live on the server: each combination starts from the defaults.
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': shape });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(shape => localStorage.setItem('master-board:shape', shape), shape);
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await page.goto(bench.base);
    await page.locator('.focus-band').waitFor(); await page.locator('[data-day-list]').waitFor();
    const suffix = `${shape}-${theme}-${width}`;
    if (!baseline) {
      await page.locator('[data-review-item]').first().waitFor();
      // #478 part 2: the switch is « List / Agenda »; List is the default.
      check(await page.getByRole('radio', { name: 'List', exact: true }).getAttribute('aria-checked') === 'true', 'List is the new browser default');
      check(await page.locator('[data-review-item]').count() === 3, 'all review questions appear by default');
      check(await page.locator('#night-block').getByRole('button', { name: 'Send', exact: true }).count() === 1, 'one Send for the block');
      check(await page.locator('.focus-band__steps').count() === 0, 'Focus starts with only the next step');
      check(await page.locator('.today-zones select').count() === 0, 'no native selects on Today');
      await layout(page, '.today-zones');
    }
    await shot(page, `${baseline ? 'before' : 'after'}-today-${suffix}`);
    if (!baseline) {
      await page.locator('#night-block').screenshot({ path: join(out, `after-review-all-${suffix}.png`) });
      // #478 part 2: « Reading column » and « Two panes » left (the owner's yes on the card of 19 Nov); Agenda keeps the strip.
      for (const [name, cls] of [['Agenda', 'agenda']] as const) {
        await page.getByRole('radio', { name, exact: true }).click();
        await page.waitForFunction(cls => !!document.querySelector(`.today-layout--${cls}`), cls);
        check(await page.locator('[data-today-strip]').count() === 1 && await page.locator('[data-day-agenda]').count() === 1, `${name} shows the day by hour, under the strip`);
        await layout(page, '.today-zones');
        await page.locator('.view--scroll').evaluate(node => node.scrollTop = 0);
        await shot(page, `after-today-${cls}-${suffix}`);
        await page.reload(); await page.locator(`.today-layout--${cls}`).waitFor();
        check(await page.getByRole('radio', { name, exact: true }).getAttribute('aria-checked') === 'true', `${name} survives reload`);
      }
      await page.getByRole('radio', { name: 'List', exact: true }).click();
      await page.locator('.today-layout--list').waitFor();
      await page.reload(); await page.locator('[data-review-item]').first().waitFor();
      check(await page.locator('.today-layout--list [data-today-strip]').count() === 1, 'Today view survives reload');
      await page.getByRole('radio', { name: 'One at a time', exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-review-item]').length === 1);
      await page.locator('#night-block').screenshot({ path: join(out, `after-review-one-${suffix}.png`) });
      await page.reload(); await page.locator('[data-review-item]').first().waitFor();
      check(await page.locator('[data-review-item]').count() === 1, 'review view survives reload');
    }
    await page.goto(`${bench.base}/calendrier?vue=jour&date=${day}`);
    await page.locator('.fc-event').first().waitFor();
    if (!baseline) {
      check(await page.getByRole('radio', { name: 'Each run', exact: true }).getAttribute('aria-checked') === 'true', 'each run is the Calendar default');
      // Since #192 the day's runs sit in the routine rail beside the grid, one row per routine, not as grid events.
      check(await page.locator('.cal-routine-row').count() > 0, 'routine events are present');
      const failed = page.locator('.cal-routine-row').filter({ hasText: 'Synthetic reader' }).first();
      check((await failed.textContent())!.includes('Failed'), 'a failed routine says Failed');
      await failed.click();
      await page.locator('.cal-routine-facts').first().waitFor();
      check(await page.locator('.cal__panel').getByRole('link', { name: 'Open output', exact: true }).getAttribute('href') === '/workflows/synthetic-reader', 'detail has its actual output link');
      await page.locator('.cal__panel').getByRole('button', { name: 'Close', exact: true }).click();
    }
    await page.locator('.fc-scroller').evaluateAll(nodes => nodes.forEach(node => node.scrollTop = 0));
    await shot(page, `${baseline ? 'before' : 'after'}-calendar-${suffix}`);
    if (!baseline) {
      await page.getByRole('radio', { name: 'One Night event', exact: true }).click();
      await page.locator('.cal-ev--night').first().waitFor();
      check(await page.locator('.cal-ev--routine').count() === 0, 'Night view groups runs without duplicate events');
      await page.locator('.fc-scroller').evaluateAll(nodes => nodes.forEach(node => node.scrollTop = 0));
      await shot(page, `after-calendar-night-${suffix}`);
      await page.locator('.cal-ev--night').first().click();
      await page.locator('.cal-night-panel').waitFor();
      check(await page.locator('.cal-night-runs li').count() > 0, 'Night expands to its actual runs');
      await layout(page, '.cal-night-panel');
      await shot(page, `after-calendar-night-detail-${suffix}`);
      await page.reload(); await page.locator('.cal-ev--night').first().waitFor();
      check(await page.getByRole('radio', { name: 'One Night event', exact: true }).getAttribute('aria-checked') === 'true', 'routine view survives reload');
      rows.push(suffix);
    }
    await context.close();
  }
  if (!baseline) await interactions();
  check(errors.length === 0, `browser errors: ${errors.join('; ')}`);
} finally { await browser.close(); await bench.stop(); }
writeFileSync(join(out, `${baseline ? 'before' : 'after'}-report.json`), JSON.stringify({ checks, rows, errors }, null, 2));
console.log(`Today redesign: ${checks} checks, ${errors.length} browser errors. Screenshots: ${out}`);

async function interactions() {
  // Playwright's recorder also lives under the guard's temporary HOME.
  const require = createRequire(import.meta.url);
  const registry = require(resolve('node_modules/playwright-core/lib/coreBundle.js')).registry.registry;
  const ffmpeg = registry.findExecutable('ffmpeg').executablePath() as string;
  if (!ffmpeg.startsWith(home!)) throw Error('Recorder escaped the temporary HOME');
  if (!existsSync(ffmpeg)) {
    const system = ['/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync);
    if (!system) throw Error('Install ffmpeg to capture the synthetic UI recording');
    mkdirSync(dirname(ffmpeg), { recursive: true }); symlinkSync(system, ffmpeg);
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, recordVideo: { dir: join(out, 'recording'), size: { width: 1440, height: 1000 } } });
  await context.addInitScript(() => window.addEventListener('DOMContentLoaded', () => {
    const label = document.createElement('div'); label.textContent = 'Synthetic data · Today and Calendar';
    label.style.cssText = 'position:fixed;bottom:8px;left:260px;z-index:99999;padding:6px 12px;background:#1c1c1e;color:white;font:14px system-ui;pointer-events:none';
    document.body.append(label);
  }));
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(bench.base); await page.locator('[data-review-item="choice"]').waitFor();
  const review = page.locator('#night-block');
  const requests: Record<string, unknown>[] = [];
  let interrupt = true;
  await page.route('**/api/night-block/*/answer', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    if (body.itemId === 'number' && interrupt) { interrupt = false; await route.abort(); }
    else await route.continue();
  });
  check((await (await page.request.get(`${bench.base}/api/night-block/today`)).json()).block.items.every((item: { key: string | null }) => item.key === null), 'keys are hidden before Send');
  await review.getByRole('button', { name: 'Twenty', exact: true }).click();
  await review.getByRole('spinbutton').fill('6');
  await review.getByRole('textbox').fill('To detect changes.');
  check(requests.length === 0, 'typing and choices send nothing');
  await page.getByRole('radio', { name: 'One at a time', exact: true }).click();
  await review.getByRole('button', { name: 'Next question', exact: true }).click();
  check(await review.getByRole('spinbutton').inputValue() === '6', 'switching views keeps the number draft');
  await page.getByRole('radio', { name: 'All together', exact: true }).click();
  check(await review.getByRole('textbox').inputValue() === 'To detect changes.', 'switching views keeps the text draft');
  await review.getByRole('button', { name: 'Send', exact: true }).click();
  await review.getByRole('alert').waitFor();
  check(await review.locator('[data-review-item="choice"]').getByText('Correct', { exact: true }).count() === 1, 'saved partial answer is graded');
  check(await review.getByRole('spinbutton').inputValue() === '6', 'failed Send keeps remaining drafts');
  await review.screenshot({ path: join(out, 'after-review-partial-save.png') });
  await review.getByRole('button', { name: 'Send', exact: true }).click();
  // #467 (owner, 18/11 22:20): a finished block leaves Today; one line stays, and Learn keeps the results.
  await page.locator('#night-block.night-review--done').getByText('Evening review done · 3/3', { exact: false }).waitFor();
  check(requests.length === 4, 'retry sends only unsaved answers');
  check(requests[1].requestId === requests[2].requestId, 'retry uses the same request identity');
  const saved = await (await page.request.get(`${bench.base}/api/night-block/today`)).json();
  check(saved.block.answered === 3 && saved.block.state === 'complete', 'all answers saved through the real API');
  check(saved.block.items.map((item: { answer: { result: string } }) => item.answer.result).join(',') === 'correct,correct,recorded', 'server grades choice and number; Tutor grades text');
  const evidence = bench.store.db.prepare("SELECT COUNT(*) AS n FROM personal_agent_events WHERE type='evidence' AND source='night-block'").get() as { n: number };
  check(evidence.n === 1, 'one block causes one Tutor evidence event');
  await review.screenshot({ path: join(out, 'after-review-complete.png') });
  await page.reload(); await page.locator('#night-block.night-review--done').waitFor();
  check(await page.locator('#night-block a', { hasText: 'See in Learn' }).getAttribute('href') === '/apprendre/progres#soir', 'the finished block stays one line after reload, with its way to Learn');
  await page.getByRole('radio', { name: 'List', exact: true }).focus();
  await page.keyboard.press('ArrowRight'); await page.locator('.today-layout--agenda').waitFor();
  check(await page.getByRole('radio', { name: 'Agenda', exact: true }).getAttribute('aria-checked') === 'true', 'view switch supports the keyboard');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  check(await page.evaluate(() => document.getAnimations().every(animation => animation.playState !== 'running')), 'reduced motion stops transitions');
  await context.close();

  // Rendering boundaries use synthetic API responses. Submission above uses the real temporary server.
  const states = ['failed', 'running', 'expired', 'observer', 'empty', 'unavailable'] as const;
  for (const state of states) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 1000 } });
    const p = await ctx.newPage(); p.on('pageerror', error => errors.push(error.message));
    await p.route('**/api/night-block/today', route => {
      if (state === 'unavailable') return route.fulfill({ status: 503, json: { error: 'Unavailable', code: 'SYNTHETIC_UNAVAILABLE' } });
      if (state === 'empty') return route.fulfill({ json: { block: null, run: null, notice: null } });
      if (state === 'failed' || state === 'running') return route.fulfill({ json: { block: null, notice: state === 'failed' ? 'No block written' : null, run: { day, outcome: state } } });
      return route.fulfill({ json: { ...saved, block: { ...saved.block, state: state === 'expired' ? 'expired' : 'open', answered: 0,
        expiresAt: state === 'expired' ? new Date(Date.now() - 1000).toISOString() : saved.block.expiresAt,
        items: saved.block.items.map((item: Record<string, unknown>) => ({ ...item, key: null, explanation: null, answer: null })) } } });
    });
    await p.goto(`${bench.base}/${state === 'observer' ? '?observer=1' : ''}`);
    await p.locator('[data-day-list]').waitFor();
    // #478 part 2: « Plan your day » left with the empty Now zone (with no card, nothing shows).
    if (state === 'empty') { check(await p.locator('#night-block').count() === 0, 'a new user sees no invented review'); check(await p.getByRole('link', { name: 'Plan your day', exact: true }).count() === 0, 'empty Today shows no « Plan your day »'); }
    // #478 part 2: the review's notice line (failed, running, could not load) left Today; Learn and the Calendar hold the run.
    else if (state === 'failed' || state === 'running' || state === 'unavailable') { await p.waitForTimeout(800); check(await p.locator('#night-block').count() === 0, `${state}: no notice line on Today`); }
    else {
      await p.locator('#night-block').waitFor();
      const expected = { failed: 'The Tutor could not prepare the review', running: 'The Tutor is preparing the review', expired: 'This review has expired', observer: 'Observer mode · read-only', unavailable: 'The review could not load' }[state];
      check((await p.locator('#night-block').innerText()).includes(expected), `${state} has an honest status`);
      if (state === 'observer' || state === 'expired') check(await p.locator('#night-block button:enabled:not([role="radio"])').count() === 0, `${state} cannot answer`);
      await p.locator('#night-block').screenshot({ path: join(out, `after-review-${state}-390.png`) });
    }
    await ctx.close();
  }
}
