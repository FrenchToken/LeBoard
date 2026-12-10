import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

// Isolated Board. Capture all states with --shots <dir>, in both themes at 1440, 1280 and 390 px.
// Native admissions are captured by a synthetic adapter. This script starts no jobs or real native processes.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const at = process.argv.indexOf('--shots'), shots = at < 0 ? null : process.argv[at + 1];
if (shots) mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const ownerA = bench.chat('outbox-a', 'Synthetic page writer', 2), ownerB = bench.chat('outbox-b', 'Synthetic video writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const messages: { to: string; text: string; id: string; accepted: boolean }[] = [];
let fail = true;
(bench.service as any).sendQuestionAnswer = async (to: string, text: string, id: string) => {
  const accepted = !(fail && to === ownerB.id); messages.push({ to, text, id, accepted });
  return { state: accepted ? 'queued' : 'blocked', code: accepted ? null : 'NATIVE_BUSY' };
};
// Wait out the dialog's 0.2 s fade so the shot shows the finished state.
const capture = async (page: Page, name: string) => { if (shots) { await page.waitForTimeout(350); await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); } };
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 1280, 390]) {
    const key = `${theme}-${width}`, bundle = join(home, key); mkdirSync(bundle);
    const native = (id: string, video = false) => {
      writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: video ? [
        { type: 'video', id: 'video', src: 'video.webm', mime: 'video/webm', width: 640, height: 360, duration: 90,
          captions: [{ src: 'captions.vtt', lang: 'en', label: 'English', default: true }] },
      ] : [{ type: 'text', id: 'prose', markdown: 'A synthetic document passage.' }] }));
      writeFileSync(join(bundle, 'video.webm'), 'Synthetic bytes. Playback is tested by video-comments.ts.');
      writeFileSync(join(bundle, 'captions.vtt'), 'WEBVTT\n\n01:12.000 --> 01:20.000\nA synthetic caption.\n');
      return bench.service.artifacts.register({ schema: 'master-board.artifact/1', id, title: `Synthetic ${video ? 'video' : 'document'} ${key}`, kind: 'explanation',
        summary: 'Synthetic kept comments.', document: 'document.json', project: 'master-board', creator: { provider: 'claude', nativeId: (video ? ownerB : ownerA).nativeId }, links: [], questions: [], conceptIds: [] }, bundle).artifact;
    };
    const pageReceipt = bench.service.pages.publish({ id: `outbox-page-${key}`, title: `Synthetic page ${key}`, html: '<p>A synthetic passage.</p>', project: 'master-board', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: ownerA.nativeId, path: null });
    const doc = native(`outbox-document-${key}`), video = native(`outbox-video-${key}`, true);
    const context: BrowserContext = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    const page: Page = await context.newPage(), errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${bench.base}/`);
    await page.locator('.today-zones__header').waitFor();
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await capture(page, `${key}-before`);
    const notes = [];
    for (let i = 0; i < 2; i++) notes.push(await bench.service.addPageNote(pageReceipt.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: `Synthetic page question ${i}.` }));
    for (let i = 0; i < 2; i++) notes.push(await bench.service.addDocumentNote(doc.id, { requestId: randomUUID(), revision: doc.revision, kind: 'comment', text: `Synthetic document question ${i}.`, anchor: { selector: { exact: 'synthetic document passage' } } }));
    for (let i = 0; i < 3; i++) notes.push(await bench.service.addDocumentNote(video.id, { requestId: randomUUID(), revision: video.revision, kind: 'comment', text: `Synthetic video question ${i}.`, anchor: { video: { blockId: 'video', src: 'video.webm', time: 72 } } }));
    // Today no longer has the outbox shelf. Library keeps the same count and send flow.
    await page.goto(`${bench.base}/bibliotheque`);
    await page.getByRole('button', { name: '7 comments on 3 pages to send', exact: true }).waitFor();
    // #443: on a phone the Library opens on its tree; Recent lists the pages on the next screen.
    if (width <= 860) await page.locator('[role="treeitem"]', { hasText: 'Recent' }).first().click();
    await page.locator('.alibrary__rows [data-key]').first().waitFor();
    await page.locator('.note-outbox__row-count').filter({ hasText: '3 comments to send' }).waitFor();
    await capture(page, `${key}-artifacts-counts`);
    // The send control sits at the top of the tree: on a phone, back from Recent to it.
    if (width <= 860) await page.locator('.ltree-folder__back').click();
    await page.getByRole('button', { name: '7 comments on 3 pages to send', exact: true }).click();
    await page.locator('.note-outbox__item').last().waitFor();
    assert.equal(await page.locator('.note-outbox__item').count(), 7);
    assert.equal(await page.getByText('Video at 1:12', { exact: true }).count(), 3);
    await capture(page, `${key}-preview`);
    const before = messages.length;
    fail = true;
    await page.getByRole('button', { name: 'Send kept comments', exact: true }).click();
    await page.getByRole('button', { name: 'Retry failed delivery', exact: true }).waitFor();
    assert.equal(messages.length - before, 2);
    assert.deepEqual(messages.slice(before).map(m => m.to).sort(), [ownerA.id, ownerB.id].sort());
    await page.getByText('The agent’s chat is busy. Retry when it is free.', { exact: true }).first().waitFor();
    await capture(page, `${key}-partial-failure`);
    fail = false;
    await page.getByRole('button', { name: 'Retry failed delivery', exact: true }).click();
    await page.getByRole('button', { name: 'Retry failed delivery', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(messages.length - before, 3); assert.equal(messages.at(-1)!.to, ownerB.id);
    const accepted = messages.slice(before).filter(m => m.accepted); assert.equal(accepted.length, 2);
    assert.ok(accepted.every(m => m.text.includes('Sent at') && m.text.includes('Written at')));
    await capture(page, `${key}-queued-receipts`);
    assert.ok(notes.every(n => bench.service.pageNotes.get(n.id).delivery?.state === 'queued'));
    assert.equal((await bench.service.noteOutbox.snapshot()).count, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // A privately filed synthetic entry never adds a global count or reveals its title or words.
    const privateId = `outbox-private-${key}`;
    bench.service.pages.publish({ id: privateId, title: `Synthetic personal page ${key}`, html: '<p>Synthetic personal prose.</p>', project: 'master-board', purpose: 'explain', origin: 'work' }, { provider: 'claude', sessionId: ownerA.nativeId, path: null });
    bench.service.catalogueFacts.merge(`page:${privateId}`, { space: 'private', source: 'owner' });
    await bench.service.addPageNote(privateId, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic personal words.' });
    assert.equal((await bench.service.noteOutbox.snapshot()).count, 0);
    await page.goto(`${bench.base}/bibliotheque`);
    if (width <= 860) await page.locator('[role="treeitem"]', { hasText: 'Recent' }).first().click();
    await page.locator('.alibrary__rows [data-key]').first().waitFor();
    assert.equal(await page.getByText(`Synthetic personal page ${key}`, { exact: true }).count(), 0);
    assert.equal(await page.getByText('Synthetic personal words.', { exact: true }).count(), 0);
    await capture(page, `${key}-private-excluded`);
    assert.deepEqual(errors, []); await context.close();
  }
  console.error('pass: outbox counts, seven comments, two recipients, partial failure, frozen retry and queued receipts.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
