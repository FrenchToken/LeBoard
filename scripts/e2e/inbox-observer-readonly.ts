import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

/*
 * #209 follow-up: observer mode (?observer=1) is read-only in the Inbox deck. Clicking an option, the note, Skip,
 * Send or Dismiss sends no request; the bar says "Read-only". Synthetic data in the launcher's temporary HOME.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-observer-readonly.ts --no-write
 */
const benchHome = process.env.CHAT_BENCH_HOME;
if (!benchHome || process.env.HOME !== benchHome || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run under scripts/chat-bench/run.ts.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('observer-worker', 'Synthetic settings worker', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'toolu_observer', attribution: 'confirmed-transcript' as const };
const parts = [1, 2].map(i => ({ id: `q${i}`, ask: `Keep synthetic limit ${i}?`,
  options: [{ id: "keep", label: "Keep it" }, { id: "remove", label: "Remove it" }] }));
const q = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Two synthetic settings', ask: 'Choose both settings.',
  comesFrom: 'Review two settings.', standsNow: 'Two questions share one card.', accepts: { text: true }, parts,
} } as never);
// Sol review of PR 214: a simple card (no parts) is read-only too.
const simple = bench.service.attention.ask({ ...caller, toolUseId: 'toolu_observer_simple' }, { requestId: randomUUID(), document: {
  schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'One synthetic setting', ask: 'Keep the synthetic limit?',
  comesFrom: 'Review one setting.', standsNow: 'One question.', accepts: { text: true },
  options: [{ id: 'keep', label: 'Keep it' }, { id: 'remove', label: 'Remove it' }],
} } as never);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
let checks = 0;
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); } catch { /* sandboxed */ } });
    const page = await context.newPage();
    const writes: string[] = [];
    page.on('request', request => { if (request.method() !== 'GET' && request.url().includes('/api/requests/')) writes.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}?observer=1`);
    await page.locator('.qpart').first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const option = page.locator('.qpart .qopts__item').first();
    assert.equal(await option.isDisabled(), true, 'options are disabled');
    await option.click({ force: true });
    await page.waitForTimeout(600);
    assert.deepEqual(writes, [], 'no write request in observer mode');
    assert.equal(await page.locator('.qform__send').isDisabled(), true, 'Send is disabled');
    assert.equal(await page.locator('.qform__readonly', { hasText: 'Read-only' }).count(), 1, 'the bar says Read-only');
    assert.equal(await page.getByText('could not be saved').count(), 0, 'no save error');
    checks += 5;
    // The simple card: options and note disabled, no session-storage draft, no write request.
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(simple.id)}?observer=1`);
    await page.locator('.qopts__item').first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(400);
    const storage = () => page.evaluate(() => JSON.stringify(Object.entries(sessionStorage).sort()));
    const before = await storage();
    assert.equal(await page.locator('.qopts input[type=radio]').first().isDisabled(), true, 'simple-card options are disabled');
    await page.locator('.qopts__item').first().click({ force: true });
    await page.keyboard.press('1');
    const note = page.locator('textarea.qform__text');
    if (await note.count()) assert.equal(await note.first().getAttribute('readonly') !== null, true, 'note is read-only');
    await page.keyboard.press('Meta+Enter');
    await page.waitForTimeout(600);
    assert.equal(await storage(), before, 'session storage unchanged');
    assert.deepEqual(writes, [], 'no write request for the simple card');
    assert.equal(await page.locator('.qform__send').first().isDisabled(), true, 'simple-card Send is disabled');
    assert.equal(await page.locator('.qform__readonly', { hasText: 'Read-only' }).count() >= 1, true);
    checks += 6;
    await context.close();
  }
  console.log(`PASS inbox-observer-readonly: ${checks} checks`);
} finally {
  await browser.close();
  await bench.stop();
}
