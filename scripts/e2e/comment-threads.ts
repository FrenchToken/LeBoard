import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import type { NoteAuthor, PageNote } from '../../shared/page-notes';

/*
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/comment-threads.ts --no-write
 * Optional: --thread-fixture /path/to/comments-ux/threads.json replays the supplied reference reply locally.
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
const out = resolve(shotsAt >= 0 ? process.argv[shotsAt + 1] : 'output/playwright/comment-threads');
mkdirSync(out, { recursive: true });
const words = (count: number, label = 'sample') => Array.from({ length: count }, (_, i) => `${label}${i}`).join(' ');
const question = words(23, 'question');
const correction = 'Correction: the sample limit is eight. ' + words(158, 'middle');
const latest = 'Compare codex@7b8d67e456 tools/src/tool_search.rs:172 and hermes-agent@ca43606920 tools/tool_search_catalog.py:145-208.\n\n' + words(145, 'reply');
const fixtureAt = process.argv.indexOf('--thread-fixture');
const external = fixtureAt < 0 ? null : JSON.parse(readFileSync(resolve(process.argv[fixtureAt + 1]), 'utf8')) as { entries: { text: string }[] }[];
const referenceReply = external?.flatMap(thread => thread.entries).find(entry => entry.text.includes('tools/src/tool_search.rs:172') && entry.text.includes('hermes-agent@'))?.text ?? latest;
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
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    const name = `${theme}-${width}`, id = `synthetic-thread-${name}`;
    bench.service.pages.publish({ id, title: 'Sample thread page', project: 'master-board', purpose: 'explain', origin: 'work',
      html: '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Sample thread page</h1><h2>Sample section</h2><p id="first">The first sample passage has one short question.</p><p id="second">The second sample passage has a longer discussion.</p>'
        + '<p>A synthetic paragraph keeps the page readable. '.repeat(30) + '</p></body></html>',
    }, { provider: 'claude', sessionId: worker.nativeId, path: null });
    const add = (text: string, replyTo?: string, author: NoteAuthor = human, askAgent: boolean = author.kind === 'owner', exact?: string): PageNote => bench.service.pageNotes.create(id, {
      requestId: randomUUID(), pageVersion: 1, kind: replyTo ? 'reply' : 'comment', text, replyTo, askAgent,
      anchor: exact ? { selector: { exact } } : null,
    }, author);
    const single = add(question, undefined, human, true, 'The first sample passage has one short question.');
    const root = add(question, undefined, human, true, 'The second sample passage has a longer discussion.');
    add(correction, root.id, agent); add(referenceReply, root.id, agent);
    const kept = add('Synthetic kept comment, excluded from the chat.', root.id, human, false);
    const foldBoundary = add('The line boundary.', undefined, human, true);
    add('One\nTwo\nThree\nFour\nFive\nSix', foldBoundary.id, agent);
    add('One\nTwo\nThree\nFour\nFive\nSix\nSeven', foldBoundary.id, agent);
    const longThread = add('A thread with a long latest reply.', undefined, human, true); add(latest, longThread.id, agent);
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
    const card: Locator = page.locator(`[data-thread-card="${root.id}"]`), short: Locator = page.locator(`[data-thread-card="${single.id}"]`);
    await card.waitFor(); await short.waitFor();
    // Two long threads stop at the same maximum; a short thread keeps its content height. Sub-pixel positions are rounded.
    const height = (locator: Locator) => locator.evaluate(node => Math.round(node.getBoundingClientRect().height));
    const boundary = page.locator(`[data-thread-card="${foldBoundary.id}"]`), long = page.locator(`[data-thread-card="${longThread.id}"]`);
    await boundary.waitFor(); await long.waitFor();
    assert.equal(await height(boundary), 268); assert.equal(await height(long), 268);
    assert.ok(await height(short) < await height(card) && await height(card) < 268, 'Shorter threads keep their content height');
    // The latest reply ends on a whole line: it never runs past its box, and its height is a whole number of lines.
    for (const clipped of [boundary, long]) assert.ok(await clipped.evaluate(node => {
      const reply = node.querySelector('.thread-card__reply')!, box = node.querySelector('.thread-card__latest')!;
      const lines = reply.getBoundingClientRect().height / parseFloat(getComputedStyle(reply).lineHeight);
      return reply.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 0.5 && Math.abs(lines - Math.round(lines)) < 0.05;
    }), 'The reply preview is cut at a whole line');
    // The cards move next to their passages once the page frame reports where they are. Wait until the card stops
    // moving; otherwise the click below scrolls the reader to the card's new place, which is not the overlay's doing.
    let last = '';
    await until(async () => { const box = JSON.stringify(await card.evaluate(node => { const r = node.getBoundingClientRect(); return [r.top + (node.closest('.pages,.ndoc-view')?.scrollTop ?? 0), r.left]; })); const still = box === last; last = box; await new Promise(resolve => setTimeout(resolve, 150)); return still; });
    await card.scrollIntoViewIfNeeded(); await shot(page, `${name}-margin`);
    const positions = () => page.evaluate(() => [...document.querySelectorAll('.pages,.ndoc-view')].map(node => node.scrollTop));
    const before = await positions(); await card.click();
    const panel = page.getByRole('dialog', { name: 'Comment thread', exact: true }); await panel.waitFor();
    assert.deepEqual(await positions(), before, 'Opening the overlay keeps the reader scroll position');
    if (width === 1440) assert.equal(Math.round(await panel.evaluate(node => node.getBoundingClientRect().width)), 560);
    else {
      assert.equal(await panel.getAttribute('aria-modal'), 'true');
      assert.equal(Math.round(await panel.evaluate(node => node.getBoundingClientRect().height)), 1000);
    }
    await panel.getByRole('button', { name: 'Show more', exact: true }).first().waitFor();
    await shot(page, `${name}-panel-folded`);
    const composer = panel.locator('.note-composer textarea');
    const draft = '  Exact synthetic draft.\n\nKeep its spaces.  ';
    await composer.fill(draft); await composer.press('ArrowUp'); await composer.press('ArrowDown'); await composer.press('Escape'); await composer.press('o');
    assert.equal(await panel.count(), 1, 'Typing shortcuts never close or switch a thread');
    // Restore the exact draft after the typed o, then switch threads with the header focused.
    await composer.fill(draft); await panel.getByRole('button', { name: 'Back to the page', exact: true }).focus();
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown');
    assert.equal(await panel.locator('.note-composer textarea').inputValue(), draft);
    await panel.getByRole('button', { name: 'Back to the page', exact: true }).click(); await panel.waitFor({ state: 'hidden' });
    await card.locator('.thread-card__draft').waitFor(); await shot(page, `${name}-draft-chip`);
    await page.reload(); await card.waitFor(); await card.click(); await panel.waitFor();
    assert.equal(await panel.locator('.note-composer textarea').inputValue(), draft, 'Reload restores the exact per-thread draft');
    await panel.locator('.thread-panel__head button').first().focus(); await page.keyboard.press('Escape'); await panel.waitFor({ state: 'hidden' });
    await card.focus(); await page.keyboard.press('o'); await panel.waitFor();
    // A double click has the same result as one click: one panel, no send, no second layer.
    await panel.locator('.thread-panel__head button').first().click(); await card.dblclick(); await panel.waitFor();
    assert.equal(await page.locator('.thread-panel').count(), 1);
    // Each click turns its button into Show less, so always open the first remaining fold.
    const more = panel.getByRole('button', { name: 'Show more', exact: true });
    for (let left = await more.count(); left > 0; left--) { await more.first().click(); await until(async () => await more.count() === left - 1); }
    const refs = panel.locator('.thread-reference');
    assert.ok(await refs.count() >= 2);
    const bodyScroller = panel.locator('.thread-panel__body');
    const readerBeforeScroll = await positions();
    const composerBottom = await panel.locator('.thread-panel__composer').evaluate(node => node.getBoundingClientRect().bottom);
    await bodyScroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
    assert.ok(await bodyScroller.evaluate(node => node.scrollTop > 0), 'The thread body scrolls inside the panel');
    assert.equal(await panel.locator('.thread-panel__composer').evaluate(node => node.getBoundingClientRect().bottom), composerBottom, 'The composer stays pinned');
    assert.deepEqual(await positions(), readerBeforeScroll, 'Scrolling the panel never moves the page');
    await bodyScroller.evaluate(node => { node.scrollTop = 0; });
    for (const panelWidth of width === 1440 ? [480, 560] : [390]) {
      if (width === 1440) {
        const separator = panel.getByRole('separator'); await separator.focus();
        const from = await separator.getAttribute('aria-valuenow');
        for (let i = 0; i < Math.abs(panelWidth - Number(from)) / 16; i++) await page.keyboard.press(panelWidth < Number(from) ? 'ArrowRight' : 'ArrowLeft');
        assert.equal(Math.round(await panel.evaluate(node => node.getBoundingClientRect().width)), panelWidth);
      }
      assert.equal(await panel.locator('.thread-panel__body').evaluate(node => node.scrollWidth <= node.clientWidth), true, 'References wrap without horizontal overflow');
      await shot(page, `${name}-panel-${panelWidth}-expanded`);
    }
    const messagesBefore = bench.turns.length;
    await panel.locator('.thread-panel__footer').getByRole('button', { name: 'Continue in chat →', exact: true }).click();
    const chat = page.locator('.thread-chat-compose'); await chat.waitFor();
    assert.match(await chat.innerText(), /Draft, not sent/); assert.match(await chat.innerText(), /3 messages attached/);
    await chat.locator('summary').click();
    assert.ok((await chat.innerText()).includes(correction)); assert.ok(!(await chat.innerText()).includes(kept.text));
    assert.equal(bench.turns.length, messagesBefore); assert.equal(bench.service.pageNotes.get(root.id).continuedInChat, null);
    await shot(page, `${name}-continue-draft`);
    await chat.getByRole('button', { name: 'Cancel', exact: true }).click();
    await panel.waitFor(); assert.equal(bench.turns.length, messagesBefore); assert.equal(bench.service.pageNotes.get(root.id).continuedInChat, null);
    await panel.getByRole('button', { name: 'Continue in chat · whole thread', exact: true }).first().click(); await chat.waitFor();
    await chat.getByRole('textbox', { name: 'Your message', exact: true }).fill('Continue here: Compare only the sample settings.');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('.thread-chat-pane__receipt').waitFor();
    await until(() => bench.turns.length === messagesBefore + 1);
    const turn = bench.turns.at(-1)!;
    assert.ok(turn.input.text.includes(correction)); assert.ok(turn.input.text.includes(referenceReply));
    assert.ok(turn.input.text.indexOf(question) < turn.input.text.indexOf(correction));
    assert.ok(turn.input.text.indexOf(correction) < turn.input.text.indexOf(referenceReply));
    assert.ok(!turn.input.text.includes(kept.text)); assert.notEqual(turn.input.text, root.text);
    const continued = bench.service.pageNotes.get(root.id).continuedInChat; assert.ok(continued);
    const storedTurn = (await bench.service.nativeChat.snapshot(worker.id)).turn!;
    assert.equal(storedTurn.id, continued.turnId); assert.notEqual(storedTurn.requestId, root.id);
    assert.deepEqual(storedTurn.fromNote, { pageId: id, noteId: root.id });
    turn.token('Synthetic answer stays in the chat.'); turn.finish();
    await page.locator('.thread-chat-pane__receipt').getByRole('button', { name: 'Back to the page', exact: true }).click();
    await panel.waitFor(); await panel.locator('.thread-continued').waitFor();
    assert.equal(bench.service.pageNotes.thread(root.id).length, 4, 'Chat replies never mirror into the comment thread');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shot(page, `${name}-continued`);
    // Resizing is remembered across a reload, without changing per-thread drafts.
    if (width === 1440) {
      await panel.getByRole('separator').focus(); await page.keyboard.press('ArrowRight');
      const saved = Number(await panel.getByRole('separator').getAttribute('aria-valuenow'));
      await panel.locator('.thread-panel__head button').first().click(); await page.reload(); await card.waitFor(); await card.click(); await panel.waitFor();
      assert.equal(Number(await panel.getByRole('separator').getAttribute('aria-valuenow')), saved);
    }
    await panel.locator('.thread-panel__head button').first().click();
    await page.locator(`[data-thread-card="${foldBoundary.id}"]`).click(); await panel.waitFor();
    assert.equal(await panel.locator('.note-entry').nth(1).getByRole('button', { name: 'Show more', exact: true }).count(), 0, 'Six short lines stay unfolded');
    assert.equal(await panel.locator('.note-entry').nth(2).getByRole('button', { name: 'Show more', exact: true }).count(), 1, 'Seven short lines fold regardless of word count');
    await panel.locator('.thread-panel__head button').first().click();
    const inbox = bench.service.attention.ask({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' },
      { requestId: randomUUID(), question: 'Read the sample discussion.', context: `Page: ${bench.base}/artifacts/${id}` });
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(inbox.id)}`);
    await page.locator(`.inbox-reader [data-thread-card="${root.id}"]`).click(); await panel.waitFor();
    assert.equal(await panel.locator('.note-composer textarea').inputValue(), draft, 'The Inbox shares the exact thread draft');
    await shot(page, `${name}-inbox-panel`);
    await panel.locator('.thread-panel__head button').first().focus(); await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.ok(page.url().includes(`/inbox/${encodeURIComponent(inbox.id)}`), 'Escape closes the panel before leaving the Inbox');
    await page.locator(`[data-thread-card="${root.id}"] .thread-continued`).click();
    await page.waitForURL(new RegExp(`#turn-${continued.turnId}$`));
    await page.locator(`[id="turn-${continued.turnId}"]`).waitFor();
    await page.locator(`[id="turn-${continued.turnId}"] .thread-source-link`).waitFor();
    await context.close();
    console.error(`pass: comment cards, keyboard, folds, drafts, continuation and links (${name})`);
  }
  // Notes and native documents use the same card and panel, with separate thread stores.
  const note = bench.service.notes.create({ requestId: randomUUID(), text: 'Synthetic note\nOne saved note.' });
  const noteComment = bench.service.pageNotes.create(note.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Sample note discussion.' }, human, { store: 'note', revision: null });
  const bundle = join(home, 'comment-document'); mkdirSync(bundle);
  writeFileSync(join(bundle, 'document.json'), JSON.stringify({ schema: 'master-board.document/1', lang: 'en', blocks: [
    { type: 'heading', id: 'step', level: 2, text: 'Sample document step' }, { type: 'text', id: 'passage', markdown: 'One sample passage.' },
  ] }));
  const nativeArtifact = bench.service.artifacts.register({ schema: 'master-board.artifact/1', id: 'synthetic-comment-document', title: 'Sample native document', kind: 'explanation', summary: 'Sample document comments.', document: 'document.json', project: 'master-board', links: [], questions: [], conceptIds: [], creator: null }, bundle).artifact;
  const docComment = bench.service.pageNotes.create(nativeArtifact.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Sample document discussion.' }, human, { store: 'artifact', revision: nativeArtifact.revision });
  const context = await browser.newContext(); const page = await context.newPage(); current = page;
  for (const [path, id] of [[`/notes/${note.id}`, noteComment.id], [`/bibliotheque/${nativeArtifact.id}`, docComment.id]]) {
    await page.goto(bench.base + path); await page.locator(`[data-thread-card="${id}"]`).click();
    await page.getByRole('dialog', { name: 'Comment thread', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Back to the page', exact: true }).click();
  }
  await context.close(); assert.deepEqual(errors, []);
  console.log('PASS: shared comment threads, light/dark at 1440/390, reference wrapping at 480/560, read-only cancel and one accepted chat turn.');
} catch (error) { await current?.screenshot({ path: join(out, 'failure.png') }).catch(() => {}); throw error; }
finally { await browser?.close(); await content.close?.(); await bench.stop(); }
