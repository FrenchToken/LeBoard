import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { QuestionDocument } from '../../shared/attention';

/* #615 (4): on a phone, the undo toast sits above the whole Inbox action bar, never over « Envoyer la réponse ».
 * Synthetic data on the guarded bench:
 *   node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/inbox-toast-615.ts --no-write [--baseline]
 * `--baseline` (on main) only takes the « before » capture and reports the overlap.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_DATA_DIR !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const baseline = process.argv.includes('--baseline');
const out = resolve('.local/pr-shots-615', baseline ? 'before' : 'after');
mkdirSync(out, { recursive: true });

const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
bench.config = { sessionRoots: [], personal: { agentsEnabled: false, liveRoles: [], reader: { enabled: false } }, projects: [] } as never;
await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('inbox-toast-615', 'Design worker', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-615', attribution: 'confirmed-transcript' as const };
const ask = (title: string, question: string) => bench.service.attention.ask(caller, {
  requestId: randomUUID(),
  document: {
    schema: 'board.question/1', format: 'choose', purpose: 'decision', title, ask: question,
    comesFrom: 'Goal: check the toast on a phone.', standsNow: 'Synthetic bench fixture.',
    accepts: { text: true }, options: [{ id: 'yes', label: 'Oui' }, { id: 'no', label: 'Non' }],
  } satisfies QuestionDocument,
});
ask('Archive old draft notes', 'Should we archive the old draft notes from last sprint?');
ask('Keep compact sidebar labels', 'Keep the compact sidebar labels on narrow screens?');

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'fr'); } catch { /* sandbox */ } });
  const page = await context.newPage();
  await page.goto(`${bench.base}/inbox`);
  const card = page.locator('.inbox-document').first();
  await card.waitFor({ timeout: 10_000 });
  // He picks an answer: the card's own bar stacks over « Envoyer la réponse ».
  await card.getByText('Oui', { exact: true }).first().click().catch(() => {});
  await card.locator('[data-delete-item="card"]').click();
  const toast = page.locator('.toasts .toast').last();
  await toast.waitFor({ timeout: 6000 });
  await page.waitForTimeout(400);
  const box = await page.evaluate(`(() => { const t = document.querySelector('.toasts .toast:last-child').getBoundingClientRect(), a = document.querySelector('.inbox-actions');
    const r = a && getComputedStyle(a).display !== 'none' ? a.getBoundingClientRect() : null; return { toastBottom: Math.round(t.bottom), barTop: r ? Math.round(r.top) : null, barHeight: r ? Math.round(r.height) : 0 }; })()`) as { toastBottom: number; barTop: number | null; barHeight: number };
  await page.screenshot({ path: resolve(out, 'inbox-toast-390.png') });
  console.error(`toast bottom ${box.toastBottom}, action bar top ${box.barTop} (height ${box.barHeight})`);
  if (!baseline) assert.ok(box.barTop === null || box.toastBottom <= box.barTop, `the toast clears the action bar (${box.toastBottom} > ${box.barTop})`);
  console.error(`inbox-toast-615: ${baseline ? 'baseline captured' : 'pass'}. Captures in ${out}`);
  await context.close();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  process.exit(process.exitCode ?? 0);
}
