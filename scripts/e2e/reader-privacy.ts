// Sol review of PR 90: a private card linked to a page never shows under a public card or in a public document while private items are hidden.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { projectNativeInputs } from '../../server/native-inputs';
import { demoSnapshot } from '../../server/demo';

const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under guarded bench.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('privacy-review-author', 'Synthetic reader author', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'toolu_privacy_review', attribution: 'confirmed-transcript' as const };
const id = 'synthetic-public-review';
bench.service.pages.publish({ id, title: 'Synthetic public settings', project: 'master-board', purpose: 'explain', origin: 'work', html: '<h1>Public settings</h1><section id="first"><h2>First setting</h2><p>A public setting.</p></section>' } as never, { provider: 'claude', sessionId: author.nativeId, path: null });
const publicCard = bench.service.attention.ask(caller, { requestId: randomUUID(), question: 'Keep the public setting?', context: `/artifacts/${id}#first` });
const secret = "Synthetic zephyr note 9";
const privateCard = bench.service.attention.ask(caller, { requestId: randomUUID(), question: secret, context: `/artifacts/${id}#first` });
const bundle = join(home, 'public-document');
mkdirSync(bundle);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [{ type: 'heading', id: 'intro', level: 2, text: 'Synthetic public document' }, { type: 'text', id: 'prose', markdown: 'A public setting.' }] }));
const documentId = 'synthetic-public-document';
bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: documentId, title: 'Synthetic public document', kind: 'explanation', summary: 'A public setting.', document: 'document.json', project: 'master-board', links: [], questions: [], conceptIds: [], creator: null }, bundle);
const documentSecret = "Synthetic zephyr note 10";
const [documentPrivateCard] = projectNativeInputs({ session: { ...demoSnapshot().sessions[0], id: author.id, provider: 'claude' as const }, path: author.path }, [
  { type: 'assistant', timestamp: '2026-11-06T01:00:00Z', message: { content: [{ type: 'tool_use', id: 'synthetic_private_options', name: 'AskUserQuestion', input: { questions: [{ question: `Choose a target. See /bibliotheque/${documentId}`, options: [{ label: documentSecret }, { label: 'Wait' }] }] } }] } },
  { type: 'user', timestamp: '2026-11-06T01:00:01Z', message: { content: [{ type: 'tool_result', tool_use_id: 'synthetic_private_options', content: 'Wait' }] } },
]);
bench.service.attention.import(documentPrivateCard);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  const context = await browser.newContext({ viewport: { width: 390, height: 1000 } });
  // #478: with nothing stored his view shows private items; this run checks his stored Hide.
  await context.addInitScript(() => { try { if (window === window.top) localStorage.setItem('mb.showPrivate', '0'); } catch { /* A sandboxed frame. */ } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(privateCard.id)}`);
  await page.getByText('Private content. Show it from Today with “Show private”.', { exact: true }).waitFor();
  const directPrivateCardMasked = await page.locator('iframe.pages-frame').count() === 0;
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(publicCard.id)}`);
  await page.locator('iframe.pages-frame').waitFor();
  await page.locator(`[id="q-${publicCard.id}"] .qform`).waitFor();
  await page.waitForTimeout(1500);
  assert.equal(directPrivateCardMasked, true, 'opened directly, the private card is masked');
  assert.equal(await page.locator(`[id="q-${privateCard.id}"]`).count(), 0, 'a public Inbox card does not show a linked private card');
  assert.ok(!(await page.locator('body').innerText()).includes(secret), 'its words appear nowhere on the page');
  await page.goto(`${bench.base}/bibliotheque/${documentId}?read=1`);
  await page.locator('.ndoc__article').waitFor(); await page.waitForTimeout(1500);
  assert.equal(await page.locator(`[id="q-${documentPrivateCard.id}"]`).count(), 0, 'a public document does not show a linked private card');
  assert.ok(!(await page.locator('body').innerText()).includes(documentSecret));
  assert.deepEqual(errors, []);
  console.error('pass: private cards stay hidden under public cards and public documents.');
  await context.close();
} finally { await browser?.close(); await content.close?.(); await bench.stop(); }
