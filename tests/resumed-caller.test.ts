import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { cardOwnerFixture } from './card-owner-fixture';
import { demoSnapshot } from '../server/demo';

process.env.MASTER_BOARD_NO_JOBS = '1';
process.env.MASTER_BOARD_PROOF_WAIT_MS = '40';

/** The real helper and a separate native parent process, with Hono requests over test IPC. */
async function helper(f: ReturnType<typeof cardOwnerFixture>, inherited: string, current = inherited) {
  const config = join(f.home, `helper-${randomUUID()}.json`);
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(f.service.inputCredential.file, 'utf8')), url: 'http://127.0.0.1:47899' }));
  const child = spawn(process.execPath, [resolve('tests/fixtures/caller-host.mjs'), f.home, config, inherited, current], {
    env: { ...process.env, HOME: f.home, CLAUDE_CONFIG_DIR: join(f.home, '.claude') },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  child.on('message', async (message: any) => {
    if (message.kind !== 'request') return;
    const response = await f.api.request(message.url, message.init);
    if (child.connected) child.send({ kind: 'response', id: message.id, status: response.status, body: await response.text() });
  });
  await once(child, 'message');
  assert.ok(child.stdout && child.stdin);
  const inputStream = child.stdin;
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  const pending = new Map<number, (value: any) => void>();
  lines.on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message.result); pending.delete(message.id); });
  return {
    pid: child.pid,
    rotate: async (sessionId: string) => {
      const rotated = once(child, 'message'); child.send({ kind: 'rotate', sessionId }); await rotated;
    },
    call: (name: string, input: unknown, toolUseId: string) => new Promise<any>((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('Synthetic MCP call timed out')); }, 5000);
      pending.set(id, result => { clearTimeout(timer); result.isError ? reject(Error(result.content[0].text)) : resolve(JSON.parse(result.content[0].text)); });
      inputStream.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: input, _meta: { 'claudecode/toolUseId': toolUseId } } }) + '\n');
    }),
    close: async () => {
      const exited = once(child, 'exit'); inputStream.end(); child.kill(); await exited; lines.close();
    },
  };
}

for (const newProcess of [false, true]) test(`resumed caller ${newProcess ? 'in a new native process' : 'in the existing native process'} reads its card and declares work`, async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  let client: Awaited<ReturnType<typeof helper>> | undefined;
  try {
    const desktop = f.metadata(old);
    const asked = await f.request('ask', old, { requestId: randomUUID(), question: 'Choose a synthetic plan.' });
    const card = f.service.attention.get(asked.body.id);
    client = await helper(f, old);
    const initial = { questionId: card.id, token: asked.body.token, waitSeconds: 0 };
    assert.equal((await client.call('board_await_answer', initial, 'initial-read')).status, 'pending');
    const previousPid = client.pid;
    if (newProcess) { await client.close(); client = undefined; client = await helper(f, old, current); assert.notEqual(client.pid, previousPid); }
    // Native resume adopts another id after MCP startup. The inherited environment cannot change.
    else await client.rotate(current);
    f.metadata(current, [old], { desktopId: desktop });
    const input = { questionId: card.id, waitSeconds: 0 };
    const proof = f.prove(current, 'board_await_answer', input);
    assert.equal((await client.call('board_await_answer', input, proof.toolUseId)).status, 'pending');
    const withToken = { ...input, token: asked.body.token };
    const tokenProof = f.prove(current, 'board_await_answer', withToken);
    assert.equal((await client.call('board_await_answer', withToken, tokenProof.toolUseId)).status, 'pending');

    const ticket = { requestId: randomUUID(), stakes: 'blocker', mode: 'design', subject: 'synthetic limit', title: 'Synthetic limit',
      ask: 'Keep this limit?', goal: 'Keep the sample available.', answerUse: 'Apply the selected limit.', competence: 'core:agent-loop',
      comesFrom: 'Keep the sample available.', standsNow: 'Review the synthetic limit.', waitSeconds: 0 };
    const askId = `toolu_${randomUUID()}`;
    const staged = await client.call('board_ask_ticket', ticket, askId);
    assert.equal(staged.status, 'verifying');
    f.prove(current, 'board_ask_ticket', ticket, askId); await f.service.inputDelivery.verify();
    assert.equal(f.service.attention.get(staged.questionId).asker.sessionId, `claude:${current}`);
    assert.equal((await client.call('board_await_answer', { questionId: staged.questionId, token: staged.token, waitSeconds: 0 }, `toolu_${randomUUID()}`)).status, 'pending');

    const task = f.store.createTask('Synthetic resumed work');
    f.service.snapshot = async () => ({ ...demoSnapshot(), tickets: [task], sessions: [{ id: `claude:${current}` } as any], inputRequests: [], threads: [] });
    const work = { action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: task.id };
    // The row arrives only after the call returns; no work is attributed before it exists.
    const workId = `toolu_${randomUUID()}`;
    const waiting = await client.call('board_work', work, workId);
    assert.equal(waiting.status, 'verifying'); assert.equal(f.service.work.list().length, 0);
    f.prove(current, 'board_work', work, workId); await f.service.workDelivery.verify();
    const receipt = await client.call('board_work', { action: 'receipt', requestId: work.requestId, token: waiting.token }, `toolu_${randomUUID()}`);
    assert.equal(receipt.status, 'applied'); assert.equal(receipt.receipt.assignment.sessionId, `claude:${current}`);
  } finally { await client?.close(); await f.close(); }
});

test('a corrected parent id cannot turn a resumed subagent into the card owner', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  let client: Awaited<ReturnType<typeof helper>> | undefined;
  try {
    const desktop = f.metadata(old), card = f.seed(old); f.metadata(current, [old], { desktopId: desktop });
    writeFileSync(join(f.project, `${current}.jsonl`), '\n');
    const folder = join(f.project, current, 'subagents');
    const { mkdirSync } = await import('node:fs'); mkdirSync(folder, { recursive: true });
    const input = { questionId: card.id, waitSeconds: 0 }, toolUseId = `toolu_${randomUUID()}`;
    writeFileSync(join(folder, 'agent-child.jsonl'), JSON.stringify({ type: 'assistant', sessionId: current, isSidechain: true, agentId: 'child',
      timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_await_answer', input }] } }) + '\n');
    client = await helper(f, old, current);
    await assert.rejects(client.call('board_await_answer', input, toolUseId), /QUESTION_OWNER/);
  } finally { await client?.close(); await f.close(); }
});

test('a terminal continuation reads its old card beyond the first 2 MB without a Desktop registry', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const asked = await f.request('ask', old, { requestId: randomUUID(), question: 'Choose a synthetic plan.' });
    const oldPath = join(f.project, `${old}.jsonl`), currentPath = join(f.project, `${current}.jsonl`);
    writeFileSync(currentPath, JSON.stringify({ type: 'user', sessionId: old, message: { content: 'x'.repeat(2 * 1024 * 1024) } }) + '\n');
    appendFileSync(currentPath, readFileSync(oldPath));
    rmSync(join(f.home, 'Library'), { recursive: true });
    const result = await f.request('poll', current, { questionId: asked.body.id });
    assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.body.id, asked.body.id);
    assert.equal(f.service.attention.get(asked.body.id).asker.sessionId, `claude:${old}`);
  } finally { await f.close(); }
});

test('the first await after resume waits for this exact call to flush', async () => {
  const f = cardOwnerFixture(), old = randomUUID(), current = randomUUID();
  try {
    const desktop = f.metadata(old), card = f.seed(old);
    f.metadata(current, [old], { desktopId: desktop });
    writeFileSync(join(f.project, `${current}.jsonl`), '\n');
    const identity = { provider: 'claude' as const, parentSessionId: current, toolUseId: `toolu_${randomUUID()}` };
    const input = { questionId: card.id };
    const timer = setTimeout(() => f.prove(current, 'board_await_answer', input, identity.toolUseId), 20);
    try { assert.equal((await f.request('poll', current, input, { identity })).status, 200); }
    finally { clearTimeout(timer); }
  } finally { await f.close(); }
});
