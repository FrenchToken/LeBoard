import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyT3StreamItem,
  commandProgramName,
  emptyT3ThreadState,
  formatT3Duration,
  outputTail,
  projectT3Timeline,
  reduceT3Stream,
  countT3Tools,
  summarizeT3Tools,
  type T3ThreadStreamItem,
} from '../server/t3-engine';
import { T3EngineClient, T3EngineError, watchT3Thread, type T3SocketHandlers, type T3Transport } from '../server/t3-client';
import type { T3MessageRow, T3Timeline, T3ToolRow, T3TurnFold, T3WorkGroup } from '../shared/t3-chat';
import {
  ASSISTANT_MESSAGE_ID,
  FINAL_TEXT,
  THREAD_ID,
  assistantMessage,
  at,
  lsItem,
  otherThreadEvent,
  pythonItem,
  recordedTurn,
  run,
} from './fixtures/t3-engine-turn';

/* #530 slice 1: T3 Code event stream -> the Board's chat timeline. Fixture only; no live T3. */

const messages = (timeline: T3Timeline) => timeline.rows.filter((row): row is T3MessageRow => row.kind === 'message');
const groups = (timeline: T3Timeline) => timeline.rows.filter((row): row is T3WorkGroup => row.kind === 'work-group');
const folds = (timeline: T3Timeline) => timeline.rows.filter((row): row is T3TurnFold => row.kind === 'turn-fold');

test('acceptance 1: one turn with 2 commands, 1 failed, gives the message rows and one group « Ran ls », « Failed python3 »', () => {
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, recordedTurn()));
  // Slice 2a: the settled run folds the T3 way, « Worked for » right after the prompt.
  assert.deepEqual(
    timeline.rows.map((row) => row.kind),
    ['message', 'turn-fold', 'work-group', 'reasoning', 'message'],
  );
  const [user, assistant] = messages(timeline);
  assert.equal(user!.role, 'user');
  assert.equal(assistant!.role, 'assistant');
  assert.equal(assistant!.text, FINAL_TEXT);
  assert.equal(assistant!.streaming, false);
  assert.equal(messages(timeline).filter((row) => row.role === 'assistant').length, 1);

  const [group] = groups(timeline);
  assert.ok(group);
  assert.deepEqual(group.tools.map((tool) => tool.label), ['Ran ls', 'Failed python3']);
  assert.equal(group.label, 'Ran 2 commands');
  assert.equal(group.summary, 'Ran 2 commands');
  assert.equal(group.status, 'failed');
  assert.equal(group.failedCount, 1);
  assert.equal(timeline.working, false);
  const [fold] = folds(timeline);
  assert.equal(fold!.label, 'Worked for 2m 54s');
  assert.equal(fold!.status, 'done');
  assert.deepEqual(fold!.rowIds, [group.id, 'item-reasoning'], 'the group and reasoning fold; the prompt and the final answer stay open');

  const [ls, python] = group.tools as [T3ToolRow, T3ToolRow];
  assert.equal(ls.status, 'done');
  assert.equal(ls.program, 'ls');
  assert.equal(ls.purpose, 'List the files in the project folder');
  assert.equal(ls.command, '/bin/zsh -lc "ls -la"');
  assert.ok(ls.outputTail?.endsWith('notes.txt'), 'the exit-code trailer is stripped');
  assert.equal(python.status, 'failed');
  assert.equal(python.exitCode, 1);
  assert.match(python.outputTail ?? '', /FileNotFoundError/);
});

test('acceptance 2: 40 message.updated events for one message give one row whose text equals the last event', () => {
  let state = reduceT3Stream(THREAD_ID, recordedTurn().slice(0, 14)); // snapshot .. first tool
  let sequence = state.sequence!;
  let last = '';
  for (let index = 1; index <= 40; index += 1) {
    last = `Part ${index}: ` + 'word '.repeat(index);
    sequence += 1;
    state = applyT3StreamItem(state, {
      kind: 'event',
      sequence,
      event: {
        id: `evt-stream-${index}`,
        threadId: THREAD_ID,
        occurredAt: at(170_000 + index * 50),
        type: 'message.updated',
        payload: assistantMessage(last, index < 40, 170_000 + index * 50),
      },
    });
  }
  const assistant = messages(projectT3Timeline(state)).filter((row) => row.id === ASSISTANT_MESSAGE_ID);
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0]!.text, last);
  assert.equal(assistant[0]!.text.split('Part ').length, 2, 'no duplicated text');
  assert.equal(assistant[0]!.streaming, false);
});

test('while the turn runs, the group header is the running tool and nothing folds', () => {
  const items = recordedTurn();
  const upToRunningPython = items.findIndex(
    (item) => item.kind === 'event' && item.event.type === 'turn-item.updated' && (item.event.payload as { id: string; status: string }).id === 'item-cmd-python',
  );
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, items.slice(0, upToRunningPython + 1)));
  const [group] = groups(timeline);
  assert.equal(group!.label, 'Running python3');
  assert.equal(group!.status, 'running');
  assert.equal(group!.durationMs, null);
  assert.deepEqual(group!.tools.map((tool) => tool.label), ['Ran ls', 'Running python3']);
  assert.equal(timeline.working, true);
  assert.deepEqual(folds(timeline), []);
});

test('a streamed message shows before its turn item arrives', () => {
  const items = recordedTurn();
  const firstMessage = items.findIndex((item) => item.kind === 'event' && item.event.type === 'message.updated');
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, items.slice(0, firstMessage + 1)));
  const assistant = messages(timeline).find((row) => row.id === ASSISTANT_MESSAGE_ID);
  assert.equal(assistant?.text, FINAL_TEXT.slice(0, 12));
  assert.equal(assistant?.streaming, true);
  assert.equal(timeline.rows.at(-1), assistant);
});

test('events of another thread and repeated sequences are ignored', () => {
  const base = reduceT3Stream(THREAD_ID, recordedTurn());
  const other = applyT3StreamItem(base, otherThreadEvent(base.sequence! + 1));
  assert.deepEqual(projectT3Timeline(other).rows, projectT3Timeline(base).rows);

  const replay = applyT3StreamItem(base, {
    kind: 'event',
    sequence: 105,
    event: { id: 'evt-old', threadId: THREAD_ID, occurredAt: at(0), type: 'run.updated', payload: run('running') },
  });
  assert.equal(replay, base, 'an event at or below the current sequence changes nothing');
});

test('unknown event types and stream kinds advance the sequence and change no row', () => {
  const base = reduceT3Stream(THREAD_ID, recordedTurn());
  const next = applyT3StreamItem(base, {
    kind: 'event',
    sequence: base.sequence! + 1,
    event: { id: 'evt-new', threadId: THREAD_ID, occurredAt: at(1), type: 'thread.some-future-event', payload: {} },
  });
  assert.equal(next.sequence, base.sequence! + 1);
  assert.deepEqual(projectT3Timeline(next).rows, projectT3Timeline(base).rows);
  const unknown = applyT3StreamItem(next, { kind: 'unknown-event', sequence: base.sequence! + 2, eventType: 'x' } as unknown as T3ThreadStreamItem);
  assert.equal(unknown.sequence, base.sequence! + 2);
  assert.equal(applyT3StreamItem(unknown, { kind: 'synchronized' }).synchronized, true);
});

test('a deduped turn item takes its text from the message', () => {
  let state = emptyT3ThreadState(THREAD_ID);
  state = applyT3StreamItem(state, {
    kind: 'event',
    sequence: 1,
    event: { id: 'e1', threadId: THREAD_ID, occurredAt: at(0), type: 'message.updated', payload: assistantMessage('full body', false, 10) },
  });
  state = applyT3StreamItem(state, {
    kind: 'event',
    sequence: 2,
    event: {
      id: 'e2',
      threadId: THREAD_ID,
      occurredAt: at(0),
      type: 'turn-item.updated',
      payload: {
        id: 'item-a',
        threadId: THREAD_ID,
        runId: null,
        ordinal: 1,
        status: 'completed',
        title: null,
        startedAt: at(0),
        completedAt: at(5),
        updatedAt: at(5),
        type: 'assistant_message',
        messageId: ASSISTANT_MESSAGE_ID,
        text: '',
        textOmitted: true,
      },
    },
  });
  assert.equal(state.turnItems[0]!.type === 'assistant_message' && state.turnItems[0]!.text, 'full body');
  assert.equal(messages(projectT3Timeline(state))[0]!.text, 'full body');
});

test('a run interrupted while a tool runs: the tool is Stopped and the fold says You stopped after', () => {
  const items = recordedTurn().slice(0, 16); // ls done, python running
  const state = reduceT3Stream(THREAD_ID, [
    ...items,
    {
      kind: 'event',
      sequence: 500,
      event: { id: 'e-int', threadId: THREAD_ID, occurredAt: at(12_040), type: 'run.updated', payload: { ...run('interrupted', 12_040) } },
    },
  ]);
  const timeline = projectT3Timeline(state);
  const [group] = groups(timeline);
  const [fold] = folds(timeline);
  assert.equal(fold!.label, 'You stopped after 12s');
  assert.equal(fold!.status, 'stopped');
  assert.equal(group!.status, 'stopped');
  assert.deepEqual(group!.tools.map((tool) => tool.label), ['Ran ls', 'Stopped python3']);
});

test('program names follow T3 Code rows on common command shapes', () => {
  const cases: Array<[string, string | null]> = [
    ['git status', 'git'],
    ['/bin/zsh -lc "git status --short"', 'git'],
    ["bash -lc 'cd app && npm test'", 'npm'],
    ['FOO=1 BAR=2 node script.js', 'node'],
    ['sudo -n make build', 'make'],
    ['/usr/bin/python3 check.py', 'python3'],
    ['cd sub; ls -la | head -5', 'ls'],
    ['cd only', null],
    ['', null],
  ];
  for (const [command, program] of cases) assert.equal(commandProgramName(command), program, command);
});

test('durations use T3 Code words', () => {
  assert.equal(formatT3Duration(174_000), '2m 54s');
  assert.equal(formatT3Duration(4_200), '4.2s');
  assert.equal(formatT3Duration(59_600), '1m 0s');
  assert.equal(formatT3Duration(3_725_000), '1h 2m 5s');
  assert.equal(formatT3Duration(300), '300ms');
});

test('group summary counts by action, two clauses then the rest', () => {
  const tool = (action: T3ToolRow['action'], label = 'x'): T3ToolRow => ({
    kind: 'tool', id: Math.random().toString(36), runId: 'r', action, label, words: { kind: 'named', name: label, failed: false }, program: null, purpose: null,
    command: null, outputTail: null, outputOmitted: false, exitCode: null, status: 'done', startedAt: null, completedAt: null,
  });
  assert.equal(summarizeT3Tools([tool('command')]), 'Ran 1 command');
  assert.equal(summarizeT3Tools([tool('command'), tool('edit'), tool('command')]), 'Ran 2 commands and changed 1 file');
  assert.equal(summarizeT3Tools([tool('command'), tool('edit'), tool('read'), tool('other')]), 'Ran 1 command, changed 1 file, and performed 2 other actions');
  // The same clauses as data, for the client's words (slice 2c).
  assert.deepEqual(countT3Tools([tool('command'), tool('edit'), tool('read'), tool('other')]), [
    { action: 'command', count: 1 }, { action: 'edit', count: 1 }, { action: 'rest', count: 2 },
  ]);
});

test('output tail keeps the last lines and drops the exit-code trailer', () => {
  const long = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n') + '\n<exited with exit code 2>';
  const tail = outputTail(long)!;
  assert.equal(tail.split('\n').length, 12);
  assert.ok(tail.endsWith('line 30'));
  assert.equal(outputTail(undefined), null);
  assert.equal(outputTail('   '), null);
  assert.equal(lsItem('running').status, 'running');
  assert.equal(pythonItem('running').status, 'running');
});

// ---------------------------------------------------------------------------
// Client, with a fake transport. No socket and no HTTP call leaves this process.
// ---------------------------------------------------------------------------

const TOKEN = 'synthetic-token-not-real-0000';

function fakeTransport(script: (frame: Record<string, unknown>, reply: (frame: unknown) => void) => void) {
  const requests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const sockets: string[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let handlers: T3SocketHandlers | null = null;
  const transport: T3Transport = {
    async request(url, init) {
      requests.push({ url, method: init.method, headers: init.headers });
      if (url.endsWith('/api/auth/websocket-ticket/rpc')) {
        return { status: 200, json: async () => ({ ticket: 'ws-ticket-1', expiresAt: at(60_000) }) };
      }
      if (url.endsWith('/api/auth/session')) {
        return { status: 200, json: async () => ({ authenticated: true, sessionMethod: 'bearer-access-token', scopes: ['orchestration:read', 'orchestration:operate'] }) };
      }
      return { status: 404, json: async () => ({}) };
    },
    openSocket(url, nextHandlers) {
      sockets.push(url);
      handlers = nextHandlers;
      queueMicrotask(() => handlers?.onOpen());
      return {
        send(text) {
          const frame = JSON.parse(text) as Record<string, unknown>;
          sent.push(frame);
          script(frame, (reply) => queueMicrotask(() => handlers?.onMessage(JSON.stringify(reply))));
        },
        close() {
          queueMicrotask(() => handlers?.onClose(1000));
        },
      };
    },
  };
  return { transport, requests, sockets, sent };
}

test('client: bearer and protocol header on HTTP, ticket in the websocket URL with orchestrationProtocol=2', async () => {
  const fake = fakeTransport(() => {});
  const client = new T3EngineClient({ token: () => TOKEN, transport: fake.transport, origin: 'http://127.0.0.1:47831' });
  const session = await client.session();
  assert.deepEqual(session, { authenticated: true, scopes: ['orchestration:read', 'orchestration:operate'] });
  const connection = await client.connect();
  connection.close();
  for (const request of fake.requests) {
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers['x-t3-orchestration-protocol'], '2');
    assert.equal(request.headers.origin, 'http://127.0.0.1:47831');
  }
  assert.deepEqual(fake.requests.map((request) => `${request.method} ${new URL(request.url).pathname}`), [
    'GET /api/auth/session',
    'POST /api/auth/websocket-ticket/rpc',
  ]);
  const ws = new URL(fake.sockets[0]!);
  assert.equal(ws.origin, 'ws://127.0.0.1:3773');
  assert.equal(ws.pathname, '/ws');
  assert.equal(ws.searchParams.get('orchestrationProtocol'), '2');
  assert.equal(ws.searchParams.get('wsTicket'), 'ws-ticket-1');
  assert.ok(!fake.sockets[0]!.includes(TOKEN), 'the bearer token never goes in the socket URL');
});

test('client: no token -> T3_NO_TOKEN before any request; a refused ticket never repeats the token', async () => {
  const fake = fakeTransport(() => {});
  await assert.rejects(new T3EngineClient({ token: () => undefined, transport: fake.transport }).connect(), (error: unknown) => {
    assert.ok(error instanceof T3EngineError);
    assert.equal(error.code, 'T3_NO_TOKEN');
    return true;
  });
  assert.equal(fake.requests.length, 0);

  const refusing: T3Transport = { ...fake.transport, request: async () => ({ status: 401, json: async () => ({ error: 'unauthorized' }) }) };
  await assert.rejects(new T3EngineClient({ token: () => TOKEN, transport: refusing }).connect(), (error: unknown) => {
    assert.ok(error instanceof T3EngineError);
    assert.equal(error.code, 'T3_AUTH_REFUSED');
    assert.ok(!error.message.includes(TOKEN));
    return true;
  });
});

test('watchT3Thread: subscribes read-only, acks each chunk, answers Ping, and builds the fixture timeline', async () => {
  const turn = recordedTurn();
  const fake = fakeTransport((frame, reply) => {
    if (frame._tag === 'Request' && frame.tag === 'orchestration.subscribeThread') {
      reply({ _tag: 'Ping' });
      // The server sends the stream in a few chunks.
      for (let index = 0; index < turn.length; index += 10) {
        reply({ _tag: 'Chunk', requestId: frame.id, values: turn.slice(index, index + 10) });
      }
      reply({ _tag: 'Exit', requestId: frame.id, exit: { _tag: 'Success', value: null } });
    }
  });
  const client = new T3EngineClient({ token: async () => TOKEN, transport: fake.transport });
  const seen: T3Timeline[] = [];
  const watch = await watchT3Thread(client, THREAD_ID, (timeline) => seen.push(timeline));
  await watch.done;

  const requests = fake.sent.filter((frame) => frame._tag === 'Request');
  assert.deepEqual(requests.map((frame) => frame.tag), ['orchestration.subscribeThread'], 'read side sends no other RPC');
  assert.deepEqual(requests[0]!.payload, { threadId: THREAD_ID });
  assert.equal(fake.sent.filter((frame) => frame._tag === 'Ack').length, Math.ceil(turn.length / 10));
  assert.equal(fake.sent.filter((frame) => frame._tag === 'Pong').length, 1);

  const timeline = watch.current();
  assert.equal(timeline.sequence, reduceT3Stream(THREAD_ID, turn).sequence);
  assert.deepEqual(groups(timeline)[0]!.tools.map((tool) => tool.label), ['Ran ls', 'Failed python3']);
  assert.ok(seen.length > 1);
  assert.ok(!JSON.stringify(timeline).includes(TOKEN), 'the timeline never carries the token');
  watch.close();
});

test('projectT3Timeline: anchors historical delegated-task messages without turn items chronologically instead of dumping at bottom', () => {
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, [
    {
      kind: 'snapshot',
      snapshotSequence: 1,
      projection: {
        thread: { id: THREAD_ID },
        runs: [
          { id: 'run-1', threadId: THREAD_ID, ordinal: 1, userMessageId: 'msg-del-1', status: 'completed', requestedAt: '2026-12-01T10:00:00.000Z', startedAt: '2026-12-01T10:00:01.000Z', completedAt: '2026-12-01T10:00:10.000Z' },
          { id: 'run-2', threadId: THREAD_ID, ordinal: 2, userMessageId: 'msg-user-2', status: 'completed', requestedAt: '2026-12-01T17:00:00.000Z', startedAt: '2026-12-01T17:00:01.000Z', completedAt: '2026-12-01T17:00:05.000Z' },
        ],
        messages: [
          { id: 'msg-del-1', threadId: THREAD_ID, runId: 'run-1', nodeId: null, role: 'user', text: 'Delegated task node:delegated-task:1 (Astra Judge) [completed]. Done', streaming: false, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' },
          { id: 'msg-del-orphan', threadId: THREAD_ID, runId: null, nodeId: null, role: 'user', text: 'Delegated task node:delegated-task:2 (Orphan Judge) [completed]. Done', streaming: false, createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z' },
          { id: 'msg-asst-1', threadId: THREAD_ID, runId: 'run-1', nodeId: null, role: 'assistant', text: 'Handled Astra', streaming: false, createdAt: '2026-12-01T10:00:08.000Z', updatedAt: '2026-12-01T10:00:08.000Z' },
          { id: 'msg-user-2', threadId: THREAD_ID, runId: 'run-2', nodeId: null, role: 'user', text: 'Latest question', streaming: false, createdAt: '2026-12-01T17:00:00.000Z', updatedAt: '2026-12-01T17:00:00.000Z' },
          { id: 'msg-asst-2', threadId: THREAD_ID, runId: 'run-2', nodeId: null, role: 'assistant', text: 'Latest reply', streaming: false, createdAt: '2026-12-01T17:00:04.000Z', updatedAt: '2026-12-01T17:00:04.000Z' },
          { id: 'msg-newest-pending', threadId: THREAD_ID, runId: 'run-3', nodeId: null, role: 'user', text: 'Just sent', streaming: false, createdAt: '2026-12-01T17:05:00.000Z', updatedAt: '2026-12-01T17:05:00.000Z' },
        ],
        turnItems: [
          { id: 'ti-a1', threadId: THREAD_ID, runId: 'run-1', ordinal: 1, status: 'completed', title: null, startedAt: '2026-12-01T10:00:08.000Z', completedAt: '2026-12-01T10:00:08.000Z', updatedAt: '2026-12-01T10:00:08.000Z', type: 'assistant_message', messageId: 'msg-asst-1', text: 'Handled Astra' },
          { id: 'ti-u2', threadId: THREAD_ID, runId: 'run-2', ordinal: 2, status: 'completed', title: null, startedAt: '2026-12-01T17:00:00.000Z', completedAt: '2026-12-01T17:00:00.000Z', updatedAt: '2026-12-01T17:00:00.000Z', type: 'user_message', messageId: 'msg-user-2', text: 'Latest question' },
          { id: 'ti-a2', threadId: THREAD_ID, runId: 'run-2', ordinal: 3, status: 'completed', title: null, startedAt: '2026-12-01T17:00:04.000Z', completedAt: '2026-12-01T17:00:04.000Z', updatedAt: '2026-12-01T17:00:04.000Z', type: 'assistant_message', messageId: 'msg-asst-2', text: 'Latest reply' },
        ],
      },
    },
  ]));

  assert.deepEqual(
    timeline.rows.map((row) => row.id),
    ['msg-del-1', 'msg-asst-1', 'msg-del-orphan', 'msg-user-2', 'msg-asst-2', 'msg-newest-pending'],
    'delegated messages anchor to their run or timestamp while brand-new pending messages stay at the bottom',
  );
});
