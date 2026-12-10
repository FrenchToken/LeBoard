import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { NativeChat } from '../server/native-chat';
import { historyRevision } from '../server/native-history-revision';
import { PersonalAgentError, PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { canWrite, chatReason, outgoingMessages, stoppedForHolder, waitText, type Entry } from '../src/lib/nativeChat';
import { en } from '../src/i18n/en';
import { fr } from '../src/i18n/fr';

/*
 * The rule (Owner, 2/11): a message sent from the Board always goes. These tests use real fake processes in a temporary
 * home: scripts/chat-bench/fake-holder.mjs ends the way the real Claude Code process does, cost record included.
 */
interface Holder { child: ChildProcess; up: () => boolean; log: () => string; status: (state: string) => void }

function fixture(store = new BoardStore(':memory:'), home = mkdtempSync(join(tmpdir(), 'send-goes-')), nativeId = randomUUID()) {
  const id = `claude:${nativeId}`, path = join(home, `${nativeId}.jsonl`);
  mkdirSync(join(home, '.claude/sessions'), { recursive: true });
  writeFileSync(path, '{"type":"user"}\n', { flag: 'a' });
  const runs: { text: string; requestId: string; holderUp: boolean; input: { onPid: (pid: number) => void; onText: (text: string) => void }; end: (status?: 'completed' | 'interrupted') => void; fail: (error: Error) => void }[] = [];
  const state = { holder: null as Holder | null, terminal: false, ownerDelay: 0, returnsAfter: Infinity, ownerReads: 0, running: 0, most: 0, blocked: false };
  const holderUp = () => Boolean(state.holder?.up());
  const makeChat = () => new NativeChat(store.db, { home, dataDir: home, demo: false, port: 0, config: {} } as never, { desktop: async () => null } as never, {
    reference: async () => ({ session: { id, nativeId, provider: 'claude', directory: home }, path }) as never,
    settings: async () => ({ sandbox: 'read-only', claudePermission: 'default' }),
    owner: async (_provider: string, _id: string, pids: Set<number>) => {
      if (state.ownerDelay) await new Promise(done => setTimeout(done, state.ownerDelay));
      state.ownerReads += 1;
      if (state.terminal) return { owner: 'terminal', reason: 'NATIVE_OWNED_ELSEWHERE', pids: [4242] };
      // A process that comes back after the release was proven: the last check before the engine sees it.
      if (holderUp() || state.ownerReads > state.returnsAfter) return { owner: 'desktop', reason: 'NATIVE_OWNED_ELSEWHERE', pids: state.holder ? [state.holder.child.pid!] : [] };
      return { owner: pids.size ? 'board' : 'none', reason: null, pids: [...pids] };
    },
    openTerminal: async () => ({ outcome: 'opened', code: 'x' }), retained: () => undefined, blocked: () => state.blocked, waitRetryMs: 30,
  } as never, input => new Promise((done, fail) => {
    state.running += 1; state.most = Math.max(state.most, state.running);
    const run = { text: input.text, requestId: input.requestId, holderUp: holderUp(), input, end: (status: 'completed' | 'interrupted' = 'completed') => { state.running -= 1; done({ status }); }, fail: (error: Error) => { state.running -= 1; fail(error); } };
    input.signal.addEventListener('abort', () => run.end('interrupted'), { once: true });
    runs.push(run);
  }));
  let chat = makeChat();
  const hold = async (options: { status?: string; ignore?: boolean; turn?: boolean; presence?: Record<string, unknown> | null } = {}) => {
    const log = join(home, `holder-${randomUUID()}.log`);
    const child = spawn(process.execPath, [resolve('scripts/chat-bench/fake-holder.mjs')], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HOLDER_TRANSCRIPT: path, HOLDER_SESSION: nativeId, HOLDER_LOG: log, ...(options.ignore ? { HOLDER_IGNORE: '1' } : {}), ...(options.turn ? { HOLDER_TURN: '1' } : {}) } });
    await once(child.stdout!, 'data');
    const procStart = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8', env: { LC_ALL: 'C', TZ: 'UTC' } }).trim();
    const presence = (status: string) => writeFileSync(join(home, '.claude/sessions', `${child.pid}.json`), JSON.stringify({ pid: child.pid, sessionId: nativeId, cwd: home, procStart, entrypoint: 'claude-desktop', status, waitingFor: null, ...options.presence }));
    if (options.presence !== null) presence(options.status ?? 'idle');
    state.holder = { child, up: () => child.exitCode === null && child.signalCode === null, log: () => { try { return readFileSync(log, 'utf8'); } catch { return ''; } }, status: presence };
    return state.holder;
  };
  const until = async (done: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (!done()) { if (Date.now() > end) throw Error('Timed out'); await new Promise(wake => setTimeout(wake, 5)); } };
  const bindingOf = () => JSON.parse((store.db.prepare('SELECT payload FROM native_chat_bindings WHERE id=?').get(id) as { payload: string }).payload);
  const close = async () => { await chat.shutdown(); if (state.holder?.up()) state.holder.child.kill('SIGKILL'); store.close(); rmSync(home, { recursive: true, force: true }); };
  return { store, home, id, nativeId, path, runs, state, hold, until, bindingOf, close, get chat() { return chat; }, restart: async () => { await chat.shutdown(); chat = makeChat(); return chat; } };
}
const message = (text: string) => ({ requestId: randomUUID(), text });

test('open and idle in Claude: the send is durable at once, the process ends with no error and is gone, then the Board runs the turn', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    f.state.ownerDelay = 300; // One read of the owner is slow on the real Mac.
    const before = Date.now();
    const sent = message('Hello Coach');
    assert.deepEqual(await f.chat.accept(f.id, sent), { requestId: sent.requestId });
    assert.ok(Date.now() - before < 100, `the answer waits for no process read (${Date.now() - before} ms)`);
    assert.equal(f.bindingOf().queue[0].text, 'Hello Coach', 'on disk before anything else happens');
    assert.equal(f.bindingOf().activated, true, 'the first message is the consent');
    assert.equal(holder.up(), true, 'nothing has ended yet');
    await f.until(() => f.runs.length === 1);
    assert.equal(f.runs[0].holderUp, false, 'never two processes: the holder is gone before the engine starts');
    assert.equal(holder.log().trim(), 'SIGINT 0', 'Desktop sees exit 0, so it shows no error');
    assert.match(readFileSync(f.path, 'utf8'), /cost-state/, 'the ending process wrote to the file, the cause of the refusal on 2/11');
    assert.equal(f.runs[0].requestId, sent.requestId);
    const state = await f.chat.snapshot(f.id);
    assert.equal(state.turn?.closedInClaude, true);
    assert.deepEqual(state.queue, [], 'it left the queue in the step that recorded the turn');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a turn running in Claude is never ended: the message waits and goes when that turn ends', async () => {
  const f = fixture();
  try {
    const holder = await f.hold({ status: 'busy' });
    await f.chat.accept(f.id, message('After your turn'));
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_TURN_RUNNING');
    await new Promise(done => setTimeout(done, 200));
    assert.equal(holder.up(), true);
    assert.equal(holder.log(), '', 'no signal at all');
    assert.equal(f.runs.length, 0, 'no second process');
    const snapshot = await f.chat.snapshot(f.id);
    assert.equal(snapshot.queue[0].sending, true, 'it shows in the thread');
    holder.status('idle');
    await f.until(() => f.runs.length === 1);
    assert.equal(f.runs[0].holderUp, false);
    assert.equal((await f.chat.snapshot(f.id)).queueHold, null);
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a process that stays: SIGINT, then SIGTERM, nothing stronger; the message stays queued and goes once the process is gone', async () => {
  const f = fixture();
  try {
    const holder = await f.hold({ ignore: true });
    await f.chat.accept(f.id, message('Still here'));
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_RELEASE_FAILED', 12_000);
    assert.equal(f.runs.length, 0);
    assert.equal(f.bindingOf().queue.length, 1);
    assert.deepEqual(holder.log().trim().split('\n').slice(0, 2), ['ignored SIGINT', 'ignored SIGTERM']);
    holder.child.kill('SIGKILL');
    await f.until(() => f.runs.length === 1, 12_000);
    assert.equal(f.runs[0].text, 'Still here');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a process that returns before the engine starts: nothing ran, the message is first in line again, and it runs once', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('Back in line'));
    // The release read says the thread is free. The later reads see the process again, so the last check before the engine stops it.
    f.state.returnsAfter = 1;
    const holds = new Set<string>();
    await f.until(() => { const hold = f.bindingOf().queueHold; if (hold) holds.add(hold); return holds.has('NATIVE_OWNED_ELSEWHERE') && f.bindingOf().queue.length === 1; });
    assert.equal(f.runs.length, 0, 'never two processes');
    assert.equal(f.bindingOf().queue[0].text, 'Back in line');
    assert.equal((f.store.db.prepare('SELECT count(*) n FROM native_chat_turns').get() as { n: number }).n, 0, 'no failed turn is left behind');
    f.state.returnsAfter = Infinity;
    await f.until(() => f.runs.length === 1);
    assert.equal(f.runs[0].text, 'Back in line');
    await new Promise(done => setTimeout(done, 100));
    assert.equal(f.runs.length, 1, 'it runs once');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a process the Board cannot name exactly as the holder of this thread is never signalled', async () => {
  const cases: Record<string, unknown>[] = [
    { sessionId: randomUUID() },
    { entrypoint: 'cli' },
    { cwd: '/somewhere/else' },
    { procStart: 'Mon Jan  1 00:00:00 2024' }, // The file of a process that ended, and this PID is another process.
    { procStart: undefined },
  ];
  for (const presence of cases) {
    const f = fixture();
    try {
      const holder = await f.hold({ presence });
      await f.chat.accept(f.id, message('Not that one'));
      await f.until(() => f.bindingOf().queueHold === 'NATIVE_RELEASE_UNVERIFIED');
      assert.equal(holder.up(), true);
      assert.equal(holder.log(), '', JSON.stringify(presence));
      assert.equal(f.runs.length, 0);
    } finally { await f.close(); }
  }
  const f = fixture();
  try {
    const holder = await f.hold({ presence: null });
    await f.chat.accept(f.id, message('No presence file'));
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_RELEASE_UNVERIFIED');
    assert.equal(holder.log(), '');
  } finally { await f.close(); }
});

test('a terminal is never touched: the message waits for it', async () => {
  const f = fixture();
  try {
    f.state.terminal = true;
    await f.chat.accept(f.id, message('When the terminal ends'));
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_OWNED_ELSEWHERE');
    assert.equal(f.runs.length, 0);
    f.state.terminal = false;
    await f.until(() => f.runs.length === 1);
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a restart with a message in the queue: it goes, once', async () => {
  const f = fixture();
  try {
    const holder = await f.hold({ status: 'busy' });
    const sent = message('Across a restart');
    await f.chat.accept(f.id, sent);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_TURN_RUNNING');
    const chat = await f.restart();
    assert.equal(f.runs.length, 0);
    holder.status('idle');
    chat.resumeSending();
    await f.until(() => f.runs.length === 1);
    assert.equal(f.runs[0].requestId, sent.requestId);
    chat.resumeSending();
    await chat.accept(f.id, sent);
    await new Promise(done => setTimeout(done, 100));
    assert.equal(f.runs.length, 1, 'neither a second resume nor a repeat of the request runs it again');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a turn cut by a restart leaves the next message to you', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('First'));
    await f.until(() => f.runs.length === 1);
    await f.chat.enqueue(f.id, message('Next'));
    // Another process took over the rows: this Board died in the middle of the turn.
    f.store.db.prepare('UPDATE native_chat_turns SET owner_pid=NULL').run();
    const binding = f.bindingOf();
    f.store.db.prepare('UPDATE native_chat_bindings SET payload=? WHERE id=?').run(JSON.stringify({ ...binding, queue: binding.queue.map((item: object) => ({ ...item, sending: true })) }), f.id);
    const crashed = new NativeChat(f.store.db, { home: f.home, dataDir: f.home, demo: false, port: 0, config: {} } as never, { desktop: async () => null } as never, {} as never);
    assert.equal(f.bindingOf().queue[0].sending, undefined);
    await crashed.shutdown();
    f.runs[0].end();
    await f.until(() => f.runs.length === 2);
    f.runs[1].end();
  } finally { await f.close(); }
});

test('never two turns on one thread, however many messages arrive', async () => {
  const f = fixture();
  try {
    await Promise.all([f.chat.accept(f.id, message('one')), f.chat.accept(f.id, message('two')), f.chat.accept(f.id, message('three'))]);
    await f.until(() => f.runs.length === 1);
    await new Promise(done => setTimeout(done, 120));
    assert.equal(f.runs.length, 1);
    f.runs[0].end();
    await f.until(() => f.runs.length === 2);
    f.runs[1].end();
    await f.until(() => f.runs.length === 3);
    f.runs[2].end();
    assert.deepEqual(f.runs.map(run => run.text), ['one', 'two', 'three'], 'in the order you sent them');
    assert.equal(f.state.most, 1);
  } finally { await f.close(); }
});

test('a stop leaves the waiting messages to you; "Send now" sends them', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('one'));
    await f.until(() => f.runs.length === 1);
    const second = message('two');
    await f.chat.accept(f.id, second);
    await f.chat.stop(f.id, (await f.chat.snapshot(f.id)).turn!.id, randomUUID());
    f.runs[0].end('interrupted');
    await f.until(() => f.bindingOf().queue[0].sending === undefined);
    await new Promise(done => setTimeout(done, 100));
    assert.equal(f.runs.length, 1);
    await f.chat.sendQueued(f.id, second.requestId);
    await f.until(() => f.runs.length === 2);
    f.runs[1].end();
  } finally { await f.close(); }
});

test('a waiting message taken back never runs', async () => {
  const f = fixture();
  try {
    await f.hold({ status: 'busy' });
    const sent = message('Changed my mind');
    await f.chat.accept(f.id, sent);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_TURN_RUNNING');
    await f.chat.dequeue(f.id, sent.requestId);
    assert.equal(f.bindingOf().queueHold, null);
    f.state.holder!.status('idle');
    await new Promise(done => setTimeout(done, 200));
    assert.equal(f.runs.length, 0);
    assert.equal(f.state.holder!.log(), '', 'nothing was closed for it');
  } finally { await f.close(); }
});

test('a question waiting in Claude: his own send closes it, with the quiet line, and no error', async () => {
  const f = fixture();
  try {
    const holder = await f.hold({ status: 'waiting' });
    await f.chat.accept(f.id, message('This answers it'));
    await f.until(() => f.runs.length === 1);
    assert.equal(holder.log().trim(), 'SIGINT 0');
    assert.equal((await f.chat.snapshot(f.id)).turn?.closedInClaude, true);
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a turn that started in the last instant before the signal: the Board proves it after, and holds its message once', async () => {
  const f = fixture();
  try {
    const holder = await f.hold({ turn: true });
    await f.chat.accept(f.id, message('At the same instant'));
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_TURN_RUNNING');
    assert.equal(holder.log().trim(), 'SIGINT 0');
    assert.equal(f.runs.length, 0, 'it does not write over a turn it just saw');
    await f.until(() => f.runs.length === 1);
    assert.equal(f.runs[0].holderUp, false);
    assert.equal((await f.chat.snapshot(f.id)).turn?.closedInClaude, undefined, 'the look that ran it closed nothing');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a direct send closes nothing: a process on the thread makes it wait', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    await f.chat.activate(f.id, randomUUID());
    await assert.rejects(f.chat.send(f.id, { ...message('stale'), expectedHistoryRevision: 'a'.repeat(64) }), /NATIVE_HISTORY_CHANGED/);
    await assert.rejects(f.chat.send(f.id, { ...message('direct'), expectedHistoryRevision: await historyRevision(f.path) }), /NATIVE_HELD_IN_CLAUDE/);
    assert.equal(holder.up(), true);
    assert.equal(holder.log(), '');
  } finally { await f.close(); }
});

/* A card or a page answer: a signal needs his act within the last minute (Owner, 2/11). */
test('a card answer within 60 seconds of his act closes an idle process', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    await f.chat.acceptAnswer(f.id, message('<task-notification>His answer</task-notification>'), Date.now() - 59_000);
    await f.until(() => f.runs.length === 1);
    assert.equal(holder.log().trim(), 'SIGINT 0');
    assert.equal(f.runs[0].holderUp, false);
    f.runs[0].end();
  } finally { await f.close(); }
});

test('a card answer after 60 seconds, or a worker message, never signals: it waits for the thread, says so, and goes when free', async () => {
  for (const humanAt of [Date.now() - 61_000, null]) {
    const f = fixture();
    try {
      const holder = await f.hold();
      const sent = message('Too late to close anything');
      await f.chat.acceptAnswer(f.id, sent, humanAt);
      await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
      await new Promise(done => setTimeout(done, 150));
      assert.equal(holder.up(), true);
      assert.equal(holder.log(), '', 'no signal at any look');
      assert.equal(f.runs.length, 0);
      assert.equal(f.chat.waitingCode(f.id, sent.requestId), 'NATIVE_HELD_IN_CLAUDE');
      assert.equal((await f.chat.snapshot(f.id)).queue[0].sending, true, 'it shows in the thread');
      holder.child.kill('SIGKILL');
      await f.until(() => f.runs.length === 1);
      assert.equal(f.runs[0].text, sent.text);
      assert.equal(f.chat.waitingCode(f.id, sent.requestId), null);
      f.runs[0].end();
    } finally { await f.close(); }
  }
});

test('a permission valid when the send starts and over during its reads never signals', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    f.state.ownerDelay = 700;
    await f.chat.acceptAnswer(f.id, message('Valid at 59.5 seconds'), Date.now() - 59_500);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    f.state.ownerDelay = 0;
    await new Promise(done => setTimeout(done, 150));
    assert.equal(holder.log(), '', 'no signal, at this look or a later one');
    assert.equal(f.runs.length, 0);
    assert.equal(holder.up(), true);
  } finally { await f.close(); }
});

test('what he wrote during a reply goes before an answer that arrived after it', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('1 his first message'));
    await f.until(() => f.runs.length === 1);
    await f.chat.enqueue(f.id, message('2 written during the reply'));
    await f.chat.acceptAnswer(f.id, message('3 a card answer'), Date.now());
    await new Promise(done => setTimeout(done, 80));
    assert.equal(f.runs.length, 1, 'nothing starts during the reply');
    f.runs[0].end();
    await f.until(() => f.runs.length === 2);
    assert.equal(f.runs[1].text, '2 written during the reply');
    f.runs[1].end();
    await f.until(() => f.runs.length === 3);
    assert.equal(f.runs[2].text, '3 a card answer');
    f.runs[2].end();
    assert.equal(f.state.most, 1);
  } finally { await f.close(); }
});

test('an old answer in line does not hold back his own send: that send closes the process, and both go in order', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    await f.chat.acceptAnswer(f.id, message('Old answer'), Date.now() - 600_000);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    assert.equal(holder.log(), '');
    await f.chat.accept(f.id, message('His new message'));
    await f.until(() => f.runs.length === 1);
    assert.equal(holder.log().trim(), 'SIGINT 0');
    assert.equal(f.runs[0].text, 'Old answer');
    f.runs[0].end();
    await f.until(() => f.runs.length === 2);
    assert.equal(f.runs[1].text, 'His new message');
    f.runs[1].end();
  } finally { await f.close(); }
});

test('a restart does not renew the minute: an old answer still closes nothing', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    await f.chat.acceptAnswer(f.id, message('Before the restart'), Date.now() - 61_000);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    const chat = await f.restart();
    chat.resumeSending();
    await new Promise(done => setTimeout(done, 150));
    assert.equal(holder.log(), '');
    assert.equal(f.runs.length, 0);
  } finally { await f.close(); }
});

test('"Send now" on a waiting answer is his act: it closes the process', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    const sent = message('Waited for you');
    await f.chat.acceptAnswer(f.id, sent, null);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    await f.chat.sendQueued(f.id, sent.requestId);
    await f.until(() => f.runs.length === 1);
    assert.equal(holder.log().trim(), 'SIGINT 0');
    f.runs[0].end();
  } finally { await f.close(); }
});

test('an answer read or closed while it waited leaves the queue', async () => {
  const f = fixture();
  try {
    const holder = await f.hold();
    const sent = message('Read in the meantime');
    await f.chat.acceptAnswer(f.id, sent, null);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    f.chat.withdraw(f.id, sent.requestId);
    assert.deepEqual(f.bindingOf().queue, []);
    assert.equal(f.bindingOf().queueHold, null);
    holder.child.kill('SIGKILL');
    await new Promise(done => setTimeout(done, 120));
    assert.equal(f.runs.length, 0);
  } finally { await f.close(); }
});

test('an answer to a thread that cannot ever take it is said at once, not queued', async () => {
  const f = fixture();
  try {
    f.state.blocked = true;
    await assert.rejects(f.chat.acceptAnswer(f.id, message('Nobody there'), Date.now()), /NATIVE_MANAGED_ELSEWHERE/);
    assert.equal((await f.chat.snapshot(f.id)).queue.length, 0);
  } finally { await f.close(); }
});

/* Another process takes the thread during a Board turn: the safety abort stays, and nothing is lost. */
test('a holder that appears during a Board turn stops it, and the message and the partial reply stay', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('Keep me'));
    await f.until(() => f.runs.length === 1);
    f.runs[0].input.onPid(process.pid);
    f.runs[0].input.onText('The first words');
    await f.hold();
    await f.until(() => f.state.running === 0, 6000);
    await f.until(() => f.store.db.prepare("SELECT 1 FROM native_chat_turns WHERE json_extract(payload,'$.status')='interrupted'").get() !== undefined);
    const turn = (await f.chat.snapshot(f.id)).turn!;
    assert.equal(turn.status, 'interrupted');
    assert.equal(turn.text, 'Keep me');
    assert.equal(turn.reply, 'The first words');
    assert.equal(stoppedForHolder(turn), true, 'it stays on screen until he closes it');
    for (const messages of [en, fr]) for (const code of [turn.error, 'NATIVE_PRESENCE_UNAVAILABLE']) {
      const line = chatReason(code, messages)!;
      assert.ok(line.length > 0 && !/[A-Z]{3,}_/.test(line), line);
    }
    assert.equal(f.state.holder!.log(), '', 'the Board stops its own turn, and signals nothing else');
  } finally { await f.close(); }
});

test('a turn stopped for another holder: what is in line keeps its order, closes nothing, and goes when the thread is free', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('1 his first message'));
    await f.until(() => f.runs.length === 1);
    await f.chat.enqueue(f.id, message('2 written during the reply'));
    await f.chat.acceptAnswer(f.id, message('3 a card answer'), Date.now());
    f.runs[0].input.onPid(process.pid);
    const holder = await f.hold();
    await f.until(() => f.state.running === 0, 6000);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE' || f.runs.length > 1);
    // The answer of a moment ago may close, and the message in front of it goes first: that is his own act within the minute.
    await f.until(() => f.runs.length === 2);
    assert.equal(f.runs[1].text, '2 written during the reply', 'in order');
    assert.equal(holder.up(), false);
    f.runs[1].end();
    await f.until(() => f.runs.length === 3);
    assert.equal(f.runs[2].text, '3 a card answer');
    f.runs[2].end();
  } finally { await f.close(); }
});

test('an old answer behind a message written during a stopped turn: nothing closes, and both go in order once the thread is free', async () => {
  const f = fixture();
  try {
    await f.chat.accept(f.id, message('1 his first message'));
    await f.until(() => f.runs.length === 1);
    await f.chat.enqueue(f.id, message('2 written during the reply'));
    await f.chat.acceptAnswer(f.id, message('3 an old answer'), null);
    f.runs[0].input.onPid(process.pid);
    const holder = await f.hold();
    await f.until(() => f.state.running === 0, 6000);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    assert.equal(holder.log(), '', 'he may have just opened that process');
    assert.equal(f.bindingOf().queue[0].sending, true, 'not left waiting for a click: he did not stop it');
    holder.child.kill('SIGKILL');
    await f.until(() => f.runs.length === 2);
    assert.equal(f.runs[1].text, '2 written during the reply');
    f.runs[1].end();
    await f.until(() => f.runs.length === 3);
    assert.equal(f.runs[2].text, '3 an old answer');
    f.runs[2].end();
  } finally { await f.close(); }
});

test('an answer waiting behind a turn stopped for another holder still goes when the thread is free', async () => {
  const f = fixture();
  try {
    await f.chat.acceptAnswer(f.id, message('First answer'), null);
    await f.until(() => f.runs.length === 1);
    await f.chat.acceptAnswer(f.id, message('Second answer'), null);
    f.runs[0].input.onPid(process.pid);
    const holder = await f.hold();
    await f.until(() => f.state.running === 0, 6000);
    await f.until(() => f.bindingOf().queueHold === 'NATIVE_HELD_IN_CLAUDE');
    assert.equal(f.bindingOf().queue[0].sending, true, 'not left to him: he did not stop it');
    assert.equal(holder.log(), '', 'and it closes nothing');
    holder.child.kill('SIGKILL');
    await f.until(() => f.runs.length === 2);
    assert.equal(f.runs[1].text, 'Second answer');
    f.runs[1].end();
  } finally { await f.close(); }
});

/* The role runtime: only his own message closes a Desktop session. */
const roleConfig = [{ role: 'coach' as const, directory: '/tmp/coach', maxTimeMs: 1000, maxBudgetUsd: 1, maxTurns: 1 }];
const signal = { type: 'heartbeat' as const, source: 'heartbeat', key: 'slot', payload: { slot: 'slot' } };

test('an automatic wake never closes a Desktop session; it waits. His own message does', async () => {
  const db = new BoardStore(':memory:');
  let held = true, at = Date.parse('2026-11-02T12:00:00Z');
  const asked: boolean[] = [], ran: string[] = [];
  const runtime = new PersonalAgentRuntime(db.db, roleConfig, async input => { ran.push(input.events[0].type); input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; }, {
    enabled: true, autoPump: false, oneThread: true, now: () => at,
    assertUnowned: async () => { if (held) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; } },
    releaseDesktop: async (_, drop) => { asked.push(drop); held = false; return true; },
  });
  try {
    runtime.enqueue('coach', signal);
    await runtime.pump('coach');
    assert.deepEqual(asked, [], 'an automatic wake asks nothing to close');
    assert.deepEqual(ran, []);
    assert.equal(runtime.snapshot('coach').pendingCount, 1, 'the signal waits');
    assert.notEqual(runtime.snapshot('coach').status, 'uncertain');
    at += 31_000;
    runtime.humanMessage('coach', { requestId: randomUUID(), text: 'Hello' });
    await runtime.pump('coach');
    assert.deepEqual(asked.slice(0, 1), [true], 'his own message closes it');
    assert.deepEqual(ran, ['human-message']);
  } finally { await runtime.shutdown(); db.close(); }
});

test('a role card answer within 60 seconds closes the session; an older one waits and the agent says so', async () => {
  const db = new BoardStore(':memory:');
  let held = true, at = Date.parse('2026-11-02T12:00:00Z'), asks = 0;
  const asked: boolean[] = [], ran: string[] = [], deadlines: (number | undefined)[] = [];
  const runtime = new PersonalAgentRuntime(db.db, roleConfig, async input => { ran.push(input.events[0].type); input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; }, {
    enabled: true, autoPump: false, oneThread: true, now: () => at,
    assertUnowned: async () => { asks += 1; if (held) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; } },
    releaseDesktop: async (_, drop, closeUntil) => { asked.push(drop); deadlines.push(closeUntil); held = false; return true; },
  });
  const answer = (key: string) => runtime.enqueue('coach', { type: 'decision-answer', source: 'board-questions', key, payload: { questionId: key, revision: 1 } });
  try {
    answer('old');
    at += 61_000;
    await runtime.pump('coach');
    assert.deepEqual(asked, [], 'after a minute it closes nothing');
    assert.deepEqual(ran, []);
    let state = runtime.snapshot('coach');
    assert.deepEqual(state.waitsForClaude, { since: '2026-11-02T12:00:00.000Z', count: 1 }, 'the agent says what waits, and since when');
    assert.equal(state.status, 'held', 'the hold is explicit and is not an incident');
    assert.equal(state.runs.length, 0, 'waiting writes no run');
    const looks = asks;
    await runtime.pump('coach');
    assert.equal(asks, looks, 'it looks again every 30 seconds, not at each call');
    answer('fresh');
    await runtime.pump('coach');
    assert.deepEqual(asked, [true], 'his new answer closes it');
    assert.equal(deadlines[0], at + 60_000, 'and the release knows until when: it checks that right before each signal');
    assert.deepEqual(ran, ['decision-answer']);
    state = runtime.snapshot('coach');
    assert.equal(state.waitsForClaude, null, 'and the state ends when a turn runs');
  } finally { await runtime.shutdown(); db.close(); }
});

test('waiting for Claude: other holders and compaction are not said as such; the state ends when the thread is free', async () => {
  const db = new BoardStore(':memory:');
  let owner: string | null = 'desktop', at = Date.parse('2026-11-02T12:00:00Z');
  const ran: string[] = [];
  const runtime = new PersonalAgentRuntime(db.db, roleConfig, async input => { ran.push(input.events[0].type); input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; }, {
    enabled: true, autoPump: false, oneThread: true, now: () => at,
    assertUnowned: async () => { if (owner) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = owner; throw error; } },
    releaseDesktop: async () => { assert.fail('An automatic wake never closes anything'); },
  });
  try {
    runtime.enqueue('coach', { type: 'compact', source: 'board-compact', key: 'c', payload: {} });
    await runtime.pump('coach');
    assert.equal(runtime.snapshot('coach').waitsForClaude, null, 'a compaction alone is no work he waits for');
    runtime.enqueue('coach', signal);
    at += 31_000;
    await runtime.pump('coach');
    const waiting = runtime.snapshot('coach').waitsForClaude;
    assert.equal(waiting?.count, 1);
    owner = 'terminal';
    at += 31_000;
    await runtime.pump('coach');
    assert.equal(runtime.snapshot('coach').waitsForClaude, null, 'another holder is not said as Claude');
    assert.equal(runtime.snapshot('coach').pendingCount, 2, 'and everything still waits');
    owner = null;
    at += 31_000;
    await runtime.pump('coach');
    assert.ok(ran.length >= 1, 'the signal runs once the thread is free');
    assert.equal(runtime.snapshot('coach').waitsForClaude, null);
  } finally { await runtime.shutdown(); db.close(); }
});

test('the background lane does not serve a held thread on this Board: one thread never hands the role over', async () => {
  const db = new BoardStore(':memory:');
  const seen: (boolean | undefined)[] = [];
  let held = true, at = Date.parse('2026-11-02T12:00:00Z');
  const runtime = new PersonalAgentRuntime(db.db, roleConfig, async input => { seen.push(input.lane); input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; }, {
    enabled: true, autoPump: false, oneThread: true, now: () => at,
    assertUnowned: async () => { if (held) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; } },
  });
  try {
    runtime.enqueue('coach', signal);
    await runtime.pump('coach');
    assert.deepEqual(seen, [], 'no lane turn runs while Desktop holds the thread');
    assert.equal(runtime.snapshot('coach').mode, 'managed');
    held = false;
    at += 31_000;
    await runtime.pump('coach');
    assert.deepEqual(seen, [undefined], 'the event runs in the thread itself, once it is free');
  } finally { await runtime.shutdown(); db.close(); }
});

test('an automatic turn that ends closes nothing either; a turn with his message may', async () => {
  const db = new BoardStore(':memory:');
  const asked: boolean[] = [];
  const runtime = new PersonalAgentRuntime(db.db, roleConfig, async input => { input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; }, {
    enabled: true, autoPump: false, oneThread: true, assertUnowned: async () => undefined,
    releaseDesktop: async (_, drop) => { asked.push(drop); return true; },
  });
  try {
    runtime.enqueue('coach', signal);
    await runtime.pump('coach');
    await new Promise(done => setTimeout(done, 20));
    assert.deepEqual(asked, []);
    runtime.humanMessage('coach', { requestId: randomUUID(), text: 'Hello' });
    await runtime.pump('coach');
    await new Promise(done => setTimeout(done, 20));
    assert.deepEqual(asked, [false], 'a window opened during his turn; a question waiting there is kept');
  } finally { await runtime.shutdown(); db.close(); }
});

/* What the page shows. */
const entryOf = (entry: Partial<Entry>) => ({ snapshot: null, send: { phase: 'idle' }, ...entry }) as Entry;
const snapshotOf = (over: Record<string, unknown>) => ({ queue: [], queueHold: null, turn: null, activated: true, canActivate: false, canSend: false, reason: null, owner: 'none', provider: 'claude', ...over }) as never;

test('the message shows in the thread from Enter to its turn, exactly once', () => {
  const moving = { phase: 'sending', requestId: 'r1', text: 'Hello', options: {}, persisted: true } as const;
  assert.deepEqual(outgoingMessages(entryOf({ send: moving })).map(item => item.text), ['Hello'], 'before any server answer');
  const accepted = { phase: 'accepted', requestId: 'r1', turnId: null, text: 'Hello' } as const;
  assert.deepEqual(outgoingMessages(entryOf({ send: accepted, snapshot: snapshotOf({}) })).map(item => item.text), ['Hello'], 'an older snapshot does not lose it');
  const queued = { id: 'r1', text: 'Hello', images: [], sending: true };
  assert.equal(outgoingMessages(entryOf({ send: accepted, snapshot: snapshotOf({ queue: [queued] }) })).length, 1, 'never twice');
  assert.equal(outgoingMessages(entryOf({ send: accepted, snapshot: snapshotOf({ turn: { requestId: 'r1' } }) })).length, 0, 'its turn shows it from here');
  assert.deepEqual(outgoingMessages(entryOf({ snapshot: snapshotOf({ queue: [{ id: 'x', text: 'After this reply', images: [] }] }) })), [], 'one for after the reply stays below');
});

test('the composer stays for a thread open in Claude; a Codex thread held elsewhere keeps its card', () => {
  assert.equal(canWrite(snapshotOf({ owner: 'desktop', canSend: true })), true, 'the failure of 2/11: no box at all');
  assert.equal(canWrite(snapshotOf({ owner: 'terminal', reason: 'NATIVE_OWNED_ELSEWHERE' })), true);
  assert.equal(canWrite(snapshotOf({ owner: 'unknown', reason: 'NATIVE_OWNER_UNVERIFIED' })), true);
  assert.equal(canWrite(snapshotOf({ owner: 'terminal', reason: 'NATIVE_OWNED_ELSEWHERE', activated: false })), false, 'no consent yet');
  assert.equal(canWrite(snapshotOf({ owner: 'desktop', reason: 'NATIVE_OWNED_ELSEWHERE', provider: 'codex' })), false);
});

test('a waiting message is said in one quiet line, in both languages, and never as a code', () => {
  const codes = [null, 'NATIVE_HELD_IN_CLAUDE', 'NATIVE_TURN_RUNNING', 'NATIVE_BACKGROUND_WORK', 'NATIVE_PROMPT_PENDING', 'NATIVE_RELEASE_FAILED', 'NATIVE_RELEASE_UNVERIFIED', 'NATIVE_OWNER_UNVERIFIED', 'NATIVE_OWNER_UNCERTAIN', 'NATIVE_PRESENCE_UNAVAILABLE', 'NATIVE_OWNED_ELSEWHERE', 'PERSONAL_RUN_BUSY', 'NATIVE_BUSY', 'NATIVE_DESKTOP_WAIT_EXPIRED', 'NATIVE_DESKTOP_INBOX_FAILED', 'NATIVE_SOMETHING_NEW'];
  for (const messages of [en, fr]) for (const code of codes) {
    const line = waitText(code, messages);
    assert.ok(line.length > 0 && !/[A-Z]{3,}_/.test(line), `${code}: ${line}`);
  }
  // #335: the Board waits for Desktop's turn, then takes the chat over; the line says until when.
  assert.equal(waitText('NATIVE_TURN_RUNNING', en), 'Finishing in Desktop… The Board takes this chat over when that turn ends.');
  assert.match(waitText('NATIVE_TURN_RUNNING', en, '18:12'), /^Finishing in Desktop… .*\(waits until 18:12\)\.$/);
  assert.match(waitText('NATIVE_TURN_RUNNING', fr, '18:12'), /^Termine dans Desktop… .*18:12/);
  assert.equal(en.nativeChat.turn.closedInClaude, 'Closed in Claude');
  assert.equal(fr.nativeChat.turn.closedInClaude, 'Fermée dans Claude');
});
