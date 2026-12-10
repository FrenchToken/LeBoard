import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectT3Timeline, reduceT3Stream, type T3ThreadStreamItem } from '../server/t3-engine';
import { T3RpcConnection, type T3SocketHandlers, type T3Transport } from '../server/t3-client';
import type { T3ApprovalRow, T3MessageRow, T3NoticeRow, T3WorkGroup } from '../shared/t3-chat';

/*
 * #530: the adapter against ONE real stream of T3 Code 0.1.3 (19 Nov 2026, approval-required mode).
 * The turn stops at the approval request of the second command: the recorder never approved it,
 * so the outputs after approval, the exit code 3 and the end of the run are not in it.
 * The fixture is redacted (scratch folder, no token, no ticket); see the PR for the line-by-line check.
 */

interface RecordedFrame {
  t: number;
  dir: 'in' | 'out';
  frame: { _tag: string; id?: string; requestId?: string; tag?: string; values?: unknown[]; exit?: { _tag: string; value?: unknown } };
}
const recording = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/t3-real-0.1.3.json'), 'utf8')) as {
  t3: { serverVersion: string; orchestrationProtocolVersion: number };
  frames: RecordedFrame[];
};
const frames = recording.frames;
const subscribe = frames.find((entry) => entry.dir === 'out' && entry.frame.tag === 'orchestration.subscribeThread')!;
const SUBSCRIBE_ID = subscribe.frame.id!;
const THREAD_ID = (subscribe.frame as unknown as { payload: { threadId: string } }).payload.threadId;
const streamItems = (): T3ThreadStreamItem[] =>
  frames
    .filter((entry) => entry.dir === 'in' && entry.frame._tag === 'Chunk' && entry.frame.requestId === SUBSCRIBE_ID)
    .flatMap((entry) => entry.frame.values as T3ThreadStreamItem[]);

test('real 0.1.3 frames: the recording is the one the adapter targets', () => {
  assert.equal(recording.t3.serverVersion, '0.1.3');
  assert.equal(recording.t3.orchestrationProtocolVersion, 2);
  assert.equal(frames.length, 34);
  const items = streamItems();
  assert.equal(items[0]!.kind, 'snapshot');
  assert.ok(items.slice(1).every((item) => item.kind === 'event'));
  // One increasing sequence: snapshot 51492, then 51493 to 51521 with no gap.
  const sequences = items.slice(1).map((item) => (item as { sequence: number }).sequence);
  assert.deepEqual(sequences, Array.from({ length: 29 }, (_, index) => 51_493 + index));
});

test('real 0.1.3 frames: projected rows of the turn up to the approval request', () => {
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, streamItems()));
  assert.equal(timeline.sequence, 51_521);
  assert.equal(timeline.working, true, 'the run is still « running » while T3 waits for the approval');
  assert.equal(timeline.waitingForApproval, true);
  assert.deepEqual(
    timeline.rows.map((row) => row.kind),
    ['message', 'notice', 'reasoning', 'work-group', 'message', 'work-group', 'approval'],
  );
  const [prompt, notice, reasoning, lsGroup, answer, pythonGroup, approval] = timeline.rows as [
    T3MessageRow,
    T3NoticeRow,
    { kind: 'reasoning'; text: string; streaming: boolean },
    T3WorkGroup,
    T3MessageRow,
    T3WorkGroup,
    T3ApprovalRow,
  ];
  assert.equal(reasoning.kind, 'reasoning');
  assert.ok(reasoning.text.length > 0, 'real T3 0.1.3 reasoning text is surfaced in the timeline');

  assert.equal(prompt.role, 'user');
  assert.match(prompt.text, /^In this empty folder, do exactly these steps/u);

  // T3's own workspace step is a `command_execution` item; it must not read « Ran Preparing ».
  assert.deepEqual({ level: notice.level, text: notice.text }, { level: 'info', text: 'Workspace ready' });

  // The reasoning item sits between the workspace step and `ls -la`; it is not drawn and splits nothing.
  assert.equal(lsGroup.label, 'Ran ls');
  assert.equal(lsGroup.status, 'done');
  const [ls] = lsGroup.tools;
  assert.equal(ls!.command, 'ls -la');
  assert.equal(ls!.purpose, null, 'T3 0.1.3 sends no title on a Claude tool call');
  assert.equal(ls!.outputOmitted, true, 'T3 0.1.3 withholds the output on the stream');
  assert.equal(ls!.outputTail, null);
  assert.equal(ls!.exitCode, null, 'no exitCode field on a finished Claude command');

  assert.equal(answer.role, 'assistant');
  assert.equal(answer.text, 'The folder is empty; `ls -la` shows only the `.` and `..` entries.');
  assert.equal(answer.streaming, false);

  assert.equal(pythonGroup.label, 'Running python3');
  assert.equal(pythonGroup.status, 'running');
  assert.equal(pythonGroup.tools[0]!.command, 'python3 -c "import sys; sys.exit(3)"');

  assert.equal(approval.waiting, true);
  assert.equal(approval.requestKind, 'command');
  assert.equal(approval.command, 'python3 -c "import sys; sys.exit(3)"', 'read from the tool call with the same native id');
  assert.equal(approval.prompt, 'Run Python command that exits with code 3');
  assert.equal(approval.text, 'Waiting for your approval in T3 Code: python3 -c "import sys; sys.exit(3)"');

  assert.ok(!timeline.rows.some((row) => row.kind === 'turn-fold'), 'an unsettled run never folds');
});

test('real 0.1.3 frames: before the approval request arrives, nothing waits', () => {
  const items = streamItems().filter((item) => item.kind !== 'event' || item.sequence < 51_518);
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, items));
  assert.equal(timeline.waitingForApproval, false);
  assert.ok(!timeline.rows.some((row) => row.kind === 'approval'));
});

test('real 0.1.3 frames: an approval left « waiting » after its run settled no longer waits', () => {
  const items = streamItems();
  const runEvent = [...items].reverse().find((item) => item.kind === 'event' && item.event.type === 'run.updated') as Extract<
    T3ThreadStreamItem,
    { kind: 'event' }
  >;
  const settled: T3ThreadStreamItem = {
    kind: 'event',
    sequence: 51_522,
    event: {
      ...runEvent.event,
      type: 'run.updated',
      payload: { ...(runEvent.event.payload as object), status: 'interrupted', completedAt: '2026-11-19T22:32:28.000Z' },
    } as never,
  };
  const timeline = projectT3Timeline(reduceT3Stream(THREAD_ID, [...items, settled]));
  const approval = timeline.rows.find((row): row is T3ApprovalRow => row.kind === 'approval')!;
  assert.equal(approval.waiting, false);
  assert.equal(approval.text, 'Approval asked in T3 Code: python3 -c "import sys; sys.exit(3)"');
  assert.equal(timeline.waitingForApproval, false);
});

test('real 0.1.3 frames: the RPC connection acks every recorded chunk, as the recorder did', async () => {
  let handlers: T3SocketHandlers | undefined;
  const sent: { _tag: string; requestId?: string }[] = [];
  const transport: T3Transport = {
    request: async () => {
      throw new Error('no HTTP in this test');
    },
    openSocket(_url, h) {
      handlers = h;
      queueMicrotask(() => h.onOpen());
      return { send: (text) => sent.push(JSON.parse(text)), close: () => undefined };
    },
  };
  const connection = new T3RpcConnection('ws://test/ws', transport, 1_000);
  await connection.open();
  const values: unknown[] = [];
  const call = connection.call('orchestration.subscribeThread', { threadId: THREAD_ID }, (value) => values.push(value));
  call.done.catch(() => undefined);
  // Replay the incoming frames of the subscription, renamed to the request id this connection chose.
  const incoming = frames.filter((entry) => entry.dir === 'in' && entry.frame.requestId === SUBSCRIBE_ID);
  for (const entry of incoming) handlers!.onMessage(JSON.stringify({ ...entry.frame, requestId: call.requestId }));
  const recordedAcks = frames.filter((entry) => entry.dir === 'out' && entry.frame._tag === 'Ack' && entry.frame.requestId === SUBSCRIBE_ID);
  const acks = sent.filter((frame) => frame._tag === 'Ack');
  assert.equal(acks.length, recordedAcks.length);
  assert.ok(acks.every((frame) => frame.requestId === call.requestId));
  assert.equal(values.length, streamItems().length);
  connection.close();
});
