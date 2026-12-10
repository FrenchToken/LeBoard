import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

// node --import tsx scripts/chat-bench/run.ts --script scripts/e2e/resumed-caller.ts --no-write
// Real MCP helper, HTTP, Inbox answer, resume and collection. Synthetic data only; no native engine or job runs.
const home = process.env.CHAT_BENCH_HOME;
if (!home || process.env.HOME !== home || process.env.MASTER_BOARD_NO_JOBS !== '1') throw Error('Use the isolated chat bench.');
const { Bench } = await import('../chat-bench/server');
const bench = new Bench(home), dist = resolve(process.env.CHAT_BENCH_DIST!);
await bench.start(dist);
const old = bench.chat('caller-before', 'Synthetic caller before resume', 2);
const current = bench.chat('caller-after', 'Synthetic caller after resume', 2);
// Replace only this bench's artificial load-test registry with one valid Desktop conversation.
const registryRoot = join(home, 'Library/Application Support/Claude/claude-code-sessions');
rmSync(registryRoot, { recursive: true, force: true });
const registry = join(registryRoot, randomUUID(), randomUUID()), desktopId = `local_${randomUUID()}`;
mkdirSync(registry, { recursive: true });
const metadata = (nativeId: string, prior: string[]) => writeFileSync(join(registry, `${desktopId}.json`), JSON.stringify({
  sessionId: desktopId, cliSessionId: nativeId, priorCliSessionIds: prior, cwd: bench.directory, title: 'Synthetic resumed caller',
}));
metadata(old.nativeId, []);
const processFolder = join(home, '.claude/sessions'); mkdirSync(processFolder, { recursive: true });
const register = (sessionId: string) => writeFileSync(join(processFolder, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId }));
register(old.nativeId);
await bench.listen(dist);
bench.service.questionAnswers.notify = () => {};
bench.service.personalAgentAnswers.notify = () => {};
bench.service.inputCredential.initialize();
const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', bench.service.inputCredential.file], {
  env: { ...process.env, CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_CODE_SESSION_ID: old.nativeId }, stdio: ['pipe', 'pipe', 'pipe'],
});
const lines = createInterface({ input: helper.stdout });
const pending = new Map<number, (value: any) => void>(); let sequence = 0;
lines.on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id); });
const call = (name: string, input: unknown, toolUseId: string) => new Promise<any>((resolve, reject) => {
  const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('MCP call timed out')); }, 15_000);
  pending.set(id, result => { clearTimeout(timer); result.isError ? reject(Error(result.content[0].text)) : resolve(JSON.parse(result.content[0].text)); });
  helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input, _meta: { 'claudecode/toolUseId': toolUseId } } }) + '\n');
});
const proof = (chat: typeof old, name: string, input: unknown, id: string) => appendFileSync(chat.path, JSON.stringify({
  type: 'assistant', uuid: randomUUID(), sessionId: chat.nativeId, cwd: chat.directory, timestamp: new Date().toISOString(),
  message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] },
}) + '\n');
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  const input = { requestId: randomUUID(), waitSeconds: 0, document: { schema: 'board.question/1', format: 'open', purpose: 'decision',
    title: 'Synthetic resume decision', ask: 'Which sample should the resumed caller use?', accepts: { text: true } } };
  const askId = `toolu_${randomUUID()}`; proof(old, 'board_ask_human', input, askId);
  const asked = await call('board_ask_human', input, askId);
  assert.equal(asked.status, 'pending');
  register(current.nativeId); metadata(current.nativeId, [old.nativeId]);

  browser = await chromium.launch({ executablePath: process.env.CHAT_BENCH_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = []; page.on('pageerror', error => errors.push(String(error)));
  await page.goto(`${bench.base}/inbox/${encodeURIComponent(asked.questionId)}`);
  await page.locator('textarea.qform__text').fill('Use the synthetic first sample.');
  const [saved] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith(`/api/requests/${encodeURIComponent(asked.questionId)}/answer`) && response.request().method() === 'POST'),
    page.getByRole('button', { name: /^Send to/ }).first().click(),
  ]);
  assert.equal(saved.status(), 200);
  assert.equal(bench.service.attention.get(asked.questionId).answer?.collected, null);
  const awaitInput = { questionId: asked.questionId, waitSeconds: 0 }, awaitId = `toolu_${randomUUID()}`;
  const timer = setTimeout(() => proof(current, 'board_await_answer', awaitInput, awaitId), 1000);
  let received: any;
  try { received = await call('board_await_answer', awaitInput, awaitId); } finally { clearTimeout(timer); }
  assert.equal(received.status, 'answered'); assert.equal(received.answer, 'Use the synthetic first sample.');
  assert.equal(bench.service.attention.get(asked.questionId).answer?.collected?.evidence, 'tool-client');
  const settle = { settle: { questionId: asked.questionId, receiptId: received.receiptId, state: 'applied' } }, settleId = `toolu_${randomUUID()}`;
  proof(current, 'board_mailbox', settle, settleId);
  assert.equal((await call('board_mailbox', settle, settleId)).outcome.state, 'applied');
  await page.reload();
  assert.equal(bench.service.attention.get(asked.questionId).asker.sessionId, old.id);
  assert.deepEqual(errors, []);
  console.error('pass: Inbox answer collected and settled by the resumed caller through the real MCP helper.');
} finally {
  const exited = once(helper, 'exit'); helper.stdin.end(); helper.kill(); await exited; lines.close();
  await browser?.close(); await bench.stop();
}
