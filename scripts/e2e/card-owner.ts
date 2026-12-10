import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import type { AgentSession } from '../../shared/contracts';
import { Bench, type Chat } from '../chat-bench/server';

/*
 * Synthetic transcript proof, restart ownership, stale-card closure and answer routing, with Inbox before/after captures.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/card-owner.ts --no-write
 * Add --api-only for the same API scenario without a browser or listener. Add --shots <directory> to keep captures.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench.');
const args = process.argv.slice(2), apiOnly = args.includes('--api-only'), at = args.indexOf('--shots');
const shots = resolve(at >= 0 ? args[at + 1] : join('output/playwright', 'card-owner'));
const dist = process.env.CHAT_BENCH_DIST!;
const bench = new Bench(home);
await bench.start(dist);
const old = bench.chat('old', 'Synthetic prior conversation', 2), current = bench.chat('current', 'Synthetic current conversation', 2);
const manager = bench.chat('manager', 'Synthetic Board manager', 2), gone = bench.chat('gone', 'Synthetic archived conversation', 2);
const fork = bench.chat('fork', 'Synthetic fork', 2);
// Replace only this bench's generic registry with exact, valid restart and archive metadata.
const root = join(home, 'Library/Application Support/Claude/claude-code-sessions');
rmSync(root, { recursive: true, force: true });
const registry = join(root, randomUUID(), randomUUID());mkdirSync(registry, { recursive: true });
const desktop = `local_${randomUUID()}`;
const metadata = (chat: Chat, previous: string[] = [], archived = false, desktopId = `local_${randomUUID()}`) => {
  writeFileSync(join(registry, `${desktopId}.json`), JSON.stringify({ sessionId: desktopId, cliSessionId: chat.nativeId,
    priorCliSessionIds: previous, isArchived: archived, title: chat.title, cwd: chat.directory }));
};
metadata(current, [], false, desktop);metadata(manager);metadata(gone, [], true);metadata(fork);
await bench.listen(resolve(dist), apiOnly);
bench.service.mainAgents.add({ requestId: randomUUID(), sessionId: manager.id, label: 'Board manager' }, {
  id: manager.id, nativeId: manager.nativeId, provider: 'claude', title: manager.title,
} as AgentSession);
bench.service.inputCredential.initialize();
const credential = JSON.parse(readFileSync(bench.service.inputCredential.file, 'utf8')).token;
const caller = (chat: Chat) => ({ sessionId: chat.id, parent: chat.nativeId, toolUseId: `toolu_${randomUUID()}`, attribution: 'confirmed-transcript' as const });
const ask = (chat: Chat, question: string) => bench.service.attention.ask(caller(chat), { requestId: randomUUID(), question });
const card = ask(old, 'Choose the synthetic plan after a restart.'), stale = ask(gone, 'Choose the obsolete synthetic plan.');
// The provider registry omitted the old ID. Only the copied native creating block proves this card's continuation.
appendFileSync(current.path,JSON.stringify({type:'assistant',sessionId:old.nativeId,timestamp:new Date().toISOString(),
  message:{content:[{type:'tool_use',id:card.evidence.ref,name:'mcp__master_board__board_ask_human',input:{}}]}})+'\n');
const tool: Record<string, string> = { cancel: 'board_cancel_question', revise: 'board_revise_question', ask: 'board_ask_human', mailbox: 'board_mailbox' };
const call = async (action: string, chat: Chat, input: Record<string, unknown>) => {
  const toolUseId = `toolu_${randomUUID()}`;
  appendFileSync(chat.path, JSON.stringify({ type: 'assistant', uuid: randomUUID(), sessionId: chat.nativeId, timestamp: new Date().toISOString(),
    message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${tool[action]}`, input }] } }) + '\n');
  const response = await bench.request(`/input-api/${action}`, { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: `Bearer ${credential}`, 'X-Master-Board-Input-Version': '2',
  }, body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: chat.nativeId, toolUseId }, input }) });
  return { status: response.status, body: await response.json() as any };
};
let browser: Browser | undefined;
const errors: string[] = [];
const capture = async (page: Page, state: 'before' | 'after') => {
  for (const theme of ['light', 'dark']) {
    // A blank page has no storage; set the theme before each Board page loads.
    await page.addInitScript(value => { if (window !== window.top) return; try { localStorage.setItem('master-board.theme', value); } catch { /* Restricted storage. */ } }, theme);
    for (const width of [1440, 420]) {
      await page.setViewportSize({ width, height: 1000 });await page.goto(`${bench.base}/inbox?view=list`);
      const row = page.locator(`[data-request="${stale.id}"]`);
      await page.locator('.inbox-workspace').waitFor();
      await page.getByRole('radio', { name: 'List', exact: true }).click();
      if (width === 390 && await page.locator('.inbox-card-nav__back').isVisible()) await page.locator('.inbox-card-nav__back').click();
      if (state === 'before') await row.waitFor();else await row.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({ path: join(shots, `inbox-${state}-${theme}-${width}.png`), fullPage: true });
    }
  }
};
try {
  let page: Page | undefined;
  if (!apiOnly) {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
    page = await browser.newPage();page.on('pageerror', error => errors.push(String(error)));
    mkdirSync(shots, { recursive: true });await capture(page, 'before');
  }
  const revised = await call('revise', current, { questionId: card.id, revision: 1, document: {
    schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic restart plan', ask: 'Choose the next synthetic plan.', accepts: { text: true },
  } });
  assert.equal(revised.status, 200);assert.equal(revised.body.revision, 2);assert.equal(revised.body.asker.sessionId, old.id);
  const follow = await call('ask', current, { requestId: randomUUID(), question: 'Choose the synthetic follow-up.', follows: card.id });
  assert.equal(follow.status, 200);assert.equal(follow.body.follows, card.id);
  assert.equal((await call('cancel', fork, { questionId: card.id })).status, 403);
  assert.equal((await call('cancel', manager, { questionId: card.id, reason: 'Synthetic cleanup.' })).status, 403);
  const cancelled = await call('cancel', manager, { questionId: stale.id, reason: 'The asking conversation was archived.' });
  assert.equal(cancelled.status, 200);assert.equal(cancelled.body.closed.by, 'source-cancelled');
  assert.equal(cancelled.body.closed.closedBy.sessionId, manager.id);
  if (page) await capture(page, 'after');
  const sends: string[] = [];
  (bench.service as any).sendQuestionAnswer = async (target: string) => {
    sends.push(target);return { state: 'queued', transport: 'native-chat', receiptId: randomUUID(), code: null };
  };
  const latest = bench.service.attention.get(card.id);
  bench.service.attention.answer(card.id, { requestId: randomUUID(), revision: latest.revision, contentHash: latest.contentHash, route: 'tool-response', text: 'Use the synthetic first plan.' });
  await bench.service.questionAnswers.deliver(card.id);assert.deepEqual(sends, [current.id]);
  assert.equal((await call('mailbox', current, {})).body.unread[0].questionId, card.id);
  assert.equal((await call('cancel', current, { questionId: follow.body.id })).status, 200);
  assert.deepEqual(errors, []);
  console.error(`pass: restart edits and follow-up, fork refusal, audited stale close, live-asker refusal, current-id answer and mailbox${apiOnly ? '' : ', Inbox captures in both themes and widths'}.`);
} finally {
  await browser?.close();await bench.service.questionAnswers.shutdown();await bench.stop();
}
