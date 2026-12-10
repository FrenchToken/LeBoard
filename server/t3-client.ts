// T3 Code engine client, read side (#530, slices 1 and 2a).
//
// Auth path proven by the engine spike (#489): bearer token -> POST
// /api/auth/websocket-ticket/rpc -> WebSocket /ws?orchestrationProtocol=2&wsTicket=...
// The socket speaks Effect RPC as JSON frames:
//   -> {_tag:"Request", id, tag, payload, headers:[]}
//   <- {_tag:"Chunk", requestId, values:[...]}   (stream item; answer with Ack)
//   <- {_tag:"Exit",  requestId, exit:{_tag:"Success"|"Failure", ...}}
//   -> {_tag:"Ack", requestId}   <-> {_tag:"Ping"} / {_tag:"Pong"}
// Every HTTP call sends `x-t3-orchestration-protocol: 2`.
//
// Resume: `orchestration.subscribeThread` takes `afterSequence` (T3 Code
// packages/contracts/src/orchestrationV2.ts `OrchestrationV2SubscribeThreadInput`, commit
// 34b12bea). T3's own client sends it on resubscribe (client-runtime state/threads.ts); the
// server replays the events after it, or sends one fresh snapshot when the gap is too large
// (apps/server/src/orchestration-v2/ThreadStream.ts `decideThreadResume`). `watchT3Thread`
// reconnects with it. Not verified on the installed T3 server (0.1.3).
//
// The token comes from an injected function and stays in this process: it is
// never logged, never put in an error message, never sent to the browser.
// The transport is an interface so tests use a fake; no test reaches T3.

import {
  T3_ORCHESTRATION_PROTOCOL,
  applyT3StreamItem,
  emptyT3ThreadState,
  projectT3Timeline,
  type T3ThreadState,
  type T3ThreadStreamItem,
} from './t3-engine';
import type {
  T3ModelOptionChoice,
  T3ModelOptionDescriptor,
  T3ModelOptionValue,
  T3ModelSelection,
  T3ProjectSummary,
  T3ProviderAuthCancelInput,
  T3ProviderAuthCompleteInput,
  T3ProviderAuthInteraction,
  T3ProviderAuthMethod,
  T3ProviderAuthPhase,
  T3ProviderAuthRespondInput,
  T3ProviderAuthStartInput,
  T3ProviderAuthState,
  T3ProviderCatalog,
  T3ProviderModelOption,
  T3ThreadActivity,
  T3ThreadSummary,
  T3Timeline,
} from '../shared/t3-chat';

export const T3_DEFAULT_BASE_URL = 'http://127.0.0.1:3773';
/** How long an HTTP call or a socket open may take before it counts as failed. */
export const T3_DEFAULT_OPEN_TIMEOUT_MS = 10_000;

export interface T3HttpResponse {
  status: number;
  json(): Promise<unknown>;
}

export interface T3Socket {
  send(text: string): void;
  close(): void;
}

export interface T3SocketHandlers {
  onOpen(): void;
  onMessage(text: string): void;
  onClose(code: number): void;
  onError(message: string): void;
}

export interface T3Transport {
  request(
    url: string,
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; timeoutMs?: number },
  ): Promise<T3HttpResponse>;
  openSocket(url: string, handlers: T3SocketHandlers): T3Socket;
}

/** The real transport: Node >= 22 global fetch and WebSocket. */
export const nodeT3Transport: T3Transport = {
  async request(url, { timeoutMs, ...init }) {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs ?? T3_DEFAULT_OPEN_TIMEOUT_MS) });
    return { status: response.status, json: () => response.json() };
  },
  openSocket(url, handlers) {
    const socket = new WebSocket(url);
    socket.onopen = () => handlers.onOpen();
    socket.onmessage = (event) => handlers.onMessage(String(event.data));
    socket.onclose = (event) => handlers.onClose(event.code);
    socket.onerror = () => handlers.onError('websocket error');
    return { send: (text) => socket.send(text), close: () => socket.close() };
  },
};

export type T3EngineErrorCode =
  | 'T3_NO_TOKEN'
  | 'T3_AUTH_REFUSED'
  | 'T3_TICKET_REFUSED'
  | 'T3_UNREACHABLE'
  | 'T3_TIMEOUT'
  | 'T3_SOCKET'
  | 'T3_RPC_FAILURE'
  | 'T3_CHUNK';

export class T3EngineError extends Error {
  constructor(
    readonly code: T3EngineErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'T3EngineError';
  }
}

/** Errors a reconnect cannot fix: the token is gone or refused. */
const FINAL_CODES: ReadonlySet<T3EngineErrorCode> = new Set(['T3_NO_TOKEN', 'T3_AUTH_REFUSED']);

export interface T3EngineClientOptions {
  /** Returns the bearer token the owner issued, or undefined when none is stored. */
  token: () => string | undefined | Promise<string | undefined>;
  baseUrl?: string;
  /** The Origin header T3 sees (the spike used the Board's own origin). */
  origin?: string;
  transport?: T3Transport;
  /** Limit for each HTTP call and for the socket open. Default 10 s. */
  openTimeoutMs?: number;
}

type RpcFrame =
  | { _tag: 'Ping' }
  | { _tag: 'Chunk'; requestId: string; values: unknown[] }
  | { _tag: 'Exit'; requestId: string; exit: { _tag: 'Success'; value?: unknown } | { _tag: 'Failure'; cause?: unknown } }
  | { _tag: 'Defect'; requestId?: string; defect?: unknown };

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  onChunk?: (value: unknown) => void;
  onChunkError?: (error: T3EngineError) => void;
}

/** One Effect RPC connection over the T3 socket. */
export class T3RpcConnection {
  private nextId = 1;
  private readonly pending = new Map<string, PendingCall>();
  private socket: T3Socket | null = null;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly transport: T3Transport,
    private readonly openTimeoutMs = T3_DEFAULT_OPEN_TIMEOUT_MS,
  ) {}

  /** Opens the socket. Rejects on refusal, on close before open, and after `openTimeoutMs`. */
  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (error?: T3EngineError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        settle(new T3EngineError('T3_TIMEOUT', `T3 socket did not open within ${this.openTimeoutMs} ms`));
        this.close();
      }, this.openTimeoutMs);
      this.socket = this.transport.openSocket(this.url, {
        onOpen: () => settle(),
        onMessage: (text) => this.onMessage(text),
        onClose: (code) => {
          const error = new T3EngineError('T3_SOCKET', `T3 socket closed (${code})`);
          settle(error);
          this.fail(error);
        },
        onError: (message) => {
          const error = new T3EngineError('T3_SOCKET', `T3 socket error: ${message}`);
          settle(error);
          // A socket error after open ends every call: it is never a silent end.
          this.fail(error);
        },
      });
    });
  }

  /** Ends the connection and rejects every open call with `error`. */
  private fail(error: T3EngineError): void {
    this.closed = true;
    const calls = [...this.pending.values()];
    this.pending.clear();
    for (const call of calls) call.reject(error);
  }

  private send(frame: unknown): void {
    if (this.closed) return;
    try {
      this.socket?.send(JSON.stringify(frame));
    } catch {
      // A socket that closed between two frames: its close handler reports the end.
    }
  }

  private onMessage(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    for (const frame of (Array.isArray(parsed) ? parsed : [parsed]) as RpcFrame[]) {
      if (!frame || typeof frame !== 'object') continue;
      if (frame._tag === 'Ping') {
        this.send({ _tag: 'Pong' });
        continue;
      }
      const requestId = 'requestId' in frame ? String(frame.requestId) : undefined;
      const call = requestId === undefined ? undefined : this.pending.get(requestId);
      if (!call || requestId === undefined) continue;
      if (frame._tag === 'Chunk') {
        try {
          for (const value of Array.isArray(frame.values) ? frame.values : []) {
            try {
              call.onChunk?.(value);
            } catch (cause) {
              const error = new T3EngineError('T3_CHUNK', `A T3 stream item could not be read: ${(cause as Error)?.message ?? 'unknown'}`);
              if (call.onChunkError) call.onChunkError(error);
              else {
                // No handler: the call ends with the error rather than a stalled stream.
                this.pending.delete(requestId);
                call.reject(error);
                this.send({ _tag: 'Interrupt', requestId });
                return;
              }
            }
          }
        } finally {
          // T3 waits for the Ack before the next chunk: it is sent whatever happened above.
          this.send({ _tag: 'Ack', requestId });
        }
      } else if (frame._tag === 'Exit') {
        this.pending.delete(requestId);
        if (frame.exit?._tag === 'Success') call.resolve(frame.exit.value);
        else call.reject(new T3EngineError('T3_RPC_FAILURE', describeRpcFailure(frame.exit, 'T3 RPC call failed')));
      } else if (frame._tag === 'Defect') {
        this.pending.delete(requestId);
        call.reject(new T3EngineError('T3_RPC_FAILURE', describeRpcFailure(frame.defect, 'T3 RPC defect')));
      }
    }
  }

  /** Sends one request; `onChunk` receives each streamed value. Returns the request id and the end. */
  call(
    tag: string,
    payload: unknown,
    onChunk?: (value: unknown) => void,
    onChunkError?: (error: T3EngineError) => void,
  ): { requestId: string; done: Promise<unknown> } {
    const requestId = String(this.nextId++);
    const done = new Promise<unknown>((resolve, reject) => {
      if (this.closed) {
        reject(new T3EngineError('T3_SOCKET', 'T3 socket is closed'));
        return;
      }
      this.pending.set(requestId, { resolve, reject, onChunk, onChunkError });
    });
    this.send({ _tag: 'Request', id: requestId, tag, payload, headers: [] });
    return { requestId, done };
  }

  interrupt(requestId: string): void {
    this.send({ _tag: 'Interrupt', requestId });
  }

  close(): void {
    if (this.closed && this.pending.size === 0) {
      this.socket?.close();
      return;
    }
    this.fail(new T3EngineError('T3_SOCKET', 'T3 connection closed by the Board'));
    this.socket?.close();
  }
}

export class T3EngineClient {
  readonly baseUrl: string;
  private readonly transport: T3Transport;
  private readonly openTimeoutMs: number;

  constructor(private readonly options: T3EngineClientOptions) {
    this.baseUrl = options.baseUrl ?? T3_DEFAULT_BASE_URL;
    this.transport = options.transport ?? nodeT3Transport;
    this.openTimeoutMs = options.openTimeoutMs ?? T3_DEFAULT_OPEN_TIMEOUT_MS;
  }

  /** Resolves the current bearer token once so a multi-step call uses one consistent credential. */
  async resolveToken(): Promise<string> {
    const token = await this.options.token();
    if (!token) throw new T3EngineError('T3_NO_TOKEN', 'No T3 bearer token is stored.');
    return token;
  }

  private async headers(tokenOverride?: string): Promise<Record<string, string>> {
    const token = tokenOverride ?? (await this.resolveToken());
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      'x-t3-orchestration-protocol': String(T3_ORCHESTRATION_PROTOCOL),
    };
    if (this.options.origin) headers.origin = this.options.origin;
    return headers;
  }

  /** One HTTP call. A network failure or a timeout becomes a typed error with fixed words. */
  private async request(path: string, method: 'GET' | 'POST', tokenOverride?: string): Promise<T3HttpResponse> {
    const headers = await this.headers(tokenOverride);
    try {
      return await this.transport.request(new URL(path, this.baseUrl).href, { method, headers, timeoutMs: this.openTimeoutMs });
    } catch (error) {
      const name = (error as { name?: unknown })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new T3EngineError('T3_TIMEOUT', `T3 did not answer within ${this.openTimeoutMs} ms.`);
      }
      throw new T3EngineError('T3_UNREACHABLE', 'T3 server is not reachable.');
    }
  }

  /** GET /api/auth/session: whether T3 accepts the token, and its scopes. */
  async session(tokenOverride?: string): Promise<{ authenticated: boolean; scopes: string[] }> {
    const response = await this.request('/api/auth/session', 'GET', tokenOverride);
    const json = (await response.json().catch(() => undefined)) as { authenticated?: unknown; scopes?: unknown; permissions?: unknown } | undefined;
    return {
      authenticated: response.status === 200 && json?.authenticated === true,
      scopes: [...new Set([...(Array.isArray(json?.permissions) ? json.permissions : []), ...(Array.isArray(json?.scopes) ? json.scopes : [])])].filter((s): s is string => typeof s === 'string'),
    };
  }

  /** Bearer token -> short-lived websocket ticket -> open RPC connection. */
  async connect(tokenOverride?: string): Promise<T3RpcConnection> {
    const response = await this.request('/api/auth/websocket-ticket/rpc', 'POST', tokenOverride);
    const json = (await response.json().catch(() => undefined)) as { ticket?: unknown } | undefined;
    if (response.status === 401 || response.status === 403) {
      throw new T3EngineError('T3_AUTH_REFUSED', `T3 refused the token (${response.status}).`);
    }
    if (response.status !== 200 || typeof json?.ticket !== 'string') {
      throw new T3EngineError('T3_TICKET_REFUSED', `T3 gave no websocket ticket (${response.status}).`);
    }
    const url = new URL('/ws', this.baseUrl.replace(/^http/u, 'ws'));
    url.searchParams.set('orchestrationProtocol', String(T3_ORCHESTRATION_PROTOCOL));
    url.searchParams.set('wsTicket', json.ticket);
    const connection = new T3RpcConnection(url.href, this.transport, this.openTimeoutMs);
    try {
      await connection.open();
    } catch (error) {
      connection.close();
      throw error;
    }
    return connection;
  }

  /** GET /api/orchestration/shell: projects and threads known to T3 Code. */
  async shell(tokenOverride?: string): Promise<T3ShellSnapshot> {
    const response = await this.request('/api/orchestration/shell', 'GET', tokenOverride);
    if (response.status === 401 || response.status === 403) {
      throw new T3EngineError('T3_AUTH_REFUSED', 'T3 refused the token (' + response.status + ').');
    }
    if (response.status !== 200) {
      throw new T3EngineError('T3_RPC_FAILURE', 'T3 shell read failed (' + response.status + ').');
    }
    const json = await response.json().catch(() => undefined);
    return parseT3Shell(json);
  }

  /** Opens a short-lived RPC connection for a single request, with timeout and clean teardown. */
  async rpcOnce(tag: string, payload: unknown, tokenOverride?: string, firstSnapshot = false): Promise<unknown> {
    const connection = await this.connect(tokenOverride);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const chunks: unknown[] = [];
      let receiveSnapshot: ((value: unknown) => void) | undefined;
      const snapshot = firstSnapshot ? new Promise<unknown>(resolve => { receiveSnapshot = resolve; }) : undefined;
      const call = connection.call(tag, payload, value => {
        if (receiveSnapshot) receiveSnapshot(value);
        else chunks.push(value);
      });
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          connection.interrupt(call.requestId);
          reject(new T3EngineError('T3_TIMEOUT', 'T3 RPC did not answer within ' + this.openTimeoutMs + ' ms.'));
        }, this.openTimeoutMs);
      });
      const result = await Promise.race(snapshot ? [call.done, timeout, snapshot] : [call.done, timeout]);
      return result !== undefined ? result : chunks.length === 1 ? chunks[0] : chunks.length > 1 ? chunks : undefined;
    } finally {
      clearTimeout(timer);
      connection.close();
    }
  }

  /** RPC server.getConfig: live multi-provider catalog plus server version metadata. */
  async getServerConfig(tokenOverride?: string): Promise<T3ServerConfig> {
    const raw = await this.rpcOnce('server.getConfig', {}, tokenOverride);
    return parseT3ServerConfig(raw);
  }

  /** RPC server.getConfig: live multi-provider catalog (Claude, Codex, Gemini, ...). */
  async getConfig(tokenOverride?: string): Promise<T3ProviderCatalog[]> {
    const config = await this.getServerConfig(tokenOverride);
    return config.providers;
  }

  /** RPC orchestration.launchThread: starts a new thread on any configured provider/model. */
  async launchThread(payload: Record<string, unknown>, tokenOverride?: string): Promise<{ threadId: string }> {
    const raw = await this.rpcOnce('orchestration.launchThread', payload, tokenOverride);
    const obj = asObj(raw);
    const threadObj = asObj(obj?.thread);
    const threadId = asStr(obj?.threadId) ?? asStr(threadObj?.id) ?? asStr(obj?.id);
    if (!threadId) throw new T3EngineError('T3_RPC_FAILURE', 'T3 did not return a thread id.');
    return { threadId };
  }

  /** RPC orchestration.dispatchCommand: send a message, stop a run, or answer an approval. */
  async dispatchCommand(payload: Record<string, unknown>, tokenOverride?: string): Promise<unknown> {
    return this.rpcOnce('orchestration.dispatchCommand', payload, tokenOverride);
  }

  /** RPC server.refreshProviders: ask T3 Code to re-probe providers and return the live catalog. */
  async refreshProviders(tokenOverride?: string): Promise<T3ProviderCatalog[]> {
    const raw = await this.rpcOnce('server.refreshProviders', {}, tokenOverride);
    return parseT3Providers(raw);
  }

  /** RPC provider.auth.start: launch T3 Code's official provider sign-in flow. */
  async startProviderAuth(
    instanceId: string,
    input: T3ProviderAuthStartInput = {},
    tokenOverride?: string,
  ): Promise<T3ProviderAuthState> {
    const payload: Record<string, unknown> = { instanceId };
    if (input.methodId) payload.methodId = input.methodId;
    if (input.returnUrl) payload.returnUrl = input.returnUrl;
    if (input.callbackMode) payload.callbackMode = input.callbackMode;
    const raw = await this.rpcOnce('provider.auth.start', payload, tokenOverride);
    return parseT3ProviderAuthState(raw, instanceId, this.baseUrl);
  }

  /** RPC provider.auth.respond: answer a browser/terminal/credentials interaction step in T3 Code. */
  async respondProviderAuth(
    instanceId: string,
    input: T3ProviderAuthRespondInput,
    tokenOverride?: string,
  ): Promise<T3ProviderAuthState> {
    const raw = await this.rpcOnce(
      'provider.auth.respond',
      { instanceId, flowId: input.flowId, interactionId: input.interactionId, response: input.response },
      tokenOverride,
    );
    return parseT3ProviderAuthState(raw, instanceId, this.baseUrl);
  }

  /** RPC provider.auth.complete: finish an OAuth callback flow in T3 Code. */
  async completeProviderAuth(
    instanceId: string,
    input: T3ProviderAuthCompleteInput,
    tokenOverride?: string,
  ): Promise<T3ProviderAuthState> {
    const raw = await this.rpcOnce(
      'provider.auth.complete',
      { instanceId, flowId: input.flowId, callbackUrl: input.callbackUrl },
      tokenOverride,
    );
    return parseT3ProviderAuthState(raw, instanceId, this.baseUrl);
  }

  /** RPC provider.auth.cancel: cancel an active provider sign-in flow in T3 Code. */
  async cancelProviderAuth(
    instanceId: string,
    input: T3ProviderAuthCancelInput,
    tokenOverride?: string,
  ): Promise<T3ProviderAuthState> {
    const raw = await this.rpcOnce('provider.auth.cancel', { instanceId, flowId: input.flowId }, tokenOverride);
    return parseT3ProviderAuthState(raw, instanceId, this.baseUrl);
  }

  /** RPC provider.auth.logout: sign out a provider instance inside T3 Code. */
  async logoutProviderAuth(instanceId: string, tokenOverride?: string): Promise<T3ProviderAuthState> {
    const raw = await this.rpcOnce('provider.auth.logout', { instanceId }, tokenOverride);
    return parseT3ProviderAuthState(raw, instanceId, this.baseUrl);
  }
}

export interface T3ShellSnapshot {
  projects: T3ProjectSummary[];
  threads: T3ThreadSummary[];
}

export interface T3ServerConfig {
  serverVersion: string | null;
  orchestrationProtocolVersion: number | null;
  providers: T3ProviderCatalog[];
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Normalizes provider ids/names/drivers into canonical families (claude, codex, gemini, etc.). */
export function canonicalT3Provider(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes('claude') || lower.includes('anthropic')) return 'claude';
  if (lower.includes('codex') || lower.includes('openai') || lower.includes('gpt')) return 'codex';
  if (lower.includes('gemini') || lower.includes('antigravity') || lower.includes('google')) return 'gemini';
  return lower;
}

function deriveThreadActivity(record: Record<string, unknown>): { status: T3ThreadActivity; working: boolean; waitingForApproval: boolean } {
  const rawStatus = (
    asStr(record.activityRunStatus) ??
    asStr(record.activityStatus) ??
    asStr(record.status) ??
    asStr(asObj(record.activeRun)?.status) ??
    ''
  ).toLowerCase();
  const pendingApprovals = Array.isArray(record.pendingApprovals) ? record.pendingApprovals.length : 0;
  const pendingRequests = Array.isArray(record.pendingRequests) ? record.pendingRequests.length : 0;
  const hasPendingRuntimeRequest = Boolean(record.pendingRuntimeRequest);
  const waitingForApproval =
    record.waitingForApproval === true ||
    hasPendingRuntimeRequest ||
    pendingApprovals > 0 ||
    pendingRequests > 0 ||
    rawStatus.includes('approval') ||
    rawStatus === 'waiting';
  const working =
    record.working === true ||
    record.isRunning === true ||
    rawStatus === 'running' ||
    rawStatus === 'working' ||
    rawStatus === 'in_progress' ||
    rawStatus === 'streaming' ||
    rawStatus === 'queued' ||
    rawStatus === 'pending' ||
    rawStatus === 'preparing' ||
    rawStatus === 'starting' ||
    Boolean(record.activeRunId);
  if (waitingForApproval) return { status: 'waiting', working: true, waitingForApproval: true };
  if (rawStatus === 'error' || rawStatus === 'failed') return { status: 'error', working: false, waitingForApproval: false };
  if (working) return { status: 'working', working: true, waitingForApproval: false };
  return { status: 'idle', working: false, waitingForApproval: false };
}

function describeRpcFailure(raw: unknown, fallback: string, depth = 0): string {
  if (depth > 6 || raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed.slice(0, 240) : fallback;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = describeRpcFailure(item, '', depth + 1);
      if (found) return found;
    }
    return fallback;
  }
  const obj = asObj(raw);
  if (!obj) return fallback;
  const parts: string[] = [];
  const tag = asStr(obj._tag);
  const code = asStr(obj.code) ?? asStr(obj.reason);
  const msg = asStr(obj.message) ?? asStr(obj.detail);
  if (tag && tag !== 'Failure' && tag !== 'Fail' && tag !== 'Die' && tag !== 'Sequential' && tag !== 'Parallel') parts.push(tag);
  if (code && !parts.includes(code)) parts.push(code);
  if (msg) parts.push(msg);
  if (parts.length > 0) return parts.join(': ').slice(0, 240);
  for (const key of ['cause', 'error', 'failure', 'defect', 'failures', 'left', 'right']) {
    if (key in obj) {
      const found = describeRpcFailure(obj[key], '', depth + 1);
      if (found) return found;
    }
  }
  return fallback;
}

function asOptionValue(value: unknown): T3ModelOptionValue | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

/**
 * Normalizes T3 Code model options across protocol versions:
 * - v0.1.13 wire array: `[{ id: 'effort', value: 'high' }, { id: 'fastMode', value: false }]`
 * - legacy record object: `{ reasoningEffort: 'high', serviceTier: 'priority' }`
 */
export function parseT3ModelOptions(raw: unknown): Record<string, T3ModelOptionValue> {
  const options: Record<string, T3ModelOptionValue> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const item = asObj(entry);
      const id = asStr(item?.id) ?? asStr(item?.key);
      if (!id) continue;
      const val = asOptionValue(item?.value);
      if (val !== undefined) options[id] = val;
    }
    return options;
  }
  const obj = asObj(raw);
  if (!obj) return options;
  for (const [k, v] of Object.entries(obj)) {
    const key = k.trim();
    if (!key) continue;
    const val = asOptionValue(v);
    if (val !== undefined) options[key] = val;
  }
  return options;
}

function parseModelSelection(raw: unknown, driverByInstance?: ReadonlyMap<string, string>): T3ModelSelection | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const model = asStr(obj.model) ?? asStr(obj.slug);
  if (!model) return null;
  const instanceId = asStr(obj.instanceId) ?? asStr(obj.providerInstanceId) ?? asStr(obj.provider);
  const mappedDriver = instanceId ? driverByInstance?.get(instanceId) : undefined;
  const provider = canonicalT3Provider(
    mappedDriver ??
    asStr(obj.driver) ??
    asStr(obj.driverKind) ??
    asStr(obj.provider) ??
    instanceId,
  );
  if (!provider) return null;
  const options = parseT3ModelOptions(obj.options);
  return {
    provider,
    ...(instanceId ? { instanceId } : {}),
    model,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  };
}

/** Parses T3 Code's GET /api/orchestration/shell response defensively across protocol variants. Never returns local paths. */
export function parseT3Shell(raw: unknown, driverByInstance?: ReadonlyMap<string, string>): T3ShellSnapshot {
  const root = asObj(raw);
  const container = asObj(root?.shell) ?? asObj(root?.snapshot) ?? root ?? {};
  const rawProjects = Array.isArray(container.projects) ? container.projects : [];
  const projects: T3ProjectSummary[] = [];
  const projectNames = new Map<string, string>();
  for (const item of rawProjects) {
    const obj = asObj(item);
    const id = asStr(obj?.id);
    if (!id) continue;
    const title = asStr(obj?.title) ?? asStr(obj?.name) ?? id;
    const defaultModelSelection = parseModelSelection(
      obj?.defaultModelSelection ?? obj?.modelSelection ?? obj?.defaultModel,
      driverByInstance,
    );
    const archived = obj?.archived === true || Boolean(asStr(obj?.archivedAt));
    const pinnedAt = asStr(obj?.pinnedAt);
    const rawEnvMode = asStr(obj?.defaultThreadEnvMode);
    const defaultThreadEnvMode = rawEnvMode === 'local' || rawEnvMode === 'worktree' ? rawEnvMode : null;
    projects.push({
      id,
      title,
      ...(defaultModelSelection ? { defaultModelSelection } : {}),
      ...(archived ? { archived: true } : {}),
      ...(pinnedAt ? { pinnedAt } : {}),
      ...(defaultThreadEnvMode ? { defaultThreadEnvMode } : {}),
    });
    projectNames.set(id, title);
  }
  const rawThreads = Array.isArray(container.threads) ? container.threads : [];
  const threads: T3ThreadSummary[] = [];
  for (const item of rawThreads) {
    const obj = asObj(item);
    const id = asStr(obj?.id);
    if (!id) continue;
    const projectId = asStr(obj?.projectId);
    const modelSel = asObj(obj?.modelSelection) ?? asObj(obj?.model);
    const providerInstanceId =
      asStr(modelSel?.instanceId) ??
      asStr(modelSel?.providerInstanceId) ??
      asStr(obj?.providerInstanceId) ??
      asStr(modelSel?.provider) ??
      asStr(obj?.provider);
    const mappedDriver = providerInstanceId ? driverByInstance?.get(providerInstanceId) : undefined;
    const provider = canonicalT3Provider(
      mappedDriver ??
      asStr(modelSel?.driver) ??
      asStr(modelSel?.driverKind) ??
      asStr(modelSel?.provider) ??
      asStr(obj?.driver) ??
      providerInstanceId,
    );
    const model = asStr(modelSel?.model) ?? asStr(modelSel?.slug) ?? asStr(obj?.model) ?? null;
    const modelOptions = parseT3ModelOptions(modelSel?.options ?? obj?.modelOptions);
    const { status, working, waitingForApproval } = deriveThreadActivity(obj!);
    const activeRunId = asStr(obj?.activeRunId) ?? asStr(asObj(obj?.activeRun)?.id) ?? null;
    const updatedAt = asStr(obj?.updatedAt) ?? asStr(obj?.lastActivityAt) ?? asStr(obj?.createdAt);
    const createdAt = asStr(obj?.createdAt);
    const archived = obj?.archived === true || Boolean(asStr(obj?.archivedAt));
    const lineage = asObj(obj?.lineage);
    const parentThreadId = asStr(lineage?.parentThreadId) ?? asStr(obj?.parentThreadId) ?? null;
    const rootThreadId = asStr(lineage?.rootThreadId) ?? asStr(obj?.rootThreadId) ?? null;
    const relationshipToParent = asStr(lineage?.relationshipToParent) ?? asStr(obj?.relationshipToParent) ?? null;
    const branch = asStr(obj?.branch) ?? null;
    const runtimeMode = asStr(obj?.runtimeMode);
    const interactionMode = asStr(obj?.interactionMode) ?? null;
    const t3PinnedAt = asStr(obj?.pinnedAt) ?? null;
    const settledAt = asStr(obj?.settledAt);
    const snoozedUntil = asStr(obj?.snoozedUntil);
    const hasWorktree = Boolean(asStr(obj?.worktreePath));
    const hasActionableProposedPlan = obj?.hasActionableProposedPlan === true;
    threads.push({
      id,
      title: asStr(obj?.title) ?? 'Untitled thread',
      projectId,
      projectName: projectId ? (projectNames.get(projectId) ?? null) : null,
      provider,
      providerInstanceId,
      model,
      ...(Object.keys(modelOptions).length > 0 ? { modelOptions } : {}),
      status,
      working,
      waitingForApproval,
      activeRunId,
      updatedAt,
      createdAt,
      archived,
      parentThreadId,
      rootThreadId,
      relationshipToParent,
      branch,
      ...(runtimeMode ? { runtimeMode } : {}),
      interactionMode,
      t3PinnedAt,
      ...(settledAt ? { settledAt } : {}),
      ...(snoozedUntil ? { snoozedUntil } : {}),
      ...(hasWorktree ? { hasWorktree: true } : {}),
      ...(hasActionableProposedPlan ? { hasActionableProposedPlan: true } : {}),
    });
  }
  threads.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.id.localeCompare(b.id));
  return { projects, threads };
}

function parseOptionDescriptors(raw: unknown): T3ModelOptionDescriptor[] {
  if (!Array.isArray(raw)) return [];
  const out: T3ModelOptionDescriptor[] = [];
  for (const entry of raw) {
    const obj = asObj(entry);
    const id = asStr(obj?.id);
    if (!id) continue;
    const rawChoices = Array.isArray(obj?.options) ? obj.options : Array.isArray(obj?.values) ? obj.values : [];
    const choices: T3ModelOptionChoice[] = [];
    let defaultFromChoice: T3ModelOptionValue | undefined;
    let allBooleans = rawChoices.length > 0;
    for (const c of rawChoices) {
      if (typeof c === 'boolean') continue;
      allBooleans = false;
      if (typeof c === 'string' && c.trim()) {
        choices.push({ id: c.trim(), label: c.trim() });
      } else {
        const cObj = asObj(c);
        const cid = asStr(cObj?.id) ?? asStr(cObj?.value);
        if (!cid) continue;
        const label = asStr(cObj?.label);
        const isDefault = cObj?.isDefault === true;
        if (isDefault && defaultFromChoice === undefined) defaultFromChoice = cid;
        choices.push({
          id: cid,
          ...(label ? { label } : {}),
          ...(isDefault ? { isDefault: true } : {}),
        });
      }
    }
    const rawType = asStr(obj?.type);
    const type: T3ModelOptionDescriptor['type'] =
      rawType === 'select' || rawType === 'boolean' || rawType === 'string' || rawType === 'number'
        ? rawType
        : allBooleans
          ? 'boolean'
          : choices.length > 0
            ? 'select'
            : 'string';
    const label = asStr(obj?.label);
    const defaultValue = asOptionValue(obj?.defaultValue ?? obj?.default) ?? defaultFromChoice;
    const currentValue = asOptionValue(obj?.currentValue);
    const role = asStr(obj?.role);
    out.push({
      id,
      ...(label ? { label } : {}),
      type,
      ...(choices.length > 0 ? { options: choices } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(currentValue !== undefined ? { currentValue } : {}),
      ...(role ? { role } : {}),
    });
  }
  return out;
}

/** Parses T3 Code's server.getConfig response: version metadata + provider catalog. Never returns paths, hostnames or labels. */
export function parseT3ServerConfig(raw: unknown): T3ServerConfig {
  const root = asObj(raw);
  const container = asObj(root?.config) ?? root ?? {};
  const env = asObj(container.environment);
  const serverVersion =
    asStr(env?.serverVersion) ??
    asStr(container.serverVersion) ??
    asStr(container.version) ??
    null;
  const rawProto = env?.orchestrationProtocolVersion ?? container.orchestrationProtocolVersion;
  const orchestrationProtocolVersion =
    typeof rawProto === 'number' && Number.isInteger(rawProto) && rawProto > 0 ? rawProto : null;
  return {
    serverVersion,
    orchestrationProtocolVersion,
    providers: parseT3Providers(raw),
  };
}

/** Parses T3 Code's server.getConfig provider catalog defensively, grouping custom instances by driver. */
export function parseT3Providers(raw: unknown): T3ProviderCatalog[] {
  const root = asObj(raw);
  const container = asObj(root?.config) ?? root ?? {};
  const list = Array.isArray(container.providers)
    ? container.providers
    : Array.isArray(container.providerInstances)
      ? container.providerInstances
      : [];
  const out: T3ProviderCatalog[] = [];
  for (const item of list) {
    const obj = asObj(item);
    if (!obj) continue;
    const id = asStr(obj.id) ?? asStr(obj.instanceId) ?? asStr(obj.provider);
    if (!id) continue;
    const provider =
      canonicalT3Provider(asStr(obj.driver) ?? asStr(obj.driverKind) ?? asStr(obj.provider) ?? id) ?? id;
    const label = asStr(obj.label) ?? asStr(obj.displayName) ?? asStr(obj.name) ?? id;
    const status = asStr(obj.status) ?? (obj.enabled === false ? 'disabled' : 'ready');
    const enabled = obj.enabled !== false && status !== 'disabled';
    const message = asStr(obj.message) ?? asStr(asObj(obj.auth)?.message);
    const authObj = asObj(obj.auth);
    const authStatus = asStr(authObj?.status) ?? asStr(obj.authStatus);
    const account = asStr(authObj?.account) ?? asStr(authObj?.email) ?? asStr(obj.accountEmail);
    const version = asStr(obj.version);
    const supportedRuntimeModes = Array.isArray(obj.supportedRuntimeModes)
      ? obj.supportedRuntimeModes.filter((mode): mode is string => typeof mode === 'string' && mode.trim().length > 0)
      : [];
    const rawModels = Array.isArray(obj.models) ? obj.models : [];
    const models: T3ProviderModelOption[] = [];
    for (const m of rawModels) {
      if (typeof m === 'string' && m.trim()) {
        models.push({ slug: m.trim(), name: m.trim() });
      } else {
        const mObj = asObj(m);
        const slug = asStr(mObj?.slug) ?? asStr(mObj?.id) ?? asStr(mObj?.model);
        if (!slug) continue;
        const caps = asObj(mObj?.capabilities);
        const optionDescriptors = parseOptionDescriptors(
          caps?.optionDescriptors ?? mObj?.optionDescriptors ?? mObj?.options,
        );
        const aliases = Array.isArray(mObj?.aliases)
          ? mObj.aliases.filter((alias): alias is string => typeof alias === 'string' && alias.trim().length > 0)
          : [];
        models.push({
          slug,
          name: asStr(mObj?.name) ?? asStr(mObj?.label) ?? slug,
          ...(mObj?.isDefault === true ? { isDefault: true } : {}),
          ...(aliases.length > 0 ? { aliases } : {}),
          ...(optionDescriptors.length > 0 ? { optionDescriptors } : {}),
        });
      }
    }
    out.push({
      id,
      provider,
      label,
      enabled,
      status,
      ...(typeof obj.installed === 'boolean' ? {installed:obj.installed} : {}),
      ...(typeof asObj(obj.setup)?.canInstall === 'boolean' ? {canInstall:asObj(obj.setup)!.canInstall as boolean} : {}),
      ...(typeof asObj(obj.setup)?.canAuthenticate === 'boolean' ? {canAuthenticate:asObj(obj.setup)!.canAuthenticate as boolean} : {}),
      ...(message ? { message } : {}),
      ...(authStatus ? { authStatus } : {}),
      ...(account ? { account } : {}),
      ...(version ? { version } : {}),
      ...(supportedRuntimeModes.length > 0 ? { supportedRuntimeModes } : {}),
      models,
    });
  }
  return out;
}

const VALID_AUTH_PHASES = new Set<T3ProviderAuthPhase>([
  'idle',
  'starting',
  'waiting',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
]);

function safeHttpUrl(raw: unknown): string | null {
  const s = asStr(raw);
  if (!s) return null;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    // Reject non-URL or dangerous schemes (javascript:, file:, etc.)
  }
  return null;
}

export function t3ProviderSettingsUrl(baseUrl: string, instanceId?: string): string {
  const url = new URL('/settings/providers', baseUrl);
  if (instanceId) url.searchParams.set('instanceId', instanceId);
  return url.href;
}

/** Parses T3 Code's ProviderAuthState defensively, sanitizing URLs and never returning secrets. */
export function parseT3ProviderAuthState(
  raw: unknown,
  fallbackInstanceId: string,
  baseUrl = T3_DEFAULT_BASE_URL,
): T3ProviderAuthState {
  const root = asObj(raw);
  const obj = asObj(root?.state) ?? root ?? {};
  const instanceId = asStr(obj.instanceId) ?? fallbackInstanceId;
  const rawPhase = asStr(obj.phase) as T3ProviderAuthPhase | null;
  const phase: T3ProviderAuthPhase = rawPhase && VALID_AUTH_PHASES.has(rawPhase) ? rawPhase : 'idle';
  const flowId = asStr(obj.flowId);
  const authorizationUrl = safeHttpUrl(obj.authorizationUrl);
  const expiresAt = asStr(obj.expiresAt);
  const message = asStr(obj.message);
  const rawCredOwner = asStr(obj.credentialOwner);
  const credentialOwner = rawCredOwner === 'provider' || rawCredOwner === 't3' ? rawCredOwner : null;

  let methods: T3ProviderAuthMethod[] | undefined;
  if (Array.isArray(obj.methods)) {
    const parsed: T3ProviderAuthMethod[] = [];
    for (const entry of obj.methods) {
      const m = asObj(entry);
      const id = asStr(m?.id);
      const name = asStr(m?.name);
      const type = asStr(m?.type);
      if (!id || !name || (type !== 'agent' && type !== 'terminal' && type !== 'credentials')) continue;
      parsed.push({
        id,
        name,
        description: asStr(m?.description),
        type,
        ...(asStr(m?.accountEmail) ? { accountEmail: asStr(m?.accountEmail) } : {}),
        ...(typeof m?.canRemove === 'boolean' ? { canRemove: m.canRemove } : {}),
      });
    }
    if (parsed.length > 0) methods = parsed;
  }

  let interaction: T3ProviderAuthInteraction | null = null;
  const rawInt = asObj(obj.interaction);
  if (rawInt) {
    const intType = asStr(rawInt.type);
    const intId = asStr(rawInt.id);
    if (intId && intType === 'browser') {
      const url = safeHttpUrl(rawInt.url);
      if (url) {
        interaction = {
          type: 'browser',
          id: intId,
          url,
          requiresConsent: rawInt.requiresConsent === true,
          ...(typeof rawInt.acceptsCallback === 'boolean' ? { acceptsCallback: rawInt.acceptsCallback } : {}),
        };
      }
    } else if (intId && intType === 'deviceCode') {
      const url = safeHttpUrl(rawInt.url);
      const userCode = asStr(rawInt.userCode);
      if (url && userCode) interaction = { type: 'deviceCode', id: intId, url, userCode };
    } else if (intId && intType === 'terminal') {
      const output = typeof rawInt.output === 'string' ? rawInt.output.slice(0, 16384) : '';
      interaction = {
        type: 'terminal',
        id: intId,
        output,
        ...(typeof rawInt.outputOffset === 'number' ? { outputOffset: rawInt.outputOffset } : {}),
      };
    } else if (intId && intType === 'credentials' && Array.isArray(rawInt.fields)) {
      const fields = rawInt.fields
        .map((f) => asObj(f))
        .filter((f): f is Record<string, unknown> => Boolean(f && asStr(f.name) && asStr(f.label)))
        .map((f) => ({ name: asStr(f.name)!, label: asStr(f.label)!, secret: f.secret !== false }));
      if (fields.length > 0) interaction = { type: 'credentials', id: intId, fields };
    }
  }

  return {
    instanceId,
    phase,
    flowId,
    authorizationUrl,
    expiresAt,
    message,
    ...(methods ? { methods } : {}),
    interaction,
    credentialOwner,
    nativeSettingsUrl: t3ProviderSettingsUrl(baseUrl, instanceId),
  };
}

/** How a watch ended without an error. */
export interface T3WatchEnd {
  /** `closed`: the caller closed it. `server-ended`: T3 ended the subscription itself. */
  reason: 'closed' | 'server-ended';
}

export type T3WatchStatus =
  | { state: 'live' }
  | { state: 'reconnecting'; attempt: number; code: T3EngineErrorCode }
  | { state: 'ended'; reason: T3WatchEnd['reason'] }
  | { state: 'failed'; code: T3EngineErrorCode };

export interface T3WatchOptions {
  /** Reconnect delays in ms; one attempt per entry. Default 1, 2, 4, 8 and 16 s. [] turns reconnect off. */
  reconnectDelaysMs?: readonly number[];
  /** Each status change: live, reconnecting, ended, failed. */
  onStatus?: (status: T3WatchStatus) => void;
  /** A stream item that could not be applied (skipped; the stream goes on). */
  onProblem?: (error: T3EngineError) => void;
  /** For tests: the wait between two attempts. */
  sleep?: (ms: number) => Promise<void>;
}

export interface T3ThreadWatch {
  /** The latest timeline (also passed to `onTimeline` on each change). */
  current(): T3Timeline;
  state(): T3ThreadState;
  /**
   * Settles when the subscription ends: resolves on `close()` or when T3 ends the stream; rejects
   * with a T3EngineError when the socket fails and every reconnect fails, or the token is refused.
   */
  done: Promise<T3WatchEnd>;
  close(): void;
}

const DEFAULT_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

/**
 * Subscribes to one T3 thread and keeps the Board's projection of it.
 * Read only: it sends `orchestration.subscribeThread` and nothing else.
 * The first connect throws to the caller. After that, a lost socket reconnects and resumes after
 * the last applied sequence (`afterSequence`); the end is always reported through `done`.
 */
export async function watchT3Thread(
  client: T3EngineClient,
  threadId: string,
  onTimeline: (timeline: T3Timeline) => void,
  options: T3WatchOptions = {},
): Promise<T3ThreadWatch> {
  const delays = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
  let wake: (() => void) | null = null;
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }));
  let connection = await client.connect();
  let state = emptyT3ThreadState(threadId);
  let timeline = projectT3Timeline(state);
  let stopped = false;
  let current: { requestId: string; connection: T3RpcConnection } | null = null;
  let gotChunk = false;

  const onChunk = (value: unknown) => {
    gotChunk = true;
    const next = applyT3StreamItem(state, value as T3ThreadStreamItem);
    if (next === state) return;
    state = next;
    timeline = projectT3Timeline(state);
    onTimeline(timeline);
  };
  const onChunkError = (error: T3EngineError) => options.onProblem?.(error);

  const subscribe = (on: T3RpcConnection) => {
    gotChunk = false;
    // Resume after what we hold; the server replays the gap or sends a fresh snapshot.
    const payload = state.sequence === null ? { threadId } : { threadId, afterSequence: state.sequence };
    const call = on.call('orchestration.subscribeThread', payload, onChunk, onChunkError);
    current = { requestId: call.requestId, connection: on };
    options.onStatus?.({ state: 'live' });
    return call.done;
  };

  const run = async (): Promise<T3WatchEnd> => {
    let attempt = 0;
    let pending: Promise<unknown> = subscribe(connection);
    for (;;) {
      let failure: T3EngineError;
      try {
        await pending;
        if (stopped) return { reason: 'closed' };
        options.onStatus?.({ state: 'ended', reason: 'server-ended' });
        return { reason: 'server-ended' };
      } catch (error) {
        if (stopped) return { reason: 'closed' };
        failure = error instanceof T3EngineError ? error : new T3EngineError('T3_SOCKET', 'T3 stream ended');
      }
      // T3 answered the subscribe itself with a Failure before any item (an unknown thread, a missing
      // scope): the same request would fail again, so it is final.
      const refused = failure.code === 'T3_RPC_FAILURE' && !gotChunk;
      // Live again since the last failure: the attempts start over.
      if (gotChunk) attempt = 0;
      for (;;) {
        if (refused || FINAL_CODES.has(failure.code) || attempt >= delays.length) {
          options.onStatus?.({ state: 'failed', code: failure.code });
          throw failure;
        }
        attempt += 1;
        options.onStatus?.({ state: 'reconnecting', attempt, code: failure.code });
        await sleep(delays[attempt - 1]!);
        if (stopped) return { reason: 'closed' };
        try {
          connection = await client.connect();
          if (stopped) {
            connection.close();
            return { reason: 'closed' };
          }
          pending = subscribe(connection);
          break;
        } catch (error) {
          failure = error instanceof T3EngineError ? error : new T3EngineError('T3_UNREACHABLE', 'T3 server is not reachable.');
        }
      }
    }
  };

  const done = run();
  // Marked handled here so a caller that never reads `done` cannot crash the server; callers still see the rejection.
  done.catch(() => undefined);
  return {
    current: () => timeline,
    state: () => state,
    done,
    close() {
      if (stopped) return;
      stopped = true;
      (wake as (() => void) | null)?.();
      if (current) {
        current.connection.interrupt(current.requestId);
        current.connection.close();
      }
    },
  };
}
