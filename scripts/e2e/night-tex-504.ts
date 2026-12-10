import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';

/*
 * #504: a night item's question, options, key and explanation read as Markdown with TeX, as the cards do.
 * Synthetic English data: P (plain), T (inline and display TeX in question, option, key, explanation), U (open, TeX option).
 * Captures at 1440, light and dark: Today's review and Learn › Evening reviews. A plain explanation keeps its box height (±2 px).
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/night-tex-504.ts --no-write -- --out <dir> [--before]
 * --before: the « Before » pictures on main (no TeX checks); it writes the plain box heights the after run compares with.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const outAt = process.argv.indexOf('--out');
const before = process.argv.includes('--before');
const root = resolve(outAt > 0 ? process.argv[outAt + 1] : '.local/e2e/night-tex-504');
const shots = join(root, before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('night-tex-504', 'Tutor (example)', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const service = bench.service;
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const writer = { provider: 'claude' as const, sessionId: worker.nativeId };
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
service.pages.publish({ id: 'billet-synthetic', title: 'A synthetic step page', project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><section data-mb-step="s"><h2>Step</h2><p>Synthetic.</p></section></body></html>' } as never, source);
const ref = '/artifacts/billet-synthetic#s';
const items = [
  { id: 'plain', ask: 'What does the cache keep for each past token?', format: 'choice', options: [{ id: 'a', text: 'The queries' }, { id: 'b', text: 'The keys and the values' }], key: 'b', notion: 'cache', source: 'cache', ref, minutes: 2,
    explanation: 'Each new token reads the keys and the values of the past tokens again.' },
  { id: 'tex', ask: 'Attention over a sequence of length $N$ costs…', format: 'choice', options: [{ id: 'a', text: '$O(N)$' }, { id: 'b', text: '$O(N^2)$' }], key: 'b', notion: 'cost', source: 'cost', ref, minutes: 2,
    explanation: 'Every token scores every other one, so the cost is $O(N^2)$. The spread of a rate is $\\sqrt{p(1-p)/n}$.\n\n$$\\mathrm{softmax}(z)_i = \\frac{e^{z_i}}{\\sum_j e^{z_j}}$$' },
  { id: 'open', ask: 'The scale factor in attention is…', format: 'choice', options: [{ id: 'a', text: '$1/\\sqrt{d}$' }, { id: 'b', text: '$1/d$' }], key: 'a', notion: 'scale', source: 'scale', ref, minutes: 2, explanation: 'It keeps the softmax away from saturation.' },
];
const block = service.nightBlocks.write({ requestId: randomUUID(), day, items }, writer).block;
for (const [itemId, choice] of [['plain', 'b'], ['tex', 'b']] as const) service.nightBlocks.answer(block.id, { requestId: randomUUID(), itemId, answer: { choice } });

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
const errors: string[] = [];
async function open(path: string, theme: 'light' | 'dark', observer: boolean): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1500 }, colorScheme: theme });
  await ctx.addInitScript('globalThis.__name = value => value;');
  await ctx.addInitScript((value: string) => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', value); } catch { /* none */ } }, theme);
  const tab = await ctx.newPage(); tab.on('pageerror', error => errors.push(`${path}: ${error.message}`));
  await tab.goto(`${bench.base}${path}${observer ? '?observer=1' : ''}`);
  return tab;
}
const settle = async (tab: Page) => { await tab.evaluate(async () => { await document.fonts.ready; }); await tab.mouse.move(0, 0); await tab.waitForTimeout(400); };
const measures: Record<string, number> = {};
try {
  for (const theme of ['light', 'dark'] as const) {
    const today = await open('/', theme, true);
    const card = today.locator('#night-block'); await card.waitFor({ timeout: 15000 }); await card.scrollIntoViewIfNeeded(); await settle(today);
    await card.screenshot({ path: join(shots, `today-${theme}-1440.png`) });
    if (theme === 'light') {
      measures.todayPlainResult = (await today.locator('[data-review-item="plain"] .night-review__result').boundingBox())!.height;
      measures.todayPlainExplanation = await today.locator('[data-review-item="plain"] .night-review__result').evaluate(el => (el.lastElementChild as HTMLElement).getBoundingClientRect().height);
      measures.todayPlainFont = await today.locator('[data-review-item="plain"] .night-review__result').evaluate(el => parseFloat(getComputedStyle(el.lastElementChild!).fontSize));
      if (!before) {
        const tex = today.locator('[data-review-item="tex"]');
        assert.ok(await tex.locator('legend .katex').count() >= 1, 'question: inline TeX');
        assert.ok(await tex.locator('.night-review__result .katex').count() >= 4, 'key and explanation: inline and display TeX');
        assert.ok(await tex.locator('.night-review__result .katex-display').count() >= 1, 'explanation: display TeX');
        assert.ok(await today.locator('[data-review-item="open"] button .katex').count() === 2, 'options: TeX');
        assert.doesNotMatch(await tex.innerText(), /\$|\\sqrt|\\frac/, 'no TeX source left on screen');
        assert.ok(await tex.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no sideways overflow');
        // The question number badge stays one small badge, not every span of the formula.
        assert.equal(await tex.locator('legend > span').evaluateAll(spans => spans.filter(s => getComputedStyle(s).position === 'absolute').length), 1);
      }
    }
    await today.context().close();
    const learn = await open('/apprendre/progres#soir', theme, true);
    await learn.locator('.lov-more__summary').click();
    const section = learn.locator('#soir'); await section.waitFor({ timeout: 15000 });
    await learn.locator('.night-learn__answer').first().waitFor({ timeout: 15000 }); await section.scrollIntoViewIfNeeded(); await settle(learn);
    await section.screenshot({ path: join(shots, `learn-${theme}-1440.png`) });
    if (theme === 'light') {
      measures.learnPlainLine = await learn.locator('.night-learn__answer', { hasText: 'Each new token' }).locator('.night-learn__line').last().evaluate(el => el.getBoundingClientRect().height);
      if (!before) assert.ok(await section.locator('.night-learn__answer .katex').count() >= 4, 'Learn: TeX in key and explanation');
    }
    await learn.context().close();
  }
  if (!before) {
    /* An option with a formula is one click target: a click on the formula selects it, and Send stays disabled until all are chosen. */
    const owner = await open('/', 'light', false);
    const open1 = owner.locator('[data-review-item="open"]'); await open1.waitFor({ timeout: 15000 });
    await open1.locator('button .katex').first().click();
    assert.equal(await open1.locator('button[aria-pressed="true"]').count(), 1, 'click on the formula selects the option');
    assert.equal(await open1.locator('button').filter({ has: owner.locator('.katex') }).first().getAttribute('aria-pressed'), 'true');
    await owner.keyboard.press('Tab'); await owner.keyboard.press('Shift+Tab');
    await owner.keyboard.press('Space');
    assert.ok(await open1.locator('button[aria-pressed="true"]').count() <= 1, 'one choice at a time');
    await owner.context().close();
    const base = JSON.parse(readFileSync(join(root, 'before', 'measures.json'), 'utf8')) as Record<string, number>;
    for (const key of Object.keys(base)) assert.ok(Math.abs(base[key] - measures[key]) <= 2, `plain box ${key}: before ${base[key]}, after ${measures[key]}`);
  }
  writeFileSync(join(shots, 'measures.json'), JSON.stringify(measures, null, 1));
  assert.deepEqual(errors, [], 'no page errors');
  console.log(`night-tex-504: ${before ? 'captured (before)' : 'ok'} · ${JSON.stringify(measures)} · ${shots}`);
} finally { await browser.close(); await bench.stop(); }
