import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { InputRequest } from '../../shared/attention';

/*
 * Counts and their destinations on a throwaway Board. No real job, credential, home or process is used.
 * Run: node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/honest-alarms.ts --no-write
 * Covers zero owed with five Practice items, grouped decisions, native-only prompts, both delivery causes and reloads.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') {
  throw Error('Run under scripts/chat-bench/run.ts with its temporary HOME and jobs disabled.');
}
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('counts-worker', 'Synthetic counts worker', 6);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = () => ({ sessionId: worker.id, parent: worker.nativeId, toolUseId: randomUUID(), attribution: 'confirmed-transcript' as const });
function ask(title: string, purpose: 'practice' | 'decision') {
  return bench.service.attention.ask(caller(), { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose, title, ask: title, accepts: { text: true },
  } });
}
const practice = Array.from({ length: 5 }, (_, index) => ask(`Explain synthetic sample ${index + 1}.`, 'practice'));
const permission: InputRequest = { ...practice[0], id: `native:${randomUUID()}`, kind: 'permission', origin: 'native',
  document: null, text: 'Allow the synthetic file read in the native app.',
  routes: [{ kind: 'native-only', available: true, target: worker.id, reason: 'Answer this permission in its native app.' }] };
bench.service.attention.import(permission);
const lost = ['UNCONFIRMED_CALLER', 'VERIFICATION_EXPIRED'] as const;
for (const [index, cause] of lost.entries()) {
  bench.service.inputDelivery.refused({ provider: 'claude', parentSessionId: worker.nativeId, toolUseId: `lost-${index}` },
    `input:${randomUUID()}`, cause, `Synthetic undelivered question ${index + 1}`);
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  bench.service.displayPreferences.write({ values: { 'master-board:inbox-view': 'list' } });
  await page.addInitScript(() => { if (window !== window.top) return; localStorage.setItem('master-board.locale', 'en'); });
  await page.goto(`${bench.base}/inbox?group=practice`);
  await page.locator('.qrow[data-request]').first().waitFor();
  const inboxNav = page.locator('.sidebar a.nav__item[href="/inbox"]');
  assert.equal(await inboxNav.locator('.nav__badge, .nav__count').count(), 0, 'Practice never adds an urgent badge');
  assert.equal(await page.locator('.qrow[data-request]').count(), 5);
  await page.reload();
  await page.locator('.qrow[data-request]').first().waitFor();
  assert.equal(await page.locator('.qrow[data-request]').count(), 5, 'the Practice filter survives reload');

  // The Today v2 alarm shelf and the expandable Practice section were removed. Check their destinations directly.
  await page.goto(`${bench.base}/inbox?tab=undelivered`);
  await page.locator('[data-delivery-incident]').first().waitFor();
  assert.equal(await page.locator('[data-delivery-incident]').count(), 2);
  assert.equal(await page.getByText('The Board could not confirm which agent sent this question.', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('The Board could not verify this question before the check timed out.', { exact: true }).isVisible(), true);
  assert.equal(await page.locator('[data-delivery-incident] button, [data-delivery-incident] a').count(), 0);
  assert.doesNotMatch(await page.locator('.inbox-workspace').innerText(), /UNCONFIRMED_CALLER|VERIFICATION_EXPIRED/);
  await page.reload();
  await page.locator('[data-delivery-incident]').first().waitFor();
  assert.equal(await page.locator('[data-delivery-incident]').count(), 2, 'delivery incidents survive reload');

  await page.goto(`${bench.base}/inbox?group=requests&where=native`);
  await page.locator('.qrow[data-request]').waitFor();
  assert.equal(await page.locator('.qrow[data-request]').count(), 1);
  assert.equal(await page.locator('.qrow[data-request]').getAttribute('data-request'), permission.id);
  assert.equal(await page.locator('.qrow[data-request]').isVisible(), true);

  // Two routine cards share one decision row. Practice and the native permission remain separate.
  ask('Choose a synthetic retry delay.', 'decision');
  for (let index = 0; index < 2; index++) bench.service.attention.askSystemInTransaction({
    requestId: randomUUID(), owner: 'board:workflow-repair', ref: `synthetic-${index}`,
    system: { kind: 'workflow-repair', incidentId: `synthetic-${index}` }, observedAt: new Date().toISOString(),
    document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: `Synthetic routine ${index + 1}`,
      ask: 'Check this synthetic routine.', options: [{ id: 'retry', label: 'Check again' }, { id: 'ignore', label: 'Ignore' }], accepts: { text: true } },
  });
  await page.goto(`${bench.base}/inbox?group=requests&where=here`);
  await inboxNav.locator('.nav__badge').waitFor();
  assert.equal(await inboxNav.locator('.nav__badge').innerText(), '2');
  // The old tab counter was removed. The navigation badge still counts the two current decision rows.
  assert.equal(await page.locator('.qrows > li').count(), 2, 'badge equals the visible decision rows');
  await page.goto(`${bench.base}/inbox?group=practice`);
  await page.locator('.qrow[data-request]').first().waitFor();
  assert.equal(await page.locator('.qrow[data-request]').count(), 5, 'decisions do not change Practice');
  assert.deepEqual(errors, []);
  console.error('pass: Inbox badges match decisions; filtered Inbox destinations retain Practice, native-only and undelivered items with causes.');
} finally {
  await browser?.close();
  await bench.stop();
}
