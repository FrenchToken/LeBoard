import { z } from 'zod';

// The Board's own chat-timeline and multi-provider studio model for T3 Code (#530).
// The server builds it from T3's HTTP & RPC streams (`server/t3-engine.ts`, `server/t3-client.ts`,
// `server/t3-threads.ts`); the client draws it. It never carries a token or any T3 credential.

export type T3ChatStatus = 'running' | 'done' | 'failed' | 'stopped';

export type T3ToolAction = 'command' | 'edit' | 'read' | 'search' | 'other';

export interface T3TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
}

export interface T3MessageRow {
  kind: 'message';
  id: string;
  runId: string | null;
  role: 'user' | 'assistant' | 'system';
  /** The full text so far. T3 sends the whole text on each update; it is replaced, never appended. */
  text: string;
  streaming: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  /** Optional provider & model that produced this reply (when T3 reports run-level model metadata). */
  provider?: string | null;
  model?: string | null;
  /** Elapsed duration in ms for this message/run when completed. */
  durationMs?: number | null;
  /** Token/cost usage reported by T3 Code for this turn, when available. */
  usage?: T3TokenUsage | null;
}

/**
 * What a tool row says, as data (#530 slice 2c): the client builds the words in the Board's language from it.
 * `label` keeps the server's English words as a fallback for a client that does not know a kind.
 */
export type T3ToolWords =
  | { kind: 'command'; program: string | null; status: T3ChatStatus }
  | { kind: 'file-change'; name: string; status: T3ChatStatus }
  | { kind: 'file-search'; pattern: string | null }
  | { kind: 'web-search' }
  /** A provider tool with its own name or title (« Run JavaScript », « Skill: x »): passed through as is. */
  | { kind: 'named'; name: string; failed: boolean };

/** One clause of a group summary: « Ran 2 commands » is `{ action: 'command', count: 2 }`. `other` counts the rest after two clauses. */
export interface T3ToolCount {
  action: T3ToolAction | 'web' | 'rest';
  count: number;
}

export interface T3ToolRow {
  kind: 'tool';
  id: string;
  runId: string | null;
  action: T3ToolAction;
  /** The row title, as T3 Code words it: « Ran git », « Failed python3 », « Running ls ». */
  label: string;
  /** The row title as data; the client words it in EN or FR. */
  words: T3ToolWords;
  /** The program name for a command (« git »), or null. */
  program: string | null;
  /** Why the agent ran it (T3 turn item `title`), when the provider gave one. */
  purpose: string | null;
  /** The command line, the file or the search pattern. */
  command: string | null;
  /** The last lines of the output; null when T3 sent none or withheld it. */
  outputTail: string | null;
  outputOmitted: boolean;
  exitCode: number | null;
  status: T3ChatStatus;
  startedAt: string | null;
  completedAt: string | null;
  /** Elapsed duration in ms when both timestamps exist. */
  durationMs?: number | null;
  /** File edit diff statistics when reported by `file_change` or Edit/Write tools. */
  additions?: number | null;
  deletions?: number | null;
  /** Bounded unified diff preview for file edits, capped server-side. */
  diffPreview?: string | null;
}

export interface T3WorkGroup {
  kind: 'work-group';
  /**
   * Consecutive tool calls of one run, as T3 Code groups them: a message or a notice between two
   * calls starts a new group. `work:<first tool id>`.
   */
  id: string;
  runId: string | null;
  /** The header: the running tool (« Running npm »), the one call (« Ran git »), or the counts (« Ran 2 commands »). */
  label: string;
  /** « Ran 2 commands », « Ran 2 commands and changed 1 file ». */
  summary: string;
  /** The summary as data, in order: at most two clauses, then `rest` with the count of the others. */
  counts: T3ToolCount[];
  status: T3ChatStatus;
  durationMs: number | null;
  failedCount: number;
  tools: T3ToolRow[];
}

export interface T3NoticeRow {
  kind: 'notice';
  id: string;
  runId: string | null;
  level: 'info' | 'warning' | 'error';
  text: string;
}

/**
 * A settled run folded the way T3 Code folds it: the rows `rowIds` (between the prompt and the
 * run's last answer) hide under one « Worked for 2m 54s » row placed right after the prompt.
 * The rows stay in `rows`; the client hides them while the fold is closed.
 */
export interface T3TurnFold {
  kind: 'turn-fold';
  /** `turn-fold:<runId>`. */
  id: string;
  runId: string;
  /** « Worked for 2m 54s », « Worked », « You stopped after 12s ». */
  label: string;
  status: 'done' | 'stopped';
  durationMs: number | null;
  rowIds: string[];
}

/**
 * A permission request the agent sent to T3 Code (turn item `approval_request`), e.g. before a
 * shell command in « approval-required » mode. When the Board holds an `orchestration:operate`
 * token, the owner can approve or decline it inline from the studio; with a read-only token,
 * the Board shows it read-only.
 */
export interface T3ApprovalRow {
  kind: 'approval';
  /** The T3 turn item id. */
  id: string;
  runId: string | null;
  /** T3 runtime request id, when provided (`approval_request.requestId`), used to answer inline. */
  requestId?: string | null;
  /** T3 `requestKind`: « command » on the 0.1.3 recording; other values pass through. */
  requestKind: string | null;
  /** The command line asked for, read from the tool call the request belongs to; null when unknown. */
  command: string | null;
  /** T3's own one-line summary of the request (`prompt`), e.g. « Run Python command that exits with code 3 ». */
  prompt: string | null;
  /** True while T3 still waits for an answer (item status `waiting` or `pending`). */
  waiting: boolean;
  /** « Waiting for your approval in T3 Code: <command> », or « Approval asked in T3 Code: <command> » once it no longer waits (the 0.1.3 recording does not show how an answer looks). */
  text: string;
}

export interface T3ReasoningRow {
  kind: 'reasoning';
  id: string;
  runId: string | null;
  title: string | null;
  text: string;
  streaming: boolean;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
}

/** Inline sub-agent / child-thread badge & jump card projected from T3 protocol v2 turn items. */
export interface T3SubagentRow {
  kind: 'subagent';
  id: string;
  runId: string | null;
  childThreadId: string | null;
  title: string;
  prompt: string | null;
  relationship: 'subagent' | 'fork' | 'handoff' | 'thread_created';
  provider: string | null;
  model: string | null;
  status: T3ChatStatus;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
}

/** Inline proposed-plan card projected from T3 `proposed_plan` turn items. */
export interface T3PlanRow {
  kind: 'plan';
  id: string;
  runId: string | null;
  title: string | null;
  text: string;
  status: 'streaming' | 'proposed' | 'approved' | 'rejected' | 'completed';
  actionable: boolean;
  startedAt: string | null;
  completedAt: string | null;
}

export type T3TimelineRow =
  | T3MessageRow
  | T3ReasoningRow
  | T3SubagentRow
  | T3PlanRow
  | T3WorkGroup
  | T3NoticeRow
  | T3ApprovalRow
  | T3TurnFold;

export interface T3Timeline {
  threadId: string;
  /** The thread's title in T3 Code (snapshot `thread.title`), or null. */
  title: string | null;
  /** The thread's project id (snapshot `thread.projectId`). */
  projectId: string | null;
  /** The thread's project title once resolved from T3's shell projects list, or null. */
  projectName: string | null;
  /** The last T3 stream sequence applied; resume a subscription after it. */
  sequence: number | null;
  /** True while a run of the thread has not settled. */
  working: boolean;
  /** The active unfinished run id, when working (used for Steer dispatch). */
  activeRunId?: string | null;
  /** ISO timestamp when the active run started working (used for live elapsed timer). */
  activeRunStartedAt?: string | null;
  /** True while an approval request of the thread waits for the owner's answer in T3 Code. */
  waitingForApproval: boolean;
  /** Thread-level model/provider/modes when present on the snapshot. */
  provider?: string | null;
  model?: string | null;
  runtimeMode?: string | null;
  interactionMode?: string | null;
  /** Aggregated token usage across runs when reported by T3 Code. */
  usage?: T3TokenUsage | null;
  rows: T3TimelineRow[];
}

/** Why the Board shows no T3 timeline. Fixed words: never a raw error, never a credential. */
export type T3EngineDownReason = 'no-token' | 'auth-refused' | 'unreachable' | 'timeout' | 'failed';

export type T3EngineState =
  | { state: 'connected' }
  | { state: 'not-connected'; reason: T3EngineDownReason; message: string };

/** The answer of `GET /api/t3/threads/:id` and each `thread` event of its stream. */
export interface T3ThreadView {
  threadId: string;
  engine: T3EngineState;
  /** Null while the engine is not connected. */
  timeline: T3Timeline | null;
}

export type T3ModelOptionValue = string | boolean | number;

export interface T3ModelOptionChoice {
  id: string;
  label?: string;
  isDefault?: boolean;
}

/** Provider/model option metadata from T3 Code server.getConfig (`capabilities.optionDescriptors`). */
export interface T3ModelOptionDescriptor {
  id: string;
  label?: string;
  type: 'select' | 'boolean' | 'string' | 'number';
  options?: T3ModelOptionChoice[];
  defaultValue?: T3ModelOptionValue;
  currentValue?: T3ModelOptionValue;
  role?: string;
}

/** A model choice for a T3 Code thread (Claude, Codex, Gemini, etc.). */
export interface T3ModelSelection {
  provider: string;
  instanceId?: string | null;
  model: string;
  options?: Record<string, unknown>;
}

export interface T3ProviderModelOption {
  slug: string;
  name: string;
  isDefault?: boolean;
  aliases?: string[];
  optionDescriptors?: T3ModelOptionDescriptor[];
}

export interface T3ProviderCatalog {
  installed?: boolean;
  canInstall?: boolean;
  canAuthenticate?: boolean;
  /** Provider instance id (e.g. `claudeAgent`, `codex`, `antigravity`). */
  id: string;
  /** Canonical family (`claude`, `codex`, `gemini`, or provider id). */
  provider: string;
  label: string;
  enabled: boolean;
  status: string;
  /** Optional status/auth explanation reported by T3 Code (never a secret). */
  message?: string | null;
  /** Optional auth state reported by T3 Code (e.g. `authenticated`, `unauthenticated`, `unknown`). */
  authStatus?: string | null;
  /** Optional signed-in account label reported by T3 Code. */
  account?: string | null;
  version?: string | null;
  supportedRuntimeModes?: string[];
  models: T3ProviderModelOption[];
}

export interface T3ProviderAuthMethod {
  id: string;
  name: string;
  description: string | null;
  type: 'agent' | 'terminal' | 'credentials';
  accountEmail?: string | null;
  canRemove?: boolean;
}

export type T3ProviderAuthInteraction =
  | { type: 'browser'; id: string; url: string; requiresConsent: boolean; acceptsCallback?: boolean }
  | { type: 'deviceCode'; id: string; url: string; userCode: string }
  | { type: 'terminal'; id: string; output: string; outputOffset?: number }
  | { type: 'credentials'; id: string; fields: Array<{ name: string; label: string; secret: boolean }> };

export type T3ProviderAuthPhase = 'idle' | 'starting' | 'waiting' | 'verifying' | 'succeeded' | 'failed' | 'cancelled';

export interface T3ProviderAuthState {
  instanceId: string;
  phase: T3ProviderAuthPhase;
  flowId: string | null;
  authorizationUrl: string | null;
  expiresAt: string | null;
  message: string | null;
  methods?: T3ProviderAuthMethod[];
  interaction?: T3ProviderAuthInteraction | null;
  credentialOwner?: 'provider' | 't3' | null;
  /** Official T3 Code settings URL for this provider when native desktop/browser handoff is needed. */
  nativeSettingsUrl?: string | null;
}

export interface T3ProviderAuthStartInput {
  methodId?: string;
  returnUrl?: string;
  callbackMode?: 'server' | 'client';
}

export interface T3ProviderAuthRespondInput {
  flowId: string;
  interactionId: string;
  response:
    | { type: 'browser'; action: 'accept' | 'decline' }
    | { type: 'terminal'; data: string }
    | { type: 'credentials'; values: Record<string, string> };
}

export interface T3ProviderAuthCompleteInput {
  flowId: string;
  callbackUrl: string;
}

export interface T3ProviderAuthCancelInput {
  flowId: string;
}

export interface T3ProviderRefreshResult {
  ok: true;
  providers: T3ProviderCatalog[];
}

export interface T3ProjectSummary {
  id: string;
  title: string;
  /** Optional project default model from T3 shell (never exposes local paths). */
  defaultModelSelection?: T3ModelSelection | null;
  archived?: boolean;
  pinnedAt?: string | null;
  defaultThreadEnvMode?: 'local' | 'worktree' | null;
}

export type T3ThreadActivity = 'working' | 'waiting' | 'idle' | 'error';

export interface T3ThreadSummary {
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  provider: string | null;
  providerInstanceId: string | null;
  model: string | null;
  modelOptions?: Record<string, T3ModelOptionValue>;
  status: T3ThreadActivity;
  working: boolean;
  waitingForApproval: boolean;
  activeRunId: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  archived: boolean;
  parentThreadId?: string | null;
  rootThreadId?: string | null;
  relationshipToParent?: string | null;
  branch?: string | null;
  runtimeMode?: string | null;
  interactionMode?: string | null;
  t3PinnedAt?: string | null;
  settledAt?: string | null;
  snoozedUntil?: string | null;
  hasWorktree?: boolean;
  hasActionableProposedPlan?: boolean;
}

/** The answer of `GET /api/t3/overview` and `POST /api/t3/reconnect`. */
export interface T3OverviewView {
  engine: T3EngineState;
  scopes: string[];
  /** True when T3 accepted the token with `orchestration:operate` (and caller is not an observer). */
  canOperate: boolean;
  /** True when T3 accepted the token with `providers:manage` (and caller is not an observer). */
  canManageProviders?: boolean;
  /** Safe loopback base URL of the connected T3 Code server (used for official settings links). */
  t3BaseUrl?: string;
  /** Live T3 Code server version reported by `server.getConfig`, or null when unavailable. */
  serverVersion?: string | null;
  /** Orchestration protocol version reported by T3 Code (2), or null. */
  orchestrationProtocolVersion?: number | null;
  projects: T3ProjectSummary[];
  threads: T3ThreadSummary[];
  providers: T3ProviderCatalog[];
}

export type T3SyncState = 'synced' | 'update-available' | 'unknown';

/** Read-only, observer-safe answer of `GET /api/t3/sync-status`. Never carries paths or secrets. */
export interface T3SyncStatusView {
  baselineVersion: string | null;
  baselineRecordedAt: string | null;
  serverVersion: string | null;
  installedVersion: string | null;
  currentVersion: string | null;
  orchestrationProtocolVersion: number | null;
  connected: boolean;
  status: T3SyncState;
  reasons: string[];
}

export type T3DispatchMode = 'start_immediately' | 'queue_after_active' | 'steer_active';
export type T3RuntimeMode = 'full-access' | 'approval-required' | 'auto' | 'auto-accept-edits';
export type T3InteractionMode = 'default' | 'plan';

export interface T3CreateThreadInput {
  projectId: string;
  prompt: string;
  title?: string;
  modelSelection?: T3ModelSelection;
  runtimeMode?: T3RuntimeMode;
  interactionMode?: T3InteractionMode;
  parentThreadId?: string;
  projectMode?: boolean;
}

/** Local Board preferences layered onto a T3 thread (pinning, Project Mode dispatcher, custom title, hierarchy override). */
export interface T3ThreadPref {
  threadId: string;
  pinned: boolean;
  pinnedAt: string | null;
  projectMode: boolean;
  customTitle: string | null;
  archived: boolean;
  parentOverride: string | null;
  updatedAt: string;
}

export interface T3ThreadPrefsView {
  prefs: Record<string, T3ThreadPref>;
}

export const T3ThreadPrefPatchSchema = z.object({
  threadId: z.string().trim().min(1).max(256),
  pinned: z.boolean().optional(),
  projectMode: z.boolean().optional(),
  customTitle: z.string().trim().max(200).nullable().optional(),
  archived: z.boolean().optional(),
  parentOverride: z.string().trim().max(256).nullable().optional(),
});

export type T3ThreadPrefPatch = z.infer<typeof T3ThreadPrefPatchSchema>;

export interface T3CreateThreadResult {
  ok: true;
  threadId: string;
}

export interface T3SendMessageInput {
  text: string;
  modelSelection?: T3ModelSelection;
  dispatchMode?: T3DispatchMode;
  targetRunId?: string;
  runtimeMode?: T3RuntimeMode;
  interactionMode?: T3InteractionMode;
}

export interface T3SendMessageResult {
  ok: true;
  threadId: string;
  messageId: string;
}

export interface T3StopThreadResult {
  ok: true;
  threadId: string;
}

export interface T3RespondApprovalInput {
  decision: 'accept' | 'decline';
  feedback?: string;
}

export interface T3RespondApprovalResult {
  ok: true;
  threadId: string;
  requestId: string;
  decision: 'accept' | 'decline';
}

// Ported from T3 Code packages/shared/src/orchestrationTiming.ts `formatDuration`.
export function formatT3Duration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '0ms';
  if (durationMs < 1_000) return `${Math.max(1, Math.round(durationMs))}ms`;
  if (durationMs < 10_000) return `${Math.round(durationMs / 100) / 10}s`;
  const totalSeconds = Math.round(durationMs / 1_000);
  // Choose the unit after rounding so 59.5 seconds never renders as "60s".
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || minutes > 0) parts.push(`${seconds}s`);
  return parts.join(' ');
}

/** Compact human token counter (« 840 », « 12.4k », « 1.2M ») for T3 timeline badges. */
export function formatT3Tokens(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count < 1_000) return String(Math.round(count));
  if (count < 1_000_000) {
    const k = count / 1_000;
    return k >= 100 ? `${Math.round(k)}k` : `${Math.round(k * 10) / 10}k`;
  }
  const m = count / 1_000_000;
  return `${Math.round(m * 100) / 100}M`;
}
