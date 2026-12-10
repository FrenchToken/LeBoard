import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';
import { parisDay, parisTime } from '../../server/calendar-validation';

// Run only with: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/today-zones.ts --no-write
// All data, native delivery and screenshots are synthetic. No live Board or provider is contacted.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('today-worker', 'Synthetic upload worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const shots = resolve('.local/e2e/today-zones');
mkdirSync(shots, { recursive: true });
const messages: { target: string; text: string }[] = [];
// Preserve the real outbox and its answer identity. Replace only its native transport.
Object.assign((bench.service.questionAnswers as unknown as { deps: object }).deps, {
  managed: () => false,
  send: async (target: string, text: string) => {
    messages.push({ target, text });
    return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
  },
});
const day = parisDay(new Date());
bench.service.workflows.calendarSchedules = async () => [
  { id: 'synthetic-recall', title: 'Scheduled recall', rules: ['FREQ=DAILY;BYHOUR=15;BYMINUTE=30'] },
];
// The Routines calendar starts hidden, and Today follows the calendar settings. Turn it on, as Owner would.
const calendarSettings = bench.service.calendar.store.settings();
bench.service.calendar.settings({ expectedVersion: calendarSettings.version,
  calendars: [{ id: 'routine', enabled: true, agentAccess: 'titles' }] });
bench.service.calendar.create({ requestId: randomUUID(), item: {
  title: 'Synthetic planning call', start: parisTime(day, '10:00'), end: parisTime(day, '10:30'),
  allDay: false, due: null, type: 'pro', link: null,
}, reminders: [] });
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
bench.service.pages.publish({ id: 'synthetic-today-design', title: 'Synthetic upload design', project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html lang="en"><body><h1>Upload design</h1><p>Two limits to compare.</p></body></html>' } as never, source);
const baseDocument: QuestionDocument = {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic retry limit',
  comesFrom: 'Finish the synthetic upload.', standsNow: 'Compare the retry limits before the next build.',
  ask: 'Which retry limit should the upload use?', estimatedMinutes: 1, accepts: { text: true },
  options: [{ id: 'keep', label: 'Keep it' }, { id: 'change', label: 'Change it' }],
};
const ticket = { mode: 'design' as const, subject: 'Upload', goal: 'Choose the retry limits.', answerUse: 'Apply the chosen limits.', competence: 'core:system-design' };
const ask = (over: Partial<QuestionDocument> = {}) => bench.service.attention.ask({
  sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript',
}, { requestId: randomUUID(), document: { ...baseDocument, ...over } });
const partsDocument: Partial<QuestionDocument> = {
  title: 'Three upload decisions', ask: 'Choose the three upload settings.', options: undefined, estimatedMinutes: 3,
  ticket: { ...ticket, stakes: 'blocker' },
  parts: [
    { id: 'retry', ask: 'Which retry limit should the upload use?', options: [
      { id: 'one', label: 'One try', consequence: 'The user can retry later.', recommended: { reason: 'Keep the synthetic queue small.' } },
      { id: 'two', label: 'Two tries', consequence: 'Allow one short interruption.' },
    ] },
    { id: 'record', ask: 'Keep the saved result for the next run?', options: [{ id: 'keep', label: 'Keep it' }, { id: 'change', label: 'Change it' }] },
    { id: 'summary', ask: 'Keep the summary rule?', options: [{ id: 'keep', label: 'Keep it' }, { id: 'change', label: 'Change it' }] },
  ],
};
const done = ask({ title: 'A saved synthetic answer', ask: 'Keep the saved setting?' });
bench.service.attention.answer(done.id, { requestId: randomUUID(), revision: done.revision, contentHash: done.contentHash, route: 'tool-response', choice: 'keep' });
const parts = ask(partsDocument);
const design = ask({ title: 'A design to compare', ask: 'Which store should keep the upload result?',
  purpose: 'practice', format: 'open', options: undefined,
  ticket: { ...ticket, stakes: 'participation', page: '/artifacts/synthetic-today-design' } });
const prediction = ask({ title: 'Predict the next run', purpose: 'practice', format: 'predict', options: undefined,
  ask: 'What will the next run read?', estimatedMinutes: 2 });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const consoleErrors: string[] = [];
async function until(check: () => boolean, name: string) {
  const end = Date.now() + 10_000;
  while (!check()) { if (Date.now() >= end) throw Error(`Timed out: ${name}`); await new Promise(resolve => setTimeout(resolve, 50)); }
}
async function layout(page: Page, width: number, hasNow: boolean) {
  const zones = await page.locator('[data-zone]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-zone')));
  // #443: « Since your last visit » left Today. #478 part 2: the second « Today » zone and « Done today » left too; the
  // cards to answer (« Now ») show only when one exists, above the day's one list.
  assert.deepEqual(zones, hasNow ? ['now'] : []);
  assert.equal(await page.locator('.today-zones__footer .mainagents-line').count(), 1);
  const geometry = await page.evaluate(() => {
    const now = document.querySelector('[data-zone="now"]')?.getBoundingClientRect() ?? null;
    const day = document.querySelector('[data-day-list]')!.getBoundingClientRect();
    const footer = document.querySelector('.today-zones__footer')!.getBoundingClientRect();
    return { now: now && { top: now.top, right: now.right, bottom: now.bottom }, day: { left: day.left, top: day.top, bottom: day.bottom }, footer: footer.top,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  assert.ok(geometry.footer >= (geometry.now?.bottom ?? geometry.day.bottom), 'the agent status is below Now and the list');
  assert.equal(geometry.overflow, false, 'no horizontal page overflow');
  if (geometry.now) assert.ok(geometry.day.top >= geometry.now.bottom, 'the cards to answer come before the day\'s list, at every width');
  if (hasNow) {
    const first = page.locator('.today-now-card').first().locator('.qpart__heading, .qcard__ask, .qcard__plain').first();
    const fonts = await first.evaluate(question => {
      const size = Number.parseFloat(getComputedStyle(question).fontSize);
      let largest = 0, smallest = Infinity, small = '';
      const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let text = nodes.nextNode(); text; text = nodes.nextNode()) {
        const parent = text.parentElement;
        if (!parent || !text.textContent?.trim() || !parent.getClientRects().length || parent.closest('[aria-hidden="true"],.sr-only,script,style')) continue;
        const style = getComputedStyle(parent);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const font = Number.parseFloat(style.fontSize);
        largest = Math.max(largest, font);
        if (parent.closest('.today-zones') && font < smallest) { smallest = font; small = `${parent.tagName.toLowerCase()}.${parent.className} "${text.textContent.trim().slice(0, 40)}"`; }
      }
      return { size, largest, smallest, small };
    });
    assert.equal(fonts.size, 24, 'the first Now question is 24 px');
    assert.ok(fonts.size >= 24, 'the first Now question retains the mock-up reading size');
    assert.ok(fonts.smallest >= 14, `Today has no text below 14 px (found ${fonts.smallest} on ${fonts.small})`);
  }
}
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  await until(() => messages.length === 1, 'the seeded answer delivery');
  const open = [parts, design, prediction];
  for (const state of ['with-items', 'two-more', 'done-expanded', 'empty-now'] as const) {
    if (state === 'two-more') open.push(ask({ purpose: 'practice', format: 'predict', options: undefined, ask: 'Which record is read first?', estimatedMinutes: 2 }),
      ask({ purpose: 'practice', format: 'predict', options: undefined, ask: 'Which record is read last?', estimatedMinutes: 2 }));
    if (state === 'empty-now') for (const card of open) bench.service.attention.close(card.id, card.revision, card.contentHash, 'user');
    for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
      const page = await context.newPage();
      page.on('pageerror', error => consoleErrors.push(error.message));
      await page.goto(`${bench.base}/?observer=1`);
      await page.locator('[data-day-list]').waitFor();
      await page.locator('.today-zones__footer .mainagents-line').waitFor();
      assert.equal(await page.locator('.today-now-card').count(), state === 'empty-now' ? 0 : 3);
      assert.equal(await page.locator('[data-zone="doneToday"]').count(), 0, '#478 part 2: no « Done today » block');
      if (state === 'two-more') assert.equal(await page.getByRole('link', { name: '2 more', exact: true }).count(), 1);
      if (state === 'with-items') {
        assert.equal(await page.getByRole('link', { name: /more$/, exact: false }).count(), 0);
        assert.equal(await page.getByText('Decision · high stakes', { exact: true }).count(), 1);
        assert.equal(await page.getByText('Design debate · high stakes, high learning', { exact: true }).count(), 1);
        assert.equal(await page.getByText('Prediction · 2 minutes', { exact: true }).count(), 1);
        assert.equal(await page.getByText('the agent has a view, hidden until you commit', { exact: true }).count(), 1);
        assert.equal(await page.locator('.today-zone--now .qopts__reveal').count(), 0, 'the recommendation stays hidden');
        // #478 part 2: the routines line left with the second « Today » zone (the Calendar holds the routines); no
        // routine is a row of the day's list.
        assert.equal(await page.locator('.today-routines').count(), 0, 'no routines line on Today');
        assert.equal(await page.locator('[data-day-list] .work-request', { hasText: 'Scheduled recall' }).count(), 0, 'no routine row');
        assert.equal(await page.locator('[data-day-list] .work-request', { hasText: 'Synthetic planning call' }).count(), 1, 'the day\'s event is a row');
      }
      // #478 part 2: « Done today » left Today; an answered card is in the Inbox's Answered tab, not on Today.
      if (state === 'done-expanded') assert.equal(await page.getByText('A saved synthetic answer', { exact: false }).count(), 0, 'an answered card is not on Today');
      // #478 part 2: with no card to answer, nothing shows (no « Nothing needs your answer », no « Plan your day »).
      if (state === 'empty-now') assert.equal(await page.getByText('Nothing needs your answer', { exact: true }).count(), 0);
      await layout(page, width, state !== 'empty-now');
      await page.screenshot({ path: join(shots, `${state}-${theme}-${width}.png`), fullPage: true });
      await context.close();
      console.error(`pass: ${state}, ${theme}, ${width}px`);
    }
  }
  assert.equal(bench.service.today.lastVisitAt(), null, 'observer screenshots never store a visit');

  // Send all parts once from Today, then open the very same saved answer in the Inbox.
  const answerCard = ask(partsDocument);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const payloads: { requestId: string }[] = [];
  page.on('request', request => { if (/\/api\/requests\/[^/]+\/answer$/.test(request.url())) payloads.push(request.postDataJSON()); });
  await page.goto(`${bench.base}/`);
  const card = page.locator(`[data-request-id="${answerCard.id}"]`);
  await card.waitFor();
  await card.locator('[data-part="retry"]').getByRole('button', { name: /One try/ }).click();
  await card.locator('[data-part="record"]').getByRole('button', { name: 'Keep it', exact: true }).click();
  await card.locator('[data-part="summary"]').getByRole('button', { name: 'Keep it', exact: true }).click();
  await card.locator('button[type="submit"]').click();
  await card.waitFor({ state: 'detached' });
  await until(() => messages.length === 2, 'the shared answer delivery');
  const saved = bench.service.attention.get(answerCard.id);
  assert.equal(payloads.length, 1);
  assert.equal(saved.answer?.requestId, payloads[0].requestId);
  assert.equal(saved.answer?.parts?.length, 3);
  assert.equal(saved.answer?.deliveredTo, worker.id);
  assert.equal(messages[1].target, worker.id);
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(answerCard.id)}?tab=answered`);
  await page.locator('.qreceipt').first().waitFor();
  assert.ok((await page.locator('.qreceipt').first().innerText()).includes('One try'));
  // #443: the visit fed only « Since your last visit », which left Today: the page records no visit any more.
  assert.equal(bench.service.today.lastVisitAt(), null, 'Today records no visit');
  await context.close();
  assert.deepEqual(consoleErrors, []);
  console.error('pass: one Today answer, one Inbox receipt, one native delivery');
} finally {
  await browser?.close();
  await bench.stop();
}
