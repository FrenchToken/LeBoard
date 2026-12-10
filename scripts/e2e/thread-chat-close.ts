import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { NoteAuthor, PageNote } from '../../shared/page-notes';

/*
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/thread-chat-close.ts --no-write
 * Regression (review of #128): the server accepts a thread chat send but its answer is lost; folding and reopening
 * the chat must resume that attempt, and Retry must reuse its request id, so there is one turn.
 * This file contains synthetic prose only. No model, real Board, Keychain or native application is used.
 * The launcher supplies an isolated HOME, fake native drivers and the browser's temporary profile.
 */
const home = process.env.CHAT_BENCH_HOME;
assert.ok(home && process.env.HOME === home && process.env.MASTER_BOARD_NO_JOBS === '1', 'Use the guarded chat bench');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('comment-threads', 'Sample thread agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
assert.notEqual(new URL(bench.base).port, '47831');
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const shotsAt = process.argv.indexOf('--shots');
const out = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1] : 'output/playwright/thread-chat-close');
mkdirSync(out, { recursive: true });
const words = (count: number, label = 'sample') => Array.from({ length: count }, (_, i) => `${label}${i}`).join(' ');
const question = words(23, 'question');
const correction = 'Correction: the sample limit is eight. ' + words(158, 'middle');
const latest = 'Compare codex@7b8d67e456 tools/src/tool_search.rs:172 and hermes-agent@ca43606920 tools/tool_search_catalog.py:145-208.\n\n' + words(145, 'reply');
const human: NoteAuthor = { kind: 'owner' };
const agent: NoteAuthor = { kind: 'agent', provider: 'claude', sessionId: worker.id, name: 'Sample thread agent' };
const errors: string[] = [];
const shot = (page: Page, name: string) => page.screenshot({ path: join(out, `${name}.png`) });
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.ok(await check(), 'The synthetic state reaches the expected result');
};
let browser: Browser | undefined, current: Page | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  for (const theme of ['light'] as const) for (const width of [1440]) {
    const name = `${theme}-${width}`, id = `synthetic-thread-${name}`;
    bench.service.pages.publish({ id, title: 'Sample thread page', project: 'master-board', purpose: 'explain', origin: 'work',
      html: '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Sample thread page</h1><h2>Sample section</h2><p id="first">The first sample passage has one short question.</p><p id="second">The second sample passage has a longer discussion.</p>'
        + '<p>A synthetic paragraph keeps the page readable. '.repeat(30) + '</p></body></html>',
    }, { provider: 'claude', sessionId: worker.nativeId, path: null });
    const add = (text: string, replyTo?: string, author: NoteAuthor = human, askAgent: boolean = author.kind === 'owner', exact?: string): PageNote => bench.service.pageNotes.create(id, {
      requestId: randomUUID(), pageVersion: 1, kind: replyTo ? 'reply' : 'comment', text, replyTo, askAgent,
      anchor: exact ? { selector: { exact } } : null,
    }, author);
    const root = add(question, undefined, human, true, 'The second sample passage has a longer discussion.');
    add(correction, root.id, agent); add(latest, root.id, agent);
    bench.service.pageNotes.setDelivery(root.id, { to: worker.id, state: 'delivered', code: null });
    const context: BrowserContext = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(theme => {
      try {
        localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', theme);
        // Hide the list once on wide screens, so that the anchored margin has room next to the page.
        localStorage.setItem('master-board:fold:artifacts', 'folded');
      } catch { /* A sandboxed content frame has no storage. */ }
    }, theme);
    const page: Page = await context.newPage(); current = page; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/artifacts/${id}`);
    await page.frameLocator('iframe.pages-frame').locator('#second').waitFor();
    const card = page.locator(`[data-thread-card="${root.id}"]`);
    await card.waitFor(); await card.click();
    const panel = page.getByRole('dialog', { name: 'Comment thread', exact: true });
    await panel.waitFor();
    const requests: string[] = [];
    let drop = true;
    await page.route('**/api/companion/note-threads/*/send', async route => {
      requests.push(route.request().postDataJSON().requestId);
      const response = await route.fetch();
      if (drop) { drop = false; await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await panel.locator('.thread-panel__footer').getByRole('button', { name: 'Continue in chat →', exact: true }).click();
    const chat = page.locator('.thread-chat-compose'); await chat.waitFor();
    await chat.getByRole('textbox').fill('Continue here: Check the sample settings.');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await chat.getByRole('button', { name: 'Retry Send', exact: true }).waitFor();
    assert.equal(await chat.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true);
    // The server accepted the first request; only its answer was lost.
    assert.ok(bench.service.pageNotes.get(root.id).continuedInChat);
    await until(() => bench.turns.length === 1);
    bench.turns.at(-1)!.finish();
    await until(async () => (await bench.service.nativeChat.snapshot(worker.id)).turn?.status === 'completed');
    // Fold the side chat, then open the same thread's chat again.
    await page.locator('.cdock__head button[aria-keyshortcuts]').click();
    await panel.waitFor();
    await panel.locator('.thread-panel__footer').getByRole('button', { name: 'Continue in chat →', exact: true }).click();
    await chat.waitFor();
    const retry = chat.getByRole('button', { name: 'Retry Send', exact: true });
    await retry.waitFor();
    assert.equal(await chat.getByRole('textbox').inputValue(), 'Continue here: Check the sample settings.', 'The unconfirmed text comes back');
    assert.equal(await chat.getByRole('textbox').isDisabled(), true, 'The unconfirmed text cannot be edited into a second message');
    await shot(page, 'thread-chat-resumed-retry');
    await retry.click();
    await page.locator('.thread-chat-pane__receipt').waitFor();
    assert.equal(requests.length, 2);
    assert.equal(requests[1], requests[0], 'Retry reuses the same request id');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(bench.turns.length, 1, 'One accepted message makes one turn');
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.error('PASS: a folded, unconfirmed thread chat resumes its send; Retry makes no second turn.');
} catch (error) { await current?.screenshot({ path: join(out, 'failure.png') }).catch(() => {}); throw error; }
finally { await browser?.close(); await content.close?.(); await bench.stop(); }
