import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';
import type { CardContentBlock } from '../../shared/decision-card';

/*
 * #463: decision cards as a manager brief. Synthetic data only.
 * 1. A `decision` card with 3 options × 6 dimensions reads as one table at 900 px: options are columns, every cell sits
 *    under its option, numbers carry unit and source, no text under 14 px, the window never scrolls sideways.
 * 2. Every card hides the agent's view until « Show the recommendation » is clicked (low and high learning alike; 20/11).
 * 3. Options with a consequence or a cost read side by side; a click selects and nothing moves.
 * 4. « Feedback on the form »: one click sends « This card is unclear », kept apart from the answer; the agent's reply
 *    and the rule it fixed show under it; observer mode shows the count only.
 * 5. The Inbox header carries one quiet line that opens the profile document, section 3.
 *
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/decision-brief.ts --no-write [-- --shots <dir>] [-- --before]
 * --before only takes the captures (for the base branch), with no assertion.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const shots = resolve(arg('--shots') ?? join(home, 'decision-brief')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('decision-brief', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-decision-brief', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument, requestId: string = randomUUID()) => bench.service.attention.ask(caller, { requestId, document });

const prose = (text: string): CardContentBlock[] => [{ type: 'text', text }];
const ids = ['small', 'medium', 'large'] as const;
const bars = (metric: string, unit: string, max: number, values: number[]) => ids.map((optionId, i) => ({ optionId, summary: `${values[i]} ${unit}`,
  blocks: [{ type: 'bars' as const, metric, unit, max, rows: [{ label: metric, value: values[i] }], evidence: { command: 'synthetic-bench --model <size> (illustration only)', date: '2026-11-19' } }] }));
const decisionCard = (learning: 'low' | 'high', title: string): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', learning, title, ask: 'Which local model should the synthetic summarizer use?',
  comesFrom: 'Goal: summarize synthetic notes on one desktop machine.', standsNow: 'Today: no local model; three sizes were benchmarked.', accepts: { text: true },
  options: [{ id: 'small', label: 'Small model' }, { id: 'medium', label: 'Medium model' }, { id: 'large', label: 'Large model' }],
  decision: { scenario: 'Summarize the same 40 synthetic notes on one machine with 64 GB of memory.', lenses: [
    { id: 'how', title: 'What changes', kind: 'mechanism', cells: ids.map(optionId => ({ optionId, summary: 'One local process', blocks: prose(`One local process serves the ${optionId} model.`) })) },
    { id: 'speed', title: 'Speed', kind: 'bench', cells: bars('Tokens per second', 'tok/s', 120, [96, 48, 18]) },
    { id: 'memory', title: 'Memory', kind: 'bench', cells: bars('Memory', 'GB', 64, [6, 18, 44]) },
    { id: 'quality', title: 'Benchmark score', kind: 'bench', cells: bars('Synthetic summary score', 'points', 100, [61, 74, 82]) },
    { id: 'trade', title: 'Trade-off', kind: 'tradeoff', cells: [
      { optionId: 'small', summary: 'Fast, weaker', blocks: prose('Fast and light; misses details in long notes.') },
      { optionId: 'medium', summary: 'Balanced', blocks: prose('Good summaries; leaves room for other work.') },
      { optionId: 'large', summary: 'Best, heavy', blocks: prose('Best summaries; takes most of the memory.') }] },
    { id: 'risk', title: 'Risk and undo', kind: 'risk', cells: ids.map(optionId => ({ optionId, summary: 'Undo: switch model', blocks: prose('Risk: a weak summary goes unnoticed. Undo: switch the model in one setting.') })) },
  ], agentView: { pick: 'medium', reason: 'The medium model keeps most of the quality and leaves memory for other work.',
    options: [{ optionId: 'small', text: 'Best when speed matters most.' }, { optionId: 'medium', text: 'Best balance for this machine.' }, { optionId: 'large', text: 'Best quality, little memory left.' }] } },
});
const optionsCard = (learning: 'low' | 'high', title: string): QuestionDocument => ({
  schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'system', learning, title, ask: 'Where should the synthetic export run?',
  comesFrom: 'Goal: one export of the synthetic notes each night.', standsNow: 'Today: the export runs by hand.', accepts: { text: true },
  options: [
    { id: 'local', label: 'On this machine', consequence: 'Runs at 02:00 when the machine is awake.', cost: '1 hour of work' },
    { id: 'server', label: 'On a small server', consequence: 'Runs every night, even when the machine sleeps.', cost: '2 days of work and 5 € a month', recommended: { reason: 'It runs every night.' } },
    { id: 'none', label: 'Keep by hand', consequence: 'Nothing changes.', cost: 'None' },
  ],
});

const NAME_SHIM = 'globalThis.__name = value => value;';
async function open(page: Page, r: InputRequest, query = '') {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}${query}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
}
const still = async (page: Page, label: string) => {
  const at = await page.evaluate(() => ({ y: scrollY, wide: document.scrollingElement!.scrollWidth - innerWidth }));
  assert.ok(at.y === 0 && at.wide <= 0, `${label}: the window moved or scrolls sideways (${JSON.stringify(at)})`);
};

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });
  const brief = ask(decisionCard('low', 'Local model, brief')), sealed = ask(decisionCard('high', 'Local model, to learn'));
  // The options come in an order that depends on the card's id (shared/card-order.ts). This id puts « On a small server » (the option with a value in every row)
  // first, so the stacked layout shows its block at the top: a random id made the checks below depend on luck, and a click on a block below the fold scrolls the window.
  const columns = ask(optionsCard('low', 'Export place, brief'), '2b0b08c1-d6e7-4267-a53b-1a32e5c91f6f'), columnsSealed = ask(optionsCard('high', 'Export place, to learn'));

  for (const width of [1440, 900, 390]) for (const theme of ['light', 'dark'] as const) {
    if (width === 900 && theme === 'dark') continue;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
    await context.addInitScript(NAME_SHIM);
    await context.addInitScript(t => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', t); } catch {} }, theme);
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    const shot = (name: string) => page.screenshot({ path: join(shots, `${name}-${width}-${theme}.png`) });

    await open(page, brief); await shot('decision');
    if (!before) {
      await still(page, 'decision card');
      // The header line: one quiet link to the profile document, section 3.
      if (width !== 390) assert.equal(await page.locator('.inbox-toolbar__standard a').getAttribute('href'), '/bibliotheque/user-profile#s-inbox-manager');
      assert.equal(await page.getByText('The medium model keeps most of the quality', { exact: false }).count(), 0, 'low learning: the view is hidden at load');
      if (width >= 900) {
        // Options are columns: in every row, cell i starts at the x of option i. Six dimension rows plus the agent's view.
        const grid = await page.evaluate(() => {
          const heads = [...document.querySelectorAll<HTMLElement>('.decision-row--head [role=columnheader] .qopts__item')].map(n => Math.round(n.getBoundingClientRect().x));
          const rows = [...document.querySelectorAll<HTMLElement>('.decision-table > .decision-row:not(.decision-row--head)')].map(row =>
            [...row.querySelectorAll<HTMLElement>(':scope > .decision-cells > [role=cell]')].map(n => Math.round(n.getBoundingClientRect().x)));
          const small = [...document.querySelectorAll<HTMLElement>('.decision-table *')].filter(n => n.childNodes.length && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim()) && n.getClientRects().length)
            .map(n => parseFloat(getComputedStyle(n).fontSize)).filter(size => size < 14);
          return { heads, rows, small: small.length };
        });
        assert.equal(grid.heads.length, 3); assert.equal(grid.rows.length, 7, 'six dimensions and the agent\'s view');
        for (const row of grid.rows) assert.deepEqual(row.map((x, i) => Math.abs(x - grid.heads[i]) <= 2), [true, true, true], `a cell is not under its option: ${JSON.stringify({ heads: grid.heads, row })}`);
        assert.equal(grid.small, 0, 'no text under 14 px in the table');
        // Numbers carry unit and source.
        await page.getByRole('button', { name: 'Everything', exact: true }).click();
        assert.match(await page.locator('.decision-lens[data-lens=speed]').innerText(), /96 tok\/s[\s\S]*synthetic-bench/);
        await still(page, 'decision card, everything open');
        await shot('decision-everything');
        await page.getByRole('button', { name: 'Quiet', exact: true }).click();
        // A click selects; the option does not move.
        const option = page.locator('.decision-options .qopts__item').nth(1), at = await option.boundingBox();
        await option.click(); await page.waitForTimeout(300);
        const after = await option.boundingBox();
        assert.ok(at && after && Math.abs(at.x - after.x) <= 1 && Math.abs(at.y - after.y) <= 1, 'the option moved under the pointer');
        await still(page, 'decision card after a click');
      }
      await page.locator('.decision-agent').scrollIntoViewIfNeeded(); await shot('decision-agent');
      // The control sits in the last row; scrolling is done on purpose above, then it is clicked (a locator click would scroll the window itself).
      await page.getByRole('button', { name: 'Show the recommendation', exact: true }).click();
      await page.locator('.decision-card').getByText('The medium model keeps most of the quality', { exact: false }).waitFor();
      await shot('decision-agent-shown');
    }

    await open(page, sealed); await shot('decision-sealed');
    if (!before) {
      assert.equal(await page.getByText('The medium model keeps most of the quality', { exact: false }).count(), 0, 'high learning: sealed');
      await page.getByRole('button', { name: 'Show the recommendation', exact: true }).click();
      await page.locator('.decision-card').getByText('The medium model keeps most of the quality', { exact: false }).waitFor();
    }

    await open(page, columns); await shot('options');
    if (!before) {
      await still(page, 'options card');
      assert.equal(await page.getByText('It runs every night.').count(), 0, 'low learning: the recommendation is hidden at load');
      assert.equal(await page.getByRole('button', { name: 'Show the recommendation' }).count(), 1);
      if (width >= 760) {
        // #492: columns when the pane gives each option room (1440 px: 720 px), else one block per option (900 px: 608 px).
        const columnsLayout = await page.locator('.qcompare').getAttribute('data-layout') === 'columns';
        // A stacked block shows only the rows its option has a value for (#493): the block that carries all three is the recommended option's, not « the first ».
        const recommended = 'On a small server';
        const rows = page.locator(columnsLayout ? '.qcompare tbody tr' : `.qcompare__block:has(.qopts__label:text-is("${recommended}")) .qcompare__facts > div`);
        assert.equal(await rows.count(), 2, 'at load: what changes, cost');
        await page.getByRole('button', { name: 'Show the recommendation' }).click();
        assert.equal(await rows.count(), 3, 'after the click: what changes, cost, agent\'s view');
        const head = page.locator('.qcompare .qopts__item', { has: page.locator(`.qopts__label:text-is("${recommended}")`) });
        const at = await head.boundingBox();
        await head.click(); await page.waitForTimeout(300);
        const after = await head.boundingBox();
        assert.ok(at && after && Math.abs(at.x - after.x) <= 1 && Math.abs(at.y - after.y) <= 1, 'the column moved under the pointer');
        assert.equal(await page.locator(columnsLayout ? '.qcompare td[data-chosen]' : '.qcompare__block[data-chosen] .qcompare__facts > div').count(), 3, 'the chosen column is marked by tone');
        await still(page, 'options card after a click');
        await shot('options-chosen');
      }
    }
    await open(page, columnsSealed);
    if (!before) {
      assert.equal(await page.getByText('It runs every night.').count(), 0, 'high learning: sealed');
      await page.getByRole('button', { name: 'Show the recommendation' }).click();
      await page.getByText('Recommended: It runs every night.').waitFor();
    }

    // Feedback on the form: one click, kept apart from the answer; the agent's reply shows under it.
    await open(page, columns);
    if (!before) {
      const feedbackButton = page.getByRole('button', { name: /^Feedback on the form/ });
      await feedbackButton.click();
      if (width === 1440 && theme === 'light') {
        await page.getByRole('button', { name: 'This card is unclear', exact: true }).click();
        await page.locator('.inbox-feedback__his', { hasText: 'This card is unclear.' }).waitFor();
        const stored = bench.service.attention.get(columns.id);
        assert.equal(stored.feedback?.[0].text, 'This card is unclear.'); assert.equal(stored.answer, null, 'feedback is not an answer');
        bench.service.attention.replyFeedback(columns.id, caller, { feedbackId: stored.feedback![0].id, text: 'The card now names the cost of each place.', rule: 'skills/ask-owner, Card shapes' });
        await open(page, columns);
        await page.getByRole('button', { name: 'Feedback on the form · 1 reply' }).click();
      }
      await page.locator('.inbox-feedback__reply', { hasText: 'The card now names the cost of each place.' }).waitFor();
      await page.locator('.inbox-feedback').scrollIntoViewIfNeeded();
      await shot('feedback');
      // Observer mode: the count, never his words.
      await open(page, columns, '?observer=1');
      await page.getByRole('button', { name: /^Feedback on the form/ }).click();
      await page.locator('.inbox-feedback__count').waitFor();
      assert.equal(await page.getByText('This card is unclear.').count(), 0, 'observer mode shows no feedback text');
      await page.context().clearCookies();
    }
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
  }
  console.log(`decision-brief: ${before ? 'captures only' : 'ok'} · captures in ${shots}`);
} finally {
  await browser?.close();
  await bench.stop();
}
