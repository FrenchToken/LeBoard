import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

 
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('comments-worker', 'Synthetic page writer', 2);
const owner = bench.chat('comments-owner', 'atlas manager', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const step = (text: string) => console.error(`step: ${text}`);
const body = '<!doctype html><html><head><meta charset="utf-8"><title>Synthetic comment page</title></head><body><h1>Synthetic comment page</h1>'
  + '<p id="target">The worker writes a row, then asks for a claim and waits for an answer from the queue.</p><pre class="terminal">one\ntwo</pre></body></html>';
const receipt = bench.service.pages.publish({ title: 'Synthetic comment page', html: body, project: 'atlas', purpose: 'explain', origin: 'work' } as never,
  { provider: 'claude', sessionId: worker.nativeId, path: null });
const bundle = resolve(home, 'document-comment-bundle'); mkdirSync(bundle);
const nativeDocument = { schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'intro', level: 2, text: 'Synthetic document prose' },
  { type: 'text', id: 'prose', markdown: 'The worker **writes a row**, then asks for a claim and waits for an answer from the queue.' },
  { type: 'text', id: 'second', markdown: 'A second paragraph keeps the reading surface tall enough to show the threads.' },
] };
writeFileSync(resolve(bundle, 'document.json'), JSON.stringify(nativeDocument));
const manifest = { schema: 'master-board.artifact/1', id: receipt.id, title: 'Synthetic native document', kind: 'explanation', summary: 'Synthetic document comments.',
  document: 'document.json', creator: null, project: 'atlas', links: [], questions: [], conceptIds: [] } as const;
const nativeArtifact = bench.service.artifacts.register(manifest, bundle).artifact;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`${bench.base}/artifacts/${receipt.id}`);
  const frame = page.frameLocator('iframe.pages-frame');
  await frame.locator('#target').waitFor({ timeout: 15_000 });
  step('page open');
  const saved = () => bench.service.pageNotes.list(receipt.id).filter(note => note.kind === 'comment').length;

  // 1. A comment on the whole page.
  await page.getByRole('button', { name: 'Comment on the page' }).click();
  await page.locator('.note-composer textarea').fill('Synthetic page-level comment.');
  await page.locator('.note-composer__send').click();
  await page.waitForFunction(() => document.body.innerText.includes('Synthetic page-level comment.'), undefined, { timeout: 8000 }).catch(() => {});
  step(`page-level comment saved: ${saved()}`);
  assert.equal(saved(), 1, 'a page-level comment is saved');

  // 2. A comment on a selected passage.
  await frame.locator('#target').evaluate(node => {
    const range = document.createRange(); const text = node.firstChild!; range.setStart(text, 4); range.setEnd(text, 20);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); document.dispatchEvent(new Event('selectionchange'));
  });
  const commentButton = page.locator('.note-bar').getByRole('button', { name: 'Comment' });
  await commentButton.waitFor({ timeout: 8000 });
  await commentButton.click();
  await page.locator('.note-composer textarea').last().fill('Synthetic passage comment.');
  await page.locator('.note-composer__send').last().click();
  await page.waitForTimeout(1500);
  step(`passage comment saved: ${saved()}`);
  assert.equal(saved(), 2, 'a comment on a passage is saved');

   
  const card = bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' },
    { requestId: randomUUID(), question: 'Read the synthetic page, then answer.', context: `Page: /artifacts/${receipt.id}` } as never);
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
  const inboxFrame = page.frameLocator('.inbox-reader iframe.pages-frame');
  await inboxFrame.locator('#target').waitFor({ timeout: 15_000 });
  await page.locator('.reader-bar').getByRole('button', { name: 'Comment on the page' }).click();
  await page.locator('.inbox-reader .note-composer textarea').last().fill('Synthetic comment from the Inbox.');
  await page.locator('.inbox-reader .note-composer__send').last().click();
  await page.waitForTimeout(1500);
  step(`inbox comment saved: ${saved()}`);
  assert.equal(saved(), 3, 'a comment made under an Inbox card is saved on the page');
  check: {
    const shown = await page.locator('.inbox-reader').innerText();
    assert.ok(shown.includes('Synthetic page-level comment.'), 'the Inbox shows the page\'s earlier comments too');
    break check;
  }
  // 4. A comment goes to the page's agent by default; one kept to himself can still be sent (Owner, 05/11).
  const comments = () => bench.service.pageNotes.list(receipt.id).filter(note => note.kind === 'comment');
  assert.ok(comments().filter(note => note.text !== 'Synthetic comment from the Inbox.').every(note => note.askAgent), 'standalone comments send by default');
  assert.equal(comments().find(note => note.text === 'Synthetic comment from the Inbox.')!.askAgent, false, 'a comment on an open card stays with its pending answer');
  // After a saved comment the page frame resizes and scrolls under the bar; a pointer click can land on the frame.
  // This step checks the composer, not pointer geometry: send the click to the button itself.
  await page.locator('.reader-bar').getByRole('button', { name: 'Comment on the page' }).dispatchEvent('click');
  await page.locator('.inbox-reader .note-composer textarea').last().fill('Synthetic comment kept to myself.');
  await page.locator('.inbox-reader .note-composer__send').last().getByText('Save', { exact: true }).waitFor();
  await page.locator('.inbox-reader .note-composer__send').last().click();
  await page.waitForFunction(() => document.body.innerText.includes('the agent has not seen it'), undefined, { timeout: 8000 });
  const kept = comments().find(note => note.text === 'Synthetic comment kept to myself.')!;
  assert.equal(kept.askAgent, false, 'unticked: kept here');
  await page.locator('.inbox-reader .note-entry').filter({ hasText: 'Synthetic comment kept to myself.' }).locator('.note-entry__send').click();
  await page.waitForTimeout(1500);
  assert.equal(bench.service.pageNotes.get(kept.id).askAgent, true, 'Send to the agent sends a kept comment');
  step('default send and late send work');
  // Narrow Inbox: the notes stack under the page, which keeps the whole width (Sol, PR 64).
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(600);
    const sizes = await page.evaluate(`(() => { const f = document.querySelector('.inbox-reader iframe.pages-frame'), l = document.querySelector('.inbox-reader'); return [f ? f.getBoundingClientRect().width : 0, l ? l.getBoundingClientRect().width : 0]; })()`) as number[];
    assert.ok(sizes[0] >= sizes[1] - 40, `at ${width} the page keeps its width: frame ${sizes[0]} of ${sizes[1]}`);
  }
  step('narrow Inbox keeps the page readable');

  // 5. A native document can share the page's id. Its notes and revision remain separate.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${bench.base}/bibliotheque/${nativeArtifact.id}`);
  await page.locator('.ndoc__article #b-prose').waitFor({ timeout: 15_000 });
  const docNotes = () => bench.service.pageNotes.list(nativeArtifact.id, 'artifact');
  const waitForNotes = async (count: number) => {
    await page.waitForFunction(async ({ id, count }) => (await (await fetch(`/api/artifacts/${id}/notes`)).json()).notes.length === count, { id: nativeArtifact.id, count });
  };
  await page.locator('.ndoc__bar').getByRole('button', { name: 'Comment on the page' }).click();
  assert.equal(await page.locator('.ndoc .note-composer__ask input').isChecked(), true);
  await page.locator('.ndoc .note-composer textarea').fill('Synthetic whole-document comment.');
  await page.locator('.ndoc .note-composer__send').click();
  await page.locator('.ndoc .note-composer textarea').waitFor({ state: 'hidden' });
  await waitForNotes(1);
  assert.equal(docNotes()[0].revision, nativeArtifact.revision);
  assert.equal(docNotes()[0].delivery?.to, owner.id, 'unknown creator: the atlas manager receives the document comment');
  assert.equal(docNotes()[0].delivery?.via, 'owner');
  assert.equal(comments().length, 4, 'document comments never appear on the page with the same id');

  const selectProse = async (keyboard = false) => page.locator('.ndoc__article #b-prose p').evaluate((node, keyboard) => {
    const range = window.document.createRange();
    range.setStart(node.firstChild!, 4); range.setEnd(node.querySelector('strong')!.firstChild!, 6);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    node.dispatchEvent(keyboard ? new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }) : new MouseEvent('mouseup', { bubbles: true }));
  }, keyboard);
  await selectProse();
  await page.locator('.ndoc .note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
  await page.locator('.ndoc .note-composer textarea').fill('Synthetic kept passage comment.');
  await page.locator('.ndoc .note-composer__ask input').uncheck();
  await page.locator('.ndoc .note-composer__send').click();
  await page.locator('.ndoc .note-composer textarea').waitFor({ state: 'hidden' });
  await waitForNotes(2);
  const passage = docNotes()[1];
  assert.equal(passage.anchor?.selector?.exact, 'worker writes');
  assert.equal(passage.askAgent, false);
  await page.locator('.ndoc .note-entry__send').click();
  await page.waitForFunction(async ({ documentId, noteId }) => (await (await fetch(`/api/artifacts/${documentId}/notes`)).json()).notes.some((note: { id: string; askAgent: boolean }) => note.id === noteId && note.askAgent), { documentId: nativeArtifact.id, noteId: passage.id });
  assert.equal(bench.service.pageNotes.get(passage.id).askAgent, true);
  await selectProse(true);
  await page.locator('.ndoc .note-bar').getByRole('button', { name: 'Highlight', exact: true }).click();
  await waitForNotes(3);
  await page.waitForFunction(() => [...CSS.highlights.values()].some(highlight => highlight.size > 0));
  assert.equal(await page.locator('.ndoc__article mark[data-board-note]').count(), 0, 'highlights do not change React text nodes');
  await bench.service.agentPageNotes({ provider: 'claude', sessionId: owner.nativeId }, { action: 'reply', requestId: randomUUID(), noteId: passage.id, text: 'Synthetic answer in the document thread.' });
  await page.reload();
  await page.getByText('Synthetic answer in the document thread.', { exact: true }).waitFor();
  step('native document comments, highlights, late Send, owner routing and replies work');

  // 6. The reader's available width decides where the margin goes, in both themes.
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(300);
      const sizes = await page.evaluate(() => {
        const article = document.querySelector('.ndoc__article')!.getBoundingClientRect();
        const layout = document.querySelector('.ndoc__layout')!.getBoundingClientRect();
        const margin = document.querySelector('.ndoc .notes-margin')!.getBoundingClientRect();
        return { article: article.width, layout: layout.width, marginLeft: margin.left, articleRight: article.right,
          stacked: document.querySelector('.ndoc .notes-margin')!.classList.contains('notes-margin--stacked'), overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(sizes.overflow, false, `${theme} at ${width}: no horizontal overflow`);
      if (sizes.layout < 900) { assert.equal(sizes.stacked, true); assert.ok(sizes.article >= sizes.layout - 2, `${width}: document keeps its reading width`); }
      else { assert.equal(sizes.stacked, false); assert.ok(sizes.marginLeft >= sizes.articleRight); }
      const shotsAt = process.argv.indexOf('--shots');
      if (shotsAt >= 0) {
        const shots = resolve(process.argv[shotsAt + 1]); mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: resolve(shots, `document-comments-${theme}-${width}.png`), fullPage: true });
      }
    }
  }
  step('document comments keep the reading width in light and dark');

  // 7. Changing the prose keeps old notes, with an honest missing anchor on the new revision.
  nativeDocument.blocks[1].markdown = 'The revised ledger uses a different description of the saved entry.';
  writeFileSync(resolve(bundle, 'document.json'), JSON.stringify(nativeDocument));
  const revised = bench.service.artifacts.register(manifest, bundle).artifact;
  await page.goto(`${bench.base}/bibliotheque/${nativeArtifact.id}`);
  await page.getByText('Its passage is not in this version.', { exact: true }).first().waitFor();
  assert.notEqual(revised.revision, passage.revision);
  await page.goto(`${bench.base}/bibliotheque/${nativeArtifact.id}?revision=${nativeArtifact.revision}#note-${passage.id}`);
  await page.getByText('Synthetic kept passage comment.', { exact: true }).waitFor();
  await page.waitForFunction(() => [...CSS.highlights.values()].some(highlight => highlight.size > 0));
  assert.equal(await page.getByText('Its passage is not in this version.', { exact: true }).count(), 0, 'the exact old revision still has its passage');

  // 8. A comment with no known owner stays here. A later explicit retry can use a newly assigned owner.
  const unknown = { ...manifest, id: 'synthetic-comment-no-owner', project: 'acme-os' } as const;
  bench.service.artifacts.register(unknown, bundle);
  await page.goto(`${bench.base}/bibliotheque/${unknown.id}`);
  await page.locator('.ndoc__bar').getByRole('button', { name: 'Comment on the page' }).click();
  await page.locator('.ndoc .note-composer textarea').fill('Synthetic blocked comment.');
  await page.locator('.ndoc .note-composer__send').click();
  await page.locator('.ndoc .note-entry__send').getByText('Try again', { exact: true }).waitFor();
  assert.equal(bench.service.pageNotes.list(unknown.id, 'artifact')[0].delivery?.state, 'blocked');
  bench.service.artifacts.register({ ...unknown, project: 'atlas' }, bundle);
  await page.locator('.ndoc .note-entry__send').click();
  await page.locator('.ndoc .note-entry__delivery').filter({ hasText: /atlas manager/ }).waitFor();
  assert.equal(bench.service.pageNotes.list(unknown.id, 'artifact')[0].delivery?.to, owner.id);
  assert.equal(bench.service.pageNotes.list(unknown.id, 'artifact').length, 1, 'retry sends the saved comment, never another comment');
  assert.deepEqual(errors.filter(text => !/403|404/.test(text)), [], `no console errors: ${errors.join(' | ')}`);
  console.error('pass: page and document comments, Send, owner routing, revisions and responsive margins.');
} finally {
  await browser?.close();
  // A comment's send to the page's agent finishes in the background: let it end before the throwaway Board closes its database.
  await new Promise(done => setTimeout(done, 3000));
  await content.close?.();
  await bench.stop?.();
}
