import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { AskSchema } from '../server/attention';
import { CARD_EXAMPLE, cardExampleHint } from '../server/card-example';

test('the example card is valid under every rule that posts a card', () => {
  assert.equal(AskSchema.safeParse({ requestId: randomUUID(), document: CARD_EXAMPLE }).success, true);
  assert.equal(CARD_EXAMPLE.options.length, 2);
});

test('a card the schema refuses gets the reason and the example; a valid card is not touched', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-card-example-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const server = serve({ fetch: createApi(service).fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const token = randomBytes(32).toString('hex');
    await writeFile(service.inputCredential.file, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token }));
    const post = (input: unknown) => fetch(`http://127.0.0.1:${address.port}/input-api/ask`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 't1' }, input }) });
    const bad = await post({ requestId: randomUUID(), question: 'x', document: { kind: 'fact', content: [] } });
    assert.equal(bad.status, 400);
    const body = await bad.json() as { error: string; code: string };
    assert.equal(body.code, 'INVALID_INPUT');
    assert.ok(body.error.endsWith(cardExampleHint()), 'the error ends with the example');
    assert.deepEqual(JSON.parse(body.error.slice(body.error.indexOf('document: ') + 10, -2)), CARD_EXAMPLE);
    // A valid card shape reaches the proof step, which refuses an unknown caller: no example text.
    const valid = await (await post({ requestId: randomUUID(), document: CARD_EXAMPLE })).json() as { error?: string; code?: string };
    assert.doesNotMatch(JSON.stringify(valid), /Smallest valid card/);
  } finally { server.close(); }
});

test('a ticket card refused for its fields does not get the board_ask_human example', async () => {
  const home = await mkdtemp(join(tmpdir(), 'board-card-example-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const server = serve({ fetch: createApi(service).fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const token = randomBytes(32).toString('hex');
    await writeFile(service.inputCredential.file, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token }));
    const response = await fetch(`http://127.0.0.1:${address.port}/input-api/ask`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: randomUUID(), toolUseId: 't1' }, input: { requestId: randomUUID(), ticket: { mode: 'understand' } } }) });
    assert.doesNotMatch(await response.text(), /Smallest valid card/);
  } finally { server.close(); }
});
