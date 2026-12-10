import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { queueCodexAnswer } from '../server/codex-answer-queue';
import { NativeRpcError } from '../server/native-rpc';

function fixture(options: { active?: boolean; probeError?: boolean; steer?: () => unknown } = {}) {
  const threadId = randomUUID(), turnId = randomUUID(), requestId = randomUUID(), calls: { method: string; params: any }[] = [];
  let closed = 0;
  const run = () => queueCodexAnswer('/synthetic', `codex:${threadId}`, 'Synthetic saved answer', requestId, () => ({
    initialize: async () => {}, close: async () => { closed++; },
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/read') {
        if (options.probeError) throw new NativeRpcError('NATIVE_RPC_REFUSED', 'Unsupported method');
        return { thread: { id: threadId, status: { type: options.active === false ? 'idle' : 'active' } } };
      }
      if (method === 'thread/turns/list') return { data: [{ id: turnId, status: 'inProgress' }] };
      if (method === 'turn/steer') return options.steer ? options.steer() : { turnId };
      if (method === 'thread/queue/add') return { queuedSubmission: { id: 'synthetic-queue', clientUserMessageId: requestId } };
      throw Error('Unexpected method');
    },
  }));
  return { threadId, turnId, requestId, calls, run, closed: () => closed };
}

test('Codex steers the active turn using its expected ID and the same client message ID', async () => {
  const f = fixture(), result = await f.run();
  assert.deepEqual(result, { state: 'delivered', transport: 'in-turn', receiptId: f.turnId, code: 'ANSWER_DELIVERED_IN_TURN' });
  assert.deepEqual(f.calls, [
    { method: 'thread/read', params: { threadId: f.threadId } },
    { method: 'thread/turns/list', params: { threadId: f.threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' } },
    { method: 'turn/steer', params: { threadId: f.threadId, expectedTurnId: f.turnId, clientUserMessageId: f.requestId,
      input: [{ type: 'text', text: 'Synthetic saved answer', text_elements: [] }] } },
  ]);
  assert.equal(f.closed(), 1);
});

test('idle, unsupported and refused steering fall back to the durable queue', async () => {
  for (const options of [{ active: false }, { probeError: true }, { steer: () => { throw new NativeRpcError('NATIVE_RPC_REFUSED', 'Active turn changed'); } }]) {
    const f = fixture(options), result = await f.run();
    assert.equal(result.state, 'queued');assert.equal(result.transport, 'codex-queue');
    assert.equal(f.calls.at(-1)!.method, 'thread/queue/add');assert.equal(f.calls.at(-1)!.params.clientUserMessageId, f.requestId);
    assert.equal(f.calls.some(call => /resume|start/.test(call.method)), false);
  }
});

test('a lost or mismatched steer receipt never queues a second copy', async () => {
  for (const steer of [() => { throw new NativeRpcError('NATIVE_RPC_TIMEOUT'); }, () => { throw Error('Connection lost'); }, () => ({ turnId: 'other-turn' }), () => ({})]) {
    const f = fixture({ steer }), result = await f.run();
    assert.deepEqual(result, { state: 'uncertain', transport: 'in-turn', receiptId: null, code: 'ANSWER_STEER_UNCONFIRMED' });
    assert.equal(f.calls.at(-1)!.method, 'turn/steer');assert.equal(f.calls.some(call => call.method === 'thread/queue/add'), false);
    assert.equal(f.closed(), 1);
  }
});
