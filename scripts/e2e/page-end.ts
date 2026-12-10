import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';

// Run only against a disposable Board with fake native drivers and no credentials.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/page-end.ts --no-write
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('page-end-worker', 'Synthetic page writer', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
// Delivery is intentionally stubbed. This script checks controls and storage, not native chat delivery.
(bench.service as any).sendQuestionAnswer = async () => ({ state: 'queued', code: null });
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
const html = (text: string) => `<!doctype html><html><head><title>Synthetic page</title></head><body><h1>Synthetic page</h1><p id="target">${text}</p></body></html>`;
const receipt = bench.service.pages.publish({ title: 'Synthetic page-end page', html: html('A saved row survives a restart.'), project: 'master-board', purpose: 'explain', origin: 'work' }, source);
const bundle = join(home, 'page-end-document');
mkdirSync(bundle);
writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
  { type: 'heading', id: 'title', level: 2, text: 'Synthetic document' },
  { type: 'text', id: 'row', markdown: 'The saved document row survives a restart.' },
] }));
writeFileSync(join(bundle, 'index.html'), html('An original document layout.'));
const manifest = { schema: 'master-board.artifact/1' as const, id: 'synthetic-page-end-doc', title: 'Synthetic page-end document', kind: 'explanation' as const,
  summary: 'Synthetic.', entry: 'index.html', document: 'document.json', creator: { provider: 'claude' as const, nativeId: worker.nativeId }, links: [], conceptIds: [], questions: [] };
const artifact = bench.service.artifacts.register(manifest, bundle).artifact;
const key = `page:${receipt.id}`, documentKey = `artifact:${artifact.id}`;
const step = (text: string) => console.error(`step: ${text}`);
const poll = async (check: () => boolean, label: string) => {
  const until = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > until) throw Error(`Timed out: ${label}`);
    await new Promise(done => setTimeout(done, 30));
  }
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const end = () => page.locator('.pend');
  // #425: Escape while picking a passage stops the picking; the page stays open with the same end block, which he can
  // then use. Before, the reader also took that Escape and closed the page about 40 ms later (back to the Library).
  const escapeKeepsThePage = async (path: string) => {
    await end().evaluate(element => { (window as any).__pend = element; });
    await page.keyboard.press('Escape');
    await page.locator('.pend-pickbar').waitFor({ state: 'detached' });
    await page.waitForTimeout(400);
    assert.equal(new URL(page.url()).pathname, path, 'Escape stops the picking and keeps the page open');
    assert.equal(await page.evaluate(() => (window as any).__pend === document.querySelector('.pend')), true, 'the same page end stays');
  };
  const open = async (path: string) => {
    await page.goto(`${bench.base}${path}`);
    await end().waitFor({ timeout: 15_000 });
  };
  await open(`/artifacts/${receipt.id}`);
  await poll(() => bench.service.pageRecords.record(key).opens.count === 1, 'opening recorded once');
  const frame = page.frameLocator('iframe.pages-frame');
  await frame.locator('#target').waitFor();
  await end().getByRole('button', { name: 'Mark read', exact: true }).click();
  await poll(() => bench.service.pageRecords.record(key).read?.version === '1', 'read recorded');
  await end().getByRole('button', { name: 'Read', exact: true }).click();
  await poll(() => bench.service.pageRecords.record(key).read === null, 'read undone');

  // The rating saves immediately. Its optional sentence is a separate edit.
  await end().getByRole('button', { name: 'Understood well', exact: true }).click();
  await poll(() => bench.service.pageRecords.record(key).ratings[0]?.value === 'understood', 'rating saved without a sentence');
  const ratedAt = bench.service.pageRecords.record(key).ratings[0].ratedAt;
  await end().getByPlaceholder('Say it in one sentence (optional)').fill('A saved row survives a restart.');
  await end().getByRole('button', { name: 'Save', exact: true }).click();
  await poll(() => !!bench.service.pageRecords.record(key).ratings[0]?.line, 'optional sentence saved');
  assert.equal(bench.service.pageRecords.record(key).ratings[0].ratedAt, ratedAt);

  // One click in the sandboxed frame identifies the passage and its anchor.
  await end().getByRole('button', { name: 'Not understood well', exact: true }).click();
  await page.locator('.pend-pickbar').waitFor();
  await frame.locator('#target').click();
  await poll(() => !!bench.service.pageRecords.record(key).ratings[0]?.where, 'frame passage saved');
  const where = bench.service.pageRecords.record(key).ratings[0].where!;
  assert.equal(where.block, 'target'); assert.equal(where.selector?.exact, 'A saved row survives a restart.');
  assert.equal(bench.service.pageRecords.record(key).ratings[0].evidence, 'provisional');
  await end().getByRole('button', { name: 'Choose another passage' }).click();
  await escapeKeepsThePage(`/artifacts/${receipt.id}`);

  // Final page comments reuse page notes. Keep does not send.
  await end().locator('textarea').fill('Synthetic kept page comment.');
  await end().getByRole('button', { name: 'Keep here', exact: true }).click();
  await poll(() => bench.service.pageNotes.list(receipt.id).some(note => note.text === 'Synthetic kept page comment.' && !note.askAgent), 'page comment kept');
  await end().locator('textarea').fill('Synthetic sent page comment.');
  await end().getByRole('button', { name: 'Send to the agent', exact: true }).click();
  await poll(() => bench.service.pageNotes.list(receipt.id).some(note => note.text === 'Synthetic sent page comment.' && note.askAgent), 'page comment sent');
  await checkLayouts(page, 'page');
  step('page read, ratings, passage picking and final comments');


  // New versions show the earlier rating without applying it to the new version.
  bench.service.pages.publish({ id: receipt.id, title: 'Synthetic page-end page', html: html('A changed row survives a restart.'), project: 'master-board', purpose: 'explain', origin: 'work' }, source);
  await open(`/artifacts/${receipt.id}`);
  await poll(() => bench.service.pageRecords.record(key).opens.versions.some(item => item.version === '2'), 'new version opening');
  assert.equal(await end().getByRole('button', { name: 'Not understood well', exact: true }).getAttribute('aria-pressed'), 'false');
  assert.ok((await end().innerText()).includes('This version is new.'));
  await end().locator('textarea').fill('Synthetic draft on version two.');
  // A slow rating response cannot activate passage selection on another version.
  let releaseRating!: () => void, ratingSaved!: () => void;
  const holdRating = new Promise<void>(resolve => { releaseRating = resolve; });
  const serverRated = new Promise<void>(resolve => { ratingSaved = resolve; });
  await page.route('**/api/page-record/rating', async route => {
    const response = await route.fetch(); ratingSaved();
    await holdRating; await route.fulfill({ response });
  });
  await end().getByRole('button', { name: 'Not understood well', exact: true }).click();
  await serverRated;
  // The version picker is the Board's own select (a combobox and its listbox), not a native <select>.
  await page.locator('.pages-bar__version [role=combobox], [role=combobox].pages-bar__version').first().click();
  await page.getByRole('option', { name: /^v1 · / }).click();
  await poll(() => bench.service.pageRecords.record(key).opens.count === 3, 'older version opening');
  assert.equal(await end().locator('textarea').inputValue(), '', 'drafts do not cross versions');
  const oldResponse = page.waitForResponse(response => response.url().endsWith('/api/page-record/rating'));
  releaseRating(); await oldResponse;
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('.pend .pend-choice')?.disabled);
  assert.equal(await page.locator('.pend-pickbar').count(), 0, 'an old response does not start selection on this version');
  await page.unroute('**/api/page-record/rating');

  const card = bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' },
    { requestId: randomUUID(), question: 'Read the synthetic page.', context: `Page: http://127.0.0.1:47831/artifacts/${receipt.id}` } as never);
  // Since #179 an Inbox card shows its page beside the answer, without the page end: the card's answer is the one action
  // there, and the rating stays in the reader (checked above). The page is still the same version.
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
  await page.locator('.inbox-card-pane iframe.pages-frame').waitFor();
  assert.equal(await page.locator('.pend').count(), 0, 'the Inbox card has no second page end');

  // Native documents have the same controls and one-click block selection.
  await open(`/bibliotheque/${artifact.id}`);
  await page.locator('.ndoc__article #b-row').waitFor();
  await end().getByRole('button', { name: 'Not understood well', exact: true }).click();
  await page.locator('.pend-pickbar').waitFor();
  await page.locator('.ndoc__article #b-row').click();
  await poll(() => !!bench.service.pageRecords.record(documentKey).ratings[0]?.where, 'document block saved');
  assert.equal(bench.service.pageRecords.record(documentKey).ratings[0].where!.block, 'b-row');
  await end().getByRole('button', { name: 'Choose another passage' }).click();
  await page.locator('.pend-pickbar').waitFor();
  await escapeKeepsThePage(`/bibliotheque/${artifact.id}`);
  await end().locator('textarea').fill('Synthetic kept document comment.');
  await end().getByRole('button', { name: 'Keep here', exact: true }).click();
  await poll(() => bench.service.pageRecords.record(documentKey).comments.length === 1, 'document comment kept');
  const kept = bench.service.pageRecords.record(documentKey).comments[0];
  assert.equal(kept.send, false);
  await end().locator('.pend__comments').getByRole('button', { name: 'Send to the agent', exact: true }).click();
  await poll(() => bench.service.pageRecords.getComment(kept.id).delivery?.state === 'queued', 'document comment sent later');

  await checkLayouts(page, 'native');
  await open(`/bibliotheque/${artifact.id}?view=original`);
  assert.equal(await end().getByRole('button', { name: 'Click the passage', exact: true }).count(), 0, 'original layouts use the optional text field');
  assert.equal(bench.service.pageRecords.record(documentKey).comments.length, 1);
  await checkLayouts(page, 'original');
  step('native and original document controls');

  // #425: Escape goes to the topmost open layer first. With a passage pick under way, the first Escape closes the notes
  // thread, gives the keyboard back from the assistant, or closes the shortcuts dialog; the next one stops the picking,
  // and the page stays open.
  // On a page of its own, so the opening counts checked above stay as they are.
  const layered = bench.service.pages.publish({ title: 'Synthetic layered page', html: html('A saved row survives a restart.'), project: 'master-board', purpose: 'explain', origin: 'work' }, source);
  const thread = bench.service.pageNotes.create(layered.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic thread on the row.',
    anchor: { selector: { exact: 'A saved row survives a restart.' } } } as never, { kind: 'owner' } as never);
  await open(`/artifacts/${layered.id}`);
  await page.frameLocator('iframe.pages-frame').locator('#target').waitFor();
  await end().getByRole('button', { name: 'Not understood well', exact: true }).click(); await page.locator('.pend-pickbar').waitFor();
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  const pick = async () => { await end().getByRole('button', { name: /^(Click the passage|Choose another passage)$/ }).click(); await page.locator('.pend-pickbar').waitFor(); };
  const stillPicking = async (layer: string) => { await page.waitForTimeout(300); assert.equal(await page.locator('.pend-pickbar').count(), 1, `${layer}: the first Escape leaves the picking on`); };
  await pick();
  await page.locator(`[data-thread-card="${thread.id}"]`).click(); await page.locator('.thread-panel').waitFor();
  await page.locator('.thread-panel__head button').first().focus(); await page.keyboard.press('Escape');
  await page.locator('.thread-panel').waitFor({ state: 'hidden' }); await stillPicking('notes thread');
  // With the focus on the thread's card (PageNotes gives it back there), the card does not hold the next Escape: it stops
  // the picking.
  await page.locator(`[data-thread-card="${thread.id}"]`).focus();
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  // Escape typed in the thread's reply field is not the thread's: it stops the picking; the thread stays with its text.
  await pick();
  await page.locator(`[data-thread-card="${thread.id}"]`).click(); await page.locator('.thread-panel').waitFor();
  const reply = page.locator('.thread-panel .note-composer textarea');
  await reply.fill('Synthetic reply kept.'); await reply.focus();
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  assert.equal(await page.locator('.thread-panel').count(), 1, 'the thread stays open');
  assert.equal(await reply.inputValue(), 'Synthetic reply kept.', 'the reply keeps its text');
  await page.locator('.thread-panel__head button').first().focus(); await page.keyboard.press('Escape'); await page.locator('.thread-panel').waitFor({ state: 'hidden' });
  // The assistant's closed toggle button does not hold Escape: the pick stops and the page stays.
  await pick();
  await page.locator('button#companion[aria-expanded="false"]').focus();
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  await pick();
  await page.locator('#companion').click(); await page.waitForFunction(() => !!document.activeElement?.closest('.cdock'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.activeElement?.closest('.cdock'));
  await stillPicking('assistant');
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  await pick();
  await page.locator('body').focus(); await page.keyboard.press('?'); await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape'); await page.locator('dialog[open]').waitFor({ state: 'detached' });
  await stillPicking('shortcuts dialog');
  await escapeKeepsThePage(`/artifacts/${layered.id}`);
  step('Escape: thread, assistant and dialog first, then the picking');

  // Observe a page on the throwaway server. No open or mutation can enter its record.
  const observer = await browser.newPage();
  const opens = bench.service.pageRecords.record(key).opens.count;
  const ratings = bench.service.pageRecords.record(key).ratings.length;
  await observer.context().addCookies([{ name: 'mb_observer', value: '1', url: bench.base }]);
  await observer.goto(`${bench.base}/artifacts/${receipt.id}?observer=1`);
  await observer.locator('.pend').waitFor();
  await observer.locator('.pend').getByRole('button', { name: 'Understood well', exact: true }).click();
  await observer.locator('.pend__error').waitFor();
  assert.equal(bench.service.pageRecords.record(key).opens.count, opens);
  assert.equal(bench.service.pageRecords.record(key).ratings.length, ratings);
  assert.deepEqual(errors, []);
  step('observer stays read-only');
  console.error('pass: page-end controls and records on a disposable Board.');
} finally {
  await browser?.close();
  await content.close();
  await bench.stop();
}

async function checkLayouts(page: Page, screen: string) {
  const shotIndex = process.argv.indexOf('--shots');
  const shots = shotIndex >= 0 ? resolve(process.argv[shotIndex + 1]) : null;
  if (shots) mkdirSync(shots, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { localStorage.setItem('master-board.theme', value); document.documentElement.dataset.theme = value; }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 950 });
      await page.locator('.pend').scrollIntoViewIfNeeded();
      const layout = await page.locator('.pend').evaluate(element => {
        const rect = element.getBoundingClientRect();
        const fonts = [...element.querySelectorAll('button,input,textarea,p,span')].map(node => Number.parseFloat(getComputedStyle(node).fontSize));
        return { left: rect.left, right: rect.right, viewport: innerWidth, minFont: Math.min(...fonts), width: element.clientWidth, content: element.scrollWidth };
      });
      assert.ok(layout.left >= 0 && layout.right <= layout.viewport + 1, `${screen} fits ${theme} ${width}`);
      assert.ok(layout.content <= layout.width + 1, `${screen} has no horizontal overflow`);
      assert.ok(layout.minFont >= 13, `${screen} text is at least 13 px`);
      if (shots) await page.screenshot({ path: join(shots, `${screen}-${theme}-${width}.png`) });
    }
  }
}
