import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type BrowserContext, type Frame, type Page } from 'playwright-core';
import type { QuestionPart } from '../../shared/attention';
import { startArtifactContent } from '../../server/artifact-content';

// Run only in the guarded bench. The private mock-up stays outside the repository and its fixtures.
// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/card-beside.ts --no-write --mockup /absolute/mockup-v2-live.html
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const file = arg('--mockup') ?? resolve('../workboard/mockup-v2-live.html');
if (!existsSync(file)) throw Error('Pass --mockup with the private live mock-up copy.');
const shots = arg('--shots');
if (shots) mkdirSync(shots, { recursive: true });
const parts: QuestionPart[] = [
  { id: 'go', ask: 'Use this synthetic layout?', options: [{ id: 'go', label: 'Use it' }, { id: 'change', label: 'Change it' }] },
  ...([
    ['chip', 'How should chips look?', ['filled', 'outline', 'dot']],
    ['paper', 'Which paper should appear?', ['tinted', 'plain', 'mine']],
    ['late', 'Where should late items appear?', ['top', 'now', 'line']],
  ] as const).map(([id, ask, options]) => ({ id, ask, step: id, options: options.map(option => ({ id: option, label: option,
    preview: { choice: `${id}=${option}` } })) })),
];
/** Jump to a deck part through its one part list (#209): the column when wide, the "n/m · title" button on a phone. */
async function jump(page: import('playwright-core').Page, index: number) {
  if (await page.locator('.qdeck__picker').isVisible()) await page.locator('.qdeck__picker').click();
  await page.locator('.qdeck__part').nth(index).click();
}

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('card-beside-worker', 'Synthetic page worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const content = await startArtifactContent(bench.service.artifacts, bench.service.pages);
const sent: string[] = [];
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async (_target: string, text: string) => {
  sent.push(text); return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
} });
const published = bench.service.pages.publish({ id: 'synthetic-card-beside', title: 'Synthetic live parts', project: 'master-board', purpose: 'decide', origin: 'work',
  html: readFileSync(file, 'utf8') } as never, { provider: 'claude', sessionId: worker.nativeId, path: null });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_card_beside', attribution: 'confirmed-transcript' as const };
const screenshot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };

/** Several parts are a deck (#153): the active card and the top of its step are on the screen together, above a bottom sheet if any. */
async function inView(page: Page, frame: Frame, id: string) {
  const top = await frame.evaluate(id => {
    const element = document.querySelector<HTMLElement>(`[data-mb-step="${id}"]`)!;
    return element.getBoundingClientRect().top + scrollY;
  }, id);
  await page.waitForFunction(({ id, top }) => {
    const card = document.querySelector<HTMLElement>(`.qdeck__card[data-state="active"][data-part-slot="${id}"]`)?.getBoundingClientRect();
    const frame = document.querySelector('iframe.pages-frame')!.getBoundingClientRect();
    const side = document.querySelector('.reader-side-slot__side')!;
    const limit = innerWidth < 1200 ? side.getBoundingClientRect().top : innerHeight;
    const step = frame.top + top;
    return !!card && card.top >= 0 && card.bottom <= innerHeight && step >= 0 && step <= limit;
  }, { id, top }, { timeout: 10_000 });
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    const context: BrowserContext = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* Sandboxed frame. */ } });
    const page: Page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    const request = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
      schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic live choices', ask: 'Compare the page, then send once.',
      comesFrom: 'Compare three screen settings.', standsNow: 'The page is a local preview.', accepts: { text: true }, parts,
      context: [{ type: 'text', md: `[Open the page](http://127.0.0.1:47831/artifacts/${published.id})` }],
    } });
    const before = sent.length;
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(request.id)}`);
    await page.locator('.qdeck__card[data-state="active"] .qpart').waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => !document.querySelector('.qpart[disabled]'));
    await page.frameLocator('.pages-frame').locator('html').waitFor();
    const frame: Frame = page.frames().find(frame => frame.url().includes(`/pages/${published.id}/`))!;
    assert.ok(frame);
    await frame.waitForFunction(() => !!(window as any).masterBoard?.apply);
    const geometry = await page.evaluate(() => {
      const page = document.querySelector('.reader-side-slot__page')!.getBoundingClientRect();
      const side = document.querySelector('.reader-side-slot__side')!.getBoundingClientRect();
      return { page: { top: page.top, bottom: page.bottom, right: page.right }, side: { top: side.top, left: side.left, width: side.width } };
    });
    assert.equal(await page.locator('.qpart').count(), 4);
    assert.ok(await page.locator('.reader-side-slot__side').getAttribute('aria-label'));
    assert.equal(await page.locator('.qform__send').count(), 1);
    if (width >= 1200) {
      assert.ok(geometry.side.left >= geometry.page.right - 1);
      assert.ok(Math.abs(geometry.side.width - 420) <= 1);
      const handle = page.locator('[data-resize-column="reader"]');
      await handle.focus(); await handle.press('ArrowLeft');
      await page.waitForFunction(() => localStorage.getItem('master-board:width:reader') === '436');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('[data-resize-column="reader"]')?.getAttribute('aria-valuenow') === '436');
      // Reset to the default before checking the page geometry at each step.
      await page.locator('[data-resize-column="reader"]').dblclick();
    } else {
      // Under 1200 px the deck is a sheet on the bottom edge; activation replaces "Show on the page".
      assert.equal(await page.locator('.reader-side-slot__side').evaluate(side => getComputedStyle(side).position), 'sticky');
      assert.ok(Math.abs(await page.locator('.reader-side-slot__side').evaluate(side => side.getBoundingClientRect().bottom) - 1000) <= 1);
      assert.equal(await page.locator('.qpart__show:visible').count(), 0);
    }
    // A reload replaces the frame. Use its current instance from here.
    const currentFrame = page.frames().find(frame => frame.url().includes(`/pages/${published.id}/`))!;
    await currentFrame.waitForFunction(() => !!(window as any).masterBoard?.apply);
    await page.waitForFunction(() => !document.querySelector('.qpart[disabled]'));
    for (const part of parts.filter(part => part.id !== 'go')) {
      await jump(page, parts.indexOf(part));
      await inView(page, currentFrame, part.id);
      for (const option of part.options!) {
        await page.locator(`.qdeck__card[data-state="active"] [data-part="${part.id}"]`).getByRole('button', { name: option.label, exact: true }).click();
        await currentFrame.waitForFunction(choice => document.documentElement.dataset.mbState === choice, `${part.id}=${option.id}`);
        assert.equal(bench.service.attention.get(request.id).answer, null);
        assert.equal(sent.length, before);
        await inView(page, currentFrame, part.id);
        await screenshot(page, `card-beside-${theme}-${width}-${part.id}-${option.id}`);
      }
    }
    await page.getByText('Draft saved', { exact: true }).waitFor();
    assert.equal(bench.service.attention.draft(request.id).parts.chip.choice, 'dot');
    await jump(page, 0);
    await page.locator('.qdeck__card[data-state="active"] [data-part="go"]').getByRole('button', { name: 'Use it', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.qform__send')?.textContent?.trim() === 'Send 4 drafts');
    await page.getByText('Draft saved', { exact: true }).waitFor();
    await page.locator('.qform__send').click();
    await page.waitForFunction(id => fetch(`/api/requests/${encodeURIComponent(id)}`).then(r => r.json()).then(r => !!r.answer), request.id);
    await bench.service.questionAnswers.deliver(request.id);
    assert.equal(sent.length, before + 1);
    assert.equal(bench.service.attention.get(request.id).answer?.parts?.length, 4);
    assert.deepEqual(errors, []);
    await context.close();
    console.error(`pass: live choices, steps in view, one Send (${theme}, ${width}px).`);
  }
} finally { await browser?.close(); await content.close(); await bench.stop(); }
