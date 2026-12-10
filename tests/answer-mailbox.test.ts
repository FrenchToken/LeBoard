import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { AttentionStore, type Caller } from '../server/attention';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

const parent = '1ad6dc0b-2ab0-45d8-91b5-649bda9c3936', other = '2bd6dc0b-2ab0-45d8-91b5-649bda9c3937';
const asker: Caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_1', attribution: 'confirmed-transcript' };
const stranger: Caller = { sessionId: `claude:${other}`, parent: other, toolUseId: 'toolu_2', attribution: 'confirmed-transcript' };
const answered = (store: AttentionStore, question: string) => {
  const q = store.ask(asker, { requestId: randomUUID(), question });
  return store.answer(q.id, { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response', text: `Answer to ${question}` });
};

test('an answer waits in the asker\'s mailbox; reading collects it once; only settling closes it', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const first = answered(store, 'First?');
    assert.equal(store.unreadCount(asker.sessionId), 1, 'the next Board call can say so, with no question token');
    assert.equal(store.unreadCount(stranger.sessionId), 0, 'another agent has no such mail');

    const read = store.mailbox(asker);
    assert.deepEqual(read.unread.map(mail => mail.questionId), [first.id]);
    assert.equal(read.unread[0].answer, 'Answer to First?');
    assert.deepEqual(store.get(first.id).answer!.collected?.evidence, 'mailbox');
    assert.equal(store.unreadCount(asker.sessionId), 0);

    const again = store.mailbox(asker);
    assert.deepEqual(again.unread, [], 'reading twice delivers once');
    assert.deepEqual(again.unsettled.map(mail => mail.questionId), [first.id], 'read is not acted on: it stays open');
    assert.equal(store.get(first.id).answer!.outcome, undefined);

    const receiptId = first.answer!.requestId;
    assert.throws(() => store.settleAnswer(first.id, stranger, { receiptId, state: 'applied' }), 'another agent cannot settle it');
    assert.throws(() => store.settleAnswer(first.id, asker, { receiptId: randomUUID(), state: 'applied' }), /ANSWER_NOT_FOUND/);
    const settled = store.settleAnswer(first.id, asker, { receiptId, state: 'not-needed', note: ' I had already passed this step. ' });
    assert.deepEqual([settled.answer!.outcome?.state, settled.answer!.outcome?.note], ['not-needed', 'I had already passed this step.']);
    assert.equal(store.settleAnswer(first.id, asker, { receiptId, state: 'not-needed' }).answer!.outcome?.note, 'I had already passed this step.', 'the same outcome again changes nothing');
    assert.throws(() => store.settleAnswer(first.id, asker, { receiptId, state: 'applied' }), /ANSWER_ALREADY_SETTLED/);
    assert.deepEqual(store.mailbox(asker).unsettled, []);
  } finally { db.close(); }
});

test('settling without reading first still records that the agent had the answer', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const q = answered(store, 'Second?');
    const settled = store.settleAnswer(q.id, asker, { receiptId: q.answer!.requestId, state: 'applied' });
    assert.equal(settled.answer!.collected?.evidence, 'mailbox');
    assert.equal(store.unreadCount(asker.sessionId), 0);
  } finally { db.close(); }
});

test('a new blocker rings once; participation, cards already known and native-only cards stay silent', async () => {
  const { newBlockers } = await import('../src/lib/attention');
  const card = (id: string, extra: object) => ({ id, askedAt: '2026-11-01T10:00:00Z', kind: 'question', origin: 'tool', closed: null, answer: null, routes: [{ kind: 'tool-response', target: null, available: true }], text: 'A?', ...extra }) as never;
  const known = new Set<string>(['old']);
  const blocker = card('new', { document: { purpose: 'decision' } }), learning = card('learn', { document: { purpose: 'practice' } }), old = card('old', { document: { purpose: 'decision' } });
  assert.deepEqual(newBlockers([blocker, learning, old], known).map((r: { id: string }) => r.id), ['new']);
  assert.deepEqual(newBlockers([blocker, learning, old], known), [], 'it rings once');
});

test('real MCP helper: an agent that lost its token learns of the answer on its next Board call, reads it and settles it', { timeout: 20_000 }, async () => {
  const session = '30000000-0000-4000-8000-000000000003';
  const home = await mkdtemp(join(tmpdir(), 'board-mailbox-')), store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, config: { sessionRoots: [] }, demo: false, port: 0 }, store);
  const server = serve({ fetch: createApi(service).fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  service.runtime.port = address.port;
  await writeFile(service.inputCredential.file, JSON.stringify({ url: `http://127.0.0.1:${address.port}`, token: randomBytes(32).toString('hex') }));
  const project = join(home, '.claude/projects/synthetic'), path = join(project, `${session}.jsonl`);
  await mkdir(project, { recursive: true });
  const rows: string[] = [];
  const logCall = async (id: string, name: string, input: unknown = {}) => {
    rows.push(JSON.stringify({ type: 'assistant', uuid: `a-${id}`, sessionId: session, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id, name: `mcp__master_board__${name}`, input }] } }));
    await writeFile(path, rows.join('\n') + '\n');
  };
  const helper = spawn(process.execPath, [resolve('scripts/human-input.mjs'), '--config', service.inputCredential.file], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: session }, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map<number, (response: { result: { isError?: boolean; content: { text: string }[]; tools?: { name: string }[] } }) => void>();
  createInterface({ input: helper.stdout }).on('line', line => { const response = JSON.parse(line); pending.get(response.id)?.(response); });
  let sequence = 0;
  const rpc = (method: string, params: unknown) => new Promise<{ isError?: boolean; content: { text: string }[]; tools?: { name: string }[] }>((done, reject) => {
    const id = ++sequence, timer = setTimeout(() => reject(Error('MCP did not return')), 8000);
    pending.set(id, response => { clearTimeout(timer); done(response.result); });
    helper.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name: string, args: unknown, id: string) => {
    await logCall(id, name, args);
    const result = await rpc('tools/call', { name, arguments: args, _meta: { 'claudecode/toolUseId': id } });
    if (result.isError) throw Error(result.content[0].text);
    return result;
  };
  try {
    assert.ok((await rpc('tools/list', {})).tools?.some(tool => tool.name === 'board_mailbox'));
    const asked = JSON.parse((await call('board_ask_human', { requestId: randomUUID(), question: 'Merge the synthetic change?', waitSeconds: 0 }, 'ask-1')).content[0].text);
    if (asked.status === 'verifying') await service.inputDelivery.verify();
    const card = service.attention.list()[0];
    const receipt = service.attention.answer(card.id, { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text: 'Yes, merge it.' }).answer!.requestId;

    // Another Board call, with no token and no question id: its result carries the notice.
    const other = await call('board_knowledge_changes', {}, 'other-1');
    assert.match(other.content.at(-1)!.text, /answered 1 of your cards.*board_mailbox/);

    const read = JSON.parse((await call('board_mailbox', {}, 'mail-1')).content[0].text);
    assert.equal(read.unread[0].answer, 'Yes, merge it.');
    assert.equal(read.unread[0].receiptId, receipt);
    assert.deepEqual(JSON.parse((await call('board_mailbox', {}, 'mail-2')).content[0].text).unread, [], 'reading twice delivers once');
    const settled = JSON.parse((await call('board_mailbox', { settle: { questionId: card.id, receiptId: receipt, state: 'applied', note: 'Merged.' } }, 'mail-3')).content[0].text);
    assert.equal(settled.outcome.state, 'applied');
    assert.equal(service.attention.get(card.id).answer!.outcome?.note, 'Merged.');

    // #605: card form-feedback is replaced by output votes and read via board_examples (no mailbox notice).
    service.outputVotes.record({ kind: 'card', id: card.id, version: String(card.revision), vote: 'up', word: 'concret' });
    const examples = JSON.parse((await call('board_examples', { kind: 'card' }, 'ex-1')).content[0].text);
    assert.deepEqual(examples.counts, { up: 1, down: 0 });
    assert.equal(examples.examples.length, 1);
    assert.equal(examples.examples[0].word, 'concret');
  } finally {
    helper.kill(); server.close(); store.close(); await rm(home, { recursive: true, force: true });
  }
});
