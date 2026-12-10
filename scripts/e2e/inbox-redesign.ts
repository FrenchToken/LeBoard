import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--capture-before');
// Video recording uses the installed encoder through a link inside this throwaway HOME.
const revision = JSON.parse(readFileSync(new URL('../../node_modules/playwright-core/browsers.json', import.meta.url), 'utf8')).browsers.find((browser: any) => browser.name === 'ffmpeg').revision;
const encoderDir = join(home, process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright', `ffmpeg-${revision}`);
mkdirSync(encoderDir, { recursive: true });
const encoder = join(encoderDir, process.platform === 'darwin' ? 'ffmpeg-mac' : 'ffmpeg-linux');
if (!existsSync(encoder)) symlinkSync(execFileSync('/usr/bin/which', ['ffmpeg'], { encoding: 'utf8', env: { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' } }).trim(), encoder);
const out = resolve('.local/e2e/inbox-redesign', before ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const authors = [0, 1, 2].map(i => bench.chat(`inbox-author-${i}`, `Sample builder ${i + 1}`, 2));
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = (i: number) => ({ sessionId: authors[i].id, parent: authors[i].nativeId, toolUseId: `toolu_inbox_${i}`, attribution: 'confirmed-transcript' as const });
const cards = authors.map((_, i) => bench.service.attention.ask(caller(i), { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: ['Choose a sample layout', 'Set the sample retry limit', 'Pick the sample export format'][i],
  comesFrom: 'The sample workspace needs one default.', standsNow: 'The builder has prepared two alternatives.', ask: ['Which layout should open first?', 'How many retries should the sample use?', 'Which format should the sample export?'][i],
  options: [{ id: 'first', label: ['Reading column', 'Two retries', 'JSON'][i] }, { id: 'second', label: ['Two columns', 'Three retries', 'CSV'][i] }], accepts: { text: true },
} } as never));
bench.service.pages.publish({ id: 'sample-inbox-page', title: 'Sample workspace settings', project: 'master-board', purpose: 'explain', origin: 'work', html: deckPageHtml() } as never,
  { provider: 'claude', sessionId: authors[0].nativeId, path: null });
const deck = bench.service.attention.ask(caller(0), { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Review sample settings', ask: 'Choose the defaults for this sample.', comesFrom: 'The sample needs readable settings.', standsNow: 'Each setting changes its own region.', accepts: { text: true },
  context: [{ type: 'text', md: '[Read the sample](/artifacts/sample-inbox-page)' }], parts: deckParts,
} } as never);
const deliveries: { to: string; text: string; id: string }[] = [];
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (to: string, text: string, id: string) => {
  deliveries.push({ to, text, id }); return { state: 'queued', transport: 'native-chat', receiptId: id, code: null };
} });
const previewCard = (kind: 'draw' | 'html') => bench.service.attention.ask(caller(2), { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: `Sample ${kind} preview`, ask: 'Which sample flow should run?', comesFrom: 'The sample needs one flow.', standsNow: 'The two flows share a worker.', accepts: { text: true },
  options: [{ id: 'first', label: 'Worker to store' }, { id: 'second', label: 'Store to worker' }],
  preview: kind === 'draw' ? { today: { draw: { nodes: [{ id: 'worker', kind: 'server', label: 'Worker' }, { id: 'store', kind: 'database', label: 'Store' }], edges: [{ from: 'worker', to: 'store' }] } },
    options: { second: { draw: { nodes: [{ id: 'worker', kind: 'server', label: 'Worker', value: 'Reading' }, { id: 'store', kind: 'database', label: 'Store' }, { id: 'queue', kind: 'queue', label: 'Queue' }], edges: [{ from: 'store', to: 'worker' }, { from: 'worker', to: 'queue' }] } } } }
    : { today: { html: '<div class="v-box">Worker → Store</div>', rows: [{ name: 'Direction', value: 'Write' }] }, options: { second: { html: '<div class="v-box">Store → Worker</div>', rows: [{ name: 'Direction', value: 'Read' }] } } },
} } as never);
const draw = previewCard('draw'), picture = previewCard('html');
const stepIds = ['tool-search', 'stop-job', 'subagent', 'compaction-units', 'telemetry', 'parallel'];
const stepHtml = (followUp = '') => '<!doctype html><html><head><style>body{font:17px/1.5 system-ui;margin:28px;color:CanvasText;background:Canvas}section{padding:24px 0;border-bottom:1px solid #8885}h2{font-size:22px}</style></head><body>'
  + stepIds.map(id => `<section id="${id}"><h2>${id}</h2><p>Sample history for this setting.</p>${id === 'stop-job' ? followUp : ''}</section>`).join('') + '</body></html>';
const publishSteps = (body: string) => bench.service.pages.publish({ id: 'sample-open-steps', title: 'Sample decision history', project: 'master-board', purpose: 'explain', origin: 'work', html: body } as never, { provider: 'claude', sessionId: authors[0].nativeId, path: null });
publishSteps(stepHtml()); bench.service.pages.markRead('sample-open-steps', 1);
const stepDocument = (ids: string[]) => ({ schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Sample open decisions', comesFrom: 'Choose the remaining settings.', standsNow: 'Three settings are already settled.', ask: 'Describe the remaining settings.', accepts: { text: true }, context: [{ type: 'text', md: '/artifacts/sample-open-steps' }], parts: ids.map(id => ({ id, step: id, ask: `Describe ${id}.` })) });
const original = bench.service.attention.ask(caller(0), { requestId: randomUUID(), document: stepDocument(stepIds) } as never);
const stepCard = bench.service.attention.revise(original.id, caller(0), original.revision, stepDocument(['tool-search', 'subagent', 'compaction-units']));
publishSteps(stepHtml('<p id="sample-follow-up">A new sample explanation.</p>'));
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
const errors: string[] = [];
let checks = 0;
try {
  if (!process.argv.includes('--preview-only') && !process.argv.includes('--functional-only')) for (const shape of ['square', 'soft']) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(({ theme, shape }) => { try { localStorage.setItem('master-board.theme', theme); localStorage.setItem('master-board:shape', shape); } catch {} }, { theme, shape });
    const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(cards[0].id)}`);
    await page.locator('.qform textarea').first().waitFor();
    await page.waitForFunction(() => !document.querySelector('.is-booting, .route-loading, .workspace-pending'));
    // #229 (42aed06, « Inbox card redesign: one column, question first ») renamed the card's source line
    // `.inbox-card-source` to `.inbox-document__source`; it still names the asker (#398: selector only).
    if (!before) await page.locator('.inbox-document__source > span').filter({ hasText: 'Sample builder' }).waitFor();
    await page.waitForTimeout(350); await page.screenshot({ path: join(out, `card-${width}-${theme}-${shape}.png`), fullPage: true });
    if (!before) {
      assert.equal(await page.locator('.inbox-workspace[data-view="card"]').count(), 1); checks++;
      assert.equal(await page.locator('select:visible').count(), 0); checks++;
      const small = await page.locator('.inbox-workspace').evaluate(root => [...root.querySelectorAll('*')].filter(node => [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' && parseFloat(getComputedStyle(node).fontSize) < 14).map(node => ({ tag: node.tagName, class: node.className, size: getComputedStyle(node).fontSize })));
      assert.deepEqual(small, []); checks++;
      await page.getByRole('radio', { name: 'List', exact: true }).click();
      await page.locator('.inbox-workspace[data-view="list"]').waitFor();
      await page.waitForTimeout(350); await page.screenshot({ path: join(out, `list-${width}-${theme}-${shape}.png`), fullPage: true });
      await page.reload(); await page.locator('.inbox-workspace[data-view="list"]').waitFor(); checks++;
      await page.getByRole('radio', { name: 'One card', exact: true }).click();
      await page.locator('.inbox-workspace[data-view="card"]').waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth); assert.equal(overflow, false); checks++;
    }
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(deck.id)}`);
    // #229 (42aed06) replaced the Inbox deck (`.qdeck__card`) with one card whose parts sit in `.inbox-document`
    // (`.qpart`, stepper); the deck stays only in the Artifacts reader. The card still opens on its part (#398).
    await page.locator('.inbox-document .qpart').first().waitFor();
    await page.waitForTimeout(350); await page.screenshot({ path: join(out, `page-${width}-${theme}-${shape}.png`), fullPage: false });
    if (!before) { assert.equal(await page.locator('.pend').count(), 0); checks++; }
    await context.close();
  }
  // Record both option paths in each theme and width. A baseline build runs the same clicks.
  if (!process.argv.includes('--functional-only')) for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, recordVideo: { dir: join(out, 'motion'), size: { width, height: 1000 } } });
    await context.addInitScript(() => { try { localStorage.setItem('master-board:inbox-view', 'card'); } catch {} });
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(draw.id)}`);
    await page.locator('.cfig-node[data-node="worker"], .cfig-node').first().waitFor();
    await page.getByRole('radio', { name: 'Store to worker', exact: true }).click();
    if (!before) {
      const moving = await page.locator('[data-node="worker"]').evaluate(node => node.getAnimations().length > 0); assert.equal(moving, true); checks++;
      // The morph ends at full opacity. Wait for its animations to finish (a loaded machine runs them slower than 300 ms).
      // The morph is still short (the old fixed 300 ms wait): no finite animation runs longer than 300 ms.
      const longest = await page.evaluate(() => Math.max(0, ...(document.querySelector('[data-node="queue"]')!.closest('svg')!.getAnimations({ subtree: true })).filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => { const timing = animation.effect!.getTiming(); return Number(timing.delay ?? 0) + Number(timing.duration ?? 0); })));
      assert.ok(longest <= 300, `the morph ends within 300 ms (${longest} ms)`); checks++;
      await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined))));
      assert.equal(await page.locator('[data-node="queue"]').evaluate(node => getComputedStyle(node).opacity), '1'); checks++;
    }
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(picture.id)}`);
    await page.locator('.cscene__picture').waitFor();
    await page.getByRole('radio', { name: 'Store to worker', exact: true }).click();
    if (!before) {
      // #229 (42aed06): the still picture changes in place, with no cross-fade (#398: this assertion followed the old
      // 200 ms fade). One picture shows the option's content, and the changed tile is marked.
      await page.frameLocator('.cscene__picture').getByText('Store → Worker', { exact: true }).waitFor(); checks++;
      assert.equal(await page.locator('.cscene__picture').count(), 1); checks++;
      assert.equal(await page.locator('.cscene__tile.is-changed').count(), 1); checks++;
    }
    await page.waitForTimeout(350); await page.screenshot({ path: join(out, `preview-${width}-${theme}.png`), fullPage: true });
    const recording = page.video(); await context.close(); await recording?.saveAs(join(out, `preview-${width}-${theme}.webm`));
  }
  if (!before && !process.argv.includes('--preview-only')) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(stepCard.id)}`);
    const frame = page.frameLocator('iframe.pages-frame');
    // #243 (cb02970, « Inbox card: compact layout, linked page in its own pane ») moved the linked page into the card's
    // own pane, at scale 1 and whole: the section folds and « new explanation » marks of #179 stay in the Artifacts
    // reader (#398: these checks followed the old reader slot). The pane shows every section and the new block.
    await frame.locator('#sample-follow-up').waitFor();
    await page.waitForTimeout(400); // The pane centres the first part over 300 ms.
    // #269 (b701e43, « Inbox: one fixed shell, question pane beside the page at scale 1 ») replaced the resizable side
    // slot with a fixed shell (board-ui-design principle 1): the question pane keeps 400 px beside the page pane, which
    // takes the rest at scale 1 (#398: this assertion checked the old resize handle).
    const question = (await page.locator('.inbox-document--paned > .inbox-document__question').boundingBox())!, pane = (await page.locator('.inbox-page-pane').boundingBox())!;
    assert.equal(Math.round(question.width), 400); assert.ok(pane.x >= question.x + question.width - 1 && pane.width > 500, JSON.stringify({ question, pane })); checks++;
    assert.equal(await frame.locator('[data-mb-fold]').count(), 0); checks++;
    for (const id of stepIds) await frame.locator(`section#${id}`).waitFor(); checks++;
    assert.equal(await frame.locator('#stop-job #sample-follow-up').count(), 1); checks++;
    // He interacts with the page: the pane records it read (docs/inbox-page.md, restored in #398).
    await frame.locator('#telemetry h2').click();
    await page.waitForTimeout(350); await page.screenshot({ path: join(out, 'open-steps.png'), fullPage: false });
    await page.waitForFunction(async () => { const response = await fetch('/api/page-record?key=page%3Asample-open-steps'); return response.ok && (await response.json()).read?.version === '2'; }); checks++;
    assert.equal(bench.service.pageRecords.record('page:sample-open-steps').read?.version, '2'); checks++;
    await page.getByRole('button', { name: 'Comment on the page', exact: true }).click();
    await page.locator('.note-composer textarea').fill('Sample saved page comment.');
    assert.equal(await page.locator('.note-composer__send').innerText(), 'Save'); checks++;
    assert.equal(await page.locator('.note-composer').getByRole('button', { name: 'Send now', exact: true }).count(), 1); checks++;
    await page.locator('.note-composer__send').click();
    await page.locator('.note-card--draft .note-composer textarea').waitFor({ state: 'hidden' });
    await page.goto(`${bench.base}/artifacts/sample-open-steps`);
    await page.locator('.pend').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Read', exact: true }).count(), 1); checks++;
    assert.equal(await page.getByRole('button', { name: 'Understood well', exact: true }).count(), 1); checks++;
    assert.equal(await page.getByRole('button', { name: 'Not understood well', exact: true }).count(), 1); checks++;
    await page.waitForTimeout(150); assert.equal(await page.frameLocator('iframe.pages-frame').locator('[data-mb-state="new"]').count(), 0); checks++;
    // Three plain drafts survive navigation and one Send submits all three.
    for (const [index, card] of cards.entries()) {
      await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
      await page.locator('.qform textarea').fill(`Sample answer ${index + 1}`);
    }
    await page.locator('.inbox-send-all').getByText('3 answers and 1 comment ready', { exact: true }).waitFor();
    await page.setViewportSize({ width: 375, height: 1000 });
    const bar = await page.locator('.inbox-send-all').boundingBox(), stage = await page.locator('.inbox-card-stage').boundingBox();
    assert.ok(bar && stage && bar.y >= stage.y + stage.height - 1); checks++;
    await page.waitForTimeout(350); await page.screenshot({ path: join(out, 'send-all-375.png'), fullPage: true });
    await page.route('**/api/inbox/send', async route => {
      bench.service.attention.revise(cards[1].id, caller(1), cards[1].revision, { ...cards[1].document!, ask: 'A revised sample question?' });
      await route.continue();
    }, { times: 1 });
    const sent = await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname === '/api/inbox/send'), page.locator('.inbox-send-all').getByRole('button', { name: 'Send all', exact: true }).click()]);
    const batch = await sent[0].json(); assert.equal(batch.answers.filter((row: any) => row.request).length, 2); checks++;
    await page.locator('.inbox-send-all [role="alert"]').waitFor();
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(cards[1].id)}`);
    assert.equal(await page.locator('.qform textarea').inputValue(), 'Sample answer 2'); checks++;
    assert.equal(bench.service.attention.get(cards[0].id).answer?.text, 'Sample answer 1'); checks++;
    assert.equal(bench.service.attention.get(cards[2].id).answer?.text, 'Sample answer 3'); checks++;
    assert.equal((await bench.service.noteOutbox.snapshot()).count, 0); checks++;
    assert.ok(deliveries.some(delivery => delivery.to === authors[0].id && delivery.text.includes('Sample answer 1') && delivery.text.includes('Sample saved page comment.'))); checks++;
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByRole('radio', { name: 'Codex', exact: true }).click();
    await page.getByRole('heading', { name: 'No question matches', exact: true }).waitFor(); checks++;
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.locator('.qform').first().waitFor(); checks++;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(draw.id)}`);
    await page.getByRole('radio', { name: 'Worker to store', exact: true }).click();
    assert.equal(await page.locator('.cfig').evaluate(node => node.getAnimations({ subtree: true }).length), 0); checks++;
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(picture.id)}`);
    await page.getByRole('radio', { name: 'Worker to store', exact: true }).click();
    assert.equal(await page.locator('.cscene__picture').count(), 1); checks++;
    assert.equal(await page.locator('.cscene').evaluate(node => node.getAnimations({ subtree: true }).length), 0); checks++;
    // A new empty Inbox has one next action and no owner name.
    for (const request of bench.service.attention.list()) if (!request.answer && !request.closed) bench.service.attention.close(request.id, request.revision, request.contentHash, 'source-cancelled');
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.inbox-zero').waitFor(); assert.equal(await page.locator('.inbox-zero button').count(), 1); checks++;
    await context.close();
  }
  assert.deepEqual(errors, []); checks++;
  console.log(JSON.stringify({ checks, errors, screenshots: out }));
} finally { await browser.close(); await content.close(); await bench.stop(); }
