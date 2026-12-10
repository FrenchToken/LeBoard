import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { Bench } from '../chat-bench/server';
import { PAGE_GO_AFTER_MS } from '../../server/service';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * #111: Inbox and Artifacts are one thing. Synthetic data only.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-artifacts-111.ts --no-write --shots <directory>
 * --capture-before: the same fixtures against a BASE build in .local/inbox-111-before-dist (built from main), with no
 * safety-net sweep and no chat-question link, because neither existed before. Every write belongs to the throwaway Bench.
 * Checks: 1 (an Inbox page card marks the page read, and Artifacts shows the card's question with the same draft),
 * 2 (wide: question left, page right; phone: stacked), 7 (the safety-net row), 9 (the chat-question receipt), manager mark.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const before = process.argv.includes('--capture-before');
const shotsAt = process.argv.indexOf('--shots');
const shots = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1] : '.local/e2e/inbox-111', before ? 'before' : 'after');
mkdirSync(shots, { recursive: true });
const bench = new Bench();
const dist = before ? '.local/inbox-111-before-dist' : process.env.CHAT_BENCH_DIST!;
await bench.start(dist);
// The author is not a main agent, though its name says manager: no mark.
const author = bench.chat('launch-writer', 'Launch review manager', 2);
const manager = bench.chat('launch-lead', 'Launch lead', 2);
await bench.listen(resolve(dist));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
// The safety net covers only pages published after it started (#207): start it before the first page.
bench.service.pageGoStart(Date.now() - 60_000);
// Any main agent gets the Manager mark, whatever its name (Owner, 12/11): this one is called "Launch lead".
bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: manager.id, label: 'Launch lead' },
  { id: manager.id, nativeId: manager.nativeId, provider: 'claude', title: 'Launch lead' } as never);
const caller = (chat: { id: string; nativeId: string }) => ({ sessionId: chat.id, parent: chat.nativeId, toolUseId: `toolu_${randomUUID().slice(0, 8)}`, attribution: 'confirmed-transcript' as const });
const html = (title: string) => '<!doctype html><html><head><meta charset="utf-8"><style>body{max-width:720px;margin:32px auto;padding:0 16px;font:17px/1.6 system-ui}h1{font-size:28px}</style></head><body>'
  + `<h1>${title}</h1><section id="layouts"><h2>Two layouts</h2><p>Layout one keeps the list beside the page. Layout two stacks them.</p></section>`
  + '<section id="cost"><h2>Cost</h2><p>Both use the same synthetic data. Layout two needs one more screen.</p></section></body></html>';
const publish = (id: string, title: string, purpose = 'explain', by = author) => bench.service.pages.publish({ id, title, project: 'none', purpose, origin: 'work', html: html(title) } as never,
  { provider: 'claude', sessionId: by.nativeId, path: null });
/** The answer controls stay inside the question column (no button runs into the page). Returns the overflow in px. */
const controlsOverflow = (page: Page) => page.evaluate(() => {
  const side = document.querySelector('.reader-side-slot__side');
  if (!side) return null;
  const column = side.getBoundingClientRect();
  return Math.max(0, ...[...side.querySelectorAll('.qform__bar > *, .qform__send')].map(element => {
    const r = element.getBoundingClientRect();
    return r.width === 0 ? 0 : Math.max(r.right - column.right, column.left - r.left);
  }));
});
const fixBar = process.argv.includes('--no-bar-check') ? null : true;
const checkControls = async (page: Page, where: string) => {
  const overflow = await controlsOverflow(page);
  if (overflow === null) return;
  console.error(`controls overflow ${where}: ${overflow.toFixed(1)} px`);
  if (fixBar) { assert.ok(overflow <= 1, `${where}: the answer controls run ${overflow.toFixed(1)} px past the question column`); checks++; }
};
const shot = async (page: Page, name: string) => { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false }); };

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let checks = 0;
const errors: string[] = [];
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const name = `${theme}-${width}`;
    // 1, 2: a page-backed card opened in the Inbox.
    const readId = `launch-layout-${name}`; publish(readId, 'Launch review layout');
    const card = bench.service.attention.ask(caller(manager), { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Pick a launch layout', ask: 'Which layout ships first?',
      accepts: { text: true }, context: [{ type: 'text', md: `[Launch review layout](http://127.0.0.1:47831/artifacts/${readId})` }] } });
    // 1 (reverse): a second page, opened first in Artifacts.
    const backId = `launch-colours-${name}`; publish(backId, 'Launch review colours');
    const back = bench.service.attention.ask(caller(author), { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Pick the badge colour', ask: 'Which colour should the badge use?',
      accepts: { text: true }, context: [{ type: 'text', md: `[Launch review colours](http://127.0.0.1:47831/artifacts/${backId})` }] } });
    // 7: a decision page with no card, older than 5 minutes.
    const goId = `launch-copy-${name}`; publish(goId, 'Launch review copy', 'decide');
    if (!before) assert.equal(bench.service.sweepPageGo(Date.now() + PAGE_GO_AFTER_MS + 1000).length, 1), checks++;
    // 9: a card answered through the agent's chat question tool.
    const chatCard = bench.service.attention.ask(caller(author), { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Build the new library now?', ask: 'Build the new library now?',
      options: [{ id: 'now', label: 'Build it now' }, { id: 'wait', label: 'Wait' }], accepts: { text: true } } });
    if (!before) bench.service.attention.linkChatAnswer(chatCard.id, caller(author), { revision: chatCard.revision,
      message: { at: new Date(Date.now() + 1000).toISOString(), id: randomUUID(), via: 'chat-question', text: 'Build the new library now?\n→ Build it now' } });

    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'card' }, initialize: false });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(value => { try { localStorage.setItem('master-board.theme', value); localStorage.setItem('master-board.locale', 'en'); } catch { /* A sandboxed frame. */ } }, theme);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(`${name}: ${error.message}`));

    await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
    await page.frameLocator('iframe.pages-frame').locator('#layouts').waitFor({ timeout: 15_000 });
    await page.locator('.reader-side-slot__side .qform__text').first().waitFor();
    const geometry = await page.evaluate(() => [document.querySelector('.reader-side-slot__side')!, document.querySelector('.reader-side-slot__page')!]
      .map(element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }))
      .then(([side, page]) => ({ side, page }));
    if (width >= 1200) assert.ok(geometry.side.right <= geometry.page.left + 1, `wide: question left, page right (${JSON.stringify(geometry)})`);
    else assert.ok(geometry.side.top >= geometry.page.bottom - 1 || geometry.page.top >= geometry.side.bottom - 1, `phone: stacked (${JSON.stringify(geometry)})`);
    checks++;
    // Check 1: opening the card marks the same page version read, the record Artifacts reads.
    for (let i = 0; i < 50 && !bench.service.pages.get(readId).read; i++) await page.waitForTimeout(100);
    assert.equal(bench.service.pages.get(readId).read, true, 'the Inbox marks the page read in Artifacts'); checks++;
    await checkControls(page, `card ${name}`);
    await shot(page, `inbox-page-card-${name}`);

    // Check 1, the reverse: Artifacts shows the card's question at the page, with the same draft as the Inbox.
    await page.goto(`${bench.base}/artifacts/${backId}`);
    await page.frameLocator('iframe.pages-frame').locator('#layouts').waitFor({ timeout: 15_000 });
    assert.equal(bench.service.pages.get(backId).read, true); checks++;
    const field = page.locator(`[id="q-${back.id}"] .qform__text`).first();
    await field.waitFor(); await field.fill('Use the calm blue.');
    await page.waitForTimeout(600);
    await shot(page, `artifacts-question-${name}`);
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(back.id)}`);
    await page.locator('.reader-side-slot__side .qform__text').first().waitFor();
    assert.equal(await page.locator('.reader-side-slot__side .qform__text').first().inputValue(), 'Use the calm blue.', 'the same draft in the Inbox'); checks++;

    // The list: the safety-net row and the manager mark.
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'list' }, initialize: false });
    await page.evaluate(() => localStorage.setItem('master-board:inbox-view', 'list'));
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.qrow').first().waitFor();
    if (!before) {
      await page.locator('.qrow__title', { hasText: 'Ton go sur une page' }).first().waitFor(); checks++;
      assert.ok(await page.locator(`.qrow[data-request="${card.id}"] .qrow__activity--manager`).count() === 1, 'a main agent named "Launch lead" has the mark'); checks++;
      assert.equal(await page.locator(`.qrow[data-request="${back.id}"] .qrow__activity--manager`).count(), 0, 'an agent outside the main list has no mark, even named manager'); checks++;
    }
    await page.locator('.reader-side-slot__side .qform__bar').first().waitFor({ timeout: width >= 1200 ? 15_000 : 1 }).catch(() => undefined);
    await checkControls(page, `list ${name}`);
    await shot(page, `inbox-list-${name}`);
    if (!before) {
      await page.locator('.qrow__title', { hasText: 'Ton go sur une page' }).first().click();
      await page.frameLocator('iframe.pages-frame').locator('#layouts').waitFor({ timeout: 15_000 });
      await page.locator('.reader-side-slot__side .qform__bar').first().waitFor();
      await checkControls(page, `safety net ${name}`);
      await shot(page, `inbox-safety-net-${name}`);
      await page.goto(`${bench.base}/inbox/${encodeURIComponent(chatCard.id)}?tab=answered`);
      await page.getByText('Your answer to the agent’s question in its chat', { exact: false }).first().waitFor(); checks++;
      await shot(page, `inbox-chat-question-${name}`);
    }
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'card' }, initialize: false });
    await context.close();
    console.error(`pass: ${name}`);
  }
  assert.deepEqual(errors, []);
  console.error(`pass: #111 inbox and artifacts, ${checks} checks${before ? ' (before)' : ''}.`);
} finally {
  await browser?.close();
  await content.close?.();
  await bench.stop();
}
