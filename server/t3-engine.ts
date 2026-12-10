// T3 Code engine adapter, read side (#530, slice 1).
//
// Turns the event stream of one T3 Code thread (`orchestration.subscribeThread`,
// orchestration protocol 2) into the Board's chat timeline (`shared/t3-chat.ts`).
// Pure functions only: no I/O, no clock, no dependency. The transport lives in
// `server/t3-client.ts`.
//
// Parts of this file are ported from T3 Code (https://github.com/pingdotgg/t3code),
// commit 34b12bea8e7f0c1b721ad3be7c13a78b630030da, under the MIT License:
//
//   MIT License
//   Copyright (c) 2026 T3 Tools Inc.
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
//
// Ported parts, each marked « Ported from » below:
// - the event cases of `packages/client-runtime/src/state/orchestrationV2Projection.ts`
//   (upsert by id, other threads ignored, deduped message bodies restored);
// - `formatDuration` of `packages/shared/src/orchestrationTiming.ts`;
// - the row words of `apps/web/src/components/chat/MessagesTimeline.logic.ts`
//   (« Ran {program} », « Failed {program} », « Worked for {duration} ») and the
//   group counts of `packages/client-runtime/src/work-log/presentation.ts`;
// - `dynamicToolTitle` and `formatSearchToolLabel` of `packages/shared/src/toolActivity.ts`;
// - `toolOutputIndicatesFailure` of `packages/shared/src/toolOutput.ts` (the output-text failure scan);
// - the tool grouping and the turn fold of `apps/web/src/components/chat/MessagesTimeline.logic.ts`
//   (`deriveMessagesTimelineRows`, `deriveTurnFolds`, `deriveTerminalAssistantMessageIds`).
// The program-name parser is a short Board version of T3's
// `packages/client-runtime/src/work-log/commandLabel.ts` (1,435 lines), not a copy; its
// separator rule (`splitFirstShellCommand`: split only outside quotes, backticks and `$(...)`) is ported.

import type {
  T3ApprovalRow,
  T3ChatStatus,
  T3MessageRow,
  T3NoticeRow,
  T3PlanRow,
  T3ReasoningRow,
  T3SubagentRow,
  T3Timeline,
  T3TimelineRow,
  T3TokenUsage,
  T3ToolAction,
  T3ToolCount,
  T3ToolRow,
  T3TurnFold,
  T3WorkGroup,
} from '../shared/t3-chat';
import { formatT3Duration } from '../shared/t3-chat';

// ---------------------------------------------------------------------------
// Wire types: the subset of `packages/contracts/src/orchestrationV2.ts` the
// Board reads. Dates are ISO strings on the wire (Schema.DateTimeUtc encoded).
// Fields the Board does not read are left out; unknown fields pass through.
// ---------------------------------------------------------------------------

export const T3_ORCHESTRATION_PROTOCOL = 2;

export type T3RunStatus =
  | 'preparing'
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'interrupted'
  | 'failed'
  | 'cancelled'
  | 'rolled_back';

export interface T3Run {
  id: string;
  threadId: string;
  ordinal: number;
  userMessageId: string;
  status: T3RunStatus;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  workStartedAt?: string;
  provider?: string | null;
  model?: string | null;
  modelSelection?: { provider?: string | null; instanceId?: string | null; model?: string | null } | null;
  usage?: Record<string, unknown> | null;
  tokenUsage?: Record<string, unknown> | null;
}

export interface T3ConversationMessage {
  id: string;
  threadId: string;
  runId: string | null;
  nodeId: string | null;
  role: 'user' | 'assistant' | 'system';
  text: string;
  streaming: boolean;
  createdAt: string;
  updatedAt: string;
}

export type T3TurnItemStatus =
  | 'idle'
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

/** The provider's own id of an item (seen on 0.1.3: `toolu_...`, `msg_...:thinking:0`, a uuid). */
export interface T3NativeRef {
  nativeId: string;
  strength?: 'strong' | 'weak';
}

interface T3TurnItemBase {
  id: string;
  threadId: string;
  runId: string | null;
  /**
   * Seen on 0.1.3: a tool call and its approval request share the same `nativeId` (the provider's
   * tool-use id). Null for items T3 makes itself (the prompt, the workspace preparation).
   */
  nativeItemRef?: T3NativeRef | null;
  ordinal: number;
  status: T3TurnItemStatus;
  title: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export type T3TurnItem =
  | (T3TurnItemBase & {
      type: 'user_message' | 'assistant_message';
      messageId: string;
      text: string;
      /** Same text as message `messageId`; the stream left it out. */
      textOmitted?: true;
      streaming?: boolean;
    })
  | (T3TurnItemBase & { type: 'reasoning'; text: string; streaming: boolean })
  | (T3TurnItemBase & {
      type: 'command_execution';
      input: string;
      output?: string;
      outputOmitted?: boolean;
      outputIndicatesFailure?: boolean;
      exitCode?: number;
    })
  | (T3TurnItemBase & {
      type: 'file_change';
      fileName: string;
      additions?: number;
      deletions?: number;
      diff?: string;
      patch?: string;
      unifiedDiff?: string;
      oldText?: string;
      newText?: string;
    })
  | (T3TurnItemBase & { type: 'file_search'; pattern?: string })
  | (T3TurnItemBase & { type: 'web_search'; patterns?: string[] })
  | (T3TurnItemBase & {
      type: 'dynamic_tool';
      toolName: string | null;
      input: unknown;
      output?: unknown;
      outputOmitted?: boolean;
    })
  | (T3TurnItemBase & { type: 'system_notice'; message: string; level?: 'info' | 'warning' | 'error' })
  | (T3TurnItemBase & { type: 'error'; failure: { class: string; message: string } })
  // Seen on 0.1.3 (status `waiting`): `requestId` names the runtime request, `requestKind` is
  // « command », `prompt` is T3's one-line summary, `reason` « This command requires approval ».
  // The command line itself is not on this item: it is on the tool call with the same `nativeItemRef`.
  | (T3TurnItemBase & {
      type: 'approval_request';
      requestId?: string;
      requestKind?: string;
      prompt?: string | null;
      reason?: string | null;
    })
  | (T3TurnItemBase & {
      type: 'proposed_plan';
      planMarkdown?: string;
      markdown?: string;
      text?: string;
      plan?: string;
      streaming?: boolean;
      actionable?: boolean;
      decision?: string | null;
    })
  | (T3TurnItemBase & {
      type: 'subagent' | 'thread_created' | 'handoff' | 'fork';
      childThreadId?: string | null;
      targetThreadId?: string | null;
      createdThreadId?: string | null;
      subagentThreadId?: string | null;
      prompt?: string | null;
      description?: string | null;
      provider?: string | null;
      model?: string | null;
      modelSelection?: { provider?: string | null; model?: string | null } | null;
    })
  // Every other item type (checkpoint, todo_list, ...): kept, not drawn.
  | (T3TurnItemBase & { type: T3OtherTurnItemType });

export type T3OtherTurnItemType =
  | 'notification'
  | 'todo_list'
  | 'user_input_request'
  | 'checkpoint'
  | 'run_interrupt_request'
  | 'run_interrupt_result'
  | 'compaction'
  | 'secret_request'
  | 'link_request';

interface T3EventBase {
  id: string;
  threadId: string;
  runId?: string;
  occurredAt: string;
}

export type T3DomainEvent =
  | (T3EventBase & { type: 'run.created' | 'run.updated'; payload: T3Run })
  | (T3EventBase & { type: 'message.updated'; payload: T3ConversationMessage })
  | (T3EventBase & { type: 'turn-item.updated'; payload: T3TurnItem })
  // Every other event type: the sequence advances, the timeline does not change.
  | (T3EventBase & { type: string & {}; payload?: unknown });

export interface T3ThreadProjection {
  /** Seen on 0.1.3: the thread record also carries `title`, `projectId`, `modelSelection`, `runtimeMode`, `interactionMode`. */
  thread: {
    id: string;
    title?: string | null;
    projectId?: string | null;
    provider?: string | null;
    model?: string | null;
    modelSelection?: { provider?: string | null; instanceId?: string | null; model?: string | null } | null;
    runtimeMode?: string | null;
    interactionMode?: string | null;
  };
  runs: T3Run[];
  messages: T3ConversationMessage[];
  turnItems: T3TurnItem[];
}

/** One chunk value of `orchestration.subscribeThread` (OrchestrationV2ThreadStreamItem). */
export type T3ThreadStreamItem =
  | { kind: 'synchronized' }
  | { kind: 'snapshot'; snapshotSequence: number; projection: T3ThreadProjection }
  | { kind: 'event'; sequence: number; event: T3DomainEvent };

// ---------------------------------------------------------------------------
// Reducer: stream items -> thread state. Ported from orchestrationV2Projection.ts
// (only the run, message and turn-item cases; the Board keeps no other entity).
// ---------------------------------------------------------------------------

export interface T3ThreadState {
  threadId: string;
  /** Last stream sequence applied, or null before the snapshot. */
  sequence: number | null;
  synchronized: boolean;
  /** The thread's title and project id, from the snapshot's thread record. */
  title: string | null;
  projectId: string | null;
  provider?: string | null;
  model?: string | null;
  runtimeMode?: string | null;
  interactionMode?: string | null;
  runs: readonly T3Run[];
  messages: readonly T3ConversationMessage[];
  turnItems: readonly T3TurnItem[];
}

export function emptyT3ThreadState(threadId: string): T3ThreadState {
  return { threadId, sequence: null, synchronized: false, title: null, projectId: null, runs: [], messages: [], turnItems: [] };
}

// Ported from T3 Code orchestrationV2Projection.ts `upsertEntity` (MIT, 34b12bea).
function upsertEntity<T extends { readonly id: unknown }>(items: readonly T[], item: T): readonly T[] {
  const index = items.findIndex((candidate) => candidate.id === item.id);
  if (index === -1) return [...items, item];
  const next = [...items];
  next[index] = item;
  return next;
}

// Ported from T3 Code `restoreTurnItemBodies` (orchestrationV2DedupedBodies): a
// deduped item repeats a message the stream just sent, so search newest first.
function restoreTurnItemBody(item: T3TurnItem, messages: readonly T3ConversationMessage[]): T3TurnItem {
  if ((item.type === 'user_message' || item.type === 'assistant_message') && item.textOmitted) {
    let text: string | undefined;
    for (let index = messages.length - 1; index >= 0 && text === undefined; index -= 1) {
      if (messages[index]!.id === item.messageId) text = messages[index]!.text;
    }
    if (text !== undefined) {
      const { textOmitted: _omitted, ...rest } = item;
      return { ...rest, text };
    }
  }
  return item;
}

export function applyT3StreamItem(state: T3ThreadState, item: T3ThreadStreamItem): T3ThreadState {
  switch (item.kind) {
    case 'synchronized':
      return state.synchronized ? state : { ...state, synchronized: true };
    case 'snapshot': {
      const projection = item.projection;
      if (projection.thread.id !== state.threadId) return state;
      const modelSel = asRecord(projection.thread.modelSelection);
      const provider = asTrimmedString(modelSel?.provider) ?? asTrimmedString(projection.thread.provider) ?? null;
      const model = asTrimmedString(modelSel?.model) ?? asTrimmedString(projection.thread.model) ?? null;
      const runtimeMode = asTrimmedString(projection.thread.runtimeMode) ?? null;
      const interactionMode = asTrimmedString(projection.thread.interactionMode) ?? null;
      return {
        threadId: state.threadId,
        sequence: item.snapshotSequence,
        synchronized: state.synchronized,
        title: asTrimmedString(projection.thread.title) ?? null,
        projectId: asTrimmedString(projection.thread.projectId) ?? null,
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(runtimeMode ? { runtimeMode } : {}),
        ...(interactionMode ? { interactionMode } : {}),
        runs: [...(projection.runs ?? [])],
        messages: [...(projection.messages ?? [])],
        turnItems: (projection.turnItems ?? []).map((turnItem) =>
          restoreTurnItemBody(turnItem, projection.messages ?? []),
        ),
      };
    }
    case 'event': {
      // A resumed stream can repeat what the snapshot already holds.
      if (state.sequence !== null && item.sequence <= state.sequence) return state;
      const next = applyT3Event(state, item.event);
      return { ...next, sequence: item.sequence };
    }
    default:
      // `unknown-event` and any later kind: skip it; T3 clients advance their cursor too.
      return typeof (item as { sequence?: unknown }).sequence === 'number'
        ? { ...state, sequence: (item as { sequence: number }).sequence }
        : state;
  }
}

export function applyT3Event(state: T3ThreadState, event: T3DomainEvent): T3ThreadState {
  // Ported from T3 Code applyOrchestrationV2ProjectionEvent: other threads are ignored.
  if (event.threadId !== state.threadId) return state;
  switch (event.type) {
    case 'run.created':
    case 'run.updated':
      return { ...state, runs: upsertEntity(state.runs, event.payload as T3Run) };
    case 'message.updated':
      // T3 sends the full text so far: the record is replaced, never appended to.
      return { ...state, messages: upsertEntity(state.messages, event.payload as T3ConversationMessage) };
    case 'turn-item.updated': {
      const payload = restoreTurnItemBody(event.payload as T3TurnItem, state.messages);
      return { ...state, turnItems: upsertEntity(state.turnItems, payload) };
    }
    case 'thread.metadata-updated': {
      // The type was seen in the #489 spike log; its payload was not. A renamed thread keeps its new title
      // when the payload carries one; anything else leaves the state as it was.
      const payload = asRecord(event.payload);
      const title = asTrimmedString(payload?.title);
      const runtimeMode = asTrimmedString(payload?.runtimeMode);
      const interactionMode = asTrimmedString(payload?.interactionMode);
      const modelSel = asRecord(payload?.modelSelection);
      const model = asTrimmedString(modelSel?.model) ?? asTrimmedString(payload?.model);
      const provider = asTrimmedString(modelSel?.provider) ?? asTrimmedString(payload?.provider);
      let next = state;
      if (title && title !== next.title) next = { ...next, title };
      if (runtimeMode && runtimeMode !== next.runtimeMode) next = { ...next, runtimeMode };
      if (interactionMode && interactionMode !== next.interactionMode) next = { ...next, interactionMode };
      if (model && model !== next.model) next = { ...next, model };
      if (provider && provider !== next.provider) next = { ...next, provider };
      return next;
    }
    default:
      return state;
  }
}

export function reduceT3Stream(threadId: string, items: Iterable<T3ThreadStreamItem>): T3ThreadState {
  let state = emptyT3ThreadState(threadId);
  for (const item of items) state = applyT3StreamItem(state, item);
  return state;
}

// ---------------------------------------------------------------------------
// Words. Ported from T3 Code (MIT, 34b12bea) where marked.
// ---------------------------------------------------------------------------

// `formatT3Duration` (T3's `formatDuration`) lives in shared/t3-chat.ts: the client words durations with it too.
export { formatT3Duration };

const SHELL_PROGRAMS = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'fish', 'ksh']);
const PREFIX_PROGRAMS = new Set(['sudo', 'env', 'time', 'nohup', 'command', 'exec', 'builtin', 'nice', 'xargs', 'noglob', 'nocorrect']);
const SETUP_PROGRAMS = new Set(['cd', 'pushd', 'popd', 'export', 'source', '.', 'set', 'unset', 'true', ':', 'setopt', 'shopt', 'local', 'declare']);

/** The longest command line the parser reads; the rest is ignored. */
const MAX_COMMAND_CHARS = 8_192;
const MAX_COMMAND_SEGMENTS = 64;

/**
 * Splits a command line at `&&`, `||`, `|&`, `;`, `|`, `&` and new lines, only outside quotes,
 * backticks, `$(...)` and `${...}`. This is the separator rule of T3 Code commandLabel.ts
 * `splitFirstShellCommand` (ported): `bash -lc "cd x && npm test"` stays one segment.
 * Heredocs and comments are not handled.
 */
export function splitShellSegments(command: string): string[] {
  const text = command.length > MAX_COMMAND_CHARS ? command.slice(0, MAX_COMMAND_CHARS) : command;
  const segments: string[] = [];
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let inBackticks = false;
  let depth = 0;
  let start = 0;
  const cut = (end: number, next: number) => {
    const segment = text.slice(start, end).trim();
    if (segment && segments.length < MAX_COMMAND_SEGMENTS) segments.push(segment);
    start = next;
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (escaping) {
      escaping = false;
      continue;
    }
    if (character === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (inBackticks) {
      if (character === '`') inBackticks = false;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '`') {
      inBackticks = true;
      continue;
    }
    if (character === '$' && (text[index + 1] === '(' || text[index + 1] === '{')) {
      depth += 1;
      index += 1;
      continue;
    }
    if (depth > 0) {
      if (character === '(' || character === '{') depth += 1;
      else if (character === ')' || character === '}') depth -= 1;
      continue;
    }
    const pair = text.slice(index, index + 2);
    if (pair === '&&' || pair === '||' || pair === '|&') {
      cut(index, index + 2);
      index += 1;
      continue;
    }
    // `2>&1` and `&>` are redirections, not separators.
    const redirection = character === '&' && (text[index - 1] === '>' || text[index - 1] === '<' || text[index + 1] === '>');
    if ((character === ';' || character === '|' || character === '\n' || character === '&') && !redirection) {
      cut(index, index + 1);
    }
  }
  cut(text.length, text.length);
  return segments;
}

function shellTokens(segment: string): string[] {
  const tokens = segment.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/gu) ?? [];
  return tokens.map((token) =>
    (token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))
      ? token.slice(1, -1)
      : token,
  );
}

/**
 * The program a command line runs, as T3 Code names it on a row: `git status` -> `git`,
 * `/bin/zsh -lc "cd x && npm test"` -> `npm`. Null when no single program stands out.
 * A short Board version of T3's commandLabel.ts `commandProgramName`: the first segment
 * whose program is not a setup word (`cd`, `export`, ...) names the row.
 */
export function commandProgramName(command: string, depth = 0): string | null {
  if (depth > 3) return null;
  for (const segment of splitShellSegments(command.trim())) {
    const tokens = shellTokens(segment);
    let index = 0;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index]!)) index += 1;
    while (index < tokens.length) {
      const name = baseName(tokens[index]!);
      if (!PREFIX_PROGRAMS.has(name)) break;
      index += 1;
      while (index < tokens.length && (tokens[index]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index]!))) {
        index += 1;
      }
    }
    const first = tokens[index];
    if (!first) continue;
    const name = baseName(first).replace(/\.exe$/iu, '');
    if (SETUP_PROGRAMS.has(name)) continue;
    if (SHELL_PROGRAMS.has(name)) {
      // `bash -lc "<script>"`: the script names the row.
      const flag = tokens.findIndex((token, at) => at > index && /^-[a-z]*c[a-z]*$/u.test(token));
      const script = flag === -1 ? undefined : tokens[flag + 1];
      if (script) return commandProgramName(script, depth + 1);
      return name;
    }
    if (/^[(<>{[]|[)>;\]}`]$/u.test(name) || name.length === 0) return null;
    return name;
  }
  return null;
}

function baseName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path;
}

/** The longest output text the failure scan and the tail read (T3 scans 32 KiB). */
export const MAX_SCANNED_OUTPUT_CHARS = 32_768;

/** The last `limit` characters: a failure line is at the end of an output. */
function lastChars(text: string, limit = MAX_SCANNED_OUTPUT_CHARS): string {
  return text.length > limit ? text.slice(text.length - limit) : text;
}

/** Strip T3's trailing « <exited with exit code N> » and keep the last lines. */
export function outputTail(output: string | undefined, maxLines = 12, maxChars = 2_000): string | null {
  // Cap before any regex: a command can print megabytes.
  const trimmed = output === undefined ? undefined : lastChars(output).trim();
  if (!trimmed) return null;
  const match = /^([\s\S]*?)(?:\s*<exited with exit code \d+>)\s*$/iu.exec(trimmed);
  const body = (match?.[1] ?? trimmed).trimEnd();
  if (!body) return null;
  const lines = body.split('\n');
  let tail = lines.slice(-maxLines).join('\n');
  if (tail.length > maxChars) tail = tail.slice(tail.length - maxChars);
  return tail;
}

// Ported from T3 Code packages/shared/src/toolOutput.ts `toolOutputIndicatesFailure` (MIT, 34b12bea).
// A superset of every needle below, so most outputs are rejected by this single scan.
const FAILURE_HINT = /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

/** Some providers report completion even when the command output describes a failure. Reads at most 32 KiB. */
export function toolOutputIndicatesFailure(output: string): boolean {
  const text = lastChars(output);
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

/** The exit code a shell output states (« <exited with exit code 2> », « Exit code: 2 »), or null. */
export function exitCodeFromOutputText(output: string): number | null {
  const text = lastChars(output, 4_096);
  const match = /exit(?:ed)? with exit code\s+(\d+)/i.exec(text) ?? /exit code\s*[:\s]\s*(\d+)\b/i.exec(text);
  return match ? Number(match[1]) : null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// After T3 Code toolActivity.ts `normalizeCommandValue`: a string, or an argv array joined by spaces.
// Board change: an argument with a space or a shell sign is quoted, so `['bash', '-lc', 'cd x && npm test']`
// reads `bash -lc "cd x && npm test"` and still names `npm`.
function commandValue(value: unknown): string | undefined {
  const direct = asTrimmedString(value);
  if (direct) return direct;
  if (!Array.isArray(value)) return undefined;
  const parts = value
    .map(asTrimmedString)
    .filter((part): part is string => part !== undefined)
    .map((part) => (/[\s;&|<>()$`"'\\]/u.test(part) ? `"${part.replace(/(["\\$`])/gu, '\\$1')}"` : part));
  return parts.length > 0 ? parts.join(' ') : undefined;
}

// Ported from T3 Code packages/shared/src/toolActivity.ts `dynamicToolTitle` (JS REPL and Skill cases).
function dynamicToolTitle(toolName: string | null, input: unknown, retainedTitle: string | null): string | undefined {
  if (toolName === 'js' || toolName === 'cua_repl.js' || toolName === 'node_repl.js') {
    const title = asTrimmedString(retainedTitle);
    const meaningful =
      title && title.toLowerCase() !== 'js' && title.toLowerCase() !== toolName.toLowerCase() ? title : undefined;
    return asTrimmedString(asRecord(input)?.title) ?? meaningful ?? 'Run JavaScript';
  }
  if (toolName === 'Skill') {
    const name = asTrimmedString(asRecord(input)?.skill);
    if (name) return `Skill: ${name}`;
  }
  return undefined;
}

// Ported from T3 Code toolActivity.ts `formatSearchToolLabel` (query and target cases).
function searchLabel(pattern: string | undefined, target: string | undefined): string {
  if (pattern && target) return `Searched ${pattern} in ${target}`;
  if (pattern) return `Searched ${pattern}`;
  if (target) return `Searched in ${target}`;
  return 'Searched files';
}

// Ported from T3 Code toolActivity.ts `toolNameToken` and the tool-name cases of `classifyToolActivity`.
function dynamicToolAction(toolName: string | null): T3ToolAction {
  const token = toolName?.replace(/[_\s-]/gu, '').toLowerCase();
  if (!token || /__|[./]/u.test(toolName ?? '')) return 'other';
  if (token === 'bash' || token === 'shell' || token === 'terminal') return 'command';
  if (token === 'read' || token === 'readfile') return 'read';
  if (token === 'grep' || token === 'glob' || token === 'find' || token === 'rg' || token === 'ls') return 'search';
  if (token === 'edit' || token === 'write' || token === 'multiedit') return 'edit';
  return 'other';
}

/** The text of a dynamic tool's output: a string, or the usual text fields of an object. */
function dynamicOutputText(output: unknown): string | undefined {
  if (typeof output === 'string') return output;
  const record = asRecord(output);
  if (!record) return undefined;
  const parts = ['stdout', 'stderr', 'output', 'content', 'text', 'result']
    .map((key) => record[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/** The exit code a dynamic shell tool reports: a number field of its output, else the output text. */
function dynamicExitCode(output: unknown, text: string | undefined): number | null {
  const record = asRecord(output);
  for (const key of ['exitCode', 'exit_code', 'returnCode', 'return_code', 'code']) {
    const value = record?.[key];
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  return text === undefined ? null : exitCodeFromOutputText(text);
}

const UNFINISHED_RUN_STATUSES: ReadonlySet<T3RunStatus> = new Set([
  'preparing',
  'queued',
  'starting',
  'running',
  'waiting',
]);

function toolStatus(item: T3TurnItem, runActive: boolean, failed: boolean): T3ChatStatus {
  switch (item.status) {
    case 'failed':
      return 'failed';
    case 'cancelled':
    case 'interrupted':
      return 'stopped';
    case 'completed':
      return failed ? 'failed' : 'done';
    default:
      // A tool still « running » after its run settled was cut off.
      return runActive ? 'running' : 'stopped';
  }
}

// Ported from T3 Code presentation.ts `workEntryIndicatesToolFailureFromOutput`:
// the exit code outranks every other sign, then T3's flag, then the output text (first 32 KiB in T3,
// the last 32 KiB here: the failure line ends an output).
function commandFailed(item: Extract<T3TurnItem, { type: 'command_execution' }>): boolean {
  if (item.status === 'failed') return true;
  if (item.exitCode !== undefined) return item.exitCode !== 0;
  if (item.outputIndicatesFailure === true) return true;
  return typeof item.output === 'string' && toolOutputIndicatesFailure(item.output);
}

// Row words ported from T3 Code MessagesTimeline.logic.ts `liveWorkEntryLabel`.
function commandLabel(program: string | null, status: T3ChatStatus): string {
  if (program === null) {
    return status === 'running'
      ? 'Running command'
      : status === 'failed'
        ? 'Failed command'
        : status === 'stopped'
          ? 'Stopped command'
          : 'Ran command';
  }
  return status === 'running'
    ? `Running ${program}`
    : status === 'failed'
      ? `Failed ${program}`
      : status === 'stopped'
        ? `Stopped ${program}`
        : `Ran ${program}`;
}

const MAX_DIFF_PREVIEW_LINES = 60;
const MAX_DIFF_PREVIEW_CHARS = 4_000;

function capDiffPreview(raw: string | undefined): string | null {
  if (!raw) return null;
  const bounded = raw.length > MAX_SCANNED_OUTPUT_CHARS ? raw.slice(0, MAX_SCANNED_OUTPUT_CHARS) : raw;
  const trimmed = bounded.trimEnd();
  if (!trimmed) return null;
  const lines = trimmed.split('\n');
  const sliced = lines.slice(0, MAX_DIFF_PREVIEW_LINES);
  let out = sliced.join('\n');
  if (out.length > MAX_DIFF_PREVIEW_CHARS) out = `${out.slice(0, MAX_DIFF_PREVIEW_CHARS).trimEnd()}\n…`;
  else if (lines.length > MAX_DIFF_PREVIEW_LINES) out += `\n… (+${lines.length - MAX_DIFF_PREVIEW_LINES} lines)`;
  return out;
}

/** Builds a bounded unified-style diff preview from oldText/newText when no pre-formatted diff was sent. */
export function buildSyntheticDiffPreview(oldText: string | undefined, newText: string | undefined): {
  diffPreview: string | null;
  additions: number;
  deletions: number;
} {
  const oldLines = oldText !== undefined && oldText.length > 0 ? oldText.slice(0, MAX_SCANNED_OUTPUT_CHARS).split('\n') : [];
  const newLines = newText !== undefined && newText.length > 0 ? newText.slice(0, MAX_SCANNED_OUTPUT_CHARS).split('\n') : [];
  if (oldLines.length === 0 && newLines.length === 0) return { diffPreview: null, additions: 0, deletions: 0 };
  const lines: string[] = [];
  for (const line of oldLines.slice(0, 30)) lines.push(`-${line}`);
  if (oldLines.length > 30) lines.push(`… (-${oldLines.length - 30} lines)`);
  for (const line of newLines.slice(0, 30)) lines.push(`+${line}`);
  if (newLines.length > 30) lines.push(`… (+${newLines.length - 30} lines)`);
  return {
    diffPreview: capDiffPreview(lines.join('\n')),
    additions: newLines.length,
    deletions: oldLines.length,
  };
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Parses token/cost usage from a T3 run record defensively across protocol variants. */
export function parseT3TokenUsage(raw: unknown): T3TokenUsage | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const inputTokens = asFiniteNumber(rec.inputTokens ?? rec.input_tokens ?? rec.promptTokens ?? rec.prompt_tokens);
  const outputTokens = asFiniteNumber(rec.outputTokens ?? rec.output_tokens ?? rec.completionTokens ?? rec.completion_tokens);
  const cachedInputTokens = asFiniteNumber(
    rec.cachedInputTokens ?? rec.cached_input_tokens ?? rec.cacheReadInputTokens ?? rec.cache_read_input_tokens,
  );
  const reasoningTokens = asFiniteNumber(rec.reasoningTokens ?? rec.reasoning_tokens);
  const explicitTotal = asFiniteNumber(rec.totalTokens ?? rec.total_tokens);
  const totalTokens =
    explicitTotal ??
    (inputTokens !== undefined || outputTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0) + (cachedInputTokens ?? 0)
      : undefined);
  const costUsd = asFiniteNumber(rec.costUsd ?? rec.cost_usd ?? rec.totalCostUsd ?? rec.total_cost_usd);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cachedInputTokens === undefined &&
    reasoningTokens === undefined &&
    costUsd === undefined
  ) {
    return null;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function mergeTokenUsage(usages: readonly T3TokenUsage[]): T3TokenUsage | null {
  if (usages.length === 0) return null;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let cachedInputTokens = 0;
  let reasoningTokens = 0;
  let costUsd = 0;
  let hasIn = false;
  let hasOut = false;
  let hasTotal = false;
  let hasCached = false;
  let hasReason = false;
  let hasCost = false;
  for (const u of usages) {
    if (u.inputTokens !== undefined) { inputTokens += u.inputTokens; hasIn = true; }
    if (u.outputTokens !== undefined) { outputTokens += u.outputTokens; hasOut = true; }
    if (u.totalTokens !== undefined) { totalTokens += u.totalTokens; hasTotal = true; }
    if (u.cachedInputTokens !== undefined) { cachedInputTokens += u.cachedInputTokens; hasCached = true; }
    if (u.reasoningTokens !== undefined) { reasoningTokens += u.reasoningTokens; hasReason = true; }
    if (u.costUsd !== undefined) { costUsd += u.costUsd; hasCost = true; }
  }
  return {
    ...(hasIn ? { inputTokens } : {}),
    ...(hasOut ? { outputTokens } : {}),
    ...(hasTotal ? { totalTokens } : {}),
    ...(hasCached ? { cachedInputTokens } : {}),
    ...(hasReason ? { reasoningTokens } : {}),
    ...(hasCost ? { costUsd } : {}),
  };
}

export function toolRowFromItem(item: T3TurnItem, runActive: boolean): T3ToolRow | null {
  const durationMs = elapsedMs(item.startedAt, item.completedAt);
  const base = {
    kind: 'tool' as const,
    id: item.id,
    runId: item.runId,
    purpose: asTrimmedString(item.title) ?? null,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    ...(durationMs !== null ? { durationMs } : {}),
  };
  switch (item.type) {
    case 'command_execution': {
      const program = commandProgramName(item.input);
      const status = toolStatus(item, runActive, commandFailed(item));
      return {
        ...base,
        action: 'command',
        label: commandLabel(program, status),
        words: { kind: 'command', program, status },
        program,
        command: item.input.trim() || null,
        outputTail: outputTail(item.output),
        outputOmitted: item.outputOmitted === true,
        exitCode: item.exitCode ?? null,
        status,
      };
    }
    case 'file_change': {
      const status = toolStatus(item, runActive, false);
      const name = baseName(item.fileName);
      // Board words: T3 shows « Changed files » with the path below.
      const label =
        status === 'running' ? `Changing ${name}` : status === 'failed' ? `Failed to change ${name}` : `Changed ${name}`;
      const rawDiff = item.diff ?? item.patch ?? item.unifiedDiff;
      const synthetic =
        !rawDiff && (item.oldText !== undefined || item.newText !== undefined)
          ? buildSyntheticDiffPreview(item.oldText, item.newText)
          : null;
      const diffPreview = capDiffPreview(rawDiff) ?? synthetic?.diffPreview ?? null;
      const additions = asFiniteNumber(item.additions) ?? (synthetic ? synthetic.additions : undefined);
      const deletions = asFiniteNumber(item.deletions) ?? (synthetic ? synthetic.deletions : undefined);
      return {
        ...base,
        action: 'edit',
        label,
        words: { kind: 'file-change', name, status },
        program: null,
        command: item.fileName,
        outputTail: null,
        outputOmitted: false,
        exitCode: null,
        status,
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {}),
        ...(diffPreview ? { diffPreview } : {}),
      };
    }
    case 'file_search': {
      const status = toolStatus(item, runActive, false);
      const pattern = asTrimmedString(item.pattern);
      return {
        ...base,
        action: 'search',
        label: searchLabel(pattern, undefined),
        words: { kind: 'file-search', pattern: pattern ?? null },
        program: null,
        command: pattern ?? null,
        outputTail: null,
        outputOmitted: false,
        exitCode: null,
        status,
      };
    }
    case 'web_search': {
      const status = toolStatus(item, runActive, false);
      const patterns = (item.patterns ?? []).filter((pattern) => pattern.trim().length > 0);
      return {
        ...base,
        action: 'search',
        label: 'Searched the web',
        words: { kind: 'web-search' },
        program: null,
        command: patterns.length > 0 ? patterns.join('\n') : null,
        outputTail: null,
        outputOmitted: false,
        exitCode: null,
        status,
      };
    }
    case 'dynamic_tool': {
      const action = dynamicToolAction(item.toolName);
      const input = asRecord(item.input);
      const command = commandValue(input?.command) ?? commandValue(input?.cmd) ?? null;
      const outputText = dynamicOutputText(item.output);
      if (action === 'command') {
        // A shell tool (Bash, Shell, terminal) reads like a command row: « Ran npm », « Failed python3 ».
        // T3's own Claude adapter sends Bash as `command_execution`; this covers the providers that do not.
        const exitCode = dynamicExitCode(item.output, outputText);
        const failed =
          exitCode !== null ? exitCode !== 0 : outputText !== undefined && toolOutputIndicatesFailure(outputText);
        const status = toolStatus(item, runActive, failed);
        const program = command === null ? null : commandProgramName(command);
        return {
          ...base,
          action,
          label: commandLabel(program, status),
          words: { kind: 'command', program, status },
          program,
          command,
          outputTail: outputTail(outputText),
          outputOmitted: item.outputOmitted === true,
          exitCode,
          status,
        };
      }
      const status = toolStatus(item, runActive, false);
      const title = dynamicToolTitle(item.toolName, item.input, item.title);
      const label = title ?? asTrimmedString(item.title) ?? asTrimmedString(item.toolName) ?? 'Tool';
      const argSummary =
        command ??
        asTrimmedString(input?.file_path) ??
        asTrimmedString(input?.path) ??
        asTrimmedString(input?.pattern) ??
        asTrimmedString(input?.query) ??
        asTrimmedString(input?.url) ??
        (input && Object.keys(input).length > 0
          ? (() => {
              try {
                const raw = JSON.stringify(input);
                return raw && raw.length > 2 ? raw.slice(0, 600) : null;
              } catch {
                return null;
              }
            })()
          : null);
      const structuredOutput =
        outputText ??
        (item.output !== undefined && item.output !== null && typeof item.output === 'object'
          ? (() => {
              try {
                return JSON.stringify(item.output, null, 2);
              } catch {
                return undefined;
              }
            })()
          : undefined);
      let diffPreview: string | null = null;
      let additions: number | undefined;
      let deletions: number | undefined;
      if (action === 'edit' && input) {
        const oldStr =
          typeof input.old_string === 'string'
            ? input.old_string
            : typeof input.oldText === 'string'
              ? input.oldText
              : typeof input.Target === 'string'
                ? input.Target
                : undefined;
        const newStr =
          typeof input.new_string === 'string'
            ? input.new_string
            : typeof input.newText === 'string'
              ? input.newText
              : typeof input.Replacement === 'string'
                ? input.Replacement
                : typeof input.content === 'string'
                  ? input.content
                  : undefined;
        const explicitDiff =
          typeof input.diff === 'string' ? input.diff : typeof input.patch === 'string' ? input.patch : undefined;
        if (explicitDiff) {
          diffPreview = capDiffPreview(explicitDiff);
        } else if (oldStr !== undefined || newStr !== undefined) {
          const built = buildSyntheticDiffPreview(oldStr, newStr);
          diffPreview = built.diffPreview;
          additions = built.additions;
          deletions = built.deletions;
        }
      }
      return {
        ...base,
        action,
        label: status === 'failed' ? `Failed ${label}` : label,
        words: { kind: 'named', name: label, failed: status === 'failed' },
        purpose: title === undefined ? null : base.purpose,
        program: null,
        command: argSummary,
        outputTail: outputTail(structuredOutput),
        outputOmitted: item.outputOmitted === true,
        exitCode: null,
        status,
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {}),
        ...(diffPreview ? { diffPreview } : {}),
      };
    }
    default:
      return null;
  }
}

// Group counts ported from T3 Code presentation.ts `toolGroupActionLabel`.
function actionLabel(action: T3ToolAction | 'web' | 'rest', count: number): string {
  const plural = (one: string, many: string) => (count === 1 ? one : many);
  switch (action) {
    case 'command':
      return `Ran ${count} ${plural('command', 'commands')}`;
    case 'edit':
      return `Changed ${count} ${plural('file', 'files')}`;
    case 'read':
      return `Read ${count} ${plural('file', 'files')}`;
    case 'search':
      return `Searched code ${count} ${plural('time', 'times')}`;
    case 'web':
      return `Searched the web ${count} ${plural('time', 'times')}`;
    case 'other':
      return `Used ${count} ${plural('tool', 'tools')}`;
    case 'rest':
      return `Performed ${count} other ${plural('action', 'actions')}`;
  }
}

/** The clauses of a group summary, as data: at most two, then `rest` with the count of the others (T3's rule). */
export function countT3Tools(tools: readonly T3ToolRow[]): T3ToolCount[] {
  const counts = new Map<T3ToolAction | 'web', number>();
  for (const tool of tools) {
    const key = tool.action === 'search' && tool.words.kind === 'web-search' ? 'web' : tool.action;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const entries = [...counts];
  const shown: T3ToolCount[] = entries.slice(0, 2).map(([action, count]) => ({ action, count }));
  const rest = entries.slice(2).reduce((sum, [, count]) => sum + count, 0);
  if (rest > 0) shown.push({ action: 'rest', count: rest });
  return shown;
}

/** « Ran 2 commands », « Ran 2 commands and changed 1 file ». T3 keeps two clauses, then counts the rest. */
export function summarizeT3Tools(tools: readonly T3ToolRow[]): string {
  const shown = countT3Tools(tools).map(({ action, count }) => actionLabel(action, count));
  const words = shown.map((label, index) => (index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1)));
  if (words.length <= 1) return words[0] ?? '';
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

function elapsedMs(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const a = Date.parse(start);
  const b = Date.parse(end);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, b - a) : null;
}

/**
 * One group of consecutive tool calls. Its header follows T3 Code: the running tool's label while
 * one runs (« Running npm »), the tool's own label for a single call, else the counts (« Ran 2 commands »).
 */
function finishGroup(tools: T3ToolRow[], runId: string | null): T3WorkGroup {
  const first = tools[0]!;
  const running = tools.filter((tool) => tool.status === 'running');
  const failedCount = tools.filter((tool) => tool.status === 'failed').length;
  const status: T3ChatStatus =
    running.length > 0
      ? 'running'
      : failedCount > 0
        ? 'failed'
        : tools.some((tool) => tool.status === 'stopped')
          ? 'stopped'
          : 'done';
  const durationMs =
    running.length > 0
      ? null
      : elapsedMs(
          tools.map((tool) => tool.startedAt).filter(Boolean).sort()[0],
          tools.map((tool) => tool.completedAt).filter(Boolean).sort().at(-1),
        );
  const summary = summarizeT3Tools(tools);
  const label = running.length > 0 ? running.at(-1)!.label : tools.length === 1 ? first.label : summary;
  return {
    kind: 'work-group',
    // Ported from T3 Code `workGroupId(timelineEntry.id)`: the group is named by its first call.
    id: `work:${first.id}`,
    runId,
    label,
    summary,
    counts: countT3Tools(tools),
    status,
    durationMs,
    failedCount,
    tools,
  };
}

function messageRow(
  id: string,
  runId: string | null,
  role: T3MessageRow['role'],
  item: { text: string; streaming?: boolean; updatedAt: string; startedAt?: string | null } | undefined,
  message: T3ConversationMessage | undefined,
  run?: T3Run,
): T3MessageRow {
  // Both records carry the full text so far; the later one wins.
  const fromMessage = message !== undefined && (item === undefined || message.updatedAt >= item.updatedAt);
  const resolvedRole = message?.role ?? role;
  const runProvider = resolvedRole === 'assistant' ? (asTrimmedString(run?.modelSelection?.provider) ?? asTrimmedString(run?.provider)) : undefined;
  const runModel = resolvedRole === 'assistant' ? (asTrimmedString(run?.modelSelection?.model) ?? asTrimmedString(run?.model)) : undefined;
  const runUsage = resolvedRole === 'assistant' ? parseT3TokenUsage(run?.usage ?? run?.tokenUsage) : null;
  const runDurationMs =
    resolvedRole === 'assistant' && run && !UNFINISHED_RUN_STATUSES.has(run.status)
      ? elapsedMs(run.workStartedAt ?? run.startedAt ?? run.requestedAt, run.completedAt)
      : null;
  return {
    kind: 'message',
    id,
    runId: message?.runId ?? runId,
    role: resolvedRole,
    text: fromMessage ? message.text : item!.text,
    streaming: fromMessage ? message.streaming : item!.streaming === true,
    createdAt: message?.createdAt ?? item?.startedAt ?? null,
    updatedAt: fromMessage ? message.updatedAt : item!.updatedAt,
    ...(runProvider ? { provider: runProvider } : {}),
    ...(runModel ? { model: runModel } : {}),
    ...(runDurationMs !== null ? { durationMs: runDurationMs } : {}),
    ...(runUsage ? { usage: runUsage } : {}),
  };
}

function subagentRow(
  item: Extract<T3TurnItem, { type: 'subagent' | 'thread_created' | 'handoff' | 'fork' }>,
  runActive: boolean,
): T3SubagentRow {
  const childThreadId =
    asTrimmedString(item.childThreadId) ??
    asTrimmedString(item.targetThreadId) ??
    asTrimmedString(item.createdThreadId) ??
    asTrimmedString(item.subagentThreadId) ??
    null;
  const status = toolStatus(item, runActive, false);
  const provider = asTrimmedString(item.modelSelection?.provider) ?? asTrimmedString(item.provider) ?? null;
  const model = asTrimmedString(item.modelSelection?.model) ?? asTrimmedString(item.model) ?? null;
  const prompt = asTrimmedString(item.prompt) ?? asTrimmedString(item.description) ?? null;
  const title =
    asTrimmedString(item.title) ??
    (prompt ? (prompt.length > 72 ? `${prompt.slice(0, 71).trimEnd()}…` : prompt) : null) ??
    (item.type === 'fork' ? 'Forked thread' : item.type === 'handoff' ? 'Handoff' : 'Sub-agent');
  return {
    kind: 'subagent',
    id: item.id,
    runId: item.runId,
    childThreadId,
    title,
    prompt,
    relationship: item.type,
    provider,
    model,
    status,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    durationMs: status === 'running' ? null : elapsedMs(item.startedAt, item.completedAt),
  };
}

function planRow(
  item: Extract<T3TurnItem, { type: 'proposed_plan' }>,
  runActive: boolean,
): T3PlanRow | null {
  const text = (item.planMarkdown ?? item.markdown ?? item.text ?? item.plan ?? '').trim();
  const streaming = (item.streaming === true || item.status === 'running' || item.status === 'pending') && runActive;
  if (!text && !streaming) return null;
  const rawDecision = asTrimmedString(item.decision)?.toLowerCase();
  const status: T3PlanRow['status'] = streaming
    ? 'streaming'
    : rawDecision === 'approved' || rawDecision === 'accept' || rawDecision === 'accepted'
      ? 'approved'
      : rawDecision === 'rejected' || rawDecision === 'decline' || rawDecision === 'declined'
        ? 'rejected'
        : item.status === 'waiting' || item.actionable === true
          ? 'proposed'
          : item.status === 'completed'
            ? 'completed'
            : 'proposed';
  const actionable =
    item.actionable === true ||
    (status === 'proposed' && (item.status === 'waiting' || !rawDecision));
  return {
    kind: 'plan',
    id: item.id,
    runId: item.runId,
    title: asTrimmedString(item.title) ?? null,
    text,
    status,
    actionable: Boolean(actionable && status !== 'approved' && status !== 'rejected' && !streaming),
    startedAt: item.startedAt,
    completedAt: item.completedAt,
  };
}

const INTERRUPT_ITEM_TYPES: ReadonlySet<string> = new Set(['run_interrupt_request', 'run_interrupt_result']);

/**
 * Seen on 0.1.3: T3 makes its own `command_execution` item while it prepares the workspace
 * (input « Preparing workspace », title « Preparing workspace » then « Workspace ready »,
 * `nativeItemRef` null, id `...:native-item:workspace-preparation%3A...`). It is not a shell
 * command: read as one, it gave « Ran Preparing ». The Board shows it as an info notice.
 */
export function isWorkspacePreparationItem(item: T3TurnItem): boolean {
  return item.type === 'command_execution' && /native-item:workspace-preparation(?:%3A|:|$)/u.test(String(item.id));
}

/** Approval statuses that still wait for the owner. Seen on 0.1.3: `waiting`. */
const WAITING_APPROVAL_STATUSES: ReadonlySet<string> = new Set(['waiting', 'pending']);

function approvalRow(
  item: Extract<T3TurnItem, { type: 'approval_request' }>,
  runActive: boolean,
  commandsByNativeId: ReadonlyMap<string, string>,
): T3ApprovalRow {
  const nativeId = item.nativeItemRef?.nativeId;
  const command = (nativeId === undefined ? undefined : commandsByNativeId.get(nativeId)) ?? null;
  const prompt = asTrimmedString(item.prompt) ?? null;
  // A request still « waiting » after its run settled was no longer waits; the stream does not say how it was answered.
  const waiting = WAITING_APPROVAL_STATUSES.has(item.status) && runActive;
  const subject = command ?? prompt;
  const head = waiting ? 'Waiting for your approval in T3 Code' : 'Approval asked in T3 Code';
  const requestId = asTrimmedString(item.requestId);
  return {
    kind: 'approval',
    id: item.id,
    runId: item.runId,
    ...(requestId ? { requestId } : {}),
    requestKind: asTrimmedString(item.requestKind) ?? null,
    command,
    prompt,
    waiting,
    text: subject ? `${head}: ${subject}` : head,
  };
}

/**
 * The fold of one settled run, as T3 Code `deriveTurnFolds` makes it: once the run is over,
 * everything between the user's prompt and the run's last assistant message folds under one
 * « Worked for {duration} » row. Not folded (as in T3): a run still working, a failed run (or one
 * with an error item), a run with a streaming message, a run the user stopped from T3 (it has an
 * interrupt item), and a run whose hidden rows hold no tool call.
 */
function turnFold(
  run: T3Run | undefined,
  runId: string,
  rows: readonly T3TimelineRow[],
  blocked: ReadonlySet<string>,
): { fold: T3TurnFold; anchorRowId: string } | null {
  if (!run || UNFINISHED_RUN_STATUSES.has(run.status) || run.status === 'failed' || blocked.has(runId)) return null;
  // The prompt starts the response; it is never folded (T3 `timelineEntryStartsResponse`).
  const members = rows.filter((row) => row.runId === runId && !(row.kind === 'message' && row.role === 'user'));
  if (members.length === 0) return null;
  if (members.some((row) => (row.kind === 'message' || row.kind === 'reasoning') && row.streaming)) return null;
  // Ported from T3 `deriveTerminalAssistantMessageIds`: the run's last assistant message stays open.
  const terminal = [...members].reverse().find((row) => row.kind === 'message' && row.role === 'assistant');
  const terminalIndex = terminal === undefined ? members.length : members.indexOf(terminal);
  const hidden = members.filter((row, index) => {
    if (row === terminal) return false;
    if (index < terminalIndex) return true;
    // After the answer, only finished work or settled reasoning folds.
    if (row.kind === 'reasoning') return !row.streaming;
    return row.kind === 'work-group' && row.status !== 'running' && row.failedCount === 0;
  });
  if (!hidden.some((row) => row.kind === 'work-group' || row.kind === 'reasoning')) return null;
  const durationMs = elapsedMs(run.workStartedAt ?? run.startedAt ?? run.requestedAt, run.completedAt);
  const duration = durationMs === null ? null : formatT3Duration(durationMs);
  const stopped = run.status === 'interrupted' || run.status === 'cancelled';
  const label = stopped
    ? duration
      ? `You stopped after ${duration}`
      : 'You stopped this response'
    : duration
      ? `Worked for ${duration}`
      : 'Worked';
  return {
    anchorRowId: members[0]!.id,
    fold: {
      kind: 'turn-fold',
      id: `turn-fold:${runId}`,
      runId,
      label,
      status: stopped ? 'stopped' : 'done',
      durationMs,
      rowIds: hidden.map((row) => row.id),
    },
  };
}

/**
 * The Board's timeline for one thread, with T3 Code's grouping rule
 * (`deriveMessagesTimelineRows`): rows follow the turn items' order; consecutive tool calls of
 * the same run form one work group; a message or a notice between two calls ends the group, so
 * « text, tool, text, tool » gives two groups in place. An approval request is its own row and ends a group too
 * (Board row, read only). Items the Board does not draw (reasoning, checkpoints, ...) do not split a group. A settled run then folds under one « Worked for » row
 * placed right after its prompt (`turnFold`); the client decides whether the fold is open.
 */
export function projectT3Timeline(state: T3ThreadState): T3Timeline {
  const runs = new Map(state.runs.map((run) => [run.id, run]));
  const messages = new Map(state.messages.map((message) => [message.id, message]));
  const items = [...state.turnItems]
    .filter((item) => item.threadId === state.threadId)
    .sort((a, b) => a.ordinal - b.ordinal || String(a.id).localeCompare(String(b.id)));
  const rows: T3TimelineRow[] = [];
  const shownMessages = new Set<string>();
  // Runs T3 never folds: an error item or a stop request from T3.
  const blocked = new Set<string>();
  // The group being filled: consecutive tool calls of one run.
  const open: { runId: string | null; tools: T3ToolRow[] } = { runId: null, tools: [] };
  const close = () => {
    if (open.tools.length > 0) rows.push(finishGroup(open.tools, open.runId));
    open.tools = [];
  };

  // Seen on 0.1.3: an approval request carries no command line; its tool call (same native id) does.
  const commandsByNativeId = new Map<string, string>();
  for (const item of items) {
    const nativeId = item.nativeItemRef?.nativeId;
    if (!nativeId) continue;
    const command =
      item.type === 'command_execution'
        ? asTrimmedString(item.input)
        : item.type === 'dynamic_tool'
          ? (commandValue(asRecord(item.input)?.command) ?? commandValue(asRecord(item.input)?.cmd))
          : undefined;
    if (command) commandsByNativeId.set(nativeId, command);
  }
  let waitingForApproval = false;

  for (const item of items) {
    const run = item.runId === null ? undefined : runs.get(item.runId);
    const runActive = run ? UNFINISHED_RUN_STATUSES.has(run.status) : true;
    if (item.runId !== null && (item.type === 'error' || INTERRUPT_ITEM_TYPES.has(item.type))) blocked.add(item.runId);
    if (item.type === 'approval_request') {
      close();
      const approval = approvalRow(item, runActive, commandsByNativeId);
      if (approval.waiting) waitingForApproval = true;
      rows.push(approval);
      continue;
    }
    if (isWorkspacePreparationItem(item)) {
      close();
      const text = asTrimmedString(item.title) ?? (item.type === 'command_execution' ? asTrimmedString(item.input) : undefined);
      rows.push({ kind: 'notice', id: item.id, runId: item.runId, level: 'info', text: text ?? 'Workspace' });
      continue;
    }
    if (item.type === 'user_message' || item.type === 'assistant_message') {
      close();
      shownMessages.add(item.messageId);
      rows.push(
        messageRow(item.messageId, item.runId, item.type === 'user_message' ? 'user' : 'assistant', item, messages.get(item.messageId), run),
      );
      continue;
    }
    if (item.type === 'proposed_plan') {
      const plan = planRow(item, runActive);
      if (plan) {
        close();
        rows.push(plan);
      }
      continue;
    }
    if (item.type === 'subagent' || item.type === 'thread_created' || item.type === 'handoff' || item.type === 'fork') {
      close();
      rows.push(subagentRow(item, runActive));
      continue;
    }
    if (item.type === 'reasoning') {
      const text = item.text ?? '';
      const streaming = item.streaming === true && runActive;
      if (text.trim().length > 0 || streaming) {
        close();
        const reasoningRow: T3ReasoningRow = {
          kind: 'reasoning',
          id: item.id,
          runId: item.runId,
          title: asTrimmedString(item.title) ?? null,
          text,
          streaming,
          startedAt: item.startedAt,
          completedAt: item.completedAt,
          durationMs: streaming ? null : elapsedMs(item.startedAt, item.completedAt),
        };
        rows.push(reasoningRow);
      }
      continue;
    }
    if (item.type === 'system_notice' || item.type === 'error') {
      close();
      const notice: T3NoticeRow =
        item.type === 'error'
          ? { kind: 'notice', id: item.id, runId: item.runId, level: 'error', text: item.failure.message }
          : { kind: 'notice', id: item.id, runId: item.runId, level: item.level ?? 'warning', text: item.message };
      rows.push(notice);
      continue;
    }
    const tool = toolRowFromItem(item, runActive);
    if (tool === null) continue;
    if (open.tools.length > 0 && open.runId !== item.runId) close();
    open.runId = item.runId;
    open.tools.push(tool);
  }
  close();

  // Messages without a turn_item (optimistic user prompts OR delegated-task notifications
  // from T3 Code). Anchor them to their run or chronological timestamp so historical sub-agent
  // wakeups never pile up at the bottom after newer conversation messages.
  const rowTimestampMs = (row: T3TimelineRow): number => {
    if (row.kind === 'message') {
      const t = Date.parse(row.createdAt ?? row.updatedAt ?? '');
      if (Number.isFinite(t)) return t;
    } else if (row.kind === 'reasoning' || row.kind === 'subagent' || row.kind === 'plan') {
      const t = Date.parse(row.startedAt ?? row.completedAt ?? '');
      if (Number.isFinite(t)) return t;
    } else if (row.kind === 'work-group') {
      const t = Date.parse(row.tools[0]?.startedAt ?? row.tools[0]?.completedAt ?? '');
      if (Number.isFinite(t)) return t;
    }
    if (row.runId !== null) {
      const r = runs.get(row.runId);
      const t = Date.parse(r?.requestedAt ?? r?.startedAt ?? '');
      if (Number.isFinite(t)) return t;
    }
    return Number.NaN;
  };

  const pending = state.messages
    .filter((message) => message.threadId === state.threadId && !shownMessages.has(message.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const message of pending) {
    const row = messageRow(message.id, message.runId, message.role, undefined, message, message.runId ? runs.get(message.runId) : undefined);
    let insertAt = -1;
    if (message.runId !== null) {
      if (message.role === 'user') {
        insertAt = rows.findIndex((existing) => existing.runId === message.runId);
      } else {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i]!.runId === message.runId) {
            insertAt = i + 1;
            break;
          }
        }
      }
    }
    if (insertAt === -1) {
      const msgMs = Date.parse(message.createdAt);
      if (Number.isFinite(msgMs)) {
        insertAt = rows.findIndex((existing) => {
          const t = rowTimestampMs(existing);
          return Number.isFinite(t) && t > msgMs;
        });
      }
    }
    if (insertAt >= 0 && insertAt < rows.length) {
      rows.splice(insertAt, 0, row);
    } else {
      rows.push(row);
    }
  }

  // Folds go in after the rows exist: each sits right before the first row of its run after the prompt.
  const anchors = new Map<string, T3TurnFold>();
  for (const runId of new Set(rows.map((row) => row.runId).filter((id): id is string => id !== null))) {
    const folded = turnFold(runs.get(runId), runId, rows, blocked);
    if (folded) anchors.set(folded.anchorRowId, folded.fold);
  }
  const withFolds: T3TimelineRow[] = [];
  for (const row of rows) {
    const fold = anchors.get(row.id);
    if (fold) withFolds.push(fold);
    withFolds.push(row);
  }

  const activeRun = [...state.runs].reverse().find((run) => UNFINISHED_RUN_STATUSES.has(run.status));
  const activeRunStartedAt = activeRun ? (activeRun.workStartedAt ?? activeRun.startedAt ?? activeRun.requestedAt ?? null) : null;
  const runUsages = state.runs
    .map((run) => parseT3TokenUsage(run.usage ?? run.tokenUsage))
    .filter((u): u is T3TokenUsage => u !== null);
  const totalUsage = mergeTokenUsage(runUsages);

  return {
    threadId: state.threadId,
    title: state.title,
    projectId: state.projectId,
    projectName: null,
    sequence: state.sequence,
    working: Boolean(activeRun),
    ...(activeRun ? { activeRunId: activeRun.id } : {}),
    ...(activeRunStartedAt ? { activeRunStartedAt } : {}),
    waitingForApproval,
    ...(state.provider ? { provider: state.provider } : {}),
    ...(state.model ? { model: state.model } : {}),
    ...(state.runtimeMode ? { runtimeMode: state.runtimeMode } : {}),
    ...(state.interactionMode ? { interactionMode: state.interactionMode } : {}),
    ...(totalUsage ? { usage: totalUsage } : {}),
    rows: withFolds,
  };
}
