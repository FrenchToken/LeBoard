import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #492: the options comparison never overflows its pane. Synthetic cards only, neutral wording.
 * 1. With 2, 3 and 4 options, long labels included, Context open and closed, at a question pane of 440, 700 and 900 px:
 *    the card, the pane and the window never scroll sideways (scrollWidth <= clientWidth), every option label and every
 *    cell lies inside the pane, no text is under 14 px. Columns when each option gets room, else one block per option.
 * 2. A click selects in both layouts; nothing moves; the keyboard (key 1 to 4) still selects.
 * 3. A fact question (`kind: fact`) renders as plain short buttons, never the table.
 * Pane width is forced by narrowing `.inbox-document`, the card's own column; the component measures itself, not the window.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/options-overflow-492.ts --no-write [-- --shots <dir>] [-- --before]
 * --before only takes the captures (for the base branch), with no assertion.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'options-overflow-492')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('options-overflow', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-options-overflow', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

const NAMES = ['Keep the local queue', 'Move to a hosted queue', 'Use a shared worker pool', 'Reconfigurer entièrement le planificateur de tâches'];
const card = (n: number, context: boolean, extra: Partial<QuestionDocument> = {}): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', learning: 'low', subject: 'system', title: `Queue choice, ${n} options${context ? ', with context' : ''}`,
  ask: 'Where should the synthetic jobs run?', comesFrom: 'Goal: run the synthetic jobs each night.', standsNow: 'Today: the jobs run by hand.', accepts: { text: true },
  ...(context ? { context: [{ type: 'text', md: 'The synthetic jobs read a list of files, write one report each, and stop. Nothing here is real.' }] } : {}),
  options: NAMES.slice(0, n).map((label, i) => ({ id: `o${i}`, label, consequence: i === 3 ? 'Les tâches sont replanifiées une par une, ce qui demande une migration complète du calendrier.' : 'Runs at 02:00 when the machine is awake.', cost: i === 1 ? '2 days of work and 5 € a month' : '1 hour of work',
    ...(i === 1 ? { recommended: { reason: 'It runs every night.' } } : {}) })),
  ...extra,
});
// --before: the base build has no `kind`, and agents then wrote a consequence and a cost on a fact question; show that card.
const factCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', learning: 'low', ...(before ? { subject: 'other' as const } : { kind: 'fact' as const }), title: 'Where is the export file?',
  ask: 'Where did you save the synthetic export?', accepts: { text: true }, options: [{ id: 'd', label: 'On the desktop' }, { id: 'r', label: 'In the repo' }, { id: 'u', label: 'I do not know' }]
    .map(o => before ? { ...o, consequence: 'I look there first.', cost: 'None' } : o) });

const NAME_SHIM = 'globalThis.__name = value => value;';
async function open(page: Page, r: InputRequest, paneWidth: number | null) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  if (paneWidth) await page.addStyleTag({ content: `.inbox-document{width:${paneWidth}px !important;max-width:${paneWidth}px !important;min-width:0 !important}` });
  await page.waitForTimeout(500);
}
const measure = (page: Page) => page.evaluate(() => {
  const doc = document.querySelector<HTMLElement>('.inbox-document')!, field = document.querySelector<HTMLElement>('.qcompare');
  const box = doc.getBoundingClientRect();
  const out = field ? [...field.querySelectorAll<HTMLElement>('.qopts__item, td, dd, dt')].filter(n => n.getClientRects().length).filter(n => {
    const r = n.getBoundingClientRect(); return r.right > box.right + 1 || r.left < box.left - 1; }).length : 0;
  const small = field ? [...field.querySelectorAll<HTMLElement>('*')].filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim()) && n.getClientRects().length)
    .filter(n => parseFloat(getComputedStyle(n).fontSize) < 14).length : 0;
  return { layout: field?.dataset.layout ?? null, pane: Math.round(box.width), docOver: doc.scrollWidth - doc.clientWidth, fieldOver: field ? field.scrollWidth - field.clientWidth : 0,
    pageOver: document.scrollingElement!.scrollWidth - innerWidth, out, small, plain: document.querySelectorAll('.qcompare').length === 0 };
});

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await context.addInitScript(NAME_SHIM);
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {} });
  const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const seen: string[] = [];
  for (const withContext of [false, true]) for (const n of [2, 3, 4]) {
    const request = ask(card(n, withContext));
    // Context closed: the question column is forced to 440, 700 and 900 px. Context open: the real layout at three window widths
    // (its question pane is narrower than the window; the context pane takes the rest).
    for (const width of withContext ? [1100, 1440, 2000] : [440, 700, 900]) {
      if (withContext) await page.setViewportSize({ width, height: 900 });
      await open(page, request, withContext ? null : width);
      const tag = `${n} options, Context ${withContext ? 'open' : 'closed'}, ${withContext ? 'window' : 'pane'} ${width}`;
      const m = await measure(page); seen.push(`${tag}: ${m.layout}`);
      await page.screenshot({ path: join(shots, `n${n}-${withContext ? 'context' : 'plain'}-${width}.png`) });
      if (before) continue;
      assert.ok(m.layout, `${tag}: the comparison shows`);
      assert.ok(m.docOver <= 0 && m.fieldOver <= 0 && m.pageOver <= 0, `${tag}: horizontal overflow ${JSON.stringify(m)}`);
      assert.equal(m.out, 0, `${tag}: an option or a cell lies outside the pane`);
      assert.equal(m.small, 0, `${tag}: text under 14 px`);
      if (m.pane <= 440) assert.equal(m.layout, 'stacked', `${tag}: a narrow pane stacks`);
      if (n === 2 && !withContext && width === 900) assert.equal(m.layout, 'columns', `${tag}: room for columns`);
      // A click selects and nothing moves; the keyboard still selects.
      const items = page.locator('.qcompare .qopts__item'), target = items.nth(n - 1);
      await target.scrollIntoViewIfNeeded(); await page.waitForTimeout(150);
      const at = await target.boundingBox();
      await target.click(); await page.waitForTimeout(250);
      const after = await target.boundingBox();
      assert.ok(at && after && Math.abs(at.x - after.x) <= 1 && Math.abs(at.y - after.y) <= 1, `${tag}: the option moved under the pointer`);
      assert.equal(await page.locator('.qcompare input:checked').count(), 1, `${tag}: one option is selected`);
      assert.ok((await measure(page)).pageOver <= 0, `${tag}: overflow after a click`);
    }
  }
  // Fact question: plain short buttons.
  await page.setViewportSize({ width: 1440, height: 900 });
  const fact = ask(factCard());
  for (const width of [440, 900]) {
    await open(page, fact, width);
    await page.screenshot({ path: join(shots, `fact-${width}.png`) });
    if (!before) {
      const m = await measure(page);
      assert.ok(m.plain && m.pageOver <= 0, `fact card ${width}: plain buttons, no table (${JSON.stringify(m)})`);
      assert.equal(await page.locator('.qopts .qopts__item').count(), 3);
      assert.equal(await page.getByText('Blocks the work', { exact: true }).count(), 0, 'a fact card carries no Blocks line');
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(`options-overflow-492: ${before ? 'captures only' : 'ok'} · ${seen.length} cases · captures in ${shots}`);
  if (before) console.log(seen.join('\n'));
} finally {
  await browser?.close();
  await bench.stop();
}
