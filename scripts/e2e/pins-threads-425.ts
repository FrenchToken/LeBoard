import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { PrivateWordsFile } from '../../server/private-words';

/*
 * #425 item 4 (lost with #230): « Import pins from apps » from « + New » in Agents; « Link to a thread » and « New thread
 * with this session » from a conversation's « … » menu. Each opens its dialog and does its job; an observer sees them
 * disabled. Synthetic chats, synthetic threads and a stubbed pins source.
 * Privacy: a thread and a pin whose titles hold the synthetic private words « Zephyr » and « Quokka » never show them,
 * in the dialogs and the thread list (masked by default) or to an observer (screen and API reads, masked on the server).
 * Double creation: Escape during the send of « New thread with this session », reopen, submit: one thread.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/pins-threads-425.ts --no-write
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Run through scripts/chat-bench/run.ts.');
new PrivateWordsFile(home).write({ words: ['Zephyr', 'Quokka'], phrases: [], allow: [] });
const PRIVATE = /zephyr|quokka/i;
const { Bench } = await import('../chat-bench/server');
const bench = new Bench();
await bench.start(process.env.CHAT_BENCH_DIST!);
const chat = bench.chat('pins-threads', 'Synthetic linked chat', 4);
await bench.listen(resolve(process.env.CHAT_BENCH_DIST!));
const thread = bench.store.createThread('Synthetic thread', [], []).thread;
const hidden = bench.store.createThread('Zephyr synthetic thread', [], []).thread;
bench.store.addEvent(hidden.id, 'note', 'Quokka synthetic note');
const pinId = randomUUID(), privatePinId = randomUUID();
const pins = { observedAt: new Date().toISOString(), sources: [{ provider: 'codex' as const, available: true, count: 2, reason: null }, { provider: 'claude' as const, available: false, count: 0, reason: null }],
  pins: [{ id: `codex:${pinId}`, provider: 'codex' as const, nativeId: pinId, desktopId: null, title: 'Synthetic pinned notes', directory: join(home, 'projects/sample') },
    { id: `codex:${privatePinId}`, provider: 'codex' as const, nativeId: privatePinId, desktopId: null, title: 'Quokka pinned notes', directory: join(home, 'projects/zephyr-prep') }] };
// The pins come from the server (not a browser stub), so its observer masking is what the page receives.
bench.service.nativeApps.pins = async () => structuredClone(pins);
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM, args: ['--use-mock-keychain', '--password-store=basic'] });
const errors: string[] = [];
// The page's text and every attribute, as the private-pages sweep reads them.
const shown = (page: import('playwright-core').Page) => page.evaluate(() => [document.body.innerText,
  ...[...document.querySelectorAll('*')].flatMap(element => [...element.attributes].map(attribute => attribute.value))].join('\n'));
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'en-US' });
  await context.addInitScript(() => { if (window !== window.top) return; try { localStorage.setItem('master-board.locale', 'en'); } catch { /* none */ } try { if (!sessionStorage.getItem('mb-hide-seeded')) { localStorage.setItem('mb.showPrivate', '0'); sessionStorage.setItem('mb-hide-seeded', '1'); } } catch { /* none */ } });
  // The thread creation answers late, so Escape can close the form during the send.
  await context.route('**/api/threads', async route => { if (route.request().method() === 'POST') await new Promise(done => setTimeout(done, 2500)); await route.continue(); });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  // « + New ▸ Import pins from apps » opens the import, with the apps' pins; the private one is masked.
  await page.goto(`${bench.base}/agents`);
  await page.locator('.agents-header').getByRole('button', { name: /New/ }).click();
  await page.getByRole('menuitem', { name: 'Import pins from apps' }).click();
  await page.getByRole('dialog', { name: 'Import pins from apps' }).waitFor();
  await page.locator('.npins__title', { hasText: 'Synthetic pinned notes' }).waitFor();
  assert.doesNotMatch(await shown(page), PRIVATE, 'Import pins: no private pin title');
  await page.keyboard.press('Escape');
  // The conversation's menu: « Link to a thread » links it to the thread chosen.
  const menu = async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await page.getByRole('button', { name: 'Conversation actions' }).click();
      if (await page.locator('[role="menu"] [role="menuitem"]').first().waitFor({ timeout: 2000 }).then(() => true, () => false)) return;
      await page.waitForTimeout(500);
    }
  };
  await page.goto(`${bench.base}/agents/${encodeURIComponent(chat.id)}`);
  await page.locator('.agent-bar').waitFor();
  await menu();
  await page.getByRole('menuitem', { name: 'Link to a thread' }).click();
  const link = page.locator('dialog[open]');
  await link.getByText('Synthetic thread', { exact: true }).waitFor();
  // The private thread is listed under its placeholder, and its title is nowhere in the page.
  assert.equal(await link.locator('.line__title', { hasText: /^Private$/ }).count(), 1, 'the private thread shows as « Private »');
  assert.doesNotMatch(await shown(page), PRIVATE, 'Link to a thread: no private thread title');
  await link.getByText('Synthetic thread', { exact: true }).click();
  await link.getByRole('button', { name: 'Link', exact: true }).click();
  for (let i = 0; i < 50 && !bench.store.threads().find(t => t.id === thread.id)?.sessionIds.includes(chat.id); i++) await page.waitForTimeout(200);
  assert.ok(bench.store.threads().find(t => t.id === thread.id)?.sessionIds.includes(chat.id), 'the conversation is linked to the thread');
  // « New thread with this session » opens the new-thread form, with this conversation in it.
  await menu();
  await page.getByRole('menuitem', { name: 'New thread with this session' }).click();
  await page.locator('dialog[open] input').first().waitFor();
  await page.keyboard.press('Escape');
  // Double creation: send, Escape during the send, reopen, submit again. One thread only.
  const before = bench.store.threads().length;
  await menu();
  await page.getByRole('menuitem', { name: 'New thread with this session' }).click();
  await page.locator('dialog[open] input').first().fill('Synthetic double thread');
  await page.locator('dialog[open]').getByRole('button', { name: 'Create the thread' }).click();
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined);
  assert.equal(await page.locator('dialog[open]').count(), 0, 'Escape closed the form during the send');
  await menu();
  await page.getByRole('menuitem', { name: 'New thread with this session' }).click();
  await page.locator('dialog[open] input').first().waitFor();
  await page.locator('dialog[open] input').first().fill('Synthetic double thread').catch(() => undefined);
  // Submit the form itself, past any disabled button: what a second Enter or click would send.
  await page.evaluate(() => (document.querySelector('dialog[open] form') as HTMLFormElement | null)?.requestSubmit());
  for (let i = 0; i < 40 && bench.store.threads().length === before; i++) await page.waitForTimeout(200);
  await page.waitForTimeout(4000);
  const made = bench.store.threads().filter(t => t.title === 'Synthetic double thread');
  assert.equal(made.length, 1, `one thread after Escape, reopen and submit (got ${made.length})`);
  assert.deepEqual(made[0].sessionIds, [chat.id]);
  assert.equal(bench.store.threads().length, before + 1);
  // The thread list, by default: the private thread is masked.
  await page.goto(`${bench.base}/fils`);
  await page.locator('.thread-row__title', { hasText: 'Synthetic thread' }).first().waitFor();
  assert.doesNotMatch(await shown(page), PRIVATE, 'thread list (default): no private thread title');
  // Read-only: the three entries are there, disabled.
  await page.goto(`${bench.base}/agents/${encodeURIComponent(chat.id)}?observer=1`);
  await page.locator('.agent-bar').waitFor();
  await menu();
  assert.equal(await page.getByRole('menuitem', { name: 'Link to a thread' }).isDisabled(), true);
  assert.equal(await page.getByRole('menuitem', { name: 'New thread with this session' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  await page.goto(`${bench.base}/agents?observer=1`);
  assert.equal(await page.locator('.agents-header').getByRole('button', { name: /New/ }).isDisabled(), true);
  // An observer's thread list and thread page show no private title.
  await page.goto(`${bench.base}/fils?observer=1`);
  await page.locator('.thread-row__title', { hasText: 'Synthetic thread' }).first().waitFor();
  assert.doesNotMatch(await shown(page), PRIVATE, 'thread list (observer): no private thread title');
  await page.goto(`${bench.base}/fils/${encodeURIComponent(hidden.id)}?observer=1`);
  await page.locator('#thread-title').waitFor();
  await page.waitForTimeout(800);
  assert.doesNotMatch(await shown(page), PRIVATE, 'private thread page (observer): no private title or note');
  // An observer's API reads: the raw titles never leave the server (query form and cookie form).
  for (const path of ['/api/workspace', `/api/threads/${hidden.id}`, '/api/native/pins']) {
    for (const form of [{ query: '?observer=1', cookie: '' }, { query: '', cookie: 'mb_observer=1' }]) {
      const body = await (await fetch(`${bench.base}${path}${form.query}`, { headers: form.cookie ? { cookie: form.cookie } : {} })).text();
      assert.doesNotMatch(body, PRIVATE, `observer read ${path}${form.query || ' (cookie)'}: no private title`);
    }
  }
  assert.deepEqual(errors, []);
  console.error('pass: Import pins from + New, Link to a thread and New thread with this session from the conversation menu, disabled for an observer; private thread and pin titles masked on screen and in observer reads; Escape, reopen and submit make one thread.');
} finally { await browser.close(); await bench.stop(); }
