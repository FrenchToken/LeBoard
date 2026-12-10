import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commandProgramName,
  outputTail,
  projectT3Timeline,
  reduceT3Stream,
  splitShellSegments,
  toolOutputIndicatesFailure,
  toolRowFromItem,
  type T3ThreadStreamItem,
  type T3TurnItem,
} from '../server/t3-engine';
import { T3EngineClient, T3EngineError, T3RpcConnection, watchT3Thread, type T3SocketHandlers, type T3Transport } from '../server/t3-client';
import type { T3MessageRow, T3Timeline, T3TurnFold, T3WorkGroup } from '../shared/t3-chat';
import { RUN_ID, THREAD_ID, USER_MESSAGE_ID, at, recordedTurn, run } from './fixtures/t3-engine-turn';

/* #530 slice 2a: the known limits of slice 1, fixed. Synthetic data and a fake transport only; no live T3. */

const groups = (timeline: T3Timeline) => timeline.rows.filter((row): row is T3WorkGroup => row.kind === 'work-group');
const folds = (timeline: T3Timeline) => timeline.rows.filter((row): row is T3TurnFold => row.kind === 'turn-fold');

function base(id: string, ordinal: number, status: T3TurnItem['status'], startMs: number, endMs: number | null) {
  return {
    id,
    threadId: THREAD_ID,
    runId: RUN_ID,
    ordinal,
    status,
    title: null as string | null,
    startedAt: at(startMs),
    completedAt: endMs === null ? null : at(endMs),
    updatedAt: at(endMs ?? startMs),
  };
}
const command = (id: string, ordinal: number, input: string, exitCode: number | null, ms: number): T3TurnItem =>
  ({
    ...base(id, ordinal, exitCode === null ? 'running' : 'completed', ms, exitCode === null ? null : ms + 200),
    type: 'command_execution',
    input,
    ...(exitCode === null ? {} : { output: `out of ${id}\n<exited with exit code ${exitCode}>`, exitCode }),
  }) as T3TurnItem;
const assistant = (id: string, ordinal: number, text: string, ms: number): T3TurnItem =>
  ({ ...base(`item-${id}`, ordinal, 'completed', ms, ms + 10), type: 'assistant_message', messageId: id, text, streaming: false }) as T3TurnItem;
const message = (id: string, role: 'user' | 'assistant', text: string, ms: number) => ({
  id, threadId: THREAD_ID, runId: RUN_ID, nodeId: null, role, text, streaming: false, createdAt: at(ms), updatedAt: at(ms + 10),
});

/** One run: prompt, text, tool, text, tool, final text. `settled` picks the run status. */
function interleaved(settled: boolean): T3ThreadStreamItem[] {
  const turnItems: T3TurnItem[] = [
    { ...base('item-user', 1, 'completed', 0, 0), type: 'user_message', messageId: USER_MESSAGE_ID, text: 'check the folder' } as T3TurnItem,
    assistant('msg-a', 2, 'I will list the files first.', 1_000),
    command('cmd-ls', 3, 'ls -la', 0, 2_000),
    { ...base('item-thinking', 4, 'completed', 2_300, 2_400), type: 'reasoning', text: 'synthetic', streaming: false } as T3TurnItem,
    assistant('msg-b', 5, 'Now I run the tests.', 3_000),
    command('cmd-npm', 6, 'bash -lc "cd app && npm test"', settled ? 0 : null, 4_000),
    ...(settled ? [assistant('msg-c', 7, 'Both commands ran.', 9_000)] : []),
  ];
  const messages = [
    message(USER_MESSAGE_ID, 'user', 'check the folder', 0),
    message('msg-a', 'assistant', 'I will list the files first.', 1_000),
    message('msg-b', 'assistant', 'Now I run the tests.', 3_000),
    ...(settled ? [message('msg-c', 'assistant', 'Both commands ran.', 9_000)] : []),
  ];
  return [
    {
      kind: 'snapshot',
      snapshotSequence: 10,
      projection: { thread: { id: THREAD_ID }, runs: [run(settled ? 'completed' : 'running', settled ? 9_040 : null)], messages, turnItems },
    },
  ];
}

test('order: text, tool, text, tool keeps its order — one group per run of consecutive calls, as T3 groups them', () => {
  const live = projectT3Timeline(reduceT3Stream(THREAD_ID, interleaved(false)));
  assert.deepEqual(live.rows.map((row) => (row.kind === 'message' ? `${row.role}:${row.id}` : row.kind)), [
    `user:${USER_MESSAGE_ID}`,
    'assistant:msg-a',
    'work-group',
    'reasoning',
    'assistant:msg-b',
    'work-group',
  ]);
  const [first, second] = groups(live);
  assert.deepEqual(first!.tools.map((tool) => tool.label), ['Ran ls']);
  assert.equal(first!.id, 'work:cmd-ls');
  assert.deepEqual(second!.tools.map((tool) => tool.label), ['Running npm']);
  assert.equal(second!.label, 'Running npm');
  assert.deepEqual(folds(live), [], 'a working run never folds');
});

test('order: once the run settles, everything before its last answer folds under « Worked for », right after the prompt', () => {
  const settled = projectT3Timeline(reduceT3Stream(THREAD_ID, interleaved(true)));
  assert.deepEqual(settled.rows.map((row) => (row.kind === 'message' ? row.id : row.kind)), [
    USER_MESSAGE_ID,
    'turn-fold',
    'msg-a',
    'work-group',
    'reasoning',
    'msg-b',
    'work-group',
    'msg-c',
  ]);
  const [fold] = folds(settled);
  assert.equal(fold!.label, 'Worked for 9s');
  assert.deepEqual(fold!.rowIds, ['msg-a', 'work:cmd-ls', 'item-thinking', 'msg-b', 'work:cmd-npm']);
  assert.ok(!fold!.rowIds.includes('msg-c'), 'the final answer stays open');
  // A failed run stays open, as in T3.
  const failed = interleaved(true);
  (failed[0] as { projection: { runs: unknown[] } }).projection.runs = [run('failed', 9_040)];
  assert.deepEqual(folds(projectT3Timeline(reduceT3Stream(THREAD_ID, failed))), []);
});

test('dynamic_tool named Bash or Shell: program from input.command, exit code from the output', () => {
  const dynamic = (toolName: string, input: unknown, output: unknown, status: T3TurnItem['status'] = 'completed') =>
    ({ ...base('dyn', 1, status, 0, 100), type: 'dynamic_tool', toolName, input, output }) as T3TurnItem;

  const ok = toolRowFromItem(dynamic('Bash', { command: 'git status --short', description: 'Show changes' }, { stdout: ' M a.ts', exitCode: 0 }), false)!;
  assert.equal(ok.action, 'command');
  assert.equal(ok.label, 'Ran git');
  assert.equal(ok.program, 'git');
  assert.equal(ok.command, 'git status --short');
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.status, 'done');

  const failed = toolRowFromItem(dynamic('Bash', { command: 'python3 check.py' }, 'Traceback\nboom\n<exited with exit code 1>'), false)!;
  assert.equal(failed.label, 'Failed python3');
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.outputTail, 'Traceback\nboom');

  const shell = toolRowFromItem(dynamic('shell', { command: ['bash', '-lc', 'cd x && npm test'] }, { output: 'Exit code: 2' }), false)!;
  assert.equal(shell.label, 'Failed npm');
  assert.equal(shell.exitCode, 2);

  const noCode = toolRowFromItem(dynamic('Bash', { command: 'frob' }, 'zsh: command not found: frob'), false)!;
  assert.equal(noCode.label, 'Failed frob', 'no exit code: T3’s output scan decides');
  assert.equal(noCode.exitCode, null);

  const running = toolRowFromItem(dynamic('Bash', { command: 'npm test' }, undefined, 'running'), true)!;
  assert.equal(running.label, 'Running npm');

  // A tool that is not a shell keeps its own label.
  assert.equal(toolRowFromItem(dynamic('Skill', { skill: 'review' }, 'done'), false)!.label, 'Skill: review');
});

test('the command splitter respects quotes, backticks and $(...), as T3’s splitFirstShellCommand', () => {
  assert.deepEqual(splitShellSegments('bash -lc "cd x && npm test"'), ['bash -lc "cd x && npm test"']);
  assert.deepEqual(splitShellSegments("cd a && echo 'x; y' | wc -l"), ['cd a', "echo 'x; y'", 'wc -l']);
  assert.deepEqual(splitShellSegments('npm test 2>&1 | tail -5'), ['npm test 2>&1', 'tail -5']);
  assert.deepEqual(splitShellSegments('echo $(git rev-parse HEAD; date) && make'), ['echo $(git rev-parse HEAD; date)', 'make']);
  const cases: Array<[string, string | null]> = [
    ['bash -lc "cd x && npm test"', 'npm'],
    ['cd repo && bash -lc "cd x && npm test"', 'npm'],
    ['FOO=1 /bin/zsh -lc "cd x && pytest -q" 2>&1', 'pytest'],
    ['git commit -m "fix; done && more"', 'git'],
    ['grep "a|b" file.txt', 'grep'],
    ["cd 'my dir; x' && ls", 'ls'],
    ['echo `date; whoami`', 'echo'],
  ];
  for (const [line, program] of cases) assert.equal(commandProgramName(line), program, line);
});

test('T3’s output failure scan: a completed command with no exit code fails on its output text', () => {
  const item = (output: string, exitCode?: number) =>
    ({ ...base('c', 1, 'completed', 0, 10), type: 'command_execution', input: 'frob --x', output, ...(exitCode === undefined ? {} : { exitCode }) }) as T3TurnItem;
  assert.equal(toolRowFromItem(item('zsh: command not found: frob'), false)!.label, 'Failed frob');
  assert.equal(toolRowFromItem(item("ls: cannot access 'x': No such file or directory"), false)!.status, 'failed');
  assert.equal(toolRowFromItem(item('all good'), false)!.status, 'done');
  // The exit code outranks the text, as in T3.
  assert.equal(toolRowFromItem(item('No such file or directory', 0), false)!.status, 'done');
  assert.equal(toolOutputIndicatesFailure('Process exited with exit code 3'), true);
  assert.equal(toolOutputIndicatesFailure('exit code 0'), false);
  assert.equal(toolOutputIndicatesFailure('the word exit alone'), false);
});

test('output is capped before any regex: 8 MB of output reads in bounded time and keeps its last line', () => {
  const huge = 'x'.repeat(8 * 1024 * 1024) + '\nlast line\ncommand not found: y';
  const started = performance.now();
  assert.equal(toolOutputIndicatesFailure(huge), true, 'the failure line at the end is still seen');
  assert.ok(outputTail(huge)!.endsWith('command not found: y'));
  // A pathological output for the trailer regex: many spaces and no trailer.
  const spaces = ' '.repeat(4 * 1024 * 1024) + 'end';
  assert.equal(outputTail(spaces), 'end');
  assert.ok(performance.now() - started < 1_000, `took ${Math.round(performance.now() - started)} ms`);
});

// ---------------------------------------------------------------------------
// Client hardening, on a scriptable fake transport. Nothing leaves this process.
// ---------------------------------------------------------------------------

const TOKEN = 'synthetic-token-not-real-0000';

interface FakeSocket {
  url: string;
  sent: Array<Record<string, unknown>>;
  handlers: T3SocketHandlers;
  reply(frame: unknown): void;
  drop(code?: number): void;
}

function scriptable(options: {
  onRequest?: (frame: Record<string, unknown>, socket: FakeSocket, index: number) => void;
  open?: (index: number) => boolean;
  ticket?: () => { status: number } | 'throw';
} = {}) {
  const sockets: FakeSocket[] = [];
  let requests = 0;
  const transport: T3Transport = {
    async request(url) {
      requests += 1;
      const answer = options.ticket?.() ?? { status: 200 };
      if (answer === 'throw') throw new TypeError('fetch failed');
      if (url.endsWith('/api/auth/websocket-ticket/rpc')) {
        return { status: answer.status, json: async () => (answer.status === 200 ? { ticket: `ws-ticket-${requests}` } : { error: 'no' }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(url, handlers) {
      const index = sockets.length;
      let closed = false;
      const socket: FakeSocket = {
        url,
        sent: [],
        handlers,
        reply: (frame) => queueMicrotask(() => !closed && handlers.onMessage(JSON.stringify(frame))),
        drop: (code = 1006) => queueMicrotask(() => {
          if (closed) return;
          closed = true;
          handlers.onClose(code);
        }),
      };
      sockets.push(socket);
      if (options.open?.(index) ?? true) queueMicrotask(() => handlers.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          socket.sent.push(frame);
          if (frame._tag === 'Request') options.onRequest?.(frame, socket, index);
        },
        close() {
          socket.drop(1000);
        },
      };
    },
  };
  return { transport, sockets, requests: () => requests };
}

const immediate = async () => undefined;

test('client: a chunk value that throws is skipped and reported; the Ack is still sent and the stream goes on', async () => {
  const turn = recordedTurn();
  const fake = scriptable({
    onRequest(frame, socket) {
      socket.reply({ _tag: 'Chunk', requestId: frame.id, values: [turn[0], { kind: 'event', sequence: 'not-a-number', event: null }] });
      socket.reply({ _tag: 'Chunk', requestId: frame.id, values: turn.slice(1) });
      socket.reply({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: null } });
    },
  });
  const problems: T3EngineError[] = [];
  const client = new T3EngineClient({ token: () => TOKEN, transport: fake.transport });
  const watch = await watchT3Thread(client, THREAD_ID, () => undefined, { onProblem: (error) => problems.push(error) });
  assert.deepEqual(await watch.done, { reason: 'server-ended' });
  assert.equal(problems.length, 1);
  assert.equal(problems[0]!.code, 'T3_CHUNK');
  assert.equal(fake.sockets[0]!.sent.filter((frame) => frame._tag === 'Ack').length, 2, 'one Ack per chunk, the bad one included');
  assert.deepEqual(groups(watch.current())[0]!.tools.map((tool) => tool.label), ['Ran ls', 'Failed python3']);
});

test('client: a throwing chunk handler without an error handler ends the call with T3_CHUNK, not a stall; Ack sent', async () => {
  const fake = scriptable({
    onRequest(frame, socket) {
      socket.reply({ _tag: 'Chunk', requestId: frame.id, values: [1] });
    },
  });
  const client = new T3EngineClient({ token: () => TOKEN, transport: fake.transport });
  const connection = await client.connect();
  const { done } = connection.call('orchestration.subscribeThread', { threadId: THREAD_ID }, () => {
    throw new Error('reducer broke');
  });
  await assert.rejects(done, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_CHUNK');
  const tags = fake.sockets[0]!.sent.map((frame) => frame._tag);
  assert.ok(tags.includes('Ack'));
  assert.ok(tags.includes('Interrupt'));
  connection.close();
});

test('client: a socket that drops mid-stream is reported through done (reconnect off), never a silent resolve', async () => {
  const turn = recordedTurn();
  const fake = scriptable({
    onRequest(frame, socket) {
      socket.reply({ _tag: 'Chunk', requestId: frame.id, values: turn.slice(0, 5) });
      socket.drop(1006);
    },
  });
  const statuses: string[] = [];
  const client = new T3EngineClient({ token: () => TOKEN, transport: fake.transport });
  const watch = await watchT3Thread(client, THREAD_ID, () => undefined, {
    reconnectDelaysMs: [],
    onStatus: (status) => statuses.push(status.state),
  });
  await assert.rejects(watch.done, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_SOCKET');
  assert.deepEqual(statuses, ['live', 'failed']);
});

test('client: the socket open times out; an unreachable server is a typed error with fixed words', async () => {
  const silent = scriptable({ open: () => false });
  const client = new T3EngineClient({ token: () => TOKEN, transport: silent.transport, openTimeoutMs: 30 });
  await assert.rejects(client.connect(), (error: unknown) => error instanceof T3EngineError && error.code === 'T3_TIMEOUT');

  const down = scriptable({ ticket: () => 'throw' });
  await assert.rejects(new T3EngineClient({ token: () => TOKEN, transport: down.transport }).connect(), (error: unknown) => {
    assert.ok(error instanceof T3EngineError);
    assert.equal(error.code, 'T3_UNREACHABLE');
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });

  // A socket that closes before it opens rejects the open at once.
  const refused = scriptable({ open: () => false });
  const connection = new T3RpcConnection('ws://127.0.0.1:1/ws', refused.transport, 5_000);
  const opening = connection.open();
  refused.sockets[0]!.drop(1006);
  await assert.rejects(opening, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_SOCKET');
});

test('client: after a drop it reconnects and resumes with afterSequence = the last applied sequence', async () => {
  const turn = recordedTurn();
  const half = 15;
  const fake = scriptable({
    onRequest(frame, socket, index) {
      if (index === 0) {
        socket.reply({ _tag: 'Chunk', requestId: frame.id, values: turn.slice(0, half) });
        socket.drop(1006);
        return;
      }
      // The server replays after the cursor (T3 ThreadStream `decideThreadResume`, mode replay).
      const after = (frame.payload as { afterSequence?: number }).afterSequence ?? -1;
      const rest = turn.filter((item) => item.kind === 'event' && item.sequence > after);
      socket.reply({ _tag: 'Chunk', requestId: frame.id, values: rest });
      socket.reply({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: null } });
    },
  });
  const statuses: string[] = [];
  const client = new T3EngineClient({ token: () => TOKEN, transport: fake.transport });
  const watch = await watchT3Thread(client, THREAD_ID, () => undefined, {
    sleep: immediate,
    onStatus: (status) => statuses.push(status.state),
  });
  assert.deepEqual(await watch.done, { reason: 'server-ended' });
  const requests = fake.sockets.map((socket) => socket.sent.find((frame) => frame._tag === 'Request')!.payload);
  const lastBeforeDrop = reduceT3Stream(THREAD_ID, turn.slice(0, half)).sequence;
  assert.deepEqual(requests, [{ threadId: THREAD_ID }, { threadId: THREAD_ID, afterSequence: lastBeforeDrop }]);
  assert.deepEqual(statuses, ['live', 'reconnecting', 'live', 'ended']);
  assert.deepEqual(watch.current().rows, projectT3Timeline(reduceT3Stream(THREAD_ID, turn)).rows, 'same timeline as one unbroken stream');
});

test('client: reconnect stops on a refused token and after the last attempt; close() ends it as closed', async () => {
  let ticketStatus = 200;
  const refusing = scriptable({
    ticket: () => ({ status: ticketStatus }),
    onRequest(_frame, socket) {
      ticketStatus = 401; // the token expired meanwhile
      socket.drop(1006);
    },
  });
  const watch = await watchT3Thread(new T3EngineClient({ token: () => TOKEN, transport: refusing.transport }), THREAD_ID, () => undefined, { sleep: immediate });
  await assert.rejects(watch.done, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_AUTH_REFUSED');
  assert.equal(refusing.requests(), 2, 'one ticket for the first open, one refused retry, then it stops');

  const dropping = scriptable({ onRequest: (_frame, socket) => socket.drop(1006) });
  const tries = await watchT3Thread(new T3EngineClient({ token: () => TOKEN, transport: dropping.transport }), THREAD_ID, () => undefined, {
    sleep: immediate,
    reconnectDelaysMs: [1, 1],
  });
  await assert.rejects(tries.done, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_SOCKET');
  assert.equal(dropping.sockets.length, 3, 'first open plus two attempts');

  const quiet = scriptable();
  const closing = await watchT3Thread(new T3EngineClient({ token: () => TOKEN, transport: quiet.transport }), THREAD_ID, () => undefined);
  closing.close();
  assert.deepEqual(await closing.done, { reason: 'closed' });
  assert.ok(quiet.sockets[0]!.sent.some((frame) => frame._tag === 'Interrupt'));
});

test('message rows still come out of the projection after the fold (no row is lost)', () => {
  const settled = projectT3Timeline(reduceT3Stream(THREAD_ID, interleaved(true)));
  const ids = settled.rows.filter((row): row is T3MessageRow => row.kind === 'message').map((row) => row.id);
  assert.deepEqual(ids, [USER_MESSAGE_ID, 'msg-a', 'msg-b', 'msg-c']);
});

test('client: an Exit Failure on the subscribe before any item is final — no reconnect', async () => {
  const fake = scriptable({
    onRequest(frame, socket) {
      socket.reply({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Failure', cause: { _tag: 'Fail' } } });
    },
  });
  const statuses: string[] = [];
  const watch = await watchT3Thread(new T3EngineClient({ token: () => TOKEN, transport: fake.transport }), THREAD_ID, () => undefined, {
    sleep: immediate,
    onStatus: (status) => statuses.push(status.state),
  });
  await assert.rejects(watch.done, (error: unknown) => error instanceof T3EngineError && error.code === 'T3_RPC_FAILURE');
  assert.equal(fake.sockets.length, 1);
  assert.deepEqual(statuses, ['live', 'failed']);
});
