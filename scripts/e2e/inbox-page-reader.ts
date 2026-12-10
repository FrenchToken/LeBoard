import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-page-reader.ts --no-write --shots <directory>
 * --capture-before captures the same fixtures against a BASE build supplied with --no-build.
 * The normal run captures after-change, drafted and answered states. Both routes use the same step and version.
 * Every write belongs to the throwaway Bench. No real Board, native job, Keychain or provider is used.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt < 0 ? null : process.argv[shotsAt + 1];
if (shotsAt >= 0 && (!shots || shots.startsWith('--'))) throw Error('--shots needs a directory.');
if (shots) mkdirSync(shots, { recursive: true });
const baseline = process.argv.includes('--capture-before');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('shared-reader-author', 'Synthetic page author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_shared_reader', attribution: 'confirmed-transcript' as const };
const messages: string[] = [];
// A capture adapter replaces answer and comment delivery. It never contacts a native runtime.
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (_to: string, text: string) => {
  messages.push(text); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
} });
(bench.service as any).sendQuestionAnswer = async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null });
const publish = (id: string, version: number) => bench.service.pages.publish({ id, title: 'Synthetic settings page',
  project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><head><meta charset="utf-8"><style>body{max-width:760px;margin:32px auto;padding:0 16px;font:17px/1.6 system-ui}h1{font-size:28px}section{padding:18px 0}p{margin:8px 0}</style></head><body>'
    + `<h1>Four settings, version ${version}</h1>`
    + [1, 2, 3, 4].map(i => `<section id="step-${i}"><h2>Setting ${i}</h2><p id="passage-${i}">The synthetic worker saves one row before it sends one receipt.</p></section>`).join('') + '</body></html>',
} as never, { provider: 'claude', sessionId: author.nativeId, path: null });
const ask = (context: string, parts = false) => bench.service.attention.ask(caller, { requestId: randomUUID(), ...(parts ? { document: {
  schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Review four settings', ask: 'Describe the four settings, then send once.',
  comesFrom: 'Keep the synthetic service available.', standsNow: 'Review four related settings.', accepts: { text: true },
  context: [{ type: 'text', md: context }],
  parts: [1, 2, 3, 4].map(i => ({ id: `p${i}`, ask: `Describe setting ${i}.`, step: `step-${i}` })),
} satisfies QuestionDocument } : { question: 'Keep the synthetic setting?', context }) });
const inbox = (request: InputRequest) => `${bench.base}/inbox/${encodeURIComponent(request.id)}`;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
const frameReady = async (page: Page) => {
  await page.frameLocator('iframe.pages-frame').locator('#step-2').waitFor({ timeout: 15_000 });
  if (!baseline) {
    // The old in-page part slots were replaced by the deck and its answered panel.
    await page.locator('.qdeck').waitFor();
    if (await page.locator('.qdeck--panel').count()) {
      assert.equal(await page.locator('.qdeck__answers li').count(), 4);
    } else {
      await page.locator('.qdeck__card[data-state="active"]').waitFor();
      assert.equal(await page.locator('.qdeck__card[data-state="active"]').count(), 1);
    }
  }
};
const waitSaved = async (page: Page) => {
  await page.waitForFunction(() => document.querySelector('.qdeck__bar .qform__send')?.textContent?.trim() === 'Send 4 drafts');
  await page.getByText('Draft saved', { exact: true }).waitFor();
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const name = `${theme}-${width}`, id = `synthetic-reader-${name}`;
    publish(id, 1); publish(id, 2);
    const request = ask(`[Read the settings](/artifacts/${id}?v=1#step-2)`, true);
    bench.resetDisplay();
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    // #478: nothing stored now shows his private items; these checks start from his stored Hide, once per tab.
    await context.addInitScript(() => { try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* A sandboxed frame. */ } });
    await context.addInitScript(value => { if (window !== window.top) return; try { localStorage.setItem('master-board.theme', value); } catch { /* A sandboxed page frame has no storage. */ } }, theme);
    const page = await context.newPage(), errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const before = messages.length;
    await page.goto(inbox(request)); await frameReady(page);
    if (baseline) {
      await shot(page, `inbox-before-${name}`);
      await page.goto(`${bench.base}/artifacts/${id}?v=1#step-2`); await frameReady(page);
      await shot(page, `artifacts-before-${name}`);
      await context.close(); continue;
    }
    assert.equal(await page.locator('.inbox-reader .pages').count(), 1, 'Inbox uses the page reader');
    assert.equal(await page.locator('.linked-page').count(), 0, 'there is no second embedded layout');
    assert.equal(await page.locator('.qpart').count(), 4);
    assert.equal(await page.locator('.qform__send').count(), 1);
    assert.match(await page.locator('iframe.pages-frame').getAttribute('src') ?? '', /\/1\?theme=/);
    await shot(page, `inbox-after-${name}`);
    for (let i = 1; i <= 4; i++) {
      if (await page.locator('.qdeck__picker').isVisible()) await page.locator('.qdeck__picker').click();
      await page.locator('.qdeck__part').nth(i - 1).click();
      await page.locator(`[data-part="p${i}"] textarea`).fill(`Synthetic draft ${i}.`);
    }
    await waitSaved(page); await shot(page, `inbox-drafted-${name}`);
    assert.equal(Object.keys(bench.service.attention.draft(request.id).parts).length, 4);
    await page.reload(); await frameReady(page); await waitSaved(page);
    for (let i = 1; i <= 4; i++) assert.equal(await page.locator(`[data-part="p${i}"] textarea`).inputValue(), `Synthetic draft ${i}.`);

    // A real SPA link, followed by browser Back, preserves the exact version, step and four drafts.
    await page.locator('.reader-bar').getByRole('link', { name: 'Open the page alone' }).click();
    await frameReady(page); await waitSaved(page);
    assert.match(page.url(), new RegExp(`/artifacts/${id}\\?v=1#step-2$`));
    await shot(page, `artifacts-after-${name}`);
    await page.goBack(); await frameReady(page); await waitSaved(page);

    // A passage thread has one root and one receipt through both routes.
    await page.frameLocator('iframe.pages-frame').locator('#passage-2').evaluate(node => {
      const range = document.createRange(); range.setStart(node.firstChild!, 4); range.setEnd(node.firstChild!, 20);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('.note-composer textarea').fill('Synthetic passage question.');
    await page.locator('.note-composer').getByRole('button', { name: 'Send now', exact: true }).click();
    await page.locator('.note-composer textarea').waitFor({ state: 'hidden' });
    const root = bench.service.pageNotes.list(id).find(note => note.kind === 'comment')!;
    assert.ok(root.anchor?.selector); assert.ok(root.delivery);
    const receipt = root.delivery;
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: author.nativeId }, { action: 'reply', requestId: randomUUID(), noteId: root.id, text: 'Synthetic reply in the same thread.' });
    const peer = await context.newPage();
    await peer.goto(`${bench.base}/artifacts/${id}?v=1#step-2`); await frameReady(peer); await waitSaved(peer);
    await peer.getByText('Synthetic passage question.', { exact: true }).waitFor();
    await peer.getByText('Synthetic reply in the same thread.', { exact: true }).waitFor();
    assert.equal(bench.service.pageNotes.thread(root.id).length, 2);
    assert.deepEqual(bench.service.pageNotes.get(root.id).delivery, receipt, 'reading through another route never resends the thread');

    // Both tabs send their displayed draft concurrently. One POST succeeds and one conflicts.
    let release!: () => void;
    const barrier = new Promise<void>(done => { release = done; });
    let sends = 0;
    const statuses: number[] = [];
    const answerPath = `/api/requests/${encodeURIComponent(request.id)}/answer`;
    await context.route(`**${answerPath}`, async route => {
      if (++sends === 2) release();
      await barrier; await route.continue();
    });
    const responses = [page, peer].map(tab => tab.waitForResponse(response => new URL(response.url()).pathname === answerPath));
    await Promise.all([page.locator('.qform__send').click(), peer.locator('.qform__send').click()]);
    statuses.push(...(await Promise.all(responses)).map(response => response.status()));
    await page.goto(inbox(request) + '?tab=answered');
    await Promise.all([page.locator('.qdeck--panel .qreceipt-line').waitFor(), peer.locator('.qdeck--panel .qreceipt-line').waitFor()]);
    assert.deepEqual(statuses.sort(), [200, 409]);
    await context.unroute(`**${answerPath}`);
    await bench.service.questionAnswers.deliver(request.id);
    assert.equal(messages.length, before + 1);
    assert.equal(bench.service.attention.mailbox(caller).unread.filter(item => item.questionId === request.id).length, 1);
    assert.equal(bench.service.attention.get(request.id).answer?.parts?.length, 4);
    assert.equal(bench.service.pages.list().filter(page => page.id === id).length, 1);
    await shot(page, `inbox-answered-${name}`);

    // A save on each route immediately updates an already open peer, before its normal polling interval.
    for (const fromInbox of [false, true]) {
      const next = ask(`/artifacts/${id}?v=1#step-2`);
      await page.goto(inbox(next)); await peer.goto(`${bench.base}/artifacts/${id}?v=1#step-2`);
      const sender = fromInbox ? page : peer, receiver = fromInbox ? peer : page;
      const own = `[id="q-${next.id}"]`;
      await sender.locator(`${own} textarea`).fill('Synthetic answer from either route.');
      await sender.locator(`${own} .qform__send`).click();
      await receiver.locator(`${own} .qreceipt`).waitFor({ timeout: 3000 });
      assert.equal(await receiver.locator(`${own} .qform__send`).count(), 0);
    }

    // Version controls keep the Inbox address and its step. A missing anchor leaves one usable form.
    await page.goto(inbox(request)); await frameReady(page);
    await page.locator('.pages-bar__version button').click();
    await page.getByRole('menuitemradio', { name: /^v2 ·/ }).click();
    await page.waitForURL(/\/inbox\/.*\?v=2#step-2$/);
    await page.waitForFunction(() => document.querySelector('iframe.pages-frame')?.getAttribute('src')?.includes('/2?theme='));
    const missingAnchor = ask(`/artifacts/${id}?v=1#absent-step`);
    await page.goto(inbox(missingAnchor));
    await page.locator(`.page-questions [id="q-${missingAnchor.id}"] .qform__send`).waitFor();
    assert.equal(await page.locator(`[id="q-${missingAnchor.id}"]`).count(), 1);
    await page.locator('.reader-bar').getByRole('link', { name: 'Open the page alone' }).click();
    await page.locator(`.page-questions [id="q-${missingAnchor.id}"] .qform__send`).waitFor();
    assert.equal(await page.locator(`[id="q-${missingAnchor.id}"]`).count(), 1, 'Artifacts keeps the same missing-anchor fallback');
    const missingPage = ask('/artifacts/synthetic-missing-page#absent-step');
    await page.goto(inbox(missingPage));
    await page.getByText('This artifact does not exist.', { exact: true }).waitFor();
    await page.locator(`[id="q-${missingPage.id}"] textarea`).fill('The card is still here.');
    const small = bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Keep this small setting?' });
    await page.goto(inbox(small));
    await page.locator('.qform').waitFor(); assert.equal(await page.locator('iframe.pages-frame').count(), 0);

    // Escape and Back return to the original filtered Inbox row with keyboard focus.
    bench.service.displayPreferences.write({ values: { 'master-board:inbox-view': 'list' } });
    await page.goto(`${bench.base}/inbox?tab=answered&q=Review`);
    const row = page.locator(`[data-request="${request.id}"] .qrow__title`);
    await row.click(); await frameReady(page);
    await page.locator('.reader-bar__title').click(); await page.keyboard.press('Escape');
    await page.waitForURL(/\/inbox\?tab=answered&q=Review$/);
    await page.waitForFunction(id => document.activeElement?.closest('[data-request]')?.getAttribute('data-request') === id, request.id);
    await row.click(); await frameReady(page); await page.goBack();
    await page.waitForFunction(id => document.activeElement?.closest('[data-request]')?.getAttribute('data-request') === id, request.id);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    await context.close();
    console.error(`pass: shared reader, four drafts, threads, two tabs, versions and navigation (${name}).`);
  }

  if (!baseline) {
    // A document and a page may have the same id. Keep their content, revisions and notes separate.
    const id = 'synthetic-reader-document'; publish(id, 1);
    const bundle = join(home, 'native-reader'); mkdirSync(bundle);
    writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
      { type: 'heading', id: 'intro', level: 2, text: 'Synthetic native document' },
      { type: 'text', id: 'prose', markdown: 'This separate document keeps one saved row.' },
    ] }));
    const artifact = bench.service.artifacts.register({ schema: 'master-board.artifact/1', id, title: 'Synthetic native document', kind: 'explanation',
      summary: 'A separate native document.', document: 'document.json', project: 'master-board', links: [], questions: [], conceptIds: [], creator: null }, bundle).artifact;
    const request = ask(`/bibliotheque/${id}?revision=${artifact.revision}#b-prose`);
    const context = await browser.newContext(); const page = await context.newPage();
    await page.goto(inbox(request)); await page.locator('.ndoc__article #b-prose').waitFor();
    await page.locator(`[id="q-${request.id}"] textarea`).fill('Synthetic document answer.');
    await page.locator(`[id="q-${request.id}"] .qform__send`).click();
    await page.goto(`${bench.base}/bibliotheque/${id}?revision=${artifact.revision}#b-prose`);
    await page.locator('.ndoc__article #b-prose').waitFor(); await page.locator('.qreceipt').waitFor();
    await page.goto(`${bench.base}/artifacts/${id}`); await page.locator('iframe.pages-frame').waitFor();
    assert.equal(await page.locator('.ndoc__article').count(), 0);
    const privatePage = bench.service.pages.publish({ id: 'synthetic-private-reader', title: 'Synthetic private material', project: 'career', purpose: 'explain', origin: 'work', html: '<p>Synthetic masked prose.</p>' } as never,
      { provider: 'claude', sessionId: author.nativeId, path: null });
    await page.goto(`${bench.base}/artifacts/${privatePage.id}`);
    await page.getByText('Private content. Show it from Today with “Show private”.', { exact: true }).waitFor();
    assert.equal(await page.locator('iframe.pages-frame').count(), 0);
    await context.close();
  }
  console.error(baseline ? 'pass: baseline captures saved.' : 'pass: Inbox and Artifacts share their readers and canonical records.');
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
