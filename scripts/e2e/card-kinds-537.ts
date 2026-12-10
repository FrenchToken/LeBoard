import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #537: the kind of question decides the card. A screen question (`subject: 'ui'`) shows plain answer buttons, never the
 * comparison columns; a system question with consequences keeps its columns. Synthetic data only.
 * --before only takes the captures (for the base build), with no assertion.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'card-kinds-537')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-kinds', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-card-kinds', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });

const screenCard = (): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'ui', learning: 'low', title: 'Synthetic notes: what comes first on the screen?',
  ask: 'What should the synthetic notes screen show first?', comesFrom: 'Goal: open the notes screen and find the latest note at once.', standsNow: 'Today: the list opens sorted by name.', accepts: { text: true },
  options: [
    { id: 'today', label: 'Keep today', consequence: 'The list stays sorted by name.' },
    { id: 'recent', label: 'Latest first', consequence: 'The newest note sits at the top.' },
    { id: 'pinned', label: 'Pinned first', consequence: 'Pinned notes sit at the top, then the newest.' },
  ],
});
const otherCard = (): QuestionDocument => ({ ...screenCard(), subject: 'other', title: 'Synthetic notes: which default?', ask: 'Which default for the synthetic notes?' });
const systemCard = (): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'system', learning: 'low', title: 'Synthetic export: where should it run?',
  ask: 'Where should the synthetic export run?', comesFrom: 'Goal: one export of the synthetic notes each night.', standsNow: 'Today: the export runs by hand.', accepts: { text: true },
  options: [
    { id: 'local', label: 'On this machine', consequence: 'Runs at 02:00 when the machine is awake.', cost: '1 hour of work' },
    { id: 'server', label: 'On a small server', consequence: 'Runs every night, even when the machine sleeps.', cost: '2 days of work and 5 € a month', recommended: { reason: 'It runs every night.' } },
    { id: 'none', label: 'Keep by hand', consequence: 'Nothing changes.', cost: 'None' },
  ],
});


/** Each plain option: a bottom border of its own, and its bottom edge inside every ancestor that clips (overflow not visible). */
async function plainButtonsAreWhole(page: Page, tag: string) {
  const bad = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.inbox-document .qopts__item')].flatMap((item, i) => {
    const box = item.getBoundingClientRect(), problems: string[] = [];
    if (parseFloat(getComputedStyle(item).borderBottomWidth) < 1) problems.push(`option ${i + 1} has no bottom border`);
    for (let node = item.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.overflowY === 'visible') continue;
      const edge = node.getBoundingClientRect().bottom;
      if (box.bottom > edge + 0.5) problems.push(`option ${i + 1} ends at ${box.bottom} under ${node.className || node.tagName} (visible to ${edge})`);
    }
    if (item.scrollHeight > item.clientHeight + 1) problems.push(`option ${i + 1} clips its content`);
    return problems;
  }));
  assert.deepEqual(bad, [], `${tag}: ${bad.join('; ')}`);
}

const NAME_SHIM = 'globalThis.__name = value => value;';
async function open(page: Page, r: InputRequest) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });
  const screen = ask(screenCard()), other = ask(otherCard()), system = ask(systemCard());
  for (const [width, height] of [[1291, 1133], [1440, 900]]) for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
    await context.addInitScript(NAME_SHIM);
    await context.addInitScript(t => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); } catch {} }, theme);
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const shot = (name: string) => page.screenshot({ path: join(shots, `${name}-${width}x${height}-${theme}.png`) });

    await open(page, screen); await shot(before ? 'screen-before' : 'screen-after');
    if (!before) {
      assert.equal(await page.locator('.qcompare').count(), 0, `${width}: a screen card has no comparison columns`);
      assert.equal(await page.getByText('What changes', { exact: true }).count(), 0, `${width}: no « What changes » header`);
      assert.equal(await page.getByText('Cost', { exact: true }).count(), 0, `${width}: no « Cost » header`);
      const options = page.locator('.qopts__item');
      assert.equal(await options.count(), 3, `${width}: three plain answer buttons`);
      await page.getByText('The newest note sits at the top.', { exact: true }).waitFor();
      const heights = await options.evaluateAll(nodes => nodes.map(n => Math.round(n.getBoundingClientRect().height)));
      assert.ok(heights.every(h => Math.abs(h - heights[0]) <= 1), `${width}: the three buttons have one height (${heights})`);
      await plainButtonsAreWhole(page, `${width} screen card`);
      const first = await options.nth(1).boundingBox();
      await options.nth(1).click(); await page.waitForTimeout(300);
      const after = await options.nth(1).boundingBox();
      assert.ok(first && after && Math.abs(first.x - after.x) <= 1 && Math.abs(first.y - after.y) <= 1, 'the option moved under the pointer');
      assert.equal(await page.locator('.qopts__item.is-checked, .qopts__item input:checked').count() > 0, true, 'the click marks the option');
    }

    if (!before) {
      await open(page, other); await shot("other-after"); await plainButtonsAreWhole(page, `${width} other card`);
      await open(page, system); await shot('system-after');
      assert.equal(await page.locator('.qcompare').count(), 1, `${width}: a system card keeps its columns`);
      assert.equal(await page.locator('.qcompare [data-row=changes]').count(), 1, 'the row « What changes »');
      assert.equal(await page.locator('.qcompare [data-row=cost]').count(), 1, 'the row « Cost »');
    }
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
  }
  console.log(`card-kinds-537: ${before ? 'captures only' : 'ok'} · captures in ${shots}`);
} finally {
  await browser?.close();
  await bench.stop();
}
