import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { Bench } from '../chat-bench/server';

/*
 * #606: four selection actions (Highlight, Ask, Comment, Feedback) on a page and on a native document.
 * Synthetic data on the guarded bench:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/selection-actions-606.ts --no-write
 * Pass `--baseline` on main before the change to capture only the « before » screenshots.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || home !== process.env.HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const repo = resolve(import.meta.dirname, '../..');
const shots = resolve(repo, '.local/pr-shots-606', baseline ? 'before' : 'after');
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('sel-606-worker', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);

// Spy on outgoing deliveries so we can prove Feedback and Comment(Keep) send zero messages while Ask and Comment(Send) deliver.
const delivered: { to: string; text: string; id: string }[] = [];
const svc = bench.service as unknown as {
  sendQuestionAnswer: (to: string, text: string, id: string, humanAt?: string) => Promise<{ state: string; code: string | null }>;
};
const origSend = svc.sendQuestionAnswer.bind(bench.service);
svc.sendQuestionAnswer = async (to: string, text: string, id: string, humanAt?: string) => {
  delivered.push({ to, text, id });
  return origSend(to, text, id, humanAt);
};

const pageHtml = '<!doctype html><html><head><meta charset="utf-8"><style>'
  + 'body{font:17px/1.6 system-ui;max-width:720px;margin:24px auto;padding:0 16px}'
  + 'h1{font-size:26px;margin:0 0 14px}p{margin:0 0 14px}'
  + '</style></head><body>'
  + '<h1>How KV cache works</h1>'
  + '<p id="p1">A KV cache keeps the keys and values of earlier tokens in memory so attention does not recompute them at every step.</p>'
  + '<p id="p2">When the prompt grows longer, memory bandwidth becomes the main bottleneck during token generation.</p>'
  + '<p id="p3">Grouped-query attention shares key and value heads across several query heads to shrink the cache.</p>'
  + '<p id="p4">Quantizing cached keys and values cuts the footprint further with little quality loss on long contexts.</p>'
  + Array.from({ length: 10 }, (_, i) => `<p id="p${i + 5}">Paragraph ${i + 5}: Paged attention splits the KV cache into fixed blocks so memory stays contiguous across concurrent requests.</p>`).join('')
  + '</body></html>';

const page0 = bench.service.pages.publish(
  { id: 'synthetic-kv-cache-606', title: 'How KV cache works', project: 'master-board', purpose: 'teach', origin: 'work', reason: 'course', html: pageHtml },
  { provider: 'claude', sessionId: worker.nativeId, path: null },
);

const docAgent = { provider: 'claude' as const, sessionId: worker.nativeId };
bench.service.nativeDocuments.handle({
  action: 'publish',
  id: 'synthetic-doc-606',
  title: 'KV cache notes',
  project: 'learning',
  document: {
    schema: 'master-board.document/1',
    lang: 'en',
    lead: 'Short reading notes on attention memory.',
    blocks: [
      { type: 'heading', id: 's1', level: 2, text: '1. Why cache keys and values' },
      { type: 'text', id: 'b1', markdown: 'A KV cache keeps earlier keys and values in memory so decoding stays fast across long prompts.' },
      { type: 'text', id: 'b2', markdown: 'Grouped-query attention reduces cache size by sharing key and value projections across query heads.' },
      { type: 'heading', id: 's2', level: 2, text: '2. Trade-offs' },
      { type: 'text', id: 'b3', markdown: 'Longer context windows trade extra memory for fewer recomputations on every generated token.' },
    ],
  },
}, docAgent);

// #606 follow-up 5: native document with an interactive figure bundle for bridged text selection.
const figBundle = mkdtempSync(join(tmpdir(), 'sel-606-fig-'));
writeFileSync(join(figBundle, 'document.json'), JSON.stringify({
  schema: 'master-board.document/1',
  lang: 'en',
  lead: 'Interactive diagram of KV cache blocks.',
  blocks: [
    { type: 'heading', id: 'fs1', level: 2, text: '1. Interactive KV layout' },
    { type: 'text', id: 'fb1', markdown: 'Select a label inside the interactive figure below to annotate it.' },
    {
      type: 'interactive', id: 'fig-kv', title: 'KV cache blocks', caption: 'KV cache memory layout',
      entry: 'kv-figure.html', minHeight: 200, maxHeight: 360,
      fallback: { text: 'Interactive diagram showing KV cache blocks.' },
    },
  ],
}));
writeFileSync(join(figBundle, 'kv-figure.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 18px; background: var(--surface, #fff); color: var(--ink, #111); }
  .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px; }
  h3 { margin: 0 0 8px; font-size: 16px; }
  p { margin: 0; }
</style></head><body>
  <div class="box" data-mb-state="step-2">
    <h3>Attention head layout</h3>
    <p id="fig-p">Attention head 0 stores K and V tensors for earlier tokens.</p>
  </div>
  <script>
    const tok = new URLSearchParams(location.search).get('boardFigureToken');
    if (tok) parent.postMessage({ protocol: 'master-board.figure/1', type: 'size', token: tok, height: 220 }, '*');
  </script>
</body></html>`);
bench.service.artifacts.register({
  schema: 'master-board.artifact/1',
  id: 'synthetic-doc-fig-606',
  title: 'KV cache interactive figure',
  kind: 'explanation',
  summary: 'Interactive figure selection test.',
  document: 'document.json',
  creator: { provider: 'claude', nativeId: worker.nativeId },
  project: 'learning',
  links: [], questions: [], conceptIds: [],
}, figBundle);
rmSync(figBundle, { recursive: true, force: true });

const errors: string[] = [];
let checks = 0;
const check = (ok: unknown, label: string) => { assert.ok(ok, label); checks++; console.error(`pass: ${label}`); };
const scrolls = (page: Page) => page.evaluate(() => [scrollY, ...[...document.querySelectorAll('.pages,.ndoc-view,.alibrary__reader')].map(n => n.scrollTop)]);
const frame = (page: Page) => page.frameLocator('iframe.pages-frame');

const barLabels = (page: Page) => page.locator('.note-bar .note-bar__label').evaluateAll(labels =>
  labels.map(label => [...label.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('')));

async function selectInPage(page: Page, selector: string, start: number, end: number) {
  await frame(page).locator(selector).evaluate((node, [a, b]) => {
    const range = document.createRange(), text = node.firstChild!;
    range.setStart(text, a); range.setEnd(text, b);
    const sel = getSelection()!; sel.removeAllRanges(); sel.addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, [start, end] as const);
  await page.locator('.note-bar').waitFor({ timeout: 8000 });
}

async function selectInDoc(page: Page, phrase: string) {
  await page.evaluate(needle => {
    const root = document.querySelector('.ndoc__article');
    if (!root) throw Error('Missing .ndoc__article');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const idx = (n.textContent ?? '').indexOf(needle);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(n, idx); range.setEnd(n, idx + needle.length);
        const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(range);
        (n.parentElement ?? root).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        document.dispatchEvent(new Event('selectionchange'));
        return;
      }
    }
    throw Error(`Phrase not found in document: ${needle}`);
  }, phrase);
  await page.locator('.note-bar').waitFor({ timeout: 8000 });
}

async function openContext(browser: Awaited<ReturnType<typeof chromium.launch>>, width: number, theme: 'light' | 'dark') {
  bench.resetDisplay({ 'master-board.theme': theme });
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await context.addInitScript(t => {
    try {
      localStorage.setItem('master-board.locale', 'en');
      localStorage.setItem('master-board.theme', t);
      localStorage.setItem('master-board:fold:artifacts', 'folded');
    } catch { /* sandbox frame */ }
  }, theme);
  const page = await context.newPage();
  page.on('pageerror', err => errors.push(err.message));
  return { context, page };
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'],
  });

  // 1. Selection bar on Page and Native Document at 1291 px (light & dark) and 390 px (light).
  for (const [width, theme] of [[1291, 'light'], [390, 'light'], [1291, 'dark']] as const) {
    const tag = `${width}-${theme}`;
    const { context, page } = await openContext(browser, width, theme);

    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const beforeScroll = await scrolls(page);
    await selectInPage(page, '#p1', 2, 10);
    await page.screenshot({ path: join(shots, `page-bar-${tag}.png`) });
    if (!baseline) {
      assert.deepEqual(await barLabels(page),
      ['Highlight', 'Ask', 'Comment', 'Feedback']);
      assert.deepEqual(await page.locator('.note-bar kbd').allTextContents(), ['H', 'A', 'C', 'F']);
      assert.deepEqual(await page.locator('.note-bar .note-bar__hint').allInnerTexts(), ['Private', 'Answer here, not kept', 'Keep or send', "Tonight's review, not sent"]);
      const hintsVisible = await page.locator('.note-bar .note-bar__hint').evaluateAll(els => els.every(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));
      check(hintsVisible, `page bar 4 actions + visible hints (${tag})`);
      assert.deepEqual(await scrolls(page), beforeScroll, `page bar no scroll (${tag})`);
      check(true, `page bar no scroll (${tag})`);
      const barFits = await page.locator('.note-bar').evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= window.innerWidth + 1;
      });
      check(barFits, `page bar fits viewport (${tag})`);
    }

    await page.goto(`${bench.base}/bibliotheque/synthetic-doc-606`);
    await page.locator('.ndoc__article').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const beforeDocScroll = await scrolls(page);
    await selectInDoc(page, 'KV cache');
    await page.screenshot({ path: join(shots, `doc-bar-${tag}.png`) });
    if (!baseline) {
      assert.deepEqual(await barLabels(page),
      ['Highlight', 'Ask', 'Comment', 'Feedback']);
      assert.deepEqual(await page.locator('.note-bar kbd').allTextContents(), ['H', 'A', 'C', 'F']);
      assert.deepEqual(await page.locator('.note-bar .note-bar__hint').allInnerTexts(), ['Private', 'Answer here, not kept', 'Keep or send', "Tonight's review, not sent"]);
      check(true, `doc bar 4 actions + visible hints (${tag})`);
      assert.deepEqual(await scrolls(page), beforeDocScroll, `doc bar no scroll (${tag})`);
      check(true, `doc bar no scroll (${tag})`);
      const barFits = await page.locator('.note-bar').evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= window.innerWidth + 1;
      });
      check(barFits, `doc bar fits viewport (${tag})`);
    }

    await context.close();
  }

  if (baseline) {
    console.error(`baseline captures written to ${shots}`);
    process.exit(0);
  }

  // 2. Full functional test on Page at 1291 px (light): Ask inline + dismiss, Comment Keep vs Send, Highlight, Feedback silent.
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);

    // 2a. Ask inline on a clean page: opens under passage, no margin opens, agent replies inline, Close deletes everything.
    delivered.length = 0;
    await frame(page).locator('#p1').click();
    await selectInPage(page, '#p1', 2, 10);
    await page.keyboard.press('a');
    const askBox = page.locator('.note-popover textarea');
    await askBox.waitFor({ timeout: 5000 });
    check(await page.locator('.notes-margin').count() === 0, 'page Ask does not open empty margin');
    await askBox.fill('What is a KV cache?');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    check(await page.locator('.notes-margin').count() === 0, 'page Ask waiting creates no margin thread');
    check(delivered.length === 1, 'page Ask sends immediately to page agent');
    const askNote = bench.service.pageNotes.list(page0.id, 'page').find(n => n.kind === 'ask');
    assert.ok(askNote, 'ask note exists while open');
    // Agent answers via board_page_notes reply.
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: askNote.id,
      text: 'It caches the key and value projections of past tokens so each new token avoids recomputing them.',
    });
    await page.waitForFunction(() => document.querySelector('[data-inline-ask]')?.textContent?.includes('caches the key and value'), undefined, { timeout: 8000 });
    await page.screenshot({ path: join(shots, 'page-ask-answer-1291-light.png') });
    check(true, 'page Ask answer appears inline under the passage');
    // Close it: nothing stays!
    await askCard.locator('.inline-ask__close').click();
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(bench.service.pageNotes.list(page0.id, 'page').length === 0, 'page Ask closed leaves zero rows in store');
    await page.reload();
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(300);
    check(await page.locator('[data-inline-ask]').count() === 0 && await page.locator('.notes-margin').count() === 0, 'page Ask nothing kept after reload');

    // 2b. Highlight: marks passage, sends nothing.
    delivered.length = 0;
    await selectInPage(page, '#p1', 11, 35);
    await page.keyboard.press('h');
    await frame(page).locator('mark[data-board-note]').first().waitFor({ timeout: 8000 });
    // Close thread panel if opened by highlight
    if (await page.locator('.thread-panel').count() > 0) await page.keyboard.press('Escape');
    check(delivered.length === 0, 'page Highlight tells nobody');

    // 2c. Comment -> Keep (nobody told) vs Send to the agent (agent replies in thread).
    delivered.length = 0;
    await selectInPage(page, '#p2', 0, 28);
    await page.keyboard.press('c');
    const commentArea = page.locator('.note-card--draft textarea');
    await commentArea.waitFor({ timeout: 5000 });
    check(await page.locator('.note-card--draft').getByRole('button', { name: 'Change it now' }).count() === 0, 'DraftCard omits Change it now');
    await commentArea.fill('To revisit later.');
    await page.screenshot({ path: join(shots, 'page-comment-composer-1291-light.png') });
    await page.locator('.note-card--draft').getByRole('button', { name: 'Keep', exact: true }).click();
    await page.waitForTimeout(600);
    const keptComment = bench.service.pageNotes.list(page0.id, 'page').find(n => n.text === 'To revisit later.');
    assert.ok(keptComment, 'kept comment saved');
    check(keptComment.askAgent === false && delivered.length === 0, 'page Comment Keep has askAgent=false and sends nothing');
    check((await bench.service.noteOutbox.snapshot()).count === 0, 'page Comment Keep is not counted in note-outbox');
    check(!(await page.evaluate(() => /\d+ comments? .*to send/i.test(document.body.innerText))), 'page Comment Keep shows no "to send" outbox banner');
    await page.screenshot({ path: join(shots, 'after-keep-outbox-1291-light.png') });

    // Now Comment -> Send to the agent.
    await selectInPage(page, '#p3', 0, 23);
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('.note-card--draft textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-card--draft textarea').fill('How much memory does GQA save?');
    await page.locator('.note-card--draft').getByRole('button', { name: 'Send to the agent', exact: true }).click();
    await page.waitForTimeout(500);
    const sentComment = bench.service.pageNotes.list(page0.id, 'page').find(n => n.text === 'How much memory does GQA save?');
    assert.ok(sentComment, 'sent comment saved');
    check(sentComment.askAgent === true && delivered.length === 1, 'page Comment Send delivers to agent');
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: sentComment.id,
      text: 'With 8x fewer KV heads, the KV cache shrinks by 8x.',
    });
    await page.waitForFunction(() => document.body.innerText.includes('shrinks by 8x'), undefined, { timeout: 8000 });
    if (await page.locator('.thread-panel').count() > 0) await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // 2d. Feedback: kept for evening review, sends ZERO messages to any session.
    delivered.length = 0;
    await selectInPage(page, '#p4', 0, 28);
    await page.locator('.note-bar').getByRole('button', { name: 'Feedback', exact: true }).click();
    await page.locator('.feedback-chip').first().waitFor({ timeout: 5000 });
    await page.locator('.feedback-chip').first().click();
    await page.locator('.feedback-composer textarea').fill('Add a concrete number here.');
    await page.locator('.feedback-composer .note-composer__send').click();
    await page.waitForTimeout(600);
    const fb = bench.service.pageNotes.list(page0.id, 'page').find(n => n.kind === 'feedback');
    assert.ok(fb, 'feedback saved');
    check(delivered.length === 0, 'page Feedback sends zero messages to any session');
    const fbVisible = await page.evaluate(() => document.body.innerText.includes('Kept for tonight'));
    check(fbVisible, 'page Feedback shows Kept for tonight’s review');
    await page.screenshot({ path: join(shots, 'page-all-actions-1291-light.png') });

    await context.close();
  }

  // 3. Full functional test on Native Document at 1291 px (light) + Ask at 390 px (light) + Too-long notice scroll-padding.
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await page.goto(`${bench.base}/bibliotheque/synthetic-doc-606`);
    await page.locator('.ndoc__article').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);

    // 3a. Document Ask inline + answer + close
    delivered.length = 0;
    await selectInDoc(page, 'KV cache');
    await page.locator('.note-bar').getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.note-popover textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-popover textarea').fill('Why does decoding stay fast?');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    check(delivered.length === 1, 'doc Ask sends immediately to document agent');
    const docAsk = bench.service.pageNotes.list('synthetic-doc-606', 'artifact').find(n => n.kind === 'ask');
    assert.ok(docAsk, 'doc ask exists');
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: docAsk.id,
      text: 'Because attention reuses cached K and V vectors instead of recomputing all past tokens.',
    });
    await page.waitForFunction(() => document.querySelector('[data-inline-ask]')?.textContent?.includes('reuses cached K and V'), undefined, { timeout: 8000 });
    await page.screenshot({ path: join(shots, 'doc-ask-answer-1291-light.png') });
    await askCard.locator('.inline-ask__close').click();
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(bench.service.pageNotes.list('synthetic-doc-606', 'artifact').length === 0, 'doc Ask closed leaves zero rows');

    // 3b. Document Comment Keep + Feedback silent
    delivered.length = 0;
    await selectInDoc(page, 'Grouped-query attention');
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('.note-card--draft textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-card--draft textarea').fill('Compare with multi-query attention.');
    await page.locator('.note-card--draft').getByRole('button', { name: 'Keep', exact: true }).click();
    await page.waitForTimeout(400);
    check(delivered.length === 0, 'doc Comment Keep sends nothing');

    await selectInDoc(page, 'Longer context windows');
    await page.locator('.note-bar').getByRole('button', { name: 'Feedback', exact: true }).click();
    await page.locator('.feedback-chip').first().click();
    await page.locator('.feedback-composer .note-composer__send').click();
    await page.waitForTimeout(500);
    check(delivered.length === 0, 'doc Feedback sends zero messages');
    await page.screenshot({ path: join(shots, 'doc-comment-feedback-1291-light.png') });

    // 3c. Verify scroll-padding-top rises when .ndoc-resume--warn is present
    const padCheck = await page.evaluate(() => {
      const view = document.querySelector('.ndoc-view') as HTMLElement | null;
      const reader = document.querySelector('.alibrary__reader') as HTMLElement | null;
      const target = reader ?? view;
      if (!view || !target) return { ok: false, before: 0, after: 0 };
      const before = parseFloat(getComputedStyle(target).scrollPaddingTop) || 0;
      const notice = document.createElement('div');
      notice.className = 'ndoc-resume ndoc-resume--warn';
      notice.textContent = 'Too long to save: a document takes at most 8 MB, and 200,000 characters between two headings.';
      view.prepend(notice);
      const after = parseFloat(getComputedStyle(target).scrollPaddingTop) || 0;
      notice.remove();
      return { ok: after >= before + 60, before, after };
    });
    check(padCheck.ok, `doc sticky warn notice raises scroll-padding-top (${padCheck.before} -> ${padCheck.after})`);

    await context.close();
  }

  // 4. Phone (390 px) Ask inline answer + close
  {
    const { context, page } = await openContext(browser, 390, 'light');
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await selectInPage(page, '#p1', 2, 10);
    await page.locator('.note-bar').getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.note-popover textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-popover textarea').fill('Quick mobile ask?');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    const askNote = bench.service.pageNotes.list(page0.id, 'page').find(n => n.kind === 'ask');
    assert.ok(askNote, 'mobile ask exists');
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: askNote.id,
      text: 'Short mobile answer right under the passage.',
    });
    await page.waitForFunction(() => document.querySelector('[data-inline-ask]')?.textContent?.includes('Short mobile answer'), undefined, { timeout: 8000 });
    await page.screenshot({ path: join(shots, 'page-ask-answer-390-light.png') });
    const fits = await askCard.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1; });
    check(fits, 'phone Ask card fits 390 px viewport');
    await askCard.locator('.inline-ask__close').click();
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(bench.service.pageNotes.list(page0.id, 'page').filter(n => n.kind === 'ask').length === 0, 'phone Ask dismissed cleanly');
    await context.close();
  }

  // 5. French one-line bar hints (exact FR copy)
  {
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const context = await browser.newContext({ viewport: { width: 1291, height: 900 }, colorScheme: 'light' });
    await context.addInitScript(() => {
      try {
        localStorage.setItem('master-board.locale', 'fr');
        localStorage.setItem('master-board.theme', 'light');
        localStorage.setItem('master-board:fold:artifacts', 'folded');
      } catch { /* sandbox frame */ }
    });
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await selectInPage(page, '#p1', 2, 10);
    assert.deepEqual(await barLabels(page), ['Surligner', 'Demander', 'Commenter', 'Retour']);
    assert.deepEqual(await page.locator('.note-bar .note-bar__hint').allInnerTexts(), ['Privé', 'Réponse ici, non gardée', 'Garder ou envoyer', 'Revue du soir, non envoyé']);
    await page.screenshot({ path: join(shots, 'page-bar-fr-1291-light.png') });
    check(true, 'FR selection bar labels and exact visible hints');
    await context.close();
  }

  // 6. Escape on pending Ask hides card without deleting; reply re-opens; Escape on answered Ask deletes; typing target (.ndoc-search) skips Escape capture
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await selectInPage(page, '#p1', 2, 10);
    await page.locator('.note-bar').getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.note-popover textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-popover textarea').fill('Test escape closes Ask?');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press('Escape');
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(page.url().includes(`/artifacts/${page0.id}`), 'Escape closes pending Ask card without leaving the page');
    const pendingAsk = bench.service.pageNotes.list(page0.id, 'page').find(n => n.kind === 'ask');
    check(Boolean(pendingAsk), 'Escape on pending Ask never deletes it from store');

    // Agent reply re-opens the hidden Ask card; Escape on answered Ask closes and deletes it.
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: pendingAsk!.id,
      text: 'Escape kept your question alive until this reply arrived.',
    });
    await askCard.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForFunction(() => document.querySelector('[data-inline-ask]')?.textContent?.includes('kept your question alive'), undefined, { timeout: 8000 });
    check(true, 'pending Ask hidden by Escape re-opens when reply arrives');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press('Escape');
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(page.url().includes(`/artifacts/${page0.id}`), 'Escape closes answered Ask card without leaving the page');
    check(bench.service.pageNotes.list(page0.id, 'page').filter(n => n.kind === 'ask').length === 0, 'Escape on answered Ask deletes it from store');
    await context.close();
  }

  // 6b. Escape in document search field (.ndoc-search input) skips Ask capture and preserves pending Ask
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await page.goto(`${bench.base}/bibliotheque/synthetic-doc-606`);
    await page.locator('.ndoc__article p').first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await selectInDoc(page, 'A KV cache keeps');
    await page.locator('.note-bar').getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.note-popover textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-popover textarea').fill('Leave this pending Ask open during search');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    const search = page.locator('.ndoc-search input');
    await search.waitFor({ timeout: 5000 });
    await search.fill('earlier');
    await search.press('Escape');
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, 'after-local-search-escape-1291-light.png') });
    check((await search.inputValue()) === '', 'Escape in document search clears the search field');
    check((await askCard.count()) === 1, 'Escape in document search keeps pending Ask card open');
    check(bench.service.pageNotes.list('synthetic-doc-606', 'artifact').filter(n => n.kind === 'ask').length === 1, 'Escape in document search keeps pending Ask in store');
    // Escape while an open [role="dialog"] exists also skips the Ask capture
    await page.evaluate(() => {
      const dlg = document.createElement('div');
      dlg.id = 'test-aria-dialog-606';
      dlg.setAttribute('role', 'dialog');
      dlg.tabIndex = -1;
      document.body.appendChild(dlg);
      document.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); dlg.dataset.escaped = '1'; } }, { once: true });
      dlg.focus();
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const dlgEscaped = await page.evaluate(() => document.getElementById('test-aria-dialog-606')?.dataset.escaped === '1');
    check(dlgEscaped && (await askCard.count()) === 1, 'Escape with [role="dialog"] open skips Ask capture and reaches dialog');
    await page.evaluate(() => document.getElementById('test-aria-dialog-606')?.remove());
    // Explicit close button still dismisses the pending Ask cleanly
    await askCard.locator('.inline-ask__close').click();
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(bench.service.pageNotes.list('synthetic-doc-606', 'artifact').filter(n => n.kind === 'ask').length === 0, 'explicit close button dismisses pending Ask');
    await context.close();
  }

  // 7. Phone (390 x 700) near-bottom selection: BOTH bar and Ask answer flip ABOVE the selection and stay in viewport
  {
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const context = await browser.newContext({ viewport: { width: 390, height: 700 }, colorScheme: 'light' });
    await context.addInitScript(() => {
      try {
        localStorage.setItem('master-board.locale', 'en');
        localStorage.setItem('master-board.theme', 'light');
        localStorage.setItem('master-board:fold:artifacts', 'folded');
      } catch { /* sandbox frame */ }
    });
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p10').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    // Scroll the reader so #p6 sits right near the bottom of the 700 px viewport (leaving room above, not below).
    const p6Local = await frame(page).locator('#p6').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    await page.evaluate(localBottom => {
      const iframe = document.querySelector('iframe.pages-frame');
      if (!iframe) return;
      let scroller: HTMLElement | null = iframe.parentElement;
      while (scroller && (!/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) || scroller.scrollHeight <= scroller.clientHeight + 1)) scroller = scroller.parentElement;
      const desired = iframe.getBoundingClientRect().top + localBottom - 650;
      if (scroller) scroller.scrollTop += desired; else window.scrollBy(0, desired);
    }, p6Local.bottom);
    await page.waitForTimeout(250);
    const frameTop = await page.locator('iframe.pages-frame').evaluate(el => el.getBoundingClientRect().top);
    await selectInPage(page, '#p6', 14, 24);
    await page.waitForTimeout(200);
    const selRect = await frame(page).locator('#p6').evaluate(() => {
      const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const selTopViewport = frameTop + selRect.top;
    const barBox = await page.locator('.note-bar').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    await page.screenshot({ path: join(shots, 'after-bar-390-bottom-light.png') });
    check(barBox.bottom <= selTopViewport + 2, `390 near-bottom bar flips above selection (bar.bottom=${Math.round(barBox.bottom)} <= sel.top=${Math.round(selTopViewport)})`);
    check(barBox.top >= 0 && barBox.bottom <= 700 && barBox.left >= 0 && barBox.right <= 391, `390 near-bottom bar stays inside viewport (top=${Math.round(barBox.top)}, bottom=${Math.round(barBox.bottom)})`);

    await page.locator('.note-bar').getByRole('button', { name: 'Ask', exact: true }).click();
    await page.locator('.note-popover textarea').waitFor({ timeout: 5000 });
    await page.locator('.note-popover textarea').fill('Why split into fixed blocks?');
    await page.locator('.note-popover .note-composer__send').click();
    const askCard = page.locator('[data-inline-ask]');
    await askCard.waitFor({ timeout: 8000 });
    const askNote = bench.service.pageNotes.list(page0.id, 'page').find(n => n.kind === 'ask');
    assert.ok(askNote, 'near-bottom ask created');
    await bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply',
      requestId: randomUUID(),
      noteId: askNote.id,
      text: 'Fixed blocks prevent memory fragmentation when requests have varying lengths.\n\nThat lets the GPU pack more sequences in parallel without reserving worst-case space.',
    });
    await page.waitForFunction(() => document.querySelector('[data-inline-ask]')?.textContent?.includes('memory fragmentation'), undefined, { timeout: 8000 });
    await page.waitForTimeout(250);
    const askBox = await askCard.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    await page.screenshot({ path: join(shots, 'after-ask-390-bottom-light.png') });
    check(askBox.bottom <= selTopViewport + 4, `390 near-bottom Ask card flips above selection (ask.bottom=${Math.round(askBox.bottom)} <= sel.top=${Math.round(selTopViewport)})`);
    check(askBox.top >= 0 && askBox.bottom <= 700 && askBox.left >= 0 && askBox.right <= 391, `390 near-bottom Ask card stays inside viewport (top=${Math.round(askBox.top)}, bottom=${Math.round(askBox.bottom)})`);
    await page.keyboard.press('Escape');
    await askCard.waitFor({ state: 'hidden', timeout: 5000 });
    check(page.url().includes(`/artifacts/${page0.id}`), '390 Escape closes Ask without leaving page');
    await context.close();
  }

  // 8. Selecting text inside a document's interactive figure shows the bar (and creates a figure-part comment)
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await page.goto(`${bench.base}/bibliotheque/synthetic-doc-fig-606`);
    const figFrame = page.frameLocator('iframe.nfigure__frame');
    await figFrame.locator('#fig-p').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await figFrame.locator('#fig-p').evaluate(node => {
      const r = document.createRange(), t = node.firstChild!;
      r.setStart(t, 0); r.setEnd(t, 16);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
      node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.locator('.note-bar').waitFor({ timeout: 8000 });
    assert.deepEqual(await barLabels(page),
      ['Highlight', 'Ask', 'Comment', 'Feedback']);
      assert.deepEqual(await page.locator('.note-bar kbd').allTextContents(), ['H', 'A', 'C', 'F']);
    await page.screenshot({ path: join(shots, 'after-figure-selection-1291-light.png') });
    check(true, 'interactive figure text selection shows 4-action bar');
    await page.locator('.note-bar').getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('.note-card--draft textarea').waitFor({ timeout: 5000 });
    const quoteText = await page.locator('.note-card--draft .note-card__quote').innerText();
    check(quoteText.includes('Attention head 0'), `interactive figure draft quotes selected text (${quoteText})`);
    await page.locator('.note-card--draft textarea').fill('Note on head 0 inside the figure.');
    await page.locator('.note-card--draft').getByRole('button', { name: 'Keep', exact: true }).click();
    await page.waitForTimeout(500);
    const figNotes = bench.service.pageNotes.list('synthetic-doc-fig-606', 'artifact');
    assert.equal(figNotes.length, 1);
    assert.equal(figNotes[0].anchor && 'figure' in figNotes[0].anchor ? figNotes[0].anchor.figure?.part?.text : null, 'Attention head 0');
    assert.equal(figNotes[0].anchor && 'figure' in figNotes[0].anchor ? figNotes[0].anchor.figure?.state : null, 'step-2');
    check((await bench.service.noteOutbox.snapshot()).count === 0, 'interactive figure Keep comment not counted in outbox');
    await context.close();
  }

  // 9. HTML page at 1291 x 1133 near-bottom selection: Feedback composer opens beside selection with reasons & Save inside viewport
  {
    bench.resetDisplay({ 'master-board.theme': 'light' });
    const context = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: 'light' });
    await context.addInitScript(() => {
      try {
        localStorage.setItem('master-board.locale', 'en');
        localStorage.setItem('master-board.theme', 'light');
        // Keep artifacts sidebar open so the reader container is <= 900 px and Feedback opens as a floating popover beside the passage.
        localStorage.removeItem('master-board:fold:artifacts');
      } catch { /* sandbox frame */ }
    });
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p10').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const p10Local = await frame(page).locator('#p10').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    await page.evaluate(localBottom => {
      const iframe = document.querySelector('iframe.pages-frame');
      if (!iframe) return;
      let scroller: HTMLElement | null = iframe.parentElement;
      while (scroller && (!/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) || scroller.scrollHeight <= scroller.clientHeight + 1)) scroller = scroller.parentElement;
      const desired = iframe.getBoundingClientRect().top + localBottom - 1085;
      if (scroller) scroller.scrollTop += desired; else window.scrollBy(0, desired);
    }, p10Local.bottom);
    await page.waitForTimeout(250);
    await selectInPage(page, '#p10', 0, 12);
    await page.locator('.note-bar').waitFor({ timeout: 5000 });
    await page.locator('.note-bar').getByRole('button', { name: 'Feedback', exact: true }).click();
    const popover = page.locator('.note-popover');
    await popover.waitFor({ timeout: 5000 });
    await page.waitForTimeout(200);
    const popBox = await popover.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    });
    const saveBox = await popover.locator('.note-composer__send').evaluate(el => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    await page.screenshot({ path: join(shots, 'after-edge-feedback-1291-light.png') });
    check(popBox.top >= 0 && popBox.bottom <= 1133, `1291 near-bottom Feedback popover stays inside viewport (top=${Math.round(popBox.top)}, bottom=${Math.round(popBox.bottom)})`);
    check(saveBox.top >= 0 && saveBox.bottom <= 1133, `1291 near-bottom Feedback Save button stays inside viewport (top=${Math.round(saveBox.top)}, bottom=${Math.round(saveBox.bottom)})`);
    await context.close();
  }

  // 10 & 11. Inbox right pane: (a) bar at scrollTop=0 does not cover selection & stays in scroll pane; (b) bottom Feedback does not collapse scroll pane to 0 px
  {
    const tallInboxHtml = pageHtml.replace('</body>', '<div style="height:900px"></div><p id="bottom">Final closing note for scroll tests.</p><div style="height:300px"></div></body>');
    const inboxPage = bench.service.pages.publish(
      { id: 'synthetic-inbox-606', title: 'Review cache settings', project: 'master-board', purpose: 'explain', origin: 'work', reason: 'course', html: tallInboxHtml },
      { provider: 'claude', sessionId: worker.nativeId, path: null },
    );
    const inboxCard = bench.service.attention.ask(
      { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_inbox_606', attribution: 'confirmed-transcript' },
      { requestId: randomUUID(), question: 'Review the synthetic cache page?', context: `[Read the cache page](/artifacts/${inboxPage.id})` },
    );
    const inboxUrl = `${bench.base}/inbox/${encodeURIComponent(inboxCard.id)}`;

    // 10a. 1291 px Inbox right pane bar at scrollTop=0 does not cover selection and stays below pane header
    {
      bench.resetDisplay({ 'master-board.theme': 'light' });
      const context = await browser.newContext({ viewport: { width: 1291, height: 1133 }, colorScheme: 'light' });
      await context.addInitScript(() => {
        try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {}
      });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(inboxUrl);
      await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(400);
      await selectInPage(page, '#p1', 2, 14);
      await page.locator('.note-bar').waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);
      const geom = await page.evaluate(() => {
        const head = document.querySelector('.inbox-page-pane__head')!.getBoundingClientRect();
        const scroll = document.querySelector('.inbox-page-pane__scroll')!.getBoundingClientRect();
        const iframe = document.querySelector('.inbox-page-pane iframe.pages-frame')!.getBoundingClientRect();
        const bar = document.querySelector('.note-bar')!.getBoundingClientRect();
        return { headBottom: head.bottom, scrollTop: scroll.top, scrollBottom: scroll.bottom, iframeTop: iframe.top, barTop: bar.top, barBottom: bar.bottom };
      });
      const selLocal = await frame(page).locator('#p1').evaluate(() => {
        const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
      const selTop = geom.iframeTop + selLocal.top;
      const selBottom = geom.iframeTop + selLocal.bottom;
      await page.screenshot({ path: join(shots, 'after-inbox-bar-1291-light.png') });
      check(geom.barTop >= geom.headBottom - 1, `Inbox 1291 bar stays below pane header (bar.top=${Math.round(geom.barTop)} >= head.bottom=${Math.round(geom.headBottom)})`);
      check(geom.barTop >= geom.scrollTop - 1 && geom.barBottom <= geom.scrollBottom + 1, `Inbox 1291 bar stays inside scroll pane (bar=${Math.round(geom.barTop)}..${Math.round(geom.barBottom)}, scroll=${Math.round(geom.scrollTop)}..${Math.round(geom.scrollBottom)})`);
      check(geom.barTop >= selBottom - 1 || geom.barBottom <= selTop + 1, `Inbox 1291 bar does not cover selected text (bar=${Math.round(geom.barTop)}..${Math.round(geom.barBottom)}, sel=${Math.round(selTop)}..${Math.round(selBottom)})`);
      await context.close();
    }

    // 10b. 390 px Inbox sheet bar at scrollTop=0 does not cover selection
    {
      bench.resetDisplay({ 'master-board.theme': 'light' });
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
      await context.addInitScript(() => {
        try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch {}
      });
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(inboxUrl);
      await page.getByRole('button', { name: 'See the page' }).click();
      await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
      await page.waitForTimeout(400);
      await selectInPage(page, '#p1', 2, 14);
      await page.locator('.note-bar').waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);
      const geom = await page.evaluate(() => {
        const head = document.querySelector('.inbox-page-pane__head')!.getBoundingClientRect();
        const scroll = document.querySelector('.inbox-page-pane__scroll')!.getBoundingClientRect();
        const iframe = document.querySelector('.inbox-page-pane iframe.pages-frame')!.getBoundingClientRect();
        const bar = document.querySelector('.note-bar')!.getBoundingClientRect();
        return { headBottom: head.bottom, scrollTop: scroll.top, scrollBottom: scroll.bottom, iframeTop: iframe.top, barTop: bar.top, barBottom: bar.bottom };
      });
      const selLocal = await frame(page).locator('#p1').evaluate(() => {
        const r = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
      const selTop = geom.iframeTop + selLocal.top;
      const selBottom = geom.iframeTop + selLocal.bottom;
      await page.screenshot({ path: join(shots, 'after-inbox-bar-390-light.png') });
      check(geom.barTop >= geom.headBottom - 1, `Inbox 390 bar stays below pane header (bar.top=${Math.round(geom.barTop)} >= head.bottom=${Math.round(geom.headBottom)})`);
      check(geom.barTop >= selBottom - 1 || geom.barBottom <= selTop + 1, `Inbox 390 bar does not cover selected text (bar=${Math.round(geom.barTop)}..${Math.round(geom.barBottom)}, sel=${Math.round(selTop)}..${Math.round(selBottom)})`);
      await context.close();
    }

    // 11. Save a Feedback anchored at the bottom (#p10) of inboxPage; verify linked reader height stays open (> 250 px, never 0 px) at 1291-light and 390-dark
    await bench.service.addPageNote(inboxPage.id, {
      requestId: randomUUID(),
      pageVersion: 1,
      kind: 'feedback',
      reasons: ['unclear'],
      text: 'Bottom paragraph needs a clearer example.',
      anchor: { selector: { exact: 'Final closing note', prefix: '', suffix: ' for scroll tests.', start: 0, end: 18 } },
      askAgent: false,
    });

    for (const [w, h, theme, shotName] of [
      [1291, 1133, 'light', 'after-inbox-bottom-feedback-1291-light.png'],
      [390, 844, 'dark', 'after-inbox-bottom-feedback-390-dark.png'],
    ] as const) {
      bench.resetDisplay({ 'master-board.theme': theme });
      const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
      await context.addInitScript(th => {
        try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', th); } catch {}
      }, theme);
      const page = await context.newPage();
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(inboxUrl);
      if (w < 1100) await page.getByRole('button', { name: 'See the page' }).click();
      await frame(page).locator('#p1').waitFor({ timeout: 15_000 });
      await page.locator('.inbox-page-pane__foot .notes-margin').waitFor({ timeout: 8000 });
      await page.waitForTimeout(400);
      const metrics = await page.evaluate(() => {
        const scroll = document.querySelector('.inbox-page-pane__scroll')!.getBoundingClientRect();
        const foot = document.querySelector('.inbox-page-pane__foot')!.getBoundingClientRect();
        const hit = document.elementFromPoint(scroll.left + 20, scroll.top + 40)?.tagName ?? null;
        return { scrollHeight: scroll.height, footHeight: foot.height, hit };
      });
      await page.screenshot({ path: join(shots, shotName) });
      check(metrics.scrollHeight >= 250, `Inbox ${w}-${theme} with bottom Feedback keeps linked reader open (scroll.height=${Math.round(metrics.scrollHeight)} px)`);
      check(metrics.hit === 'IFRAME', `Inbox ${w}-${theme} with bottom Feedback keeps iframe hit-testable (hit=${metrics.hit})`);
      await context.close();
    }
  }

  // A follow-up and a passage edit travel through the same agent routing as the original Ask.
  {
    const { context, page } = await openContext(browser, 1291, 'light');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.addInitScript({ content: `
      window.SpeechRecognition = class {
        start() {
          this.onresult?.({ results: [[{ transcript: 'What part is reused?' }]] });
          setTimeout(() => this.onend?.(), 0);
        }
        stop() { this.onend?.(); }
        abort() {}
      };
    ` });
    await page.goto(`${bench.base}/artifacts/${page0.id}`);
    await frame(page).locator('#p7').waitFor();
    await selectInPage(page, '#p7', 2, 10);
    await page.keyboard.press('Escape');
    await page.locator('.note-bar').waitFor({ state: 'hidden' });
    await selectInPage(page, '#p7', 13, 28);
    await page.keyboard.press('f');
    await page.locator('.note-card--draft .feedback-composer').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.note-card--draft .feedback-composer').waitFor({ state: 'hidden' });

    await selectInPage(page, '#p7', 2, 10);
    await page.keyboard.press('a');
    await page.locator('.note-popover').getByRole('button', { name: 'Start dictation' }).click();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.note-popover textarea')?.value === 'What part is reused?');
    check(true, 'dictation adds recognized text to the Ask draft');
    await page.locator('.note-popover .note-composer__send').click();
    const card = page.locator('[data-inline-ask]').filter({ hasText: 'What part is reused?' });
    await card.waitFor();
    const root = bench.service.pageNotes.list(page0.id).find(n => n.kind === 'ask' && n.text === 'What part is reused?')!;
    const respond = (text: string) => bench.service.agentPageNotes({ provider: 'claude', sessionId: worker.nativeId }, {
      action: 'reply', requestId: randomUUID(), noteId: root.id, text,
    });
    const markdown = '**Earlier keys.**\n\n- A cached value\n\n```js\nconst n = 1;\n```';
    await respond(markdown);
    await card.locator('pre').waitFor();
    check(await card.locator('strong').innerText() === 'Earlier keys.' && await card.locator('li').count() === 1, 'Ask renders Markdown emphasis, a list and code');
    await card.getByRole('button', { name: 'Copy answer' }).click();
    await card.getByRole('button', { name: 'Copied', exact: true }).waitFor();
    check(await page.evaluate(() => navigator.clipboard.readText()) === markdown, 'Copy answer copies the source Markdown');
    const followUp = card.getByRole('textbox', { name: 'Ask a follow-up…' });
    await followUp.fill('What about the values?');
    await followUp.press('Enter');
    await card.getByText('What about the values?').waitFor();
    const prompt = delivered.at(-1)?.text ?? '';
    check(['What part is reused?', 'Earlier keys.', 'What about the values?', root.id].every(text => prompt.includes(text)), 'follow-up delivery keeps the original question and answer');
    await respond('**Values are cached too.**');
    await card.getByText('Values are cached too.').waitFor();
    await page.screenshot({ path: join(shots, 'page-ask-follow-up-1291-light.png') });
    await card.getByRole('button', { name: 'Send to edit passage' }).click();
    const thread = page.locator('.thread-panel');
    await thread.waitFor();
    const edit = bench.service.pageNotes.list(page0.id).find(n => n.change?.state === 'requested' && n.text.includes('What about the values?'));
    check(edit?.askAgent && edit.anchor?.selector?.exact === root.anchor?.selector?.exact && delivered.at(-1)?.text.includes('Values are cached too.'), 'passage edit creates a routed change request at the original anchor');
    await thread.locator('textarea').press('Escape');
    await thread.waitFor({ state: 'hidden' });
    check(await card.isVisible(), 'Escape closes the side thread from its reply input and leaves the Ask open');
    await card.getByRole('button', { name: 'Save as comment' }).click();
    await card.waitFor({ state: 'hidden' });
    await thread.waitFor();
    check(bench.service.pageNotes.get(root.id).kind === 'comment' && await thread.getByText('Values are cached too.').isVisible(), 'Save as comment keeps the exchange as a Markdown thread');
    await context.close();
  }

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  console.error(`ALL PASS (${checks} checks). Shots in ${shots}`);
} finally {
  await browser?.close();
  await content.close();
  await bench.stop();
}
