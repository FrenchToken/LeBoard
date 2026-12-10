import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { startArtifactContent } from '../../server/artifact-content';
import { deckPageHtml, deckParts } from './question-deck-fixture';

/*
 * #272: answering Inbox cards must throw no client error. The owner's flow on 15 Nov, on synthetic data:
 * a multi-part decision card linked to a live page (options with `preview.choice`, `masterBoard.apply` in the
 * page frame), every option clicked, a note typed, Send; a text-only parts card; Send all; a Learn-shaped
 * practice card. Every error the page can raise is recorded: `pageerror`, console errors, window `error`
 * events (also those without an Error object, such as a ResizeObserver loop), unhandled rejections, and the
 * reports the Board's own reporter POSTs to /api/client-errors.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-answer-errors.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-answer-worker', 'Synthetic answer worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sent: string[] = [];
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (_target: string, text: string) => {
  sent.push(text); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
} });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_inbox_answer', attribution: 'confirmed-transcript' as const };
let pages = 0;
const publish = () => bench.service.pages.publish({ id: `synthetic-inbox-answer-${++pages}`, title: 'Synthetic live page', project: 'master-board', purpose: 'decide', origin: 'work',
  html: deckPageHtml() } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const ask = (document: Record<string, unknown>) => bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', accepts: { text: true }, ...document } as never });

function liveCard() {
  const page = publish();
  return ask({ format: 'choose', purpose: 'decision', title: 'Synthetic live decision', ask: 'Choose one option per part, then send once.',
    comesFrom: 'A synthetic redesign.', standsNow: 'The page previews each option live.', parts: deckParts.slice(0, 4),
    context: [{ type: 'text', md: `[Open the page](http://127.0.0.1:47831/artifacts/${page.id})` }] });
}
const textCard = () => ask({ format: 'open', purpose: 'practice', title: 'Synthetic learning check', ask: 'Answer each part in your own words.',
  comesFrom: 'A synthetic course.', standsNow: 'Two short written answers.', activityContext: 'study',
  parts: [{ id: 'first', title: 'First', ask: 'What does a queue hold?' }, { id: 'second', title: 'Second', ask: 'Why does a worker poll it?' }] });
const learnCard = () => ask({ format: 'open', purpose: 'practice', title: 'Synthetic Learn question', ask: 'Explain one retry rule in two lines.',
  activityContext: 'study', learning: 'high', comesFrom: 'A synthetic Learn session.', standsNow: 'One written answer.' });

/** Collect every error the Board page can raise, before any Board script runs. */
async function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.name}: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const seen: string[] = ((window as any).__mbErrors = []);
    window.addEventListener('error', event => {
      if (!(event instanceof ErrorEvent)) return; // A resource load failure: the console and HTTP checks see it.
      seen.push(`error event: ${event.message} (error object: ${event.error instanceof Error ? event.error.name : String(event.error)}) at ${event.filename}:${event.lineno}`);
    }, true);
    {
      // Name the observers that ran just before a ResizeObserver loop error: its event carries no stack.
      const Native = window.ResizeObserver; const log: string[] = ((window as any).__roLog = []);
      (window as any).ResizeObserver = class extends Native { constructor(cb: ResizeObserverCallback) {
        const site = (new Error().stack ?? '').split('\n').slice(2, 4).join(' <- ');
        super((entries, obs) => { log.push(`${performance.now().toFixed(0)} ${site} :: ${entries.map(e => (e.target as HTMLElement).className || e.target.nodeName).join(',')}`); if (log.length > 400) log.splice(0, 200); cb(entries, obs); });
      } };
      window.addEventListener('error', event => { if (String(event.message).includes('ResizeObserver')) seen.push('RO TRACE\n' + log.slice(-12).join('\n')); }, true);
    }
    window.addEventListener('unhandledrejection', event => seen.push(`unhandledrejection: ${String(event.reason)}`));
  });
  return async () => [...errors, ...await page.evaluate(() => (window as any).__mbErrors as string[]).catch(() => [] as string[])];
}

async function open(page: Page, id: string) {
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(id)}`);
  await page.locator('.qdeck__card[data-state="active"] .qpart, .qform').first().waitFor({ timeout: 15_000 });
}
const answered = (page: Page, id: string) => page.waitForFunction(id => fetch(`/api/requests/${encodeURIComponent(id)}`).then(r => r.json()).then(r => !!r.answer), id, { timeout: 15_000 });
/** Let resize observers, frame messages and late fetches settle. */
const settle = (page: Page) => page.evaluate(() => new Promise<void>(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done())), 600)));

/** Visit each part in order, in both shells: the deck before #269 (`.qdeck__part` list or picker) and the one-part pane after it (Next). */
async function walk<T extends { id: string }>(page: Page, width: number, parts: T[], act: (shown: Locator, part: T, index: number) => Promise<void>) {
  await page.waitForFunction(() => !document.querySelector('.qpart[disabled]'));
  const deck = await page.locator('.qdeck__card').count() > 0;
  for (const [index, part] of parts.entries()) {
    if (deck) {
      if (width < 800) await page.locator('.qdeck__picker').click();
      await page.locator('.qdeck__part').nth(index).click();
    }
    const shown = page.locator(deck ? `.qdeck__card[data-state="active"] .qpart[data-part="${part.id}"]` : `.qpart[data-part="${part.id}"]`);
    if (!deck) await reach(page, shown, index);
    await shown.waitFor();
    await act(shown, part, index);
  }
}

/** One-part shell: a choice may move on to the next part (before #269); its stepper dot brings this part back. */
async function reach(page: Page, shown: Locator, index: number) {
  if (!await shown.isVisible()) await page.locator('.inbox-stepper > div > button').nth(index).click();
  await shown.waitFor();
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const width of [1440, 1024, 390]) {
    const ctx = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 900 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* Sandboxed frame. */ } });
    const page = await ctx.newPage();
    const errors = await watch(page);

    // 1. The live decision card: every option of every part, a note on each, then Send.
    const live = liveCard();
    await open(page, live.id);
    await walk(page, width, deckParts.slice(0, 4), async (shown, part, index) => {
      for (const option of part.options!) {
        await reach(page, shown, index); // The shell before #269 moves to the next part on a choice: come back to this one.
        await shown.getByRole('button', { name: option.label, exact: true }).click();
        await page.waitForTimeout(120);
      }
      await reach(page, shown, index);
      const show = shown.locator('.qpart__show');
      if (await show.count() && await show.isVisible()) await show.click();
      await shown.locator('.qform__text').first().fill(`Synthetic note for ${part.id}.`);
    });
    await settle(page);
    await page.locator('.qform__send:visible').first().click();
    await answered(page, live.id);
    await settle(page);

    // 2. A text-only parts card, written and sent with Send all from the Inbox list.
    const text = textCard();
    await open(page, text.id);
    await walk(page, width, [{ id: 'first' }, { id: 'second' }], async shown => { await shown.locator('.qform__text').first().fill('A synthetic written answer.'); });
    await settle(page);
    const all = page.locator('.inbox-send-all button.btn--primary');
    if (await all.count() && await all.isEnabled()) { await all.click(); console.error(`  ${width}: sent with Send all`); }
    else await page.locator('.qform__send:visible').first().click();
    await answered(page, text.id);
    await settle(page);

    // 3. The Learn-shaped practice card.
    const learn = learnCard();
    await open(page, learn.id);
    await page.locator('.qform__text').first().fill('Retry only an idempotent call, with a bounded backoff.');
    await page.locator('.qform__send:visible').first().click();
    await answered(page, learn.id);
    await settle(page);

    const found = await errors();
    const reports = bench.service.clientErrors.list();
    assert.deepEqual({ found, reports }, { found: [], reports: [] }, `client errors at ${width} px`);
    await ctx.close();
    console.error(`pass: answer flow at ${width} px, zero client errors.`);
  }
  console.error('pass: inbox answer errors.');
} finally { await browser?.close(); await content.close(); await bench.stop(); }
