import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

// Existing card-envelope smoke test for #222 (design direction documentation).
// This does not qualify the comparison renderer, Ask, or Continue from #221 (Inbox renderer).
// Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/design-direction-authoring.ts --no-write --shots /tmp/design-direction-shots
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Use scripts/chat-bench/run.ts with its isolated HOME and disabled jobs.');
}
const at = process.argv.indexOf('--shots');
const shots = resolve(at < 0 ? join(home, 'design-direction-shots') : process.argv[at + 1]);
mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await bench.start(process.env.CHAT_BENCH_DIST!);
  const author = bench.chat('format-author', 'Synthetic format author', 2);
  await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
  assert.notEqual(new URL(bench.base).port, '47831');
  const messages: { target: string; text: string }[] = [];
  // Capture delivery locally; never contact a native provider or real session.
  Object.assign((bench.service.questionAnswers as any).deps, {
    managed: () => false,
    send: async (target: string, text: string) => {
      messages.push({ target, text });
      return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
    },
  });
  const sample = (wrapped: boolean) => `<style>body{font:17px/1.5 system-ui;color:var(--fg);background:var(--bg)}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:17px}</style>
    <p>GET /sample/items</p><pre>${wrapped ? '{"items":["sample"]}' : '["sample"]'}</pre>
    <p>Trade-off: ${wrapped ? 'Named items; a longer response.' : 'A short response; no named field.'}</p>
    <p>Risk: clients must read the chosen shape. Undo: restore the previous response.</p>
    <p>Bench: Not measured. This is a synthetic format sample, not a performance run.</p>`;
  const reason = 'A named field leaves room for another response field.';
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
    args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  for (const theme of ['dark', 'light'] as const) for (const width of [1440, 390]) {
    bench.resetDisplay({ 'master-board.theme': theme, 'master-board:shape': 'square' });
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const card = bench.service.attention.ask({ sessionId: author.id, parent: author.nativeId,
        toolUseId: `toolu_format_${theme}_${width}`, attribution: 'confirmed-transcript' }, {
        requestId: randomUUID(), document: {
          schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Choose the synthetic response format',
          ask: 'Which response shape should this sample use?', comesFrom: 'Compare one request in two response formats.',
          standsNow: 'The example uses synthetic data and has no timing measurements.',
          onlyYou: 'Choose the response shape you prefer.', accepts: { text: true }, learning: 'high',
          options: [{ id: 'array', label: 'Direct array' }, { id: 'named', label: 'Named items', recommended: { reason } }],
          preview: { today: { html: sample(false) }, options: { array: { html: sample(false) }, named: { html: sample(true) } } },
        },
      });
      await page.goto(`${bench.base}/inbox/${encodeURIComponent(card.id)}`);
      await page.locator('.cdeck').waitFor();
      await page.waitForFunction(() => !document.querySelector('.qform[aria-busy="true"]'));
      assert.equal(await page.getByText(reason, { exact: false }).count(), 0, 'opinion stays sealed');
      for (const label of ['Direct array', 'Named items']) {
        await page.locator('.qopts__item').filter({ hasText: label }).click();
        const expected = label === 'Named items' ? '{"items":["sample"]}' : '["sample"]';
        await page.waitForFunction(expected => document.querySelector<HTMLIFrameElement>('iframe.is-current')
          ?.contentDocument?.querySelector('pre')?.textContent === expected, expected);
        assert.equal(bench.service.attention.get(card.id).answer, null, 'choosing does not send');
        assert.equal(await page.getByText(reason, { exact: false }).count(), 0, 'selection does not reveal opinion');
        await page.screenshot({ path: join(shots, `${theme}-${width}-${label.replaceAll(' ', '-')}.png`), fullPage: true });
      }
      await page.locator('.qopts__reveal').click();
      await page.getByText(reason, { exact: false }).waitFor();
      const sent = page.waitForResponse(response => response.url().endsWith(`/api/requests/${encodeURIComponent(card.id)}/answer`)
        && response.request().method() === 'POST');
      await page.locator('.qform__send').click();
      assert.equal((await sent).ok(), true, 'Send saves the answer');
      assert.equal(bench.service.attention.get(card.id).answer?.choice, 'named');
      assert.deepEqual(errors, []);
      console.error(`pass: existing authoring envelope, ${theme}, ${width}px`);
    } finally { await context.close(); }
  }
} finally { await browser?.close(); await bench.stop(); }
