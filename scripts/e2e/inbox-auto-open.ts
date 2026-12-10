import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

/*
 * The Inbox opens the first card you owe by itself, as in mail. Its page must count as neither read nor opened until
 * you open it: a click on its row (Coach, 06/11: the Sunday review counts read pages).
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-auto-open.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('auto-open-author', 'Synthetic page author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_auto_open', attribution: 'confirmed-transcript' as const };
const makePage = (id: string) => bench.service.pages.publish({ id, title: `Synthetic ${id}`, project: 'master-board', purpose: 'explain', origin: 'work',
  html: '<!doctype html><html><body><h1>Synthetic auto-open page</h1><section id="step-1"><p>One synthetic setting.</p></section></body></html>' } as never,
  { provider: 'claude', sessionId: author.nativeId, path: null });
const makeCard = (pageId: string) => bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Keep the synthetic setting?', context: `/artifacts/${pageId}#step-1` });
const state = (pageId: string) => ({ read: bench.service.pages.get(pageId).read, opens: bench.service.pageRecords.record(`page:${pageId}`).opens.count });
const poll = async (ok: () => boolean, what: string) => { for (let i = 0; i < 60; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 100)); } throw Error(`timed out: ${what}`); };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const tab = await context.newPage(); const errors: string[] = [];
  tab.on('pageerror', e => errors.push(e.message));
  const autoOpen = async (card: { id: string }) => {
    await tab.goto(`${bench.base}/inbox`);
    await tab.waitForURL(url => url.pathname.endsWith(encodeURIComponent(card.id)));
    await tab.frameLocator('.inbox-reader iframe.pages-frame').locator('h1').waitFor();
    await tab.waitForTimeout(2000);
  };
  // 1. Opened by itself, then he clicks and presses a key inside the page frame.
  const first = makePage('auto-open-frame'), firstCard = makeCard(first.id);
  await autoOpen(firstCard);
  assert.deepEqual(state(first.id), { read: false, opens: 0 }, 'opened by the Inbox itself: neither read nor opened');
  await tab.frameLocator('.inbox-reader iframe.pages-frame').locator('p').click();
  await tab.keyboard.press('ArrowDown');
  await poll(() => state(first.id).read === true && state(first.id).opens === 1, 'read and opened after his click inside the page');
  const done = bench.service.attention.get(firstCard.id);
  bench.service.attention.close(firstCard.id, done.revision, done.contentHash, 'source-cancelled');
  // 2. Opened by itself, then he clicks its row.
  const second = makePage('auto-open-row'), secondCard = makeCard(second.id);
  await autoOpen(secondCard);
  assert.deepEqual(state(second.id), { read: false, opens: 0 }, 'the next card opened by itself: neither read nor opened');
  await tab.getByRole('radio', { name: 'List', exact: true }).click();
  await tab.locator(`[data-request="${secondCard.id}"] .qrow__title`).click();
  await poll(() => state(second.id).read === true && state(second.id).opens === 1, 'read and opened after his row click');
  const doneRow = bench.service.attention.get(secondCard.id);
  bench.service.attention.close(secondCard.id, doneRow.revision, doneRow.contentHash, 'source-cancelled');
  // 3. A private card opened by itself is masked; he reveals it, then clicks and types inside the page.
  const third = makePage('auto-open-private');
  const thirdCard = bench.service.attention.ask(caller, { requestId: randomUUID(), question: "Keep the synthetic zephyr setting?", context: `/artifacts/${third.id}#step-1` });
  await tab.goto(`${bench.base}/inbox`);
  await tab.waitForURL(url => url.pathname.endsWith(encodeURIComponent(thirdCard.id)));
  await tab.getByRole('button', { name: 'Reveal private text' }).first().click();
  await tab.frameLocator('.inbox-reader iframe.pages-frame').locator('h1').waitFor(); await tab.waitForTimeout(1500);
  assert.deepEqual(state(third.id), { read: false, opens: 0 }, 'revealing is not reading');
  await tab.frameLocator('.inbox-reader iframe.pages-frame').locator('p').click();
  await tab.keyboard.press('ArrowDown');
  await poll(() => state(third.id).read === true && state(third.id).opens === 1, 'read after a click inside the revealed page');
  assert.deepEqual(errors, []);
  console.error('pass: an auto-opened Inbox card counts as read only when he opens it.');
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
