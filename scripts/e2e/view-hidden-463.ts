import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #463 (20/11): the agent's view and the recommendation are hidden first on EVERY card; one real click on « Show the recommendation » shows them.
 * Four cards (ui with a recommended option, system comparison with agentView, parts, fact), each at 1291x1133 and 390x844, low and high learning:
 * at load the reason is absent from the card's innerText and from every title / aria-label; after the click it shows; the button does not move;
 * choosing an option does not reveal it. Real mouse clicks only (page.mouse.click at a visible point). Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/view-hidden-463.ts --no-write [-- --shots <dir>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = resolve(arg('--shots') ?? join(home, 'view-hidden-463')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('view-hidden', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-view-hidden', attribution: 'confirmed-transcript' as const };
const ask = (document: QuestionDocument) => bench.service.attention.ask(caller, { requestId: randomUUID(), document });
const head = { schema: 'board.question/1', format: 'choose', purpose: 'decision', accepts: { text: true }, comesFrom: 'Goal: a synthetic notes tool.', standsNow: 'Today: three ideas.' } as const;
const ids = ['a', 'b', 'c'] as const;
const prose = (text: string) => [{ type: 'text' as const, text }];

type Case = { name: string; reason: string; request: InputRequest };
const cases = (learning: 'low' | 'high'): Case[] => [
  { name: 'ui', reason: `UIREASON-${learning} the newest note first.`, request: ask({ ...head, subject: 'ui', learning, title: `Notes screen ${learning}`, ask: 'What comes first on the notes screen?',
    options: [{ id: 'today', label: 'Keep today' }, { id: 'recent', label: 'Latest first', recommended: { reason: `UIREASON-${learning} the newest note first.` } }] }) },
  { name: 'system', reason: `SYSREASON-${learning} balanced for this machine.`, request: ask({ ...head, subject: 'system', learning, title: `Local model ${learning}`, ask: 'Which local model?',
    options: [{ id: 'a', label: 'Small model' }, { id: 'b', label: 'Medium model' }, { id: 'c', label: 'Large model' }],
    decision: { scenario: 'Summarize 40 synthetic notes on one machine.', lenses: [
      { id: 'how', title: 'What changes', kind: 'mechanism', cells: ids.map(optionId => ({ optionId, summary: 'One local process', blocks: prose(`One local process serves ${optionId}.`) })) },
      { id: 'trade', title: 'Trade-off', kind: 'tradeoff', cells: ids.map(optionId => ({ optionId, summary: 'Trade', blocks: prose(`Trade-off of ${optionId}.`) })) },
      { id: 'risk', title: 'Risk and undo', kind: 'risk', cells: ids.map(optionId => ({ optionId, summary: 'Undo: switch', blocks: prose('Risk: a weak summary. Undo: switch the model.') })) },
    ], agentView: { pick: 'b', reason: `SYSREASON-${learning} balanced for this machine.`, options: [{ optionId: 'a', text: 'Fast.' }, { optionId: 'b', text: 'Balanced.' }, { optionId: 'c', text: 'Heavy.' }] } } }) },
  { name: 'parts', reason: `PARTREASON-${learning} keep it.`, request: ask({ ...head, learning, title: `Two limits ${learning}`, ask: 'Set these limits.',
    parts: [1, 2].map(n => ({ id: `q${n}`, ask: `Keep limit ${n}?`, options: [{ id: 'keep', label: 'Keep it', recommended: { reason: `PARTREASON-${learning} keep it.` } }, { id: 'drop', label: 'Drop it' }] })) }) },
  { name: 'fact', reason: `FACTREASON-${learning} it is in the repo.`, request: ask({ ...head, kind: 'fact', subject: 'other', learning, title: `Where is it ${learning}`, ask: 'Where is the synthetic file?',
    options: [{ id: 'repo', label: 'In the repo', recommended: { reason: `FACTREASON-${learning} it is in the repo.` } }, { id: 'disk', label: 'On the disk' }] }) },
];

async function open(page: Page, r: InputRequest) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}`);
  await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
}
/** The text a reader or a pointer could find in the card: innerText plus every title and aria-label inside it. */
const cardText = (page: Page, request: InputRequest) => page.evaluate(id => {
  const root = document.querySelector(`.inbox-document[data-question="${id}"]`) ?? document.body;
  return [(root as HTMLElement).innerText, ...[...root.querySelectorAll('[title],[aria-label]')].flatMap(n => [n.getAttribute('title') ?? '', n.getAttribute('aria-label') ?? ''])].join('\n');
}, request.id);
const buttons = (page: Page) => page.locator('.inbox-document .qopts__reveal:visible');
/** Real mouse click at the middle of a visible box; scrolls only when the box is outside the window. */
async function mouseClick(page: Page, loc: ReturnType<Page['locator']>) {
  // Scroll the control to the middle of the window first, then click at its centre: the point is visible and uncovered.
  await loc.evaluate(n => n.scrollIntoView({ block: 'center' })); await page.waitForTimeout(150);
  const box = await loc.boundingBox(); assert.ok(box, 'the control has no box');
  const reached = await loc.evaluate((n, [x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && n.contains(hit); }, [box.x + box.width / 2, box.y + box.height / 2]);
  assert.ok(reached, 'another element covers the click point');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(300);
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board:inbox-view': 'list' });
  for (const [width, height] of [[1291, 1133], [390, 844]]) for (const learning of ['low', 'high'] as const) {
    const context = await browser.newContext({ viewport: { width, height } });
    await context.addInitScript('globalThis.__name = value => value;');
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch {} });
    const page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    for (const c of cases(learning)) {
      const tag = `${c.name} ${learning} ${width}px`, word = c.reason.split(' ')[0];
      await open(page, c.request);
      assert.ok(!(await cardText(page, c.request)).includes(word), `${tag}: the reason shows at load`);
      const control = buttons(page).first(); await control.waitFor();
      assert.equal(await control.textContent(), 'Show the recommendation', `${tag}: label`);
      assert.ok(await control.count() >= 1, `${tag}: no control`);
      await control.evaluate(n => n.scrollIntoView({ block: 'center' })); await page.waitForTimeout(150);
      const at = await control.boundingBox();
      await mouseClick(page, control);
      const after = await control.boundingBox();
      const shown = await cardText(page, c.request);
      assert.ok(shown.includes(word), `${tag}: the reason is absent after the click`);
      assert.ok(at && after && Math.abs(at.x - after.x) <= 1 && Math.abs(at.y - after.y) <= 1, `${tag}: the control moved (${JSON.stringify({ at, after })})`);
      await page.screenshot({ path: join(shots, `${c.name}-${learning}-${width}-open.png`) });
      await mouseClick(page, control);
      assert.ok(!(await cardText(page, c.request)).includes(word), `${tag}: a second click does not hide it`);
      // His choice does not open it (on a phone a plain button also sends the answer).
      const option = page.locator('.inbox-document .qopts__item:visible, .inbox-document .decision-options .qopts__item:visible').first();
      await mouseClick(page, option);
      assert.ok(!(await cardText(page, c.request)).includes(word), `${tag}: choosing an option revealed the reason`);
      await page.waitForTimeout(500);
    }
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();
  }
  console.log(`view-hidden-463: ok · captures in ${shots}`);
} finally { await browser?.close(); await bench.stop(); }
