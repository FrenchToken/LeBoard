import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';
import { MANIFEST, NATIVE, REQUEST, THREAD, openAnswers, openArtifacts, openBoard, openService } from './send-crash-world';

/*
 * A message he sent stays accepted through a crash at any point. A real process runs to one point of the send on a disk
 * database and dies with SIGKILL. A new Board then opens the same file, as a restart does.
 */
const CHILD = join(import.meta.dirname, 'send-crash-child.ts');
function crash(scenario: string) {
  const home = mkdtempSync(join(tmpdir(), 'send-crash-'));
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--disable-warning=ExperimentalWarning', CHILD, scenario, home], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: home } });
  assert.equal(child.signal, 'SIGKILL', `it must die at its crash point (exit ${child.status}): ${child.stderr}`);
  return home;
}
const until = async (done: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!done()) { if (Date.now() > end) throw Error('Timed out'); await new Promise(wake => setTimeout(wake, 5)); } };
const settle = () => new Promise(done => setTimeout(done, 150));

for (const [scenario, where] of [
  ['requeue', 'between dropping a turn and requeueing its message'],
  ['before-engine', 'after its turn is recorded, before its engine starts'],
  ['queue-to-turn', 'between leaving the queue and writing its turn'],
] as const) {
  test(`a crash ${where}: the message is in the queue after the restart, and it runs once`, async () => {
    const home = crash(scenario), board = openBoard(home);
    try {
      const state = await board.chat.snapshot(THREAD);
      assert.deepEqual(state.queue.map(item => item.id), [REQUEST], 'the accepted message is still there');
      assert.equal(state.queue[0].sending, true);
      assert.equal((board.store.db.prepare('SELECT count(*) n FROM native_chat_turns').get() as { n: number }).n, 0, 'nothing ran, so no turn stays');
      board.chat.resumeSending();
      await until(() => board.runs.length === 1);
      await settle();
      assert.deepEqual(board.runs, [{ text: 'Accepted before the crash', requestId: REQUEST }], 'exactly once');
      assert.deepEqual((await board.chat.snapshot(THREAD)).queue, []);
    } finally { await board.chat.shutdown(); board.store.close(); rmSync(home, { recursive: true, force: true }); }
  });
}

test('a crash after the engine started is said as uncertain and is never run again', async () => {
  const home = crash('engine-started'), board = openBoard(home);
  try {
    const state = await board.chat.snapshot(THREAD);
    assert.equal(state.turn?.status, 'uncertain');
    assert.equal(state.turn?.text, 'Accepted before the crash', 'the message stays on screen');
    assert.deepEqual(state.queue, []);
    assert.equal((board.store.db.prepare('SELECT queued FROM native_chat_turns').get() as { queued: string | null }).queued, null, 'no copy of the message stays beside the turn');
    board.chat.resumeSending();
    await settle();
    assert.deepEqual(board.runs, [], 'the engine may have acted: no replay');
  } finally { await board.chat.shutdown(); board.store.close(); rmSync(home, { recursive: true, force: true }); }
});

for (const [scenario, where] of [
  ['answer-before-queue', 'before a card answer reaches the chat queue'],
  ['answer-after-queue', 'after a card answer reached the chat queue, before its receipt'],
] as const) {
  test(`a crash ${where}: it goes after the restart, and it runs once`, async () => {
    const home = crash(scenario), board = openBoard(home);
    const { answers } = openAnswers(board.store, async (target, text, requestId, humanAt) => {
      await board.chat.acceptAnswer(target, { requestId, text }, Date.parse(humanAt));
      return { state: 'queued', transport: 'native-chat', receiptId: requestId, code: null };
    });
    try {
      answers.start();
      board.chat.resumeSending();
      await until(() => board.runs.length === 1);
      await answers.shutdown();
      await settle();
      assert.equal(board.runs.length, 1, 'exactly once');
      assert.match(board.runs[0].text, /The first one/);
    } finally { await board.chat.shutdown(); board.store.close(); rmSync(home, { recursive: true, force: true }); }
  });
}

test('a Codex answer cut by a crash stays uncertain: its queue has no memory of a request', async () => {
  const home = mkdtempSync(join(tmpdir(), 'send-crash-')), store = new BoardStore(join(home, 'board.sqlite'));
  let sends = 0;
  const first = openAnswers(store, async () => { sends += 1; return { state: 'queued', transport: 'codex-queue', receiptId: 'r', code: null }; });
  try {
    const id = randomUUID(), question = first.attention.ask({ sessionId: `codex:${id}`, parent: id, toolUseId: 'synthetic', attribution: 'confirmed-transcript' }, { requestId: randomUUID(), question: 'Which one?' });
    first.attention.answer(question.id, { requestId: randomUUID(), revision: question.revision, contentHash: question.contentHash, route: 'tool-response', text: 'This one' });
    const row = store.db.prepare('SELECT payload FROM question_answer_deliveries WHERE question_id=?').get(question.id) as { payload: string };
    store.db.prepare('UPDATE question_answer_deliveries SET payload=?,owner_pid=NULL WHERE question_id=?').run(JSON.stringify({ ...JSON.parse(row.payload), state: 'sending' }), question.id);
    const again = openAnswers(store, async () => { sends += 1; return { state: 'queued', transport: 'codex-queue', receiptId: 'r', code: null }; });
    again.answers.start();
    await settle();
    assert.equal(sends, 0);
    assert.equal(again.answers.decorate(again.attention.get(question.id)).answer?.delivery?.state, 'uncertain');
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

/* A transport that took a request keeps it, whatever is available after the restart. */
test('a bridge took the answer and the Board crashed before its receipt: no bridge after the restart, and still no second send', async () => {
  const home = crash('bridge-before-receipt');
  const store = new BoardStore(join(home, 'board.sqlite')), service = openService(home, store);
  const sends: string[] = [];
  service.sessions = async () => [];
  service.bridge = { identity: async () => NATIVE, send: async () => { sends.push('bridge'); return { ok: true, message: 'Sent', receiptId: 'r' }; } };
  service.nativeChat.acceptAnswer = async (_target: string, input: { requestId: string }) => { sends.push('native-chat'); return { requestId: input.requestId }; };
  try {
    service.questionAnswers.start();
    const row = () => JSON.parse((store.db.prepare('SELECT payload FROM question_answer_deliveries').get() as { payload: string }).payload);
    await until(() => row().state !== 'pending' && row().state !== 'sending');
    assert.deepEqual(sends, [], 'the bridge may have sent it: nothing sends it again');
    assert.equal(row().state, 'uncertain', 'it says it is not confirmed');
    assert.equal(row().transport, 'bridge');
  } finally { await service.questionAnswers.shutdown(); await service.nativeChat.shutdown(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('a request a transport already took stays with it: a receipt from the bridge, or the chat that holds it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'send-crash-')), store = new BoardStore(join(home, 'board.sqlite')), service = openService(home, store);
  const sends: string[] = [], bridge = { id: 'bridge-1', source: 'happier', provider: 'claude', nativeId: NATIVE, capabilities: { send: true } };
  service.sessions = async () => [bridge];
  service.bridge = { identity: async () => NATIVE, send: async () => { sends.push('bridge'); return { ok: true, message: 'Sent', receiptId: 'r' }; } };
  const realAccept = service.nativeChat.acceptAnswer.bind(service.nativeChat);
  service.nativeChat.acceptAnswer = async (...args: unknown[]) => { sends.push('native-chat'); return realAccept(...args); };
  const send = (id: string, target = THREAD) => service.sendQuestionAnswer(target, 'The answer', id, new Date().toISOString());
  try {
    // A finished bridge send, then no bridge: it is delivered, under the same receipt.
    const delivered = randomUUID();
    store.claimSend(delivered, 'bridge-1', 'The answer');
    store.finishSend(delivered, { ok: true, message: 'Sent', receiptId: 'kept' });
    service.sessions = async () => [];
    assert.deepEqual(await send(delivered), { state: 'delivered', transport: 'bridge', receiptId: 'kept', code: null });
    // The chat holds it, and now a bridge is there: the bridge never sends it.
    const held = randomUUID();
    service.nativeChat.binding = () => ({ activated: true, settings: null, handoff: null, queue: [{ requestId: held, text: 'The answer' }] });
    service.sessions = async () => [bridge];
    assert.deepEqual(await send(held), { state: 'queued', transport: 'native-chat', receiptId: held, code: null });
    assert.deepEqual(sends, []);
  } finally { await service.nativeChat.shutdown(); store.close(); rmSync(home, { recursive: true, force: true }); }
});

for (const scenario of ['page-answer-before-queue', 'page-answer-before-claim'] as const) {
  test(`a crash in ${scenario}: the answer on the page goes after the restart, once, and a restart is no new act of his`, async () => {
    const home = crash(scenario), board = openBoard(home);
    const sends: { requestId: string; humanAt: number }[] = [];
    const { artifacts, service } = openArtifacts(board.store, home, { send: async (target, text, requestId, humanAt) => {
      sends.push({ requestId, humanAt });
      await board.chat.acceptAnswer(`${target.provider}:${target.nativeId}`, { requestId, text }, humanAt);
      return { state: 'queued', transport: 'native-chat', receiptId: requestId };
    } });
    try {
      artifacts.register(MANIFEST, home);
      const before = Date.now();
      await service.resumeDeliveries();
      assert.equal(sends.length, 1);
      assert.ok(sends[0].humanAt <= before, 'the time of his act stays the old one');
      await until(() => board.runs.length === 1);
      await service.resumeDeliveries();
      await settle();
      assert.equal(sends.length, 1, 'a second restart sends nothing');
      assert.equal(board.runs.length, 1, 'exactly once');
      const attempt = artifacts.attempts(MANIFEST.id)[0];
      assert.equal(attempt.delivery?.requestId, sends[0].requestId);
    } finally { await board.chat.shutdown(); board.store.close(); rmSync(home, { recursive: true, force: true }); }
  });
}

test('a note he asked the agent about, cut off before it went, goes after the restart, once; an old one says it did not go; Codex is not replayed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'send-crash-')), path = join(home, 'board.sqlite');
  const runtime = { home, dataDir: home, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(home, 'learning'), memoryRoot: join(home, 'memory') } } };
  const page = (provider: string) => ({ id: 'page', title: 'A page', latest: { version: 1 }, creator: { provider, sessionId: NATIVE } });
  const ask = (service: BoardService, pageId: string) => service.pageNotes.create(pageId, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Explain it', askAgent: true }, { kind: 'owner' });
  // The note row is written and the Board stops there: this is the state a crash leaves.
  let store = new BoardStore(path);
  let service = new BoardService(runtime as never, store);
  const recent = ask(service, 'page'), codex = ask(service, 'codex-page'), old = ask(service, 'page'), gone = ask(service, 'gone');
  store.db.prepare('UPDATE page_notes SET created_at=?,asked_at=NULL WHERE id=?').run(new Date(Date.now() - 25 * 3_600_000).toISOString(), old.id);
  store.close();
  store = new BoardStore(path);
  service = new BoardService(runtime as never, store);
  const sends: { target: string; requestId: string; humanAt: string | null }[] = [];
  (service.pages as unknown as { get: (id: string) => unknown }).get = id => { if (id === 'gone') throw Error('No such page'); return page(id === 'codex-page' ? 'codex' : 'claude'); };
  (service as unknown as { sendQuestionAnswer: (target: string, text: string, requestId: string, humanAt: string | null) => Promise<unknown> }).sendQuestionAnswer = async (target, _text, requestId, humanAt) => { sends.push({ target, requestId, humanAt }); return { state: 'queued', transport: 'native-chat', receiptId: requestId, code: null }; };
  try {
    await service.resumePageNotes();
    assert.deepEqual(sends, [{ target: THREAD, requestId: recent.id, humanAt: recent.createdAt }], 'with the time of his act, not of the restart');
    assert.equal(service.pageNotes.get(recent.id).delivery?.state, 'queued');
    assert.equal(service.pageNotes.get(codex.id).delivery?.state, 'uncertain', 'said, not replayed');
    // Never "Sending…" for ever: he reads that it did not go, and he can ask the agent himself.
    assert.deepEqual([service.pageNotes.get(old.id).delivery?.state, service.pageNotes.get(old.id).delivery?.code], ['blocked', 'NOTE_SEND_INTERRUPTED'], 'an old note is not sent at a restart, and it says so');
    assert.equal(service.pageNotes.get(gone.id).delivery?.state, 'blocked', 'a note whose page is gone says so too');
    assert.deepEqual(service.pageNotes.undelivered(), [], 'no note is left on its way with nothing on its way');
    for (const messages of [en, fr]) assert.ok(!/[A-Z]{3,}_/.test(messages.pageNotes.delivery('blocked', 'NOTE_SEND_INTERRUPTED')), 'in words');
    await service.resumePageNotes();
    assert.equal(sends.length, 1, 'a second restart sends nothing');
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
