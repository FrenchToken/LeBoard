import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';

/*
 * #509 follow-up: the feedback list shows the video, practice-question and debrief rows. Synthetic data only.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/feedback-kinds-509b.ts --no-write [-- --shots <dir>]
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const shots = resolve(arg('--shots') ?? join(home, 'feedback-kinds')); mkdirSync(shots, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('feedback-kinds', 'Sample course agent', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
let browser: Browser | undefined;
try {
  const source = { provider: 'claude' as const, sessionId: worker.nativeId, path: null };
  const make = (id: string, outputKind: string, title: string) => bench.service.pages.publish({ id, title, project: 'master-board', purpose: 'explain', origin: 'work', reason: 'asked', outputKind, html: `<!doctype html><html><body><p>${title} synthetic text.</p></body></html>` } as never, source);
  for (const [id, kind, title] of [['sample-debrief', 'debrief', 'Sample mock debrief'], ['sample-video', 'video', 'Sample video page'], ['sample-practice', 'practice-question', 'Sample practice page']]) {
    make(id, kind, title);
    await bench.service.addPageNote(id, { requestId: crypto.randomUUID(), pageVersion: 1, kind: 'feedback', text: 'Too dense.', reasons: ['unclear'] });
  }
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch { /* none */ } });
  const page = await context.newPage();
  await page.goto(`${bench.base}/bibliotheque?view=feedback`);
  await page.locator('.feedback-log__kinds').waitFor();
  await page.locator('.feedback-log__item').first().waitFor();
  for (const [kind, label] of [['video', 'Video'], ['practice-question', 'Practice question'], ['debrief', 'Debrief']]) {
    assert.equal(await page.locator(`tr[data-kind="${kind}"] th`).innerText(), label);
    assert.equal(await page.locator(`tr[data-kind="${kind}"] td[data-count="open"]`).innerText(), '1');
  }
  const reviewed = bench.service.pageNotes.list('sample-video').find(note => note.kind === 'feedback')!;
  bench.service.pageNotes.settleFeedback(reviewed.id, { outcome: 'no-change', text: 'Density is needed here.' },
    { kind: 'agent', provider: 'claude', sessionId: `claude:${worker.nativeId}`, name: 'Sample course agent' });
  await page.reload();
  const filters = page.getByRole('group', { name: 'Feedback status' });
  const rows = page.locator('.feedback-log__item');
  await filters.getByRole('button', { name: 'Reviewed 1' }).click();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /Sample video page/);
  await filters.getByRole('button', { name: 'Open 2' }).click();
  assert.equal(await rows.count(), 2);
  await page.getByRole('searchbox', { name: 'Search feedback' }).fill('mock dense');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /Sample mock debrief/);
  await page.getByRole('searchbox', { name: 'Search feedback' }).clear();
  await filters.getByRole('button', { name: 'All 3' }).click();
  await page.screenshot({ path: join(shots, 'feedback-list-1440-light.png') });
  await page.goto(`${bench.base}/bibliotheque?view=feedback&observer=1`);
  await page.locator('.feedback-log__kinds').waitFor();
  assert.equal(await filters.count(), 0);
  assert.equal(await rows.count(), 0);
  console.log('PASS feedback-kinds-509b; shots in ' + shots);
} finally { await browser?.close(); await bench.stop(); }
