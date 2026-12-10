import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { Bench } from '../chat-bench/server';

/*
 * A synthetic busy Claude turn receives an Inbox answer through the real Python hook.
 * No provider process, private content or live Board is used.
 * node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/answers-in-turn.ts --no-write
 * --api-only checks the same server scenario in process; --shots <directory> keeps both themes and widths.
 */
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench.');
const args = process.argv.slice(2), apiOnly = args.includes('--api-only'), at = args.indexOf('--shots');
const shots = resolve(at >= 0 ? args[at + 1] : join('output/playwright', 'answers-in-turn'));
const bench = new Bench(home), dist = resolve(process.env.CHAT_BENCH_DIST!);
await bench.start(dist);
const chat = bench.chat('busy-answer', 'Synthetic busy agent', 2);
await bench.listen(dist, apiOnly);
bench.service.questionAnswers.notify = () => {};
bench.service.personalAgentAnswers.notify = () => {};
bench.service.inputCredential.initialize();
const token = JSON.parse(readFileSync(bench.service.inputCredential.file, 'utf8')).token;
const body = { provider: 'claude', sessionId: chat.nativeId, transcriptPath: chat.path };
const fresh = async () => {
  const response = await bench.request('/input-api/answers/fresh', { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
  }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);return response.json() as Promise<{ answers: { questionId: string;offerId:string;kind:'answer' }[]; context: string }>;
};
const hook = () => new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
  const child = spawn('python3', [resolve('scripts/hooks/board-answers.py')], {
    env: { ...process.env, MASTER_BOARD_INPUT_TOOL: bench.service.inputCredential.file, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; });child.stderr.on('data', data => { stderr += data; });
  child.once('error', reject);child.once('close', code => done({ code, stdout, stderr }));
  child.stdin.end(JSON.stringify({ hook_event_name: 'PostToolUse', session_id: chat.nativeId, transcript_path: chat.path }));
});
let browser: Browser | undefined;
const errors: string[] = [];
try {
  const currentRequest = randomUUID(), waiting = bench.nextTurn();
  await bench.service.nativeChat.accept(chat.id, { requestId: currentRequest, text: 'Continue the synthetic work.' });
  const current = await waiting;current.tool('running', 'Read the synthetic file');
  const caller = { sessionId: chat.id, parent: chat.nativeId, toolUseId: 'toolu_synthetic_answer', attribution: 'confirmed-transcript' as const };
  const q = bench.service.attention.ask(caller, { requestId: randomUUID(), document: {
    schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Synthetic busy answer',
    ask: 'Which synthetic setting should be used?', accepts: { text: true },
  } });
  const saved = bench.service.attention.answer(q.id, { requestId: randomUUID(), revision: q.revision,
    contentHash: q.contentHash, route: 'tool-response', text: 'Use the synthetic setting.' });
  await bench.service.questionAnswers.deliver(q.id);
  assert.equal(bench.service.questionAnswers.read(q.id)!.state, 'queued');
  const capture = async (page: Page, state: string) => {
    for (const theme of ['light', 'dark']) {
      await page.addInitScript(value => localStorage.setItem('master-board.theme', value), theme);
      for (const width of [1440, 420]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${bench.base}/inbox/${encodeURIComponent(q.id)}?tab=answered`);
        await page.locator(state === 'before' ? '.qdest--chatWaits, .qdest--chatQueued' : '.qdest--read').first().waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await page.screenshot({ path: join(shots, `inbox-${state}-${theme}-${width}.png`), fullPage: true });
      }
    }
  };
  let page: Page | undefined;
  if (!apiOnly) {
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM,
      args: ['--use-mock-keychain', '--password-store=basic', '--no-first-run'] });
    page = await browser.newPage();page.on('pageerror', error => errors.push(String(error)));
    mkdirSync(shots, { recursive: true });await capture(page, 'before');
  }
  let context: string;
  if (apiOnly) {const offered=await fresh();assert.equal(offered.answers[0].questionId,q.id);context=offered.context;}
  else {
    const result = await hook();assert.equal(result.code, 0);assert.equal(result.stderr, '');
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    assert.equal(output.hookEventName, 'PostToolUse');assert.ok(output.additionalContext.includes(saved.answer!.rendered));
    assert.ok(output.additionalContext.includes(q.id));assert.ok(output.additionalContext.includes('board_mailbox settle'));
    context=output.additionalContext;
  }
  assert.equal(bench.service.questionAnswers.read(q.id)!.state,'queued');
  assert.equal(bench.service.attention.get(q.id).answer!.collected,null);
  assert.deepEqual(await fresh(),{answers:[],context:''},'an ack alone never collects; an open offer does not repeat');
  // The synthetic Claude runtime persists the hook output, as Claude Code does after the hook exits.
  appendFileSync(chat.path,JSON.stringify({type:'attachment',attachment:{type:'hook_additional_context',hookEvent:'PostToolUse',content:context}})+'\n');
  await bench.service.questionAnswers.sweepOffers();
  const delivery = bench.service.questionAnswers.read(q.id)!;
  assert.deepEqual([delivery.state, delivery.transport, delivery.code], ['delivered', 'in-turn', 'ANSWER_DELIVERED_IN_TURN']);
  assert.equal(bench.service.nativeChat.knows(chat.id, saved.answer!.requestId), false);
  assert.deepEqual(await fresh(), { answers: [], context: '' });
  assert.equal(bench.turns.length, 1, 'the original turn still owns the work');
  current.tool('completed', 'Read the synthetic file');current.token('Applied the synthetic saved answer.');
  bench.service.attention.settleAnswer(q.id, caller, { receiptId: saved.answer!.requestId, state: 'applied' });
  if (page) await capture(page, 'after');
  assert.deepEqual(errors, []);
  console.error(`pass: busy synthetic turn, once-only offer, transcript proof, removed queue copy, settlement${apiOnly ? ' (API only; Python HTTP and browser not exercised)' : ', Python HTTP and eight Inbox captures'}.`);
} finally { await browser?.close();await bench.service.questionAnswers.shutdown();await bench.stop(); }
