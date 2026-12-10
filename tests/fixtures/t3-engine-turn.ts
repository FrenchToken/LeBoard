// Recorded-shape fixture for the T3 engine adapter (#530, slice 1).
// One T3 Code thread, one turn: the user asks to list files and run a script;
// the agent runs `ls -la` (exit 0) and `python3 check.py` (exit 1), streams its
// answer, and the run completes. All content is synthetic.
//
// Provenance of each part (no live recording yet: the Board holds no T3 token):
// [LOG]    seen in the real spike run of #489 (T3 Code 0.1.3, 19 Nov 2026):
//          - stream item kinds `snapshot` (with `snapshotSequence`, `projection`) and `event`
//            (with `sequence`, `event`), one increasing sequence per event;
//          - the projection keys of the snapshot (PROJECTION_KEYS below);
//          - the event types and their order around a turn (thread.metadata-updated,
//            checkpoint-scope.created, node.updated, run.updated starting -> running ->
//            waiting -> completed, provider-*.updated, run-attempt.updated,
//            message.updated, turn-item.updated, checkpoint.captured);
//          - `turn-item.updated` payload is the item itself, with `type` and `status`
//            (`reasoning`, `assistant_message`, `checkpoint`, `command_execution`; `completed`);
//          - `message.updated` payload is the message itself, with `text` and no `type`/`status`;
//          - `run.updated` payload is the run itself, with `status`;
//          - the thread id shape `thread:project:<uuid>:<uuid>`;
//          - the model selection `{ instanceId: 'claudeAgent', model: 'claude-haiku-5-5' }`.
// [SCHEMA] read from T3 Code `packages/contracts/src/orchestrationV2.ts` at commit 34b12bea,
//          not seen on the wire: every other field name (ordinal, messageId, runId, input,
//          output, exitCode, title, startedAt, completedAt, streaming, role, ...), the
//          event envelope fields (id, threadId, runId, occurredAt), `running` and `failed`
//          item statuses, and the user message living in the snapshot.
// [SYNTHETIC] the ids, times, commands, outputs and texts.
//
// A real 0.1.3 stream now exists: `t3-real-0.1.3.json` (tests/t3-real-frames.test.ts). Where this
// synthetic turn differs from it: on the real stream a Claude command item has no `title`, no
// `output` and no `exitCode` (it has `outputOmitted: true`); its `input` is the bare command (`ls -la`),
// not `/bin/zsh -lc "..."`; T3 adds its own « Preparing workspace » command item; the reasoning item
// comes before the commands; `thread.metadata-updated` was not seen. This fixture keeps the outputs
// and exit codes to test the failure rules, which the real stream could not show.

import type { T3DomainEvent, T3Run, T3ThreadStreamItem, T3TurnItem } from '../../server/t3-engine';

// [LOG] keys of `snapshot.projection` in the spike run.
export const PROJECTION_KEYS = [
  'thread', 'runs', 'attempts', 'nodes', 'subagents', 'providerSessions', 'providerThreads',
  'providerTurns', 'runtimeRequests', 'messages', 'plans', 'turnItems', 'checkpointScopes',
  'checkpoints', 'contextHandoffs', 'contextTransfers', 'visibleTurnItems', 'updatedAt',
] as const;

// [LOG] id shape, [SYNTHETIC] values.
export const THREAD_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002';
export const OTHER_THREAD_ID = 'thread:project:00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000099';
export const RUN_ID = 'run-0001';
export const USER_MESSAGE_ID = 'msg-user-0001';
export const ASSISTANT_MESSAGE_ID = 'msg-assistant-0001';
export const FINAL_TEXT =
  'The folder holds `check.py` and `notes.txt`. `python3 check.py` failed: it expects a `data.csv` file that is missing.';

const T0 = Date.parse('2026-11-19T10:00:00.000Z');
export const at = (ms: number) => new Date(T0 + ms).toISOString();

// [SCHEMA] OrchestrationV2Run fields; [LOG] status sequence; [SYNTHETIC] values.
export function run(status: T3Run['status'], completedMs: number | null = null): T3Run {
  return {
    id: RUN_ID,
    threadId: THREAD_ID,
    ordinal: 1,
    providerInstanceId: 'claudeAgent',
    modelSelection: { instanceId: 'claudeAgent', model: 'claude-haiku-5-5' },
    providerThreadId: null,
    userMessageId: USER_MESSAGE_ID,
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: at(0),
    startedAt: status === 'starting' ? null : at(40),
    completedAt: completedMs === null ? null : at(completedMs),
    checkpointId: null,
    contextHandoffId: null,
  } as T3Run;
}

// [SCHEMA] OrchestrationV2TurnItemBaseFields.
function itemBase(id: string, ordinal: number, status: T3TurnItem['status'], startMs: number, endMs: number | null) {
  return {
    id,
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title: null as string | null,
    startedAt: at(startMs),
    completedAt: endMs === null ? null : at(endMs),
    updatedAt: at(endMs ?? startMs),
  };
}

export function lsItem(status: 'running' | 'completed'): T3TurnItem {
  return {
    ...itemBase('item-cmd-ls', 2, status, 3_000, status === 'running' ? null : 3_200),
    type: 'command_execution',
    title: 'List the files in the project folder',
    input: '/bin/zsh -lc "ls -la"',
    ...(status === 'completed'
      ? { output: 'total 16\n-rw-r--r--  1 dev  staff  120 check.py\n-rw-r--r--  1 dev  staff   48 notes.txt\n<exited with exit code 0>', exitCode: 0 }
      : {}),
  } as T3TurnItem;
}

export function pythonItem(status: 'running' | 'failed'): T3TurnItem {
  return {
    ...itemBase('item-cmd-python', 3, status, 4_000, status === 'running' ? null : 6_500),
    type: 'command_execution',
    title: 'Run the check script',
    input: 'python3 check.py',
    ...(status === 'failed'
      ? {
          output:
            'Traceback (most recent call last):\n  File "check.py", line 3, in <module>\n    open("data.csv")\nFileNotFoundError: [Errno 2] No such file or directory: \'data.csv\'',
          exitCode: 1,
        }
      : {}),
  } as T3TurnItem;
}

const userItem: T3TurnItem = {
  ...itemBase('item-user-0001', 1, 'completed', 0, 0),
  type: 'user_message',
  messageId: USER_MESSAGE_ID,
  inputIntent: 'turn_start',
  text: 'list the files and run check.py',
  attachments: [],
} as T3TurnItem;

const userMessage = {
  id: USER_MESSAGE_ID,
  threadId: THREAD_ID,
  runId: RUN_ID,
  nodeId: null,
  role: 'user' as const,
  text: 'list the files and run check.py',
  attachments: [],
  streaming: false,
  createdAt: at(0),
  updatedAt: at(0),
};

export function assistantMessage(text: string, streaming: boolean, ms: number) {
  return {
    id: ASSISTANT_MESSAGE_ID,
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    role: 'assistant' as const,
    text,
    attachments: [],
    streaming,
    createdAt: at(170_000),
    updatedAt: at(ms),
  };
}

let sequence = 100;
const ev = (type: string, payload: unknown, ms: number, threadId = THREAD_ID): T3ThreadStreamItem => {
  sequence += 1;
  return {
    kind: 'event',
    sequence,
    // [SCHEMA] OrchestrationV2EventBase envelope.
    event: { id: `evt-${sequence}`, threadId, runId: RUN_ID, occurredAt: at(ms), type, payload } as T3DomainEvent,
  };
};
const opaque = { synthetic: true }; // payloads of events the Board does not read

function buildTurn(): T3ThreadStreamItem[] {
  sequence = 100;
  const projection = Object.fromEntries(PROJECTION_KEYS.map((key) => [key, []])) as Record<string, unknown>;
  projection.thread = { id: THREAD_ID, title: 'scratch thread' };
  projection.messages = [userMessage];
  projection.turnItems = [userItem];
  projection.updatedAt = at(0);
  const items: T3ThreadStreamItem[] = [
    { kind: 'snapshot', snapshotSequence: 100, projection: projection as never },
    ev('thread.metadata-updated', opaque, 10),
    ev('checkpoint-scope.created', opaque, 10),
    ev('node.updated', opaque, 10),
    ev('run.updated', run('starting'), 10),
    ev('provider-session.attached', opaque, 30),
    ev('provider-session.updated', opaque, 40),
    ev('provider-thread.updated', opaque, 40),
    ev('run.updated', run('running'), 40),
    ev('run-attempt.updated', opaque, 40),
    ev('node.updated', opaque, 40),
    ev('provider-turn.updated', opaque, 2_100),
    ev('provider-thread.updated', opaque, 2_100),
    ev('turn-item.updated', lsItem('running'), 3_000),
    ev('turn-item.updated', lsItem('completed'), 3_200),
    ev('turn-item.updated', pythonItem('running'), 4_000),
    ev('turn-item.updated', pythonItem('failed'), 6_500),
    ev('provider-turn.updated', opaque, 7_000),
    ev(
      'turn-item.updated',
      { ...itemBase('item-reasoning', 4, 'completed', 7_000, 9_000), type: 'reasoning', text: 'The script needs a data file.', streaming: false },
      9_000,
    ),
    ev('node.updated', opaque, 9_000),
  ];
  // [LOG] message.updated carries the whole text so far; [SYNTHETIC] the cut points.
  for (const cut of [12, 40, 80]) items.push(ev('message.updated', assistantMessage(FINAL_TEXT.slice(0, cut), true, 170_000 + cut), 170_000 + cut));
  items.push(
    ev('message.updated', assistantMessage(FINAL_TEXT, false, 173_500), 173_500),
    ev(
      'turn-item.updated',
      {
        ...itemBase('item-assistant-0001', 5, 'completed', 170_000, 173_500),
        type: 'assistant_message',
        messageId: ASSISTANT_MESSAGE_ID,
        text: FINAL_TEXT,
        streaming: false,
      },
      173_500,
    ),
    ev('provider-turn.updated', opaque, 173_600),
    ev('provider-turn.updated', opaque, 173_700),
    ev('provider-thread.updated', opaque, 173_700),
    ev('run-attempt.updated', opaque, 173_800),
    ev('run.updated', run('waiting'), 173_800),
    ev('node.updated', opaque, 173_800),
    ev('provider-thread.updated', opaque, 173_800),
    ev('checkpoint.captured', opaque, 174_000),
    ev('checkpoint.captured', opaque, 174_000),
    ev(
      'turn-item.updated',
      { ...itemBase('item-checkpoint', 6, 'completed', 174_000, 174_000), type: 'checkpoint', checkpointId: 'cp-1', scopeId: 'scope-1', files: [] },
      174_000,
    ),
    ev('run.updated', run('completed', 174_040), 174_040),
    ev('node.updated', opaque, 174_040),
  );
  return items;
}

/** The whole turn, in stream order. A fresh copy on each call. */
export function recordedTurn(): T3ThreadStreamItem[] {
  return buildTurn();
}

/** An event of another thread on the same socket (must be ignored). */
export function otherThreadEvent(seq: number): T3ThreadStreamItem {
  return {
    kind: 'event',
    sequence: seq,
    event: {
      id: `evt-other-${seq}`,
      threadId: OTHER_THREAD_ID,
      occurredAt: at(1),
      type: 'message.updated',
      payload: { ...assistantMessage('text of another thread', false, 1), threadId: OTHER_THREAD_ID, id: 'msg-other' },
    } as T3DomainEvent,
  };
}
