import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

// Run only through chat-bench/run.ts: temporary HOME, isolated data, and no real jobs.
if (!process.env.CHAT_BENCH_HOME || process.env.HOME !== process.env.CHAT_BENCH_HOME || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the guarded chat-bench launcher.');
const before = process.argv.includes('--capture-before');
const out = resolve('.local/e2e/inbox-matrix-ticket-groups', before ? 'before' : 'after');
mkdirSync(out, { recursive: true });
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const author = bench.chat('ticket-group-builder', 'Sample builder', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: author.id, parent: author.nativeId, toolUseId: 'sample-group-call', attribution: 'confirmed-transcript' as const };
const ticket = (name: string, important: boolean) => bench.service.attention.askSystemInTransaction({
  requestId: randomUUID(), owner: 'board:work-reconciler', ref: randomUUID(),
  system: { kind: 'work-inactivity', assignmentId: randomUUID(), sessionId: author.id }, observedAt: new Date().toISOString(),
  document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Close or keep this sample ticket?',
    importance: important ? 'important' : 'not-important', learning: important ? 'low' : 'high',
    ask: `Should we close “${name}”, or keep it open?`, context: [{ type: 'text', md: 'The sample assignment is still open.' }],
    options: [{ id: 'close', label: 'Close the ticket' }, { id: 'keep', label: 'Keep it open' }], accepts: { text: true },
  },
});
const important = [ticket('Sample ticket A', true), ticket('Sample ticket B', true)];
const other = [ticket('Sample ticket C', false), ticket('Sample ticket D', false)];
const practice = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'open', purpose: 'practice', importance: 'important', learning: 'low',
  title: 'Sample practice remains visible', ask: 'Describe the sample state.', accepts: { text: true },
} });
const native = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'open', purpose: 'decision', importance: 'important', learning: 'low',
  title: 'Sample native permission remains visible', ask: 'Review the sample permission in its native app.', accepts: { text: true },
} });
bench.store.db.prepare("UPDATE input_requests SET payload=json_set(payload,'$.kind','permission','$.routes',json(?)) WHERE id=?")
  .run(JSON.stringify([{ kind: 'native-only', target: author.id, available: true, reason: 'Use the sample native app.' }]), native.id);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
let checks = 0;
const same = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
try {
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 390]) {
    bench.service.displayPreferences.write({ values: { 'master-board.theme': theme, 'master-board:inbox-view': 'list' }, initialize: false });
    const context = await browser.newContext({ viewport: { width, height: 1100 }, colorScheme: theme });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${bench.base}/inbox`);
    await page.locator('.qrows').first().waitFor();
    if (!before) {
      same(await page.locator('.cgroupcards[data-group="tickets"]').count(), 2);
      same(await page.locator('[data-matrix-group]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-matrix-group'))), ['important-low', 'not-important-high']);
      for (const [matrix, names] of [['important-low', ['Sample ticket A', 'Sample ticket B']], ['not-important-high', ['Sample ticket C', 'Sample ticket D']]] as const) {
        const group = page.locator(`[data-matrix-group="${matrix}"] .cgroupcards[data-group="tickets"]`);
        await group.locator('summary').click();
        same(await group.locator('.cgroupcards__name').allTextContents(), [...names]);
        same(await group.getByRole('button', { name: 'Close all 2', exact: true }).isVisible(), true);
        await group.getByRole('button', { name: 'Close all 2', exact: true }).click();
        same(await group.getByRole('button', { name: 'Yes, close 2', exact: true }).isVisible(), true);
      }
      same(await page.locator(`[data-request="${practice.id}"]`).isVisible(), true);
      same(await page.locator(`[data-request="${native.id}"]`).isVisible(), true);
      same(await page.locator('.qrows > li').count(), 4);
    }
    console.error(`${width} ${theme}: ${await page.locator('.cgroupcards[data-group="tickets"]').count()} ticket groups`);
    await page.screenshot({ path: join(out, `inbox-${width}-${theme}.png`), fullPage: true });
    if (!before && width === 390 && theme === 'dark') {
      const group = page.locator('[data-matrix-group="important-low"] .cgroupcards[data-group="tickets"]');
      const replies = important.map(card => page.waitForResponse(response => response.url().includes(encodeURIComponent(card.id)) && response.url().endsWith('/answer')));
      await group.getByRole('button', { name: 'Yes, close 2', exact: true }).click();
      for (const response of await Promise.all(replies)) same(response.status(), 200);
      same(important.map(card => bench.service.attention.get(card.id).answer?.choice), ['close', 'close']);
      same(other.map(card => bench.service.attention.get(card.id).answer), [null, null]);
      await page.reload();
      await page.locator('.qrows').first().waitFor();
      same(await page.locator('[data-matrix-group="important-low"] .cgroupcards').count(), 0);
      same(await page.locator('[data-matrix-group="not-important-high"] .cgroupcards__item').count(), 2);
      same(await page.locator(`[data-request="${practice.id}"]`).isVisible(), true);
      same(await page.locator(`[data-request="${native.id}"]`).isVisible(), true);
    }
    await context.close();
  }
  same(errors, []);
} finally { await browser.close(); await bench.stop(); }
writeFileSync(join(out, 'result.json'), JSON.stringify({ checks, before, result: 'pass', synthetic: true }, null, 2));
console.error(`Inbox matrix ticket groups: ${checks} checks passed.`);
