import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import type { InputRequest, QuestionDocument } from '../../shared/attention';

/*
 * #491 (check 9): his own answer is never cut without a word, and never hidden.
 * 1. An answered Inbox card holds a 1,200-character answer. Its box scrolls; a double-click on the text, or « Show full answer »,
 *    opens it whole in place (the title above does not move); « Show less » closes it. A short answer shows no button.
 * 2. A paste over the limit in the card's answer box says « N characters over the limit (8192) » and Send is disabled until it fits.
 * Synthetic text only. 1440 light.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/answers-whole-491b.ts --no-write [-- --out <dir>] [-- --before]
 * --before only captures (for the base branch): the assertions belong to the new behaviour.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
const arg = (name: string) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const before = process.argv.includes('--before');
const out = resolve(arg('--out') ?? join(home, 'answers-whole-491b')); mkdirSync(out, { recursive: true });
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(); await bench.start(process.env.CHAT_BENCH_DIST!);
const worker = bench.chat('answers-whole-491b', 'Sample planner', 2);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
Object.assign((bench.service.questionAnswers as any).deps, { managed: () => false, send: async () => ({ state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null }) });
const caller = { sessionId: worker.id, parent: worker.nativeId, toolUseId: 'synthetic-answers-whole-491b', attribution: 'confirmed-transcript' as const };
const ask = (title: string): InputRequest => bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'open', purpose: 'decision', subject: 'other', title,
  ask: 'Describe the sample plan in your own words.', comesFrom: 'Goal: one synthetic plan.', standsNow: 'Today: no plan.', accepts: { text: true } } as QuestionDocument });

const sentence = 'The synthetic plan keeps one current draft, saves after each edit, and never touches the sample models. ';
const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}. ${sentence.repeat(1)}`.repeat(1) + '\n').join('').repeat(1).padEnd(1200, '.').slice(0, 1200) + ' END-OF-ANSWER';
const answeredLong = ask('Plan, long answer');
bench.service.attention.answer(answeredLong.id, { requestId: randomUUID(), revision: answeredLong.revision, contentHash: answeredLong.contentHash, route: 'tool-response', text: long });
const answeredShort = ask('Plan, short answer');
bench.service.attention.answer(answeredShort.id, { requestId: randomUUID(), revision: answeredShort.revision, contentHash: answeredShort.contentHash, route: 'tool-response', text: 'Keep the current draft.' });
const openCard = ask('Plan, open card');
const partsCard = bench.service.attention.ask(caller, { requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', subject: 'other', title: 'Plan, two parts',
  ask: 'Two sample questions.', comesFrom: 'Goal: one synthetic plan.', standsNow: 'Today: no plan.', accepts: { text: true },
  parts: [{ id: 'one', title: 'One', ask: 'First sample question?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] },
    { id: 'two', title: 'Two', ask: 'Second sample question?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] }] } as QuestionDocument });

const errors: string[] = [];
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run', '--no-default-browser-check'] });
  bench.resetDisplay({ 'master-board.theme': 'light' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await context.addInitScript(() => { try { localStorage.setItem('master-board.locale', 'en'); localStorage.setItem('master-board.theme', 'light'); } catch { /* none */ } });
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  const open = async (r: InputRequest, query = '') => {
    await page.goto(`${bench.base}/inbox/${encodeURIComponent(r.id)}${query}`);
    await page.locator(`.inbox-document[data-question="${r.id}"] .inbox-question`).waitFor({ timeout: 15000 });
    await page.waitForTimeout(600);
  };

  // 1. The answered card.
  await open(answeredLong, '?tab=answered');
  // The receipt sits in the folded « Sent · see what the agent received » block: he opens it, as today.
  await page.locator('.inbox-receipt > summary').click();
  const pre = page.locator('.qreceipt__rendered pre').first();
  await pre.waitFor();
  await page.locator('.qreceipt__rendered').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, `answered-${before ? 'before' : 'after'}-1440-light.png`) });
  if (!before) {
    const toggle = page.locator('.answer-whole__toggle');
    assert.equal(await toggle.innerText(), 'Show full answer');
    const metrics = () => page.evaluate(() => {
      const text = document.querySelector<HTMLElement>('.qreceipt__rendered .answer-whole__text')!;
      const title = document.querySelector<HTMLElement>('.inbox-document__question, .inbox-question')!;
      return { scroll: text.scrollHeight, client: text.clientHeight, titleTop: Math.round(title.getBoundingClientRect().top + scrollY), shown: text.innerText.includes('END-OF-ANSWER') };
    });
    const cut = await metrics();
    assert.ok(cut.scroll > cut.client + 1, 'closed: the answer is taller than its box');
    await pre.dblclick();
    await page.waitForTimeout(200);
    const wide = await metrics();
    assert.equal(wide.scroll, wide.client, 'open: the whole answer shows, no inner scroll');
    assert.ok(wide.shown && (await pre.innerText()).replace(/\s+$/, '') === long.replace(/\s+$/, ''), 'the whole answer, character for character');
    assert.equal(wide.titleTop, cut.titleTop, 'nothing above the answer moved');
    assert.equal(await toggle.innerText(), 'Show less');
    await page.screenshot({ path: join(out, 'answered-after-open-1440-light.png') });
    await toggle.click(); await page.waitForTimeout(200);
    assert.equal((await metrics()).scroll > (await metrics()).client, true, 'Show less closes it');
    await toggle.click(); await page.waitForTimeout(200);
    assert.equal((await metrics()).scroll, (await metrics()).client, 'the text button opens it too');
    await open(answeredShort, '?tab=answered');
    await page.locator('.inbox-receipt > summary').click(); await page.locator('.qreceipt__rendered pre').first().waitFor();
    assert.equal(await page.locator('.answer-whole__toggle').count(), 0, 'a short answer has no button');
  }

  // 2. A paste over the limit.
  await open(openCard);
  const box = page.locator('.inbox-document textarea').first();
  await box.waitFor();
  const send = page.getByRole('button', { name: /^Send/ }).first();
  await box.fill('x'.repeat(8192 + 108));
  await page.waitForTimeout(500);
  await send.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.screenshot({ path: join(out, `over-limit-${before ? 'before' : 'after'}-1440-light.png`) });
  if (!before) {
    assert.equal((await page.locator('.over-limit').first().innerText()).trim(), '108 characters over the limit (8192)');
    assert.equal(await send.isDisabled(), true, 'Send waits');
    await box.fill('x'.repeat(8192)); await page.waitForTimeout(500);
    assert.equal(await page.locator('.over-limit').count(), 0, 'at the limit the message goes');
    assert.equal(await send.isDisabled(), false, 'Send is back');
  } else assert.ok(true);
  // 3. A card with parts: a 9000-character paste is kept as a draft (no « save failed »), survives a reload, and only Send waits.
  if (!before) {
    await open(partsCard);
    const partBox = page.locator('.inbox-document textarea').first();
    await partBox.waitFor();
    await partBox.fill('y'.repeat(9000)); await page.waitForTimeout(1500);
    assert.equal(await page.getByText(/Retry|Réessayer/).count(), 0, 'the draft saved: no failure line');
    await page.reload();
    // After a reload the card opens on the next part; part 1 is one step back.
    if (await page.locator('.inbox-document textarea').first().inputValue() === '') await page.locator('.inbox-stepper__move').first().click();
    await page.waitForTimeout(500);
    assert.equal((await page.locator('.inbox-document textarea').first().inputValue()).length, 9000, 'the long paste survived the reload');
    assert.equal((await page.locator('.over-limit').first().innerText()).trim(), '808 characters over the limit (8192)');
    assert.equal(await page.getByRole('button', { name: /^Send/ }).first().isDisabled(), true, 'Send waits');
  }
  assert.deepEqual(errors, [], 'no page errors');
  await context.close();
  console.log(`answers-whole-491b: ok · captures in ${out}`);
} finally {
  await browser?.close();
  await bench.stop();
}
