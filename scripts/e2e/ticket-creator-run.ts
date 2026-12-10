import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { Bench } from '../chat-bench/server';

if (!process.env.CHAT_BENCH_HOME || process.env.CHAT_BENCH_HOME !== process.env.HOME) throw Error('Run using the guarded bench');
const before = process.argv.includes('--before');
const bench = new Bench();
await bench.listen(process.env.CHAT_BENCH_DIST!);
const author = { sessionId: 'codex:' + randomUUID(), name: 'Atlas' };
const ticket = bench.service.workBoard.recordTask({
  requestId: randomUUID(), projectId: 'local:synthetic', title: 'Update the optics inventory',
  why: 'Add the new mirror', doneWhen: 'The inventory includes the mirror', origin: { by: 'Atlas', at: '2026-12-03' },
}, author, null);
const messages: { id: string; text: string }[] = [];
bench.service.nativeChat.dispatch = async (id, input) => {
  const { text, requestId } = input as { text: string; requestId: string };
  messages.push({ id, text });
  return { requestId, outcome: 'accepted' };
};
const browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1291, height: 900 } });
  const url = bench.base + '/work/item/' + encodeURIComponent(ticket.id);
  const out = resolve('.pr-shots/715-ticket-creator');
  mkdirSync(out, { recursive: true });
  await page.goto(url);
  const run = page.locator('[data-item-run]');
  if (before) {
    await run.click();
    await page.locator('dialog[open]').waitFor();
    await page.screenshot({path: resolve(out, 'before.png')});
  } else {
    await page.getByRole('button', { name: /Add a message or delegate|Ajouter un message/ }).click();
    const sheet = page.locator('dialog[open]');
    await sheet.getByText('Atlas', { exact: true }).waitFor();
    await sheet.locator('textarea').fill('Include a diagram.');
    await sheet.getByRole('checkbox').check();
    await page.screenshot({path: resolve(out, 'after.png')});
    await sheet.locator('button[type="submit"]').click();
    await page.waitForURL('**/agents/**');
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.id, author.sessionId);
    assert.match(messages[0]!.text, /Include a diagram/);
    assert.match(messages[0]!.text, /child conversation link/);

    await page.goto(url);
    await run.click();
    await page.waitForURL('**/agents/**');
    assert.equal(messages.length, 2);
    assert.equal(messages[1]!.id, author.sessionId);
    assert.match(messages[1]!.text, /Direct Run/);
    assert.doesNotMatch(messages[1]!.text, /Include a diagram/);

    const other = bench.service.store.createTask('A ticket without a creator', 'A synthetic local task.');
    await page.goto(bench.base + '/work/item/' + encodeURIComponent(other.id));
    await run.click();
    await sheet.locator('select').waitFor();
    assert.equal(await sheet.locator('select').inputValue(), '');
    assert.equal(await sheet.locator('button[type="submit"]').isDisabled(), true);
    assert.equal(messages.length, 2);
  }
} finally { await browser.close(); await bench.stop(); }
