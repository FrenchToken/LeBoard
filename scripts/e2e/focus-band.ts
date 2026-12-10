import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { addDays, parisDayOf } from '../../shared/projects';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/focus-band.ts --no-write
// Focus (#156). All data and screenshots are synthetic, in the bench's temporary home. No live Board, no real
// ~/Regie/learning, ~/.claude or ~/.codex is read or written.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const shots = resolve('.local/e2e/focus-band');
mkdirSync(shots, { recursive: true });
const coach = join(home, 'Regie/learning/coach'), file = join(coach, 'projects.json');
mkdirSync(coach, { recursive: true });

const T0 = Date.now(), at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const today = parisDayOf(T0);
const step = (id: string, title: string, owner: string, state: 'open' | 'done' | 'dropped', from: number | null, to: number | null) =>
  ({ id, title, owner, state, slot: from === null ? null : { start: at(from), end: at(to!) }, evidence: null, doneAt: state === 'done' ? at(-200) : null });
// His next step starts in 2 h 07 (and a half minute, so the minute rounds the same way all through the run).
const NEXT_FROM = 127.5;
function projects(over: (doc: any) => void = () => undefined) {
  const doc = {
    v: 1, updatedAt: at(-10), revision: 'synthetic-coach-1',
    projects: [
      { id: 'weekend-garden', title: 'Garden sensor: a small local model that ranks soil readings', horizon: 'weekend', start: today, end: addDays(today, 1),
        tags: ['health', 'learning'], status: 'active', why: 'Rank soil readings with a 4B model as well as a 7B one; a synthetic weekend project.', next: 'predict',
        steps: [
          step('collect', 'Send the prompt to two research tools; paste the answers', 'owner', 'done', -300, -290),
          step('choose', 'Choose the topic', 'Coach', 'done', null, null),
          step('baseline', 'Download the synthetic set and reproduce the baseline score', 'agent', 'open', 35, NEXT_FROM),
          step('predict', 'Predict: does a 4B ranker, untrained, beat the 7B? By how much?', 'owner', 'open', NEXT_FROM, NEXT_FROM + 10),
          step('overnight', 'Overnight: run the small rankers on all questions', 'agent', 'open', 240, 840),
          step('read-errors', 'Read 20 ranking errors and sort them by cause', 'owner', 'open', 960, 1020),
          step('finetune', 'First LoRA fine-tune, tested on held-out questions', 'agent', 'open', 1020, 1380),
          step('decide', 'Go or no-go: continue four weeks, or switch', 'owner', 'open', 1560, 1590),
          step('note', 'Review and publish the day 1 note', 'owner', 'open', 1590, 1605),
        ] },
      { id: 'week-reading', title: 'Read two chapters of a systems book', horizon: 'week', start: addDays(today, -3), end: addDays(today, 3), tags: ['learning'], status: 'active',
        why: 'Two chapters, with your questions in chat.', next: 'chapter-1',
        steps: [step('chapter-1', 'Read chapter 5 with your questions in chat', 'owner', 'open', 200, 260), step('chapter-2', 'Read chapter 6', 'owner', 'open', 1500, 1560)] },
      { id: 'month-private', title: 'A private synthetic month', horizon: 'month', start: addDays(today, -6), end: addDays(today, 20), tags: ['acme'], status: 'active', private: true,
        why: 'Hidden words.', next: null, steps: [step('m1', 'A hidden step', 'owner', 'open', 3000, 3060)] },
      { id: 'past-weekend', title: 'Last weekend: a synthetic dataset', horizon: 'weekend', start: addDays(today, -7), end: addDays(today, -6), tags: ['learning'], status: 'active',
        why: '', next: null,
        steps: [step('p1', 'Done step', 'owner', 'done', null, null), step('p2', 'Missed step', 'owner', 'open', -10_000, -9_940), step('p3', 'Dropped step', 'owner', 'dropped', null, null)] },
    ],
  };
  over(doc);
  return doc;
}
const write = (doc: unknown) => writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2));
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const predictOf = () => read().projects[0].steps[3];
async function until(check: () => boolean, name: string) {
  const end = Date.now() + 10_000;
  while (!check()) { if (Date.now() >= end) throw Error(`Timed out: ${name}`); await new Promise(r => setTimeout(r, 50)); }
}
const consoleErrors: string[] = [];
let browser: Browser | undefined;
async function open(theme: 'light' | 'dark', width: number, query = '') {
  const context = await browser!.newContext({ viewport: { width, height: width < 500 ? 844 : 1000 }, colorScheme: theme, reducedMotion: 'reduce' });
  // #478: nothing stored now shows his private items; this run checks his stored Hide.
  await context.addInitScript(() => { try { localStorage.setItem('mb.showPrivate', '0'); } catch { /* A sandboxed frame. */ } });
  const page = await context.newPage();
  page.on('pageerror', error => consoleErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) consoleErrors.push(message.text()); });
  await page.goto(`${bench.base}/${query}`);
  await page.locator('.today-zones__header').waitFor();
  return { context, page };
}
/** No horizontal overflow, nothing under 14 px inside the Focus surfaces. */
async function layout(page: Page) {
  const found = await page.evaluate(() => {
    let smallest = Infinity, small = '';
    for (const root of document.querySelectorAll('.focus-scope')) {
      const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let text = nodes.nextNode(); text; text = nodes.nextNode()) {
        const parent = text.parentElement;
        if (!parent || !text.textContent?.trim() || !parent.getClientRects().length) continue;
        const size = Number.parseFloat(getComputedStyle(parent).fontSize);
        if (size < smallest) { smallest = size; small = `${parent.className} "${text.textContent.trim().slice(0, 30)}"`; }
      }
    }
    return { smallest, small, overflow: document.documentElement.scrollWidth > innerWidth + 1 || document.querySelector('.view--scroll')!.scrollWidth > innerWidth + 1 };
  });
  assert.equal(found.overflow, false, 'no horizontal overflow');
  assert.ok(found.smallest >= 14, `nothing under 14 px (found ${found.smallest} on ${found.small})`);
}
// System display fonts load on first use: a screenshot waits for them, or large titles can come out half drawn.
const shot = async (page: Page, name: string) => { await page.evaluate(() => document.fonts.ready.then(() => undefined)); await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false }); };

try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });

  // Before: Today without a projects file (the Board before this change shows the same page).
  for (const theme of ['light', 'dark'] as const) {
    const { context, page } = await open(theme, 1440);
    await page.locator('[data-day-list]').waitFor();
    assert.equal(await page.locator('.focus-scope').count(), 0, 'no file, no band, no warning');
    await shot(page, `before-${theme}-1440`);
    await context.close();
  }
  console.error('pass: before, no projects file');

  write(projects());
  // The band at both widths and both themes.
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const { context, page } = await open(theme, width);
    const band = page.locator('.focus-band');
    await band.waitFor();
    const text = await band.innerText();
    assert.match(text, /This weekend · /);
    assert.match(text, /Garden sensor: a small local model that ranks soil readings/);
    assert.match(text, /health · learning/);
    assert.match(text, /2 of 9 done/); assert.match(text, /4 with an agent/);
    assert.match(text, /Next for you/i);
    assert.match(text, /Predict: does a 4B ranker, untrained, beat the 7B\? By how much\?/);
    assert.match(text, /in 2 h 0[67]/);
    assert.equal(await band.locator('.focus-seg').count(), 9);
    assert.equal(await band.locator('.focus-seg.is-done').count(), 2);
    assert.equal(await band.locator('.focus-seg.is-next').count(), 1);
    assert.equal(await band.locator('.focus-seg.is-agent').count(), 3);
    assert.equal(await band.locator('.focus-band__steps').count(), 0, 'only the next step by default');
    assert.equal(await page.locator('.focus-also__row').count(), 2);
    assert.ok((await page.locator('.focus-also').innerText()).includes('Private project'), 'a private project is masked');
    assert.ok(!(await page.locator('.focus-also').innerText()).includes('hidden'), 'its words never show');
    const title = await band.locator('.focus-band__title').evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
    assert.equal(title, 26);
    const order = await page.evaluate(() => {
      const bandTop = document.querySelector('.focus-band')!.getBoundingClientRect().top;
      return { bandTop, now: document.querySelector('[data-zone="now"], [data-day-list]')!.getBoundingClientRect().top };
    });
    assert.ok(order.bandTop < order.now, 'the band sits above Now and the day list');
    await layout(page);
    await shot(page, `band-${theme}-${width}`);

    // All steps, then back to the next step only.
    await band.getByRole('button', { name: 'All 9 steps' }).click();
    assert.equal(await band.locator('.focus-band__steps li').count(), 9);
    assert.equal(await band.locator('.focus-step.is-next').count(), 1);
    assert.ok((await band.locator('.focus-band__steps').textContent())!.includes('Coach'), 'an agent step shows its agent');
    await layout(page);
    await band.locator('.focus-band__steps').scrollIntoViewIfNeeded();
    await shot(page, `steps-${theme}-${width}`);
    await band.getByRole('button', { name: 'Hide steps' }).click();
    assert.equal(await band.locator('.focus-band__steps').count(), 0);

    // The one-line view, remembered by this browser.
    await band.getByRole('button', { name: 'Compact' }).click();
    await page.locator('.focus-line').waitFor();
    assert.equal(await page.locator('.focus-band').count(), 0);
    assert.equal(await page.locator('.focus-also').count(), 0);
    await page.reload();
    await page.locator('.focus-line').waitFor();
    const line = await page.locator('.focus-line').innerText();
    assert.match(line, /This weekend/); assert.match(line, /Garden sensor/); assert.match(line, /Next: Predict: does a 4B ranker/);
    await layout(page);
    await shot(page, `compact-${theme}-${width}`);
    await page.locator('.focus-line').getByRole('button', { name: 'Full view' }).click();
    await page.locator('.focus-band').waitFor();
    await page.reload();
    await page.locator('.focus-band').waitFor();

    // Focus history.
    await page.locator('.focus-band').getByRole('button', { name: 'History' }).click();
    const sheet = page.locator('dialog.focus-history[open]');
    await sheet.waitFor();
    assert.equal(await sheet.locator('.focus-history__row').count(), 4);
    const history = await sheet.innerText();
    assert.match(history, /Weekend · /); assert.match(history, /1 done · 1 missed · 1 dropped/); assert.match(history, /Private project/);
    assert.ok(!history.includes('A private synthetic month'));
    await layout(page);
    await shot(page, `history-${theme}-${width}`);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    await context.close();
    console.error(`pass: band, steps, compact, history · ${theme} ${width}px`);
  }

  // Done at once, with Undo; the Coach's file records both.
  {
    const { context, page } = await open('light', 1440);
    const next = page.locator('.focus-band__next');
    await next.waitFor();
    assert.equal(await next.getAttribute('data-step-id'), 'predict');
    await next.getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('.focus-band__next[data-step-id="read-errors"]').waitFor({ timeout: 1000 });
    assert.match(await page.locator('.focus-band__words').innerText(), /3 of 9 done/);
    await until(() => predictOf().state === 'done' && typeof predictOf().doneAt === 'string', 'Done written to projects.json');
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await undo.waitFor();
    await shot(page, 'done-toast-light-1440');
    await undo.click();
    await page.locator('.focus-band__next[data-step-id="predict"]').waitFor({ timeout: 1000 });
    await until(() => predictOf().state === 'open' && predictOf().doneAt === null, 'Undo written to projects.json');
    await context.close();
    console.error('pass: Done with Undo');
  }

  // A missed step: Tomorrow (with Undo), then Drop.
  const missedSlot = { start: at(-50), end: at(-40) };
  write(projects(doc => { doc.projects[0].steps[3].slot = missedSlot; }));
  for (const [theme, width] of [['light', 1440], ['dark', 390]] as const) {
    const { context, page } = await open(theme, width);
    const next = page.locator('.focus-band__next.is-late');
    await next.waitFor();
    assert.match(await next.innerText(), /Missed · was Today/i);
    assert.match(await next.innerText(), /Reschedule it, or drop it\./);
    for (const name of ['Tomorrow', 'Drop', 'Done']) assert.equal(await next.getByRole('button', { name, exact: true }).count(), 1);
    assert.equal(await next.getByRole('button', { name: 'Later', exact: true }).count(), 0);
    assert.equal(await page.locator('.focus-seg.is-missed').count(), 1);
    assert.match(await page.locator('.focus-band__words').innerText(), /1 missed/);
    await layout(page);
    await shot(page, `missed-${theme}-${width}`);
    await context.close();
  }
  {
    const { context, page } = await open('dark', 1440);
    const next = page.locator('.focus-band__next.is-late');
    await next.waitFor();
    await next.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await page.locator('.focus-band__next:not(.is-late)').waitFor({ timeout: 1000 });
    const tomorrow = addDays(today, 1);
    await until(() => parisDayOf(Date.parse(predictOf().slot.start)) === tomorrow && predictOf().state === 'open', 'the slot moved to tomorrow');
    assert.equal(Date.parse(predictOf().slot.end) - Date.parse(predictOf().slot.start), 10 * 60_000, 'same length');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await until(() => Date.parse(predictOf().slot.start) === Date.parse(missedSlot.start), 'Undo put the slot back');
    await page.locator('.focus-band__next.is-late').waitFor();
    await page.locator('.focus-band__next.is-late').getByRole('button', { name: 'Drop', exact: true }).click();
    await until(() => predictOf().state === 'dropped', 'Drop written to projects.json');
    await page.locator('.focus-band__next[data-step-id="read-errors"]').waitFor();
    await context.close();
    console.error('pass: missed, Tomorrow with Undo, Drop');
  }

  // A stale Coach write (the file as it was before his Drop) cannot undo his Drop: the Board repairs the file.
  write(projects());
  {
    const seen = await (await fetch(`${bench.base}/api/focus`)).json() as { projects: { id: string; steps: { id: string; state: string }[] }[] };
    assert.equal(seen.projects[0].steps.find(s => s.id === 'predict')!.state, 'dropped');
    assert.equal(predictOf().state, 'dropped', 'the file is repaired');
    console.error('pass: a stale write keeps his Drop');
  }

  // An observer looks and changes nothing (a new project, so no click of his is kept on it).
  write(projects(doc => { doc.projects[0].id = 'weekend-garden-next'; }));
  {
    const before = readFileSync(file, 'utf8');
    const { context, page } = await open('light', 1440, '?observer=1');
    const next = page.locator('.focus-band__next');
    await next.waitFor();
    await next.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByText('Observer mode is read-only. Nothing was saved.').waitFor();
    await page.locator('.focus-band__next[data-step-id="predict"]').waitFor();
    assert.equal(readFileSync(file, 'utf8'), before, 'the file is unchanged');
    await context.close();
    console.error('pass: observer refused');
  }

  // A file that breaks the contract is a quiet warning, never a broken page.
  write('{"v":1,"projects":[{"id":"x"}]}');
  {
    const { context, page } = await open('dark', 1440);
    await page.locator('.focus-warning').waitFor();
    assert.equal(await page.locator('.focus-warning').innerText(), 'Projects file unreadable');
    assert.equal(await page.locator('.focus-band').count(), 0);
    await page.locator('[data-day-list]').waitFor();
    await shot(page, 'unreadable-dark-1440');
    await context.close();
    console.error('pass: unreadable file warning');
  }
  assert.deepEqual(consoleErrors.filter(error => !/OBSERVER_READ_ONLY|status of 403/.test(error)), []);
  console.error(`screenshots: ${shots}`);
} finally {
  await browser?.close();
  await bench.stop();
}
