import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AttentionStore, AttentionError, type Caller } from '../server/attention';
import { InputDelivery, VERIFICATION_MS } from '../server/input-delivery';
import type { ToolIdentity } from '../server/native-inputs';

const parent = '10000000-0000-4000-8000-000000000001';
const identity = (toolUseId: string): ToolIdentity => ({ provider: 'claude', parentSessionId: parent, toolUseId });
const owner = (child: string, toolUseId: string): Caller => ({ sessionId: `claude:${parent}:agent:${child}`, parent, toolUseId, attribution: 'confirmed-transcript' });
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'input-delivery-'));
  const path = join(home, 'board.sqlite'), proofs = new Map<string, Caller>();
  let time = Date.parse('2026-10-24T15:00:00Z');
  const options = { now: () => time, autoStart: false, confirm: async (_home: string, who: ToolIdentity) => {
    const proof = proofs.get(who.toolUseId);
    if (!proof) throw new AttentionError('UNCONFIRMED_CALLER');
    return proof;
  } };
  let db = new DatabaseSync(path), store = new AttentionStore(db), delivery = new InputDelivery(home, store, options);
  return {
    get db() { return db; }, get store() { return store; }, get delivery() { return delivery; },
    prove(call: string, child = 'a') { proofs.set(call, owner(child, call)); },
    advance(ms: number) { time += ms; },
    restart(automatic = false) { delivery.stop(); db.close(); db = new DatabaseSync(path); store = new AttentionStore(db); delivery = new InputDelivery(home, store, { ...options, autoStart: automatic }); },
    async close() { delivery.stop(); db.close(); await rm(home, { recursive: true, force: true }); },
  };
}
const question = () => ({ requestId: randomUUID(), question: 'Which retention period?' });

test('deferred publication keeps question and token out of public data until exact owner proof', async () => {
  const f = await fixture();
  try {
    const q = question(), pending = await f.delivery.ask(identity('ask-a'), q);
    assert.equal('status' in pending && pending.status, 'verifying');
    assert.ok('token' in pending && pending.token);
    const token = (pending as { token: string }).token;
    assert.equal(f.store.list().length, 0);
    assert.throws(() => f.store.get(pending.id), /REQUEST_NOT_FOUND/);
    assert.equal((await f.delivery.authorize(pending.id, identity('poll-a'), token) as any).status, 'verifying');
    assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM input_capabilities').all()).includes(token));
    f.prove('ask-a'); await f.delivery.verify();
    const confirmed = await f.delivery.authorize(pending.id, identity('poll-a'), token) as Caller;
    assert.equal(confirmed.sessionId, owner('a', 'ask-a').sessionId);
    assert.equal(f.store.list().length, 1);
    assert.ok(!JSON.stringify(f.store.list()).includes(token));
    f.prove('poll-b', 'b');
    await assert.rejects(f.delivery.authorize(pending.id, identity('poll-b')), /QUESTION_OWNER/);
    await assert.rejects(f.delivery.authorize(pending.id, identity('poll-a'), 'wrong'), /QUESTION_TOKEN/);
    const current = f.store.get(pending.id);
    f.store.answer(current.id, { requestId: randomUUID(), revision: current.revision, contentHash: current.contentHash, route: 'tool-response', text: 'Seven days' });
    f.restart();
    const resumed = await f.delivery.authorize(current.id, identity('new-call-no-row'), token) as Caller;
    assert.equal(f.store.collect(current.id, resumed, f.store.get(current.id).answer!.requestId).answer?.rendered, 'Seven days');
    await assert.rejects(f.delivery.authorize(current.id, identity('poll-b')), /QUESTION_OWNER/);
  } finally { await f.close(); }
});

test('lost response recovery binds every provisional token to original owner and unchanged content', async () => {
  const f = await fixture();
  try {
    const q = question(), first = await f.delivery.ask(identity('ask-a'), q);
    const recovery = await f.delivery.ask(identity('retry-a'), q) as any;
    const sibling = await f.delivery.ask(identity('retry-b'), q) as any;
    assert.equal(first.id, recovery.id); assert.equal(first.id, sibling.id);
    assert.notEqual((first as any).token, recovery.token);
    assert.equal(sibling.status, 'verifying');
    f.prove('legacy-b', 'b');
    await assert.rejects(f.delivery.askLegacy(identity('legacy-b'), q), /UNCONFIRMED_CALLER/);
    assert.equal(f.store.list().length, 0);
    await assert.rejects(f.delivery.ask(identity('changed'), { ...q, question: 'Changed content' }), /QUESTION_CONFLICT/);
    f.restart();
    f.prove('ask-a'); f.prove('retry-a'); f.prove('retry-b', 'b');
    await f.delivery.verify();
    assert.equal((await f.delivery.authorize(first.id, identity('later-a'), recovery.token) as Caller).sessionId, owner('a', 'ask-a').sessionId);
    await assert.rejects(f.delivery.authorize(first.id, identity('later-b'), sibling.token), /QUESTION_OWNER/);
    assert.equal(f.store.list().length, 1);
    assert.equal(f.delivery.incidents()[0].cause, 'UNCONFIRMED_CALLER');
    assert.equal(f.delivery.undelivered().length, 0, 'the card exists, so Owner sees no delivery error');
    const other = await f.delivery.ask(identity('other-a'), question()) as any;
    await assert.rejects(f.delivery.authorize(other.id, identity('later-a'), recovery.token), /QUESTION_TOKEN/);
  } finally { await f.close(); }
});

test('expiry survives restart, deduplicates failed calls, and cannot publish a late proof', async () => {
  const f = await fixture();
  try {
    const q = question(), first = await f.delivery.ask(identity('a1'), q) as any;
    await f.delivery.ask(identity('a2'), q); await f.delivery.ask(identity('a3'), q);
    f.advance(VERIFICATION_MS - 1); f.restart(); await f.delivery.verify();
    assert.equal(f.delivery.incidents().length, 0);
    f.advance(1); await f.delivery.verify();
    assert.equal(f.store.list().length, 0);
    assert.equal(f.delivery.incidents().length, 1);
    assert.equal(f.delivery.incidents()[0].attempts, 3);
    assert.equal(f.delivery.incidents()[0].declaredSession, `claude:${parent}`);
    assert.equal(f.delivery.incidents()[0].cause, 'VERIFICATION_EXPIRED');
    assert.equal(f.delivery.undelivered().length, 1, 'a question that never reached the Board stays visible');
    f.prove('a1'); f.restart(); await f.delivery.verify();
    assert.equal((await f.delivery.authorize(first.id, identity('later'), first.token) as any).status, 'delivery-failed');
    assert.equal((await f.delivery.ask(identity('a1'), q) as any).status, 'delivery-failed');
    assert.equal(f.delivery.incidents()[0].attempts, 3);
    assert.equal(f.store.list().length, 0);
  } finally { await f.close(); }
});

test('restart resumes deferred verification without a browser request or another MCP call', async () => {
  const f = await fixture();
  try {
    const pending = await f.delivery.ask(identity('ask-a'), question());
    f.prove('ask-a'); f.restart(true);
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(f.store.get(pending.id).asker.sessionId, owner('a', 'ask-a').sessionId);
  } finally { await f.close(); }
});

test('legacy callers keep exact transcript authorization, with no fallback from a bad token', async () => {
  const f = await fixture();
  try {
    const input = question(), legacy = f.store.ask(owner('a', 'original'), input);
    f.prove('existing-a');
    assert.equal((await f.delivery.authorize(legacy.id, identity('existing-a')) as Caller).sessionId, legacy.asker.sessionId);
    await assert.rejects(f.delivery.authorize(legacy.id, identity('existing-a'), 'invalid'), /QUESTION_TOKEN/);
    const retried = await f.delivery.ask(identity('existing-a'), input);
    assert.equal(retried.id, legacy.id); assert.ok('answer' in retried);
    await assert.rejects(f.delivery.authorize(legacy.id, identity('unconfirmed')), /UNCONFIRMED_CALLER/);
    assert.equal(f.delivery.incidents()[0].cause, 'UNCONFIRMED_CALLER');
    const lost = question();
    await assert.rejects(f.delivery.askLegacy(identity('old-helper-no-row'), lost), /UNCONFIRMED_CALLER/);
    f.prove('old-helper-no-row'); await f.delivery.verify();
    assert.throws(() => f.store.get(`input:${lost.requestId}`), /REQUEST_NOT_FOUND/);
    const old = await f.delivery.askLegacy(identity('old-helper-no-row'), lost);
    assert.equal(old.id, `input:${lost.requestId}`); assert.ok(!('token' in old));
  } finally { await f.close(); }
});

test('question publication and durable ownership are in the same SQLite transaction', async () => {
  const f = await fixture();
  try {
    assert.throws(() => f.store.ask(owner('a', 'original'), question(), () => { throw Error('simulated crash'); }), /simulated crash/);
    assert.equal(f.store.list().length, 0);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM input_revisions').get()?.n, 0);
  } finally { await f.close(); }
});
