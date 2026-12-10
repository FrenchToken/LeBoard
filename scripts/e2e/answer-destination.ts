import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { InputRequest } from '../../shared/attention';
import { Bench } from '../chat-bench/server';

/*
 * #425: the Inbox card says where the answer went, with one delivery state (Saved, Queued, Sent, Read, Not delivered)
 * on the line, the receipt's summary and the part buttons, in English and French. A chat held by Claude Desktop, or
 * whose Desktop wait expired says Not delivered with Copy (main may still send it with the chat's next message); one Retry
 * sends once where the server can act on it.
 * A chat that can no longer be read says so, keeps Copy, and Retry sends nothing. The line keeps its place after Retry,
 * focus follows it, and the buttons are 44 px on a phone.
 * Second Sol review: a finished Coach turn is Saved until the Coach fetches the answer (then Read); after an expired Desktop
 * wait the card is truthful with main's queue (Not delivered, may still go, then Sent by itself); an unconfirmed chat
 * identity is its own line; a Retry whose request fails keeps the alarm, says so, and keeps the keyboard focus on Retry.
 * Synthetic chats, fake engine and fake Desktop holder; never a real provider process.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/answer-destination.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench.');
const bench = new Bench(home);
bench.rolesOn = true;
await bench.start(process.env.CHAT_BENCH_DIST!);
// The Coach, as in main-agent-stalls: its conversation and the identity file the Board reads.
const coachDir = join(home, 'Regie/learning/coach'); mkdirSync(coachDir, { recursive: true });
const coach = bench.chat('coach', 'Synthetic coach', 2);
writeFileSync(join(coachDir, '.session-id'), `${coach.nativeId}\n`); writeFileSync(join(coachDir, '.started'), '');
const chats = { parts: bench.chat('parts', 'Synthetic parts agent', 2), held: bench.chat('held', 'Synthetic held agent', 2),
  expired: bench.chat('expired', 'Synthetic expired agent', 2), gone: bench.chat('gone', 'Synthetic gone agent', 2),
  identity: bench.chat('identity', 'Synthetic identity agent', 2), twoMinutes: bench.chat('two-minutes', 'Synthetic two minutes agent', 2), failing: bench.chat('failing', 'Synthetic failing agent', 2) };
await bench.listen(join(process.cwd(), process.env.CHAT_BENCH_DIST!));
// No role turn runs for real: the Coach's wakeup stays an event the test settles by hand.
const roles = bench.service.personalAgents as never as { options: { autoPump: boolean; wakeFilter?: unknown; prepareInput?: unknown }; driver: unknown };
roles.options.autoPump = false; roles.options.wakeFilter = undefined; roles.options.prepareInput = undefined;
roles.driver = async (input: { nativeId: string }) => ({ nativeId: input.nativeId, text: 'Synthetic role turn', cost: 0 });
const caller = (chat: { id: string; nativeId: string }) => ({ sessionId: chat.id, parent: chat.nativeId, toolUseId: 'toolu_' + randomUUID(), attribution: 'confirmed-transcript' as const });
const sends = (q: InputRequest) => bench.turns.filter(turn => turn.input.text.includes(q.id)).length;
const until = async (ok: () => boolean | Promise<boolean>, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await ok()) return; await new Promise(done => setTimeout(done, 100)); }
  throw Error(`Timed out: ${what}`);
};
const shown = (q: InputRequest) => bench.service.decorateAnswer(bench.service.attention.get(q.id)).answer?.delivery;
/** The suite's « shelf » steps: an answer queued behind a chat Desktop holds, then the hold code the Board reads. */
async function heldAnswer(chat: typeof chats.held, text: string, hold: string) {
  const keeper = await bench.holdInDesktop(chat, 'busy');
  const q = bench.service.attention.ask(caller(chat), { requestId: randomUUID(), question: `${text}?` });
  const answer = { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response' as const, text };
  bench.service.attention.answer(q.id, answer);
  await until(() => {
    const row = bench.store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(chat.id) as { payload: string } | undefined;
    const binding = row ? JSON.parse(row.payload) : null;
    if (binding?.queue?.some((item: { requestId: string }) => item.requestId === answer.requestId)) {
      binding.queue = binding.queue.map((item: { requestId: string }) => item.requestId === answer.requestId ? { ...item, closeUntil: 0 } : item);
      bench.store.db.prepare('UPDATE native_chat_bindings SET payload=? WHERE id=?').run(JSON.stringify({ ...binding, queueHold: hold }), chat.id);
    }
    return shown(q)?.code === 'ANSWER_OPEN_IN_DESKTOP';
  }, `${hold}: not delivered`, 20_000);
  return { q, keeper };
}

/** An answer that waits for a busy Desktop chat (hold NATIVE_TURN_RUNNING), its wait stamped on its queue item. */
async function waitingAnswer(chat: typeof chats.held, text: string) {
  const keeper = await bench.holdInDesktop(chat, 'busy');
  const q = bench.service.attention.ask(caller(chat), { requestId: randomUUID(), question: `${text}?` });
  bench.service.attention.answer(q.id, { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response', text });
  await until(() => shown(q)?.code === 'NATIVE_TURN_RUNNING', `${text}: waits for Desktop`, 20_000);
  return { q, keeper };
}
const later2 = <T,>(run: () => Promise<T>) => { const realNow = Date.now; Date.now = () => realNow() + 2 * 60_000; return run().finally(() => { Date.now = realNow; }); };
const later = <T,>(run: () => Promise<T>) => { const realNow = Date.now; Date.now = () => realNow() + 11 * 60_000; return run().finally(() => { Date.now = realNow; }); };

const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
const errors: string[] = [];
async function open(q: InputRequest, locale: 'en' | 'fr', width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 950 }, locale: locale === 'fr' ? 'fr-FR' : 'en-US' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: bench.base });
  await context.addInitScript(value => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', value); } catch { /* none */ } }, locale);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}?tab=answered`);
  await page.locator('.inbox-receipt').waitFor();
  return page;
}
const summary = (page: Page) => page.locator('.inbox-receipt > summary').innerText();
const twoParts = (title: string) => ({ schema: 'board.question/1', format: 'open', purpose: 'decision', title, ask: 'Answer both synthetic parts.', accepts: { text: true },
  comesFrom: 'A synthetic ledger.', standsNow: 'Two short written answers.',
  parts: [{ id: 'first', title: 'First', ask: 'Which synthetic row stays?' }, { id: 'second', title: 'Second', ask: 'Which synthetic column stays?' }] });
const partLabels = (page: Page) => page.locator('.inbox-stepper button[data-state]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? ''));
const twoPartAnswer = (q: InputRequest) => ({ requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response' as const,
  parts: [{ id: 'first', text: 'The first synthetic row.' }, { id: 'second', text: 'The second synthetic column.' }] });
try {
  // 0. The Coach's turn finished, but a wakeup carries only the question's id: Saved until the Coach fetches it, then Read.
  {
    const coachCaller = caller(coach);
    const q = bench.service.attention.ask(coachCaller, { requestId: randomUUID(), document: twoParts('Synthetic coach parts') } as never);
    const saved = bench.service.attention.answer(q.id, twoPartAnswer(q) as never);
    bench.store.db.prepare("UPDATE personal_agent_events SET state='completed' WHERE role='coach' AND type='decision-answer'").run();
    assert.equal(bench.service.decorateAnswer(bench.service.attention.get(q.id)).answer?.roleDelivery?.state, 'completed', 'the Coach turn finished');
    const said = { en: ['Saved · see your saved answer', 'Saved', 'Read · see what the agent received', 'Read'], fr: ['Enregistrée · voir ta réponse enregistrée', 'Enregistrée', 'Lue · voir ce que l’agent a reçu', 'Lue'] };
    for (const locale of ['en', 'fr'] as const) {
      const page = await open(q, locale);
      assert.equal(await summary(page), said[locale][0], `${locale}: a finished role turn is not a delivery`);
      for (const label of await partLabels(page)) assert.ok(label.endsWith(`· ${said[locale][1]}`), `${locale}: ${label}`);
      await page.context().close();
    }
    bench.service.attention.collect(q.id, coachCaller, saved.answer!.requestId);
    for (const locale of ['en', 'fr'] as const) {
      const page = await open(q, locale);
      assert.equal(await summary(page), said[locale][2], `${locale}: fetched by the Coach`);
      for (const label of await partLabels(page)) assert.ok(label.endsWith(`· ${said[locale][3]}`), `${locale}: ${label}`);
      await page.context().close();
    }
  }
  // 1. Two parts, both languages: Queued while the turn runs (no proof yet), Sent once the turn finished.
  const parts = bench.service.attention.ask(caller(chats.parts), { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic two parts', ask: 'Answer both synthetic parts.', accepts: { text: true }, comesFrom: 'A synthetic ledger.', standsNow: 'Two short written answers.',
    parts: [{ id: 'first', title: 'First', ask: 'Which synthetic row stays?' }, { id: 'second', title: 'Second', ask: 'Which synthetic column stays?' }] } } as never);
  const waiting = bench.nextTurn(15_000);
  bench.service.attention.answer(parts.id, { requestId: randomUUID(), revision: parts.revision, contentHash: parts.contentHash, route: 'tool-response',
    parts: [{ id: 'first', text: 'The first synthetic row.' }, { id: 'second', text: 'The second synthetic column.' }] } as never);
  await bench.service.questionAnswers.deliver(parts.id);
  const turn = await waiting;
  const words = { en: { before: 'Queued · see your saved answer', after: 'Sent · see what the agent received', partBefore: 'Queued', partAfter: 'Sent' },
    fr: { before: 'En file · voir ta réponse enregistrée', after: 'Envoyée · voir ce que l’agent a reçu', partBefore: 'En file', partAfter: 'Envoyée' } };
  for (const locale of ['en', 'fr'] as const) {
    const page = await open(parts, locale);
    assert.equal(await summary(page), words[locale].before, `${locale}: no « Sent » before a proof`);
    const labels = await partLabels(page);
    assert.equal(labels.length, 2, `${locale}: two part buttons`);
    for (const label of labels) assert.ok(label.endsWith(`· ${words[locale].partBefore}`), `${locale}: part button says ${words[locale].partBefore}: ${label}`);
    // The fold holds the exact saved answer.
    await page.locator('.inbox-receipt > summary').click();
    assert.match(await page.locator('.inbox-receipt .qreceipt pre').innerText(), /The first synthetic row\.[\s\S]*The second synthetic column\./);
    await page.context().close();
  }
  turn.finish();
  await until(() => shown(parts)?.state === 'delivered', 'two-part delivery proof');
  for (const locale of ['en', 'fr'] as const) {
    const page = await open(parts, locale);
    assert.equal(await summary(page), words[locale].after, `${locale}: Sent after the proof`);
    for (const label of await partLabels(page)) assert.ok(label.endsWith(`· ${words[locale].partAfter}`), `${locale}: part button says ${words[locale].partAfter}: ${label}`);
    await page.context().close();
  }

  // 2. Desktop holds the chat: Not delivered, Retry and Copy, out of the fold. Copy gives the saved answer. Retry sends once;
  //    the line keeps its place, focus follows it, no scroll jump. On a phone the buttons are 44 px.
  const held = await heldAnswer(chats.held, 'The held synthetic answer', 'NATIVE_HELD_IN_CLAUDE');
  {
    const phone = await open(held.q, 'en', 390);
    for (const box of await phone.locator('[data-answer-not-delivered] button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
      assert.ok(box >= 44, `phone target ${box} px`);
    await phone.context().close();
    const page = await open(held.q, 'en');
    const block = page.locator('[data-answer-not-delivered]');
    assert.match(await block.innerText(), /Not delivered: Synthetic held agent is open in Claude Desktop/);
    assert.equal(await summary(page), 'Not delivered · see your saved answer');
    await block.getByRole('button', { name: 'Copy answer' }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'The held synthetic answer');
    const slot = page.locator('.inbox-receipt__dest');
    const before = { top: (await slot.boundingBox())!.y, scroll: await page.evaluate(() => scrollY) };
    assert.equal(sends(held.q), 0);
    const goes = bench.nextTurn(20_000);
    await block.locator('[data-answer-retry]').click();
    await page.locator('.inbox-receipt__dest .qdest:not(.qdest--chatOpenInDesktop)').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('inbox-receipt__dest')), true, 'focus moves to the new status line');
    assert.ok(Math.abs((await slot.boundingBox())!.y - before.top) <= 1, 'the line keeps its place');
    assert.equal(await page.evaluate(() => scrollY), before.scroll, 'no scroll jump');
    held.keeper.presence('idle');
    const sent = await goes;
    assert.ok(sent.input.text.includes('The held synthetic answer'));
    sent.finish();
    await until(() => shown(held.q)?.state === 'delivered', 'held answer delivered after Retry');
    await new Promise(done => setTimeout(done, 1500));
    assert.equal(sends(held.q), 1, 'one Retry, one send');
    await page.context().close();
  }

  // 3. Desktop stays busy past the limit (the clock moves 11 minutes): main's queue stops waiting. The open card says Not
  //    delivered with Copy, no Retry (the server cannot act on it), and that it may still go with the chat's next message.
  //    Desktop lets go and another message goes: main's queue sends the answer after it, and the same card turns to Sent.
  {
    const { q, keeper } = await waitingAnswer(chats.expired, 'The expired synthetic answer');
    const page = await open(q, 'en');
    // Before the limit: the line says what main does, literally (it waits up to 10 minutes for Desktop's turn).
    assert.match(await page.locator('.inbox-receipt__dest').innerText(), /It waits for Claude Desktop to finish its turn in the chat of Synthetic expired agent\. The Board waits up to ten minutes\. This card shows the delivery state\./);
    await later(async () => { await until(() => shown(q)?.code === 'NATIVE_DESKTOP_WAIT_EXPIRED', 'the Board stopped waiting', 25_000); });
    const block = page.locator('[data-answer-not-delivered]');
    await block.waitFor({ timeout: 15_000 });
    assert.match(await block.innerText(), /Not delivered: the chat of Synthetic expired agent stayed busy in Claude Desktop/);
    assert.match(await block.innerText(), /It may still go with the chat’s next message; this card will then say Sent\./);
    assert.equal(await block.getByRole('button', { name: 'Copy answer' }).count(), 1);
    assert.equal(await block.locator('[data-answer-retry]').count(), 0, 'no Retry the server cannot act on');
    assert.equal(await summary(page), 'Not delivered · see your saved answer');
    keeper.presence('idle');
    const other = bench.nextTurn(20_000);
    await bench.service.nativeChat.accept(chats.expired.id, { requestId: randomUUID(), text: 'A later synthetic message' });
    (await other).finish();
    const answered = bench.nextTurn(20_000);
    const turn = await answered;
    assert.ok(turn.input.text.includes('The expired synthetic answer'), 'main sends the answer after the next message');
    turn.finish();
    // The card was open the whole time: it turns to Sent by itself.
    await page.waitForFunction(() => document.querySelector('.inbox-receipt > summary')?.textContent === 'Sent · see what the agent received', undefined, { timeout: 20_000 });
    assert.equal(await page.locator('[data-answer-not-delivered]').count(), 0);
    await page.context().close();
  }

  // 3e. Desktop still finishing after two minutes with the chat open: main may hold the answer (the chat is freed only in
  //     the first minute). The card makes no promise; it shows the delivery state.
  {
    const { q, keeper } = await waitingAnswer(chats.twoMinutes, 'The two minutes synthetic answer');
    await later2(async () => { await new Promise(done => setTimeout(done, 4000)); });
    const page = await open(q, 'en');
    assert.doesNotMatch(await page.locator('main').innerText(), /goes by itself|part toute seule/, 'no promise of an automatic send');
    assert.match(await summary(page), /^(Queued|Not delivered) · see your saved answer$/, 'the delivery state');
    await page.context().close();
    keeper.presence('idle');
  }

  // 4. The chat is gone before Retry: nothing is sent, the card says the chat can no longer be read, Copy stays.
  const gone = await heldAnswer(chats.gone, 'The gone synthetic answer', 'NATIVE_HELD_IN_CLAUDE');
  {
    const page = await open(gone.q, 'en');
    rmSync(chats.gone.path, { force: true });
    await page.locator('[data-answer-retry]').click();
    await until(() => shown(gone.q)?.state === 'blocked' && shown(gone.q)?.code !== 'ANSWER_OPEN_IN_DESKTOP', 'blocked after the chat left');
    await page.reload(); await page.locator('.inbox-receipt').waitFor();
    const block = page.locator('[data-answer-not-delivered]');
    assert.match(await block.innerText(), /can no longer be read/);
    assert.equal(await block.getByRole('button', { name: 'Copy answer' }).count(), 1);
    assert.equal(await block.locator('[data-answer-retry]').count(), 0);
    gone.keeper.presence('idle');
    await new Promise(done => setTimeout(done, 2000));
    assert.equal(sends(gone.q), 0, 'nothing is sent to a chat that is gone');
    await page.context().close();
  }
  // 5. The chat identity is not confirmed (two chats claim the card: tests/answer-identity-425.test.ts proves the server
  //    side on real transcripts; here the owner read answers « none » the same way): no send, its own line, Copy.
  {
    const owners = bench.service.cardOwners as never as { currentSessionId: (...args: unknown[]) => Promise<string | null> };
    const real = owners.currentSessionId.bind(owners);
    owners.currentSessionId = async () => null;
    try {
      const q = bench.service.attention.ask(caller(chats.identity), { requestId: randomUUID(), question: 'The identity synthetic answer?' });
      bench.service.attention.answer(q.id, { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response', text: 'The identity synthetic answer' });
      await bench.service.questionAnswers.deliver(q.id);
      await until(() => shown(q)?.code === 'ANSWER_IDENTITY_CHANGED', 'identity not confirmed');
      for (const [locale, words, copy] of [['en', /Not delivered: chat identity not confirmed/, 'Copy answer'], ['fr', /Non transmise : identité du chat non confirmée/, 'Copier la réponse']] as const) {
        const page = await open(q, locale);
        const block = page.locator('[data-answer-not-delivered]');
        assert.match(await block.innerText(), words);
        assert.equal(await block.getByRole('button', { name: copy }).count(), 1);
        assert.equal(await block.locator('[data-answer-retry]').count(), 0);
        await page.context().close();
      }
      assert.equal(sends(q), 0, 'nothing is sent while the identity is not confirmed');
    } finally { owners.currentSessionId = real; }
  }
  // 6. Retry by keyboard, and its request fails (HTTP 500): the alarm stays, the line says so, focus stays on Retry, no scroll.
  {
    const failing = await heldAnswer(chats.failing, 'The failing synthetic answer', 'NATIVE_HELD_IN_CLAUDE');
    const page = await open(failing.q, 'en');
    await page.route('**/api/requests/*/deliver', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Synthetic failure"}' }));
    const retry = page.locator('[data-answer-retry]');
    await retry.focus();
    const scroll = await page.evaluate(() => scrollY);
    await page.keyboard.press('Enter');
    await page.locator('.qdest-stuck__error').waitFor();
    assert.match(await page.locator('.qdest-stuck__error').innerText(), /Retry failed\. Your answer is still saved\./);
    assert.equal(await page.locator('[data-answer-not-delivered]').isVisible(), true, 'the alarm stays');
    assert.equal(await retry.evaluate(element => element === document.activeElement && element.matches(':focus-visible')), true, 'focus stays, visible, on Retry');
    assert.equal(await page.evaluate(() => scrollY), scroll, 'no scroll');
    assert.equal(sends(failing.q), 0);
    failing.keeper.presence('idle');
    await page.context().close();
  }
  assert.deepEqual(errors, []);
  console.error('pass: Coach turn Saved then Read, one delivery state in EN and FR on a two-part card, Desktop hold and expired wait (Not delivered, Copy, may still go; the open card turns to Sent), Desktop hold with one send per Retry, gone chat and unconfirmed identity with no send, failed Retry keeps focus, stable line and focus, 44 px targets.');
} finally { await browser.close(); await bench.service.questionAnswers.shutdown(); await bench.stop(); }
